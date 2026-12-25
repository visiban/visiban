# Operate and troubleshoot a Docker Compose install

Run, update, back up, and fix a Compose-based Visiban stack, local or production.

**Why it matters:** Most "it won't start" problems on a Compose install have a short, known fix. This page collects them so [Installation](../getting-started/installation.md) can stay a straight path to a running instance.

**Go deeper:** [Install locally or in production](../getting-started/installation.md), [Configuration](configuration.md), [Back up and restore](backup-and-restore.md), [Upgrading](upgrade.md).

<a id="troubleshooting"></a>

## When the local stack won't start

**The `db` container exits immediately, or the backend can't connect.** After pulling updates, the usual cause is a PostgreSQL major-version mismatch. The data volume was initialized by one major version (for example PG 16), and the image moved to a newer one (for example PG 17), which refuses to start:

```
db-1 | FATAL: database files are incompatible with server
db-1 | DETAIL: The data directory was initialized by PostgreSQL version 16, which is not compatible with this version 17.x.
```

`docker compose exec` can't back up a `db` container that won't start. Dump the data with the **old** PostgreSQL image instead, then recreate the volume.

1. Find the data volume and the old major version (the `FATAL` message names it). The volume is `<project>_pgdata`, normally `visiban-dev_pgdata`.

    ```bash
    docker compose down             # keeps the volumes
    docker volume ls | grep pgdata
    ```

2. Start the old image on that volume and dump it:

    ```bash
    docker run -d --name visiban-pg-dump \
      -v visiban-dev_pgdata:/var/lib/postgresql/data postgres:16-alpine
    until docker exec visiban-pg-dump pg_isready -h 127.0.0.1 -U visiban; do
      docker ps -q -f name=visiban-pg-dump | grep -q . || break   # it exited
      sleep 1
    done
    docker exec visiban-pg-dump pg_dump -U visiban visiban > backup.sql
    ```

    Replace `16` with your old major and the volume name with yours. If the container exits, the `until` loop never finishes (stop it with Ctrl+C), or the dump fails, check `docker logs visiban-pg-dump`, then remove the container with `docker rm -f visiban-pg-dump` before you retry.

3. Verify the dump before you delete anything:

    ```bash
    tail -n 5 backup.sql            # must include "PostgreSQL database dump complete"
    ```

    Only if it does, stop and remove the temporary container. Step 4 can't delete the volume while the container exists:

    ```bash
    docker stop visiban-pg-dump
    docker rm visiban-pg-dump
    ```

!!! danger "Destructive: `down -v` deletes all local database data"
    Run the next step only after `backup.sql` passes the check in step 3. If it doesn't, stop here. The data is still in the volume.

4. Recreate the volume, load the dump into the empty database, then start the stack:

    ```bash
    docker compose down -v          # remove containers and volumes
    docker compose up -d db
    until docker compose exec db pg_isready -h 127.0.0.1 -U visiban; do sleep 1; done
    docker compose exec -T db psql -U visiban -d visiban -v ON_ERROR_STOP=1 < backup.sql
    docker compose up --build
    ```

The backend applies migrations as it starts, and your accounts come back with the dump. If you have nothing to keep, run `docker compose down -v && docker compose up --build`: the backend also creates the site admin account on an empty database.

**The frontend container exits right after upgrading from a pre-1.2 checkout.** The cause is a stale, root-owned `node_modules` volume. See [Upgrade to 1.2: Helm, Compose and operator steps](upgrade/1.2-deployment.md).

**API calls fail, or the browser console shows a CORS error** (for example `Access to fetch at 'http://...' from origin '...' has been blocked`). The backend is rejecting requests from the address the browser is using. This happens whenever you aren't on `http://localhost:5173`, for example from a LAN IP, a VM hostname, or a different port.

The backend logs its active CORS origins at startup. Check them:

```bash
docker compose logs backend | grep "CORS allowed origins"
```

If the logged origin doesn't match your browser's address bar, update `.env`:

```bash
CORS_ALLOWED_ORIGINS=http://192.168.1.100:5173   # must be the exact origin the browser uses
ALLOWED_HOSTS=192.168.1.100                       # must include the hostname/IP too
VITE_API_URL=http://192.168.1.100:8000            # where the browser calls the API
FRONTEND_URL=http://192.168.1.100:5173            # where sign-in redirects back to
```

Then recreate the containers so they read the new `.env` (a `restart` does not):

```bash
docker compose up -d
```

<a id="compose-project-names"></a>

## Compose project names: keep dev and prod apart

**Why it matters:** If the two stacks resolve to the same Compose project, they share one database volume.

| File | Project name |
|---|---|
| `docker-compose.yml` | `${COMPOSE_PROJECT_NAME:-visiban-dev}` |
| `docker-compose.prod.yml` | `visiban` |
| `docker-compose.oidc.yml` | *(none: it's an overlay, and a second file's `name:` would rename the stack it extends)* |

**How it breaks:** Both stacks declare a bare `pgdata:` volume, and both define `db`, `valkey`, and `backend`. In one project they share `<project>_pgdata`.

Postgres applies `POSTGRES_PASSWORD` only on first init, so whichever stack starts second gets the other's password, or the development `SECRET_KEY` lands on production data. Same-named services in one project also recreate each other's containers in place on `up`.

!!! warning "Upgrading from a checkout where dev defaulted to `visiban`"
    The development stack used to default to the project name `visiban`, which is also what `docker-compose.prod.yml` resolves to on a default clone. It now defaults to `visiban-dev`.

    - **Production is unaffected if your clone's directory is called `visiban`.** That is the name it already resolved to. In any other directory, [set the old project name](upgrade.md#check-the-project-name) before you upgrade from 1.0 or 1.1.
    - **Development starts with an empty database** the first time you `docker compose up` after this change, because your containers and volumes are under the old name. The old data is still in `visiban_pgdata`. Either re-seed (the usual choice for a dev database) or copy it across:

    ```bash
    docker volume ls | grep pgdata          # visiban_pgdata is the old one
    docker compose up -d                     # creates visiban-dev_pgdata
    # then restore a dump, or: docker run --rm -v visiban_pgdata:/from \
    #   -v visiban-dev_pgdata:/to alpine sh -c 'cp -a /from/. /to/'
    ```

    `docker compose -p visiban up` still reaches the old stack if you need it.

    `scripts/wt` exports `COMPOSE_PROJECT_NAME=visiban-dev` for the same reason. An exported variable overrides every `name:` pin, so worktrees share one development stack while staying clear of production.

<a id="running-two-visiban-stacks-side-by-side"></a>

## Run two Visiban stacks side by side

**Why it matters:** A second checkout, or any other Compose project on the same default ports, fights over `5432`, `8000`, and `5173` on the host. `docker-compose.yml` reads host ports and the project name from `.env`, so a second checkout can coexist without source changes.

In the second checkout's `.env`, set:

```bash
COMPOSE_PROJECT_NAME=visiban-secondary    # namespaces containers, networks, volumes
DB_PORT=5433
BACKEND_PORT=8001
FRONTEND_PORT=5174
KEYCLOAK_PORT=8081                         # only matters when running docker-compose.oidc.yml
# REDIS_PORT=6380                          # rarely needed — only for host-side redis-cli/GUI
# DEV_BIND_ADDRESS=127.0.0.1               # where the database, Valkey and Keycloak ports listen

# Must move with FRONTEND_PORT — the backend rejects requests from any other origin
CORS_ALLOWED_ORIGINS=http://localhost:5174
FRONTEND_URL=http://localhost:5174

# Must move with BACKEND_PORT — used to build OAuth callback URLs
SITE_DOMAIN=localhost:8001

# Must move with BACKEND_PORT — the URL the browser uses to call the API.
# Read by the frontend container and exposed to client code via import.meta.env.
VITE_API_URL=http://localhost:8001
```

