"""Server-side rules for Markdown written by the rich editor (#2896).

The web client renders Markdown with its own allowlist (``urlTransform`` in
``frontend/src/utils/richComment.ts`` and ``rehype-sanitize`` in
``frontend/src/components/Card/CommentBody.tsx``). These checks are the
boundary half of the same rule: a body that the renderer would have to strip is
refused on write, so no stored comment depends on the renderer alone (threat
model on #2887, item 3; owner rulings 2026-12-19).

- An image source is exactly ``attachment:<id>`` or ``attachment:missing``. The
  id is resolved by the renderer against the same card's attachments only; an
  id that names another card's file renders the "Removed image" placeholder.
- A link target, inline or ``<scheme:...>`` autolink, is ``http:``, ``https:``
  or ``mailto:``. ``attachment:`` is not allowed in a link (ruling 5), and
  neither is any other scheme.
- Raw HTML tags are refused, except inside a code span or a fenced code block.

These are regex checks over the Markdown source, not a parse. Where a regex
cannot tell what the renderer will make of a form, the body is refused rather
than guessed at: every ``](`` must belong to a link or image the checks read,
and reference definitions and reference-style uses are refused outright, at
any depth of blockquote or list nesting. Lines are read as CommonMark ends
them: at a line feed, a carriage return, or the pair. The renderer stays the
control for anything the checks do not see.
"""
import re

# Link and image text, read the way CommonMark finds the nearest opener: any
# character but an unescaped bracket, with newlines, backslash escapes and
# one-line code spans (which may hold a bracket) included. Possessive and
# bounded, and an opener after a backslash is not read, so a body of ``[``,
# ``![`` or ``\\[`` stays linear (security-review on #2896). A longer or
# nested text leaves its ``](`` unread, and an unread ``](`` is refused below.
_TEXT = r"(?:\\[\s\S]|`[^`\r\n]{0,200}`|[^\[\]\\]){0,1000}+"
# ``![alt](src "title")`` and ``![alt](<src>)``; group 1 is the closing ``]``,
# group 2 the source (the first token after the paren).
_IMAGE_RE = re.compile(r"(?<!\\)!\[" + _TEXT + r"(\])\(\s{0,20}<?([^\s)>]{0,2048})")
# ``[text](href)`` not preceded by ``!`` (that is an image, checked above).
_LINK_RE = re.compile(r"(?<![!\\])\[" + _TEXT + r"(\])\(\s{0,20}<?([^\s)>]{0,2048})")
_CLOSE_PAREN_RE = re.compile(r"\]\(")
# ``<scheme:...>`` autolinks (CommonMark: a 2-32 character scheme). The target
# stops at whitespace or ``<``, so the scan stays linear without a length cap.
_AUTOLINK_RE = re.compile(r"<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*)>")
# Forms a regex cannot judge, refused outright rather than parsed: a reference
# definition (``[r]: javascript:...``), a reference-style use (``][``), nested
# brackets before a destination (``[[x]](...)``), and an entity or backslash
# opening a destination (``](&#106;avascript:``).
#
# A definition opens a line after any run of container markers: indentation,
# ``>``, a bullet, or an ordered-list number with its ``.`` or ``)``. The run
# has no length bound, because nesting has none: ``>`` thirteen times, or a
# seven-deep list, still holds a definition the renderer reads. It is
# possessive and cannot hold a ``[``, so each line is read once. With every
# definition refused, a shortcut (``[r]``) or reference-style (``![r]``) use
# has nothing to resolve to, which is why no other check reads those forms.
_AMBIGUOUS_RE = re.compile(
    r"(?m)^[ \t>*+\-\d.)]*+\[(?:\\[\s\S]|[^\[\]\\]){1,1000}+\]:"
    r"|\]\s{0,20}\["
    r"|\]\]\("
    r"|\]\(\s{0,20}<?[&\\]"
)
# A description reads reference definitions instead of refusing them (#3268):
# integrations wrote plain text such as ``[Note]: call Bob`` or ``a[i][j]``
# through the API before descriptions were checked, and 1.2 accepted it. The
# line start is the one ``_AMBIGUOUS_RE`` reads (any depth of container
# markers); group 1 is the target, which may sit on the next line after ``>``
# or spaces. A ``<`` that does not close is no destination, so it reads as
# empty here, and so does a definition with nothing after the colon.
_DEFINITION_RE = re.compile(
    r"(?m)^[ \t>*+\-\d.)]*+\[(?:\\[\s\S]|[^\[\]\\]){1,1000}+\]:[ \t]*+(?:\n[ \t>]*+)?"
    r"(<[^<>\n]{0,2048}>|[^\s<]{0,2048})"
)
# With every definition vetted, only the entity or backslash that opens an
# inline destination is still a form a regex cannot judge in a description.
_DESCRIPTION_AMBIGUOUS_RE = re.compile(r"\]\(\s{0,20}<?[&\\]")
_IMAGE_OPEN_RE = re.compile(r"(?<!\\)!\[")
# Raw HTML: an open or close tag (a tag name followed by whitespace, ``/`` or
# ``>``), a comment, a declaration, CDATA or a processing instruction. Comments
# are text with Markdown, never HTML, and other readers of the body (email,
# extensions) may not sanitize it. ``<https://x>`` is an autolink, not HTML: a
# ``:`` never follows a tag name.
_RAW_HTML = r"</?[A-Za-z][A-Za-z0-9-]*(?=[\s/>])|<(?:!--|!\[CDATA\[|![A-Za-z]|\?)"
# One left-to-right pass for HTML, skipping what CommonMark reads first: a
# backslash escape (not ``\<``, which a non-Markdown reader still sees as a
# tag), an autolink, and a code span opened by a backtick run.
_INLINE_SCAN_RE = re.compile(
    r"(?P<esc>\\[^<])|(?P<auto><[a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*>)|(?P<html>" + _RAW_HTML + r")|(?P<ticks>`+)"
)
# A fence opens only at column 0: an indented one can belong to a list item
# that ends on the next unindented line, and what follows is then not code.
_FENCE_OPEN_RE = re.compile(r"(`{3,})[^`\n]*$|(~{3,}).*$")
_BACKTICK_RUN_RE = re.compile(r"`+")
# Longer bodies are not scanned (a comment is capped at 10,000 characters and a
# description at 50,000 by their serializers); refused as ambiguous instead.
_MAX_SCAN = 60_000

