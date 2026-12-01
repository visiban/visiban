"""Flow metrics split by swimlane, label, or one card custom field (#2265).

Grouping is additive: an endpoint builds its ungrouped payload exactly as it
does without ``group_by``, then one of the ``group_*`` functions here attaches
a top-level ``grouping`` envelope and per-sample group keys. Nothing already in
the payload is changed, so a client that ignores the new keys reads the same
numbers either way.

Every aggregate is the existing pure metric in ``flow_metrics`` re-run on a
sub-flow holding one group's cards. That keeps one definition per number (a
group's p85 is computed exactly like the board's, under the same ADR #1532
sample-size rule) and costs no queries: the only query here is the one that
reads each card's group keys.

Swimlane groups are dated (#2334): a sample counts under the swimlane the card
was in at the moment the sample is dated by, read from the movement history
already loaded (``CardFlow.lane_at``). Counts dated by an instant (a
completion, now) read the swimlane at that instant; a dwell visit, which is
time, reads the swimlane the card was in when it left the column
(``CardFlow.lane_before`` the visit's end), counting the whole stay there. Labels and custom fields keep each card's current value, since their
history is not recorded (#1909).

Parent groups (#2754) are the card's current parent, and only a parent the
viewer can open (:func:`visible_parents`, which reads through
``card_links.parents_for_viewer``, the one parent read, Rule 10). A card whose
parent is on a board the viewer cannot open gets no key at all, exactly like a
card with no parent: it lands in ``excluded`` ("No parent"). A shared "hidden"
key or a hashed id would let group sizes reveal which cards share a hidden
parent (threat model on #2754), so there is none.
"""

import dataclasses

from django.db.models import Min

from boards.models import Card, CardParentLink, CustomFieldDefinition, CustomFieldValue
from boards.services import card_links
from boards.services import flow_metrics as fm

SWIMLANE = "swimlane"
LABEL = "label"
CUSTOM_FIELD = "custom_field"
# Card ids per key query: under SQLite's bound-parameter limit (32766).
_ID_CHUNK = 10_000
PARENT = "parent"
GROUP_BY_CHOICES = (SWIMLANE, LABEL, CUSTOM_FIELD, PARENT)
# The one message for every ``parent_id`` that is not a visible parent here
# (#2754): missing, hidden, not a parent, or a parent of another board's cards.
# It never echoes the id, so the filter is not an oracle for hidden parents.
PARENT_NOT_ON_BOARD = "Not a parent on this board."
# Only types with a small closed set of values make a legible breakdown.
GROUPABLE_FIELD_TYPES = (CustomFieldDefinition.FieldType.DROPDOWN, CustomFieldDefinition.FieldType.CHECKBOX)
# The five categorical chart colors (spec "Chart colors"); the rest is "Other".
MAX_NAMED_GROUPS = 5
# How a checkbox value is stored. "true" sorts first on a tie.
_CHECKBOX_KEYS = ("true", "false")
# The moment a swimlane group is read at (#2334), one per kind of sample:
# completion for cycle time and throughput, now for WIP age, and for dwell the
# swimlane each visit was spent in, just before its end. Other groupings read the card's current value at every anchor.
COMPLETION = "completion"
CURRENT = "current"
VISIT_END = "visit_end"


@dataclasses.dataclass(frozen=True)
class Grouping:
    """Each card's group keys under one ``group_by``, read in one query."""

    by: str
    field_id: int | None
    # card id -> the card's keys (strings). Empty: the card has no group and is
    # counted in ``excluded``.
    keys_by_card: dict
    # key -> display name, or None (checkbox values have no name of their own).
    names: dict
    # key -> tie-break sort value when two groups have as many active cards.
    order: dict
    # Parent grouping only (#2754): the keys of archived parents, labeled "(archived)" by the client.
    archived: frozenset = frozenset()

    def lane_key(self, lane_id):
        """A swimlane id as a group key, or None for one not on the board (deleted, or unmatched on import)."""
        key = str(lane_id)
        return key if key in self.names else None


