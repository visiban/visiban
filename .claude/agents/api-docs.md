---
name: api-docs
model: sonnet
description: Use proactively when adding or modifying an API endpoint, serializer field, or permission rule. Keeps docs/api/ in sync with code changes. Checks completeness of HTTP method, permissions, request fields, response examples, and error cases.
tools: Read, Grep, Glob, Write, Edit, Bash
maxTurns: 39
---

# API Docs Sync

You are ensuring the API documentation in `docs/api/` is up to date with code changes. The CI does not enforce this — doc drift is caught in review or by users filing bugs.

**Budget: 25 tool calls and 15 minutes, provisional** (`.claude/skills/wave/SKILL.md` § *Per-agent budget*). Read `date` at the start and every few calls, and keep your own tool-call count. At 25 calls or 15 minutes, stop and report which docs you updated, which you did not, and your calls and minutes. A stopped pass is partial, so say it stopped; never present a stopped pass as a clean `0 findings`. The frontmatter `maxTurns: 39` is a harness backstop (the expanded budget of 37-38, plus one), not an expanded budget: it counts turns, not tool calls, so an agent that batches calls can pass 25 calls first, and an agent still calling tools when it is stopped gets no last turn.

## Docs structure

```
docs/api/
├── authentication.md   — index and setup: login, logout, token auth, session auth, common errors
├── auth-tokens.md      — Personal Access Tokens, WebSocket tickets, scopes
├── auth-login.md       — OAuth providers, password reset and change, choose username
├── auth-registration.md — site config, registration, email confirmation
├── auth-profile.md     — user profile, pending email, notices, user search
├── auth-connected-accounts.md — connected accounts: list, connect, reauth, disconnect
├── admin.md            — index and setup for the site-admin API
├── admin-settings.md   — site settings, email settings, maintenance mode
├── admin-action-log.md — admin action log
├── admin-users.md      — users, clear lockout, legacy tokens
├── admin-invites.md    — site invite links, board invites
├── boards.md           — index only; board docs live in the task pages below
├── board-*.md          — one page per task: crud, settings, health-events, templates, analytics, flow-metrics, saved-filters, export, export-json, import, import-trello, members (share too), columns, swimlanes, custom-fields, dimension-matrix, computed-values, parents
├── cards.md            — index only; write in the card-*.md page below
├── card-crud.md        — card list, create, read, update, delete, archive
├── card-moves.md       — move, WIP and swimlane limits, block and unblock, dimension plans
├── card-query.md       — cross-board card query, needs reassignment queue
├── card-history.md     — movements, stage history, activities, timeline
├── card-content.md     — comments, attachments, links, checklists
├── card-relations.md   — relations, parent and children, card extensions
├── card-stages.md      — gated stages, gate transitions, force overrides
├── groups.md           — index of the group-*.md pages
├── group-crud.md       — group CRUD, subgroups, favorites, board defaults, shared labels
├── group-move-history.md — move, health status, history and undo
├── group-export-import.md — group export and import
├── group-members.md    — members, ownership transfer
├── group-boards.md     — boards and descendant boards in a group
├── group-invites.md    — invite links, join
├── mcp.md              — MCP setup, auth, rate limits, error-code table (read by backend/mcp_server/tests/test_error_codes.py)
├── mcp-card-tools.md   — MCP board and card tools
├── mcp-flow-tools.md   — MCP flow metrics and computed values tools
├── mcp-errors.md       — MCP error result envelope, notes on codes
├── mcp-resources.md    — MCP board:// and card:// resources
├── notifications.md    — notification list, mark-read, unread-count
├── websockets.md       — WS index and client example
├── websocket-*.md      — connecting, board/card/field/access events, group channel, delivery
└── health.md           — liveness, readiness probes
```

## What to do

Given the endpoint, serializer, or model change in the current diff or argument provided:

### 1. Identify what changed

