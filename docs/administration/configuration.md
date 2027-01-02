# Configure your instance

Find every secret, credential, and environment variable Visiban needs in local development and production.

**Why it matters:** In production, `DB_PASSWORD`, `REDIS_PASSWORD`, and `APP_VERSION` are required, and `DJANGO_SECRET_KEY` must be unique and kept secret.

This page covers [production settings](#production-deployment). Every other area has its own page:

| Page | Covers |
|---|---|
| [Environment variable reference](configuration-env-vars.md) | Core variables and their defaults, some variables documented elsewhere, deprecated names |
| [Proxies, real-time and processes](configuration-network.md) | Analytics process, reverse proxies and client IPs, Valkey and WebSockets, health checks |
| [Features and instance behavior](configuration-features.md) | Help links, optional features, time zone, demo mode |
| [Email](email.md) | SMTP, invite email and the admin-UI mail settings |
| [Limits](limits.md) | Import, attachment, analytics, comment, card link and webhook limits |
| [Sizing](sizing.md) | Backend memory and CPU, the database pool, PostgreSQL locks and Valkey |
| [Local development](../development/local-configuration.md) | `.env` for a development checkout |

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
| `NGINX_TEMP_SIZE` <span class="vb-version" title="Added in 1.3">1.3+</span> | Memory `nginx` may use for uploads and responses in transit in `docker-compose.prod.yml`: a percentage of the host's RAM or a size such as `2g` (default `25%`). See [Large request bodies](limits-import.md#large-request-bodies) |
| `REDIS_URL_PASSWORD` | Valkey password supplied separately from the URLs (not set under Compose) |
| `DATABASE_URL_PASSWORD` | Database password supplied separately from `DATABASE_URL` (optional) |
| `DJANGO_SECRET_KEY` | Production Django signing key |
| `DOMAIN` | Your domain name for Nginx and Certbot, e.g. `app.visiban.com` |
| **`SILENCED_SYSTEM_CHECKS` <span class="vb-version" title="Added in 1.3">1.3+</span>** | Django system-check IDs to silence (optional) |
| `CERTBOT_EMAIL` | Email address for Let's Encrypt expiry notifications |
| OAuth variables | Only needed for providers you enable |

**Yes, but:**

- **`APP_VERSION`:** the compose file fails to start if it is unset; it does not fall back to the mutable `latest` tag (see [Container image retention](../maintainers/container-image-retention.md)). `.env.example` ships a pinned value. The backend strips only a leading `v`: `GET /api/v1/version/` reports bare semver (e.g. `1.1.0`) for a release tag, and serves a non-release value such as `latest` or `dev` back verbatim (see [Version API](../api/version.md)).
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

## Moved to their own pages

- <a id="environment-variables"></a>[Environment variables](configuration-env-vars.md#environment-variables)
- <a id="variables-documented-on-other-pages"></a>[Variables documented on other pages](configuration-env-vars.md#variables-documented-on-other-pages)
- <a id="deprecated-environment-variable-names"></a>[Deprecated environment variable names](configuration-env-vars.md#deprecated-environment-variable-names)
- <a id="analytics-process"></a>[Analytics process](configuration-network.md#analytics-process)
- <a id="reverse-proxies-and-the-client-ip"></a>[Reverse proxies and the client IP](configuration-network.md#reverse-proxies-and-the-client-ip)
- <a id="real-time-updates-and-valkey"></a>[Real-time updates and Valkey](configuration-network.md#real-time-updates-and-valkey)
- <a id="health-check-endpoints"></a>[Health check endpoints](configuration-network.md#health-check-endpoints)
- <a id="in-app-help-links"></a>[In-app help links](configuration-features.md#in-app-help-links)
- <a id="optional-features-off-by-default"></a><a id="lens-page-cap"></a>[Optional features (off by default)](configuration-features.md#optional-features-off-by-default)
- <a id="instance-time-zone"></a>[Instance time zone](configuration-features.md#instance-time-zone)
- <a id="demo-mode"></a>[Demo mode](configuration-features.md#demo-mode)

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

- **Webhook tuning:** [Limits: webhooks](limits-webhooks.md#webhooks).

<a id="import-limits"></a>

- **Import limits:** [Limits: import](limits-import.md#import-limits).

<a id="attachment-limits"></a>

- **Attachment limits:** [Limits: attachments](limits-attachments.md#attachment-limits).

<a id="analytics-limits"></a>
<a id="sizing-analytics-for-your-pod"></a>
<a id="the-analytics-log-line"></a>

- **Analytics limits:** [Limits: analytics](limits-analytics.md#analytics-limits), [sizing analytics for your pod](limits-analytics.md#sizing-analytics-for-your-pod) and [the analytics log line](limits-analytics.md#the-analytics-log-line).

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