_LINE_END_RE = re.compile(r"\r\n?")
# Raw tags a description may not hold even though it may hold HTML (#3268): the
# ones that load or link to something, script, form controls and the parsing-mode
# tags (template, xmp, math, noscript) a sanitizer bypass starts from. The color
# spans the editor writes never match. Code is skipped only in a description
# with no raw HTML outside code (see ``_description_has_tag``).
_DESCRIPTION_TAG_RE = re.compile(
    r"<(?:a|img|image|area|iframe|frame|embed|object|svg|video|audio|source|picture|link|base|form|script|style|meta"
    r"|input|button|textarea|select|dialog|template|xmp|math|noscript)(?=[\s/>])",
    re.IGNORECASE,
)

_ATTACHMENT_SRC_RE = re.compile(r"^attachment:(?:[1-9][0-9]{0,18}|missing)$")
_SCHEME_RE = re.compile(r"^([a-zA-Z][a-zA-Z0-9+.-]*):")
_LINK_SCHEMES = frozenset({"http", "https", "mailto"})


def _unix_lines(body: str) -> str:
    """``body`` with every CommonMark line ending written as ``\\n``.

    The renderer ends a line at ``\\r\\n`` and at a bare ``\\r`` too. The checks
    below find line starts and fences by ``\\n``, so without this a definition
    or a closing fence after a bare ``\\r`` would be read as the middle of a
    line. Only the scanned copy changes; the stored body keeps its bytes.
    """
    return _LINE_END_RE.sub("\n", body)


def _code_span_end(line: str, start: int, ticks: int) -> int:
    """End of the code span opened at ``line[start]``, or ``-1`` if unclosed.

    Only a span closed on the same line, with no ``|`` inside, counts as code
    here: a span across lines can cross a block boundary, and a GFM table cell
    boundary splits a span. Either way the renderer would not read it as code,
    so it is scanned as text (a conservative refusal at worst).
    """
    pipe = line.find("|", start)
    for run in _BACKTICK_RUN_RE.finditer(line, start):
        if pipe != -1 and run.start() > pipe:
            return -1
        if len(run.group()) == ticks:
            return run.end()
    return -1


def _line_has_raw_html(line: str) -> bool:
    pos = 0
    unclosed = set()  # backtick run lengths with no closer later on the line
    while True:
        m = _INLINE_SCAN_RE.search(line, pos)
        if m is None:
            return False
        if m.group("html"):
            return True
        pos = m.end()
        ticks = m.group("ticks")
        if ticks and len(ticks) not in unclosed:
            end = _code_span_end(line, m.end(), len(ticks))
            if end == -1:
                unclosed.add(len(ticks))
            else:
                pos = end


