# Contributing to Visiban

**Where to report bugs and request features:** [GitLab Issues](https://gitlab.com/visiban/visiban/-/issues), where development happens. If you open an issue on GitHub instead, it is bridged to GitLab and you'll receive a comment with the tracking link. Merge requests are accepted on GitLab only.

Thank you for taking the time to contribute. This document covers how to report bugs, request features, and submit code changes.

## Contents

- [Finding your first issue](#finding-your-first-issue)
- [Filing a bug report](#filing-a-bug-report)
- [Requesting a feature](#requesting-a-feature)
- [Setting up for development](#setting-up-for-development)
- [Running tests](#running-tests)
- [Working on the docs](#working-on-the-docs)
- [Submitting a merge request](#submitting-a-merge-request)
- [Code style](#code-style)

---

## Finding your first issue

New contributors should look for issues labeled [**`good-first-issue`**](https://gitlab.com/visiban/visiban/-/issues?label_name=good-first-issue). These are tasks the maintainers have judged to be well-scoped, low-risk, and well-documented — a good way to get familiar with the codebase without needing deep context.

If you are unsure where to start or would like guidance on a specific issue, leave a comment on the issue and a maintainer will help you get oriented.

Issues labeled [**`help-wanted`**](https://gitlab.com/visiban/visiban/-/issues?label_name=help-wanted) are tasks the maintainers would like community help with but that may require a bit more context. They are a good next step after your first contribution.

---

## Filing a bug report

Open an issue at [gitlab.com/visiban/visiban/-/issues](https://gitlab.com/visiban/visiban/-/issues) and include:

1. **What you were doing** — a short description of the steps that led to the problem
2. **What you expected to happen**
3. **What actually happened** — paste any error messages or screenshots
4. **Environment** — your browser, operating system, and how you're running Visiban (Docker Compose, local dev, etc.)

The more detail you provide, the faster we can reproduce and fix the issue.

> If you believe you have found a security vulnerability, please do **not** open a public issue. Follow [SECURITY.md](SECURITY.md) instead.

---

## Requesting a feature

Open an issue and describe:

- The problem you're trying to solve (not just the solution you have in mind)
- How you currently work around it, if at all
- Any context that would help — screenshots, sketches, links to similar tools

---

## Setting up for development

See [Try Visiban locally](docs/getting-started/local-install.md) for the full guide to the development stack. The short version:

```bash
git clone https://gitlab.com/visiban/visiban.git
cd visiban
cp .env.example .env   # set DJANGO_SECRET_KEY
docker compose up --build
```

To develop without Docker, see [Run Visiban from source](docs/development/run-from-source.md). The [installation guide](docs/getting-started/installation.md) covers production, which you don't need for contributing.

---

## Running tests

### Locally

**Backend:**

```bash
cd backend
pip install -r requirements.txt -r requirements-test.txt
pytest -q                                      # all apps; some git_lens and most mcp_server tests skip
GIT_LENS_ENABLED=true pytest git_lens -q       # the full git_lens suite
MCP_SERVER_ENABLED=true pytest mcp_server -q   # the full mcp_server suite
```

For coverage:

```bash
coverage run --source=. -m pytest
coverage report --skip-covered
```

See [Testing](docs/development/testing.md) for more.

**Frontend:**

```bash
cd frontend
npm test
```

### GitLab CI pipeline

Every push triggers a GitLab CI pipeline that builds and validates the project. The pipeline is designed specifically for verifying builds — it does not deploy anything.

| Stage | Job | What it does |
|---|---|---|
| **lint** | `backend-lint` | Ruff linter + CodeClimate quality report |
| **lint** | `frontend-lint` | ESLint + TypeScript type checking (`npx tsc -p tsconfig.app.json --noEmit` and `npx tsc -p tsconfig.e2e.json --noEmit`; a bare `tsc --noEmit` checks nothing) |
| **test** | `backend-test` | Django test suite with coverage (90% minimum threshold) |
| **test** | `backend-test-migrations` | Applies the full migration graph and runs `-m migrations` tests (blocking) |
| **test** | `backend-test-slow` | Runs the `slow`-marked seed/sample tests on main, nightly and relevant MRs (blocking) |
| **test** | `frontend-test` | Vitest test suite |
| **test** | `migration-check` | Verifies all model changes have corresponding migrations |
| **test** | `backend-docker-build` | Kaniko image build; pushes the per-commit image to the CI-only `ci/` registry path for the helm drills (#2492) |
| **test** | `frontend-docker-build` | Kaniko image build; pushes the per-commit image to the CI-only `ci/` registry path for the helm drills (#2492) |
| **security** | `backend-dep-scan` | pip-audit against the OSV vulnerability database (MR only) |
| **security** | `frontend-dep-scan` | npm audit for HIGH/CRITICAL CVEs (MR only) |
| **security** | `secret-detection` | detect-secrets scan for accidentally committed credentials (MR only) |
| **security** | `semgrep-sast` | Semgrep static analysis for Python and TypeScript (MR only) |

Lint and test jobs run on every pipeline (branches and MRs). Security and build verification jobs are tied to MR pipelines, with some also running on `main` or a schedule; license checks run on MR pipelines, on `main`, and on scheduled `main` pipelines other than the Sonar one.

The pipeline must pass before an MR can be merged. License checks are blocking. Whether a security job blocks varies by job; the [CI pipeline table](docs/development/ci-pipeline.md#which-security-jobs-block-a-merge) lists each one.

**Running the pipeline on your own fork:** the main repo's CI pulls Docker Hub base images through the GitLab Dependency Proxy (`DOCKERHUB_MIRROR`, defaulting to `${CI_DEPENDENCY_PROXY_GROUP_IMAGE_PREFIX}`) to avoid Docker Hub's anonymous-pull rate limit — see [`docs/maintainers/ci-runners.md`](docs/maintainers/ci-runners.md#dependency-proxy). The Dependency Proxy is a **group-level-only** GitLab feature, so it does not exist for a personal-namespace fork. If your fork's pipeline fails with an image pull error like `/python:3.12-slim: not found` or similar, set a project CI/CD variable `DOCKERHUB_MIRROR=docker.io` (Settings → CI/CD → Variables) to pull directly from Docker Hub instead.

---

## Working on the docs

Documentation source lives in `docs/`; the docs.visiban.com site (Astro + Starlight) is built from it. Preview locally with `cd docs-site && npm ci && npm run dev` (Node 22.12+, served at http://localhost:4321/next/), and run `npm run build && npm run check` before opening a merge request. A new page also needs an entry in `docs-site/sidebar.mjs` (the sidebar, or its `unpublished` list for internal pages), or `npm run check:sidebar` fails. The full runbook, including where fixes to released docs go, is in [`docs/maintainers/docs-site.md`](docs/maintainers/docs-site.md).

## Submitting a merge request

1. **Fork** the repository and create a branch from `main`
2. **Name your branch** descriptively — `feat/my-feature`, `fix/the-bug`, `docs/update-readme`
3. **Keep changes focused** — one feature or fix per MR makes review much easier
4. **Write a clear MR description** — what changed and why, and any testing steps the reviewer should follow
5. **Add a changelog fragment** — create a file in `changelog.d/` named `<issue-or-slug>.<type>.md` (e.g. `434.fixed.md`). Valid types: `added`, `changed`, `fixed`, `security`. Contributor-tooling entries use a `tooling-` slug prefix and render under `### For contributors`. See `changelog.d/README.md` for details
6. Open the MR against `main`

If you're unsure whether a change is a good fit, open an issue to discuss it first before putting in the work.

### Licensing of contributions

Visiban is licensed under [Apache 2.0](LICENSE). There is no separate contributor agreement to sign: as stated in Section 5 of the license, any contribution you intentionally submit for inclusion is licensed under Apache 2.0, the same terms as the rest of the project.

---

## Code style

### Backend (Python)

- Follow PEP 8
- All new API endpoints should have corresponding tests in `backend/boards/tests/`
- New instance-wide flags go on `SiteConfig` (`/auth/site-config/`), never on `CurrentUserSerializer` (`/auth/user/`); its flags are frozen (see `docs/api/auth-profile.md`)
- Keep views thin — business logic belongs in models or dedicated service functions
- All card mutation endpoints must use `@transaction.atomic`

### Frontend (TypeScript / React)

- TypeScript strict mode is enabled — avoid `any`
- Component state is local React state; there is no global state library
- Optimistic updates for all user-initiated mutations — roll back on failure
- Tailwind CSS for styling — avoid inline styles

### Commits

Use conventional commit prefixes:

| Prefix | Use for |
|---|---|
| `feat:` | New features |
| `fix:` | Bug fixes |
| `docs:` | Documentation only |
| `refactor:` | Code changes that aren't features or fixes |
| `test:` | Adding or updating tests |
| `chore:` | Build, CI, dependency updates |
