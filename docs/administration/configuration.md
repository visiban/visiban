# Configure your instance

Find every secret, credential, and environment variable Visiban needs in local development and production.

**Why it matters:** In production, `DB_PASSWORD`, `REDIS_PASSWORD`, and `APP_VERSION` are required, and `DJANGO_SECRET_KEY` must be unique and kept secret.

**The big picture:** this page covers [production settings](#production-deployment), [reverse proxies](#reverse-proxies-and-the-client-ip), [optional features](#optional-features-off-by-default), [demo mode](#demo-mode), [variables documented elsewhere](#variables-documented-on-other-pages), [health checks](#health-check-endpoints) and [deprecated names](#deprecated-environment-variable-names). Other areas have their own pages:

| Page | Covers |
|---|---|
| [Email](email.md) | SMTP, invite email and the admin-UI mail settings |
| [Limits](limits.md) | Import, attachment, analytics, comment, card link and webhook limits |
| [Sizing](sizing.md) | Backend memory and CPU, the database pool, PostgreSQL locks and Valkey |
| [Local development](../development/local-configuration.md) | `.env` for a development checkout |

---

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

**Yes, but:** the value is used exactly as given (a trailing slash is ignored) with no version segment added, so the mirror should serve one doc set at that address. Anything else is ignored.

**Watch out:** `VITE_DOCS_BASE_URL` is baked into the JavaScript bundle, so it can't be changed on a prebuilt release image. Use the Docs address setting there. Both settings take `http://` or `https://` only, and the Docs address is shown to anyone who can reach the instance, signed in or not, so it refuses an address with a user name or password in it.

---

## Production deployment

### Docker Compose

Create a server-side `.env` file alongside `docker-compose.prod.yml`:

> Secret values (`DJANGO_SECRET_KEY`, OAuth/OIDC client IDs and secrets, `EMAIL_HOST_PASSWORD`, `DEMO_ADMIN_PASSWORD`, `DEMO_MEMBER_PASSWORD`) are used verbatim, including when they start with `$`; they are never treated as references to other variables.

| Variable | Description |
|---|---|
| `APP_VERSION` | Image tag to pull, e.g. `v1.1.0` (**required**) |
| `DB_PASSWORD` | PostgreSQL password (**required**) |
| `REDIS_PASSWORD` | Valkey authentication password (**required**) |
| `VALKEY_MAXMEMORY` | Valkey memory ceiling for `docker-compose.prod.yml` (default `256mb`) |
| `REDIS_URL_PASSWORD` | Valkey password supplied separately from the URLs (not set under Compose) |
| `DATABASE_URL_PASSWORD` | Database password supplied separately from `DATABASE_URL` (optional) |
| `DJANGO_SECRET_KEY` | Production Django signing key |
| `DOMAIN` | Your domain name for Nginx and Certbot, e.g. `app.visiban.com` |
| **`SILENCED_SYSTEM_CHECKS` <span class="vb-version" title="Added in 1.3">1.3+</span>** | Django system-check IDs to silence (optional) |
| `CERTBOT_EMAIL` | Email address for Let's Encrypt expiry notifications |
| OAuth variables | Only needed for providers you enable |

**Yes, but:**

- **`APP_VERSION`:** the compose file fails to start if it is unset; it does not fall back to the mutable `latest` tag (see [Container image retention](container-image-retention.md)). `.env.example` ships a pinned value. The backend strips only a leading `v`: `GET /api/v1/version/` reports bare semver (e.g. `1.1.0`) for a release tag, and serves a non-release value such as `latest` or `dev` back verbatim (see [Version API](../api/version.md)).
- **`DB_PASSWORD`:** there is no default; the compose file errors on startup if it is missing.
- **`REDIS_PASSWORD`:** the Valkey service starts with `--requirepass`, and `REDIS_URL`/`REDIS_CACHE_URL` are built from this value. Generate with `openssl rand -hex 32` (base64 output can contain `/`, which breaks the URL).
- **`VALKEY_MAXMEMORY`:** for example `512mb`. The eviction policy is fixed at `volatile-lru`. Keep it below the container memory limit; see [Valkey memory limit and eviction](sizing.md#valkey-memory-limit-and-eviction).
- **`REDIS_URL_PASSWORD`:** Compose puts the password into `REDIS_URL`/`REDIS_CACHE_URL` itself, from `REDIS_PASSWORD`. The Helm chart sets this variable from a Secret when `valkey.auth.enabled` is true or `externalRedis.existingSecret` is set.
    - The backend percent-encodes it into both URLs, so any character is safe, and keeps a username in the URL (`redis://user@host:6379/0`, a Redis ACL user).
    - It refuses to start if a URL already carries a password too, because the two would compete.
- **`DATABASE_URL_PASSWORD`:** not set under Compose, or by default under Helm.
    - The Helm chart sets it from the `password` key of the Secret named by `postgresql.auth.existingSecret`, and renders `DATABASE_URL` without a password. The chart does not set it when `secret.existingSecret` supplies a complete `database-url`.
    - The backend percent-encodes it into `DATABASE_URL`, so any character is safe.
    - It refuses to start if `DATABASE_URL` already carries a password too, because the two would compete.
- **`DJANGO_SECRET_KEY`:** it **must** be unique and kept secret.
- **`SILENCED_SYSTEM_CHECKS`:** comma-separated, e.g. `accounts.W001,accounts.W002`. Empty by default.
- **OAuth variables:** the same names as in the [local development table](../development/local-configuration.md#environment-variables).

### Helm

Pass sensitive values via a gitignored `values.secret.yaml` file — **never via `--set`** (leaks to shell history and process lists) and **never committed to version control**.

Write it next to where you run Helm and pass it with `-f`. The [Kubernetes quick start](../getting-started/kubernetes.md#2-create-a-secrets-file) generates one; `helm/visiban/values.secret.yaml.example` in the repository lists the common secret keys.

**Tip:** for production clusters, bring your own Kubernetes Secret instead of having the chart create one. Set `secret.existingSecret` to the Secret name and the chart will reference it directly. See [Deployment — Using an existing Kubernetes Secret](helm-operations.md#using-a-pre-existing-secret).

| Key | Description |
|---|---|
| `secret.existingSecret` | Name of a pre-existing K8s Secret to use instead of a chart-created one |
| `secret.djangoSecretKey` | Production Django signing key |
| `postgresql.auth.existingSecret` | Name of a pre-existing K8s Secret for the PG password (key: `password`) |
| `postgresql.auth.password` | PostgreSQL password, used to build the chart-managed `database-url` |
| `backend.settings.frontendUrl` | Full URL of the SPA — allauth redirects here after OAuth login/logout |
| **`backend.settings.silencedSystemChecks` <span class="vb-version" title="Added in 1.3">1.3+</span>** | Django system-check IDs to silence (optional) |
| `backend.settings.siteDomain` | Public hostname for OAuth callback URLs |
| `backend.oauth.google.*` | Google OAuth credentials |
| `backend.oauth.github.*` | GitHub OAuth credentials |
| `backend.oauth.gitlab.*` | GitLab OAuth credentials |
| `backend.oauth.oidc.serverUrl` | OIDC issuer URL |
| `backend.oauth.oidc.clientId` | OIDC client ID |
| `backend.oauth.oidc.clientSecret` | OIDC client secret |
| `backend.oauth.oidc.providerName` | Label on the OIDC login button (default: `SSO`) |
| `backend.outboundTls.extraCA.*` | ConfigMap or Secret holding extra root CAs for outbound TLS; see [Running behind a TLS-inspecting proxy](tls-inspecting-proxy.md) |
| `backend.image.tag` | Image tag to deploy. Defaults to the release the chart version ships |
| `frontend.image.tag` | Image tag to deploy. Defaults to the release the chart version ships |

**Yes, but:**

- **`secret.existingSecret`:** when set, the chart does not create its own Secret, and `secret.djangoSecretKey` is ignored.
- **`postgresql.auth.existingSecret`:** the bundled PostgreSQL and the backend (via `DATABASE_URL_PASSWORD`) both read the password from it, so `postgresql.auth.password` is unused.
- **`postgresql.auth.password`:** an empty or placeholder (`visiban`) value fails the render; set your own password. It is not used, and not checked, when `postgresql.auth.existingSecret` is set.
- **`backend.settings.silencedSystemChecks`:** comma-separated, e.g. `accounts.W002` (becomes `SILENCED_SYSTEM_CHECKS`). With `--set`, escape commas (`a\,b`) or use a values file; otherwise Helm splits on the comma and fails with `key "W001" has no value`.
- **`backend.oauth.oidc.serverUrl`:** set all three OIDC fields to enable generic OIDC login.

Example using a values file:

```bash
helm upgrade --install visiban oci://ghcr.io/visiban/charts/visiban --version <chart-version> \
  --namespace visiban --create-namespace \
  -f values.secret.yaml \
  --set ingress.host=boards.example.com \
  --set ingress.tls.enabled=true \
  --set ingress.tls.secretName=visiban-tls \
  --set backend.settings.allowedHosts=boards.example.com \
  --set backend.settings.corsAllowedOrigins=https://boards.example.com \
  --set backend.settings.frontendUrl=https://boards.example.com \
  --set backend.settings.siteDomain=boards.example.com
```

The chart version sets both image tags, so you don't pass them. The TLS certificate in `visiban-tls` must come from somewhere: see [TLS with cert-manager](../getting-started/kubernetes.md#tls-with-cert-manager). [Pick a chart version](../getting-started/kubernetes.md#1-get-the-chart) explains `<chart-version>`.

---

## Analytics process

<span class="vb-version" title="Added in 1.3">1.3+</span>

Runbook: [Run the analytics process](analytics-process.md).

The bundled proxies send the board analytics routes to a second `daphne` process, so a CPU-heavy Analytics request cannot slow the interactive requests (opening cards, moving them, notifications) that the main process serves. Both processes run the same image and settings and serve the whole API: routing changes only which process answers, never the answer.

| Variable | Default | Description |
|---|---|---|
| `ANALYTICS_PROCESS_ENABLED` | `true` | Compose only |

**Yes, but:**

- **`ANALYTICS_PROCESS_ENABLED`:**
    - `false` makes nginx send analytics to `backend` and leaves the `backend-analytics` container idle.
    - The Helm equivalent is `backend.analyticsProcess.enabled`.

**Routed:** `summary/`, `analytics/` and the `metrics/` actions `cycle-time`, `swimlanes`, `throughput`, `cumulative-flow`, `wip-age`, `dwell`, `blocked`, `attention` and `overview`, under `/api/v1/boards/<id>/`. `metrics/parents/`, `movements/`, the exports, the WebSocket and the MCP server (including its analytics tools) stay on the main process.

**Turning it off on a running Helm release** is briefly visible. Applying `backend.analyticsProcess.enabled: false` removes Service port 8001 and its NetworkPolicy rule at once, and the frontend pods still running keep trying port 8001 first until the checksum-triggered frontend rollout replaces them.

The chart's nginx keeps the main process as a backup for the analytics route:

- Where the cluster refuses connections to the removed port, those requests fall back to it.
- Where it drops them instead, they are not re-sent: each waits out nginx's 60-second connect timeout and gets a `504` until the frontend rollout finishes.

**When the Helm chart's nginx falls back to the main process:** only when an analytics request's own connection to port 8001 is refused or reset, within 2 seconds of nginx starting to send it. That is what happens while no backend pod offers the analytics port: during a 1.2 to 1.3 rolling upgrade, until the first new backend pod is Ready.

Nothing else falls back, on purpose, because the request most likely to fail another way is a heavy one, and re-sending it would put it on the process the separation protects:

- A connect or read timeout is answered `504` and is not re-sent (`proxy_next_upstream error`).
- A request the analytics process drops after more than 2 seconds, for example because the process was killed mid-request, is answered `502` and is not re-sent (`proxy_next_upstream_timeout 2s`). One it drops sooner is re-sent to the main process: nginx cannot tell that from a refused connection.
- A failed request does not move the following ones: each analytics request tries port 8001 first (`max_fails=0`).

**A restart of the `analytics` container is not covered by that fallback.** Kubernetes counts a pod Ready only while all its containers run, and one Service fronts both ports, so the pod leaves the Service until the container runs again: usually a second or two, longer when it keeps crashing and Kubernetes backs off.

- With `backendReplicaCount: 1` the whole API answers `502` for that time; with two or more replicas the other pods serve it.
- The container has no readiness probe, so an analytics process that is only slow never takes the pod out of the Service.
- Compose has no fallback: while `backend-analytics` is down, analytics requests fail and the rest of the API is unaffected.

**Stable:** `ANALYTICS_PROCESS_ENABLED`, `backend.analyticsProcess.enabled` and `backend.analyticsProcess.resources` are a supported 1.3 surface; they will not be renamed or removed without a deprecation period.

**Behind your own reverse proxy or ingress:** a proxy that sends all of `/api/` to the main process keeps working, without the separation. To get it, route the paths above to the analytics process with the same headers and timeouts as `/api/`. For nginx, before your `/api/` location (a regex location wins over a prefix location either way):

```nginx
location ~ ^/api/v1/boards/[0-9]+/(summary|analytics|metrics/(cycle-time|swimlanes|throughput|cumulative-flow|wip-age|dwell|blocked|attention|overview))/$ {
    proxy_pass         http://backend-analytics:8000;   # Helm: http://<fullname>-backend:8001 (visiban-backend for release visiban, my-release-visiban-backend for my-release)
    proxy_set_header   Host              $host;
    proxy_set_header   X-Real-IP         $remote_addr;
    proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header   X-Forwarded-Proto $scheme;
    proxy_read_timeout 90s;
}
```

**Measured:** on a test runner (16 cores), on a board with about a year of history, the p95 of a small interactive request (the notifications count) while Analytics Overviews opened was:

| Overviews open at once | 1 | 2 | 4 | 8 |
|---|---|---|---|---|
| One process | 280-297 ms | 229-251 ms | 201-280 ms | 198-299 ms |
| Two processes (the default) | 26-27 ms | 27-28 ms | 28-33 ms | 28 ms |

- **Overviews:** about as fast with two processes: an Overview p95 of 5.8-5.9 s against 5.5-5.9 s with one, at 8 opens.
- **Memory:** two processes peaked at about 120 MB (main) plus 163-166 MB (analytics), against 165-168 MB for one, across all four counts.
- **Not yet measured:** one CPU, a container CPU quota, small memory limits, and a board with three years of history. The method and the per-run figures are in the [load test notes](../development/nightly-load-test-exit-run.md#exit-run-two-server-processes).

Keep the same `NUM_PROXIES` depth for both routes: both processes read the same setting. Sizing for the second process is in [Backend memory and CPU sizing](sizing.md#the-analytics-process), and the per-process analytics limits in [Analytics limits](limits.md#sizing-analytics-for-your-pod).

## Reverse proxies and the client IP

<span class="vb-version" title="Added in 1.2">1.2+</span>

Per-IP rate limits (the login throttle, the anonymous request ceiling, allauth's failed-login lockout, the [MCP pre-auth failure limit](../api/mcp.md#failed-authentication-limit-per-ip), `MCP_THROTTLE_PREAUTH_RATE`) and the `/admin/` IP allowlist need the visitor's real address. Behind proxies, Visiban reads it from `X-Forwarded-For`, trusting the entry the configured number of proxies appended. Everything to its left is client-supplied.

| Variable | Default | Description |
|---|---|---|
| `NUM_PROXIES` | `1` | Number of reverse proxies in front of the backend that append to `X-Forwarded-For` |

**Yes, but:**

- The default `1` counts this chart's own frontend nginx: correct for Docker Compose and for Helm with the ingress disabled and nothing else in front of the frontend Service.
- Helm renders `2` when `ingress.enabled` is true, `frontend.service.type` is `ClusterIP` and `backend.settings.numProxies` is unset; an explicit value always wins.
- It takes a non-negative integer; anything else refuses to start. Helm: `backend.settings.numProxies`.

**Watch out:** set it to the real depth of your proxy chain.

- **Too low**: every client appears to come from the nearest proxy. One client exhausts the login and anonymous throttles for everyone.
- **Too high**: a client can choose its own address by sending its own `X-Forwarded-For`, and so escape per-IP limits.

**Behind an ingress controller, `1` is too low.** The Helm chart therefore renders `2` by default when its Ingress is enabled and the frontend Service is `ClusterIP` (if the frontend Service is exposed directly, only one hop applies; set `backend.settings.numProxies` to override; an additional proxy in front of the ingress, such as a CDN, needs an explicit value).

**How to count:**

- This chart's frontend nginx always appends one hop (`proxy_add_x_forwarded_for`). An ingress controller in front of it appends its own, so the real chain is two hops deep, not one.
- Count every proxy between the internet and the frontend Service, including the frontend nginx itself.
- The value must equal the number of trusted proxy hops that append to `X-Forwarded-For`.
- Each proxy (including the ingress controller) must be configured to preserve and append the upstream header; check your controller's forwarded-header settings in its documentation.

The hosted demo behind a Cloudflare Tunnel uses `2` (Cloudflare appends the visitor, then the frontend nginx appends the tunnel pod). See [Public demo mode](demo-mode.md).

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

**Yes, but:**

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
- **`MCP_THROTTLE_COMPUTE_RATE`:** the expensive reads are `list_cards`, `board_flow_metrics`, `aging_cards`, `needs_attention`, `list_computed_values` and `board://{board_id}`; the limit is spent on top of the baseline.
- **`MCP_THROTTLE_PREAUTH_RATE`:** once an IP is over budget, all of its requests (valid ones too) are refused until the window slides. See [Failed authentication limit](../api/mcp.md#failed-authentication-limit-per-ip).
- **`WEBHOOKS_ENABLED`:** the dispatcher must also run. Tuning is in [Webhook limits](limits.md#webhooks).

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

## Real-time updates and Valkey

Live board updates need an ASGI server and a Valkey instance (or another Redis-compatible store). Docker Compose and the Helm chart provide both: the backend runs under daphne.

| Environment variable | Used for | Default |
|---|---|---|
| `REDIS_URL` | The WebSocket channel layer | `redis://localhost:6379/0` |
| `REDIS_CACHE_URL` | The Django cache (rate limiting, health checks) | `redis://localhost:6379/1` |

The two are independent. By default they share one host on different databases (`/0` and `/1`), and you can point them at separate instances.

!!! tip
    With one external instance for both, keep different database numbers so cache expiry can't evict channel-layer data. The names and the `redis://` scheme apply to Valkey too.

**Docker Compose:** Valkey is included in the default `docker-compose.yml`, so there is nothing to set up.

**Helm:** use the [bundled Valkey](helm-operations.md#bundled-valkey), the chart's own StatefulSet on `valkey/valkey:8-alpine`:

```yaml
valkey:
  enabled: true
```

Or point at an external instance:

```yaml
valkey:
  enabled: false
externalRedis:
  url: "redis://my-valkey-host:6379/0"
```

**The session cookie must reach `/ws/`** (since 1.3): the handshake authenticates with the same cookie as the REST API.

- Serve `/ws/` from the same host as `/api/`.
- Use `wss://` when the site uses TLS, because the cookie is `Secure`.
- Keep a cookie path that covers `/ws/`.
- Make every reverse proxy, CDN, and load balancer forward the `Cookie` header on the upgrade request.

**Watch out:** if the cookie doesn't arrive, every handshake gets `4001`, which signs web users out as soon as they open a board or group page. See [When production misbehaves](compose-operations.md#when-production-misbehaves).

## Instance time zone

<span class="vb-version" title="Added in 1.3">1.3+</span>

| Variable | Description | Default |
|---|---|---|
| `INSTANCE_TIMEZONE` | IANA time zone name that decides what "today" is for date-based card signals | `UTC` |

**What it decides:** due dates are plain dates, so without a zone a card turns overdue at midnight UTC.

- **Overdue**, everywhere it shows: the card list filter, the auto health count, and the card face's overdue badge, border, status line and Show chips. The web app reads the zone from `GET /api/v1/auth/site-config/`, so both sides turn a card overdue at the same midnight. See [Overdue](../features/cards.md#overdue).
- The `notify_due_soon` job's due-soon window.
- [Auto health status](../features/health-status.md).

**Yes, but:**

- Use a name such as `America/Los_Angeles` or `Asia/Tokyo`. An unknown name stops the server at startup with a clear error rather than falling back to UTC.
- The card list's `?overdue=` filter uses the same date.
- It does not change timestamps, the scheduler's clock (see [Scheduled jobs](scheduled-jobs.md)) or Django's `TIME_ZONE`.
- Helm: `backend.settings.instanceTimezone`.

> **Changed in 1.3**

Card faces, lane counts and Show chips call a card overdue only once its due day has ended, and never for cards in done columns, even on `UTC`. See the [1.3 upgrade notes](upgrade/1.3.md).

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
    - Deprecated alias: `DEMO_USER_THROTTLE_RATE` (see [Deprecated names](#deprecated-environment-variable-names)).

If `DEMO_LOGIN_USERNAME` or `DEMO_LOGIN_PASSWORD` is set while `DEMO_MODE` is off, startup logs a warning: nothing is published, but the fence is not armed either.

!!! danger "The credentials are public by design"
    When `DEMO_MODE` is on, `DEMO_LOGIN_USERNAME` and `DEMO_LOGIN_PASSWORD` are returned to anyone by `GET /api/v1/auth/site-config/`. Enable it only on a dedicated, throwaway instance with its own database, no SSO or real SMTP, and a scheduled reset. Never enable it on an instance with real data.

See [Demo data](demo-data.md#hosted-demo-instance) for seeding, and [Public demo mode](demo-mode.md) for the Helm deployment that sets all of these.

## Environment variables

For SMTP and the `EMAIL_HOST*` variables, see [Email environment variables](email.md#environment-variables).

**The big picture:** Only the first three are required. The rest default to safe local values, but production needs several of them set (see [Step 1](../getting-started/installation.md#step-1-clone-and-configure)). OAuth variables are in [OAuth and SSO](../getting-started/oauth.md).

| Variable | Required | Description |
|---|:---:|---|
| `DJANGO_SECRET_KEY` | Yes | Django secret key. Generate with `python -c "import secrets; print(secrets.token_urlsafe(50))"`. |
| `DATABASE_URL` | Yes | PostgreSQL DSN, e.g. `postgres://user:pass@host:5432/dbname`. |
| `REDIS_URL` | Yes | Valkey DSN for Channels / WebSocket (default in Docker Compose: `redis://valkey:6379/0`). |
| `REDIS_CACHE_URL` | No | Valkey DSN for the Django cache, used for rate limiting and health checks (default: `redis://localhost:6379/1`) |
| `FRONTEND_URL` | No | Full URL of the React SPA (default: `http://localhost:5173`) |
| `DEBUG` | No | Set `True` for local development only. |
| `ALLOWED_HOSTS` | No | Comma-separated hostnames (default: `localhost,127.0.0.1`); **must be set to your real domain in production** |
| `CORS_ALLOWED_ORIGINS` | No | Comma-separated allowed frontend origins (default: `http://localhost:5173`). Also controls `CSRF_TRUSTED_ORIGINS` unless that is set explicitly. |
| `CSRF_TRUSTED_ORIGINS` | No | Overrides CSRF trusted origins independently of `CORS_ALLOWED_ORIGINS`. Defaults to `CORS_ALLOWED_ORIGINS`. |
| `SITE_DOMAIN` | No | Public hostname used for OAuth callbacks (default: `localhost:8000`) |
| `VITE_API_URL` | No | Browser-facing backend URL for the local stack (default: `http://localhost:8000`). Not a production setting: see below |
| `DJANGO_SUPERUSER_USERNAME` | No | Overrides the bootstrap admin username (default: `admin`). |
| `DJANGO_SUPERUSER_EMAIL` | No | Overrides the bootstrap admin email (default: `admin@localhost`). |
| `EMAIL_VERIFICATION` | No | Email verification mode: `optional` (default), `none`, or `mandatory` |
| `SECURE_HSTS_SECONDS` | No | HTTP Strict-Transport-Security max-age in seconds (default: `0` in development; `31536000`, 1 year, in production when `DEBUG=false`) |
| `DJANGO_ADMIN_ALLOWED_IPS` | No | Comma-separated IPs and/or CIDR ranges (e.g. `10.0.0.0/8`) allowed to reach `/admin/` |
| `OIDC_CLIENT_ID` | No | OIDC provider client ID, for generic OIDC / OpenID Connect SSO (e.g. Keycloak, Authentik) |
| `OIDC_CLIENT_SECRET` | No | OIDC provider client secret |
| `OIDC_SERVER_URL` | No | OIDC issuer URL, e.g. `https://idp.example.com/realms/my-realm` |
| `OIDC_PROVIDER_NAME` | No | Label on the OIDC login button (default: `SSO`). |
| `OUTBOUND_TLS_EXTRA_CA_FILE` | No | Path to a PEM file of extra root CAs the server trusts **in addition to** the public roots <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `WEBHOOK_EGRESS_PROXY` | No | `http://host:port` of an explicit HTTP proxy for every webhook delivery and test send |
| `TLS_MODE` | No | TLS mode for the production Docker stack: `letsencrypt` (default), `selfsigned`, or `none` (see [TLS modes](../getting-started/installation.md#tls-modes)) |
| `FORCE_INSECURE_COOKIES` | No | Set `true` to turn off `SESSION_COOKIE_SECURE` and `CSRF_COOKIE_SECURE` for plain-HTTP deployments (default: `false`) |
| `UPSTREAM_TLS_PROXY` | No | *(1.3+)* Set `true` when a proxy in front of the host terminates TLS and sets `X-Forwarded-Proto` (default: `false`) |
| `MAX_UPLOAD_SIZE_BYTES` | No | Maximum card attachment size in bytes (default: `10485760`, 10 MB) |
| `ATTACHMENT_MAX_PER_CARD`, `ATTACHMENT_MAX_BYTES_PER_CARD`, `ATTACHMENT_THROTTLE_UPLOAD_RATE` | No | Per-card attachment quotas and the per-user upload rate (defaults: `100` files, `1073741824` bytes, `120/hour`) |
| `ATTACHMENT_MAX_BYTES_PER_BOARD`, `ATTACHMENT_MAX_BYTES_PER_INSTANCE` | No | Most attachment bytes one board, and the whole site, may store (default `0`, no limit; since 1.3) |
| `COMMENT_MAX_PER_CARD`, `CHECKLIST_MAX_ITEMS_PER_CARD` | No | Per-card caps on comments and checklist items (defaults: `1000`, `500`) |
| `CARD_LINK_THROTTLE_WRITE_RATE` | No | Per-user rate of card parent/child link writes (default: `300/hour`). See [Card link write limit](limits.md#card-link-write-limit). |
| `BOARD_EVENT_RETENTION_DAYS` | No | How long a board [change feed](../api/events.md) event stays readable, in days (default: `30`) |
| `NOTIFICATION_RETENTION_DAYS` | No | How long an in-app notification is kept, read or unread, in days (default: `90`, minimum `14`) |
| `SCHEDULE_NOTIFY_DUE_SOON`, `SCHEDULE_NOTIFY_STALE_CARDS`, `SCHEDULE_PRUNE_BOARD_EVENTS`, `SCHEDULE_PRUNE_NOTIFICATIONS`, `SCHEDULE_PRUNE_BOARD_PREVIEW_LOGS`, `SCHEDULE_COMPUTE_HEALTH`, `SCHEDULE_SWEEP_WEBHOOK_SECRETS` | No | Daily run time (`HH:MM` UTC, or `off`) for each job of the opt-in Compose `scheduler` service |
| `INSTANCE_TIMEZONE` | No | IANA time zone (for example `America/Los_Angeles`) that decides "today" for overdue, due-soon and auto health (default: `UTC`) *(new in 1.3)* |
| `GIT_LENS_ENABLED` | No | Set `true` to turn on the [Issue Board Lens](../features/issue-board-lens.md) (default: `false`). See [Optional features](#optional-features-off-by-default). |
| `PAT_REFUSE_LEGACY_TOKENS` | No | Set `true` to refuse [personal access tokens created before 1.2](../features/personal-access-tokens.md#tokens-created-before-12) (default: `false`; since 1.3) |
| `MCP_SERVER_ENABLED` | No | Set `true` to serve the [MCP server](../features/mcp-server.md) at `/mcp` (default: `false`) |
| `IMPORT_MAX_SIZE_BYTES` | No | Maximum Trello JSON export size for the [Trello import wizard](../features/trello-import.md), in bytes (default: `26214400`, 25 MB) |
| `GC_FREEZE_AFTER_STARTUP` | No | Default `true`: the backend calls Python's `gc.freeze()` after startup <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `SHARE_BOARD_CACHE_TTL_SECONDS` | No | Seconds the anonymous [share-link](../features/board-settings.md#board-sharing) board view is cached (default: `15`) |
| `DIMENSION_MATRIX_CACHE_TTL_SECONDS` | No | Seconds the dimension matrix keeps the ordered result of a first page (default: `120`) |

**Yes, but:**

- **`REDIS_CACHE_URL`:** Docker Compose sets it automatically. Use a different database index than `REDIS_URL` to avoid key collisions.
- **`FRONTEND_URL`:** allauth redirects here after OAuth login and logout. **Must be set in production.**
- **`ALLOWED_HOSTS`:** the default allows only loopback addresses, so Django rejects every request from a real hostname.
- **`SITE_DOMAIN`:** must match your OAuth app's redirect URI.
- **`VITE_API_URL`:**
    - The frontend bundle calls the API at this origin.
    - It must move with `BACKEND_PORT` when running side-by-side stacks.
    - The local stack's Vite dev server reads it when the `frontend` container starts.
    - A built frontend has the value baked in. Setting it in `.env` does nothing for `docker-compose.prod.yml` or Helm: the released images are built with it empty, so the browser calls the API on the page's own origin.
    - To serve the API from another origin, build the frontend image yourself with `--build-arg VITE_API_URL=https://api.yourdomain.com`. Then:
        - Point Compose (the `frontend-build` service's `image:`) or Helm (`frontend.image.repository` and `frontend.image.tag`) at your image.
        - Add the API's `https://` and `wss://` origins to `connect-src` in the `Content-Security-Policy` header, or the browser blocks the calls. It is in `nginx/app.conf.template` (`app-http.conf.template` for `TLS_MODE=none`); on Compose, then run `./init-prod.sh`. The Helm chart has no setting for it: edit `templates/frontend-configmap.yaml` in your own copy of the chart.
    - When the SPA's origin differs from the API's, the SPA's origin must be in `CORS_ALLOWED_ORIGINS` (and `CSRF_TRUSTED_ORIGINS`, which defaults to it).
- **`EMAIL_VERIFICATION`:**
    - `optional` sends a verification email but allows login without it, `none` does no verification and works without SMTP, and `mandatory` blocks login until the email is verified.
    - The old alias `ACCOUNT_EMAIL_VERIFICATION` was removed in 1.1; use `EMAIL_VERIFICATION` only.
- **`SECURE_HSTS_SECONDS`:**
    - **Warning:** a wrong value locks browsers into HTTPS for the full duration, with no easy rollback. Start small (e.g. `300`) when you first enable HTTPS, then raise it once everything works.
    - **in the production Compose stack this value also drives the header `init-prod.sh` renders into nginx**, and nginx is the only thing that sends the header there (see [TLS modes](../getting-started/installation.md#tls-modes)).
    - With `TLS_MODE=letsencrypt` and the value unset, nginx sends `63072000` (2 years), the value existing installs already got. With `TLS_MODE=selfsigned`, nginx sends no header unless you set this.
    - For the Compose stack the value must be `0` or a positive integer with **no leading zero** and at most 10 digits (e.g. `300`, not `0300`); `init-prod.sh` fails closed with an error rather than guess at a malformed value.
    - Django's own parsing elsewhere is more lenient. On Helm, set `backend.settings.secureHstsSeconds` (1.3+).
- **`DJANGO_ADMIN_ALLOWED_IPS`:**
    - In production the default is loopback only (`127.0.0.1`, `::1`). Setting this **replaces** that default, so include `127.0.0.1,::1` if you still need loopback access.
    - Also covered in [Secret Rotation](secret-rotation.md).
- **`OIDC_CLIENT_ID`:** all three `OIDC_*` vars must be set together to enable OIDC login. See [OAuth and SSO](../getting-started/oauth.md).
- **`OIDC_CLIENT_SECRET`:** the old alias `OIDC_SECRET` was removed in 1.1; only `OIDC_CLIENT_SECRET` is read.
- **`OIDC_SERVER_URL`:** must be the issuer root: allauth appends `.well-known/openid-configuration` to discover endpoints.
- **`OUTBOUND_TLS_EXTRA_CA_FILE`:**
    - The extra roots (a TLS-inspecting proxy's, for example) apply to webhooks, OIDC and social sign-in, Git Lens and SMTP.
    - Empty (default) changes nothing. A missing or invalid file stops startup.
    - Helm: `backend.outboundTls.extraCA`. See [Running behind a TLS-inspecting proxy](tls-inspecting-proxy.md).
- **`WEBHOOK_EGRESS_PROXY`:**
    - Deliveries go through it as a `CONNECT` tunnel to the destination address Visiban already checked. Added in 1.3.
    - Empty (default) delivers directly, as before; `HTTPS_PROXY` is never read for webhooks.
    - A user name and password in the URL are sent to the proxy only.
    - `https://` and SOCKS proxies are refused, and a malformed value stops startup with a message that never repeats the value. See [Webhooks: through an egress proxy](../features/webhooks.md#through-an-egress-proxy).
- **`FORCE_INSECURE_COOKIES`:** `init-prod.sh` sets it automatically with `TLS_MODE=none`, unless `UPSTREAM_TLS_PROXY=true`.
- **`UPSTREAM_TLS_PROXY`:**
    - For the production Docker stack with `TLS_MODE=none` only. nginx then passes `https` on to Django, and cookies stay `Secure`.
    - Only that proxy may be able to reach port 80.
    - It is read by `init-prod.sh`; re-run it after a change. See [Behind an external load balancer](../getting-started/installation.md#step-1-clone-and-configure).
- **`MAX_UPLOAD_SIZE_BYTES`:**
    - Raise it for large attachments; lower it to limit storage use.
    - A native board import accepts the larger of this and `IMPORT_MAX_SIZE_BYTES`; see [Import limits](limits.md#import-limits).
- **`ATTACHMENT_MAX_PER_CARD` and the rest of its row:** `0` turns a quota off. See [Attachment limits](limits.md#attachment-limits).
- **`ATTACHMENT_MAX_BYTES_PER_BOARD`, `ATTACHMENT_MAX_BYTES_PER_INSTANCE`:** Helm: `backend.settings.attachmentMaxBytesPerBoard`, `attachmentMaxBytesPerInstance`. See [Storage budgets](limits.md#storage-budgets).
- **`COMMENT_MAX_PER_CARD`, `CHECKLIST_MAX_ITEMS_PER_CARD`:** `0` turns a cap off. See [Comment and checklist limits](limits.md#comment-and-checklist-limits).
- **`BOARD_EVENT_RETENTION_DAYS`:**
    - Nothing expires on its own: schedule `manage.py prune_board_events` (see [Scheduled Jobs](scheduled-jobs.md)) or the `board_events` table grows without bound.
    - Set it longer than the longest outage a feed consumer must survive.
- **`NOTIFICATION_RETENTION_DAYS`:** enforced only when `manage.py prune_notifications` is scheduled (see [Scheduled Jobs](scheduled-jobs.md)). Unscheduled, notifications are kept forever.
- **`SCHEDULE_NOTIFY_DUE_SOON` and the rest of its row:** defaults, in the order listed: `07:00`, `08:00`, `03:00`, `off`, `off`, `02:00`, `04:00`. Read only by `manage.py run_scheduler`. See [Scheduled Jobs](scheduled-jobs.md).
- **`INSTANCE_TIMEZONE`:** see [Instance time zone](#instance-time-zone).
- **`GIT_LENS_ENABLED`:** see [Optional features](#optional-features-off-by-default).
- **`PAT_REFUSE_LEGACY_TOKENS`:**
    - It refuses those tokens (no scopes) with `401` on REST, MCP and WebSocket.
    - The default is planned to change to `true` in 1.4.0, and `false` will keep them working until 2.0.
    - Helm: `backend.settings.patRefuseLegacyTokens` (default `null`, which leaves the backend default).
- **`MCP_SERVER_ENABLED`:** also configurable: `MCP_ALLOWED_HOSTS`, and the `MCP_THROTTLE_READ_RATE`, `MCP_THROTTLE_COMPUTE_RATE`, and `MCP_THROTTLE_PREAUTH_RATE` limits. See [Optional features](#optional-features-off-by-default).
- **`IMPORT_MAX_SIZE_BYTES`:**
    - Since 1.3 it also caps a native board import, unless `MAX_UPLOAD_SIZE_BYTES` is larger.
    - Your reverse proxy must accept bodies at least this large; see [Import limits](limits.md#import-limits).
    - The 1.2 pre-release name `VISIBAN_IMPORT_MAX_SIZE` still works as a deprecated alias.
- **`GC_FREEZE_AFTER_STARTUP`:**
    - The objects created at import are then no longer walked by every full garbage collection; that removes most of each collection's pause, which otherwise lands as an occasional slower request on any endpoint.
    - `false` restores Python's default collector behavior. Helm: `backend.settings.gcFreezeAfterStartup`.
    - Turning it off changes no feature, only latency. The test runner never freezes. See [the measurements](../development/nightly-load-test-card-search-history.md#the-december-2026-card_search-tail-after-the-fix--3008).
- **`SHARE_BOARD_CACHE_TTL_SECONDS`:** must be a whole number; `0` or a negative value turns the cache off. Helm: `backend.settings.shareBoardCacheTtlSeconds`.
- **`DIMENSION_MATRIX_CACHE_TTL_SECONDS`:**
    - It lets the "Show 50 more" pages be slices of the kept result instead of a full recompute. The first page always recomputes, any change on the board invalidates the kept result, and it is kept per user.
    - Must be a whole number; `0` or a negative value turns it off. Helm: `backend.settings.dimensionMatrixCacheTtlSeconds`.

## Variables documented on other pages

These variables are set in the same `.env` file but are explained where they matter. Each row links to the authoritative page, which holds the default and the full behavior.

| Variable | What it controls | Details |
|---|---|---|
| `USE_X_ACCEL_REDIRECT` | How `/media/` downloads are delivered after the board-membership check | [Media security](media-security.md) |
| `BOARD_EVENT_RETENTION_DAYS` (default `30`), `NOTIFICATION_RETENTION_DAYS` (default `90`, minimum `14`) | Retention windows for the board change feed and in-app notifications | [Scheduled jobs](scheduled-jobs.md) |
| **`SHARE_BOARD_CACHE_TTL_SECONDS` <span class="vb-version" title="Added in 1.3">1.3+</span>** (default `15`) | Seconds the anonymous [share-link](../features/board-settings.md#board-sharing) board view is cached | [Board sharing](../features/board-settings.md#board-sharing) |
| `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_SERVER_URL`, `OIDC_PROVIDER_NAME` | Generic OIDC single sign-on | [OAuth and SSO](../getting-started/oauth.md), [Authentication](authentication.md) |
| `DJANGO_SUPERUSER_USERNAME`, `DJANGO_SUPERUSER_EMAIL` | Override the bootstrap site admin's username and email | [First boot](../getting-started/first-boot.md) |
| `VISIBAN_ADMIN_PASSWORD_FILE` | Where the generated bootstrap admin password is written (default `/tmp/visiban_admin_password`) | [First boot](../getting-started/first-boot.md) |

**Yes, but:**

- **`FRONTEND_URL`:** allauth redirects here after OAuth login and logout. It **must** be set in production.
- **`SITE_DOMAIN`:** re-synced to the Sites framework on every backend start.
- **`FORCE_INSECURE_COOKIES`:** it covers session and CSRF cookies. `init-prod.sh` sets it with `TLS_MODE=none`, unless `UPSTREAM_TLS_PROXY=true`.
- **`SECURE_HSTS_SECONDS`:** in the production Compose stack it also drives the nginx header.
- **`DJANGO_ADMIN_ALLOWED_IPS`:** the production default is loopback only.
- **Retention windows:** enforced only when the matching prune job is scheduled.
- **`SHARE_BOARD_CACHE_TTL_SECONDS`:** `0` turns the cache off. Revoking, rotating, expiring or deactivating a link is never delayed by it.
    - Must be a whole number (a non-numeric value fails at startup); a negative value also turns the cache off.
    - Helm: `backend.settings.shareBoardCacheTtlSeconds`.
- **OIDC:** set the first three together to enable it; the provider name labels the login button (default `SSO`).

## Health check endpoints

The backend exposes two health check endpoints for use by load balancers, monitoring systems, and Kubernetes probes:

| Endpoint | Method | Purpose | Checks | Success |
|---|---|---|---|---|
| `/api/health/liveness/` | GET | Is the process alive? | ASGI server responds | `200 {"status": "ok"}` |
| `/api/health/readiness/` | GET | Can the process serve traffic? | Database reachable; a Valkey outage reports `degraded` with HTTP 200 | `200 {"status": "ok"}` |

Both endpoints are unauthenticated and do not require a valid `Host` header.

**Docker Compose** uses the liveness endpoint in the backend healthcheck. **Helm** uses both: liveness probe hits `/api/health/liveness/`, readiness probe hits `/api/health/readiness/`.

**Tip:** for external load balancers (AWS ALB, HAProxy, etc.), point the health check at `/api/health/readiness/` on the backend port (8000), so traffic reaches only instances with a working database connection. A Valkey outage does not fail this check: it answers `200 {"status": "degraded"}` (see [If Valkey goes down](sizing.md#if-valkey-goes-down)). A load balancer that must also avoid a Valkey outage has to match `"status":"ok"` in the body.

---

## Deprecated environment variable names

Once an environment variable name has shipped, it keeps working. When a name is changed, the old one stays as a **deprecated alias**.

- **How it behaves:** the alias is still read, and setting it logs a startup warning naming its replacement.
- **How long:** each alias works for at least one minor release after its deprecation, and its removal is announced in the [upgrade guide](upgrade.md) first.
- **If both names are set,** the new name wins whenever it has a non-empty value. An install that sets only the old name behaves exactly as before.

**Watch out:** the Helm chart sets the new names, so it needs a backend image from the same release. See the [1.2 upgrade notes](upgrade/1.2-deployment.md).

| Deprecated name | Use instead | Deprecated in | Notes |
|---|---|---|---|
| `VISIBAN_IMPORT_MAX_SIZE` | `IMPORT_MAX_SIZE_BYTES` | 1.2 | Shipped in 1.2 pre-releases |
| `DEMO_USER_THROTTLE_RATE` | `DEMO_THROTTLE_USER_RATE` | 1.2 | Shipped in 1.2 pre-releases |
| `VISIBAN_MIGRATE_CONNECT_TIMEOUT` | `MIGRATE_CONNECT_TIMEOUT_SECONDS` | 1.2 | Shipped in 1.2 pre-releases |
| `VISIBAN_MIGRATE_LOCK_TIMEOUT` | `MIGRATE_LOCK_TIMEOUT_SECONDS` | 1.2 | Shipped in 1.2 pre-releases |

**Yes, but:**

- **`VISIBAN_IMPORT_MAX_SIZE`:** renamed to match `MAX_UPLOAD_SIZE_BYTES`. The Helm key `backend.settings.importMaxSizeBytes` is unchanged.
- **`DEMO_USER_THROTTLE_RATE`:** renamed to match `MCP_THROTTLE_*_RATE` and the Helm key `demo.throttle.userRate`, which is unchanged.
- **`VISIBAN_MIGRATE_CONNECT_TIMEOUT`:** read by `manage.py migrate_with_lock`, the Helm chart's `migrate` init container. The Helm key `backend.migrate.connectTimeout` is unchanged.
- **`VISIBAN_MIGRATE_LOCK_TIMEOUT`:** read by `manage.py migrate_with_lock`. The Helm key `backend.migrate.lockTimeout` is unchanged.

Names removed in earlier releases (`OIDC_SECRET` and `ACCOUNT_EMAIL_VERIFICATION`, both
removed in 1.1) are listed in the [1.1 upgrade notes](upgrade/1.1.md).

---

## Moved to their own pages

<a id="local-development"></a>
<a id="frontend-local-override"></a>

- **Local development:** [Configure a local development environment](../development/local-configuration.md), including the [frontend local override](../development/local-configuration.md#frontend-local-override).

<a id="gitlab-ci-pipeline"></a>
<a id="schema-fuzz-overrides"></a>

- **GitLab CI pipeline:** [CI/CD pipeline](../development/ci-pipeline.md#ci-variables-and-tokens) (contributor docs), with [CI variables](../maintainers/ci-variables.md) and the [schema-fuzz overrides](../maintainers/ci-variables.md#schema-fuzz-overrides).

<a id="database-connection-pool"></a>

- **Database connection pool:** [Sizing: database connection pool](sizing.md#database-connection-pool).

<a id="postgresql-lock-table-and-the-change-feed"></a>

- **PostgreSQL lock table:** [Sizing: lock table and the change feed](sizing.md#postgresql-lock-table-and-the-change-feed).

<a id="backend-memory-and-cpu-sizing"></a>

- **Backend memory and CPU:** [Sizing: backend memory and CPU](sizing.md#backend-memory-and-cpu-sizing).

<a id="valkey-memory-limit-and-eviction"></a>
<a id="if-valkey-goes-down"></a>

- **Valkey:** [Sizing: memory limit and eviction](sizing.md#valkey-memory-limit-and-eviction) and [if Valkey goes down](sizing.md#if-valkey-goes-down).

<a id="webhooks"></a>

- **Webhook tuning:** [Limits: webhooks](limits.md#webhooks).

<a id="import-limits"></a>

- **Import limits:** [Limits: import](limits.md#import-limits).

<a id="attachment-limits"></a>

- **Attachment limits:** [Limits: attachments](limits.md#attachment-limits).

<a id="analytics-limits"></a>
<a id="sizing-analytics-for-your-pod"></a>
<a id="the-analytics-log-line"></a>

- **Analytics limits:** [Limits: analytics](limits.md#analytics-limits), [sizing analytics for your pod](limits.md#sizing-analytics-for-your-pod) and [the analytics log line](limits.md#the-analytics-log-line).

<a id="comment-and-checklist-limits"></a>

- **Comment and checklist limits:** [Limits: comments and checklists](limits.md#comment-and-checklist-limits).

<a id="card-link-write-limit"></a>

- **Card link write limit:** [Limits: card link writes](limits.md#card-link-write-limit).

<a id="email-smtp"></a>
<a id="configuring-smtp-from-the-admin-ui"></a>

- **Email (SMTP):** [Send email from your instance](email.md), its [environment variables](email.md#environment-variables) and [configuring SMTP from the admin UI](email.md#configuring-smtp-from-the-admin-ui).

<a id="example-gmail-google-workspace"></a><a id="example-gmail--google-workspace"></a>
<a id="example-amazon-ses"></a>
<a id="console-backend-development"></a>

- **SMTP examples:** [Gmail](email.md#example-gmail-google-workspace), [Amazon SES](email.md#example-amazon-ses) and the [console backend](email.md#console-backend-development).
