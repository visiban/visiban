# Visiban — Claude Instructions

## Personas

The persona roster, grounding tiers, tensions and scope guards live in [`.claude/personas.md`](.claude/personas.md). Core roles: Operations / Pipeline Manager, Process and Compliance Owner, IT / Security Admin, Overlay Specialist, Practitioner, Occasional Participant, Approver, Requester. Legacy names (Maya, Jordan, Sam, Alex) resolve through its alias table.

---

## Secure code — always on

When writing any backend code, apply these by default — no need to be asked:

- **No raw SQL** — always use the ORM or parameterized queries; never string-interpolate user input into a query
- **Input validation at the boundary** — validate and sanitize in serializers, not in views or models
- **Never log sensitive fields** — passwords, tokens, emails, and PII must not appear in log statements
- **Use `secrets` not `random`** for any token, key, or nonce generation
- **Flag `shell=True`** — any `subprocess` call with `shell=True` must have an inline comment explaining why it is safe; prefer list-form args
- **No hardcoded credentials** — secrets always come from env vars; never commit `.env` files or literal key values
- **Object-level authorization** — when fetching a resource by PK, always confirm the requesting user has access to that specific object (IDOR prevention)
- **Consume-once tokens are consumed at the gate, under a lock** — a single-use invite or token must be claimed atomically (`select_for_update()` or a conditional `UPDATE ... WHERE used_at IS NULL` checked by row count) at the point of validation, not validated at one step and redeemed best-effort at a later one; the gap between the two lets concurrent requests both pass
- **Tests for consume-once paths run concurrently** — assert that two simultaneous redemptions of one token yield exactly one success; follow the threaded-test convention below (`connections.close_all()`)
- **Frontend: no `dangerouslySetInnerHTML`** unless the content is sanitized server-side and the reason is documented inline

- **Security rules that span transports are listed in the registry** — before changing a rule in [`docs/development/security-invariants.md`](docs/development/security-invariants.md) (account-state gates, access revocation, consume-once tokens, import user scoping; this page is the index, and the tables are on `security-invariants-*.md`), check every surface in that rule's table, not just the one in the diff; add new rules there (see "How to add a rule")
- **Adding a resource, view helper, broadcast, webhook type or serializer field means updating hand-maintained registries** — walk [`docs/development/new-resource-checklist.md`](docs/development/new-resource-checklist.md) (`NOT_A_GATE_NAMES`, `LOOP_FANOUT_BY_DESIGN`, webhook types, Schemathesis ids, TS parity) before pushing

These apply to all new code and to any existing code touched in a change. CI (`bandit`, `eslint-plugin-security`) enforces a subset of these automatically, but do not rely on CI as the first line of defense.

---

## Backward compatibility — always on from 1.0

Visiban 1.0 is a public API contract. Every change from this point forward must be backward compatible unless a major version bump is explicitly planned. Apply these rules by default:

### REST API
- **Never remove or rename a field** from an existing serializer response — add new fields, deprecate old ones, never delete them in a patch or minor release
- **Never change a field's type** (e.g. string → integer, nullable → required) without a major bump
- **Never remove an endpoint** — return `410 Gone` with a deprecation notice for at least one minor release first
- **New optional query params only** — never add a required query param to an existing endpoint; new body fields must be optional with a sensible default

### Database migrations
- **Every new column must be nullable or have a database default (`db_default`)** — `NOT NULL` without a database default requires a multi-step deploy and blocks zero-downtime upgrades
- **Every new index and constraint must be built concurrently** — `AddIndex`, `AddConstraint`, `db_index=True` or `unique=True` on an existing table, `AlterUniqueTogether`/`AlterIndexTogether`, and raw `CREATE INDEX` all take `ACCESS EXCLUSIVE` on the table for the whole build, which on `cards` is a full outage. `unique=True` is the one that does not look like an index and still is one. Use `visiban.db_operations` with `atomic = False`, and never combine a concurrent operation with another schema operation in the same migration — `atomic = False` has no rollback. Same zero-downtime goal as the nullable-column rule above; CI `migration-check` fails on a violation, with an inline `# concurrency-exempt: <reason>` comment as the escape hatch. See [`docs/development/database-migrations.md`](docs/development/database-migrations.md)
- **Never drop a column or table** in the same migration that removes the ORM reference — add a second migration after at least one release cycle
- **Rename = add + copy + drop** in three separate releases — never rename a column in a single migration