def _has_raw_html(body: str) -> bool:
    """True when ``body`` holds a raw HTML tag outside code (#2896).

    ``List<String>`` in a code span or a fenced block is code, so it is not
    HTML; ``a <b`` without a tag end is not HTML either.
    """
    fence = None  # (char, length) of the open fence
    # Lines keep their ``\n``, so ``<img`` at a line end is a tag start. Only
    # ``\n`` splits: ``str.splitlines`` would also split on characters that
    # end no Markdown line, and a fence would then open where none does.
    lines = body.split("\n")
    for i, line in enumerate(lines):
        if i < len(lines) - 1:
            line += "\n"
        if fence is not None:
            stripped = line.lstrip(" ")
            if len(line) - len(stripped) <= 3:
                run = len(stripped) - len(stripped.lstrip(fence[0]))
                if run >= fence[1] and not stripped[run:].strip():
                    fence = None
            continue
        opened = _FENCE_OPEN_RE.match(line)
        if opened:
            run = opened.group(1) or opened.group(2)
            fence = (run[0], len(run))
            continue
        if _line_has_raw_html(line):
            return True
    return False


def _description_has_tag(body: str) -> bool:
    """True when a description holds a tag ``_DESCRIPTION_TAG_RE`` refuses.

    A sample such as ``<button>`` in a code span or a fenced block is code, so
    it is skipped, with the same scan comments use (``_has_raw_html``). That
    holds only while there is no raw HTML outside code: an HTML block (a
    ``<div>`` or ``<pre>`` line) makes a later fence plain HTML, and a backtick
    inside a tag's attribute is no code span. So a description with any raw
    HTML outside code (a text color's ``<span>``) is read whole, code included,
    and a refusal there is conservative.
    """
    if _has_raw_html(body):
        return _DESCRIPTION_TAG_RE.search(body) is not None
    return False


def _links_and_images(body: str):
    """``(images, links, unread)``: sources, targets, and whether a ``](`` went unread.

    Every ``](`` in the body opens a destination the renderer may follow. One
    that neither regex read (link text over the bound, nested brackets, a code
    span around a ``]``) is unread, and an unread destination is refused.
    """
    images, links, read = [], [], set()
    for m in _IMAGE_RE.finditer(body):
        images.append(m.group(2))
        read.add(m.start(1))
    for m in _LINK_RE.finditer(body):
        links.append(m.group(2))
        read.add(m.start(1))
    unread = any(m.start() not in read for m in _CLOSE_PAREN_RE.finditer(body))
    return images, links, unread


def _definition_target_refused(target: str) -> bool:
    """True when a reference definition's ``target`` may not be stored (#3268).

    A target a link may name (``http``, ``https``, ``mailto``, or no scheme,
    like an inline link) passes. ``attachment:`` is refused too: a definition
    can be used as a link, where ruling 5 refuses it, and the same-card id
    check reads inline images only. An angle target holding whitespace, and a
    scheme-less one with an entity or backslash before its first ``:``, may
    decode to a scheme the raw text hides, so both are refused.
    """
    if target.startswith("<"):
        target = target[1:-1]
        if any(ch.isspace() for ch in target):
            return True
    match = _SCHEME_RE.match(target)
    if match:
        return match.group(1).lower() not in _LINK_SCHEMES
    head, colon, _ = target.partition(":")
    return bool(colon) and ("&" in head or "\\" in head)


def _description_reference_errors(body: str) -> list[str]:
    """Reasons a description's reference definitions are refused, or ``[]``.

    Every definition is vetted, so a reference-style link (``[x][r]``,
    ``[r]``) can only reach a target an inline link could. An image can only
    show ``attachment:`` and no definition may name one, so with any
    definition present every ``![`` must open an inline image the checks
    read: a reference-style image would otherwise load a remote file.
    """
    targets = [m.group(1) for m in _DEFINITION_RE.finditer(body)]
    if not targets:
        return []
    if any(_definition_target_refused(t) for t in targets):
        return ["Links must start with http://, https:// or mailto:."]
    inline = {m.start() for m in _IMAGE_RE.finditer(body)}
    if any(m.start() not in inline for m in _IMAGE_OPEN_RE.finditer(body)):
        return ["Images can only show a file attached to this card."]
    return []


