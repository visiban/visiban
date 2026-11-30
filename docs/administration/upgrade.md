# Upgrade Visiban without downtime

!!! note "Available from 1.0"
    Covers upgrades from Visiban 1.0 onward. Migrating from a pre-1.0 release? Follow the [1.0 release notes](#upgrading-to-100) below first.

Back up the database, point `APP_VERSION` at the new release, run `migrate`, and restart. That is the [standard path](#standard-upgrade-steps) for a self-hosted Visiban instance, with zero downtime.

**Why it matters:** the migration rules below keep the old code safe against the new schema, so you can migrate while the instance is live. Release-specific notes list the changes that need an operator action.

**Go deeper:** running Helm with more than one backend replica? Use the [Zero-Downtime Upgrade Playbook](zero-downtime-upgrade.md). Need to undo an upgrade? See [Rollback guidance](#rollback-guidance).

## Version compatibility quick-reference

| Upgrading from | Upgrading to | Standard upgrade? | Notes |
|---|---|---|---|
| Any pre-1.0 beta or RC | 1.0.x | **No — maintenance window required** | Run the `groups/0003_placeholder` SQL fix first; `boards/0005` and `groups/0012` both require stopping backends before migration. See [Upgrading to 1.0.0](#upgrading-to-100). |
| 1.0.x | 1.0.x (patch) | Yes — zero-downtime | Follow the [standard upgrade steps](#standard-upgrade-steps). |
| 1.0.x | 1.1.x (minor) | Yes — zero-downtime | Follow the [standard upgrade steps](#standard-upgrade-steps). Check the [release-specific notes](#release-specific-upgrade-notes) for any migration-window exceptions. |
| 1.1.x | 1.2.x (minor) | Yes — zero-downtime | Follow the [standard upgrade steps](#standard-upgrade-steps). See [Upgrading to 1.2.x](#upgrading-to-12x) — most changes are additive and need no operator action, but read the `!!!` callouts listed below the table. |

**Watch out:** for 1.1.x → 1.2.x, read these `!!!` callouts in [Upgrading to 1.2.x](#upgrading-to-12x):

- Compose `ALLOWED_HOSTS`/`DOMAIN`
- Helm `NUM_PROXIES` is now 2 behind the chart's Ingress (can change `/admin/` access if only the ingress range was allowlisted)
- Helm `ALLOWED_HOSTS` no longer includes `localhost`
- Helm catch-all/loopback `allowedHosts` entries fail the render (**this one can stop `helm upgrade`**; opt out with `backend.settings.allowUnsafeHosts=true`)
- Helm values-schema validation
- PAT scopes and the MCP server
- Content-Security-Policy `connect-src` scoped to your own origin (**split-origin WebSocket or REST setups break** until you add the extra origin to `connect-src` in your own nginx config or frontend ConfigMap; do not repoint `DOMAIN` or `ingress.host`)

**Yes, but:** skipping minor versions (e.g. 1.0 → 1.2 directly) is supported. Run all intermediate migrations in sequence; the standard upgrade command (`manage.py migrate`) handles this automatically. The sections below cover what makes each step safe and what to watch out for in more complex deployments.

---

## Supported PostgreSQL versions

Visiban supports **PostgreSQL 15, 16, 17 and 18**. The Compose file and the Helm chart ship PostgreSQL 17. An external database (`externalDatabase` in Helm, your own `DATABASE_URL` in Compose) can run any supported major.

**Why this range:** Django 5.2 needs PostgreSQL 14 or newer, and PostgreSQL 14 reached upstream end of life in November 2026. The floor is the oldest major that still gets security fixes. CI applies every migration and runs a rotating slice of the backend tests on each major in the range, and a failure on any major blocks the merge (#2463, #2481).

**Watch out:** the shipped major changes only in a release whose notes say so. The new major refuses to start on a data directory from the old one, so that upgrade needs a dump and restore. See [When the local stack won't start](../getting-started/installation.md#when-the-local-stack-wont-start).

## Standard upgrade steps

These steps apply to a single-server Docker Compose deployment.

!!! tip "Optional: freeze writes for the duration"
    These steps are safe to run with the instance live — that's the whole point of the
    zero-downtime migration rules below. If you'd still rather nobody move a card while you
    migrate, turn on [maintenance mode](maintenance-mode.md) before step 1 and off again after
    step 5. It rejects non-admin writes with `503` while leaving reads, and your own admin
    access, working throughout.

### 1. Back up the database

Take a snapshot before every upgrade. If a migration fails partway through, you need it to recover.

```bash
docker compose -f docker-compose.prod.yml exec -T db \
  pg_dump -U visiban visiban > visiban-backup-$(date +%Y%m%d%H%M%S).sql
```

**Tip:** store the backup outside the container. A local file on the host is sufficient for most deployments; offsite storage is recommended for production.

**Yes, but:** `scripts/backup.sh` *(1.3+)* takes the same dump plus the media archive, and fails loudly on an empty or truncated dump. See [Back up and restore](backup-and-restore.md). On Kubernetes, trigger the backup CronJob by hand before upgrading: `kubectl create job --from=cronjob/<release>-backup pre-upgrade-backup`.

### 2. Point `APP_VERSION` at the new release and pull it

The production stack runs the released images named by `APP_VERSION` in `.env` and builds nothing locally. Changing that line selects the new version. Without it, `pull` fetches the version you already run.

```bash
# In .env: APP_VERSION=vX.Y.Z   (the release you are upgrading to)
docker compose -f docker-compose.prod.yml pull
```

### 3. Run migrations

```bash
docker compose -f docker-compose.prod.yml run --rm backend python manage.py migrate
```

This starts a one-off container, applies all pending migrations, and exits. The running backend container is not restarted yet, so the old code is still serving traffic while migrations run.

**Why it's safe:** Visiban enforces additive-only migration rules (see [Zero-downtime migration rules](#zero-downtime-migration-rules) below), so the old code is safe to run against the new schema during this window.

### 4. Restart the services

```bash
docker compose -f docker-compose.prod.yml up -d
```

This recreates every service whose image changed with `APP_VERSION` — `backend-init` (which
re-checks migrations), `backend`, `frontend-build` (which copies the new SPA into place) and, if
enabled, `scheduler`. **Watch out:** recreating only `backend` leaves the old frontend and
scheduler running against the new API. Nginx and the database are unaffected.

### 5. Verify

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
for the content-hashed files under `/assets/`. A request for an `/assets/*` file that does not
exist returns a real `404`, not the SPA's `index.html`. Deploys therefore stop leaving returning
visitors on a stale entry page. Helm picks this up on `helm upgrade`; Docker Compose installs must
first re-render the nginx config (see
[Upgrading to 1.2.x](#upgrading-to-12x)).

If you put your own reverse proxy or CDN in front of Visiban:

- Do **not** cache `index.html` (or any non-`/assets/` path) beyond revalidation. Cache-busting
  depends on the browser fetching a fresh `index.html` that names the new hashed `/assets/*` files.
- Pass the `Cache-Control` header through unchanged, and do not rewrite `404` responses for
  `/assets/*` into the SPA fallback.

**Fix a blank page after a deploy:** a console error such as "Failed to load module script ... MIME type of text/html" means a cached `index.html` is pointing at assets from the previous build. A hard reload fixes it for that visitor; the headers above prevent it for everyone else.

---

## Zero-downtime migration rules

Visiban enforces strict migration authoring rules that make the upgrade sequence above safe. Use them to evaluate whether a third-party migration or a local customization is safe to run without downtime.

### Why these rules exist

Between step 3 and step 4 above, two versions of the application code run against the same database schema: the old code reading the migrated schema, and the new code starting up against it. For zero-downtime upgrades to work, the schema after migration must be fully compatible with both versions simultaneously.

Four patterns break this compatibility — or block the upgrade outright — and are therefore prohibited:

### Rule 1 — Every new column must be nullable or have a default

A `NOT NULL` column without a default added to an existing table blocks any `INSERT` from the old code that does not know about the new column. The old container cannot supply a value for a column it does not know about.

**Safe:** `null=True` or a `db_default=` value on the field (use `db_default=` alongside `default=`: on PostgreSQL a plain Python `default=` is dropped from the database after `AddField`, so old pods can still fail; see [Database migrations](../development/database-migrations.md)). The old code omits the column from its `INSERT`; PostgreSQL fills in `NULL` or the default.

**Unsafe:** `NOT NULL` with no `db_default=`, even if the field has a Python-level `default=` (PostgreSQL drops that after `AddField`). Every `INSERT` from the old code fails with a constraint violation.

If a column genuinely must be `NOT NULL` with no default, the migration must be split across releases:

1. Release N: add the column as nullable.
2. Backfill data in a separate, batched data migration (see [Backfilling a column with RunPython](../development/database-migrations.md#backfilling-a-column-with-runpython)).
3. Release N+1: add the `NOT NULL` constraint as a separate migration.

### Rule 2 — Never drop a column in the same migration that removes the ORM reference

When a field is removed from a Django model, the ORM stops referencing it. If the column is also dropped in the same migration, the old code will crash on startup trying to `SELECT` a column that no longer exists.

**Safe sequence:**

1. Release N: remove the field from the model. Do **not** drop the column in the migration — Django will generate `migrations.RemoveField()`, which does drop the column. Replace the `RemoveField` with a no-op (or a `SeparateDatabaseAndState` operation) so the column is retained in the database but ignored by the ORM.
2. Release N+1: drop the column for real.

### Rule 3 — Column rename = add + copy + drop across three releases

Renaming a column in a single migration causes the old code to fail on every query that references the old name.

**Safe sequence:**

1. Release N: add the new column (nullable), start populating it alongside the old one.
2. Release N+1: switch all reads and writes to the new column. Retain the old column.
3. Release N+2: drop the old column.

### Rule 4 — Every index and constraint is built concurrently

The first three rules keep the *schema* compatible across the upgrade window. This one keeps
`migrate` itself from being the outage.

A plain `CREATE INDEX` or `ALTER TABLE ... ADD CONSTRAINT` holds an `ACCESS EXCLUSIVE` lock on its table for the entire build. Every read and every write to that table blocks until it finishes. On `cards` that is the whole product, and on a large instance an index build is minutes, not milliseconds.

Since 1.2, every index Visiban adds is built with `CREATE INDEX CONCURRENTLY` and every check
constraint is added `NOT VALID` and validated separately. Neither takes a lock that blocks
readers or writers, so step 3 of the upgrade above can run while the old containers are still
serving traffic. A CI gate fails the build on any migration that regresses to the blocking
form — see [Database migrations](../development/database-migrations.md) for the pattern and
the authoring rules.

!!! note "Migrations added before 1.2"
    Fourteen migrations predate this rule and still build their indexes with a lock. If you are
    replaying them against an already-populated database — the restore-then-migrate case, for
    example loading a pre-1.1 dump into a 1.2 deployment — you can build those indexes by hand
    with `CONCURRENTLY` first and then `migrate --fake` past them. The full list and the exact
    procedure are in
    [Database migrations](../development/database-migrations.md#the-pre-1081-migrations-decision-and-reasoning).

---

## Multi-replica deployments

!!! tip "Rolling a Helm deployment with zero downtime"
    This section explains why running migrations separately from replica startup matters. For
    a full step-by-step rolling-upgrade procedure on Helm/Kubernetes — pre-upgrade checklist,
    watching each new pod's `migrate` init container, verifying a partial rollout, and rolling
    back mid-upgrade — see the [Zero-Downtime Upgrade Playbook](zero-downtime-upgrade.md).

!!! warning
    Running `migrate` inside the container startup command is unsafe when `backendReplicaCount > 1`.

`docker-compose.prod.yml` already keeps migrations out of the backend container: the
one-shot `backend-init` service runs `migrate` and `collectstatic`, and `backend` starts only
after it exits successfully. The backend container itself runs only the idempotent
`ensure_site_admin` bootstrap before `daphne`. The risk below applies if you replace that
layout with a startup command that migrates — for example on Docker Swarm, a second Compose
host, or a hand-written Kubernetes manifest — because then every replica races to apply the
same migrations on startup. **Watch out:** Django's migration executor is not safe to run
concurrently — two containers applying the same migration at the same time will conflict at the
database level and may leave the schema in an inconsistent state.

**Recommended approach for multi-replica deployments:**

Run migrations as a dedicated pre-deploy step before scaling up any application replicas.

=== "Docker Compose"

    ```bash
    # 1. Run migrations once, in a separate container, before any replicas start.
    docker compose -f docker-compose.prod.yml run --rm backend python manage.py migrate

    # 2. Start (or restart) application replicas.
    docker compose -f docker-compose.prod.yml up -d --scale backend=3 --no-deps backend
    ```

    The `--no-deps` flag prevents Compose from restarting `db` and `valkey`.

=== "Kubernetes"

    Define a Kubernetes `Job` (or an init container on the `Deployment`) that runs `python manage.py migrate`. Set the `Deployment` to depend on the `Job` completing successfully, or use a deployment pipeline step that runs the job before updating the `Deployment` image tag.

    A minimal job manifest:

    ```yaml
    apiVersion: batch/v1
    kind: Job
    metadata:
      name: visiban-migrate
    spec:
      template:
        spec:
          restartPolicy: Never
          containers:
            - name: migrate
              image: registry.example.com/visiban-backend:v1.1.0
              command: ["python", "manage.py", "migrate"]
              envFrom:
                - secretRef:
                    name: visiban-env
    ```

    Run this job to completion before applying the updated `Deployment`.

    !!! tip "The Helm chart already handles this"
        If you deploy with the bundled chart you do not need any of the above.
        Each backend pod runs `python manage.py migrate_with_lock` as an init
        container, which serializes concurrent replicas on a PostgreSQL advisory
        lock: exactly one replica applies migrations, the others wait for it and
        then start. The lock is session-scoped, so a pod killed mid-migration
        releases it instead of blocking the next deploy. See
        [Kubernetes (Helm)](../getting-started/kubernetes.md). The same command
        works for hand-rolled manifests — use it in place of bare `migrate`.

---

## Rollback guidance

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

After rolling back, restart the backend container with the previous image version.

!!! warning
    If the migration sequence includes any irreversible operation (a destructive `RunPython`, a column drop, or a `NOT NULL` constraint on existing data), Django will raise `django.db.migrations.exceptions.IrreversibleError` and abort. In that case the only recovery path is to restore the database from the backup taken before the upgrade.

### Restoring from backup

A database that a newer release has migrated cannot be run by the older release, so a restore always goes together with rolling the image tag back to the version the backup was taken on. The backup from [step 1](#1-back-up-the-database) is a plain SQL file, so it is restored with `psql`, not `pg_restore`. It contains no `DROP` statements, so restore into a freshly created, empty database. This is a minimal procedure; for a set written by `scripts/backup.sh` (database and media), use `scripts/restore.sh` as described in [Back up and restore](backup-and-restore.md#restore).

!!! danger "This replaces the live database"
    Everything written since the backup is lost, including cards moved and comments added after the upgrade. Keep a copy of the backup file, and take a fresh `pg_dump` of the current state first if there is any chance you will want it.

**Docker Compose**

```bash
# 1. Stop everything that writes to the database (nginx and the db stay up)
docker compose -f docker-compose.prod.yml stop backend scheduler

# 2. Drop and recreate the database (connect to the "postgres" maintenance database)
docker compose -f docker-compose.prod.yml exec db \
  dropdb -U visiban --force --if-exists visiban
docker compose -f docker-compose.prod.yml exec db \
  createdb -U visiban visiban

# 3. Load the backup
docker compose -f docker-compose.prod.yml exec -T db \
  psql -U visiban -d visiban -v ON_ERROR_STOP=1 < visiban-backup-<timestamp>.sql

# 4. In .env set APP_VERSION back to the version the backup was taken on, then
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

Use `-T` on the `psql` step so Compose does not allocate a TTY, which would break the `<` redirect.

**Helm** (bundled PostgreSQL StatefulSet, `postgresql.enabled=true`)

```bash
# 1. Stop the backend (and suspend any scheduledJobs CronJobs if you enabled them)
kubectl -n <namespace> scale deployment/<release>-visiban-backend --replicas=0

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
kubectl -n <namespace> scale deployment/<release>-visiban-backend --replicas=<backendReplicaCount>
```

The Deployment is named `<fullname>-backend`; `<fullname>` is the release name (plus `-visiban`, unless the release name already contains `visiban`), or `fullnameOverride`/`nameOverride` if you set either (run `kubectl get deploy` to confirm). The PostgreSQL StatefulSet is always `<release>-postgresql`. The user and database name above are the chart defaults (`postgresql.auth.username` and `postgresql.auth.database`). With an external database (`postgresql.enabled=false`), run the same `dropdb`, `createdb` and `psql` commands from a host that can reach it, using `psql -h <host> -U <user>` and the `externalDatabase` values. In both cases the rolled-back backend pods run the `migrate` init container against the restored database, which finds nothing to apply.

---

## Release-specific upgrade notes

Read the notes for every version between your current release and the target before you upgrade. Each callout is a change an operator may need to act on: a changed default, a renamed setting, or a new requirement.

### Upgrading to 1.3.x

!!! note "Helm: `helm uninstall` now keeps the media PVC"
    Since 1.3 the chart annotates the `<release>-media` PVC with `helm.sh/resource-policy: keep` (`backend.mediaPersistence.keepOnUninstall`, default `true`, #1464). Before, `helm uninstall` deleted the PVC and every uploaded attachment on it. The `helm upgrade` to 1.3 adds the annotation to your existing PVC; nothing else about it changes.

    - **After an uninstall the PVC stays, and keeps using storage.** A reinstall under the same release name and namespace adopts it again. To delete it for good: `kubectl -n <namespace> delete pvc <release>-media`.
    - **To keep the old behavior** (uninstall deletes the media), set `backend.mediaPersistence.keepOnUninstall: false` and run `helm upgrade`, which removes the annotation. Do this only if you have another copy of the attachments. See [What `helm uninstall` keeps](backup-and-restore.md#what-helm-uninstall-keeps).

!!! note "Helm: the backend memory limit default rose from 512Mi to 1Gi"
    Since 1.3 the chart's default `backend.resources.limits.memory` is `1Gi` (#2431). A 3-year, 12k-card board peaked at 676-720 MB of process memory on one Analytics drill-down, which a 512 MB limit cannot hold.

    - **Installs on the default.** The backend pod may now use up to 1 GiB. `requests` is unchanged (`100m` CPU, `256Mi` memory), so scheduling is unchanged; the pod may now use up to 1 GiB before it is OOM-killed. If the namespace has a ResourceQuota on `limits.memory` or a LimitRange max below `1Gi`, raise it or pin `backend.resources.limits.memory: 512Mi`.
    - **Keep the old limit.** Set `backend.resources.limits.memory: 512Mi` in your values file. Installs that set `backend.resources.limits.memory` are not affected. An install that sets only part of `backend.resources` (for example only `requests`) still gets `1Gi` for any memory limit it leaves out.
    - **Sizing.** See [Backend memory and CPU sizing](configuration.md#backend-memory-and-cpu-sizing).

!!! note "A mail host stored in the admin UI on the local machine is now refused"
    Since 1.3 a mail host entered in the admin UI that is, or resolves to, a loopback, link-local or cloud-metadata address is refused when it is saved and again when mail is sent (#1878). A host stored by an earlier release is checked at send time, so mail from it stops until you act.

    - **Relay on the same machine.** Set `SMTP_ALLOW_PRIVATE_HOSTS=true` (Helm: `backend.settings.smtpAllowPrivateHosts: true`).
    - **Alternative.** Set the host through environment configuration (`EMAIL_HOST` and the related variables), which is never checked.
    - Private LAN ranges stay allowed. See [`SMTP_ALLOW_PRIVATE_HOSTS`](configuration.md).

!!! note "The board CSV export is now streamed: check a custom reverse proxy"
    Since 1.3 the board CSV export is sent a chunk of cards at a time (#2585). The file is unchanged, and the JSON export is not streamed.

    - **Custom reverse proxy.** It must speak HTTP/1.1 to the backend, or a download cut off by a server restart can look complete. nginx older than 1.29.7 needs `proxy_http_version 1.1`; the bundled nginx needs no change.
    - **No `Content-Length`.** Scripts and monitors that read the header from this response no longer find it.
    - **A failure partway is not a `500`.** The `200` is already sent, so the download stays unfinished until it times out and fails. Treat an unfinished download as incomplete, and look for `CSV export of board <id> failed after the response started` in the server log. See [Export and import](../api/boards.md#export-import).

!!! note "Turn on the assignee override only after the rollout completes"
    Since 1.3 a board admin can [let a card's assignee move it past a Block limit](../features/board.md#letting-a-cards-assignee-move-it-anyway-since-13) (off by default). It is refused when the assignee assigned the card to themselves, which the server knows from who set the assignee. Only 1.3 records that.

    - **Rolling upgrade.** Wait until every instance runs 1.3 before turning the switch on. An instance still on the older release changes an assignee without updating who assigned it, so a card first assigned through 1.3 and then reassigned through the older instance keeps the earlier assigner, and a member who assigned it to themselves there would qualify.
    - **Rollback, then upgrade again.** The same happens to every card reassigned while the older release ran. Turn the switch off, and for each such card clear the assignee and set it again before turning it back on. Toggling the switch alone corrects nothing.
    - A card whose assigner was never recorded (assigned before 1.3, or imported) never qualifies until it is reassigned.

!!! note "A Valkey outage no longer fails the readiness probe: monitors on its `503` stop firing"
    Since 1.3, `/api/health/readiness/` depends on the database only. When Valkey is unreachable it answers `200` with `{"status": "degraded"}` instead of `503` with a `redis` key, so pods stay in the Service and ordinary REST requests keep working (#1465). See [If Valkey goes down](configuration.md#if-valkey-goes-down) for what still fails.

    - **Monitors and load balancers** that alert on, or route by, a readiness `503` for Valkey will no longer fire for a Valkey outage. Alert on the `status` field (`degraded`), on Valkey's own metrics, or on the `Readiness degraded: cache` log line instead.
    - **`helm test`** still fails on a Valkey problem: its readiness step requires `{"status": "ok"}`. `helm upgrade --wait` alone no longer does, because it waits on the readiness probe, so run `helm test` after an upgrade that changes Valkey settings (URL, password, `externalRedis`).
    - **New cache timeouts.** Every cache call now gives up after 0.5 seconds (`REDIS_CACHE_SOCKET_CONNECT_TIMEOUT`, `REDIS_CACHE_SOCKET_TIMEOUT`; Helm `backend.settings.cacheTimeouts`). Before, a Valkey that dropped packets instead of refusing connections made requests hang. Raise them only for a Valkey with unusually slow replies.

!!! note "Valkey now has a memory ceiling and an eviction policy"
    Since 1.3, Valkey runs with `maxmemory` and `maxmemory-policy volatile-lru` (#1130), so a busy instance evicts old cache entries instead of growing until it is OOM-killed.

    - **Helm.** Installs are now capped at `valkey.primary.maxmemory` (default `128mb`). If you raised `valkey.primary.resources.limits.memory`, raise `valkey.primary.maxmemory` with it. Set `maxmemory` to an empty string to remove the ceiling.
    - **Valkey restarts once.** The config checksum changes, so the upgrade restarts the Valkey pod one time and WebSocket clients reconnect.
    - **Production Compose.** `docker-compose.prod.yml` defaults to `VALKEY_MAXMEMORY=256mb`. See [Valkey memory limit and eviction](configuration.md#valkey-memory-limit-and-eviction).

!!! note "Attachment uploads have per-card quotas, their own rate limit, and a stricter content check"
    Since 1.3 a card holds at most 100 attachments and 1 GiB of them, and each user may upload at most 120 attachments an hour (#2007). An upload over a quota gets `400` `attachment_quota_exceeded`; one over the rate gets `429`. Nothing already stored is deleted, and a card already over a quota keeps its files. A binary upload must also carry the signature of the type it declares (a PDF sent as `image/png` is now refused), and plain-text and CSV uploads are checked for HTML markup over the whole file rather than the first 4 KB. To keep the 1.2 behavior for the quotas, set `ATTACHMENT_MAX_PER_CARD=0` and `ATTACHMENT_MAX_BYTES_PER_CARD=0`; to raise the rate, set `ATTACHMENT_THROTTLE_UPLOAD_RATE` (Helm: `backend.settings.attachmentMaxPerCard`, `attachmentMaxBytesPerCard`, `attachmentUploadRate`). See [Attachment limits](configuration.md#attachment-limits).

!!! note "Analytics requests have a concurrency and size limit"
    Since 1.3 each server process computes at most `ANALYTICS_MAX_CONCURRENT` (default 1) Analytics requests at once, and one request may hold at most `ANALYTICS_MAX_MOVEMENTS` (default 150000) card movement rows in memory (#2428). A request that finds no free slot gets `503` `analytics_busy` with `Retry-After: 10`, and the web app retries once. A request that needs more of a board's history than the size limit gets `422` `analytics_too_large`, and its Analytics page explains it. The rows are counted as they are read, so the refusal comes once the request has read up to the limit, not before it starts, and the request holds its slot until then; raise `ANALYTICS_MAX_MOVEMENTS` (Helm: `backend.settings.analyticsMaxMovements`) to analyze it. An admitted request that runs longer than `ANALYTICS_MAX_SECONDS` (default 45) is stopped with `503` `analytics_timeout` (no `Retry-After`) and frees its slot; this also applies to code that calls the analytics loads directly, outside a request. All three settings must be at least 1. See [Analytics limits](configuration.md#analytics-limits).

!!! note "Cards cap their comments and checklist items"
    Since 1.3 a card holds at most 1000 comments and 500 checklist items (#2376). A create past a cap gets `400` `comment_quota_exceeded` or `checklist_quota_exceeded`; nothing already stored is deleted. To keep the 1.2 behavior, set `COMMENT_MAX_PER_CARD=0` and `CHECKLIST_MAX_ITEMS_PER_CARD=0` (Helm: `backend.settings.commentMaxPerCard`, `checklistMaxItemsPerCard`). See [Comment and checklist limits](configuration.md#comment-and-checklist-limits).

!!! note "Card link writes have their own rate limit"
    Since 1.3 each user may make at most 300 card parent/child link writes an hour (linking, Add child, and unlinking from either end, together; #2383). One over the rate gets `429` with a `Retry-After` header. Reading a card's children is not counted. Raise it with `CARD_LINK_THROTTLE_WRITE_RATE` (Helm: `backend.settings.cardLinkWriteRate`). See [Card link write limit](configuration.md#card-link-write-limit).

!!! note "Board owners are protected, and non-admin updates answer `403` before `400`"
    Several behavior changes in 1.3 can affect scripts and clients (#1828, #1942, #2009, #1902, #2191, #2225):

    - **Board owner membership.** Removing the board owner's membership (`DELETE .../members/{user_id}/`) was `204` and now answers `400`; changing it to a role below admin was `200` and now answers `400`. Both carry `code: "board_owner_protected"`. The web app no longer offers either action for the owner. The owner leaves a board by deleting it. See the [Boards API](../api/boards.md#members).
    - **Group admin board role.** Adding a board member with a role below admin, or lowering a member's role below admin, for a user who is already an admin of the board through its group (or a parent group) was `201` or `200` and now answers `400` with `code: "group_admin_role_floor"`, with nothing written (#1942). A stored role that is left as it is, or raised to admin, is still accepted, and removing the direct membership returns the user to their group role. The Django admin membership form refuses the same change. See the [Boards API](../api/boards.md#members).
    - **Group ownership transfer.** `transfer_ownership` to a deactivated admin now answers `400` (`New owner must be an active user.`); it used to succeed and leave the group owned by an account that cannot sign in. See the [Groups API](../api/groups.md).
    - **403 before 400.** `PUT`/`PATCH` on a board, and `POST`, `PUT`, and `PATCH` on a column, label, swimlane, card custom-field definition, or swimlane custom-field definition, now check the caller's role before validating the body. A caller below board admin who sent an invalid body got `400` with field errors; they now get `403`. Admins still get `400`, and a caller with no access still gets `404`.
    - **Card create answers `403` before `400`.** `POST /api/v1/boards/{id}/cards/` now checks the caller's role before validating the body (#2191). A viewer or collaborator who sent an invalid body got `400` with field errors; they now get `403`. Members still get `400`, and a caller with no access still gets `404`. See the [Cards API](../api/cards.md).
    - **Card move answers `403` before `400`.** `POST /api/v1/boards/{id}/cards/{card_id}/move/` now checks the caller's role before checking that the body is a JSON object (#2225). A viewer or collaborator who sent a non-object body (a bare array, for example) got `400`; they now get `403`. Members still get `400`, and a caller with no access still gets `404`. See [Move](../api/cards.md#move). `POST /api/v1/groups/{id}/transfer-ownership/` (see [Transfer ownership](../api/groups.md#transfer-ownership)) follows the same order: a non-owner gets `403` and a caller with no access `404` instead of `400` for a non-object body; the owner still gets `400`.
    - **Readiness `errors` keys.** `GET /api/health/readiness/` still returns the `errors` object on `503`, but its keys are deprecated and removal is planned for 2.0 (tracked on #1902). Decide readiness from the HTTP status code. See [Health](../api/health.md).

!!! note "A card now turns overdue at midnight in `INSTANCE_TIMEZONE`"
    Since 1.3, card faces, lane counts and Show chips treat a card as overdue from midnight in `INSTANCE_TIMEZONE` (`UTC` by default) after its due date, not from midnight UTC at the start of the due day, so a card due today is not overdue yet (#2313). Cards in a done column lose the overdue cue, and due-soon notifications skip done columns. If you operate outside UTC, set the variable: see [Instance time zone](configuration.md#instance-time-zone).

!!! note "Custom field date and number values are canonicalized"
    Since 1.3, date custom-field values (card and swimlane) are stored as `YYYY-MM-DD` and digit-group underscores and non-ASCII digits in number values are rewritten (`1_000` becomes `1000`), on every write and, through the data migration `boards.0102_canonicalize_custom_field_values`, for values already stored (#2218). The value is the same day or number and still a string, but a script that compares a value it reads back with the spelling it once wrote (`20260105`, `2026-W02-1`) sees the canonical form instead. The migration changes data only and is safe during a rolling deploy. A value written through the API by a pod still on the previous release while the rollout is in progress is canonicalized the next time it is edited; until then the web app shows it without a threshold mark.

!!! note "Data backfills in 1.3 (`boards.0120` and `boards.0152`)"
    1.3 has three data migrations: `boards.0102` (see the note above), `boards.0120` and `boards.0152`. The two below can touch many rows, so time them on a copy of your database if your tables are large.

    **`boards.0120`: activity snapshots.** It rewrites every `card_activities` row that has a card but no board snapshot yet, filling in the board, the card's uid and the card's title (#1799). On an upgrade from 1.2 that is every existing activity row. It works in batches of 5000 rows and commits each batch on its own, and it only selects rows that still have no board, so if `migrate` is interrupted, run it again and it resumes where it stopped. Time grows with the size of your `card_activities` table; no timing was measured for it.

    **`boards.0152`: custom field "changed at" times (#2651).** Each custom field value on a card now records when it last changed. Migration `boards.0151` adds the column, and `boards.0152` fills it from the card's history, which only exists for changes made on a 1.3 pre-release build.

    - **Upgrading from 1.2.x, every existing value starts with `changed_at: null`.** A 1.2 release recorded no history that `0152` can read, so it finds nothing to fill. The API reports `null` (not a guessed time), and a value gets a time the next time it changes under 1.3. `0152` only fills values on installs that ran a pre-release 1.3 build, which wrote that history.
    - **Designed for a rolling upgrade.** `0152` works in batches of 5000 rows and commits each batch on its own. By design, a write from a pod still on the previous release waits for at most one batch. In a synthetic test, a concurrent writer ran during the backfill and no transaction failed; maximum latency was not captured, so this is not a measured non-blocking guarantee.
    - **How long it takes.** About 45 seconds for 2,000,000 values is an upper bound: it was measured on one local PostgreSQL 17 container with synthetic data (not production hardware) where every row matched history, a data shape no released install has. Time grows with the size of your `custom_field_values` table and the speed of your disk.
    - **If `migrate` is interrupted,** run it again. The backfill only touches values that are still empty, so it resumes where it stopped.

    During a rolling upgrade, a custom field value written by a pod still on the previous release stays `changed_at: null` until it is next edited under 1.3.

    **On Helm,** the `migrate` init container runs under `migrate_with_lock`. Other new pods wait for its lock for up to `backend.migrate.lockTimeout` seconds (900 by default), and their init containers fail if they wait longer. A long backfill on a big table can exceed that, so raise `lockTimeout` if you expect it to.

    For how the migrations are written, see [Backfilling a column with RunPython](../development/database-migrations.md#backfilling-a-column-with-runpython).

!!! note "Custom WebSocket clients: a failed access re-check now closes with `4503`"
    When the server cannot complete its access re-check on an open board or group WebSocket (a database or cache outage, for example), it now closes with the retryable code `4503` (4000 plus HTTP 503, like `4001` and `4003`). In 1.2 this case surfaced as `1011`, and the 1.2.0 notes told API clients to reconnect on `1011`. A custom client that lists the retryable codes must treat `4503` like `1011` (`1011` still arrives after an unexpected server error). The web app and the documented example already reconnect on `4503` and `1011`. See the [WebSocket API](../api/websockets.md).

!!! note "The Compose scheduler now prunes the board change feed by default"
    If you run the opt-in Compose `scheduler` service, `prune_board_events` now runs daily at `03:00` UTC by default (`SCHEDULE_PRUNE_BOARD_EVENTS`, was `off`) (#2074). It deletes [change-feed](../api/events.md) events older than `BOARD_EVENT_RETENTION_DAYS` (default 30), so a webhook or feed consumer that falls more than that far behind misses events. The first run after you upgrade deletes everything already past the window. To keep events forever as before, set `SCHEDULE_PRUNE_BOARD_EVENTS=off` in `.env` and run `docker compose -f docker-compose.prod.yml up -d scheduler`. Helm and host-cron installs are unchanged. See [Scheduled Jobs](scheduled-jobs.md).

!!! note "Changing email settings requires a superuser"
    `PATCH /api/v1/admin/email-settings/` now returns `403` for a site admin who is not a superuser. They can still read the settings and send a test email. If none of your admins is a superuser, run `python manage.py createsuperuser` (see [Site admins](site-admins.md)).

!!! warning "Only a superuser can grant all-content access"
    `can_access_all_content` reads and writes every board and group, and until 1.3 any site admin could set it, including on their own account. Since 1.3 only a superuser can grant it (#1830). **Grant all-content** is hidden from other site admins, and `PATCH /api/v1/admin/users/{id}/` with `can_access_all_content: true` returns `400` for them. Setting `true` on an account that already has the flag still succeeds and changes nothing, except on a superuser account, where a site admin who isn't a superuser still gets `400`, as in 1.2. Scripts that grant the flag need a superuser's token. Revoking is unchanged: any site admin can still revoke the flag from an account that is not a superuser.

    Every grant and revoke of `can_access_all_content` and `is_site_admin` is now recorded in the [admin action log](../api/admin.md#action-log), with the actor. Changes made by a management command have `source` `cli` and no actor. Deactivations and invite links are still not recorded. There's no migration, and nothing is backfilled.

    **The Django admin treats all-content accounts like other privileged accounts.** For staff who aren't superusers, another account with all-content access now has the same limits as a staff, superuser or site-admin account: its identity fields and **Active** are read-only, and its **Password** form and deletion are left to superusers. See [Django Admin](django-admin.md).

    **Accounts that hold the flag keep it.** Earlier grants, including any a site admin gave themselves, left no record. To review them, look for the **All content** tag in **Site admin → Users**, and use **Revoke all-content** on any account that shouldn't have it.

    **If none of your admins is a superuser**, the admin panel can no longer grant the flag on your instance. The first-boot `ensure_site_admin` account is a superuser, but one made with **Make admin** or `set_site_admin` isn't. To restore the grant, run one of these wherever you run `manage.py`:

    - `python manage.py createsuperuser` creates a superuser, who can then grant the flag from the admin panel.
    - `python manage.py set_site_admin <username>` sets both `is_site_admin` and `can_access_all_content` on that account.

    `ensure_site_admin` doesn't restore it: it does nothing once any site admin exists. See [Site Admins](site-admins.md#granting-and-revoking-content-access-separately).

!!! note "Colors must be hex"
    Since 1.3 the API refuses a `color` on a column, swimlane, board label, or group label that is not `#RRGGBB` or `#RGB` (#2093). `#RGB` is stored expanded (`#abc` becomes `#aabbcc`), so a client that sends `#RGB` and compares the response for equality sees the expanded value. Before 1.3 any text up to 7 characters, such as `red`, was stored. No migration runs and nothing is rewritten: rows that already hold a non-hex color keep loading, and re-saving one with its color unchanged (a rename, for example) still succeeds. Only a request that sets a different non-hex color now returns `400`. The Django admin forms for columns, swimlanes, and labels apply the same rule (#2100). If an integration writes color names, switch it to hex. A JSON board import does not fail: a non-hex color is replaced by the default and counted in `import_summary.skipped.colors`. See [Color values](../api/boards.md#color-values).

!!! note "Referrer-Policy is now `same-origin`"
    The bundled nginx templates, the Helm chart's frontend nginx, the frontend image's default nginx config and Django now all send `Referrer-Policy: same-origin` (#1531). Django previously sent `strict-origin-when-cross-origin`. Share and invite tokens travel in URLs, so no `Referer` header may reach another origin. As a result, outbound links from Visiban pages no longer send a `Referer` to other sites. Requests within your own origin still carry the full `Referer`, which Django's CSRF check relies on over HTTPS. nginx only adds `same-origin` when the response has no `Referrer-Policy` of its own, so a stricter view-level policy (the password-reset link redirect's `no-referrer`) is preserved. The one exception is attachment downloads on the bundled Compose nginx: the view hands the file to nginx with `X-Accel-Redirect`, and nginx drops Django's headers there, so those responses carry no `Referrer-Policy`, as before. Only JPEG, PNG, GIF and WebP render inline; every other type is a forced download.

    **Split-origin SPA caveat.** If the SPA is served from a different origin than the API (`VITE_API_URL` points at another origin) using the frontend image's nginx config, the policy makes the hidden form POST behind "Connect account" (`startProviderConnect`) carry `Origin: null`, and Django's CSRF check rejects it with 403. Release images are same-origin and are not affected. Until #2045 lands, serve the SPA on that host with a looser policy such as `strict-origin-when-cross-origin`.

!!! warning "Helm: the Bitnami PostgreSQL subchart is removed"
    Chart 0.8.0 removes the opt-in `bitnami/postgresql` subchart and its `postgresql.subchartEnabled` switch (#1911). The bundled PostgreSQL is the chart's own StatefulSet on the official `postgres:17` image, as it has been by default since before 1.0. `postgresql.subchartEnabled=true` now **fails** `helm install`, `helm upgrade` and `helm template` with an explanation, before anything is applied.

    **Why it was removed, not fixed.** The mode did not work: with the chart's default values, every render with `postgresql.subchartEnabled=true` failed inside the subchart, because `postgresql.image` is the StatefulSet's image *string* and the subchart needs an image *map* under the same key. Fixing that would mean renaming a key every default install reads. The subchart's default images are also Bitnami's, which are no longer published as versioned Docker Hub tags (the same reason chart 0.5.0 dropped the Bitnami Valkey subchart). The PostgreSQL password check and CI only ever covered the StatefulSet.

    **Who is affected.** Only values files that set `postgresql.subchartEnabled: true`. An explicit `postgresql.subchartEnabled: false` still renders, and nothing changes for the default StatefulSet or an external database (`postgresql.enabled=false`). Other Bitnami-only keys left under `postgresql:` (for example `postgresql.auth.postgresPassword` or `postgresql.primary.resources`) are accepted and not read, as before.

    **Why `true` fails instead of being ignored.** Ignoring it would not move anyone's data. The chart's StatefulSet has the subchart's name, `<release>-postgresql`, but a different pod selector, and Kubernetes refuses to change a StatefulSet selector in place. `helm upgrade` would stop on that error only after re-pointing the `<release>-postgresql` Service at pods that do not exist, cutting the running backend off from its database. Failing the render stops the upgrade before anything is applied.

    **If a release really runs the subchart.** Charts 1.0 and 1.1 (and earlier) rendered it when the values file replaced `postgresql.image` with a Bitnami image map or set it to `null`. Its data is in the subchart's layout on the claim `data-<release>-postgresql-0`. Move it with a dump and restore, with the backend stopped, and delete nothing until both the dump and your new values are verified. The user and database names below are the chart defaults (`postgresql.auth.username` and `postgresql.auth.database`).

    1. **Set the names once, and stop the writers.** Scale the backend to zero (1.0 and 1.1 charts render no CronJobs):

        ```bash
        NS=<namespace>
        RELEASE=<release>
        BACKEND=<backend-deployment>   # visiban-backend for a release named visiban (kubectl -n "$NS" get deploy)
        kubectl -n "$NS" scale deployment/"$BACKEND" --replicas=0
        ```

    2. **Dump the database.** The subchart's pod reads its password from a file, so pass it to `pg_dump` explicitly. `--no-owner --no-privileges` leaves out the `OWNER TO visiban` and `GRANT` statements, so the dump also restores as a different database user:

        ```bash
        kubectl -n "$NS" exec "$RELEASE-postgresql-0" -c postgresql -- sh -c \
          'PGPASSWORD="$(cat "${POSTGRES_PASSWORD_FILE:-/opt/bitnami/postgresql/secrets/password}" 2>/dev/null || printf %s "$POSTGRES_PASSWORD")" pg_dump --no-owner --no-privileges -U visiban -d visiban' \
          > visiban-backup.sql
        ```

    3. **Verify the dump.** A failed `pg_dump` (for example "no password supplied") leaves an empty or truncated file, and step 6 deletes the only other copy:

        ```bash
        if [ -s visiban-backup.sql ] && grep -q 'PostgreSQL database dump complete' visiban-backup.sql; then
          echo "dump OK"
        else
          echo "DUMP INCOMPLETE: stop here and fix the dump"
        fi
        ```

        Continue only on `dump OK`. Keep a copy of the file somewhere other than this machine.

    4. **Bring your values file up to this chart.** The release is on a chart from 1.1 or earlier, so this upgrade skips at least 1.2. First apply the [notes for every release](#release-specific-upgrade-notes) in between to the file (for [1.2](#upgrading-to-12x): `redis:` renamed to `valkey:`, schema-validated values, and the others), then:

        - Remove `postgresql.subchartEnabled: true` (or set it to `false`).
        - Remove `postgresql.image` entirely, whether it is a Bitnami map or `null`. The chart then uses `postgres:17`; to pin another image, set one string such as `postgres:17.6`. An empty or `null` value fails the render.
        - Set `postgresql.auth.password` (or `postgresql.auth.existingSecret`); the placeholder fails the render. Other Bitnami-only `postgresql.*` keys are ignored.

    5. **Verify the values before deleting anything.** Render the chart with the exact values you will upgrade with:

        ```bash
        helm template "$RELEASE" helm/visiban --namespace "$NS" -f my-values.yaml > /dev/null && echo "values OK"
        ```

        Continue only on `values OK`. For an external database, add the same `--set postgresql.enabled=false` and `externalDatabase.*` flags you will upgrade with, or put them in the file.

    6. **Move the data.** Both paths restore with `psql -1 -v ON_ERROR_STOP=1`. `-1` runs the whole file as one transaction, so a failure rolls everything back and leaves the database empty; `ON_ERROR_STOP` alone would not, because each statement of a plain dump commits on its own. The backend starts only if `psql` exits 0. If it does not, the backend stays at zero: fix the cause and run the restore again.

        - **External database:** restore into an empty database, then upgrade. Helm removes the subchart's StatefulSet; its claim stays until you delete it.

            ```bash
            psql -h <host> -U <user> -d <empty-database> -1 -v ON_ERROR_STOP=1 < visiban-backup.sql \
              && helm upgrade "$RELEASE" helm/visiban --namespace "$NS" -f my-values.yaml
            ```

        - **Bundled StatefulSet:** delete the subchart's StatefulSet and its claim, which the chart's StatefulSet reuses by name, then upgrade with the backend still at zero replicas, so it cannot migrate or seed the new database before the restore:

            ```bash
            kubectl -n "$NS" delete statefulset "$RELEASE-postgresql"
            kubectl -n "$NS" delete pvc "data-$RELEASE-postgresql-0"
            helm upgrade "$RELEASE" helm/visiban --namespace "$NS" -f my-values.yaml --set backendReplicaCount=0
            kubectl -n "$NS" rollout status statefulset/"$RELEASE-postgresql" --timeout=180s
            ```

            Then restore into a freshly created database and start the backend, whose `migrate` init container brings the restored data up to this release's schema. To retry after a failed restore, run this block again; it recreates the database first:

            ```bash
            kubectl -n "$NS" exec "$RELEASE-postgresql-0" -- dropdb -U visiban --force --if-exists visiban
            kubectl -n "$NS" exec "$RELEASE-postgresql-0" -- createdb -U visiban visiban
            kubectl -n "$NS" exec -i "$RELEASE-postgresql-0" -- \
              psql -U visiban -d visiban -1 -v ON_ERROR_STOP=1 < visiban-backup.sql \
              && helm upgrade "$RELEASE" helm/visiban --namespace "$NS" -f my-values.yaml
            ```

!!! note "`purge_card_history` also erases activity history and redacts the change feed"
    Since 1.3, a `purge_card_history` run also redacts the purged cards' content in the board change feed: in `card.created`, `card.updated`, `card.unarchived` and `card.moved` events the content values become `null`, every key stays, and the event's new `redacted_at` field is set (#1816). Migration `boards/0093` adds that column to `board_events`. It is nullable with no default or index, so on PostgreSQL it changes the catalog only and does not rewrite or scan the table. To redact the feed for cards you purged with 1.2, run the same `purge_card_history` command again: their events are matched even though their movement records are gone. See [Card History Retention](card-history-retention.md#what-the-purge-redacts-in-the-change-feed).

    **Check scripts that pass `--include-live-cards`.** Since 1.3 the command also erases the card's activity trail (field changes, checklist and block events, and the record that a comment was posted), and with this flag a live card's [timeline](../api/cards.md#timeline) loses those entries. In 1.2 it never touched activity records (#1799). Comments themselves are not purged. See [Purging retained history](card-history-retention.md#purging-retained-history).

!!! note "Board and group health status (#1133)"
    Migrations `boards/0096` and `groups/0024` each add one column, `health_status`, to `boards` and `groups`. Both are nullable with no default and no index, so on PostgreSQL they change the catalog only and do not rewrite or scan either table. Existing boards and groups start with no status (`null`), which shows nothing. The API adds `health_status`, `effective_health_status` and `health_status_source` to every board and group payload; nothing was removed or retyped. See [Health Status](../features/health-status.md).

!!! note "Board presets (#1146)"
    Migration `boards/0097` adds one column, `default_preset`, to `boards`. It is nullable with no default and no index, so on PostgreSQL it changes the catalog only and does not rewrite or scan the table. Every existing board starts with no default preset (`null`) and renders exactly as before. The API adds `default_preset` to every board payload; nothing was removed or retyped. In the browser, the grid overlay choice stored under `board:{id}:grid-overlay` and the personal density override keep their keys and values. They are not shown as a preset, even when their values match one: a preset shows as in use only once a member chooses it (recorded in the browser under `board:{id}:preset`) or an admin sets a board default. See [Board presets](../features/board.md#board-presets).

!!! note "Change feed: `prune_board_events` now records what it pruned"
    Since 1.3, each `prune_board_events` run records, per board and event type, the highest change-feed event id it deleted, and `GET /api/v1/boards/{id}/events/` returns `410 cursor_expired` when an event after the consumer's cursor that the consumer could have read was pruned (#2058, #2079). A consumer idle on a quiet board for longer than the retention window no longer has to re-sync when the next event arrives, and a consumer whose missed events were all pruned now gets `410` instead of an empty page. The `410` body also gains `next_cursor`, the cursor to resume from after re-syncing. Webhooks (new in 1.3) read the same record: one is turned off as *fell too far behind* (`cursor_expired`) when an event after its position, of a type it would have been sent, was pruned. A record with no type detail counts for every consumer and webhook. Migrations `boards/0095` and `boards/0098` create the small `board_event_prune_marks` and `board_event_prune_type_marks` tables, and `boards/0098` adds one column with a constant default to the first of them; `board_events` and `boards` are not touched. Nothing is backfilled: until a board's events are next pruned after the upgrade, its feed keeps the 1.2 behavior. No action is needed, except that the pruner must run the new version: if you schedule `prune_board_events` from host cron or a separately pinned image, upgrade that too, because an older pruner deletes events without recording them, and neither the feed nor a webhook can then report the loss.

!!! note "Deprecated: Board.allowed_priorities and Group.allowed_priorities"
    Both fields were never enforced: card create and update accept any priority, and no client filters by them (#1429). They are still accepted and returned unchanged through 1.x, and the OpenAPI schema marks them `deprecated`. They will be removed only at a major version, so do not rely on them to restrict priorities.

!!! note "A Django admin card edit now increments the card's version"
    Saving a card in the Django admin (`/admin/boards/card/`) now increments its `version` by one, as an edit or move through the API does, including a save that only archives or restores the card; adding a card there still starts it at `1` (#2040). Before 1.3 an admin save left `version` unchanged, so clients could not tell an admin edit from a concurrent API save of the same card. For an integration written against 1.2, the only request that can newly fail is a [move](../api/cards.md#move) that sends `version`: it now gets `409 version_conflict` with the new `current_version` when an admin saved the card in between. (The MCP `move_card` and `update_card` tools take `version` only since 1.3, #1974, and count admin saves from the start.) Handle it as any other conflict: re-read the card and retry. Requests that send no `version` are unaffected.

!!! note "Optional, once: repair cards that share a position (`repair_card_positions`)"
    Before 1.3, creating a card after a reorder in the same cell, or restoring an archived card, could put it on the same position as another card in that column and swimlane (#2562, #2563). 1.3 stops new collisions but does not change existing ones, and the upgrade migrations do not rewrite card rows. A board that hit the defect keeps two cards on one position until a later move separates them. Their order on the board is then undefined between the two.

    **You do not have to run anything for the upgrade to work.** To repair existing collisions, run this once after every instance runs 1.3, wherever you run `manage.py`:

    ```bash
    python manage.py repair_card_positions --dry-run   # lists the cells it would repair, writes nothing
    python manage.py repair_card_positions             # repairs them; --board <id> limits it to one board
    ```

    - **What changes.** Only cells (a column and swimlane pair) where two live cards share a position. In those, cards keep their order (by position, then by creation order for the cards that shared one), and each card moves only as far as it must: `0, 1, 1, 2, 5` becomes `0, 1, 2, 3, 5`. Archived cards and every other cell are untouched. The output ends with the number of cells repaired and cards renumbered.
    - **Safe on a live instance.** Each cell is repaired in its own short transaction under the same locks a card move takes, so it waits for, and is never overwritten by, a concurrent move. A cell that stays busy is reported as skipped; run the command again to retry it. Running it again after a clean run repairs nothing.
    - **No live update.** It sends no board events, because what users see does not change. An open board picks up the new positions on its next load.

!!! note "Helm: `postgresql.auth.existingSecret` now supplies the backend's database password"
    Since 1.3 the chart reads the backend's database password from that Secret's `password` key (as `DATABASE_URL_PASSWORD`) and renders `database-url` without a password (#1910). Before, the backend connected with `postgresql.auth.password`. Installs that do not set `postgresql.auth.existingSecret` render as before.

    - **Before upgrading**, make sure the Secret's `password` matches the live database password. PostgreSQL applies its password only when it first initializes its data directory, so a Secret that has drifted will stop the backend from connecting. Align them with `ALTER ROLE`, or update the Secret.
    - `postgresql.auth.password` is now unused and is not checked against the placeholder.
    - If you also set `secret.existingSecret`, its `database-url` is used as is and must carry the password. See [Using a pre-existing Secret](../getting-started/kubernetes.md#using-a-pre-existing-secret).

!!! note "API clients: summary velocity, cycle time and Analytics dwell numbers are counted differently"
    Since 1.3 these fields keep their names but count differently (#448), so expect a step in any chart or alert built on them.

    - **[Summary](../api/boards.md#get-apiv1boardsidsummary) `velocity_7d`, `velocity_30d`, `done_30d`** count cards by first completion, archived since or not, instead of counting moves into done columns. A card that bounces between done columns counts once.
    - **Summary `avg_cycle_days`** is the mean cycle time of cards first completed in the last 30 days, starting at a card's first move out of its creation column. Before, it started at creation (lead time).
    - **[Analytics](../api/boards.md#get-apiv1boardsidanalytics) `throughput_avg_days_per_column` and `age_avg_days_per_column`** are computed per visit to a column. A swimlane-only move no longer splits a visit or resets a card's age.
    - **Analytics `swimlanes[].deal_velocity_days`** leaves out cards whose only movement is their creation (#2297). Before, each counted as 0.0 days.
    - **Analytics `swimlanes[].is_outlier`, `age_is_outlier` and `throughput_is_outlier`** compare the unrounded mean with the threshold (#2297), so a cell served as `7.0` (6.96 days) is no longer an outlier against a 7-day threshold.

!!! note "The site admin invite-link list returns only the 50 most recent past links"
    Since 1.3, [`GET /api/v1/admin/invite-links/`](../api/admin.md#get-apiv1admininvite-links) returns every pending link plus the 50 most recent revoked, used or expired ones (#1966). Before, it returned every link. Older links stay in the database, so a script or audit that needs the full history can no longer read it here. The board invite list already had this limit. Both now send `X-Total-Count` and `X-Truncated` (#1885).

!!! note "Cache-only sessions: a cache outage now answers `503 session_unavailable`, not `401`"
    This applies only with `SESSION_ENGINE=django.contrib.sessions.backends.cache`. Since 1.3, a request that uses the session cookie during a cache outage gets `503` with `code: "session_unavailable"` and `Retry-After: 10`, and the cookie is kept (#2143). Clients and monitors that treat `401` as the sign of an outage, or sign in again on it, should retry on this `503` instead. See [Session unavailable](../api/index.md#session-unavailable-503).

!!! note "Groups nested deeper than 6 levels: some are no longer listed"
    Trees this deep can exist only if they predate the creation depth cap. Since 1.3 a group 6 levels below a user's membership is no longer listed for that user, and fetching it answers `404`, which matches the access that membership grants (#2080). To restore it, give the user a membership on a group closer to it. Separately, moving or importing a board into a visible grandparent group you do not administer now answers `403` instead of `404`.

!!! note "Deleting a group or transferring it needs an admin membership on the group"
    Since 1.3 the owner of a group must also hold an admin membership on that group itself to delete it or transfer its ownership (#2114). A normally created group already satisfies this. If an owner's membership row is missing or is not admin, a superuser repairs it by transferring ownership in the Django admin; that offers only the group's other active members, so add one first if there is none.

!!! note "Enterprise edition: a broken install now fails at startup (#1753)"
    Since 1.3, an enterprise package whose own dependency is missing, that imports a missing `enterprise.*` submodule of its own, or that raises `ImportError: cannot import name ...` stops the process at startup with that error. 1.2 hid the error and started without the enterprise settings, routes or WebSocket routes, so an install that appears to work on 1.2 can fail to start on 1.3. Fix the reported import before you upgrade. An OSS-only install starts as before. See [A broken enterprise install fails startup](../architecture/open-core-boundary.md#a-broken-enterprise-install-fails-startup-1753).

### Upgrading to 1.2.x

**The big picture:** most 1.2 changes are additive and need no action. These need a decision or a command, so read their callouts first:

- **Helm:** `NUM_PROXIES`, `ALLOWED_HOSTS`, `allowedHosts` render failures, values-schema validation, the PostgreSQL password, `redis:` to `valkey:`, hardened pods.
- **Compose:** `DOMAIN` in `ALLOWED_HOSTS`, `APP_VERSION`, re-rendering the nginx config.
- **API clients:** status codes, `409` on WIP limits, `old_password`, `reorder/`, PAT scopes, MCP (including in-band truncation flags on `list_cards` and `board://`), token callers refused for username and pending-email changes, `avatar_url` validation.
- **Browsers and proxies:** the Content-Security-Policy `connect-src` is now scoped to your own origin (split-origin WebSocket setups).
- **Data cleanup:** `clear_viewer_assignees`, `find_cross_board_cards`, `backfill_card_movement_snapshots`.

!!! note "Four environment variables from the 1.2 pre-releases were renamed (old names still work)"
    If you ran a 1.2 alpha or beta, rename these when convenient. The old names are **still read** as deprecated aliases, but each logs a startup warning. If both are set, the new one wins.

    | Pre-release name (deprecated) | Use instead |
    |---|---|
    | `VISIBAN_IMPORT_MAX_SIZE` | `IMPORT_MAX_SIZE_BYTES` |
    | `DEMO_USER_THROTTLE_RATE` | `DEMO_THROTTLE_USER_RATE` |
    | `VISIBAN_MIGRATE_CONNECT_TIMEOUT` | `MIGRATE_CONNECT_TIMEOUT_SECONDS` |
    | `VISIBAN_MIGRATE_LOCK_TIMEOUT` | `MIGRATE_LOCK_TIMEOUT_SECONDS` |

    The Helm chart already sets the new names. Its values keys (`backend.settings.importMaxSizeBytes`, `demo.throttle.userRate`, `backend.migrate.connectTimeout`, `backend.migrate.lockTimeout`) are unchanged. Upgrading from 1.1? None of these names existed, so no action is needed. See [Deprecated environment variable names](configuration.md#deprecated-environment-variable-names).

!!! note "Helm: NUM_PROXIES is 2 when the chart's Ingress is enabled"
    The chart now sets `NUM_PROXIES` to `2` when `ingress.enabled` is true, `frontend.service.type` is `ClusterIP` and `backend.settings.numProxies` is unset. Previously those installs rendered nothing and the backend used its default of `1`. The chain behind an ingress is two hops deep (the ingress controller, then this chart's frontend nginx), so per-IP limits, such as the login and anonymous request limits, now key on the client address rather than the ingress controller's address.

    - **Who is affected:** installs with the ingress enabled (the default) that never set `backend.settings.numProxies`. Upgrading rolls the backend pods.
    - **`/admin/` allowlist:** the allowlist is checked twice, and the two layers see different addresses. The frontend nginx `allow` rules match the ingress controller's pod address, while Django's middleware matches the client address. Behind the ingress, `backend.settings.adminAllowedIPs` needs both the ingress range (for nginx) and the client addresses (for Django). See [Helm admin allowlist](secret-rotation.md#helm).
    - **Keep the previous value:** set `backend.settings.numProxies: 1` explicitly.
    - **Set it by hand** if the frontend Service is exposed directly (use `1`), another proxy such as a CDN sits in front of the ingress, or your ingress controller does not add `X-Forwarded-For`. The count must equal the number of trusted hops that append to `X-Forwarded-For`, and the ingress controller must preserve and append the upstream header (check its forwarded-header settings).

!!! warning "Helm: use this chart with a backend image from the same release"
    From this release the chart sets only the new names above. An older backend image (for example a 1.2 pre-release pinned through `backend.image.tag`) does not read them and **silently** uses its defaults:

    - a custom `backend.settings.importMaxSizeBytes` is lost, and the Trello import cap goes back to 25 MB;
    - `demo.throttle.userRate` stops applying, so demo visitors share the normal `user` throttle limit again;
    - a custom `backend.migrate.connectTimeout` or `backend.migrate.lockTimeout` reverts to 300 s or 900 s.

    Upgrade the chart and the image together. A **released** chart (a tagged release or a published chart version) defaults `backend.image.tag` to the matching release, so only installs that override the tag are affected. A chart taken from `main` between releases still defaults to the previous pre-release image, which does not read the new names. Set `backend.image.tag` to an image built from the same commit or later.

!!! note "Clear stale card assignees after upgrading"
    Assignable and notification member sets now follow the same role-resolution ladder as board access: an explicit board membership row takes precedence over group-inherited membership, and the nearest ancestor group decides a group-inherited role. Cards assigned before the upgrade are not changed automatically. Run the cleanup once, preview first, to clear assignees who have board access but are not assignable (viewers, for example):

    ```bash
    docker compose -f docker-compose.prod.yml run --rm backend \
      python manage.py clear_viewer_assignees --dry-run
    docker compose -f docker-compose.prod.yml run --rm backend \
      python manage.py clear_viewer_assignees
    ```

    Add `--board <id>` to limit it to one board. Assignees who are no longer members of a board are left in place (#1866).

    Since 1.3 the command also clears checklist item assignees on the same terms, records each cleared assignee in the card's History (with no acting user), and sends `card.updated` for every card it changed, so open boards update without a reload (#2200, #1744). Cards that are archived, and their checklist items, are left alone.

!!! warning "Helm: the placeholder PostgreSQL password fails the render"
    As a deliberate default change before 1.2 GA, `helm install`, `helm upgrade` and `helm template` now **fail** while the bundled PostgreSQL (`postgresql.enabled=true`, the default) has an empty or placeholder (`visiban`) `postgresql.auth.password`. In 1.2 the check is skipped only when both `postgresql.auth.existingSecret` and `secret.existingSecret` are set (1.3 changes this; see [Upgrading to 1.3.x](#upgrading-to-13x)). Earlier chart versions refused the placeholder only with `postgresql.subchartEnabled=true` (#1864). That subchart mode never rendered with the chart's values and was removed in chart 0.8.0; see "Helm: the Bitnami PostgreSQL subchart is removed" under [Upgrading to 1.3.x](#upgrading-to-13x) (#1911).

    **Who is affected.** Installs that never set `postgresql.auth.password`. An external database (`postgresql.enabled=false`) and installs that already set their own password are not affected. If you are affected, `helm upgrade` stops before anything is applied and the running release keeps serving.

    **What to do, before upgrading.** PostgreSQL reads `POSTGRES_PASSWORD` only when it first initializes an empty data directory, so changing the value in Helm alone would leave the database on the old password and the backend unable to connect. Work in this order:

    1. Back up the database:

        ```bash
        kubectl -n visiban exec <release>-postgresql-0 -- \
          pg_dump -U visiban visiban > visiban-backup-$(date +%Y%m%d%H%M%S).sql
        ```

    2. Prove the new render passes **before** touching the database. Use the new password and every other change this section lists (for example the `redis:` to `valkey:` translation, below). Use your values file with `-f`, not `--reuse-values`:

        ```bash
        NEW_PW="$(openssl rand -hex 24)"
        helm upgrade <release> helm/visiban -n visiban -f my-values.yaml --dry-run \
          --set-string postgresql.auth.password="$NEW_PW" <your other flags>
        ```

    3. Change the database role, then upgrade with the same value and flags:

        ```bash
        kubectl -n visiban exec -i <release>-postgresql-0 -- \
          psql -U visiban -d visiban -v pw="$NEW_PW" <<'SQL'
        ALTER ROLE visiban PASSWORD :'pw';
        SQL
        helm upgrade <release> helm/visiban -n visiban -f my-values.yaml \
          --set-string postgresql.auth.password="$NEW_PW" <your other flags>
        ```

    Use the role name from `postgresql.auth.username` if you changed it, and prefer a gitignored values file to `--set-string` for the password.

    **The window.** Between the `ALTER ROLE` and the end of the `helm upgrade` rollout, running backend pods still hold the old password in their environment, so any new database connection (a new worker, a restart, a scheduled-job pod) fails. Run both steps back to back.

    **Rollback.** If the upgrade fails, restore the previous password with `ALTER ROLE <username> PASSWORD '<previous>'`; the existing pods keep working. The same applies if you use `helm upgrade --atomic` (which rolls the release back on failure) or run `helm rollback` later: both put the chart-managed `database-url` back to the old password, so change the role back to match first.

    **`postgresql.auth.existingSecret`** does not feed the backend's database URL in 1.2: the chart builds it from `postgresql.auth.password`. It clears the check only together with `secret.existingSecret` supplying a matching `database-url` (see [Kubernetes](../getting-started/kubernetes.md#using-a-pre-existing-secret)). 1.3 changes this (#1910).

!!! note "Deactivate-user `transfers` errors are now keyed by item index"
    On `POST /api/v1/admin/users/{id}/deactivate/`, a `400` for a malformed `transfers` item now returns `transfers` as an object keyed by zero-based item index, listing only the invalid items, for example `{"transfers": {"1": {"board_id": ["A valid integer is required."]}}}`. Through 1.2.0-beta.1 it was an array with one entry per item, with `{}` for valid items. Valid requests and every other endpoint are unchanged.

    This is a deliberate exception to the 1.x response-compatibility rule: Django REST framework 3.18 makes the object shape its default and removes the array shape in 3.20, so it changes in a 1.2 pre-release rather than in a later minor. Scripts that read these errors by array position must read them by index key instead; see [Admin API](../api/admin.md#post-apiv1adminusersiddeactivate) (#1846).

!!! note "Attachment files are now removed when their card, column, swimlane or board is deleted"
    Before 1.2, deleting a card (or its column, swimlane or board) left its attachment files in media storage. From 1.2 they are removed once the delete commits. The upgrade does not touch files already left behind. To find and remove them, run `purge_orphaned_attachments` (a dry run unless you pass `--yes`); see [Removing orphaned attachment files](media-security.md#removing-orphaned-attachment-files) (#1817).

!!! note "OpenAPI component names changed for `/auth/user/` and the dj-rest-auth responses"
    The rename changes no field, but a client generated from the OpenAPI schema names these types differently, so regenerating one renames them. Other 1.2 changes to these shapes are in the changelog and the API docs. The 1.2 names are the contract from 1.2.0 on; the 1.1 names are not pinned back (#1834).

    | 1.1 component | 1.2 component | Used by |
    |---|---|---|
    | `User` | `CurrentUser` | `GET`/`PUT`/`PATCH /api/v1/auth/user/` response |
    | `UserRequest` | `CurrentUserRequest` | `PUT /api/v1/auth/user/` body |
    | `PatchedUserRequest` | `PatchedCurrentUserRequest` | `PATCH /api/v1/auth/user/` body |
    | `Login`, `Registration` | `Token` | `POST /api/v1/auth/login/` and `registration/` response |
    | `VisibanPasswordReset` | `PasswordResetResponse` | `POST /api/v1/auth/password/reset/` response |
    | `PasswordResetConfirm` | `PasswordResetConfirmResponse` | `POST /api/v1/auth/password/reset/confirm/` response |

    `User` still exists in 1.2 as the `POST /api/v1/auth/choose-username/` response; it is just no longer what `/auth/user/` returns. Request component names for login, registration, and password reset are unchanged.

!!! note "Instance flags: read them from `site-config`"
    `GET /api/v1/auth/site-config/` now returns `git_lens_enabled`, `maintenance_mode` and `maintenance_message`, alongside the `demo_mode` and `demo_next_reset_at` it already had. The `/auth/user/` copies of `maintenance_mode`, `maintenance_message`, `demo_mode` and `demo_next_reset_at` are still returned, but they are deprecated. A client built against a 1.2 beta should read them from `site-config`. `git_lens_enabled` stays on `/auth/user/` as a normal field. See [Frozen instance flags](../api/authentication.md#frozen-instance-flags-on-authuser) (#1872).

!!! warning "Status codes changed on board-scoped and member routes"
    - A caller with no access to a board now gets `404 Not Found` on every board-scoped route, the same answer as for a board that does not exist. `403 Forbidden` stays for a caller whose role is too low on a board they can see.
    - A `DELETE` of a member who has no membership on the board or group returns `404` instead of `204`.
    - User search and adding a board member match active users only.

    **Check any integration, script, or automation** that treats `403` as "no access" on a board route, or that relies on `DELETE .../members/{user_id}/` succeeding for a user who is not a member. See [Security Invariants](../development/security-invariants.md) (Rules 5 and 7) (#1670).

!!! warning "Behavior change: registering an address that is already in use returns 201 from the API with mandatory verification"
    With `EMAIL_VERIFICATION=mandatory`, `POST /api/v1/auth/registration/` now answers a registration for an address that is already in use (another account's email or username, or an address another account has verified) with `201 Created` and `{"detail": "Verification e-mail sent."}`, the same response as any other registration. Earlier releases answered `400`.

    - The server-rendered `/accounts/signup/` form likewise behaves as it does for a new address (the usual "verify your email" page) instead of showing an "already in use" error.
    - No account is created or changed. The address receives an "account already exists" email with a password-reset link instead of a confirmation link.
    - With `EMAIL_VERIFICATION=optional` (the default) or `none`, the existing `400` response is unchanged.

    **Check any integration, script, or client** that treats `400` as "this email is already registered" in `mandatory` mode, or that treats `201` as proof a new account was created. Neither holds any more. See [An address that is already in use](../api/authentication.md#an-address-that-is-already-in-use) (#1877).

!!! warning "Group and board placement now require group admin; emailed invites are bound to an address"
    - **Group create with a `parent` you do not administer** (`POST /api/v1/groups/`) now returns `400` with a `parent` error instead of `403`; an unknown parent id returns the same `400`. Changing `parent` on `PATCH`/`PUT /api/v1/groups/{id}/` and setting `group` on a board follow the same rule: admin of the target group is required, and an unknown group and an unauthorized one get the same `400`.
    - **Moving or importing a board into a group now requires group admin**, matching board creation in a group. A group the caller cannot see (or that does not exist) returns `404`; a visible group the caller does not administer returns `403`. Site admins with all-content access may still move boards into groups without a membership.
    - **Emailed invites are bound to the address they were sent to.** Redeeming one requires an account with that address (under `EMAIL_VERIFICATION=mandatory`, a verified one); a mismatch is refused with `invite_recipient_mismatch` and the invite stays unused. Shareable invite links and emailed invites sent before upgrading are unchanged.

    **Check any script or integration** that treats `403` as the answer for an unadministered `parent` group (now `400`), or that moves or imports boards into groups without being an admin of them (now `403` for a visible group, `404` for one the caller cannot see) (#1678, #1703).

!!! warning "Shareable group invite links can no longer grant admin and always expire"
    A shareable group invite link is a bearer credential: anyone who holds it can join with its role. Creating one (`POST /api/v1/groups/{id}/invite-links/` and the **New link** form) now follows the same rule as board invite links:

    - **`role: "admin"` is refused** with `400`. A group admin is board admin on every board in the group and its subgroups, so no invite grants admin any more, shareable or [emailed](../features/groups.md#emailing-an-invite-link). Change a member's role after they join.
    - **Every new link expires.** `expiry_days` is 1 to 30 and defaults to 7 when omitted; `null` (never expires) and values over 30 are refused with `400`. The form offers 1, 7 or 30 days and no longer offers **Never**.

    Emailed invites cannot grant admin either. An emailed invite with the `admin` role that was sent before the upgrade is not revoked by the migration but is refused when opened, joined or used to register; send a new one as a member. Group admins who joined through an emailed admin invite before the upgrade keep their role; review your group admins if that matters to you.

    **Upgrading also cleans up links created earlier** (migration `groups.0023`, #1940), so no operator step is needed. Only shareable links that are still active and have not been used are touched:

    - An existing **admin** link is **revoked**. It is not downgraded to member. To give someone admin, change their role after they join.
    - An existing link with **no expiry** now expires **7 days after the upgrade**. Create a fresh link if you need one beyond that, up to 30 days.

    Links that already have an expiry keep it. People who already joined through a link keep their role. A link that already expires more than 30 days out keeps that expiry and can outlive the 30-day cap on new links; the upgrade only caps links with no expiry. Revoked links do not appear in a group's **Invite links** panel. To list the revoked admin links across the instance:

    ```bash
    docker compose -f docker-compose.prod.yml run --rm backend \
      python manage.py shell -c "
    from groups.models import GroupInviteLink
    links = GroupInviteLink.objects.filter(delivery='link', role='admin', is_active=False, used_at__isnull=True)
    for group_name, prefix in links.values_list('group__name', 'prefix'):
        print(group_name, prefix)
    "
    ```

    **Check any script or integration** that creates group invite links with `role: "admin"`, `expiry_days: null` or `expiry_days` over 30 (#1727).

!!! note "Checklist items with no recorded creator are now moderator-only"
    Collaborators and members can edit or delete only the checklist items they created, the same rule comments and attachments follow. Items with no recorded creator used to be open to every collaborator; since 1.2 only admins and moderators can edit or delete them. This affects items created before migration 0044 and items whose creator's account was deleted. No operator action is needed. Imported items now record the importing user as creator. See [checklist items](../api/cards.md) in the API reference (#1943).

!!! warning "Analytics extension panels without `min_role` are now admin-only"
    Panels registered through `ANALYTICS_EXTENSIONS` (enterprise or third-party analytics add-ons) now declare the lowest board role that may see them with a `min_role` attribute. The board summary drops every panel above the caller's role before calling it. A panel with no `min_role`, or an invalid one, is shown to board admins (and users with all-content access) only. Before 1.2 every member, viewers included, received every panel unless the panel checked the role itself.

    **If you run an analytics extension**, upgrade it to a version that sets `min_role`, or set it yourself (`my_panel.min_role = "viewer"` for a panel every member should see). Until then, non-admin members stop seeing its panels. Installs with no extensions are unaffected. See [panel visibility by role](../api/boards.md#panel-visibility-by-role) (#1826).

!!! note "A board with an unrecognized export setting is now admin-only for export"
    A board's `export_min_role` setting accepts `viewer`, `collaborator`, `member` or `admin`. Before 1.2 a stored value outside that set (written directly to the database, never through the API) let every role with read access export. It now means admins only, and migration `0086` rewrites such a value to `admin` (a blank value becomes `viewer`). **On an affected board, export narrows from everyone with read access to board admins.** Boards set through the API or the Board Settings dialog are not affected. Owners and site admins can always export. To restore wider access, set the threshold again in Board Settings (#1725).

!!! note "Deleted cards keep their movement history; movements are read-only in the admin"
    Hard-deleting a card (or the column or swimlane it is in) no longer deletes its movement history. The records stay on the board's **History** view under the card's original UID and title; deleting the whole board still removes them. In the Django admin, movement records can now only be viewed — add, edit and delete are gone. Summary and Analytics numbers are unchanged. See [Card History](../features/card-history.md#deleted-cards-keep-their-history) (#1469).

    A deleted card's title and movement notes now stay visible to the board's members until the board is deleted. Since 1.2, a superuser can erase them on request with the `purge_card_history` management command; see [Card History Retention](card-history-retention.md) (#1797).

    **Migrations:** `boards/0078`–`0081` add three columns to `card_movements`, make `card_id` nullable without rebuilding its foreign key, backfill the new columns in committed batches of 5,000 rows (`0080`, resumable if interrupted), and build one index concurrently (`0081`). None of them takes a long table lock. The backfill takes time proportional to the size of `card_movements`.

    **Installs that migrate while the old release is still serving** (the documented Docker Compose steps and Helm, where the new pod migrates in its init container while the old pod serves; not only multi-replica setups): the old release can record a move after `0080` has run. That move still appears in the board's History view, but it has no stored board or card snapshot yet. Once the rollout completes, run `python manage.py backfill_card_movement_snapshots` once. It is idempotent. If such a card is hard-deleted by the new release before the command runs, the delete fills in the record itself, so nothing is left behind. A card deleted by a pod still on the previous release takes its history with it, as before the upgrade.

    **During the rollout, deleting a board** from a pod still on the previous release may fail with a server error when the board holds history of cards the new release already hard-deleted. Nothing is lost; retry once the rollout completes.

    **Rolling back past `boards/0079`** is refused while any deleted card's history exists, because restoring `card_id NOT NULL` would mean deleting that history. The error message names the `DELETE` that lets the rollback proceed, if you intend that.

!!! note "Secrets are read verbatim — a leading `$` is no longer a variable reference"
    `DJANGO_SECRET_KEY`, OAuth/OIDC client IDs and secrets, `EMAIL_HOST_PASSWORD`, `VISIBAN_SECRET_ENCRYPTION_KEY`, `DEMO_ADMIN_PASSWORD`, and `DEMO_MEMBER_PASSWORD` are now used exactly as written. Before 1.2, a value starting with `$` was treated as a reference to another environment variable and silently replaced by that variable's value (or an empty string). If you relied on that substitution, set the real value instead; a secret that merely starts with `$` now works as written (#1362). See [Configuration](configuration.md#docker-compose).

!!! note "New `DEMO_*` variables are opt-in"
    1.2 adds demo mode (`DEMO_MODE`, `DEMO_LOGIN_USERNAME`, `DEMO_RESET_SCHEDULE`, and related variables). `DEMO_MODE` defaults to `false`, so existing installs are unchanged and need no action. Never enable it on an instance with real data. See [Demo mode](configuration.md#demo-mode).

!!! warning "Edits to seeded system board templates are overwritten"
    `boards/0054` (#1115) rewrites `columns_json` for the built-in system templates, matched by slug, to correct drift in `project_delivery` and `legal_compliance` and to add `is_done` flags. Any admin edit to a seeded system template's columns is lost on upgrade, and rolling the migration back restores the original constants, not your previous values. Board templates have no admin page and no write API (`GET /api/v1/boards/templates/` is read-only). Existing boards are not affected; only future board creations and the template preview use these rows.

    1. **Before upgrading,** save the `columns_json` of any customized system template from that endpoint, only as a reference for which columns you changed. Do not re-apply it verbatim: it lacks the `is_done` flags and the corrected `project_delivery` and `legal_compliance` columns that `boards/0054` adds.
    2. **After upgrading,** read the new `columns_json` (from the endpoint or `manage.py shell`), re-apply only your own edits on top of it, and keep `is_done: true` on terminal columns. In `manage.py shell`: `t = BoardTemplate.objects.get(slug="..."); t.columns_json = [...]; t.save()` (import `BoardTemplate` from `boards.models`).

!!! note "Very large `users` tables"
    `accounts/0030` runs an `UPDATE` on `users` in the same transaction as its column additions, so the table lock (`ACCESS EXCLUSIVE`) is held while the update runs. This is fast at typical sizes. `accounts/0036` is a standalone data migration that only row-locks superuser rows, which is negligible. On installs with millions of user rows, run `migrate` during a maintenance window.

!!! warning "Browser WebSocket connections check the Origin header"
    A WebSocket handshake that carries an `Origin` header must match `CORS_ALLOWED_ORIGINS`, `CSRF_TRUSTED_ORIGINS`, or an exact host listed in `ALLOWED_HOSTS` (scheme and port are ignored). `ALLOWED_HOSTS` entries of `*` or with a leading dot (such as `.example.com`) are not applied to this check. **If your `ALLOWED_HOSTS` uses one of those entries, list your public origin (for example `https://boards.example.com`) in `CORS_ALLOWED_ORIGINS` or `CSRF_TRUSTED_ORIGINS` before upgrading; otherwise browser WebSocket connections are refused.** Clients that send no `Origin` header are unaffected. See the [WebSocket API](../api/websockets.md#connecting).

    With `DEBUG` off, `manage.py check` / `check --deploy` emits system-check warning `accounts.W002` when `ALLOWED_HOSTS` contains `*` or a leading-dot entry, no public origin is listed in `CORS_ALLOWED_ORIGINS` or `CSRF_TRUSTED_ORIGINS`, and no exact public host is listed in `ALLOWED_HOSTS`. Listing the origin clears it. Add `"accounts.W002"` to `SILENCED_SYSTEM_CHECKS` to accept the configuration (set the `SILENCED_SYSTEM_CHECKS=accounts.W002` environment variable; Helm: `backend.settings.silencedSystemChecks`).

!!! note "Group owners and last active admins cannot be removed or demoted"
    Removing a group member, or changing their role, now answers `400 Bad Request` when the member is the group's owner or its last active admin (deactivated admins do not count). Transfer ownership first, or make another member an admin. The response carries a machine-readable `code`: `group_owner_protected` for the owner, `group_last_admin` for the last active admin. Clients that remove or demote members should branch on `code` and show the response's `detail` message to people. See the [Groups API](../api/groups.md#members).

!!! note "Bad query parameters answer `code: \"invalid_query_param\"`"
    Refused query parameters (listed under [Error responses](../api/index.md#error-responses)) now answer `400` with `{detail, code}` and `code: "invalid_query_param"`. On endpoints that existed in 1.1 the change is additive:

    - A bad filter value on `GET /api/v1/boards/{id}/cards/` (`?assignee=x`) keeps its field-keyed entry (`{"assignee": ["Enter a number."]}`) and gains `detail` and `code`.
    - An unknown `event_types` group on the card timeline keeps `detail` and gains `code`.
    - An `offset` above `2^62`, which was a `500` in 1.1, is now this `400`.

    Clients should branch on `code`. See [Error responses](../api/index.md#error-responses).

!!! note "`is_starred` omitted from WebSocket board and group events"
    `board.created`, `board.updated`, `group.created` and `group.updated` payloads now carry `is_starred` only for the user who made the change; every other subscriber receives the payload without the key. REST responses still always include it. Custom WebSocket clients must treat the key as optional and keep their local value when it is absent. See the [WebSocket API](../api/websockets.md).

!!! note "Superuser accounts normalized"
    `manage.py migrate` runs a one-time data migration (`accounts/0036`). On upgrade, existing superuser accounts are set to site admin with all-content access, matching how the application already treats superusers. All existing superuser accounts have both flags set after migrating. The migration is idempotent.

!!! warning "Docker Compose: re-render the nginx config to get the stale-`index.html` fix"
    The cache headers and the real-404 for missing `/assets/*` live in `nginx/active.conf.template`, which is a gitignored copy that only `./init-prod.sh` refreshes from `nginx/app.conf.template` / `nginx/app-http.conf.template`. A plain `git pull` + `pull` + `up -d` leaves nginx running the **old** config, so the fix is not active. After upgrading, run `./init-prod.sh` to re-render `nginx/active.conf.template`, then `docker compose -f docker-compose.prod.yml up -d --force-recreate nginx` (a plain `up -d` does not notice that the bind-mounted config content changed). Helm installs need no extra step.

    A browser that already holds a pre-fix `index.html` (browsers may reuse it heuristically without asking) can still show a blank page once after this upgrade. A hard reload fixes it for that visitor.

!!! note "Housekeeping for inactive accounts"
    `manage.py migrate` runs a one-time data migration (`groups/0018`) that removes personal access tokens and unused invite links belonging to inactive accounts. No operator action is needed; it is idempotent. A companion migration (`accounts/0039`) likewise removes the API auth tokens of inactive accounts.

!!! warning "WIP and weight limits now apply to card create, restore, and weight changes"
    Before 1.2, a column's `wip_limit` and `weight_limit` were checked only when a card was **moved** into it. They are now also checked when a card is:

    - created in the column (`POST /api/v1/boards/{id}/cards/` and the MCP `create_card` tool)
    - restored into it from the archive (`POST .../cards/{id}/unarchive/`)
    - given a higher `weight` with `PATCH`
    - saved in the Django admin

    A request that used to return `201` or `200` into a full column now returns `409` with the same body a blocked move returns (`wip_limit_exceeded`, `wip_hard_blocked`, or `weight_limit_exceeded`), and nothing is written. Board admins can override a soft limit with the optional `?force=true` query parameter, exactly as on a move; with **Hard mode (no admin override)** on, nobody can. Lowering a card's weight, and editing any other field, is never blocked.

    **Check any integration, script, or automation that creates or restores cards** in columns with a WIP or weight limit: handle the `409`, raise the limit, turn enforcement off for that board, or (for a board admin's token) send `?force=true`. Board import (JSON, CSV, Trello) is not affected — it restores a board as exported, over its limits or not. Existing over-limit columns are left as they are. See [Field Enforcement](../architecture/field-enforcement.md) (#1428).

!!! warning "GitLab registry `:latest` no longer tracks `main` builds"
    Previously every `main` merge overwrote `registry.gitlab.com/visiban/visiban/backend:latest` and `frontend:latest` with an amd64-only build. `:latest` on the GitLab registry is now written only by stable release tags (multi-arch), matching GHCR, so it stays on the last stable release until the next stable tag. If you tracked GitLab `:latest` to follow `main`, switch to `:main` (amd64 only); short-SHA tags are still pushed for rollback. Pinned release tags and GHCR are unaffected. See [Container image retention](container-image-retention.md#gitlab-registry-latest-is-stable-only-main-publishes-main).

!!! warning "PostgreSQL driver: `psycopg2-binary` is replaced by `psycopg[binary]` (psycopg 3)"
    The backend now uses `psycopg[binary]` 3.3.6 instead of `psycopg2-binary`. No setting, environment variable, or `DATABASE_URL` value changes: Django selects the driver on its own. **Docker Compose and Helm installs need no action**, because the new image carries the new driver. Act only if you build your own image or run from source:

    - A custom image or virtualenv that pins `psycopg2-binary` in its own requirements file must switch to `psycopg[binary]`; `psycopg2` is no longer installed by `backend/requirements.txt` or `backend/requirements.lock`.
    - Reinstall `backend/requirements.txt` (or `requirements.lock`) in the virtualenv before you start the new release (#1252).

!!! warning "Sample board JSON files moved to `backend/boards/sample_boards/`"
    The sample board `.json` files moved from `sample-boards/` to `backend/boards/sample_boards/` so the backend image ships them. Raw links and `curl` commands that point at `sample-boards/<name>.json` (including copies of the examples from older docs) now return `404`; use `backend/boards/sample_boards/<name>.json` instead. The `.csv` files stay in `sample-boards/`. The files are also named without the "Template:" prefix, so an import is named "Imported: Sales Pipeline". See [Sample Boards](../getting-started/sample-boards.md#where-to-get-the-files) (#1452, #1450).

!!! note "Group nesting is capped at 6 levels (HTTP 400)"
    Creating a subgroup (`POST /api/v1/groups/`), or moving a group under a new `parent` (`PATCH`/`PUT /api/v1/groups/{id}/`), is refused with `400` when the resulting tree would be more than 6 levels deep. The body is a `parent` error: `Groups can be nested at most 6 levels deep.` Group trees that were already deeper are left as they are, but cannot be extended. Check any script that builds deep group hierarchies. See [Subgroups](../features/groups.md#subgroups) (#1690).

!!! note "Emailed invites under `EMAIL_VERIFICATION=mandatory` are held until the address is verified"
    With `EMAIL_VERIFICATION=mandatory`, an account created from an emailed group or board invite now joins the group or board when the invited address is **verified**, not at sign-up. Until then the invite is held for that account and is not used up. An invite that is revoked or expires before the address is confirmed grants nothing. `optional` and `none` are unchanged.

    Only invites bound to an address that is not yet verified are held. Emailed invites sent before the upgrade, and sign-ups whose OAuth provider reports the invited address as verified, still join at sign-up. Tell invitees to confirm their email address: they will not have that access until they do (#1704).

!!! note "Board cards list: `X-Total-Count` and `X-Truncated` headers, and `imported_from_username` on comments"
    - `GET /api/v1/boards/{id}/cards/` returns at most 200 cards per request, as before, but it no longer truncates silently. Every response carries `X-Total-Count` (the number of matching cards) and `X-Truncated` (`true` when more exist), and the optional `limit` and `offset` query parameters page past the cap. The body is still a plain JSON array, and a client that sends no paging parameters sees the same body. A client that must see every card should check `X-Truncated` and keep paging. A negative or non-integer `limit` returns `400` with `"code": "invalid_query_param"`. See the [Cards API](../api/cards.md) (#1724).
    - Comments created by a Trello or JSON board import are now posted under the user who ran the import, keep their original time, and keep the source's author name as text in the new `imported_from_username` field. The comments API, the MCP card resource, and JSON export carry the field, so a re-imported export keeps the original name (#1702).

!!! note "MCP SDK upgrade: some protocol-level responses changed"
    The MCP SDK behind `/mcp` moved from `mcp` 1.30.0 to 2.3.0. The URL, authentication, tools, and resources are unchanged, but a client that parses protocol errors will see these differences (MCP 2.3.0 was already in v1.2.0-beta.1, so this affects only people coming from a 1.2 alpha):

    - An unknown method returns JSON-RPC error `-32601` (it was `-32602`).
    - A failed `resources/read` returns `-32603` (or `-32602` for an unknown URI) instead of `0`.
    - A request body over 4 MiB is rejected with `413`.
    - Transport-level errors carry `id: null` instead of `"server-error"`.

    The main changes are listed in the [MCP API reference](../api/mcp.md#protocol-errors-and-limits).

!!! note "MCP `list_cards` and `board://` now flag a truncated result in-band"
    Both return at most 200 cards, as before, but a capped result is no longer silent (#1762). A truncated `list_cards` call keeps the same card array and adds one extra text content block, `Showing N of M cards; call again with offset=K`, plus `_meta` of `{"visiban/total": M, "visiban/truncated": true}`. A complete result has neither. `list_cards` also takes optional `limit`, `offset` and `include_meta`; with `include_meta: true` it returns `{cards, total, truncated, limit, offset}` instead of an array. The `board://{board_id}` snapshot gains `cards_total` and `cards_truncated`.

    A client that JSON-parses every content block of a `list_cards` result will hit the notice block on a truncated call. Read `structuredContent` instead (unchanged), or pass `include_meta: true`. See [`list_cards`](../api/mcp.md#list_cards) and [`board://{board_id}`](../api/mcp.md#boardboard_id).

!!! note "MCP tool errors now set `isError`, and `assignee_email` left the schema"
    Both changes are new since v1.2.0-beta.1, so clients written against any 1.2 pre-release see them (#2004):

    - A tool error (a WIP limit, a permission or scope denial, a not-found id, a validation error, a throttle denial) now comes back with `isError: true`. It was `isError: false`. The `{"error": {...}}` payload is unchanged and still in `structuredContent.result` and the text block. An agent framework that checks `isError` now sees these as failures. See [Result envelope](../api/mcp.md#result-envelope).
    - `create_card` and `update_card` no longer list `assignee_email` in their input schema. Coming from v1.2.0-beta.2 through rc.1, nothing else changes: a non-null value (including `""`) is still rejected with a `validation_error`, now as an `isError: true` result, and an explicit `null` is still ignored. Coming from v1.2.0-beta.1 or earlier, where `assignee_email` looked up the assignee by email, that lookup is gone: a non-null value is rejected and nothing is written. Send `assignee` (a username) instead.

!!! note "Board import default name changed"
    `POST /api/v1/boards/import/` called without a `name` field now names the new board `Imported: <name>` — the `name` in a JSON file, or the filename without its extension for a CSV file — and appends ` - 1`, ` - 2`, ... when that name is already taken. Previously a JSON import used the file's `name` unchanged and every CSV import was named `Imported Board`. Any script or test that finds an imported board by the file's name must now send `name` explicitly, which is still used exactly as given. See [Default board name](../api/boards.md#default-board-name) (#1446).

!!! warning "Content-Security-Policy `connect-src` is now scoped to your own origin (bundled nginx and Helm frontend)"
    The bundled nginx templates used to allow WebSocket connections to any host through the bare `ws:` and `wss:` schemes. Their `connect-src` is now `'self'` plus `wss://${DOMAIN}` (and `wss://${DOMAIN}:*`) in `nginx/app.conf.template`, or `ws://${DOMAIN}` (and `ws://${DOMAIN}:*`) in the plain-HTTP `nginx/app-http.conf.template`. The Helm chart's frontend nginx previously sent no Content-Security-Policy and `X-Frame-Options: SAMEORIGIN`. It now sends the same full `Content-Security-Policy` as the bundled templates (not only `connect-src`) and `X-Frame-Options: DENY`. Its `connect-src` is `'self'` plus `wss://<ingress.host>` (and `ws://<ingress.host>` when `ingress.tls.enabled` is false); with the ingress disabled or `ingress.host` unset, only `'self'` remains.

    - **When Compose applies it.** nginx runs the gitignored `nginx/active.conf.template`, which only `./init-prod.sh` refreshes. The new policy takes effect after you run `./init-prod.sh` and then `docker compose -f docker-compose.prod.yml up -d --force-recreate nginx`; see the note "Docker Compose: re-render the nginx config" above for why a plain `up -d` is not enough. Helm needs no extra step.
    - **No action** if the app and its WebSocket are served from `DOMAIN` (Compose) or `ingress.host` (Helm).
    - **Split-origin setups need a change.** If the SPA opens its WebSocket on a different hostname than the page, or a custom frontend host or CDN fronts the app under another name, the browser now blocks that connection. Do not change `DOMAIN` or `ingress.host` to fix it: they also set the nginx `server_name`, the certificate path and the Ingress host rule, so pointing them at the WebSocket host breaks page serving (and `ingress.host` has no effect when `ingress.enabled=false`). Adapt the `Content-Security-Policy` `connect-src` in your own nginx config (Compose) or frontend ConfigMap override (Helm) to name the extra origin.
    - **A REST API on another origin is blocked on Helm too.** 1.1's Helm frontend sent no CSP, so a REST API served from a different origin worked; the new policy's `connect-src` blocks it unless you add that origin.
    - **Framing is refused.** `X-Frame-Options: DENY` on the Helm frontend replaces `SAMEORIGIN`, so the app can no longer be embedded in an `<iframe>`, even from the same origin, as on Compose. The full policy also restricts scripts, styles, images and fonts to your own origin (styles allow inline, images also allow `data:` and `blob:`); custom frontends that load assets from other hosts need the policy adapted.

    See also the note on the frontend image's default config below.

!!! note "Token callers can no longer change the username or cancel or resend a pending email change"
    Following the email rule in the personal access token note below, a username change (`POST /api/v1/auth/choose-username/`, or `username` on the profile update) now returns `403` when the request is authenticated with a personal access token or the login API token, unless it resends the stored name unchanged. `choose-username/` also refuses a token while a forced rename is pending. An interactive signed-in session is required for username changes. Scripts that rename accounts with a token must use a session instead (#1838). The pending-email cancel (`DELETE /api/v1/auth/me/pending-email/`) and resend (`POST /api/v1/auth/me/pending-email/resend/`) endpoints did not exist in 1.1; for installs that ran 1.2 pre-releases, they return `403` for token callers too, whether or not a change is pending.

!!! note "Smaller 1.2 hardening: avatar URLs, MCP authentication failures, resend throttle, inactive users, Django admin"
    These need no action unless a script or deployment relies on the old behavior:

    - **`avatar_url` writes are validated.** A non-blank `avatar_url` on a profile write must be an absolute `http` or `https` URL with a host and no embedded credentials (`user:pass@host`). Other schemes and relative paths return `400`, as does whitespace inside the URL; leading or trailing whitespace is trimmed and accepted. Values already stored are not touched and still serialize.
    - **`/mcp` limits failed authentication per IP.** `/mcp` itself is new in 1.2 (see the MCP notes above), so this matters only to installs that ran a 1.2 pre-release or enable it now. After repeated failed token lookups from one address, `/mcp` answers `429` before it queries the database again. The limit is `MCP_THROTTLE_PREAUTH_RATE` (default `30/min`). Behind a proxy it keys on the address `NUM_PROXIES` resolves, so a wrong `NUM_PROXIES` can group many clients into one budget.
    - **Resending the verification email has its own throttle.** The `resend_email` scope allows 10 requests per hour per IP by default, keyed on the client address for signed-in and anonymous callers alike. Tune it with the `resend_email` entry of `DEFAULT_THROTTLE_RATES` in `visiban/settings.py`.
    - **Inactive users get no notifications.** Every notification producer now skips deactivated accounts, so a reactivated user does not find a backlog written while the account was off.
    - **Django admin account changes are restricted.** Changing or deleting another staff, superuser or site-admin account is now limited to superusers. A user who owns boards or groups cannot be deleted until ownership is transferred (for groups, use the Visiban **Groups** admin's **Transfer ownership** action). The last active site admin, the last active superuser and the last active admin of a group cannot be deleted or demoted. Upgrading also gives every group's owner a direct admin membership where it was missing or lower. The Django admin pages for email addresses, social accounts, social apps and tokens, authentication tokens, and sites, and Django's permission groups, are now superuser-only: other staff no longer see them. Change forms for permission groups, site settings, boards and board memberships save only the fields you changed and ask for a reload if the record changed after you opened it.
    - **The admin API protects superuser accounts too.** A site admin who is not a superuser can no longer change a superuser's activation, all-content access or forced-password-change requirement through `PATCH /api/v1/admin/users/{id}/` or the other admin user actions; the request returns `400`. 1.1 had no such check. See the [Admin API](../api/admin.md).

!!! note "Retired and deprecated: `--export` on the seed commands, `Group.default_board_member_role`"
    - `seed_demo_data --export` and `seed_template_boards --export` are retired and exit with an error. The sample board files are written only by `backend/boards/seed_data/generate_seed_data.py`. Scripts that call either command with `--export` must stop; see [Sample boards](../getting-started/sample-boards.md).
    - `Group.default_board_member_role` is deprecated. It was never read, so it has never affected group members' board access. The field is still accepted and returned through 1.x, and the OpenAPI schema marks it `deprecated`. Do not rely on it to set access.

!!! note "Browser storage keys for the sidebar and theme were renamed in 1.2"
    1.2 renamed the browser storage keys for the sidebar and theme preferences to the `user:prefs:*` form (`user:prefs:sidebar-collapsed`, `user:prefs:sidebar-groups-expanded`, `user:prefs:theme` and `user:prefs:theme-synced`) and copied each browser's old values over on first load (#1855). 1.3 removes that copy (#1859): preferences still saved under the pre-1.2 key names are no longer migrated, so users upgrading directly from 1.1 or earlier to 1.3 find any saved sidebar preferences discarded; 1.3 has no sidebar to apply them to (see the drawer note below). Their theme is not reset: the browser takes it from the signed-in account. Anyone who went through 1.2 keeps their choices. Only custom browser tests or scripts that seed the pre-1.2 key names need to change.

!!! note "The sidebar is replaced by a navigation drawer in 1.3"
    1.3 removes the persistent left sidebar and its collapsed icon rail (#2473). Every signed-in page has one header whose menu button (or the `[` key) opens a navigation drawer. The browser keys `user:prefs:sidebar-collapsed` and `user:prefs:sidebar-groups-expanded` are no longer read or written; values already saved stay in the browser and are ignored. Custom browser tests that look for the sidebar, the "Open navigation menu" button or the `mobile-nav-bar` test id must change: the menu button is now labeled "Open navigation" and the drawer is the dialog "Main navigation".

!!! note "Children tab: clicking a child row now opens its preview"
    In 1.3, clicking a child row in a card's Children tab (or pressing Enter on it) opens that child board's preview in place instead of navigating to the child card (#2737). **Open board** (or `O`) in the preview is now the only way to go to the child board. Because a row is a button rather than a link, middle-click, Ctrl/Cmd-click and "open in new tab" on a row no longer work; custom browser tests that click a row and expect the URL to change must click Open board. A one-time note under the tab header explains this; it is remembered per browser.

!!! note "1.2 pre-release changes: change feed `next_cursor` and custom-field reorder"
    These affect only installs or clients that ran a 1.2 alpha, beta or release candidate; neither surface existed in 1.1.

    - `GET /api/v1/boards/{id}/events/` now returns `next_cursor` (the integer to pass as `after=` for the next page, or `null` when caught up). `next` is deprecated: it still carries the same value through 1.x. Read `next_cursor` in new code. See the [board change feed](../api/events.md).
    - The custom-field and swimlane-custom-field `reorder/` endpoints accept `POST` only. `PUT` returns `405`, matching column, swimlane and checklist reorder.

#### 1.2 migrations

These migrations need no operator action unless a callout above says so. All are zero-downtime.

| Migration | What it does |
|---|---|
| `accounts/0027_maintenance_mode` | Adds two nullable-by-default columns (`maintenance_mode`, `maintenance_message`) to the `site_settings` singleton for [maintenance mode](maintenance-mode.md). A plain `AddField`: no index, constraint or backfill. `maintenance_mode` defaults to `False`, so an existing install behaves as before until an operator turns it on. |
| `boards/0059_add_swimlane_custom_fields` | Adds two new tables (`swimlane_custom_field_definitions`, `swimlane_custom_field_values`) for [swimlane (row) custom fields](../features/custom-fields.md#swimlane-row-custom-fields). Both operations are `CreateModel`; no existing table, index, or constraint is touched. |
| `accounts/0026_pat_scopes` | Adds two nullable columns (`scopes`, `last_used_scope`) to personal access tokens. Metadata-only, no backfill, but it changes request-time behavior; see the PAT scopes callout below. |
| `accounts/0028_admin_action_log` | Creates the `admin_action_logs` table for the [admin action log](admin-panel.md), which records who changed maintenance mode, registration mode, or the uploads switch, and when. A single `CreateModel` (including its two indexes) on a brand-new table, so no concurrent build is needed. |
| `accounts/0029_site_email_settings` | Creates the `site_email_settings` singleton table behind **Site admin → Email**, and adds a `help_text`-only `AlterField` to `AdminActionLog.action` (no schema change). Every column defaults to "unset" and `config_source` defaults to `env`, so an upgraded instance keeps reading SMTP settings from environment variables until an admin switches the source in the UI (#306). |
| `accounts/0030_notification_email_preferences` | Adds five nullable-default boolean columns to the user table for per-event [email notifications](../features/notifications.md) (`notif_stale` plus four `email_notif_*` toggles), all defaulting to `False`. A same-migration backfill copies each user's `notif_due_soon` into `notif_stale`: before 1.2 that flag only gated staleness alerts, so this keeps everyone's opt-in under its more accurate name. |
| `boards/0060_notification_due_soon_action_type` | Adds `"due_soon"` to `Notification.action_type`'s choices. `choices` is enforced by Django/DRF only, so this emits no DDL. |
| `accounts/0031_user_pending_email_address` | Adds a nullable foreign key, `pending_email_address`, to the user table for [pending email-change tracking](../features/index.md#user-settings) (#1273). A plain `AddField` with `db_index=False`: no index is built under this migration's table lock. |
| `accounts/0032_user_pending_email_addr_idx` | Adds the partial index backing that column with `CREATE INDEX CONCURRENTLY` (via `visiban.db_operations`, `atomic = False`), so it does not block reads or writes, per the [zero-downtime migration rules](#zero-downtime-migration-rules) above. Every existing account starts with no pending change, so neither migration alters existing behavior. |
| `accounts/0033_add_user_email_upper_index` | Adds a functional index on `Upper(email)` to close a case-insensitive email-collision gap (#1222): two accounts could otherwise register emails that differ only by case. Hand-edited to use `CREATE INDEX CONCURRENTLY` (via `visiban.db_operations`, `atomic = False`) instead of the autodetector's plain `AddIndex`, because `users` is a populated table. |
| `accounts/0034_user_email_notif_comment_added` | Adds one defaulted boolean column, `email_notif_comment_added`, the email opt-in for the **Comment on a watched card** notification (#1295). It defaults to `False` for every user, so an upgrade does not start emailing anyone. A metadata-only `ADD COLUMN` on PostgreSQL 11+ with no index to build, like the other `email_notif_*` columns. |
| `boards/0052_board_show_wip_at_limit` | Adds one nullable-default boolean column (`show_wip_at_limit`) to `boards`. It is off by default, so existing boards render as before; board admins opt in per board from **Board settings → Rules & limits → Limit enforcement** (#973). |
| `boards/0054_fix_board_template_drift` | A data migration that overwrites `columns_json` (and adds the missing `is_done` flags) on the built-in `BoardTemplate` rows, correcting two templates whose stored preview had drifted from what board creation produced (#1115). It touches only the template rows read by `GET /api/v1/boards/templates/` and by template selection; no existing board, column, or card is altered, since boards have no foreign key back to their template. |
| `boards/0056_board_event_feed` | Creates the `board_events` append-only table behind `GET /boards/{id}/events/`, the [board change feed](../api/events.md) that lets an external consumer resume after a dropped WebSocket instead of re-fetching `/full/` (#1114). A `CreateModel` of a new table (both indexes built with it); nothing on `boards` or `cards` is touched. Events are retained for `BOARD_EVENT_RETENTION_DAYS` days (default 30); see `prune_board_events` under [Scheduled Jobs](scheduled-jobs.md) below. |
| `boards/0057_add_custom_fields`, `boards/0058_add_card_relations`, `boards/0061_add_card_external_ref` | Create `custom_field_definitions` and `custom_field_values` for [custom fields](../features/custom-fields.md) (#371), `card_relations` for [card relations](../features/card-relations.md) (**blocks** / **relates to**) (#449), and `card_external_refs` for the [pull/merge request link](../features/card-links.md) feature (#352). All three are `CreateModel` operations, including their indexes, unique constraints, and check constraints, on brand-new tables, so none needs a concurrent build and none touches `boards` or `cards`. All three ship backend-only in 1.2 unless their linked feature page says otherwise. |
| `boards/0062_notification_comment_added_action_type` | Adds `"comment_added"` to `Notification.action_type`'s choices (#1277). As with `0060` (`due_soon`), `choices` is enforced by Django/DRF only, so this state-only `AlterField` emits no DDL: `sqlmigrate boards 0062` prints `(no-op)`. No existing value changes meaning or disappears. See [Notifications](../features/notifications.md) if API clients that switch on `action_type` need to fall through to a generic rendering for an unrecognized value. |
| `boards/0069_board_show_row_chip_field_names` | Adds one boolean column, `show_row_chip_field_names`, to `boards` (#1418). It defaults to `True` with a database-level default as well as the Django one, so existing boards keep showing field names on swimlane row chips, and a not-yet-upgraded pod that creates a board during a rolling deploy (its `INSERT` omits the column) still succeeds. A metadata-only `ADD COLUMN` on PostgreSQL 11+ with no index. Board admins can turn names off per board from **Board Settings → Swimlane fields**. |
| `git_lens/0001_initial`, `git_lens/0002_alter_lensconnection_column_dim` | Create the new `git_lens` app and its `LensConnection` table for [Issue Board Lens](../features/issue-board-lens.md) (experimental, off by default; enabled per instance with `GIT_LENS_ENABLED=true`). `0001` is a single `CreateModel` on a new table; `0002` only changes the `column_dim` field's Python-level default (`"status"` → `"pipeline"`), a state-only `AlterField` with no DDL. Neither touches `boards` or `cards`, and an instance that leaves `GIT_LENS_ENABLED` unset (the default) sees no behavior change. |

Migration `boards/0055_add_card_board_updated_idx` adds a partial index on `Card(board,
-updated_at)` backing the new [`GET /api/v1/cards/`](../api/cards.md) cross-board query
endpoint (#1112). It touches the existing, likely-large `cards` table, so it uses `CREATE INDEX CONCURRENTLY` (via `visiban.db_operations`, `atomic = False`) and takes no blocking lock, per the [zero-downtime migration rules](#zero-downtime-migration-rules) above.

##### 1.2 migrations and database defaults

`accounts/0027`, `accounts/0030`, `accounts/0034` and `boards/0052` add `NOT NULL` columns
that, in the betas, carried a Django-level default only. PostgreSQL then drops the column
default after the `ALTER` (Django's schema editor issues the `DROP DEFAULT`), so a pod still
running the old release that inserts a row without naming the column fails with a `NOT NULL`
violation until it drains. `accounts/0038` and
`boards/0072` restore the database-level default with an additive `AlterField` (metadata
only, no table rewrite). What this means for you:

- **Upgrading from 1.1.x straight to GA:** nothing to do. Every migration runs in order, and the database ends with the default in place.
- **Upgrading from `1.2.0-beta.1` or any 1.2 alpha:** these tags have none of the database defaults restored (`0038` and `0072` first ship in `1.2.0-beta.2`). Apply the whole GA migration set as usual; `0038` and `0072` run with it and close the gap. Between the earlier schema and that point, an old pod inserting a `users`, `sitesetting` or `boards` row can fail. If you roll the upgrade while old pods still serve writes, expect and retry those failures, or use the [maintenance window](maintenance-mode.md).
- **Upgrading from `1.2.0-beta.2` or later (including `beta.3` and `rc.1`):** `accounts/0038` and `boards/0072` are already applied. Nothing to do.
- **Nothing needs a manual fix** and no data changes.

!!! note "Notification side effect of `accounts/0030`"
    Because `email_notif_due_soon` now drives the real due-date email, anyone who previously had **Due date approaching** on (which historically only produced staleness alerts) starts receiving the 24-hour due-date email too. See the note in [Notifications](../features/notifications.md) if you need to tell your users.

!!! warning "Personal access tokens now carry scopes — pre-1.2 tokens keep full authority until rotated"
    Migration `accounts/0026_pat_scopes` adds two nullable columns (`scopes`, `last_used_scope`) to personal access tokens for the new [token scopes](../features/personal-access-tokens.md#scopes) feature. It is a metadata-only `AddField` migration with no backfill, so it is zero-downtime — but unlike the other 1.2 migrations, what it enables changes real request-time behavior:

    - **Existing tokens keep working unchanged across the entire REST API**, including the admin endpoints if the owner is a site administrator. Their `scopes` column is `NULL` ("legacy" authority), not an empty scope list, so upgrading does not narrow or break a running integration.
    - **A token can no longer change a profile's email address.** `PATCH /api/v1/auth/me/` and `PATCH`/`PUT /api/v1/auth/user/` refuse an `email` change with `403 Forbidden` when the request is authenticated with a personal access token or the login API token; an interactive (signed-in) session is required. Other profile fields are unaffected, and a request that omits `email` or sends the current value unchanged still succeeds.
    - **A session also needs the current password to change the email** of an account that has a password: the same requests must include the new optional `current_password` field, or they get `400` with a `current_password` error. Accounts that sign in only through an identity provider are not asked (they need a recent provider sign-in instead, below), and requests that don't change `email` are unaffected. Custom clients that let users change their email should send the field (see [Authentication API](../api/authentication.md#patch-apiv1authme)).
    - **The previous address is notified of an email change.** Whenever an account's email changes to a different address, by any route, the previous address receives a short notice. Make sure outbound email is configured if you rely on it.
    - **Accounts without a password get address and first-password notices.** On an account that signs in only through an identity provider, adding or confirming an email address sends a short notice to the account's current email. Setting a first password, from a reset link or by the signed-in user, sends one to the account's email address and every verified address on the account.
    - **Connecting a sign-in provider asks for the password first.** When an account that has a password connects a provider from Settings, it is asked to confirm that password once, on allauth's `/accounts/reauthenticate/` page. In the Visiban app the user then clicks **Continue** on the next page and goes through the provider a second time; no second **Connect** click in Settings is needed. These pages are served by the backend and are unbranded. Accounts without a password are not asked; their primary address receives a short fixed-text notice when a provider is connected. Signing in with a provider is unaffected (see [Connected accounts](authentication.md#connected-accounts-and-email-collisions)).
    - **Setting a first password needs a recent provider sign-in.** On an account without a password, `POST /api/v1/auth/change-password/` and `POST /api/v1/auth/password/change/` set a first password only when the session signed in through one of the account's providers in the last five minutes; otherwise they answer `403` with `"code": "recent_login_required"`. The same applies to changing the email of an account without a password (`PATCH /api/v1/auth/me/`, `PATCH`/`PUT /api/v1/auth/user/`, and adding or making an address primary on `/accounts/email/`, #1932). Addresses already on an account are not changed by the upgrade; to review them, use **Email addresses** in the Django admin. Accounts with a password are unaffected (see [Connected accounts](authentication.md#connected-accounts-and-email-collisions)).
    - **Existing tokens are refused by the MCP server**, which now requires the `mcp:read` scope. Any MCP client authenticating with a pre-1.2 token stops connecting after the upgrade. To reconnect it, create a new token with `mcp:read` (tick it in Settings > Access tokens, or call `POST /api/v1/auth/tokens/` with `"scopes": ["mcp:read"]`). The MCP server is also **off by default**: `/mcp` returns `404` until an operator sets `MCP_SERVER_ENABLED=true` on the backend. Request throttles are tunable with `MCP_THROTTLE_READ_RATE` (default `300/min`), `MCP_THROTTLE_COMPUTE_RATE` (default `30/min`), and `MCP_THROTTLE_PREAUTH_RATE` (default `30/min`). See the [MCP server guide](../features/mcp-server.md).
    - **New tokens default to `["read", "write"]`** when `POST /api/v1/auth/tokens/` is called without a `scopes` list. Previously a newly created token silently carried its owner's full authority, including `admin` for a site administrator. Any script or pipeline that creates its own tokens and relies on that inherited admin authority must now request the `admin` scope explicitly.

    See [Personal Access Tokens → Scopes](../features/personal-access-tokens.md#scopes) for the full scope table and non-hierarchical scope semantics.

!!! warning "Compose: `DOMAIN` must be listed in `ALLOWED_HOSTS`"
    The production Compose backend healthcheck now sends `Host: $DOMAIN` instead of `Host: localhost`. An install whose `ALLOWED_HOSTS` holds `localhost` or an alias but not the exact `DOMAIN` value never turns healthy after the upgrade, and nginx (which waits on it) does not start. Check that `ALLOWED_HOSTS` in `.env` contains `DOMAIN` before running `up -d`.

!!! warning "Helm: `ALLOWED_HOSTS` no longer includes `localhost` / `127.0.0.1`"
    The chart used to append `127.0.0.1,localhost` to `backend.settings.allowedHosts`. The frontend nginx accepts any `Host` and forwards it, so that let any client reaching the frontend Service directly (NodePort, LoadBalancer, or a host-less Ingress rule) send `Host: localhost` and be accepted, which defeats pinning `ALLOWED_HOSTS` to your public domain. The rendered `ALLOWED_HOSTS` is now exactly `backend.settings.allowedHosts`.

    - The chart's own probes and `helm test` pods now send the first configured host as their `Host` header, so they need no change.
    - Reaching the app through `kubectl port-forward` and browsing `http://localhost:...` returns HTTP 400 (`DisallowedHost`). Send the real host instead: `curl -H "Host: boards.example.com" http://localhost:8080/`.
    - Adding `localhost` back to `allowedHosts` now also needs an explicit opt-in; see the next note.

!!! warning "Helm: catch-all and loopback `allowedHosts` entries fail the render"
    `helm install`, `helm upgrade` and `helm template` now **fail** when `backend.settings.allowedHosts` contains any of these entries, matched per whole comma-separated entry and case-insensitively:

    - `*`, `localhost`, `localhost.localdomain`, `ip6-localhost`, `127.0.0.1`, `0.0.0.0`, `[::ffff:127.0.0.1]`
    - the IPv6 loopback or unspecified address in any spelling (`[::1]`, `::1`, `[::]`, `[0:0:0:0:0:0:0:1]`)
    - a leading-dot form of any of these (`.localhost`, `.127.0.0.1`), which Django treats as matching the bare name too

    The check is a best-effort list of the names copy-pasted dev configs carry, not a proof that every entry is public: other 127.0.0.0/8 addresses and broad suffixes such as `.local` are not checked, so keep the list to your real hostnames. A hostname that merely contains one of them, such as `localhost.example.com`, is not affected (#1360).

    **Why.** The frontend nginx forwards any `Host`. With `*` Django accepts every `Host`; with a loopback entry any client that reaches the frontend Service directly (NodePort, LoadBalancer, or a host-less Ingress rule) can send `Host: localhost`. Either way the password-reset links Visiban emails and its cache keys can be poisoned. This closes the exposure for entries an operator adds, as the previous note did for the entries the chart appended.

    **Who is affected.** Only values files that list one of those entries. The chart's default and shipped values files do not. If yours does, `helm upgrade` stops before anything is applied, the running release keeps serving, and the error names the offending entries. Fix it one of two ways:

    - Remove the entry and list only your real hostname(s). For `kubectl port-forward`, send the real `Host` header instead of adding `localhost`.
    - If you knowingly need the entry, for example to browse the app through `kubectl port-forward`, or because a strict Ingress already rejects every other host, opt in explicitly: `--set backend.settings.allowUnsafeHosts=true`. The install and upgrade notes then print a warning that names the entries on every run. The opt-in is refused when `demo.enabled` is true, because a public demo has no reason to need it.

    **Why a hard fail and not a warning.** A warning shows only in Helm's install/upgrade notes, which GitOps tools (Argo CD, Flux) and `helm template | kubectl apply` never display. The chart already fails on an empty or placeholder `allowedHosts`, and the opt-in keeps this a one-flag change. Chart 1.1.0 appended `localhost`/`127.0.0.1` itself, so 1.1 values files had no reason to list them. Listing them was the port-forward workaround only in the 1.2.0 pre-releases (alpha.3 onward), so the fail mainly reaches pre-release installs and values files that use `*`.

!!! warning "Helm: give `externalDatabase.password` verbatim"
    The chart now percent-encodes the database username and password when it builds the connection URL, so a password containing `/` no longer breaks it. If you percent-encoded `externalDatabase.password` (or `postgresql.auth.password`) by hand to work around that, put the plain value back before `helm upgrade`. Otherwise it is encoded twice and authentication fails.

!!! warning "Helm values are now schema-validated — an unknown key fails the upgrade"
    Chart 0.4.0 ships `values.schema.json` with `additionalProperties: false` on the chart's own blocks. A values key the chart does not read (a typo, or a name from another chart's docs) now fails `helm upgrade` with a message naming the key and its path:

    ```
    Error: values don't meet the specifications of the schema(s) in the following chart(s):
    visiban:
    - at '/backend/settings': additional properties 'allowedHost' not allowed
    ```

    **This is not a regression in what the chart supports.** Such a key was never applied; it was silently ignored. The upgrade now stops instead.

    **What to do:** correct the spelling, or delete the key. To find them ahead of the upgrade, run the schema check without deploying anything:

    ```bash
    helm template visiban oci://ghcr.io/visiban/charts/visiban -f my-values.yaml >/dev/null
    ```

    Blocks handed to a subchart or to `toYaml` stay open and accept any key: `global`, `postgresql`, `valkey`, `ingress.annotations`, `backend.resources`, `frontend.resources`, `backend.securityContext.pod` / `.container`, `postgresql.securityContext.pod` / `.container` (chart 0.6.0, #1210), `frontend.securityContext.pod` / `.container` (chart 0.7.0, #1224).

!!! note "Helm: migrations now run in an init container, not a hook Job"
    Database migrations moved from a `pre-install`/`pre-upgrade` hook Job to a `migrate` init container on the backend `Deployment`, serialized across replicas by a PostgreSQL advisory lock (`manage.py migrate_with_lock`). This fixes a fresh `helm install` on the chart's default values, which the hook Job broke: Helm runs pre-install hooks before creating any release resource, so the hook tried to reach the bundled PostgreSQL Service before it existed.

    No values change is required; `helm upgrade` on an existing release picks this up automatically. What changes is how you **watch** an upgrade in progress: there is no longer a separate `visiban-migrate` Job to `kubectl logs`. See the [Zero-Downtime Upgrade Playbook](zero-downtime-upgrade.md#2-the-rolling-upgrade) for the new commands. Two new tunables, `backend.migrate.connectTimeout` (default 300s) and `backend.migrate.lockTimeout` (default 900s), replace anything you may have set for the old Job's `activeDeadlineSeconds`.

!!! note "Upload limits are now derived from one value"
    `backend.settings.maxUploadSizeBytes` (default 10 MB) now drives the application cap, the frontend nginx `client_max_body_size`, and the ingress `nginx.ingress.kubernetes.io/proxy-body-size` annotation — the last two with 10 MB of multipart-framing headroom.

    With only this change, all three resolve to exactly what 1.1 shipped at the chart defaults. The Trello import cap below raises the two transport limits to 35 MB; the application's attachment cap is unchanged. If you previously raised the limit, set `backend.settings.maxUploadSizeBytes` instead of editing the annotation and the nginx config separately; a hand-set `ingress.annotations` entry of the same name still overrides the derived one.

!!! note "Default transport body limit raised from 20 MB to 35 MB (Trello import)"
    1.2 adds a [Trello import](../features/trello-import.md) that accepts exports up to `IMPORT_MAX_SIZE_BYTES` (default 25 MB, Helm: `backend.settings.importMaxSizeBytes`). So those uploads reach Visiban instead of dying at the edge, the transport limits are now derived from the **larger** of `maxUploadSizeBytes` and `importMaxSizeBytes` plus 10 MB:

    - **Helm:** nginx `client_max_body_size` and the ingress `proxy-body-size` annotation go from `20M` to `35M` at the chart defaults.
    - **Docker Compose:** `nginx/app.conf.template` and `nginx/app-http.conf.template` now set `client_max_body_size 35M`.

    Attachment uploads are still capped at `MAX_UPLOAD_SIZE_BYTES` (10 MB) by the application, so this does not let larger attachments through. If you run your own reverse proxy in front of Visiban, raise its body limit to at least 35 MB for Trello imports to work; see [Import limits](configuration.md#import-limits).

!!! note "Service renamed: Redis → Valkey (container and Helm chart)"
    Visiban 1.2 replaces the Redis container with **Valkey** (the BSD-3-licensed, Linux Foundation fork of Redis). Valkey is wire-compatible with Redis 7+ — the RESP protocol is identical — so **no env var changes are required**.

    **What changes:**

    | Component | Before 1.2 | After 1.2 |
    |---|---|---|
    | Docker Compose service name | `redis` | `valkey` |
    | Docker image | `redis:7-alpine` | `valkey/valkey:8-alpine` |
    | Helm chart | `bitnami/redis` subchart | Built-in StatefulSet on `valkey/valkey:8-alpine` (see below) |
    | Helm values key | `redis:` | `valkey:` |
    | In-cluster service DNS | `<release>-redis-master:6379` | `<release>-valkey-primary:6379` |

    **What stays the same:**

    - `REDIS_URL`, `REDIS_CACHE_URL`, `REDIS_PASSWORD` — env var names are unchanged
    - `redis://` URL scheme — unchanged; Valkey speaks the same protocol
    - `externalRedis` Helm values key — unchanged for backward compatibility
    - `/api/health/readiness/` response field `"redis"` — unchanged (it is a published API contract)

    **No data migration required** — Valkey holds only ephemeral channel-layer and cache data (WebSocket group subscriptions and short-lived rate-limit keys). All of this is rebuilt automatically on startup. Redeploy:

    === "Docker Compose"

        ```bash
        docker compose -f docker-compose.prod.yml pull
        docker compose -f docker-compose.prod.yml up -d
        ```

        The old `redis` container is replaced by the new `valkey` container. Any in-flight WebSocket connections will reconnect automatically.

    === "Kubernetes / Helm"

        ```bash
        helm upgrade visiban helm/visiban -f my-values.yaml
        ```

        - From a 1.1 release, upgrade with your values file rather than `--reuse-values`, after translating its `redis:` block as described below (it is not a plain rename). `--reuse-values` starts from the previous release's stored values, which have none of the keys 1.2 added; the 1.2 templates fail to render against them (a `nil pointer` error). See "Helm: values key `redis` renamed to `valkey`" and "Helm: bundled Valkey is no longer the Bitnami subchart" below.
        - If you previously set `redis.enabled: false` and pointed `externalRedis.url` at an external Redis instance, the `externalRedis` key is unchanged, but the switch that turns the bundled cache off was renamed: set `valkey.enabled: false` (leaving `redis.enabled: false` also works, as a deprecated alias). See "Helm: values key `redis` renamed to `valkey`" below.
        - If you used the bundled subchart, the in-cluster service DNS changes from `<release>-redis-master:6379` to `<release>-valkey-primary:6379`. The Helm chart sets `REDIS_URL` automatically from the new service name, so no manual update is needed unless you overrode `REDIS_URL` in your values file.

!!! note "Helm: values key redis renamed to valkey"
    Chart 1.1 configured its bundled cache under a top-level `redis:` block (`enabled`, `auth`, `image`, `master`, `commonConfiguration`). Chart 1.2 renamed the block to `valkey:`. What this means for a 1.1 values file:

    - **`redis.enabled` still works, as a deprecated alias.** Setting `redis.enabled: false` turns the bundled Valkey off, and the backend uses `externalRedis.url` and `externalRedis.cacheUrl`, exactly as in 1.1. `redis.enabled: true` keeps the bundled Valkey. The `NOTES.txt` printed by `helm install` and `helm upgrade` carries a deprecation warning while `redis` is set. The alias is **deprecated in 1.2 and removed no earlier than 1.3**; switch to `valkey.enabled` now.
    - **Any other key under `redis` fails the render**: every `redis.*` key (`auth`, `image`, `master`, `architecture`, `commonConfiguration`, and so on). They configured the old Redis subchart and nothing reads them now, so ignoring them would silently drop a password or an image pin. The error names the rename. Move the settings you still need under `valkey:` (see `helm/visiban/values.yaml` for the supported keys); an external instance is configured with `externalRedis`.
    - **`redis.enabled: true` together with an explicit `valkey.enabled: false` fails the render** as a contradiction. Remove `redis.enabled`.
    - **`redis.enabled: false` wins over `valkey.enabled`**, both when `valkey.enabled` is left at its default and when you set it to `true` explicitly (as `values-prod.yaml` does). The chart cannot tell an untouched default from an explicit `true`, so check that a values file that sets both means what it says.

    **How to upgrade from 1.1.** Do not copy the `redis:` block over as `valkey:`. The keys differ, and a blind rename breaks the bundled Valkey. The mapping, derived from the 1.1 `values.yaml` and this chart's templates:

    | 1.1 `redis.` key | What to do in 1.2 |
    |---|---|
    | `enabled` | `valkey.enabled`, same meaning. With an external instance: `valkey.enabled: false` plus `externalRedis.url` and `externalRedis.cacheUrl`. If that is all you set, leaving `redis.enabled: false` also works (deprecated alias) |
    | `image.tag` (for example `"7.4.3"`) | **Drop it.** It is a Redis tag. `valkey/valkey:7.4.3` does not exist, so the pod would sit in `ImagePullBackOff`. The default is `valkey/valkey:8-alpine`; set `valkey.image.*` only to mirror or pin an official Valkey tag |
    | `master.persistence.enabled`, `.size`, `.storageClass` | `valkey.primary.persistence.*`. The name changed from `master` to `primary`; `valkey.master.*` is accepted by the schema and silently ignored |
    | `master.resources` | `valkey.primary.resources` |
    | `auth.enabled`, `auth.password` | `valkey.auth.enabled`, `valkey.auth.password`; turning auth on needs exactly one password source |
    | `auth.existingSecret`, `auth.existingSecretPasswordKey` | `valkey.auth.existingSecret`, `valkey.auth.existingSecretPasswordKey`. The Bitnami default key was `redis-password` and this chart's default is `valkey-password`, so when you keep an existing Secret set `valkey.auth.existingSecretPasswordKey: redis-password` |
    | `architecture` | Drop it (`standalone` is the only supported value; `replication` fails the render) |
    | `commonConfiguration` | Drop it unless you customized it; the default in `valkey.commonConfiguration` already enables AOF and disables RDB |
    | any other key | No equivalent. Drop it |

    Then upgrade with the edited file, without `--reuse-values`:

    ```bash
    helm upgrade visiban helm/visiban -f my-values.yaml
    ```

    `--reuse-values` does not work here: it starts from the previous release's stored values, so keys that 1.2 added are missing and the render fails with a `nil pointer` error before the chart's own checks run. On Helm 3.14 or later, `--reset-then-reuse-values` starts from this chart's defaults but re-applies the previous release's values, which still include the old `redis` keys. We have not run a real `helm upgrade` from a 1.1 release for either flag; the chart's render checks cover the values-file route.

!!! note "Helm: backend.email.backend now defaults to empty"
    Chart 1.1 defaulted `backend.email.backend` to `"smtp"`. Chart 1.2 defaults it to `""`, which leaves `EMAIL_BACKEND` unset so the backend reads email settings from the `EMAIL_*` variables **or** from **Site admin → Email**, whichever the admin selects.

    **A 1.1 values file keeps working.** If it sets `backend.email.host`, `user` and `password` but not `backend`, the chart still wires `EMAIL_HOST_PASSWORD` (from the `email-password` key, or from `backend.email.existingSecret`), so SMTP authentication continues after `helm upgrade`. No change is needed. If you supply your own `secret.existingSecret`, it must contain an `email-password` key (or the key named by `backend.email.passwordKey`) whenever `host` is set, as it already did for `backend: smtp`.

    **Pinning is optional.** Set `backend.email.backend: smtp` explicitly only if you want env-only email: it sets `EMAIL_BACKEND`, which **disables** the Site admin → Email page. With `backend` empty and `host` empty, no SMTP password is rendered and email is configured from the admin page.

!!! note "Helm: optional password for the bundled Valkey"
    The bundled Valkey can now require a password (#1211). **Nothing changes unless you turn it on**: `valkey.auth.enabled` stays `false` by default, so an existing install renders the same workloads after `helm upgrade`. Only a comment in the Valkey ConfigMap changes, and nothing restarts. Without a password, access to Valkey is restricted only by the chart's NetworkPolicy (`networkPolicy.enabled`, off by default). We recommend turning auth on, especially on a shared cluster.

    To turn it on, set `valkey.auth.enabled=true` and exactly one of `valkey.auth.password` or `valkey.auth.existingSecret`. The full steps are in [Valkey password](../getting-started/kubernetes.md#valkey-password). The upgrade that turns it on restarts Valkey and the backend together. As on any Valkey restart, open WebSocket connections reconnect once and cached values are rebuilt. A later password rotation does not restart them on its own; run `kubectl rollout restart` on both, as described there.

!!! note "Helm: external Valkey/Redis password from a Secret"
    A password-protected external Valkey or Redis can now take its password from a Secret (`externalRedis.existingSecret`, #1361) instead of from `externalRedis.url`, where the chart rendered it as a plain environment value. **Nothing changes unless you set it**: a password embedded in `externalRedis.url` and `externalRedis.cacheUrl` keeps working exactly as before, and the rendered manifests are unchanged. To move the password into a Secret, see [Password for an external Valkey or Redis](../getting-started/kubernetes.md#password-for-an-external-valkey-or-redis).

!!! note "Helm: bundled Valkey is no longer the Bitnami subchart"
    Chart 0.5.0 runs the bundled Valkey as the chart's own StatefulSet on the official `valkey/valkey:8-alpine` image (the same major as `docker-compose.prod.yml`) instead of the Bitnami `valkey` subchart. That subchart defaulted to `bitnami/valkey:latest` (Bitnami no longer publishes versioned tags), so a pod reschedule could move an install to a different Valkey major with no diff (#1200).

    **What stays the same:** the Service name `<release>-valkey-primary`, so `REDIS_URL` and `REDIS_CACHE_URL` do not change; `valkey.enabled`; `externalRedis`; and the NetworkPolicy rule that admits only the backend, scheduler and demo-seed pods to port 6379.

    **What `helm upgrade` does:** Helm creates a new StatefulSet, `<release>-valkey`, re-points the `<release>-valkey-primary` Service at it, and deletes the subchart's StatefulSet `<release>-valkey-primary`, its headless Service, ConfigMaps, ServiceAccount and PodDisruptionBudget. The new name is deliberate: a StatefulSet's selector, service name and volume templates cannot change in place. Upgrading straight from the 1.1 chart (`bitnami/redis` subchart) works the same way.

    **Data:** none that matters. Valkey holds only the real-time (Channels) layer and the Django cache (no sessions, no job queue), and the chart ran it without persistence. Open WebSocket connections reconnect once, cached settings are re-read from the database, and rate-limit and login-lockout counters restart from zero. No backup or migration step is needed.

    **If you enabled Valkey (or Redis) persistence**, the old claim is left behind, as Kubernetes does for every StatefulSet volume. It holds only rebuildable data; delete it once the upgrade is healthy:

    ```bash
    kubectl -n <namespace> get pvc | grep -E 'valkey-data|redis-data'
    kubectl -n <namespace> delete pvc valkey-data-<release>-valkey-primary-0
    ```

    **Values that no longer apply.** The chart now reads `valkey.enabled`, `valkey.image.repository`, `valkey.image.tag`, `valkey.image.pullPolicy`, `valkey.primary.persistence.enabled`, `.size`, `.storageClass`, `valkey.primary.resources` and `valkey.commonConfiguration`. Leftover subchart settings that would change what runs if they were ignored make the upgrade **fail with an explanation** instead:

    | Value | Why it is refused | What to do |
    |---|---|---|
    | `valkey.architecture: replication` | The backend only ever used the primary; the replicas did nothing | Remove it, or use `externalRedis` |
    | `valkey.auth.enabled: true` with no `valkey.auth.password` or `valkey.auth.existingSecret` | A password is required to turn auth on. This setting was refused outright before #1211, because `REDIS_URL` carried no password | Set one password source (see "Helm: optional password for the bundled Valkey" above), or remove the setting |
    | A `bitnami/*` `valkey.image.repository`, or an empty or `latest` `valkey.image.tag` | A Bitnami image does not start under the new configuration, and `latest` is the drift this change removes | `--set valkey.image.repository=valkey/valkey --set valkey.image.tag=8-alpine` |
    | A `valkey.image.registry` other than Docker Hub | The chart no longer reads the key, so the image would silently come from Docker Hub | Drop it (`--set valkey.image.registry=null`) and put the mirror in `valkey.image.repository` |

    A Docker Hub `valkey.image.registry` (`docker.io`, `registry-1.docker.io`) is accepted and ignored, because the official image lives there too.

    **Upgrade with your values file, not `--reuse-values`,** which carries forward an earlier chart's image defaults and lacks the keys this chart added, so the render stops:

    ```bash
    helm upgrade visiban helm/visiban -f my-values.yaml
    ```

    On Helm 3.14 or later, `--reset-then-reuse-values` starts from this chart's defaults and re-applies the values you set yourself; we did not test it against a live release. Keep any `valkey.image.*` you set on an official `valkey/valkey` tag, as in the table above.

    Every other Bitnami-only key (for example `valkey.primary.resourcesPreset`, `valkey.primary.podLabels`, `valkey.networkPolicy.*`, `valkey.metrics.*`) is accepted and ignored. Check what your values file sets before upgrading:

    ```bash
    helm get values <release> -n <namespace> | yq '.valkey'
    ```

    **Rolling back** with `helm rollback` to a pre-0.5.0 revision recreates the subchart's StatefulSet; a persistence claim you have not deleted is reattached.

!!! warning "Helm: backend and PostgreSQL pods now run hardened, like Valkey (chart 0.6.0)"
    Chart 0.6.0 brings the backend Deployment (its `migrate`, `collectstatic` and `bootstrap` init containers included) and the bundled PostgreSQL StatefulSet up to the same hardening the bundled Valkey StatefulSet has run with since chart 0.5.0 (#1200): a non-root user, `seccompProfile: RuntimeDefault`, `allowPrivilegeEscalation: false`, a **read-only root filesystem**, every Linux capability dropped, and no mounted ServiceAccount token (#1210). See [Pod security](../getting-started/kubernetes.md#pod-security) for the full list and the values that control it.

    **This is a default change for existing installs, not an opt-in.** A `helm upgrade` to chart 0.6.0 replaces every backend and PostgreSQL pod with one running under the new `securityContext`. No values change is required to pick it up.

    **What could break** under a read-only root filesystem: a custom backend image that writes anywhere but `/tmp`, `STATIC_ROOT` (`/app/staticfiles`) or the already-mounted media/admin-password volumes, or a custom PostgreSQL image that writes anywhere but `PGDATA`, `/var/run/postgresql` or `/tmp`. The stock images are fine: the chart's `scripts/helm-install-drill.sh` and `scripts/helm-netpol-drill.sh` boot both hardened pods on a real cluster. Verify an overridden `backend.image` or `postgresql.image` on staging first.

    **If your image cannot run under this hardening**, relax just the field that conflicts rather than disabling the whole block. For example, to keep a writable root filesystem on a custom PostgreSQL image:

    ```bash
    helm upgrade visiban helm/visiban -f my-values.yaml \
      --set postgresql.securityContext.container.readOnlyRootFilesystem=false
    ```

    Helm deep-merges nested maps, so a single-leaf `--set` like this one (or a `-f` file that sets only `readOnlyRootFilesystem`) keeps the chart's other defaults (`allowPrivilegeEscalation`, `capabilities.drop`). To remove a key the chart sets, set it to `null` explicitly (`--set postgresql.securityContext.container.foo=null`); omitting it leaves the chart default in place.

!!! warning "Helm: frontend (nginx) pod now runs hardened, and listens on 8080 internally (chart 0.7.0)"
    Chart 0.7.0 brings the frontend (nginx) Deployment up to the same hardening the bundled Valkey StatefulSet (#1200) and the backend/PostgreSQL pods (#1210) already run with: a non-root user, `seccompProfile: RuntimeDefault`, `allowPrivilegeEscalation: false`, a **read-only root filesystem**, every Linux capability dropped, and no mounted ServiceAccount token (#1224). See [Pod security](../getting-started/kubernetes.md#pod-security) for the full list and the values that control it.

    **This is a default change for existing installs, not an opt-in.** A `helm upgrade` to chart 0.7.0 replaces the frontend pod with one running under the new `securityContext`. No values change is required to pick it up.

    **The frontend container's internal listen port also changes, from 80 to 8080.** A non-root user cannot bind a port below 1024 without `CAP_NET_BIND_SERVICE`, and that capability cannot actually be used here (see the note in [Pod security](../getting-started/kubernetes.md#pod-security)), so nginx now listens on the non-privileged 8080 instead.

    - **The frontend Service's own port is unchanged** (`frontend.service.port`, `80` by default). It targets the container by its named `http` port, which moves with it automatically, so `helm install`/`helm upgrade`, `kubectl port-forward svc/<release>-visiban-frontend`, and the Ingress all need no changes.
    - **Direct pod port-forwards change:** a `kubectl port-forward <frontend-pod-name> 8080:80` run directly against the pod (bypassing the Service) must become `8080:8080`. The NOTES printed after `helm install`/`helm upgrade` already show the updated command, but a script or shell alias built from an older NOTES output needs updating by hand.

    **What could break:** a custom frontend image not built on `nginx:1.30-alpine`, or one that writes anywhere but `/var/cache/nginx`, `/run` or `/tmp`, may fail under a read-only root filesystem or lack the `101:101` `nginx` user/group this chart defaults to. Verify an overridden `frontend.image` on staging first.

    **If your image cannot run under this hardening**, relax just the field that conflicts. For example, to keep a writable root filesystem on a custom frontend image:

    ```bash
    helm upgrade visiban helm/visiban -f my-values.yaml \
      --set frontend.securityContext.container.readOnlyRootFilesystem=false
    ```

    As with `backend.securityContext` and `postgresql.securityContext`, Helm deep-merges nested maps, so a single-leaf `--set` keeps the chart's other `frontend.securityContext.container` defaults in place.

!!! note "Frontend image default nginx config: response headers aligned with the bundled templates"
    The frontend image's default server config (`frontend/nginx.default.conf`, installed as `/etc/nginx/conf.d/default.conf`) sends the same `Content-Security-Policy`, `X-Frame-Options: DENY` and `X-Content-Type-Options: nosniff` headers as `nginx/app.conf.template`, `nginx/app-http.conf.template` and the Helm chart's frontend ConfigMap. It serves only the static files (no `/api/` or `/ws/` proxying), and its `connect-src` is `'self'` only.

    You cannot mount the bundled templates over it as they are: they contain a literal `${DOMAIN}` that needs `envsubst`, listen on port 80 (the image runs as a non-root user on 8080), and proxy to an upstream named `backend` that only resolves under Compose. To name your hostname for the WebSocket or to proxy `/api/` and `/ws/`, copy a template and adapt the port, domain and upstream, or use the Helm chart's rendered frontend ConfigMap `nginx.conf` (already on 8080). Mount the result over `/etc/nginx/conf.d/default.conf`.

!!! warning "Frontend image now runs as non-root and listens on 8080; reset the dev `node_modules` volume"
    The `ghcr.io/visiban/visiban/frontend` image (and `frontend/Dockerfile.prod`) now runs as the non-root `nginx` user and nginx listens on **8080** instead of 80.

    - **Direct `docker run` users** must publish the new container port: `docker run -p 80:8080 ghcr.io/visiban/visiban/frontend:<tag>`. The old `-p 80:80` mapping no longer reaches nginx.
    - **Production Compose and the Helm chart are unaffected.** Production Compose only copies the static files out of the image and serves them from the stock `nginx` service on 80/443, and the chart already used 8080 (see the chart 0.7.0 note above).
    - **Development Compose checkouts must reset the frontend volume.** The dev frontend now runs as the `node` user (uid 1000). An existing checkout keeps a root-owned anonymous `/app/node_modules` volume, so the dev command (`rm -rf /app/node_modules/.vite && npm run dev`) fails and the dev server never starts. Recreate it with `docker compose down -v`, or `docker compose up --build --renew-anon-volumes` (`down -v` also deletes the database volume; the second command only renews the anonymous volumes). On Linux hosts whose user is not uid 1000, the `./frontend:/app` bind mount may also need to be writable by uid 1000.

!!! note "Scheduled jobs are new in 1.2 — off by default"
    1.2 adds a scheduler for `notify_due_soon`, `notify_stale_cards`, `prune_board_events` and the new `prune_notifications`: an opt-in `scheduler` service (Compose profile `scheduler`) in `docker-compose.prod.yml`, and `scheduledJobs` CronJobs in the Helm chart. **Neither is on after an upgrade**, and no data is pruned until you enable a prune job yourself.

    - If you **already schedule these commands from host cron**, either keep doing that or switch to the shipped scheduler. Do not do both: two notification scans started in the same minute can notify a user twice. Remove the cron line before you enable the shipped job.
    - If you **never scheduled them**, users who turned on due-date or staleness notifications have received nothing. Enable the scheduler to fix that.
    - `NOTIFICATION_RETENTION_DAYS` (default 90, minimum 14) is new. It has no effect until `prune_notifications` is scheduled. Preview the first run with `python manage.py prune_notifications --dry-run`.

    See [Scheduled Jobs](scheduled-jobs.md).

!!! note "Data integrity check — cards pointing at another board's column/swimlane"
    1.2 closes a security hole where `PATCH`/`PUT .../cards/{id}/` accepted a `column` or `swimlane` id from a different board. That silently detached the card from both boards' `/full/` views and skipped WIP/weight enforcement and the `CardMovement` audit trail (see the changelog security entry for this release). The API now rejects such requests with `400`, but rows written before upgrading are not fixed automatically.

    Run the new read-only management command after upgrading to find any already-corrupted cards:

    ```bash
    docker compose -f docker-compose.prod.yml run --rm backend \
      python manage.py find_cross_board_cards
    ```

    It lists every card whose `column.board_id` or `swimlane.board_id` does not match the card's own `board_id`. It makes no changes. Repair each reported card manually (move it back to a column/swimlane on its own board via the API or admin, or archive it), since the correct destination cannot be inferred automatically.

!!! warning "`APP_VERSION` is now required in `.env` — no more silent `latest` fallback"
    `docker-compose.prod.yml` used to resolve `${APP_VERSION:-latest}` on the `backend`, `backend-init`, `scheduler` and `frontend-build` services when `.env` did not set `APP_VERSION`. 1.2 fails closed instead (`${APP_VERSION:?APP_VERSION must be set in .env — see .env.example}`), like `DB_PASSWORD`/`REDIS_PASSWORD`/`DOMAIN`. This closes the gap TruePPM's audit named (#1074): the documented production path pulled a mutable tag that could not be verified or rolled back. Release images are content-addressed by digest, and since 1.2 each one is cosign-signed and carries a CycloneDX SBOM attestation against that digest (#1153); see [Verifying release images](image-verification.md).

    **If your `.env` already sets `APP_VERSION`** — the documented path, since `.env.example` has always shipped one — this changes nothing; `docker compose pull`/`up` resolve to the exact same tag as before. `GET /api/v1/version/` now always returns bare semver (`1.2.0`) even when `APP_VERSION=v1.2.0` (#1174). Previously it echoed `APP_VERSION` verbatim, so a `v`-pinned install got `v1.1.0` back. A script comparing the endpoint's response to `$APP_VERSION` should strip a leading `v` before comparing.

    **If your `.env` does not set `APP_VERSION`** (a hand-rolled `.env` that skipped this line, or one where it was later removed), `docker compose pull`/`up -d` and `init-prod.sh` now fail immediately with a message telling you to set it, instead of silently resolving to whatever `latest` currently points at. Add the line before upgrading:

    ```bash
    echo "APP_VERSION=v1.2.0" >> .env   # pin to the release you are deploying
    ```

    A scheduled CI job (`check-release-images`) now also runs on every scheduled CI pipeline to verify that the newest released `backend`/`frontend` image tag is still pullable from both the GitLab registry and GHCR; see [Container image retention](container-image-retention.md). How often that actually is depends on the project's configured pipeline schedule(s), not on this code.

!!! note "`TLS_MODE=selfsigned` no longer sends a 2-year HSTS header"
    The bundled `nginx/app.conf.template` used to hardcode `Strict-Transport-Security: max-age=63072000; includeSubDomains` for **both** `TLS_MODE=letsencrypt` and `TLS_MODE=selfsigned`, contradicting the docs (which have always said selfsigned disables HSTS by default) and ignoring an operator-set `SECURE_HSTS_SECONDS`. `init-prod.sh` now renders the header itself from `SECURE_HSTS_SECONDS`, and nginx hides Django's own copy of the header on every proxied path so exactly one is ever sent (#1201).

    **What changes for an existing install:**

    - **`TLS_MODE=letsencrypt`** — no change if you don't set `SECURE_HSTS_SECONDS`: the header still defaults to 2 years with `includeSubDomains`. If you already set `SECURE_HSTS_SECONDS` in `.env`, nginx now actually honors it (previously it was silently ignored in favor of the hardcoded 2-year value).
    - **`TLS_MODE=selfsigned`** — the 2-year header is **removed**; no `Strict-Transport-Security` header is sent by default. This is the intended fix, not a regression. Browsers only enforce HSTS on a connection they already trust, so the practical effect was limited to operators who manually trust the self-signed cert (a common staging setup). Those browsers were being pinned to HTTPS for two years, including on all subdomains, with no documented way to back out early. Set `SECURE_HSTS_SECONDS` explicitly in `.env` if you want the header on a selfsigned deployment anyway.

    **This step is required, not optional.** After upgrading, re-run `./init-prod.sh` to re-render `nginx/active.conf.template`, then `docker compose -f docker-compose.prod.yml up -d --force-recreate nginx`. A plain `up -d`/`pull` does not notice that the bind-mounted nginx config content changed, so nginx keeps running whatever it already had on disk from before the upgrade.

    If you skip it, both problems persist silently: nginx keeps its **old** rendered config, with the hardcoded `max-age=63072000` line on both modes and none of the new `proxy_hide_header Strict-Transport-Security` lines.

    - `TLS_MODE=selfsigned` keeps sending the 2-year header.
    - Every proxied path (`/api/`, `/admin/`, `/media/`, etc.) sends two `Strict-Transport-Security` headers (nginx's and Django's), which per RFC 6797 §8.1 makes browsers ignore HSTS on those paths.

    Pulling new images has no effect: nginx's config is a bind-mounted file that `init-prod.sh` renders once on the host, not part of the nginx image.

!!! note "12-character password minimum now applies to every password-set path"
    1.2 raises Django's `MinimumLengthValidator` from its default of 8 to 12 characters (`PASSWORD_MIN_LENGTH` in `visiban/settings.py`), so the 12-character policy that the in-app change-password form and the admin "create user" form already enforced now also applies to self-registration, invite-link registration, the password-reset link, `POST /api/v1/auth/password/change/`, the Django admin's set-password form, and the interactive `createsuperuser` / `changepassword` management commands (#1258). It is not configurable. **No one is locked out:** the rule is checked only when a password is *set*, so existing accounts with a shorter password keep logging in and are asked for 12+ characters only the next time they change it. No migration is involved.

!!! note "Startup checks guard the `changepassword` and `createsuperuser` overrides"
    Visiban replaces Django's `changepassword` and `createsuperuser` commands with its own (`operator_commands`) so operator password changes revoke credentials and are written to the admin action log. A settings include that replaces `INSTALLED_APPS` and drops the app now fails `manage.py check` with `accounts.E008` (`changepassword`) or `accounts.E009` (`createsuperuser`) (#1801, #1824). Fix the `INSTALLED_APPS` order rather than silencing the check; if you must, each ID can be listed in `SILENCED_SYSTEM_CHECKS` independently (environment variable `SILENCED_SYSTEM_CHECKS`; Helm: `backend.settings.silencedSystemChecks`). 1.2.0-beta.3 used `accounts.E008` for both overrides, so if you listed `accounts.E008` in `SILENCED_SYSTEM_CHECKS` to waive a replaced `createsuperuser` override, `accounts.E009` now fires and blocks startup until you add it to `SILENCED_SYSTEM_CHECKS` as well.

!!! warning "`POST /api/v1/auth/password/change/` now requires `old_password`"
    This dj-rest-auth endpoint previously changed the password for any authenticated caller without checking the current one (#1257). Any script or integration that calls it must now send `old_password`; requests without it return `400`. The endpoint also now clears a pending forced password change on success (#1259). The Visiban web app does not use this endpoint and is unaffected. See [Authentication API](../api/authentication.md#post-apiv1authpasswordchange).

!!! warning "Column and swimlane `reorder/` now require the board's full `order` list"
    In 1.1, `POST /api/v1/boards/{id}/columns/reorder/` and `.../swimlanes/reorder/` read `order` with a default of an empty list, so a missing or partial `order` was a `200` no-op, a partial apply, or (columns) a `500` from a `unique_together(board, position)` collision.

    Since 1.2 (#1302), `order` must be exactly the board's current column (or swimlane) IDs: every one once, no duplicates, and no ID from another board. These return `400` with a body such as `{"order": ["order must contain exactly this board's column IDs, no more and no fewer."]}`, and nothing is changed:

    - a missing or partial `order`
    - a duplicate or foreign ID, or a non-integer entry
    - an empty list on a board that has columns (or swimlanes)

    An empty `order` is accepted only when the board has none of that resource. Any script or integration that sends a partial or empty `order` must now `GET` the board's current IDs and send the complete list in the new order. The Visiban web app already sends the full list and is unaffected. See [Columns API](../api/boards.md#post-apiv1boardsidcolumnsreorder) and [Swimlanes API](../api/boards.md#post-apiv1boardsidswimlanesreorder).

!!! warning "`PATCH`/`PUT` can no longer change `position`"
    Since 1.2, a `PATCH` or `PUT` on a card, column, or swimlane that changes `position` returns `400` instead of silently applying it (#1275), and so does a `PATCH` on a checklist item (#1292). The old behavior bypassed the WIP and weight limits, the card movement audit trail, and the reorder broadcast, which only the dedicated endpoints evaluate. A request that echoes the current `position` back unchanged (for example a full-object round-trip) is still accepted.

    Scripts that reorder this way must switch to:

    - `POST .../cards/{id}/move/` for cards
    - `POST .../columns/reorder/` or `POST .../swimlanes/reorder/` for columns and swimlanes
    - `POST .../cards/{id}/checklist/reorder/` for checklist items

    See the [Columns API](../api/boards.md#columns), the [Swimlanes API](../api/boards.md#swimlanes), and the [checklist item reference](../api/cards.md).

!!! warning "Share links with no recorded enabling admin must be turned on again"
    From 1.2 a board's public share link records the board admin who enabled it, and lasts only while that account is active and still an admin of the board (#1865). A link enabled before the enabler was recorded (for example under 1.1, or 1.2.0-beta.3 and earlier) has no recorded admin, so from the upgrade on it no longer opens: visitors get `404 Not Found` and the same "This board is no longer shared" page as for a link that was turned off (#1939). No admin is filled in for these links at upgrade. The **Sharing** tab shows sharing as off on such a board (and `share_link_active` reads `false`), and the first time the old link is opened it is also cleared from the board.

    **To restore public sharing on such a board**, a board admin opens **Board Settings → Sharing** and turns **Enable public share link** on. This creates a new link recorded against that admin and shows it once; send the new URL to anyone who needs it. The previous URL does not come back. (**Rotate link** also creates a new link, but the tab offers it only for an active link, which such a board does not have.) API clients call `POST /api/v1/boards/{id}/share/`, which creates a new link whether or not one is set.

    The same applies to a link that a backend pod still on the previous version creates or re-enables during a rolling upgrade: it records no admin, so turn it on again once every pod runs 1.2.

    To list the boards whose link has no recorded admin (after migrating):

    ```bash
    docker compose -f docker-compose.prod.yml run --rm backend \
      python manage.py shell -c "
    from boards.models import Board
    boards = Board.objects.filter(share_token__isnull=False, share_enabled_by__isnull=True)
    for pk, name in boards.order_by('pk').values_list('pk', 'name'):
        print(pk, name)
    "
    ```

!!! note "Public share links are now looked up by a hash of their token"
    Board share links are now resolved by a SHA-256 hash of the share token, as invite links already are (#1880). Migrations `boards/0087`–`0089` add the hash column, fill it in for every existing share link, and build its unique index concurrently. This change needs no action for links created before the upgrade (but see the note above on links enabled before the enabler was recorded).

    During a rolling upgrade, a backend pod still on the previous version writes the token without its hash. A share link that such a pod creates, regenerates or re-enables after migration `0088` has run answers `404 Not Found`, and so does the link it replaced, until a board admin regenerates it under **Board Settings → Sharing**. A link such a pod revokes stays revoked.

!!! note "The share link is shown once; `share_token` on board reads is deprecated"
    From 1.2 the **Sharing** tab shows a board's public link only once, right after it is created, and offers **Rotate link** for a link created earlier (#1935). This needs no action: links that record the admin who enabled them keep working (a link enabled before the enabler was recorded must be turned on again; see the note above).

    For API clients, `share_token` on `GET /api/v1/boards/{id}/full/` is **deprecated** and will be removed in 2.0. It is still returned in 1.2, except that a link with no recorded admin reads as no link (`null`). Read the token from the `POST /api/v1/boards/{id}/share/` response instead, and use the new `share_link_active` field to tell whether a link is set. See the [Boards API](../api/boards.md#get-apiv1boardsidfull).

### Upgrading to 1.1.x

!!! warning "Removed env-var aliases — rename before upgrading"
    Two deprecated environment variable aliases were **removed** in 1.1. If you still set the old names, OIDC is deactivated and email verification has no effect:

    | Old name (removed) | Canonical name (use this) |
    |---|---|
    | `OIDC_SECRET` | `OIDC_CLIENT_SECRET` |
    | `ACCOUNT_EMAIL_VERIFICATION` | `EMAIL_VERIFICATION` |

    Before upgrading, search your `.env` file and any CI/CD secret stores for the old names and rename them. They are no longer read, so SSO or email verification stops working **silently**. Do not count on a startup warning:

    - **1.1.x** raises only a Python `DeprecationWarning`, which Python hides by default, so nothing appears in the container log.
    - **From 1.2**, setting either name logs a visible startup warning: `OIDC_SECRET is no longer read and has no effect; replace it with OIDC_CLIENT_SECRET` (and the same for `ACCOUNT_EMAIL_VERIFICATION`).

    If neither alias appears anywhere in your config, no action is required.

!!! note "Card density migration — existing boards default to Dense"
    In 1.1, a per-board **Card density** setting (Comfortable / Standard / Dense) replaces the per-user per-field hide toggles. Existing boards migrate to **Dense**, which reproduces the pre-1.1 card layout. New boards default to **Comfortable**.

    The old per-user preferences (`hideLabels`, `hideDueDate`, `hideAssignee`, `hidePriority`, `hideLastMoved`) in `localStorage` are ignored after the upgrade, not migrated. Board admins can change the density from **Board Settings → Display**.

!!! warning "Breaking change — Valkey authentication is now required in production"
    `docker-compose.prod.yml` now starts Valkey with `--requirepass` and builds `REDIS_URL` and `REDIS_CACHE_URL` with the password. **The stack fails to start if `REDIS_PASSWORD` is not set in your `.env`.** Add it before running `docker compose -f docker-compose.prod.yml up`:

    ```bash
    # Generate a strong random password and insert it into .env
    sed -i "s|^REDIS_PASSWORD=.*|REDIS_PASSWORD=$(openssl rand -hex 32)|" .env
    ```

    Or generate a value manually and add it:

    ```bash
    openssl rand -hex 32   # hex, not base64: a "/" in the password breaks the redis:// URL
    # Copy the output, then add to .env:
    REDIS_PASSWORD=<generated value>
    ```

    Existing deployments that used the default unauthenticated Valkey (or Redis) keep working after you set this variable. Valkey data is ephemeral (only WebSocket channel state and short-lived cache keys), so no data migration is required.

!!! note "Migration window — GIN trigram indexes (`boards/0030`)"
    Migration `boards/0030` creates two `pg_trgm` GIN trigram indexes (`card_title_trgm_idx`, `card_desc_trgm_idx`) on the `cards` table using `CREATE INDEX` (not `CREATE INDEX CONCURRENTLY`). A standard index build takes a `SHARE` lock on the table for the duration of the build, blocking writes to `cards`. It takes seconds for most self-hosted deployments; with **millions of cards** it can cause a brief write outage on board operations.

    **If you have a large `cards` table and need zero-downtime index creation**, pre-create the indexes before running `migrate`:

    ```sql
    CREATE EXTENSION IF NOT EXISTS pg_trgm;
    CREATE INDEX CONCURRENTLY IF NOT EXISTS card_title_trgm_idx
      ON cards USING gin (title gin_trgm_ops);
    CREATE INDEX CONCURRENTLY IF NOT EXISTS card_desc_trgm_idx
      ON cards USING gin (description gin_trgm_ops);
    ```

    Run each statement on its own: `CREATE INDEX CONCURRENTLY` cannot run inside a transaction block, so do not wrap them in `BEGIN`/`COMMIT` and do not run the file with `psql -1` / `--single-transaction`, which breaks it (plain `psql` runs each statement separately by default). The index names must match exactly, or the migration will not find them and will build duplicates.

    If a `CREATE INDEX CONCURRENTLY` fails or is canceled, PostgreSQL leaves an `INVALID` index under that name, and the migration's `IF NOT EXISTS` then skips it by name, so card search silently loses its index. Check `\d cards` for `INVALID`, run `DROP INDEX card_title_trgm_idx;` (or `DROP INDEX card_desc_trgm_idx;`), and re-run the statement.

    Then run `python manage.py migrate` as normal. The migration's `CREATE INDEX IF NOT EXISTS` finds indexes with these exact names and skips creation.

!!! warning "Pre-1.0 installs upgrading directly to 1.1 — `groups/0003_placeholder`"
    If your database was created from any pre-1.0 release **and you upgrade directly to 1.1.x without first running 1.0.x**, apply the `groups/0003_placeholder` reconciliation step from [Upgrading to 1.0.0](#upgrading-to-100) below before `manage.py migrate`. Without it, Django's `InconsistentMigrationHistory` check aborts the upgrade and the schema is not advanced.

    Equivalent management-command form (run inside the backend container):

    ```bash
    docker compose -f docker-compose.prod.yml run --rm backend \
      python manage.py migrate groups 0003_placeholder --fake
    ```

    Instances that already ran 1.0.x are unaffected: the row is already in `django_migrations`.

!!! warning "Irreversible migration — `boards/0050` (BoardExportLog audit table)"
    Migration `boards/0050` creates the `BoardExportLog` table, which records who ran a board export, the format, the row count, and the role the actor held at export time. The table is permanent audit storage and the migration has **no safe reverse**: rolling it back drops the table and destroys the audit history.

    Take a database backup before applying `boards/0050` if you need a rollback path. Reverting the migration cannot recover audit rows; only a restore can.

!!! note "Migration window — column name deduplication (`boards/0043`)"
    Migration `boards/0043` adds a unique constraint on `(board, name)` for columns. Before applying it, a Python loop deduplicates existing column names within each board (e.g. renaming a second "Done" column to "Done (2)"). With a very large number of boards and columns the loop can take several seconds, and the `ADD CONSTRAINT` then takes a brief table lock to build the unique index.

    **If you have many thousands of columns**, run the deduplication ahead of the migration window as a one-off command before upgrading:

    ```bash
    docker compose -f docker-compose.prod.yml run --rm backend \
      python manage.py shell -c "
    from boards.models import Column
    from django.db.models import Count
    for board_id in Column.objects.values_list('board_id', flat=True).distinct():
        seen = {}
        for col in Column.objects.filter(board_id=board_id).order_by('position'):
            base = col.name
            if base in seen:
                seen[base] += 1
                col.name = f'{base} ({seen[base]})'
                col.save(update_fields=['name'])
            else:
                seen[base] = 1
    print('Done')
    "
    ```

    Afterward `boards/0043` finds no duplicates and the constraint add completes quickly.

### Upgrading to 1.0.0

!!! warning "Required pre-deploy step for any instance that ran a pre-1.0 beta"
    If your database was created from any pre-1.0 release (including any release candidate), you **must** run the following SQL against your database **before** running `manage.py migrate` or starting the 1.0 backend container:

    ```sql
    INSERT INTO django_migrations (app, name, applied)
    VALUES ('groups', '0003_placeholder', NOW())
    ON CONFLICT DO NOTHING;
    ```

    **Why:** Migration `groups/0003_placeholder` was added to the 1.0 release to fill a gap in the `groups` migration sequence. Because `groups/0004` was already applied in pre-1.0 releases, Django's startup check (`InconsistentMigrationHistory`) will prevent `manage.py migrate` from running if `0003` is not already marked applied. The SQL above registers it as applied so Django accepts the history as consistent. The migration itself is a no-op — it contains no schema changes.

    Fresh installs (where no pre-1.0 migrations have ever been applied) are not affected.

!!! warning "Maintenance window required for groups/0012 (plaintext token column drop)"
    Migration `groups/0012` drops the `token` column from the `groupinvitelinks` table. This column was replaced by `token_hash` + `prefix` in migrations `0010`/`0011`. All invite link lookups have read `token_hash` exclusively since that point (#605).

    Because this is a column drop, it is **irreversible** — if you apply this migration and need to roll back, you must restore from a backup.

    **Required upgrade procedure for instances running a version prior to `groups/0012`:**

    1. Stop all backend container(s) before running migrations — the old code references `token` at the ORM level; running it against the post-0012 schema will cause startup errors.
    2. Run `python manage.py migrate`.
    3. Start backend container(s) with the new image.

    Instances that are already on a release that includes `groups/0012` are not affected.

!!! warning "Maintenance window required for boards/0005 (Customer → Swimlane rename)"
    Migration `boards/0005` renames the `customers` table to `swimlanes` and renames four columns (`customer_id`, `from_customer_id`, `to_customer_id`) to their `swimlane` equivalents. This is a **single-step rename** — there is no intermediate schema state where both the old code (reading `customer`) and the new code (reading `swimlane`) can run simultaneously.

    **Required upgrade procedure for pre-1.0 instances:**

    1. Stop all backend container(s) — do **not** leave them running during migration.
    2. Run `python manage.py migrate` to apply `boards/0005` and any subsequent migrations.
    3. Start backend container(s) with the new image.

    This is a one-time requirement for the 1.0 upgrade. All subsequent releases follow the standard zero-downtime upgrade path described above.

---

## Checking migration status

At any time you can inspect which migrations have been applied:

```bash
docker compose -f docker-compose.prod.yml run --rm backend \
  python manage.py showmigrations
```

`[X]` means applied. `[ ]` means pending. A pending migration after a deployment indicates the migration step was skipped or failed silently — run `migrate` manually and check the output for errors before serving traffic.