### WebSocket event schema
- The `{event, data}` shape is the public contract for `board_*` events. Never switch back to a flat `{type, ...spread}` schema — it collides with serializer field names
- **Never remove an event type** — add new ones freely; mark old ones deprecated in the docs for at least one release before removing
- **Never remove a field from an event payload** — add fields freely; removals require a major bump

### TypeScript / frontend contracts
- **`Board`, `Card`, `User`, and related interfaces must match the backend serializer fields exactly** — when a new serializer field is added, update the corresponding TypeScript interface in the same MR
- **Never remove a field from a shared interface** without confirming it is unreferenced across the entire frontend

### Settings and env vars
- **Never rename an env var** — add the new name and keep the old one as a deprecated alias for at least one minor release
- **Never change the default value** of an existing env var in a way that alters behavior for existing installs — document it explicitly in CHANGELOG and the upgrade guide

### OSS / enterprise extension boundary
- The OSS core must remain fully functional without the enterprise repo — do not introduce hard dependencies on enterprise hooks, signals, or settings
- Extension points (settings includes, URL patterns, signal hooks) must remain stable — enterprise code registers against them; changing their shape is a breaking change for enterprise customers

When asked to create a release, invoke `/release`. The skill handles version string suggestion, pre-flight checks, running `scripts/release.sh`, and post-release verification.

---

## Pre-MR gate batch: `api-docs` addition

This repo **adds one gate** to the pre-MR gate batch defined in the user-level `~/.claude/CLAUDE.md` (`regression-check`, `security-review`, `rbac-check`, `perf-check`, `broadcast-check`, `migration-check`). The global list is unchanged; this is an addition, not a contradiction.

