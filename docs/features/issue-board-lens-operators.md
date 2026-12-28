# Operate the Issue Board Lens

<span class="vb-version" title="Added in 1.2">1.2+</span>

Turn the lens on, connect the providers, and stay inside their rate limits.

**Why it matters:** every board on the instance shares the same GitLab rate limit.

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

The chart renders `GIT_LENS_ENABLED=true` on every backend and analytics pod. Turning it on adds the `git_lens` tables, so the backend pod's `migrate` init container applies them on rollout.

When the variable isn't set, or is `false`, the feature is completely absent from the UI and API. No frontend restart is needed: the UI reads a capability flag from the backend on load.

To monitor how many GitHub/GitLab API calls the lens makes on your instance, see [Monitoring outbound API usage](issue-board-lens-monitoring.md#monitoring-outbound-api-usage).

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

<a id="gitlab-rate-limits-and-the-instance-token"></a>

## GitLab rate limits and the instance token <span class="vb-version" title="Added in 1.3">1.3+</span>

Every GitLab read comes from the **Visiban server**, not the viewer's browser. Without a token, all boards and all users on an instance share gitlab.com's anonymous limit for the server's IP address: **60 requests per hour**. That includes everyone behind the same NAT, and every visitor of a demo instance.

**Why one board can use it all:** the shared cache fetches about once a minute while a board is being viewed. Each fetch is 1 to 3 issue pages plus 1 page of recently updated closed issues, plus up to 4 more calls for [Pipeline columns](issue-board-lens.md#pipeline-columns).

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
    - It counts fetch attempts, like the per-user limits: a request that claims a slot and then finds another request already fetching the same board serves the cached copy without calling GitLab. The real call count can therefore be lower, never higher.
    - Pick a value whose hourly total (value × 9 × 12) leaves room under the token's cap, and under your top-level group's if the lens reads your own projects.
    - When the ceiling is reached, boards that are already cached keep showing their cached data, and a board with nothing cached gets the "too many refreshes" error until the five minutes are up.
    - The [usage report](issue-board-lens-monitoring.md#monitoring-outbound-api-usage) shows the value as `gitlab_instance_fetch_budget`.
- **Burst cap.** Free accounts also get 100 requests per minute. A cold cache, such as after a restart while many boards load at once, can hit it.
- **Shared group bucket.** GitLab also limits each **top-level group** on Free to 5,000 per hour and 400 per minute. Lens reads of a project probably count against that project's top-level group, so a lens pointed at your own Free group's project can compete with your team's CI, git clones and API use. A busy lens could get your own pipelines rate-limited. GitLab's docs don't yet say exactly which bucket is charged.
- **Single-owner risk.** A human's personal access token instead of a service account shares that person's 5,000 per hour with their own `glab`, IDE and agent use, and the lens breaks when they leave or the token expires.
- **Where to look.** A throttled board shows the rate-limit error (`rate_limited`, with the provider's `Retry-After` value when it sends one), and the **Synced X ago** indicator stops advancing while stale data is shown. The [usage report](issue-board-lens-monitoring.md#monitoring-outbound-api-usage) counts `rate_limited` outcomes for `gitlab`.

### Workarounds

- **Self-host GitLab** and point `GIT_LENS_GITLAB_URL` at it. Self-managed instances set their own limits (**Admin → Settings → Network → User and IP rate limits**), so the gitlab.com tier limits don't apply. This is the main option for heavy use.
- **Upgrade the namespace.** From January 2027, Premium and Ultimate raise the per-user cap to 15,000 and 25,000 per hour.
- **Reduce call volume.** Use milestone, label and assignee filters, avoid Pipeline columns on busy boards, and keep fewer lens boards per repository. The shared cache already turns many viewers of one board into one fetch.
- **Without a token**, expect the 60-per-hour ceiling above: one open board can use it up.

## Large repositories

By default the lens loads at most **300 issues** per refresh (three pages of 100). When a repository has more, the provenance banner shows a warning:

> (warning icon) Showing first 300 open issues

The cap then counts open issues only, because closed issues are loaded separately (see the [**Closed** filter](issue-board-lens-views.md#closed-issues)). With **Closed: All**, open and closed issues share the cap and the warning reads "Showing first 300 issues". With a filter active it reads "Showing first N matching open issues — more match beyond the fetch limit" instead ("matching issues" with **Closed: All**, or when a **State** filter is set).

The cap applies per refresh. An operator can raise it for the whole instance with `GIT_LENS_MAX_PAGES` (pages of 100, default `3`, at most `10` for 1,000 issues); see [Configuration](../administration/configuration-features.md#lens-page-cap).

Each extra page is one more request to the provider per refresh. *(new in 1.3)*
