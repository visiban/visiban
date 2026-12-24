# Check an instance before people rely on it

Work down this list after installing and before you invite your team.

**Why it matters:** most of these are easy to set on day one and painful to discover missing later.

## Configuration

- [ ] `DJANGO_SECRET_KEY`, `DB_PASSWORD` and `REDIS_PASSWORD` are long, unique values ([pre-flight check](../getting-started/installation.md#pre-flight-security-checklist)).
- [ ] `DEBUG` is `false`, and `ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS` and `FRONTEND_URL` name your real domain.
- [ ] TLS is on, or a proxy in front of Visiban terminates it ([TLS modes](../getting-started/installation.md#tls-modes)).
- [ ] The version is pinned to a release tag.
- [ ] A copy of your `.env` or Secrets is stored somewhere safe, apart from the backups.

## Accounts

- [ ] The first admin password is changed and the password file is deleted ([First boot](../getting-started/first-boot.md)).
- [ ] The [registration mode](admin-panel.md#registration-mode) is the one you mean.
- [ ] A second person can administer the instance ([Site admins](site-admins.md)).
- [ ] Email works, so people can reset their own passwords ([Email](email.md)).

## Data

- [ ] Backups run on a schedule ([Back up and restore](backup-and-restore.md)).
- [ ] Copies leave the host, encrypted.
- [ ] You have restored a backup once, on a scratch install.

## Operations

- [ ] Liveness and readiness probes are monitored ([Monitoring](monitoring.md)).
- [ ] Logs are rotated or shipped.
- [ ] The [scheduled jobs](scheduled-jobs.md) you want are turned on.
- [ ] `/admin/` returns `403` from the internet ([Django admin](django-admin.md)).
- [ ] Someone watches for new releases and knows the [upgrade steps](upgrade.md).

## Last look

- [ ] You can sign in, open a board and see a green **Live** dot.
- [ ] A change made in one browser appears in a second one.

Optional hardening: [verify release images](image-verification.md), [media storage security](media-security.md) and [secret rotation](secret-rotation.md).
