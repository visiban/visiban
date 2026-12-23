# Try Visiban locally

Run the local development stack with `docker compose up --build`. It is for trying Visiban and for development, not for a server.

**Why it matters:** The local stack runs the Vite dev server and `localhost` defaults. The production stack adds nginx, TLS, and startup guards. See [Install in production](installation.md).

**You need:** Docker and Docker Compose. Host sizing is on [Install in production](installation.md#size-the-host). To run from source without Docker, see [Run Visiban from source](../development/run-from-source.md).

<a id="docker-recommended"></a>

## Start the stack

The Docker Compose development setup has been verified end to end. If something doesn't work, open an issue.

```bash
git clone https://gitlab.com/visiban/visiban.git && cd visiban
cp .env.example .env
# Edit .env — set DJANGO_SECRET_KEY and any OAuth credentials
docker compose up --build
```

**`--build` is required on first install and after pulling updates.** `--build` builds the images before starting the containers. On a fresh clone no images exist locally yet, so omitting it fails. After a `git pull` that touches the `Dockerfile` or frontend assets, omitting it can leave you running stale images.

**What starts:** four services. They are `db` (Postgres 17), `valkey` (Valkey 8), `backend` (daphne/ASGI), and `frontend` (the Vite dev server).

| Service | URL |
|---|---|
| Frontend | http://localhost:5173 |
| Backend API | http://localhost:8000 |
| Django admin | http://localhost:8000/admin |
| API Schema (Swagger UI) | http://localhost:8000/api/schema/swagger-ui/ |
| API Schema (ReDoc) | http://localhost:8000/api/schema/redoc/ |
| API Schema (raw YAML) | http://localhost:8000/api/schema/ |

**Watch out:** Django serves the schema endpoints, so use port 8000. The Vite dev server on 5173 doesn't proxy `/api/`, so `http://localhost:5173/api/schema/` won't work.

**Next:** On first boot the backend creates a one-time admin password. See [First boot](first-boot.md) to retrieve it.

!!! warning "Accessing it from anything but localhost? Change four variables first"
    The `.env.example` defaults only work on `localhost`. If you reach Visiban from a LAN IP, a hostname, or any address other than `127.0.0.1`, set these before starting the stack. Otherwise API calls may fail and WebSocket connections stay stuck on **Reconnecting** (**Offline** on a board).

    ```bash
    ALLOWED_HOSTS=192.168.1.100          # your server's LAN address
    CORS_ALLOWED_ORIGINS=http://192.168.1.100:5173   # must match the exact origin the browser uses
    VITE_API_URL=http://192.168.1.100:8000           # where the browser calls the API
    FRONTEND_URL=http://192.168.1.100:5173           # where sign-in redirects back to
    ```

    Use the IP address in these URLs. The Vite dev server refuses other hostnames unless `server.allowedHosts` in `frontend/vite.config.ts` lists them.

    Without `VITE_API_URL`, the browser on the other machine calls `http://localhost:8000`, which is that machine, not your server.

    Behind nginx in production, the frontend and backend share one origin. There, `CORS_ALLOWED_ORIGINS` must match the origin nginx serves (for example `http://192.168.1.100:8080`), not the Vite dev server port.

**This stack is for local development only.** The Vite dev server isn't suitable for production. For a server, see [Install in production](installation.md#production-deployment).

## Something not working?

See [Operate and troubleshoot a Docker Compose install](../administration/compose-operations.md) for startup fixes, running two stacks side by side, and Compose project names.
