# Proxies, real-time updates and server processes

How requests reach Visiban: the analytics process, client IPs behind proxies, WebSockets with Valkey, and health checks.

Start with [Configure your instance](configuration.md) for the required production settings.

## Analytics process

<span class="vb-version" title="Added in 1.3">1.3+</span>

Runbook: [Run the analytics process](analytics-process.md).

The bundled proxies send the board analytics routes to a second `daphne` process, so a CPU-heavy Analytics request cannot slow the interactive requests (opening cards, moving them, notifications) that the main process serves. Both processes run the same image and settings: routing changes only which process answers, never the answer.

| Variable | Default | Description |
|---|---|---|
| `ANALYTICS_PROCESS_ENABLED` | `true` | Compose only |

**Yes, but:**

- **`ANALYTICS_PROCESS_ENABLED`:**
    - `false` makes nginx send analytics to `backend` and leaves the `backend-analytics` container idle.
    - The Helm equivalent is `backend.analyticsProcess.enabled`.

**Routed:** `summary/`, `analytics/`, `dimension-matrix/` (the Matrix view) and the `metrics/` actions `cycle-time`, `swimlanes`, `throughput`, `cumulative-flow`, `wip-age`, `dwell`, `blocked`, `attention`, `overview` and `forecast`, under `/api/v1/boards/<id>/`. `metrics/parents/`, `movements/`, the exports, the WebSocket and the MCP server (including its analytics tools) stay on the main process.

**On Helm** the analytics process is its own Deployment and Service, `<fullname>-analytics`. Restarting it does not affect boards and cards.

- **While no analytics pod is Ready** (a restart with one replica, or the first start after an upgrade), Analytics, Summary and the Matrix view may show an error until the new analytics pod is ready: the Analytics and Matrix views offer **Try again** and the Summary tab offers **Retry**. The rest of the API is unaffected.
- **No fallback:** nginx does not send analytics requests to the main process, which keeps its capacity for boards and cards. Compose behaves the same way while `backend-analytics` is down.
- **Connect timeout:** nginx gives up on a connection that gets no reply after 2 seconds (`504`); a refused connection is answered at once (`502`). Measured on nginx 1.30: `504` in 2.0 s when the connection is dropped, `502` in 1 ms when it is refused.

**Turning it off on a running Helm release** is briefly visible. Applying `backend.analyticsProcess.enabled: false` removes the analytics Deployment, Service and NetworkPolicy at once, and the frontend pods still running keep trying the removed Service until the checksum-triggered frontend rollout replaces them. Until then those requests get a `502`, or a `504` after 2 seconds where the cluster drops the connection.

**Stable:** `ANALYTICS_PROCESS_ENABLED`, `backend.analyticsProcess.enabled`, `backend.analyticsProcess.resources`, `backend.analyticsProcess.replicaCount` and the address `<fullname>-analytics:8001` are a supported 1.3 surface; they will not be renamed or removed without a deprecation period. Port `8001` supports only the routes listed above, not the whole API: the analytics pod mounts no media storage.

**Behind your own reverse proxy or ingress:** a proxy that sends all of `/api/` to the main process keeps working, without the separation. To get it, route the paths above to the analytics process with the same headers and timeouts as `/api/`. For nginx, before your `/api/` location (a regex location wins over a prefix location either way):

```nginx
location ~ ^/api/v1/boards/[0-9]+/(summary|analytics|dimension-matrix|metrics/(cycle-time|swimlanes|throughput|cumulative-flow|wip-age|dwell|blocked|attention|overview|forecast))/$ {
    proxy_pass         http://backend-analytics:8000;   # Helm: http://<fullname>-analytics:8001 (visiban-analytics for release visiban, my-release-visiban-analytics for my-release)
    proxy_set_header   Host              $host;
    proxy_set_header   X-Real-IP         $remote_addr;
    proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header   X-Forwarded-Proto $scheme;
    proxy_set_header   Daphne-Root-Path  "";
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
| `TRUSTED_PROXY_RANGES` <span class="vb-version" title="Added in 1.3">1.3+</span> | unset | Comma-separated IPs and CIDR ranges of the proxies that connect to the backend. When set, `X-Forwarded-For` is read only on a connection from one of them |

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

### Accept the header only from your proxies

<span class="vb-version" title="Added in 1.3">1.3+</span>

By default the backend reads `X-Forwarded-For` on every connection, whoever opened it. Where other machines or pods can reach the backend's port directly, set `TRUSTED_PROXY_RANGES` to the addresses your proxy connects from. On any other connection the header is ignored, and the connection's own address is used for the `/admin/` allowlist, the rate limits and the logs.

```bash
TRUSTED_PROXY_RANGES=172.18.0.0/16
```

- **What to list:** the address of the proxy that opens the connection to the backend, which is the bundled nginx, not your ingress controller, load balancer or visitors. `NUM_PROXIES` still decides which entry of the header is used.
- **Docker Compose:** the production file doesn't publish the backend's port, so you rarely need this. Use the subnet of the Compose network: `docker network inspect visiban_default`.
- **Helm:** set `backend.settings.trustedProxyRanges` to the range your frontend pods get addresses from. That is often the range of every pod in the cluster; a [network policy](helm-operations.md) is what keeps other pods away from the backend.
- **Too narrow a range** makes every visitor appear to come from the proxy's address, so they share one rate limit and the `/admin/` allowlist stops matching. Check the client addresses after you change it.
- **Errors:** an entry that isn't an address or a range (host bits set, as in `10.0.0.5/24`, included) stops startup. A connection whose own address can't be read isn't trusted.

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

**Your own proxy must pass the port on `/ws/`:** if browsers use a port other than 80 or 443, send the `Host` header with it (`proxy_set_header Host $http_host;` in nginx), because the page's address is compared with it, port included. The bundled nginx does this. If your proxy can't, add the page's address to `CSRF_TRUSTED_ORIGINS`.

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
