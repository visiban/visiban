<a id="architecture-overview"></a>

# One Django backend, one React SPA, two datastores

A Django/DRF backend and a React SPA talk over REST and WebSocket, backed by PostgreSQL (15 to 18 supported, 17 bundled) and Valkey 8. Read this first if you're contributing code or evaluating self-hosting.

**Why it matters:** no microservices, queues, or search index: a self-hoster operates two datastores.

See also [Data Model](data-model.md), [Deployment](deployment.md), [Architecture Decision Records](../adr/index.md).

## System components

```
┌─────────────────────────────────────────────────────┐
│                     Browser                         │
│              React 19 + TypeScript SPA              │
│         Vite dev server / Nginx (production)        │
└──────────────────────┬──────────────────────────────┘
                       │ HTTP / REST JSON
                       │ WebSocket (ws://)
┌──────────────────────▼──────────────────────────────┐
│           Django 5 + DRF  (daphne ASGI)             │
│   accounts/   boards/   groups/                     │
│   django-allauth   dj-rest-auth   channels          │
└────────────┬────────────────────────┬───────────────┘
             │ psycopg 3              │ channels-redis
┌────────────▼────────────┐ ┌─────────▼───────────────┐
│      PostgreSQL 17      │ │        Valkey 8          │
│  (primary data store)   │ │(WebSocket channel layer)│
└─────────────────────────┘ └─────────────────────────┘
```

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Python 3.12, Django 5, Django REST Framework |
| ASGI server | daphne (required for WebSocket support) |
| Database | PostgreSQL 15 to 18 supported (17 bundled) |
| Cache / Pub-Sub | Valkey 8 (Docker Compose; Helm — built-in StatefulSet on `valkey/valkey:8-alpine`) |
| Real-time | Django Channels 4, channels-redis |
| Auth | django-allauth (Google / GitHub / GitLab OAuth) + dj-rest-auth |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 3 |
| Drag & Drop | @dnd-kit/core + @dnd-kit/sortable |
| CI/CD | GitLab CI (Ruff, ESLint, pytest, Vitest, Semgrep SAST, pip-audit, kaniko) |
| Infra | Docker Compose, Nginx, Helm (Kubernetes) |

## Django apps

| App | Responsibility |
|---|---|
| `accounts` | Custom `User` model, `SiteSetting` (registration mode, uploads toggle), `PersonalAccessToken`, `InviteLink`, notification preferences, password change, auth provider list |
| `operator_commands` | Management commands that replace Django's built-ins (`changepassword`, `createsuperuser`); no models, templates or URLs; listed first in `INSTALLED_APPS` |
| `boards` | Boards, columns, swimlanes, labels, cards, movements, comments, attachments, checklists |
| `groups` | Group hierarchy, group memberships, invite links |
| `webhooks` | Outbound webhook subscriptions and the `dispatch_webhooks` delivery command; always installed, gated at runtime by `WEBHOOKS_ENABLED` |
| `mcp_server` | [MCP server](../api/mcp.md) — off by default (`MCP_SERVER_ENABLED`); only registered when the flag is on; no models |
| `git_lens` | [Issue Board Lens](../features/issue-board-lens.md) — off by default (`GIT_LENS_ENABLED`); only registered, with its routes and one model, when the flag is on |

## Request lifecycle (REST)

1. Browser sends REST request with session cookie; a non-browser client sends a `PersonalAccessToken` instead
2. DRF authenticates, trying `PATAuthentication`, then `SessionAuthentication`, then `TokenAuthentication` in that order
3. View calls `get_board_role()` or `_require_group_admin()` for the caller's effective role
4. Queryset filtering restricts results to accessible boards/groups
5. Response is serialized to JSON

## WebSocket lifecycle

