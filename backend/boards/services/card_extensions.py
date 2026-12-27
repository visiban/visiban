"""Card-detail extension sections (#2212, #2452): call, validate, edit and isolate.

The one place that runs ``CARD_DETAIL_EXTENSIONS`` entries. They are reached
only through ``boards.permissions.card_detail_extensions_for_role`` (Security
Invariants Rule 12), so an extension above the caller's role is never called.

OSS validates every section against a closed shape before it leaves the
server: an extension's output is untrusted (it renders inside the card
dialog), so a section that fails any check is dropped whole, never truncated,
and the client validates the same shape again.

``update_section`` is the one edit path (#2452). OSS decides who may edit and
checks every value before the extension's optional ``update`` runs, holds the
card's row lock around it, and saves all of it or nothing.
"""

import datetime
import functools
import json
import logging
import math
import re
import unicodedata

from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import connection, transaction
from rest_framework.exceptions import ValidationError as DRFValidationError
from rest_framework.renderers import JSONRenderer

from .. import broadcast as _broadcast
from ..models import CardActivity
from ..permissions import (
    can_modify_others_content,
    card_detail_extension_editable_for_role,
    card_detail_extension_min_role,
    card_detail_extensions_for_role,
)
from .cards import lock_card_for_write
from .errors import CardNotFound, ExtensionFailed, ExtensionValuesInvalid, NotPermitted

logger = logging.getLogger(__name__)

#: Caps shared with ``frontend/src/components/Card/parseCardExtensionSections.ts``.
MAX_SECTIONS = 10
MAX_FIELDS = 30
MAX_TITLE = 120
MAX_LABEL = 80
MAX_TEXT_VALUE = 500
MAX_DISPLAY = 200
MAX_CHOICES = 50
MAX_CHOICE = 80
FIELD_TYPES = ("text", "number", "date", "choice")
#: Where in the Card tab a section renders (#2905). Closed set; missing means ``about``.
#: Shared with ``CARD_EXTENSION_GROUPS`` in ``parseCardExtensionSections.ts``.
SECTION_GROUPS = ("about", "progress", "connected")
DEFAULT_GROUP = "about"

#: The largest integer a browser reads back exactly (2^53 - 1). A larger one is
#: shown but never editable: saving it again would store a rounded value.
MAX_SAFE_INTEGER = 2**53 - 1

_ID_RE = re.compile(r"^[a-z][a-z0-9_-]{0,63}$")
_KEY_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class _Invalid(Exception):
    """A section failed validation; carries an OSS reason code, never content."""


def _has_control(value, allow_newlines=False):
    """True if *value* holds a control (Cc), format/bidi (Cf) or surrogate (Cs) char."""
    for ch in value:
        if allow_newlines and ch in "\n\t":
            continue
        if unicodedata.category(ch) in ("Cc", "Cf", "Cs"):
            return True
    return False


def _label(value, cap, code):
    if not isinstance(value, str):
        raise _Invalid(code)
    value = value.strip()
    if not value or len(value) > cap or _has_control(value):
        raise _Invalid(code)
    return value


def _clean_value(ftype, value, choices):
    if value is None or value == "":
        return None
    if ftype == "text":
        if not isinstance(value, str) or len(value) > MAX_TEXT_VALUE or _has_control(value, True):
            raise _Invalid("text_value")
        return value
    if ftype == "number":
        # bool is an int subclass: True must not render as 1.
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise _Invalid("number_value")
        return value
    if ftype == "date":
        if not isinstance(value, str) or not _DATE_RE.match(value):
            raise _Invalid("date_value")
        try:
            datetime.date.fromisoformat(value)
        except ValueError as exc:
            raise _Invalid("date_value") from exc
        return value
    # choice
    if not isinstance(value, str) or value not in choices:
        raise _Invalid("choice_value")
    return value


