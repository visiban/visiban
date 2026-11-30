<a id="architecture-overview"></a>

# One Django backend, one React SPA, two datastores

A Django/DRF backend and a React SPA talk over REST and WebSocket, backed by PostgreSQL (15 to 18 supported, 17 bundled) and Valkey 8. Read this first if you're contributing code or evaluating self-hosting.

**Why it matters:** no microservices, queues, or search index: a self-hoster operates two datastores.

**Go deeper:** [Data Model](data-model.md), [Deployment](deployment.md), [Technology Decisions](decisions.md).

## System components

```
┌─────────────────────────────────────────────────────┐
│                     Browser                         │
│              React 19 + TypeScript SPA              │
│         Vite dev server / Nginx (production)        │
└──────────────────────┬──────────────────────────────┘
                       │ HTTP / REST JSON
                       │ WebSocket (ws://)
┌──────────────────────▼──────────────────────────────┐
│           Django 5 + DRF  (daphne ASGI)             │
│   accounts/   boards/   groups/                     │
│   django-allauth   dj-rest-auth   channels          │
└────────────┬────────────────────────┬───────────────┘
             │ psycopg 3              │ channels-redis
┌────────────▼────────────┐ ┌─────────▼───────────────┐
│      PostgreSQL 17      │ │        Valkey 8          │
│  (primary data store)   │ │(WebSocket channel layer)│
└─────────────────────────┘ └─────────────────────────┘
```

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Python 3.12, Django 5, Django REST Framework |
| ASGI server | daphne (required for WebSocket support) |
| Database | PostgreSQL 15 to 18 supported (17 bundled) |
| Cache / Pub-Sub | Valkey 8 (Docker Compose; Helm — built-in StatefulSet on `valkey/valkey:8-alpine`) |
| Real-time | Django Channels 4, channels-redis |
| Auth | django-allauth (Google / GitHub / GitLab OAuth) + dj-rest-auth |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 3 |
| Drag & Drop | @dnd-kit/core + @dnd-kit/sortable |
| CI/CD | GitLab CI (Ruff, ESLint, pytest, Vitest, Semgrep SAST, pip-audit, kaniko) |
| Infra | Docker Compose, Nginx, Helm (Kubernetes) |

## Django apps

| App | Responsibility |
|---|---|
| `accounts` | Custom `User` model, `SiteSetting` (registration mode, uploads toggle), `PersonalAccessToken`, `InviteLink`, notification preferences, password change, auth provider list |
| `operator_commands` | Management commands that replace Django's built-ins (`changepassword`, `createsuperuser`); no models, templates or URLs; listed first in `INSTALLED_APPS` |
| `boards` | Boards, columns, swimlanes, labels, cards, movements, comments, attachments, checklists |
| `groups` | Group hierarchy, group memberships, invite links |
| `git_lens` | [Issue Board Lens](../features/issue-board-lens.md) — off by default (`GIT_LENS_ENABLED`); only registered, with its routes and one model, when the flag is on |

## Request lifecycle (REST)

1. Browser sends REST request with session cookie; a non-browser client sends a `PersonalAccessToken` instead
2. DRF authenticates, trying `PATAuthentication`, then `SessionAuthentication`, then `TokenAuthentication` in that order
3. View calls `get_board_role()` or `_require_group_admin()` for the caller's effective role
4. Queryset filtering restricts results to accessible boards/groups
5. Response is serialized to JSON

## WebSocket lifecycle

