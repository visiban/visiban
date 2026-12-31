# Visiban

[![pipeline status](https://gitlab.com/visiban/visiban/badges/main/pipeline.svg)](https://gitlab.com/visiban/visiban/-/commits/main)
[![coverage report](https://gitlab.com/visiban/visiban/badges/main/coverage.svg)](https://gitlab.com/visiban/visiban/-/commits/main)
[![quality gate](https://sonarcloud.io/api/project_badges/measure?project=visiban_visiban&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=visiban_visiban)
[![reliability](https://sonarcloud.io/api/project_badges/measure?project=visiban_visiban&metric=reliability_rating)](https://sonarcloud.io/summary/new_code?id=visiban_visiban)
[![security](https://sonarcloud.io/api/project_badges/measure?project=visiban_visiban&metric=security_rating)](https://sonarcloud.io/summary/new_code?id=visiban_visiban)
[![coverage (SonarCloud)](https://sonarcloud.io/api/project_badges/measure?project=visiban_visiban&metric=coverage)](https://sonarcloud.io/summary/new_code?id=visiban_visiban)
[![release](https://img.shields.io/github/v/release/visiban/visiban?include_prereleases&label=release)](https://github.com/visiban/visiban/releases)
[![docs](https://img.shields.io/badge/docs-docs.visiban.com-blue)](https://docs.visiban.com/)
![License](https://img.shields.io/badge/license-Apache%202.0-blue)

**See how work flows. Know what needs attention.**

Visiban is a Kanban board with a swimlane for every customer, project or workstream, so the whole board shows where everything stands at a glance. Because every card move is recorded, Visiban turns that history into cycle time, throughput, aging work in progress, bottlenecks, and blocked work, without a plugin or a spreadsheet. You can see which cards are blocked or stalled, and compare swimlanes by how long work takes and how long it sits blocked. Blocked state, the flow charts (cycle time, throughput, cumulative flow, WIP age), the bottleneck panel and the Swimlanes view are new in 1.3; 1.2 does not have them.

- **Every move is on the record.** Each move is written down automatically: who moved it, when, and from where. You always know where something is _and_ how it got there.
- **Rows carry data.** Swimlane rows have typed fields of their own, so the data teams usually keep in a side-spreadsheet lives on the board instead.
- **Open source and self-hosted.** Apache 2.0, with OIDC/OAuth SSO in the core, not a paid tier. An API and an MCP server let you connect your own tools and AI agents through a scoped token you issue. Visiban ships the *interface*, not a model, so no data leaves your install.

Comparing options? [Why Visiban](https://docs.visiban.com/getting-started/why-visiban/) is an honest look at what it does differently — and when one of the alternatives is the better pick.

---

## Where things live

| | |
|---|---|
| **Source of truth** | [gitlab.com/visiban/visiban](https://gitlab.com/visiban/visiban) — development, CI/CD, and merge requests |
| **Releases & containers** | [github.com/visiban/visiban](https://github.com/visiban/visiban) — release tags, GitHub Releases, and Docker images on GHCR |
| **Bug reports & feature requests** | [GitLab Issues](https://gitlab.com/visiban/visiban/-/issues) — issues opened on GitHub are not copied there |
| **Documentation** | [docs.visiban.com](https://docs.visiban.com/) |
| **Sample boards** | [`backend/boards/sample_boards/`](backend/boards/sample_boards/) — ready-to-import boards, including an enterprise sales overlay board ([guide](https://docs.visiban.com/getting-started/sample-boards/)) |

GitHub is a read-only mirror of the GitLab repository. All development happens on GitLab; GitHub is the public distribution point.

---

## Quick start

New to Visiban? [Move your first card in 10 minutes](docs/getting-started/quickstart.md) goes from install to a moved card and its history.

These commands build the development branch from source and run it as a local development stack, not a stable release.

```bash
git clone https://gitlab.com/visiban/visiban.git
cd visiban
cp .env.example .env   # set DJANGO_SECRET_KEY at minimum
docker compose up --build
```

Open **http://localhost:5173**. Retrieve the first-boot admin password with `docker compose exec backend cat /tmp/visiban_admin_password` — see [First boot](https://docs.visiban.com/getting-started/first-boot/) for details.

Want a populated board to explore? Import any file from [`backend/boards/sample_boards/`](backend/boards/sample_boards/) via **Dashboard → Import**.

> **Running in production?** Install a stable release with the [installation guide](https://docs.visiban.com/getting-started/installation/), which covers HTTPS setup, environment variables, and database configuration.

---

## What makes Visiban different

Most Kanban tools give you a single pipeline. Visiban gives you a **grid** — columns on the x-axis (the steps of your process), swimlane rows on the y-axis (customers, accounts or projects). You can see every customer, account, or project and its current column in one view, without clicking into anything.

Every time a card moves to a different column or swimlane, Visiban writes a **movement record**: who moved it, when, and from where. No plugins, no manual logging. The card's **Comments and history** tab shows the comment thread and, under it, the full timeline of moves and field edits. The board's **Full history** (in the Activity drawer) lets you search and filter movements across all cards at once.

All connected users see changes in **real time** over a WebSocket connection. Drag a card and it moves on everyone else's screen immediately.

---

## Features

| Feature | Description |
|---|---|
| **Swimlane board** | Grid of columns × swimlane rows. Collapse, resize, and reorder with drag-and-drop. [→ Board guide](https://docs.visiban.com/features/board/) |
| **Movement audit trail** | Every card move is timestamped and attributed. View per-card history or search the board's Full history. [→ Card history](https://docs.visiban.com/features/card-history/) |
| **Analytics** | Cycle time, throughput, cumulative flow and WIP age charts *(new in 1.3)*, dwell-time heatmap per column, stalled-card detection, 7/30-day throughput velocity, CSV export. [→ Analytics](https://docs.visiban.com/features/analytics/) |
| **Checks & entry requirements** | Track the separate parts of a stage, such as a security review and a legal review, as checks. Say what a card needs before it enters a column. See a board's checks in one table in the Matrix view. *(new in 1.3)* [→ Checks](https://docs.visiban.com/features/dimension-fields/) · [→ Entry requirements](https://docs.visiban.com/features/entry-requirements/) · [→ Matrix](https://docs.visiban.com/features/dimension-matrix/) |
| **Real-time sync** | WebSocket-powered — card moves, edits, and structural changes appear instantly for all connected users. [→ Real-time](https://docs.visiban.com/features/realtime/) |
| **Groups & RBAC** | Boards live inside nested groups (access is inherited through up to 6 levels; creating a subgroup or moving a group past that depth is refused). Four roles — admin, member, collaborator, viewer — plus a moderator entitlement, with automatic group inheritance. [→ Groups](https://docs.visiban.com/features/groups/) |
| **Card detail** | Rich-text description, priority, assignee, labels, due date, weight, checklist, file attachments, and threaded comments with @mentions. [→ Cards](https://docs.visiban.com/features/board/#cards) |
| **Board sharing** | Generate a read-only public link. Anyone with the URL can view the board — no account needed. Revoke it any time. [→ Sharing](https://docs.visiban.com/features/board/#board-sharing) |
| **Import & export** | JSON round-trip with full movement history, or CSV for spreadsheets. Import from the dashboard; export from the board's **Board actions** menu. [→ Export & import](https://docs.visiban.com/features/board/#export-import) |
| **Bulk operations** | Select multiple cards and move, reassign, reprioritize, archive, or delete them all at once. |
| **OAuth & OIDC login** | Google, GitHub, and GitLab OAuth out of the box. Connect any OIDC provider via environment variables. [→ OAuth setup](https://docs.visiban.com/getting-started/oauth/) |
| **Notifications** | In-app alerts for @mentions, card assignments, and stale cards. [→ Notifications](https://docs.visiban.com/features/notifications/) |
| **Saved filters** | Save and restore filter presets per board — private to each user, synced across devices. [→ Saved filters](https://docs.visiban.com/features/board/#saved-filters) |
| **Board history** | Board-level Full history with filterable movement log — search by swimlane, column, user, and date range. [→ Card history](https://docs.visiban.com/features/card-history/) |
| **Swimlane focus** | Focus on a single swimlane to dim all other rows — toggle via crosshair button or URL `?focus=`. [→ Swimlanes](https://docs.visiban.com/features/board/#swimlane-focus-mode) |
| **Hard WIP enforcement** | Block all card moves (including admins) when a column is at capacity. [→ Board guide](https://docs.visiban.com/features/board/#hard-wip-enforcement) |
| **Invite links** | Shareable URLs with configurable role, expiry (1d/7d/30d), and single-use options. [→ Group invite links](https://docs.visiban.com/features/groups/#invite-links) |
| **Personal access tokens** | Token-based API access for scripts and integrations. [→ PATs](https://docs.visiban.com/features/personal-access-tokens/) |

---

## Documentation

Full documentation is at **[docs.visiban.com](https://docs.visiban.com/)**, which covers the latest release. Running `main` or a 1.3 pre-release? Read the [unreleased docs](https://docs.visiban.com/next/).

| Topic | Link |
|---|---|
| 10-minute quickstart | [Quickstart](docs/getting-started/quickstart.md) |
| Installation & configuration | [Getting started](https://docs.visiban.com/getting-started/installation/) |
| First boot | [First boot](https://docs.visiban.com/getting-started/first-boot/) |
| Board layout | [Lay out the board](https://docs.visiban.com/features/board/) |
| Cards | [Work with cards](https://docs.visiban.com/features/board/#cards) |
| Analytics & summary | [Analytics](https://docs.visiban.com/features/analytics/) |
| Groups | [Groups](https://docs.visiban.com/features/groups/) |
| Roles & permissions | [RBAC](https://docs.visiban.com/features/rbac/roles/) |
| API reference | [API](https://docs.visiban.com/api/boards/) |
| Site administration | [Administration](https://docs.visiban.com/administration/site-admins/) |

To serve the docs locally:

```bash
cd docs-site && npm ci
npm run dev   # http://localhost:4321/next/ — Node 22.12+
```

---

## Tech stack

| Layer | Technology |
|---|---|
| Backend | Python 3.12, Django 5, Django REST Framework |
| ASGI / WebSocket | daphne, Django Channels 4, channels-redis |
| Database | PostgreSQL 15–18 (17 bundled) |
| Cache / channel layer | Valkey 8 (Redis-compatible) |
| Auth | django-allauth — Google / GitHub / GitLab OAuth + OIDC |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 3 |
| Drag & drop | @dnd-kit |
| CI/CD | GitLab CI — lint, test, SAST, Docker build verification |
| Infra | Docker Compose, Nginx, Helm (Kubernetes) |

---

## How this is built

Visiban is developed with heavy use of AI coding assistants, primarily [Claude Code](https://claude.com/claude-code). Most of the code, and most of the tests, were written by an AI; commits carry a `Co-Authored-By` trailer where that applies. Treat it the way you would any AI-assisted codebase: read it before you trust it, and use it at your own risk, as the [Apache 2.0 license](LICENSE) already says.

What stands between AI-written code and `main`:

- **Review.** Every change lands through a merge request that the maintainer reviews. Nothing is committed directly to `main`.
- **CI on every merge request.** Lint, type checks, the backend, frontend, and Playwright end-to-end suites, SAST, secret scanning (gitleaks), and dependency vulnerability scanning.
- **Schema fuzzing.** The API is fuzzed against its own schema in CI. A failing fuzz run is treated as a real defect, not a flake.
- **Static analysis.** A [SonarCloud](https://sonarcloud.io/project/overview?id=visiban_visiban) scan runs nightly.

What this does **not** prove: that AI-written tests assert the right things. Coverage numbers do not show that. Mutation testing is the way to measure it: a [manual baseline](docs/development/mutation-testing-baseline.md) covers the movement record, RBAC, and import/export modules, and a weekly CI job (`backend-mutation`) runs mutation testing on those same modules (RBAC, the card service, the movement-record model and import/export) with a 90% floor on the merged score. The floor is blocking: a merged score under 90%, or a run that could not be measured, turns that weekly pipeline red. Most of the codebase has not been mutated. If you find a test that passes without checking anything meaningful, please [open an issue](https://gitlab.com/visiban/visiban/-/issues).

---

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

**Bug reports and feature requests** go to [GitLab Issues](https://gitlab.com/visiban/visiban/-/issues). Issues opened on GitHub are not copied to GitLab, so please report on GitLab.

**Merge requests** are accepted on GitLab only. GitHub pull requests cannot be merged (GitHub is a mirror).

---

## Docker images

Release images are published to GitHub Container Registry and require no authentication:

```bash
docker pull ghcr.io/visiban/visiban/backend:latest
docker pull ghcr.io/visiban/visiban/frontend:latest
```

Pin to a specific release. A tag ending in `-alpha.N`, `-beta.N` or `-rc.N` is a pre-release and not for production, so deploy the [latest stable release](https://github.com/visiban/visiban/releases/latest). The `:latest` tag points at the newest stable release, never a pre-release.

The example below shows the version this branch is at, which may be a pre-release:

```bash
docker pull ghcr.io/visiban/visiban/backend:v1.3.0-beta.1
docker pull ghcr.io/visiban/visiban/frontend:v1.3.0-beta.1
```

All release tags are listed at [github.com/visiban/visiban/releases](https://github.com/visiban/visiban/releases).

---

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for a full history of releases and changes.

---

## License

Apache 2.0 — see [LICENSE](LICENSE).