def _is_editable_value(ftype, value):
    """Whether the card's single-line control can hold *value* without changing it (#2452).

    A multi-line text would lose its line breaks and an integer past 2^53 - 1
    its last digits, the moment the reader edited anything in it.
    """
    if ftype == "text" and value is not None:
        return "\n" not in value and "\t" not in value
    if ftype == "number" and isinstance(value, int):
        return abs(value) <= MAX_SAFE_INTEGER
    return True


def _clean_field(raw, editable=False):
    if not isinstance(raw, dict):
        raise _Invalid("field_shape")
    key = raw.get("key")
    if not isinstance(key, str) or not _KEY_RE.match(key):
        raise _Invalid("field_key")
    ftype = raw.get("type")
    if ftype not in FIELD_TYPES:
        raise _Invalid("field_type")
    out = {"key": key, "label": _label(raw.get("label"), MAX_LABEL, "field_label"), "type": ftype}
    choices = []
    if ftype == "choice":
        raw_choices = raw.get("choices")
        if not isinstance(raw_choices, (list, tuple)) or len(raw_choices) > MAX_CHOICES:
            raise _Invalid("choices")
        choices = [_label(c, MAX_CHOICE, "choices") for c in raw_choices]
        out["choices"] = choices
    out["value"] = _clean_value(ftype, raw.get("value"), choices)
    display = raw.get("display")
    if display not in (None, ""):
        out["display"] = _label(display, MAX_DISPLAY, "display")
    # Sent only when true, so a read-only section's payload is unchanged.
    if editable and raw.get("editable") is True and _is_editable_value(ftype, out["value"]):
        out["editable"] = True
    return out


def _group(ext):
    """The extension's ``group`` attribute: missing or ``None`` is ``about``.

    Any other value outside ``SECTION_GROUPS`` drops the section (a typo must
    not silently move it, and the client would drop it too).
    """
    group = getattr(ext, "group", None)
    if group is None:
        return DEFAULT_GROUP
    if not isinstance(group, str) or group not in SECTION_GROUPS:
        raise _Invalid("group")
    return group


def _clean_section(ext_id, raw, group=DEFAULT_GROUP, editable=False):
    if not isinstance(raw, dict):
        raise _Invalid("section_shape")
    fields = raw.get("fields")
    if not isinstance(fields, (list, tuple)) or len(fields) > MAX_FIELDS:
        raise _Invalid("fields")
    clean = [_clean_field(f, editable) for f in fields]
    if len({f["key"] for f in clean}) != len(clean):
        raise _Invalid("duplicate_key")
    if not clean:
        raise _Invalid("no_fields")
    section = {
        "id": ext_id,
        "title": _label(raw.get("title"), MAX_TITLE, "title"),
        "group": group,
        "fields": clean,
    }
    # Same round-trip as the analytics summary: DRF's own renderer, so a NaN or
    # a lone surrogate fails here rather than in the response renderer.
    return json.loads(JSONRenderer().render(section))


def _ext_name(ext):
    cls = type(ext)
    return f"{cls.__module__}.{cls.__qualname__}"


def _log_failed(ext, exc, what="dropped"):
    """Class name and reason only: never values, labels, titles or exception text."""
    reason = exc.args[0] if isinstance(exc, _Invalid) and exc.args else type(exc).__name__
    logger.warning("CARD_DETAIL_EXTENSIONS %s %s (%s)", _ext_name(ext), what, reason)


def _registered(role):
    """``(ext_id, ext)`` for each extension *role* may see: valid, first of its id, within the cap.

    The one walk for reads and edits (#2452), so an extension the card never
    shows (a duplicate id, or past ``MAX_SECTIONS``) cannot be edited either.
    """
    seen_ids = set()
    for ext in card_detail_extensions_for_role(role):
        if len(seen_ids) >= MAX_SECTIONS:
            return
        try:
            ext_id = getattr(ext, "id", None)
            if not isinstance(ext_id, str) or not _ID_RE.match(ext_id):
                raise _Invalid("ext_id")
            if ext_id in seen_ids:
                raise _Invalid("duplicate_id")
        except Exception as exc:
            _log_failed(ext, exc)
            continue
        seen_ids.add(ext_id)
        yield ext_id, ext


