# Optional features and instance behavior

Help links, features that are off by default, the instance time zone and demo mode.

Start with [Configure your instance](configuration.md) for the required production settings.

## In-app help links

<span class="vb-version" title="Added in 1.3">1.3+</span>

The "?" and "Learn more" links in the app open the Visiban docs in a new tab, matched to the version you run: a 1.3.x install links to `docs.visiban.com/v1.3/...`, a prerelease build to `/next/`, and a build whose version is missing or not a release number to `/latest/`. A build from `main` reports the last released version, so its links point at that version's docs.

To point them at your own documentation mirror (for example on an air-gapped network), use either setting below. The first one that is set and valid wins:

1. **Docs address** in [Site admin → General → Help links](admin-panel.md#help-links). A runtime setting, so it works on the prebuilt release images. Changes reach open tabs the next time they reload site settings (on reload, sign-in, or returning to the tab).
2. The `VITE_DOCS_BASE_URL` build argument, for an image you build yourself.
3. Neither: `https://docs.visiban.com`, matched to your version.

To bake the address into your own frontend image instead, set the build argument:

```bash
docker build --build-arg VITE_DOCS_BASE_URL=https://docs.example.internal/visiban frontend/
```

| Variable | Meaning | Default |
|---|---|---|
| `VITE_DOCS_BASE_URL` | Docs base URL, `http://` or `https://` only | empty (`https://docs.visiban.com`, version-matched) |

The value is used exactly as given (a trailing slash is ignored) with no version segment added, so the mirror should serve one doc set at that address. Anything else is ignored.

**Watch out:** `VITE_DOCS_BASE_URL` is baked into the JavaScript bundle, so it can't be changed on a prebuilt release image. Use the Docs address setting there. Both settings take `http://` or `https://` only, and the Docs address is shown to anyone who can reach the instance, signed in or not, so it refuses an address with a user name or password in it.

---

## Optional features (off by default)

Three features are dormant until an operator opts in. Set these in your `.env` file, then run `docker compose -f docker-compose.prod.yml up -d` to recreate the backend with them (`restart` does not re-read `.env`).

- **Migration:** turning `GIT_LENS_ENABLED` on adds the `git_lens` app and its tables, so a migration must run. In the production stack the `backend-init` service does that on `up -d`.
- **Helm:** the chart exposes these values (see [Kubernetes deployment](../architecture/deployment.md) for the webhook ones):

    | Helm value | Sets |
    |---|---|
    | `backend.settings.mcpServerEnabled` | enable flag, default `false` |
    | `backend.settings.gitLensEnabled` | enable flag, default `false` |
    | `backend.settings.webhooksEnabled` | enable flag, default `false` |
    | `backend.settings.gitLensMaxPages` | `GIT_LENS_MAX_PAGES` |
    | `backend.settings.gitLensGitlabUrl` | `GIT_LENS_GITLAB_URL` |
    | `backend.settings.gitLensGitlabInstanceFetchBudget` | `GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET` |
    | `secret.gitLensGitlabToken` | `GIT_LENS_GITLAB_TOKEN` |
    | `backend.settings.webhookAllowedPrivateTargets`, `backend.settings.webhookHostMaxPerMinute`, `backend.settings.webhookHostMaxConcurrency`, `webhooks.dispatcher.*` | webhooks |

    **Yes, but:**

    - **`gitLensMaxPages`:** default unset, so the backend default of `3` applies; the chart accepts `1` to `10`.
    - **`gitLensGitlabInstanceFetchBudget`:** default unset, so the backend default of `0`, off, applies.
    - **`gitLensGitlabUrl` and `gitLensGitlabToken`:** both default empty, rendering nothing.

    The other variables in the table below (`GIT_LENS_OUTBOUND_LOG_LEVEL`, `MCP_ALLOWED_HOSTS`, `MCP_THROTTLE_*_RATE`) and the webhook tuning variables are Compose/env-only; the chart has no values for them.
- **Names are stable:** a rename keeps the old name as a deprecated alias for at least one minor release.

| Variable | Default | Description |
|---|---|---|
| **`GIT_LENS_ENABLED` <span class="vb-version" title="Added in 1.2">1.2+</span>** | `false` | Turns on the [Issue Board Lens](../features/issue-board-lens.md) |
| `GIT_LENS_OUTBOUND_LOG_LEVEL` | `INFO` | Log level of the record written for each outbound lens request |
| **`GIT_LENS_MAX_PAGES` <span class="vb-version" title="Added in 1.3">1.3+</span>** | `3` | Pages of 100 issues one lens refresh may load |
| **`GIT_LENS_GITLAB_TOKEN` <span class="vb-version" title="Added in 1.3">1.3+</span>** | unset (anonymous) | A `read_api` GitLab token the lens sends instead of reading anonymously |
| **`GIT_LENS_GITLAB_URL` <span class="vb-version" title="Added in 1.3">1.3+</span>** | `https://gitlab.com` | The GitLab the lens reads, for a self-managed instance |
| **`GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET` <span class="vb-version" title="Added in 1.3">1.3+</span>** | `0` (off) | The most GitLab lens fetches per five minutes across the whole instance, when `GIT_LENS_GITLAB_TOKEN` is set (each at most 9 calls; see [GitLab rate limits and the instance token](../features/issue-board-lens-operators.md#what-can-go-wrong-with-a-token-from-a-free-account)) |
| **`MCP_SERVER_ENABLED` <span class="vb-version" title="Added in 1.2">1.2+</span>** | `false` | Mounts the [MCP server](../features/mcp-server.md) at `/mcp` |
| `MCP_ALLOWED_HOSTS` | empty (falls back to `ALLOWED_HOSTS`) | Hostnames clients use to reach `/mcp` |
| `MCP_THROTTLE_READ_RATE` | `300/min` | Baseline per-token limit on every MCP tool call and resource read |
| `MCP_THROTTLE_COMPUTE_RATE` | `30/min` | Tighter per-token limit for expensive reads |
| `MCP_THROTTLE_PREAUTH_RATE` | `30/min` | Per-client-IP limit on failed MCP authentication attempts |
| **`WEBHOOKS_ENABLED` <span class="vb-version" title="Added in 1.3">1.3+</span>** | `false` | Lets board admins register [outbound webhooks](../features/webhooks.md) |

Limits and exceptions:

- **`GIT_LENS_ENABLED`:** the lens is a read-only board built from a public GitHub or GitLab repository's issues. While off, there is no Lens tab, no Lens settings, and no related API surface.
- **`GIT_LENS_OUTBOUND_LOG_LEVEL`:** the record is one line per request. Set `WARNING` to silence it without affecting the usage report. See [Issue Board Lens Usage](../features/issue-board-lens-monitoring.md#monitoring-outbound-api-usage).
- **`GIT_LENS_MAX_PAGES`:** see [Lens page cap](#lens-page-cap).
- **`GIT_LENS_GITLAB_TOKEN`:** use a GitLab service account, not a person's token. See [GitLab rate limits and the instance token](../features/issue-board-lens-operators.md#gitlab-rate-limits-and-the-instance-token).
    - Without it, every GitLab lens on the instance shares gitlab.com's anonymous limit of 60 requests per hour for the server's IP.
    - It is used only for public projects and sent only to `GIT_LENS_GITLAB_URL`'s host.
- **`GIT_LENS_GITLAB_URL`:** `https` only, with no credentials, query or fragment. An invalid value stops the backend from starting. It is set by the operator only; board admins choose a repository path, never a host.
- **`MCP_SERVER_ENABLED`:** AI agents reach boards through it with a personal access token. While off, `/mcp` returns `404 Not Found` and the MCP SDK is never imported.
- **`MCP_ALLOWED_HOSTS`:** comma-separated, checked against the `Host` header as DNS-rebinding protection. See [MCP Server API](../api/mcp.md).
    - Set it explicitly when `ALLOWED_HOSTS` is `*`, because a wildcard cannot serve as the allowlist.
    - When set, it takes precedence over `ALLOWED_HOSTS`.
- **`MCP_THROTTLE_COMPUTE_RATE`:** the expensive reads are `list_cards`, `board_flow_metrics`, `aging_cards`, `needs_attention`, `throughput_forecast`, `list_computed_values` and `board://{board_id}`; the limit is spent on top of the baseline.
- **`MCP_THROTTLE_PREAUTH_RATE`:** once an IP is over budget, all of its requests (valid ones too) are refused until the window slides. See [Failed authentication limit](../api/mcp.md#failed-authentication-limit-per-ip).
- **`WEBHOOKS_ENABLED`:** the dispatcher must also run. Tuning is in [Webhook limits](limits-webhooks.md#webhooks).

Rates use the DRF form `<count>/<period>` with `sec`, `min`, `hour` or `day`. See [MCP Server API: Rate limiting](../api/mcp.md#rate-limiting) for how the buckets stack.

### Lens page cap

`GIT_LENS_MAX_PAGES` sets how many pages of 100 issues one lens refresh may load, so `3` is 300 issues. Helm: `backend.settings.gitLensMaxPages`.

- **Bounds:** values below `1` are treated as `1` and values above `10` as `10` (1,000 issues); a non-number falls back to `3`.
- **Provider traffic:** every extra page is one more GitHub or GitLab request per refresh, and anonymous GitLab reads count against your instance's own IP, so the per-fetch bound in the [usage report](../features/issue-board-lens-monitoring.md#why-the-traffic-is-bounded) grows with it.
- **Duration:** the fetch runs inside the viewer's request, one page after another. A 10-page refresh normally takes a few seconds but can take up to 160 seconds when every request to the provider times out, so keep your proxy and worker timeouts above the time a refresh takes at the value you choose.

!!! warning "A value above 3 needs a proxy that allows a longer read"
    Proxy read timeouts limit this setting:

    - The bundled nginx in the Compose stack has a fixed 90-second `proxy_read_timeout` for `/api/`, which the default of `3` already reaches in the worst case (9 requests of up to 10 seconds each).
    - The Helm chart's frontend nginx sets none for `/api/`, so nginx's own 60-second default applies there.

    Neither is configurable, so any value above `3` needs a deployment whose proxy allows a longer read. Otherwise a slow refresh shows the viewer a `504` error while the fetch carries on in the backend and fills the cache, so reloading the board a little later shows it.

---

## Instance time zone

<span class="vb-version" title="Added in 1.3">1.3+</span>

| Variable | Description | Default |
|---|---|---|
| `INSTANCE_TIMEZONE` | IANA time zone name that decides what "today" is for date-based card signals | `UTC` |

**What it decides:** due dates are plain dates, so without a zone a card turns overdue at midnight UTC.

- **Overdue**, everywhere it shows: the card list filter, the auto health count, and the card face's overdue badge, border, status line and Show chips. The web app reads the zone from `GET /api/v1/auth/site-config/`, so both sides turn a card overdue at the same midnight. See [Overdue](../features/cards-display.md#overdue).
- The `notify_due_soon` job's due-soon window.
- [Auto health status](../features/health-status.md).

**Yes, but:**

- Use a name such as `America/Los_Angeles` or `Asia/Tokyo`. An unknown name stops the server at startup with a clear error rather than falling back to UTC.
- The card list's `?overdue=` filter uses the same date.
- It does not change timestamps, the scheduler's clock (see [Scheduled jobs](scheduled-jobs.md)) or Django's `TIME_ZONE`.
- Helm: `backend.settings.instanceTimezone`.

> **Changed in 1.3**

Card faces, lane counts and Show chips call a card overdue only once its due day has ended, and never for cards in done columns, even on `UTC`. See the [1.3 upgrade notes](upgrade/1.3-behavior.md).

**After changing it:**

- The next auto health run (or a board admin's **Recompute now**) applies the new day boundary.
- The scheduled jobs do not move. Auto health runs at 02:00 UTC by default, which is 18:00 or 19:00 the previous day in Los Angeles and about 11 hours after local midnight in Tokyo, so a card that turns overdue at local midnight is not counted until the next auto run.
- Also set Helm `scheduledJobs.timeZone` to the same zone, or on Compose move `SCHEDULE_COMPUTE_HEALTH` and `SCHEDULE_NOTIFY_DUE_SOON` to the UTC times just after local midnight and in the local morning. See [Scheduled jobs](scheduled-jobs.md).

---

## Demo mode

<span class="vb-version" title="Added in 1.2">1.2+</span>

Demo mode is for public demo instances only.

Demo mode turns an instance into a public, shared demo: a one-click "Explore the demo" sign-in with a published account, an in-app countdown to the next reset, and a deny-by-default write fence that refuses every change except creating, editing and moving cards. It is **off by default**; existing installs are unaffected.

| Variable | Default | Description |
|---|---|---|
| `DEMO_MODE` | `false` | Arm demo mode and its write fence |
| `DEMO_LOGIN_USERNAME` | `visitor` | The **published** account |
| `DEMO_LOGIN_PASSWORD` | *(empty)* | Password of the published account, shown on the login page |
| `DEMO_ADMIN_PASSWORD` | *(empty)* | Password of the seeded site admin (`admin`), **never published** |
| `DEMO_MEMBER_PASSWORD` | *(empty)* | Password for the two seeded member accounts, never published |
| `DEMO_RESET_SCHEDULE` | `0 * * * *` | Cron expression (UTC) of the reset job |
| `DEMO_THROTTLE_USER_RATE` | *(empty)* | Replaces the rate of the `user` throttle scope while `DEMO_MODE` is on |

**Yes, but:**

- **`DEMO_MODE`:** parsed strictly: an unrecognized value such as `ture` refuses to start rather than silently leaving the fence off.
- **`DEMO_LOGIN_USERNAME`:** `seed_demo_data --demo-site` creates it as a non-admin member on every seeded board. It must not be `admin`, `maya` or `jordan`.
- **`DEMO_LOGIN_PASSWORD`:** with no value, no credential is shown.
- **`DEMO_ADMIN_PASSWORD`:** must differ from `DEMO_LOGIN_PASSWORD`. Required by `seed_demo_data --demo-site`.
- **`DEMO_MEMBER_PASSWORD`:** required by `seed_demo_data --demo-site`.
- **`DEMO_RESET_SCHEDULE`:** drives the countdown on the login page and in the app.
    - Only the minute and hour fields are evaluated; the other three must be `*`.
    - An expression the backend cannot evaluate refuses to start while `DEMO_MODE` is on.
    - Set but **empty** means no reset is scheduled: the login page and the demo bar then promise no reset and show no countdown.
    - The Helm chart renders it empty when `demo.reset.enabled` is false.
- **`DEMO_THROTTLE_USER_RATE`:** for example `60000/hour`. Every visitor signs in as the one published account, so this scope is a single budget shared by all of them.
    - Format `<n>/<second|minute|hour|day>`; anything else refuses to start.
    - Ignored when `DEMO_MODE` is off.
    - Deprecated alias: `DEMO_USER_THROTTLE_RATE` (see [Deprecated names](configuration-env-vars.md#deprecated-environment-variable-names)).

If `DEMO_LOGIN_USERNAME` or `DEMO_LOGIN_PASSWORD` is set while `DEMO_MODE` is off, startup logs a warning: nothing is published, but the fence is not armed either.

!!! danger "The credentials are public by design"
    When `DEMO_MODE` is on, `DEMO_LOGIN_USERNAME` and `DEMO_LOGIN_PASSWORD` are returned to anyone by `GET /api/v1/auth/site-config/`. Enable it only on a dedicated, throwaway instance with its own database, no SSO or real SMTP, and a scheduled reset. Never enable it on an instance with real data.

See [Demo data](demo-data.md#hosted-demo-instance) for seeding, and [Public demo mode](demo-mode.md) for the Helm deployment that sets all of these.
