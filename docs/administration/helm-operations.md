# Operate a Helm install

Secrets, external services, pod security, network policies, backups, upgrades, and troubleshooting for a Visiban Helm release.

**Why it matters:** The [Kubernetes quick start](../getting-started/kubernetes.md) gets a release running. This page covers what you tune and fix after that.

See [Kubernetes quick start](../getting-started/kubernetes.md), [Upgrading](upgrade.md), [Zero-downtime upgrade](zero-downtime-upgrade.md), [Back up and restore](backup-and-restore.md).

`<chart-version>` in the commands on this page is the chart version you [picked at install](../getting-started/kubernetes.md#1-get-the-chart); `<installed-chart-version>` is the one `helm list` shows.

## Using a pre-existing Secret

For production clusters, create the Secret outside the chart (for example with Sealed Secrets, External Secrets, or Vault) and reference it:

```bash
helm install visiban oci://ghcr.io/visiban/charts/visiban --version <chart-version> \
  --namespace visiban --create-namespace \
  --set secret.existingSecret=my-visiban-secret \
  --set postgresql.auth.existingSecret=my-visiban-pg-secret \
  ...
```

**`postgresql.auth.existingSecret` supplies the backend's database password too.** With `postgresql.auth.existingSecret`, the bundled PostgreSQL starts with the `password` key of that Secret, and the backend reads the same key into `DATABASE_URL_PASSWORD`. The chart then renders `database-url` without a password, and the backend percent-encodes the password into it, so the password can contain any character and `postgresql.auth.password` is not used. If you also set `secret.existingSecret`, its `database-url` key is used as is and must carry the password itself (`postgres://<user>:<url-encoded-password>@<release>-postgresql:5432/<database>`); the chart then does not set `DATABASE_URL_PASSWORD`.

To create the application Secret by hand:

```bash
# Create the Secret outside Helm (or via your secrets manager)
kubectl create secret generic visiban-credentials -n visiban \
  --from-literal=django-secret-key="$(python3 -c 'import secrets; print(secrets.token_urlsafe(50))')" \
  --from-literal=database-url="postgres://visiban:<url-encoded-password>@<host>:5432/visiban" \
  --from-literal=google-client-id="" \
  --from-literal=google-client-secret="" \
  --from-literal=github-client-id="" \
  --from-literal=github-client-secret="" \
  --from-literal=gitlab-client-id="" \
  --from-literal=gitlab-client-secret=""
```

The PostgreSQL Secret (`visiban-pg-password` here, set with `postgresql.auth.existingSecret`) needs a `password` key.

The chart skips creating its own Secret when `existingSecret` is set. The application Secret needs these keys:

| Key | Description |
|---|---|
| `django-secret-key` | Django `SECRET_KEY` |
| `database-url` | Full `postgres://` connection string |
| `google-client-id` | Google OAuth client ID (empty string if unused) |
| `google-client-secret` | Google OAuth client secret (empty string if unused) |
| `github-client-id` | GitHub OAuth client ID (empty string if unused) |
| `github-client-secret` | GitHub OAuth client secret (empty string if unused) |
| `gitlab-client-id` | GitLab OAuth client ID (empty string if unused) |
| `gitlab-client-secret` | GitLab OAuth client secret (empty string if unused) |
| `oidc-client-id` | OIDC client ID (only if OIDC is enabled) |
| `oidc-client-secret` | OIDC client secret (only if OIDC is enabled) |
| `git-lens-gitlab-token` | Optional `read_api` GitLab token for the Issue Board Lens (read only when `backend.settings.gitLensEnabled` is on; the key may be absent, which keeps GitLab reads anonymous) |
| `metrics-token` | Operational metrics token, only if you set `metrics.existingSecret` to this same Secret. See [Operational metrics](monitoring.md#operational-metrics) |
| `email-password` | SMTP password (only if `backend.email.host` is set or `backend.email.backend` is `smtp`, and `backend.email.existingSecret` is empty) |

## External database and Valkey

To use an existing PostgreSQL or Valkey (or Redis-compatible) instance instead of the bundled ones:

```yaml
# values.override.yaml
postgresql:
  enabled: false

externalDatabase:
  host: "db.example.com"
  port: 5432
  database: visiban
  username: visiban
  # The chart percent-encodes the username and password when it builds the
  # connection URL, so give them verbatim. (Before this was fixed, a password
  # containing "/" broke the URL; if you percent-encoded yours by hand to work
  # around that, put the plain value back before upgrading, or it is encoded twice.)
  password: "strong-password"

valkey:
  enabled: false

externalRedis:
  url: "redis://valkey.example.com:6379/0"
  cacheUrl: "redis://valkey.example.com:6379/1"
```

For high availability, point both URLs at a managed, replicated service that fails over behind one address; the chart does not configure Valkey Sentinel. See [Scaling: Valkey](../architecture/scaling.md#valkey).

### Password for an external Valkey or Redis

Keep the instance's password in a Secret, not in `externalRedis.url`.

**Why it matters:** The chart renders `url` and `cacheUrl` as plain environment values. A password inside them is visible to anyone who can read the Deployment or run `helm get manifest`.

```bash
kubectl -n <namespace> create secret generic visiban-redis \
  --from-literal=redis-password='<the instance password>'
```

```yaml
valkey:
  enabled: false

externalRedis:
  # No password in either URL. An ACL username may stay:
  # rediss://visiban@valkey.example.com:6380/0
  url: "redis://valkey.example.com:6379/0"
  cacheUrl: "redis://valkey.example.com:6379/1"
  existingSecret: visiban-redis
  # existingSecretPasswordKey: redis-password  # the default
```

The backend reads the password as `REDIS_URL_PASSWORD` and percent-encodes it into both URLs itself, so it can contain any character, including `/`, `@`, `:`, and `$`. If the URL has a username (a Redis 6+ ACL user, as on most managed services), the username is kept and the password is added to it.

| Key | Default | Description |
|---|---|---|
| `externalRedis.existingSecret` | empty | Secret holding the external instance's password. Only with `valkey.enabled: false`. |
| `externalRedis.existingSecretPasswordKey` | `redis-password` | Key in that Secret that holds the password. |

**Guardrails:** The install fails with an explanation if `existingSecret` is set and either URL also carries a password, because the two would compete. It also fails if `existingSecret` is set while the bundled Valkey is on, because the setting would be ignored. The bundled Valkey's password is `valkey.auth.*`; see [Valkey password](#valkey-password).

**Existing installs keep working unchanged.** With `existingSecret` empty (the default), a password embedded in `externalRedis.url` is used exactly as before. To move it into a Secret, create the Secret, then in one `helm upgrade` set `externalRedis.existingSecret` and remove the password from both URLs. If the password contains `/`, `@`, `%`, or other reserved characters, put the plain value in the Secret, not the percent-encoded form from your old URL, or it is encoded twice.

**Rotating it:** As with the bundled Valkey, changing the password in the Secret restarts nothing by itself. After you rotate it, run `kubectl -n <namespace> rollout restart deployment -l 'app.kubernetes.io/instance=<release>,app.kubernetes.io/component in (backend,analytics)'`. Scheduled jobs pick up the new value on their next run.

## Bundled Valkey

With `valkey.enabled: true` (the default), the chart runs Valkey itself.

**How it works:** It's a single-replica StatefulSet on the official `valkey/valkey:8-alpine` image, the same major as `docker-compose.prod.yml`. It runs as a non-root user with a read-only root filesystem and no Linux capabilities.

The backend reaches it at `<release>-valkey-primary:6379`. The bundled PostgreSQL and the backend Deployment get the same hardening; see [Pod security](#pod-security).

**Why there's no persistence by default:** Valkey holds only the real-time (Channels) layer and the Django cache. The values it reads:

| Key | Default | Purpose |
|---|---|---|
| `valkey.image.repository` / `valkey.image.tag` | `valkey/valkey` / `8-alpine` | The image. The chart refuses an empty or `latest` tag. |
| `valkey.primary.persistence.enabled` / `.size` / `.storageClass` | `false` / `1Gi` / unset | Keep the append-only file in a PVC across restarts. |
| `valkey.primary.resources` | 100m / 128Mi requests, 150m / 192Mi limits | Container resources. |
| `valkey.primary.maxmemory` | `128mb` | Valkey memory ceiling, kept below the container limit. Empty means no ceiling. |
| `valkey.primary.maxmemoryPolicy` | `volatile-lru` | Eviction policy applied when `maxmemory` is reached. |
| `valkey.commonConfiguration` | AOF on, RDB snapshots off | Extra `valkey.conf` lines. |
| `valkey.auth.enabled` | `false` | Require a password. See [Valkey password](#valkey-password) below. |
| `valkey.auth.password` | empty | Chart-managed password, stored in the `<fullname>-valkey-auth` Secret (`visiban-valkey-auth` for a release named `visiban`, `my-release-visiban-valkey-auth` for `my-release`). |
| `valkey.auth.existingSecret` / `.existingSecretPasswordKey` | empty / `valkey-password` | A Secret you manage instead, and the key that holds the password. |

### Valkey password

!!! danger "An unprotected Valkey exposes the whole backend"
    If `valkey.auth.enabled` and `networkPolicy.enabled` are both off (the chart defaults), any pod in the cluster that can reach the Valkey Service puts the whole backend at risk, including its database access and secrets, not just cached data. Turn on at least one of the two, and both on a shared cluster. Since 1.3 the notes printed by `helm install` and `helm upgrade` warn until you do.

**Turn on Valkey auth.** By default the bundled Valkey has no password, so that upgrading an existing install changes nothing.

The only thing restricting access is the [network policies](#network-policies) below. Those are off by default, and only a CNI that implements them enforces them. (`docker-compose.prod.yml` always runs Valkey with a password.)

Set `valkey.auth.enabled=true` and **exactly one** password source. The install fails with an explanation if you set neither or both. The chart doesn't generate a password for you, because a generated one would change on every render under `helm template` and GitOps tools.

=== "Chart-managed password"

    Add the password to your `values.secret.yaml`, which keeps it out of shell history. If the file already has a `valkey:` block, edit that instead of appending.

    ```bash
    (umask 077; cat >> values.secret.yaml <<EOF
    valkey:
      auth:
        password: "$(openssl rand -hex 32)"
    EOF
    )
    helm upgrade --install visiban oci://ghcr.io/visiban/charts/visiban --version <chart-version> \
      -f my-values.yaml -f values.secret.yaml \
      --set valkey.auth.enabled=true
    ```

    The chart stores the password in the `<fullname>-valkey-auth` Secret. `<fullname>` is the release name when it already contains `visiban` (`visiban`, `visiban-prod`), and `<release>-visiban` otherwise (`my-release-visiban`), unless `fullnameOverride` is set. The Secret is part of the Helm release record, like every chart-managed credential.

=== "Your own Secret"

    ```bash
    kubectl -n <namespace> create secret generic visiban-valkey \
      --from-literal=valkey-password="$(openssl rand -hex 32)"
    helm upgrade --install visiban oci://ghcr.io/visiban/charts/visiban --version <chart-version> -f my-values.yaml \
      --set valkey.auth.enabled=true \
      --set valkey.auth.existingSecret=visiban-valkey
    ```

    Use `valkey.auth.existingSecretPasswordKey` if the password is under a key other than `valkey-password`. This works with or without `secret.existingSecret`. The password never passes through Helm.



**Rotating the password restarts nothing by itself,** with either source. The chart deliberately adds no checksum annotation for it: a hash of the password on a pod could be cracked offline by anyone who can read pods but not Secrets. After you change the password (a `helm upgrade` with a new `valkey.auth.password`, or an edit to your own Secret), restart Valkey and the backend together:

```bash
kubectl -n <namespace> rollout restart statefulset,deployment \
  -l 'app.kubernetes.io/instance=<release>,app.kubernetes.io/component in (valkey,backend,analytics)'
```

That label selector matches the Valkey StatefulSet (`<release>-valkey`), the backend Deployment (`<fullname>-backend`: `visiban-backend` for a release named `visiban`, `my-release-visiban-backend` for `my-release`) and the analytics Deployment (`<fullname>-analytics`), and nothing else, whatever the release is called.

**Watch out:** Until they restart, the backend and analytics can't reach Valkey, so do this at a quiet moment. Scheduled jobs pick up the new password on their next run. Turning auth on or off, or switching between the two sources, changes the pod specs, so that `helm upgrade` restarts them without this step.

**Where the password goes:** It can contain any character, including `/`, `@`, `:`, and `$`. It never appears in a ConfigMap, a plain environment value, or a URL the chart renders.

Valkey gets it from the Secret as `--requirepass`, and its health probes authenticate with the same Secret value. The backend reads it into `REDIS_URL_PASSWORD` and percent-encodes it into `REDIS_URL` and `REDIS_CACHE_URL` itself; those two variables keep their password-free values. If the Secret's value is empty, Valkey refuses to start rather than run without a password.

For a password-protected Valkey or Redis outside the cluster, see [Password for an external Valkey or Redis](#password-for-an-external-valkey-or-redis).

**Chart 0.5.0 replaced the Bitnami subchart.** Earlier development builds of the 1.2 chart ran Valkey through the Bitnami `valkey` subchart, whose default image was the floating `bitnami/valkey:latest`. See the [upgrade note](upgrade/1.2-deployment.md) for what `helm upgrade` does to an existing install.

## Pod security

Every pod the chart renders runs non-root, read-only, and with no capabilities. That covers every long-running or scheduled workload:

- the backend Deployment, including its `migrate`, `collectstatic`, and `bootstrap` init containers
- the analytics Deployment, including its init containers
- the frontend (nginx) Deployment
- the bundled PostgreSQL and Valkey StatefulSets
- the [scheduled jobs](#scheduled-jobs) CronJobs
- the demo seed Job/CronJob

Each of them runs:

- as a non-root user (`runAsNonRoot: true`, a numeric `runAsUser`/`runAsGroup`)
- with `seccompProfile: RuntimeDefault`
- with `allowPrivilegeEscalation: false`
- with a read-only root filesystem
- with every Linux capability dropped (`capabilities.drop: [ALL]`)
- with no mounted ServiceAccount token (`automountServiceAccountToken: false`)

**Scratch space is `emptyDir`, never the root filesystem.** That covers:

- `/tmp` on the backend's four containers, on PostgreSQL, and on the frontend
- PostgreSQL's `/var/run/postgresql` socket directory
- the backend's `collectstatic` output (`STATIC_ROOT`)
- nginx's `/var/cache/nginx` (its client, proxy, and fastcgi buffering temp dirs) and `/run` (`nginx.pid`, `nginx.lock`)

The bundled Valkey needs no `/tmp` mount. It only ever writes to `/data` and `/etc/valkey`, which are already `emptyDir`/`ConfigMap` mounts.

**What you can override:** The bundled Valkey's hardening (chart 0.5.0) is fixed. You can override the backend and analytics Deployments' (one setting for both), the bundled PostgreSQL StatefulSet's (chart 0.6.0), and the frontend Deployment's (chart 0.7.0):

| Key | Default | Purpose |
|---|---|---|
| `backend.securityContext.pod` | `runAsNonRoot: true`, `runAsUser`/`runAsGroup: 1001`, `seccompProfile: RuntimeDefault` | Pod-level `securityContext` for the backend and analytics Deployments. |
| `backend.securityContext.container` | `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true`, `capabilities.drop: [ALL]` | Container-level `securityContext`, applied to every backend and analytics container (init and app). |
| `postgresql.securityContext.pod` | `runAsNonRoot: true`, `runAsUser`/`runAsGroup`/`fsGroup: 999`, `seccompProfile: RuntimeDefault` | Pod-level `securityContext` for the bundled PostgreSQL StatefulSet. |
| `postgresql.securityContext.container` | `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true`, `capabilities.drop: [ALL]` | Container-level `securityContext` for the `postgresql` container. |
| `frontend.securityContext.pod` | `runAsNonRoot: true`, `runAsUser`/`runAsGroup: 101`, `seccompProfile: RuntimeDefault` | Pod-level `securityContext` for the frontend (nginx) Deployment |
| `frontend.securityContext.container` | `allowPrivilegeEscalation: false`, `readOnlyRootFilesystem: true`, `capabilities.drop: [ALL]` | Container-level `securityContext` for the `frontend` container. |

**Yes, but:**

- **`frontend.securityContext.pod`:** `101` is `nginx:1.30-alpine`'s built-in `nginx` user and group.

The chart doesn't validate these blocks. All three are passed through with `toYaml`, like `backend.resources`. You can override any block wholesale, for example if your base image can't run as the chart's numeric UID or needs a writable root filesystem. To run the bundled PostgreSQL with a writable root filesystem, on an image that writes somewhere this chart doesn't mount an `emptyDir`:

```yaml
# values.override.yaml
postgresql:
  securityContext:
    container:
      allowPrivilegeEscalation: false
      readOnlyRootFilesystem: false
      capabilities:
        drop: ["ALL"]
```

`scripts/helm-structure-check.sh` asserts `runAsNonRoot` and a full capability drop on every rendered pod, with no exclusions.

**The frontend container listens on 8080, not 80 (chart 0.7.0).** The published frontend image now runs as the non-root `nginx` user (uid 101) and listens on 8080 by itself, so it needs no chart overrides.

- **Direct `docker run` users** must publish `-p 80:8080`.
- **The production Compose file is unaffected.** Its `frontend-build` job only copies the static files into a volume that the stock `nginx` service serves on 80/443.
- **The frontend Service's port is unchanged** (`frontend.service.port`, `80` by default). The Service targets the container by its named `http` port, which follows automatically.
- **The one visible change:** a `kubectl port-forward <frontend-pod> 8080:80` run directly against the pod, bypassing the Service. The NOTES printed after `helm install`/`helm upgrade` already show the new `8080:8080`, but a script or alias built from older NOTES output needs updating.

**Why 8080:** `nginx:1.30-alpine` can't bind a port below 1024 as the non-root `frontend.securityContext.pod.runAsUser` without `CAP_NET_BIND_SERVICE`. That capability doesn't help either.

Docker's and containerd's runc-based runtimes don't add a capability to an already non-root process's effective or ambient set from `capabilities.add` alone, so the process can never use it (verified empirically against `nginx:1.27-alpine`). Moving to an unprivileged port needs no capability at all.

## Network policies

Turn on network policies to restrict pod-to-pod traffic to only the paths Visiban needs. Do this for every new install.

**Existing install?** First list what connects to the release besides your ingress controller, for example a metrics scraper or a script that calls the backend or the database Service. The policies block all of it. To go back, set `networkPolicy.enabled=false` and upgrade again.

Since 1.3 the install notes end with a security warning until the policies are on:

```bash
helm install visiban oci://ghcr.io/visiban/charts/visiban --version <chart-version> \
  --namespace visiban --create-namespace \
  --set networkPolicy.enabled=true \
  ...
```

**What's allowed:**

- Ingress controller → frontend (port 8080, the frontend container's own listen port; the frontend Service itself still fronts port 80 by default)
- Frontend (and the `helm test` probe) → backend (port 8000)
- Frontend → analytics pods (port 8001, only while `backend.analyticsProcess.enabled`; see [Analytics process](configuration-network.md#analytics-process))
- The peers you list in `metrics.networkPolicy.from` → the metrics port (9464) on the backend and analytics pods, only while [operational metrics](monitoring.md#operational-metrics) are on. The list is empty by default, which admits nobody
- Backend and analytics → PostgreSQL (port 5432)
- Backend and analytics → Valkey (port 6379)

The backend and analytics entries cover migrations too, because they run as an init container of those pods and carry their labels. All other ingress to Visiban pods is denied.

!!! warning "Your CNI must *enforce* NetworkPolicy, not just accept it"
    You need Calico, Cilium, or a managed equivalent.

    A CNI that doesn't implement NetworkPolicy (including **kind's default `kindnetd`**) admits these objects, lists them under `kubectl get netpol`, and then ignores them completely. There's no warning and no error. A clean install on such a cluster is not evidence the policies work.

    Confirm enforcement instead of assuming it: run a pod with no Visiban labels and check that it can't reach the database.

    ```bash
    kubectl run netpol-probe -n visiban --rm -i --restart=Never \
      --image=busybox:1.36 -- nc -z -w 5 visiban-postgresql 5432
    ```

    This must **fail**. If it succeeds, your policies aren't being enforced.

**Watch out: new workloads are denied by default.** The policies name allowed clients by `app.kubernetes.io/component`. If you add a workload that opens a PostgreSQL or Valkey connection, add its component to the allow-lists at the top of `templates/networkpolicy.yaml`. Otherwise it's denied, and that usually shows up as an install that hangs, not as an explicit error.

## Media persistence

User-uploaded attachments are stored on a PersistentVolumeClaim (`<fullname>-media`, 5 Gi by default; `visiban-media` for a release named `visiban`, `my-release-visiban-media` for `my-release`). The backend pod mounts it read-write. The frontend nginx pod does not mount it: attachment downloads are streamed through Django.

```yaml
backend:
  mediaPersistence:
    enabled: true
    size: 10Gi
    accessModes:
      - ReadWriteOnce
    # storageClassName: "gp3"
```

**Watch out:** If you run more than one backend replica on **different nodes**, the PVC must support `ReadWriteMany` (RWX), or use a pod affinity rule to keep the backend pods on the same node. Or turn on `backend.objectStorage` and turn the media PVC off. The frontend pods can run on any node.

To use an `emptyDir` instead (data lost on pod restart):

```bash
--set backend.mediaPersistence.enabled=false
```

**Kept on uninstall** *(1.3+)*: the media PVC carries `helm.sh/resource-policy: keep` (`backend.mediaPersistence.keepOnUninstall`, default `true`), so `helm uninstall` no longer deletes your attachments.

## Backups

**Off by default.** Set `backup.enabled=true` before your team starts using the board. Schedule, retention, off-cluster copies, and restore steps are in [Back up and restore](backup-and-restore.md#kubernetes-helm).

## Scaling

Analytics runs as its own Deployment by default (see [Analytics process](configuration-network.md#analytics-process)); its replica count follows the backend's unless you set it.

The chart defaults to one replica of each workload. Before you raise `backendReplicaCount`, work through [Scaling](../architecture/scaling.md#application-server-daphne-asgi): media storage, rollouts, and disruption budgets all need attention.

## Scheduled jobs

**Off by default.** An install that hasn't turned them on sends no due-date or staleness notifications.

**How it works:** The due-date and staleness notification scans, and the retention prunes, run as Kubernetes CronJobs rendered from `scheduledJobs` in `values.yaml`. Turn them on:

```bash
helm upgrade visiban oci://ghcr.io/visiban/charts/visiban --version <installed-chart-version> --namespace visiban --reuse-values \
  --set scheduledJobs.enabled=true
```

That schedules `notify_due_soon` (07:00), `notify_stale_cards` (08:00), `notify_needs_reassignment` (07:30), `compute_health_status` (02:00, which only touches boards with [auto health status](../features/health-status.md) turned on), `sweep_webhook_secrets` (04:00, which deletes expired previous webhook signing secrets) and `clearsessions` (04:30, which removes expired sign-in sessions). The two prune jobs delete data, so you turn each on individually. [Scheduled Jobs](scheduled-jobs.md) covers every key, and how to check and trigger runs.

## Health check endpoints

The backend exposes two health endpoints for liveness and readiness probes:

| Endpoint | Purpose | Checks |
|---|---|---|
| `/api/health/liveness/` | Is the process alive? | HTTP 200 if the ASGI server responds |
| `/api/health/readiness/` | Can the process serve traffic? | HTTP 200 if the database is reachable; a Valkey outage reports `degraded` with HTTP 200 |

They also work for external load balancer health checks. The readiness probe uses `initialDelaySeconds: 5` and `failureThreshold: 3`, so a pod leaves the Service within about 35 seconds of a database failure. A Valkey outage does not remove pods: REST traffic keeps flowing with realtime updates paused, as described in [Health API](../api/health.md#get-apihealthreadiness).

## OpenAPI schema

The nginx ingress proxies `/api/` to the backend, so the schema endpoints work at your ingress host with no extra configuration. Sign in first: they require an authenticated session or PAT (a scoped PAT needs the `read` scope; see [OpenAPI](../api/openapi.md)).

```
https://<ingress-host>/api/schema/swagger-ui/
https://<ingress-host>/api/schema/redoc/
https://<ingress-host>/api/schema/
```

The backend port is **not** exposed outside the cluster. To debug directly:

```bash
kubectl port-forward -n visiban svc/<fullname>-backend 8000:8000   # <fullname>: visiban for release visiban, my-release-visiban for my-release
# then: http://localhost:8000/api/schema/swagger-ui/
# (send the real Host header, or put `localhost` in backend.settings.allowedHosts
#  together with backend.settings.allowUnsafeHosts=true)
```

## Sample data

The backend image ships the sample boards: **Import** on the dashboard → **Set up for a job**. See [Sample boards](../getting-started/sample-boards.md).

<a id="apparmor-ubuntu-2604"></a>

## PostgreSQL restart loop on Ubuntu 26.04 (AppArmor)

On Ubuntu 26.04, a fresh install can stay unready for good. AppArmor denies signals between processes inside a container, so the bundled PostgreSQL can't checkpoint or finish recovery.

**What you see:**

- The PostgreSQL pod restarts in a loop, because its liveness probe keeps killing it.
- The backend pod stays in `Init:0/3` (analytics pods in `Init:0/2`).
- The PostgreSQL log shows these lines:

```text
FATAL:  could not signal for checkpoint: Permission denied
LOG:  issuing SIGKILL to recalcitrant children
```

**Watch out:** A running install may start failing after its pods are recreated. This is not verified: on the node where the problem was seen, an older PostgreSQL pod ran normally with a different AppArmor label, and why the labels differed is not known.

### Platform status

Only Ubuntu 26.04 has been checked.

| Platform | Status |
|---|---|
| Ubuntu 26.04 (Kubernetes install) | Checked: affected |
| Other Ubuntu releases | Untested |
| RHEL and compatible (SELinux rather than AppArmor) | Untested |
| Debian, SUSE, and other distributions | Untested |
| Docker Compose installs, including on Ubuntu 26.04 | Untested |

Only Ubuntu 26.04 has been checked. Other platforms are untested.

The check was made on 2026-11-30 with Ubuntu 26.04.1 LTS, kernel `7.0.0-44-generic`, AppArmor parser 5.0.2, k3s `v1.36.2+k3s1`, Visiban `v1.3.0-alpha.1`, and `values-demo.yaml`.

**Only PostgreSQL has shown it so far.** When the backend, frontend, and Valkey containers were each restarted once on Ubuntu 26.04, the kernel log showed no signal denial. See [what the workaround check showed](#apparmor-ubuntu-2604-workaround).

### Confirm it

These commands assume the release and namespace are both `visiban`. The PostgreSQL pod is `<release>-postgresql-0`.

1. Check the node's OS, kernel, and container runtime:

    ```bash
    kubectl get nodes -o wide
    ```

2. Read the PostgreSQL log, including the run before the last restart:

    ```bash
    kubectl logs -n visiban visiban-postgresql-0
    kubectl logs -n visiban visiban-postgresql-0 --previous
    ```

3. On the node that runs the pod, search the kernel log:

    ```bash
    sudo journalctl -k | grep 'apparmor="DENIED"' | grep 'operation="signal"'
    ```

    This problem shows a line containing these fields:

    ```text
    apparmor="DENIED" operation="signal" profile="cri-containerd.apparmor.d" comm="postgres" requested_mask="send" peer="cri-containerd.apparmor.d//&unconfined"
    ```

4. Read the container's AppArmor label. The command can fail while the container is restarting, so run it again if it does:

    ```bash
    kubectl exec -n visiban visiban-postgresql-0 -c postgresql -- cat /proc/self/attr/current
    ```

    On a containerd version without the fix, an affected container's label contains `cri-containerd.apparmor.d//&unconfined`. The label alone doesn't show the problem: the [containerd fix](#upstream-fix-status) allows signals to this stacked label instead of removing it, so the label still appears on fixed versions. The `DENIED` line in step 3 is the sign.

<a id="apparmor-ubuntu-2604-workaround"></a>

### Workaround (confirmed on one setup)

The override below was confirmed on 2026-11-30 on one setup: Ubuntu 26.04, k3s `v1.36.2+k3s1`, chart `0.8.0-alpha.1`, and `values-demo.yaml`. With it applied:

- The PostgreSQL container's AppArmor label read `unconfined`.
- The PostgreSQL pod was `1/1` with no restarts, and the release reached `deployed`.
- Both `helm test` suites passed.
- The backend egress restriction still applied: the backend was denied, while an unlabeled control pod connected.

No `DENIED` entries from the release's backend, frontend, or Valkey containers were seen in the kernel log in the minutes after install.

Their shutdown and restart paths were checked on 2026-12-17 on the same Ubuntu 26.04.1 node, on a second release of the chart. The backend Deployment (both its containers: analytics ran beside the backend then) and the frontend Deployment were restarted with `kubectl rollout restart`, and the Valkey pod was deleted, once each.

All of them came back, the Valkey pod finished shutting down in under a second, and the kernel log showed no `operation="signal"` denials. The webhook dispatcher was not deployed on that release, so it was not checked.

!!! warning "Not confirmed"
    `values-demo.yaml` turns PostgreSQL persistence off. The override is not confirmed with persistence on (a PersistentVolumeClaim), or when you upgrade an existing release. Other platforms are untested.

Run the PostgreSQL container without an AppArmor profile:

```yaml
# apparmor-override.yaml
postgresql:
  securityContext:
    container:
      appArmorProfile:
        type: Unconfined
```

**The trade-off:** AppArmor no longer confines the PostgreSQL container, so you lose that layer of isolation between the database process and the node. The override changes no other container. The PostgreSQL container keeps the rest of its [pod security](#pod-security) defaults: non-root, read-only root filesystem, all capabilities dropped, no privilege escalation, and the `RuntimeDefault` seccomp profile.

**Requirements:**

- Kubernetes 1.30 or later, for the `appArmorProfile` field.
- A namespace that allows it. The `baseline` and `restricted` Pod Security Standards reject an `Unconfined` AppArmor profile.

**Apply it:** on a new install, add `-f apparmor-override.yaml` to the `helm install` command in [step 3](../getting-started/kubernetes.md#3-install). On an existing release, use `helm upgrade`.

!!! danger "With persistence off, this upgrade can erase the database"
    The override changes the PostgreSQL pod template, so the `helm upgrade` itself can make the StatefulSet replace the pod. With persistence off, the database is on an `emptyDir` volume and is erased with the pod. Back up anything you need first.

```bash
helm upgrade visiban oci://ghcr.io/visiban/charts/visiban --version <installed-chart-version> --namespace visiban --reuse-values \
  -f apparmor-override.yaml
```

Pass the file again on every later `helm upgrade` that doesn't use `--reuse-values`, or the setting is dropped.

A StatefulSet may not replace a pod that never became ready. If the PostgreSQL pod doesn't restart with the new setting, delete it.

With persistence on (the default), the data stays on its PersistentVolumeClaim. With persistence off, deleting the pod erases the database.

```bash
kubectl delete pod -n visiban visiban-postgresql-0
```

Then run the label check above, which should now read `unconfined`, and run `helm test`. If it works, or doesn't, please report it on the [issue tracker](https://gitlab.com/visiban/visiban/-/issues).

### Upstream fix status

Re-checked on 2026-12-07: **containerd v2.3.8 and v2.4.3, both released 2026-12-03, are the first releases with a fix.** No k3s release found contains it yet.

- containerd tracks the problem in [containerd#14485](https://github.com/containerd/containerd/issues/14485). The fix, [containerd#14487](https://github.com/containerd/containerd/pull/14487), merged to the main branch on 2026-11-16. v2.3.8 includes it through [containerd#14590](https://github.com/containerd/containerd/pull/14590), and v2.4.3 through [containerd#14591](https://github.com/containerd/containerd/pull/14591).
- The 2.0 branch has a merged backport ([containerd#14589](https://github.com/containerd/containerd/pull/14589)) but no release after v2.0.14, and no backport to the 2.2 branch was found. The newest 2.2 and 2.0 releases (v2.2.10, v2.0.14) date from 2026-10-13 and don't contain the fix.
- [k3s#13625](https://github.com/k3s-io/k3s/issues/13625) is closed, but it was closed before a fix existed. The newest stable k3s releases found (`v1.37.3+k3s1` and `v1.36.7+k3s1`, both 2026-12-02) still embed containerd 2.3.7, so they are not fixed. A k3s maintainer wrote there that k3s will update when a newer containerd release, likely v2.3.8, is available.
- The fix is known from the containerd release notes only. No fixed version has been tested on a node.

Check the release notes of your containerd or k3s version for containerd#14487 or its backport before you rely on an upgrade.

**After you upgrade containerd or k3s to a fixed version, reboot the node.** containerd doesn't reload its default AppArmor profile if a profile with that name is already loaded, so after an in-place upgrade the old rules stay in effect. If you applied the override, remove it only after the reboot. Removing it changes the PostgreSQL pod template again, so with persistence off it can also erase the database.

The reboot step comes from reading the [containerd source](https://github.com/containerd/containerd/blob/release/2.3/contrib/apparmor/apparmor.go); it has not been tested on a node.

## Upgrading PostgreSQL major versions

**Bitnami PostgreSQL:** Chart 0.8.0 removed the opt-in Bitnami `postgresql` subchart (`postgresql.subchartEnabled`), which never rendered with the chart's values; `postgresql.subchartEnabled: true` now fails the render. The chart has no subchart dependencies. See the [upgrade note](upgrade/1.3-deployment.md) if a release still runs it.

Compose and Helm both ship **PostgreSQL 17**. PostgreSQL 15 to 18 is supported; see [Supported PostgreSQL versions](upgrade.md#supported-postgresql-versions), which also applies to an `externalDatabase`.

Coming from a release that used PostgreSQL 16, export your data first: major version upgrades are not performed in-place. See the steps below.

The bundled PostgreSQL does not upgrade major versions in place. To move from PostgreSQL 16 to a chart that bundles 17, migrate your data with a dump and restore. The user and database names below are the chart defaults (`postgresql.auth.username` and `postgresql.auth.database`).

1. **Set the names once, and stop the writers:** remove the backend HorizontalPodAutoscaler if you enabled it (it would scale the backend back up), scale the backend, analytics and the webhook dispatcher to zero, and suspend the scheduled-job CronJobs if you enabled them:
   ```bash
   NS=visiban
   RELEASE=visiban
   BACKEND=visiban-backend   # the backend Deployment (kubectl -n "$NS" get deploy)
   ANALYTICS=visiban-analytics   # the analytics Deployment, if enabled
   DISPATCHER=visiban-webhook-dispatcher   # the webhook dispatcher Deployment, if enabled
   kubectl -n "$NS" delete hpa "$BACKEND" --ignore-not-found
   kubectl -n "$NS" scale deployment/"$BACKEND" --replicas=0
   # The analytics Deployment (1.3+); NotFound is fine
   kubectl -n "$NS" scale deployment/"$ANALYTICS" --replicas=0
   # NotFound is fine if you don't run the dispatcher
   kubectl -n "$NS" scale deployment/"$DISPATCHER" --replicas=0
   for cj in $(kubectl -n "$NS" get cronjob -o name); do
     kubectl -n "$NS" patch "$cj" -p '{"spec":{"suspend":true}}'
   done
   ```

2. **Export data from the running PostgreSQL 16 pod.** `--no-owner --no-privileges` keeps the dump restorable as a different database user:
   ```bash
   kubectl -n "$NS" exec "$RELEASE-postgresql-0" -- \
     pg_dump --no-owner --no-privileges -U visiban -d visiban > visiban_backup.sql
   ```

3. **Verify the dump before deleting anything.** A failed `pg_dump` leaves an empty or truncated file, and the next step deletes the only other copy:
   ```bash
   if [ -s visiban_backup.sql ] && grep -q 'PostgreSQL database dump complete' visiban_backup.sql; then
     echo "dump OK"
   else
     echo "DUMP INCOMPLETE: stop here and fix the dump"
   fi
   ```
   Continue only on `dump OK`.

4. **Delete the StatefulSet and its PersistentVolumeClaim** (this removes the old data volume). Deleting the StatefulSet first lets the claim go away instead of staying in `Terminating` under a running pod; the next upgrade recreates both:
   ```bash
   kubectl -n "$NS" delete statefulset "$RELEASE-postgresql"
   kubectl -n "$NS" delete pvc "data-$RELEASE-postgresql-0"
   ```

5. **Upgrade the Helm release with the backend still at zero** and the autoscaler and webhook dispatcher off, whatever your values file says. These keys were added in 1.3, and a 1.2 chart rejects them, so leave those three `--set` lines out there.

    This provisions a fresh PostgreSQL 17 pod, and keeps the backend from migrating and seeding the empty database before the restore. The new data directory takes its password from `postgresql.auth.password`, which must be your own value (the placeholder fails the render):
   ```bash
   helm upgrade "$RELEASE" oci://ghcr.io/visiban/charts/visiban --version <chart-version> --namespace "$NS" -f my-values.yaml \
     --set-string postgresql.auth.password="$PG_PASSWORD" \
     --set backendReplicaCount=0 \
     --set backendAutoscaling.enabled=false \
     --set backend.analyticsProcess.enabled=false \
     --set webhooks.dispatcher.enabled=false
   kubectl -n "$NS" rollout status statefulset/"$RELEASE-postgresql" --timeout=180s
   ```

6. **Restore, then start the backend.** `psql -1 -v ON_ERROR_STOP=1` runs the whole file as one transaction, so a failure rolls everything back and leaves the database empty; `ON_ERROR_STOP` alone would not, because each statement of a plain dump commits on its own. The final upgrade (without the overrides from step 5, so your values file applies again) runs only if `psql` exits 0. If it does not, the backend stays at zero: fix the cause and run this block again, which recreates the database first:
   ```bash
   kubectl -n "$NS" exec "$RELEASE-postgresql-0" -- dropdb -U visiban --force --if-exists visiban
   kubectl -n "$NS" exec "$RELEASE-postgresql-0" -- createdb -U visiban visiban
   kubectl -n "$NS" exec -i "$RELEASE-postgresql-0" -- \
     psql -U visiban -d visiban -1 -v ON_ERROR_STOP=1 < visiban_backup.sql \
     && helm upgrade "$RELEASE" oci://ghcr.io/visiban/charts/visiban --version <chart-version> --namespace "$NS" -f my-values.yaml \
          --set-string postgresql.auth.password="$PG_PASSWORD"
   ```
   The upgrade does not resume CronJobs suspended in step 1; resume each one with `kubectl -n "$NS" patch cronjob <name> -p '{"spec":{"suspend":false}}'`.

## Email confirmation

> **Changed in 1.3**

`backend.settings.emailVerification` is empty by default, and the chart then sets no `EMAIL_VERIFICATION`. A site admin decides with [**Require email confirmation**](authentication.md#require-email-confirmation), without a rollout.

Set the value to `optional`, `mandatory` or `none` to fix the mode for the release. The setting is then read-only. The shipped `values-prod.yaml` sets `mandatory`.

**Watch out:** `helm upgrade --reuse-values` from a release before 1.3 keeps its default, `optional`. Add `--set backend.settings.emailVerification=""` to hand the choice to the setting.

## Django admin access

The Django admin panel (`/admin/`) is restricted to loopback at both the nginx and Django layers. There are two ways in.

**Port-forward (default):** for occasional access from one workstation.

```bash
kubectl port-forward -n visiban svc/visiban-backend 8000:8000
# Then open http://localhost:8000/admin/
# (send the real Host header; a `localhost` entry in backend.settings.allowedHosts
#  also needs backend.settings.allowUnsafeHosts=true, the chart no longer adds it)
```

**IP allowlist:** for persistent access from a bastion or VPN host. Set `backend.settings.adminAllowedIPs` to a comma-separated list of IPs and/or CIDR ranges:

```bash
helm upgrade visiban oci://ghcr.io/visiban/charts/visiban --version <installed-chart-version> --reuse-values \
  --set backend.settings.adminAllowedIPs="10.0.0.0/8,192.168.42.7"
```

**How it works:** Both the frontend nginx config and Django's `AdminIPRestrictionMiddleware` enforce the allowlist, for defense in depth. Both accept CIDR ranges (for example `10.0.0.0/8`) as well as individual IPs. See [Secret Rotation](secret-rotation.md#helm).

### Limit admin sign-in attempts

<span class="vb-version" title="Added in 1.3">1.3+</span>

`frontend.adminSignInRate` limits how often one client address may submit the `/admin/` sign-in form, as an nginx rate. Two more attempts are allowed at once; the next gets a `429`. Other admin pages are not limited.

```yaml
frontend:
  adminSignInRate: "5r/m"
```

**Why it's off by default:** an address is not always one person. nginx reads the client's address from `X-Forwarded-For` with `backend.settings.numProxies`, as the backend does. Where a load balancer or a node replaces client addresses with its own, everyone shares one, and a single client could use up the limit for every admin.

**Before you turn it on,** look at the frontend pod's log. Each line ends with the forwarded addresses, and they should differ from visitor to visitor. A `kubectl port-forward` to the backend doesn't go through nginx, so it still works when the limit is reached.

## Uninstalling

```bash
helm uninstall visiban --namespace visiban
```

**What's removed:** every Kubernetes resource the chart created. The chart declares no Helm install hooks, and hook resources are the ones Helm would leave behind.

**Yes, but: PersistentVolumeClaims stay.** The bundled PostgreSQL's PVC comes from its StatefulSet, which Kubernetes never deletes; the media PVC and the backup PVC are annotated `helm.sh/resource-policy: keep` (the media PVC since 1.3). Delete them by hand to remove all data:

```bash
kubectl delete pvc -n visiban -l app.kubernetes.io/instance=visiban
```