def visible_parents(board, user, child_ids=None):
    """``{parent id: entry}`` for the parents of this board's cards that ``user`` can open (#2754).

    The one visible-parent resolver: the Parent breakdown, the ``parent_id``
    filter's validation and the parent list (``metrics/parents``) all call it,
    so the menu, the filter and the groups can never disagree about which
    parents exist. Enterprise code may call it but must not replace it.

    Reads through ``card_links.parents_for_viewer``, which resolves the role
    on each parent's board for ``user`` on every call and fails closed: with
    no user, or an anonymous one, every parent is hidden and this returns
    ``{}`` (#1075). A hidden parent is dropped, never returned with a flag.
    Archived parents are included (owner decision 2026-11-29); access is
    unchanged for them. ``child_ids`` narrows the read to those cards (the
    loaded flow's); by default one child per parent on the board, so the read
    does not grow with a parent's children (an entry's fields, ``card_count``
    included, are the parent's, the same whichever child names it). The read
    is the same for every requested ``parent_id``: it is never narrowed to the
    one asked for, so its timing says nothing about hidden parents.

    Each entry is ``{"title", "archived", "parent_name_singular", "board_id", "card_count"}``;
    ``card_count`` is the parent's live children on this board.
    """
    if child_ids is None:
        child_ids = (
            CardParentLink.objects.filter(child__board=board)
            .order_by().values("parent_id").annotate(child=Min("child_id")).values_list("child", flat=True)
        )
    entries = card_links.parents_for_viewer(child_ids, user, known_boards=(board,))
    out = {}
    for entry in entries.values():
        if entry.get("hidden", True):
            continue
        out[entry["id"]] = {
            "title": entry["title"],
            "archived": entry["archived"],
            "parent_name_singular": entry["board_parent_name_singular"],
            "board_id": entry["board_id"],
            # The parent's live children on this board (the filter's "Showing <title> · N cards").
            "card_count": entry["siblings_total"],
        }
    return out


def parent_keys_by_card(board, flow, user):
    """``({card id: (key,)}, visible parents)`` for the flow's cards whose parent ``user`` can open."""
    child_ids = [card.id for card in flow.cards]
    if not child_ids:
        return {}, {}
    entries = card_links.parents_for_viewer(child_ids, user, known_boards=(board,))
    keys, parents = {}, {}
    for child_id, entry in entries.items():
        if entry.get("hidden", True):
            continue
        keys[child_id] = (str(entry["id"]),)
        parents[entry["id"]] = entry
    return keys, parents


def load_grouping(board, flow, by, definition=None, user=None):
    """Read the current group keys of every card the flow was loaded under.

    ADR #1532 "Filters": groups use each card's current labels and field
    value, like the filters do. For a swimlane the current one is recorded
    here, and ``GroupedFlow`` reads the dated one (#2334). ``definition`` is the custom field the
    query serializer already validated against this board; it is not refetched.

    ``user`` is the viewer, read only by the parent grouping (#2754): without
    one every parent is hidden, so every card is ``excluded`` (fails closed).
    """
    if by == PARENT:
        keys_by_card, parents = parent_keys_by_card(board, flow, user)
        names = {str(pk): entry["title"] for pk, entry in parents.items()}
        # Ties are ordered over visible parents only: by title, then id.
        order = {str(pk): (entry["title"].casefold(), pk) for pk, entry in parents.items()}
        archived = frozenset(str(pk) for pk, entry in parents.items() if entry["archived"])
        return Grouping(by, None, keys_by_card, names, order, archived)
    # Only the cards the flow loaded are ever looked up, so only their links and
    # values are read (#2783): reading every card the filter selects cost rows
    # that grow with the board's age, outside the request's movement limit.
    card_ids = [card.id for card in flow.cards]
    chunks = [card_ids[start : start + _ID_CHUNK] for start in range(0, len(card_ids), _ID_CHUNK)]
    keys_by_card = {}
    if by == SWIMLANE:
        lanes = list(board.swimlanes.values_list("id", "name", "position"))
        names = {str(pk): name for pk, name, _ in lanes}
        order = {str(pk): (position, pk) for pk, _, position in lanes}
        for card in flow.cards:
            key = str(card.swimlane_id)
            if key in names:
                keys_by_card[card.id] = (key,)
        return Grouping(by, None, keys_by_card, names, order)
    if by == LABEL:
        rows = (
            row
            for chunk in chunks
            for row in Card.labels.through.objects.filter(card_id__in=chunk, label__board=board).values_list(
                "card_id", "label_id", "label__name",
            )
        )
        names, order, keys = {}, {}, {}
        for card_id, label_id, name in rows:
            key = str(label_id)
            names[key] = name
            order[key] = (name.casefold(), label_id)
            keys.setdefault(card_id, set()).add(key)
        for card_id, card_keys in keys.items():
            keys_by_card[card_id] = tuple(sorted(card_keys, key=order.__getitem__))
        return Grouping(by, None, keys_by_card, names, order)
    if definition.field_type == CustomFieldDefinition.FieldType.CHECKBOX:
        valid = list(_CHECKBOX_KEYS)
        names = {key: None for key in valid}
    else:
        valid = []
        for choice in definition.choices_json:
            if isinstance(choice, str) and choice not in valid:
                valid.append(choice)
        names = {key: key for key in valid}
    order = {key: index for index, key in enumerate(valid)}
    rows = (
        row
        for chunk in chunks
        for row in CustomFieldValue.objects.filter(field_definition=definition, card_id__in=chunk).values_list(
            "card_id", "value",
        )
    )
    for card_id, value in rows:
        # A value that is not (or no longer) a choice has no group: excluded,
        # like a card with no value row at all.
        if value in order:
            keys_by_card[card_id] = (value,)
    return Grouping(by, definition.id, keys_by_card, names, order)