**How it works:** Inside the Compose network, containers always listen on the canonical ports (`5432`, `8000`, `5173`, `8080`). Only the host-side mapping changes. Vite's HMR client port follows `FRONTEND_PORT` automatically, so hot reload keeps working.

<a id="dev-bind-address"></a>

**Which addresses the development ports listen on:** *(1.3+)* PostgreSQL, Valkey and the test Keycloak use built-in development credentials, so `docker-compose.yml` and `docker-compose.oidc.yml` publish their ports on `127.0.0.1` only.

- **To reach them from another machine,** set `DEV_BIND_ADDRESS` in `.env` to one of the host's addresses, or to `0.0.0.0` for all of them, and set a strong `POSTGRES_PASSWORD` first, with the same password in `DATABASE_URL` (PostgreSQL applies it only when it creates the volume). Valkey has no password and Keycloak keeps `admin` / `admin`, so do this on a trusted network only.
- **The backend and frontend ports aren't affected,** so you can still open the app from a phone on the same network.
- **To apply it to a running stack,** run `docker compose up -d`, which recreates the containers and keeps the volumes.

**Why aren't the URL vars interpolated from the port vars?** `FRONTEND_URL`, `CORS_ALLOWED_ORIGINS`, `SITE_DOMAIN`, and `VITE_API_URL` need explicit values. They can't be `${FRONTEND_PORT}`-style interpolations, because Compose's `env_file:` directive does **not** expand variables.

An interpolated value would reach the Django container as the literal string `${FRONTEND_PORT}` and silently break allauth redirects, OAuth callbacks, and CORS. Four vars, four explicit updates: it's a bit more typing, but it works in every dev path (Compose, native Python, and Helm).

## Keep it running

<a id="subsequent-deploys"></a>

**Subsequent deploys:** The production stack runs the released images named by `APP_VERSION` in `.env`. It builds nothing locally, and checking out a new release doesn't change `.env`. To move to a new release, see [Updating to a new version](#updating-to-a-new-version).

### Updating to a new version

