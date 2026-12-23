# Deploy try.visiban.com, and verify what CI cannot

An operator must check the hosted demo's preconditions by hand, because no CI job can see them.

**Why it matters:** CI proves the chart on kind, not the real node or Cloudflare, so an unchecked precondition fails only in production.

**The big picture:** This page covers how the public demo is deployed. The chart side (values, guards, seed and reset, egress policy,
`helm test`) is documented for everyone in
[Public demo mode](../administration/demo-mode.md); what follows is
the one real deployment.

!!! warning "Nothing below is verified by CI"
    CI proves the chart on kind: it installs `values-demo.yaml`, runs `helm test`, runs a
    reset, and on Calico proves the egress policy denies outbound traffic
    (`helm-install` and `helm-netpol`).

    CI cannot see the real node, the Cloudflare
    Tunnel, or the Cloudflare dashboard. Every "verify" step on this page is a human
    check. Record the result in [Deployment record](#deployment-record).

## Where it runs

| | |
|---|---|
| Node | The single k3s node that also runs try.trueppm.com (decided 2026-09-27, #1180) |
| Namespace | `visiban-demo`, used only by this release |
| Release | `visiban-demo`. The chart collapses the name, so Services are `visiban-demo-frontend`, `visiban-demo-backend` |
| Exposure | The node's existing Cloudflare Tunnel (`cloudflared`, TruePPM ADR-0658 D9) |
| Values | `helm/visiban/values-demo.yaml` plus an uncommitted secrets file |

**Yes, but:**

- **Exposure:** there is no Ingress, no ingress controller and no cert-manager.

**The big picture:** Nothing is shared with TruePPM's release except the node and the tunnel.

- The frontend NetworkPolicy admits port 8080 from any peer, so the tunnel reaches it.
- The backend and the datastores admit only this release's own components, so TruePPM's namespace cannot reach them.

**Watch out:** Keep it that way: do not widen those policies for convenience.

## Preconditions

**How it works:** Check these before the first install, and again whenever the node is rebuilt.

### 1. The node is not a CI-runner host

TruePPM ADR-1197 D10: a host that serves a published login must not also run CI jobs,
because a runner holds credentials and caches a demo visitor must never be near. This is
already true for try.trueppm.com and applies to this deployment unchanged.

No CI job can check it. Confirm that the node is not in the runner inventory
([CI Runners](ci-runners.md)) and that no `gitlab-runner` service runs on it:

```bash
# on the node
systemctl list-units --all | grep -i gitlab-runner || echo "no gitlab-runner unit"
```

### 2. NetworkPolicy is enforced on the node

**Why it matters:** The demo egress policy (backend, seed and reset pods may reach DNS and their own
PostgreSQL and Valkey, and nothing else) is only a claim if the CNI enforces it. k3s
enforces NetworkPolicy with its embedded kube-router controller unless it was installed
with `--disable-network-policy`.

Configuration check, on the node (expect no output). This is the only part of this
precondition you can check before the first install — it looks at k3s's own config, not at
a running pod:

```bash
sudo grep -rs -- 'disable-network-policy' /etc/rancher/k3s/ /etc/systemd/system/k3s*.service
```

The *behavioral* check — proving enforcement actually blocks egress, not just that it isn't
disabled in config — needs a real, already-running pod to test against (see
[Install or upgrade, step 4](#install-or-upgrade) for why and for the check itself), so it
cannot run until after the first install. On a node rebuild, treat that step as part of
this precondition too: redeploy, then run it before exposing the demo again.

### 3. Cloudflare: bot and abuse reduction, not security controls

The maintainer decided (2026-09-27) that there is **no Cloudflare Access or email gate**.

- Visitors give no email, so nothing needs to be disclosed.
- Configure only Cloudflare free-plan features that collect nothing.
- As TruePPM ADR-1197 D8 says, none of them is a security control; the write fence (#1179) is.

- The tunnel itself, plus Cloudflare's automatic DDoS protection.
- A WAF **Managed Challenge** on the `/login` **page**, not the API endpoint (completeness
  -check, #1180: the SPA calls `POST /api/v1/auth/login/` with `fetch`, and a Cloudflare
  challenge cannot be solved by an XHR/fetch request — it needs a full-page navigation to
  render and complete. Challenging the API path would silently make sign-in impossible for
  anyone the challenge fires on, and `helm test` — an in-cluster request — would never
  catch it). Configure it in Cloudflare Zero Trust → WAF → Custom rules:
  - **Rule name**: `visiban-demo-login-challenge`
  - **Expression**: `(http.host eq "try.visiban.com" and http.request.uri.path eq "/login")`
  - **Action**: Managed Challenge
- An **IP rate-limit rule** on `try.visiban.com/api/`. After sign-in, this is the only
  per-visitor bound: every visitor shares one account, so the `user` throttle is a
  shared-fate ceiling (`demo.throttle.userRate`), and DRF's per-IP `anon` scope does not
  apply to signed-in requests. Configure it in Cloudflare Zero Trust → Security → WAF →
  Rate limiting rules:
  - **Rule name**: `visiban-demo-api-rate-limit`
  - **Expression**: `(http.host eq "try.visiban.com" and starts_with(http.request.uri.path, "/api/"))`
  - **Rate**: e.g. 300 requests per 1 minute, per IP (tune to the node's actual capacity;
    this is a DoS backstop, not the throttle itself — the throttle values above are the
    real per-endpoint limits)
  - **Action**: Block for the rate period

Record both rule names and their live status in [Deployment record](#deployment-record)
when first configured — Cloudflare dashboard config is not visible to CI or to `git log`,
so the deployment record is the only durable trace that these were actually set up.

### 4. Ubuntu 26.04 hosts: AppArmor can stop PostgreSQL

On Ubuntu 26.04, AppArmor can deny signals inside a container, and the bundled PostgreSQL then restarts in a loop. This applies to any hosted deployment of the chart, not only the demo. Check the node:

```bash
# on the node
. /etc/os-release && echo "$PRETTY_NAME"
sudo journalctl -k | grep 'apparmor="DENIED"' | grep 'operation="signal"'
```

The workaround override sets `postgresql.securityContext.container.appArmorProfile.type: Unconfined`, and it removes AppArmor confinement from the PostgreSQL container.

- **Confirmed** on 2026-11-30 on one setup only (Ubuntu 26.04, k3s `v1.36.2+k3s1`, chart `0.8.0-alpha.1`, `values-demo.yaml`): the container's label read `unconfined`, the pod was `1/1` with no restarts, the release reached `deployed`, and both `helm test` suites passed.
- **Not confirmed** with persistence on or on an upgrade of an existing release.
- **Other containers.** For the backend, frontend, and Valkey containers, the kernel log showed no signal denial after install, or when each was restarted once on the same node on 2026-12-17 (the webhook dispatcher was not checked).

Read [PostgreSQL restart loop on Ubuntu 26.04](../administration/helm-operations.md#apparmor-ubuntu-2604) for the symptom, the trade-off, and the upstream fix status.

If you use it, save the YAML from that section as `~/visiban-apparmor-override.yaml` and add `-f ~/visiban-apparmor-override.yaml` to **every** `helm upgrade --install` below. The demo's PostgreSQL has no persistence, so recreating its pod erases the database; run the upgrade again to reseed.

Only Ubuntu 26.04 has been checked. Other platforms are untested.

## Install or upgrade

1. Create the secrets file outside the repository (never commit it):

    ```yaml
    # ~/visiban-demo-secrets.yaml
    secret:
      djangoSecretKey: "<python3 -c 'import secrets; print(secrets.token_hex(50))'>"
    postgresql:
      auth:
        password: "<openssl rand -hex 24>"
    demo:
      loginHint:
        password: "<openssl rand -base64 18 | tr -d '=+/'>"   # PUBLISHED on the login page
      adminPassword: "<openssl rand -base64 24>"              # never published
      memberPassword: "<openssl rand -base64 24>"             # not published
    ```

2. Install or upgrade. Pin both image tags to a release that contains #1179 and #1180
   (1.2.0 or later):

    !!! warning "The image must be from the same release as the chart, or later"
        From #1873 the chart renders `demo.throttle.userRate` as `DEMO_THROTTLE_USER_RATE`.
        Backend images from before that change, which include every 1.2 pre-release,
        read only the old
        `DEMO_USER_THROTTLE_RATE`.

    With such an image the `60000/hour` ceiling is silently
    dropped, and every visitor shares the normal `user` limit, so a handful of visitors
    can exhaust it and get 429 responses.

    Deploying `./helm/visiban` from `main` therefore needs a
    `backend.image.tag` built from the same commit or later. See the
    [1.2 upgrade notes](../administration/upgrade/1.2.md).

    ```bash
    helm upgrade --install visiban-demo ./helm/visiban \
      --namespace visiban-demo --create-namespace \
      -f helm/visiban/values-demo.yaml \
      -f ~/visiban-demo-secrets.yaml \
      --set backend.image.tag=vX.Y.Z --set frontend.image.tag=vX.Y.Z \
      --wait --timeout 12m
    ```

    Every install and every upgrade runs the seed hook, which **empties the database and
    reseeds it**. Visitors are signed out, just as they are by a scheduled reset.

3. Prove the fence:

    ```bash
    helm test visiban-demo -n visiban-demo --logs
    ```

    Expect `signed in as visitor ... (200)`, `board create refused 403 demo_read_only`,
    `moved seeded card ... (200)` and a `demo_next_reset_at`. A failure here means do not
    expose the instance.

4. Verify NetworkPolicy enforcement behaviorally, now that a real backend pod exists (this
   is the behavioral half of [Precondition 2](#2-networkpolicy-is-enforced-on-the-node); the
   config check there must already have passed). A pod carrying the backend's labels must
   NOT reach the internet.

    **Test against the real, already-running backend pod with `kubectl exec` — not a
    throwaway `kubectl run --rm` pod.**

    k3s's embedded NetworkPolicy controller
    (kube-router) builds a per-pod `KUBE-POD-FW-*` iptables chain *after* the pod starts,
    not before. A `kubectl run --rm` pod that runs its check and self-deletes within a few
    seconds can race that chain's provisioning and see unrestricted egress even though
    enforcement is working correctly — a false `NOT ENFORCED` result, not a real gap (this
    cost a debugging session chasing a phantom node-wide networking failure, #1285).

    A real, standing pod has had time for its chain to settle, so exec into one instead:

    ```bash
    POD=$(kubectl get pods -n visiban-demo -l app.kubernetes.io/component=backend -o jsonpath='{.items[0].metadata.name}')
    kubectl -n visiban-demo exec "$POD" -c backend -- python3 -c "
    import socket
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(5)
    try:
        s.connect(('1.1.1.1', 443))
        print('NOT ENFORCED: egress open (connected)')
    except Exception as e:
        print(f'OK: egress denied ({type(e).__name__}: {e})')
    finally:
        s.close()
    "
    ```

    **Yes, but:** The backend image is a Django/Python base with neither `nc` nor `curl` installed — only
    `python3` — hence the socket-connect script instead of a one-line `nc` call.

    Then the control, so "denied" means the policy and not a node without internet. An
    unlabeled throwaway pod SHOULD connect — this one does not carry the backend's labels,
    so no NetworkPolicy selects it and there is no restrictive chain for it to race against,
    so the same false-negative failure mode does not apply here:

    ```bash
    kubectl -n visiban-demo run egress-control --rm -i --restart=Never --image=busybox:1.36 \
      -- nc -z -w 5 1.1.1.1 443 && echo "OK: control connects" || echo "control failed: check node egress first"
    ```

    If the exec check prints `NOT ENFORCED`, stop and fix the node before exposing the demo.

## Expose it through the tunnel

Add a public hostname to the node's existing tunnel. It must point at the **frontend**
Service, never the backend.

- **Dashboard-managed tunnel** (Zero Trust → Networks → Tunnels → the node's tunnel →
  Public Hostname → Add): hostname `try.visiban.com`, service type `HTTP`, URL
  `visiban-demo-frontend.visiban-demo.svc.cluster.local:80`.
- **Config-file tunnel**: add an ingress rule before the catch-all:

    ```yaml
    - hostname: try.visiban.com
      service: http://visiban-demo-frontend.visiban-demo.svc.cluster.local:80
    ```

**Confirm which mode this node's `cloudflared` runs in before choosing an approach, and
record it in [Deployment record](#deployment-record)** — do not assume either way:

```bash
# on the node
if [ -n "$(kubectl get pods -A -l app=cloudflared -o name 2>/dev/null)" ]; then
  echo "in-cluster pod"
elif systemctl is-active --quiet cloudflared 2>/dev/null; then
  echo "host service"
else
  echo "neither found — check how this tunnel is actually run before proceeding"
fi
```

The in-cluster DNS name (`visiban-demo-frontend.visiban-demo.svc.cluster.local:80`) works
only if `cloudflared` runs as a pod (TruePPM's `values-demo.yaml` runs it this way on this
same node, but confirm rather than assume it wasn't changed). If it runs on the host,
it cannot resolve cluster DNS. Use `kubectl -n visiban-demo port-forward` or a NodePort
Service instead, and adjust `backend.settings.numProxies` if the hop count changes (see
below).

## The client IP behind the tunnel

`values-demo.yaml` sets `backend.settings.numProxies: 2`. It assumes this chain:
visitor → Cloudflare edge (appends the visitor to `X-Forwarded-For`) → `cloudflared` →
frontend nginx (appends the `cloudflared` pod) → backend.

If the chain changes, for
example a second proxy is added or `cloudflared` moves, recount. A value that is too low
puts every visitor in one throttle bucket, so one crawler locks the demo for everyone. A
value that is too high lets a visitor choose their own bucket.

**Watch out:** **The frontend access log cannot verify this** (completeness-check, #1180): nginx's default
log format records `$http_x_forwarded_for`, the header exactly as *received* — one address,
the real visitor's, forwarded unchanged through Cloudflare and `cloudflared`. The hop nginx
itself *appends* (`$proxy_add_x_forwarded_for`, what the backend actually sees) is never
logged by the default format, so "two addresses in the log" is not something you will
observe here even when the chain is configured correctly.

Verify with the backend's own test suite instead, against the live deployment: sign in from
two different real client IPs (or `curl --resolve` through two different intermediate
addresses if you control any) and confirm each gets an independent login-throttle bucket
rather than one shared one — the equivalent of
`backend/accounts/tests/test_proxy_depth.py`'s `SeparateThrottleBucketsTests`, but against
the real deployed chain rather than a Django test client. A cheaper partial check: confirm
`$remote_addr` in the frontend log is the `cloudflared` pod's cluster-internal IP (proving
requests genuinely arrive through the tunnel, not directly):

```bash
kubectl -n visiban-demo logs deploy/visiban-demo-frontend --tail=20
```

## Operating it

- **Reset schedule.** Every hour, on the hour, UTC (`demo.reset.schedule`). The same value
  drives the countdown visitors see.

    To pause resets, set `demo.reset.enabled=false` and
    upgrade. The login page then stops promising a reset.

- **A failed reset** leaves the previous seed up. It is never a readiness signal, so the
  demo keeps serving stale data.

    Find it with
    `kubectl -n visiban-demo get jobs -l app.kubernetes.io/component=demo-seed` and read it
    with `kubectl -n visiban-demo logs job/<name> --all-containers`.

    The last three failed
    runs are kept.

- **Run a reset now**: `kubectl -n visiban-demo create job --from=cronjob/visiban-demo-demo-reset reset-now`.

    `concurrencyPolicy: Forbid` only stops the *scheduled* CronJob from overlapping itself —
    it does not know about a manually created Job, so a manual reset that lands within a few
    seconds of the top of the hour could run alongside the scheduled one (completeness-check,
    #1180).

    The flush-and-reseed is one transaction (see the chart docs), so a concurrent run
    serializes on the database rather than corrupting data, but suspend the CronJob first to
    avoid the wasted work and the confusing double-reset log:
    `kubectl -n visiban-demo patch cronjob visiban-demo-demo-reset -p '{"spec":{"suspend":true}}'`,
    run the manual reset, then `kubectl -n visiban-demo patch cronjob visiban-demo-demo-reset -p '{"spec":{"suspend":false}}'`.
- **Node sharing.** `values-demo.yaml` enables `demo.resourceQuota` (a ResourceQuota plus a
  LimitRange for the namespace). Check headroom with
  `kubectl -n visiban-demo describe resourcequota`.

    TruePPM's namespace should carry its own
    quota for the reverse direction.

- **Rotate a password**: change it in the secrets file and upgrade. The backend pods roll,
  because the demo Secret is checksummed into the pod template, and the seed hook
  re-applies the new password.
- **Blank page after a deploy, console says "Expected a JavaScript module script but the
  server responded with a MIME type of text/html".** The visitor's browser holds a cached
  `index.html` from the previous build.

    The chart's nginx now sends `no-cache` for it and
    404s missing `/assets/*` (#1633), so this should not recur; if it does, check that nothing
    in front (Cloudflare cache rules) is caching `index.html`. A hard reload clears it for one
    visitor.

## Troubleshooting: Cloudflare Error 1033 and node DiskPressure

**Signature:** try.visiban.com (and any other hostname on the node's tunnel) shows
**Cloudflare Error 1033**, "Cloudflare Tunnel error". The error only means no `cloudflared`
connector is registered for the tunnel. It does not say why, so work down this list.

**Root cause seen on 2026-10-21 (#1820):** the node's root filesystem filled past the
kubelet's eviction threshold (`nodefs.available<10%`). The kubelet set `DiskPressure`,
tainted the node `node.kubernetes.io/disk-pressure:NoSchedule`, and evicted every pod,
`cloudflared` included.

Replacement pods then sat `Pending` because nothing could schedule
onto a tainted node. The demo was down about 5.5 hours because nothing alerted.

Both demos
and the tunnel failed together, which is the tell: check the node before debugging any one
release.

The kubelet's root directory is on `/`, **not** on the k3s data volume
(`/var/lib/rancher`), so that volume can be nearly empty while `/` is full. Check `/`.

```bash
# on the node
kubectl -n cloudflared get pods                       # none Running => no connector
kubectl describe node <node> | grep -i -E 'taints|DiskPressure'
df -h /                                               # >90% used is the trigger
kubectl get pods -A | grep -v -E 'Running|Completed'  # Evicted / Pending everywhere
```

A pod's `status.message` of `The node had condition: [DiskPressure]` confirms it.

**Fix:**

1. Free space on `/`, safest first: `journalctl --vacuum-size=200M`, `apt-get clean`,
   `docker builder prune -af`, `docker image prune -af`. Read `docker ps -a` before any
   volume prune, and never prune the datastores' PersistentVolumes.
2. If the volume group has free extents (`vgs`), grow the root LV online:
   `lvextend -r -l +100%FREE /dev/<vg>/<root-lv>`.
3. Wait for `DiskPressure` to go `False`. The kubelet holds the condition for
   `eviction-pressure-transition-period` (5 minutes by default) after space recovers.

    If
    the taint is still there after that with `df` healthy, `systemctl restart k3s` clears
    it. That briefly interrupts every pod on the node.

4. Remove the leftovers: `kubectl delete pod -A --field-selector=status.phase=Failed`.

    Pending pods and the StatefulSets (`*-postgresql-0`, `*-valkey-*`) start on their own
    once the taint is gone. Do not delete them.

5. Confirm from inside the cluster, because Cloudflare's bot protection returns `403` to
   `curl` and so says nothing about the origin:
   `kubectl -n visiban-demo run curlt --rm -it --restart=Never --image=curlimages/curl -- curl -sI http://visiban-demo-frontend.visiban-demo.svc.cluster.local:80`
   should return `200`. Then load the site in a browser and sign in.

If `cloudflared` pods are Running and the error persists, check the tunnel's status in
Zero Trust → Networks → Tunnels (a rotated or deleted tunnel token looks identical), and
read `kubectl -n cloudflared logs deploy/cloudflared`.

## Deployment record

Fill this in on every (re)deploy. An empty cell is an unverified claim.

**Watch out:** the demo is live, but its earlier deploys were not recorded here. It was already serving before the [2026-10-21 outage](#troubleshooting-cloudflare-error-1033-and-node-diskpressure), so the table below is not a full history.

| Date | Chart / image | Not a CI-runner host | NetworkPolicy enforced (both checks) | Tunnel hostname | `helm test` | By |
|---|---|---|---|---|---|---|
| 2026-10-21 | n/a (precondition re-check, no deploy) | Yes — `gitlab-runner` unit disabled and inactive, runners deregistered, no `runner-*` containers on the node | not checked | not checked | not checked | Kelly Hair |