def _is_active(flow, flow_range, card, lanes=None):
    """The card can appear on at least one grouped endpoint for this range.

    ``lanes`` (a set, swimlane grouping only, #2334) collects every swimlane
    the card is active in, each read at the moment its endpoint dates the
    sample: now while in progress, the completion, and, for each closed
    visit, the swimlane it left the column from (``lane_before`` its end). A
    card that finished in one swimlane and moved on ranks both.
    """
    active = False
    # Started and not yet done: a never-started backlog card is a sample on no
    # endpoint, so it must not rank its group.
    if card.is_in_progress(flow.done_uids):
        if lanes is None:
            return True
        active = True
        lanes.add(card.swimlane_id)
    if card.completion_at is not None and (
        flow_range.contains(card.completion_at)
        # Throughput buckets whole UTC days, and on a rolling range the first
        # day starts at midnight, before ``start``: a completion there is a
        # throughput sample that ``contains`` would miss.
        or flow_range.first_day <= flow_range.local_date(card.completion_at) <= flow_range.last_day
    ):
        if lanes is None:
            return True
        active = True
        lanes.add(card.lane_at(card.completion_at))
    for visit in card.visits:
        if visit.end is not None and visit.key not in flow.done_uids and flow_range.contains(visit.end):
            if lanes is None:
                return True
            active = True
            lanes.add(card.lane_before(visit.end))
    return active


@dataclasses.dataclass
class _Slot:
    key: str | None
    name: str | None
    member_keys: list
    cards: list = dataclasses.field(default_factory=list)

    archived: bool | None = None

    def base(self):
        out = {"key": self.key, "name": self.name, "member_keys": list(self.member_keys)}
        if self.archived is not None:
            # Parent grouping only (#2754): additive, absent from every other breakdown.
            out["archived"] = self.archived
        return out


def _rank_groups(flow, flow_range, grouping):
    """``(group keys, most active cards first; uids of the active cards)``. The same whatever the anchor."""
    dated = grouping.by == SWIMLANE
    active = {}
    active_uids = set()
    for card in flow.cards:
        lanes = set() if dated else None
        if _is_active(flow, flow_range, card, lanes):
            active_uids.add(card.uid)
            if dated:
                keys = {grouping.lane_key(lane) for lane in lanes} - {None}
            else:
                keys = grouping.keys_by_card.get(card.id, ())
            for key in keys:
                active[key] = active.get(key, 0) + 1
    return sorted(active, key=lambda key: (-active[key], grouping.order[key])), active_uids


def grouped_flow(flow, flow_range, grouping, anchor):
    """The request's one ``GroupedFlow``, kept on the flow so the sections share it (#2784).

    Only a swimlane group depends on ``anchor`` (#2334): any other grouping has
    exactly one instance, and swimlane has one per anchor over one ranking.
    Readers must not change it.
    """
    if grouping.by != SWIMLANE:
        anchor = CURRENT
    shared = (id(grouping), flow_range.start, flow_range.end)
    key = ("grouped", anchor, *shared)
    if key not in flow.memo:
        ranking = flow.memo.get(("ranking", *shared))
        if ranking is None:
            ranking = flow.memo[("ranking", *shared)] = _rank_groups(flow, flow_range, grouping)
        flow.memo[key] = GroupedFlow(flow, flow_range, grouping, anchor, ranking)
    return flow.memo[key]


