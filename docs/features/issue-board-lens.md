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

---

## Prerequisites

- **Operator:** sets `GIT_LENS_ENABLED=true`. When it is absent or `false`, there is no Lens tab, no Lens settings, and no related API surface.
- **Board admin configuring the lens:** needs a linked GitHub account (GitHub repositories) or a Visiban login (GitLab public repositories are read anonymously, or with the operator's optional [instance token](#gitlab-rate-limits-and-the-instance-token)).
- **Repository:** only **public repositories** are supported in this release. Private repositories are not accessible.

---

## Enabling the lens (operators)

Set the environment variable before starting the backend:

```bash
GIT_LENS_ENABLED=true
```

In Docker Compose add it to your `.env` file:

```bash
GIT_LENS_ENABLED=true
```

With the Helm chart, set the chart value instead:

> **Added in 1.3**

```yaml
backend:
  settings:
    gitLensEnabled: true
```

Pass the values file on every install and upgrade (`helm upgrade --install visiban oci://ghcr.io/visiban/charts/visiban --version <chart-version> -f my-values.yaml`). Chart versions before 0.8.0 reject this key.

The chart renders `GIT_LENS_ENABLED=true` on every backend pod. Turning it on adds the `git_lens` tables, so the backend pod's `migrate` init container applies them on rollout.

When the variable isn't set, or is `false`, the feature is completely absent from the UI and API. No frontend restart is needed: the UI reads a capability flag from the backend on load.

To monitor how many GitHub/GitLab API calls the lens makes on your instance, see [Monitoring outbound API usage](#monitoring-outbound-api-usage).

---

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

---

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

- Branch and open-MR detection requires the repository to be on **github.com**, **gitlab.com**, or the self-managed GitLab named by `GIT_LENS_GITLAB_URL`. GitLab reads are anonymous unless the operator sets an [instance token](#gitlab-rate-limits-and-the-instance-token).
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

### Filtering the board

Click **Filters** in the Lens toolbar (or press <kbd>f</kbd>) to open the filter row.

A chevron at the right end of the row (**Hide filter bar**) closes it and returns focus to **Filters**; filters stay applied.

| Filter | Behavior |
|---|---|
| **State** | Show only open or only closed issues. |
| **Closed** | With **State: All**, how many closed issues to show *(new in 1.3)* |
| **Milestone** | Scope the board to one milestone |
| **Label** | Tick up to five labels |
| **Assignee** | Scope to a single person |
| **Title or number** | Narrows what is already on screen by issue title or `#number`. |

**Yes, but:**

- **Closed:**
    - The choices are **Hidden**, **Last 20**, **Last 50** (the default), **Last 100**, or **All**. See [Closed issues](#closed-issues).
    - The filter is hidden while a state filter is set.
- **Milestone:** type a title, pick one of the suggestions, or choose **(no milestone)** to see only issues that have not been assigned to one.
- **Label:** labels combine with **and**, so an issue must carry *every* ticked label to appear.
- **Assignee:** one at a time: GitHub and GitLab cannot filter by several assignees in one request.

State, milestone, label, and assignee are applied **at the provider**, before issues are fetched. On a large repository that matters: filtering to a milestone or label reaches issues beyond the issue cap, so a filtered board can show work an unfiltered one can't. The title/number box only narrows the issues already loaded.

### Closed issues

On a repository with a long history, closed issues used to fill the **Done** column and use up the issue cap, crowding out open work. Since 1.3 the lens loads **open issues first**, with the whole issue cap, and then the **50 most recently updated closed issues** on top. Closed issues never count against the cap for open ones.

Change the number with the **Closed** filter. **Hidden** shows open issues only. **All** makes open and closed issues share the cap.

When more closed issues exist than are shown, the provenance banner says so ("Showing up to 50 most recently updated closed issues"; "up to" because on GitHub pull requests count toward the limit and are then left out, so fewer issues can appear). With **Hidden** it says "Closed issues hidden". GitHub and GitLab don't report how many closed issues there are without extra requests, so the banner doesn't give a count.

"Most recently updated" is the closest order both providers offer: a closed issue that someone comments on moves back up the list.

The choice is stored in the page URL like the other filters, so it survives **Refresh**, a change of pivot, and a shared link. It counts as a filter on the **Filters** button when it isn't the default, and **Clear** resets it.

All filters are stored in the page URL, so you can copy and share a filtered board as a link. The **Filters** button shows how many are active; **Clear** removes them all.

!!! note
    Label and assignee suggestions are gathered from the issues loaded so far, so a label used only by issues beyond the cap may not be offered. You can still type a milestone or assignee not in the list — the filter is sent to the provider either way.

### Refreshing data

The lens doesn't poll. Click **Refresh** in the provenance banner above the board to fetch the latest issues.

A **Synced X ago** indicator below the toolbar shows when data was last fetched. Refresh is available to every board role, including viewers.

!!! tip
    Refresh after closing a sprint or milestone to update the board before your retrospective.

**Watch out:** to protect your provider's API rate limit, which everyone viewing the same repository shares, fetches are capped (for GitLab, see also [GitLab rate limits and the instance token](#gitlab-rate-limits-and-the-instance-token)):

- **Refresh:** once every 30 seconds per person, per repository.
- **Pivots and filter changes too:** 12 fetches per five minutes.
- **Overall:** 48 fetches per five minutes across every repository you're viewing.
- **GitLab with an instance token:** if the operator sets an instance-wide ceiling (`GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET`, see [Setting an instance token](#setting-an-instance-token-operators)), everyone on the instance shares that many GitLab fetches per five minutes.

Clicking Refresh inside the cooldown keeps showing the data you already have; the **Synced X ago** indicator won't advance.

---

### Toolbar and view options

> **Changed in 1.3**

The lens uses the same toolbar row as the board:

- The view tabs sit on the left, and the lens controls sit on the right: **Collapse**, **Filters**, the card-layout toggle and the **Columns** and **Swimlanes** pivot dropdowns.
- Switching between **Board** and **Lens** does not move the tabs.
- The row wraps onto a second line on a narrow screen instead of scrolling sideways, so every control stays reachable by mouse and keyboard.
- The **Filters** button carries the same icon as the board's **Filter** button.
- The Summary and Analytics tabs (and the History view, reached from the Activity drawer's **Full history** button, the **Board actions** menu, **H** or the command palette) use the same wrapping row as the Board and Lens tabs.

**Collapse and Expand.** The **Collapse** button reads **Expand** when the view is in the all-collapsed state, matching the board's **Collapse all** / **Expand all** pair in the **Lanes** menu, and **Collapse** otherwise.

It goes by that saved state, not by the lanes currently visible. So if a filter or a change of swimlane pivot leaves every visible swimlane collapsed, it can still read **Collapse**, and clicking it changes nothing you can see.

Screen readers announce "Collapsed all N lanes" or "Expanded all N lanes" after you use any of these, by mouse or keyboard:

- **Collapse all** / **Expand all** in the board's **Lanes** menu
- The lens **Collapse** / **Expand** button
- The lens **Hide all swimlanes** / **Show all swimlanes** menu items

Using the same action twice in a row announces the message again each time.

- **Compact layout** matches the board: cards flow as many per row as fit (each at least about 120 px wide) rather than shrinking, and the lens reuses your existing per-board card-layout preference.
- **Narrow screens:** nothing folds into a menu. At phone widths the controls drop to a second line and the page never scrolls sideways. <span class="vb-version" title="Added in 1.3">1.3+</span>
- **Shortcuts:** the lens picks up the board's keyboard shortcuts. <kbd>F</kbd> toggles the filter row, and <kbd>⌘⇧L</kbd> / <kbd>Ctrl+Shift+L</kbd> switches card layout (see [Keyboard shortcuts](keyboard-shortcuts.md)).

On the lens, **Compact** goes a step further than on the native board: it strips cards down to the essentials (issue number, state, multi-lane indicator, title) for an at-a-glance scan. This is separate from the board's admin-set [Card density](cards.md#card-density); the lens has no admin-controlled density, only this one per-user toggle.

The lens also gained the native board's other view comforts, both shareable via the URL:

- **Collapse** individual swimlanes, or **focus** a single lane (`?lens_collapsed=` and `?lens_focus=`).

---

## GitHub authentication

GitHub reads use the OAuth account linked to the signed-in Visiban user. If your account isn't connected to GitHub, the lens prompts you to link one in **Settings → Connected accounts**.

If your GitHub token expires or is revoked, the lens shows an authentication error with a link to re-authorize. Other board members with a linked GitHub account aren't affected, because reads are per-user.

GitLab public repositories need no linked account. They are read anonymously unless the operator sets an [instance token](#gitlab-rate-limits-and-the-instance-token); with one, reads are authenticated as that token's account but still limited to public projects.

### GitHub's rate limits and terms

These describe the lens's current behavior; nothing here needs configuring. From [GitHub's REST rate-limit docs](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) and [Terms of Service](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service):

- **Unauthenticated:** 60 requests per hour per IP. The lens never reads GitHub anonymously; it requires the viewer's token.
- **Authenticated users:** 5,000 per hour **per user**, shared across all of that user's personal access tokens, OAuth apps and user-authorized apps. A viewer who uses other GitHub tools heavily can see the lens throttled, and the other way around.
- **GitHub App installation tokens:** at least 5,000 per hour, rising with repository count; 15,000 per hour on Enterprise Cloud. The lens doesn't use one.
- **Secondary limits:** about 100 concurrent requests, plus per-minute point limits, independent of the hourly quota. Exceeding them returns `403` or `429`.
- **ToS section H:** "You may not share API tokens to exceed GitHub's rate limitations." Per-viewer tokens comply. Don't pool or share tokens to get around the limits; excessive use can get an account's API access suspended.
- **ToS section B.3:** one free machine account per person, used only for automation. Keep that in mind before creating a "lens bot" GitHub account.

---

<a id="gitlab-rate-limits-and-the-instance-token"></a>

## GitLab rate limits and the instance token <span class="vb-version" title="Added in 1.3">1.3+</span>

Every GitLab read comes from the **Visiban server**, not the viewer's browser. Without a token, all boards and all users on an instance share gitlab.com's anonymous limit for the server's IP address: **60 requests per hour**. That includes everyone behind the same NAT, and every visitor of a demo instance.

**Why one board can use it all:** the shared cache fetches about once a minute while a board is being viewed. Each fetch is 1 to 3 issue pages plus 1 page of recently updated closed issues, plus up to 4 more calls for [Pipeline columns](#pipeline-columns).

That's 120 to 480 calls per hour against a 60-per-hour cap. When gitlab.com answers `429`, the board keeps showing its cached data for up to 10 minutes, then shows a rate-limit error until the hour resets.

### Setting an instance token (operators)

Set two optional environment variables on the backend and restart it:

| Variable | Default | Meaning |
|---|---|---|
| `GIT_LENS_GITLAB_TOKEN` | unset | A `read_api` token sent with every GitLab lens request |
| `GIT_LENS_GITLAB_URL` | `https://gitlab.com` | The GitLab the lens reads |
| `GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET` | `0` (off) | GitLab fetches allowed per five minutes across the **whole instance** while a token is set |

**Yes, but:**

- **`GIT_LENS_GITLAB_TOKEN`:** unset keeps today's anonymous reads exactly.
- **`GIT_LENS_GITLAB_URL`:** set it to a self-managed instance, such as `https://gitlab.example.com` or `https://example.com/gitlab`.
- **`GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET`:**
    - Each fetch is at most 9 calls, so `40` caps the lens at 360 calls per five minutes (4,320 per hour).
    - `0` keeps only the per-user limits. It is ignored without a token.

- **Use a service account.** On gitlab.com, service accounts are available on the **Free** tier since GitLab 18.11 (up to 100 per top-level group, created by a group Owner). A service account isn't tied to one person, and it gets its own per-user rate bucket. Project and group access tokens need Premium or Ultimate.
- **Scope:** `read_api` only. Record the expiry date and rotate the token before it expires. An expired or revoked token makes every GitLab lens show "Could not fetch issues from the provider", and the backend logs a warning saying GitLab rejected `GIT_LENS_GITLAB_TOKEN`.
- **Public projects only.** With a token, the lens first checks the project: it must be `public`, with issues open to everyone (and, for Pipeline columns, the repository and merge requests too).
    - Anything else gets the same "Repository not found" answer an anonymous read gets.
    - Confidential issues are never requested, and any issue GitLab returns without an explicit `confidential: false` is dropped, in case a self-managed instance ignores that filter. So a board admin can't read a private project through the token, even one the service account can see.
    - The check is cached for 5 minutes per project, so after a project is made private its last public board can stay visible for up to about 15 minutes (this check plus the board cache).
- **Give the service account no memberships.** It needs no group or project memberships to read public projects, and should have none. Then a leaked token, or the short window after a project is made private, exposes nothing beyond public data.
- **Never use an admin or `api`-scoped token.** On a self-managed GitLab an admin token reads every project, including issues hidden for banned users, and an `api` token can write. Use `read_api` on a non-admin account.
- **`internal` projects are refused.** On a self-managed GitLab with anonymous access turned off, every project is `internal` or `private`, so such an instance shows nothing unless its projects are `public`.
- **Troubleshooting:** if every token-mode lens answers "Repository not found" on a self-managed GitLab, check that its project API returns `issues_access_level`, `repository_access_level` and `merge_requests_access_level`. An instance that doesn't return them is refused by design.
- **The token goes to one host.** It is sent only to `GIT_LENS_GITLAB_URL`'s host. Board admins choose a repository path, never a host.
- **The URL is validated at startup:** `https` only, no `user:password@`, no query, fragment, percent-escapes or `..`. A bad value stops the backend from starting with an error that doesn't repeat the value.
- **Confirm the mode:** at startup the backend logs `git_lens gitlab mode=token host=gitlab.com` (or `mode=anonymous`). The token itself is never logged.

### What can go wrong with a token from a Free account

- **Sustained cap.** The service account gets 5,000 requests per hour. Work it out as calls per fetch × boards being viewed × 60 fetches per hour.
    - At the default of up to 4 calls per fetch for an unfiltered issue board (3 issue pages and 1 closed-issues page), 20 boards open all day use about 4,800 per hour.
    - Add about 240 more for the project visibility check, which is cached for 5 minutes and so is one call per project per 5 minutes rather than one per fetch.
    - Pipeline columns or a raised `GIT_LENS_MAX_PAGES` add more.
- **One account can use the whole bucket.** The per-user limits allow 48 fetches per five minutes, up to about 5,000 calls an hour, so any user who can create a board could use up a Free service account's hourly cap on their own.
    - Set `GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET` to cap the whole instance: at most that many GitLab fetches per five minutes, for everyone together, each at most 9 calls.
    - It counts fetch attempts, like the per-user limits: a request that claims a slot and then finds another request already fetching the same board serves the cached copy without calling GitLab, so the real call count can be lower, never higher.
    - Pick a value whose hourly total (value × 9 × 12) leaves room under the token's cap, and under your top-level group's if the lens reads your own projects.
    - When the ceiling is reached, boards that are already cached keep showing their cached data, and a board with nothing cached gets the "too many refreshes" error until the five minutes are up.
    - The [usage report](#monitoring-outbound-api-usage) shows the value as `gitlab_instance_fetch_budget`.
- **Burst cap.** Free accounts also get 100 requests per minute. A cold cache, such as after a restart while many boards load at once, can hit it.
- **Shared group bucket.** GitLab also limits each **top-level group** on Free to 5,000 per hour and 400 per minute. Lens reads of a project probably count against that project's top-level group, so a lens pointed at your own Free group's project can compete with your team's CI, git clones and API use: a busy lens could get your own pipelines rate-limited. GitLab's docs don't yet say exactly which bucket is charged.
- **Single-owner risk.** A human's personal access token instead of a service account shares that person's 5,000 per hour with their own `glab`, IDE and agent use, and the lens breaks when they leave or the token expires.
- **Where to look.** A throttled board shows the rate-limit error (`rate_limited`, with the provider's `Retry-After` value when it sends one), and the **Synced X ago** indicator stops advancing while stale data is shown. The [usage report](#monitoring-outbound-api-usage) counts `rate_limited` outcomes for `gitlab`.

### Workarounds

- **Self-host GitLab** and point `GIT_LENS_GITLAB_URL` at it. Self-managed instances set their own limits (**Admin → Settings → Network → User and IP rate limits**), so the gitlab.com tier limits don't apply. This is the main option for heavy use.
- **Upgrade the namespace.** From January 2027, Premium and Ultimate raise the per-user cap to 15,000 and 25,000 per hour.
- **Reduce call volume.** Use milestone, label and assignee filters, avoid Pipeline columns on busy boards, and keep fewer lens boards per repository. The shared cache already turns many viewers of one board into one fetch.
- **Without a token**, expect the 60-per-hour ceiling above: one open board can use it up.

---

## Large repositories

By default the lens loads at most **300 issues** per refresh (three pages of 100). When a repository has more, the provenance banner shows a warning:

> (warning icon) Showing first 300 open issues

The cap then counts open issues only, because closed issues are loaded separately (see the **Closed** filter above). With **Closed: All**, open and closed issues share the cap and the warning reads "Showing first 300 issues". With a filter active it reads "Showing first N matching open issues — more match beyond the fetch limit" instead ("matching issues" with **Closed: All**, or when a **State** filter is set).

The cap applies per refresh. An operator can raise it for the whole instance with `GIT_LENS_MAX_PAGES` (pages of 100, default `3`, at most `10` for 1,000 issues); see [Configuration](../administration/configuration.md).

Each extra page is one more request to the provider per refresh. *(new in 1.3)*

---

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
- **GitLab rate limit:** see [GitLab rate limits and the instance token](#gitlab-rate-limits-and-the-instance-token).

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| The Lens tab doesn't appear. | The operator hasn't set `GIT_LENS_ENABLED=true`, or you're not a board member |
| "Repository not found" error after saving settings. | The repository is private or doesn't exist |
| "GitHub account not linked" prompt. | Link your GitHub account in **Settings → Connected accounts** and reload the Lens tab. |
| "GitHub API error (301)" or another upstream error after the repository was renamed or transferred. | Update the connection's repository slug to the new `owner/name` |
| Issues are missing or stale. | Click **Refresh** in the provenance banner above the board to pull the latest data from the provider. |
| GitLab boards show a rate-limit error or stop updating. | The instance is at gitlab.com's limit. See [GitLab rate limits and the instance token](#gitlab-rate-limits-and-the-instance-token). |
| Every GitLab board shows "Could not fetch issues from the provider", and the backend logs "GitLab rejected GIT_LENS_GITLAB_TOKEN". | The operator's `GIT_LENS_GITLAB_TOKEN` expired or was revoked. Rotate it and restart the backend. |
| The issue cap notice appears. | Filter the view by milestone, label, or assignee to focus on a subset of work |
| A GitHub milestone filter returns an empty board. | No milestone with that exact title exists in the repository |

**Yes, but:**

- **The Lens tab doesn't appear:** confirm the environment variable is set and restart the backend.
- **"Repository not found":** the Issue Board Lens only supports public repositories.
- **"GitHub API error (301)":** the Lens does not follow redirects, so a moved repository returns an upstream error.
- **The issue cap notice:** those filters are applied at the provider, so they reach issues beyond the cap. An operator can raise the cap to at most 1,000 issues with `GIT_LENS_MAX_PAGES`.
- **Empty GitHub milestone filter:** milestone titles are matched exactly, including capitalization, so pick one from the suggestions to be sure.

---

<a id="issue-board-lens-usage"></a>

## Monitoring outbound API usage

Site admins can read `GET /api/v1/admin/git-lens/usage/` to see the lens's outbound GitHub and GitLab calls, and why they have a hard upper bound. The usage report's fields may change while the lens is experimental.

**Why it matters:** the Issue Board Lens reads GitHub and GitLab on behalf of the people viewing a lens board. GitLab reads are anonymous unless the operator sets `GIT_LENS_GITLAB_TOKEN`, so by default they count against your **instance's** IP address and the rate limit gitlab.com applies to it ([details](#gitlab-rate-limits-and-the-instance-token)). GitHub reads use each viewer's own token.

Two surfaces are available only while `GIT_LENS_ENABLED=true`:

- an admin-only **usage report**, served over the API, and
- one **structured log line** for every outbound GitHub/GitLab HTTP call.


### The usage report

Site admins can read `GET /api/v1/admin/git-lens/usage/`. From a shell, pass a [personal access token](personal-access-tokens.md) that carries the `admin` scope:

```bash
curl -H "Authorization: Token vbn_..." https://visiban.example.com/api/v1/admin/git-lens/usage/
```

The report has three parts:

| Section | What it tells you |
|---|---|
| `last_24h` / `current_hour` | For each provider: `outbound_calls` (total HTTP requests made to GitHub or GitLab), `outbound_by_kind` (the same calls broken down by what was read, `issues`, `branches`, `merge_requests` or `milestones`, and by outcome), and `board_requests` (how each lens board load was answered). |
| `hourly` | Outbound calls per provider for each of the last 24 hours, oldest first. |
| `bounds` | The fixed limits that cap the traffic (see [Why the traffic is bounded](#why-the-traffic-is-bounded)). |

#### Outbound call outcomes

| Outcome | Meaning |
|---|---|
| `ok` | The provider answered successfully. |
| `not_found` | The repository does not exist or is not public. |
| `auth_error` | The provider rejected the credential. A viewer's GitHub token may have expired. |
| `rate_limited` | The provider is throttling |
| `http_error` | Any other non-success response from the provider. |
| `network_error` | Timeout, DNS or connection failure. The provider was never reached. |

**Yes, but:**

- **`rate_limited`:** if this count rises steadily for `gitlab`, the instance's IP is at gitlab.com's anonymous limit.

#### Board request outcomes

`board_requests` shows how much of the viewing load the lens cache absorbed. Only the `fetched`, `error` and `error_stale` outcomes contacted the provider.

| Outcome | Meaning |
|---|---|
| `cache_fresh` | Served from cache. No provider call was made. |
| `cache_stale_locked` | Another request was already refreshing the same board, so the cached copy was served. |
| `budget_exhausted_stale` | The viewer hit their fetch limit, or the instance-wide GitLab ceiling was used up, so the cached copy was served. |
| `budget_exhausted_429` | The viewer hit their fetch limit, or the instance-wide GitLab ceiling was used up, and nothing was cached |
| `fetched` | Fresh data was fetched from the provider. |
| `error_stale` | The provider fetch failed, so the last good copy was served. |
| `error` | The provider fetch failed and nothing was cached, so the viewer saw an error. |

**Yes, but:**

- **`budget_exhausted_429`:** the request was refused with `429`. The count does not say which limit it was; the response's `detail` message does.

A healthy instance shows `cache_fresh` well ahead of `fetched`.

#### Retention and accuracy

The counters live in the Redis/Valkey cache as hourly buckets for 24 hours. They are **operational telemetry, not an audit log**: approximate, not attributed to users, and reset if the cache is flushed or restarted. For longer history, collect the log lines below with your normal log pipeline.


### The outbound log line

Every GitHub or GitLab HTTP request the lens makes writes one `INFO` line to the backend's standard output, on the logger `git_lens.outbound`:

```text
git_lens outbound provider=gitlab kind=issues outcome=ok status=200 duration_ms=184 repo=acme/backend
```

| Field | Meaning |
|---|---|
| `provider` | `github` or `gitlab` |
| `kind` | `issues`, `branches`, `merge_requests` or `milestones` |
| `outcome` | Same values as the outbound outcomes above |
| `status` | HTTP status code, or `-` when no response was received |
| `duration_ms` | Wall-clock time of the request |
| `repo` | The public repository slug a board admin configured |

The same fields are attached to the log record as `lens_provider`, `lens_kind`, `lens_outcome`, `lens_status`, `lens_duration_ms` and `lens_repo`, so a JSON log formatter can emit them as structured fields.

The line never contains a token, an `Authorization` header, the request URL, or query parameters. Filter values such as assignee usernames are never logged.

To quiet the line without affecting the usage report, set:

```bash
GIT_LENS_OUTBOUND_LOG_LEVEL=WARNING
```

The default is `INFO`. The logger has nothing to emit while `GIT_LENS_ENABLED` is off.


### Why the traffic is bounded

However many people view it or how they filter, the lens cannot generate unbounded upstream traffic. The report's `bounds` section shows the live limits:

| Limit | Default | Effect |
|---|---|---|
| Shared cache (`cache_soft_ttl_seconds`) | 60 s | One fetch per minute, shared by everyone viewing the same GitLab repository, pivot and filter |
| Calls per fetch (`max_outbound_calls_per_fetch`) | 9 | The most provider calls one fetch can make |
| Fetches per user per repository (`fetch_budget_per_user_repo`) | 12 per 5 min | Covers refreshes, pivots and new filter values alike. |
| Fetches per user across all repositories (`fetch_budget_per_user`) | 48 per 5 min | Stops one account from multiplying its budget by pointing boards at many repositories. |
| Calls per user (`max_outbound_calls_per_user_per_window`) | 432 per 5 min | The product of the two lines above: the most one account can cause, whatever it does. |
| GitLab fetches for the whole instance (`gitlab_instance_fetch_budget`) <span class="vb-version" title="Added in 1.3">1.3+</span> | off (`null`) | Set by `GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET`, in token mode only: every user together gets at most this many GitLab fetches per 5 min. |

**Yes, but:**

- **Shared cache:** GitHub is cached per viewer.
- **Calls per fetch:**
    - The 9 are at most 3 issue pages (`max_issue_pages`, set by `GIT_LENS_MAX_PAGES`), 1 page of recently updated closed issues (read separately since 1.3 so closed issues don't use the open-issue budget), 2 branch pages, 2 merge-request pages and 1 milestone page (GitHub) or 1 project-visibility check (GitLab with an instance token; a fetch reads one provider, so the bound is the same).
    - Each extra issue page adds one call here and ten seconds to the fetch lock.

See [Refresh and rate limits](../api/git-lens.md#refresh-and-rate-limits) for how these limits behave from a viewer's point of view.
