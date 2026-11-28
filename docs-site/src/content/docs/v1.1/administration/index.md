---
title: "Administration"
lastUpdated: false
---

Guides for running and maintaining a Visiban instance.

| Guide | Description |
|---|---|
| [Configuration](/v1.1/administration/configuration/) | Required credentials reference for local development, CI pipeline, and production |
| [Admin Panel](/v1.1/administration/admin-panel/) | Managing users, registration mode, and instance settings via the `/admin` UI |
| [Maintenance Mode](/v1.1/administration/maintenance-mode/) | Putting the instance into read-only mode for an upgrade or migration |
| [Issue Board Lens Usage](/v1.1/administration/issue-board-lens-usage/) | Monitoring the lens's outbound GitHub/GitLab API calls: admin usage report, structured log line, and the limits that bound them |
| [Scheduled Jobs](/v1.1/administration/scheduled-jobs/) | Running the notification scans and retention prunes: Compose `scheduler` profile, Helm CronJobs, or host cron |
| [Site Admins](/v1.1/administration/site-admins/) | What site admins can do, how to grant and revoke site admin access |
| [Django Admin](/v1.1/administration/django-admin/) | Using the built-in Django `/django-admin` panel for direct data management |
| [Secret Rotation](/v1.1/administration/secret-rotation/) | How to rotate `DJANGO_SECRET_KEY`, `DB_PASSWORD`, and `CORS_ALLOWED_ORIGINS`; admin IP restriction |
| [Media Storage Security](/v1.1/administration/media-security/) | Attachment upload validation, allowed file types, and S3/GCS bucket hardening |
| [Container Image Retention](/v1.1/administration/container-image-retention/) | GitLab/GHCR registry cleanup policies, the scheduled release-image survival check, and digest pinning |
| [Demo Data](/v1.1/administration/demo-data/) | How to seed demo boards for development and demos; production risks; cleanup instructions |
| [Rate Limits](/v1.1/architecture/deployment/#rate-limiting) | Per-client API throttle limits enforced in production |
