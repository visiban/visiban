"""Which sub-column of a column counts as waiting (#3493).

A module of its own that imports nothing, so the flow service and the MCP tools
can both read the rule. ``card_signals.is_waiting`` is unrelated: it is a card's
"Waiting until" date (#1842).
"""


def wait_sub_column_index(count, last_sub_column_is_work):
    """Index of the sub-column whose time is wait, or None when none is.

    The only place that decides it. #1102 counts the last sub-column as wait; a
    column can say its last step is work, and then all its time is work.
    ``count`` is how many sub-columns the column has now (below 2 it is not split).
    """
    if count < 2 or last_sub_column_is_work:
        return None
    return count - 1
