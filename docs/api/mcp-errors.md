# Read MCP tool error results

How a failed MCP tool call is shaped, and notes on individual error codes.

**Why it matters:** an agent that reads a failure correctly knows whether to retry, change the call, or stop. The full list of codes is in [Tool errors](mcp.md#tool-errors), with an example of the error payload.

## Result envelope

> **Changed in 1.2** (before GA)

A failed call is a `CallToolResult` with `isError: true`. The [error payload](mcp.md#tool-errors) is in `structuredContent` under `result`, exactly where a successful call puts its payload, and the same payload is repeated as a single JSON text block in `content`:

```json
{
  "isError": true,
  "structuredContent": {
    "result": {
      "error": {"code": "board_not_found", "detail": "No Board matches the given query."}
    }
  },
  "content": [
    {"type": "text", "text": "{\n  \"error\": {\n    \"code\": \"board_not_found\", ..."}
  ]
}
```

A successful call has `isError: false` and its payload in `structuredContent.result`.

- Clients that check `isError` see every Visiban failure as a failure.
- On a tool error, clients that read `structuredContent` get every field (`code`, counters, `retry_after`, ...) just as they get the payload on success.
- The advertised `outputSchema` is unchanged, and an error result still conforms to it (its `result` is an object).
- The MCP Python SDK's client checks `structuredContent` against `outputSchema` only when `isError` is `false`.

`isError: true` does not always come with a structured payload. There are two kinds of failure result:

- **Tool errors** (everything in the [Tool errors](mcp.md#tool-errors) table): `isError: true`, with the `{"error": {...}}` payload in `structuredContent.result` and in the text block.
- **Failures outside Visiban's tool code**: arguments that do not match a tool's input schema (a missing required argument, or a string where an integer is expected), which the SDK rejects before any Visiban code runs, and an unexpected server-side exception. Both are `isError: true` with a single text message and **no** `structuredContent`, so no `code`.

**Watch out:** A client must check that `structuredContent` is present before reading an error `code` from it, and treat an `isError: true` result without one as a generic failure.

## Notes on individual codes

**Yes, but:**

- **`column_not_found`, `swimlane_not_found`:** returned by `move_card` and `create_card`. The answer is identical whether the id does not exist or belongs to a different board.
- **`column_not_found`, at create time:** an unresolvable column id is normally a `validation_error` (`errors.column`) from input validation. This code occurs there only when the column, or its board, is deleted while the request is in flight.
- **`swimlane_not_found`, at create time:** normally `errors.swimlane`; this code only when the swimlane is deleted mid-request.
- **`permission_denied`:** your board role is `collaborator` or `viewer`; card writes require `admin` or `member`.
- **`permission_denied`, own cards:** also returned by `update_card`, `archive_card`, `block_card`, `unblock_card` and `set_dimension_plan` when your role only allows changing cards you created.
- **`permission_denied`, moves:** also returned by `move_card` when the card is assigned to someone else and your role is below moderator.
- **`force_not_permitted`, `override_reason_required`, `invalid_override_reason`:** no tool currently exposes `force`.
- **`invalid_override_reason`:** the reason was not a string, was over 500 characters, or held a NUL byte.
- **`invalid_version`:** `version` (on `move_card` and `update_card` since 1.3) is schema-typed as an integer, so this is not currently reachable.
- **`invalid_position`:** `position` is schema-typed as an integer, so this is not currently reachable.
- **`analytics_busy`, `analytics_timeout`, `analytics_too_large`:** returned by `board_flow_metrics`, `aging_cards`, `needs_attention` and `throughput_forecast`. *Added in 1.3.* These codes and settings follow the 1.0+ compatibility rules.
- **`analytics_busy`:** the limit is `ANALYTICS_MAX_CONCURRENT`. The tools never wait for a slot: call again in a few seconds. Body: `{"code": "analytics_busy", "detail": "..."}`.
- **`analytics_timeout`:** the limit is `ANALYTICS_MAX_SECONDS`, and the call was stopped. Calling again with the same arguments most likely takes as long; an administrator raises the limit. Body: `{"code": "analytics_timeout", "detail": "..."}`.
- **`analytics_too_large`:** the limit is `ANALYTICS_MAX_MOVEMENTS`. Calling again does not help; an administrator raises the limit. Body: `{"code": "analytics_too_large", "detail": "..."}`.
- **`card_creation_not_allowed`:** carries a `column` message instead of `detail`: `{"column": "Card creation is not allowed in this column.", "code": "card_creation_not_allowed"}`.
- **`container_changed`:** no MCP tool deletes containers. Nothing was deleted. Retry.
- **`links_changed`:** no MCP tool deletes cards, and nothing was written. Retry. Added in 1.3.
- **`use_move_endpoint`:** no tool currently emits it, because `update_card` takes no column, swimlane, or position. Use `move_card` instead.
- **`card_already_blocked`:** nothing changed; unblock it first. Added in 1.3.
- **`card_not_blocked`:** a `blocks` relation to another card is not a manual block and is not cleared by `unblock_card`. Added in 1.3.
- **`internal_error`:** should not occur; report it as a bug.
- **`maintenance_mode`:** only ever returned by the [write tools](mcp-card-tools.md) (`create_card`, `move_card`, `update_card`, `archive_card`, `block_card`, `unblock_card`, `set_dimension_plan`). Added in 1.2.
- **`maintenance_mode`, reads:** the read tools (`list_boards`, `list_columns`, `list_swimlanes`, `list_cards`, `list_computed_values`, `board_flow_metrics`, `aging_cards`, `needs_attention`, `throughput_forecast`) keep working regardless.
- **`throttled`:** carries a `retry_after` (seconds), see [Rate limiting](mcp.md#rate-limiting). Added in 1.2.
- **`validation_error`:** includes an `errors` object keyed by field name, e.g. an `assignee` username or label name that does not resolve to an assignable board member/label.
- **`validation_error`, NUL:** an `assignee`, `labels`, `label` or `priority` argument that contains a NUL (0x00) character is refused before any lookup.
- **`validation_error`, surrogates:** so is any string argument of any tool that contains an unpaired UTF-16 surrogate such as `"\ud800"` (valid JSON that PostgreSQL cannot store). It is refused before the tool runs, with `errors` keyed by the argument.
- **`validation_error`, legacy transport:** a surrogate escape written directly in the request body is refused earlier by the MCP SDK, as a JSON-RPC parse error (`-32700`, HTTP 400).
- **`validation_error`, `assignee`:** every unresolved `assignee` returns the same message, whether the username does not exist, belongs to someone with no role on the board, or belongs to a `viewer` (who cannot be assigned) or to someone the caller [may not assign](card-crud.md#who-you-can-assign) *(1.3+)*. The card's current assignee is always accepted.
- **`wip_limit_exceeded`**, **`wip_hard_blocked`:** returned by `move_card` and, since 1.2, `create_card`. Neither tool overrides either code; there is no `force` option over MCP.
- **Limit and entry requirement codes, taking back a move:** a `move_card` that [takes back your own last move](card-moves.md#taking-back-a-move) returns none of them. *Added in 1.3.*
- **`entry_requirements_unmet`:** carries `column_name`, `mode`, `unmet` and `also`, as on REST. *Added in 1.3.*
- **`entry_requirements_unmet`, override:** there is no `force` option over MCP, so Block acts as Hard here: a board admin overrides it in the web app.
- **`entry_requirements_unmet`, Warn mode:** the move or create succeeds and the unmet list is recorded on the movement. The result's `movement`, and each movement in the `card://` resource, carries it as `entry_unmet` (`null` when nothing was unmet).
- **`weight_limit_exceeded`:** covers `move_card`, and `create_card` since 1.2.
- **`class_wip_limit_exceeded`, `class_wip_hard_blocked` (since 1.3):** `move_card` only: the target column is at its [class limit](board-columns.md#class-limits-since-13) for the card's class of service. Both add `column_name`, `class_name`, `current_count` (the cards of that class in the column) and `wip_limit`; the `hard` one also has a human-readable `detail`. There is no override over MCP.
- **`swimlane_wip_limit_exceeded`:**
    - Same fields as the column codes plus `swimlane_name`; `column_name` names the target cell's column and the counters are the swimlane's. *Added in 1.3.*
    - A move between two columns that both count toward the swimlane's limit never returns it.
    - When a column and a swimlane limit both trip, the stricter one is returned (hard before soft, the column first when equal).
- **`swimlane_weight_limit_exceeded`:** returned by `move_card` and `create_card`; `update_card` takes no `weight`, so it never returns this. Same fields as `weight_limit_exceeded` plus `swimlane_name`. *Added in 1.3.*
- **`version_conflict`:** returned by `move_card`, `update_card`, and `create_card` when `position` is given.
- **`version_conflict`, moves and updates:** the `version` you passed no longer matches the card (*Added in 1.3*; see [Optimistic concurrency](mcp-card-tools.md#optimistic-concurrency)). Nothing was changed; `current_version` is the card's version now. Re-read the card and retry.
- **`version_conflict`, `move_card` only:** the card kept changing under concurrent writes while the server retried locking it, which can happen without a `version`.
- **`version_conflict`, `create_card`:** cards kept entering the target column/swimlane cell while the server retried locking it. Nothing was created, so `current_version` is `null` and `detail` says so; retry the same call. Added in 1.2.
