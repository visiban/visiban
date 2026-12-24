# Configure a local development environment

Copy `.env.example` and fill in the values below. For Docker Compose, the copy is `.env` in the repository root. To [run from source](run-from-source.md), it is `backend/.env`, the only file the backend settings read; there, change `DATABASE_URL`, because the example's host `db` resolves only inside Compose.

**Why it matters:** A wrong `ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS` or `VITE_API_URL` is the usual reason a fresh checkout loads but can't reach the API.

**Go deeper:** [production settings](../administration/configuration.md), [CI variables](../maintainers/ci-variables.md), [testing](testing.md).

## Environment variables

| Variable | Description | Example / default |
|---|---|---|
| `DJANGO_SECRET_KEY` | Django signing key | *generated value* |
| `DATABASE_URL` | PostgreSQL connection string | `postgres://visiban:visiban@db:5432/visiban` |
| `POSTGRES_PASSWORD` | Must match the password in `DATABASE_URL` | `visiban` (dev only) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | Google OAuth, blank to disable | *optional* |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth, blank to disable | *optional* |
| `GITLAB_CLIENT_ID` / `GITLAB_CLIENT_SECRET` | GitLab OAuth, blank to disable | *optional* |
| `ALLOWED_HOSTS` | Comma-separated hostnames the backend accepts | `localhost,127.0.0.1` |
| `CORS_ALLOWED_ORIGINS` | Comma-separated origins allowed to make API requests | `http://localhost:5173` |
| **`SILENCED_SYSTEM_CHECKS` <span class="vb-version" title="Added in 1.3">1.3+</span>** | Comma-separated Django system-check IDs to silence | *empty* |
| `VITE_API_URL` | API address for the `npm run dev` frontend | `http://localhost:8000` |

**Yes, but:**

- **`DJANGO_SECRET_KEY`:** generate one with `python -c "import secrets; print(secrets.token_urlsafe(50))"`.
- **`ALLOWED_HOSTS`:** defaults to `localhost,127.0.0.1`. It **must** include your LAN IP or hostname if you access Visiban from another machine or a non-localhost address.
- **`CORS_ALLOWED_ORIGINS`:** must match the exact origin your browser uses (scheme, host and port). Defaults to `http://localhost:5173`. It also controls `CSRF_TRUSTED_ORIGINS` unless that is set separately.
- **`SILENCED_SYSTEM_CHECKS`:** for warnings you have reviewed and accepted (for example `accounts.W001,accounts.W002`, the IDs named in `manage.py check` hints). Empty by default, so nothing is silenced. Helm: `backend.settings.silencedSystemChecks` (with `--set`, escape commas as `\,` or use a values file).
- **`VITE_API_URL`:** a frontend variable. Set it as in [Frontend local override](#frontend-local-override). Leave it empty for production image builds; the frontend falls back to `window.location.origin` and relies on nginx to proxy `/api/` and `/ws/`.
- **Valkey** has no authentication in development, so no variable is needed.

## Frontend local override

When running the Vite dev server directly (`npm run dev`), create `frontend/.env.local` with:

```bash
VITE_API_URL=http://localhost:8000
```

This file is gitignored and excluded from Docker builds via `frontend/.dockerignore`.

!!! warning "Never bake a localhost API address into an image"
    Never set `VITE_API_URL` to a `localhost` value in a Docker image. It is baked into the JS bundle and breaks WebSocket connections for any client accessing from a non-localhost address. The correct value for production image builds (prod compose, Helm) is an empty string, which makes the frontend resolve the API relative to `window.location.origin`.
