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
| `nginx` | Requests, proxy errors such as `502` |
| `db`, `valkey` | Database and cache problems |
| `certbot` | Certificate renewal |
| `scheduler`, `webhook-dispatcher`, `backup` | Optional jobs, when you enabled them |

A local development install has `db`, `valkey`, `backend` and `frontend`, and uses `docker compose logs` without `-f docker-compose.prod.yml`.

### Kubernetes

These commands assume the release and namespace are both `visiban`.

```bash
kubectl get pods -n visiban
kubectl logs -n visiban deploy/visiban-backend -c backend --tail=100
kubectl logs -n visiban deploy/visiban-backend -c analytics --tail=100
kubectl logs -n visiban deploy/visiban-backend -c migrate
kubectl logs -n visiban deploy/visiban-frontend --tail=100
kubectl logs -n visiban -l app.kubernetes.io/component=postgresql --tail=100
kubectl logs -n visiban -l app.kubernetes.io/component=valkey --tail=100
```

With more than one backend replica, `deploy/...` shows one pod only. Use `-l app.kubernetes.io/component=backend --all-containers --prefix` to read them all.

The `analytics` container serves the Analytics and Summary views. The webhook dispatcher, when enabled, is `deploy/visiban-webhook-dispatcher`, and each scheduled job runs as its own CronJob pod.

### JSON logs

<span class="vb-version" title="Added in 1.3">1.3+</span>

Set `LOG_FORMAT=json` to write each application log record as one JSON object per line, so a log shipper needs no parsing rules for Visiban. The default is `text`.

```json
{"timestamp": "2026-12-26T15:04:05.123Z", "level": "WARNING", "logger": "django.request", "message": "Not Found", "process": 7, "status_code": 404, "method": "GET", "route": "unresolved"}
```

| Key | Present |
|---|---|
| `timestamp`, `level`, `logger`, `message`, `process` | Always. `timestamp` is UTC |
| `status_code`, `method`, `route` | On records about a request. `route` is the URL pattern, such as `api/v1/boards/<board_pk>/cards/`, or `unresolved` |
| `exc_type`, `traceback` | When an exception was logged |

- **Compose:** add `LOG_FORMAT=json` to `.env`, then run `docker compose -f docker-compose.prod.yml up -d`.
- **On a request record,** `message` is the status text (`Not Found`), not the text you see in the `text` format. Match on `status_code` and `route` instead.
- **Accept lines that are not JSON.** These are not converted: the server's access log, output that management commands print, anything written before logging is configured at startup, and nginx, PostgreSQL and Valkey output.
- **Tracebacks are not scrubbed.** They contain the exception's own text, so give log storage the same access rules as the database.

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
