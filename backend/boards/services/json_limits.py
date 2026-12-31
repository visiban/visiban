"""Bound what an uploaded JSON file can expand to, before it is parsed (#3344).

``json.loads`` builds the whole object tree in one call, so the per-kind caps
an importer applies (cards, rows, labels) can only run once that memory is
already in use. A byte limit alone does not bound the tree either: small
values cost many times their size in the file. The checks here count tokens in
the raw bytes instead and build nothing.

Text needs its own bound. Python stores a string at 1, 2 or 4 bytes per
character, set by its widest one, and the whole file is one string while it is
parsed, so one emoji makes every character of the file take 4 bytes.
"""

import re

# A whole string, or one structural byte. The closing quote is optional so an
# unterminated string is consumed to the end of the input in one match instead
# of being retried from every quote inside it.
_TOKEN_RE = re.compile(rb'"[^"]*"?|[{\[,]')
_STRING_RE = re.compile(rb'"[^"]*"?')

_CONTINUATION_BYTES = bytes(range(0x80, 0xC0))
# UTF-8 lead bytes of the characters that need 4 bytes (U+10000 up) and more
# than 1 byte (U+0100 up), then the ``\u`` escapes for the same characters.
_WIDE_4_RE = re.compile(rb"[\xf0-\xff]")
_WIDE_2_RE = re.compile(rb"[\xc4-\xff]")
_ESCAPED_4_RE = re.compile(rb"\\u[dD][89abAB]")
_ESCAPED_2_RE = re.compile(rb"\\u(?!00)")


def exceeds_json_limits(
    raw: bytes, *, max_containers: int, max_separators: int | None = None
) -> bool:
    """Whether *raw* holds more JSON containers or separators than allowed.

    Containers are objects and arrays (``{`` and ``[``). Separators are the
    commas between values, so together the two bound every value in the file;
    *max_separators* ``None`` leaves them unchecked.

    With *max_separators* set, the strings are bounded too. In valid JSON every
    string is a value or the key of one, so a file within the two limits cannot
    hold more tokens than ``max_tokens`` below; one that does is malformed and
    is refused like a file over a limit.

    The plain byte counts include characters inside strings, so they can only
    clear a file: its containers, separators and quotes (two per string) must
    all be within bounds. Otherwise the count is repeated without the strings:
    a board whose descriptions are full of brackets, commas and quotes is not
    refused for its text. That pass stops as soon as a limit is passed.
    """
    max_tokens = None
    if max_separators is not None:
        max_tokens = 3 * (max_containers + max_separators) + 1
    containers = raw.count(b"{") + raw.count(b"[")
    if containers <= max_containers and (
        max_separators is None
        or (raw.count(b",") <= max_separators and raw.count(b'"') <= 2 * max_tokens)
    ):
        return False

    containers = separators = tokens = 0
    # With escape pairs gone, every remaining quote opens or closes a string.
    for match in _TOKEN_RE.finditer(raw.replace(b"\\\\", b"").replace(b'\\"', b"")):
        tokens += 1
        first = match.group()[:1]
        if first == b",":
            separators += 1
            if max_separators is not None and separators > max_separators:
                return True
        elif first != b'"':
            containers += 1
            if containers > max_containers:
                return True
        if max_tokens is not None and tokens > max_tokens:
            return True
    return False


def _character_bytes(raw: bytes, *, escapes: bool) -> int:
    """Bytes per character of *raw* once decoded; with *escapes*, once parsed too."""
    ascii_only = raw.isascii()
    if not ascii_only and _WIDE_4_RE.search(raw):
        return 4
    has_escapes = escapes and b"\\u" in raw
    if has_escapes and _ESCAPED_4_RE.search(raw):
        return 4
    if not ascii_only and _WIDE_2_RE.search(raw):
        return 2
    if has_escapes and _ESCAPED_2_RE.search(raw):
        return 2
    return 1


def _character_count(raw: bytes) -> int:
    return len(raw) if raw.isascii() else len(raw.translate(None, _CONTINUATION_BYTES))


def exceeds_text_limit(raw: bytes, *, max_bytes: int) -> bool:
    """Whether the text of *raw* would take more than *max_bytes* to parse (#3344).

    Adds up the decoded file and the strings parsed out of it, which are in
    memory together. As above, a cheap ceiling clears nearly every file: all of
    its characters at the widest size any of them needs. Only a file over that
    is measured string by string, because a parsed string is as wide as its own
    widest character, not the file's: an emoji in one card's description
    does not widen the others.

    Run it after ``exceeds_json_limits`` with *max_separators* set, which bounds
    how many strings there are to measure.
    """
    characters = _character_count(raw)
    decoded = characters * _character_bytes(raw, escapes=False)
    if decoded + characters * _character_bytes(raw, escapes=True) <= max_bytes:
        return False
    total = decoded
    # One byte for each of these escapes, so that the quotes left all open or
    # close a string and every character is still counted.
    for match in _STRING_RE.finditer(raw.replace(b"\\\\", b"_").replace(b'\\"', b"_")):
        if total > max_bytes:
            return True
        string = match.group()
        # The escapes left are two bytes for one character, or six (``\uXXXX``).
        length = _character_count(string) - string.count(b"\\") - 4 * string.count(b"\\u")
        total += length * _character_bytes(string, escapes=True)
    return total > max_bytes
