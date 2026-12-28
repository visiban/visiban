# Rotate your secrets without downtime beyond a backend restart

Rotate Visiban's three most critical secrets (`DJANGO_SECRET_KEY`, `DB_PASSWORD`, and `CORS_ALLOWED_ORIGINS`) without downtime beyond a backend restart.

**Why it matters:** rotating `DJANGO_SECRET_KEY` logs every user out and can silently break outbound email and pending invites. Know the side effects before you start.

**Docker Compose** reads secrets from `.env`. **Helm** has no `.env`: the values come from the chart's Secret, or from a Secret you manage, so follow the Kubernetes steps under each secret. A `kubectl rollout restart` alone rotates nothing.

[Admin interface access](#admin-interface-access) covers restricting `/admin/` by IP.

---

## DJANGO_SECRET_KEY

Django uses `SECRET_KEY` to sign cookies, sessions, CSRF tokens, and password reset links. Rotating it immediately invalidates all active sessions (all users are logged out) and any outstanding password reset / email confirmation links.

*(1.2+)* It also makes pending **emailed site, group and board invites** unusable. Each stores a fingerprint of its recipient's address keyed from `SECRET_KEY`, and that fingerprint no longer matches after a key change, so resend those invites (see [Site admins](site-admins.md)).

- Visiban has no environment variable for keeping an old key around.
- If you set Django's `SECRET_KEY_FALLBACKS` in your own settings override, invites made under a key listed there keep matching.
- Shareable invite links are not affected.

!!! note "Key strength is now a confidentiality control, not only an integrity one"
    `SECRET_KEY` used to protect only session and CSRF signatures (forgery, not
    disclosure). It can now encrypt a stored SMTP password, so a weak or guessable key lets
    anyone with a database dump or backup recover that credential offline. Use a
    full-entropy value (the generator in step 1 below produces one), never shorten it, and
    never reuse it across environments.

!!! warning "Rotating this key invalidates a stored SMTP password"

    If you configured outbound email through **Site admin → Email** (rather than
    the `EMAIL_*` environment variables), the SMTP password is encrypted at rest using a
    key derived from `SECRET_KEY`. Rotating `SECRET_KEY` makes that stored password
    permanently unrecoverable, and outbound email will stop working.

    Step 5 below recovers it in under a minute, but only if you know to do it. Otherwise
    password-reset emails silently stop arriving, days later, with nothing pointing back
    to the rotation.

    To decouple the two, set a dedicated `VISIBAN_SECRET_ENCRYPTION_KEY` **before** you
    first store an SMTP password. See
    [Email](email.md).

!!! warning "Rotating this key also invalidates every stored webhook *(1.3+)*"

    [Outbound webhooks](../features/webhooks.md) store their URL and signing secret
    encrypted under a key derived from `SECRET_KEY` (unless
    `VISIBAN_SECRET_ENCRYPTION_KEY` is set). Set `VISIBAN_SECRET_ENCRYPTION_KEY` before webhooks
    are in use to avoid what follows.

    After a rotation, each webhook turns off at its next delivery with the reason *stored secret
    could not be decrypted*, the board's admins are notified, and nothing is sent unsigned. A
    webhook in that state cannot be re-enabled: board admins delete it and create a new one, then
    update the receiver's secret.

### When to rotate

- Suspected or confirmed compromise of the key
- After any accidental exposure (e.g. committed to a public repository, leaked in logs)
- As part of a periodic security review

### Steps

1. Generate a new key:

    ```bash
    python -c "import secrets; print(secrets.token_hex(50))"
    ```

2. Put the new key in place and recreate every service that reads it. For Kubernetes, see [the Helm steps](#secret-key-helm), which replace this step and the next.

    **Docker Compose:** replace the value of `DJANGO_SECRET_KEY` in your `.env` file.

3. Recreate the services:

    ```bash
    docker compose -f docker-compose.prod.yml up -d
    ```

    <a id="profile-services"></a>`up -d` recreates each service whose environment changed. It covers the opt-in `scheduler`, `webhooks` and `backup` services only if `COMPOSE_PROFILES` in `.env` lists them; if you start them with `--profile`, add the same `--profile` flags here.

4. Verify startup — the backend will raise `ImproperlyConfigured` immediately if the new key is empty or matches the placeholder:

    ```bash
    docker compose -f docker-compose.prod.yml logs backend | tail -20
    ```

5. **If you configured SMTP in the admin UI, re-enter the password.** Open
   **Site admin → Email**. If the stored password can no longer be decrypted the
   page says so explicitly and outbound mail is blocked until you re-enter it. Type the
   password again and save, then use **Send test email** to confirm delivery.

    Instances configured via the `EMAIL_*` environment variables are unaffected — skip
    this step.

6. Notify users that they will need to log in again.

<a id="secret-key-helm"></a>

### Kubernetes (Helm)

**Chart-managed Secret** (the default): put the new value in `secret.djangoSecretKey` in your `values.secret.yaml`, then upgrade with the **installed** chart version (`helm list -n visiban` shows it):

```bash
helm upgrade visiban oci://ghcr.io/visiban/charts/visiban --version <installed-chart-version> \
  --namespace visiban --reuse-values -f values.secret.yaml
```

The upgrade changes the Secret and replaces the backend, analytics and webhook dispatcher pods by itself. CronJobs read the new value on their next run.

**Your own Secret** (`secret.existingSecret`): change the `django-secret-key` entry (in your secrets manager, or as below), then restart the pods that hold the old value:

```bash
NEW_KEY=$(python3 -c 'import secrets; print(secrets.token_hex(50))')
kubectl -n visiban patch secret my-visiban-secret --type merge \
  -p "{\"stringData\":{\"django-secret-key\":\"$NEW_KEY\"}}"
kubectl -n visiban rollout restart deployment/visiban-backend
# Only if backend.analyticsProcess.enabled (the default)
kubectl -n visiban rollout restart deployment/visiban-analytics
# Only if webhooks.dispatcher.enabled
kubectl -n visiban rollout restart deployment/visiban-webhook-dispatcher
```

The deployment names assume a release called `visiban`; run `kubectl -n visiban get deploy` to confirm yours. Then check `kubectl -n visiban logs deploy/visiban-backend -c backend | tail -20` (and `deploy/visiban-analytics -c analytics`), and do steps 5 and 6 above.

---

## VISIBAN_SECRET_ENCRYPTION_KEY

> **Added in 1.2** (#306)

Optional. When set, this key (rather than one derived from `SECRET_KEY`) encrypts secrets Visiban stores at rest: the SMTP password set in **Site admin → Email** and, from 1.3, the URL and signing secret of every [outbound webhook](../features/webhooks.md). It lets you rotate `SECRET_KEY` on its own schedule without invalidating stored secrets.

### Steps

1. Generate a key:

    ```bash
    python -c "import base64, os; print(base64.urlsafe_b64encode(os.urandom(32)).decode())"
    ```

2. Set `VISIBAN_SECRET_ENCRYPTION_KEY` in your `.env` and run
   `docker compose -f docker-compose.prod.yml up -d` (see [opt-in services](#profile-services)). The
   backend refuses to start if the value is not 32 bytes of URL-safe base64. The Helm chart
   has no value for this variable.

3. Re-enter any stored SMTP password in **Site admin → Email** — existing secrets
   were encrypted under the old key and are not migrated automatically. Webhooks must
   be recreated by their boards' admins (they turn off on their own, see above).

!!! note "Set it before storing secrets, not after"

    Adding, changing, or removing this variable has the same effect on stored secrets as
    rotating `SECRET_KEY`: they become undecryptable and must be re-entered. No
    re-encryption command exists yet.

---

## DB_PASSWORD

The Django backend uses the database password to connect to PostgreSQL. **Watch out:** rotating it requires a coordinated update of both the database and the application config.

### Steps

1. Generate a new password:

    ```bash
    python -c "import secrets; print(secrets.token_urlsafe(32))"
    ```

2. Update the PostgreSQL user password **inside the database container** (replace `<new-password>` with your generated value):

    ```bash
    docker compose -f docker-compose.prod.yml exec db \
      psql -U visiban -c "ALTER USER visiban PASSWORD '<new-password>';"
    ```

3. Update `DB_PASSWORD` in your `.env` file.

4. Recreate every service that connects to the database (backend, analytics, scheduler, webhook dispatcher, backup):

    ```bash
    docker compose -f docker-compose.prod.yml up -d
    ```

    Add `--profile` flags for [opt-in services](#profile-services) you start that way.

5. Verify the backend can connect:

    ```bash
    docker compose -f docker-compose.prod.yml logs backend | tail -20
    ```

    Look for the `daphne` startup line — a connection error means the password was not updated correctly in one of the two places.

### Kubernetes (Helm)

Change the password in the database first, then give the pods the new one. Between the two, new database connections fail, so run the steps back to back.

1. Change the PostgreSQL password. `\password` prompts for it, so it stays out of your shell history:

    ```bash
    kubectl -n visiban exec -it visiban-postgresql-0 -- \
      psql -U visiban -d visiban -c '\password visiban'
    ```

    With an external database (`postgresql.enabled=false`), change it there instead.

2. Update the value the pods read. Use the row that matches your install:

    | Where the password comes from | What to do |
    |---|---|
    | `postgresql.auth.password` (or `externalDatabase.password`) | Set the new value in `values.secret.yaml`, then run the `helm upgrade` from [the Helm steps above](#secret-key-helm) |
    | `postgresql.auth.existingSecret` | Change the `password` key of that Secret, then restart the pods (step 3) |
    | `secret.existingSecret` | Change its `database-url` key (URL-encode the password), then restart the pods (step 3) |

    **Yes, but:**

    - **`postgresql.auth.password` (or `externalDatabase.password`):** that `helm upgrade` replaces the backend, analytics and webhook dispatcher pods.

    If both `secret.existingSecret` and `postgresql.auth.existingSecret` are set, change both Secrets.

3. For a Secret you manage, restart every Deployment that reads it:

    ```bash
    kubectl -n visiban rollout restart deployment/visiban-backend
    # Only if backend.analyticsProcess.enabled (the default)
    kubectl -n visiban rollout restart deployment/visiban-analytics
    # Only if webhooks.dispatcher.enabled
    kubectl -n visiban rollout restart deployment/visiban-webhook-dispatcher
    ```

    CronJobs (scheduled jobs and backup) read the new value on their next run.

4. Check `kubectl -n visiban logs deploy/visiban-backend -c backend | tail -20` (and `deploy/visiban-analytics -c analytics`) for connection errors.

---

## CORS_ALLOWED_ORIGINS

`CORS_ALLOWED_ORIGINS` controls which origins the browser permits when making cross-origin requests to the API. It also defaults `CSRF_TRUSTED_ORIGINS` unless that variable is set independently.

### When to update

- Changing the domain that serves the web app and API
- Adding or removing an origin the web app is served from, such as another port on the same hostname, or [a second hostname](configuration-env-vars.md#split-origin-hostnames)
- Removing an origin that is no longer in use

### Steps

1. Open `.env` and update `CORS_ALLOWED_ORIGINS` (comma-separated, no trailing slash):

    ```bash
    CORS_ALLOWED_ORIGINS=https://yourdomain.com,https://yourdomain.com:8443
    ```

2. If you also need `CSRF_TRUSTED_ORIGINS` to differ from `CORS_ALLOWED_ORIGINS`, set it explicitly. It replaces the default rather than adding to it, so keep every origin that still needs to save changes. If the web app and the API use two hostnames, also set [`CSRF_COOKIE_DOMAIN`](configuration-env-vars.md#split-origin-hostnames):

    ```bash
    CSRF_TRUSTED_ORIGINS=https://yourdomain.com,https://yourdomain.com:8443
    ```

3. Recreate the services:

    ```bash
    docker compose -f docker-compose.prod.yml up -d
    ```

**Kubernetes (Helm):** set `backend.settings.corsAllowedOrigins` in your values file and run `helm upgrade` with the installed chart version. With `--set`, escape the commas (`a\,b`).

The pods are replaced because their environment changed. The chart has no value for `CSRF_TRUSTED_ORIGINS`, so it follows the CORS list.

**Yes, but:** no user action is required. CORS policy is enforced per-request, not per-session.

---

## METRICS_TOKEN

<span class="vb-version" title="Added in 1.3">1.3+</span>

Used only when [operational metrics](monitoring.md#operational-metrics) are on. It lets a caller read the metrics and nothing else. It never expires, so rotating it is the only way to revoke it.

1. Generate a new value: `python3 -c "import secrets; print(secrets.token_urlsafe(32))"`.
2. Set `METRICS_TOKEN` in `.env`, then run `docker compose -f docker-compose.prod.yml up -d`. A `restart` does not re-read `.env`.
3. Give Prometheus the new token. Scrapes fail with `401` until you do.

**Helm:** change `metrics.token` and run `helm upgrade`: the pods restart, and a `PodMonitor` reads the new value. With `metrics.existingSecret`, update that Secret, then run `kubectl rollout restart deploy/visiban-backend -n visiban`. While `backend.analyticsProcess.enabled` is on (the default), restart `deploy/visiban-analytics` too: it accepts the old token until then.

---

## Admin interface access

Since v1.0 the Django admin interface (`/admin/` — not the site-admin panel at
`/admin` with no trailing slash, see [Django Admin](django-admin.md)) is
restricted to loopback addresses at both the Nginx layer and via
`AdminIPRestrictionMiddleware`. External requests return 403.

!!! warning "On Docker Compose the SSH tunnel below normally ends in a 403"
    nginx runs in a container, so it sees a connection made to the host's loopback address as coming from the Docker network's gateway (for example `172.18.0.1`), which the `/admin/` allowlist doesn't include. To check, look for `"GET /admin HTTP/1.1" 403` in `docker compose -f docker-compose.prod.yml logs nginx`: the line starts with the client address, and its last field, the backend's status, is `"-"` when nginx itself refused the request.

    Django also checks the hostname: `https://localhost:8080` sends `localhost`, which it rejects with a `400` unless `ALLOWED_HOSTS` lists it, and a production install usually doesn't.

    A request that starts **inside** the nginx container does match `allow 127.0.0.1`. In a throwaway `nginx:1.30-alpine` container with the same `allow` and `deny` lines, a request piped through `docker exec -i <container> nc 127.0.0.1 80` got a `200`, while one through the port published on the host's loopback got a `403`. So a route through the tunnel would have to relay each connection into the container (`ssh` to the host, then `docker compose -f docker-compose.prod.yml exec -T nginx nc 127.0.0.1 443`), not to a port on the host. We haven't tested that relay over SSH, with a browser, over TLS, or against the Django backend, so it isn't a supported route.

    We tested the last hop of the tunnel, a request from the Docker host's own loopback to the bundled 1.3 nginx, on Docker Desktop's Linux VM: it got the `403`. A full SSH tunnel to a standalone Linux Docker host has not been tested. Allow a VPN or bastion address instead, as described under [Docker Compose](#docker-compose) below. Don't allow the gateway address without first checking that outside visitors show up in the nginx log with their own addresses.

To access admin from your local machine:

```bash
# Open an SSH tunnel to the server — forwards local port 8080 to loopback on the server
ssh -L 8080:127.0.0.1:443 user@yourserver
```

Then visit `https://localhost:8080/admin/` in your browser.

### Docker Compose

The bundled `nginx/app.conf.template` hardcodes `allow 127.0.0.1; allow ::1;
deny all;` on the `/admin/` block and reads no environment variable. To allow a
non-loopback IP (e.g. an internal bastion host) on Compose, edit that template to add an
`allow` line for it (with `TLS_MODE=none`, edit `nginx/app-http.conf.template` instead), **and** set `DJANGO_ADMIN_ALLOWED_IPS` in `.env` so the middleware
agrees:

```bash
DJANGO_ADMIN_ALLOWED_IPS=10.0.1.20,10.0.1.21
```

!!! warning "This replaces the loopback allowlist, it does not extend it"
    `DJANGO_ADMIN_ALLOWED_IPS` **replaces** the middleware's default
    (loopback-only) allowlist rather than adding to it
    (`backend/visiban/middleware.py`, `AdminIPRestrictionMiddleware`). If you
    still want to keep SSH-tunnel access working, include the loopback
    addresses explicitly:

    ```bash
    DJANGO_ADMIN_ALLOWED_IPS=127.0.0.1,::1,10.0.1.20,10.0.1.21
    ```

Then re-render the nginx config and recreate nginx:

```bash
./init-prod.sh
docker compose -f docker-compose.prod.yml up -d --force-recreate nginx
```

`init-prod.sh` also runs `up -d`, which recreates the backend with the new `.env` value. A `restart` doesn't re-read `.env`.

### Helm

Set `backend.settings.adminAllowedIPs` (comma-separated IPs) to open `/admin/`
beyond loopback. The chart uses the one value in two places:

- **Nginx** — added to the loopback default in the rendered `/admin/` allowlist
  (`helm/visiban/templates/frontend-configmap.yaml`). Nginx accepts CIDRs.
- **Backend** — passed to the pod as `DJANGO_ADMIN_ALLOWED_IPS`
  (`helm/visiban/templates/_backend-env.tpl`), where it **replaces** the
  loopback default, as described above.

!!! note "Behind the chart's Ingress the two layers see different addresses"
    The Nginx rules match the address of the connection reaching the frontend pod,
    which is the ingress controller's pod address. The backend middleware uses the
    client address derived from `X-Forwarded-For` and `NUM_PROXIES` (the chart renders `2`
    behind its Ingress by default, see [Reverse proxies](configuration-network.md#reverse-proxies-and-the-client-ip)).
    Because one `adminAllowedIPs` value feeds both, list the ingress controller's range
    (for Nginx) as well as the client addresses (for Django).

Both layers accept CIDR ranges (e.g. `10.0.0.0/8`) as well as single IPs. The backend middleware parses each entry with `ipaddress.ip_network()`, so a range that passes the Nginx allowlist matches in Django too.

An entry with host bits set (e.g. `10.0.0.5/24`) is normalized to its network address, and an unusually broad range (`/0` most of all) is logged as a warning at startup. Both still take effect, for parity with Nginx.

!!! warning
    Operators upgrading from a release prior to the v1.0 security hardening must apply the Nginx `/admin/` block manually if they manage the Nginx config outside of the bundled template. Add the following to the `/admin/` location block:

    ```nginx
    allow 127.0.0.1;
    allow ::1;
    deny all;
    ```
