# Environment variable reference

The core environment variables Visiban reads, with their defaults, and deprecated names. Others are documented with their feature: [limits](limits.md), [proxies and processes](configuration-network.md), [features and demo mode](configuration-features.md), [sizing](sizing.md), [email](email.md) and [OAuth and SSO](../getting-started/oauth.md).

Start with [Configure your instance](configuration.md) for the required production settings.

## Environment variables

For SMTP and the `EMAIL_HOST*` variables, see [Email environment variables](email.md#environment-variables).

Only the first three are required. The rest default to safe local values, but production needs several of them set (see [Step 1](../getting-started/installation.md#step-1-clone-and-configure)). OAuth variables are in [OAuth and SSO](../getting-started/oauth.md).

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
| `CSRF_TRUSTED_ORIGINS` | No | Overrides CSRF trusted origins independently of `CORS_ALLOWED_ORIGINS`. Defaults to `CORS_ALLOWED_ORIGINS`. Since 1.3 it also decides which web pages may sign in or register through the API. |
| `CSRF_COOKIE_DOMAIN` | No | Parent domain for the CSRF cookie, only when the web app and the API use [two hostnames](#split-origin-hostnames) (default: unset) <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `SITE_DOMAIN` | No | Public hostname used for OAuth callbacks (default: `localhost:8000`) |
| `VITE_API_URL` | No | Browser-facing backend URL for the local stack (default: `http://localhost:8000`). Not a production setting: see below |
| `DJANGO_SUPERUSER_USERNAME` | No | Overrides the bootstrap admin username (default: `admin`). |
| `DJANGO_SUPERUSER_EMAIL` | No | Overrides the bootstrap admin email (default: `admin@localhost`). |
| `EMAIL_VERIFICATION` | No | Email verification mode: `optional`, `none`, or `mandatory`. Unset (default) leaves it to the site admin setting |
| `SECURE_HSTS_SECONDS` | No | HTTP Strict-Transport-Security max-age in seconds (default: `0` in development; `31536000`, 1 year, in production when `DEBUG=false`) |
| `DJANGO_ADMIN_ALLOWED_IPS` | No | Comma-separated IPs and/or CIDR ranges (e.g. `10.0.0.0/8`) allowed to reach `/admin/` |
| `TRUSTED_PROXY_RANGES` | No | Comma-separated IPs and CIDR ranges of the proxies whose `X-Forwarded-For` the backend reads (default: every connection). Helm: `backend.settings.trustedProxyRanges`. See [Accept the header only from your proxies](configuration-network.md#accept-the-header-only-from-your-proxies) <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `OIDC_CLIENT_ID` | No | OIDC provider client ID, for generic OIDC / OpenID Connect SSO (e.g. Keycloak, Authentik) |
| `OIDC_CLIENT_SECRET` | No | OIDC provider client secret |
| `OIDC_SERVER_URL` | No | OIDC issuer URL, e.g. `https://idp.example.com/realms/my-realm` |
| `OIDC_PROVIDER_NAME` | No | Label on the OIDC login button (default: `SSO`). |
| `OUTBOUND_TLS_EXTRA_CA_FILE` | No | Path to a PEM file of extra root CAs the server trusts **in addition to** the public roots <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `LOG_FORMAT` | No | Application log format: `text` (default) or `json`, one JSON object per line. Any other value stops startup. Helm: `backend.settings.logFormat`. See [JSON logs](monitoring.md#json-logs) <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `METRICS_ENABLED` | No | Set `true` to serve [operational metrics](monitoring.md#operational-metrics) for Prometheus on their own port (default: `false`) <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `METRICS_TOKEN` | With `METRICS_ENABLED` | Bearer token a scraper must send. At least 32 characters of printable ASCII, no spaces <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `METRICS_PORT` | No | Port of the metrics listener (default: `9464`) <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `WEBHOOK_EGRESS_PROXY` | No | `http://host:port` of an explicit HTTP proxy for every webhook delivery and test send |
| `TLS_MODE` | No | TLS mode for the production Docker stack: `letsencrypt` (default), `selfsigned`, or `none` (see [TLS modes](../getting-started/installation.md#tls-modes)) |
| `FORCE_INSECURE_COOKIES` | No | Set `true` to turn off `SESSION_COOKIE_SECURE` and `CSRF_COOKIE_SECURE` for plain-HTTP deployments (default: `false`) |
| `UPSTREAM_TLS_PROXY` | No | *(1.3+)* Set `true` when a proxy in front of the host terminates TLS and sets `X-Forwarded-Proto` (default: `false`) |
| `MAX_UPLOAD_SIZE_BYTES` | No | Maximum card attachment size in bytes (default: `10485760`, 10 MB) |
| `ATTACHMENT_MAX_PER_CARD`, `ATTACHMENT_MAX_BYTES_PER_CARD`, `ATTACHMENT_THROTTLE_UPLOAD_RATE` | No | Per-card attachment quotas and the per-user upload rate (defaults: `100` files, `1073741824` bytes, `120/hour`) |
| `ATTACHMENT_MAX_BYTES_PER_BOARD`, `ATTACHMENT_MAX_BYTES_PER_INSTANCE` | No | Most attachment bytes one board, and the whole site, may store (default `0`, no limit; since 1.3) |
| `MEDIA_STORAGE` | No | Where card attachments are stored: `local` (default), the media directory, or `s3`, an S3-compatible bucket <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `MEDIA_S3_BUCKET` | With `MEDIA_STORAGE=s3` | Bucket name <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `MEDIA_S3_REGION` | Without `MEDIA_S3_ENDPOINT_URL` | Region of the bucket (default with an endpoint: `us-east-1`) <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `MEDIA_S3_ENDPOINT_URL` | No | `http://` or `https://` address of an S3-compatible service. Empty (default) uses AWS <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `MEDIA_S3_ACCESS_KEY_ID`, `MEDIA_S3_SECRET_ACCESS_KEY` | No | Keys for the bucket. Set both or neither <span class="vb-version" title="Added in 1.3">1.3+</span> |
| `COMMENT_MAX_PER_CARD`, `CHECKLIST_MAX_ITEMS_PER_CARD` | No | Per-card caps on comments and checklist items (defaults: `1000`, `500`) |
| `CARD_LINK_THROTTLE_WRITE_RATE` | No | Per-user rate of card parent/child link writes (default: `300/hour`). See [Card link write limit](limits.md#card-link-write-limit). |
| `BOARD_EVENT_RETENTION_DAYS` | No | How long a board [change feed](../api/events.md) event stays readable, in days (default: `30`) |
| `NOTIFICATION_RETENTION_DAYS` | No | How long an in-app notification is kept, read or unread, in days (default: `90`, minimum `14`) |
| `SCHEDULE_NOTIFY_DUE_SOON`, `SCHEDULE_NOTIFY_STALE_CARDS`, `SCHEDULE_PRUNE_BOARD_EVENTS`, `SCHEDULE_PRUNE_NOTIFICATIONS`, `SCHEDULE_PRUNE_BOARD_PREVIEW_LOGS`, `SCHEDULE_COMPUTE_HEALTH`, `SCHEDULE_SWEEP_WEBHOOK_SECRETS`, `SCHEDULE_CLEAR_SESSIONS` | No | Daily run time (`HH:MM` UTC, or `off`) for each job of the opt-in Compose `scheduler` service |
| `INSTANCE_TIMEZONE` | No | IANA time zone (for example `America/Los_Angeles`) that decides "today" for overdue, due-soon and auto health (default: `UTC`) *(new in 1.3)* |
| `GIT_LENS_ENABLED` | No | Set `true` to turn on the [Issue Board Lens](../features/issue-board-lens.md) (default: `false`). See [Optional features](configuration-features.md#optional-features-off-by-default). |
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
    - To serve the API from another origin, build the frontend image yourself with `--build-arg VITE_API_URL=https://yourdomain.com:8443`, on the same hostname, or on [a second one](#split-origin-hostnames). Then:
        - Point Compose (the `frontend-build` service's `image:`) or Helm (`frontend.image.repository` and `frontend.image.tag`) at your image.
        - Add the API's `https://` and `wss://` origins to `connect-src` in the `Content-Security-Policy` header, or the browser blocks the calls. It is in `nginx/app.conf.template` (`app-http.conf.template` for `TLS_MODE=none`); on Compose, then run `./init-prod.sh`. The Helm chart has no setting for it: edit `templates/frontend-configmap.yaml` in your own copy of the chart.
    - When the SPA's origin differs from the API's, the SPA's origin must be in `CORS_ALLOWED_ORIGINS` (and `CSRF_TRUSTED_ORIGINS`, which defaults to it).
    - <a id="split-origin-hostnames"></a>**By default, the SPA and the API must use the same hostname.** They can differ by port. To use two, such as `app.example.com` and `api.example.com`, set `CSRF_COOKIE_DOMAIN` (1.3+).
- **`CSRF_COOKIE_DOMAIN`:** for two hostnames only. Leave it unset otherwise: with one hostname, saving fails for browsers that still hold the old cookie.
    - **What it fixes:** without it, sign-in succeeds but saving changes fails with `403 CSRF token missing`, because the web app cannot read a cookie that the other hostname set.
    - **Value:** the parent domain both hostnames share, with no scheme or port. For `app.example.com` and `api.example.com`, set `CSRF_COOKIE_DOMAIN=example.com`. Two unrelated domains cannot work. A value that is not a domain name stops startup, and `manage.py check` warns (`accounts.W005`) when no trusted origin is under it. Do not use a public suffix such as `co.uk`: browsers reject the cookie.
    - **Also set:** `ALLOWED_HOSTS` to the API hostname, and `CORS_ALLOWED_ORIGINS` and `FRONTEND_URL` to the web app's origin.
    - **Trade-off:** every subdomain of that domain can read or overwrite the CSRF token. Do not set it if you do not control every one of them. Two Visiban installs under one parent domain with the same value share the token, and saves keep working. With different, nested values (`example.com` and `corp.example.com`), saves can break. Only the CSRF cookie is shared: the session cookie stays on the API hostname.
    - **Cookie name:** with the setting on, the CSRF cookie is named `csrftoken_shared`. A client of your own that signs in with a session must read that name. Over HTTPS it must also send an `Origin` header with the API's or the web app's origin; a `Referer` on the API hostname alone is refused.
    - **Existing sign-ins:** no need to clear cookies. The web app's next page load gets the shared cookie.
    - **Changing the value:** browsers keep the old value's cookie beside the new one. The web app and the server both use the last one listed, but a browser may not list the two in the same order for both. If saving then fails with `403`, clear the site's cookies.
    - **Turning it off again:** put the web app and the API back on one hostname, since two cannot save without it. The server goes back to the `csrftoken` cookie. There is no need to clear cookies: a browser that has only `csrftoken_shared` gets `csrftoken` the next time the web app loads. A page that was already open may not save until it is reloaded. A client of your own must read `csrftoken` again.
    - Helm: `backend.settings.csrfCookieDomain`.
- **`EMAIL_VERIFICATION`:**
    - `optional` sends a verification email but allows login without it, `none` does no verification and works without SMTP, and `mandatory` blocks login until the account's own email address is verified (see [which address must be confirmed](authentication.md#which-address-must-be-confirmed)).
    - Unset or blank (since 1.3): the site admin setting [**Require email confirmation**](authentication.md#require-email-confirmation) decides. It starts off, which works like `optional`.
    - Setting any of the three fixes the mode and makes that setting read-only.
    - Helm: `backend.settings.emailVerification`, empty by default since 1.3.
    - Any other value stops the server at startup.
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
    - The extra roots (a TLS-inspecting proxy's, for example) apply to webhooks, OIDC and social sign-in, Git Lens, SMTP and attachments in a bucket.
    - Empty (default) changes nothing. A missing or invalid file stops startup.
    - Helm: `backend.outboundTls.extraCA`. See [Running behind a TLS-inspecting proxy](tls-inspecting-proxy.md).
- **`METRICS_ENABLED`, `METRICS_TOKEN`, `METRICS_PORT`:**
    - With metrics on, a missing or unusable token, or a port that cannot be opened, stops startup. The message never repeats the token.
    - With metrics off, the token and port are ignored.
    - Never publish the port or proxy to it. Helm: the `metrics` block; see [Turn metrics on with Helm](monitoring.md#turn-metrics-on-with-helm).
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
    - A native board import accepts the larger of this and `IMPORT_MAX_SIZE_BYTES`; see [Import limits](limits-import.md#import-limits).
- **`ATTACHMENT_MAX_PER_CARD` and the rest of its row:** `0` turns a quota off. See [Attachment limits](limits-attachments.md#attachment-limits).
- **`ATTACHMENT_MAX_BYTES_PER_BOARD`, `ATTACHMENT_MAX_BYTES_PER_INSTANCE`:** Helm: `backend.settings.attachmentMaxBytesPerBoard`, `attachmentMaxBytesPerInstance`. See [Storage budgets](limits-attachments.md#storage-budgets).
- **`MEDIA_STORAGE`:**
    - Only exactly `local` or `s3` is accepted; any other value stops startup. Empty means `local`.
    - With `s3`, files still download through `/media/` with the same access check, and Visiban never gives out a bucket address. `USE_X_ACCEL_REDIRECT` is ignored.
    - Not yet verified on a live service.
    - Use one bucket per install. Two installs on one bucket, a restored copy included, delete each other's files.
    - Visiban does not back up the bucket.
    - Before going back to `local`, or to 1.2.0 (which has no `MEDIA_STORAGE` and reads the disk), copy `attachments/` from the bucket into `MEDIA_ROOT`, with the same paths, owned by UID 1001. Otherwise files uploaded to the bucket return `404`.
    - If the bucket can't be reached, Visiban still starts, and uploads and downloads answer [`503`](../api/index.md#file-storage-unavailable-503).
- **`MEDIA_S3_BUCKET` and the other `MEDIA_S3_*` variables:**
    - They are checked at startup whenever a bucket is set, even with `MEDIA_STORAGE=local`, so you can copy files before you switch. Without a bucket, and with `local`, they are ignored.
    - A bad value stops startup. The message names the variable and never repeats the value.
    - Use `https://` for `MEDIA_S3_ENDPOINT_URL` unless the network is private: with `http://`, files cross it unencrypted.
    - Each download is read into memory whole, so memory use grows with `MAX_UPLOAD_SIZE_BYTES` and with downloads at the same time.
    - `MEDIA_S3_ENDPOINT_URL` can't hold a user name, password, query or fragment.
    - With no keys, the AWS default credential chain is used (a role for the service account or the machine, for example).
    - The keys need `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on `attachments/*`, and `s3:ListBucket` on the bucket. Without `ListBucket`, a missing file looks like an outage.
    - According to AWS documentation, a customer-managed KMS key (SSE-KMS) also needs `kms:GenerateDataKey` to write and `kms:Decrypt` to read.
    - Extra root CAs from `OUTBOUND_TLS_EXTRA_CA_FILE` apply.
- **Copying existing files to the bucket:** run `manage.py copy_media_to_object_storage`. It first writes, reads and deletes one small test file, so it also checks your settings.
    - It then reports what it would copy. Add `--yes` to copy. It can be run again, skips files already in the bucket with the same contents, and never deletes a local file.
    - To check the move, run it once more without `--yes`. It should report `0 would be copied` and `0 missing from both places`. It compares contents by ETag, so on a bucket whose ETag is not the file's MD5 (with SSE-KMS encryption, for example) it lists every file that is still on local disk.
    - Order: set the `MEDIA_S3_*` variables and copy, set `MEDIA_STORAGE=s3` and restart, then copy once more for files uploaded in between. Last, run [`purge_orphaned_attachments`](media-security.md#removing-orphaned-attachment-files) to remove objects for files deleted during the move.
    - Last step: once the copy is verified and the files are backed up, remove the old `attachments/` from the media volume, or delete the kept PVC. The originals stay there after a move, and in `s3` mode deletes and the purge only touch the bucket, so a file deleted after the switch still exists on disk. This cannot be undone.
- **`COMMENT_MAX_PER_CARD`, `CHECKLIST_MAX_ITEMS_PER_CARD`:** `0` turns a cap off. See [Comment and checklist limits](limits.md#comment-and-checklist-limits).
- **`BOARD_EVENT_RETENTION_DAYS`:**
    - Nothing expires on its own: schedule `manage.py prune_board_events` (see [Scheduled Jobs](scheduled-jobs.md)) or the `board_events` table grows without bound.
    - Set it longer than the longest outage a feed consumer must survive.
- **`NOTIFICATION_RETENTION_DAYS`:** enforced only when `manage.py prune_notifications` is scheduled (see [Scheduled Jobs](scheduled-jobs.md)). Unscheduled, notifications are kept forever.
- **`SCHEDULE_NOTIFY_DUE_SOON` and the rest of its row:** defaults, in the order listed: `07:00`, `08:00`, `03:00`, `off`, `off`, `02:00`, `04:00`. Read only by `manage.py run_scheduler`. See [Scheduled Jobs](scheduled-jobs.md).
- **`INSTANCE_TIMEZONE`:** see [Instance time zone](configuration-features.md#instance-time-zone).
- **`GIT_LENS_ENABLED`:** see [Optional features](configuration-features.md#optional-features-off-by-default).
- **`PAT_REFUSE_LEGACY_TOKENS`:**
    - It refuses those tokens (no scopes) with `401` on REST, MCP and WebSocket.
    - The default is planned to change to `true` in 1.4.0, and `false` will keep them working until 2.0.
    - Helm: `backend.settings.patRefuseLegacyTokens` (default `null`, which leaves the backend default).
- **`MCP_SERVER_ENABLED`:** also configurable: `MCP_ALLOWED_HOSTS`, and the `MCP_THROTTLE_READ_RATE`, `MCP_THROTTLE_COMPUTE_RATE`, and `MCP_THROTTLE_PREAUTH_RATE` limits. See [Optional features](configuration-features.md#optional-features-off-by-default).
- **`IMPORT_MAX_SIZE_BYTES`:**
    - Since 1.3 it also caps a native board import, unless `MAX_UPLOAD_SIZE_BYTES` is larger.
    - Your reverse proxy must accept bodies at least this large; see [Import limits](limits-import.md#import-limits).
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

Limits and exceptions:

- **`VISIBAN_IMPORT_MAX_SIZE`:** renamed to match `MAX_UPLOAD_SIZE_BYTES`. The Helm key `backend.settings.importMaxSizeBytes` is unchanged.
- **`DEMO_USER_THROTTLE_RATE`:** renamed to match `MCP_THROTTLE_*_RATE` and the Helm key `demo.throttle.userRate`, which is unchanged.
- **`VISIBAN_MIGRATE_CONNECT_TIMEOUT`:** read by `manage.py migrate_with_lock`, the Helm chart's `migrate` init container. The Helm key `backend.migrate.connectTimeout` is unchanged.
- **`VISIBAN_MIGRATE_LOCK_TIMEOUT`:** read by `manage.py migrate_with_lock`. The Helm key `backend.migrate.lockTimeout` is unchanged.

Names removed in earlier releases (`OIDC_SECRET` and `ACCOUNT_EMAIL_VERIFICATION`, both
removed in 1.1) are listed in the [1.1 upgrade notes](upgrade/1.1.md).

---
