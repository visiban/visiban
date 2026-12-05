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

Child cards are not a key here: that switch *is* ``Board.cards_can_have_children``
(#2208, #2446) with its own turn-off rules, and the settings UI links to it.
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


def default_card_sections():
    """Every section on: the behavior of every board before #2891."""
    return {key: True for key in CARD_SECTION_KEYS}


def normalize_card_sections(value):
    """The full switch map for a stored value, every missing or non-boolean key on.

    Absent input (``None``, not a dict) is all-on, never all-off: hiding is the
    opt-in, so a malformed or missing value can only ever show more.
    """
    out = default_card_sections()
    if isinstance(value, dict):
        for key in CARD_SECTION_KEYS:
            if isinstance(value.get(key), bool):
                out[key] = value[key]
    return out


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
