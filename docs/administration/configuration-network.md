# Proxies, real-time updates and server processes

How requests reach Visiban: the analytics process, client IPs behind proxies, WebSockets with Valkey, and health checks.

Start with [Configure your instance](configuration.md) for the required production settings.

## Analytics process

<span class="vb-version" title="Added in 1.3">1.3+</span>

Runbook: [Run the analytics process](analytics-process.md).

The bundled proxies send the board analytics routes to a second `daphne` process, so a CPU-heavy Analytics request cannot slow the interactive requests (opening cards, moving them, notifications) that the main process serves. Both processes run the same image and settings and serve the whole API: routing changes only which process answers, never the answer.

| Variable | Default | Description |
|---|---|---|
| `ANALYTICS_PROCESS_ENABLED` | `true` | Compose only |

**Yes, but:**

- **`ANALYTICS_PROCESS_ENABLED`:**
    - `false` makes nginx send analytics to `backend` and leaves the `backend-analytics` container idle.
    - The Helm equivalent is `backend.analyticsProcess.enabled`.

**Routed:** `summary/`, `analytics/` and the `metrics/` actions `cycle-time`, `swimlanes`, `throughput`, `cumulative-flow`, `wip-age`, `dwell`, `blocked`, `attention`, `overview` and `forecast`, under `/api/v1/boards/<id>/`. `metrics/parents/`, `movements/`, the exports, the WebSocket and the MCP server (including its analytics tools) stay on the main process.

**Turning it off on a running Helm release** is briefly visible. Applying `backend.analyticsProcess.enabled: false` removes Service port 8001 and its NetworkPolicy rule at once, and the frontend pods still running keep trying port 8001 first until the checksum-triggered frontend rollout replaces them.

The chart's nginx keeps the main process as a backup for the analytics route:

- Where the cluster refuses connections to the removed port, those requests fall back to it.
- Where it drops them instead, they are not re-sent: each waits out nginx's 60-second connect timeout and gets a `504` until the frontend rollout finishes.

**When the Helm chart's nginx falls back to the main process:** only when an analytics request's own connection to port 8001 is refused or reset, within 2 seconds of nginx starting to send it. That is what happens while no backend pod offers the analytics port: during a 1.2 to 1.3 rolling upgrade, until the first new backend pod is Ready.

Nothing else falls back, on purpose, because the request most likely to fail another way is a heavy one, and re-sending it would put it on the process the separation protects:

- A connect or read timeout is answered `504` and is not re-sent (`proxy_next_upstream error`).
- A request the analytics process drops after more than 2 seconds, for example because the process was killed mid-request, is answered `502` and is not re-sent (`proxy_next_upstream_timeout 2s`). One it drops sooner is re-sent to the main process: nginx cannot tell that from a refused connection.
- A failed request does not move the following ones: each analytics request tries port 8001 first (`max_fails=0`).

**A restart of the `analytics` container is not covered by that fallback.** Kubernetes counts a pod Ready only while all its containers run, and one Service fronts both ports, so the pod leaves the Service until the container runs again: usually a second or two, longer when it keeps crashing and Kubernetes backs off.

- With `backendReplicaCount: 1` the whole API answers `502` for that time; with two or more replicas the other pods serve it.
- The container has no readiness probe, so an analytics process that is only slow never takes the pod out of the Service.
- Compose has no fallback: while `backend-analytics` is down, analytics requests fail and the rest of the API is unaffected.

**Stable:** `ANALYTICS_PROCESS_ENABLED`, `backend.analyticsProcess.enabled` and `backend.analyticsProcess.resources` are a supported 1.3 surface; they will not be renamed or removed without a deprecation period.

**Behind your own reverse proxy or ingress:** a proxy that sends all of `/api/` to the main process keeps working, without the separation. To get it, route the paths above to the analytics process with the same headers and timeouts as `/api/`. For nginx, before your `/api/` location (a regex location wins over a prefix location either way):

```nginx
location ~ ^/api/v1/boards/[0-9]+/(summary|analytics|metrics/(cycle-time|swimlanes|throughput|cumulative-flow|wip-age|dwell|blocked|attention|overview|forecast))/$ {
    proxy_pass         http://backend-analytics:8000;   # Helm: http://<fullname>-backend:8001 (visiban-backend for release visiban, my-release-visiban-backend for my-release)
    proxy_set_header   Host              $host;
    proxy_set_header   X-Real-IP         $remote_addr;
    proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header   X-Forwarded-Proto $scheme;
    proxy_read_timeout 90s;
}
```

**Measured:** on a test runner (16 cores), on a board with about a year of history, the p95 of a small interactive request (the notifications count) while Analytics Overviews opened was:

| Overviews open at once | 1 | 2 | 4 | 8 |
|---|---|---|---|---|
| One process | 280-297 ms | 229-251 ms | 201-280 ms | 198-299 ms |
| Two processes (the default) | 26-27 ms | 27-28 ms | 28-33 ms | 28 ms |

