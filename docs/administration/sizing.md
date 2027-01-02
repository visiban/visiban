# Size the backend, database and Valkey

The Helm defaults fit a small team: raise backend memory before a large board with long history opens Analytics.

**Why it matters:** An undersized backend pod is OOM-killed, which drops every WebSocket.

This page covers [backend memory and CPU](#backend-memory-and-cpu-sizing), [database connection pool](#database-connection-pool), [WebSocket access re-checks](#websocket-access-re-check-load), [PostgreSQL lock table](#postgresql-lock-table-and-the-change-feed), [Valkey](#valkey-memory-limit-and-eviction). Per-request bounds are in [Limits](limits.md); what has been tested is in [Application limits](application-limits.md#what-has-been-tested).

## Backend memory and CPU sizing

Opening Analytics on a big board is the request that pushes the backend past its memory limit.

**By the numbers:**

- The chart sets `backend.resources` to `requests: 100m / 256Mi` and `limits: 500m / 1Gi`.
- Idle, the backend uses about 115 MB.
- One Analytics overview on a 12k-card board peaked at 551 MB of process memory, and on a 2.4k-card board with three years of history it peaked at 1.1 GB.

!!! warning "512 MB is too small for an old, large board"
    A 512 MB backend limit is too small for a board with about three years of history and 12k active cards. On such a board, one cumulative-flow day drill-down (`?date=`) peaked at 676-720 MB of process memory before 1.3 reduced it (see [Measured on a 3-year board](#measured-on-a-3-year-board)). The chart's default `limits.memory` is `1Gi`.

### The analytics process

<span class="vb-version" title="Added in 1.3">1.3+</span>

A second `daphne` process serves the board analytics routes, so a CPU-heavy Analytics request cannot slow the interactive requests (cards, boards, notifications) the main process serves. It is on by default; see [Analytics process](configuration-network.md#analytics-process) for the routes and the opt-out.

Limits:

- **Helm:** each analytics pod (Deployment `<fullname>-analytics`) has `backend.analyticsProcess.resources`: `requests: 50m / 192Mi`, `limits: 500m / 1Gi`. Each backend pod keeps `backend.resources` (`100m / 256Mi`, `500m / 1Gi`). One of each therefore requests `150m / 448Mi` and may use up to `1 CPU / 2Gi`. Analytics replicas follow the backend unless `backend.analyticsProcess.replicaCount` is set.
- **Compose:** the `backend-analytics` service has no limit of its own, like `backend`. Plan host memory for two idle baselines (about 115 MB each, above) plus the Analytics peaks below, which now land in `backend-analytics`. Measured on a board with a year of history under 1 to 8 concurrent Overview opens, the two processes peaked at about 120 MB (main) and 163-166 MB (analytics), against 165-168 MB for a single process ([Analytics process](configuration-network.md#analytics-process)).
- **Which limit to raise:** the Analytics peaks in this section now land in the analytics process. On Helm, size `backend.analyticsProcess.resources.limits.memory` with the tiers below; the backend container's limit can stay at `1Gi` unless your instance uses the MCP analytics tools heavily, which the main process still serves.
- **Turned off:** with the analytics process off, there is no analytics Deployment and everything in this section applies to `backend.resources`, as before.

**Yes, but:** the separation is measured on the overview and the full Analytics response. The other routed actions take the same code path and admission gate, so they are expected to behave the same; measure your own instance before relying on that for a specific chart.

### Suggested memory tiers

Use these as a starting point for `backend.resources.limits.memory`, and raise it if the pod restarts with `OOMKilled`.

| Tier | Suggested `limits.memory` | Suggested `requests.memory` |
|---|---|---|
| Small | `512Mi` | `256Mi` (the default) |
| Medium | `1Gi` (the default) | `512Mi` |
| Large | `2Gi` | `1Gi` |

Limits and exceptions:

- **Small:** up to about 2.4k active cards and under a year of history. `1Gi` also works.
- **Medium:** up to about 12k active cards with under a year of history, or about 2.4k active with 1 to 2 years of history, or about 12k active with 3 years of history at `ANALYTICS_MAX_CONCURRENT=1`.
- **Large:** larger than that, or `ANALYTICS_MAX_MOVEMENTS` raised or `ANALYTICS_MAX_CONCURRENT` above 1. The highest process peak measured was 1,956 MB, so this tier leaves only about 190 MB over that burst peak.
- **How solid they are:** apart from the 3-year, 12k-card board (peak 720 MB, which fits `1Gi`), the tiers are interpolated from the [earlier peaks](#earlier-measurements), not measured per tier. Process memory for 12k cards with a year of history was never measured.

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

**CPU:** raise `limits.cpu` if Analytics on a large board feels slow. The [earlier latencies](#earlier-measurements) are from a laptop on a full core, and the default `cpu: 500m` limit roughly doubles the wall time of a heavy request.

If you enable `backendAutoscaling`, keep `requests.cpu` set, because the autoscaler needs it.

!!! warning "Memory is not given back after a burst"
    `daphne` keeps its high-water mark, so leave headroom above the peak, not only above idle. After a burst of Analytics requests the process does not give the memory back: it sat at 703 MB before the next burst after a 1,128 MB peak, and at 1,407 MB after a 1,956 MB peak. A pod that survived one heavy open starts the next one closer to its limit.

    This is CPython allocator behavior (arenas and fragmentation), not a leak in Visiban code, and it was not proven to grow without bound.

**Watch out:**

- **Namespace quotas:** if the namespace has a ResourceQuota on `limits.memory`, or a LimitRange max below `1Gi` (it must admit the analytics pod too), raise it. See [Upgrading to 1.3.x](upgrade/1.3-deployment.md).
    - The default `limits.memory` of `1Gi` means the `backend` container may use up to 1 GiB before it is OOM-killed.
    - With the analytics process on (the default) there is also a 1 GiB analytics pod, so the two together request `150m` / `448Mi` and may use up to `2Gi` (see [the analytics process](#the-analytics-process)).
    - Setting `backend.resources.limits.memory: 512Mi` changes only the `backend` pod.
- **Fewer malloc arenas:** since 1.3 the backend images set `MALLOC_ARENA_MAX=2` (Helm: `backend.settings.mallocArenaMax`; Compose: `MALLOC_ARENA_MAX` in `.env`), because much of the memory a request frees otherwise stays resident. Set `0` for glibc's default.
    - In a local reproduction of the 3-year board (Linux container, `daphne`, PostgreSQL 17) the concurrent Overview step peaked at 537-539 MB with it against 577-672 MB without, and the date drill-down at 655-657 MB against 688-722 MB.
    - These are laptop numbers, neither is under 512 MB, and request latency with it has not been measured. The other figures on this page were measured without it.
- **Per process:** these tiers are for one server process. Since 1.3 the REST Analytics requests run in the [analytics process](#the-analytics-process), so on Helm apply them to `backend.analyticsProcess.resources.limits.memory`; with the analytics process off, apply them to `backend.resources.limits.memory` as before. The Analytics limits are counted per process (see [Sizing analytics for your pod](limits-analytics.md#sizing-analytics-for-your-pod)).
- **Refused requests:** a request that would hold more than `ANALYTICS_MAX_MOVEMENTS` movement rows is refused with `analytics_too_large`, and each process computes at most `ANALYTICS_MAX_CONCURRENT` Analytics requests at once (see [Analytics limits](limits-analytics.md#analytics-limits)). If you raise `limits.memory` for a large board, raise `ANALYTICS_MAX_MOVEMENTS` with it, or that board's Analytics stays refused.
- **Restarts:** `daphne` has no `--max-requests`. If memory keeps climbing between Analytics bursts, restart the analytics or backend pods on a schedule, for example `kubectl -n <namespace> rollout restart deployment -l app.kubernetes.io/instance=<release>,app.kubernetes.io/component=backend` for the backend, `component=analytics` for analytics (in-flight requests can be cut and WebSocket clients reconnect). `PYTHONMALLOC` is untested for Visiban, so measure before and after if you try it.

### Measured on a 3-year board

The code as it stood before the 1.3 drill-down change was measured on 2026-11-25, over three runs (the third is job 18367981631):

- **Fixture:** `seed_demo_data --scale 100 --aged-generations 12`, which gave 11,990 active and 143,880 archived cards (12 generations, about 3 years).
- **Setup:** the NUC runner, `daphne`, `DEBUG=False`, `ANALYTICS_MAX_CONCURRENT=1`.

| Request | Result |
|---|---|
| `metrics/cumulative-flow/?date=` drill-down | Peak process memory 676-720 MB |
| `metrics/cumulative-flow/` (no `date`) | Refused with `422 analytics_too_large` |
| `metrics/overview/?days=90` | Refused with `422` |
| Concurrent Analytics opens | Peak process memory 572 MB |

**Yes, but:**

- **Drill-down:** 720 MB on the first run, 678 MB on the second (10 requests, about 5.1-5.8 s each, 218,843 streamed rows) and 676 MB on the third.
- **Drill-down since 1.3:** the figures above, and the drill-down figures elsewhere on this page, were measured before 1.3 cut what one drill-down holds in memory. On a local board of the same size (macOS, PostgreSQL, one request in a fresh process, a day that lists 83,930 cards) one drill-down added 108-114 MB, against 378-382 MB before, and returned the same bytes. It has not been measured again on the NUC.
- **Refusals:** 150,001 held movements is over `ANALYTICS_MAX_MOVEMENTS=150000`. The overview is refused on the same count.
- **Concurrent opens:** from the third run.
- **Latencies are indicative:** the second run shared a busy runner. Its memory figures are not much affected by that load.
- **Known limits on a board that old:** see [Known limits](../features/analytics.md#known-limits-on-old-boards).

### Earlier measurements

These are upper-bound figures for the current Overview. They were measured on 2026-11-20 on code that sent 8 requests per Analytics overview open (`analytics/?days=90`, `analytics/?days=365`, the `metrics/*` endpoints and `summary`). Opening the overview now sends only `metrics/overview/?days=90` (`analytics/?days=90` is sent when the Table view opens or Export CSV is clicked).

| Largest board | Cards / movements | Largest single request (peak Python allocation) | Overview, 8 requests serial |
|---|---|---|---|
| 2.4k active, 80 days of history | 2,395 / 24,919 | `analytics/?days=365`: 0.49 s, 29 MB | 1.4 s |
| 2.4k active, plus 1 year archived | 11,947 / 124,255 | `analytics/?days=365`: 1.95 s, 137 MB | 4.6 s |
| 2.4k active, plus 3 years archived | 31,051 / 322,927 | `metrics/*`: 1.4-1.6 s, 186 MB | 10.0 s |
| 12k active, 80 days of history | 12,058 / 124,374 | `analytics/?days=365`: 2.26 s, 144 MB | 7.4 s |
| 12k active, plus 1 year archived | 60,262 / 621,534 | `analytics/?days=365`: 9.58 s, 691 MB | 22.9 s |

**Yes, but:**

- Process memory is higher than the Python allocation in the table: about 115 MB idle, plus the request, plus memory the process keeps.
- These numbers come from a local run (Apple Silicon laptop, PostgreSQL 17, `DEBUG=False`, an aged copy of the demo seed), before the current code and the [Analytics limits](limits-analytics.md#analytics-limits). Current code should shrink most of these numbers. Treat them as a floor, not a guarantee, and re-measure on your own data.

See [Helm chart README](https://gitlab.com/visiban/visiban/-/blob/main/helm/visiban/README.md#backend-sizing), [Kubernetes install](../getting-started/kubernetes.md).

## Database connection pool

!!! note "A separate analytics process since 1.3"
    With connection pooling on (`DATABASE_POOL=true`), each server process holds its own pool. The [analytics process](configuration-network.md#analytics-process) is a separate process, so the most connections the backend and analytics can open is `DATABASE_POOL_MAX_SIZE x (backend replicas + analytics replicas)` (Compose: `x 2`, for `backend` and `backend-analytics`), plus the scheduler and other one-off commands.

    Keep that below PostgreSQL's `max_connections`. Behind PgBouncer, keep session pooling (`pool_mode = session`); transaction pooling is not supported ([why](../architecture/scaling.md#postgresql)).

<span class="vb-version" title="Added in 1.3">1.3+</span>

By default each HTTP request opens and closes its own PostgreSQL connection. Set `DATABASE_POOL=true` to have each backend process share a [psycopg connection pool](https://www.psycopg.org/psycopg3/docs/advanced/pool.html) instead, which removes the connect and authentication cost per request.

| Variable | Description | Default |
|---|---|---|
| `DATABASE_POOL` | Enables the connection pool | `false` |
| `DATABASE_POOL_MIN_SIZE` | Connections each process keeps open | `2` |
| `DATABASE_POOL_MAX_SIZE` | Most connections each process opens | `10` |

**Yes, but:**

- **`DATABASE_POOL`:** applies only to PostgreSQL; with another engine it is ignored with a warning. Visiban sets `CONN_MAX_AGE=0` for you when the pool is on, as Django requires. Helm: `backend.settings.dbPool.enabled`.
- **`DATABASE_POOL_MIN_SIZE`:** must be at least 1. Helm: `backend.settings.dbPool.minSize`.
- **`DATABASE_POOL_MAX_SIZE`:** must be at least `DATABASE_POOL_MIN_SIZE`. Helm: `backend.settings.dbPool.maxSize`.

**When the pool is full:** a request needs a connection for as long as its view runs, on its own thread. When more than `DATABASE_POOL_MAX_SIZE` requests are in flight in one process, the extra ones queue for a free connection and raise `PoolTimeout` (a `500`) after the 30-second default timeout of psycopg_pool's `ConnectionPool`. Raise `DATABASE_POOL_MAX_SIZE` before `max_connections` is the limit you hit, or add replicas.

**Health checks:** with the pool on, Visiban also enables Django's `CONN_HEALTH_CHECKS`, so a connection that died (PostgreSQL restart or failover) is replaced instead of being handed to a request.

**Sizing:** the pool is per process, so the worst case is `DATABASE_POOL_MAX_SIZE` x (backend replicas + analytics replicas). Keep that below PostgreSQL's `max_connections` (default 100), leaving headroom for migrations and admin sessions. To stay under it, lower `DATABASE_POOL_MAX_SIZE` or raise `max_connections`; a session-mode pooler does not reduce the connections these pools hold.

- The migrate init container, the CronJobs and the scheduler inherit the same environment, so each of them also opens up to `DATABASE_POOL_MIN_SIZE` connections while it runs; count them too.
- The migration lock connection deliberately bypasses the pool.
- See [Scaling](../architecture/scaling.md).

## WebSocket access re-check load

Every open board or group socket re-checks its user's access in the database, so the database load from open sockets grows with the number of sockets, not with the number of writes.

Limits:

- A socket re-checks at most once per window of 5 seconds plus up to 2 seconds of per-socket jitter (about 7 seconds), and only when a frame arrives after the window has lapsed. An idle socket re-checks once per 30-second keepalive ping.
- One re-check costs about 3-4 queries: the user row and its credential, the board with its group chain, and the membership, plus a group read when the role may come from a group.
- So N sockets on boards with steady writes cost about N x 3-4 queries every 7 seconds in the backend process that holds them. For example, 200 such sockets in one process cost about 100 queries a second. N idle sockets cost the same every 30 seconds.

**Yes, but:**

- A backend process runs its WebSocket database work on one thread, so under load these checks queue behind each other: the cost shows as slower frame delivery, not as errors. Each process carries only its own sockets, so more backend replicas spread the load.
- The window is not configurable. It bounds how long a removed user's socket can keep receiving frames when the frame that would evict it is lost; see [Access re-check and eviction](../api/websocket-delivery.md#access-re-check-and-eviction). Why it stays as it is: [WebSocket access re-check cost](../adr/0027-websocket-access-recheck-cost.md#websocket-access-recheck-cost).

## PostgreSQL lock table and the change feed

<span class="vb-version" title="Added in 1.3">1.3+</span>

A transaction that writes [change feed](../api/events.md) events holds one PostgreSQL advisory lock per board it writes events on, until it commits. The lock lets feed readers tell that no lower event id is still committing. Writers never wait for each other on it.

**By the numbers:** PostgreSQL keeps every session's locks in one shared table of `max_locks_per_transaction × (max_connections + max_prepared_transactions)` entries: 6,400 at the defaults (64 × 100).

- An ordinary write uses one or two entries.
- The largest case in the product is deactivating or deleting an account that has pending invite links on many boards, which uses one entry per such board.
- Deleting boards, including a bulk delete in the Django admin, uses none for the deleted boards themselves, plus one per other board where a deleted card was blocking a card (that card gets a `card.updated`, or that board gets one `card.bulk_updated` when it has more than 100 such cards).

A single transaction therefore only nears the limit when it writes events on thousands of boards. If a write fails with `out of shared memory` and the hint `You might need to increase max_locks_per_transaction`, raise `max_locks_per_transaction` in `postgresql.conf` (or the chart's PostgreSQL configuration) and restart PostgreSQL.

## Valkey memory limit and eviction

Valkey holds only short-lived state, and every key is written with a TTL. Nothing in Valkey is a system of record: PostgreSQL is.

- **Channels layer** (db 0): WebSocket groups.
- **Django cache** (db 1): rate-limit counters, single-use WebSocket tickets, Git lens fetch locks, filter caches and, if you set a cache `SESSION_ENGINE`, sessions. Since 1.3, entries are JSON under keys that start with `json:`.

Without a ceiling, Valkey grows until the container or pod is OOM-killed, which drops every WebSocket connection. Visiban therefore ships a ceiling and an eviction policy in all three deployments:

| Deployment | Ceiling | Policy | How to change it |
|---|---|---|---|
| Development `docker-compose.yml` | `256mb` | `volatile-lru` | Edit the `valkey` service `command` |
| Production `docker-compose.prod.yml` | `256mb` | `volatile-lru` | Set `VALKEY_MAXMEMORY` in `.env` (for example `512mb`) |
| Helm chart | `128mb` (pod limit is `192Mi`) | `volatile-lru` | `valkey.primary.maxmemory` and `valkey.primary.maxmemoryPolicy` |

**Why `volatile-lru` and not `allkeys-lru`.** `volatile-lru` evicts only keys that carry a TTL and returns an error on a write that would need to evict a key without one. Today that is the same set of keys, but it means a future key that must not disappear (a lock or counter written without an expiry) is never silently dropped. `noeviction` is the wrong choice here: at the ceiling it would make every Channels and cache write fail, which is an outage rather than a degraded cache.

**What eviction costs.** Keys go in least-recently-used order, so under sustained pressure an idle user's cache entry, ticket or counter can be evicted early. The effects are small and self-healing:

- A cache miss recomputes.
- A WebSocket reconnects with a fresh ticket.
- A rate-limit window restarts.
- A cache-backed session signs the user out.

If `evicted_keys` in `valkey-cli INFO stats` keeps rising, raise the ceiling rather than the policy. Keep the ceiling below the container or pod memory limit, because AOF rewrites and client buffers need headroom.

Under Helm, a `maxmemory` line in `valkey.commonConfiguration` comes after the chart's own and wins. Set `valkey.primary.maxmemory` to an empty string to remove the ceiling. For an external Valkey or Redis (`externalRedis`), set `maxmemory` and `maxmemory-policy volatile-lru` on that server yourself.

### If Valkey goes down

A Valkey outage does not take the app offline. The readiness probe stays `200` and reports `{"status": "degraded"}`, so pods stay in the Service.

> **Changed in 1.3**

- **Ordinary REST requests keep working.** The global `anon` and `user` rate limits fail open: they are not enforced until Valkey returns. Maintenance mode, registration mode and the uploads toggle are read from the database instead.
- **The Git lens board fails closed** (experimental, `GIT_LENS_ENABLED`): it returns `503` with `code: "lens_unavailable"` and makes no GitHub or GitLab request until Valkey returns, because its fetch budgets and lock live in Valkey.
- **Security rate limits fail closed.** Login (including the failed-login lockout), registration, password change and reset, user search, invite-link and share-link redemption, and the other endpoints with their own limit (except the one below) return `500` until Valkey returns, rather than run without brute-force protection. With the default database session engine, signed-in users keep their sessions.
- **Starting a sign-in with a provider keeps working**, in the app and at `/accounts/<provider>/login/`. Its limit (`provider_sign_in`) is the one endpoint limit that isn't enforced during an outage, so an admin who only signs in with a provider isn't locked out.
- **Realtime updates stop** until Valkey returns.

Alert on Valkey's own metrics or on the `Readiness degraded: cache` and `Cache unreachable` log lines, not on the readiness probe. See [Health API](../api/health.md#get-apihealthreadiness).

**Cache timeouts.** Every cache call gives up after a bounded wait, so a Valkey that is unreachable without refusing connections (a dropped route, a firewall that discards packets, a node that disappeared) fails fast instead of hanging each request.

| Variable | Description | Default |
|---|---|---|
| **`REDIS_CACHE_SOCKET_CONNECT_TIMEOUT`** | Seconds to wait for a connection to the cache | `0.5` |
| **`REDIS_CACHE_SOCKET_TIMEOUT`** | Seconds to wait for each cache reply | `0.5` |

**Yes, but:**

- **`REDIS_CACHE_SOCKET_CONNECT_TIMEOUT`:** the connection is the one to `REDIS_CACHE_URL`. Must be greater than 0.
    - Keep it below 1 unless you also raise the readiness probe's `timeoutSeconds`.
    - Helm: `backend.settings.cacheTimeouts.connectSeconds`.
- **`REDIS_CACHE_SOCKET_TIMEOUT`:** must be greater than 0. Helm: `backend.settings.cacheTimeouts.socketSeconds`.
- **Readiness probe:** it makes one cache call, so its answer arrives inside the 1-second Kubernetes default probe timeout.
- **Realtime:** the timeouts apply to the Django cache only. The Channels connection keeps its own settings, because it holds blocking reads open on purpose.