def _owns_or_moderates(card, user, role):
    """The own-content rule of every card edit (``services.cards._require_own_content``)."""
    return card.created_by_id == user.pk or can_modify_others_content(card.board, role, user)


def _has_update(ext):
    return callable(getattr(ext, "update", None))


def _section_of(ext, ext_id, card, user, role, own_content):
    """One extension's validated section, or ``None`` for "not this card". Raises on any failure.

    ``own_content`` is a no-argument callable, so a read of a card whose
    extensions are all read-only never pays for the moderator lookup.
    """
    # Checked before the call: a misconfigured group is never called.
    group = _group(ext)
    raw = ext.section(card, user, role)
    if raw is None:
        return None
    editable = (
        _has_update(ext)
        and card.archived_at is None
        and card_detail_extension_editable_for_role(ext, role)
        and own_content()
    )
    return _clean_section(ext_id, raw, group, editable)


def _names_a_viewer(card, user):
    return card is not None and user is not None and bool(getattr(user, "is_authenticated", False))


def sections_for_card(card, user, role):
    """The validated extension sections *user* (holding *role*) may see on *card*.

    A field the viewer may edit carries ``editable: true`` (#2452); any other
    omits the key.

    **Absent input fails closed** (#1075): a ``None`` card or user, or a role
    outside the ladder, returns ``[]`` and calls no extension.
    """
    if not _names_a_viewer(card, user):
        return []
    own_content = functools.cache(lambda: _owns_or_moderates(card, user, role))
    sections = []
    for ext_id, ext in _registered(role):
        try:
            section = _section_of(ext, ext_id, card, user, role, own_content)
        except Exception as exc:
            _log_failed(ext, exc)
            continue
        if section is not None:
            sections.append(section)
    return sections


# ---------------------------------------------------------------------------
# Editing (#2452)
# ---------------------------------------------------------------------------

_NOT_EDITABLE = "This field can't be edited."
_VALUE_ERRORS = {
    "text": f"Use at most {MAX_TEXT_VALUE} characters on one line.",
    "number": "Enter a number.",
    "date": "Enter a date as YYYY-MM-DD.",
    "choice": "Choose one of the listed options.",
}


def _clean_submitted(field, value):
    """*value* as *field* stores it (``None`` clears), or ``_Invalid``."""
    ftype = field["type"]
    if ftype == "text" and isinstance(value, str):
        value = value.strip()  # as a custom field's text is
    try:
        value = _clean_value(ftype, value, field.get("choices", ()))
    except OverflowError as exc:  # an integer too large for a float
        raise _Invalid("number_value") from exc
    if not _is_editable_value(ftype, value):
        raise _Invalid("not_editable_value")
    return value


def _clean_submitted_values(section, values):
    """``{key: cleaned value}`` for the fields that really change. Raises ``ExtensionValuesInvalid``.

    A key the section does not have and one it has but the caller may not edit
    get the same answer, so the error tells nobody which keys exist.
    """
    if not isinstance(values, dict) or not 1 <= len(values) <= MAX_FIELDS:
        raise ExtensionValuesInvalid(["Send an object of field values."])
    fields = {f["key"]: f for f in section["fields"] if f.get("editable") is True}
    changed, errors = {}, {}
    for key, value in values.items():
        field = fields.get(key)
        if field is None:
            errors[str(key)] = [_NOT_EDITABLE]
            continue
        try:
            cleaned = _clean_submitted(field, value)
        except _Invalid:
            errors[key] = [_VALUE_ERRORS[field["type"]]]
            continue
        if cleaned != field["value"]:
            changed[key] = cleaned
    if errors:
        raise ExtensionValuesInvalid(errors)
    return changed