def markdown_body_errors(body: str, *, allow_raw_html: bool = False) -> list[str]:
    """Return the reasons ``body`` is refused as rich Markdown, or ``[]``.

    ``allow_raw_html`` is for card descriptions only (#3268): the description
    editor stores text colors as ``<span style="color: ...">``, and the
    description renderer keeps raw HTML through ``rehype-sanitize``, so refusing
    HTML there would refuse every colored description. Links and images are
    still held to the same rules as a comment, except that bracket text and
    reference definitions are read rather than refused: plain text such as
    ``a[i][j]`` or ``[Note]: call Bob`` saved through the API before 1.3.
    """
    ambiguous = ["Use the editor's Link and Image buttons; reference-style links and HTML are not allowed."]
    if len(body) > _MAX_SCAN:
        return ambiguous
    body = _unix_lines(body)
    if allow_raw_html:
        # A description vets definitions rather than refusing every bracket
        # form a comment refuses (#3268, see ``_DEFINITION_RE``).
        if _DESCRIPTION_AMBIGUOUS_RE.search(body):
            return ambiguous
        reference_errors = _description_reference_errors(body)
        if reference_errors:
            return reference_errors
    elif _AMBIGUOUS_RE.search(body):
        return ambiguous
    images, links, unread = _links_and_images(body)
    if unread:
        return ambiguous
    errors = []
    for src in images:
        if not _ATTACHMENT_SRC_RE.match(src):
            errors.append("Images can only show a file attached to this card.")
            break
    for href in links + _AUTOLINK_RE.findall(body):
        match = _SCHEME_RE.match(href)
        # A scheme-less target (``#top``, ``page``) is not a link anywhere the
        # renderer can follow; only a named scheme outside the list is refused.
        if match and match.group(1).lower() not in _LINK_SCHEMES:
            errors.append("Links must start with http://, https:// or mailto:.")
            break
    if allow_raw_html and _description_has_tag(body):
        errors.append("HTML links and images are not allowed; use the editor's Link and Image buttons.")
    elif not allow_raw_html and _has_raw_html(body):
        errors.append("HTML is not allowed; use the editor's Link and Image buttons.")
    return errors


def has_link_or_image(text: str) -> bool:
    """True when ``text`` holds a Markdown link, autolink or image, or raw HTML one.

    The demo refuses these in a card description (#2896, decided 2026-12-05):
    anyone on the internet can write there. Any ``](`` counts, read or not.
    """
    if len(text) > _MAX_SCAN:
        return True
    text = _unix_lines(text)
    return bool(
        _AMBIGUOUS_RE.search(text)
        or _CLOSE_PAREN_RE.search(text)
        or _AUTOLINK_RE.search(text)
        or _has_raw_html(text)
    )


_ATTACHMENT_REF_RE = re.compile(r"(!\[" + _TEXT + r"\]\(\s{0,20}<?)attachment:[1-9][0-9]{0,18}")
_ATTACHMENT_ID_RE = re.compile(r"^attachment:([1-9][0-9]{0,18})$")


def foreign_attachment_ids(body: str, card) -> list[int]:
    """Ids in ``body`` that name no attachment of ``card`` (threat model on #2887).

    ``attachment:<id>`` resolves to a file by id alone, so accepting an id from
    another card would let a writer show (or probe for) a file they cannot
    see. One query for all ids. A missing ``card`` has nothing to match against,
    so every id is foreign (fail closed). ``attachment:missing`` is not an id.

    Only a file uploaded as an inline image (``source`` description or comment)
    counts as this card's (#3268): the upload strips location and camera
    metadata and caps the pixel count for those sources only, so a file added
    under Links and files, which keeps its bytes as uploaded, is never shown
    inline. A design call the issue did not settle; the owner may overrule it.
    """
    from .inline_images import INLINE_SOURCES
    from .models import CardAttachment

    # Only inline image sources resolve a file; the same sources
    # markdown_body_errors vets. A reference-style image (``![r]`` with
    # ``[r]: attachment:<id>``) is not read here because markdown_body_errors
    # refuses it: a comment may hold no definition, and a description no
    # ``attachment:`` definition and no reference-style image beside any
    # definition. Call that first, as comment_body_errors does.
    srcs = (m.group(2) for m in _IMAGE_RE.finditer(body))
    ids = {int(m.group(1)) for m in map(_ATTACHMENT_ID_RE.match, srcs) if m}
    if not ids:
        return []
    if card is None:
        return sorted(ids)
    # ids beyond bigint can never exist; filtering on them would raise.
    candidates = {i for i in ids if i < 2**63}
    found = set(
        CardAttachment.objects.filter(pk__in=candidates, card=card, source__in=INLINE_SOURCES).values_list(
            "pk", flat=True
        )
    )
    return sorted(ids - found)


