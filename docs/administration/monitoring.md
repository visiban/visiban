# Monitor an instance and find its logs

Probe the two health endpoints, watch for a few log lines, and check that backups and scheduled jobs still run.

**Why it matters:** Visiban does not alert you itself, so your own monitoring is how you hear about a problem before your users do.

## What to probe

| Check | Healthy | Act when |
|---|---|---|
| `GET /api/health/liveness/` | `200` | No answer: restart the backend |
| `GET /api/health/readiness/` | `200` with `"status": "ok"` | `503`: the database is unreachable |
| Readiness body | `"ok"` | `"degraded"`: Valkey is down, and live updates have stopped |
| TLS certificate expiry | Renews by itself with Let's Encrypt | It gets close to expiring |
| Disk space on the host | Room for the database, attachments and backups | It is filling up |

Both endpoints need no sign-in: [Health checks](../api/health.md). A `200` alone does not prove Valkey is up, so match the body or alert on the log lines below.

## Where the logs are

Every service writes to standard output and error. Visiban keeps no log files of its own, so set up rotation or shipping in your container platform.

### Docker Compose

```bash
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs --tail=100 backend
docker compose -f docker-compose.prod.yml logs -f backend nginx
```

| Service | Look here for |
|---|---|
| `backend-init` | Migration and static file errors at startup |
| `backend` | Application errors and warnings |
| `backend-analytics` | Errors on the Analytics and Summary views |
| `nginx` | [Requests](#request-log-format), with proxy errors such as `502` |
| `db`, `valkey` | Database and cache problems |
| `certbot` | Certificate renewal |
| `scheduler`, `webhook-dispatcher`, `backup` | Optional jobs, when you enabled them |

A local development install has `db`, `valkey`, `backend` and `frontend`, and uses `docker compose logs` without `-f docker-compose.prod.yml`.

### Kubernetes

These commands assume the release and namespace are both `visiban`.

```bash
kubectl get pods -n visiban
kubectl logs -n visiban deploy/visiban-backend -c backend --tail=100
kubectl logs -n visiban deploy/visiban-analytics -c analytics --tail=100
kubectl logs -n visiban deploy/visiban-backend -c migrate
kubectl logs -n visiban deploy/visiban-analytics -c migrate
kubectl logs -n visiban deploy/visiban-frontend --tail=100
kubectl logs -n visiban -l app.kubernetes.io/component=postgresql --tail=100
kubectl logs -n visiban -l app.kubernetes.io/component=valkey --tail=100
```

With more than one replica, `deploy/...` shows one pod only. Use `-l 'app.kubernetes.io/component in (backend,analytics)' --all-containers --prefix` to read every backend and analytics pod.

`deploy/visiban-analytics` serves the Analytics and Summary views. Both `migrate` containers run the same command, so the migration output may be in either log. The webhook dispatcher, when enabled, is `deploy/visiban-webhook-dispatcher`, and each scheduled job runs as its own CronJob pod.

### JSON logs

<span class="vb-version" title="Added in 1.3">1.3+</span>

Set `LOG_FORMAT=json` to write each application log record as one JSON object per line, so a log shipper needs no parsing rules for Visiban. The default is `text`.

```json
{"timestamp": "2026-12-26T15:04:05.123Z", "level": "WARNING", "logger": "django.request", "message": "Not Found", "process": 7, "status_code": 404, "method": "GET", "route": "unresolved"}
```

| Key | Present |
|---|---|
| `timestamp`, `level`, `logger`, `message`, `process` | Always. `timestamp` is UTC |
| `status_code`, `method`, `route` | On records about a request. `route` is the URL pattern, such as `api/v1/boards/(?P<board_pk>\d+)/cards/$`, or `unresolved` when the request matched nothing or was answered before routing (such as a CORS preflight) |
| `exc_type`, `traceback` | When an exception was logged |

- **Compose:** add `LOG_FORMAT=json` to `.env`, then run `docker compose -f docker-compose.prod.yml up -d`.
- **Helm:** set `backend.settings.logFormat: json`. It covers the server containers and the scheduled jobs.
- **On a request record,** `message` is the status text (`Not Found`), not the text you see in the `text` format. Match on `status_code` and `route` instead.
- **Accept lines that are not JSON.** These are not converted: the server's access log, output that management commands print, anything written before logging is configured at startup, and nginx, PostgreSQL and Valkey output.
- **Tracebacks keep the exception's own text,** so give log storage the same access rules as the database. Paths and URLs in a traceback are written as [route shapes](#request-log-format).

## Request log format

nginx and the backend each write one line per request, with the method, a route-shaped path, the status and the size. A route-shaped path keeps the fixed words and numeric ids of a URL, writes `*` for any other part, and leaves out the query string.

| Process | Line |
|---|---|
| Backend, HTTP | `203.0.113.7:51234 - - [26/Dec/2026:14:05:09] "GET /api/v1/boards/12/cards/" 200 5120` |
| Backend, WebSocket | `203.0.113.7:51234 - - [26/Dec/2026:14:05:10] "WSCONNECT /ws/boards/12/" - -` |
| nginx | `203.0.113.7 - - [26/Dec/2026:14:05:09 +0000] "GET /api/v1/boards/12/* HTTP/1.1" 200 5120 "-" "Mozilla/5.0" "-" 0.042 "10.0.0.5:8000" "200"` |

- **nginx** keeps only the start of the path. Look up the full route in the backend line for the same time.
- **After the user agent,** nginx writes the `X-Forwarded-For` header, the request time in seconds, the backend's address and the backend's status.
- **A failed proxy request** is a `502` or `504` line whose last fields name the backend that was tried. A request nginx refuses itself, such as `/admin` from an address that is not allowed (deeper pages are written as `/admin/*`), is a `403` line with `"-"` as the backend's status. nginx writes no separate error line for one request. Startup and worker errors still go to standard error.
- **Backend warnings** such as `Not Found: /api/v1/boards/12/` use the same paths.

**Watch out:** since 1.3, a log parser that reads the full URL or the referrer needs a change. The fields up to the user agent keep the order of nginx's `combined` format, and the referrer field is always `-`.

A proxy, ingress or load balancer you run in front of Visiban writes its own log in its own format. So does another ASGI server: if you replace `daphne` with uvicorn, start it with `--no-access-log`.

**Access and retention:** request logs hold client addresses, which are personal data in many places. Limit who can read them and how long you keep them.

## Operational metrics

<span class="vb-version" title="Added in 1.3">1.3+</span>

Visiban can serve request, WebSocket and live-update counts to Prometheus. It is off by default. The metrics describe the instance only: they never name a board, user or card. (For flow and cycle-time charts, see [Analytics](../features/analytics.md).)

### Turn metrics on with Docker Compose

1. Generate a token: `python3 -c "import secrets; print(secrets.token_urlsafe(32))"`.
2. In `.env`, set `METRICS_ENABLED=true` and `METRICS_TOKEN=<the token>`.
3. Run `docker compose -f docker-compose.prod.yml up -d`.
4. Attach a Prometheus you trust to the Compose project's network, and scrape both server processes. Anything on that network can also reach the application, PostgreSQL and Valkey directly, without nginx in front:

```yaml
scrape_configs:
  - job_name: visiban
    authorization:
      credentials_file: /etc/prometheus/visiban-token
    static_configs:
      - targets: ["backend:9464", "backend-analytics:9464"]
```

- **A separate port:** the metrics are at `/metrics` on port 9464 (`METRICS_PORT`), not on the application's port. nginx does not forward to it and Compose does not publish it. Keep it that way.
- **The token is required.** With metrics on, a missing token, one shorter than 32 characters, or one with spaces stops startup. A port that is already in use does too.
- **Not encrypted:** the listener speaks plain HTTP, so keep the scrape on a private network.
- **Scrape every process.** Each one keeps its own counts from its own start, so add them up in the query. Turned the [analytics process](analytics-process.md) off? Leave that target out.

### Turn metrics on with Helm

Put this in your values file, with the token in the file that holds your secrets:

```yaml
metrics:
  enabled: true
  token: <the token>
  podMonitor:
    enabled: true          # needs the Prometheus Operator
    labels:
      release: prometheus  # whatever your Prometheus selects by
  networkPolicy:
    from:                  # needed when networkPolicy.enabled is true
      - namespaceSelector:
          matchLabels:
            kubernetes.io/metadata.name: monitoring
```

- **Ports:** the `backend` and `analytics` pods each serve port 9464. No Service or Ingress carries them.
- **Your own Secret:** set `metrics.existingSecret`, and `metrics.existingSecretKey` if the key is not `metrics-token`. You need this when `secret.existingSecret` is set, and it may be the same Secret. Without a usable token source the chart refuses to render.
- **Why a `PodMonitor` and not a `ServiceMonitor`:** each process keeps its own counts, so Prometheus has to scrape every container of every replica. A `ServiceMonitor` would also need the metrics ports on a Service.
- **The operator's labels:** it adds `pod` and `container`, which tell the replicas and the two processes apart, and sets `job` to `<namespace>/<PodMonitor name>`. The `PodMonitor` takes the chart's full name, so release `kanban` in namespace `visiban` gives `visiban/kanban-visiban`. Use your value in the first alert below.
- **Without the operator:** leave `podMonitor` off and point your own pod discovery at the container port named `metrics` on both.
- **Network policies:** with `networkPolicy.enabled` and an empty `metrics.networkPolicy.from`, nobody can scrape. Never open port 8000 to Prometheus instead: that lets it reach the whole application without passing nginx.

### What is measured

| Metric | Type | Labels |
|---|---|---|
| `visiban_http_requests_total` | counter | `method`, `route`, `code` |
| `visiban_http_request_duration_seconds` | histogram | `method`, `route` |
| `visiban_websocket_connections` | gauge | none |
| `visiban_websocket_handshakes_total` | counter | `result`: `accepted`, `refused` |
| `visiban_websocket_errors_total` | counter | none |
| `visiban_channel_layer_send_failures_total` | counter | `kind`: `board`, `group`, `recheck` |
| `process_*` | mixed | none. Memory, CPU, open files and start time of the process |

- **`route`** is the URL pattern, such as `api/v1/boards/(?P<board_pk>\d+)/cards/$`, never the address that was requested. Router patterns are regular expressions, so escape their backslashes in PromQL: `route="api/v1/boards/(?P<board_pk>\\d+)/cards/$"`. A request is `unresolved` when it matched nothing or was answered before routing (such as a CORS preflight), and every MCP request is `/mcp`.
- **`method`** is `OTHER` for anything that is not a standard method.
- **`code`** is `500` when the application failed before it answered and `499` when the client left first.
- **Size is bounded.** Series come only from Visiban's own URL patterns and the standard methods. A scrape is usually around 1 MB. If someone tries every method on every URL, it grows to about 7 MB per process, plus a little for each extra status code.
- **Duration** stops when the response starts, so a long download does not count as slow.
- **`accepted` includes refusals that need a reason code.** A signed-out user or a non-member is accepted and closed at once, so the browser can read why. `refused` is every handshake that ended without an accept.
- **Send failures** are messages Valkey did not accept, as in an outage. A message dropped because one connection's queue was full is not counted.
- **Not covered:** scheduled jobs, the webhook dispatcher and one-off commands. Watch their [logs](#log-lines-worth-an-alert) and [job results](#jobs-that-fail-quietly).

Metric names, labels and the `METRICS_*` settings follow the same 1.x compatibility rules as the API: new ones may be added, existing ones are not renamed or removed.

### Suggested alerts

Starting points. Adjust the numbers to your own traffic.

| Alert when | Expression |
|---|---|
| A process stopped answering | `up{job="visiban"} == 0` for 2 minutes. With the Prometheus Operator, match its `job` value, such as `up{job="visiban/kanban-visiban"} == 0` |
| More than 5% of requests fail | `sum(rate(visiban_http_requests_total{code=~"5.."}[5m])) / sum(rate(visiban_http_requests_total[5m])) > 0.05` for 10 minutes |
| The slowest 5% of requests take over 2.5 s | `histogram_quantile(0.95, sum by (le) (rate(visiban_http_request_duration_seconds_bucket[5m]))) > 2.5` for 10 minutes |
| Live updates are being lost | `sum(increase(visiban_channel_layer_send_failures_total[5m])) > 0` |
| Live connections fail | `sum(rate(visiban_websocket_errors_total[5m])) > 0` for 10 minutes |
| Live connections dropped to none | `sum(visiban_websocket_connections) == 0` for 15 minutes in working hours |
| Memory keeps growing | `process_resident_memory_bytes` close to the container's limit |

## Log lines worth an alert

| Line contains | It means |
|---|---|
| `Readiness check failed: database` | The database is unreachable |
| `Readiness degraded: cache` | A readiness probe could not reach Valkey |
| `Cache unreachable` | A feature is running without Valkey |
| `board broadcast dropped` or `group broadcast dropped` | A change was saved but not pushed to open screens |

## Jobs that fail quietly

- **Backups:** the Compose `backup` service turns unhealthy when the last run failed. On Kubernetes, check the CronJob's jobs. See [Back up and restore](backup-and-restore.md).
- **Scheduled jobs:** they run only if you turned them on. See [Scheduled jobs](scheduled-jobs.md).

## Go further

[Troubleshoot by symptom](troubleshooting.md) and [sizing](sizing.md).
