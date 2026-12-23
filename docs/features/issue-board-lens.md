# See GitHub and GitLab issues as a kanban pivot

<a id="issue-board-lens"></a>

<span class="vb-version" title="Added in 1.2">1.2+</span>

Set `GIT_LENS_ENABLED=true`, then pick a provider and `owner/repo` in **Board Settings → Issue lens** (under Integrations). A read-only **Lens** tab shows that repository's issues as a kanban board.

**Why it matters:** You get a configurable two-dimensional pivot (columns on one axis, swimlanes on the other) that native GitHub and GitLab boards don't offer.

> **OSS core** — The Issue Board Lens is part of the open-source core; no enterprise license is required. See [Open-Core Boundary](../architecture/open-core-boundary.md#issue-board-lens-oss) for the full ruling.

!!! warning "Experimental feature"
    The Issue Board Lens is experimental. Its configuration options and behavior may change in future releases.

**The big picture:** the lens is a live view of the source repository, which stays the single source of truth. There's no sync, no webhooks, and no write-back to the provider. Visiban only reads.

**Yes, but:** public repositories only, read-only, 300 issues per refresh by default (an operator can raise it to 1,000), and manual refresh. See [Limitations in this release](#limitations-in-this-release).

## Prerequisites

- **Operator:** sets `GIT_LENS_ENABLED=true`. When it is absent or `false`, there is no Lens tab, no Lens settings, and no related API surface. See [Enabling the lens](issue-board-lens-operators.md#enabling-the-lens-operators).
- **Board admin configuring the lens:** needs a linked GitHub account (GitHub repositories) or a Visiban login (GitLab public repositories are read anonymously, or with the operator's optional [instance token](issue-board-lens-operators.md#gitlab-rate-limits-and-the-instance-token)).
- **Repository:** only **public repositories** are supported in this release. Private repositories are not accessible.

## Configuring the lens on a board

Only **board admins** can configure the lens.

1. Open the board and choose **Board settings** in the **Board actions ⋮** menu in the board header (or press ⌘, on macOS, Ctrl+, elsewhere).
2. Select **Issue lens** under Integrations.
3. Choose the **Provider**: GitHub or GitLab.
4. Enter the repository in `owner/repo` format, for example `acme/backend` or `torvalds/linux`.
5. Click **Save**.

A **Lens** tab appears in the board sub-navigation, visible to all board members regardless of role.

**Landing tab:** once a lens is configured, opening the board (with no `?view=`, `?card=`, or `?focus=` in the URL) lands on the **Lens** tab instead of the native Board. This is automatic; there's no per-board setting.

**Lens-only boards:** if the board has **no native swimlanes**, the **Board** tab shows in a muted (italic, lower-contrast) style with the tooltip "This board mirrors a repo — no native cards", so it doesn't look like two competing boards. The Board tab is never disabled or hidden: it stays one click (or the `B` key) away, and returns to normal styling as soon as the board has one native swimlane.

**Disconnect:** go to **Board Settings → Issue lens** and click **Remove lens**. The Lens tab disappears immediately.

## Using the lens

### The board view

The Lens tab renders issues as cards on a read-only kanban grid. You can scroll, filter, and inspect issues but cannot drag them, edit them, or create new ones.

### Resizing columns and the swimlane label panel

Drag the thin edge between a column and its neighbor to widen or narrow it, or drag the edge of the swimlane label panel on the left to give milestone, label, or assignee names more (or less) room. This is view-only chrome, like scrolling; it changes nothing in the source repository.

- Columns resize between roughly 160px and 640px; the swimlane label panel between roughly 120px and 480px.
- Each column edge doubles as a keyboard control: focus it with Tab and press the left/right arrow keys to resize in small steps (hold Shift for larger steps).
- Sizes are remembered per board, on the device and browser you resized them in. They don't travel with a shared lens link and aren't synced across devices.

### Columns — the horizontal dimension

> **Changed in 1.2** — a newly configured lens now defaults to the **Pipeline** column view. Existing lenses keep whatever view they were saved with.

A new lens defaults to **Pipeline**: it derives a Backlog → To Do → Doing → Review → Done workflow from repository state, rather than from status labels. Pipeline is the most useful view; Status labels degrades to a plain open/closed split for repositories with no `status::`-style labels.

Change the column dimension with the **Columns** dropdown in the toolbar on the **Lens** tab (a board admin sets the saved default under **Board settings → Issue lens**):

| Option | What becomes a column |
|---|---|
| Pipeline *(default for new lenses)* | A derived Backlog / To Do / Doing / Review / Done workflow — see [Pipeline columns](#pipeline-columns) below |
| Status labels | Labels that match status-style naming conventions (for example `status: in review`, `state: blocked`, or `stage/done`); falls back to **Open** / **Closed** if none are detected |
| Open / Closed | A simple two-column split based on issue state |

#### Pipeline columns

The pipeline view derives a workflow from what's actually happening in the repository, using a first-match ladder:

| Column | An issue lands here when... |
|---|---|
| **Backlog** | None of the below apply — an open issue with no milestone, branch, or open MR |
| **To Do** | The issue has a milestone, but no linked branch or open MR |
| **Doing** | A feature branch for the issue exists in the repository |
| **Review** | An open merge/pull request references or closes the issue |
| **Done** | The issue is closed |

Each card shows the branch name or MR that placed it there, so you see the evidence without opening the issue.

- Branch and open-MR detection requires the repository to be on **github.com**, **gitlab.com**, or the self-managed GitLab named by `GIT_LENS_GITLAB_URL`. GitLab reads are anonymous unless the operator sets an [instance token](issue-board-lens-operators.md#gitlab-rate-limits-and-the-instance-token).
- This evidence is fetched only for the Pipeline view, bounded by the lens's shared cache.
- For the full precedence rules and payload shape, see [Pipeline column dimension](../api/git-lens.md#pipeline-column-dimension) in the API reference.

### Swimlanes — the vertical dimension

By default, swimlanes group issues by **milestone**. Issues with no milestone appear in an **Ungrouped** swimlane at the bottom.

Change the swimlane dimension with the **Swimlanes** dropdown in the toolbar on the **Lens** tab (a board admin sets the saved default under **Board settings → Issue lens**):

| Option | What becomes a swimlane |
|---|---|
| Milestone *(default)* | The issue's assigned milestone |
| Label | Each distinct label becomes a swimlane |
| Assignee | Each assignee becomes a swimlane |

Issues matching multiple swimlane values (for example, an issue with two labels when swimlanes are by label) appear once in each matching swimlane.

#### The current milestone is promoted

When swimlanes are grouped by milestone, the milestone you're working on sorts to the **top** with a **Current** badge. Every other milestone stays visible below it; nothing is hidden or filtered away.

Visiban works out the current milestone itself; there's nothing to configure:

- The open milestone whose due date is nearest wins. If every open milestone is past due, the most recently due one is used, since an overdue milestone is still the one in progress.
- If none have due dates and you use the **Pipeline** column view, the milestone with the most issues in *Doing* and *Review* wins instead.
- If neither applies, no milestone is marked.

The **Ungrouped** swimlane is never marked current.

## Limitations in this release

| Limitation | Detail |
|---|---|
| Public repositories only | Private repositories are not supported |
| GitLab rate limit | Without `GIT_LENS_GITLAB_TOKEN`, every GitLab lens on the instance shares gitlab.com's anonymous 60 requests per hour |
| Read-only | Issues cannot be created, edited, closed, or labeled from Visiban. |
| Single repository per board | Each board can have at most one lens configuration. |
| No automatic refresh | Data must be refreshed manually. |
| Issue cap | At most 300 issues are loaded per refresh by default, 1,000 at most when the operator raises `GIT_LENS_MAX_PAGES`. |
| GitHub OAuth required | GitHub repositories require a linked GitHub account for the user viewing the Lens tab. |

**Yes, but:**

- **Public repositories only:** attempting to configure a private repository produces an error. This holds with a GitLab instance token too.
- **GitLab rate limit:** see [GitLab rate limits and the instance token](issue-board-lens-operators.md#gitlab-rate-limits-and-the-instance-token).

## Troubleshooting

| Symptom | Fix |
|---|---|
| The Lens tab doesn't appear. | The operator hasn't set `GIT_LENS_ENABLED=true`, or you're not a board member |
| "Repository not found" error after saving settings. | The repository is private or doesn't exist |
| "GitHub account not linked" prompt. | Link your GitHub account in **Settings → Connected accounts** and reload the Lens tab. |
| "GitHub API error (301)" or another upstream error after the repository was renamed or transferred. | Update the connection's repository slug to the new `owner/name` |
| Issues are missing or stale. | Click **Refresh** in the provenance banner above the board to pull the latest data from the provider. |
| GitLab boards show a rate-limit error or stop updating. | The instance is at gitlab.com's limit. See [GitLab rate limits and the instance token](issue-board-lens-operators.md#gitlab-rate-limits-and-the-instance-token). |
| Every GitLab board shows "Could not fetch issues from the provider", and the backend logs "GitLab rejected GIT_LENS_GITLAB_TOKEN". | The operator's `GIT_LENS_GITLAB_TOKEN` expired or was revoked. Rotate it and restart the backend. |
| The issue cap notice appears. | Filter the view by milestone, label, or assignee to focus on a subset of work |
| A GitHub milestone filter returns an empty board. | No milestone with that exact title exists in the repository |

**Yes, but:**

- **The Lens tab doesn't appear:** confirm the environment variable is set and restart the backend.
- **"Repository not found":** the Issue Board Lens only supports public repositories.
- **"GitHub API error (301)":** the Lens does not follow redirects, so a moved repository returns an upstream error.
- **The issue cap notice:** those filters are applied at the provider, so they reach issues beyond the cap. An operator can raise the cap to at most 1,000 issues with `GIT_LENS_MAX_PAGES`.
- **Empty GitHub milestone filter:** milestone titles are matched exactly, including capitalization, so pick one from the suggestions to be sure.

## Go further

<a id="filtering-the-board"></a>
<a id="closed-issues"></a>
<a id="refreshing-data"></a>
<a id="toolbar-and-view-options"></a>
[Filter and refresh the Issue Board Lens](issue-board-lens-views.md): filter the lens, include closed issues, refresh, and change view options.

<a id="enabling-the-lens-operators"></a>
<a id="github-authentication"></a>
<a id="githubs-rate-limits-and-terms"></a>
<a id="gitlab-rate-limits-and-the-instance-token-13"></a>
<a id="setting-an-instance-token-operators"></a>
<a id="what-can-go-wrong-with-a-token-from-a-free-account"></a>
<a id="workarounds"></a>
<a id="large-repositories"></a>
<a id="gitlab-rate-limits-and-the-instance-token"></a>
[Operate the Issue Board Lens](issue-board-lens-operators.md): enable the lens, set up authentication, and handle rate limits.

<a id="monitoring-outbound-api-usage"></a>
<a id="the-usage-report"></a>
<a id="outbound-call-outcomes"></a>
<a id="board-request-outcomes"></a>
<a id="retention-and-accuracy"></a>
<a id="the-outbound-log-line"></a>
<a id="why-the-traffic-is-bounded"></a>
<a id="issue-board-lens-usage"></a>
[Monitor the lens's outbound API calls](issue-board-lens-monitoring.md): read the usage report and the outbound log.