def comment_body_errors(body: str, card) -> list[str]:
    """Reasons a Markdown comment ``body`` on ``card`` is refused, or ``[]``.

    The form rules first, then the same-card rule for attachment ids, in that
    order: ``foreign_attachment_ids`` reads inline images only and relies on
    the form rules having refused every other way to name a source. One
    function so the serializer and the edit view's re-check under the card lock
    cannot drift apart.
    """
    errors = markdown_body_errors(body)
    if not errors and foreign_attachment_ids(body, card):
        errors = ["Images can only show a file attached to this card."]
    return errors


_ATTACHMENT_REF_ID_RE = re.compile(r"(!\[" + _TEXT + r"\]\(\s{0,20}<?)attachment:(?P<id>[1-9][0-9]{0,18})")


def remap_attachment_refs(body: str, id_map) -> str:
    """The one server-side resolver for imported ``attachment:<id>`` images (#2897).

    Every import path (archive, JSON, Trello, CSV) runs text through this
    (threat model on #2887, item 4). ``id_map`` maps the source file's
    attachment ids *of the same card* to the ids the import just created; any
    id not in it becomes ``attachment:missing``, so an id from the source
    instance never comes to name some other file that happens to have that id
    here. The renderer shows "File not included" for ``attachment:missing``.
    ``None`` or an empty map unmaps every id.
    """
    id_map = id_map or {}

    def _sub(match):
        new_id = id_map.get(int(match.group("id")))
        return f"{match.group(1)}attachment:{new_id if new_id else 'missing'}"

    return _ATTACHMENT_REF_ID_RE.sub(_sub, body)


def description_body_errors(body: str, card) -> list[str]:
    """Reasons a card ``description`` write is refused, or ``[]`` (#3268).

    Every install, not just the demo: once the editor can insert links and
    images, a description is held to the comment rules for those (link schemes,
    ``attachment:`` image sources, the same-card id check), with raw HTML left
    to the renderer's sanitizer (see ``markdown_body_errors``). ``card`` is
    ``None`` on create, and then any attachment id is refused: a card with no
    files yet has none to show.
    """
    errors = markdown_body_errors(body, allow_raw_html=True)
    if not errors and foreign_attachment_ids(body, card):
        errors = ["Images can only show a file attached to this card."]
    return errors


def unmap_attachment_refs(body: str) -> str:
    """Point every ``attachment:<id>`` image at ``attachment:missing``.

    For an import that brings no files: ``remap_attachment_refs`` with no map.
    """
    return remap_attachment_refs(body, None)


# Any ``attachment:<id>``, image or not: the linear fallback for a body over the scan limit.
_ANY_ATTACHMENT_ID_RE = re.compile(r"attachment:[1-9][0-9]{0,18}(?![0-9])")


def imported_description(body):
    """An imported card description with every ``attachment:<id>`` image unmapped (#3268).

    The description renders images like a comment, so an import (CSV, Trello)
    that brings no files must not carry an id that could come to name a
    file uploaded here later (threat model on #2887, item 4). A body over the
    scan limit is not parsed: every ``attachment:<id>`` in it is unmapped,
    image or not. A non-string is returned as is for the caller to handle. The
    JSON/archive import does not use this: it remaps ids through
    ``remap_attachment_refs`` so ids the archive mapped survive (#2897).
    """
    if not isinstance(body, str):
        return body
    if len(body) > _MAX_SCAN:
        return _ANY_ATTACHMENT_ID_RE.sub("attachment:missing", body)
    return unmap_attachment_refs(body)


def imported_comment(body: str, body_format: str | None, id_map=None) -> tuple[str, str]:
    """The ``(body, body_format)`` an imported comment is stored with (#2896).

    ``id_map`` is the card's source-to-new attachment id map of an archive
    import (#2897); without one every image shows "File not included".
    Absent or null is ``plain``. A ``markdown`` body that breaks the rich rules
    (an image that is not an attachment, a ``javascript:`` link) is kept word
    for word but stored as ``plain``, so it shows as text and nothing renders.
    """
    # Over the scan limit it is refused anyway; checked first so the unmap
    # never runs on an unbounded body (bound the attachment-reference scan).
    if body_format != "markdown" or len(body) > _MAX_SCAN:
        return body, "plain"
    body = remap_attachment_refs(body, id_map)
    if markdown_body_errors(body):
        return body, "plain"
    return body, "markdown"
