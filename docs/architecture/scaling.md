<a id="scaling"></a><a id="scale-a-single-server-first-then-in-eight-steps"></a>

# Scale a single server first, then in seven steps

Visiban runs comfortably on one server for most teams. Below: the practical ceilings on a single server, and what to change — and when — as load grows.

**Why it matters:** each step in the sequence below resolves the typical bottleneck before it bites. Start with step 1.

**Go deeper:** limits fixed in code, and which scales have been measured, are in [Application limits](../administration/application-limits.md).

## Scaling sequence

Scale in this order. Each step resolves the typical bottleneck before it bites.

| Step | When | What to do |
|---|---|---|
| **1. Vertical scale** | p95 REST > 300 ms, or CPU > 70% sustained | Larger instance (vCPU + RAM) |
| **2. Share attachment storage** | Before adding replicas | Give every backend replica the same attachment files |
| **3. Add pgBouncer** | DB connections > 80% of `max_connections` | Session-mode connection pooling in front of PostgreSQL |
| **4. Add backend replicas** | After steps 2–3 | `backendReplicaCount: 2+` in Helm |
| **5. PostgreSQL read replica** | Analytics queries affecting write latency | Route analytics ViewSet to replica |
| **6. Valkey HA** | Valkey CPU > 60% or availability SLA | Managed HA endpoint via `externalRedis` |
| **7. CDN for static** | Multi-region users or high static asset traffic | CloudFront / R2 / Fastly |

Step 1 is an operational change with no code. Steps 2–7 need configuration changes and, for step 5, a small code change to route queries.

!!! note "Managed hosting"
    Managed Visiban hosting (multi-tenant, globally distributed) is an enterprise feature. This page covers self-hosted deployments: one team or organization running its own instance. The architecture is the same; the operational responsibility is yours.

---

## The single-server baseline

The default Docker Compose stack runs all services on one machine:

```
Internet → Nginx → daphne (ASGI) → PostgreSQL
                               ↘ Valkey (channel layer)
                               ↘ Local disk (attachments)
```

**Practical ceiling for a single server (4 vCPU / 8 GB RAM):**

| Metric | Comfortable | Approaching limit |
|---|---|---|
| Active users (daily) | < 500 | > 1 000 |
| Concurrent open boards | < 100 | > 200 |
| Simultaneous WebSocket connections | < 300 | > 600 |
| Boards | < 1 000 | > 5 000 |
| Cards (total across all boards) | < 500 000 | > 2 000 000 |
| Attachment storage | < 100 GB | Disk-dependent |

A well-tuned 8 vCPU / 16 GB server comfortably doubles these numbers. The single-server bottleneck is almost always **concurrent REST requests** (synchronous Django views in one daphne process), not memory or the database.

---

## Component-by-component guide

### Application server (daphne / ASGI)

Daphne is an ASGI server handling HTTP and WebSocket in one process. WebSockets run asynchronously (coroutines). REST requests are async-capable but go through synchronous Django views today.

**Analytics runs in its own process (1.3+).** A CPU-heavy Analytics request holds its process's interpreter, so the bundled proxies send the board analytics routes to a second `daphne` process (Compose: `backend-analytics`; Helm: its own `<fullname>-analytics` Deployment) and the interactive requests stay responsive while it runs. See [Analytics process](../administration/configuration-network.md#analytics-process).

- Each process has its own analytics slots, connection pool and memory; caches, throttles and the Channels layer are shared through Valkey.
- A HorizontalPodAutoscaler on the backend measures the backend pods only, so analytics load does not count toward scaling out. On Helm, set `backend.analyticsProcess.replicaCount` to scale analytics.

**What limits it:** the synchronous REST views. Under high concurrent HTTP load, requests queue behind each other. Symptom: rising p95 latency on the card list and board endpoints before the database shows any stress.

**Daphne has no worker setting.** Each backend container runs one `daphne` process, and `daphne` has no `--workers` option. For more REST capacity, give the server more resources or add backend replicas.

**How to scale out (horizontal):** run multiple backend replicas behind a load balancer. Before you do:

1. **Attachment storage must be shared** — local disk is not shared between replicas; see [Attachment storage](#attachment-storage) below.
2. **Valkey is already required** — the channel layer (WebSocket pub/sub) uses Valkey; this is already in the default stack.
3. **Sticky sessions are not required** — WebSocket subscriptions use Django Channels group names keyed by board ID; any replica can handle any connection.
4. **Database connections** — by default each request opens its own connection; with `DATABASE_POOL=true` each backend process keeps its own pool (see [Connection count](#postgresql) below). Add pgBouncer if the total connection count approaches PostgreSQL's `max_connections` (default 100).

**Kubernetes:** set `backendReplicaCount` to 2+ (or enable `backendAutoscaling` for a CPU-driven HorizontalPodAutoscaler) and point `externalDatabase` and `externalRedis` at shared instances, not the bundled in-cluster Valkey pod (single-replica by default).

The chart's defaults are single-replica, and these block a second replica until you change them:

- **Media storage.** `backend.mediaPersistence` defaults to a ReadWriteOnce volume, so a second replica starts only on the same node. For multi-node scale-out use a ReadWriteMany storage class (see [Attachment storage](#attachment-storage)).
- **Graceful rollout.** Each backend and analytics pod is one daphne process, so a rollout can cut in-flight requests and WebSockets, and clients reconnect.
    - `backend.preStopSleepSeconds` lets the pod leave the Service endpoints before it receives SIGTERM, and `backend.terminationGracePeriodSeconds` bounds how long Kubernetes waits before SIGKILL (both off by default). Neither makes daphne hold WebSockets open until they finish.
    - `backend.startupProbe.enabled` guards a slow start.
- **Disruption budget.** A PodDisruptionBudget (`minAvailable: 1`) renders once there is more than one replica, including `backendAutoscaling.minReplicas` above 1, so node drains don't take every replica offline. The chart also adds preferred pod anti-affinity to spread replicas across nodes.
- **Frontend replicas.** Set `frontendReplicaCount` to raise the nginx tier alongside the backend.

**When to act:** When p95 HTTP response time on `/api/v1/boards/{id}/cards/` exceeds 300 ms under normal load, or when CPU is consistently above 70% during business hours.

---

### PostgreSQL

PostgreSQL holds all persistent state: boards, cards, movements, memberships, comments, attachments metadata, and notifications.

**What limits it:** write throughput (card moves, comment creates, WebSocket broadcasts trigger writes via `CardMovement`). Reads are less of a concern: query budgets are tight (≤ 32 queries for a full board load, `BoardFullQueryCountTests.BUDGET`, and a few more when cards carry parent/child links: the parent-board role batch and the sibling count). The ORM uses `select_related`/`prefetch_related` throughout.

**Connection count:** by default each HTTP request opens and closes its own PostgreSQL connection (`CONN_MAX_AGE` is unset); connections are not held between requests. Peak usage is therefore roughly the number of requests in flight at once. PostgreSQL's default `max_connections = 100` suits small deployments; large ones should add pgBouncer.

- WebSocket consumers add little: Channels runs their database work on one thread per process, so it is serialized.
- MCP requests count like any other HTTP request: each runs its database work on a thread of its own and, when it ends, closes its connection (or, with `DATABASE_POOL`, returns it to the pool).

> **Added in 1.3** (#1958).

To avoid the per-request connect and authentication cost, set `DATABASE_POOL=true` to use a [psycopg connection pool](../administration/sizing.md#database-connection-pool) in each backend process.

- Each process keeps up to `DATABASE_POOL_MAX_SIZE` (default 10) connections, so size it so that `DATABASE_POOL_MAX_SIZE` x (backend replicas + analytics replicas) stays under `max_connections`.
- A busy process can exhaust its pool: more than `DATABASE_POOL_MAX_SIZE` concurrent requests queue, then raise `PoolTimeout` after the 30-second default timeout of psycopg_pool's `ConnectionPool`.
- Init containers, CronJobs and the scheduler inherit the pool settings and each open up to `DATABASE_POOL_MIN_SIZE` connections.

Visiban does not use `CONN_MAX_AGE > 0`, which Django documents as a poor fit for ASGI.

**How to tune before scaling out:**

```sql
-- Check connection usage
SELECT count(*) FROM pg_stat_activity;

-- Increase max_connections (requires restart; so does shared_buffers,
-- while effective_cache_size takes effect on SELECT pg_reload_conf();)
-- Set in postgresql.conf. The Helm chart has no values key for server
-- settings; on its bundled StatefulSet run ALTER SYSTEM SET max_connections
-- = 200; (written to postgresql.auto.conf on the data volume), then restart
-- the pod <release>-postgresql-0. Only with
-- postgresql.primary.persistence.enabled: true (the chart default): with it
-- false, as in values-dev.yaml and values-demo.yaml, the data directory is
-- an emptyDir, so restarting the pod deletes the database and the setting
max_connections = 200
shared_buffers = 256MB   -- 25% of RAM is a common starting point
effective_cache_size = 1GB
```

**Connection pooling (pgBouncer):** put pgBouncer between the application and PostgreSQL in **session** mode. It is the first step when connection count becomes a concern, before a read replica.

!!! warning "Transaction and statement pooling are not supported"
    Visiban keeps state on its database connection, and these modes can move the next query to a different server connection:

    - **Analytics time limit:** each analytics request sets PostgreSQL's `statement_timeout` for its session. It can miss its own queries and be left behind on another client's.
    - **Session locks:** the migration lock and the archive-import slots can fail to release, so later imports are refused as busy.
    - **Server-side cursors:** analytics reads large results with Django's `.iterator()`, which can fail mid-read.

    If your pooler is in one of these modes, change it to session mode.

```yaml
# docker-compose.yml addition
pgbouncer:
  image: edoburu/pgbouncer
  environment:
    DATABASE_URL: postgresql://visiban:password@db:5432/visiban
    POOL_MODE: session
    MAX_CLIENT_CONN: 200
    DEFAULT_POOL_SIZE: 20
```

**Yes, but:** session mode saves fewer server connections than transaction mode. pgBouncer holds a server connection for as long as the client stays connected.

- **Default settings** (`DATABASE_POOL` off): each request disconnects when it ends, which frees the server connection for the next client. `DEFAULT_POOL_SIZE` caps the server connections, and further clients wait.
- **With `DATABASE_POOL=true`:** the backend keeps its connections open, so each one occupies a server connection even when idle and pgBouncer shares none. Set `DEFAULT_POOL_SIZE` to at least the [most connections your processes can open](../administration/sizing.md#database-connection-pool), or leave one of the two pools off.
- **`CONN_MAX_AGE`:** leave it unset. Persistent connections would hold server connections the same way.

**Read replica:** analytics queries (the dwell-time heatmap, summary endpoint, stalled-cards list) are read-heavy. Route them to a replica with a `DATABASES["analytics"]` entry in `settings.py` and `queryset.using("analytics")` in the analytics ViewSet. Not required until analytics measurably hurts write latency on the primary.

**When to act:**
- Add pgBouncer when connection count regularly exceeds 80% of `max_connections`. It caps that count and makes the excess wait; it does not let more requests use the database at once
- Vertical scale (more CPU/RAM) before a read replica — PostgreSQL scales well vertically
- Add a read replica when analytics queries start affecting p95 write latency (observable via `pg_stat_activity` slow query logging)

---

### Valkey

Valkey (the Redis-compatible, BSD-licensed fork) serves two roles: the Django Channels channel layer (WebSocket pub/sub) and the registration-mode cache.

**What limits it:** Valkey is single-threaded per core. Every board mutation triggers one `PUBLISH` and N `SUBSCRIBE` deliveries (one per connected WebSocket client on that board). At 50 users on one board, that is 50 deliveries per card move.

**How to tune:** rarely needed at team scale. A default single node handles tens of thousands of pub/sub messages per second. Act only when Valkey CPU exceeds 80%.

**High availability:** point Visiban at a managed, replicated Valkey or Redis service that fails over behind a single address (most cloud providers offer one). On Helm, set `valkey.enabled: false` and put that address in `externalRedis.url` and `externalRedis.cacheUrl` (see [Helm operations](../administration/helm-operations.md)); on Compose, set `REDIS_URL` and `REDIS_CACHE_URL`. No change to `settings.py` is needed.

Visiban does not configure Valkey Sentinel or Valkey Cluster. The stock Django cache backend also can't follow a Sentinel failover.

Since 1.3 the database alone decides readiness, so a Valkey outage does not take the app offline: ordinary REST requests keep working and realtime updates pause. Login, registration and the other endpoints with their own security rate limit fail closed until Valkey returns. An instance that needs high availability should therefore use a managed HA endpoint (see [If Valkey goes down](../administration/sizing.md#if-valkey-goes-down) for the full list).

**When to act:** When Valkey CPU is consistently above 60% during peak hours, or when you need automatic failover for realtime updates; then move to a managed HA endpoint as above.

---

### Attachment storage

**This is the one hard blocker for horizontal scaling.**

By default uploads live on the container's local filesystem (`MEDIA_ROOT`). With two backend replicas, each has its own disk, so files uploaded via replica A are invisible to replica B.

**Before adding a second backend replica, put `MEDIA_ROOT` on storage that every replica shares,** such as a `ReadWriteMany` volume on Kubernetes. That needs no code change.

!!! warning "Not supported"
    Object storage is not built in, tested or supported, and that includes the settings below. [ADR 0035](../adr/0035-object-storage-media-backend.md) (Proposed) records the options (#1466).

```python
# settings.py — add django-storages (Django 5 uses STORAGES, not DEFAULT_FILE_STORAGE)
STORAGES["default"]["BACKEND"] = "storages.backends.s3boto3.S3Boto3Storage"
AWS_STORAGE_BUCKET_NAME = os.environ["AWS_STORAGE_BUCKET_NAME"]
AWS_S3_ENDPOINT_URL = os.environ.get("AWS_S3_ENDPOINT_URL")  # For MinIO / R2
AWS_S3_FILE_OVERWRITE = False
AWS_DEFAULT_ACL = None  # Private by default
```

```bash
pip install django-storages boto3
```

**MinIO for self-hosters who want S3 compatibility without AWS:**

```yaml
# docker-compose.yml addition
minio:
  image: minio/minio
  command: server /data --console-address ":9001"
  environment:
    MINIO_ROOT_USER: visiban
    MINIO_ROOT_PASSWORD: ${MINIO_PASSWORD}
  volumes:
    - minio_data:/data
```

**When to act:** before adding a second backend replica. Use shared storage (a `ReadWriteMany` volume or NFS).

---

### Static assets (Nginx / CDN)

**Nginx serves the compiled React app,** not daphne: from `/usr/share/nginx/html`, in the Compose `nginx` container or the Helm frontend pods. WhiteNoise covers only Django's own static files (such as the Django admin's), which nginx proxies to the backend under `/static/`.

**For multi-region or high-traffic deployments,** put a CDN in front of the site and let it cache the frontend build:

- Cache the content-hashed files under `/assets/`. Nginx sends them as `immutable`.
- Don't cache `index.html` beyond revalidation, and pass the `Cache-Control` headers through unchanged. See [Frontend caching](../administration/upgrade.md#frontend-caching-and-a-blank-page-after-a-deploy).

**When to act:** when users in several regions need faster initial page loads, or static traffic is a measurable share of the server's load. Not required for single-region deployments.

---

### Nginx (reverse proxy / load balancer)

Nginx is the entry point in both the Docker Compose and Kubernetes stacks. On one server it terminates TLS and proxies to daphne; for horizontal scaling it also load-balances across replicas. It also chooses the process by path: the board analytics routes go to the analytics process, everything else to the main one.

**WebSocket handling (critical):** Nginx must forward `Upgrade` and `Connection` headers for WebSockets to work:

```nginx
location /ws/ {
    proxy_pass http://backend;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 86400;  # Keep WebSocket connections alive
}
```

**Multi-replica upstream:**

```nginx
upstream backend {
    least_conn;  # Route to the replica with fewest active connections
    server backend-1:8000;
    server backend-2:8000;
    server backend-3:8000;
}
```

Prefer `least_conn` over round-robin: WebSocket connections are long-lived, so round-robin would accumulate them on the first server reached.

---

## What does not scale linearly

- **Board-scoped WebSocket groups** — every user on the same board shares one Valkey channel group. 100 users on one board means 100 deliveries per card move. This is by design; it does not degrade other boards.
- **The `/api/v1/boards/{id}/full/` endpoint** — returns the full board state in one request. A board at the 5,000-card import limit (500 before 1.3), or one grown past it through the API, makes this a large payload. If teams consistently hit this size, consider paginating card loads rather than scaling infrastructure — it's a product decision.
- **`CardMovement` table growth** — every card move and card creation writes a row. On active boards over months, this table grows.
    - Archiving old boards reclaims logical space; a periodic vacuum handles physical space.
    - This is not a problem at team scale but worth noting for multi-year deployments.
