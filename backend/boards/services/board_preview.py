"""Preview as… a member: the read-only board preview descriptor (#3202).

A board admin asks "what does Sam see here?". The answer is a small
descriptor, never a read as Sam:

* The board's content stays the admin's own read. The client renders the
  preview read-only (as a viewer, ``frontend/src/utils/boardPreview.ts``
  ``previewBoard``); ``effective_role`` (the lower of the admin's role and the
  subject's) and the ``can_*`` fields describe the subject for the banner and
  for the rendering that follows the column-rules work.
* Only two of the subject's own settings are read, because they change what a
  member sees on this board: ``show_column_rules`` (through the shared rule
  below) and ``advanced_filters_open``. In 1.3 the client reports the first in
  the banner and applies neither yet. Nothing else of theirs is resolved:
  not their cross-board links, saved filters, stars, notifications or
  per-user events. No session, token or WebSocket ticket is issued for them.

``resolve_column_rules`` is one rule with two implementations: this one
(for ``deciding_layer``) and ``frontend/src/utils/columnRulesVisibility.ts``
(for rendering). Both iterate ``frontend/src/utils/columnRulesCases.json``,
so they cannot drift apart without a test failing on one side.
"""

from __future__ import annotations

import datetime
from dataclasses import dataclass

from django.db import transaction
from django.utils import timezone

from ..invites import ROLE_RANK
from ..models import Board, BoardMembership, BoardPreviewLog
from ..permissions import (
    SITE_ADMIN,
    can_modify_others_content,
    get_board_role,
    reads_all_content_access,
)

#: Layer names, shared with the TS twin and the case table.
LAYER_BOARD_LOCK = "board_lock"
LAYER_OWN_SWITCH = "own_switch"
LAYER_SITE_DEFAULT = "site_default"

#: The explicit sentinel for "a member with default settings". A request with
#: no subject means this, never the caller (#1075 absent-input rule).
DEFAULT_SUBJECT = "default"

#: Roles that can be previewed. Admins, the owner and site admins cannot:
#: previewing someone at or above your own role shows you nothing a preview is
#: for, and refusing them keeps a privileged account's settings out of reach.
#: All-content users: see ``resolve_subject``.
PREVIEWABLE_ROLES = frozenset({
    BoardMembership.Role.MEMBER,
    BoardMembership.Role.COLLABORATOR,
    BoardMembership.Role.VIEWER,
})

#: Roles that may start a preview and read its history.
PREVIEWER_ROLES = frozenset({BoardMembership.Role.ADMIN, SITE_ADMIN})

#: Starts by the same admin of the same subject on the same board within this
#: window share one history row.
PREVIEW_LOG_WINDOW = datetime.timedelta(minutes=15)


def resolve_column_rules(board_lock, own_switch):
    """Return ``(show, deciding_layer)``: board lock, then own switch, then site default.

    ``board_lock`` true always shows the rules. Otherwise an explicit own
    switch (True or False) decides. Otherwise the site default applies, which
    is "hidden" until a site-wide default exists (#3197). ``None`` for either
    input means "not set", never "on".
    """
    if board_lock is True:
        return True, LAYER_BOARD_LOCK
    if own_switch is True or own_switch is False:
        return own_switch, LAYER_OWN_SWITCH
    return False, LAYER_SITE_DEFAULT


@dataclass(frozen=True)
class PreviewSubject:
    """The resolved subject: ``user`` is None for the default sentinel."""

    kind: str
    user: object | None
    role: str


class SubjectNotPreviewable(Exception):
    """Raised for every subject that cannot be previewed; the view answers one 404."""


