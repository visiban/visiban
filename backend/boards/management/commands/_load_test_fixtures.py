"""Load-test fixture builders that sit beside ``seed_demo_data`` (#2430, #2424).

Two shapes the nightly load test could not see before:

* an **aged** board (#2430): the same active cards plus years of archived
  history. Analytics breaks on board *age*, not on the nightly fixture's shape
  (2026-11-20 stress run: the same 2.4k active cards cost 8-10x more per
  ``metrics/*`` request with three years of archived cards behind them);
* a **linked** child board (#2424): cards that each have a parent on one of
  several parent boards, so ``Card.parent``'s role batch runs.

Both belong to a dedicated user (``LOAD_TEST_ANALYTICS_USERNAME``) and to
boards only that user can open. The committed p95 budgets for the existing
scenarios were derived without these boards, and ``card_search`` as ``demo2``
or ``demo3`` filters on the viewer's accessible board ids, so giving either of
them access would change a gated plan. Keeping the fixtures on their own
account means what viewers can see is unchanged. Row counts still grow
(``cards`` from about 4k to about 16.5k, movements about 5x, when the aged
fixture is on; about 67.5k with the linked and children-view fixtures, #2538), which can shift query plans and timings for the existing gated
scenarios, so their budgets may move: expected, not proven (#1810 did the same
to the cards table).

The isolation guarantee is about board ACCESS (memberships and ownership), not
authorship: ``seed_demo_data._create_cards`` still makes demo1-5 the assignees
and creators of the aged board's cards, and archived copies inherit
``assignee_id``. No scenario filters by assignee or author; the test suite pins
this so a change is deliberate.

Block history (#2783): every ``_BLOCKED_COPY_EVERY``-th archived copy gets one
closed ``CardBlock`` inside its own lifetime, so the block reads
(``metrics/blocked/``, overview, summary) face rows that grow with the board's
age. The live cards get none. Known limit: ``blocked_at`` / ``due_date`` on the
copied cards themselves are not shifted.
"""

import datetime

from django.contrib.auth import get_user_model
from django.db import transaction
from django.utils import timezone

from boards.broadcast import EVT_CARD_UPDATED, persist_board_event
from boards.models import (
    Board,
    BoardMembership,
    Card,
    CardBlock,
    ComputedValueDefinition,
    CustomFieldDefinition,
    CustomFieldValue,
    Label,
    CardGateTransition,
    CardMovement,
    CardDimensionPlan,
    CardParentLink,
    CardRelation,
    Column,
    ColumnEntryRequirement,
    SubColumn,
    Swimlane,
    SwimlaneTrackException,
)
from boards.services.card_links import CHILDREN_PER_PARENT_LIMIT, link_allowed
from groups.models import Group, GroupMembership

LOAD_TEST_ANALYTICS_USERNAME = "loadtest_analytics"
LOAD_TEST_AGED_BOARD_NAME = "Visiban Load Test Aged Board"
LOAD_TEST_LINKED_BOARD_NAME = "Visiban Load Test Linked Board"
LOAD_TEST_PARENT_BOARD_PREFIX = "Visiban Load Test Parent Board"
#: #2538: the parent-tier board Children mode reads, and its child board.
LOAD_TEST_CHILDREN_VIEW_BOARD_NAME = "Visiban Load Test Children View Board"
LOAD_TEST_CHILDREN_VIEW_CHILD_BOARD_NAME = "Visiban Load Test Children View Child Board"
#: #2858: the board ``computed_values_results`` reads: 5,000 live cards and the most computed-value
#: swimlane values a board may have (``ComputedValueDefinition.MAX_PER_BOARD``, 8), plus
#: ``COMPUTED_VALUES_SUMMARY_WIDGETS`` Summary widgets (#2664) that ``computed_values_summary_results``
#: reads with ``?placement=summary``. Each scenario reads one placement, as the web app does.
LOAD_TEST_COMPUTED_VALUES_BOARD_NAME = "Visiban Load Test Computed Values Board"
LOAD_TEST_SHARE_LINK_BOARD_NAME = "Visiban Load Test Share Link Board"
LOAD_TEST_READS_BOARD_NAME = "Visiban Load Test Reads Board"
LOAD_TEST_DEPARTED_USERNAME = "loadtest_departed"
READS_CARDS = 1000
READS_RELATIONS = 600  # over BOARD_RELATIONS_LIMIT, so the read is truncated
READS_EVENTS = 5000
READS_UNASSIGNABLE_CARDS = 400
#: #2745: the dimension matrix boards, 2,000 and 500 cards (the #2652 acceptance size) x 12 dimensions.
LOAD_TEST_DIMENSION_MATRIX_BOARD_NAME = "Visiban Load Test Dimension Matrix Board"
LOAD_TEST_DIMENSION_MATRIX_SMALL_BOARD_NAME = "Visiban Load Test Dimension Matrix 500 Board"
# #3054: the public share read of a 500-card board; every card sits in an open column and has movement history.
SHARE_LINK_CARDS = 500
DIMENSION_MATRIX_CARDS = 2000
DIMENSION_MATRIX_SMALL_CARDS = 500
DIMENSION_MATRIX_FIELDS = 12
DIMENSION_MATRIX_LANES = 10
DIMENSION_MATRIX_CHOICES = ("Pending", "In review", "Approved", "Skip")
COMPUTED_VALUES_CARDS = 5000
COMPUTED_VALUES_LANES = 10
#: #2664: one widget per grouping (column/sum, swimlane/count, dropdown field/average).
COMPUTED_VALUES_SUMMARY_WIDGETS = 3
COMPUTED_VALUES_REGIONS = ("North", "South", "East", "West")

