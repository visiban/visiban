# Let an AI agent read and write your boards over MCP

Set `MCP_SERVER_ENABLED=true`, create a Personal Access Token with the `mcp:read` scope, and point an MCP client at `/mcp`.

```bash
MCP_SERVER_ENABLED=true   # backend environment; restart the backend
# client header:
# Authorization: Bearer vbn_0123456789abcdef0123456789abcdef01234567
```

The server is off by default, and `/mcp` returns `404 Not Found` until you enable it.

**Watch out:** `/mcp` takes `Bearer`, while the REST API takes `Token`. Write tools also need the `mcp:write` scope. See [Authentication](#authentication).

See [Enabling the server](#enabling-the-server), [Connecting a client](#connecting-a-client), [Tools](#tools), [Resources](#resources), [Stability and versioning](#stability-and-versioning).

Visiban can expose its boards to AI agents over the [Model Context Protocol](https://spec.modelcontextprotocol.io) (MCP). An MCP-compatible client — Claude, Copilot, or a custom agent — connects to `/mcp`, authenticates with a Personal Access Token, and calls tools that read and write your Visiban data.

`/mcp` returns `404 Not Found` unless the server starts with `MCP_SERVER_ENABLED=true`.

For a step-by-step client setup, see the [MCP server guide](../features/mcp-server.md).

---

## Enabling the server

Set `MCP_SERVER_ENABLED=true` on the backend and restart:

```bash
MCP_SERVER_ENABLED=true
```

=== "Docker Compose"
    ```yaml
    services:
      backend:
        environment:
          MCP_SERVER_ENABLED: "true"
    ```

=== "Helm"
    > **Added in 1.3**

    Set the chart value in the values file you pass on every install and upgrade:

    ```yaml
    backend:
      settings:
        mcpServerEnabled: true
    ```

    ```bash
    helm upgrade --install visiban oci://ghcr.io/visiban/charts/visiban --version <chart-version> -f my-values.yaml
    ```

    Chart versions before 0.8.0 (Visiban 1.2 and earlier) reject this key.

    The chart's frontend proxy already forwards `/mcp` to the backend.

**How it works:** When the flag is off, the app is not installed, the `/mcp` route does not exist, and the MCP SDK is never imported — an install that does not use MCP exposes no additional surface.

---

## Transport

| | |
|---|---|
| Endpoint | `/mcp` |
| Transport | Streamable HTTP (MCP spec rev `2025-03-26`) |
| Methods | `POST` (`OPTIONS` for CORS preflight) |
| Session mode | Stateless |

The server runs **stateless**: every request is self-contained and no session state is pinned to a single process. This means a deployment running several backend replicas needs no sticky-session configuration.

The server has no server-initiated messages:

- `GET`, `DELETE` and every other method answer `405 Method Not Allowed` with `Allow: POST, OPTIONS`, with or without a token. The Streamable HTTP spec lets a server that offers no event stream answer `GET` this way, and clients carry on with `POST`.
- `subscriptions/listen` is not served (`-32601`, method not found), and no `listChanged` or `subscribe` capability is advertised.

Browser-based clients also depend on the [CORS headers `/mcp` sends](mcp-resources.md#resources).

**Watch out:** If you terminate TLS behind a reverse proxy, the `/mcp` location must disable response buffering: a response can arrive as a Server-Sent Events stream, and a buffering proxy withholds its event frames. The bundled Nginx templates and the Helm chart already include a correct `/mcp` block.

### DNS rebinding protection

The transport checks every `POST` request's `Host` and `Origin` headers against `ALLOWED_HOSTS` and `CORS_ALLOWED_ORIGINS`, which stops a malicious web page from using DNS rebinding to reach the MCP server from a victim's browser.

**Watch out:** A request whose `Host` is not allowed gets `421 Misdirected Request`. If you reach the server on a hostname the backend does not know, add it to `ALLOWED_HOSTS`.

!!! warning "If `ALLOWED_HOSTS` is `*`"
    A wildcard cannot serve as a rebinding allowlist: the two settings guard different threats, and inheriting the wildcard would silently switch this protection off. Set `MCP_ALLOWED_HOSTS` to the hostnames clients reach `/mcp` on:

    ```bash
    MCP_ALLOWED_HOSTS=visiban.example.com,visiban.internal
    ```

    Until you do, the backend logs a warning at startup and only `Origin` checking (from `CORS_ALLOWED_ORIGINS`) applies. `MCP_ALLOWED_HOSTS` takes precedence over `ALLOWED_HOSTS` whenever it is set.

    On Helm, the chart has no value for `MCP_ALLOWED_HOSTS`. Remove `*` from `backend.settings.allowedHosts` instead: the chart's render guard already refuses a catch-all entry unless `backend.settings.allowUnsafeHosts` is `true`.

---

## Authentication

Every `POST` request to `/mcp` must carry a Visiban [Personal Access Token](../features/personal-access-tokens.md) in an `Authorization` header using the **`Bearer`** scheme:

```
Authorization: Bearer vbn_0123456789abcdef0123456789abcdef01234567
```

!!! warning "`Bearer` here, `Token` everywhere else"
    The REST API uses the `Token` scheme (see [Authentication](authentication.md)). `/mcp` uses `Bearer` because the MCP specification mandates it. The two schemes are not interchangeable: the REST API rejects `Bearer`, and `/mcp` rejects `Token`.

    Both resolve the **same** Personal Access Token records, so a token that is revoked, expired, or dropped by a password change stops working for MCP at the same moment it stops working for the REST API.

In the web app, open Settings > Access tokens, tick **mcp:read** (add **mcp:write** for write tools) and generate the token. A token made with only the default `read` and `write` scopes is refused at `/mcp`.

*(1.3+)* An `mcp:*` scope is granted from a signed-in session only: [`POST /api/v1/auth/tokens/`](auth-tokens.md#post-apiv1authtokens) answers `403` when one is requested with a token in the `Authorization` header.

The plaintext token is shown **once**, at creation. Only a SHA-256 hash is stored.

### The `mcp:read` scope is required

> **Changed in 1.2**

`/mcp` accepts a token only if it carries the **`mcp:read`** [scope](authentication.md#scopes). This is not implied by anything else:

- a token scoped `read` and `write` for the REST API is **refused** at `/mcp`
- a token created **before 1.2** (no scopes recorded) is **refused** at `/mcp`, even though it still works across the whole REST API
- `mcp:write` does not imply `mcp:read`

**Why it matters:** The reason is consent, not capability. Users paste a PAT into an agent, a different kind of consumer from a shell script.

Requiring a scope that can only have been chosen deliberately means no pre-existing token quietly becomes an agent credential because MCP was switched on.

Scopes never widen access: an `mcp:read` token still sees exactly the boards its owner can see, with the same roles.

A token intended for both an agent and a script needs both sets of scopes, e.g. `["read", "mcp:read"]`.

### Write tools additionally require `mcp:write`

> **Added in 1.2**

`mcp:read` opens a session and is enough for every read tool below.

Any **write** tool (`create_card`, `move_card`, `update_card`, `archive_card`, `block_card`, `unblock_card`, `set_dimension_plan`) additionally requires **`mcp:write`** on the same token.

Scopes are non-hierarchical: `mcp:read` does not grant `mcp:write`, and `mcp:write` alone does not even open a session (a token needs `mcp:read` to reach `/mcp` at all). A write-capable agent credential therefore needs **both**: `["mcp:read", "mcp:write"]`.

**Watch out:** Unlike a missing `mcp:read` (rejected at the transport, before any tool runs), a missing `mcp:write` is reported by the tool as a [tool error](#tool-errors): an `isError: true` result carrying `{"error": {"code": "missing_scope", "detail": "..."}}`, not a `401`. The session is valid; only that call was declined.

### Errors

| Status | Meaning |
|---|---|
| `401 Unauthorized` | The `Authorization` header is missing, is not the `Bearer` scheme, or the token is unknown, expired, revoked, or belongs to a deactivated account. |
| `401 Unauthorized` | The token is valid but lacks the `mcp:read` scope, or predates scopes entirely |
| `403 Forbidden` | The token's account has a pending forced change (`must_change_password` or `must_change_username`) |
| `404 Not Found` | `MCP_SERVER_ENABLED` is not set. |
| `421 Misdirected Request` | The `Host` header is not in `ALLOWED_HOSTS`. |

**Yes, but:**

- **`401`, missing scope:** the message names the scope required.
- **`403`:** same message as the REST API; the MCP error also carries `error.data.code` (`must_change_username` for the username case).
- **`403`, to fix:** change the password or choose a username in the web app, then retry.

Authentication is enforced at the transport layer, before any MCP protocol frame is parsed, so an unauthenticated caller never reaches the protocol machinery. The `401` body is a JSON-RPC error envelope, so spec-compliant clients surface a useful message.

### Protocol errors and limits

> **Changed in 1.2** (MCP SDK 2.3.0). In the `Accept` row, only wildcard handling changed.

These responses come from the MCP SDK rather than from a Visiban tool, so a client should handle them in addition to the [tool errors](#tool-errors):

| Situation | Response |
|---|---|
| Unknown JSON-RPC method | JSON-RPC error `-32601` (Method not found). |
| `resources/read` fails inside the server | JSON-RPC error `-32603` (Internal error), with a short message. |
| `resources/read` for an unknown URI | JSON-RPC error `-32602` (Invalid params). |
| Request body larger than 4 MiB | `413`, before the body is parsed. |
| `Accept` header that does not accept both `application/json` and `text/event-stream`, including a missing, JSON-only or event-stream-only one | `406` |
| Transport-level error | JSON-RPC error with `id: null`. |

**Yes, but:**

- **`Accept`:**
    - Wildcards are accepted: `*/*`, or `application/*` together with `text/*` (the 1.30.0 SDK returned `406` for `*/*`).
    - Send `Accept: application/json, text/event-stream` on every `POST`, as spec-compliant clients do.

`serverInfo.version` reports the Visiban app version, not the SDK version.

---

## Rate limiting

> **Added in 1.2**

DRF's request throttles (`DEFAULT_THROTTLE_RATES`) never apply to `/mcp`: the MCP server is mounted in-process at the ASGI level and calls tool functions directly, not through a DRF view.

`/mcp` has its own per-token limiter, keyed on the presented Personal Access Token (never on IP or the raw token value). Limits therefore hold whatever network or proxy a caller uses, and across every backend replica, because they share the cache backend the REST throttles use.

Two limits stack on every call:

| Bucket | Applies to | Default | Setting |
|---|---|---|---|
| Baseline (read) | Every tool call and every resource read | `300/min` per token | `MCP_THROTTLE_READ_RATE` |
| Compute | `list_cards`, `board_flow_metrics`, `aging_cards`, `needs_attention`, `throughput_forecast`, `list_computed_values` and `board://{board_id}` only, **in addition to** the baseline limit above | `30/min` per token | `MCP_THROTTLE_COMPUTE_RATE` |

A call to `list_cards`, `board_flow_metrics`, `aging_cards`, `needs_attention`, `throughput_forecast`, `list_computed_values` or `board://{board_id}` spends a unit from **both** buckets; every other tool/resource spends only the baseline unit.

**Watch out:** There is no `DEBUG`-time bypass: unlike the REST throttle rates, these apply in local development too, since a runaway agent loop is exactly what the compute bucket exists to catch.

This applies uniformly to every token, including a site admin's — there is no admin exemption from the throttle, unlike maintenance mode.

Both settings accept the same `<count>/<period>` syntax as DRF's throttle rates (`m`/`min`, `h`/`hour`, `s`/`sec`, `d`/`day` — e.g. `"300/min"`, `"20/hour"`). Leaving both unset still gives the defaults above, not an unlimited server. A rate string that fails to parse raises `ImproperlyConfigured` at startup rather than silently disabling the limit.

```bash
MCP_THROTTLE_READ_RATE=300/min
MCP_THROTTLE_COMPUTE_RATE=30/min
```

### Failed-authentication limit (per IP)

The per-token limits above only apply once a token has resolved, so they cannot slow a caller who keeps presenting invalid tokens. `/mcp` therefore also applies an approximate per-IP limit to **failed** token lookups:

| Bucket | Applies to | Default | Setting |
|---|---|---|---|
| Pre-auth failures | Requests whose Bearer token is unknown, revoked, expired, or otherwise fails lookup (HTTP `401`) | `30/min` per client IP | `MCP_THROTTLE_PREAUTH_RATE` |

Only failed lookups spend this budget. A valid token that merely lacks the `mcp:read` scope is not counted, and neither are successful requests, but the check runs before the lookup for every request.

**Watch out:** Once an IP has used its budget, further `POST` requests from it, **valid ones included**, are answered `429` (a `Retry-After` header and a JSON-RPC error with `data.code: "throttled"` and `data.retry_after`) until the window slides. Valid agents that share an IP with a client that keeps failing (an agent looping on a revoked token, or a hostile host behind the same NAT) are therefore blocked too.

This is a best-effort brake on guessing, not a hard cap: the counter is approximate, and concurrent or multi-replica failures can exceed the budget or lose counts.

The client IP is resolved with the same `NUM_PROXIES` logic as the REST throttles; set `NUM_PROXIES` to match your proxy chain or all clients behind a proxy will share one bucket. Since 1.3, the addresses of one IPv6 /64 share one bucket.

The setting is optional, uses the same `<count>/<period>` syntax as the others, and an unparseable value raises `ImproperlyConfigured`. Like the per-token buckets, the limiter fails closed: if the cache backend is unavailable the request errors rather than skipping the check.

### Throttled tool calls

A tool call over its limit returns a structured [tool error](#tool-errors) (`isError: true`), exactly like every other tool-level error — never a `429` or a transport-level failure. The error payload is:

```json
{
  "error": {
    "code": "throttled",
    "detail": "Rate limit exceeded for this token (mcp_read). Retry after 12 second(s).",
    "retry_after": 12
  }
}
```

`retry_after` is a whole number of seconds; an agent should wait at least that long before retrying the same call.

### Throttled resource reads

Resources have no structured-error return path (see [Resource errors](mcp-resources.md#resource-errors)), so a throttled `board://`/`card://` read surfaces the same way any other resource failure does: as a JSON-RPC-level error whose message includes the retry hint, e.g. `Rate limit exceeded for this token (mcp_compute). Retry after 4 second(s).` — rather than as a `{"error": {...}}` payload in the resource's content.

---

## Connecting a client

Point any MCP client at the endpoint with the token as a Bearer credential. For example, with the reference inspector:

```bash
npx @modelcontextprotocol/inspector
```

Then connect to `http://localhost:8000/mcp` using **Streamable HTTP** transport, adding the `Authorization: Bearer vbn_...` header. The inspector will list the server and its tools.

## Tools

Tool arguments, results and errors:

<a id="user-fields"></a>
<a id="stable-identifiers-uid"></a>
<a id="optimistic-concurrency"></a>
<a id="list_boards"></a>
<a id="which-boards-are-returned"></a>
<a id="the-role-field"></a>
<a id="list_columns"></a>
<a id="list_swimlanes"></a>
<a id="list_cards"></a>
<a id="create_card"></a>
<a id="move_card"></a>
<a id="update_card"></a>
<a id="block_card"></a>
<a id="unblock_card"></a>
<a id="set_dimension_plan"></a>
<a id="archive_card"></a>
- [Read and change boards and cards with MCP tools](mcp-card-tools.md): List boards, columns, swimlanes and cards, and create, move, update, block and archive cards.

<a id="board_flow_metrics"></a>
<a id="aging_cards"></a>
<a id="needs_attention"></a>
<a id="throughput_forecast"></a>
<a id="list_computed_values"></a>
- [Read flow metrics and computed values with MCP tools](mcp-flow-tools.md): Read flow metrics, aging cards, the needs-attention list, throughput forecasts and computed values.

<a id="result-envelope"></a>
- [Read MCP tool error results](mcp-errors.md): Handle a failed tool call: the result envelope and notes on individual codes.

### Tool errors

> **Added in 1.2**

A tool that can fail for a reason other than "your token can't reach `/mcp` at all" (a bad id, a role or scope that may not write, a WIP limit) returns a structured error as its tool result — never a `500`, and never an unstructured exception message. The error payload has a top-level `error` key instead of the tool's normal payload:

```json
{
  "error": {
    "code": "wip_limit_exceeded",
    "column_name": "In Progress",
    "current_count": 3,
    "wip_limit": 3
  }
}
```

A failed call is marked `isError: true`; see [Result envelope](mcp-errors.md#result-envelope) and the [notes on individual codes](mcp-errors.md).

Every error has a `code` your agent can branch on, and the table below is the complete set. Codes are never removed; new ones may be added in a minor release, so treat an unrecognized `code` as a generic failure rather than crashing.

Most errors also carry a human-readable `detail`. Exactly seven codes do not: `wip_limit_exceeded`, `weight_limit_exceeded`, `swimlane_wip_limit_exceeded`, `swimlane_weight_limit_exceeded` and `class_wip_limit_exceeded` carry only their own fields (`column_name`, `swimlane_name` for the swimlane codes, `class_name` for the class code, and the counters), `validation_error` carries an `errors` object, and `card_creation_not_allowed` carries a `column` message. `internal_error` carries `code` plus whatever fields the underlying error has, normally `detail`.

**Watch out:** Branch on `code`, never on `detail`.

| `code` | Meaning |
|---|---|
| `board_not_found` | The board id does not exist, or exists but you have no role on it (identical either way — Visiban never confirms a board id you cannot see). |
| `card_not_found` | Same, for a card id. |
| `column_not_found` | The column id does not exist, or belongs to a different board than the one you named |
| `swimlane_not_found` | Same as `column_not_found`, for a swimlane id |
| `object_not_found` | Reserved generic not-found code for a lookup with no more specific code above. |
| `permission_denied` | Your board role does not allow this write |
| `force_not_permitted` | Reserved: a `force` override of a WIP or weight limit was requested by someone who is not a board admin |
| `override_reason_required` | Reserved: an assignee override was requested without a reason |
| `invalid_override_reason` | Reserved: the override reason was invalid |
| `invalid_version` | Reserved: the supplied `version` is not an integer |
| `invalid_position` | Reserved: the supplied move `position` is not an integer |
| `invalid_gates_passed` | `move_card`: `gates_passed` (since 1.3) is not an integer, is negative, or is past the target stage's last sub-column. |
| `invalid_gate_reason` | `move_card`: `gate_reason` (since 1.3) is over 500 characters or holds a NUL byte. |
| `analytics_busy` | No analytics slot is free on this server right now |
| `analytics_timeout` | The call ran longer than one analytics request may on this server |
| `analytics_too_large` | The request needs more of the board's movement history than one analytics request may hold |
| `card_creation_not_allowed` | `create_card` targeted a column that has card creation turned off |
| `container_changed` | Reserved: a column, swimlane, or board kept gaining cards while it was being locked for deletion |
| `links_changed` | Reserved: a card's parent/child links kept changing while it was being locked |
| `use_move_endpoint` | Reserved: an update tried to change a card's column, swimlane, or position |
| `card_already_blocked` | `block_card` on a card that already has an open manual block |
| `card_not_blocked` | `unblock_card` on a card with no open manual block |
| `internal_error` | A tool error with no registered code |
| `demo_read_only` | The instance is a shared demo (`DEMO_MODE`) and every MCP write is refused. |
| `missing_scope` | Your token lacks the `mcp:write` scope required for this tool — see above. |
| `maintenance_mode` | The instance is in [maintenance mode](admin.md#maintenance-mode) and your token does not belong to a site admin |
| `throttled` | Your token has exceeded its per-token rate limit |
| `validation_error` | A field failed validation |
| `wip_limit_exceeded` / `wip_hard_blocked` | The target column is at its WIP limit |
| `entry_requirements_unmet` | A forward `move_card`, or a `create_card`, into a column whose entry requirements are unmet, in Block or Hard mode |
| `weight_limit_exceeded` | The target column is at its weight limit (`move_card`, and `create_card`). |
| `swimlane_wip_limit_exceeded` / `swimlane_wip_hard_blocked` | The target swimlane is at its own WIP limit (`move_card`, `create_card`) |
| `swimlane_weight_limit_exceeded` | The target swimlane is at its own weight limit |
| `class_wip_limit_exceeded` / `class_wip_hard_blocked` | The target column is at its limit for the card's class of service (`move_card`) |
| `version_conflict` | The card or its target cell changed under you |

## Resources

<a id="boardboard_id"></a>
<a id="cardcard_id"></a>
<a id="resource-errors"></a>
- [Load a board or card as an MCP resource](mcp-resources.md): Load a board or card in one `resources/read` call.

## Stability and versioning

> **Added in 1.2**

The MCP surface is a public contract from 1.2 and follows the same compatibility rules as the REST API from 1.0 onward. It is **not** experimental.

- **Tool names** (`list_boards`, `list_columns`, `list_swimlanes`, `list_cards`, `create_card`, `move_card`, `update_card`, `archive_card`, and since 1.3 `block_card`, `unblock_card`, `set_dimension_plan`, `board_flow_metrics`, `aging_cards`, `needs_attention`, `throughput_forecast`, `list_computed_values`) and **resource URIs** (`board://{board_id}`, `card://{card_id}`) are never removed or renamed in a minor or patch release.
- **Argument schemas** change additively only: new arguments are optional with a sensible default, and an existing argument is never removed, renamed, made required, or given a different type.
- **Results and error payloads** only gain fields; existing fields keep their name and type. The error `code` values listed under [Tool errors](#tool-errors) are never removed.
- A tool or resource that must go away is marked deprecated here for at least one minor release, and removal needs a major version bump.
- **Resource URIs address objects by integer id.** `board://{board_id}` and `card://{card_id}` take the same integer `id` the tools take, and that scheme is frozen.
    - A `uid` is not accepted in their place.
    - If uid-addressed reads are ever added, they will be new, additional resource templates, and these two will keep working unchanged. *Recorded in 1.3.*
- New tools, resources, optional arguments, and result fields can appear in any minor release, so clients should ignore fields they do not recognize.
- The configuration names `MCP_SERVER_ENABLED`, `MCP_ALLOWED_HOSTS`, `MCP_THROTTLE_*_RATE`, and the `/mcp` path follow the environment-variable rules: they are not renamed, and a rename keeps the old name as a deprecated alias for at least one minor release.

<a id="roadmap"></a>
