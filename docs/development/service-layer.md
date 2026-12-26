<a id="service-layer"></a>

# Board rules live in services, not views

Board mutations that carry invariants live in `backend/boards/services/`, not in the DRF views that expose them over HTTP.

**Why it matters:** An invariant inside an HTTP handler is reachable only by an HTTP request, so every other writer (MCP, import, webhooks) must re-implement the rules or skip them.

**The big picture:** one service function per card state transition owns the checks, locks, audit trail, transaction, and side effects. Views keep parsing, validation, and serialization. Import/export and the Django admin still [bypass it, on purpose](#write-paths-that-remain-divergent).

**Watch out:** the lock order is a deadlock-avoidance contract. Reordering locks can deadlock concurrent moves.

**Go deeper:** [Field Enforcement](../architecture/field-enforcement.md) lists which limits bind where.

## Why the layer exists

Until Visiban 1.2 every card state transition lived inline in `CardViewSet`. A second consumer broke that: it had to re-implement the rules or skip them. Both had already happened:

- The MCP tool scaffold carried its own copy of the board-role precedence ladder, with a comment saying it "must be kept in step with" the original. Nothing enforced that.
- A `PATCH` that changed a card's `column` bypassed WIP enforcement and the movement audit trail entirely, because only the move endpoint evaluated them.

The API has several writers in view (a second front end, MCP write tools, import, and webhooks), so the invariants need a home that is not a request handler.

## What a service function owns

For one state transition, a service function owns:

| Concern | Example |
|---|---|
| Role allow-list | only `member`, `admin`, `site_admin` may mutate a card |
| Ownership / assignment gate | a member may edit only cards they created, unless they hold the moderator entitlement |
| Optimistic concurrency | compare the caller's `version` against the stored row |
| Row locks, in a fixed order | card rows, then column rows, each in one statement ordered by pk |
| Limit enforcement | WIP soft, WIP hard, weight, and the `force` override authorization |
| Audit trail | the `CardMovement` row and the `CardActivity` diff |
| The transaction | one `atomic()` block per transition |
| Deferred side effects | the `transaction.on_commit()` WebSocket broadcast and `CARD_MUTATION_HOOKS` |

**Yes, but:**

- **Row locks, in a fixed order:**
    - The card statement covers the moved card plus every card in its source and target cells. The column statement covers the source and target column rows.
    - The column lock is `FOR NO KEY UPDATE` and is taken on every move; a same-cell reorder locks its one column.
- **Limit enforcement:**
    - One helper, `enforce_column_limits()`, is shared by move, create, restore, and a weight increase on update. It also checks the target swimlane's own limits.
    - It builds one list of `PlacementConstraint` for the cell (column and swimlane) and evaluates it in one pass, strictest first, so a further kind of limit is another entry, not another function.

### Lock order and concurrent writes

- <a id="lock-order-is-a-contract"></a>[Lock order is a contract](service-layer-lock-order.md#lock-order-is-a-contract)
- <a id="writes-to-an-existing-card-vs-a-hard-delete-1587"></a>[Writes to an existing card vs. a hard delete (#1587)](service-layer-lock-order.md#writes-to-an-existing-card-vs-a-hard-delete-1587)
- <a id="the-response-render-is-a-delete-race-too-1585"></a>[The response render is a delete race too (#1585)](service-layer-lock-order.md#the-response-render-is-a-delete-race-too-1585)
- <a id="container-deletes-column-swimlane-board"></a>[Container deletes (column, swimlane, board)](service-layer-lock-order.md#container-deletes-column-swimlane-board)
- <a id="the-full-lock-order"></a>[The full lock order](service-layer-lock-order.md#the-full-lock-order)
- <a id="mail-and-invite-row-rules"></a>[Mail and invite-row rules](service-layer-lock-order.md#mail-and-invite-row-rules)
- <a id="group-deletes-and-group-writers"></a>[Group deletes and group writers](service-layer-lock-order.md#group-deletes-and-group-writers)
- <a id="board-column-and-swimlane-writers-1602-1631-1632"></a>[Board, column, and swimlane writers (#1602, #1631, #1632)](service-layer-lock-order.md#board-column-and-swimlane-writers-1602-1631-1632)
- <a id="django-admin-deletes-1603-1712"></a>[Django admin deletes (#1603, #1712)](service-layer-lock-order.md#django-admin-deletes-1603-1712)

## What stays in the view

Nothing under `boards/services/` imports `rest_framework`, reads a request, or builds a response. The view adapter keeps:

- **Parsing**, mostly. `?force` becomes a `bool`.
    - The exception is `version`, which the REST move adapter passes through raw to `move_card`.
    - Since 1.3 `update_card` also accepts `expected_version`, but only the MCP `update_card` tool sends it; the REST `PATCH`/`PUT` adapter passes none.
    - *When* the "version must be an integer" `400` is raised is part of the frozen contract (after the role allow-list, the card lookup, and the assignment gate), so the coercion lives in the service. Parsing it in the adapter turns a `403` into a `400` for a caller who sent both a bad version and a request they were not allowed to make.
- **Field validation** at the serializer boundary. `create_card` and `update_card` take a callable that performs the already-validated write (`serializer.save()` for the HTTP adapter). `CardSerializer`'s querysets are board-scoped, so a cross-board column, swimlane, label, or assignee id is already a `400` before the service is reached.
- **Serialization.** Each function takes a `render` callable and invokes it *inside* the transaction, because the REST response body and the WebSocket payload are deliberately the same dict. Re-serializing after commit would cost a second multi-query fetch and let a concurrent writer land between the write and the read.

**Yes, but:** `render` is the one deliberate compromise in the boundary. The service stays serializer-agnostic, yet whatever `render` returns *is* the `card.*` WebSocket frame and change-feed row, which [the WebSocket contract](../api/websocket-events-cards.md#card-events) fixes as a `CardSerializer` card (`{card[, movement]}` for a move). An adapter that needs a different return shape renders the contract and keeps its own shape on the side, as the MCP tools do with `_BroadcastRender.tool_card` (*1.2, #1926*: they returned their own shape from `render`, and it reached the wire).

## Errors

`boards/services/errors.py` holds one class per failure mode, each carrying the exact HTTP status and response body its endpoint returned before the extraction. A view adapter is a single clause:

```python
def handle_exception(self, exc):
    if isinstance(exc, CardServiceError):
        return Response(exc.body(), status=exc.status)
    return super().handle_exception(exc)
```

The bodies are a frozen contract, so they live in one module rather than being reassembled in the views. The card API returns five mutually incompatible `409`/`403` shapes:

- `wip_limit_exceeded` and `weight_limit_exceeded` carry no `detail` key at all.
- `wip_hard_blocked` carries both `detail` and `code`.
- The move assignee gate is the only `403` in the card API with a `code`.

The web client reads those field names directly, so converging the shapes needs a major version bump. `backend/boards/tests/test_card_error_bodies.py` pins every one by exact dictionary equality.

**Watch out:** the adapter does **not** wrap these in a DRF `APIException`. DRF coerces every value in an exception detail to a string, which would turn `current_count`, `wip_limit`, `card_weight`, and `current_version` into strings and break clients that compare them numerically.

`boards/services/errors.py` is **not** an extension point and carries no stability guarantee, unlike `boards/hooks.py`. The hierarchy is expected to change when the error bodies are converged.

## Roles

`boards/permissions.py` exposes two resolvers over one shared precedence ladder:

| Function | Use |
|---|---|
| `get_board_role(user, board)` | one board |
| `get_board_roles(user, boards)` | a list of boards, in a fixed two queries |

Resolving a role per board is an N+1 on any board that derives its role from a group. That is why the bulk form exists, and why re-implementing the ladder to dodge the N+1 produced the MCP fork.

Both resolvers delegate to the same private helpers; only the way they *load* memberships differs. Boards passed to `get_board_roles` must be loaded with `GROUP_ANCESTOR_SELECT_RELATED` applied, or the ancestor walk reintroduces the N+1 one level down.

`can_modify_others_content()`, the ownership gate, also lives in `permissions.py` so a service can call it without importing from `boards.views`.

### The `role` parameter fails closed

Every service function takes an optional `role`, so an adapter that has just resolved it (`get_board_for_user()` does, as part of its own access check) does not pay twice. On a group-inherited board the second resolution is a real query.

A parameter that carries authorization state is safe only if a wrong value cannot be believed. Both resolvers leave a memo on the board instance recording which role they resolved and for whom, and the service accepts a supplied role only when it matches that memo. Anything else is discarded, logged, and the role is derived from the database instead.

Two mistakes are therefore impossible: passing `"admin"` outright, and (the likelier one, now that `get_board_roles` returns a `{board_id: role}` dict) indexing that dict with the wrong board id. Both just cost the query the parameter existed to save.

The memo is set by the resolvers alone and is never an input. A caller with no already-resolved role passes `None`, which is always correct.

## Write paths that remain divergent

Two paths deliberately do **not** go through the card service. Both are documented divergences, not oversights.

The operator seed commands `seed_demo_data` (including `--demo-site`), `seed_template_boards`, and `benchmark` also write cards directly with `Card.objects.create`/`bulk_create`. They are management commands, not an API write path, and are exempt from WIP and weight limits for the same reason as import: they build a board as designed, which may be over its limits.

**Import / export** (`boards/views/import_export.py`) creates cards with `bulk_create` into a board it has just created. It:

- does not enforce WIP or weight limits, by design: an import restores a board as exported, and the sample boards each ship one over-WIP column (#1428)
- does not compact positions
- writes one `board.created` broadcast instead of per-card events
- fires no card mutation hooks

A per-card service in a loop would mean O(n) round trips and a row lock per card on an import of up to 5,000 cards. Also, `bulk_create` does not emit `post_save`, so importing movement history does not notify assignees. Routing import through a service that creates `CardMovement` rows individually would send a notification per imported movement.

**Django admin** (`boards/admin.py`, `CardAdmin.save_model`) broadcasts card events and bumps `version` by one on a change save (since 1.3). It computes the version from the row it holds `FOR UPDATE`, the lock `update_card` and `move_card` bump under, so a request carrying the pre-edit version gets `409 version_conflict`.

It skips the `CardMovement` audit trail, the board-level RBAC check, and the hooks, so an admin moving a card between columns leaves no audit trail.

WIP and weight limits and `allow_card_creation` *are* applied since 1.2: `CardAdminForm.clean()` calls the service's own `enforce_column_limits()` and reports a refusal as a form error, with no `force` override. Routing the rest through the service is the strongest candidate to migrate next (a single call site).

## A service that is not a transition: `custom_fields`

`boards/services/custom_fields.py` (#371) is the second module in the package. It deliberately does not follow the `cards.py` shape: it owns no transaction, role check, or broadcast, because writing a card's custom field values is part of the card update that contains it, not a transition of its own.

**How it works:**

- Validation and per-type casting stay at the serializer boundary (`CustomFieldValuesField`).
- The **diff** (which submitted values actually changed) and the `custom_field_value_changed` signal fan-out live in the service. That keeps a client echoing back the representation it was given from firing an enterprise audit-log entry for a change nobody made.
- It is called from `CardSerializer.create`/`update`, inside `update_card`'s and `create_card`'s transaction, so the values roll back with the card and the deferred `card.updated` broadcast already reflects them.
- `rename_choice_values` (#3489) is the one other writer of existing card values. The definition update view calls it to move cards from a dimension's old choice name to its new one. It writes the same history row and signal as an edit, and leaves `value_changed_at` alone.

## Adding to this layer

Swimlane and column reorder and the other structural mutations are slated to follow, which is why `boards/services/` is a package rather than a single module. When adding a transition:

1. Put the invariants in a service function; leave parsing, validation, and rendering to the caller.
2. Add a class to `errors.py` for each new failure mode — never build a response body in a view.
3. Reach `broadcast` and `hooks` through the **module object** (`from .. import broadcast as _broadcast`). The test suite patches `boards.broadcast.broadcast_board_event` at its source module, and a direct-name import binds a reference the patch cannot reach — so tests that patch only to suppress the channel layer would silently start broadcasting for real.
4. Register hook callbacks by reading `hooks.CARD_MUTATION_HOOKS` inside the `on_commit` callback. Enterprise code appends to that list in place; a copy taken at import time would miss late registrations, and rebinding the attribute would drop every enterprise handler.

    Each handler runs in isolation (`_run_hooks`): an exception is logged (handler name, ids, event type, exception class only) and swallowed, because the write is already committed and a 500 would invite a duplicate-creating retry. Handlers must therefore handle their own failures; they cannot veto or roll back the write.
5. When adding a writer (an adapter), make its `render` return the payload the REST adapter broadcasts for the same event, never its own response shape: the return value is the WebSocket frame and the change-feed row. Keep any different response shape on the side, as `mcp_server.tools._BroadcastRender` does, and test the stored `BoardEvent` row against `render_card_payloads` (see `BroadcastPayloadShapeTests`).
6. Add a query budget to `CardMutationQueryCountTests`. Mutation budgets are `measured + 3`, tighter than the 2× used for read endpoints, because they have to catch a constant regression rather than a row-scaling one.

## Frozen asymmetries

Three things in this layer look like bugs and are contract. Do not "fix" them without a major version bump:

- `unarchive` broadcasts the WebSocket event `card.unarchived` but fires the hook event `card.restored`. Both names are independently frozen.
- `card.archived` broadcasts only `{"card_uid": ...}` while `card.unarchived` broadcasts the whole card. A client only needs to drop an archived card from its view.
- `update_card` and `delete_card` reject an archived card; `move_card` accepts one. The move endpoint has always read through the unfiltered manager, so archiving never froze a card's position — a restored card returns to wherever it was put.
- The error bodies described above.