Take a database backup first (see [Backing up and restoring](#backing-up-and-restoring)), then:

**Coming from 1.0 or 1.1?** If your clone's directory isn't called `visiban`, [check the project name](upgrade.md#check-the-project-name) before the checkout, or the new release starts with an empty database.

```bash
cd visiban
git fetch --tags origin
git checkout vX.Y.Z                      # the release tag: compose file, nginx templates, scripts
```

If the checkout refuses because you edited a tracked file, stop: run `git stash`, check out again, then `git stash pop`. Resolve any conflict markers the pop leaves before you go on.

Then:

```bash
# Edit .env: set APP_VERSION to the same tag (vX.Y.Z)
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

**Watch out:**

- Check out the release tag, not `main`: `main` can hold compose and nginx changes that the released images don't support yet.
- Changing `APP_VERSION` is the step that actually upgrades. Without it, `pull` fetches the version you already run.
- `up -d` doesn't update the nginx config. When a release you crossed changed it, [re-render it and recreate nginx](upgrade.md#5-re-render-the-nginx-config).

**How it works:** The `backend-init` service applies the new migrations before the new backend starts, and `frontend-build` copies the new SPA into place. See the [Upgrade guide](upgrade.md) for version-specific notes and rollback. Then check the backend logs:

```bash
docker compose -f docker-compose.prod.yml logs backend | tail -20
```

### Backing up and restoring

**Set up backups before your team starts using the board.** Visiban keeps none of its own. Back up now, or schedule a daily backup with the `backup` profile:

```bash
scripts/backup.sh --output-dir ./backups          # one backup set, now
docker compose -f docker-compose.prod.yml --profile backup up -d backup   # daily at 02:17 UTC
```

Restore a set with `scripts/restore.sh backups/visiban-<timestamp>`. Each set holds the database dump and the media (attachments) archive; your `.env` is **not** in it, so keep a copy of that separately. Cadence, off-host copies, restore steps and post-restore checks: [Back up and restore](backup-and-restore.md).

### Certificate renewal

**Let's Encrypt renews itself.** The `certbot` container (active only with `TLS_MODE=letsencrypt`) runs `certbot renew` every 12 hours.

Certificates are valid for 90 days and renew when fewer than 30 days remain. No manual action is needed. To check renewal status:

```bash
docker compose -f docker-compose.prod.yml logs certbot
```

**Switching from `TLS_MODE=selfsigned` to `letsencrypt`:** `init-prod.sh` keeps any certificate it finds, so remove the self-signed one first:

```bash
rm -rf certbot/conf/live/yourdomain.com
./init-prod.sh
```

This deletes the certificate and private key in that directory. Only do it for the self-signed pair, never for a Let's Encrypt certificate you want to keep.

**Self-signed certificates last 365 days.** To regenerate one, delete the certificate directory and re-run the init script:

```bash
rm -rf certbot/conf/live/yourdomain.com
./init-prod.sh
```

### Stopping and starting

```bash
# Stop all services (data volumes are preserved)
docker compose -f docker-compose.prod.yml down

# Start again (no rebuild needed unless code changed)
docker compose -f docker-compose.prod.yml up -d
```

<a id="troubleshooting_1"></a>

### Replace a placeholder password

`init-prod.sh` warns when `REDIS_PASSWORD` or `DB_PASSWORD` in `.env` is still the placeholder from `.env.example` (since 1.3; a first install is refused instead). The placeholder is public, so replace it. Generate each value with `openssl rand -hex 32`.

- **`REDIS_PASSWORD`:** set the new value in `.env` and run `./init-prod.sh` again. Compose recreates Valkey and every service that uses it. Boards reconnect on their own.
- **`DB_PASSWORD`:** PostgreSQL keeps the password its volume was created with, so change it there first, then in `.env`:

    ```bash
    docker compose -f docker-compose.prod.yml exec db psql -U visiban -d visiban -c '\password visiban'
    # Set DB_PASSWORD in .env to the same value, then:
    ./init-prod.sh
    ```

    The backend cannot connect to the database between the two steps.

## When production misbehaves

<a id="first-boot-permission-error"></a>

**First boot: `backend-init` exits with `PermissionError: [Errno 13] Permission denied: '/app/staticfiles/admin'`.** This affects backend images up to and including 1.2.0, on a fresh install and on the first start after an upgrade from 1.0 or 1.1, because 1.2 added the `staticfiles` volume; 1.3 images create the directories themselves. On an upgrade, the migrate step of the [upgrade guide](upgrade.md#standard-upgrade-steps) prints `service "backend-init" didn't complete successfully: exit 1`, and the `PermissionError` is in the `backend-init` log (`docker compose -f docker-compose.prod.yml logs backend-init`). The older image doesn't create `/app/staticfiles` or `/app/media`, so Docker creates both volumes owned by `root`, and `backend-init` (uid 1001) can't write to them.

Give both volumes to uid 1001 once:

```bash
docker compose -f docker-compose.prod.yml run --rm --no-deps --user root --entrypoint chown backend-init 1001:1001 /app/staticfiles /app/media
```

Then repeat the step that failed: `./init-prod.sh` on a fresh install, the migrate step on an upgrade.

**`certbot: error: Could not bind to port 80`:** Something else is using port 80. Stop it, then re-run the init script:

```bash
sudo systemctl stop nginx apache2   # or whichever service holds port 80
./init-prod.sh
```

**`Challenge failed: DNS problem: NXDOMAIN`:** Your DNS A record hasn't propagated yet. Check with `dig yourdomain.com`; it must return your server's IP before certbot can issue a certificate. Wait a few minutes and retry.

**You hit the Let's Encrypt rate limit** (5 certificates per domain per week during testing): Add `--staging` to the certbot command in `init-prod.sh` to use the Let's Encrypt staging environment.

Once you're ready for a real certificate, remove `--staging`, delete the staging certificate, and run the script again. `init-prod.sh` keeps any certificate it finds, so without the delete the staging one stays:

```bash
docker run -it --rm -v "$(pwd)/certbot/conf:/etc/letsencrypt" \
  certbot/certbot:v5.8.0 delete --cert-name yourdomain.com
./init-prod.sh
```

**nginx returns `502 Bad Gateway`:** The backend may still be starting. Check `docker compose -f docker-compose.prod.yml logs backend`, and wait for the `daphne` line before reloading the page.

**The Live dot stays yellow (Reconnecting, or Offline on a board) or never turns green.** The toolbar indicator shows the WebSocket connection to `/ws/boards/{id}/`. If it stays yellow after the page loads, work down this list:

1. **Backend not ready.** WebSocket connections are rejected until daphne has fully started:
   ```bash
   docker compose -f docker-compose.prod.yml logs backend | tail -20
   ```
   Wait for a line containing `daphne` before reloading the page.

2. **Valkey unavailable.** Django Channels needs Valkey for the channel layer. Without it, the backend accepts the WebSocket upgrade and then closes it immediately.

    Edits still save, but their live updates are dropped, and the backend logs a `board broadcast dropped` warning for each one. Once Valkey is back, an open board catches up when its socket reconnects, when its tab next regains focus, or when you choose **Refresh board** in the connection popover. API clients can replay missed board events from the [change feed](../api/events.md).
   ```bash
   docker compose -f docker-compose.prod.yml logs valkey
   docker compose -f docker-compose.prod.yml exec backend python manage.py shell -c "from django.core.cache import cache; cache.set('healthcheck', 'ok'); print(cache.get('healthcheck'))"
   ```

3. **`ALLOWED_HOSTS` missing your domain.** A handshake is refused with `403` if its `Origin` matches neither `CORS_ALLOWED_ORIGINS` / `CSRF_TRUSTED_ORIGINS` nor an exact host in `ALLOWED_HOSTS`. Confirm `ALLOWED_HOSTS=yourdomain.com` is set in `.env`. If `ALLOWED_HOSTS` uses `*` or a leading-dot entry, list your public origin in `CORS_ALLOWED_ORIGINS` instead.

4. **Nginx not proxying `/ws/`.** Confirm the nginx container started cleanly and that its config has the WebSocket location block:
   ```bash
   docker compose -f docker-compose.prod.yml logs nginx
   docker compose -f docker-compose.prod.yml exec nginx nginx -T | grep "location /ws"
   ```

5. **Upstream proxy stripping upgrade headers.** If Visiban sits behind another reverse proxy (a CDN or load balancer), confirm that proxy forwards the `Upgrade` and `Connection` headers and doesn't terminate WebSocket connections.

**You're signed out as soon as you open a board or group page** (since 1.3). The browser's session cookie isn't reaching the WebSocket handshake on `/ws/`, so the server refuses it with `4001` and the web app signs you out, as for any expired session.

The web app authenticates `/ws/` with the same session cookie as `/api/`, so:

- Serve `/ws/` from the same host as `/api/` (the host in `VITE_API_URL`, or the SPA's own origin behind a single proxy). The session cookie is scoped to the host that set it, so a `/ws/` on another host never receives it.
- With TLS, connect over `wss://`: the session cookie is `Secure` unless `FORCE_INSECURE_COOKIES` is set, so a browser doesn't send it on a plain `ws://` upgrade. The web app picks `wss://` itself when the page or `VITE_API_URL` is `https://`.
- Every proxy in front of the backend (the bundled nginx, a CDN, a load balancer, an ingress) must forward the `Cookie` header on the WebSocket upgrade request, not only on ordinary HTTP requests. The bundled nginx `location /ws/` block does.
- Don't rewrite the cookie's path: it must cover `/ws/` as well as `/api/`.

To confirm, open the browser's developer tools on a board page and check that the `/ws/boards/<id>/` request carries a `Cookie` header with the session cookie (`sessionid` by default).
