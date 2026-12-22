"""Bound what an uploaded JSON file can expand to, before it is parsed (#3344).

``json.loads`` builds the whole object tree in one call, so the per-kind caps
an importer applies (cards, rows, labels) can only run once that memory is
already in use. A byte limit alone does not bound the tree either: small
values cost many times their size in the file. The checks here count tokens in
the raw bytes instead and build nothing.
"""

import re

# A whole string, or one structural byte. The closing quote is optional so an
# unterminated string is consumed to the end of the input in one match instead
# of being retried from every quote inside it.
_TOKEN_RE = re.compile(rb'"[^"]*"?|[{\[,]')


def exceeds_json_limits(
    raw: bytes, *, max_containers: int, max_separators: int | None = None
) -> bool:
    """Whether *raw* holds more JSON containers or separators than allowed.

    Containers are objects and arrays (``{`` and ``[``). Separators are the
    commas between values, so together the two bound every value in the file;
    *max_separators* ``None`` leaves them unchecked.

    The plain byte count over-counts characters inside strings, so it can only
    clear a file. When it does not, the count is repeated without the strings:
    a board whose descriptions are full of brackets and commas is not refused
    for its text. That pass stops as soon as a limit is passed.
    """
    containers = raw.count(b"{") + raw.count(b"[")
    if containers <= max_containers and (
        max_separators is None or raw.count(b",") <= max_separators
    ):
        return False

    # In valid JSON every string belongs to a value, or is the key of one, so
    # the token total has a ceiling too. It keeps a malformed file of nothing
    # but quotes from being walked to its end.
    max_tokens = None
    if max_separators is not None:
        max_tokens = 3 * (max_containers + max_separators) + 1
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
