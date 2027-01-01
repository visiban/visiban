# Run a public demo with the Helm chart

<a id="public-demo-mode-helm"></a>

<span class="vb-version" title="Added in 1.2">1.2+</span>

The Helm chart is the supported way to run a public demo. Enable the `demo:` block, starting from `values-demo.yaml`. It is **off by default**, and with it off `helm upgrade` changes nothing.

Download `values-demo.yaml` from the release tag that matches your chart, then install:

```bash
curl -fsSLO https://gitlab.com/visiban/visiban/-/raw/<release-tag>/helm/visiban/values-demo.yaml
helm upgrade --install visiban-demo oci://ghcr.io/visiban/charts/visiban --version <chart-version> \
  --namespace visiban-demo --create-namespace \
  -f values-demo.yaml \
  -f demo-secrets.yaml          # never committed: see the SECRETS block in values-demo.yaml
helm test visiban-demo -n visiban-demo --logs
```

!!! danger "Never on an instance with real data"
    The seed hook and the reset **empty every table** on every install, every upgrade and every scheduled run.

## Values

| Key | Default | Description |
|---|---|---|
| `demo.enabled` | `false` | Turns the demo on |
| `demo.loginHint.username` / `.password` | *(empty)* | The **published** visitor credential |
| `demo.adminPassword` | *(empty)* | The site admin's password, **never published** |
| `demo.memberPassword` | *(empty)* | The two member accounts' password |
| `demo.reset.enabled` | `true` | Renders the reset CronJob |
| `demo.reset.schedule` | `0 * * * *` | When to reset, always in UTC |
| `demo.reset.*` | | `startingDeadlineSeconds`, `activeDeadlineSeconds`, `backoffLimit`, `successfulJobsHistoryLimit`, `failedJobsHistoryLimit` |
| `demo.seed.*` | | `activeDeadlineSeconds` and `backoffLimit` of the seed hook |
| `demo.throttle.userRate` | *(empty)* | `DEMO_THROTTLE_USER_RATE` |
| `demo.resourceQuota.*` | off | A ResourceQuota and a LimitRange for the namespace |
| `backend.settings.numProxies` | *required, ≥ 1* | `NUM_PROXIES`, [the client-IP depth](configuration-network.md#reverse-proxies-and-the-client-ip) |

**Yes, but:**

- **`demo.enabled`:** renders `DEMO_MODE=true` on every backend container, plus the seed hook, reset CronJob, demo Secret, egress NetworkPolicy and demo `helm test`.
- **`demo.loginHint`:** both halves are required when the demo is on and refused when off. Username: letters, digits and `. _ @ + -`, not `admin`, `maya` or `jordan`. Password: 8 to 128 characters of letters, digits and `. _ @ + ~ ! * = : , ; ? -`.
- **`demo.adminPassword` and `demo.memberPassword`:** both are required and must differ from the published password.
- **`demo.reset.enabled=false`:** `DEMO_RESET_SCHEDULE` is rendered empty and the login page promises no reset.
- **`demo.reset.schedule`:** minute and hour fields only; the other three must be `*`. It also drives the visitor countdown.
- **`failedJobsHistoryLimit`:** at least 1, so a failed run stays visible.
- **`demo.throttle.userRate`:** every visitor shares the `user` throttle. `values-demo.yaml` sets `60000/hour` to protect the node, not to limit a visitor. `DEMO_USER_THROTTLE_RATE` is a deprecated alias.
- **`demo.resourceQuota`:** use it only in a namespace dedicated to the demo.
- **`numProxies`:** `values-demo.yaml` sets `2` for a Cloudflare Tunnel.

The chart **refuses to render** when:

- `loginHint` is set while the demo is off, or a `loginHint` half is missing or outside its character set
- SSO/OAuth or real SMTP is configured
- the media PVC is enabled
- `backend.settings.debug` is anything django-environ treats as true: `true`, `on`, `ok`, `y`, `yes`, or a nonzero integer string such as `1` or `-1`
- `networkPolicy.enabled` is off
- the bundled PostgreSQL or Valkey is replaced by an external one
- `backend.settings.numProxies` is unset or below `1`
- `backend.settings.allowUnsafeHosts` is `true` (a demo needs no catch-all or loopback `ALLOWED_HOSTS` entry)
- the schedule is one the backend cannot evaluate
- `demo.throttle.userRate` is malformed

## What the chart guarantees, and what it does not

- **The fence is the control.** `DEMO_MODE` reaches every container that imports Django settings, including init containers, seed and reset pods, and scheduled jobs.
- **`helm test` proves it after every deploy.** Through the frontend Service it signs in with the published credential (`200`), creates a board (`403` with `demo_read_only`), moves a seeded card (`200`), and checks that `site-config` publishes `demo_next_reset_at` only if the reset runs. It does not check anything in front of the frontend.
- **The reset is containment, not a control.** The seed hook (post-install and post-upgrade) and the CronJob (`concurrencyPolicy: Forbid`) run `migrate_with_lock`, then `seed_demo_data --force --wipe --demo-site --reset-database`.
- **A failed run** keeps its Job for `kubectl logs` and leaves the previous data up. It never fails readiness.
- **Email confirmation stays off** (1.3+). `values-demo.yaml` sets `emailVerification: "none"`. Without it, [**Require email confirmation**](authentication.md#require-email-confirmation) still can't be turned on while the demo is on, since a demo sends no email.
- **Egress is denied at the pod.** A NetworkPolicy limits the backend, analytics, seed, reset and scheduled-job pods to DNS and the release's own PostgreSQL and Valkey. It is real only if your CNI enforces NetworkPolicy; [check it](../maintainers/demo-deploy.md#2-networkpolicy-is-enforced-on-the-node).

## Preconditions outside the chart

No values setting or CI job can verify these:

- **Expose only the frontend Service**, for example through a Cloudflare Tunnel public hostname. `values-demo.yaml` renders no Ingress.
- **Count your proxies.** Set `backend.settings.numProxies` to the real number of hops that append to `X-Forwarded-For`, including the chart's frontend nginx. The chart refuses a value below `1` but cannot know your depth.
- **Rate-limit per visitor in front of the host** (for example a Cloudflare IP rule): visitors share one account, so the `user` throttle cannot tell them apart.
- **The host must not run CI jobs.**
- **Kubernetes 1.27 or later**, for the CronJob `timeZone` field.

The runbook for try.visiban.com is [Hosted Demo](../maintainers/demo-deploy.md).

**Go deeper:** What the demo seeds, who can sign in, and what a visitor can and cannot do are in [Hosted demo instance](demo-data.md#hosted-demo-instance).
