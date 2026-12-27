# Run the analytics process

<span class="vb-version" title="Added in 1.3">1.3+</span>

Board analytics are served by a second `daphne` process: Compose service `backend-analytics`, Helm container `analytics` (port 8001). It is on by default.

**Why it matters:** a heavy Analytics request cannot slow card and board requests on the main process. In exchange you run, size and watch a second process.

This page covers [what it serves](#what-it-serves), [sizing](#size-it), [health and what to watch](#health-and-what-to-watch), [PgBouncer and pooling](#database-pooling-and-pgbouncer), [turning it off](#turn-it-off), [examples](#examples).

## What it serves

It runs the same image and settings as the main process and answers the whole API. Only routing differs: the bundled nginx (Compose) and the chart's nginx (Helm) send these routes to it, under `/api/v1/boards/<id>/`:

- `summary/` and `analytics/`
- the `metrics/` actions `cycle-time`, `swimlanes`, `throughput`, `cumulative-flow`, `wip-age`, `dwell`, `blocked`, `attention`, `overview` and `forecast`

`metrics/parents/`, `movements/`, exports, the WebSocket and the MCP server stay on the main process. The full list, the regular expression for a custom proxy and the Helm fallback rules are in [Analytics process](configuration-network.md#analytics-process).

| | Compose | Helm |
|---|---|---|
| Name | `backend-analytics` service | `analytics` container in the backend pod |
| Port | 8000 inside its own container (nginx reaches `backend-analytics:8000`) | 8001 (Service port `analytics`) |
| Switch | `ANALYTICS_PROCESS_ENABLED` in `.env` | `backend.analyticsProcess.enabled` |
| Resources | no limit of its own, like `backend` | `backend.analyticsProcess.resources` |

## Size it

Only figures stated elsewhere in these docs are used here. Where nothing was measured, this page says so.

- **Helm defaults:** `requests: 50m / 192Mi`, `limits: 500m / 1Gi` for the `analytics` container, on top of the backend container's `100m / 256Mi` and `500m / 1Gi`. A pod requests `150m / 448Mi` and may use up to `1 CPU / 2Gi`. Check namespace quotas before you upgrade.
- **Compose:** plan host memory for two idle baselines (about 115 MB each) plus the Analytics peaks, which now land in `backend-analytics`.
- **Measured peaks:** apply these to `backend.analyticsProcess.resources.limits.memory`. The tiers and the evidence are in [Sizing](sizing.md#backend-memory-and-cpu-sizing).
    - One Overview on a 12k-card board peaked at 551 MB, and one on a 2.4k-card board with three years of history at 1.1 GB.
    - The largest process peak measured was 1,956 MB.
- **Memory is not given back:** the process keeps its high-water mark after a burst, so leave headroom above the peak, not just above idle.
- **Concurrency:** each process admits `ANALYTICS_MAX_CONCURRENT` analytics requests at once. See [Sizing analytics for your pod](limits-analytics.md#sizing-analytics-for-your-pod).
- **Not measured:** the drill-down day and the other routed actions beyond the Overview and full Analytics response have no separate sizing table here. Measure your own instance before relying on them.

## Health and what to watch

- **Health check:** both platforms probe `GET /api/health/liveness/` on the process. Compose's `backend-analytics` healthcheck sends your `DOMAIN` as the Host header, and reports healthy while the process is turned off. Helm has a liveness probe (and a startup probe when enabled) on the `analytics` container and, on purpose, **no readiness probe**: a slow analytics process never takes the pod out of the Service.
- **Restarts:** on Helm, a restart of the `analytics` container (crash, out-of-memory kill, failed liveness probe) takes the pod out of the Service for both ports until it runs again. With `backendReplicaCount: 1` the whole API answers `502` for that time. On Compose, analytics requests fail while `backend-analytics` is down and the rest of the API is unaffected.
- **Logs:** each analytics computation writes one `analytics.replay` line, with `outcome=ok|busy|too_large|timeout|disconnected|error`. See [The analytics log line](limits-analytics.md#the-analytics-log-line).
    - Compose: `docker compose -f docker-compose.prod.yml logs backend-analytics`.
    - Helm: `kubectl logs <backend pod> -c analytics`.
- **Watch:** container memory against its limit, container restarts, and the counts of `busy`, `too_large` and `timeout` outcomes.
- **Metrics:** with [operational metrics](monitoring.md#operational-metrics) on (1.3+), this process serves its own, so scrape it as well as `backend`. They cover request rate, latency and process memory. For the outcome of each computation, use the log line above.

## Database pooling and PgBouncer

With `DATABASE_POOL=true` each server process holds its own pool, so the analytics process doubles the connections the backend can open: `DATABASE_POOL_MAX_SIZE x 2 x replicas`, plus the scheduler and one-off commands.

- Keep that below PostgreSQL's `max_connections`.
- Behind PgBouncer keep session pooling (`pool_mode = session`); transaction pooling is not supported ([why](../architecture/scaling.md#postgresql)).
- A request waiting for an analytics slot holds a database connection, so keep `ANALYTICS_MAX_CONCURRENT` + 4 well under `DATABASE_POOL_MAX_SIZE`.

Details: [Database connection pool](sizing.md#database-connection-pool).

## Turn it off

Everything then runs in the main process, and the separation is lost: a heavy Analytics request can slow card requests again, and the main process needs the memory the analytics process had. The API answers the same.

- **Compose:** set `ANALYTICS_PROCESS_ENABLED=false` in `.env`, then run `docker compose -f docker-compose.prod.yml up -d`. nginx sends analytics to `backend`; the `backend-analytics` container stays defined and idles.
- **Helm:** set `backend.analyticsProcess.enabled: false`. On a running release this is briefly visible; see [Analytics process](configuration-network.md#analytics-process).

## Examples

Compose, `.env`:

```bash
# Default is true. false sends analytics to the main process.
ANALYTICS_PROCESS_ENABLED=true
```

Helm, `values.yaml` override:

```yaml
backend:
  analyticsProcess:
    enabled: true
    resources:
      requests:
        cpu: 50m
        memory: 192Mi
      limits:
        cpu: 500m
        memory: 1Gi   # raise for large boards; see Sizing
```

## Next steps

- [Analytics process](configuration-network.md#analytics-process): routes, fallback and stability promise
- [Sizing](sizing.md) and [Limits](limits.md)