#: #3148: the groups ``move_preview`` reads. Source holds the movers' memberships; Group (under
#: Source) and Subgroup (under Group) hold the boards; Target is where the preview moves Group to,
#: so every mover loses access and their open cards are counted.
LOAD_TEST_MOVE_SOURCE_GROUP_NAME = "Visiban Load Test Move Source"
LOAD_TEST_MOVE_GROUP_NAME = "Visiban Load Test Move Group"
LOAD_TEST_MOVE_SUBGROUP_NAME = "Visiban Load Test Move Subgroup"
LOAD_TEST_MOVE_TARGET_GROUP_NAME = "Visiban Load Test Move Target"
LOAD_TEST_MOVE_BOARD_PREFIX = "Visiban Load Test Move Board"
LOAD_TEST_MOVE_USER_PREFIX = "loadtest_mover_"
#: Module constants so a test can shrink them; the command reads them at call time.
MOVE_PREVIEW_BOARDS = 4
MOVE_PREVIEW_CARDS_PER_BOARD = 2500
MOVE_PREVIEW_MOVERS = 20

#: Gap between archived generations. A generation is the board's active cards
#: copied back in time, so N generations at this spacing is a board that has
#: run roughly N quarters at the same throughput (the #2430 stress-run method).
GENERATION_SPACING_DAYS = 90

#: #2424 / the #1104 threat model's perf-bench case: a 500-card child board,
#: every card linked to a parent on one of 5 parent boards.
LINKED_CHILD_CARDS = 500
LINKED_PARENT_BOARDS = 5
LINKED_PARENTS_PER_BOARD = 5

#: #2538: ``children-view`` recomputes every live parent link on the board per page, so its
#: cost is parents x children. At least 500 parents with about 100 children each (the per-parent
#: cap), spread over 5 lanes. Module constants so a test can shrink them; the command reads
#: them at call time.
CHILDREN_VIEW_PARENTS = 500
CHILDREN_VIEW_CHILDREN_PER_PARENT = CHILDREN_PER_PARENT_LIMIT
CHILDREN_VIEW_LANES = 5

#: #2405: the gated stage on the load-test board. Three sub-columns make two gates.
GATE_STAGE_COLUMN_INDEX = 2  # "Doing"
GATE_SUB_COLUMN_NAMES = ("Build", "Test", "Ready")

_BULK_BATCH = 2000

#: #3503: ``GET cards/dimension-plans/mine/`` for a user who owns many checks. Its own account and
#: boards, so no other scenario's data or access changes. Module constants so a test can shrink
#: them; the command reads them at call time.
LOAD_TEST_CHECKS_USERNAME = "loadtest_checks"
LOAD_TEST_OWNED_CHECKS_BOARD_PREFIX = "Visiban Load Test Owned Checks Board"
OWNED_CHECKS_BOARDS = 4
OWNED_CHECKS_CARDS_PER_BOARD = 500
OWNED_CHECKS_FIELDS = 6
OWNED_CHECKS_LANES = 5

#: #3192: ``GET cards/mine/`` for a user with many open assigned cards across many boards. The
#: extra boards' cards are unassigned, so the flag hands them to the extra boards' owner.
MY_CARDS_DUE_SPREAD_DAYS = 30


def ensure_analytics_user():
    """The dedicated owner of the aged and linked fixture boards (unusable password)."""
    user, created = get_user_model().objects.get_or_create(
        username=LOAD_TEST_ANALYTICS_USERNAME,
        defaults={
            "email": f"{LOAD_TEST_ANALYTICS_USERNAME}@visiban.example",
            "first_name": "Load",
            "last_name": "Analytics",
        },
    )
    if created:
        user.set_unusable_password()
        user.save()
    return user


# One archived copy in this many carries a closed block (#2783).
_BLOCKED_COPY_EVERY = 5
_BLOCK_LENGTH = datetime.timedelta(days=2)


