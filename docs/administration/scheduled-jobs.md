# Schedule the maintenance commands Visiban needs

Enable the shipped scheduler (Compose `scheduler` profile or Helm `scheduledJobs.enabled=true`) so the notification scans run. On Compose the board-event prune also runs by default; the notification prune stays off until you enable it. On Helm both prune jobs stay off until you enable each one.

Visiban has no task queue, and nothing runs these commands on a web request. Without a schedule, opted-in users never get due-date or stale-card notifications. The due-soon window and its once-per-card rule follow [`INSTANCE_TIMEZONE`](configuration-features.md#instance-time-zone) (UTC by default).

!!! note "Added in 1.2"
    Visiban ships an opt-in scheduler for Docker Compose and native CronJobs
    for Kubernetes.

Visiban has nine maintenance commands to run on a schedule. If nothing schedules them:

- users who turn on **Due date approaching** or **Card has gone stale** in
  their notification preferences never receive those notifications, in the bell
  or by email;
- the `notifications` and `board_events` tables grow without bound;
- expired sign-in sessions stay in the `django_session` table;
- boards with [auto health status](../features/health-status.md) turned on are calculated at once when auto is turned on (including on a board created with it on), and after that only when a board admin uses **Recompute now**. Those boards' *Computed …* time keeps aging, and a lane added since shows "Never computed".

| Command | What it does | Default time (UTC) | On by default when the scheduler is enabled |
|---|---|---|---|
| `notify_due_soon` | [Due-date notifications](../features/notifications.md#due-date-notifications) for opted-in assignees | 07:00 | Yes |
| `notify_stale_cards` | [Staleness notifications](../features/notifications.md#staleness-notifications) for opted-in users | 08:00 | Yes |
| `notify_needs_reassignment` | *(1.3+)* Refreshes the [Needs reassignment](../features/needs-reassignment.md) bell notice for board admins and emails the daily digest to admins who opted in | 07:30 | Yes |
| `prune_board_events` | **Deletes** [change-feed](../api/events.md) events older than the retention window (default 30 days) | 03:00 | Yes on Compose, No on Helm |
| `prune_notifications` | **Deletes** notifications, read or unread, older than the retention window (default 90 days) | 03:30 | No |
| `prune_board_preview_logs` | *(1.3+)* **Deletes** [Preview as…](../features/preview-as-a-member.md#preview-history) history older than the retention window (default 90 days) | 03:45 | No |
| `sweep_webhook_secrets` | *(1.3+)* Deletes the stored copy of an expired previous [webhook signing secret](../features/webhooks.md) on every board; it never signed after expiry | 04:00 | Yes |
| `clearsessions` | *(1.3+)* Removes expired sign-in sessions from the database; nobody who is signed in is signed out. Does nothing with a cache-only `SESSION_ENGINE` | 04:30 | Yes |
| `compute_health_status` | *(1.3+)* Computes the [auto health status](../features/health-status.md) of every board that turned it on; other boards are untouched | 02:00 | Yes |

The scheduler is off by default on both deployment paths, so upgrading changes nothing until you turn it on. Once it is on:

- The three notification scans run. The due-date and stale-card scans only act for users who switched the matching preference on.
- On the Compose scheduler, `prune_board_events` also runs by default (since 1.3), because the change feed keeps card payloads until pruned.
- `prune_notifications` and `prune_board_preview_logs` delete data and stay off until you enable them.
- The Helm chart is unchanged: the prune CronJobs stay `enabled: false` until you enable them, so on Helm turn on `scheduledJobs.pruneBoardEvents.enabled` yourself.

**Deleted cards and boards:** change-feed events hold the full card payload (title, description, custom fields). Deleting a card or a board does not remove or redact them. They are retained until `prune_board_events` removes them, after `BOARD_EVENT_RETENTION_DAYS` (default 30).

To erase a card's payloads sooner, use [`purge_card_history`](card-history-retention.md). `purge_card_history --board` refuses a board that has been deleted; use `--card`, or a date range without `--board`, instead.

**Email at exit:** notification email is sent on a background thread. `notify_due_soon` and `notify_stale_cards` wait up to 30 seconds for it before they exit, so a cron run does not drop mail it just queued.

If the mail relay is still busy after that, the command prints a warning to stderr and the unsent mail may be lost. The scheduler does the same when it is stopped.

**Watch out:** running a command twice in a day does no harm, with one exception: `notify_needs_reassignment` emails its digest again on every run. Add `--no-email` to update only the bell notices. **Running two copies at the same moment is different.**

If you already run any of these from host cron, remove that cron line before you enable the shipped scheduler. Two notification scans that start in the same minute can both pass the "already notified" check and notify the same user twice.

!!! note "The webhook dispatcher is not a scheduled job"
    [Outbound webhooks](../features/webhooks.md) *(1.3+)* need delivery within seconds, so
    their dispatcher is its own long-running service rather than one of these daily jobs:
    the Compose `webhooks` profile (`webhook-dispatcher` service) or the Helm
    `webhooks.dispatcher.enabled` Deployment. On a host-cron install, run
    `python manage.py dispatch_webhooks` every minute; overlapping runs are safe.
    `prune_board_events` interacts with it: a webhook that falls further behind than
    `BOARD_EVENT_RETENTION_DAYS`, and misses an event it would have been sent, is
    turned off rather than skipping events.

## Docker Compose

`docker-compose.prod.yml` includes a `scheduler` service behind the `scheduler` [Compose profile](https://docs.docker.com/compose/how-tos/profiles/). It runs `python manage.py run_scheduler` in the backend image, with the backend's `.env`.

To turn it on, add the profile to `.env`, keeping `letsencrypt` if you use it:

```bash
# .env
COMPOSE_PROFILES=letsencrypt,scheduler
```

Then start it:

```bash
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml logs -f scheduler
```

**Watch out:** a `--profile` flag on the command line **replaces** `COMPOSE_PROFILES` rather
than adding to it (verified with Docker Compose v5.3). `init-prod.sh` starts the
stack with `--profile letsencrypt` when `TLS_MODE=letsencrypt`, so that run does
not start the scheduler. Run the plain `up -d` above afterwards, or pass both
flags yourself: `--profile letsencrypt --profile scheduler`.

At startup the service prints the schedule it loaded, and logs a line when each job starts and finishes.

### Choosing jobs and times

Each job's time comes from an `.env` variable. A value is `HH:MM` (24-hour, **UTC**) or `off`:

| Variable | Default |
|---|---|
| `SCHEDULE_NOTIFY_DUE_SOON` | `07:00` |
| `SCHEDULE_NOTIFY_STALE_CARDS` | `08:00` |
| `SCHEDULE_NOTIFY_NEEDS_REASSIGNMENT` | `07:30` |
| `SCHEDULE_PRUNE_BOARD_EVENTS` | `03:00` |
| `SCHEDULE_PRUNE_NOTIFICATIONS` | `off` |
| `SCHEDULE_PRUNE_BOARD_PREVIEW_LOGS` | `off` |
| `SCHEDULE_COMPUTE_HEALTH` | `02:00` |
| `SCHEDULE_SWEEP_WEBHOOK_SECRETS` | `04:00` |
| `SCHEDULE_CLEAR_SESSIONS` | `04:30` |

This keeps the notification scans and the board-event prune at their defaults and turns on the notification prune. Set `SCHEDULE_PRUNE_BOARD_EVENTS=off` to keep change-feed events forever:

```bash
# .env
SCHEDULE_PRUNE_NOTIFICATIONS=03:30
```

After changing any of these variables, run `docker compose -f docker-compose.prod.yml up -d scheduler` again.

### How the Compose scheduler behaves

- **Once a day per job, at or after its time.** A late check (for example, the host was suspended) still runs the job that day.
- **No catch-up.** A job whose time passed before the container started waits until the next day, so a restart loop can't fire every job on every restart. A missed notification scan is a skipped day, not a backlog.
- **A failing job does not stop the others.** The error and traceback go to the service log, and the next day's run happens as normal.
- **Bad configuration fails at startup.** An invalid time, or every job set to
  `off`, is an error that names the variable. Because the service has
  `restart: unless-stopped`, this shows up as a restart loop rather than a
  stopped container. Check `docker compose -f docker-compose.prod.yml ps
  scheduler` for a `Restarting` status, and read the error with
  `docker compose -f docker-compose.prod.yml logs scheduler`.

Without the `scheduler` profile, schedule the same commands from host cron:

```bash
0 7 * * *  docker compose -f /opt/visiban/docker-compose.prod.yml run --rm backend python manage.py notify_due_soon
0 8 * * *  docker compose -f /opt/visiban/docker-compose.prod.yml run --rm backend python manage.py notify_stale_cards
30 7 * * * docker compose -f /opt/visiban/docker-compose.prod.yml run --rm backend python manage.py notify_needs_reassignment
0 2 * * *  docker compose -f /opt/visiban/docker-compose.prod.yml run --rm backend python manage.py compute_health_status
0 4 * * *  docker compose -f /opt/visiban/docker-compose.prod.yml run --rm backend python manage.py sweep_webhook_secrets
30 4 * * * docker compose -f /opt/visiban/docker-compose.prod.yml run --rm backend python manage.py clearsessions
0 3 * * *  docker compose -f /opt/visiban/docker-compose.prod.yml run --rm backend python manage.py prune_board_events
30 3 * * * docker compose -f /opt/visiban/docker-compose.prod.yml run --rm backend python manage.py prune_notifications
45 3 * * * docker compose -f /opt/visiban/docker-compose.prod.yml run --rm backend python manage.py prune_board_preview_logs
```

## Kubernetes (Helm)

The chart renders one `CronJob` per enabled entry under `scheduledJobs`, each running in the backend image with the backend's environment and runtime Secret.

```bash
helm upgrade visiban oci://ghcr.io/visiban/charts/visiban --version <installed-chart-version> --reuse-values \
  --set scheduledJobs.enabled=true
```

To enable the prune jobs as well, put this in your values file:

```yaml
scheduledJobs:
  enabled: true
  pruneBoardEvents:
    enabled: true
  pruneNotifications:
    enabled: true
    # Optional: extra arguments appended to the command.
    args: ["--days", "180"]
```

| Key | Default | Meaning |
|---|---|---|
| `scheduledJobs.enabled` | `false` | Master switch. Nothing is rendered while it is off. |
| `scheduledJobs.timeZone` | `""` | IANA zone for every schedule (CronJob `.spec.timeZone`, Kubernetes 1.27+) |
| `scheduledJobs.<job>.enabled` | `true` for `notifyDueSoon`, `notifyStaleCards`, `notifyNeedsReassignment`, `computeHealthStatus`, `sweepWebhookSecrets` and `clearSessions`; `false` for `pruneBoardEvents`, `pruneNotifications` and `pruneBoardPreviewLogs` | Per-job switch |
| `scheduledJobs.<job>.schedule` | See the table at the top of this page | Standard 5-field cron expression |
| `scheduledJobs.<job>.args` | `[]` | Extra arguments for `manage.py <command>` |
| `scheduledJobs.activeDeadlineSeconds` | `3600` | A run still going after this is killed and marked failed. |
| `scheduledJobs.backoffLimit` | `1` | Retries before a run is marked failed |
| `scheduledJobs.startingDeadlineSeconds` | `300` | A run that cannot start within this window is skipped, not started late. |
| `scheduledJobs.successfulJobsHistoryLimit` | `1` | Completed Jobs kept per CronJob |
| `scheduledJobs.failedJobsHistoryLimit` | `3` | Failed Jobs kept per CronJob, for their logs |
| `scheduledJobs.ttlSecondsAfterFinished` | `86400` | How long finished Jobs and their logs are kept |
| `scheduledJobs.resources` | 50m/128Mi requests, 500m/512Mi limits | Container resources |

**Yes, but:**

- **`scheduledJobs.timeZone`:** empty means the controller's zone, which is UTC on almost every cluster. Set it to the same zone as [`INSTANCE_TIMEZONE`](configuration-features.md#instance-time-zone) so the jobs run at local times.

Every CronJob uses `concurrencyPolicy: Forbid`, so a slow run is never joined by the next. The pods carry `app.kubernetes.io/component: scheduler`; with `networkPolicy.enabled=true`, that label may reach PostgreSQL and Valkey.

To check on the jobs:

```bash
kubectl get cronjobs -n <namespace> -l app.kubernetes.io/component=scheduler
kubectl get jobs -n <namespace> -l app.kubernetes.io/component=scheduler
kubectl logs -n <namespace> job/<job-name>
```

To trigger a run by hand, for example to test SMTP delivery:

```bash
kubectl create job -n <namespace> --from=cronjob/visiban-notify-due-soon notify-due-soon-manual
```

## Expired sessions job

`clearsessions` *(1.3+)* is Django's own command. It deletes the rows of sessions whose expiry has passed (by default two weeks after the session was last saved). Nothing else removes them.

**Watch out:** the scheduler is opt-in, so an install that leaves it off keeps every expired session. Run the command once a day another way:

- **Compose, without the `scheduler` profile:** the `clearsessions` line in the host cron list above.
- **Kubernetes, without `scheduledJobs.enabled`:** run it in the backend pod, by hand or from a job of your own:

    ```bash
    kubectl exec -n <namespace> deploy/<release>-backend -c backend -- python manage.py clearsessions
    ```

The first run on an old install can delete many rows in one statement. It doesn't block sign-ins, but run it at a quiet time.

## Auto health status job

`compute_health_status` *(1.3+)* computes each lane's status from its own open cards, and the board's from its lanes, for every board with **Auto health status** turned on. It is the same code as a board admin's **Recompute now**.

- Each board is computed in its own transaction under its own row lock, so two runs at once (the job and a manual recompute) never record a change twice.
- One board that fails is logged and skipped; the command then exits non-zero.

**Time zones.** "Overdue" uses today's date in [`INSTANCE_TIMEZONE`](configuration-features.md#instance-time-zone) (UTC by default), so a team far from UTC should set it or a card can turn overdue a few hours early or late.

`INSTANCE_TIMEZONE` does not move the job itself: it runs at 02:00 UTC by default (18:00 or 19:00 the previous day in Los Angeles, about 11 hours after local midnight in Tokyo), so a card that turns overdue at local midnight is not counted until the next auto run.

- **Helm:** set `scheduledJobs.timeZone` to the same zone.
- **Compose:** set `SCHEDULE_COMPUTE_HEALTH` (and `SCHEDULE_NOTIFY_DUE_SOON`) to the UTC times just after local midnight and in the local morning.

**With the scheduler off,** an auto board keeps the values of its last run (the one made when auto was turned on, or the last **Recompute now**), and its *Computed …* time shows how old they are. A lane added since that run shows "Never computed".

## Retention settings

| Job | Default | Minimum | Docker Compose / host cron | Helm |
|---|---|---|---|---|
| `prune_board_events` | 30 days | 1 | `BOARD_EVENT_RETENTION_DAYS` in `.env` | `scheduledJobs.pruneBoardEvents.args: ["--days", "N"]` |
| `prune_notifications` | 90 days | 14 | `NOTIFICATION_RETENTION_DAYS` in `.env` | `scheduledJobs.pruneNotifications.args: ["--days", "N"]` |
| `prune_board_preview_logs` | 90 days | 1 | None: the scheduler runs the default window; for another, use a host cron line with `--days N` | `scheduledJobs.pruneBoardPreviewLogs.args: ["--days", "N"]` |

On Compose and host cron, the window comes from the environment variable. The Helm chart sets neither variable on its pods, so on Helm use the job's `args`. A retention window takes effect only once its prune job is scheduled; until then nothing is deleted.

`prune_notifications` refuses a window shorter than 14 days. The notification rows are also the scans' record of what they have already sent. Pruning them too soon would make `notify_due_soon` and `notify_stale_cards` notify, and email, the same card again.

The retention window must also stay **longer than** any `--days` you pass to `notify_due_soon`. That command logs a warning when it does not.

Before you enable a prune job on an existing install, preview what its first
run would delete:

```bash
docker compose -f docker-compose.prod.yml run --rm backend python manage.py prune_notifications --dry-run
docker compose -f docker-compose.prod.yml run --rm backend python manage.py prune_board_events --dry-run
```

The first run on a large, never-pruned table deletes in batches of 5,000 rows (`--batch-size`), so it holds no long locks.
