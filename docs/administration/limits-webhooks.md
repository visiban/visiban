# Webhook limits

Delivery limits and destination rules for outgoing webhooks. Other limits are linked from [Set upload, analytics and rate limits](limits.md).

## Webhooks

<span class="vb-version" title="Added in 1.3">1.3+</span>

[Outbound webhooks](../features/webhooks.md) are off until `WEBHOOKS_ENABLED=true`, and nothing is delivered until the dispatcher runs: the Compose `webhooks` profile, the Helm `webhooks.dispatcher.enabled` Deployment, or `manage.py dispatch_webhooks` from host cron.

!!! warning "Not available in demo mode"
    `WEBHOOKS_ENABLED` together with `DEMO_MODE` is a startup error (`webhooks.E001`).

| Variable | Default | Description |
|---|---|---|
| `WEBHOOKS_ENABLED` | `false` | Turns the feature on |
| `WEBHOOK_ALLOWED_PRIVATE_TARGETS` | empty | Private destinations webhooks may reach |
| `WEBHOOK_EGRESS_PROXY` | empty | Explicit HTTP proxy every delivery tunnels through |
| `WEBHOOK_CONNECT_TIMEOUT_SECONDS` | `3` | Connect timeout per delivery |
| `WEBHOOK_TIMEOUT_SECONDS` | `10` | Overall timeout per delivery, connect included |
| `WEBHOOK_MAX_PER_BOARD` | `10` | Webhooks per board |
| `WEBHOOK_MAX_PER_USER` | `25` | Webhooks owned by one account, across boards |
| `WEBHOOK_MAX_TOTAL` | `1000` | Webhooks on the server |
| `WEBHOOK_MAX_EVENTS_PER_RUN` | `100` | Events read for one webhook in one dispatcher run |
| `WEBHOOK_RUN_BUDGET_SECONDS` | `50` | Wall-clock budget of one dispatcher run |
| `WEBHOOK_SUBSCRIPTION_BUDGET_SECONDS` | `15` | Longest one webhook keeps the dispatcher in one turn |
| `WEBHOOK_BACKOFF_BASE_SECONDS` | `30` | First retry delay after a failure |
| `WEBHOOK_BACKOFF_MAX_SECONDS` | `3600` | Longest retry delay |
| `WEBHOOK_DISABLE_AFTER_FAILURES` | `20` | Consecutive failures that turn a webhook off |
| `WEBHOOK_DISABLE_AFTER_HOURS` | `24` | Hours of continuous failure that turn a webhook off |
| `WEBHOOK_REFUSAL_FLOOR_SECONDS` | `WEBHOOK_CONNECT_TIMEOUT_SECONDS` | Minimum time a refused address takes at save |
| `WEBHOOK_SETTLE_SECONDS` | `10` | Events younger than this wait for the next run |
| `WEBHOOK_DISPATCHER_STALE_SECONDS` | `300` | Silence after which the board's Webhooks tab warns its admins |
| `WEBHOOK_HOST_MAX_PER_MINUTE` | `120` | Deliveries to one destination host per minute |
| `WEBHOOK_HOST_MAX_CONCURRENCY` | `2` | Deliveries to one destination host in flight at once |
| `WEBHOOK_LOG_LEVEL` | `INFO` | Level of the `webhooks` logger |

**Yes, but:**

- **`WEBHOOKS_ENABLED`:** Helm `backend.settings.webhooksEnabled`.
- **`WEBHOOK_ALLOWED_PRIVATE_TARGETS`:** see [Private destinations](#private-destinations).
- **`WEBHOOK_EGRESS_PROXY`:** `http://host:port`; empty delivers directly, and `HTTPS_PROXY` is never read for webhooks. A malformed value stops startup.
    - Helm: `backend.settings.webhookEgressProxy`. See [Webhooks: through an egress proxy](../features/webhooks.md#through-an-egress-proxy).
- **`WEBHOOK_RUN_BUDGET_SECONDS`:** keep it below the run interval for cron.
- **`WEBHOOK_SUBSCRIPTION_BUDGET_SECONDS`:** the dispatcher sends one request at a time, so this bounds how long a slow receiver delays the others. The request already in flight is finished (up to `WEBHOOK_TIMEOUT_SECONDS`), and at least one event is attempted per turn. Once every due webhook has had a turn, one that was cut short gets further turns while the run has time left (still at most `WEBHOOK_MAX_EVENTS_PER_RUN` events per run). `0` turns the cap off.
- **`WEBHOOK_BACKOFF_BASE_SECONDS`:** the delay doubles per consecutive failure.
- **`WEBHOOK_REFUSAL_FLOOR_SECONDS`:** every "can't send to this address" refusal at save time takes at least this long, so its timing does not reveal which address rule matched. Lowering it trades that for a faster answer.
- **`WEBHOOK_SETTLE_SECONDS`:** the dispatcher never skips an event whose transaction commits late, whatever this value is; the window only delays delivery.
- **`WEBHOOK_HOST_MAX_PER_MINUTE`:** counted across every board's webhooks and every dispatcher (in the shared cache; per process without one).
    - The budget is per destination host and shared by every board on the instance, so a hosted receiver that many boards use (Slack, a SaaS automation service) gets 120 a minute in total, not 120 per board; raise this value for such a receiver.
    - A webhook whose host is at the limit waits for a later run, taking turns with the other webhooks waiting on that host; it is not a failure.
    - `0` turns the limit off. Helm: `backend.settings.webhookHostMaxPerMinute`.
- **`WEBHOOK_HOST_MAX_CONCURRENCY`:** counted across dispatchers. `0` turns the limit off.
    - One dispatcher sends one at a time, so this binds only with several (Helm replicas, a loop beside a cron).
    - Helm: `backend.settings.webhookHostMaxConcurrency`.
- **`WEBHOOK_LOG_LEVEL`:** the logger covers dispatcher runs and delivery failures. It logs ids and fixed codes only, never an address or secret.

**API throttles:** two scopes bound the endpoints that resolve or contact a destination, per user: `webhook_config` (create, URL change, rotate) at 30/hour and `webhook_test` at 10/hour.

### Private destinations

`WEBHOOK_ALLOWED_PRIVATE_TARGETS` takes comma-separated exact hostnames, IPs or CIDRs of private destinations webhooks may reach. Helm: `backend.settings.webhookAllowedPrivateTargets`. See [Private and LAN destinations](../features/webhooks.md#private-and-lan-destinations).

- Hostname and CIDR entries admit RFC 1918, CGNAT and IPv6 unique-local addresses.
- Loopback, link-local and cloud-metadata addresses need an exact single-address entry (`127.0.0.1`, `::1/128`).
- `http://` and ports below 1024 other than 443 are allowed only for these destinations.
- A `/0`, a public range or a reserved address is a startup error (`webhooks.E002`).

!!! warning "The Helm egress policy needs the destination too"
    With the Helm dispatcher egress policy on, add each private destination to `webhooks.dispatcher.networkPolicy.allowedCIDRs` as well, or the network policy still blocks it. See [Dispatcher egress policy](../features/webhooks.md#dispatcher-egress-policy-kubernetes).
