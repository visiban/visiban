# Back up and restore a self-hosted install

Schedule `scripts/backup.sh` (Docker Compose) or the chart's backup CronJob (Kubernetes), copy each backup off the host, and keep a copy of your `.env` or Secrets. Restore with `scripts/restore.sh` onto a fresh install.

**Why it matters:** Visiban keeps no backups of its own. Board deletion is permanent, and the bundled PostgreSQL is a single instance with no replica. If the disk or volume is lost, the only copy of your boards is the last backup you took.

!!! note "Added in 1.3"
    Visiban ships `scripts/backup.sh`, `scripts/restore.sh`, an opt-in Compose scheduler (the `backup` profile), and an opt-in Helm CronJob (`backup.enabled`). CI backs up a seeded Compose install, restores it into a fresh one and checks that boards, cards, movements and attachments come back, and so do parent/child links, planned children's needed-at columns and default child boards.

## What to back up

| What | Where it lives | Covered by the backup |
|---|---|---|
| Database: boards, cards, movement history, users, settings | PostgreSQL (`pgdata` volume, or the chart's PostgreSQL PVC, or your managed database) | Yes: `database.sql.gz` |
| Media: card attachments, avatars | `MEDIA_ROOT`, `/app/media` in the backend container (`mediafiles` volume, or the `<fullname>-media` PVC, where [`<fullname>`](upgrade.md#restoring-from-backup) is the chart's name prefix) | Yes: `media.tar.gz` |
| Attachments with object storage (`MEDIA_STORAGE=s3`) <span class="vb-version" title="Added in 1.3">1.3+</span> | Your S3-compatible bucket | **No.** See [Object storage](#object-storage) |
| Secrets: `DJANGO_SECRET_KEY`, `VISIBAN_SECRET_ENCRYPTION_KEY`, `DB_PASSWORD`, `REDIS_PASSWORD`, OAuth client secrets | `.env` (Compose) or your Kubernetes Secrets / `values.secret.yaml` | **No.** Copy them yourself, separately |
| Valkey | tmpfs, in memory | Not needed: it holds only the real-time layer and a cache |

**Watch out: the secrets matter.** Stored SMTP passwords and webhook secrets are encrypted with `VISIBAN_SECRET_ENCRYPTION_KEY`, or with a key derived from `DJANGO_SECRET_KEY` when that is unset. Restore a database with a different key and those values can't be decrypted; you must re-enter them. Keep the `.env` or Secret copy apart from the backups, in a password manager or secret store: it is what lets someone read them.

## Object storage

<span class="vb-version" title="Added in 1.3">1.3+</span>

With `MEDIA_STORAGE=s3`, a backup set holds the database only. It has no `media.tar.gz`, and its `MANIFEST` says `media_included=no`. Host mode reads `MEDIA_STORAGE` from the Compose `.env`, or from the shell when `.env` does not set it. On Helm, the backup CronJob mounts no media volume.

- **Visiban does not back up the bucket.** Turn on bucket versioning, and keep old versions at least as long as you keep database backups. A restored database refers to files that may have been deleted since.
- **Never point two installs, or a restored copy, at one bucket.** A delete or an orphan purge in one removes the other's files. Give a copy its own bucket and copy the objects into it first.
- **Restore** a database-only set with `--skip-media`. On Helm, add `"--skip-media"` to the restore pod's `command`, and if the media PVC is off, remove its `media` volume and mount from the pod. See [Restore on Kubernetes](#restore-on-kubernetes).
- **A set taken before the switch** contains `media.tar.gz`. `scripts/restore.sh` unpacks it to the media volume, where an `s3` install does not see it. After restoring such a set, run `python manage.py copy_media_to_object_storage --yes` in the backend. On Helm, the restore pod and the backend both need the media volume mounted for this.

## What a backup is

Each run writes one directory, a **backup set**:

```text
backups/visiban-20261126T021700Z/
  database.sql.gz   plain-SQL pg_dump (--no-owner --no-privileges), gzip
  media.tar.gz      tar of /app/media, gzip
  SHA256SUMS        checksums of both archives
  MANIFEST          when it ran, which mode, the dump size
```

The dump is **plain SQL**, so it restores with `psql`, not `pg_restore`. Compose and Helm write the same layout with the same script, so a set from either restores on either.

**A failed backup is a failure, not a file.** The run exits non-zero and keeps nothing if `pg_dump` fails, the dump is empty, the dump lacks pg_dump's completion trailer (truncated), the dump has no Visiban tables, or either archive fails its integrity test. A set is written to a hidden `.partial` directory and renamed only when every check has passed, so any `visiban-*` directory is complete. A `.partial` directory left by a run that was killed outright is removed by the first run more than 12 hours later.

**Retention:** after each **successful** run, sets older than `--retention-days` (default 14) are deleted. A failing schedule never prunes the last good sets.

**Permissions:** sets are created `0700` and their files `0600`. They hold every board, card and attachment. No password is printed or logged.

**A board export is not a backup of the install.** An [export with files](../features/export-import.md#export-with-files) moves one board, with its attachments, to another instance; it is imported as a new board, under the importer's name, with new ids. It leaves out members' accounts, other boards and site settings. Use the backup sets on this page to recover an install, and an export with files to copy or hand over a single board.

**Watch out: restore only sets you made.** A dump is SQL run as the database owner, so a set from an unknown source can run commands on the database server. The checksums prove a set is intact, not where it came from. If you need that proof, keep each set's `SHA256SUMS` somewhere the backups are not.

## Cadence and off-host copies

- **Daily** is the default schedule and suits most teams. Back up hourly if losing a day of card moves would hurt; the dump is small next to the media archive.
- **Before every upgrade**, run a one-off backup ([Upgrading](upgrade.md#1-back-up-the-database)).
- **Copy every set off the host.** A backup on the same disk as the database is lost with it. Copy `backups/` to another machine or to object storage with `rsync`, `rclone` or your existing backup tool. Visiban does not upload anywhere itself.
- **Encrypt the off-host copies.** A set is not encrypted: anyone who can read it can read every board, card and attachment. Store the copies encrypted at rest, for example with a bucket's server-side encryption, an `rclone crypt` remote, `restic` or `borg`, or `age`/`gpg` on each set before upload. Keep the decryption key apart from the backups and with your `.env` copy, or a restore is impossible.
- **Test a restore.** Restore a recent set onto a scratch install once a quarter. A backup you have never restored is a guess.

**RPO and RTO.** With the shipped daily schedule you can lose up to 24 hours of changes (recovery point). A restore takes about as long as the dump took plus a `migrate` and a stack restart: minutes for a typical team (recovery time). For a smaller recovery point, run the backup more often or use [point-in-time recovery](#managed-postgresql-and-point-in-time-recovery).

## Docker Compose

Run the commands from the directory that holds `docker-compose.prod.yml` and `.env`.

### Back up now

```bash
scripts/backup.sh --output-dir ./backups --retention-days 14
```

**How it works:** the script streams the dump out of the `db` container (`docker compose exec`) and the media archive out of a one-off container that mounts the media volume (`docker compose run` with `tar` as the entrypoint). It needs `db` running, but not a healthy Django app. Exit status `0` means a complete set was written.

### Schedule it

Start the opt-in `backup` service. It runs the same script in a container every day at `BACKUP_TIME` (UTC):

```bash
docker compose -f docker-compose.prod.yml --profile backup up -d backup
```

Set these in `.env` if the defaults don't suit:

| Variable | Default | Meaning |
|---|---|---|
| `BACKUP_TIME` | `02:17` | Daily run time, `HH:MM` in UTC |
| `BACKUP_DIR` | `./backups` | Host directory the sets are written to |
| `BACKUP_RETENTION_DAYS` | `14` | Delete sets older than this after a successful run; `0` keeps all |

The `backup` container runs as root, so the sets it writes to `BACKUP_DIR` are owned by root with mode `0600`: copy them off the host as root (or with `sudo`).

**Watch out:** a failed scheduled run is logged and marks the container **unhealthy** until a later run succeeds. Check it with `docker compose -f docker-compose.prod.yml --profile backup ps backup` and `logs backup`, or alert on the container's health. Then copy `BACKUP_DIR` off the host with your own job.

**Tip:** add `backup` to `COMPOSE_PROFILES` in `.env` (for example `COMPOSE_PROFILES=letsencrypt,scheduler,backup`) so every `docker compose -f docker-compose.prod.yml up -d`, including `init-prod.sh`, starts it too.

If you prefer host cron, schedule `scripts/backup.sh` there instead and leave the profile off. Don't run both.

### Restore

`scripts/restore.sh` **replaces** all data in the target install with the set's contents.

1. Install Visiban on the new host as usual ([Installation](../getting-started/installation.md#production-deployment)), with the **same secrets** in `.env` as the original install (at least `DJANGO_SECRET_KEY` and `VISIBAN_SECRET_ENCRYPTION_KEY`). Pin `APP_VERSION` to the release the backup was taken on, or a newer one.
2. Copy the backup set to the host and restore it:

    ```bash
    sudo scripts/restore.sh backups/visiban-20261126T021700Z
    ```

    Type `restore` to confirm, or pass `--yes` in a script. Sets are `0700`, and the scheduled `backup` service writes them as root, so run the restore with `sudo` or as the user that owns the set. Otherwise it stops with "cannot read set dir (run as root/owner)".

**How it works:** the script first checks `SHA256SUMS` and the dump's completion trailer, and touches nothing if either fails. It then:

1. Stops every running service except `db` (the `scheduler` and `backup` profiles included).
2. Loads the dump with `psql` in **one transaction** that drops and re-creates the `public` schema.
3. Empties the media volume and unpacks the archive into it.
4. Starts the stack again.

`backend-init` runs `migrate`, so a backup from an older release is upgraded on the way up. If any SQL statement fails, the whole transaction rolls back and the database is left as it was.

Use `--skip-media` to restore the database only. The restore needs Docker Compose 2.20 or newer.

## Kubernetes (Helm)

### Turn on the backup CronJob

```yaml
backup:
  enabled: true
  schedule: "17 2 * * *"
  retentionDays: 14
  persistence:
    size: 20Gi
    # existingClaim: my-backup-pvc
```

Each run is a Job that runs the chart's copy of `scripts/backup.sh` in a `postgres:17` container.

- It reads `DATABASE_URL` from the chart's Secret, mounts the media PVC **read-only**, and writes sets to the `<fullname>-backup` PVC ([`<fullname>`](upgrade.md#restoring-from-backup) is the chart's name prefix).
- A failed backup fails the Job and is not retried (`backoffLimit: 0`), so alert on failed Jobs.
- With a `ReadWriteOnce` media PVC the Job pod is scheduled on the backend pod's node, and stays Pending while the backend is scaled to zero.

**Watch out:**

- Keep `backup.image` on the **same PostgreSQL major as your server**. The default `postgres:17` matches the bundled PostgreSQL. With `externalDatabase` on another supported major (15, 16 or 18), set `backup.image` to that major, for example `postgres:16`, **before** the first scheduled run; a backup you cannot restore is not a backup.

    `pg_dump` refuses a newer server, and a dump written by a newer `pg_dump` is not guaranteed to load into an older server: the restore runs with `ON_ERROR_STOP=1`, so one statement the older server rejects rolls the whole restore back.
- With `networkPolicy.enabled`, the backup pod (`app.kubernetes.io/component: backup`) is already allowed to reach the bundled PostgreSQL.
- Set `backup.includeMedia: false` when `backend.mediaPersistence.enabled` is false; there is no media volume to read. With [object storage](#object-storage) enabled the run is already database only.
- The backups live on a PVC in the same cluster. Copy them off-cluster, for example with a CronJob of your own that mounts the backup PVC and runs `rclone`.

### Restore on Kubernetes

Run the restore in a one-off pod that mounts the backup PVC and the media PVC, with everything that writes stopped. Replace `visiban` with your release name (both the namespace and the `app.kubernetes.io/instance` label).

Everything that writes or holds the database open means: the backend, the analytics Deployment (its `migrate` init container writes), the backend HorizontalPodAutoscaler if `backendAutoscaling.enabled` is on (it would scale the backend straight back up), the webhook dispatcher if `webhooks.dispatcher.enabled` is on, and every CronJob of the release: the backup CronJob, the `scheduledJobs` maintenance jobs, and the demo reset job if you run one. Suspending a CronJob does not stop a Job it has already started, so wait for those to finish.

```bash
# 1. Stop everything that writes
# The HPA cannot scale to zero, so remove it; `helm upgrade` re-creates it in step 4.
kubectl -n visiban delete hpa visiban-backend --ignore-not-found
kubectl -n visiban scale deployment visiban-backend --replicas=0
# Analytics, unless you turned it off (NotFound otherwise is fine)
kubectl -n visiban scale deployment visiban-analytics --replicas=0
# The webhook dispatcher, if enabled (NotFound otherwise is fine)
kubectl -n visiban scale deployment visiban-webhook-dispatcher --replicas=0
# Every CronJob of the release: backup, scheduledJobs, demo reset
for cj in $(kubectl -n visiban get cronjob -l app.kubernetes.io/instance=visiban -o name); do
  kubectl -n visiban patch "$cj" -p '{"spec":{"suspend":true}}'
done
# Wait until no Job of the release is still running (ACTIVE is 0 or empty)
kubectl -n visiban get jobs -l app.kubernetes.io/instance=visiban
kubectl -n visiban get pods -l app.kubernetes.io/instance=visiban   # only PostgreSQL (and Valkey) left

# 2. List the sets on the backup PVC
kubectl -n visiban run backup-ls --rm -i --restart=Never --image=postgres:17 \
  --overrides='{"spec":{"securityContext":{"runAsNonRoot":true,"runAsUser":1001,"runAsGroup":1001,"fsGroup":1001,"seccompProfile":{"type":"RuntimeDefault"}},"volumes":[{"name":"b","persistentVolumeClaim":{"claimName":"visiban-backup"}}],"containers":[{"name":"ls","image":"postgres:17","command":["ls","/backups"],"securityContext":{"allowPrivilegeEscalation":false,"capabilities":{"drop":["ALL"]}},"volumeMounts":[{"name":"b","mountPath":"/backups"}]}]}}'
```

Save this as `restore-pod.yaml`, set the set name in `args`, and apply it. Keep the three labels: they are the ones the backup CronJob's pods carry, and with `networkPolicy.enabled` the PostgreSQL ingress rule admits only pods labeled like this; without them `psql` cannot connect and the pod hangs.

```yaml
apiVersion: v1
kind: Pod
metadata:
  name: visiban-restore
  namespace: visiban
  labels:
    app.kubernetes.io/name: visiban
    app.kubernetes.io/instance: visiban   # your release name
    app.kubernetes.io/component: backup
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  securityContext:
    runAsNonRoot: true
    runAsUser: 1001
    runAsGroup: 1001
    fsGroup: 1001
    seccompProfile: { type: RuntimeDefault }
  containers:
    - name: restore
      image: postgres:17   # the same image as backup.image
      command: ["/bin/sh", "/opt/visiban/restore.sh", "--yes"]
      args: ["/backups/visiban-20261126T021700Z"]
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: { drop: ["ALL"] }
      env:
        - { name: VISIBAN_BACKUP_MODE, value: container }
        - { name: MEDIA_DIR, value: /app/media }
        - { name: HOME, value: /tmp }
        - name: DATABASE_URL
          valueFrom: { secretKeyRef: { name: visiban, key: database-url } }
        # Only with postgresql.auth.existingSecret:
        # - name: DATABASE_URL_PASSWORD
        #   valueFrom: { secretKeyRef: { name: <that secret>, key: password } }
      volumeMounts:
        - { name: scripts, mountPath: /opt/visiban, readOnly: true }
        - { name: backups, mountPath: /backups, readOnly: true }
        - { name: media, mountPath: /app/media }
        - { name: tmp, mountPath: /tmp }
  volumes:
    - name: tmp
      emptyDir: {}
    - name: scripts
      configMap: { name: visiban-backup-scripts }
    - name: backups
      persistentVolumeClaim: { claimName: visiban-backup }
    - name: media
      persistentVolumeClaim: { claimName: visiban-media }
```

```bash
kubectl apply -f restore-pod.yaml
kubectl -n visiban logs -f visiban-restore    # ends with "OK: restored ..."
kubectl -n visiban delete pod visiban-restore

# 3. Empty the Valkey cache: it still holds entries keyed to the replaced data
# (Django's cache and the real-time layer). The default Valkey keeps its data
# in an emptyDir, so a restart empties it:
kubectl -n visiban rollout restart statefulset visiban-valkey
kubectl -n visiban rollout status statefulset visiban-valkey
# With valkey.primary.persistence.enabled, a restart keeps the data; flush it instead:
# kubectl -n visiban exec visiban-valkey-0 -c valkey -- valkey-cli FLUSHALL
# With valkey.enabled=false and externalRedis.url set, there is no visiban-valkey
# StatefulSet: flush the cache DB Visiban uses on your own instance instead (FLUSHDB on
# the configured DB, or FLUSHALL if the instance is dedicated) before scaling the backend up.

# 4. Start again, in reverse: the backend's migrate init container runs first
kubectl -n visiban scale deployment visiban-backend --replicas=1   # your backendReplicaCount, or the HPA's minReplicas
kubectl -n visiban scale deployment visiban-analytics --replicas=1   # your analytics replica count, if enabled
kubectl -n visiban scale deployment visiban-webhook-dispatcher --replicas=1   # if enabled
for cj in $(kubectl -n visiban get cronjob -l app.kubernetes.io/instance=visiban -o name); do
  kubectl -n visiban patch "$cj" -p '{"spec":{"suspend":false}}'
done
# Only if you use backendAutoscaling: re-create the HPA with the same chart version and values
helm upgrade visiban <chart> --version <the installed chart version> --reuse-values
```

If any CronJob was suspended **before** the restore on purpose, leave it suspended in step 4: the loop un-suspends every CronJob of the release.

The Secret holding `database-url` is named after the release (`visiban` here) unless you set `secret.existingSecret`. The same restore runs in one transaction and refuses a damaged set, as on Compose.

### Restore onto a fresh cluster

The steps above assume the set is already on the release's backup PVC. After losing the cluster, you have an off-cluster copy and nothing else, and the restore pod needs two things the chart renders only with `backup.enabled: true`: the `visiban-backup-scripts` ConfigMap (the chart's copy of `restore.sh`) and the `visiban-backup` PVC. Get them, then get the set onto that PVC:

1. Install the chart ([Kubernetes](../getting-started/kubernetes.md)) under the same release name, with the **same secrets** as the lost install (at least `DJANGO_SECRET_KEY` and `VISIBAN_SECRET_ENCRYPTION_KEY`, in `values.secret.yaml` or your `secret.existingSecret`), with `backup.enabled: true`, and with a chart version at or after the release the backup was taken on. Wait until the release is up.
2. Stop everything that writes: step 1 above. The new install's backend is running and must not be.
3. Start a helper pod that mounts the backup PVC, and copy the set in. `kubectl cp` needs `tar` in the container; the backup image has it. `fsGroup: 1001` makes the copied set readable by the restore pod, which runs as uid 1001.

    ```bash
    kubectl -n visiban apply -f - <<'EOF'
    apiVersion: v1
    kind: Pod
    metadata:
      name: backup-copy
      namespace: visiban
    spec:
      restartPolicy: Never
      automountServiceAccountToken: false
      securityContext: { runAsNonRoot: true, runAsUser: 1001, runAsGroup: 1001, fsGroup: 1001, seccompProfile: { type: RuntimeDefault } }
      containers:
        - name: copy
          image: postgres:17   # the same image as backup.image
          command: ["sleep", "infinity"]
          securityContext:
            allowPrivilegeEscalation: false
            capabilities: { drop: [ALL] }
          volumeMounts: [{ name: backups, mountPath: /backups }]
      volumes:
        - name: backups
          persistentVolumeClaim: { claimName: visiban-backup }
    EOF
    kubectl -n visiban wait --for=condition=Ready pod/backup-copy
    kubectl -n visiban cp ./visiban-20261126T021700Z backup-copy:/backups/visiban-20261126T021700Z
    # Prove the copy is intact before anything destructive
    kubectl -n visiban exec backup-copy -- sh -c 'cd /backups/visiban-20261126T021700Z && sha256sum -c SHA256SUMS'
    kubectl -n visiban delete pod backup-copy
    ```

4. Continue with step 2 above (list the sets, run the restore pod) and finish with steps 3 and 4.

If the backup PVC survived (`helm uninstall` keeps it; see below), skip the copy: install with `backup.enabled: true` and the same release name and namespace, and the chart picks the existing `visiban-backup` claim up.

### What `helm uninstall` keeps

- **The media PVC is kept** since 1.3 (`helm.sh/resource-policy: keep`, on by default through `backend.mediaPersistence.keepOnUninstall`).
- **The backup PVC is kept** (`backup.persistence.keepOnUninstall`), so uninstalling never deletes the data and its backups together.
- **The bundled PostgreSQL PVC is kept.** It comes from the StatefulSet's `volumeClaimTemplates`, and Kubernetes never deletes those with the StatefulSet.

A reinstall under the same release name and namespace picks all three up again. To delete the data for good, delete the PVCs by hand ([Uninstalling](helm-operations.md#uninstalling)).

## Managed PostgreSQL and point-in-time recovery

The bundled PostgreSQL has no WAL archiving, so its recovery point is your last backup. If you need a recovery point of minutes, run Visiban on a managed PostgreSQL (`externalDatabase` in Helm) and turn on the provider's point-in-time recovery, or set up WAL archiving with a tool such as pgBackRest or WAL-G. Keep the media backups either way: point-in-time recovery covers only the database.

**What the backup scripts support:**

- **Docker Compose:** the bundled `db` service only. Host mode runs `pg_dump` and `psql` inside `db` as the `visiban` user, and the `backup` service connects to `db`. A Compose install pointed at another database is not covered: back that database up with your provider's tools, and the `mediafiles` volume yourself.
- **Helm:** the backup CronJob and the restore pod run in container mode against whatever `DATABASE_URL` the chart renders, so the bundled PostgreSQL and `externalDatabase` both work. The restore needs only the database owner's rights, not a superuser.

## After a restore: checks

1. `GET /api/health/readiness/` reports `"status": "ok"`.
2. Sign in with an account that existed when the backup was taken.
3. Open a board: cards are in the expected columns and **History** shows the movements.
4. Open a card with an attachment and download it.
5. Create a card and move it to another column. That proves the restored database accepts writes.
6. Open the same board in a second browser tab, move a card in one, and check that the other updates without a reload. That proves the WebSocket connects (through your reverse proxy or Ingress) and that Valkey is reachable.
7. If you use stored SMTP or webhook secrets, send a test email from **Site admin → Email**. A decryption error means the restored install has a different `VISIBAN_SECRET_ENCRYPTION_KEY` or `DJANGO_SECRET_KEY`.
8. Turn the backup schedule back on and check that its next run succeeds.

## Related

- [Installation](compose-operations.md#backing-up-and-restoring)
- [Kubernetes](helm-operations.md#backups)
- [Upgrading](upgrade.md)
- [Secret rotation](secret-rotation.md)