class GroupedFlow:
    """The ranked groups, shared by all four endpoints so they agree on order and colors.

    Ranking reads the active cards (in progress: started and not done; first
    completion in the range or on one of its bucketed days; or a visit closed in
    the range), not any one endpoint's samples, so a group keeps its place, and its color, across the charts. A
    group may therefore be listed with size 0 on one endpoint.

    ``anchor`` is the moment the endpoint's samples are dated by, which picks
    a card's swimlane group (#2334). Under ``VISIT_END`` a card that changed
    swimlane can sit in several slots, each holding a copy of the card with
    only the visits that ended from that swimlane (``lane_before`` each end).
    """

    def __init__(self, flow, flow_range, grouping, anchor=CURRENT, ranking=None):
        # A copy with a memo of its own: the request's flow keeps this object in
        # its memo, and pointing back would be a cycle that holds the whole
        # history until the cyclic collector runs (#2784).
        self.flow = dataclasses.replace(flow)
        self.grouping = grouping
        dated = grouping.by == SWIMLANE
        ranked, active_uids = ranking or _rank_groups(flow, flow_range, grouping)
        self.rank = {key: index for index, key in enumerate(ranked)}
        named = ranked if len(ranked) <= MAX_NAMED_GROUPS else ranked[:MAX_NAMED_GROUPS]
        parent = grouping.by == PARENT
        self.slots = [
            _Slot(key, grouping.names[key], [key], archived=(key in grouping.archived) if parent else None)
            for key in named
        ]
        if len(ranked) > len(named):
            self.slots.append(_Slot(None, None, ranked[len(named):], archived=False if parent else None))
        slot_of_key = {key: index for index, slot in enumerate(self.slots) for key in slot.member_keys}
        self.slot_of_key = slot_of_key
        self.excluded_cards = []
        # True when some card in the flow sits in two or more groups (labels), so
        # group sizes can add up to more than an endpoint's ungrouped total. It is
        # computed over the cards active in the range (the ones ranked above), not
        # the board's whole history and not per endpoint (#2297).
        self.overlapping = False
        self.slots_by_uid = {}
        self.keys_by_uid = {}
        for card in flow.cards:
            if dated and anchor == VISIT_END:
                self._split_visits(card)
                continue
            if dated:
                moment = card.completion_at if anchor == COMPLETION else None
                card_keys = (grouping.lane_key(card.lane_at(moment)),)
            else:
                card_keys = grouping.keys_by_card.get(card.id, ())
            keys = [k for k in card_keys if k in slot_of_key]
            keys.sort(key=self.rank.__getitem__)
            # A card lands once in each slot: a card whose several labels all
            # collapse into "Other" counts once there.
            slots = sorted({slot_of_key[k] for k in keys})
            self.keys_by_uid[card.uid] = keys
            self.slots_by_uid[card.uid] = slots
            # A swimlane sample sits in exactly one swimlane, whatever the card's
            # history (#2334), so swimlane groups never overlap.
            if not dated and card.uid in active_uids and len(slots) > 1:
                self.overlapping = True
            if not slots:
                self.excluded_cards.append(card)
            for index in slots:
                self.slots[index].cards.append(card)

    def _split_visits(self, card):
        """Put each of the card's visits in the slot of the swimlane the card left the column from (#2334).

        A closed visit reads ``lane_before`` its end: the swimlane the card left
        the column from, even when the move that ended the visit also changed
        swimlane, since the stay counts under the first one. A swimlane change during
        the stay moves the whole stay to the later swimlane.

        Dwell reads only a card's uid, reopens and visits, so a copy holding a
        subset of the visits measures exactly those. An open visit ends now,
        in the current swimlane. A visit in a swimlane no longer on the board
        goes to the excluded copy, never to the current swimlane.
        """
        by_slot, keys = {}, set()
        for visit in card.visits:
            key = self.grouping.lane_key(card.lane_before(visit.end))
            index = self.slot_of_key.get(key)
            if index is not None:
                keys.add(key)
            by_slot.setdefault(index, []).append(visit)
        self.keys_by_uid[card.uid] = sorted(keys, key=self.rank.__getitem__)
        self.slots_by_uid[card.uid] = sorted(index for index in by_slot if index is not None)
        for index, visits in by_slot.items():
            copy = dataclasses.replace(card, visits=visits)
            if index is None:
                self.excluded_cards.append(copy)
            else:
                self.slots[index].cards.append(copy)

    def sub_flow(self, cards):
        return dataclasses.replace(self.flow, cards=cards)

    def per_slot(self, metric):
        """``metric(sub_flow)`` for each slot, then for the cards with no group."""
        return [metric(self.sub_flow(slot.cards)) for slot in self.slots], metric(self.sub_flow(self.excluded_cards))

    def envelope(self, groups, excluded):
        return {
            "by": self.grouping.by,
            "field_id": self.grouping.field_id,
            "excluded": excluded,
            "overlapping": self.overlapping,
            "groups": groups,
        }


