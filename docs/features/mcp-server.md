# Connect an AI agent to your boards

<a id="mcp-server"></a>

<span class="vb-version" title="Added in 1.2">1.2+</span>

Set `MCP_SERVER_ENABLED=true` on the backend, generate a token with the **mcp:read** scope, and point your MCP client at `/mcp`.

**Why it matters:** An agent can answer questions about your pipeline and, with a suitably scoped credential, create, move, update, and archive cards on your behalf.

!!! note "Off by default"
    The MCP server is disabled until an operator sets `MCP_SERVER_ENABLED=true`. While it's off, `/mcp` returns `404 Not Found` and the MCP SDK is never imported.

This guide connects an AI agent (Claude Desktop or any other [Model Context Protocol](https://spec.modelcontextprotocol.io) (MCP) client) to a self-hosted Visiban instance: enabling the server, issuing a credential, and wiring up the client.

For the full tool/resource reference (argument and return shapes, error codes), see [API Reference — MCP Server](../api/mcp.md).

## What is the Visiban MCP server?

MCP is an open protocol that lets AI assistants call tools and read resources exposed by a server, instead of relying only on what a user types into the chat. Visiban's MCP server exposes your boards, columns, swimlanes, cards, and the movement audit trail over this protocol.

Any Streamable HTTP MCP client can connect: Claude Code, Claude Desktop (through a bridge), Claude.ai (via a remote MCP connector), or a custom agent built on the MCP SDK. This guide uses Claude Desktop as the worked example.

## Prerequisites

- A Visiban 1.2+ self-hosted instance (Docker Compose or Helm) with `MCP_SERVER_ENABLED=true` set on the backend (Helm: `backend.settings.mcpServerEnabled: true`, available from Visiban 1.3)
- A Visiban account to generate a Personal Access Token. Any account can generate one; which boards the token can see depends on that account's own access, not on any special admin privilege.
- An MCP-compatible AI client: any client supporting the Streamable HTTP transport, or Claude Desktop with the bridge below

## Generating a Bearer token

The MCP server reuses Visiban's existing [Personal Access Token](personal-access-tokens.md) system; there's no separate "API Tokens" screen in Django admin.

In **Settings > Access tokens**, tick **mcp:read** (plus `mcp:write` only if you want the agent to create, move, update, or archive cards) before generating the token. The default `read` and `write` scopes alone are refused at `/mcp`.

*(1.3+)* an `mcp:*` scope is granted from a signed-in session only. `POST /api/v1/auth/tokens/` answers `403` when such a scope is requested with a token in the `Authorization` header; see the [API reference](../api/auth-tokens.md#post-apiv1authtokens).

For a read-only worked example against demo data, see [Ask Your Own Agent About the Demo Data](mcp-demo-walkthrough.md).

!!! warning "Copy your token now"
    The full token value is shown **only once**, immediately after creation. Copy it to a password manager or secret store before navigating away.

**Watch out:** scopes are **not** hierarchical.

- A token's default `read`/`write` REST scopes don't grant MCP access, and `mcp:read` doesn't grant `mcp:write`.
- A token created before 1.2 has no scopes recorded and is refused at `/mcp` even though it still works over REST. Create a new token instead of reusing an old one.
- See [Personal Access Tokens — Scopes](personal-access-tokens.md#scopes) for the full non-hierarchical-scopes rule.

The `must_change_password` and `must_change_username` account flags apply to MCP as well as the REST API: while either is set on the token's account, `/mcp` returns `403` until the user resolves it in the web app.

## Connecting Claude Desktop

Claude Desktop's `claude_desktop_config.json` is documented for **local** servers that the app starts as subprocesses. To reach `/mcp` from that file, run the [`mcp-remote`](https://github.com/geelen/mcp-remote) bridge, a third-party npm package that needs Node.js 18 or newer:

```json
{
  "mcpServers": {
    "visiban": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://<your-visiban-host>/mcp",
        "--transport",
        "http-only",
        "--header",
        "Authorization:${AUTH_HEADER}"
      ],
      "env": { "AUTH_HEADER": "Bearer <your-token>" }
    }
  }
}
```

Replace `<your-visiban-host>` with your instance's hostname and `<your-token>` with the token you copied. Keep the header argument free of spaces, as shown: some clients split arguments on them. `mcp-remote` refuses plain `http://` except on `localhost` unless you add `--allow-http`, which sends the token unencrypted. Restart Claude Desktop after saving the file.

Claude also offers custom connectors, added in its settings rather than in this file. Anthropic's servers make that connection, so your instance must be reachable from the public internet over HTTPS. See [Anthropic's custom connector guide](https://support.claude.com/en/articles/11175166) for the current steps and authentication options.

Once connected, Claude Desktop lists Visiban as an MCP server with:

- **Tools** — `list_boards`, `list_columns`, `list_swimlanes`, `list_cards`, `board_flow_metrics`, `aging_cards`, `needs_attention`, `throughput_forecast`, `list_computed_values`, and, if your token carries `mcp:write`, `create_card`, `move_card`, `update_card`, `archive_card`, `block_card`, `unblock_card`, `set_dimension_plan`
- **Resources** — the `board` and `card` resource templates (`board://{board_id}`, `card://{card_id}`)

**Watch out:** if the server doesn't appear, check that the URL includes `/mcp`, the token is prefixed `Bearer ` (not `Token `), and `MCP_SERVER_ENABLED` is set on the backend.

## Available tools (OSS)

| Tool | Description | Board role required | Scope required |
|---|---|---|---|
| `list_boards` | List every board the caller can access, with effective role and counts | *(filters to accessible boards)* | `mcp:read` |
| `list_columns` | List a board's columns | any (admin, member, collaborator, viewer) | `mcp:read` |
| `list_swimlanes` | List a board's swimlanes (`contact_email` included for admin/site_admin only) | any | `mcp:read` |
| `list_cards` | List a board's cards, with optional filters | any | `mcp:read` |
| `board_flow_metrics` | Cycle time p50/p85/p95, weekly throughput, WIP per column and blocked time over a window, optionally for one swimlane and one label (*1.3*) | any | `mcp:read` |
| `aging_cards` | Cards sitting in their current column longer than a percentile of that column's historical dwell time, optionally for one swimlane and one label (*1.3*) | any | `mcp:read` |
| `needs_attention` | The Analytics page's Needs attention list: blocked, past the cycle-time p85, or stalled, optionally for one swimlane and one label (*1.3*) | any | `mcp:read` |
| `throughput_forecast` | When the next N cards will be finished, or how many will be finished by a date, from the board's recent pace, optionally for one swimlane and one label (*1.3*) | any | `mcp:read` |
| `list_computed_values` | The board's [computed values](computed-values.md): each definition with its total, average, minimum, maximum or count per swimlane (*1.3*) | any | `mcp:read` |
| `create_card` | Create a card in a column/swimlane cell; enforces WIP/weight limits and entry requirements | admin, member | `mcp:read` + `mcp:write` |
| `move_card` | Move a card to a new column/swimlane/position; enforces WIP/weight limits and [entry requirements](entry-requirements.md) | admin, member | `mcp:read` + `mcp:write` |
| `update_card` | Update title/description/priority/assignee/labels/due date | admin, member | `mcp:read` + `mcp:write` |
| `archive_card` | Soft-delete a card (idempotent) | admin, member | `mcp:read` + `mcp:write` |
| `block_card` | Mark a card blocked with a reason and an optional waiting date (*1.3*, see [Blocked cards](blocked-cards.md)) | admin, member | `mcp:read` + `mcp:write` |
| `unblock_card` | Clear a card's manual block, with an optional resolution (*1.3*) | admin, member | `mcp:read` + `mcp:write` |
| `set_dimension_plan` | Set a card's plan for one check (a dimension field): owner, next action, target date (*1.3*) | admin, member | `mcp:read` + `mcp:write` |

**Moves follow the board's rules.** `move_card` and `create_card` are checked against the same WIP limits, weight limits, [class limits](board-column-limits.md#class-of-service-limits) and entry requirements as a move in the web app or through the REST API.

- A WIP, class or weight limit applies only when the board's **Enforce WIP limits** or **Enforce weight limits** setting is on, the same as in the web app. Entry requirements follow each column's own mode.
- A tool call can't override: there is no `force`, so a limit an admin could override in the web app acts as hard, and an entry-requirements column in **Block** acts as **Hard**.
- A refused call returns a structured error (`wip_limit_exceeded`, `wip_hard_blocked`, `weight_limit_exceeded`, their `swimlane_` forms, `class_wip_limit_exceeded`, `class_wip_hard_blocked`, or `entry_requirements_unmet`) and the card does not move.

The four flow tools answer "how is work moving?" from the flow service behind the [flow metrics](flow-metrics.md) (definitions in the [flow metric definitions](../development/flow-metric-definitions.md)).

**What each tool returns:**

- `board_flow_metrics` cycle time and throughput equal the REST `metrics/cycle-time` and `metrics/throughput` endpoints for the same `days` and swimlane (both default to 90), and its `lead_time` (*new in 1.3*) equals that endpoint's `lead_time` without the per-card samples. WIP comes from the same service, with no REST twin for per-column WIP.
- Its `blocked_summary` is the REST `metrics/blocked` response, reasons ranked by blocked time as on the Analytics page.
- `aging_cards` has no REST or web counterpart; it uses the same dwell service as the heatmap. There is no second dwell comparison per sub-column; each card names the sub-column it is aging in (`sub_column`: `uid`, `name`, and `is_wait` when its time there counts as waiting: the last sub-column, unless [the column counts it as work](sub-columns.md#last-sub-column-work); null outside a column with sub-columns, *1.3*). `aging_cards` follows the [planned-child rule](analytics.md#flow-metric-definitions): a planned child is never aging, and a released one is measured from its release (*1.3*).
- `needs_attention` (*1.3*) is the REST `metrics/attention` response, the Analytics page's Needs attention list, for the same days and filters.
- `throughput_forecast` (*1.3*) is the REST `metrics/forecast` response for one board: send exactly one of `cards` or `by_date`. It returns counts and dates only, and takes no `parent_id`.

**Filters and date ranges:**

- All four take two optional filters, `swimlane_id` and `label_id` (*1.3*), which match the Analytics page's **Swimlane** and **Label** filters; they take no `parent_id`.
- `board_flow_metrics`, `needs_attention` and `throughput_forecast` take `window_days` (default 90) for a rolling window, or `from_date` and `to_date` (`YYYY-MM-DD`, at most 366 days, *1.3*) for a date range like the Analytics page's, never both.
- `aging_cards` has a fixed 90-day history and takes no range but takes `percentile` (default 85).

**Reading the results:** a percentile is `null` when there are too few samples (p50 needs 5, p85 7, p95 20), and throughput counts whole Monday-to-Sunday weeks only, so a window under 35 days always has a `null` weekly median. `null` means "not enough data", never zero. Block reasons and card titles in the results are free text written by board members.

`collaborator` and `viewer` roles can read but not write. A write tool called with either role returns a structured `permission_denied` error, not a `500`. Full argument/return shapes and error codes are in [API Reference — MCP Server — Tools](../api/mcp.md#tools).

## Available resources (OSS)

| Resource | URI | Description |
|---|---|---|
| Board snapshot | `board://{board_id}` | Read-only board snapshot: metadata, columns, swimlanes, up to 200 active cards, and labels. |
| Card detail | `card://{card_id}` | Card detail plus audit history (movements, activities, comments, checklist items). |

**Yes, but:**

- **Board snapshot:** one round trip instead of three `list_*` calls. `cards_total` and `cards_truncated` flag a board with more than 200 active cards. Any board role.
- **Card detail:**
    - Since 1.3 the history holds the 200 newest movements, activities and comments, with a truncation flag each.
    - Requires board membership, any role.

Both resources are read-only and require only the `mcp:read` scope. See [API Reference — MCP Server — Resources](../api/mcp-resources.md#resources) for the exact response shape.

## Rate limiting

Every tool call and resource read counts against a per-token limit (`300/min` by default, configurable via `MCP_THROTTLE_READ_RATE`). `list_cards`, `board_flow_metrics`, `aging_cards`, `needs_attention`, `throughput_forecast`, `list_computed_values` and `board://{board_id}` also count against a tighter, second limit for expensive reads (`30/min` by default, `MCP_THROTTLE_COMPUTE_RATE`).

- Limits are per token, not per IP. A separate per-IP cap, `MCP_THROTTLE_PREAUTH_RATE`, applies only to failed authentication attempts.
- Limits hold across every backend replica.
- A call over the limit gets a structured error with a `retry_after` hint instead of hanging or 500ing.

See [API Reference — MCP Server — Rate limiting](../api/mcp.md#rate-limiting) for exact settings, defaults, and error shape.

## Self-hosted / Docker Compose deployment notes

- The `/mcp` endpoint is served on the same port as the Django app: no additional container, process, or ingress rule. If you terminate TLS behind a reverse proxy, disable response buffering on the `/mcp` location (the bundled Nginx templates and Helm chart already do this).
- Set `MCP_SERVER_ENABLED=true` on the backend service and recreate it (`docker compose -f docker-compose.prod.yml up -d backend backend-analytics`; a plain `restart` does not re-read `.env`). It is off by default, so `/mcp` 404s until it's set.
- **`ALLOWED_HOSTS` / `MCP_ALLOWED_HOSTS`** guard DNS rebinding and apply to every client, browser-based or not: the `Host` header of a request to `/mcp` must match one of these. If `ALLOWED_HOSTS` is `*` (a common self-hosting shortcut), set `MCP_ALLOWED_HOSTS` explicitly to the hostname(s) clients reach `/mcp` on, since a wildcard can't serve as the rebinding allowlist.
- **`CORS_ALLOWED_ORIGINS`** matters only for a *browser-based* MCP client (for example, a custom web agent, or a future Claude.ai in-browser connector); it controls whether a browser may read the response. A native desktop app like Claude Desktop is not subject to CORS, so this setting has no effect on it.

```yaml
# docker-compose.prod.yml
services:
  backend:
    environment:
      MCP_SERVER_ENABLED: "true"
      # Only needed if ALLOWED_HOSTS is "*":
      # MCP_ALLOWED_HOSTS: visiban.example.com
```

## Verifying with MCP Inspector

Before wiring up an AI client, confirm the server is reachable with the reference [MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
npx @modelcontextprotocol/inspector
# Connect to: http://localhost:8000/mcp
# Transport: Streamable HTTP
# Add header: Authorization: Bearer <token>
```

The Inspector should list the server and its tools/resources exactly as described above. If the connection fails, check the backend logs: `401` means the token or scope is wrong; `404` means `MCP_SERVER_ENABLED` isn't set.

## Upgrade path to enterprise

The tools, resources, and Bearer-token authentication above are the full OSS surface. [Visiban Enterprise](https://visiban.com/enterprise) is planned to add:

- OAuth 2.1, so connecting a client no longer means managing a long-lived Bearer token by hand
- prompt templates
- RBAC-scoped tool visibility (hiding tools a caller's role could never use, rather than returning `permission_denied` when they're called)

None of this is implemented yet.