def copy_archived_generations(board, generations, anchor, spacing_days=GENERATION_SPACING_DAYS):
    """Copy ``board``'s active cards back in time as archived generations.

    Generation ``g`` (1..N) is every active card copied with its movements
    shifted ``g * spacing_days`` earlier and ``archived_at`` set to that same
    point, so the board ends up with N quarters of archived work behind the
    live cards. Bulk-written: the movement rows are the volume (about 10 per
    card), and ``CardMovement.save`` is append-only guard code that a bulk
    insert deliberately bypasses.

    ``auto_now_add`` / ``auto_now`` overwrite timestamps on insert, so the
    shifted values are written back with ``bulk_update`` afterwards (which does
    not call ``pre_save``). Returns ``(cards_created, movements_created)``.
    """
    if generations < 1:
        return 0, 0
    sources = list(Card.objects.filter(board=board, archived_at__isnull=True).order_by("id"))
    movements_by_card = {}
    for mv in CardMovement.objects.filter(card__in=sources).order_by("id"):
        movements_by_card.setdefault(mv.card_id, []).append(mv)

    card_fields = [
        f for f in Card._meta.concrete_fields
        if not f.primary_key and f.name not in ("uid", "archived_at")
    ]
    movement_fields = [
        f for f in CardMovement._meta.concrete_fields if not f.primary_key and f.name != "card"
    ]
    total_cards = total_movements = 0
    for gen in range(1, generations + 1):
        shift = datetime.timedelta(days=spacing_days * gen)
        archived_at = anchor - shift
        copies = []
        for src in sources:
            data = {f.attname: getattr(src, f.attname) for f in card_fields}
            data["created_at"] = src.created_at - shift
            data["updated_at"] = src.updated_at - shift
            data["archived_at"] = archived_at
            copies.append(Card(**data))
        with transaction.atomic():
            Card.objects.bulk_create(copies, batch_size=_BULK_BATCH)
            # bulk_create ran pre_save, which overwrote the shifted values on the instances
            # with "now"; restore them or the bulk_update below writes "now" straight back.
            for src, copy in zip(sources, copies):
                copy.created_at = src.created_at - shift
                copy.updated_at = src.updated_at - shift
            Card.objects.bulk_update(copies, ["created_at", "updated_at"], batch_size=_BULK_BATCH)
            moves, shifted = [], []
            for src, copy in zip(sources, copies):
                for mv in movements_by_card.get(src.id, ()):
                    mdata = {f.attname: getattr(mv, f.attname) for f in movement_fields}
                    mdata["card_id"] = copy.pk
                    # The copy has its own uid; this is the snapshot a deleted card's history reads.
                    mdata["card_uid"] = copy.uid
                    moves.append(CardMovement(**mdata))
                    shifted.append(mv.moved_at - shift)
            CardMovement.objects.bulk_create(moves, batch_size=_BULK_BATCH)
            # moved_at is auto_now_add, so the insert stamped "now"; write the shifted value back.
            for mv, moved_at in zip(moves, shifted):
                mv.moved_at = moved_at
            CardMovement.objects.bulk_update(moves, ["moved_at"], batch_size=_BULK_BATCH)
            CardBlock.objects.bulk_create(
                [
                    CardBlock(
                        card=copy, board=board, card_uid=copy.uid, card_title=copy.title,
                        column_id=copy.column_id, reason="Waiting on review",
                        blocked_at=copy.created_at,
                        unblocked_at=min(copy.created_at + _BLOCK_LENGTH, archived_at),
                    )
                    for copy in copies[::_BLOCKED_COPY_EVERY]
                ],
                batch_size=_BULK_BATCH,
            )
        total_cards += len(copies)
        total_movements += len(moves)
    return total_cards, total_movements


def seed_linked_boards(owner, create_columns):
    """Create the #2424 fixture: a 500-card child board linked across 5 parent boards.

    ``create_columns`` is the command's column factory, so these boards share the
    demo board's column shape. Links are written in bulk but only between boards
    that satisfy the two-tier rule (``link_allowed``), the same predicate
    ``card_links.create_link`` enforces, and no parent exceeds
    ``CHILDREN_PER_PARENT_LIMIT`` children (500 / 25 parents = 20 each).
    Returns ``(child_board, parent_boards, link_count)``; a caller that cleans up
    deletes those boards by identity, never by name, which a real fixture may share.
    """
    parent_cards = []
    parent_boards = []
    for i in range(1, LINKED_PARENT_BOARDS + 1):
        pboard = Board.objects.create(
            name=f"{LOAD_TEST_PARENT_BOARD_PREFIX} {i}",
            description="Parent-tier board for the linked-board load-test fixture (#2424).",
            owner=owner,
            staleness_threshold_days=7,
            cards_can_have_children=True,
        )
        BoardMembership.objects.create(board=pboard, user=owner, role=BoardMembership.Role.ADMIN)
        cols = create_columns(pboard)
        lane = Swimlane.objects.create(board=pboard, name="Parents", position=0)
        parent_boards.append(pboard)
        for pos in range(LINKED_PARENTS_PER_BOARD):
            parent_cards.append(Card.objects.create(
                board=pboard, column=cols[0], swimlane=lane,
                title=f"Parent {i}.{pos + 1}", position=pos, created_by=owner,
            ))

    child_board = Board.objects.create(
        name=LOAD_TEST_LINKED_BOARD_NAME,
        description="Child-tier board with every card linked to a parent (#2424). Not for demos.",
        owner=owner,
        staleness_threshold_days=7,
        cards_can_have_children=False,
    )
    BoardMembership.objects.create(board=child_board, user=owner, role=BoardMembership.Role.ADMIN)
    cols = create_columns(child_board)
    lane = Swimlane.objects.create(board=child_board, name="Linked", position=0)
    children = Card.objects.bulk_create([
        Card(board=child_board, column=cols[i % len(cols)], swimlane=lane,
             title=f"Child {i + 1}", position=i, created_by=owner)
        for i in range(LINKED_CHILD_CARDS)
    ])

    per_parent = LINKED_CHILD_CARDS // len(parent_cards)
    assert per_parent <= CHILDREN_PER_PARENT_LIMIT
    assert all(link_allowed(pb, child_board) for pb in parent_boards)
    # Interleave so consecutive children land on different parent boards.
    links = [
        CardParentLink(parent=parent_cards[i % len(parent_cards)], child=child, created_by=owner)
        for i, child in enumerate(children)
    ]
    CardParentLink.objects.bulk_create(links, batch_size=_BULK_BATCH)
    return child_board, parent_boards, len(links)