- **Overviews:** about as fast with two processes: an Overview p95 of 5.8-5.9 s against 5.5-5.9 s with one, at 8 opens.
- **Memory:** two processes peaked at about 120 MB (main) plus 163-166 MB (analytics), against 165-168 MB for one, across all four counts.
- **Not yet measured:** one CPU, a container CPU quota, small memory limits, and a board with three years of history. The method and the per-run figures are in the [load test notes](../development/nightly-load-test-exit-run.md#exit-run-two-server-processes).

Keep the same `NUM_PROXIES` depth for both routes: both processes read the same setting. Sizing for the second process is in [Backend memory and CPU sizing](sizing.md#the-analytics-process), and the per-process analytics limits in [Analytics limits](limits-analytics.md#sizing-analytics-for-your-pod).

## Reverse proxies and the client IP

<span class="vb-version" title="Added in 1.2">1.2+</span>

Per-IP rate limits (the login throttle, the anonymous request ceiling, allauth's failed-login lockout, the [MCP pre-auth failure limit](../api/mcp.md#failed-authentication-limit-per-ip), `MCP_THROTTLE_PREAUTH_RATE`) and the `/admin/` IP allowlist need the visitor's real address. Behind proxies, Visiban reads it from `X-Forwarded-For`, trusting the entry the configured number of proxies appended. Everything to its left is client-supplied.

| Variable | Default | Description |
|---|---|---|
| `NUM_PROXIES` | `1` | Number of reverse proxies in front of the backend that append to `X-Forwarded-For` |

Limits and exceptions:

- The default `1` counts this chart's own frontend nginx: correct for Docker Compose and for Helm with the ingress disabled and nothing else in front of the frontend Service.
- Helm renders `2` when `ingress.enabled` is true, `frontend.service.type` is `ClusterIP` and `backend.settings.numProxies` is unset; an explicit value always wins.
- It takes a non-negative integer; anything else refuses to start. Helm: `backend.settings.numProxies`.

**Watch out:** set it to the real depth of your proxy chain.

- **Too low**: every client appears to come from the nearest proxy. One client exhausts the login and anonymous throttles for everyone.
- **Too high**: a client can choose its own address by sending its own `X-Forwarded-For`, and so escape per-IP limits.

**Behind an ingress controller, `1` is too low.** The Helm chart therefore renders `2` by default when its Ingress is enabled and the frontend Service is `ClusterIP`. If the frontend Service is exposed directly, only one hop applies. Set `backend.settings.numProxies` to override. An additional proxy in front of the ingress, such as a CDN, needs an explicit value.

**How to count:**

- This chart's frontend nginx always appends one hop (`proxy_add_x_forwarded_for`). An ingress controller in front of it appends its own, so the real chain is two hops deep, not one.
- Count every proxy between the internet and the frontend Service, including the frontend nginx itself.
- The value must equal the number of trusted proxy hops that append to `X-Forwarded-For`.
- Each proxy (including the ingress controller) must be configured to preserve and append the upstream header; check your controller's forwarded-header settings in its documentation.

The hosted demo behind a Cloudflare Tunnel uses `2` (Cloudflare appends the visitor, then the frontend nginx appends the tunnel pod). See [Public demo mode](demo-mode.md).

---

## Real-time updates and Valkey

Live board updates need an ASGI server and a Valkey instance (or another Redis-compatible store). Docker Compose and the Helm chart provide both: the backend runs under daphne.

| Environment variable | Used for | Default |
|---|---|---|
| `REDIS_URL` | The WebSocket channel layer | `redis://localhost:6379/0` |
| `REDIS_CACHE_URL` | The Django cache (rate limiting, health checks) | `redis://localhost:6379/1` |

The two are independent. By default they share one host on different databases (`/0` and `/1`), and you can point them at separate instances.

!!! tip
    With one external instance for both, keep different database numbers so cache expiry can't evict channel-layer data. The names and the `redis://` scheme apply to Valkey too.

**Docker Compose:** Valkey is included in the default `docker-compose.yml`, so there is nothing to set up.

**Helm:** use the [bundled Valkey](helm-operations.md#bundled-valkey), the chart's own StatefulSet on `valkey/valkey:8-alpine`:

```yaml
valkey:
  enabled: true
```

Or point at an external instance:

```yaml
valkey:
  enabled: false
externalRedis:
  url: "redis://my-valkey-host:6379/0"
```

**The session cookie must reach `/ws/`** (since 1.3): the handshake authenticates with the same cookie as the REST API.

- Serve `/ws/` from the same host as `/api/`.
- Use `wss://` when the site uses TLS, because the cookie is `Secure`.
- Keep a cookie path that covers `/ws/`.
- Make every reverse proxy, CDN, and load balancer forward the `Cookie` header on the upgrade request.

**Watch out:** if the cookie doesn't arrive, every handshake gets `4001`, which signs web users out as soon as they open a board or group page. See [When production misbehaves](compose-operations.md#when-production-misbehaves).

## Health check endpoints

The backend exposes two health check endpoints for use by load balancers, monitoring systems, and Kubernetes probes:

| Endpoint | Method | Purpose | Checks | Success |
|---|---|---|---|---|
| `/api/health/liveness/` | GET | Is the process alive? | ASGI server responds | `200 {"status": "ok"}` |
| `/api/health/readiness/` | GET | Can the process serve traffic? | Database reachable; a Valkey outage reports `degraded` with HTTP 200 | `200 {"status": "ok"}` |

Both endpoints are unauthenticated and do not require a valid `Host` header.

**Docker Compose** uses the liveness endpoint in the backend healthcheck. **Helm** uses both: liveness probe hits `/api/health/liveness/`, readiness probe hits `/api/health/readiness/`.

**Tip:** for external load balancers (AWS ALB, HAProxy, etc.), point the health check at `/api/health/readiness/` on the backend port (8000), so traffic reaches only instances with a working database connection. A Valkey outage does not fail this check: it answers `200 {"status": "degraded"}` (see [If Valkey goes down](sizing.md#if-valkey-goes-down)). A load balancer that must also avoid a Valkey outage has to match `"status":"ok"` in the body.

---