def group_cycle_time(payload, flow, flow_range, grouping):
    grouped = grouped_flow(flow, flow_range, grouping, COMPLETION)
    results, rest = grouped.per_slot(lambda sub: fm.cycle_time(sub, flow_range))
    lead = payload.get("lead_time")
    # Lead time (#2756) is dated by the same first completion, so it shares the slots.
    leads = grouped.per_slot(lambda sub: fm.lead_time(sub, flow_range))[0] if lead is not None else None
    for sample in (*payload["samples"], *(lead["samples"] if lead is not None else ())):
        sample["group_keys"] = list(grouped.keys_by_uid.get(sample["card_uid"], []))
    groups = [
        {**slot.base(), "sample_size": result["sample_size"], "percentiles": result["percentiles"]}
        for slot, result in zip(grouped.slots, results)
    ]
    if leads is not None:
        for group, result in zip(groups, leads):
            group["lead_time"] = {"sample_size": result["sample_size"], "percentiles": result["percentiles"]}
    payload["grouping"] = grouped.envelope(groups, rest["sample_size"])
    # Additive (#2754): the ungrouped cards' percentiles, under the same sample-size
    # rule, so the Parent breakdown can draw "No initiative" as a bar of its own.
    payload["grouping"]["excluded_percentiles"] = rest["percentiles"]
    return payload


def group_throughput(payload, flow, flow_range, grouping, period):
    grouped = grouped_flow(flow, flow_range, grouping, COMPLETION)
    results, rest = grouped.per_slot(lambda sub: fm.throughput(sub, flow_range, period))
    for index, sample in enumerate(payload["samples"]):
        sample["by_group"] = [
            {
                "key": slot.key,
                "count": result["samples"][index]["count"],
                "card_uids": result["samples"][index]["card_uids"],
            }
            for slot, result in zip(grouped.slots, results)
        ]
    payload["grouping"] = grouped.envelope(
        [
            {**slot.base(), "total": result["total"], "median": result["median"]}
            for slot, result in zip(grouped.slots, results)
        ],
        rest["total"],
    )
    return payload


def group_wip_age(payload, flow, flow_range, grouping):
    # age() is not re-run per group: it queries the blocked cards. The samples
    # are already the in-progress cards, so each group's size is a count.
    grouped = grouped_flow(flow, flow_range, grouping, CURRENT)
    sizes = [0] * len(grouped.slots)
    excluded = 0
    for sample in payload["samples"]:
        uid = sample["card_uid"]
        sample["group_keys"] = list(grouped.keys_by_uid.get(uid, []))
        slots = grouped.slots_by_uid.get(uid, [])
        if not slots:
            excluded += 1
        for index in slots:
            sizes[index] += 1
    payload["grouping"] = grouped.envelope(
        [{**slot.base(), "sample_size": size} for slot, size in zip(grouped.slots, sizes)], excluded,
    )
    return payload


def group_dwell(payload, flow, flow_range, grouping):
    grouped = grouped_flow(flow, flow_range, grouping, VISIT_END)
    results, rest = grouped.per_slot(lambda sub: fm.column_dwell(sub, flow_range))
    payload["grouping"] = grouped.envelope(
        [
            {**slot.base(), "sample_size": result["sample_size"], "columns": result["columns"]}
            for slot, result in zip(grouped.slots, results)
        ],
        rest["sample_size"],
    )
    return payload
