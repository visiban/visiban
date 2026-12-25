# Troubleshoot by symptom

Find what you see below, try the first check, then follow the link.

**Why it matters:** the fix depends on which service is failing, and the symptom usually tells you where to look.

Start with the service list and the backend log. On Kubernetes, use the [matching commands](monitoring.md#kubernetes).

```bash
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs --tail=100 backend
```

## The site will not load

| Symptom | First check | Details |
|---|---|---|
| Browser cannot connect | Is `nginx` running? Are ports 80 and 443 open? | [Production problems](compose-operations.md#when-production-misbehaves) |
| `502 Bad Gateway` | Is `backend` healthy yet? Read its log | [Production problems](compose-operations.md#when-production-misbehaves) |
| `service "backend-init" didn't complete successfully: exit 1` on first boot, or on the first start after upgrading to 1.2 | On an image that is 1.2.0 or older, look for `PermissionError` in the `backend-init` log | [Production problems](compose-operations.md#first-boot-permission-error) |
| `400 Bad Request` | Is your domain in `ALLOWED_HOSTS`? | [Installation](../getting-started/installation.md#pre-flight-security-checklist) |
| Certificate warning or certbot error | DNS record, port 80, `TLS_MODE` | [TLS modes](../getting-started/installation.md#tls-modes), [Production problems](compose-operations.md#when-production-misbehaves) |
| A service exits at startup | Read its log for a missing setting | [Configuration](configuration.md) |
| Local development stack: database error after moving to a newer PostgreSQL | Data volume and image versions differ | [Stack will not start](compose-operations.md#when-the-local-stack-wont-start) |

**On production:** [take a backup](backup-and-restore.md) first, and never run `docker compose down -v`. It deletes your data.

## People cannot sign in

| Symptom | First check | Details |
|---|---|---|
| No first admin password | It is written once, on first boot | [Reset it](../getting-started/first-boot.md#no-password-file-reset-the-password) |
| Account locked after failed attempts | Wait 5 minutes or clear the lockout | [Clear lockout](admin-panel.md#clear-lockout) |
| No password reset email | Is email configured? | [Email](email.md) |
| Cannot create an account | Registration mode | [Registration mode](admin-panel.md#registration-mode) |
| Signed out on opening a board | The session cookie is not reaching `/ws/` | [Production problems](compose-operations.md#when-production-misbehaves) |
| Provider button missing or failing | Provider settings and callback URL | [OAuth setup](../getting-started/oauth.md) |

## The app misbehaves

| Symptom | First check | Details |
|---|---|---|
| **Live** dot stays yellow | Backend, Valkey, then the proxy's WebSocket headers | [Production problems](compose-operations.md#when-production-misbehaves) |
| Others' changes do not appear | Readiness says `degraded` | [Monitoring](monitoring.md#what-to-probe) |
| Nobody can save changes | Is maintenance mode on? | [Maintenance mode](maintenance-mode.md) |
| Attachment upload refused | Is **File uploads** off? Is the file over the limit? | [Features](admin-panel.md#features), [limits](limits-attachments.md#attachment-limits) |
| Notification email not arriving | SMTP settings | [Email](email.md) |
| Stale or due-date notices never arrive | Is the scheduler on? | [Scheduled jobs](scheduled-jobs.md) |

## Problems for one person

A missing button is usually a role: compare it with the [permission table](../features/rbac/roles.md#permission-table). A card or board that seems gone may be hidden by a [filter](../features/filtering.md) or [archived](../features/card-archiving.md).

## Still stuck

Collect the version, how you run Visiban (Compose or Helm), the steps and the log lines, remove any secrets, and [open an issue](https://gitlab.com/visiban/visiban/-/issues).