def _check_deferred_constraints():
    """Raise now for a foreign key the extension broke.

    PostgreSQL checks those only at COMMIT, past the handler that turns an
    extension's failure into a 503 and keeps its text (the ``DETAIL`` line
    quotes stored values) out of the log. Not on SQLite, a development
    database here, where the check scans every table.
    """
    if connection.vendor == "postgresql":
        connection.check_constraints()


def _require_editor(ext, role, has_update, own_content):
    """``403`` unless *role* may edit *ext* and the caller may edit this card's content."""
    if not has_update or not card_detail_extension_editable_for_role(ext, role):
        raise NotPermitted("You can't edit this section.")
    if not own_content():
        raise NotPermitted("You can only edit cards you created.")


def update_section(*, board, card_id, user, role, ext_id, values):
    """Edit one extension's record from the card (#2452). Returns the section as *user* now sees it.

    ``None`` means the edit made the section disappear for this user.

    *board* and *role* are what the request was authorized with
    (``get_board_for_user``). The order of the checks is part of the contract:

    1. The card, locked for the whole call. Two edits of one card queue, and
       the last write wins per submitted field, as for custom fields: there is
       no version and no 409.
    2. The extension. Unknown, above *role*, a duplicate, past the cap, or
       with no section for this card: one ``404``, and ``update`` never runs.
    3. Who may edit: ``403`` below the edit role, for an extension with no
       ``update``, and for a member on somebody else's card.
    4. An archived card: ``404`` (ADR 0022).
    5. The values: ``400``. Nothing changed: no call, no history, no frame.
    6. ``update`` and a second ``section`` call. Either failing rolls the
       whole edit back, the extension's own writes included.

    The history row says only who and when (Rule 12): every reader of the card
    reads it, and OSS cannot tell later who may see this section. The frame
    names the card only, and reaches only the extension's ``min_role``.

    **Absent input fails closed** (#1075): no board, user or role is a 404.
    """
    if board is None or role is None or not _names_a_viewer(card_id, user):
        raise CardNotFound()
    with transaction.atomic():
        card = lock_card_for_write(card_id)
        if card.board_id != board.pk:  # moved to another board before the lock
            raise CardNotFound()
        card.board = board
        ext = next((e for i, e in _registered(role) if i == ext_id), None)
        if ext is None:
            raise CardNotFound()
        own_content = functools.cache(lambda: _owns_or_moderates(card, user, role))
        try:
            section = _section_of(ext, ext_id, card, user, role, own_content)
            has_update = _has_update(ext)
            audience_min_role = card_detail_extension_min_role(ext)
        except Exception as exc:
            _log_failed(ext, exc, "edit failed")
            raise ExtensionFailed() from None
        if section is None:
            raise CardNotFound()
        _require_editor(ext, role, has_update, own_content)
        if card.archived_at is not None:
            raise CardNotFound()
        changed = _clean_submitted_values(section, values)
        if not changed:
            return section
        board_id, actor_id = board.pk, user.pk
        # Broadcast only, never record_board_event: the change feed and the
        # webhooks it feeds cannot judge an extension's min_role. Registered before the extension
        # runs, so a raising on_commit callback of its own cannot drop the frame;
        # a failed edit drops it with the transaction.
        transaction.on_commit(lambda: _broadcast.broadcast_board_event(
            board_id, _broadcast.EVT_CARD_EXTENSION_CHANGED, {"card_id": card_id},
            actor_id=actor_id, audience_min_role=audience_min_role,
        ))
        try:
            ext.update(card, user, role, changed)
            section = _section_of(ext, ext_id, card, user, role, own_content)
            _check_deferred_constraints()
        except (DjangoValidationError, DRFValidationError) as exc:
            # Fixed copy: the extension's own text could carry a stored value.
            _log_failed(ext, exc, "refused an edit")
            raise ExtensionValuesInvalid(["This value was not accepted."]) from None
        except Exception as exc:
            _log_failed(ext, exc, "edit failed")
            raise ExtensionFailed() from None
        CardActivity.objects.create(
            card=card, event_type=CardActivity.EventType.EXTENSION_EDITED, actor=user,
        )
    return section