- **Trigger:** run `api-docs` in the same parallel batch whenever the diff changes a view, viewset, serializer, or permission file (the same trigger as `rbac-check` + `security-review`).
- **It is the one writer in the batch.** It edits `docs/api/` in the implementer's worktree. The implementer reviews those edits and commits them with the branch; the gate does not commit.
- Record it in the MR's `## Gates` section as `gate: api-docs — <N> findings`, like any other gate. `n/a` when no view, serializer, or permission file changed.
- Reverse if fewer than 30% of the next 40 `api-docs` runs from this trigger have a finding (#2684).

---

## Cost discipline — always on

Claude Code sessions on this repo run at roughly 110 M tokens per active day; the prompt cache makes that affordable only while it stays warm. Apply these by default:

- **Don't idle a live session past the 5-minute cache TTL** — a cache miss on a 1 M-token working context costs several dollars. If a task genuinely needs a longer wait, end the session and resume later rather than holding an idle prompt. When scheduling wake-ups, stay under 270s or commit to 20+ min; avoid the ~300s dead zone.
- **Brief subagents like a new colleague joining the room** — terse prompts force the subagent to re-read context the main thread already has, at full cached-read cost. Include file paths, line numbers, and the specific question. The `Explore` and `/pre-release` agents are the highest-leverage to get right because their working contexts are the largest.
- **Prefer `ToolSearch` over speculative tool calls** — deferred tools keep the tool catalogue off the hot path. Only load the schema for a tool you are actually about to call; don't pre-fetch a cluster of tool definitions "just in case".

---

## General conventions

- **Never commit or push directly to `main`** — all changes go through a feature branch and MR, no exceptions (including docs, chores, and hotfixes)
- **Never merge an MR with a failing pipeline** — the GitLab project enforces this (`only_allow_merge_if_pipeline_succeeds = true`), but do not attempt to work around it. If a pipeline fails, fix the root cause on the branch and let the pipeline re-run before merging.
- Branch naming: `feat/`, `fix/`, `docs/`, `chore/`
- Workflow for every change:
  1. `git checkout main && git pull origin main`
  2. `git checkout -b <prefix>/<short-description>`
  3. Make changes, commit, push branch
  4. Open MR targeting `main`, wait for a **green pipeline**, then merge
- Release commits also go through branches and MRs — `scripts/release.sh` handles this automatically
- **Any code change goes in a worktree or feature branch, never in the main checkout on `main`** — this includes a fix started from a question or bug report in a fresh session: before the first edit, run `scripts/wt new <issue>` (or at minimum `git checkout -b <prefix>/<name>`). `.claude/hooks/pre-tool-safety.sh` enforces it by blocking Edit/Write/NotebookEdit in a main checkout on the default branch; override a deliberate one-off by exporting `ALLOW_DEFAULT_BRANCH_EDIT=1` before launching claude. For parallel/multi-issue work, `scripts/wt` is the required path: create an isolated worktree with `scripts/wt new <issue>` (branches off latest `origin/main` into a sibling `../visiban-wt/` dir, symlinks `backend/.venv` + `frontend/node_modules`, and shares the running Docker stack via `COMPOSE_PROJECT_NAME=visiban` in a generated `.envrc`). Backend tests are isolated per worktree via a seeded `backend/.env` pointing at its own SQLite database, and frontend e2e via a `WT_E2E_PORT` `.envrc` export that `playwright.config.ts` reads — so parallel worktrees never collide on the same test data or dev-server port. `new`/`claim` also apply a `status::wip` GitLab label so parallel agents don't grab the same issue (`remove`/`prune`/`release` clear it), and `scripts/wt stash` gives each worktree its own stash slot (plain `git stash` is repo-wide). WIP cap is 10; `scripts/wt prune` removes worktrees whose branches merged and were deleted on origin, `scripts/wt remove <issue>` removes one. This prevents one session's `git checkout` from swapping the working tree under another. These human-managed, issue-named trees are distinct from Claude Code's own session-scoped `.claude/worktrees/agent-*` trees — prefer `wt` for deliberate multi-issue work. Run `scripts/wt help` for all subcommands.
- All MR descriptions and git commit messages with multi-line bodies use heredoc syntax — never inline `\n` literals
- **Every MR that resolves a tracked issue must include `Closes #NNN`** (or `Fixes #NNN` / `Resolves #NNN`) in the description body — one line per issue. Without these keywords GitLab will not auto-close the issue on merge.
- **Changelog entries use fragment files** — create a file in `changelog.d/` named `<issue-or-slug>.<type>.md` (e.g. `434.fixed.md`) instead of editing `CHANGELOG.md` directly. Valid types: `added`, `changed`, `fixed`, `security`. The CI `changelog-check` job enforces this. Fragments are assembled into `CHANGELOG.md` automatically at release time by `scripts/assemble-changelog.sh`. **Never edit `CHANGELOG.md` directly on a feature branch.**
- **Tests and docs go in the same commit as the code change** — never defer to a follow-up commit or a separate MR. A code change without its test update is incomplete and will slip through review. This applies to frontend and backend equally:
  - Frontend tests: `frontend/src/test/`
  - Backend tests: `backend/boards/tests/` (or the relevant app's `tests/` directory)
  - Documentation: `docs/` and `README.md` where applicable
- **Run the CI guard scripts locally before every push** — `scripts/pre-push-guards.sh` runs each guard (`rbac-coverage`, `broadcast-deferral`, `serializer-ts-parity`, `ws-event-reachability`, `api-compat`, `migration-numbering`, `help-link-anchors`, their `scripts/tests/*.test.sh`, and more; `--list`) whose CI trigger paths match your changed files (committed vs `origin/main`, staged, unstaged and untracked), with CI's own arguments, and prints one line per guard. These jobs only fail in CI otherwise, and each red is a full pipeline. `--all` ignores the diff. See [`docs/development/pre-push-guards.md`](docs/development/pre-push-guards.md)
- **Grep before renaming any symbol, field, or env var** — run `grep -r 'old_name' .` across the entire repo (including `.gitlab-ci.yml`, `docs/`, and all test files) before committing the rename. Missing a shadow copy in CI config or a test fixture is the most common failure class in batch commits.
- Use **US English** in all code, comments, documentation, commit messages, MR descriptions, and UI copy — e.g. "color" not "colour", "center" not "centre", "canceled" not "cancelled", "authorization" not "authorisation"
- When writing complex business logic (model methods, custom serializer behaviour, transaction sequences, permission checks), add a docstring or inline comment explaining **why** — not what the code does, but the intent or constraint behind it

---

## Documentation conventions

- Docs live in the OSS repo alongside the code — never split into a separate repo
- When writing or updating documentation, use the `docs-writer` agent (`.claude/agents/docs-writer.md`) — it covers structure, version callouts, enterprise callouts, sidebar updates, and build verification. The site is built by `docs-site/`; see `docs/maintainers/docs-site.md`

---

## Backend test conventions

### Threaded tests — always close DB connections

Any test that spawns threads which touch the Django ORM **must** call `connections.close_all()` inside the thread function before it returns:

```python
from django.db import connections as _conns

def worker():
    # ... ORM calls ...
    _conns.close_all()  # release thread-local PostgreSQL connection

t = threading.Thread(target=worker)
t.start(); t.join()
```

**Why:** Django opens a per-thread database connection on first ORM access. The test runner only knows about the main thread's connection. Thread-local connections remain open after the thread exits, causing `TransactionTestCase.teardown_databases()` to fail with `"database is being accessed by other users"` when it tries to `DROP` the test database — breaking every subsequent pipeline job. This applies to any test that uses `threading.Thread`, `concurrent.futures`, or any other concurrency primitive.

**Proving a thread waits on a lock:** use `boards.tests.lock_wait.assert_blocked_on_lock` (it reads `pg_stat_activity`), never `thread.join(<small timeout>)` plus `is_alive()`. A thread that is still alive may just be slow, and on a loaded runner that makes the test flaky (#1700).

### Leak-check sentinels — never pure digits (#2866)

A value planted to prove it never leaks (`assertNotIn(SENTINEL, response_text)`) must not be a
pure digit string. Autoincrement ids and timestamps are serialized into the same response, so
`"12345"` fails whenever a real row lands on id 12345, with no leak at all. Use a value with a
decimal point or letters (`"7319.58"`), and keep it in a module constant used for both the
planted row and the assertion.

---

### Guards — test the absent-input branch (#1075)

Every guard that branches on the presence of an input — a permission class, a permission
helper, a serializer `to_representation` or `validate*` gate, a consumer-side filter that
reads `self.context.get(...)`, `view.kwargs.get(...)`, `getattr(..., None)`, or does
`if x is not None: ...enforce...` — must **deny or raise when that input is absent**, never
pass, keep the field, or skip the check. A permission class that cannot resolve its subject
denies; a subject is never duck-typed (`getattr(obj, "board", obj)`); a caller that wants the
unfiltered output on purpose (a broadcast payload with no recipient) opts in with an explicit
context marker rather than an empty context.

**Every such guard gets a test that builds it without its input** and asserts the safe
outcome, next to the populated-case test. A suite that only ever constructs the populated
case passes whether or not the absent case is safe. Pattern:
`backend/boards/tests/test_absent_input_guards_1075.py`. The `rbac-check` and
`security-review` agents check for both.

## Suppression markers — `SUPPRESSED-UNTIL(#NNNN)`

A suppression (`pytest.mark.skip`/`skipif`/`xfail`, `eslint-disable`) is either **permanent**
(a deliberate, lasting design choice) or **temporary** (waiting on tracked work). Say which one
it is at the point of suppression:

- **Permanent** — a plain reason, no marker: `# eslint-disable-next-line react-hooks/exhaustive-deps -- setPreference is a stable useState setter`
- **Temporary** — cite the issue that would remove it: `@pytest.mark.skip(reason="SUPPRESSED-UNTIL(#1084): arm64 images unavailable")`

The marker always names a specific, already-filed GitLab issue — file the tracking issue first
if one doesn't exist yet. Never force a marker onto a suppression you're not prepared to say a
specific future event should remove.

CI's `suppressions-check` job (`scripts/check-suppression-issues.sh`) greps for the marker,
queries each cited issue's state via the GitLab API, and **fails — naming file, line, and
issue — when a cited issue is already closed.** It runs on merge requests, `main`, and
scheduled pipelines, not MR-only: the triggering event is "an issue closed," not "a commit
landed," so an MR-only job would never fire again after the marker's branch merges. See
[`docs/development/suppressions.md`](docs/development/suppressions.md) for the full contract,
scope (`frontend/src` eslint-disable + `backend/` skip/xfail, the axe `BASELINE` entries in
`frontend/e2e/a11y.spec.ts`, plus `pending_budget` entries in
`backend/nightly-load-test-baseline.json`, which fail the same way when their cited issue closes),
and the fail-open behavior on an inconclusive API lookup.

---

## Open core vs. enterprise boundary

Visiban follows an open-core model:

- **OSS repo** (`visiban/visiban`) — the fully functional core product
- **Enterprise repo** (`visiban/visiban-enterprise`) — private, mirrors OSS and adds premium features

### Guiding principle

A small team should be able to use Visiban end-to-end without needing the enterprise edition. If a feature is necessary for a single team to complete their day-to-day workflow — creating boards, managing cards, collaborating, and tracking progress — it belongs in the OSS core.

When evaluating whether a feature is OSS or enterprise, ask: **"Can a small team work together effectively without this?"**

- If **no** → it should be in the OSS core (suggest this to the user)
- If **yes** → ask a second question: **"Would a small team see this as a missing basic?"**
  - If **yes**, it is still OSS
  - If **no**, ask whether it is easy to duplicate (then it is likely OSS), and whether people would pay for it rather than build and maintain it themselves. Only a feature they would pay for is a candidate for enterprise

Enterprise features are things like: SAML, SCIM directory sync, audit logs, cross-period analytics comparison, scheduled analytics reports, forecasts across a set of boards and `ANALYTICS_EXTENSIONS` panels (per-board flow charts and per-board and per-card forecasting are OSS; see [`docs/architecture/open-core-boundary.md`](docs/architecture/open-core-boundary.md#analytics-split)), the automation operations layer (cross-board actions, required or forbidden rules and approvals, directory-driven automation, long-term execution audit export, analytics across boards), multi-tenancy, managed custom-domain portals, the branded client portal, org-enforced theme policy, and compliance tooling (legal holds, proof of deletion). Generic OIDC (Keycloak, Okta, Authentik, any OIDC-compliant IdP) is **OSS** — it uses the same `django-allauth` stack as Google/GitHub/GitLab OAuth and requires no new dependency. Automation rules at site, group and board level (durable runs included), recurring cards, Slack/Teams messages, calendar sync, email-to-card and intake forms are also **OSS** when built (ruled 2026-12-20; see [`docs/architecture/open-core-boundary.md`](docs/architecture/open-core-boundary.md#everyday-conveniences-oss)). So are OIDC just-in-time provisioning, basic per-swimlane SLA limits, IP allowlisting, automatic archive or delete, logo and color branding, and basic movement CSV export (ruled 2026-12-21; see [`docs/architecture/open-core-boundary.md`](docs/architecture/open-core-boundary.md#build-maintain-and-pay)).

### Rules

- **Never add enterprise code to the OSS repo** — enterprise features live exclusively in `visiban/visiban-enterprise`
- If a planned enterprise feature turns out to be essential for basic team workflows, flag it and suggest moving it to OSS
- OSS should expose clean extension points (settings includes, URL patterns, hook interfaces) that enterprise can plug into without modifying OSS files

---

## Licensing

- **OSS repo** — Apache 2.0. All files are covered by the root `LICENSE` file. Do not add per-file license headers to OSS files.
- **Enterprise repo** — dual-licensed:
  - Mirrored OSS files retain Apache 2.0 — never modify the root `LICENSE` file or add headers to mirrored files
  - Enterprise-specific code lives exclusively under the `enterprise/` directory and is covered by the Elastic License 2.0 (`LICENSE-ENTERPRISE`)
  - Every new file created under `enterprise/` must include this header comment at the top:
    ```
    # Copyright (c) MacroDream, LLC. Licensed under the Elastic License 2.0.
    # See LICENSE-ENTERPRISE in the repository root for details.
    ```
    Use the appropriate comment syntax for the file type (`//` for TypeScript/JavaScript, `#` for Python, etc.)
- **Never** apply the ELv2 header to files outside `enterprise/` — OSS files are Apache 2.0 only
- **Never** apply Apache 2.0 headers to files inside `enterprise/` — they are ELv2 only

## Contribution licensing

- There is no CLA (removed 2026-10-01). Contributions are accepted under Apache 2.0 inbound=outbound (license Section 5); the enterprise mirror carries them under the same terms
- The default MR template (`.gitlab/merge_request_templates/Default.md`) carries an Apache 2.0 acknowledgment checkbox instead; do not remove it
- Without a CLA, the OSS core cannot be relicensed without consent of every outside contributor — do not assume unilateral relicensing is possible for outside code

## Frontend UI conventions

See [`frontend/CLAUDE.md`](frontend/CLAUDE.md) for all frontend UI and branding rules. It is an always-loaded index: the rules that apply to almost every edit (color tokens, buttons, inputs, dropdown menus, typography, focus, motion) are there in full, and its Topic index points to the `frontend/ui-conventions/<topic>.md` file for everything else (modals, badges, cards, swimlanes, settings, charts and more). A new rule goes into its topic file, plus one index line for a new section; `frontend-claude-md-size` in CI caps the index at 64 KiB (#2681).

---

## Mirror and governance maintenance

- OSS (`visiban/visiban`) push-mirrors to enterprise (`visiban/visiban-enterprise`) automatically on every push — all branches and tags
- The mirror uses a PAT belonging to `visiban-mirror-bot` (Maintainer on enterprise) — **token expires 2027-03-10**
- OSS (`visiban/visiban`) also push-mirrors to GitHub (`github.com/visiban/visiban`) for public visibility and GHCR image publishing
  - GitHub push mirror PAT (`visiban-gitlab-mirror`): **expiry date to be recorded when token was created**
    - Scope: `repo` — used in GitLab Settings → Repository → Mirroring UI
    - Also stored as `GH_TOKEN` CI variable for the `github-release` job
  - GitHub GHCR push PAT (`visiban-ghcr-push`): **expiry date to be recorded when token was created**
    - Scope: `write:packages` — stored as `GHCR_TOKEN` in GitLab CI variables
- GitLab emails project maintainers after 3 consecutive mirror failures; ensure at least one maintainer has notifications enabled
- Enterprise-specific code lives exclusively in `enterprise/` — this directory is not present in OSS and will never be overwritten by the mirror
- Enterprise-specific dependencies (if any) belong in `enterprise/requirements.txt` / `enterprise/package.json` and must pass the same GPL license checks as OSS deps
