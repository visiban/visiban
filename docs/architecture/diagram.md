# See how the services fit together

A production Docker Compose install puts nginx in front of the backend, which keeps data in PostgreSQL and uses Valkey for live updates and caching.

**Why it matters:** when something breaks, the picture shows which service to look at.

![Diagram: the browser connects to nginx, which forwards requests to the backend and backend-analytics services; both use PostgreSQL and Valkey. certbot, the scheduler, backup and webhook-dispatcher services are optional.](images/production-services.svg)

Dashed boxes are optional services.

- **nginx** serves the web app itself and passes `/api/`, `/ws/` and other server paths to the backend.
- **Attachments:** the backend checks access, then nginx sends the file from the media volume, which both share.
- **backend-analytics** runs the same code as the backend, so heavy reports do not slow everyday requests.
- **Not drawn:** the one-off `backend-init` (migrations) and `frontend-build` containers.

Kubernetes uses a different layout: see [Deployment](deployment.md). For the code's structure, see [System overview](overview.md).
