# Upgrade Visiban

<a id="upgrade-visiban-without-downtime"></a>

!!! note "Available from 1.0"
    Covers upgrades from Visiban 1.0 onward. Migrating from a pre-1.0 release? Follow the [1.0 release notes](upgrade/1.0.md) first.

Back up the database, check out the new release, point `APP_VERSION` at it, run `migrate`, and restart. That is the [standard path](#standard-upgrade-steps) for a single-server Docker Compose install. Expect a short interruption: Compose stops the old backend container before it starts the new one.

**Why it matters:** [additive-only migrations](../development/database-migrations.md#zero-downtime-migration-rules) keep the old code safe against the new schema, so you can migrate while the instance is live and keep the interruption to the restart. Release notes list the changes that need an operator action.

More:

- Running Helm with more than one backend replica? Use the [Zero-Downtime Upgrade Playbook](zero-downtime-upgrade.md).
- Need to undo an upgrade? See [Rollback guidance](#rollback-guidance).

## Version compatibility quick-reference

Follow the [standard upgrade steps](#standard-upgrade-steps) on every path, and read the page for each release you cross.

| Upgrading from | Upgrading to | Standard upgrade? | Read first |
|---|---|---|---|
| Any pre-1.0 beta or RC | 1.0.x | **No — maintenance window required** | [Upgrading to 1.0.0](upgrade/1.0.md) |
| 1.0.x | 1.0.x (patch) | Yes | Nothing extra |
| 1.0.x | 1.1.x (minor) | Yes | [Upgrading to 1.1.x](upgrade/1.1.md), for any migration-window exceptions |
| 1.1.x | 1.2.x (minor) | Yes | [Upgrading to 1.2.x](upgrade/1.2.md) |
| 1.2.0 | 1.2.1 (patch) | Yes, with a new request log format | [Upgrading to 1.2.1](upgrade/1.2.1.md): check accounts first; Compose also re-renders and recreates `nginx`; granting all-content access needs a superuser, and moving a board out of its group needs group admin |
| 1.2.x | 1.3.x (minor) | Yes, except Helm with the Bitnami PostgreSQL subchart | [Upgrading to 1.3.x](upgrade/1.3.md) |

Limits and exceptions:

- **1.0.0:** run the `groups/0003_placeholder` SQL fix first; `boards/0005` and `groups/0012` both require stopping backends before migration.
- **1.1.x to 1.2.x:** most changes are additive and need no operator action, but read the `!!!` callouts listed below.
- **1.2.x to 1.3.x:** a Helm release that runs the Bitnami PostgreSQL subchart (only a 1.0 or 1.1 chart could render it) needs values changes and a dump and restore with the backend stopped. Any values file with `postgresql.subchartEnabled: true` fails the 1.3 chart render. See [Upgrading to 1.3.x](upgrade/1.3.md#details).
- **1.2.0 to 1.2.1:** a data migration removes out-of-date email addresses. Read [Upgrading to 1.2.1](upgrade/1.2.1.md) before you upgrade.
- **Skipping minor versions** (for example 1.0 → 1.2 directly) is supported. `manage.py migrate` runs all intermediate migrations in sequence.

**Watch out:** for 1.1.x → 1.2.x, read these `!!!` callouts in [1.2 Helm, Compose and operator steps](upgrade/1.2-deployment.md) (the PAT scopes one is in [1.2 API and behavior changes](upgrade/1.2-behavior.md)):

- Compose `ALLOWED_HOSTS`/`DOMAIN`
- Compose `staticfiles` volume ownership (can stop the migrate step on backend images up to and including 1.2.0)
- Helm `NUM_PROXIES` is now 2 behind the chart's Ingress (can change `/admin/` access if only the ingress range was allowlisted)
- Helm `ALLOWED_HOSTS` no longer includes `localhost`
- Helm catch-all/loopback `allowedHosts` entries fail the render (**this one can stop `helm upgrade`**; opt out with `backend.settings.allowUnsafeHosts=true`)
- Helm values-schema validation
- PAT scopes and the MCP server
- Content-Security-Policy `connect-src` scoped to your own origin (**split-origin WebSocket or REST setups break** until you add the extra origin to `connect-src` in your own nginx config or frontend ConfigMap; do not repoint `DOMAIN` or `ingress.host`)

---

## Supported PostgreSQL versions

Visiban supports **PostgreSQL 15, 16, 17 and 18**. The Compose file and the Helm chart ship PostgreSQL 17. An external database (`externalDatabase` in Helm, your own `DATABASE_URL` in Compose) can run any supported major.

**Why this range:** Django 5.2 needs PostgreSQL 14 or newer, and PostgreSQL 14 reached upstream end of life in November 2026. The floor is the oldest major that still gets security fixes. CI applies every migration and runs a rotating slice of the backend tests on each major in the range, and a failure on any major blocks the merge.

**Watch out:** the shipped major changes only in a release whose notes say so. The new major refuses to start on a data directory from the old one, so that upgrade needs a dump and restore. See [When the local stack won't start](compose-operations.md#when-the-local-stack-wont-start).

## Standard upgrade steps

These steps apply to a single-server Docker Compose deployment.

!!! tip "Optional: freeze writes for the duration"
    You can run these steps with the instance live: the
    [zero-downtime migration rules](../development/database-migrations.md#zero-downtime-migration-rules) keep the old code working while you migrate, and only the restart in step 4 interrupts users. If you'd still rather nobody move a card while you
    migrate, turn on [maintenance mode](maintenance-mode.md) before step 1 and off again after
    step 6. It rejects non-admin writes with `503` while leaving reads, and your own admin
    access, working throughout.

### 1. Back up the database

Take a snapshot before every upgrade. If a migration fails partway through, you need it to recover.

```bash
docker compose -f docker-compose.prod.yml exec -T db \
  pg_dump -U visiban visiban > visiban-backup-$(date +%Y%m%d%H%M%S).sql
```

**Tip:** store the backup outside the container. A local file on the host is sufficient for most deployments; offsite storage is recommended for production.

**Yes, but:** `scripts/backup.sh` *(1.3+)* takes the same dump plus the media archive, and fails loudly on an empty or truncated dump. See [Back up and restore](backup-and-restore.md). On Kubernetes, trigger the backup CronJob by hand before upgrading: `kubectl create job --from=cronjob/<fullname>-backup pre-upgrade-backup` (`<fullname>` is defined under [Restoring from backup](#restoring-from-backup)).

<a id="2-point-app_version-at-the-new-release-and-pull-it"></a>

### 2. Check out the new release and pull its images

<a id="check-the-project-name"></a>

!!! warning "Coming from 1.0 or 1.1? Check the project name first"
    Since 1.2 the compose file names its project `visiban`. In 1.0 and 1.1 the name came from the directory of your clone. If that directory isn't called `visiban`, the new release starts with a **new, empty database volume** next to your old one.

    Before the checkout, run `docker compose ls -a` and find the row whose `CONFIG FILES` is this clone's `docker-compose.prod.yml`. If its `NAME` isn't `visiban`, add that name to `.env` and keep it there:

    ```bash
    COMPOSE_PROJECT_NAME=<NAME from docker compose ls>
    ```

The production stack takes its images from `APP_VERSION` in `.env`, but `docker-compose.prod.yml`, the nginx templates and the scripts come from your clone. Move both to the same release tag:

```bash
git fetch --tags origin
git checkout vX.Y.Z                     # the release you are upgrading to
# In .env: APP_VERSION=vX.Y.Z           (the same tag)
docker compose -f docker-compose.prod.yml pull
```

**Watch out:** check out the tag, not `main`. `main` can hold compose and nginx changes that the released images don't support yet. If `git checkout` refuses because you edited a tracked file (an nginx template or the compose file), run `git stash`, check out again, then `git stash pop`. If the pop reports a conflict, resolve the conflict markers in the named files before you continue. Your `.env`, `certbot/` directory and other untracked files stay where they are.

### 3. Run migrations

```bash
docker compose -f docker-compose.prod.yml run --rm backend python manage.py migrate
```

This starts a one-off container, applies all pending migrations, and exits. The running backend container is not restarted yet, so the old code is still serving traffic while migrations run.

**Why it's safe:** Visiban enforces additive-only migration rules (see [Zero-downtime migration rules](../development/database-migrations.md#zero-downtime-migration-rules)), so the old code is safe to run against the new schema during this window.

### 4. Restart the services

```bash
docker compose -f docker-compose.prod.yml up -d
```

This recreates every service whose image changed with `APP_VERSION` — `backend-init` (which
re-checks migrations), `backend`, `frontend-build` (which copies the new SPA into place) and, if
enabled, `scheduler`. **Watch out:** recreating only `backend` leaves the old frontend and
scheduler running against the new API. The database is not recreated. Users lose the API while the
backend is replaced.

### 5. Re-render the nginx config

nginx runs `nginx/active.conf.template`, a copy that only `./init-prod.sh` writes. Checking out a
new release and running `up -d` doesn't change it. When the page for a release you crossed says so
(1.2 and 1.3 both do), re-render it and recreate nginx:

```bash
./init-prod.sh
docker compose -f docker-compose.prod.yml up -d --force-recreate nginx
```

`init-prod.sh` keeps an existing certificate.

<a id="5-verify"></a>

### 6. Verify

```bash
docker compose -f docker-compose.prod.yml logs backend --tail 40
```

Look for the `daphne` startup line. **Watch out:** an `ImproperlyConfigured` or migration error here means the new container did not start cleanly. Check the logs for the specific error before proceeding.

Check migration status:

```bash
docker compose -f docker-compose.prod.yml run --rm backend python manage.py showmigrations
```

All migrations should show `[X]`. Any `[ ]` entry means a migration was not applied.

### Frontend caching and a blank page after a deploy

The bundled nginx sends `Cache-Control: no-cache` for `index.html`,
`theme-init.js`, `site.webmanifest`, the favicon and app-icon files, and everything under `/brand/`, and `Cache-Control: public, max-age=31536000, immutable`
for the content-hashed files under `/assets/`.

A request for an `/assets/*` file that does not
exist returns a real `404`, not the SPA's `index.html`. Deploys therefore stop leaving returning
visitors on a stale entry page. Helm picks this up on `helm upgrade`; Docker Compose installs must
first re-render the nginx config (see
[step 5](#5-re-render-the-nginx-config)).

If you put your own reverse proxy or CDN in front of Visiban:

- Do **not** cache `index.html` (or any non-`/assets/` path) beyond revalidation. Cache-busting
  depends on the browser fetching a fresh `index.html` that names the new hashed `/assets/*` files.
- Do **not** cache `/media/` (attachment downloads). Visiban sends `Cache-Control: private, no-store` on it.
- Pass the `Cache-Control` header through unchanged, and do not rewrite `404` responses for
  `/assets/*` into the SPA fallback.

**Fix a blank page after a deploy:** a console error such as "Failed to load module script ... MIME type of text/html" means a cached `index.html` is pointing at assets from the previous build. A hard reload fixes it for that visitor; the headers above prevent it for everyone else.

---

## A failed or interrupted index build

1.x migrations build indexes with `CREATE INDEX CONCURRENTLY`. If one is interrupted, PostgreSQL keeps a half-built index marked `INVALID`, and running `migrate` again fails on it.

With no `migrate` running (a build still in progress also shows as invalid), list invalid indexes:

```bash
docker compose -f docker-compose.prod.yml exec db psql -U visiban -d visiban \
  -c "SELECT indexrelid::regclass AS name FROM pg_index WHERE NOT indisvalid;"
```

Drop each one the failed migration was building, then run the upgrade again:

```bash
docker compose -f docker-compose.prod.yml exec db psql -U visiban -d visiban \
  -c "DROP INDEX CONCURRENTLY <name>;"
```

On Helm or an external database, run the same two statements with `psql` against your database.

---

## Rollback guidance

A previous 1.x release runs on the newer schema, so reversing migrations is optional. Read the caveat below before you go back from 1.3 to 1.2.

### Going back from 1.3 to 1.2.0

1.2.0 does not know about the tables and columns 1.3 added. Once 1.3 has written rows to them, some deletes on 1.2.0 fail with `IntegrityError`, for example:

- deleting a board that had a permanently deleted card
- deleting a user who dismissed a tip

**If you need those deletes,** restore the backup you took before the upgrade. It loses everything written since.

**If you use `MEDIA_STORAGE=s3`,** 1.2.0 has no `MEDIA_STORAGE` setting and reads attachments from disk only. Before you switch back, copy `attachments/` from the bucket into `MEDIA_ROOT`, with the same paths, owned by UID 1001. Otherwise files uploaded to the bucket return `404`.

### Reversible vs. irreversible migrations

Not all migrations can be safely reversed.

| Migration type | Reversible? | Notes |
|---|---|---|
| Add a table | Yes | `migrate <app> <prev>` drops the table |
| Add a nullable column | Yes | `migrate <app> <prev>` drops the column |
| Add an index | Yes | Index is dropped on reverse |
| Data transform / `RunPython` | Only if backward function is implemented | Check the migration for a `reverse_code` argument |
| Drop a column | No | Data is gone; must restore from backup |
| Drop a table | No | Data is gone; must restore from backup |
| `NOT NULL` constraint added to existing column | No | Reversing removes the constraint but not the data loss from failed inserts |

### Rolling back to a specific migration

Identify the target migration — the last known-good state — using `showmigrations`:

```bash
docker compose -f docker-compose.prod.yml run --rm backend \
  python manage.py showmigrations
```

Then migrate backwards to it:

```bash
docker compose -f docker-compose.prod.yml run --rm backend \
  python manage.py migrate <app_label> <migration_name>
```

For example, to roll back the `boards` app to migration `0042`:

```bash
docker compose -f docker-compose.prod.yml run --rm backend \
  python manage.py migrate boards 0042_some_migration_name
```

After rolling back the migrations, return to the previous release:

```bash
git checkout vX.Y.Z                     # the release you are going back to
# In .env: APP_VERSION=vX.Y.Z           (the same tag)
docker compose -f docker-compose.prod.yml pull
./init-prod.sh                          # re-renders the nginx config and starts the stack
docker compose -f docker-compose.prod.yml up -d --force-recreate nginx
```

**Why re-render:** `nginx/active.conf.template` still holds the newer release's config, and `git checkout` doesn't touch it. The older compose file can't fill in settings that the newer config added. Going back from 1.3 to 1.2 without `./init-prod.sh`, nginx keeps restarting with `unknown "analytics_upstream" variable`. The script keeps an existing certificate.

A plain `restart` isn't enough: it keeps the new image. If you run the scheduler or the webhook dispatcher with `--profile` instead of `COMPOSE_PROFILES`, start them again with the same flag. If `git checkout` refuses because you edited a tracked file, stash the edit as in [step 2](#2-check-out-the-new-release-and-pull-its-images).

!!! warning
    If the migration sequence includes any irreversible operation (a destructive `RunPython`, a column drop, or a `NOT NULL` constraint on existing data), Django will raise `django.db.migrations.exceptions.IrreversibleError` and abort. In that case the only recovery path is to restore the database from the backup taken before the upgrade.

### Restoring from backup

Restore onto the release the backup was taken on: roll the image tag back as part of the restore. A newer release would migrate the restored database again as soon as it starts.

The backup from [step 1](#1-back-up-the-database) is a plain SQL file, so it is restored with `psql`, not `pg_restore`. It contains no `DROP` statements, so restore into a freshly created, empty database.

This is a minimal procedure; for a set written by `scripts/backup.sh` (database and media), use `scripts/restore.sh` as described in [Back up and restore](backup-and-restore.md#restore).

!!! danger "This replaces the live database"
    Everything written since the backup is lost, including cards moved and comments added after the upgrade. Keep a copy of the backup file, and take a fresh `pg_dump` of the current state first if there is any chance you will want it.

**Docker Compose**

```bash
# 1. Stop everything that writes to the database (nginx and the db stay up)
docker compose -f docker-compose.prod.yml stop backend backend-analytics scheduler webhook-dispatcher

# 2. Drop and recreate the database (connect to the "postgres" maintenance database)
docker compose -f docker-compose.prod.yml exec db \
  dropdb -U visiban --force --if-exists visiban
docker compose -f docker-compose.prod.yml exec db \
  createdb -U visiban visiban

# 3. Load the backup
docker compose -f docker-compose.prod.yml exec -T db \
  psql -U visiban -d visiban -v ON_ERROR_STOP=1 < visiban-backup-<timestamp>.sql

# 4. Check out the release the backup was taken on, and in .env set APP_VERSION to the same tag
git checkout vX.Y.Z

# 5. Pull, then re-render the nginx config from that release's template (this also starts the stack)
docker compose -f docker-compose.prod.yml pull
./init-prod.sh
docker compose -f docker-compose.prod.yml up -d
```

`up -d` restarts the opt-in services only if `COMPOSE_PROFILES` in `.env` lists their profiles. If you start the scheduler or the webhook dispatcher with `--profile`, add `--profile scheduler` or `--profile webhooks` to the last command for each one you run.

Use `-T` on the `psql` step so Compose does not allocate a TTY, which would break the `<` redirect.

**Helm** (bundled PostgreSQL StatefulSet, `postgresql.enabled=true`)

`<fullname>` is the chart's name prefix: the release name if it contains `visiban` (release `visiban` gives `visiban-backend`), otherwise `<release>-visiban`. If you set `nameOverride` or `fullnameOverride`, take the names from `kubectl -n <namespace> get deploy`.

```bash
# 1. Stop everything that writes to the database
# If backendAutoscaling is on, remove the HPA (it would scale the backend back up)
kubectl -n <namespace> delete hpa <fullname>-backend --ignore-not-found
kubectl -n <namespace> scale deployment/<fullname>-backend --replicas=0
# Analytics (1.3+), unless you turned it off (NotFound otherwise is fine)
kubectl -n <namespace> scale deployment/<fullname>-analytics --replicas=0
# The webhook dispatcher, if enabled (NotFound otherwise is fine)
kubectl -n <namespace> scale deployment/<fullname>-webhook-dispatcher --replicas=0
# Suspend every CronJob of the release, then wait until no Job is still running
for cj in $(kubectl -n <namespace> get cronjob -l app.kubernetes.io/instance=<release> -o name); do
  kubectl -n <namespace> patch "$cj" -p '{"spec":{"suspend":true}}'
done
kubectl -n <namespace> get jobs -l app.kubernetes.io/instance=<release>

# 2. Drop, recreate and load. The StatefulSet is named <release>-postgresql
kubectl -n <namespace> exec <release>-postgresql-0 -- \
  dropdb -U visiban --force --if-exists visiban
kubectl -n <namespace> exec <release>-postgresql-0 -- createdb -U visiban visiban
kubectl -n <namespace> exec -i <release>-postgresql-0 -- \
  psql -U visiban -d visiban -v ON_ERROR_STOP=1 < visiban-backup-<timestamp>.sql

# 3. Roll the chart back to the revision that ran the backed-up version
helm -n <namespace> history <release>
helm -n <namespace> rollback <release> <revision>

# 4. Scale explicitly to the intended count (helm rollback may already have done so)
kubectl -n <namespace> scale deployment/<fullname>-backend --replicas=<backendReplicaCount>
# Analytics, if the revision you rolled back to has it (NotFound otherwise is fine)
kubectl -n <namespace> scale deployment/<fullname>-analytics --replicas=<analytics replica count>
# The dispatcher, if you run it
kubectl -n <namespace> scale deployment/<fullname>-webhook-dispatcher --replicas=1

# 5. Resume the CronJobs
for cj in $(kubectl -n <namespace> get cronjob -l app.kubernetes.io/instance=<release> -o name); do
  kubectl -n <namespace> patch "$cj" -p '{"spec":{"suspend":false}}'
done
```

The Deployment is named `<fullname>-backend`; `<fullname>` is the release name (plus `-visiban`, unless the release name already contains `visiban`), or `fullnameOverride`/`nameOverride` if you set either (run `kubectl get deploy` to confirm).

The PostgreSQL StatefulSet is always `<release>-postgresql`. The user and database name above are the chart defaults (`postgresql.auth.username` and `postgresql.auth.database`).

With an external database (`postgresql.enabled=false`), run the same `dropdb`, `createdb` and `psql` commands from a host that can reach it, using `psql -h <host> -U <user>` and the `externalDatabase` values.

In both cases the rolled-back pods (backend, and analytics on 1.3) run the `migrate` init container against the restored database, which finds nothing to apply.

---

## Release-specific upgrade notes

Each release has its own page. Read every page between your current release and the target.

| Upgrading to | Notes |
|---|---|
| 1.3.x | <a id="upgrading-to-13x"></a>[Upgrading to 1.3.x](upgrade/1.3.md) |
| 1.2.1 | <a id="upgrading-to-121"></a>[Upgrading to 1.2.1](upgrade/1.2.1.md) |
| 1.2.x | <a id="upgrading-to-12x"></a><a id="12-migrations"></a><a id="12-migrations-and-database-defaults"></a>[Upgrading to 1.2.x](upgrade/1.2.md) |
| 1.1.x | <a id="upgrading-to-11x"></a>[Upgrading to 1.1.x](upgrade/1.1.md) |
| 1.0.0 | <a id="upgrading-to-100"></a>[Upgrading to 1.0.0](upgrade/1.0.md) |

<a id="zero-downtime-migration-rules"></a><a id="why-these-rules-exist"></a><a id="rule-1-every-new-column-must-be-nullable-or-have-a-default"></a><a id="rule-1--every-new-column-must-be-nullable-or-have-a-default"></a><a id="rule-2-never-drop-a-column-in-the-same-migration-that-removes-the-orm-reference"></a><a id="rule-2--never-drop-a-column-in-the-same-migration-that-removes-the-orm-reference"></a><a id="rule-3-column-rename-add-copy-drop-across-three-releases"></a><a id="rule-3--column-rename--add--copy--drop-across-three-releases"></a><a id="rule-4-every-index-and-constraint-is-built-concurrently"></a><a id="rule-4--every-index-and-constraint-is-built-concurrently"></a>

**Zero-downtime migration rules** are contributor rules: see [Database migrations](../development/database-migrations.md#zero-downtime-migration-rules).

<a id="multi-replica-deployments"></a>

**Multi-replica deployments:** see [Zero-downtime upgrade](zero-downtime-upgrade.md#multi-replica-deployments).

---

## Checking migration status

At any time you can inspect which migrations have been applied:

```bash
docker compose -f docker-compose.prod.yml run --rm backend \
  python manage.py showmigrations
```

`[X]` means applied. `[ ]` means pending. A pending migration after a deployment indicates the migration step was skipped or failed silently — run `migrate` manually and check the output for errors before serving traffic.
