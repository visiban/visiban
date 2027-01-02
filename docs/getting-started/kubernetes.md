# Run Visiban on Kubernetes with one Helm command

One `helm install` brings up Visiban with its bundled PostgreSQL and Valkey. Then `helm test` proves the install end to end.

**Why it matters:** The chart runs migrations safely across replicas, hardens every pod by default, and ships as a signed OCI artifact. You don't have to assemble any of that yourself.

**Single server? Use Docker Compose.** If you are deploying to a single server, the [Docker Compose installation](installation.md) is simpler. This page is for Kubernetes clusters.

In context:

- **Five steps:** pick a chart version, write your values files, install, retrieve the admin password, and verify.
- **Then tune:** TLS, external databases, Valkey auth, network policies, scaling, and scheduled jobs.

<a id="prerequisites"></a>

**You need:**

| Requirement | Minimum version |
|---|---|
| Kubernetes cluster | 1.25+ |
| Helm | 3.12+ |
| kubectl | configured for your cluster |
| Ingress controller | nginx-ingress-controller recommended |
| cert-manager | 1.12+, for the TLS certificate that step 3 expects (optional [without TLS](#deploying-without-tls)) |
| CNI with NetworkPolicy support (optional) | Calico, Cilium, etc., for network isolation |

!!! warning "Ubuntu 26.04: the bundled PostgreSQL can fail to start"
    On an Ubuntu 26.04 node, AppArmor can block signals between PostgreSQL's processes, and the install never becomes ready. Read [PostgreSQL restart loop on Ubuntu 26.04](../administration/helm-operations.md#apparmor-ubuntu-2604) before you install there.

    Only Ubuntu 26.04 has been checked. Other platforms are untested.

## Quick start

### 1. Get the chart

Since 1.2, the chart is published as a signed OCI artifact at `oci://ghcr.io/visiban/charts/visiban`. You don't need a clone. Pick a chart version and keep it for every command below:

```bash
helm show chart oci://ghcr.io/visiban/charts/visiban            # newest stable chart
helm show chart oci://ghcr.io/visiban/charts/visiban --devel    # newest, pre-releases included

export CHART_VERSION=<chart-version>   # the `version:` line, not `appVersion:`
helm show values oci://ghcr.io/visiban/charts/visiban --version "$CHART_VERSION"
```

**Watch out: always pass `--version`.** Without it, Helm takes the newest stable chart, which can be older than this page. Anything marked *added in 1.3* needs a chart whose `appVersion` is 1.3, pre-releases included. The chart version also sets the image tags.

The chart and the images it pulls are cosign-signed. Verify them before you install: see [Verifying release images and the Helm chart](../administration/image-verification.md#verify-the-helm-chart).

### 2. Create a secrets file

Write two files and keep both: every later `helm upgrade` needs them again.

`values.secret.yaml` holds the secrets. This command generates them without putting them in your shell history:

```bash
(umask 077; cat > values.secret.yaml <<EOF
secret:
  djangoSecretKey: "$(python3 -c 'import secrets; print(secrets.token_hex(50))')"

postgresql:
  auth:
    password: "$(openssl rand -hex 32)"

valkey:
  auth:
    enabled: true
    password: "$(openssl rand -hex 32)"
EOF
)
```

`values.yaml` holds everything else. Replace `boards.example.com` with your host name:

```yaml
ingress:
  host: boards.example.com
  tls:
    enabled: true
    secretName: visiban-tls
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod

backend:
  settings:
    allowedHosts: boards.example.com
    corsAllowedOrigins: https://boards.example.com
    frontendUrl: https://boards.example.com
    siteDomain: boards.example.com

networkPolicy:
  enabled: true
```

**Keep the Valkey password and the network policies on.** The chart leaves both off by default so that an upgrade changes nothing for existing installs. Network policies need a CNI that enforces them, such as Calico or Cilium; without one they have no effect. See [Network policies](../administration/helm-operations.md#network-policies).

**Email can wait.** Since 1.2, `backend.email.backend` defaults to `""` (unset) instead of `"smtp"`. You can install first, and a superuser can then configure SMTP from **Site admin → Email**, with no redeploy. To set it up now, add this under `backend:` in `values.secret.yaml`:

```yaml
backend:
  email:
    host: "smtp.yourprovider.com"
    port: 587
    user: "smtp-username"
    password: ""           # SMTP password
    fromAddress: "noreply@yourdomain.com"
    useTls: true
```

The chart's render-time check for a placeholder `fromAddress` (for example `noreply@example.com`) fires only when `backend.email.host` is set.

**Watch out: setting `backend.email.backend` locks the UI.** Set it only if you want env-only email configuration. Doing so pins the backend and **disables** the Site admin → Email UI. Filling in `host`, `user`, and `password` alone doesn't pin it.

- **SMTP:** fill in `host`, `port`, `user`, `password`, and `fromAddress`. For implicit TLS (port 465), use `backend.email.useSsl` instead of `useTls`.

    With `backend.email.backend` left empty, the password still reaches the backend and **Site admin → Email** stays available. Set `backend.email.backend: "smtp"` to pin env-only configuration instead.
- **Console (no SMTP):** set `backend.email.backend: "console"` and leave the other fields blank. Emails go to stdout.

!!! warning "Never commit `values.secret.yaml`"
    Keep it out of version control, and keep a copy somewhere safe. Never pass a secret with `--set`: it leaks to shell history (`~/.bash_history`), `/proc/*/cmdline`, and process listings visible to other users on the host.

    For production clusters, use a secrets manager (Sealed Secrets, External Secrets Operator, or Vault) and reference an `existingSecret`. See [Using a pre-existing Secret](../administration/helm-operations.md#using-a-pre-existing-secret).

**Start from an overlay** if you like. [`values-dev.yaml` and `values-prod.yaml`](https://gitlab.com/visiban/visiban/-/tree/main/helm/visiban) in the repository carry the evaluation and production shapes, and CI lints both.

### 3. Install

The values above use TLS from Let's Encrypt, so [install cert-manager and create the `ClusterIssuer`](#tls-with-cert-manager) first. No TLS? Change the values as in [Deploying without TLS](#deploying-without-tls) before you install: with the chart's secure cookies, you can't sign in over plain HTTP.

```bash
helm install visiban oci://ghcr.io/visiban/charts/visiban --version "$CHART_VERSION" \
  --namespace visiban --create-namespace \
  -f values.yaml \
  -f values.secret.yaml
```

That single command is all a fresh install needs, including the bundled PostgreSQL. The chart creates it and waits for it as part of the same release.

**How it works:** three init containers run in order inside each backend pod, before the application containers start. By default since 1.3 a second Deployment, `visiban-analytics`, serves the board analytics routes on port 8001 (set `backend.analyticsProcess.enabled: false` to leave it out; see [Analytics process](../administration/configuration-network.md#analytics-process)):

1. **migrate** applies database migrations (`python manage.py migrate_with_lock`). Inspect it with `kubectl logs -n visiban deploy/visiban-backend -c migrate`. The analytics pods run `migrate` and `collectstatic` too, so also check `deploy/visiban-analytics`: either Deployment can be the one holding the migration lock.

    It waits for the database to accept connections, then takes a PostgreSQL advisory lock so concurrent replicas migrate one at a time. A replica that loses the race waits for the winner instead of starting against a half-migrated schema.
2. **collectstatic** bundles Django static assets (`python manage.py collectstatic --noinput`, for WhiteNoise).
3. **bootstrap** creates the initial admin account on first install (`python manage.py ensure_site_admin`) and writes the one-time password to `/run/visiban/admin_password`. See [First Boot](first-boot.md#kubernetes-helm) for password reset instructions.

The chart has no subchart dependencies, so there is no `helm dependency update` step. Since 1.2 every index and constraint Visiban adds is built without an `ACCESS EXCLUSIVE` lock, so `migrate` doesn't block the running pods it is replacing; see [Database migrations](../development/database-migrations.md).

**Tuning the migrate waits.** `backend.migrate.connectTimeout` (default 300s) bounds the wait for the database to come up. `backend.migrate.lockTimeout` (default 900s) bounds the wait for another replica's migration; raise it if your migrations legitimately take longer than that. Both fail with a named error instead of hanging.

### 4. Retrieve the admin password

```bash
kubectl exec -n visiban deploy/visiban-backend -- \
  cat /run/visiban/admin_password
```

The password is generated once and written to an emptyDir volume. Copy it, then log in at `https://boards.example.com/` as `admin`. The certificate can take a few minutes to be issued; until then the browser shows a certificate warning.

Change this password immediately after first login. See [First boot](first-boot.md).

### 5. Verify

```bash
helm test visiban --namespace visiban --logs
```

`helm test` is the chart's own end-to-end probe. In order, it checks the backend's liveness endpoint, its readiness endpoint, that same readiness endpoint *through the frontend's nginx*, and the SPA itself. Each step points to a different failure:

| Step fails | What it means |
|---|---|
| liveness | The backend container isn't running; check the init containers |
| readiness | It runs but can't reach PostgreSQL or Valkey |
| through nginx | The frontend can't resolve its backend upstream |
| SPA | nginx proxies correctly but serves no bundle |

Limits and exceptions:

- **readiness:** the step requires `{"status": "ok"}`. Since 1.3 a Valkey outage answers HTTP 200 with `{"status": "degraded"}`, which keeps pods in the Service but fails this step.

Lower-level checks, if you need them:

```bash
# Pods should be Running
kubectl get pods -n visiban

# Backend health check
kubectl exec -n visiban deploy/visiban-backend -- \
  python -c "import urllib.request as u; print(u.urlopen(u.Request('http://localhost:8000/api/health/readiness/', headers={'Host': '<your host>'})).read().decode())"
```

**Watch out:** `<your host>` is the first entry of `backend.settings.allowedHosts` (for example `boards.example.com`). The chart does not add `localhost` to `ALLOWED_HOSTS`, so a request that says `Host: localhost` gets HTTP 400.

Adding `localhost` (or `*`, `127.0.0.1`, and the other catch-all or loopback entries) to `allowedHosts` fails the render unless you also set `backend.settings.allowUnsafeHosts=true`. See [Upgrade notes](../administration/upgrade/1.2-deployment.md).

## Key Helm values

| Value | Default | Description |
|---|---|---|
| `ingress.host` | `visiban.example.com` | Public hostname — **must be set** |
| `ingress.tls.enabled` | `false` | Enable TLS (requires cert-manager or a pre-existing secret) |
| `ingress.tls.secretName` | `visiban-tls` | Secret name for the TLS certificate |
| `backend.settings.allowedHosts` | `visiban.example.com` | Django `ALLOWED_HOSTS` — **must match `ingress.host`** |
| `backend.settings.allowUnsafeHosts` | `false` | Opt-in for the catch-all/loopback `allowedHosts` entries, e.g. to browse through `kubectl port-forward` |
| `backend.settings.corsAllowedOrigins` | `https://visiban.example.com` | CORS allowed origins — **must match the public URL** |
| `backend.settings.frontendUrl` | `https://visiban.example.com` | Full URL of the SPA — allauth redirects here after OAuth login/logout |
| `backend.settings.siteDomain` | `visiban.example.com` | Public hostname for OAuth callback URLs |
| `backend.settings.csrfCookieDomain` | `""` (unset) | `CSRF_COOKIE_DOMAIN`: only when the web app and API use two hostnames (added in 1.3) |
| `backend.settings.forceInsecureCookies` | `false` | Disable secure cookie flags for plain-HTTP deployments |
| `backend.settings.secureHstsSeconds` | unset (the backend default of `31536000`, 1 year) | `SECURE_HSTS_SECONDS`: max-age of the backend's `Strict-Transport-Security` header (added in 1.3) |
| `backend.settings.mcpServerEnabled` | `false` | Renders `MCP_SERVER_ENABLED=true` so the [MCP server](../api/mcp.md) is mounted at `/mcp` (added in 1.3) |
| `backend.settings.gitLensEnabled` | `false` | Renders `GIT_LENS_ENABLED=true`, enabling the [Issue Board Lens](../features/issue-board-lens.md) (adds the `git_lens` tables; added in 1.3) |
| `backend.settings.gitLensMaxPages` | unset | `GIT_LENS_MAX_PAGES`: pages of 100 issues one lens refresh may load, `1` to `10` (added in 1.3) |
| `backend.settings.gitLensGitlabInstanceFetchBudget` | unset | `GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET`: the most GitLab lens fetches per 5 minutes across the whole instance (added in 1.3) |
| `backend.settings.gitLensGitlabUrl` | `""` | `GIT_LENS_GITLAB_URL`: the GitLab the lens reads, `https` only (added in 1.3) |
| `secret.gitLensGitlabToken` | `""` | `GIT_LENS_GITLAB_TOKEN`: optional `read_api` token for the lens, stored in the chart Secret (added in 1.3) |
| `backend.settings.patRefuseLegacyTokens` | `null` | `PAT_REFUSE_LEGACY_TOKENS`: whether pre-1.2 (unscoped) personal access tokens are refused (added in 1.3) |
| `backend.settings.webhooksEnabled` | `false` | Renders `WEBHOOKS_ENABLED=true`, enabling [outbound webhooks](../features/webhooks.md) (added in 1.3) |
| `backend.settings.webhookAllowedPrivateTargets` | `""` | `WEBHOOK_ALLOWED_PRIVATE_TARGETS`: comma-separated private hostnames, IPs or CIDRs webhooks may target (added in 1.3) |
| `backend.settings.webhookEgressProxy` | `""` | `WEBHOOK_EGRESS_PROXY`: `http://host:port` of an explicit proxy every webhook delivery tunnels through (added in 1.3) |
| `backend.settings.webhookHostMaxPerMinute` | `120` | `WEBHOOK_HOST_MAX_PER_MINUTE`: webhook deliveries per minute to one destination host (added in 1.3) |
| `backend.settings.webhookHostMaxConcurrency` | `2` | `WEBHOOK_HOST_MAX_CONCURRENCY`: webhook deliveries in flight at once to one destination host (added in 1.3) |
| `webhooks.dispatcher.enabled` | `false` | Runs the single-replica dispatcher Deployment, `manage.py dispatch_webhooks --loop` (added in 1.3) |
| `webhooks.dispatcher.interval` | `15` | Seconds between dispatcher runs |
| `webhooks.dispatcher.resources` | see `values.yaml` | CPU and memory requests and limits for the dispatcher pod |
| `webhooks.dispatcher.networkPolicy.enabled` | `false` | Renders an egress NetworkPolicy for the dispatcher pod (added in 1.3) |
| `webhooks.dispatcher.networkPolicy.denyCIDRs` / `denyCIDRsIPv6` | RFC 1918, `100.64.0.0/10`, link-local, loopback; IPv6 ULA, link-local, loopback | Ranges the public-egress rule excludes |
| `webhooks.dispatcher.networkPolicy.allowedCIDRs` | `[]` | CIDRs allowed even inside a denied range: private webhook targets and external datastores |
| `backend.settings.numProxies` | unset (renders `2` with the ingress enabled and a `ClusterIP` frontend Service, otherwise the backend default of `1`) | `NUM_PROXIES`: trusted proxy hops that append to `X-Forwarded-For` |
| `backend.settings.trustedProxyRanges` | `""` | `TRUSTED_PROXY_RANGES`: ranges whose `X-Forwarded-For` the backend reads; empty reads it on every connection (added in 1.3). See [Accept the header only from your proxies](../administration/configuration-network.md#accept-the-header-only-from-your-proxies) |
| `backend.settings.shareBoardCacheTtlSeconds` | unset (the backend default of `15`) | `SHARE_BOARD_CACHE_TTL_SECONDS`: seconds the anonymous share-link board view is cached (added in 1.3) |
| `backend.settings.dimensionMatrixCacheTtlSeconds` | unset (the backend default of `120`) | `DIMENSION_MATRIX_CACHE_TTL_SECONDS`: cache lifetime, in seconds, for dimension matrix cursor pages (added in 1.3) |
| `backendAutoscaling.enabled` | `false` | Renders a backend HorizontalPodAutoscaler (CPU utilization) (added in 1.3) |
| `backend.analyticsProcess.enabled` | `true` | Runs the `<fullname>-analytics` Deployment and Service (port 8001) for the board analytics routes; `false` leaves them out (added in 1.3; see [Analytics process](../administration/configuration-network.md#analytics-process)) |
| `backend.analyticsProcess.resources` | requests `50m` / `192Mi`, limits `500m` / `1Gi` | CPU and memory for each analytics pod (added in 1.3; see [Sizing](../administration/sizing.md#the-analytics-process)) |
| `backend.analyticsProcess.replicaCount` | unset (follows the backend) | Analytics pods; unset follows `backendReplicaCount`, or `backendAutoscaling.minReplicas` with autoscaling on (added in 1.3) |
| `backend.terminationGracePeriodSeconds` | unset (Kubernetes' 30s) | Time between SIGTERM and SIGKILL on the backend and analytics pods; it bounds the wait but does not make daphne drain WebSockets (added in 1.3) |
| `backend.preStopSleepSeconds` | unset (no hook) | Sleeps in a preStop hook so the pod leaves the Service endpoints before daphne gets SIGTERM; counts against the grace period (added in 1.3) |
| `backend.startupProbe.enabled` | `false` | Adds a startupProbe on `/api/health/liveness/` so a slow start is not killed by the liveness probe; `periodSeconds` (`5`) times `failureThreshold` (`30`) is the allowed start time (added in 1.3) |
| `backend.oauth.oidc.serverUrl` | `""` | OIDC issuer URL (e.g. `https://sso.example.com/realms/my-realm`) — set all three OIDC fields to enable |
| `backend.oauth.oidc.clientId` | `""` | OIDC client ID |
| `backend.oauth.oidc.clientSecret` | `""` | OIDC client secret |
| `backend.oauth.oidc.providerName` | `SSO` | Label shown on the OIDC login button |
| `backend.mediaPersistence.enabled` | `true` | Persist user-uploaded media (attachments) on a PVC |
| `backend.mediaPersistence.size` | `5Gi` | Size of the media PVC |
| `backend.objectStorage.enabled` | `false` | Keep attachments in an S3-compatible bucket (added in 1.3; see [Object storage](../administration/media-security.md#external-object-storage-s3-compatible)) |
| `backend.objectStorage.bucket` / `region` / `endpointUrl` | `""` | Bucket name; region (required without `endpointUrl`); endpoint of a store that is not AWS (added in 1.3) |
| `backend.objectStorage.existingSecret` | `""` | Secret with the access key; empty uses the AWS default credential chain (added in 1.3) |
| `backend.objectStorage.accessKeyIdKey` / `secretAccessKeyKey` | `access-key-id` / `secret-access-key` | Key names in that Secret (added in 1.3) |
| `backend.serviceAccountName` | `""` | Existing ServiceAccount for the backend pod, for workload identity (added in 1.3) |
| `secret.existingSecret` | `""` | Name of a pre-existing K8s Secret — when set, the chart does not create its own |
| `secret.djangoSecretKey` | `change-me-in-production` | Django `SECRET_KEY` (ignored when `existingSecret` is set) |
| `postgresql.auth.existingSecret` | `""` | Name of a pre-existing K8s Secret for the PG password (key: `password`) |
| `postgresql.auth.password` | `visiban` | Database password; you must set your own |
| `backend.image.tag` | current release tag (e.g. `vX.Y.Z`) | Backend image tag — bumped by `scripts/release.sh` on every release |
| `frontend.cacheSizeLimit` | `4Gi` | Most disk the frontend pod may use for uploads and responses in transit (added in 1.3). Empty means no limit. See [Large request bodies](../administration/limits-import.md#large-request-bodies) |
| `frontend.adminSignInRate` | `""` | Limit on Django admin sign-in attempts per client address, such as `5r/m`; empty means no limit in nginx (added in 1.3). See [Limit admin sign-in attempts](../administration/helm-operations.md#limit-admin-sign-in-attempts) |
| `frontend.image.tag` | current release tag (e.g. `vX.Y.Z`) | Frontend image tag — bumped by `scripts/release.sh` on every release |
| `postgresql.enabled` | `true` | Use bundled PostgreSQL 17; set `false` to use `externalDatabase` (any [supported major](../administration/upgrade.md#supported-postgresql-versions)) |
| `postgresql.subchartEnabled` | `false` | Removed in chart 0.8.0. Must stay `false`; `true` fails the render |
| `valkey.enabled` | `true` | Use bundled Valkey 8; set `false` to use `externalRedis.url` |
| `valkey.image.tag` | `8-alpine` | Official `valkey/valkey` image tag. Never `latest` or empty — the chart refuses both |
| `valkey.primary.persistence.enabled` | `false` | Keep Valkey's AOF in a PVC across restarts |
| `valkey.primary.maxmemory` | `128mb` | Valkey memory ceiling. Empty means no ceiling |
| `valkey.primary.maxmemoryPolicy` | `volatile-lru` | Eviction policy applied when `maxmemory` is reached |
| `valkey.auth.enabled` | `false` | Require a password on the bundled Valkey |
| `valkey.auth.password` | `""` | Chart-managed Valkey password, stored in the `<fullname>-valkey-auth` Secret |
| `valkey.auth.existingSecret` / `valkey.auth.existingSecretPasswordKey` | `""` / `valkey-password` | A Secret you manage instead, and the key holding the password |
| `externalRedis.url` | `""` | External Valkey (or Redis-compatible) DSN (used when `valkey.enabled: false`) — **must be set** when using an external instance |
| `externalRedis.existingSecret` / `externalRedis.existingSecretPasswordKey` | `""` / `redis-password` | Secret holding the external instance's password, instead of in the URL |
| `redis.enabled` | unset | **Deprecated** 1.1 alias for `valkey.enabled` |
| `networkPolicy.enabled` | `false` | Create NetworkPolicy resources restricting pod-to-pod traffic |

**Yes, but:**

- **`backend.settings.allowedHosts`:**
    - Comma-separated and rendered verbatim (the chart does not append `localhost`/`127.0.0.1`).
    - A catch-all or loopback entry fails the render unless `backend.settings.allowUnsafeHosts` is `true`. Those are `*`, `localhost`, `localhost.localdomain`, `ip6-localhost`, `127.0.0.1`, `0.0.0.0`, `[::ffff:127.0.0.1]`, the IPv6 loopback or unspecified address in any spelling (`[::1]`, `::1`, `[::]`, `[0:0:0:0:0:0:0:1]`), or a leading-dot form of any of these (`.localhost`).
- **`backend.settings.allowUnsafeHosts`:** prefer sending the real `Host` header. Refused when `demo.enabled` is true.
- **`backend.settings.csrfCookieDomain`:** every subdomain of the domain can then read or overwrite the CSRF token. Read [two hostnames](../administration/configuration-env-vars.md#split-origin-hostnames) first.
- **`backend.settings.secureHstsSeconds`:** the header is sent on HTTPS requests, with `includeSubDomains`. `0` sends no header.
- **`backend.settings.gitLensMaxPages`:** unset keeps the backend default of `3` (300 issues). Above `3`, a slow refresh can outlast the frontend nginx's fixed `/api/` read timeout (nginx's 60-second default); see [Configuration](../administration/configuration-features.md#lens-page-cap).
- **`backend.settings.gitLensGitlabInstanceFetchBudget`:** applies with a GitLab token and takes `0` or more. Unset keeps the backend default of `0` (off).
- **`backend.settings.gitLensGitlabUrl`:** empty keeps `https://gitlab.com`; see [GitLab rate limits and the instance token](../features/issue-board-lens-operators.md#gitlab-rate-limits-and-the-instance-token).
- **`secret.gitLensGitlabToken`:** with `secret.existingSecret`, add an optional `git-lens-gitlab-token` key instead. Rendered only when `gitLensEnabled` is on.
- **`backend.settings.patRefuseLegacyTokens`:**
    - `true` refuses those tokens with `401` on REST, MCP and open WebSockets; `false` keeps them working.
    - `null` renders nothing, so the backend default applies (off in 1.3, planned to turn on in 1.4.0); see [upgrading to 1.3](../administration/upgrade/1.3-behavior.md).
- **`backend.settings.webhooksEnabled`:** also enable `webhooks.dispatcher.enabled`, or nothing is delivered. Refused together with `demo.enabled`.
- **`backend.settings.webhookEgressProxy`:** empty delivers directly. See [Webhooks: through an egress proxy](../features/webhooks.md#through-an-egress-proxy).
- **`backend.settings.webhookHostMaxPerMinute`:** the limit is shared by every board on the instance; raise it for a hosted receiver many boards use. `0` turns the limit off (see [Limits and tuning](../features/webhooks.md#limits-and-tuning)).
- **`backend.settings.webhookHostMaxConcurrency`:** counted across dispatchers. `0` turns the limit off.
- **`webhooks.dispatcher.networkPolicy.enabled`:** the policy allows DNS, the bundled datastores and public addresses only. Needs a CNI that enforces NetworkPolicy (see [Dispatcher egress policy](../features/webhooks.md#dispatcher-egress-policy-kubernetes)).
- **`backend.settings.numProxies`:** it lets per-client rate limits and the `/admin/` allowlist see the real client address. An explicit value always wins.
- **`backend.settings.shareBoardCacheTtlSeconds`:** `0` or a negative value turns the cache off.
- **`backend.settings.dimensionMatrixCacheTtlSeconds`:** the cache keeps a first page's ordered result for its cursor pages. `0` or a negative value turns it off.
- **`backendAutoscaling.enabled`:**
    - The Deployment then omits `replicas`. Tune with `minReplicas` (`2`), `maxReplicas` (`5`) and `targetCPUUtilizationPercentage` (`70`).
    - Needs a metrics server and the media and datastore prerequisites in [Scaling](../architecture/scaling.md).
- **`postgresql.auth.existingSecret`:** the bundled PostgreSQL and the backend (via `DATABASE_URL_PASSWORD`) both read the password from it.
- **`postgresql.auth.password`:** the default is a placeholder, so the render fails until you set your own, unless `postgresql.auth.existingSecret` supplies it.
- **`valkey.primary.persistence.enabled`:** not needed, because Valkey holds only rebuildable data.
- **`valkey.auth.enabled`:**
    - Needs exactly one of the two keys `valkey.auth.password` or `valkey.auth.existingSecret`.
    - With this and `networkPolicy.enabled` both off, any pod that can reach Valkey puts the whole backend at risk: turn on at least one ([why](../administration/helm-operations.md#valkey-password)).
- **`externalRedis.existingSecret`:** leave the password out of `url`/`cacheUrl`.
- **`redis.enabled`:** `false` wins over `valkey.enabled`. Any other `redis.*` key fails the render. Not in `values.yaml`; removed no earlier than 1.3.

## TLS with cert-manager

To get automatic Let's Encrypt certificates:

1. Install cert-manager and create a `ClusterIssuer`:

    ```yaml
    # cluster-issuer.yaml
    apiVersion: cert-manager.io/v1
    kind: ClusterIssuer
    metadata:
      name: letsencrypt-prod
    spec:
      acme:
        server: https://acme-v02.api.letsencrypt.org/directory
        email: admin@example.com
        privateKeySecretRef:
          name: letsencrypt-prod
        solvers:
          - http01:
              ingress:
                class: nginx
    ```

2. Apply it with `kubectl apply -f cluster-issuer.yaml`, then [install](#3-install). The `ingress.tls` and `ingress.annotations` settings in step 2's `values.yaml` request the certificate. On a release you already installed without TLS, add those settings, set the URLs to `https://`, remove `forceInsecureCookies`, and run the [upgrade command](#upgrading).

### TLS with self-signed certificates

For staging or internal use, point cert-manager's self-signed issuer at the ingress:

```yaml
# self-signed-issuer.yaml
apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: selfsigned-issuer
spec:
  selfSigned: {}
```

Apply it with `kubectl apply -f self-signed-issuer.yaml`, and use these `ingress` settings in `values.yaml` (with your internal host name here and in `backend.settings`):

```yaml
ingress:
  host: boards.internal
  tls:
    enabled: true
    secretName: visiban-selfsigned-tls
  annotations:
    cert-manager.io/cluster-issuer: selfsigned-issuer
```

!!! warning
    Browsers will show a certificate warning with self-signed certs. This is expected and suitable only for internal or staging environments.

## Deploying without TLS

Use this when TLS terminates upstream (AWS ALB, Cloudflare, etc.) or the cluster is air-gapped:

Use this `values.yaml` in place of the one in step 2, then [install](#3-install):

```yaml
ingress:
  host: boards.internal
  tls:
    enabled: false

backend:
  settings:
    forceInsecureCookies: true   # plain HTTP only; see the warning below
    allowedHosts: boards.internal
    corsAllowedOrigins: http://boards.internal
    frontendUrl: http://boards.internal
    siteDomain: boards.internal
```

**Watch out: WebSockets and the Content-Security-Policy.** Set `ingress.host` if your browser doesn't map `'self'` to `ws`/`wss`.

- On Helm installs, the frontend's CSP names `ingress.host` for WebSocket connections: `wss://`, plus `ws://` when `ingress.tls.enabled` is `false`.
- Nothing is added when the ingress is disabled or no host is set. Then WebSocket connections rely on `'self'`, as does reaching the app through a different host name or `kubectl port-forward`.
- The frame policy is `X-Frame-Options: DENY` and the referrer policy is `Referrer-Policy: same-origin`, matching the Compose templates.

!!! danger "Insecure cookies"
    `forceInsecureCookies: true` removes the `Secure` flag from session and CSRF cookies (`SESSION_COOKIE_SECURE` and `CSRF_COOKIE_SECURE`). Use it only when browsers reach Visiban over plain HTTP and the whole path is inside a trusted network.

**TLS terminated upstream?** If your load balancer or ingress controller terminates TLS and sets `X-Forwarded-Proto: https`, you do **not** need `forceInsecureCookies: true`.

- Keep `forceInsecureCookies: false` (the default) and set `corsAllowedOrigins` to `https://...` as usual.
- Make sure `backend.settings.numProxies` matches your proxy chain. The chart renders `2` (this chart's frontend nginx plus the ingress controller) when the ingress is enabled and the frontend Service is `ClusterIP`.
- Set `numProxies` explicitly if another proxy, such as the load balancer, also appends to `X-Forwarded-For`. See [Reverse proxies and the client IP](../administration/configuration-network.md#reverse-proxies-and-the-client-ip).

Since 1.3 the chart's nginx passes the `X-Forwarded-Proto: https` header on, and Django treats the request as secure.

## Ingress annotations

The chart ships with default annotations for nginx-ingress that match the Docker Compose Nginx configuration:

| Annotation | Default | Why |
|---|---|---|
| `nginx.ingress.kubernetes.io/proxy-body-size` | `35m` (derived) | Accepts file uploads and Trello imports |
| `nginx.ingress.kubernetes.io/proxy-read-timeout` | `86400` | Keeps idle WebSocket connections open for up to 24 hours |
| `nginx.ingress.kubernetes.io/proxy-send-timeout` | `86400` | Matches the read timeout for symmetry on WebSocket connections. |

**Yes, but:**

- **`proxy-body-size`:** derived from the larger of `backend.settings.maxUploadSizeBytes` and `backend.settings.importMaxSizeBytes` plus 10 MB, matching the `client_max_body_size` in the Docker Compose Nginx config (`35M`). Without this, the ingress controller's default (1m) rejects file uploads and Trello imports before they reach the backend.
- **`proxy-read-timeout`:** the default (60s) kills idle WebSocket connections.

To add additional annotations (e.g. cert-manager):

```yaml
ingress:
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
```

For non-nginx ingress controllers (Traefik, AWS ALB, etc.), override the annotations in a values file:

```yaml
ingress:
  className: "traefik"
  annotations:
    traefik.ingress.kubernetes.io/router.middlewares: default-upload-limit@kubernetescrd
```

## Security headers

**How the security headers stay in step.** Visiban ships four nginx configs:

- the two Compose templates (`nginx/app.conf.template` for HTTPS, `nginx/app-http.conf.template` for plain HTTP)
- the Helm chart's frontend ConfigMap
- the frontend image's own default config (`frontend/nginx.default.conf`)

Each sends its security headers once, at server level, and no `location` declares an `add_header` of its own. nginx inherits `add_header` into a location only when that location declares none, so one header added inside a location drops every security header for the paths it serves. CI checks this; the checks are contributor content in [CI pipeline](../development/ci-pipeline.md#security-headers).

If you maintain your own nginx config, keep the same rule: put a per-path header in a `map` and one server-level `add_header`, or re-declare the whole security-header set in that location.

## Upgrading

```bash
export CHART_VERSION=<new-chart-version>
helm upgrade visiban oci://ghcr.io/visiban/charts/visiban --version "$CHART_VERSION" \
  --namespace visiban \
  -f values.yaml \
  -f values.secret.yaml
```

**Pass both values files on each upgrade.** Leave one out and its settings fall back to the chart defaults. `--reuse-values` starts from the previous release's stored values, which lack keys a newer chart added, so it cannot move you off the 1.1 chart. Read [Upgrading to 1.2](../administration/upgrade/1.2.md#details) before you leave the 1.1 chart: the placeholder PostgreSQL password fails the render, and the `redis:` values block must be translated to `valkey:`.

**How it works:** Each new backend and analytics pod runs the `migrate` init container before its application container starts. So migrations apply automatically, and no pod serves traffic against a schema it hasn't migrated.

The [Upgrade guide](../administration/upgrade.md) has each release's notes and the rollback procedures. For more than one backend replica, follow the [Zero-Downtime Upgrade Playbook](../administration/zero-downtime-upgrade.md).

!!! warning "Keep the image tags pinned"
    Each chart version ships with matching release tags in `backend.image.tag` and `frontend.image.tag`, so `--version` pins both. If you override them, **never deploy with `tag: "latest"` or an empty tag.** Use a release tag or an image digest (`sha256:...`).

    Pod restarts may silently pull a different image than the one you validated, and a rollback can't recover a known-good state. The chart prints a warning in `helm install`/`helm upgrade` output when it detects an unpinned tag.

**Rotating `secret.djangoSecretKey` in flight.** A new `secret.djangoSecretKey` passed to `helm upgrade` takes effect in that same upgrade. Steps for each secret are in [Rotating secrets](../administration/secret-rotation.md).

The backend and analytics pod templates carry a checksum over the chart-managed Secret, so rotating any value in it replaces the running pods. That's what puts the new key in front of both the application and the `migrate` init container.

## Bundled Valkey

The bundled Valkey, its password, and external Valkey settings are on [Operate a Helm install](../administration/helm-operations.md#bundled-valkey).

## More: secrets, external services, security, and upgrades

Everything after the first install is on [Operate a Helm install](../administration/helm-operations.md): [pre-existing Secrets](../administration/helm-operations.md#using-a-pre-existing-secret), [external PostgreSQL and Valkey](../administration/helm-operations.md#external-database-and-valkey), [pod security](../administration/helm-operations.md#pod-security), [network policies](../administration/helm-operations.md#network-policies), [backups and scaling](../administration/helm-operations.md#backups), [troubleshooting](../administration/helm-operations.md#apparmor-ubuntu-2604), [upgrading PostgreSQL](../administration/helm-operations.md#upgrading-postgresql-major-versions), and [uninstalling](../administration/helm-operations.md#uninstalling).

## Moved sections

These sections moved to [Operate a Helm install](../administration/helm-operations.md). The list keeps the old anchors working.

- <a id="using-a-pre-existing-secret"></a>[Using a pre-existing Secret](../administration/helm-operations.md#using-a-pre-existing-secret)
- <a id="external-database-and-valkey"></a>[External database and Valkey](../administration/helm-operations.md#external-database-and-valkey)
- <a id="password-for-an-external-valkey-or-redis"></a>[Password for an external Valkey or Redis](../administration/helm-operations.md#password-for-an-external-valkey-or-redis)
- <a id="valkey-password"></a>[Valkey password](../administration/helm-operations.md#valkey-password)
- <a id="pod-security"></a>[Pod security](../administration/helm-operations.md#pod-security)
- <a id="network-policies"></a>[Network policies](../administration/helm-operations.md#network-policies)
- <a id="media-persistence"></a>[Media persistence](../administration/helm-operations.md#media-persistence)
- <a id="backups"></a>[Backups](../administration/helm-operations.md#backups)
- <a id="scaling"></a>[Scaling](../administration/helm-operations.md#scaling)
- <a id="scheduled-jobs"></a>[Scheduled jobs](../administration/helm-operations.md#scheduled-jobs)
- <a id="health-check-endpoints"></a>[Health check endpoints](../administration/helm-operations.md#health-check-endpoints)
- <a id="openapi-schema"></a>[OpenAPI schema](../administration/helm-operations.md#openapi-schema)
- <a id="sample-data"></a>[Sample data](../administration/helm-operations.md#sample-data)
- <a id="postgresql-restart-loop-on-ubuntu-2604-apparmor"></a>[PostgreSQL restart loop on Ubuntu 26.04 (AppArmor)](../administration/helm-operations.md#postgresql-restart-loop-on-ubuntu-2604-apparmor)
- <a id="apparmor-ubuntu-2604"></a>[PostgreSQL restart loop on Ubuntu 26.04 (AppArmor)](../administration/helm-operations.md#apparmor-ubuntu-2604)
- <a id="platform-status"></a>[Platform status](../administration/helm-operations.md#platform-status)
- <a id="confirm-it"></a>[Confirm it](../administration/helm-operations.md#confirm-it)
- <a id="workaround-confirmed-on-one-setup"></a>[Workaround](../administration/helm-operations.md#workaround-confirmed-on-one-setup)
- <a id="apparmor-ubuntu-2604-workaround"></a>[Workaround](../administration/helm-operations.md#apparmor-ubuntu-2604-workaround)
- <a id="upstream-fix-status"></a>[Upstream fix status](../administration/helm-operations.md#upstream-fix-status)
- <a id="upgrading-postgresql-major-versions"></a>[Upgrading PostgreSQL major versions](../administration/helm-operations.md#upgrading-postgresql-major-versions)
- <a id="django-admin-access"></a>[Django admin access](../administration/helm-operations.md#django-admin-access)
- <a id="uninstalling"></a>[Uninstalling](../administration/helm-operations.md#uninstalling)
