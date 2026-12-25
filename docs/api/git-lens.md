# Mirror a public repo's issues onto a board, read-only

Start the server with `GIT_LENS_ENABLED=true`, then connect a board to a public repository with one `PUT`:

```bash
curl -X PUT -H "Authorization: Token $TOKEN" -H "Content-Type: application/json" \
  -d '{"provider": "github", "repo_slug": "acme/backend"}' \
  http://localhost:8000/api/v1/git-lens/connections/12/
# 200 OK, the saved LensConnection (column_dim defaults to "pipeline", swimlane_dim to "milestone")
```

Then read the grid with `GET /api/v1/git-lens/board/{board_id}/`. `PUT` needs board admin, board owner, or site admin.

**Why it matters:** the REST endpoints are experimental and can change without notice, while the WebSocket events and `git_lens_enabled` are stable.

**Go deeper:** [Endpoints](#endpoints), [Filtering](#filtering), [Refresh and rate limits](#refresh-and-rate-limits), [Admin usage](#admin-usage).

**The big picture:** Issue Board Lens surfaces GitHub or GitLab issues directly inside a Visiban board, pivoted by column and swimlane dimensions.

!!! warning "Experimental feature"
    Read-only and **public repositories only**. The REST endpoints below are subject to change without a deprecation notice until the feature leaves experimental status. The contract surfaces listed under [Stable contract surfaces](#stable-contract-surfaces) are the exception.

## Stable contract surfaces

Four Git Lens surfaces are part of the frozen 1.x API contract and are **not** covered by the experimental notice above. They follow the standard compatibility rules: additive changes only, and removals need a deprecation release or a major version bump.

| Surface | Where it is documented |
|---|---|
| `lens_connection.configured` and `lens_connection.removed` WebSocket events (board channel) | [WebSocket events](websocket-events-access.md#git-lens-events-since-12) |
| The `LensConnection` object as carried in the `lens_connection.configured` payload | [LensConnection](#lensconnection) |
| The `git_lens_enabled` field on the current user (`/auth/user/`) | [User profile](auth-profile.md#user-profile) |
| The `git_lens_enabled` field on `GET /api/v1/auth/site-config/` (same value, public) | [Site configuration](auth-registration.md#get-apiv1authsite-config) |

**Yes, but:** everything else on this page (the REST endpoints, query parameters, and the issue grid response) remains experimental.

The compatibility gate enforces this split: the REST endpoints are listed in `scripts/compat-baseline/experimental.json`, so they stay out of the frozen OpenAPI baseline. See [Experimental operations](../development/api-compat-gate.md#experimental-operations).

The feature is flag-gated: all endpoints below return `404 Not Found` unless the server is started with `GIT_LENS_ENABLED=true`.

All endpoints require authentication (`Authorization: Token <value>`). Unauthenticated requests receive `401 Unauthorized` (with a `WWW-Authenticate: Token` header).

---

## Object reference

### LensConnection

Represents the saved mapping between a Visiban board and a remote issue tracker repository.

| Field | Type | Description |
|---|---|---|
| `id` | integer | Database primary key |
| `provider` | string | Issue tracker provider. One of `"github"` or `"gitlab"` |
| `repo_slug` | string | Repository in `owner/repo` format (e.g. `"acme/backend"`) |
| `column_dim` | string | Dimension used to map issues to board columns. One of `"status"`, `"state"`, `"pipeline"` |
| `swimlane_dim` | string | Dimension used to map issues to swimlanes. One of `"milestone"`, `"assignee"`, `"label"` |
| `created_by` | object \| null | User who created the connection — `{ id, username, display_name, avatar_url }`, or `null` if that user has since been deleted (the connection itself is kept) |
| `created_at` | string | ISO 8601 creation timestamp |
| `updated_at` | string | ISO 8601 timestamp of last update |

### LensData

Returned by the board data endpoint. Contains the full issue grid for a board at fetch time.

| Field | Type | Description |
|---|---|---|
| `columns` | array | Column dimension keys — `[{ key, label }]` |
| `swimlanes` | array | Swimlane dimension keys — `[{ key, label, is_current? }]` |
| `issues` | array | Issue objects (see below) |
| `fetched_at` | string | ISO 8601 timestamp of when the data was fetched from the provider |
| `source` | object | `{ provider, repo, url }` — identifies the upstream source |
| `truncated` | boolean | `true` when the provider returned more issues than the server fetched |
| `total_count` | integer / null | Total issue count reported by the provider, or `null` when the provider does not expose this value |
| `closed_limit` | integer / null | The closed-issue limit applied to this response. Additive field *(new in 1.3)* |
| `closed_truncated` | boolean | `true` when more closed issues exist beyond `closed_limit`. Additive field *(new in 1.3)* |
| `available_milestones` | array of strings | Milestone titles found in the fetched issues, in alphabetical order |

**Yes, but:**

- **`swimlanes`:**
    - Synthetic keys `"__none__"` and `"__nostatus__"` appear with user-friendly labels when issues lack the relevant field.
    - `is_current` is `true` on at most one lane, only when `swimlane_dim=milestone`, marking the milestone currently being worked on (see [Current milestone](#current-milestone)). The field is additive, so treat its absence as `false`.
- **`fetched_at`:** results are cached server-side for ~60 seconds per user + repository + pivot combination.
- **`truncated`:** when `true`, `total_count` (if available) indicates the full result size.
- **`closed_limit`:**
    - See the `closed_limit` query parameter. It is `null` when no limit was applied (a `state` filter is set, or `closed_limit` is `all` or not sent).
    - When it is set, `truncated` refers to **open** issues only.
- **`closed_truncated`:** the provider does not report how many without extra requests, so no count is given; `total_count` is `null` when this is `true`.
- **`available_milestones`:**
    - Intended for the filter's autocomplete. The list is derived from the fetched issues, not an exhaustive repo milestone list (the milestones-list endpoints require auth even for public repos, so they are not called).
    - The `milestone` query parameter accepts any title, including ones not in this list.

**Issue object** (each element of `issues`):

| Field | Type | Description |
|---|---|---|
| `number` | integer | Issue number in the remote repository |
| `title` | string | Issue title |
| `url` | string | URL to the issue on the provider's website |
| `state` | string | `"open"` or `"closed"` |
| `labels` | array | `[{ name, color }]` — `color` is a 6-character hex string without a leading `#` (e.g. `"d73a4a"`) |
| `assignees` | array | `[{ username, avatar_url }]` |
| `milestone` | string / null | Milestone title, or `null` if none |
| `milestone_due` | string / null | Due date of that milestone as an ISO date (`YYYY-MM-DD`), or `null` |
| `milestone_state` | string / null | State of that milestone — `"active"`/`"open"` vs `"closed"` — or `null`. Additive field. |
| `column_keys` | array | List of column dimension key strings this issue maps to |
| `swimlane_keys` | array | List of swimlane dimension key strings this issue maps to |
| `has_branch` | boolean | `true` when a feature branch for this issue exists in the repo |
| `has_open_pr` | boolean | `true` when an open MR/PR references or closes this issue |
| `pipeline_evidence` | object / null | Why the issue landed in its pipeline column (see [PipelineEvidence](#pipelineevidence) below) |

**Yes, but:**

- **`milestone_due`:** carried through from the provider so current-milestone detection needs no second API call. Additive field.
- **`swimlane_keys`:** an issue may appear in **multiple** swimlane keys (e.g. when it carries more than one label and `swimlane_dim` is `"label"`); the UI renders it in each matching lane.
- **`has_branch`, `has_open_pr`:** always `false` when `column_dim` is not `"pipeline"`.
- **`pipeline_evidence`:** `null` when `column_dim` is not `"pipeline"`, or when the issue has no linked branch or open MR.

### PipelineEvidence

Present on an issue when `column_dim=pipeline` and the issue has a linked branch or open MR. `null` otherwise.

| Field | Type | Description |
|---|---|---|
| `branch` | string / null | Name of the feature branch driving a "Doing" placement, or `null` if none |
| `mr_number` | integer / null | Number of the open MR/PR driving a "Review" placement, or `null` if none |
| `mr_url` | string / null | URL to the open MR/PR on the provider's website, or `null` if none |
| `mr_closes` | boolean | `true` when the MR's closing pattern explicitly targets this issue |

### Pipeline column dimension

When `column_dim` is `"pipeline"` the board always renders exactly five fixed columns regardless of issue state:

| Key | Label | Placement condition |
|---|---|---|
| `backlog` | Backlog | Default — no milestone, no branch, no open MR, issue is open |
| `todo` | To Do | Issue has a milestone but no branch and no open MR |
| `doing` | Doing | A feature branch for the issue exists in the repo |
| `review` | Review | An open MR/PR references or closes the issue |
| `done` | Done | Issue is closed |

Placement uses a first-match ladder in the order shown above (e.g. a closed issue with an open MR still lands in `done`). All five columns are always present in the `columns` array of the response, even when they contain no issues.

!!! note
    Branch and open-MR detection requires the connected repository to be on **github.com**, **gitlab.com**, or the self-managed GitLab named by `GIT_LENS_GITLAB_URL`. GitLab reads are anonymous unless the operator sets `GIT_LENS_GITLAB_TOKEN`, which is used for public projects only (see [GitLab rate limits and the instance token](../features/issue-board-lens-operators.md#gitlab-rate-limits-and-the-instance-token)). The `has_branch`, `has_open_pr`, and `pipeline_evidence` fields are populated only when `column_dim=pipeline`; for all other column dimensions they are `false`, `false`, and `null` respectively.

---

## Endpoints

Read, save, or remove a board's repository connection, and fetch the pivoted issue grid.

**Why it matters:** Visiban saves only the connection; issues come from the provider and are cached briefly.

**Watch out:** any board member can read, but only a board admin or site admin can `PUT` or `DELETE` the connection. A caller with no access to the board gets `404 Not Found`.

### `GET /api/v1/git-lens/connections/{board_id}/`

Retrieve the saved LensConnection for a board.

**Permissions:** Any board member. Callers with no access to the board receive `404 Not Found`.

**Response — 200 OK**
```json
{
  "id": 12,
  "provider": "github",
  "repo_slug": "acme/backend",
  "column_dim": "status",
  "swimlane_dim": "milestone",
  "created_by": {
    "id": 5,
    "username": "alice",
    "display_name": "Alice Smith",
    "avatar_url": null
  },
  "created_at": "2026-05-01T12:00:00Z",
  "updated_at": "2026-05-14T09:22:11Z"
}
```

**Errors**

| Status | Condition |
|---|---|
| `404 Not Found` | Caller has no access to the board, no lens connection is configured for this board, or `GIT_LENS_ENABLED` is not set |

---

### `PUT /api/v1/git-lens/connections/{board_id}/`

Create or replace the LensConnection for a board. If no connection exists, one is created; if one already exists, `provider` and `repo_slug` are replaced and any optional field you omit **keeps its stored value**.

**Permissions:** Board admin, board owner, or site admin. Board members without admin role receive `403 Forbidden`.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `provider` | string | Yes | Issue tracker provider. One of `"github"` or `"gitlab"` |
| `repo_slug` | string | Yes | Repository in `owner/repo` format. Must be a public repository |
| `column_dim` | string | No | Dimension for board columns. One of `"status"`, `"state"`, `"pipeline"` (default: `"pipeline"`) |
| `swimlane_dim` | string | No | Dimension for swimlanes. One of `"milestone"`, `"assignee"`, `"label"` (default: `"milestone"`) |

**Omitted optional fields:** on an existing connection, an omitted `column_dim` or `swimlane_dim` is left unchanged. The defaults above apply only when the connection is first created. Send the field explicitly to change it.

**Example request**
```json
{
  "provider": "github",
  "repo_slug": "acme/backend",
  "column_dim": "status",
  "swimlane_dim": "label"
}
```

**Response — 200 OK** — the full LensConnection object (same shape as `GET`)
```json
{
  "id": 12,
  "provider": "github",
  "repo_slug": "acme/backend",
  "column_dim": "status",
  "swimlane_dim": "label",
  "created_by": {
    "id": 5,
    "username": "alice",
    "display_name": "Alice Smith",
    "avatar_url": null
  },
  "created_at": "2026-05-01T12:00:00Z",
  "updated_at": "2026-06-06T08:15:00Z"
}
```

**Errors**

| Status | Condition |
|---|---|
| `400 Bad Request` | Invalid `provider` value, malformed `repo_slug` (must be `owner/repo`), unsupported `column_dim` (must be `"status"`, `"state"`, or `"pipeline"`) or `swimlane_dim` value |
| `403 Forbidden` | Caller does not have board admin, owner, or site admin role |
| `404 Not Found` | Board does not exist, or `GIT_LENS_ENABLED` is not set |

---

### `DELETE /api/v1/git-lens/connections/{board_id}/`

Remove the LensConnection for a board.

**Permissions:** Board admin, board owner, or site admin. Board members without admin role receive `403 Forbidden`.

**Response — 204 No Content** — empty body. The call is idempotent: it also returns `204` when no connection was configured, but in that case no `lens_connection.removed` event is broadcast. The event is sent only when a connection was actually deleted.

**Errors**

| Status | Condition |
|---|---|
| `403 Forbidden` | Caller does not have board admin, owner, or site admin role |
| `404 Not Found` | Board does not exist (including a board deleted while the request was in flight), or `GIT_LENS_ENABLED` is not set |

---

### `GET /api/v1/git-lens/board/{board_id}/`

Fetch live issue data from the remote provider for a board, pivoted into columns and swimlanes. The board must have a saved LensConnection (see above).

**Permissions:** Any board member. Callers with no access to the board receive `404 Not Found`.

**Query parameters**

| Parameter | Type | Description |
|---|---|---|
| `column_dim` | string | Override the column pivot dimension for this request only |
| `swimlane_dim` | string | Override the swimlane pivot dimension for this request only |
| `state` | string | Filter by issue state: `"open"` or `"closed"` |
| `milestone` | string | Filter to a single milestone by title |
| `labels` | string | Comma-separated label names |
| `assignee` | string | Filter to issues assigned to a single username |
| `closed_limit` | string | How many closed issues to include when no `state` filter is set *(new in 1.3)* |
| `refresh` | string | `"1"` or `"true"` forces a re-fetch from the provider |

**Yes, but:**

- **`column_dim`:** one of `"status"`, `"state"`, `"pipeline"`. Does not modify the saved connection.
- **`swimlane_dim`:** one of `"milestone"`, `"assignee"`, `"label"`. Does not modify the saved connection.
- **`state`:** any other value (including omitting the parameter) returns all states. Applied **server-side** before the issue set is returned.
- **`milestone`:**
    - Use the synthetic value `"__none__"` to return only issues with no milestone. Max 255 characters. Omitting returns all milestones.
    - Applied **server-side** on both providers (see [Filtering](#filtering)).
- **`labels`:**
    - Applied **server-side** on both providers and **AND-ed**: an issue must carry *every* listed label to match.
    - At most 5 labels; extras are dropped rather than rejected. Values are trimmed, deduplicated and sorted server-side, so `?labels=b,a` and `?labels=a,b` are the same request.
    - Names are matched **case-sensitively** (both providers preserve label case). Each value is capped at 255 characters.
- **`assignee`:**
    - Applied **server-side** on both providers. Max 255 characters.
    - Deliberately single-valued, because neither the GitLab nor the GitHub API can express "assigned to any of N" in one call.
- **`closed_limit`:** values are `"0"`, `"20"`, `"50"`, `"100"` or `"all"`. With a number, open issues are read first with the whole fetch budget, then that many of the **most recently updated** closed issues are read in one extra request, so closed issues never take budget from open ones (`"0"` hides closed issues).
- **`closed_limit`, `"all"`:** the single all-states read of earlier releases, where closed issues share the budget. It is the default, so a request without this parameter returns the same result as before 1.3; any other value is treated as `"all"`.
- **`closed_limit`:** the web app sends `"50"` unless the user picks another value. Ignored when `state` is set.
- **`refresh`:**
    - It gets past the ~60s server cache, so the response carries a fresh `fetched_at`.
    - Rate-limited per user, per repository (see [Refresh and rate limits](#refresh-and-rate-limits)). A request inside the cooldown is served the cached copy instead; it does not error.

All parameters are **optional**. The pivot parameters default to the saved connection, `closed_limit` defaults to `"all"`, `refresh` defaults to off, and the filter parameters (`state`, `milestone`, `labels`, `assignee`) default to "no filter". Unrecognized or
empty values are ignored rather than rejected: a lens URL is a shareable snapshot
that can outlive the data it points at, so a link carrying a stale value still
renders a board instead of returning `400`.

All eight parameters above are declared in the generated OpenAPI schema (`/api/schema/`) when `GIT_LENS_ENABLED=true`, each as an optional string. Accepted values are described, not declared as an `enum`, because unrecognized values are ignored rather than rejected. There is no text-search parameter (see [Filtering](#filtering)).

!!! note
    Ad-hoc pivot overrides via query parameters affect only the current response. The saved LensConnection on the board is not changed.

### Filtering

The `state`, `milestone`, `labels` and `assignee` parameters narrow which issues are returned. All four are applied **server-side** — pushed into the upstream provider query before any fetching occurs — so that a filter can surface issues that fall outside the issue fetch budget: 3 pages × 100 per page (300 issues) by default, configurable per instance with `GIT_LENS_MAX_PAGES` up to 10 pages (1,000 issues). The admin usage report's `bounds.max_issue_pages` shows the live value.

**GitLab** — `state`, `milestone`, `labels` (as `labels=`) and `assignee` (as `assignee_username=`) are all pushed to the GitLab API query. A `?milestone=Sprint+5` request asks GitLab for _only_ that milestone's issues, which means a milestone with more than 300 issues can still be fully retrieved within the budget (the fetch budget applies to the filtered set, not the full repository).

**GitHub** — `state`, `labels` and `assignee` map directly onto the GitHub Issues API parameters of the same names.

For example, `GET /api/v1/git-lens/board/42/?labels=bug,priority-1&assignee=alice` returns only issues that carry both the `bug` and `priority-1` labels **and** are assigned to `alice` — the same AND semantics apply on both providers.

`milestone` is also server-side, but requires one extra step: the GitHub Issues API filters by milestone **number**, not title. The server resolves the title against the repository's milestone roster (`GET /repos/{owner}/{repo}/milestones`, one page of 100, cached for ~10 minutes per user and repository) and sends the resolved number. Two outcomes are possible when the title is not in the roster:

| Roster | Behavior |
|---|---|
| Complete (fewer than 100 milestones) | The milestone genuinely does not exist |
| Capped (a full page of 100 returned) | Resolution is *unknown*, not negative |

**Yes, but:**

- **Complete:** an **empty board** is returned, and no issue request is made.
- **Capped:** the title may exist on a page that was not read. The server falls back to filtering the fetched set client-side and sets `truncated: true`.

The synthetic `"__none__"` value needs no resolution on either provider — GitLab receives its `None` literal and GitHub its `none` literal.

> **Changed in 1.2**

GitHub `milestone` filtering was applied client-side in earlier releases, which silently dropped matching issues outside the 300-issue budget. It is now server-side. No request or response shape changed — only the completeness of the result.

**Text search** — there is no `q` or text-search query parameter. Full-text filtering (by title or issue number) is performed client-side by the SPA over the issues already in the response. Do not pass a text-search value to this endpoint; it is silently ignored.

**Coverage expansion** — when any server-side filter is active, the effective issue set is scoped to it, and the fetch budget applies to the scoped set rather than the full repository. This makes filtering a useful way to deep-dive a large milestone or label without fetching the entire repository.

`available_milestones` lists the milestone titles in the current fetched set, for autocomplete. It comes from the fetched issues, not the provider's full milestone list, so milestones whose issues were not fetched (e.g. beyond the budget on an unfiltered request) do not appear, but passing their title as `?milestone=` still works.

There is deliberately no `available_labels` or `available_assignees` field: every issue already carries its `labels` and `assignees`, so a client can derive both suggestion sets from the response. As with `available_milestones`, a derived list narrows as filters apply; a client that needs a stable suggestion list should accumulate values across responses.

**Response — 200 OK** (`column_dim=state`, the default for `"state"` connections)
```json
{
  "columns": [
    { "key": "open", "label": "Open" },
    { "key": "closed", "label": "Closed" }
  ],
  "swimlanes": [
    { "key": "v2.0", "label": "v2.0" },
    { "key": "v2.1", "label": "v2.1" },
    { "key": "__none__", "label": "No milestone" }
  ],
  "issues": [
    {
      "number": 214,
      "title": "Fix pagination on mobile",
      "url": "https://github.com/acme/backend/issues/214",
      "state": "open",
      "labels": [
        { "name": "bug", "color": "d73a4a" },
        { "name": "mobile", "color": "0075ca" }
      ],
      "assignees": [
        { "username": "alice", "avatar_url": "https://avatars.githubusercontent.com/u/1234?v=4" }
      ],
      "milestone": "v2.0",
      "column_keys": ["open"],
      "swimlane_keys": ["v2.0"],
      "has_branch": false,
      "has_open_pr": false,
      "pipeline_evidence": null
    },
    {
      "number": 198,
      "title": "Update dependencies",
      "url": "https://github.com/acme/backend/issues/198",
      "state": "closed",
      "labels": [],
      "assignees": [],
      "milestone": null,
      "column_keys": ["closed"],
      "swimlane_keys": ["__none__"],
      "has_branch": false,
      "has_open_pr": false,
      "pipeline_evidence": null
    }
  ],
  "fetched_at": "2026-06-06T08:30:00Z",
  "source": {
    "provider": "github",
    "repo": "acme/backend",
    "url": "https://github.com/acme/backend"
  },
  "truncated": false,
  "total_count": 2,
  "closed_limit": null,
  "closed_truncated": false,
  "available_milestones": ["v2.0", "v2.1"]
}
```

**Response — 200 OK** (`?column_dim=pipeline`)
```json
{
  "columns": [
    { "key": "backlog", "label": "Backlog" },
    { "key": "todo",    "label": "To Do" },
    { "key": "doing",   "label": "Doing" },
    { "key": "review",  "label": "Review" },
    { "key": "done",    "label": "Done" }
  ],
  "swimlanes": [
    { "key": "v2.0", "label": "v2.0" },
    { "key": "__none__", "label": "No milestone" }
  ],
  "issues": [
    {
      "number": 214,
      "title": "Fix pagination on mobile",
      "url": "https://github.com/acme/backend/issues/214",
      "state": "open",
      "labels": [{ "name": "bug", "color": "d73a4a" }],
      "assignees": [
        { "username": "alice", "avatar_url": "https://avatars.githubusercontent.com/u/1234?v=4" }
      ],
      "milestone": "v2.0",
      "column_keys": ["review"],
      "swimlane_keys": ["v2.0"],
      "has_branch": true,
      "has_open_pr": true,
      "pipeline_evidence": {
        "branch": "fix/214-mobile-pagination",
        "mr_number": 87,
        "mr_url": "https://github.com/acme/backend/pull/87",
        "mr_closes": true
      }
    },
    {
      "number": 201,
      "title": "Refactor auth middleware",
      "url": "https://github.com/acme/backend/issues/201",
      "state": "open",
      "labels": [],
      "assignees": [],
      "milestone": "v2.0",
      "column_keys": ["doing"],
      "swimlane_keys": ["v2.0"],
      "has_branch": true,
      "has_open_pr": false,
      "pipeline_evidence": {
        "branch": "feat/201-auth-middleware",
        "mr_number": null,
        "mr_url": null,
        "mr_closes": false
      }
    },
    {
      "number": 198,
      "title": "Update dependencies",
      "url": "https://github.com/acme/backend/issues/198",
      "state": "closed",
      "labels": [],
      "assignees": [],
      "milestone": null,
      "column_keys": ["done"],
      "swimlane_keys": ["__none__"],
      "has_branch": false,
      "has_open_pr": false,
      "pipeline_evidence": null
    }
  ],
  "fetched_at": "2026-06-06T08:30:00Z",
  "source": {
    "provider": "github",
    "repo": "acme/backend",
    "url": "https://github.com/acme/backend"
  },
  "truncated": false,
  "total_count": 3,
  "closed_limit": null,
  "closed_truncated": false,
  "available_milestones": ["v2.0"]
}
```

**Errors**

| Status | Body | Condition |
|---|---|---|
| `404 Not Found` | `{ "detail": "..." }` | Board does not exist or the caller has no access to it, no connection is configured, or `GIT_LENS_ENABLED` is not set |
| `409 Conflict` | `{ "detail": "...", "code": "auth_required" }` | Provider is GitHub and the requesting user has not linked their GitHub account |
| `429 Too Many Requests` | `{ "detail": "...", "code": "rate_limited", "retry_after": 47 }` | The provider's API rate limit has been reached |
| `429 Too Many Requests` | `{ "detail": "...", "code": "fetch_budget_exhausted" }` | An upstream-fetch budget is spent and no cached copy exists to serve instead |
| `502 Bad Gateway` | `{ "detail": "...", "code": "lens_error" }` | Upstream provider returned an unexpected error or the request timed out |
| `503 Service Unavailable` | `{ "detail": "...", "code": "lens_unavailable" }` | The cache (Valkey) is unreachable *(1.3+)* |

**Yes, but:**

- **`auth_required`:** the user must connect their GitHub account via profile settings before fetching data.
- **`rate_limited`:** `retry_after` is the number of seconds to wait before retrying.
- **`fetch_budget_exhausted`, which budget:** the caller's own, or *(1.3+)* the instance-wide GitLab ceiling in token mode (see [Refresh and rate limits](#refresh-and-rate-limits)).
- **`fetch_budget_exhausted`, messages:** `detail` says which: the instance-wide case reads that the instance-wide GitLab request limit is used up. `code` is the same for both, and the `budget_exhausted_429` usage counter counts both.
- **`fetch_budget_exhausted`, retry:** there is no `retry_after`; retry after the budget window (5 minutes) elapses.
- **`lens_error`:** redirects are not followed, so a moved or renamed repository (the provider answers `301`) also returns this error; update the connection's repo slug.
- **`lens_unavailable`:** the fetch budgets, refresh cooldown and fetch lock live in the cache, so no upstream request is made and no cached copy can be read. Retry once Valkey is back.

Every `200` carries an `ETag`. Send it back as `If-None-Match` and an unchanged board answers `304 Not Modified` with no body.


## Current milestone

Flags the milestone being worked on, so a client can promote it.

**Why it matters:** with many milestones in the swimlane pivot, the active one is otherwise buried.

When `swimlane_dim=milestone`, the server marks at most one swimlane `is_current: true` — the
milestone being actively worked on — so a client can promote it instead of burying it among
every other milestone.

Detection is automatic; there is no configuration and no per-release maintenance:

1. Among milestones that are **not closed** and have **at least one open issue**, the one whose
   due date is nearest — the next upcoming due date, or, if every candidate is already past, the
   most recent past one (an overdue milestone is still the one in progress). "Past" is judged against
   today in [`INSTANCE_TIMEZONE`](../administration/configuration-features.md#instance-time-zone) (UTC by
   default; *since 1.3*, #3419).
2. Only when **no** candidate carries a due date *and* `column_dim=pipeline`: the milestone with
   the most issues sitting in Doing/Review.
3. Otherwise no lane is marked.

Ties break on milestone title, so the result is stable across fetches. The synthetic
`"__none__"` lane is never marked current.

The precedence is deliberately independent of `column_dim` so the marked lane does not move when
a viewer switches column views — the in-progress signal in rule 2 is only computable under
pipeline columns, so leading with it would make the badge flicker between pivots.

## Refresh and rate limits

Server-side caching and per-user fetch budgets keep upstream traffic bounded.

**Why it matters:** every board that points at the same repository shares the provider's rate limit, so the main limits are per user and repository, not per board: 12 fetches per user per repository, 48 per user across repositories, and an optional instance-wide GitLab budget.

**Watch out:** over budget, you get a cached copy if one exists, otherwise `429 Too Many Requests` with `code: "fetch_budget_exhausted"`.

Board data is cached server-side for ~60 seconds per repository, pivot and filter combination,
shared across everyone viewing that board. `?refresh=1` deliberately bypasses that cache.

**By the numbers:** Three limits bound how much upstream traffic one account can cause, and *(1.3+, #3147)*
an optional fourth bounds the whole instance's GitLab traffic in token mode. The first two are per user
**per repository** — not per board — because the budget being protected is the provider's rate
limit, which every board pointing at the same repository shares:

| Limit | Scope | Window | Behavior when exceeded |
|---|---|---|---|
| One forced refresh (`?refresh=1`) | user + repository | 30 s | The request is served the cached copy. No error; `fetched_at` simply does not advance. |
| 12 upstream fetches from any path | user + repository | 5 min | A cached copy is served if one exists, otherwise `429 Too Many Requests` with `code: "fetch_budget_exhausted"`. |
| 48 upstream fetches from any path | user, all repositories | 5 min | Same behavior |
| *(1.3+)* `GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET` GitLab fetches (off by default) | the whole instance, GitLab in token mode only | 5 min | Same behavior |

**Yes, but:**

- **48 upstream fetches:** backstops the per-repository limit, which is scoped on a repository slug the caller can change at will.
- **Instance budget:**
    - Bounds what every user together can charge to the operator's `GIT_LENS_GITLAB_TOKEN`.
    - Checked last, so a caller already over a personal limit does not spend it. Unset or `0`: no instance ceiling.

The second limit covers cold cache keys as well as forced refreshes. `milestone`, `labels` and
`assignee` all accept free text, so the space of reachable cache keys is unbounded and every new
value is a cache miss that would otherwise reach the provider.

The fetch budget bounds that fan-out structurally rather than by restricting values:

- Minting a distinct cache key *requires* a cold fetch, and the budget is spent before the provider is contacted.
- So the number of keys one account can create can never exceed the number of fetches it is allowed, regardless of how many filter dimensions exist.

This is why filter values are never restricted to a known list; scoping to a milestone or label outside the fetched window is the point of filtering server-side.

Filtered responses are retained for a shorter period than the unfiltered board (3 minutes versus
10). The unfiltered board is the hot, genuinely shared entry; filtered combinations are a long
tail that is far less likely to be re-read.

**Yes, but:** refresh is available to **every** board role including viewers — the lens is a read-only surface
whose main audience is viewers, so the cap is on rate, not on role.

---

## Admin usage

Read the lens's outbound call counters and the limits that bound them.

**Why it matters:** an admin can check that the lens stays within provider rate limits.

**Watch out:** counters are approximate and cache-backed, so a cache flush or restart resets them. A personal access token also needs the `admin` scope.

### `GET /api/v1/admin/git-lens/usage/`

Return the lens's outbound GitHub/GitLab API call counters and cache outcomes over the last 24
hours, plus the static limits that bound them. This is operational telemetry, not an audit log:
counters are approximate, cache-backed, bucketed hourly, and retained for 24 hours — they are not
attributed to individual users and reset if the cache is flushed or restarted.

See [Monitoring outbound API usage](../features/issue-board-lens-monitoring.md#monitoring-outbound-api-usage) for what each outcome
means and how to interpret the report; this page only documents the response shape.

**Permissions:** Site admin only. This route carries the same permission chain as every other
`/api/v1/admin/` endpoint — `IsSiteAdmin`, plus the forced-password-change and
forced-username-change gates, plus `TokenHasScope` — so a personal access token must also carry
the `admin` scope (see [Scopes](auth-tokens.md#scopes)).

**Query parameters:** None. The endpoint is read-only.

**Response — 200 OK**

The OpenAPI document names this body `LensUsage`.

The example below trims `outbound_by_kind` to a single provider (`github`) and kind (`issues`)
for brevity. The real response repeats `outbound_by_kind` for every kind
(`issues`, `branches`, `merge_requests`, `milestones`) and every outcome
(`ok`, `not_found`, `auth_error`, `rate_limited`, `http_error`, `network_error`), and
`board_requests` for both `github` and `gitlab`, in `current_hour` and `last_24h` alike.

```json
{
  "generated_at": "2026-09-27T14:00:03.512819+00:00",
  "window_hours": 24,
  "bucket_seconds": 3600,
  "current_hour": {
    "github": {
      "outbound_calls": 14,
      "outbound_by_kind": {
        "issues": {
          "ok": 12,
          "not_found": 0,
          "auth_error": 0,
          "rate_limited": 0,
          "http_error": 1,
          "network_error": 0
        }
      },
      "board_requests": {
        "cache_fresh": 41,
        "cache_stale_locked": 2,
        "budget_exhausted_stale": 0,
        "budget_exhausted_429": 0,
        "fetched": 5,
        "error_stale": 1,
        "error": 0
      }
    }
  },
  "last_24h": {
    "github": {
      "outbound_calls": 302,
      "outbound_by_kind": {
        "issues": {
          "ok": 288,
          "not_found": 1,
          "auth_error": 2,
          "rate_limited": 0,
          "http_error": 4,
          "network_error": 7
        }
      },
      "board_requests": {
        "cache_fresh": 940,
        "cache_stale_locked": 22,
        "budget_exhausted_stale": 0,
        "budget_exhausted_429": 1,
        "fetched": 96,
        "error_stale": 6,
        "error": 0
      }
    }
  },
  "hourly": [
    { "hour": "2026-09-26T15:00:00+00:00", "outbound_calls": { "github": 11, "gitlab": 2 } },
    { "hour": "2026-09-27T14:00:00+00:00", "outbound_calls": { "github": 14, "gitlab": 3 } }
  ],
  "bounds": {
    "fetch_budget_per_user_repo": 12,
    "fetch_budget_per_user": 48,
    "fetch_budget_window_seconds": 300,
    "force_refresh_cooldown_seconds": 30,
    "cache_soft_ttl_seconds": 60,
    "cache_hard_ttl_seconds": 600,
    "cache_filtered_hard_ttl_seconds": 180,
    "max_issue_pages": 3,
    "max_aux_pages": 2,
    "per_page": 100,
    "request_timeout_seconds": 10,
    "max_outbound_calls_per_fetch": 9,
    "max_outbound_calls_per_user_per_window": 432,
    "gitlab_instance_fetch_budget": null
  }
}
```

| Field | Type | Description |
|---|---|---|
| `generated_at` | string | ISO 8601 timestamp of when the report was generated |
| `window_hours` | integer | Retention window in hours (`24`) |
| `bucket_seconds` | integer | Size of each counter bucket in seconds (`3600`) |
| `current_hour` | object | Same shape as `last_24h`, scoped to the current hour's bucket only |
| `last_24h` | object | Keyed by provider (`github`, `gitlab`) |
| `hourly` | array | One entry per hour in the window, oldest first — `{ hour, outbound_calls: { github, gitlab } }` |
| `bounds` | object | The static limits that make the lens's outbound rate provably bounded |

**Yes, but:**

- **`last_24h`:** each value has `outbound_calls` (integer total), `outbound_by_kind` (object keyed by kind, each an object of outcome → count), and `board_requests` (object of board-read outcome → count).
- **`bounds`:**
    - Mirrors the constants enforced by `GET /api/v1/git-lens/board/{board_id}/` (see [Refresh and rate limits](#refresh-and-rate-limits)) so an admin can compare "what happened" against "the most that can happen" without reading source.
    - `bounds.gitlab_instance_fetch_budget` *(1.3+)* (integer or `null`) is the instance-wide GitLab fetch ceiling per window in token mode, `null` when none applies (unset, or no `GIT_LENS_GITLAB_TOKEN`).

**Errors**

| Status | Condition |
|---|---|
| `401 Unauthorized` | Request is not authenticated |
| `403 Forbidden` | Caller is authenticated but not a site admin, has a pending forced password or username change, or the token lacks the `admin` scope |
| `404 Not Found` | `GIT_LENS_ENABLED` is not set — the route is not mounted |
| `405 Method Not Allowed` | Any method other than `GET` |

```bash
curl -H "Authorization: Token vbn_..." \
  https://visiban.example.com/api/v1/admin/git-lens/usage/
```
