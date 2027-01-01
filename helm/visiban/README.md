# Visiban Helm chart

An open-source Kanban board with a swimlane for every customer, project or
workstream, and every move on record. This chart deploys the Django/daphne backend, the React SPA behind nginx,
and — optionally — an in-cluster PostgreSQL and Valkey.

`helm show readme` renders this file, which is why it lives here rather than
only in `docs/`: an operator who pulls the published OCI chart has no access to
the repository's documentation tree.

Full operator documentation: <https://visiban.gitlab.io/visiban/getting-started/kubernetes/>

## Install

From the published OCI chart. First write the three secrets to a values file that only you can
read, so they don't end up in your shell history or the process list:

```bash
(umask 077; cat > values.secret.yaml <<EOF
secret:
  djangoSecretKey: "$(python3 -c 'import secrets; print(secrets.token_hex(50))')"
postgresql:
  auth:
    password: "$(openssl rand -hex 24)"
valkey:
  auth:
    enabled: true
    password: "$(openssl rand -hex 24)"
EOF
)
```

Keep `values.secret.yaml` somewhere safe and out of version control: a later `helm upgrade`
needs the same values. Then install:

```bash
helm install visiban oci://ghcr.io/visiban/charts/visiban --version <chart-version> \
  --namespace visiban --create-namespace \
  -f values.secret.yaml \
  --set networkPolicy.enabled=true \
  --set ingress.host=boards.example.com \
  --set backend.settings.allowedHosts=boards.example.com \
  --set backend.settings.corsAllowedOrigins=https://boards.example.com \
  --set backend.settings.frontendUrl=https://boards.example.com \
  --set backend.settings.siteDomain=boards.example.com
```

`<chart-version>` is the chart's `version:`, not the Visiban release version.

This command leaves `ingress.tls.enabled` at `false`, so the Ingress serves plain HTTP,
and you can't sign in over plain HTTP with the chart's secure cookies. Terminate TLS in
front of the Ingress, or set `ingress.tls.enabled=true` with a certificate Secret
(`ingress.tls.secretName`).

`backend.settings.allowedHosts` must list your real hostnames only: a catch-all
or loopback entry (`*`, `localhost`, `127.0.0.1`, `[::1]`, ...) fails the render
unless you set `backend.settings.allowUnsafeHosts=true`. See the upgrade guide
(`docs/administration/upgrade/1.2-deployment.md`) for why.

The chart is Cosign-signed by the release tag pipeline. Verify it before installing.
`<chart-version>` is the chart's `version:`, not the Visiban release version:

```bash
cosign verify ghcr.io/visiban/charts/visiban:<chart-version> \
  --certificate-identity-regexp '^https://gitlab\.com/visiban/visiban//\.gitlab-ci\.yml@refs/tags/v[0-9][^/]*$' \
  --certificate-oidc-issuer https://gitlab.com
```

Since 1.2 the `backend` and `frontend` images the chart pulls are signed too, and each
platform image (`linux/amd64`, `linux/arm64`) carries a CycloneDX SBOM attestation. See
`docs/administration/image-verification.md` for the image and SBOM verification commands.

## Verify the install

```bash
helm test visiban --namespace visiban --logs
```

`helm test` probes the backend's liveness and readiness endpoints, then the same
readiness endpoint *through the frontend's nginx*, then the SPA itself. Reaching
readiness proves the pod's `migrate` init container completed; reaching it through
nginx proves the proxy upstream resolves. CI runs this identical hook, so an
operator and the pipeline verify the same invariant.

## Values overlays

Three shipped overlays, all linted and rendered through kubeconform in CI:

| File | For |
|---|---|
| `values-dev.yaml` | Single-node evaluation. No TLS, no persistence, emails to the pod log. Not for real data. |
| `values-prod.yaml` | The production shape. HA replicas, TLS via cert-manager, mandatory email verification, NetworkPolicies on. Carries no secrets. |
| `values-demo.yaml` | A public demo such as try.visiban.com: a published login behind the demo write fence, a database that resets every hour, egress denied. **Never for real data.** Carries no secrets. See [Public demo mode](#public-demo-mode). |

```bash
helm install visiban oci://ghcr.io/visiban/charts/visiban --version <chart-version> \
  -f values-prod.yaml -f values.secret.yaml ...
```

## Values

`values.yaml` documents every key inline. Two things worth knowing before you
edit it:

**The values schema is closed.** `values.schema.json` declares
`additionalProperties: false` at the root and on every chart-owned object, so a
misspelled or invented key is rejected by `helm install` instead of being
silently accepted and doing nothing. Helm's cross-chart `global` block and the
blocks handed to `toYaml` — `ingress.annotations`, `*.resources`,
`backend.securityContext.pod` / `.container`, `postgresql.securityContext.pod`
/ `.container`, `frontend.securityContext.pod` / `.container` — stay open,
because the chart is not the authority on what is valid inside them. `valkey` and `postgresql` also
stay open, so a values file written for the Bitnami subcharts the chart used
before (Valkey until 0.5.0, the opt-in PostgreSQL one until 0.8.0) still
upgrades. `postgresql.subchartEnabled=true` fails the render, since that
subchart is gone (#1911). `redis` is open too, but only to carry
the deprecated 1.1 `redis.enabled` alias for `valkey.enabled` (removed no earlier
than 1.3); any other `redis.*` key fails the render with a message naming the
rename to `valkey:`; see [Bundled Valkey](#bundled-valkey).

## Backend sizing

The default `backend.resources` are `requests: 100m / 256Mi` and `limits: 500m / 1Gi`. Before 1.3 the memory limit was `512Mi`; **a 512 MB limit is too small for a board with about three years of history and 12k active cards**, so the default is now `1Gi`. One Analytics overview peaked at 551 MB of process memory on a 12k-card board, and at 1.1 GB on a 2.4k-card board with three years of history. Idle, the backend uses about 115 MB. A pod over its limit is `OOMKilled`, which drops every WebSocket.

**Measured on the code as it stood before [#2962](https://gitlab.com/visiban/visiban/-/issues/2962):** the 1.3 beta-exit stress run ([#2588](https://gitlab.com/visiban/visiban/-/issues/2588), [#2595](https://gitlab.com/visiban/visiban/-/issues/2595), runs 1-2 reported 2026-11-25, run 3 on 2026-11-25 (job 18367981631)) used a board with 11,990 active and 143,880 archived cards (12 generations, about 3 years), `daphne`, `DEBUG=False` and `analyticsMaxConcurrent: 1`:

- **Drill-down:** one `metrics/cumulative-flow/?date=` request peaked at 676-720 MB of process memory. #2962 has since cut what one drill-down holds in memory; the figure has not been measured again on the NUC.
- **Refused:** the cumulative-flow chart and the Analytics overview returned `422 analytics_too_large` at the default `analyticsMaxMovements` of 150000.
- **Concurrent opens:** peak process memory was 572 MB (third run, at `ANALYTICS_MAX_CONCURRENT=1`).

| Largest board | Suggested `backend.resources.limits.memory` |
|---|---|
| Up to about 2.4k active cards, under a year of history | `512Mi` (the pre-1.3 default; `1Gi` also works) |
| Up to about 12k active cards with under a year of history, or about 2.4k active with 1 to 2 years of history | `1Gi` (the default) |
| About 12k active cards with 3 years of history, with `analyticsMaxConcurrent: 1` | `1Gi` (measured peak 720 MB before #2962; see the known limits in [Analytics](https://gitlab.com/visiban/visiban/-/blob/main/docs/features/analytics.md)) |
| Larger than the rows above, or `analyticsMaxMovements` raised or `analyticsMaxConcurrent` above 1 | `2Gi` (leaves only about 190 MB over the 1,956 MB burst peak) |

The 3-year row is measured (NUC runner, 2026-11-25). The other tiers are interpolated from peaks measured on 2026-11-20, before #2426 and #2427 shipped. Process memory for 12k cards with a year of history was never measured.

```yaml
backend:
  resources:
    requests:
      cpu: 250m
      memory: 1Gi
    limits:
      cpu: 1000m
      memory: 2Gi
```

`daphne` keeps its high-water mark after an Analytics burst (CPython allocator behavior, not a proven leak), so leave headroom above the peak. **Upgrading:** the default `limits.memory` rose from `512Mi` to `1Gi` in 1.3, so the `backend` container may now use up to 1 GiB before it is OOM-killed. With the analytics process on (the default) there is also a 1 GiB analytics pod: the two together request `150m` / `448Mi` and may use up to `2Gi` (see the analytics process note below). If the namespace has a ResourceQuota on `limits.memory`, or a LimitRange max below `1Gi` (it must admit the analytics pod too), raise it. To keep the old backend value, set `backend.resources.limits.memory: 512Mi`, which changes only the `backend` pod. See [Upgrade](https://gitlab.com/visiban/visiban/-/blob/main/docs/administration/upgrade/1.3-deployment.md). The measurements, the CPU note and the restart options are in "Backend memory and CPU sizing" in `docs/administration/sizing.md`.

Analytics also has its own per-process limits, `backend.settings.analyticsMaxConcurrent` and `backend.settings.analyticsMaxMovements` (#2428), and a per-request time limit, `backend.settings.analyticsMaxSeconds` (default 45): a request still running past it is answered `503 analytics_timeout`. Keep the slot wait (8 s) plus `analyticsMaxSeconds` under the proxy read timeout in front of the backend (the chart's frontend nginx sets none for `/api/`, so nginx's 60 s default applies; the Compose stack's nginx allows 90 s). If you raise `limits.memory` for a large board, raise `analyticsMaxMovements` with it, or that board's Analytics stays refused with `analytics_too_large`. See "Analytics limits" in `docs/administration/limits-analytics.md`.

**Analytics process (1.3+).** A second Deployment and Service, `<fullname>-analytics` (port 8001), serves the board analytics routes the chart's nginx sends it, so a CPU-heavy Analytics request cannot slow the interactive requests the backend serves, and restarting analytics does not affect boards and cards. While no analytics pod is Ready (including during a 1.2 to 1.3 upgrade), Analytics and Summary may show an error (**Try again** on Analytics, **Retry** on Summary) until the new analytics pod is ready; nginx does not send those requests to the main process, which keeps its capacity for boards and cards. Its resources are `backend.analyticsProcess.resources` (`requests: 50m / 192Mi`, `limits: 500m / 1Gi` per pod) and the Analytics peaks above land there. `backend.analyticsProcess.replicaCount` is unset by default and follows the backend's replica count; a HorizontalPodAutoscaler covers the backend only. `enabled`, `resources`, `replicaCount` and the `<fullname>-analytics:8001` address are a supported 1.3 surface. `backend.analyticsProcess.enabled: false` removes the Deployment. An ingress or proxy that bypasses the chart's nginx keeps working without the separation; see [Analytics process](https://gitlab.com/visiban/visiban/-/blob/main/docs/administration/configuration-network.md#analytics-process) for the route to add.

The backend runs with `MALLOC_ARENA_MAX=2` (`backend.settings.mallocArenaMax`, #2879), which limits the memory left resident after a heavy request. Set `0` for glibc's default. The figures above were measured without it. It also freezes the objects created at startup out of the garbage collector's reach (`backend.settings.gcFreezeAfterStartup`, default `true`, #3008), which shortens every full collection; `false` restores Python's default.

## Bundled Valkey

`valkey.enabled=true` (the default) runs Valkey as this chart's own StatefulSet
on the official `valkey/valkey:8-alpine` image — the same major as
`docker-compose.prod.yml`. Until chart 0.5.0 it was the Bitnami `valkey`
subchart, whose default image was the floating `bitnami/valkey:latest`, so a
Helm install silently changed Valkey major on any pod reschedule (#1200).

- The Service is still `<release>-valkey-primary`, so `REDIS_URL` and
  `REDIS_CACHE_URL` are unchanged across the upgrade.
- Valkey holds only the Channels layer and the Django cache, so the upgrade's
  pod replacement loses nothing that is not rebuilt on its own.
- `valkey.primary.maxmemory` (default `128mb`; empty removes the ceiling) and
  `valkey.primary.maxmemoryPolicy` (default `volatile-lru`) bound Valkey's memory.
- `valkey.architecture=replication` and a Bitnami `valkey.image` fail the
  render with an explanation rather than being ignored. Other Bitnami-only keys
  are no longer read.
- `valkey.auth.enabled=true` (off by default) requires a password, from
  `valkey.auth.password` or `valkey.auth.existingSecret` (+
  `existingSecretPasswordKey`, default `valkey-password`) — exactly one (#1211).
  The password reaches Valkey and the backend only through that Secret; the
  backend percent-encodes it into `REDIS_URL` / `REDIS_CACHE_URL`, so any
  character is safe. See "Valkey password" in
  `docs/getting-started/kubernetes.md`.
- With `valkey.enabled=false`, a password-protected external instance can take
  its password from `externalRedis.existingSecret` (+
  `existingSecretPasswordKey`, default `redis-password`) instead of from
  `externalRedis.url`, through the same backend encoding (#1361). Leave the
  password out of both URLs; an ACL username may stay. Unset, a password in the
  URL keeps working unchanged. See "Password for an external Valkey or Redis"
  in `docs/getting-started/kubernetes.md`.

`scripts/helm-structure-check.sh` fails any rendered image that has no tag or
is tagged `latest`.

**Upload limits are derived, not set in three places.**
`backend.settings.maxUploadSizeBytes` (attachments) and
`backend.settings.importMaxSizeBytes` (Trello imports, `IMPORT_MAX_SIZE_BYTES`,
default 25 MB) set the application caps, and a native board import accepts the
larger of the two; the larger of the two *also* drives
the nginx `client_max_body_size` and the ingress `proxy-body-size` annotation,
each with 10 MB of multipart-framing headroom. Raise the one value and the whole
path moves with it; a transport limit below the app cap would 413 uploads at the
edge before Django could return a message naming the real limit.

**Optional database connection pool.** `backend.settings.dbPool.enabled`
(default `false`) sets `DATABASE_POOL`, with `minSize`/`maxSize` mapping to
`DATABASE_POOL_MIN_SIZE`/`DATABASE_POOL_MAX_SIZE`. The pool is per backend
process: keep `maxSize` x (backend replicas + analytics replicas) below
PostgreSQL `max_connections`.

## Pod security

Every long-running or scheduled workload the chart renders — the backend
Deployment (its migrate/collectstatic/bootstrap init containers included), the
frontend (nginx) Deployment, the bundled PostgreSQL and Valkey StatefulSets,
the scheduledJobs CronJobs, and the demo seed Job/CronJob — runs as a non-root
user with a read-only root filesystem, `seccompProfile: RuntimeDefault`, no
privilege escalation, every Linux capability dropped, and no mounted
ServiceAccount token. Scratch space each image needs to write (`/tmp`,
PostgreSQL's `/var/run/postgresql`, the backend's `STATIC_ROOT`, nginx's
`/var/cache/nginx` and `/run`) is an `emptyDir`, never the root filesystem.

The Valkey StatefulSet's hardening (#1200) is not overridable. The backend
Deployment's, the bundled PostgreSQL StatefulSet's, and the frontend
Deployment's are, via `backend.securityContext.pod` / `.container`,
`postgresql.securityContext.pod` / `.container` (#1210), and
`frontend.securityContext.pod` / `.container` (#1224) — for an operator on a
base image that cannot run as the chart's numeric UID, or that needs a
writable root filesystem. `scripts/helm-structure-check.sh` asserts
`runAsNonRoot` and a full capability drop on every rendered workload, with no
exclusions.

As a non-root user, the frontend container cannot bind a port below 1024
(`CAP_NET_BIND_SERVICE` is not usable here — see
[Pod security](../../docs/administration/helm-operations.md#pod-security)), so it
listens on 8080 internally; the frontend **Service** still fronts port 80 by
default (`frontend.service.port`), unaffected.

**Ubuntu 26.04:** AppArmor can stop the bundled PostgreSQL from starting. See
[PostgreSQL restart loop on Ubuntu 26.04](../../docs/administration/helm-operations.md#apparmor-ubuntu-2604)
for how to confirm it and for a workaround override. The override was confirmed
on one setup (2026-11-30: Ubuntu 26.04, k3s `v1.36.2+k3s1`, chart
`0.8.0-alpha.1`, `values-demo.yaml`), not with persistence on or on an upgrade of
an existing release. Only Ubuntu 26.04 has been checked. Other platforms are untested.

## Scheduled jobs

`scheduledJobs.enabled=true` renders Kubernetes CronJobs for the daily
maintenance commands: the due-date and staleness notification scans (on
within the switch), plus the `board_events` and `notifications` retention prunes
(off unless enabled individually, because they delete data). The switch is
**off by default**, so upgrading the chart creates nothing. With it off, no
due-date or staleness notification is ever sent. See `scheduledJobs` in
`values.yaml`, and <https://visiban.gitlab.io/visiban/administration/scheduled-jobs/>.

## Backups

`backup.enabled=true` renders a CronJob that runs the repository's
`scripts/backup.sh` (shipped as `files/backup.sh`) every day: a plain-SQL
`pg_dump` plus a media archive (database only with [object storage](#object-storage)), written to the `<fullname>-backup` PVC
(`<fullname>` is the release name if it contains `visiban`, otherwise
`<release>-visiban`), with retention. **Off by default.** The media PVC and the backup PVC are annotated
`helm.sh/resource-policy: keep`, so `helm uninstall` deletes neither. See
`backup` in `values.yaml`, and
<https://visiban.gitlab.io/visiban/administration/backup-and-restore/>.

## Object storage

New in 1.3. `backend.objectStorage` keeps card attachments in an S3-compatible bucket
instead of on the media PVC. It is off by default. Downloads still go through Visiban, so
clients never get a bucket URL. It is **not yet verified on a live service**, and no provider
is listed as supported.

- **Do not share a bucket.** Never point two installs, or a restored copy of one, at the same
  bucket. A delete or a purge in one would remove the other's files.
- **Visiban does not back up the bucket.** Turn on versioning and keep old versions at least
  as long as your database backups. With object storage on, the backup CronJob saves the
  database only.
- **Access.** The identity needs `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on
  `attachments/*`, and `s3:ListBucket` on the bucket. According to AWS documentation, a
  customer-managed KMS key (SSE-KMS) also needs `kms:GenerateDataKey` to write and
  `kms:Decrypt` to read. Block public access.
- **Keys.** Put them in your own Secret and name it in `existingSecret`, or leave it empty
  and set `backend.serviceAccountName` for workload identity (IRSA, EKS Pod Identity). The
  chart takes no inline keys. Only the backend app container gets them.

| Key | Default | Description |
|---|---|---|
| `backend.objectStorage.enabled` | `false` | Use the bucket (`MEDIA_STORAGE=s3`) |
| `backend.objectStorage.bucket` | `""` | Bucket name |
| `backend.objectStorage.region` | `""` | Required without `endpointUrl` |
| `backend.objectStorage.endpointUrl` | `""` | Endpoint of a store that is not AWS |
| `backend.objectStorage.existingSecret` | `""` | Secret with the access key; empty = AWS default credential chain |
| `backend.objectStorage.accessKeyIdKey` | `access-key-id` | Key in that Secret |
| `backend.objectStorage.secretAccessKeyKey` | `secret-access-key` | Key in that Secret |
| `backend.serviceAccountName` | `""` | Existing ServiceAccount for the backend pod |

To move an existing install:

1. Set `bucket`, `region` or `endpointUrl`, and the credentials. Leave `enabled: false`. Upgrade.
2. Copy the files. Without `--yes` this is a dry run, which still writes, reads and deletes
   one small check object:

   ```bash
   kubectl exec -n visiban deploy/visiban-backend -c backend -- \
     python manage.py copy_media_to_object_storage --yes
   ```

3. Set `enabled: true`, upgrade, and run the copy again to pick up files uploaded in between.
4. Later, set `backend.mediaPersistence.enabled=false`. With `keepOnUninstall: true` (the
   default) the claim is kept. With `false`, this upgrade **deletes** it.
5. Once the copy is verified and the files are backed up, delete the kept claim. The originals
   stay on it, and deletes and the purge now only touch the bucket, so a file deleted after the
   switch still exists there. This cannot be undone.

More than one backend replica needs object storage on and the media PVC off, or a
`ReadWriteMany` claim.

## NetworkPolicies

`networkPolicy.enabled=true` restricts pod-to-pod traffic to the paths Visiban
actually needs. It requires a CNI that **enforces** NetworkPolicy — Calico,
Cilium, or a managed equivalent. Turn it on for every new install. It is off by
default so that an upgrade changes nothing, and the install notes end with a
warning until it is on.

kind's default CNI (kindnetd) does not implement NetworkPolicy at all: the
objects are admitted, reported by `kubectl get netpol`, and ignored. A clean
install on kind is therefore not evidence that these policies work. CI's
`helm-netpol` job builds a dedicated Calico cluster for exactly this reason.

With the analytics process on, the analytics pods' port `8001` admits the
frontend pods only; every other client uses the backend on port `8000`.

With `metrics.enabled`, only the peers in `metrics.networkPolicy.from` reach the
metrics port (`9464`) on the backend and analytics pods. The list is empty by default, so set it, or
Prometheus is blocked. See
<https://visiban.gitlab.io/visiban/administration/monitoring/>.

The scheduled-job pods (`component: scheduler`) are already on those lists, as
are the public-demo seed and reset pods (`component: demo-seed`) while demo mode is on.
If you add a workload that opens a PostgreSQL or Valkey connection, add its
`app.kubernetes.io/component` to the allow-lists at the top of
`templates/networkpolicy.yaml` — the policies name their clients by that label,
so a new template breaks isolation without touching the policy file.

## Public demo mode

`demo.enabled=true` (start from `values-demo.yaml`) turns a release into a public,
shared demo. It is **off by default**, and with it off the chart renders exactly
what it rendered before (`scripts/helm-structure-check.sh` section 9 asserts that),
so `helm upgrade` on an existing release changes nothing.

- **The control is the backend's write fence.** `demo.enabled` renders
  `DEMO_MODE=true` into every container that imports Django settings, which arms
  `DemoModeMiddleware`. Every unsafe request is refused with `403 demo_read_only`
  except sign-in/out and card-content edits.
- **Seed and reset.** A post-install/post-upgrade hook Job and a CronJob
  (`demo.reset.schedule`, default hourly, always UTC) run the same pod:
  `migrate_with_lock`, then `seed_demo_data --force --wipe --demo-site --reset-database`.
  That **empties every table**, signs every visitor out, and re-applies the
  published password. The schedule is also rendered as the backend's
  `DEMO_RESET_SCHEDULE`, which drives the visitor countdown. When
  `demo.reset.enabled=false` it is rendered empty, so the login page stops
  promising a reset. A failed reset keeps its Job for `kubectl logs` and is never
  a readiness signal. The reset is containment, not a control.
- **Egress.** A NetworkPolicy limits the backend, analytics, seed/reset and scheduled-job
  pods to DNS and the release's own PostgreSQL and Valkey. Demo mode therefore
  requires `networkPolicy.enabled=true` and the bundled datastores.
- **`helm test`** adds a probe that goes through the frontend Service: the
  published sign-in answers 200, an authenticated `POST /api/v1/boards/` answers
  403 with `demo_read_only`, a seeded card move answers 200, and `site-config`
  publishes `demo_next_reset_at` exactly when the reset runs.
- **Render guards** (`templates/_validate.tpl`) refuse a `loginHint` without
  `demo.enabled`, a demo without both `loginHint` halves or with unsafe
  characters in them, SSO/OAuth, real SMTP, a media PVC, any truthy `debug`
  (not just the literal `true`), NetworkPolicy off, external datastores, and
  `backend.settings.numProxies` unset or below `1`.
- **Client IP.** Behind a tunnel or another proxy, set `backend.settings.numProxies`
  (`NUM_PROXIES`) to the real hop count — including this chart's own frontend
  nginx, which always adds one. With `ingress.enabled` true, `frontend.service.type` `ClusterIP` and the value unset, the chart renders `2`; an explicit value always wins. The demo guard refuses to render below `1`, but it
  cannot know your actual proxy depth: get the count right, not just non-zero.
  `values-demo.yaml` sets `2` for a Cloudflare Tunnel.

Operator guide: [Public demo mode](../../docs/administration/demo-mode.md).
The try.visiban.com runbook, with the preconditions CI cannot check, is
`docs/maintainers/demo-deploy.md`.

## What CI checks

| Job | Proves |
|---|---|
| `helm-lint` | Templates parse; values conform to `values.schema.json`; every overlay is valid; every settings module the chart names exists |
| `helm-template` | Every rendered object is valid Kubernetes (`kubeconform -strict`), including the demo overlay with and without its reset; the deploy contract holds (`scripts/helm-structure-check.sh`), including the demo invariants and a failing render for every demo guard |
| `helm-install` | The chart boots on kind, `helm test` passes, a placeholder SECRET_KEY is rejected, and secrets rotate in a single `helm upgrade`; then `values-demo.yaml` installs, its `helm test` proves the fence, and a reset run leaves the published login working |
| `helm-netpol` | The NetworkPolicies are actually enforced on Calico, allow exactly the intended clients, and deny the rest; in demo mode, the backend and seed pods cannot reach anything outside the pod network |
| `helm-publish` | On a release tag: `appVersion` matches the tag, and the chart is pushed to GHCR and Cosign-signed |

`appVersion` is bumped by `scripts/release.sh` (bare release version, no `v`), so a
maintainer never edits it at tag time; it is also what the pod's `APP_VERSION` env var, and
therefore `GET /api/v1/version/`, reports on Helm installs. `version:` (the chart's own
packaging version) is deliberately *not* moved by a release: bump it by hand, in the MR, when
the chart's templates or values change.

Run the static ones locally:

```bash
bash scripts/helm-structure-check.sh --self-test helm/visiban   # prove the gate can fail
bash scripts/helm-structure-check.sh helm/visiban               # assert the contract
```

The drills need Docker and kind:

```bash
bash scripts/helm-install-drill.sh
bash scripts/helm-netpol-drill.sh
```