def resolve_subject(board: Board, raw, caller) -> PreviewSubject:
    """Resolve the request's ``subject`` to a previewable subject, or raise.

    ``raw`` is the parsed body value. ``None`` (absent) and ``"default"`` are
    the default sentinel. Anything else must be an int user id of an active
    account whose role on this board is in ``PREVIEWABLE_ROLES``, who is not
    the owner or a site admin, and is not the caller.

    An all-content account (``can_access_all_content``) depends on the caller.
    A caller who reads all-content access (``reads_all_content_access``) is
    refused it. For every other caller it is judged like any account with the
    same role on the member list: that role decides, and one that is not on the
    list is refused. The returned ``user`` then has the flag cleared in memory,
    so nothing built from it reaches further than the listed role.

    Every refusal raises the same ``SubjectNotPreviewable``, so the response
    never says whether the id exists, is on the board, or is privileged
    (security-invariants Rule 7).
    """
    if raw is None or raw == DEFAULT_SUBJECT:
        return PreviewSubject(kind=BoardPreviewLog.SubjectKind.DEFAULT, user=None, role=BoardMembership.Role.MEMBER)
    if isinstance(raw, bool) or not isinstance(raw, int) or raw <= 0:
        raise SubjectNotPreviewable
    from accounts.models import User

    user = User.objects.filter(pk=raw, is_active=True).first()
    if (
        user is None
        or caller is None
        or user.pk == caller.pk
        or user.is_site_admin
        or (user.can_access_all_content and reads_all_content_access(caller))
        or board.owner_id == user.pk
    ):
        raise SubjectNotPreviewable
    # Never saved. Role and ownership checks from here on see the listed role only.
    user.can_access_all_content = False
    role = get_board_role(user, board)
    if role not in PREVIEWABLE_ROLES:
        raise SubjectNotPreviewable
    return PreviewSubject(kind=BoardPreviewLog.SubjectKind.MEMBER, user=user, role=role)


def effective_role(caller_role, subject_role):
    """The lower of the two roles on ``ROLE_RANK``; an unknown role ranks lowest."""
    if ROLE_RANK.get(caller_role, 0) <= ROLE_RANK.get(subject_role, 0):
        return caller_role
    return subject_role


def build_descriptor(board: Board, caller_role, subject: PreviewSubject) -> dict:
    """The preview descriptor. Reads two settings of the subject and nothing else."""
    role = effective_role(caller_role, subject.role)
    user = subject.user
    own_switch = getattr(user, "show_column_rules", None) if user is not None else None
    show, layer = resolve_column_rules(bool(board.always_show_column_rules), own_switch)
    # Read defensively: advanced_filters_open may become tri-state (!2480).
    advanced = getattr(user, "advanced_filters_open", None) if user is not None else None
    # Acting on other people's cards follows the server's own ownership gate,
    # not the role alone: a plain member moves and assigns only cards they
    # created (or, for a move, an unassigned card or one assigned to them); a
    # member with the moderator flag, like an admin, acts on any card. Both
    # fields therefore ask ``can_modify_others_content`` (the predicate
    # ``move_card`` and ``_require_own_content`` use), never a copy of it. The
    # default sentinel is a plain member with no moderator flag, so False.
    # Collaborators and viewers change no card state at all.
    can_change_cards = ROLE_RANK.get(role, 0) >= ROLE_RANK[BoardMembership.Role.MEMBER]
    acts_on_others = can_change_cards and user is not None and can_modify_others_content(board, role, user)
    return {
        "subject": user,
        "subject_kind": subject.kind,
        "effective_role": role,
        "can_move_others": acts_on_others,
        "can_assign": acts_on_others,
        "show_column_rules": show,
        "deciding_layer": layer,
        "advanced_open": advanced if advanced in (True, False) else None,
    }


def record_preview(board: Board, actor, subject: PreviewSubject) -> BoardPreviewLog:
    """Write (or reuse) the history row for this start, deduped per window.

    The actor's own user row is locked first, so two concurrent starts by the
    same admin serialize and the second sees the first's row. Dedupe is per
    actor, so the lock contends with nothing board-wide.
    """
    from accounts.models import User

    subject_id = subject.user.pk if subject.user is not None else None
    with transaction.atomic():
        # no_key: still serializes two starts by this actor, without blocking
        # unrelated inserts that reference the user row (FOR KEY SHARE).
        list(User.objects.select_for_update(no_key=True).filter(pk=actor.pk).values_list("pk", flat=True))
        since = timezone.now() - PREVIEW_LOG_WINDOW
        existing = (
            BoardPreviewLog.objects.filter(
                board=board, actor=actor, subject_id=subject_id,
                subject_kind=subject.kind, created_at__gte=since,
            )
            .order_by("-created_at")
            .first()
        )
        if existing is not None:
            return existing
        return BoardPreviewLog.objects.create(
            board=board, actor=actor, subject_id=subject_id, subject_kind=subject.kind,
        )
