# Run and maintain your Visiban instance

Find the guide for the admin task in front of you: configure, operate, or secure.

**Why it matters:** each table below covers one kind of task, so you can skip the other two.

**Go deeper:**

- Upgrading? Start with [Upgrading](upgrade.md).
- First install or secrets? Start with [Configuration](configuration.md).

## Configure

| Guide | Description |
|---|---|
| [Configuration](configuration.md) | Required credentials and production settings |
| [Email](email.md) | SMTP, invite email and the admin-UI mail settings |
| [Limits](limits.md) | Import, attachment, analytics, comment, card link and webhook limits |
| [Application Limits](application-limits.md) | Limits fixed in code, and the scale Visiban has been tested at |
| [Rate Limits](../architecture/deployment.md#rate-limiting) | Per-client API throttle limits enforced in production |
| [Authentication](authentication.md) | Password, Google, GitHub, GitLab and OIDC sign-in |
| [Site Admins](site-admins.md) | Granting and revoking site admin and all-content access |
| [Admin Panel](admin-panel.md) | Users, registration, invites and instance settings in the `/admin` UI |
| [Feature Toggles](../features/feature-toggles.md) | Turning instance features on and off |

## Operate

| Guide | Description |
|---|---|
| [Production Checklist](production-checklist.md) | What to check before people use the instance |
| [Monitoring](monitoring.md) | What to watch on a running instance |
| [Troubleshooting](troubleshooting.md) | First checks when the site or sign-in fails |
| [Upgrading](upgrade.md) | Standard upgrade steps, version compatibility and release notes |
| [Zero-Downtime Upgrade](zero-downtime-upgrade.md) | Rolling upgrade of a multi-replica Helm deployment |
| [Back Up and Restore](backup-and-restore.md) | `scripts/backup.sh`, Helm `backup.enabled`, off-host copies and restore |
| [Operate a Compose Install](compose-operations.md) | Updating, certificate renewal, stack troubleshooting and running two stacks |
| [Operate a Helm Install](helm-operations.md) | Pre-existing Secrets, pod security, network policies, backups, Ubuntu 26.04 AppArmor fix and PostgreSQL upgrades |
| [Maintenance Mode](maintenance-mode.md) | Read-only mode for an upgrade or migration |
| [Scheduled Jobs](scheduled-jobs.md) | Notification scans and retention prunes, including the Compose `scheduler` profile |
| [Sizing](sizing.md) | Memory, CPU, database pool, PostgreSQL locks and Valkey |
| [Analytics Process](analytics-process.md) | The second server process for board analytics: sizing, health, PgBouncer and turning it off |
| [Card History Retention](card-history-retention.md) | What deleted cards keep, and erasing it with `purge_card_history` |
| [Issue Board Lens Usage](../features/issue-board-lens-monitoring.md#monitoring-outbound-api-usage) | Outbound GitHub and GitLab API traffic from the lens |
| [Demo Data](demo-data.md) | Seeding and removing demo boards |
| [Public Demo Mode (Helm)](demo-mode.md) | Running a public, read-mostly demo with the chart |
| [Django Admin](django-admin.md) | Direct record editing at `/admin/` (trailing slash) |

## Secure

| Guide | Description |
|---|---|
| [Media Storage Security](media-security.md) | Attachment validation, allowed file types and bucket hardening |
| [Secret Rotation](secret-rotation.md) | Rotating `DJANGO_SECRET_KEY`, `DB_PASSWORD` and `CORS_ALLOWED_ORIGINS`; admin IP restriction |
| [Verifying Release Images](image-verification.md) | Checking image and chart signatures and SBOMs |
| [Behind a TLS-Inspecting Proxy](tls-inspecting-proxy.md) | Trusting a proxy's root CA for webhooks, sign-in, Git Lens and SMTP (`OUTBOUND_TLS_EXTRA_CA_FILE`), and inbound proxy settings |
