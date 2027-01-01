# Deploy with Docker Compose or Helm

Two supported paths: Docker Compose for a single server, Helm for Kubernetes. Both run the same images and the same daphne/ASGI backend.

**The minimum (Compose):** fill in `DJANGO_SECRET_KEY` and `DATABASE_URL` in `.env` (leave the default for bundled Postgres), then start the stack:

```bash
cp .env.example .env
# Fill in DJANGO_SECRET_KEY and DATABASE_URL (or leave default for bundled Postgres)
docker compose up --build
```

**Yes, but:** this is the development stack. For production use `docker-compose.prod.yml` ([below](#docker-compose-recommended-for-self-hosting)) or Helm.

See [Kubernetes (Helm)](../getting-started/kubernetes.md) for clusters, [Scaling](scaling.md) for load, [Rate limiting](#rate-limiting) for API limits.

## Docker Compose (recommended for self-hosting)

> **Tested:** The Docker Compose development stack has been verified end-to-end.

**How it works:** `docker-compose.yml` starts four services:

- `db`: Postgres 17
- `valkey`: Valkey 8
- `backend`: daphne ASGI, not gunicorn, so WebSocket connections work for real-time board updates. It runs `migrate` and `ensure_site_admin` on startup.
- `frontend`: Vite dev server

**Ports:** the backend (8000) is exposed directly. The Vite dev server on port 5173 does **not** proxy `/api/` requests. The [OpenAPI schema](../api/openapi.md) is at `http://localhost:8000/api/schema/swagger-ui/`; it requires an authenticated session or PAT (a scoped PAT needs the `read` scope; see [OpenAPI](../api/openapi.md)), so anonymous callers can't see the full API surface.

**Production:** `docker-compose.prod.yml` has no bind-mounted source, and adds:

- nginx, and TLS via certbot (`letsencrypt` profile)
- one-shot `backend-init` (migrations and static files) and `frontend-build` services
- a `scheduler` service for daily notification jobs (`scheduler` profile)
- a `webhook-dispatcher` that delivers [webhooks](../features/webhooks.md) (`webhooks` profile)
- a `backup` service (`backup` profile)
- **`backend-analytics` <span class="vb-version" title="Added in 1.3">1.3+</span>:** a second `daphne` on the same image and settings that nginx sends the board analytics routes to, so a CPU-heavy Analytics request cannot slow the interactive requests `backend` serves. See [Analytics process](../administration/configuration-network.md#analytics-process).

The Helm chart runs that analytics process as its own Deployment and Service, `<fullname>-analytics` (port 8001). See [Installation](../getting-started/installation.md).

## Production Docker images

CI publishes pre-built images to the GitLab container registry.

- `:latest` is the newest **stable** release: only a stable release-tag pipeline writes it, as a multi-arch (linux/amd64 + linux/arm64) manifest list.
- A pre-release tag (`-alpha`/`-beta`/`-rc`) publishes its own exact version tag and never touches `:latest`.
- A patch for an older minor (for example `v1.3.1` once `v1.4.0` is out) moves its `:1.3` tag and leaves `:latest` alone.
- Every merge to `main` pushes an amd64-only `:main` and short-SHA tag instead (a merge whose `main` pipeline a newer merge superseded gets no short-SHA tag; the newer one moves `:main` forward):

| Image | Stable release (multi-arch) | Latest `main` build (amd64 only) |
|---|---|---|
| Backend | `registry.gitlab.com/visiban/visiban/backend:latest` | `registry.gitlab.com/visiban/visiban/backend:main` |
| Frontend | `registry.gitlab.com/visiban/visiban/frontend:latest` | `registry.gitlab.com/visiban/visiban/frontend:main` |

Each `main` merge also pushes a short-SHA tag (e.g. `registry.gitlab.com/visiban/visiban/backend:a1b2c3d4`) for rollback.

!!! warning "GitLab-registry `:main` and short-SHA tags are amd64-only and unvetted"
    The GitLab-registry `:main` and short-SHA tags built on `main` are **linux/amd64 only** and have not been through a release's gates. Use `:latest` or a pinned release tag (for example `v1.2.0`) for anything you run in production; both are multi-arch, so they work on arm64 hosts (Apple Silicon, Graviton, Raspberry Pi).

    GHCR's `ghcr.io/visiban/visiban/backend:latest` / `frontend:latest` behave the same way. To track `main` builds from the GitLab registry, use `:main`. See [Container image retention](../maintainers/container-image-retention.md#gitlab-registry-latest-is-stable-only-main-publishes-main).

To build images manually:

```bash
docker build -f backend/Dockerfile -t registry.gitlab.com/visiban/visiban/backend:latest backend/
docker build -f frontend/Dockerfile -t registry.gitlab.com/visiban/visiban/frontend:latest frontend/
```

!!! note
    The Helm chart runs the backend with **daphne** (ASGI server) by default, like Compose. WebSockets and real-time features need no extra configuration in Kubernetes.

## Kubernetes / Helm

> **Tested:** The Helm chart has been deployed and verified on a live Kubernetes cluster.

The chart lives in `helm/visiban/` and pulls images from the GitLab container registry ([Production Docker images](#production-docker-images)). It bundles:

| Component | Version | How deployed |
|---|---|---|
| PostgreSQL | 17 | Built-in StatefulSet using the official `postgres:17` image (default) |
| Valkey | 8 | Built-in StatefulSet using the official `valkey/valkey:8-alpine` image (the same major as `docker-compose.prod.yml`) |

Compose and Helm both ship **PostgreSQL 17**; supported majors are in [Supported PostgreSQL versions](../administration/upgrade.md#supported-postgresql-versions).

The [Kubernetes (Helm) guide](../getting-started/kubernetes.md) has every step and setting:

<a id="install"></a>

- **Install:** [Quick start](../getting-started/kubernetes.md#quick-start), and [Key Helm values](../getting-started/kubernetes.md#key-helm-values).

<a id="key-helm-values"></a>
<a id="using-an-existing-kubernetes-secret"></a>

- **Secrets:** [Using a pre-existing Secret](../administration/helm-operations.md#using-a-pre-existing-secret) (`secret.existingSecret`).

<a id="tls-with-cert-manager"></a>
<a id="tls-with-self-signed-certificates"></a>
<a id="deploying-without-tls"></a>

- **TLS:** [cert-manager](../getting-started/kubernetes.md#tls-with-cert-manager), [self-signed](../getting-started/kubernetes.md#tls-with-self-signed-certificates), or [no TLS](../getting-started/kubernetes.md#deploying-without-tls).

<a id="ingress-annotations"></a>

- **Ingress:** [Ingress annotations](../getting-started/kubernetes.md#ingress-annotations) and [Security headers](../getting-started/kubernetes.md#security-headers).

<a id="network-policies"></a>

- **Network policies:** [Network policies](../administration/helm-operations.md#network-policies).

<a id="init-containers"></a>

- **Init containers:** each backend pod runs `migrate`, `collectstatic`, and `bootstrap` before it serves, and each analytics pod runs the first two; see [Install](../getting-started/kubernetes.md#3-install).

<a id="media-persistence"></a>

- **Persistence:** [Media persistence](../administration/helm-operations.md#media-persistence) and [Backups](../administration/helm-operations.md#backups).

<a id="openapi-schema"></a>

- **API schema:** [OpenAPI schema](../administration/helm-operations.md#openapi-schema).

<a id="upgrade"></a>
<a id="upgrading-postgresql-major-versions"></a>

- **Upgrades:** [Upgrading](../getting-started/kubernetes.md#upgrading) and [Upgrading PostgreSQL major versions](../administration/helm-operations.md#upgrading-postgresql-major-versions).

## Scaling out

If a single server shows latency under load, follow the sequence in [Scaling](scaling.md): worker tuning, shared attachment storage, connection pooling, horizontal replicas, read replicas.

## Rate limiting

With `DEBUG=False` (production) the API enforces the per-client limits below.

- **Development (`DEBUG=True`):** most scopes rise to 9999/hour, a finite budget rather than true disabling. The public share-link scopes (`share_link`, `share_link_token`) have no development bypass.
- **`VISIBAN_DISABLE_THROTTLING=True`:** a CI-only switch (used by the schema-fuzz job) that lifts every throttle rate. It requires `DEBUG=True`; the app refuses to start otherwise.

| Scope | Limit | Notes |
|---|---|---|
| Anonymous requests | 300 / hour | Applies to unauthenticated API calls |
| Authenticated users | 5000 / hour | Polling endpoints (notifications, version check) each fire every 15–30 s, so a single active user can reach 500+ per hour |
| Login (`/api/v1/auth/login/`) (1.1+) | 20 / hour per IP | This DRF throttle wraps only the SPA/API endpoint |
| Provider sign-in start (`POST` to `/api/v1/auth/providers/<provider>/login/`, to `/accounts/<provider>/login/`, to `/accounts/google/login/token/` and to `/accounts/oidc/<provider_id>/logout/`) (1.3+) | 20 / minute per IP | `provider_sign_in` scope, one allowance shared by all four. The one named scope that lets requests through while Valkey is unreachable, so that people who only sign in with a provider aren't locked out |
| Password change (`/api/v1/auth/change-password/`, `/api/v1/auth/password/change/`) | 10 / hour per user | One `password_change` bucket shared by both endpoints |
| User search (`/api/v1/users/`) | 30 / minute | Tighter limit to prevent username enumeration |
| Cross-board card query (`GET /api/v1/cards/`) (1.2+) | 120 / minute per user | `card_query` scope; bounds scraping of a member's whole accessible-card corpus while leaving room for incremental sync |
| Registration (`/api/v1/auth/registration/`) | 10 / minute per IP | `register` scope; anonymous requests only. Slows invite-token guessing and mass account creation |
| Choose username (`/api/v1/auth/choose-username/`) | 10 / minute per user | `choose_username` scope; also drawn on by a username or email change through `PATCH /api/v1/auth/me/` and `PUT`/`PATCH /api/v1/auth/user/` |
| Password reset confirm (`/api/v1/auth/password/reset/confirm/`) | 10 / hour per IP | `password_reset_confirm` scope; prevents token-stuffing |
| Email-confirm redirect (`/accounts/confirm-email/<key>/`) | 60 / hour per IP | `email_confirm_redirect` scope; generous because the endpoint only redirects |
| Invite link redemption (`/api/v1/groups/join/.../` and, 1.2+, `/api/v1/boards/join/.../`) | 10 / hour per IP | Low ceiling to prevent invite token brute-force scanning |

**Yes, but:**

- **Login:** the allauth `login_failed` gate below applies on top.
- **Password change and password confirmation:** failed current-password checks here also count toward the same per-account and per-IP `login_failed` budgets as sign-in.
- **Invite link redemption:** one `join_group` bucket is shared by group and board join requests, preview and redeem alike.

Exceeding a DRF throttle scope returns `HTTP 429 Too Many Requests`. DRF sets the standard `Retry-After` header (seconds) on the response; clients should wait that long before retrying.

**Login lockout (allauth `login_failed`):** `ACCOUNT_RATE_LIMITS = "10/m/ip,5/300s/key"`. It is not a DRF throttle and applies to **both** `/api/v1/auth/login/` (the SPA goes through allauth's rate-limited adapter, #1199) and allauth's own HTML view at `/accounts/login/`, which the DRF throttle does not wrap at all. The gate is two rates, both enforced everywhere it applies:

- 10 failed attempts / minute per IP (across any accounts). *Changed in 1.3:* IPv6 addresses are counted per `/64` network.
- 5 failed attempts / 5 min per account (across any IPs)

**What the client sees:** at login either lockout returns `HTTP 400 Bad Request` with `{"non_field_errors": ["Too many failed login attempts. Try again later."]}`. The wording is identical, so the response doesn't say which rate tripped.

The password-change endpoints draw on the same budgets and return `HTTP 429 Too Many Requests`. See [API Authentication](../api/authentication.md#1-obtain-a-token) for the full set of login error responses.

!!! note
    These limits suit normal interactive use. For a very large team or frequent automation, monitor request volume and raise the `user` limit in `DEFAULT_THROTTLE_RATES` in `settings.py`.

!!! note
    The per-IP `login_failed` rate (10 failed attempts/minute) is shared across every account tried from that IP.

    Behind a shared NAT (an office, a school, a carrier-grade NAT), it can trip for accounts that never failed a login: a correct password from that IP is refused for up to the ~1-minute window. The tradeoff closes the SPA credential-stuffing gap (many accounts, one IP) that the per-account rate alone doesn't cover. It is allauth's own default shape for this rate.

!!! note
    While the per-account lockout is active, even the **correct** password is refused: the lockout is on the account, not on wrong guesses. A locked-out user waits out the 5-minute window unless they use one of two early-recovery paths (#1203):

    - **A successful password reset clears it.** The reset-confirm endpoint (dj-rest-auth's `PasswordResetConfirmSerializer`) bypasses allauth's own reset flow, so it gets no built-in lockout-clearing. Visiban's `VisibanPasswordResetConfirmSerializer` clears it explicitly.

        Since 1.2, every attempt naming an existing account, by username or email, counts against one lockout keyed on the account, and that bucket is cleared. The username- and email-string buckets are cleared too, for identifiers that don't resolve to exactly one account.
    - **A site admin can clear it directly**, with no reset needed: `POST /api/v1/admin/users/{id}/clear-lockout/` (site-admin only). See [Admin API](../api/admin-users.md#post-apiv1adminusersidclear-lockout) for the endpoint contract.