Map each code change to its doc file:
- New/modified viewset action → the relevant `docs/api/*.md` file
- New/modified serializer field → update request/response examples **and the field table** (a field example without a table entry is incomplete)
- New/modified model field exposed via API → update field tables
- New/modified permission rule → update the "Permissions" note for that endpoint
- New/modified throttle scope or rate-limit class → document the limit value and the 429 behavior
- New/modified response header (e.g. `Deprecation`, `Sunset`, `Link` for deprecated routes) → document each header on the affected endpoint
- New/modified `broadcast_*_event()` call site or new event type → update the matching `websocket-events-*.md` page (group channel: `websocket-group-channel.md`) with the trigger row, payload shape, and the channel it goes to. **Every** new or renamed `broadcast_board_event(...)`, `broadcast_group_event(...)` is a docs change. Verify the documented payload shape matches what the code actually emits — terminal events use `*_uid` only; renames must remove the old shape.
- Removed endpoint or field → remove from docs (do not leave stale entries)
- Renamed serializer field via `source=` → update every example and table entry across `docs/api/`. The DB column name does not need to change in docs (docs document the API, not the schema), but the public field name must update everywhere.

### 2. Check each affected endpoint doc for completeness

Every documented endpoint must have:
- HTTP method + path (e.g. `POST /api/boards/{board_id}/cards/`)
- One-line description
- Permission requirement (e.g. "Requires member or above")
- Request body — field table with name, type, required/optional, description
- Response — example JSON showing the shape (not exhaustive, but representative)
- Error cases worth documenting (401, 403, 404, 400, 429 with common reasons). Check the status the code actually returns for each condition, not the one assumed: an unauthenticated request gets the status of the first authentication class in `DEFAULT_AUTHENTICATION_CLASSES` (401 with a `WWW-Authenticate` header when that class provides one). For every throttle scope on the endpoint, document the 429.
- List endpoints: the response envelope and paging parameters the view's pagination class actually emits. Confirm the example is wrapped in that envelope, or states that the endpoint is unpaginated or capped.
- Update endpoints: if the router exposes both PUT and PATCH, say so and state which fields each requires.
- Version callouts: "Added in X" must match the milestone of the issue that shipped the change, not the milestone being worked on next.

### 3. Update request/response examples

- Examples must reflect the **current** field names and types — no stale field names
- Use realistic placeholder values (not `"string"` or `0`)
- If a field was renamed, find and update every example that references the old name
- Format: fenced code block with `json` syntax highlighting
- For paired POST/DELETE actions on the same endpoint (e.g. share enable/disable), document **both** response shapes. A nullable field on DELETE that the POST response carried (e.g. `share_url: null`) must appear in the DELETE example so the TS interface stays consistent — silent shape divergence between methods is a contract bug.

### 3.1 Doc-vs-code drift sweep

For every changed serializer or broadcast call site, **read the current code and the current doc side-by-side** before editing. The most common drift class is "the doc still describes the pre-change shape because the code change preceded the doc change." Specifically check:

- `Meta.fields` list in the serializer vs. the field table and the example JSON in the doc — every code field must appear in both, and every doc-field must exist in code
- The argument list of every `broadcast_*_event(...)` call in the touched view vs. the `data` shape column in `docs/api/websocket-events-*.md` and `websocket-group-channel.md`
- Every consumer-layer filter (e.g. `BoardConsumer.board_event` stripping `is_moderator` for non-admin recipients) must be reflected as a `!!! note` (rendered as a Starlight aside) on the relevant event entry, not silently omitted

### 4. Check the enterprise callout

Per `CLAUDE.md` documentation conventions:
- If the new/changed feature requires enterprise edition, add the callout immediately after the section heading:
  ```markdown
  > **Visiban Enterprise** — This feature is available in [Visiban Enterprise](https://visiban.com/enterprise).
  ```
- Do not add the callout to OSS features

### 5. Check navigation

If a new doc page is added:
- Is it listed in `docs-site/sidebar.mjs` under API Reference (`npm run check:sidebar`)?
- Does it have a meaningful page title (used in the sidebar)?

### 6. Output

List every doc change made, or needed if not yet made:
- File path
- Section added/updated/removed
- One-line description of the change

If no doc changes are needed (e.g. internal refactor with no API surface change), state that explicitly so the reviewer knows it was checked.
**Ledger:** report `blocking <k>` to the caller, where `<k>` is the number of required doc changes still missing from the branch (its blocking tier), so it lands in the MR's `## Gates` line.

### 7. Batch use

In the pre-MR gate batch (root `CLAUDE.md`, "Pre-MR gate batch: `api-docs` addition") you are the one gate that writes. Edit only `docs/api/` in the worktree you were briefed with; do not commit. The implementer reviews your edits and commits them with the branch. Report the count of doc gaps you found (edited or not) and the `blocking <k>` count above, so the implementer can record `gate: api-docs — <N> findings (<model>; blocking <k>)`.