1. Frontend opens `ws://{host}/ws/boards/{board_id}/` on page load
2. `AuthMiddlewareStack` authenticates the connection via the session cookie; unauthenticated connections close with code 4001.

    - The consumers refuse a handshake by accepting and closing at once (`accounts.ws_auth.refuse_handshake`), because Daphne answers a close before accept with HTTP 403 whatever the code.
    - The handshake-outage `1011` refusals stay before accept and reach a browser as a failed upgrade (1006). See [How a refused handshake reaches the client](../api/websocket-connecting.md#how-a-refused-handshake-reaches-the-client).
    - A caller with no session cookie (a PAT/DRF-token client, a different origin, or a native/CLI client) first requests a short-lived, single-use **ticket** over REST and passes it as `?ticket=` on the upgrade (`accounts.ws_auth.TicketAuthMiddleware`).
    - The ticket only authenticates the connection; it grants no extra authorization
3. On connect, the consumer checks board membership, closing with code 4003 for a non-member (or an account with a pending password or username change), however the connection was authenticated; only an admitted connection joins the `board_{id}` channel group
4. Any mutation (card move, update, delete) calls `broadcast_board_event()` which publishes to Valkey
5. Valkey fans the event out to all consumers in the group
6. Each consumer forwards the event to its WebSocket client
7. The `useBoardSocket` React hook applies the event to local state

## Concurrent edits

Card moves use optimistic concurrency control. Each card's `version` increments when it is moved or its fields change, and a move that sends an outdated `version` gets `409 Conflict` (`version_conflict`). [Delivery guarantees](../api/websocket-delivery.md#delivery-guarantees) lists what does and doesn't increment it.

The web app also uses `version` to order copies of one card, which arrive both as HTTP responses and as `card.*` frames, in no guaranteed order:

- A copy with a lower `version` than the one on screen is discarded. An equal one replaces it, because comment, attachment, checklist, relation, archive, and restore changes don't increment it.
- A failed move puts back only that card's location, and not if a newer version arrived meanwhile.

A full board refresh (reconnect, tab focus, version conflict, or **Refresh board**) takes the server's copy, even an older one, so it repairs a board that missed events. Changes applied while the refresh was in flight survive it (1.3+):

- A card that changed on screen keeps a higher `version`. A card created or restored meanwhile stays, and one deleted or archived meanwhile stays gone.
- Every other change (columns, swimlanes, labels, members, custom field definitions, board settings, share link, star) is applied again, in order, on top of the response.
- Each is applied as the add, edit, removal, or move it was. A reorder or field-list save therefore doesn't remove items the response has and the board had missed.
- A column or swimlane deleted meanwhile takes the cards the response places in it. Cards the response places elsewhere stay. A card created meanwhile in a column or swimlane that is gone by the end is dropped with it.
- The archived-card count is read again after such a delete. If that request fails, the count stays too high until the next refresh.

**Yes, but:**

- A change that doesn't increment `version` can revert until the card's next event, if the server read the board before it. `/full/` now returns an `event_cursor`, but only the first open replays from it ([ADR 0034](../adr/0034-full-event-cursor.md)); a later re-read does not.
- A card you are moving can briefly snap back while the request is in flight. The response puts it in its new place.

<a id="cicd-pipeline"></a>
<a id="which-security-jobs-block-a-merge"></a>

## Deployment

Visiban runs the same images under Docker Compose on one server or under the Helm chart on Kubernetes. [Deployment](deployment.md) covers both and the production images, and [Scaling](scaling.md) says which component to scale first. The CI pipeline that builds and releases the images is described in [CI/CD pipeline](../development/ci-pipeline.md).

## Frontend architecture

The SPA is a single `App.tsx` with React Router v7 routes:

- `/` — Dashboard (boards + group tree)
- `/groups/:id` — Group detail (members, boards, subgroups)
- `/boards/:id` — Board view (DnD kanban grid)
- `/settings` — User settings (profile, locale, appearance, notifications, security)
- `/join/:token` — Invite link landing page
- `/share/:token` — Public read-only board view (no authentication required)
- `/admin` — Site administration panel (site admins only)

State is local React state with optimistic updates on drag-and-drop; there is no global state library.