def seed_children_view_boards(owner, create_columns):
    """Create the #2538 fixture: a parent board with many parents, each with ~100 children.

    ``GET boards/{id}/children-view/`` reads the parent-tier board and recomputes every live
    link on it per page with correlated subqueries, so a board with 500 parents and about
    50,000 links is the shape where its cost shows. One child board holds every child, spread
    over the demo column shape so the rollup partition (done / doing / to do) has all states.
    Returns ``(parent_board, child_board, link_count)``. Both boards are owned by ``owner`` alone,
    like the other fixtures (see the module docstring).
    """
    parents_n = CHILDREN_VIEW_PARENTS
    per_parent = CHILDREN_VIEW_CHILDREN_PER_PARENT
    assert per_parent <= CHILDREN_PER_PARENT_LIMIT
    parent_board = Board.objects.create(
        name=LOAD_TEST_CHILDREN_VIEW_BOARD_NAME,
        description="Parent-tier board for the children-view load-test fixture (#2538). Not for demos.",
        owner=owner,
        staleness_threshold_days=7,
        cards_can_have_children=True,
    )
    BoardMembership.objects.create(board=parent_board, user=owner, role=BoardMembership.Role.ADMIN)
    pcols = create_columns(parent_board)
    lanes = [
        Swimlane.objects.create(board=parent_board, name=f"Lane {i + 1}", position=i)
        for i in range(CHILDREN_VIEW_LANES)
    ]
    parents = Card.objects.bulk_create([
        Card(board=parent_board, column=pcols[0], swimlane=lanes[i % len(lanes)],
             title=f"Parent {i + 1}", position=i, created_by=owner)
        for i in range(parents_n)
    ])

    child_board = Board.objects.create(
        name=LOAD_TEST_CHILDREN_VIEW_CHILD_BOARD_NAME,
        description="Child-tier board for the children-view load-test fixture (#2538). Not for demos.",
        owner=owner,
        staleness_threshold_days=7,
        cards_can_have_children=False,
    )
    BoardMembership.objects.create(board=child_board, user=owner, role=BoardMembership.Role.ADMIN)
    ccols = create_columns(child_board)
    lane = Swimlane.objects.create(board=child_board, name="Children", position=0)
    assert link_allowed(parent_board, child_board)
    total = 0
    for start in range(0, parents_n, 20):  # 20 parents (2,000 children) per batch
        batch = parents[start:start + 20]
        children = Card.objects.bulk_create([
            Card(board=child_board, column=ccols[(total + j) % len(ccols)], swimlane=lane,
                 title=f"Child {total + j + 1}", position=total + j, created_by=owner)
            for j in range(len(batch) * per_parent)
        ])
        CardParentLink.objects.bulk_create([
            CardParentLink(parent=batch[j // per_parent], child=child, created_by=owner)
            for j, child in enumerate(children)
        ], batch_size=_BULK_BATCH)
        total += len(children)
    return parent_board, child_board, total


def seed_reads_board(owner, create_columns):
    """Create the #3620 fixture for a board's change feed, relations and needs-reassignment reads.

    One board owned by ``owner`` alone: ``READS_CARDS`` cards, ``READS_RELATIONS`` relations,
    ``READS_EVENTS`` feed rows, and ``READS_UNASSIGNABLE_CARDS`` cards assigned to a user with no
    access to the board. The rest are assigned to ``owner``. Returns the board.
    """
    departed, created = get_user_model().objects.get_or_create(
        username=LOAD_TEST_DEPARTED_USERNAME,
        defaults={"email": f"{LOAD_TEST_DEPARTED_USERNAME}@visiban.example"},
    )
    if created:
        departed.set_unusable_password()
        departed.save()
    board = Board.objects.create(
        name=LOAD_TEST_READS_BOARD_NAME, description="Feed and relations load-test fixture (#3620). Not for demos.",
        owner=owner, staleness_threshold_days=7,
    )
    BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
    columns = create_columns(board)
    lane = Swimlane.objects.create(board=board, name="Lane 1", position=0)
    cards = Card.objects.bulk_create([
        Card(board=board, column=columns[i % len(columns)], swimlane=lane, title=f"Read {i + 1}",
             position=i, created_by=owner, assignee=departed if i < READS_UNASSIGNABLE_CARDS else owner)
        for i in range(READS_CARDS)
    ], batch_size=_BULK_BATCH)
    CardRelation.objects.bulk_create([
        CardRelation(from_card=cards[i], to_card=cards[(i + 1) % len(cards)], created_by=owner,
                     relation_type=CardRelation.Type.BLOCKS)
        for i in range(READS_RELATIONS)
    ], batch_size=_BULK_BATCH)
    # Feed rows go through the one sanctioned writer, which also takes the board's feed lock.
    # One transaction, so 5,000 rows are one commit.
    with transaction.atomic():
        for i in range(READS_EVENTS):
            card = cards[i % len(cards)]
            persist_board_event(
                board.pk, EVT_CARD_UPDATED, {"id": card.pk, "title": card.title}, actor_id=owner.pk,
            )
    return board


def seed_gate_rows(board, columns):
    """Give the load-test board a gated stage with gate transitions (#2405).

    ``card_timeline`` reads a third source, ``CardGateTransition`` rows (#2365), and the
    seed had no sub-columns, so the budget measured no gate work. The "Doing" stage gets
    three sub-columns (two gates) and every active card in it a ``gates_passed`` of 0, 1 or 2
    in rotation. Each gate a card passed is a ``pass`` row; the first is linked to the card's
    move into the stage, when it has one, and the rest are not (the two shapes the timeline
    merges differently). Some two-gate cards are then reopened one gate. Deterministic (no
    ``random``), so the main fixture's seeded stream and every committed budget derived from
    it are unchanged. Bulk-written: ``CardGateTransition.save`` is the append-only guard.
    Returns ``(gate_rows, cards_with_gates)``.
    """
    stage = columns[GATE_STAGE_COLUMN_INDEX]
    subs = [
        SubColumn.objects.create(column=stage, position=i, name=name)
        for i, name in enumerate(GATE_SUB_COLUMN_NAMES)
    ]
    cards = list(Card.objects.filter(board=board, column=stage, archived_at__isnull=True).order_by("id"))
    entered = {}
    for mv in CardMovement.objects.filter(card__in=cards, to_column=stage).order_by("id"):
        entered[mv.card_id] = mv  # the latest move into the stage wins
    now = datetime.datetime.now(datetime.timezone.utc)
    rows = []
    for i, card in enumerate(cards):
        passed = i % 3
        reopened = passed == 2 and (i // 3) % 2 == 0
        mv = entered.get(card.id)
        base = mv.moved_at if mv else now - datetime.timedelta(days=1)

        def row(kind, frm, to, sub, minutes, movement=None):
            return CardGateTransition(
                card=card, board=board, card_uid=card.uid, card_title=card.title,
                column=stage, column_name=stage.name, column_uid=stage.uid,
                sub_column_name=sub.name, sub_column_uid=sub.uid,
                kind=kind, from_index=frm, to_index=to, movement=movement,
                created_at=base + datetime.timedelta(minutes=minutes),
            )

        for gate in range(1, passed + 1):
            rows.append(row(CardGateTransition.Kind.PASS, gate - 1, gate, subs[gate],
                            gate * 10, mv if gate == 1 else None))
        if reopened:
            rows.append(row(CardGateTransition.Kind.REOPEN, 2, 1, subs[1], 40))
            passed = 1
        card.gates_passed = passed
    Card.objects.bulk_update(cards, ["gates_passed"], batch_size=_BULK_BATCH)
    CardGateTransition.objects.bulk_create(rows, batch_size=_BULK_BATCH)
    return len(rows), sum(1 for c in cards if c.gates_passed)


def seed_computed_values_board(owner, create_columns):
    """Create the #2858 fixture: 5,000 cards, two number fields and 8 computed-value definitions.

    ``GET boards/{id}/computed-values/results/`` evaluates every definition on the board for
    every swimlane on each call, and the web app will re-read it on each card event, so its cost
    is cards x definitions. Every card has a value in both number fields (10,000 value rows), half
    the cards carry the scope label, and the 8 definitions cover every aggregate and every card
    scope (all, open, label, columns), so each evaluation path runs. #2664 adds a dropdown field
    (a value on 9 of every 10 cards, so the "No value" group is not empty) and one Summary widget
    per grouping. Owned by ``owner`` alone, like the other fixtures (see the module docstring).
    Returns ``(board, definition_count)``, counting both placements.
    """
    board = Board.objects.create(
        name=LOAD_TEST_COMPUTED_VALUES_BOARD_NAME,
        description="Computed-values load-test fixture (#2858). Not for demos.",
        owner=owner,
        staleness_threshold_days=7,
    )
    BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
    columns = create_columns(board)
    lanes = [
        Swimlane.objects.create(board=board, name=f"Lane {i + 1}", position=i)
        for i in range(COMPUTED_VALUES_LANES)
    ]
    label = Label.objects.create(board=board, name="Estimated", color="#2563eb")
    cards = Card.objects.bulk_create([
        Card(board=board, column=columns[i % len(columns)], swimlane=lanes[i % len(lanes)],
             title=f"Computed {i + 1}", position=i, created_by=owner)
        for i in range(COMPUTED_VALUES_CARDS)
    ], batch_size=1000)
    Card.labels.through.objects.bulk_create(
        [Card.labels.through(card_id=card.pk, label_id=label.pk) for card in cards[::2]], batch_size=2000,
    )
    number = CustomFieldDefinition.FieldType.NUMBER
    points = CustomFieldDefinition.objects.create(board=board, name="Points", field_type=number, position=0)
    hours = CustomFieldDefinition.objects.create(board=board, name="Hours", field_type=number, position=1)
    region = CustomFieldDefinition.objects.create(
        board=board, name="Region", field_type=CustomFieldDefinition.FieldType.DROPDOWN,
        choices_json=list(COMPUTED_VALUES_REGIONS), position=2,
    )
    regions = len(COMPUTED_VALUES_REGIONS)
    CustomFieldValue.objects.bulk_create(
        [CustomFieldValue(card=card, field_definition=points, value=str(i % 13)) for i, card in enumerate(cards)]
        + [CustomFieldValue(card=card, field_definition=hours, value=str((i % 40) / 2)) for i, card in enumerate(cards)]
        + [CustomFieldValue(card=card, field_definition=region, value=COMPUTED_VALUES_REGIONS[i % regions])
           for i, card in enumerate(cards) if i % 10 != 9],
        batch_size=2000,
    )
    agg, scope = ComputedValueDefinition.Aggregate, ComputedValueDefinition.CardScope
    first_two = [column.pk for column in columns[:2]]
    specs = [
        ("Points", agg.SUM, points, scope.ALL, {}),
        ("Avg points open", agg.AVERAGE, points, scope.OPEN, {}),
        ("Min hours", agg.MIN, hours, scope.ALL, {}),
        ("Max hours open", agg.MAX, hours, scope.OPEN, {}),
        ("Cards", agg.COUNT, None, scope.ALL, {}),
        ("Estimated points", agg.SUM, points, scope.LABEL, {"scope_label": label}),
        ("Avg hours early", agg.AVERAGE, hours, scope.COLUMNS, {"scope_column_ids": first_two}),
        ("Hours entered", agg.COUNT, hours, scope.LABEL,
         {"scope_label": label, "filter_mode": ComputedValueDefinition.FilterMode.WHOLE_LANE}),
    ]
    assert len(specs) == ComputedValueDefinition.MAX_PER_BOARD
    group, summary = ComputedValueDefinition.GroupBy, ComputedValueDefinition.Placement.SUMMARY
    widgets = [
        ("Points by column", agg.SUM, points, group.COLUMN, None),
        ("Cards by lane", agg.COUNT, None, group.SWIMLANE, None),
        ("Avg hours by region", agg.AVERAGE, hours, group.FIELD, region),
    ]
    assert len(widgets) == COMPUTED_VALUES_SUMMARY_WIDGETS
    ComputedValueDefinition.objects.bulk_create([
        ComputedValueDefinition(board=board, position=i, label=name, aggregate=aggregate, field=field,
                                card_scope=card_scope, **extra)
        for i, (name, aggregate, field, card_scope, extra) in enumerate(specs)
    ] + [
        ComputedValueDefinition(board=board, position=len(specs) + i, label=name, aggregate=aggregate, field=field,
                                card_scope=scope.ALL, placement=summary, group_by=group_by, group_field=group_field)
        for i, (name, aggregate, field, group_by, group_field) in enumerate(widgets)
    ])
    return board, len(specs) + len(widgets)


def seed_share_link_board(owner, create_columns):
    """Create the #3054 fixture: a 500-card board for the public share-link read.

    The share payload computes the column-entry clock per card (``_annotate_column_entered_at``,
    #2917), and that subquery only does work for a card with movement history that is not archived
    and not in a done column. So every card here sits in an open column and has a creation movement
    into the first open column plus, when it sits further along, a transition into its own column,
    dated 1 to 10 days ago. The share link is issued here with a fresh random token, because the
    endpoint takes only a browser session (#3606) and the scenario signs in with a token; the
    scenario reads it from the board as its owner. No credential is committed. Owned by ``owner``
    alone, like the other fixtures. Returns ``(board, movement_count)``.
    """
    board = Board.objects.create(
        name=LOAD_TEST_SHARE_LINK_BOARD_NAME,
        description="Public share-link load-test fixture (#3054). Not for demos.",
        owner=owner,
        staleness_threshold_days=7,
    )
    BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
    open_columns = [c for c in create_columns(board) if not c.is_done]
    lane = Swimlane.objects.create(board=board, name="Shared", position=0)
    cards = Card.objects.bulk_create([
        Card(board=board, column=open_columns[i % len(open_columns)], swimlane=lane,
             title=f"Shared {i + 1}", position=i, created_by=owner)
        for i in range(SHARE_LINK_CARDS)
    ], batch_size=1000)
    now = timezone.now()
    first = open_columns[0]
    moves, moved_at = [], []
    for i, card in enumerate(cards):
        common = dict(card=card, board=board, card_uid=card.uid, card_title=card.title, moved_by=owner,
                      movement_type=CardMovement.MovementType.MOVE)
        moves.append(CardMovement(to_column=first, to_column_name=first.name, to_column_uid=first.uid, **common))
        moved_at.append(now - datetime.timedelta(days=30))
        if card.column_id != first.pk:
            col = card.column
            moves.append(CardMovement(from_column=first, from_column_name=first.name, from_column_uid=first.uid,
                                      to_column=col, to_column_name=col.name, to_column_uid=col.uid, **common))
            moved_at.append(now - datetime.timedelta(days=i % 10 + 1))
    CardMovement.objects.bulk_create(moves, batch_size=_BULK_BATCH)
    # moved_at is auto_now_add, so the insert stamped "now"; write the dated value back.
    for mv, when in zip(moves, moved_at):
        mv.moved_at = when
    CardMovement.objects.bulk_update(moves, ["moved_at"], batch_size=_BULK_BATCH)
    seed_share_link_values(board, cards)
    board.issue_share_token()
    board.share_enabled_by = owner
    board.save(update_fields=Board.SHARE_LINK_FIELDS)
    return board, len(moves)


def seed_share_link_values(board, cards):
    """Opt the board's eight swimlane values into its share link (#3224).

    The share read then evaluates them on every uncached build, so the nightly
    ``share_link_board`` scenario times the most the read can do: eight values
    (the per-placement cap) over a number field on every card, with an open-cards
    and a label scope, which reads every query the evaluator can issue.
    """
    number = CustomFieldDefinition.FieldType.NUMBER
    points = CustomFieldDefinition.objects.create(board=board, name="Points", field_type=number, position=0)
    label = Label.objects.create(board=board, name="Estimated", color="#2563eb")
    Card.labels.through.objects.bulk_create(
        [Card.labels.through(card_id=card.pk, label_id=label.pk) for card in cards[::2]], batch_size=2000,
    )
    CustomFieldValue.objects.bulk_create(
        [CustomFieldValue(card=card, field_definition=points, value=str(i % 13 + 1)) for i, card in enumerate(cards)],
        batch_size=2000,
    )
    agg, scope = ComputedValueDefinition.Aggregate, ComputedValueDefinition.CardScope
    kinds = [
        (agg.SUM, points, scope.ALL, {}),
        (agg.AVERAGE, points, scope.OPEN, {}),
        (agg.COUNT, None, scope.LABEL, {"scope_label": label}),
        (agg.MAX, points, scope.ALL, {}),
    ]
    ComputedValueDefinition.objects.bulk_create([
        ComputedValueDefinition(
            board=board, position=i, label=f"Shared value {i + 1}", aggregate=aggregate, field=field,
            card_scope=card_scope, show_on_share_link=True, **extra,
        )
        for i, (aggregate, field, card_scope, extra) in enumerate(
            kinds[i % len(kinds)] for i in range(ComputedValueDefinition.MAX_PER_BOARD)
        )
    ])


@transaction.atomic
def seed_move_preview_group(owner, create_columns):
    """Create the #3148 fixture for ``GET groups/{id}/move-preview/``.

    The preview's card reads scan the open assigned cards of every board under the moved group, so
    the boards hold cards that are assigned and open (what the reads return), unassigned, and
    archived (what a ``(board_id, assignee_id)`` partial index leaves out). Every other card is
    assigned to a mover, whose only access is a membership on the source group: moving the group to
    the target takes it away, so the count and the capped id read both run. Owned by ``owner``
    alone, like the other fixtures (see the module docstring). Returns ``(group, open_assigned)``.
    """
    def group(name, parent=None):
        return Group.objects.create(name=name, owner=owner, parent=parent)

    source = group(LOAD_TEST_MOVE_SOURCE_GROUP_NAME)
    moved = group(LOAD_TEST_MOVE_GROUP_NAME, source)
    sub = group(LOAD_TEST_MOVE_SUBGROUP_NAME, moved)
    target = group(LOAD_TEST_MOVE_TARGET_GROUP_NAME)
    for admin_of in (source, moved, target):
        GroupMembership.objects.create(group=admin_of, user=owner, role=GroupMembership.Role.ADMIN)

    movers = []
    for i in range(MOVE_PREVIEW_MOVERS):
        username = f"{LOAD_TEST_MOVE_USER_PREFIX}{i + 1:02d}"
        user, created = get_user_model().objects.get_or_create(
            username=username, defaults={"email": f"{username}@visiban.example"},
        )
        if created:
            user.set_unusable_password()
            user.save()
        GroupMembership.objects.create(group=source, user=user, role=GroupMembership.Role.MEMBER)
        movers.append(user)

    now = timezone.now()
    open_assigned = 0
    for b in range(MOVE_PREVIEW_BOARDS):
        board = Board.objects.create(
            name=f"{LOAD_TEST_MOVE_BOARD_PREFIX} {b + 1}",
            description="Group move-preview load-test fixture (#3148). Not for demos.",
            owner=owner,
            group=moved if b % 2 == 0 else sub,
            staleness_threshold_days=7,
        )
        columns = create_columns(board)
        lane = Swimlane.objects.create(board=board, name="Lane 1", position=0)
        cards = [
            Card(board=board, column=columns[i % len(columns)], swimlane=lane,
                 title=f"Move {i + 1}", position=i, created_by=owner,
                 assignee=movers[(i // 2) % len(movers)] if i % 2 == 0 else None,
                 archived_at=now if i % 5 == 4 else None)
            for i in range(MOVE_PREVIEW_CARDS_PER_BOARD)
        ]
        Card.objects.bulk_create(cards, batch_size=_BULK_BATCH)
        open_assigned += sum(1 for c in cards if c.assignee is not None and c.archived_at is None)
    return moved, open_assigned


def assign_extra_board_cards(owner, board_name_prefix):
    """Assign every open card on *owner*'s extra boards to *owner* (#3192).

    ``GET /api/v1/cards/mine/`` sorts the caller's open assigned cards by due date, then by a
    correlated column-entry subquery, before it takes 50, so its cost grows with the number of
    assigned cards. The extra boards' cards are unassigned, which would leave the scenario timing
    an empty list. Every second card also gets a due date (spread over
    ``MY_CARDS_DUE_SPREAD_DAYS`` days) so the sort has both keys to work with. Touches only
    cards of boards named ``board_name_prefix*`` and owned by *owner* that nobody holds, so every
    other fixture is unchanged. Returns the number of cards assigned.
    """
    today = timezone.now().date()
    cards = list(
        Card.objects.filter(
            board__owner=owner, board__name__startswith=board_name_prefix,
            assignee__isnull=True, archived_at__isnull=True,
        ).order_by("id")
    )
    for i, card in enumerate(cards):
        card.assignee = owner
        if i % 2 == 0:
            card.due_date = today + datetime.timedelta(days=i % MY_CARDS_DUE_SPREAD_DAYS)
    Card.objects.bulk_update(cards, ["assignee", "due_date"], batch_size=_BULK_BATCH)
    return len(cards)


def seed_dimension_matrix_boards(owner, create_columns):
    """Create the #2745 fixtures: two boards of 12 dimension fields, 2,000 and 500 cards.

    ``GET boards/{id}/dimension-matrix/`` reads every live card's dimension values and plans and
    orders, counts and groups them in Python, so page 1 costs cards x dimensions. Each board has
    ``DIMENSION_MATRIX_FIELDS`` dropdown dimensions mapped to every resolution (Approved is done,
    Skip is not applicable, the rest open); 11 of every 12 cells hold a value (the rest are not
    set), dated 1 to 60 days back so ``sort=<id>:age`` and ``sitting`` have a spread; every third
    cell has a plan, a third of those past their target date (needs attention). One swimlane has a
    not-applicable exception on the first field, and the second column blocks entry on it, so the not-ready tallies and ``blocks_column_id`` run. Owned by ``owner`` alone, like the
    other fixtures. Returns ``[(board, card_count), ...]``.
    """
    out = []
    for name, n_cards in ((LOAD_TEST_DIMENSION_MATRIX_BOARD_NAME, DIMENSION_MATRIX_CARDS),
                          (LOAD_TEST_DIMENSION_MATRIX_SMALL_BOARD_NAME, DIMENSION_MATRIX_SMALL_CARDS)):
        board = Board.objects.create(
            name=name, description="Dimension matrix load-test fixture (#2745). Not for demos.",
            owner=owner, staleness_threshold_days=7,
        )
        BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
        columns = create_columns(board)
        lanes = [Swimlane.objects.create(board=board, name=f"Lane {i + 1}", position=i)
                 for i in range(DIMENSION_MATRIX_LANES)]
        fields = [
            CustomFieldDefinition.objects.create(
                board=board, name=f"Check {i + 1}", field_type=CustomFieldDefinition.FieldType.DROPDOWN,
                choices_json=list(DIMENSION_MATRIX_CHOICES), is_dimension=True, position=i,
                choice_resolutions={"Approved": "satisfied", "Skip": "not_applicable"},
            )
            for i in range(DIMENSION_MATRIX_FIELDS)
        ]
        SwimlaneTrackException.objects.create(swimlane=lanes[-1], field_definition=fields[0])
        ColumnEntryRequirement.objects.create(column=columns[1], field_definition=fields[0], operator="satisfied")
        # Without a mode the requirement is never evaluated (#3519).
        columns[1].entry_enforcement = Column.EntryEnforcement.BLOCK
        columns[1].save(update_fields=["entry_enforcement"])
        cards = Card.objects.bulk_create([
            Card(board=board, column=columns[i % len(columns)], swimlane=lanes[i % len(lanes)],
                 title=f"Matrix {i + 1}", position=i, created_by=owner)
            for i in range(n_cards)
        ], batch_size=1000)
        now = timezone.now()
        today = timezone.localdate()
        n_choices = len(DIMENSION_MATRIX_CHOICES)
        values, plans = [], []
        for i, card in enumerate(cards):
            for j, field in enumerate(fields):
                cell = i * DIMENSION_MATRIX_FIELDS + j
                if cell % 12 != 11:
                    values.append(CustomFieldValue(
                        card=card, field_definition=field, value=DIMENSION_MATRIX_CHOICES[(i + j) % n_choices],
                        value_changed_at=now - datetime.timedelta(days=cell % 60 + 1, minutes=i),
                    ))
                if cell % 3 == 0:
                    plans.append(CardDimensionPlan(
                        card=card, field_definition=field, owner=owner,
                        target_date=today + datetime.timedelta(days=(cell % 9) - 3),
                    ))
        CustomFieldValue.objects.bulk_create(values, batch_size=_BULK_BATCH)
        CardDimensionPlan.objects.bulk_create(plans, batch_size=_BULK_BATCH)
        out.append((board, len(cards)))
    return out


def seed_owned_checks_boards(create_columns):
    """Create the #3503 fixture: one user who owns a check on every card of several boards.

    ``GET cards/dimension-plans/mine/`` (Home's "My checks", #3497) reads every plan the caller
    owns on a live card outside a done column, with a value subquery and a lane-exception subquery
    each, and decides "open" in Python before it takes 50, so its cost grows with the checks owned.
    Each of ``OWNED_CHECKS_BOARDS`` boards has ``OWNED_CHECKS_CARDS_PER_BOARD`` cards x
    ``OWNED_CHECKS_FIELDS`` checks, every one owned by ``LOAD_TEST_CHECKS_USERNAME``. It seeds these
    kinds of row the read must drop: cards in the done column (one in five), archived cards in an
    open column (one in ten), and, among the rest, done, not-applicable and lane-excepted checks.
    Open ones are those with an open choice or no value. A third of the plans have no target date
    (they sort last). Deterministic (no ``random``). Returns ``(owner, boards, plan_count)``.
    """
    owner, created = get_user_model().objects.get_or_create(
        username=LOAD_TEST_CHECKS_USERNAME,
        defaults={"email": f"{LOAD_TEST_CHECKS_USERNAME}@visiban.example",
                  "first_name": "Load", "last_name": "Checks"},
    )
    if created:
        owner.set_unusable_password()
        owner.save()
    now = timezone.now()
    today = timezone.localdate()
    # The fifth slot is "no value", which the read counts as open (not set).
    cell_values = DIMENSION_MATRIX_CHOICES + (None,)
    boards, plan_count = [], 0
    for b in range(OWNED_CHECKS_BOARDS):
        board = Board.objects.create(
            name=f"{LOAD_TEST_OWNED_CHECKS_BOARD_PREFIX} {b + 1}",
            description="Owned-checks load-test fixture (#3503). Not for demos.",
            owner=owner, staleness_threshold_days=7,
        )
        BoardMembership.objects.create(board=board, user=owner, role=BoardMembership.Role.ADMIN)
        columns = create_columns(board)
        lanes = [Swimlane.objects.create(board=board, name=f"Lane {i + 1}", position=i)
                 for i in range(OWNED_CHECKS_LANES)]
        fields = [
            CustomFieldDefinition.objects.create(
                board=board, name=f"Check {i + 1}", field_type=CustomFieldDefinition.FieldType.DROPDOWN,
                choices_json=list(DIMENSION_MATRIX_CHOICES), is_dimension=True, position=i,
                choice_resolutions={"Approved": "satisfied", "Skip": "not_applicable"},
            )
            for i in range(OWNED_CHECKS_FIELDS)
        ]
        SwimlaneTrackException.objects.create(swimlane=lanes[-1], field_definition=fields[0])
        cards = Card.objects.bulk_create([
            Card(board=board, column=columns[i % len(columns)],
                 # By tens, so a lane is not tied to one column or one value.
                 swimlane=lanes[(i // 10) % len(lanes)], title=f"Owned check {i + 1}",
                 position=i, created_by=owner, archived_at=now if i % 10 == 7 else None)
            for i in range(OWNED_CHECKS_CARDS_PER_BOARD)
        ], batch_size=1000)
        values, plans = [], []
        for i, card in enumerate(cards):
            for j, field in enumerate(fields):
                cell = i * OWNED_CHECKS_FIELDS + j
                value = cell_values[(i + j) % len(cell_values)]
                if value is not None:
                    values.append(CustomFieldValue(card=card, field_definition=field, value=value))
                plans.append(CardDimensionPlan(
                    card=card, field_definition=field, owner=owner,
                    target_date=None if cell % 3 == 0 else today + datetime.timedelta(days=cell % 61 - 30),
                ))
        CustomFieldValue.objects.bulk_create(values, batch_size=_BULK_BATCH)
        CardDimensionPlan.objects.bulk_create(plans, batch_size=_BULK_BATCH)
        boards.append(board)
        plan_count += len(plans)
    return owner, boards, plan_count
