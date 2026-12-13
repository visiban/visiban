---
name: perf-bench
model: sonnet
description: Use proactively when adding a SerializerMethodField to CardSerializer, adding a new relation to Card/Board/CardMovement models, modifying the summary or analytics endpoint, or when perf-check flags a potential N+1 that needs verification with actual query counts.
tools: Read, Grep, Glob, Bash
---

# Performance Benchmark

You are running the performance benchmark suite for Visiban, measuring SQL query counts for the most performance-sensitive endpoints, identifying regressions, and fixing root causes.

## What to do

Given the optional argument provided (e.g. "after adding CardChecklist relation") or the current diff context:

---

### 1. Run the benchmark management command

```bash
docker compose exec backend python manage.py benchmark
```

This measures query counts for the endpoints below. The budgets are module constants in `benchmark.py`; `test_query_counts.py` asserts the shared ones still match its own, so read the constants if these numbers look stale:
- `GET /api/boards/{id}/cards/` — budget ≤ 14 (`CARD_LIST_BUDGET`). The command serializes `_card_queryset` directly and never goes through the viewset, so it measures less than the endpoint (9 on Postgres, #1341). It shares `CardListQueryCountTests.BUDGET`, which drives the real endpoint, so both read 14 (#1886): a count of 13 is within budget on either path, not a regression (#2008).
- `GET /api/boards/{id}/full/` — budget ≤ 24 (`FULL_BUDGET`, shared with `BoardFullQueryCountTests.BUDGET`; the fixture has no card parent links)
- `GET /api/boards/{id}/summary/` — budget ≤ 10 (`SUMMARY_BUDGET`)
- `GET /api/boards/{id}/analytics/` and the eight `metrics/*` flow endpoints — budgets in `_HISTORY_ENDPOINTS` (the fixture has real movement history, #448)

If any endpoint **exceeds its budget**, that is a confirmed N+1. Do not proceed to the next step until you understand why.

A non-2xx response from `full/` or `summary/` (e.g. a rejected request) is a hard failure — the command raises `CommandError` and exits non-zero rather than reporting a false "✅ OK" with a bogus query count (#1330). The command also scopes `testserver` onto `ALLOWED_HOSTS` for just its own requests, so it works unmodified under a restrictive `ALLOWED_HOSTS` such as the dev container's `localhost,127.0.0.1` — no workaround needed.

---

### 2. Run the query-count regression tests

```bash
docker compose exec backend pytest boards/tests/test_query_counts.py -q
```

These tests assert two invariants per endpoint:
1. **Budget** — query count is below the ceiling
2. **Scale** — query count stays *constant* when more cards/swimlanes are added

A "scales" failure is the most important: it means the count grew proportionally with data, which is the definition of an N+1.

**An endpoint can have multiple independent scaling dimensions — check that every one of them has its own test, not just the most obvious one.** `/full/` scales with both card count and swimlane count; `summary` and `analytics` each have a dedicated `*_scales_with_swimlanes` test in `test_query_counts.py`, but `BoardFullQueryCountTests` only exercised the card axis until this gap was found (#1335). When adding or reviewing a scale test for an endpoint, enumerate every independent axis the endpoint's queryset depends on (cards, swimlanes, columns, members, labels, custom field definitions, etc.) and confirm each has its own `test_<endpoint>_budget_scales_with_<axis>` — a test that only covers the axis the original regression happened to be about leaves the others unguarded against a future change.

---

### 3. Profile slow queries

If the benchmark or tests flag a regression, identify the source:

**Step 1 — Enable query logging** in the benchmark output. The command automatically prints the last 5 queries when a budget is exceeded.

**Step 2 — Check `CardSerializer` method fields** — these are the most common source of N+1s in this codebase:

| Method | Safe pattern | Unsafe pattern |
|---|---|---|
| `get_last_moved_at` | `_last_moved_at(obj)` (reads the `_annotate_last_move` subquery annotations, #1883) | `obj.movements.first()`, `obj.movements.all()[0]`, prefetching all `movements` |
| `get_attachment_count` | `len(_card_attachments(obj))` | `obj.attachments.count()`, `len(obj.attachments.all())` |
| `get_checklist_total` | `len(_card_checklist_items(obj))` | `obj.checklist_items.count()`, `len(obj.checklist_items.all())` |
| `get_checklist_done` | `sum(1 for i in _card_checklist_items(obj) if i.is_checked)` | `obj.checklist_items.filter(...).count()` |
| `get_is_stale` | `obj.board.staleness_threshold_days` (with `select_related("board")`) | accessing `obj.board` without select_related |

Key rules:

- **`.first()`, `.count()`, `.filter()`, and `.order_by()`** on a prefetched relation bypass the cache and issue a new SQL query per object.
- **`.all()` on a prefetched manager avoids the SQL but is not free.** Every call still runs `RelatedManager.get_queryset()` -> `_apply_rel_filters()`, which clones and filters a new QuerySet *before* it checks the prefetch cache. On a hot per-instance path that is real CPU: on `/full/` (~2,400 cards x several relations) it was ~300ms of p95 with zero extra queries (#1212). **A query-count guard cannot see this cost.**
- **This codebase's pattern for a hot per-instance read is `Prefetch(..., to_attr=...)` plus a plain-list accessor.** The rows are parked on a list attribute and read directly, skipping the manager. `_card_queryset()` in `boards/serializers.py` is the canonical example: it parks `attachments`, `checklist_items`, and `custom_field_values`, and the `_card_attachments` / `_card_checklist_items` / `_card_custom_field_values` accessors read them. The newest movement is the exception (#1883): it is **not** prefetched, because loading every lifetime movement per card scales with history and is invisible to query counts. `_annotate_last_move` adds correlated-subquery annotations (`_last_moved_at`, `_last_move_type`, `_last_move_from_column_name`) read through `_last_move()`, falling back to the manager for cards not built by `_card_queryset()`. `_active_blockers_prefetch()` is the same pattern. A reader that goes back to `obj.<relation>.all()` on a `_card_queryset()` card misses the parked list and issues **one query per card**.

**Step 3 — Check the queryset** — confirm `_card_queryset()` is applied everywhere `CardSerializer` is used:
- `CardViewSet.get_queryset()`
- `BoardFullSerializer.get_cards()`
- The `archived` action
- The `unarchive` action

**Step 4 — Check `summary` endpoint** — its card counts must use aggregate queries (`Count` with `.values()`) rather than per-swimlane loops, as below. Its velocity and cycle-time fields do not: since #448 they replay, in Python, the history of the cards that entered a done column in the last 30 days (`flow_metrics.load_recent_completions`). That replay must stay narrowed, and a query count cannot see its cost; `nightly-load-test`'s `board_summary` does. The aggregate pattern:

```python
# ✅ Correct: 2 queries total regardless of board size
card_counts = (
    board.cards.filter(archived_at__isnull=True)
    .values("swimlane_id", "column_id")
    .annotate(cnt=Count("id"))
)

# ❌ Wrong: 1 + S×(C+4) queries (S=swimlanes, C=columns)
for swimlane in swimlanes:
    cards = board.cards.filter(swimlane=swimlane)
    {col.name: cards.filter(column=col).count() for col in columns}
```

---

### 4. Fix the root cause

**For N+1 in CardSerializer:**

Ensure `_card_queryset()` in `boards/serializers.py` includes all relations accessed by serializer method fields, parked with `to_attr` and read through an accessor (abridged; read the real function for the full chain):

```python
def _card_queryset(qs):
    qs = (
        qs
        .select_related("board", "column", "swimlane", "assignee", "created_by", "external_ref")
        .prefetch_related(
            "labels",
            # ...checklist_items, custom_field_values, _active_blockers_prefetch()
        )
    )
    # Attachment and reference counts via subquery annotations, never a
    # prefetch of full rows only to be len()'d (#2890).
    qs = _annotate_item_counts(qs)
    # Newest movement via subquery annotations, never a movements prefetch (#1883).
    return _annotate_last_move(qs)
```

If a new relation is added to `CardSerializer`, **add it to `_card_queryset` in the same commit**, parked with `to_attr` and read through an accessor. Update every other reader of `_card_queryset()` cards (`CardQuerySerializer`, the MCP `card_detail` tool) to use that accessor too. A nested `many=True` serializer field reads the manager by default; see `ParkedCustomFieldValueListSerializer` for the `get_attribute` override that points it at the parked list. `ParkedPrefetchQueryCountTests` in `test_query_counts.py` asserts the parked attributes are actually present.

---

### 5. Re-run to verify the fix

```bash
docker compose exec backend python manage.py benchmark
docker compose exec backend pytest boards/tests/test_query_counts.py -q
```

All three benchmarks and every test in the module must pass before proceeding (the module has dozens; do not cite a count, it goes stale).

A new query-count test that measures a write request (POST, PATCH, DELETE) calls `warm_maintenance_state()` from `boards/tests/query_budget.py` in `setUp`. Without it the count depends on test order (see `docs/development/testing.md`, #2982).

---

### 6. Update query budgets if they legitimately change

If a new relation is intentionally added to `CardSerializer` (e.g. a new prefetch that adds 1 query to the fixed cost), update the budgets in:
- `benchmark.py` — the module constants `CARD_LIST_BUDGET`, `FULL_BUDGET`, `SUMMARY_BUDGET` (shared with `test_query_counts.py`, which asserts they match), and `FULL_LINKED_BUDGET` / `CARD_LIST_LINKED_BUDGET` for the 500-card child board whose every card has a parent on one of 5 parent boards (#2424; seeded by `_load_test_fixtures.seed_linked_boards`, so the parent-board role batch runs)
- `test_query_counts.py` — the `BUDGET` class constants

Document the change in the commit message with the before/after counts.

---

## File map

| Purpose | Path |
|---|---|
| Benchmark command | `backend/boards/management/commands/benchmark.py` |
| Query-count tests | `backend/boards/tests/test_query_counts.py` |
| Prefetch helper | `backend/boards/serializers.py` → `_card_queryset()` |
| Summary endpoint | `backend/boards/views.py` → `BoardViewSet.summary()` |