1. Frontend opens `ws://{host}/ws/boards/{board_id}/` on page load
2. `AuthMiddlewareStack` authenticates the connection via the session cookie; unauthenticated connections close with code 4001. The consumers refuse a handshake by accepting and closing at once (`accounts.ws_auth.refuse_handshake`, #2145), because Daphne answers a close before accept with HTTP 403 whatever the code; the handshake-outage `1011` refusals stay before accept and reach a browser as a failed upgrade (1006). See [How a refused handshake reaches the client](../api/websockets.md#how-a-refused-handshake-reaches-the-client). A caller with no session cookie (a PAT/DRF-token client, a different origin, or a native/CLI client) first requests a short-lived, single-use **ticket** over REST and passes it as `?ticket=` on the upgrade (`accounts.ws_auth.TicketAuthMiddleware`, #1109). The ticket only authenticates the connection; it grants no extra authorization
3. On connect, the consumer checks board membership, closing with code 4003 for a non-member (or an account with a pending password or username change), however the connection was authenticated; only an admitted connection joins the `board_{id}` channel group
4. Any mutation (card move, update, delete) calls `broadcast_board_event()` which publishes to Valkey
5. Valkey fans the event out to all consumers in the group
6. Each consumer forwards the event to its WebSocket client
7. The `useBoardSocket` React hook applies the event to local state

## CI/CD pipeline

GitLab CI runs on every push, MR, and version tag. It lints, tests, scans for vulnerabilities, and, on merges to `main` and version tags, deploys Docker images and the docs site.

```
┌─────────────────────────────────────────────────────────────┐
│                     GitLab CI Pipeline                      │
│                                                             │
│  lint                                                       │
│  │  backend-lint    (Ruff + CodeClimate report)             │
│  │  frontend-lint   (ESLint + tsc -p tsconfig.app.json)     │
│  │  frontend-lint-typeaware (type-aware ESLint rule)        │
│  │  changelog-check (changelog.d/ fragment required)        │
│                                                             │
│  test                                                       │
│  │  backend-test-coverage (Django tests, 90% floor)         │
│  │  frontend-test         (Vitest)                          │
│  │  migration-check       (makemigrations --check + zero-   │
│  │                         downtime schema checks)           │
│  │  backend-docker-build  (kaniko, per-commit drill image)  │
│  │  frontend-docker-build (kaniko, per-commit drill image)  │
│  │  helm-lint / helm-template / helm-install / helm-netpol  │
│                                                             │
│  security                                                    │
│  │  SAST + Secret Detection (pinned catalog components;     │
│  │    see Security Scanners runbook for what blocks)        │
│  │  backend-sast (Bandit) / frontend-sast (eslint-security) │
│  │  backend-dep-scan / frontend-dep-scan / dep-scan-osv     │
│  │  gitleaks-scan, trivy-scan, license-check jobs           │
│                                                             │
│  deploy                                                     │
│  │  backend-docker-push / frontend-docker-push (kaniko;     │
│  │    amd64 on any runner, arm64 on a dedicated runner —    │
│  │    tags only; see CI Runners)                            │
│  │  backend-manifest / frontend-manifest (multi-arch        │
│  │    manifests, tags only)                                 │
│  │  backend-image-attest / frontend-image-attest (cosign    │
│  │    sign + per-arch CycloneDX SBOM attestation, both      │
│  │    registries, tags only)                                │
│  │  pages                 (main + version tags — publishes │
│  │                         docs-build's Starlight site:    │
│  │                         newest GA at /, main at /next/) │
│  │  github-release, helm-publish (tags only)                │
└─────────────────────────────────────────────────────────────┘
```

Key design decisions:

- **Test and build stages run in parallel** — Docker image builds (kaniko; they verify the Dockerfiles and push a per-commit image under the CI-only `ci/` registry path for the deploy and upgrade drills, see [Per-commit drill images](../maintainers/ci-runners.md#per-commit-drill-images-2492)) don't depend on test results, so they share the `test` stage to avoid sequential waiting.
- **Security scanners: most block, a few deliberately do not** — see [Which security jobs block a merge](#which-security-jobs-block-a-merge) below. A failing blocking job stops the merge because the GitLab project enforces `only_allow_merge_if_pipeline_succeeds`.
- **Kaniko for amd64 Docker builds** — no Docker-in-Docker or privileged mode needed, runs on any runner. arm64 release images build on a dedicated Apple Silicon runner instead, since kaniko cannot cross-build — see [CI Runners](../maintainers/ci-runners.md).
- **Auto-retry on infrastructure failures** — runner system failures and stuck pods are retried up to 2 times automatically.
- **Docs on Astro + Starlight** — `docs/` is converted and built by `docs-site/` (#2019): `/` serves the newest GA release from its committed snapshot, `/vX.Y/` each archived GA minor, `/next/` unreleased docs from main. Each GA minor's release cuts its snapshot; see [Docs Site](../maintainers/docs-site.md).

### Which security jobs block a merge

"Blocks" means the job fails the pipeline, and the project setting `only_allow_merge_if_pipeline_succeeds` then prevents the merge. A job with `allow_failure: true` shows a yellow warning instead. Policy, suppression format, and runbook: [Security Scanners](../maintainers/security-scanners.md).

| Job | Checks | Runs on | Blocks an MR? | Blocks the nightly schedule? |
|---|---|---|---|---|
| `gitleaks-scan` | Secrets in the whole working tree | MR, `main` | Yes, any finding | Yes (the `main` rule matches a schedule on `main`) |
| `gitleaks-commits` | Secrets in each of the MR's own commits (`merge-base..HEAD`), so a secret removed or annotated in a later commit is still caught | MR only | Yes, any finding | N/A (not run on schedules) |
| `gitleaks-history` | Secrets in history reachable from the pipeline commit | `main` only (post-merge tripwire) | No (not run on MRs) | Yes, on `main` pipelines, including a schedule on `main` |
| `secret_detection` + `secret-detection-gate` | GitLab secret-detection component | MR, `main` | Yes, via the gate. The component job exits 0 on findings, so `allow_failure: false` on it alone only catches an analyzer crash; `secret-detection-gate` reads its report and fails on any unsuppressed finding | Yes (same rules on `main`) |
| `semgrep-sast` + `sast-severity-gate` | GitLab SAST component (Python, TypeScript/JavaScript) | MR, `main` | Yes, via the gate, at High/Critical only; Low/Medium/Info stay visible in the MR security widget | Yes (same rules on `main`) |
| `backend-sast` | bandit, medium+ | MR and `main`, when `backend/**/*.py` or `clients/**/*.py` changed | Yes | Yes (`changes:` matches on a schedule) |
| `frontend-sast` | eslint-plugin-security (`error` rules only; object-injection and timing rules are `warn`) | MR and `main`, when `frontend/src/**/*.{ts,tsx}` changed | Yes | Yes (`changes:` matches on a schedule) |
| `clients-typescript-sast` | eslint-plugin-security (same rule set) on `clients/typescript` | MR and `main`, when `clients/typescript/**` changed | Yes | Yes (`changes:` matches on a schedule) |
| `trivy-scan` | HIGH/CRITICAL vulnerabilities, Dockerfile/Helm misconfigurations, and secrets in the repo filesystem | MR when a Dockerfile, a dependency manifest or lockfile (`requirements.txt`, `requirements.lock`, `requirements-build.lock`, `package-lock.json`), `helm/`, `.gitlab-ci.yml`, `.trivyignore.yaml`, or the expiry script changed; nightly (`CVE_SCAN=true`). Not every `main` push | Yes (`--exit-code 1`, no `allow_failure`) | Yes |
| `backend-dep-scan` (pip-audit) | CVEs in `backend/requirements.lock`, minus expiring accepted risks | MR when a backend requirements file, `backend/osv-scanner.toml`, or `scripts/pip-audit-gate.py` changed; nightly (`CVE_SCAN=true`) | No (`allow_failure: true` on MRs) | Yes (`allow_failure: false`) |
| `frontend-dep-scan` (npm audit) | HIGH/CRITICAL CVEs in `frontend/package-lock.json`, minus expiring accepted risks | MR when `package-lock.json` changed; nightly (`CVE_SCAN=true`) | No (`allow_failure: true` on MRs) | Yes (`allow_failure: false`) |
| `dep-scan-osv` | OSV advisories for `backend/requirements.txt`, `frontend/package-lock.json` and `clients/typescript/package-lock.json` (accepted risks in each directory's `osv-scanner.toml`) | Every MR, `main`, and nightly (`OSV_SCAN=true`) | Yes for HIGH/CRITICAL (CVSS 7.0 or higher, or a HIGH/CRITICAL advisory label when unscored) and for a missing or unparseable report (exit 1). MEDIUM, LOW, and unscored advisories exit 2, which `allow_failure: exit_codes: [2]` turns into a warning | Same: blocks on HIGH/CRITICAL, warns on the rest |
| `backend-license-check` / `frontend-license-check` | A blocklist over `backend/requirements.lock` and the frontend dependency tree: GPL, AGPL, SSPL, BUSL, any license containing the word "proprietary", and empty or unknown values. Other unrecognized strings pass (`scripts/license-gate.py`; LGPL and MPL are allowed) | MR and `main` | Yes | Yes (runs and blocks on every scheduled `main` pipeline except the Sonar one) |
| `sonar:scan` | SonarCloud analysis and coverage import | Nightly (`SONAR_SCHEDULED=true`) only | No | No (`allow_failure: true`, `qualitygate.wait=false`; dashboard refresh, not a gate) |

Notes:

- Because dep-scan-osv warns (exit 2) on MEDIUM/LOW findings, a pipeline can be green while that job shows yellow. Check the job itself, not just the pipeline status.
- The pip-audit and npm audit jobs are nightly drift detectors on purpose: a new CVE against an unchanged dependency fails the nightly pipeline (and emails maintainers) rather than blocking unrelated MRs.

## Frontend architecture

The SPA is a single `App.tsx` with React Router v7 routes:

- `/` — Dashboard (boards + group tree)
- `/groups/:id` — Group detail (members, boards, subgroups)
- `/boards/:id` — Board view (DnD kanban grid)
- `/settings` — User settings (profile, locale, appearance, notifications, security)
- `/join/:token` — Invite link landing page
- `/share/:token` — Public read-only board view (no authentication required)
- `/admin` — Site administration panel (site admins only)

State is local React state with optimistic updates on drag-and-drop; there is no global state library.
