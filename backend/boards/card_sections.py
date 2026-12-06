"""Per-board card section switches (#2891, slice 5a of #2887).

A board admin chooses which card sections the board uses. The switches are
**display only**: turning one off hides the section on the card face, the
summary and the opened card, and never deletes, refuses or rewrites a value.
The API keeps returning and accepting every card value, export carries them,
notifications and lane health are unchanged, and signals (Overdue, Due soon,
Blocked) still derive from the stored system fields.

Stored as one JSON object on ``Board.card_sections`` with fixed boolean keys.
A key that is missing from the stored object (a row written before a key was
added, or an older pod's partial write) reads as on, so the absent case is the
safe, pre-#2891 behavior: every section shows.

``child_cards`` is a **read-only mirror** of ``Board.cards_can_have_children``
(#2208, #2446; owner ruling 2026-12-05): the key is in every response and always
equals that setting. It is derived on read, never stored, and never read from
the stored JSON or an import file. A write may send it back only with the
effective value (so a client can PATCH the map it read); a different value is a
400, since the setting has its own turn-off rules and is changed through
``cards_can_have_children``.
"""

CARD_SECTION_KEYS = (
    "priority",
    "due_date",
    "weight",
    "checklist",
    "child_cards",
    "relations",
    "pull_requests",
    "dimensions",
)


# The keys ``Board.card_sections`` stores: every key but the derived mirror.
STORED_CARD_SECTION_KEYS = tuple(key for key in CARD_SECTION_KEYS if key != "child_cards")


def default_card_sections():
    """Every stored section on: the behavior of every board before #2891."""
    return {key: True for key in STORED_CARD_SECTION_KEYS}


def stored_card_sections(value):
    """The stored switch map for ``value``, every missing or non-boolean key on.

    Absent input (``None``, not a dict) is all-on, never all-off: hiding is the
    opt-in, so a malformed or missing value can only ever show more. A
    ``child_cards`` key in ``value`` is dropped: it is never stored.
    """
    out = default_card_sections()
    if isinstance(value, dict):
        for key in STORED_CARD_SECTION_KEYS:
            if isinstance(value.get(key), bool):
                out[key] = value[key]
    return out


def normalize_card_sections(value, *, child_cards):
    """The full eight-key map the API renders for a stored ``value``.

    ``child_cards`` is the board's ``cards_can_have_children``; any
    ``child_cards`` in the stored JSON is ignored (read-only mirror).
    """
    return {**stored_card_sections(value), "child_cards": bool(child_cards)}


def board_card_sections(board):
    """The full map for ``board`` (stored switches plus the derived mirror)."""
    return normalize_card_sections(board.card_sections, child_cards=board.cards_can_have_children)


CHILD_CARDS_MIRROR_MSG = (
    "child_cards mirrors cards_can_have_children and cannot be set here. "
    "Change cards_can_have_children (Board settings, Child cards) instead."
)


def card_sections_error(value):
    """Why ``value`` is not a valid (partial) switch map, or None.

    The rule the API write and JSON import share: an object whose keys are
    known section names and whose values are JSON booleans. ``"true"``, ``1``
    and ``null`` are refused rather than coerced, so a typo cannot silently
    turn a section off.
    """
    if not isinstance(value, dict):
        return "must be an object of card section switches."
    unknown = sorted(str(k) for k in value if k not in CARD_SECTION_KEYS)
    if unknown:
        # Bounded: the keys come from the client (an import file is not run
        # through StrictJSONParser), so echo at most a few, each truncated.
        shown = ", ".join(k[:40] for k in unknown[:5]) + (", ..." if len(unknown) > 5 else "")
        return f"unknown card section(s): {shown}. Known: {', '.join(CARD_SECTION_KEYS)}."
    bad = sorted(k for k, v in value.items() if not isinstance(v, bool))
    if bad:
        return f"must be true or false: {', '.join(bad)}."
    return None
