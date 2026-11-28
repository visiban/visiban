---
title: "Run and maintain your Visiban instance"
lastUpdated: false
---

Find the guide for the admin task in front of you: configure, upgrade, secure, schedule, or demo.

**Why it matters:** start from the table below, then follow the **Go deeper** links on each page.

**Go deeper:** upgrading? Start with [Upgrading](/v1.2/administration/upgrade/). First install or secrets? Start with [Configuration](/v1.2/administration/configuration/).

| Guide | Description |
|---|---|
| [Configuration](/v1.2/administration/configuration/) | Required credentials reference for local development, CI pipeline, and production |
| [Admin Panel](/v1.2/administration/admin-panel/) | Managing users, registration mode, and instance settings via the `/admin` UI |
| [Maintenance Mode](/v1.2/administration/maintenance-mode/) | Putting the instance into read-only mode for an upgrade or migration |
| [Issue Board Lens Usage](/v1.2/administration/issue-board-lens-usage/) | Monitoring the lens's outbound GitHub/GitLab API calls: admin usage report, structured log line, and the limits that bound them |
| [Back Up and Restore](/v1.2/administration/backup-and-restore/) | Scheduled backups (`scripts/backup.sh`, Compose `backup` profile, Helm `backup.enabled`), off-host copies, restore onto a fresh install, RPO/RTO |
| [Scheduled Jobs](/v1.2/administration/scheduled-jobs/) | Running the notification scans and retention prunes: Compose `scheduler` profile, Helm CronJobs, or host cron |
| [Site Admins](/v1.2/administration/site-admins/) | What site admins can do, how to grant and revoke site admin access |
| [Card History Retention](/v1.2/administration/card-history-retention/) | What a deleted card's movement history keeps and who sees it; erasing it on request with `purge_card_history` |
| [Django Admin](/v1.2/administration/django-admin/) | Using the built-in Django `/admin/` panel for direct data management — not to be confused with the site-admin panel at `/admin` (no trailing slash) |
| [Secret Rotation](/v1.2/administration/secret-rotation/) | How to rotate `DJANGO_SECRET_KEY`, `DB_PASSWORD`, and `CORS_ALLOWED_ORIGINS`; admin IP restriction |
| [Media Storage Security](/v1.2/administration/media-security/) | Attachment upload validation, allowed file types, and S3/GCS bucket hardening |
| [Verifying Release Images](/v1.2/administration/image-verification/) | Cosign-verifying the release images and Helm chart, and reading each image's per-architecture CycloneDX SBOM |
| [Container Image Retention](/v1.2/administration/container-image-retention/) | GitLab/GHCR registry cleanup policies, the scheduled release-image survival check, and digest pinning |
| [Demo Data](/v1.2/administration/demo-data/) | How to seed demo boards for development and demos; production risks; cleanup instructions |
| [Rate Limits](/v1.2/architecture/deployment/#rate-limiting) | Per-client API throttle limits enforced in production |
