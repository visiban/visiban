# Every CI gate script proves it can fail
<a id="ci-gate-self-tests"></a>

Every bespoke gate script under `scripts/` ships a `--self-test` mode, and CI runs it right before the real check.

**Why it matters:** A bespoke CI gate that stops detecting anything doesn't fail. It goes **green**, permanently, and looks exactly like a codebase with no violations.

Nothing distinguishes "the check passed" from "the check is broken." This page is the house rule that closes that gap, and [Self-tested gate scripts](ci-gates-selftests.md) records which scripts follow it.

## The rule

**Every bespoke gate script under `scripts/` ships a `--self-test` mode** that constructs a
known-bad input, runs its own detection logic against it, and asserts the detection fires.
CI runs `<script> --self-test` on the same image, immediately before the real invocation. A
change that silently broke detection (a tooling upgrade, a refactor, a BusyBox-vs-GNU
behavior difference) is then caught before its verdict is trusted on that same run.

```bash
# The shape every wired gate follows, e.g. dep-scan-osv:
- sh scripts/osv-severity-gate.sh --self-test
- sh scripts/osv-severity-gate.sh osv-report.json
```

A self-test failure must hard-block regardless of the real check's own exit-code contract —
see `osv-severity-gate.sh`'s self-test, which always exits 0 (pass) or 1 (fail), never the
non-blocking `2` the real gate uses for a MEDIUM/LOW warning.

## The meta-gate: `gate-selftest-parity`

The rule doesn't enforce itself. A new script can be added to `.gitlab-ci.yml`
without a self-test, or a self-test can be written and never wired into the job that would
run it. That is exactly what happened to `migration-numbering-check` before #1093: the script had a
working `--self-test`, but the job never called it with that flag.

`scripts/check-gate-selftest-parity.sh` closes that gap. It derives its list of gate scripts
by scanning `.gitlab-ci.yml` **at run time** for every literal `scripts/<name>.(sh|py|mjs)`
reference on a non-comment line, and fails if any of them:

- has no `--self-test` mode at all, or
- has one, but no job in `.gitlab-ci.yml` invokes it with that flag.

Nothing is hardcoded. When a new bespoke script is wired into the CI file (for example
`check-suppression-issues.sh`), the parity check picks it up on the next run, with no edit to the checker. It runs as the `gate-selftest-parity` member of the folded `lint-selftests-alpine` job (`lint` stage), which runs `check-gate-selftest-parity.sh --self-test` before the real scan, like every gate it audits.

```bash
bash scripts/check-gate-selftest-parity.sh            # scan the real .gitlab-ci.yml
bash scripts/check-gate-selftest-parity.sh --self-test # prove the scanner still fires
```

