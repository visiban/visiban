"""Server-side rules for Markdown written by the rich editor (#2896).

The web client renders Markdown with its own allowlist (``urlTransform`` and
``rehype-sanitize`` in ``frontend/src/components/Card/RichMarkdown.tsx``). These
checks are the boundary half of the same rule: a body that the renderer would
have to strip is refused on write, so no stored comment depends on the renderer
alone (threat model on #2887, item 3; owner rulings 2026-12-19).

- An image source is exactly ``attachment:<id>`` or ``attachment:missing``. The
  id is resolved by the renderer against the same card's attachments only; an
  id that names another card's file renders the "Removed image" placeholder.
- A link target is ``http:``, ``https:`` or ``mailto:``. ``attachment:`` is not
  allowed in a link (ruling 5), and neither is any other scheme.

These are regex checks over the Markdown source, not a parse: they are a
refusal of the forms the editor never writes, and the renderer stays the
control for anything they do not see.
"""
import re

# ``![alt](src "title")`` and ``![alt](<src>)``. Every class is bounded and
# excludes newlines so a body of ``[`` characters stays linear (security-review
# on #2896); the source is the first token after the paren.
_IMAGE_RE = re.compile(r"!\[[^\]\n]{0,500}\]\(\s{0,20}<?([^\s)>]{0,2048})")
# ``[text](href)`` not preceded by ``!`` (that is an image, checked above).
_LINK_RE = re.compile(r"(?<!!)\[[^\]\n]{0,500}\]\(\s{0,20}<?([^\s)>]{0,2048})")
# ``<scheme:...>`` autolinks.
_AUTOLINK_RE = re.compile(r"<([a-zA-Z][a-zA-Z0-9+.-]{0,31}:[^\s>]{0,2048})>")
# Forms a regex cannot judge, refused outright rather than parsed: a reference
# definition (``[r]: javascript:...``), a reference-style use (``][``), nested
# brackets before a destination (``[[x]](...)``), and an entity or backslash
# opening a destination (``](&#106;avascript:``).
_AMBIGUOUS_RE = re.compile(
    r"(?m)^ {0,3}\[[^\]\n]{1,500}\]:"
    r"|\]\s{0,20}\["
    r"|\]\]\("
    r"|\]\(\s{0,20}<?[&\\]"
)
# Any raw HTML tag: comments are text with Markdown, never HTML, and other
# readers of the body (email, extensions) may not sanitize it.
_RAW_HTML_RE = re.compile(r"<\s{0,5}/?[A-Za-z]")
# Longer bodies are not scanned (a comment is capped at 10,000 characters and a
# description at 50,000 by their serializers); refused as ambiguous instead.
_MAX_SCAN = 60_000

_ATTACHMENT_SRC_RE = re.compile(r"^attachment:(?:[1-9][0-9]{0,18}|missing)$")
_SCHEME_RE = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.-]*):")
_LINK_SCHEMES = frozenset({"http", "https", "mailto"})


def markdown_body_errors(body: str) -> list[str]:
    """Return the reasons ``body`` is refused as rich Markdown, or ``[]``."""
    if len(body) > _MAX_SCAN or _AMBIGUOUS_RE.search(body):
        return ["Use the editor's Link and Image buttons; reference-style links and HTML are not allowed."]
    errors = []
    for src in _IMAGE_RE.findall(body):
        if not _ATTACHMENT_SRC_RE.match(src):
            errors.append("Images can only show a file attached to this card.")
            break
    for href in _LINK_RE.findall(body) + _AUTOLINK_RE.findall(body):
        match = _SCHEME_RE.match(href)
        # A scheme-less target (``#top``, ``page``) is not a link anywhere the
        # renderer can follow; only a named scheme outside the list is refused.
        if match and match.group(1).lower() not in _LINK_SCHEMES:
            errors.append("Links must start with http://, https:// or mailto:.")
            break
    if _RAW_HTML_RE.search(body):
        errors.append("HTML is not allowed; use the editor's Link and Image buttons.")
    return errors


def has_link_or_image(text: str) -> bool:
    """True when ``text`` holds a Markdown link, autolink or image, or raw HTML one.

    The demo refuses these in a card description (#2896, decided 2026-12-05):
    anyone on the internet can write there.
    """
    if len(text) > _MAX_SCAN:
        return True
    return bool(
        _AMBIGUOUS_RE.search(text)
        or _IMAGE_RE.search(text)
        or _LINK_RE.search(text)
        or _AUTOLINK_RE.search(text)
        or _RAW_HTML_RE.search(text)
    )


_ATTACHMENT_REF_RE = re.compile(r"(!\[[^\]]*\]\(\s*<?)attachment:[1-9][0-9]{0,18}")
_ATTACHMENT_ID_RE = re.compile(r"^attachment:([1-9][0-9]{0,18})$")


def foreign_attachment_ids(body: str, card) -> list[int]:
    """Ids in ``body`` that name no attachment of ``card`` (threat model on #2887).

    ``attachment:<id>`` resolves to a file by id alone, so accepting an id from
    another card would let a writer show (or probe for) a file they cannot
    see. One query for all ids. A missing ``card`` has nothing to match against,
    so every id is foreign (fail closed). ``attachment:missing`` is not an id.
    """
    from .models import CardAttachment

    # Only image sources resolve a file; the same sources markdown_body_errors vets.
    ids = {int(m.group(1)) for m in map(_ATTACHMENT_ID_RE.match, _IMAGE_RE.findall(body)) if m}
    if not ids:
        return []
    if card is None:
        return sorted(ids)
    # ids beyond bigint can never exist; filtering on them would raise.
    candidates = {i for i in ids if i < 2**63}
    found = set(
        CardAttachment.objects.filter(pk__in=candidates, card=card).values_list("pk", flat=True)
    )
    return sorted(ids - found)


def unmap_attachment_refs(body: str) -> str:
    """Point every ``attachment:<id>`` image at ``attachment:missing``.

    For an import that brings no files (threat model on #2887, item 4): an id
    from the source instance names nothing here, and must never come to name
    some other file that happens to get that id. The renderer shows "File not
    included" for ``attachment:missing``.
    """
    return _ATTACHMENT_REF_RE.sub(r"\1attachment:missing", body)


def imported_comment(body: str, body_format: str | None) -> tuple[str, str]:
    """The ``(body, body_format)`` an imported comment is stored with (#2896).

    Absent or null is ``plain``. A ``markdown`` body that breaks the rich rules
    (an image that is not an attachment, a ``javascript:`` link) is kept word
    for word but stored as ``plain``, so it shows as text and nothing renders.
    """
    if body_format != "markdown":
        return body, "plain"
    body = unmap_attachment_refs(body)
    if markdown_body_errors(body):
        return body, "plain"
    return body, "markdown"
