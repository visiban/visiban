---
title: "Administration"
lastUpdated: false
---

Guides for running and maintaining a Visiban instance.

| Guide | Description |
|---|---|
| [Configuration](/v1.0/administration/configuration/) | Required credentials reference for local development, CI pipeline, and production |
| [Admin Panel](/v1.0/administration/admin-panel/) | Managing users, registration mode, and instance settings via the `/admin` UI |
| [Site Admins](/v1.0/administration/site-admins/) | What site admins can do, how to grant and revoke site admin access |
| [Django Admin](/v1.0/administration/django-admin/) | Using the built-in Django `/django-admin` panel for direct data management |
| [Secret Rotation](/v1.0/administration/secret-rotation/) | How to rotate `DJANGO_SECRET_KEY`, `DB_PASSWORD`, and `CORS_ALLOWED_ORIGINS`; admin IP restriction |
| [Media Storage Security](/v1.0/administration/media-security/) | Attachment upload validation, allowed file types, and S3/GCS bucket hardening |
| [Demo Data](/v1.0/administration/demo-data/) | How to seed demo boards for development and demos; production risks; cleanup instructions |
| [Rate Limits](/v1.0/architecture/deployment/#rate-limiting) | Per-client API throttle limits enforced in production |
