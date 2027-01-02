# Install Visiban in production

Run `init-prod.sh` with `docker-compose.prod.yml` to run Visiban for real. To try it first, use the [local stack](local-install.md) instead. Those are two different stacks.

**Why it matters:** The production stack adds nginx, TLS, and startup guards that refuse to boot on unsafe settings. The local stack runs the Vite dev server and isn't safe for production.

In context:

- **Try it locally:** four containers, a dev server, and `localhost` defaults. See [Try Visiban locally](local-install.md).
- **Run it in production:** released images pinned by `APP_VERSION`, nginx, and Let's Encrypt or your own TLS. Three steps.
- <a id="kubernetes-helm"></a>**On Kubernetes?** Skip this page and use [Kubernetes (Helm)](kubernetes.md).

    The chart has been deployed and verified on a live cluster. Install values and upgrade steps are in [Key Helm values](kubernetes.md#key-helm-values) and [Upgrading](../getting-started/kubernetes.md#upgrading).

<a id="hardware-requirements"></a>

## Size the host

**By the numbers:**

| Tier | vCPU | RAM | Disk | Notes |
|------|------|-----|------|-------|
| Minimum (production) | 2 | 4 GB | 40 GB SSD | Up to 10 users; comfortable for a first install |
| Recommended (production) | 4 | 8 GB | 80 GB SSD | 10–50 users; room to grow |
| Development | 4 | 8 GB | 40 GB free | Docker Desktop on Mac/Windows needs at least 6–8 GB allocated to the VM; the Vite dev server spikes on hot reload |

**Why 4 GB is the floor:** At idle, the production stack uses about 350 MB for PostgreSQL, 350 MB for the backend's daphne processes, and 160 MB combined for Valkey, nginx, and Docker overhead. That leaves no safe margin on a 1 GB host. 4 GB gives headroom for startup, migrations, and WebSocket bursts without risking OOM kills.

**Disk:** Image pulls and build cache take about 3–4 GB on their own. The main open-ended cost is file attachments: each card attachment can be up to 10 MB.

The figures above assume light-to-moderate attachment use. If your team attaches a lot, plan for more storage. You can also keep attachments in an S3-compatible bucket (not yet verified on a live service); see [Attachment storage](../architecture/scaling.md#attachment-storage).

<a id="prerequisites"></a>

**You need:**

- Docker and Docker Compose, **or** Python 3.12+ and Node.js 22+ to run from source
- Valkey 8, the Redis-compatible, BSD-licensed fork. Docker Compose and Helm include it automatically. Real-time WebSocket updates require it.

<a id="docker-recommended"></a>

## Try it locally

The local development stack has its own page: [Try Visiban locally](local-install.md).

<a id="something-not-working"></a>

If the local stack won't start, see [Operate and troubleshoot a Docker Compose install](../administration/compose-operations.md#when-the-local-stack-wont-start).

## Production deployment

The production Docker Compose stack has been verified end to end. If you hit a problem, open an issue.

Run `init-prod.sh` once and it obtains a certificate, starts the stack, and tells you the URL.

The production stack refuses to start on unsafe settings. Getting `.env` right the first time is most of the work.

**What runs:** `docker-compose.prod.yml` replaces the Vite dev server with:

| Component | Role |
|---|---|
| **Nginx** | Serves the compiled React app; proxies `/api/`, `/accounts/`, `/ws/`, `/admin/`, `/static/`, `/media/` to the backend |
| **Backend analytics** <span class="vb-version" title="Added in 1.3">1.3+</span> | `backend-analytics`: a second backend process that serves the board analytics routes nginx sends it |
| **Frontend build** | Copies the release image's pre-built SPA (compiled at image-build time) into a shared volume at startup |
| **Certbot** | (`TLS_MODE=letsencrypt` only) Obtains the Let's Encrypt certificate on first boot and renews it automatically every 12 hours |

**Yes, but:**

- **Backend analytics:**
    - It runs on the same image and settings as the backend, so a CPU-heavy Analytics request cannot slow everything else.
    - `ANALYTICS_PROCESS_ENABLED=false` sends analytics to the backend and leaves it idle; see [Analytics process](../administration/configuration-network.md#analytics-process).

**Verify the images <span class="vb-version" title="Added in 1.2">1.2+</span>:** The `backend` and `frontend` images this stack pulls are cosign-signed, and each carries a per-architecture CycloneDX SBOM. Verify them before deploying: see [Verifying release images](../administration/image-verification.md). The stack's other images (`postgres`, `valkey`, `nginx`, `certbot`) are upstream images that Visiban does not sign.

<a id="prerequisites_1"></a>

**You need:**

- A Linux server (VPS, cloud VM, or bare metal)
- **Docker** and **Docker Compose** (v2.21+ is required for Compose profiles)
- For `TLS_MODE=letsencrypt`:
    - Ports **80** and **443** open in your firewall or security group
    - A DNS **A record** pointing `yourdomain.com` at your server's public IP. Let's Encrypt verifies domain ownership before it issues a certificate.
- For `TLS_MODE=selfsigned`: port **443** open (and **80** for the HTTP→HTTPS redirect)
- For `TLS_MODE=none`: port **80** open

### TLS modes

Set `TLS_MODE` to pick one:

| Mode | What it does | Use it for |
|---|---|---|
| `letsencrypt` | **(default)** Obtains and auto-renews a Let's Encrypt certificate | Public-facing deployments with a DNS A record |
| `selfsigned` | Generates a self-signed certificate | Staging, internal networks, or development |
| `none` | Serves plain HTTP, with no TLS | Air-gapped networks, or behind an external load balancer that terminates TLS |

!!! warning "The non-default modes trade away security"
    **`selfsigned`:** Browsers show a certificate warning on every visit. Use this mode for internal or staging hosts only.

    HSTS is off by default so browsers don't permanently reject the self-signed cert. If you want it anyway (for example, a staging host with a long-lived trusted cert), set `SECURE_HSTS_SECONDS` explicitly in `.env`.

    **`none`:** All traffic, including session cookies and API calls, is unencrypted. The init script sets `FORCE_INSECURE_COOKIES=true` automatically so Django doesn't require HTTPS for cookies.

    The exception is `UPSTREAM_TLS_PROXY=true` (since 1.3), for a proxy in front that terminates TLS: cookies then stay `Secure` (see [Step 1](#step-1-clone-and-configure)). Without such a proxy, **don't use this for a deployment reachable from the public internet.**

**nginx sends the HSTS header, exactly once.** `init-prod.sh` writes the `Strict-Transport-Security` header from `SECURE_HSTS_SECONDS` directly into the active nginx config (`nginx/active.conf.template`, rendered from `nginx/app.conf.template`). Every location that proxies to the backend hides Django's own copy of that header (`proxy_hide_header`). So exactly one `Strict-Transport-Security` header reaches the browser on every path, the SPA document included.

After you change `SECURE_HSTS_SECONDS` in `.env`, re-run `./init-prod.sh` to re-render the template. Then run `docker compose -f docker-compose.prod.yml up -d --force-recreate nginx`. A plain `up -d` doesn't notice that the bind-mounted config file changed.

### Step 1: clone and configure

**Choose a stable release.** Replace `vX.Y.Z` below with the tag of the [latest stable release](https://github.com/visiban/visiban/releases/latest). A tag ending in `-alpha.N`, `-beta.N` or `-rc.N` is a pre-release and not for production.

```bash
git clone https://gitlab.com/visiban/visiban.git && cd visiban
git checkout vX.Y.Z        # the release you are installing; same tag as APP_VERSION
cp .env.example .env
```

Open `.env` in an editor and set the values below. Change every line marked **required** before you continue.

**Keep secrets out of shell history.** Edit secrets directly in `.env`. Never pass them as command-line arguments (for example `DB_PASSWORD=hunter2 docker compose up`), which show up in shell history, `/proc/*/cmdline`, and process listings.

To generate and insert a secret in one step without it touching your history:

```bash
# Replace KEY's line in .env, or append it if .env has none (DB_PASSWORD is
# only a comment in .env.example, so a bare `sed` would silently change nothing).
set_env() { grep -q "^$1=" .env && sed -i "s|^$1=.*|$1=$2|" .env || echo "$1=$2" >> .env; }

set_env DJANGO_SECRET_KEY "$(python3 -c 'import secrets; print(secrets.token_urlsafe(50))')"
set_env DB_PASSWORD "$(openssl rand -hex 32)"
set_env REDIS_PASSWORD "$(openssl rand -hex 32)"
```

!!! warning "Use hex, not base64, for `DB_PASSWORD` and `REDIS_PASSWORD`"
    `docker-compose.prod.yml` puts both passwords inside connection URLs (`postgres://visiban:<DB_PASSWORD>@db…`), and Compose can't escape them. A `/`, `?`, `#`, `%`, `[`, `]`, or space in either one breaks the URL and the backend refuses to start.

    `openssl rand -base64` puts a `/` in about half its outputs. `openssl rand -hex 32` is as strong and URL-safe. `init-prod.sh` rejects an unsafe value before it starts anything.

```bash
# Django
DJANGO_SECRET_KEY=<long random string>   # required — generate: python -c "import secrets; print(secrets.token_urlsafe(50))"
DEBUG=false                              # required — never run DEBUG=true in production
ALLOWED_HOSTS=yourdomain.com            # required
CORS_ALLOWED_ORIGINS=https://yourdomain.com  # required — must be your public domain, not localhost
FRONTEND_URL=https://yourdomain.com     # required — allauth redirects here after OAuth login/logout
SITE_DOMAIN=yourdomain.com             # required — used for OAuth callback URLs
DEFAULT_FROM_EMAIL=noreply@yourdomain.com  # required on 1.1.x — the backend refuses to start
                                           # while it is the example.com default (1.2+ only warns)

# Database (Postgres runs inside Docker Compose). docker-compose.prod.yml builds
# DATABASE_URL from DB_PASSWORD itself; there is nothing else to set.
DB_PASSWORD=<strong password>           # required — generate: openssl rand -hex 32

# Valkey (runs inside Docker Compose)
REDIS_PASSWORD=<strong password>        # required — generate: openssl rand -hex 32
# REDIS_URL and REDIS_CACHE_URL are built from REDIS_PASSWORD in docker-compose.prod.yml.
# Only override here if you use an external Valkey or Redis-compatible instance.

# TLS mode — choose one: letsencrypt (default), selfsigned, none
TLS_MODE=letsencrypt

# Let's Encrypt (required only when TLS_MODE=letsencrypt)
DOMAIN=yourdomain.com                   # required — must match your DNS A record
CERTBOT_EMAIL=admin@yourdomain.com     # required — used for cert expiry alerts

# App version — pin to a release tag of the form vX.Y.Z (see CHANGELOG.md);
# the bare X.Y.Z form is not published on GHCR and the pull will fail.
# Use the tag you checked out. In production, that is the latest stable release:
# https://github.com/visiban/visiban/releases/latest
# A tag ending in -alpha.N, -beta.N or -rc.N is a pre-release.
APP_VERSION=v1.3.0-beta.1
```

<a id="pre-flight-security-checklist"></a>

**Pre-flight check:** The backend refuses to start if any of these are wrong. That's intentional.

| Variable | Requirement |
|---|---|
| `DB_PASSWORD` | Set to a strong, unique password |
| `REDIS_PASSWORD` | Set to a strong, unique password |
| `DJANGO_SECRET_KEY` | A long random string |
| `CORS_ALLOWED_ORIGINS` | Your production frontend origin (for example `https://yourdomain.com`) |
| `DEBUG` | `false` in production |
| `ALLOWED_HOSTS` | Must include your domain name (for example `yourdomain.com`). |

**Yes, but:**

- **`DB_PASSWORD`:** Docker Compose **won't start** without it. There is no insecure default.
- **`REDIS_PASSWORD`:** the production Valkey starts with `--requirepass`, and the backend URLs are built from this value. Docker Compose **won't start** without it. Generate with `openssl rand -hex 32` (not base64; see the warning above).
- **`DJANGO_SECRET_KEY`:** left as `change-me-in-production` or empty, Django raises `ImproperlyConfigured` at startup. Generate one with `python -c "import secrets; print(secrets.token_hex(50))"`.
- **`CORS_ALLOWED_ORIGINS`:** the default `http://localhost:5173` is only for local development.
- **`DEBUG`:** `DEBUG=true` leaks stack traces into HTTP responses and disables the `DJANGO_SECRET_KEY` guard.

!!! warning "Set `ALLOWED_HOSTS` before going live, or the site is unreachable"
    The codebase default is `localhost,127.0.0.1`. Deploy without setting it to your real domain and Django rejects every inbound request with `400 Bad Request`. Set it to your public hostname before starting the production stack:

    ```bash
    ALLOWED_HOSTS=yourdomain.com
    ```

    On a non-standard port or behind a load balancer, give the hostname without the port. Django reads the `Host` header, not the port.

!!! warning "`CORS_ALLOWED_ORIGINS` must not contain localhost in production"
    With `DEBUG=False`, Visiban refuses to start if `CORS_ALLOWED_ORIGINS` contains a `localhost` or `127.0.0.1` origin. This catches the common mistake of leaving the development value in place.

    **Correct:**
    ```
    CORS_ALLOWED_ORIGINS=https://yourdomain.com
    ```

    **Incorrect (startup fails):**
    ```
    CORS_ALLOWED_ORIGINS=http://localhost:5173
    ```

**Behind an external load balancer with `TLS_MODE=none`.** If an upstream proxy (AWS ALB, Cloudflare, Traefik, etc.) terminates TLS and sets `X-Forwarded-Proto: https`, also set `UPSTREAM_TLS_PROXY=true` in `.env` (since 1.3). `init-prod.sh` then:

- has nginx pass that header on, so Django treats the request as secure, builds `https://` links and OAuth callbacks, and sends HSTS
- leaves `FORCE_INSECURE_COOKIES` unset, so cookies keep their `Secure` flag

Set `CORS_ALLOWED_ORIGINS` and `FRONTEND_URL` to `https://...` as usual, and make sure only that proxy can reach port 80 of this host, because nginx then believes the header from anyone.

Without `UPSTREAM_TLS_PROXY=true`, nginx reports plain HTTP to Django whatever the proxy sends, and `init-prod.sh` sets `FORCE_INSECURE_COOKIES=true` for you with `TLS_MODE=none`. That is right only when there is genuinely no TLS anywhere in the request path: cookies lose their `Secure` flag, and the backend refuses to start if `CORS_ALLOWED_ORIGINS` lists an `https://` origin.

**Optional:** Social login (Google, GitHub, GitLab) and OIDC are covered in [OAuth and SSO](oauth.md).

### Step 2: run the init script

```bash
chmod +x init-prod.sh
./init-prod.sh
```

**First boot stops with `service "backend-init" didn't complete successfully: exit 1`?** If the `backend-init` log shows a `PermissionError` on `/app/staticfiles`, images up to and including 1.2.0 need a [one-time volume ownership fix](../administration/compose-operations.md#first-boot-permission-error).

**How it works:** The script follows `TLS_MODE`:

| TLS_MODE | What the script does |
|---|---|
| `letsencrypt` | Runs certbot standalone to obtain the certificate, then starts the full stack including the certbot renewal service |
| `selfsigned` | Generates a self-signed certificate with `openssl` (valid 365 days), then starts the stack without certbot |
| `none` | Sets `FORCE_INSECURE_COOKIES=true` in `.env` (unless `UPSTREAM_TLS_PROXY=true`), selects the HTTP-only nginx config, and starts the stack without certbot |

When it finishes you'll see this (`http://` for `TLS_MODE=none`):

```
  Visiban is live at https://yourdomain.com
```

**Migrating from `init-letsencrypt.sh`.** The old `init-letsencrypt.sh` still works. It prints a deprecation warning and hands off to `init-prod.sh` with `TLS_MODE=letsencrypt`. Existing deployments need no action, but new installs should call `init-prod.sh` directly.

<a id="step-3-verify"></a>

### Step 3: verify and log in

| Check | Expected |
|---|---|
| `https://yourdomain.com` loads (`http://` for `TLS_MODE=none`) | The React app renders and you can log in |
| `http://yourdomain.com` (when TLS is on) | Redirects to HTTPS |
| Green **Live** dot in the toolbar | The WebSocket is connected |
| `https://yourdomain.com/admin/` | Returns 403 from the internet (restricted to loopback; an SSH tunnel to the bundled nginx is normally refused too: see [Admin interface access](../administration/secret-rotation.md#admin-interface-access)) |

On first boot the backend writes a one-time admin password to `/tmp/visiban_admin_password`. Retrieve it, then delete the file:

```bash
docker compose -f docker-compose.prod.yml exec backend cat /tmp/visiban_admin_password
```

**Password file not found?** The admin account was already created on an earlier boot; the password is written only once. Reset it:

```bash
docker compose -f docker-compose.prod.yml exec backend python manage.py changepassword admin
```

**Go deeper:** [First boot](first-boot.md) covers the password, registration modes, and inviting your team.

**Sample data.** The backend image ships the sample boards: **Import** on the dashboard → **Set up for a job**. See [Sample boards](sample-boards.md).

## Keep it running

Updating, backups, certificate renewal, and production troubleshooting are on [Operate and troubleshoot a Docker Compose install](../administration/compose-operations.md#keep-it-running). The full variable list is in the [environment variable reference](../administration/configuration-env-vars.md#environment-variables).

## When production misbehaves

Production troubleshooting moved: see [When production misbehaves](../administration/compose-operations.md#when-production-misbehaves).

## Run from source

Contributors can run the backend and frontend without Docker: see [Run Visiban from source](../development/run-from-source.md).

<a id="local-development"></a>

## Moved sections

These sections moved. The list keeps the old anchors working.

- <a id="environment-variables"></a>[Environment variable reference](../administration/configuration-env-vars.md#environment-variables)
- <a id="troubleshooting"></a>[Troubleshooting](../administration/compose-operations.md#troubleshooting)
- <a id="troubleshooting_1"></a>[When production misbehaves](../administration/compose-operations.md#troubleshooting_1)
- <a id="compose-project-names"></a>[Compose project names](../administration/compose-operations.md#compose-project-names)
- <a id="running-two-visiban-stacks-side-by-side"></a>[Running two stacks side by side](../administration/compose-operations.md#running-two-visiban-stacks-side-by-side)
- <a id="compose-project-names-keep-dev-and-prod-apart"></a>[Compose project names: keep dev and prod apart](../administration/compose-operations.md#compose-project-names-keep-dev-and-prod-apart)
- <a id="run-two-visiban-stacks-side-by-side"></a>[Run two Visiban stacks side by side](../administration/compose-operations.md#run-two-visiban-stacks-side-by-side)
- <a id="subsequent-deploys"></a>[Subsequent deploys](../administration/compose-operations.md#subsequent-deploys)
- <a id="updating-to-a-new-version"></a>[Updating to a new version](../administration/compose-operations.md#updating-to-a-new-version)
- <a id="backing-up-and-restoring"></a>[Backing up and restoring](../administration/compose-operations.md#backing-up-and-restoring)
- <a id="certificate-renewal"></a>[Certificate renewal](../administration/compose-operations.md#certificate-renewal)
- <a id="stopping-and-starting"></a>[Stopping and starting](../administration/compose-operations.md#stopping-and-starting)
- <a id="when-the-local-stack-wont-start"></a>[When the local stack won't start](../administration/compose-operations.md#when-the-local-stack-wont-start)
- <a id="backend"></a>[Run the backend from source](../development/run-from-source.md#backend)
- <a id="frontend"></a>[Run the frontend from source](../development/run-from-source.md#frontend)