**Folded self-test jobs (#2523).** Fourteen tiny `lint`-stage jobs (3-68 s of work each) used to run as separate jobs, each paying its own executor setup, image pull and runner slot. They are now members of two jobs, `lint-selftests-alpine` and `lint-selftests-python`.

Every script and `--self-test` that ran before still runs, with the same command, on the same pipelines. The member name is the old job name. A member that fails does not stop the others: each member prints a `== <old-job-name> ==` banner and its own verdict, and the job ends with `FAILED members: <names>` and a non-zero exit.

The runner is `scripts/ci-fold.sh` (sourced by the job; `sh scripts/ci-fold.sh --self-test` runs in the `ci-fold-selftest` member). Members that were MR-or-`main` only skip themselves in tag pipelines, where the old jobs never ran. `schedule-config-check` (schedule-only), `nginx-security-headers`, `renovate-config-check` and `added-files-coverage-check-self-test` (other images) stay separate jobs.

| Old job | Now |
|---|---|
| `compose-hygiene`, `sonar-scan-selftest`, `cost-ledger-selftest`, `security-deferred-verdict-selftest`, `lint:sonar-exclusions` | `lint-selftests-alpine`, same-named members |
| `gate-selftest-parity`, `image-attest-selftest`, `check-release-attestations-selftest`, `registry-keep-regex-test`, `check-chart-registry-selftest` | `lint-selftests-alpine`, same-named members (skipped in tag pipelines) |
| `mutation-score-selftest`, `fuzz-baseline-unobserved-selftest`, `nightly-load-test-selftest` | `lint-selftests-python`, same-named members |
| `release-main-pipeline-guard-selftest` | `lint-selftests-python`, same-named member (skipped in tag pipelines) |

The folded jobs run when ANY member's `changes:` would have matched, so an MR that touches one
member's inputs also runs the others (they are deterministic and take seconds). To add a tiny
self-test, add a member function and a `fold_member` line rather than a new job.

### Scope

It covers only `scripts/*.sh`, `*.py`, and `*.mjs` files referenced by literal path in
`.gitlab-ci.yml`. It does **not** reach into:

- the inline `- |` shell blocks scattered across the CI file (there's no script file to
  point `--self-test` at),
- Django management commands such as `manage.py check_migration_concurrency` (not a file
  under `scripts/`),
- scripts that `.gitlab-ci.yml` never invokes directly (e.g.
  `close-milestone-issues.sh`, a release-time helper).

Extending the meta-gate to these is future work, not assumed covered. See [Known gaps](#known-gaps-and-deferred-work).

## The escape hatch: `gate-selftest-exempt:`

Some scripts can't build a synthetic known-bad input cheaply, most often a live smoke test whose value is exercising real infrastructure. The parity check doesn't hardcode exceptions (the anti-pattern the meta-gate exists to avoid). An exempt script documents its own exemption instead, the same escape-hatch shape as `migration-check`'s `# concurrency-exempt:` comment and the OSV gate's `IgnoredVulns` entries:

```bash
# gate-selftest-exempt: <reason>
```

**Watch out:** The comment must start the line (only leading whitespace and a single `#` before the marker). Prose *describing* the marker, like this page or `check-gate-selftest-parity.sh`'s own header, is then never mistaken for a real exemption.

### Currently exempt

| Script | Why |
|---|---|
| `scripts/helm-install-drill.sh` | Live kind-cluster boot drill — a synthetic self-test would need to boot a second real cluster. |
| `scripts/helm-netpol-drill.sh` | Live Calico kind-cluster NetworkPolicy enforcement drill, same reasoning — its NEGATIVE/CONTROL pairs are the known-bad/known-good proof, against real Calico rather than a fixture. |
| `scripts/prod-compose-drill.sh` | Live Docker Compose boot drill for the production stack — a synthetic self-test would need to boot a second real stack. |
| `scripts/backup.sh`, `scripts/restore.sh` | Not gates: the operator backup and restore tools ([#2626](https://gitlab.com/visiban/visiban/-/issues/2626)). |
| `scripts/compose-upgrade-drill.sh` | Live Docker Compose upgrade drill (last GA release to HEAD, [#2463](https://gitlab.com/visiban/visiban/-/issues/2463)) — a synthetic self-test would have to boot two real releases, which is the drill. |
| `scripts/helm-upgrade-drill.sh` | Live kind-cluster `helm upgrade` drill, same reasoning and the same in-run guards, plus the HEAD pod's `migrate` init container exit code. |
| `scripts/upgrade-drill-probe.py` | Not a gate: the probe both upgrade drills pipe into a running backend container. |
| `scripts/pg-activity-watch.py` | Not a gate: a background Postgres activity reporter started by the `backend-test` jobs (#2536). |
| `scripts/drill-image.sh` | A library the five boot and upgrade drills source, not a gate. |
| `scripts/oidc_provision.py` | Provisioning against a live Keycloak Admin REST API — setup, not detection logic. |
| `scripts/oidc_smoke_test.py` | End-to-end smoke test against a live Keycloak instance — a synthetic self-test would need a mock IdP and wouldn't exercise the real risk (discovery/token-exchange/claim-mapping drift). |

**Yes, but:**

- **`scripts/helm-install-drill.sh`:** Its own NEGATIVE case (a placeholder-`SECRET_KEY` install must be rejected) already is a known-bad-input assertion, run against the real chart.
- **`scripts/prod-compose-drill.sh`:**
    - Its own NEGATIVE cases are the known-bad-input assertions, run against the real `init-prod.sh` and `docker-compose.prod.yml` instead of a fixture: a boot with the placeholder `DJANGO_SECRET_KEY` must be rejected, and `init-prod.sh` must reject a `/`-bearing `DB_PASSWORD` or `REDIS_PASSWORD` before anything boots, with the specific error message ([#1229](https://gitlab.com/visiban/visiban/-/issues/1229)). A static check also asserts `init-prod.sh` restarts nginx after its final `up -d`.
    - After readiness it also walks the first-run user journey through nginx (site-config, the SPA and a deep-link fallback, login with the bootstrapped admin password, the forced password change and re-login, board create, and a WebSocket upgrade that must return 101 on `/ws/boards/<id>/` (proves nginx forwards `Upgrade` and the origin gate passes, not WebSocket authentication), [#1364](https://gitlab.com/visiban/visiban/-/issues/1364)).
    - A broken `Upgrade` proxy header, a CORS/CSRF trusted-origin mismatch, or a first login that never completes now turns the drill red.
    - CI runs the drill as two `parallel:matrix` legs of `compose-prod-drill`, `TLS_MODE=none` (the plain-HTTP nginx template) and `TLS_MODE=selfsigned` (the HTTPS template, `nginx/app.conf.template`, where every step-8 request also sends a matching `Referer` for Django's HTTPS CSRF check and uses `curl -k`), so a regression in the HTTPS-only config turns the `selfsigned` leg red ([#2561](https://gitlab.com/visiban/visiban/-/issues/2561)). See [#1152](https://gitlab.com/visiban/visiban/-/issues/1152).
    - Step 8b stops the `valkey` service and asserts the outage contract: readiness reports HTTP 200 `degraded` (not 503), anonymous and session-authenticated REST reads still return 200; it then starts Valkey again and asserts readiness returns to `ok`, a WebSocket upgrade returns 101 and the dimension-matrix endpoint answers 200 without a backend restart.
    - The dimension-matrix status during the outage is logged, not asserted ([#1468](https://gitlab.com/visiban/visiban/-/issues/1468)).
    - On the `TLS_MODE=none` leg, step 9 seeds boards, cards, movements and an attachment, backs up with `scripts/backup.sh`, destroys every volume, boots a fresh install and restores with `scripts/restore.sh`, then asserts the counts, every attachment's bytes, the parent/child links, planned children and default child boards, and a seeded login came back; it also asserts a truncated dump is refused ([#2626](https://gitlab.com/visiban/visiban/-/issues/2626), [#1464](https://gitlab.com/visiban/visiban/-/issues/1464)).
- **`scripts/backup.sh`, `scripts/restore.sh`:** Referenced in `.gitlab-ci.yml` only as `changes:` paths. Their known-bad cases (a failed, empty, truncated or non-Visiban dump must exit non-zero and keep nothing; restore must refuse a damaged set) are `scripts/tests/backup-restore.test.sh`, run in `lint-selftests-alpine`; the live round-trip is `prod-compose-drill.sh` step 9, and `helm-structure-check.sh` section 22 keeps the chart's copies identical.
- **`scripts/compose-upgrade-drill.sh`:** Its known-bad guards are in the run: an empty seed, a `backend-init` that ran the old image, unapplied migrations, or changed counts each fail it. See [Upgrade Drills](upgrade-drills.md).
- **`scripts/upgrade-drill-probe.py`:** Listed only because the drills' `changes:` rules name it.
- **`scripts/pg-activity-watch.py`:** Listed only because the job scripts name it. Its logic is tested by `backend/boards/tests/test_pg_activity_watch_2536.py`.
- **`scripts/drill-image.sh`:**
    - It pulls the per-commit kaniko image by digest and checks its revision label and architecture, or builds locally ([#2492](https://gitlab.com/visiban/visiban/-/issues/2492)).
    - `scripts/tests/drill-image.test.sh` covers every branch against a stub `docker`: a matching image is pulled and tagged and never built, and each of these fails: another commit's image, a missing label, a tag instead of a digest, no commit to check against, an architecture mismatch, a pull failure, and an unset variable in CI where the project has a registry.
    - With no registry (`CI_REGISTRY_IMAGE` empty) the local build is taken and logged.
- **`scripts/oidc_provision.py`:** Its correctness is exercised end-to-end by `oidc_smoke_test.py`.

<a id="self-tested-today"></a>
[Self-tested gate scripts](ci-gates-selftests.md): every script with a self-test, the job that runs it and what it proves.

## What `trivy-scan` covers in the Helm chart

`trivy fs` renders a Helm chart before it scans it, and the chart's render-time guards (`templates/_validate.tpl`) reject placeholder values. Without help, trivy logs `Skipping chart ... validate.yaml` and scans no template (#1536).

The job therefore passes `--helm-values helm/ci/trivy-values.yaml`, a render-only values file (arbitrary, non-secret values; **never use it to install**). It fails if `trivy-report.json` has no result for `helm/visiban/templates/` or if the `Skipping chart` line ever reappears. Two checks mean a reworded log line can't hide a skip.

- **Scanned:** the chart's default render plus NetworkPolicies, the scheduled-job CronJobs,
  the OIDC env block and the SMTP env block (those are switched on in the values file so
  their templates render). Misconfiguration findings (for example `privileged: true`) of
  HIGH or CRITICAL severity fail the job like any other finding.
- **Not scanned:** public demo mode (`values-demo.yaml` is a different render shape that
  conflicts with the SMTP/OIDC settings above) and the other `values-*.yaml` overlays. The
  chart has no subchart tarballs since chart 0.8.0 (#1911). Add a template or a new optional resource to the
  values file when it's gated behind a flag that's off by default.

## Path containment for CLI arguments

Gate scripts that open files named on the command line or via `--root` do so through `scripts/_paths.py::resolve_within` (#1377). It canonicalizes the path (collapsing `..` and following symlinks) and only then checks it sits under an allowed root, so a symlink that leaves the tree is rejected too. A rejected path is a "cannot run" outcome (exit 2 for the rbac, ws-event and broadcast gates), never a clean result.

- `--root`-based gates (`check-rbac-coverage.py`, `check-ws-event-reachability.py`, `check-broadcast-deferral.py`) confine every read to `--root`.
- Other file arguments (`--input`, `--state`, `--declined`, `--write-state`, `--token-file`, `--budget-file`, `--check-ci-file`, `--output`, `--schema`, `--types`, `--evidence-out`) must resolve under the repository, the current directory, or the system temp directory (Python's `tempfile.gettempdir()`: `/tmp` on the Linux CI runners, `$TMPDIR` such as `/var/folders/...` on macOS, where a literal `/tmp/...` path is rejected; use `"${TMPDIR:-/tmp}/..."`).
    - `kaizen_fastpath_proposal.py --table` may also resolve under `~/.claude/`, where the global fast-path table lives; it's read only. The temp roots are trusted only on ephemeral single-tenant runners; there's no ownership check.
    - A filesystem-root working directory is never treated as a root.
- The cost ledger scripts (#2128) also accept the clone's git common dir for `cost-table.py` and `cost_ledger_lines.py` `--file` / `--ledger` / `--split` (`/wave` keeps those files in the git dir, which for a `scripts/wt` worktree is outside the checkout), and `~/.claude` or `$CLAUDE_CONFIG_DIR` for the measuring scripts' `--projects-dir`, transcript path and `est-cost.py --prices`. `cost-table.py` builds every `glab api` path from constants and integers only.
- `kaizen_gate_ledger.py` validates `--window` (1..100) and `--project` (an allowlist: `visiban/visiban` or `visiban/visiban-enterprise`) before they reach the `glab` argv.
- `check-added-files-covered.mjs` rejects a `--target-ref` that starts with `-`.

Run `python scripts/_paths.py --self-test` to exercise the helper (`..` traversal, symlink escape, filesystem-root cwd); the `rbac-coverage` job runs it.

<a id="scheduled-pipelines"></a>
<a id="changing-a-schedule"></a>
<a id="the-readme-pipeline-badge"></a>
[Scheduled pipelines](ci-gates-schedules.md): the three schedules, what red means, how to change one and the README badge.

## Known gaps and deferred work

Not every bespoke script called out when #1093 was filed got a self-test in the same pass. These are deferred deliberately, not silently:

- **`scripts/close-milestone-issues.sh`** — an action script (closes GitLab issues via
  `glab`), not a detection/gate script. Since #1904 it has a stub-`glab` test,
  `scripts/tests/close-milestone-issues.test.sh`, proving a glab failure exits nonzero
  instead of looking like an empty milestone. That test is not yet wired into
  `.gitlab-ci.yml` (wiring the remaining `scripts/tests/*.test.sh` is tracked in #2117), so
  the parity meta-gate doesn't flag it.
- **`manage.py check_migration_concurrency`** — the Django management command described in
  `docs/development/database-migrations.md`. Real detection logic with the same silent-green
  failure mode as everything else on this page, but it isn't a file under `scripts/`, so
  today's meta-gate can't point at it. Giving it a `--self-test` subcommand and extending
  the meta-gate to management commands is follow-up work, not assumed done here.
- **The ~19 inline `- |` shell blocks in `.gitlab-ci.yml`** (e.g. `changelog-check`'s
  `git merge-base` / label-lookup / path-stripping logic) are the same risk class but have no
  script file to self-test. Extracting the highest-risk ones into standalone scripts (which
  would then fall under this rule automatically) is the natural next step, evaluated
  case-by-case rather than as a single sweep.

## Why this matters here specifically

Write and test gate scripts assuming BusyBox, not GNU tools. Do not assume `pipefail` is off or on; avoid constructs whose result depends on it, unless you have verified the specific behavior you rely on.

- Several CI jobs run on `alpine:3.19`, whose `grep`/`sed` are BusyBox, not GNU: no `--exclude-dir`, and subtly different behavior under `set -o pipefail`.
- A `grep -q` short-circuit sends `SIGPIPE` upstream, which `pipefail` turns into a false pipeline failure.
    - That was found and fixed in `check-gate-selftest-parity.sh` itself while writing it; see the comment above `set -eu` in that script. `scripts/check-pipefail-grep-q.sh` (the `pipefail-grep-q` member of `lint-selftests-alpine`, #2729) now fails any `pipefail` shell script, and any `.gitlab-ci.yml` script line, that pipes any producer into `grep -q`.
    - Use `grep -q PAT <<<"$OUT"` (bash), `cmd | grep >/dev/null PAT` (no `-q`, so grep reads all input), or `case` (POSIX sh, and the only shell you can assume in an inline CI script).
    - Treat inline CI scripts as `pipefail`-on even without a `set` line: GitLab Runner may enable it for `sh` scripts when the shell supports it (BusyBox `ash` does), though the runner behavior itself was not verified against runner source. A `# pipefail-grep-q-exempt: <reason>` comment on its own line exempts the file; at the end of a line it exempts that line.
- `cmd | head -1` is the same race from the other end: `head` exits after one line, and a `cmd` that writes again afterward dies of `SIGPIPE` (status 141), which `pipefail` turns into a failed pipeline.
    - Even a few hundred bytes of `grep` output can arrive in more than one write. In an assignment under `set -e`, the failure kills the script with no message.
    - In `helm-structure-check.sh`, standalone runs of `check_spa_cache_policy` under 36-way load failed this way about 1.5% of the time (#2819). `pipefail-grep-q` rejects this shape too (#2820): a pipe into `head`, with any flags, even when guarded by `|| true`.
    - Use `cmd | sed -n '1p'` (or `sed -n '1,20p'`, or `awk 'NR<=20'`), which read all of their input, or `grep -m1 PAT <<<"$OUT"` (bash). Its escape hatch is separate from the `grep -q` one: `# pipefail-head-exempt: <reason>`, with the same file and line scope.
    - The gate is a line-based scan, not a shell parser, so a pass does not prove a script is free of these pipelines: a pipeline held in a plain quoted string (`bash -c '...'`) is not scanned, nor is one after a `case` pattern's `)` inside a quoted `$(...)`, and an `awk ... exit` or `sed q` reader is not detected. The script header lists these under "Accepted limits" (#2821). It also fails a pipe into `grep -m N`, which stops early the same way.
    - In `helm-structure-check.sh`, use its `first_line` helper (`sed -n '1p'`), which `scripts/tests/helm-structure-check.test.sh` also enforces.
- `backend-lint` already ends a line with `|| true` (on its secondary Code Quality report step, not its blocking `ruff check` line), but the shape is exactly the hazard this page exists to guard against elsewhere.
