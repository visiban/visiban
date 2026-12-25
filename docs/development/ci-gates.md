# Every CI gate script proves it can fail
<a id="ci-gate-self-tests"></a>

Every bespoke gate script under `scripts/` ships a `--self-test` mode, and CI runs it right before the real check.

**Why it matters:** A bespoke CI gate that stops detecting anything doesn't fail. It goes **green**, permanently, and looks exactly like a codebase with no violations.

Nothing distinguishes "the check passed" from "the check is broken." This page is the house rule that closes that gap, and the record of which scripts follow it.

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

## Self-tested today

| Script | CI job | Notes |
|---|---|---|
| `scripts/check-added-files-covered.mjs` | `added-files-coverage-check` (+ its own `added-files-coverage-check-self-test` job) | First adopter, predates #1093's general rule. |
| `scripts/helm-structure-check.sh` | `helm-template` | `--self-test` injects each defect class into a throwaway copy of the chart. |
| `scripts/lock-backend-requirements.sh` | `backend-lock-check` | Network-free self-test swaps in a stub `uv` and a synthetic `backend/` tree, then proves a fresh lock passes `--check`, a drifted `requirements.txt` makes `--check` exit non-zero, and an unknown argument is rejected ([#1378](https://gitlab.com/visiban/visiban/-/issues/1378)). |
| `scripts/check-migration-numbering.sh` | `migration-numbering-check` | Self-test builds a synthetic two-branch git repo and reproduces a numbering collision. |
| `scripts/osv-severity-gate.sh` | `dep-scan-osv` | Covers the block/warn/clean/fail-safe boundary with synthetic OSV-Scanner JSON. |
| `scripts/license-gate.py` | `backend-license-check`, `frontend-license-check` | #1755: a blocklist. |
| `scripts/check-trivyignore-expiry.sh` | `trivy-scan` | #1072: fails the job on a bad `.trivyignore.yaml` entry. |
| `scripts/check-issue-collision.sh` | pre-push git hook only (not a CI job — see [Known gaps](#known-gaps-and-deferred-work)) | Offline self-test against stubbed forge responses. |
| `scripts/gl-issues.sh` | not a CI job (a maintainer-side helper for `/pre-release` and `/wave`, so the parity gate doesn't reach it) | A `--self-test` that stubs `glab` on `PATH`. |
| `scripts/check-memory-index.sh` | not currently a CI job | Self-test builds a synthetic memory store. |
| `scripts/resolve-last-ga-tag.sh` | `compose-upgrade-drill`, `helm-upgrade-drill`, `script-tests` | [#2463](https://gitlab.com/visiban/visiban/-/issues/2463): `--self-test` proves pre-release tags (`-alpha`/`-beta`/`-rc`) newer than the GA are excluded, ordering is numeric (`v1.10.0` > `v1.9.3`), malformed and unprefixed tags are ignored, `git ls-remote` lines parse, and an input with no GA tag exits non-zero. |
| `scripts/pg-matrix-check.sh` | `backend-test-pg-matrix`, `backend-test-pg-matrix-nightly`, `script-tests` | [#2463](https://gitlab.com/visiban/visiban/-/issues/2463): `--self-test` covers `server_version_num` to major (`150004` to 15), the rotating pytest-split group, a rejected out-of-range `PG_TEST_GROUP`, and the `PG_TEST_MARKERS` default (`not slow`) and its empty full-suite override (per-push legs run `-m "not slow"`; the nightly runs everything, #3156). |
| `scripts/ci-fold.sh` | `lint-selftests-alpine` (`ci-fold-selftest` member) | #2523: the runner the folded self-test jobs source. |
| `scripts/check-help-link-anchors.py` | `help-link-anchors` | #2591: `--self-test` runs against a throwaway docs tree. |
| `scripts/check-frontend-claude-md.py` | `frontend-claude-md-size` | [#2681](https://gitlab.com/visiban/visiban/-/issues/2681): caps the always-loaded `frontend/CLAUDE.md` index at 64 KiB and its index lines at 300 characters, and fails on an index line whose topic file or section is missing or a `frontend/ui-conventions/` section with no index line. |
| `scripts/check-gate-selftest-parity.sh` | `gate-selftest-parity` (member of `lint-selftests-alpine`) | The meta-gate itself — see above. |
| `scripts/check-pipefail-grep-q.sh` | `pipefail-grep-q` (member of `lint-selftests-alpine`) | Fails a pipe into `grep -q` or `head` under `pipefail`. |
| `scripts/check-changelog-markup.sh` | `changelog-check` (runs before the job's skips, so a `no-changelog` label or a docs-only MR does not bypass it) | Refuses bare HTML in the changelog text (#2991). |
| `scripts/check-skill-positionals.sh` | `skill-positionals` (member of `lint-selftests-alpine`) | Refuses a dollar sign followed by a digit in skill and command files. |
| `scripts/check-script-tests-wired.sh` | `script-tests` | Self-test plants a test file only mentioned in a comment, a reasonless allowlist entry, a wired-but-allowlisted file and a stale entry. |
| `scripts/check-ci-retry.sh` | `script-tests` | #2462: fails any `retry:` that could retry a script failure. |
| `scripts/check-ci-poison-list.sh` | `script-tests` | #2461: fails on an unpoisoned, unexempted `*_TOKEN` variable. |
| `scripts/ci-api-canary.py` | `script-tests`, `script-tests-glibc`, and every job below that runs `scripts/ci-hermetic-run.sh` | #2461: loopback listener that answers every API request with `200 []` and logs it; the job fails if any test reached the API with inherited CI variables. |
| `scripts/ci-hermetic-run.sh` | `script-tests`, `script-tests-glibc`, `cost-ledger-selftest` (member of `lint-selftests-alpine`), `security-deferred-verdict-selftest` (member of `lint-selftests-alpine`), `api-compat-check`, `rbac-coverage`, `suppressions-check`, `cost-record-gaps`, `registry-keep-regex-test` (member of `lint-selftests-alpine`) | #2461: runs one CI-script test command hermetically. |
| `scripts/main-red-guard.py` | `main-red-guard` (MR pipelines) | #2460: fails an MR while the latest finished `main` push pipeline is red, unless the MR carries `main-fix`; fails open on API trouble. |
| `scripts/main-red-tripwire.py` | `main-red-tripwire` (`.post` stage of `main` push pipelines) | #2460: opens, comments on or closes the single `main is red` issue. |
| `scripts/check-nginx-security-headers.sh` | `nginx-security-headers` | Self-test mutates copies of the two nginx templates. |
| `scripts/check-compose-image-pins.sh` | `compose-hygiene` (member of `lint-selftests-alpine`) | Self-test plants an untagged image, an explicit `:latest`, a ported-registry reference (`host:5000/img`, whose colon must not read as a tag separator), and a first-party `${VAR}` reference that must NOT be reported. |
| `scripts/check-compose-project-names.sh` | `compose-hygiene` (member of `lint-selftests-alpine`) | Self-test plants a missing `name:`, a duplicate name, a `${VAR:-default}` colliding on its *default* (the exact shape of the original defect), and an overlay that wrongly declares a name. |
| `scripts/check-compose-dev-bind.sh` | `compose-hygiene` (member of `lint-selftests-alpine`) | #3350: development service ports listen on loopback by default. Self-test plants a port with no bind address, a non-loopback default, two port forms the script can't read, a file with no port and a missing file. |
| `scripts/check-docs-version-accuracy.sh` | `docs-version-accuracy` (MRs, `main`, and tag pipelines) | Self-test plants stale version claims and pins. |
| `scripts/resolve-docs-version.sh` | `docs-build`, in its first step `docs-site/scripts/release-lookup.mjs` (`DOCS_RELEASED_ONLY` on `main`) | Resolves and v-prefix-normalizes the release version. |
| `scripts/classify-release-tag.sh` | `backend-manifest` and `frontend-manifest` (each runs the self-test independently — the two jobs have no `needs:` on each other and run in parallel, so a self-test in only one would let the other race ahead unguarded) | Single source of truth for whether a release tag is stable or pre-release. |
| `scripts/extract-release-notes.sh` | `security-deferred-verdict-selftest` (member of `lint-selftests-alpine`) (same job as the release.sh self-test; its path list includes this script, so an edit to it alone runs it) | Prints the dated `## [X.Y.Z]` CHANGELOG section for the `github-release` job (#1995), so the GitHub Release body carries the same roll-up summary and notes as the GitLab Release. |
| `scripts/cap-release-notes.sh` | `security-deferred-verdict-selftest` (member of `lint-selftests-alpine`) (same job as the release.sh self-test; its path list includes this script) | Caps the `github-release` job's body under GitHub's 125,000-character Release limit (#2537). |
| `scripts/check-latest-tag-stability.sh` | `latest-tag-stability-check` (release tags, `needs: [backend-manifest, frontend-manifest]`) | Fails the tag pipeline if a `:latest` image is not the newest stable release. |
| `scripts/check-rbac-coverage.py` | `rbac-coverage` | A 50-case self-test over a synthetic view tree. |
| `scripts/check-api-compat.py` | `api-compat-check` | Diffs the OpenAPI schema and the env var names `settings.py` reads against the last GA baseline, v1.2.0 since #2101 (#1667). |
| `scripts/security-deferred-verdict.sh` | `security-deferred-verdict-selftest` (member of `lint-selftests-alpine`) | Accepted-risk verdict for `security::deferred` issues. |
| `scripts/check-security-deferred.sh` | `security-deferred-verdict-selftest` (member of `lint-selftests-alpine`) | The single query-and-loop implementation behind `/pre-release` Step 1.5 and `scripts/release.sh`: lists every open `security::deferred` issue in **any** milestone and runs the verdict script on each (#1520). |
| `scripts/check-broadcast-deferral.py` | `broadcast-deferral` | 9-case self-test: a write that broadcasts nothing, a broadcast outside `on_commit`, a commit hook holding an ORM instance, an emit in a loop, and a stale entry in each recorded-exception table. |
| `scripts/check-release-images.sh` | `check-release-images` (scheduled pipelines only) | A 19-check self-test guards released images (#1074). |
| `scripts/check-release-attestations.sh` | `check-release-attestations` (Nightly schedule only: `CVE_SCAN=true`); its `--self-test` also runs on MRs via `check-release-attestations-selftest` (member of `lint-selftests-alpine`) (MRs touching the script, `docs/administration/image-verification.md` or `.gitlab-ci.yml`; also `main`) | #1542: checks that released images keep their cosign tags. |
| `scripts/check-chart-registry.sh` | `check-chart-registry` (scheduled pipelines, except the Sonar nightly); `--self-test` also runs on MRs via `check-chart-registry-selftest` (member of `lint-selftests-alpine`); `--candidate` runs inside `helm-publish` before `helm push` | #1155: checks the chart registry for a plain version that outranks pre-releases. |
| `scripts/docker-push-retry.sh` | sourced in the `script:` of `backend-docker-push-arm64` / `frontend-docker-push-arm64`; self-test runs in `arm64-runner-preflight` (release tags) | Bounded retry around `docker push` for the persistent arm64 shell runner (#1205, ported from TruePPM). |
| `scripts/attest-image-sbom.sh` | `backend-image-attest` / `frontend-image-attest` (release tags, after `*-manifest`), `image-attest-backfill` (manual, `main`), and `image-attest-selftest` (member of `lint-selftests-alpine`) (MRs touching the script, `docs/administration/image-verification.md` or `.gitlab-ci.yml`; also `main`) | Signs each released image and attests its SBOM (#1153). |
| `scripts/check-pipeline-schedules.sh` | `schedule-config-check` (scheduled pipelines only) | #1213: `nightly-load-test`'s GitLab pipeline schedule was never configured, and nothing asserted it existed — same failure shape as `check-release-images`. |
| `scripts/check_mutation_score.py` | `mutation-score-selftest` (member of `lint-selftests-python`) (MRs touching the script, the CI file or any `backend/**/*.py`; also main) and `backend-mutation-report` (the Weekly mutation testing schedule only, with `MUTATION_TEST=true`) | #1384: exports, merges and judges the mutmut results. |
| `backend/mutmut_config.py` | `mutation-score-selftest` (member of `lint-selftests-python`) (`self-test --ci-file .gitlab-ci.yml`; MRs touching the CI file or any `backend/**/*.py`; also main) | #1384: the mutation target table (`TARGETS`) self-test. |
| `scripts/fuzz_deep_file_issue.py` | `backend-schema-fuzz-deep` (Nightly schedule only) | #1383: the deep fuzz job is `allow_failure: true`, so a finding shows as a yellow job in a green pipeline and emails nobody. |
| `scripts/fuzz_partitions.py` | each `backend-schema-fuzz` shard (`parallel: matrix:` on `FUZZ_SHARD`), before the fuzz | #2521: checks the path partitions of the MR fuzz job. |
| `scripts/resolve_fuzz_seed.py` | `backend-schema-fuzz` (each shard, and, via the shared `.backend-schema-fuzz-base` template, the deep nightly and `backend-schema-fuzz-git-lens`) | #1207: picks the fuzz seed. |
| `scripts/sonar-scan.sh` | `sonar-scan-selftest` (member of `lint-selftests-alpine`) (MRs touching the script, `sonar-project.properties`, or CI file; also main) | #1370: the rewrites that make SonarCloud resolve backend/frontend coverage paths; a regression silently reads 0.0%. |
| `scripts/sonar-open-issues.sh` | `sonar-open-issues-selftest` (member of `lint-selftests-alpine`) (MRs touching the script or the CI file; also main) | #2528: lists open SonarCloud BUG/VULNERABILITY findings and TO_REVIEW hotspots on the files a branch touches, for `completeness-check`. |
| `scripts/check-sonar-exclusions.sh` | `lint:sonar-exclusions` (member of `lint-selftests-alpine`) (MRs touching `sonar-project.properties`, the script, or the CI file; also main) | #1380: fails a dead or drifted exclusion glob. |
| `scripts/cost-ledger`, `scripts/cost_ledger_lines.py`, `scripts/subagent-tokens.py`, `scripts/orchestrator-tokens.py`, `scripts/est-cost.py`, `scripts/cost-table.py`, `scripts/post-mr-cost.py`, `scripts/kaizen_gate_ledger.py` | `cost-ledger-selftest` (member of `lint-selftests-alpine`) (MRs touching any of them, `scripts/lib/transcript_usage.py`, `scripts/_paths.py`, the kaizen fixtures, `.claude/cost-ledger.json`, `.claude/model-prices.json`, the golden fixture or the CI file; also main) | #2128: self-tests for the MR [cost ledger](cost-ledger.md). |
| `scripts/cost-record-gaps.py`, `scripts/lib/forge_http.py` | `cost-record-gaps` (schedules: self-test then the live report; MRs touching either, its fixture or the CI file: self-test only; `allow_failure`) | #3152: report-only list of MRs with no cost record. |
| `scripts/wait-for-main-pipeline.py` | `release-main-pipeline-guard` (release tags; on `main` it runs the self-test and `--check-ci-file`, then exits) and `release-main-pipeline-guard-selftest` (member of `lint-selftests-python`) (MRs touching the script, `scripts/_paths.py`, or the CI file; also main) | #1154: refuses a tag unless its `main` pipeline is green. |

**Yes, but:**

- **`scripts/helm-structure-check.sh`:**
    - Each fixture (and the undamaged-chart control) runs as its own worker process through an `xargs -P` pool sized to the CPU count, so the self-test no longer takes the sum of its fixtures (#2420); `SELF_TEST_JOBS=N` overrides the count (`1` is serial), and a worker that dies without reporting counts as a failure. Results print in fixture order.
    - Each fixture names the check section(s) that must catch its defect, and only those run against the damaged chart (#2493), so a case no longer pays for the whole check (~303 s of `helm-template` before).
    - Every named section must reject the damage on its own; a fixture naming no section or a section `run_all_checks` does not run FAILS rather than skips. The control still runs every section.
    - `scripts/tests/helm-structure-check.test.sh` (run in `helm-template`) covers the selection, including the unknown-section path. Its cases are independent, so they too run through a bounded `xargs -P` pool (`TEST_JOBS=N` overrides the CPU count; `1` is serial) with results printed in definition order and a worker that dies without a verdict counting as a failure (#2522).
    - The two full-check cases (the control and the standalone-sabotage control) are queued first, so the file takes about as long as its slowest case instead of the sum (~156 s serial, ~57 s on an 18-core Mac).
    - The `control` pass case is kept because it is the only pass-direction proof of the control through this file; `--self-test` proves the same in the same job.
    - The control's "each section passes alone" step also runs its sections concurrently (bounded by the same CPU count, each with a private `RUN_TMP`; a section that dies without a verdict counts as failed), so the `--self-test` floor is the whole-check run plus the slowest section rather than their sum (~125 s before, ~61 s on the same Mac) (#2522).
    - `--lint-tmp` (run in the same job, #1427) rejects any hardcoded `/tmp` or `/var/tmp` path in the script and in `scripts/helm-install-drill.sh` (#1646), which must use their per-run `$RUN_TMP` directory.
- **`scripts/check-migration-numbering.sh`:** Wiring the invocation into the job was itself a #1093 fix — the script had the mode, the job just never called it.
- **`scripts/osv-severity-gate.sh`:** Full 11-case regression suite lives in `scripts/tests/osv-severity-gate.test.sh`; the in-script self-test is the smaller, CI-wired proof.
- **`scripts/license-gate.py`:**
    - It blocks GPL, AGPL, SSPL, BUSL, any license containing the word "proprietary", and empty or unknown values; any other lone string passes, such as `Commercial` or `CC-BY-NC-4.0`. An `OR` passes only through a recognized license.
    - It allows LGPL and MPL, and fails on an unreadable or empty report, or a report path outside the allowed directories.
- **`scripts/check-trivyignore-expiry.sh`:**
    - #1072: fails the job when a `.trivyignore.yaml` entry is expired, has no valid `expired_at`, has no `#NNNN` reference, doesn't start with `- id:`, or is dated more than 366 days out (trivy alone just stops honoring an expired entry).
    - `--self-test` run in the job before the real check: a valid file and a date exactly 366 days out are accepted; expired, missing date, missing issue reference, `- paths:`-first entry, flow-style entry, a comment-only `#NNNN`, a date more than 366 days out, and a malformed entry in a second section must each be rejected.
    - Wider regression suite in `scripts/tests/check-trivyignore-expiry.test.sh` (not run in CI).
- **`scripts/gl-issues.sh`:** #1901: `--self-test` stubs `glab` on `PATH` and covers a failing `glab`, a missing `glab`, an HTTP-error object, a non-JSON body, an empty value (an unset `$WORKING_RELEASE` must not widen the query), an unknown milestone title, `&` and space URL-encoding, and the happy path. Fails closed so an empty result always means "no issues".
- **`scripts/pg-matrix-check.sh`:**
    - The real run fails when the service is not the expected major. The MR and `main` `backend-test-pg-matrix` legs are blocking ([#2481](https://gitlab.com/visiban/visiban/-/issues/2481)); the nightly variant stays advisory.
    - A failed `backend-test-pg-matrix` main leg on a release commit also refuses the release tag: `release-main-pipeline-guard` treats any failed job on that pipeline as blocking, and that is intentional while 15–18 is the documented support range.
- **`scripts/ci-fold.sh`:** Self-test proves a failing member does not stop later ones and is named in the summary, a member stops at its first failing command, an all-green run passes, and a member marked not-on-tag is skipped when `CI_COMMIT_TAG` is set.
- **`scripts/check-help-link-anchors.py`:** #2591: `--self-test` builds a throwaway docs tree and proves a missing anchor (named by topic key, path and anchor), a missing page, and an unparseable registry each fail, a heading inside a code fence is not an anchor, and the Concepts reverse check only warns. See [Help link anchors](help-link-anchors.md).
- **`scripts/check-frontend-claude-md.py`:** `--self-test` covers each of those, a fenced `## ` line that is not a section, and the `--lossless <old-file>` move proof: a verbatim move passes (a relative link rebased one level deeper counts as unchanged) and a dropped, reworded or missing-heading line fails.
- **`scripts/check-pipefail-grep-q.sh`:**
    - Any producer (`echo`, `printf`, a command, `{ ...; }`, a pipeline continued by `\` or a trailing `|`, `|&`) piped into `grep -q`, `egrep -q` or `fgrep -q` under `pipefail` (SIGPIPE race, #2729); quoted text is blanked first, so `grep -E 'a|b' -q` is still one grep.
    - Also a pipe into `head`, with any flags, even when guarded by `|| true` (#2820). A `$(...)` inside double quotes is scanned on the line that opens the quote; a pipeline in a plain quoted string (`bash -c '...'`) is not.
    - The scan is line-based and has known misses (#2821). Scans every tracked `*.sh` plus `scripts/wt` that sets `pipefail` (a `set` line or the shebang), and every script line of `.gitlab-ci.yml` and `.gitlab/**/*.yml`, which always run under `pipefail`; also asserts the real tree is clean.
- **`scripts/check-changelog-markup.sh`:**
    - A bare HTML tag such as `<title>` in `changelog.d/*.md` or `CHANGELOG.md`, outside a code span or fenced block (#2991). The text ships verbatim as the GitLab Release body, and GitLab reads the tag as HTML: a `<title>` swallowed the rest of the `v1.3.0-alpha.2` Release page.
    - Wrap the placeholder in backticks. An HTML comment opener (`<!--`) is refused too, since GitLab hides the text after it.
    - Autolinks (`<https://...>`, `<a@b.c>`) and a `<` before a space or digit are allowed. Line-based: a tag split across two lines is not seen, and a tag inside a double-backtick span or an indented code block is flagged (use single backticks).
    - Fails when it finds nothing to scan; also asserts the real tree is clean. Runs under busybox awk on alpine.
- **`scripts/check-skill-positionals.sh`:**
    - A dollar sign followed by a digit anywhere in `.claude/skills/**/SKILL.md` or `.claude/commands/**/*.md`: Claude Code replaces it with the invocation's argument words (#2813), code fences included. Move shell or awk logic into `scripts/`, use named variables, and write prices as `USD 5`.
    - Fails when it finds nothing to scan; also asserts the real tree is clean.
- **`scripts/check-script-tests-wired.sh`:** Fails when a `scripts/tests/*.test.sh` is neither run by a non-comment `bash scripts/tests/<name>` line in `.gitlab-ci.yml` nor listed in `scripts/tests/unwired-allowlist.txt` with a reason (#2117). The `script-tests` job also runs the tests that have no gate job of their own.
- **`scripts/check-ci-retry.sh`:**
    - #2462: parses `.gitlab-ci.yml` as YAML (PyYAML, `py3-yaml` in the job; anchors and `<<:` merges resolved) and fails when any `retry:` could retry a script failure: a `when:` naming `script_failure`, `unknown_failure` or `always`. A nonzero `retry: N` or a retry mapping without `when:` (GitLab then retries every failure class).
    - An unresolvable `!reference` retry. Or a `default:` without an infrastructure-only `when:` list.
    - `retry: 0` passes. Exits 3 when no Python with PyYAML is found.
    - Self-test covers each failing shape (block, inline, alias, merge, `!reference`, empty `when:`, default without `when:`), the passing shapes (`retry: 0`, `{max: 0}`, an alias to a safe mapping, unrelated mentions) and the real file.
- **`scripts/check-ci-poison-list.sh`:**
    - #2461: fails when `.gitlab-ci.yml` or a script under `scripts/` (not `scripts/tests/` fixtures, the poison/canary files or itself) references a `*_TOKEN` variable that `scripts/ci-poison-env.sh` neither poisons nor exempts with a reason; several tokens (`GH_TOKEN`, `KAIZEN_API_TOKEN`, ...) are read only inside a script.
    - Self-test plants a listed token, an exempted token, a new unlisted token (must fail), a comment-only mention (must pass), and a token named only in a script (must fail) next to a `tests/` fixture and a skipped file (must pass).
    - `ci-poison-env.sh` itself is a sourced env file and carries `gate-selftest-exempt:`; `scripts/tests/ci-poison-env.test.sh` covers it under every POSIX shell available, because `script-tests` sources it with busybox `sh`.
- **`scripts/ci-api-canary.py`:** `--self-test` starts it, checks a clean log passes, a logged request fails and a missing log errors; `scripts/tests/ci-api-canary.test.sh` also replays the #2412 regression (the `env -u` scrub reverted in `resolve-docs-version.test.sh`) and requires the canary to flag it.
- **`scripts/ci-hermetic-run.sh`:**
    - #2461: runs one CI-script test command hermetically: in a child shell it sources `scripts/ci-poison-env.sh`, starts the canary, runs the command, and fails the line if the command reached the API with inherited variables (otherwise it passes the command's exit status through). Every `scripts/tests/*.test.sh` invocation in `.gitlab-ci.yml` goes through it (`ci-api-canary.test.sh` excepted, it runs its own listener).
    - Only the wrapped command is poisoned, so a job's real step (`check-suppression-issues.sh` against the live API, for example) keeps its real variables. POSIX `sh` for busybox; carries `gate-selftest-exempt:` (a wrapper, not a gate); `scripts/tests/ci-hermetic-run.test.sh` covers poisoning, exit-status pass-through, a flagged API call, and an unchanged caller environment under every POSIX shell found.
- **`scripts/main-red-guard.py`:** `--self-test` (run in `script-tests`) covers a red latest pipeline, the `main-fix` label (including live label reads and look-alike names), a green latest pipeline ignoring older red, and the fail-open paths (no finished pipeline, empty list, API error, failed pipeline with no blocking job).
- **`scripts/main-red-tripwire.py`:** `--self-test` (run in `script-tests`) covers red with none/one open issue, a non-exact title, green closing, green with none open, a still-running job blocking the close, its own job being ignored, and a refused write failing open loudly.
- **`scripts/check-nginx-security-headers.sh`:**
    - Self-test mutates copies of the two nginx templates: an `add_header` in a location of either template (block and one-line forms), the CSP removed from either, `always` dropped, X-Frame-Options weakened in one, CSP drift between the two and the HSTS placeholder removed must each fail; a location that re-declares the full set must pass. It also fails a fixture Dockerfile or Compose file whose nginx tag differs from the job image; the static step compares both frontend Dockerfiles and `docker-compose.prod.yml` (#3409).
    - The same job also runs `--runtime`, which boots each template and the frontend image's default config in the nginx image `frontend/Dockerfile` ships against a stub upstream, asserts status and headers per path, and ends with its own negative control (a location `add_header` on `/api/` must be detected) (#1073).
- **`scripts/check-docs-version-accuracy.sh`:** Self-test plants a stale "Coming in" claim naming the just-released version, the same in `README.md`, an RC banner on a GA version, a wrong banner version, stale `APP_VERSION=` / README image pins, and a tag that disagrees with `frontend/package.json`; it must spare a "Coming in" claim for a future version and a "new in" label. See the [release checklist](../maintainers/index.md#release-checklist).
- **`scripts/resolve-docs-version.sh`:**
    - Resolves and v-prefix-normalizes the release version from `DOCS_VERSION` / `CI_COMMIT_TAG` / `.env.example`'s `APP_VERSION=`, unconditionally across all three sources. `#1270`: a single manually-typed `DOCS_VERSION` missing the `v` prefix created a duplicate unprefixed version entry that mike/verspec's loose-version sort ranked above every real version in mike's docs dropdown (mike was retired in #2019), undetected for months.
    - `--require-tag` (#1997): when the version came only from the `.env.example` fallback (a push to `main`), exit 3 unless that tag exists on origin (exit 4, a failed job, when the lookup itself fails), so the release merge's `main` pipeline leaves that version out of the docs build: it cannot publish a release's docs before the tag exists, or outside `release-main-pipeline-guard`.
    - The tag pipeline publishes them. `#2398`: it also requires the tag pipeline's `release-main-pipeline-guard` job (newest pipeline for the tag, read with `GITLAB_API_TOKEN`; `CI_JOB_TOKEN` cannot list pipelines) to be `success`, otherwise exit 5 (skip: refused, running, pending or missing) or exit 4 (lookup failed, fail closed), so a refused release's tag cannot publish docs from `main`.
    - Two versions are looked up, once, before the job installs its dependencies: the newest in `docs-site/docs-versions.mjs` (older ones are published already) and the one `.env.example` names.
    - A `main` build that left the newest version out does not publish at all (`pages` exits 3, `docs-site/scripts/publish-decision.mjs`), so it cannot roll `/` back; neither does a `main` build whose `.env.example` names an unpublished release (a patch or pre-release merge), so its install pins do not go live early. The tag pipeline publishes.
    - The test hooks `TAG_LOOKUP_CMD` and `GUARD_STATUS_CMD` are honored only inside `--self-test`. Docs edits on `main` for an already-tagged, guard-passed version still publish.
    - Self-test plus a regression suite in `scripts/tests/resolve-docs-version.test.sh`.
- **`scripts/classify-release-tag.sh`:**
    - Single source of truth for whether a release tag is stable (gets the `:latest`/`:MAJOR.MINOR` registry aliases) or pre-release (gets neither). `github-release` also calls it (no self-test of its own; it runs after both manifest jobs) so the GitHub Release `--prerelease` badge uses the same classification — any tag that isn't strictly `vX.Y.Z` is a pre-release (#1410).
    - A 2026-10 incident: the stable-vs-pre-release regex used to gate `:MAJOR.MINOR` alone while the alias list defaulted to including `:latest` unconditionally, so every alpha/beta/rc tag silently re-pointed `backend:latest`/`frontend:latest` at that pre-release build, on both registries, for about three days before anyone noticed — the second time this exact duplicated-regex shape has bitten this file (cf. `resolve-docs-version.sh` above, #1270). 13-case self-test, including the exact alpha/beta/rc shapes `scripts/release.sh` produces and several malformed/partial tags that must not be misread as stable.
- **`scripts/extract-release-notes.sh`:**
    - Shared with `release.sh --self-test`, which runs it end to end against a rotated fixture. Self-test: builds a changelog with a summary, categories, a `---` divider and a following section, and asserts the extractor returns exactly the dated section (an unknown version returns nothing).
    - Runs under busybox sh on alpine.
- **`scripts/cap-release-notes.sh`:**
    - Under the cap the notes pass through unchanged. Over it, the roll-up summary, every heading and all of `### Security` stay whole; `### Added`, `### Changed` and `### Fixed` keep a whole-entry prefix, and each cut category says how many entries were left out and links the full notes on the GitLab Release.
    - If the kept-whole part alone is over the cap, the body is a pointer to the GitLab Release. Self-test: pass-through at the cap, the over-cap cut (size, kept lines, in-order prefix, counts, links), multi-line entries kept or dropped whole, the pointer fallback, and refused arguments.
    - `release.sh --self-test` checks the job pipes its notes through it. Runs under busybox sh on alpine.
- **`scripts/check-latest-tag-stability.sh`:**
    - Fails the tag pipeline itself if `backend:latest`/`frontend:latest` on either registry doesn't match the newest STABLE release's digest — the automatic version of the manual check that caught the incident above. "Stable" is resolved via `classify-release-tag.sh`, never re-implemented, so this can't drift out of sync with the jobs it's checking. 10-case self-test over a stubbed `DIGEST_PROBE`, including the resolver correctly skipping a newer-but-pre-release tag and reproducing the actual incident shape (one registry's `:latest` drifted, the other healthy).
    - `scripts/release.sh` also runs this same check read-only **before** it branches or tags (`check_latest_not_drifted`), so drift that predates the cut stops the release instead of turning the tag pipeline red afterward. Only a reported `MISMATCH` blocks; an unreachable registry or missing `crane`/`docker buildx` warns and continues, and `RELEASE_SKIP_LATEST_CHECK=1` bypasses it.
    - See [Container image retention](../administration/container-image-retention.md).
- **`scripts/check-rbac-coverage.py`:**
    - 50-case self-test over a synthetic view tree: a dropped auth gate, a missing role gate, a write that never resolves a role, an unscoped board-child lookup
        - a raw membership lookup, a non-role helper or `role=` keyword standing in for a role gate, an emptied role helper, a mixin write with no gate
        - a comparison on a request-body or target row's role, the ownership exception, a discarded returned denial or predicate answer, or a caller role name rebound to a body value, standing in for the caller's gate (#2116)
        - a `raise` that is not on the branch a helper's comparison decides (#2166), and a stale entry in each recorded-exception table.
    - `scripts/tests/check-rbac-coverage.test.sh` then runs the exit codes against the real view tree in the same job. See [RBAC and broadcast gates](rbac-and-broadcast-gates.md).
- **`scripts/check-api-compat.py`:** Self-test covers removal, type change, a map value (`additionalProperties`) change, required-ness change, addition, allow-listed removal, stale entry, a new finding under an already allow-listed operation (must fail), and the experimental-operation cases (skip, strip, dead or malformed entry). See [API compatibility gate](api-compat-gate.md).
- **`scripts/security-deferred-verdict.sh`:** Runs on alpine busybox in CI and on BSD/GNU awk locally. See [Deferred security follow-ups](../maintainers/security-deferred-label.md) ([#1521](https://gitlab.com/visiban/visiban/-/issues/1521)).
- **`scripts/check-security-deferred.sh`:**
    - `release.sh` runs it **before** it branches or tags (`check_security_deferred_clear`) for **GA tags only** — pre-releases aren't gated and `/pre-release full` still runs it — because `/pre-release full` runs about a sprint earlier. Unlike the `:latest` guard it fails **closed**: a missing `glab`/`jq`, an API error or a non-array response blocks, since no later job backstops it.
    - `RELEASE_SKIP_SECURITY_DEFERRED_CHECK=1` bypasses it, still printing the open-issue list to stderr as a trace.
    - Test-only overrides (`GLAB`, `PROJECT`, `TODAY`, `CAP`, `VERDICT_SCRIPT`, and `release.sh`'s `SECURITY_DEFERRED_SCRIPT`) are honored only under `--self-test`, so a stale exported `TODAY` can't rescue an expired note. 15-case self-test over a stubbed `glab`: closed-, later- and no-milestone issues block, the query carries no `milestone=` filter, accepted/expired/system-note handling, and each fail-closed path. See [Deferred security follow-ups](../maintainers/security-deferred-label.md).
- **`scripts/check-broadcast-deferral.py`:** It also scans writes in mixin classes, not just viewset bodies.
- **`scripts/check-release-images.sh`:**
    - Ported from TruePPM's beta-readiness incident #0 (#1074): a registry cleanup policy with no keep-regex deleted a released image days after it shipped, with no commit to review and no job that went red on its own. 19-check self-test over stubbed `RELEASE_IMAGE_PROBE` / `RELEASE_ARCH_PROBE` — both registries missing, one registry healthy, both healthy, a present tag whose manifest silently dropped `arm64` (#1197), a manifest that can't be read (reported `PROBE-ERROR`, not `ARCH-MISSING`), an explicit empty `RELEASE_REGISTRIES` override, no resolvable `v*` tag, and `ACCEPTED_GAPS` skipping only the named reference.
    - Unlike `osv-severity-gate.sh`, there's no separate `scripts/tests/` regression file — the in-script self-test already exercises every branch of the (small) decision logic, so a second copy of the same fixtures would just be duplicate maintenance. See [Container image retention](../administration/container-image-retention.md).
- **`scripts/check-release-attestations.sh`:**
    - #1542, follow-up from #1153. `check-release-images` proves a released image exists, not that its cosign `.sig` / `.att` tags do, so a registry sweep or manual delete of them turns nothing red (the GitLab registry's policy swept them ~90 days after a release until #1541's keep-regex went live).
    - For the newest `ATTEST_CHECK_COUNT` `v*` tags (default 3) cut after image signing shipped, on both registries and both images, it runs `cosign verify` on the index and each platform digest, and `cosign verify-attestation --type cyclonedx` on each platform digest, with the tag-only identity from [Verifying release images](../administration/image-verification.md).
    - **Scope:** a tag is in scope only when the `.gitlab-ci.yml` at that tag defines every job in `ATTEST_SIGNING_JOBS` (`backend-image-attest` and `frontend-image-attest`), i.e. its own release pipeline signed it.
    - Older releases were never signed, so there is nothing of theirs that could have been swept; the job lists them as `not checked` (#1606: the first nightly checked the three pre-#1153 `v1.2.0-alpha.*` tags and reported all 60 of their digests unsigned).
    - **Ancestry decides** whether an unsigned tag is pre-signing, not version order: a tag without those jobs that descends from a release that had them fails rather than being skipped.
    - That covers signing dropped from one release and restored in the next, and a patch on an older release line branched from a signed release, both of which sort below a signed tag. A tag that doesn't resolve to a commit, or whose ancestry `git merge-base` can't read, fails.
    - A shallow clone fails too, and anything other than a literal `false` from `git rev-parse --is-shallow-repository` counts as shallow (the job sets `GIT_DEPTH: "0"` and unshallows a reused build directory before fetching tags). The self-test asserts the repo's own `.gitlab-ci.yml` still defines the jobs, so renaming them can't quietly empty the check.
    - Until the first release after #1153 is cut, the job prints `no release has been cut since image signing shipped` and exits 0. **Overrides:** a tag listed in `ATTEST_BACKFILLED_TAGS` (empty by default) is brought into scope even if it predates signing, and uses the main-or-tag identity instead; nothing else is ever widened.
    - `ATTEST_TAGS` names tags explicitly and bypasses the signing-era filter. The job isn't `allow_failure`. cosign is the `.cosign-pin` version shared with `image-attest` and `helm-publish`.
    - **Self-test:** 42 checks over stubbed `crane` / `cosign` (the stub cosign rejects any issuer other than `https://gitlab.com` and any `--type` other than `cyclonedx`; the real entry point also runs as a subprocess to pin its exit codes 0, 1 and 2).
    - Cases: all good, cosign verifying but returning zero attestations (must fail), an attestation whose in-toto subject is another digest
        - deleted `.att`, deleted `.sig`, a missing image, a platform missing from the index, a platform-digest signature missing while the index signature passes, an unresolvable index digest
        - `ATTEST_CHECK_COUNT` bounding the releases checked, pre-signing releases skipped with a notice while a signing-era one is checked (and still fails on a missing signature), a backfilled pre-signing release brought back into scope
        - a release cut after signing without the signing jobs (must fail), signing dropped then restored (the gap still fails), an older-line patch tag descended from a signed release (must fail)
        - a tag that doesn't resolve to a commit (must fail, with or without a signed release to compare against), a `git merge-base` error such as a missing object (must fail, never skip), a shallow clone or an unrecognized shallow answer from an old git (must fail), a backfilled tag not making other pre-signing tags fail, a fixture naming a signing job only in a comment or as an indented key (must not count as signed)
        - the repo's `.gitlab-ci.yml` still defining the signing jobs, backfill versus tag-only identity, every reference accepted as a gap (zero verified must fail), no tag, no registry, and the two regexps matching the documented ones.
    - **Run it on demand** from a workstation with registry credentials in `~/.docker/config.json`: `ATTEST_CHECK_COUNT=1 CI_REGISTRY_IMAGE=registry.gitlab.com/visiban/visiban bash scripts/check-release-attestations.sh` (needs `crane`, `cosign`, `jq`; read-only). **Red means** a signature or SBOM attestation is missing or doesn't verify for a named `registry/image@digest`, or none were found at all.
    - **Runbook:** read the failing line. If `.sig`/`.att` tags are gone from the GitLab registry, check the cleanup keep-regex (#1541, [Container image retention](../administration/container-image-retention.md)), re-attach with the manual `image-attest-backfill` job (`BACKFILL_TAG=<tag>`) after comparing digests with the release log, and add the tag to `ATTEST_BACKFILLED_TAGS` in `.gitlab-ci.yml`, because backfilled signatures carry the `@refs/heads/main` identity.
    - **Pre-signing releases** (cut before #1153) are out of scope, not failures. Backfilling one is optional and a Maintainer decision: run `image-attest-backfill` (`BACKFILL_TAG=<tag>`) after comparing digests, then add the tag to `ATTEST_BACKFILLED_TAGS` so this job starts guarding it.
    - A tag listed there that isn't signed fails like any other. Only tags whose own `.gitlab-ci.yml` defines the signing jobs anchor the ancestry check, so backfilling one old tag doesn't make the pre-signing tags after it fail; each backfilled tag is checked on its own.
    - **First signed release:** the self-test checks the signing jobs in the working tree's `.gitlab-ci.yml`, not in any tag, so inspect the first Nightly run after the first release cut since #1153 once. It must show `== <that tag>` with `ok` lines, not the `no release has been cut since image signing shipped` notice.
    - The self-test also runs in merge request pipelines (`check-release-attestations-selftest` (member of `lint-selftests-alpine`), #1610), so renaming or dropping the signing jobs fails the MR, not the next night. The one-time inspection is tracked in #1610.
    - A red `descends from a signed release, but its .gitlab-ci.yml does not define every job in` line means a release pipeline ran without the signing jobs: restore them, then backfill that tag. Don't lower `ATTEST_CHECK_COUNT` to dodge it.
    - Accepting every reference as a gap still fails: the zero-verified guard exits 1 when no attestation was verified at all, so the exception list can never silence the whole job. A `manifest not readable` line is a missing image, so start with `check-release-images`.
- **`scripts/check-chart-registry.sh`:**
    - #1155, ported from TruePPM's script of the same name. A chart published under a plain version outranks every pre-release of that version under semver, and Helm skips pre-releases unless asked, so a bare `helm install oci://ghcr.io/visiban/charts/visiban` (even with `--devel`) would resolve to it forever while every pipeline stays green.
    - **Default-resolution mode** (scheduled) resolves the highest stable chart version, reads its `appVersion`, and requires `ghcr.io/visiban/visiban/backend` and `/frontend` at `v<appVersion>` to exist.
    - **Publish guard** (`--candidate <chart version>`, run by `helm-publish` before `helm package`/`helm push`) refuses a stable chart version from a pre-release tag (`CI_COMMIT_TAG` contains `-`), a version that is already published (`helm push` would overwrite it under everyone who pinned it), and a pre-release `X.Y.Z-*` chart while a stable `X.Y.Z` is already published.
    - `helm-publish` packages a pre-release tag as `<Chart.yaml version>-<pre-release>` (`v1.3.0-beta.1` publishes chart `0.8.0-beta.1`) and a stable tag as the plain `version:`; Chart.yaml in git is not changed. Because a published version is never overwritten, a stable release whose chart `version:` was already published (a patch release with no chart change) would be refused at publish time, after its images are out.
    - `scripts/release.sh` therefore runs the same `--candidate` guard before tagging (#2375, `check_chart_version_free`): it computes the chart version the same way `helm-publish` does (`version:` from `helm/visiban/Chart.yaml` on freshly pulled `main`, suffixed with the pre-release part of the tag), sets `CI_COMMIT_TAG` to the tag, and stops the cut with a "bump `version:` in `helm/visiban/Chart.yaml`" message when the version is taken.
    - An unreadable registry or Chart.yaml also stops it (fails closed); `RELEASE_SKIP_CHART_VERSION_CHECK=1` bypasses it deliberately, and `release.sh --self-test` covers free, taken, unreadable registry, unreadable Chart.yaml, the bypass and the pre-release candidate. Chart `version:` stays bumped by hand (#1194), not by `release.sh`.
    - **Signature assertion** (#2373, default-resolution mode): after resolving the chart, the script resolves its manifest digest and runs `cosign verify` on `ghcr.io/visiban/charts/visiban@<digest>` with the identity `helm-publish` signs with (`^https://gitlab\.com/visiban/visiban//\.gitlab-ci\.yml@refs/tags/v[0-9][^/]*$`, issuer `https://gitlab.com`, the same constraints as [Image verification](../administration/image-verification.md)). No valid signature, or a signature from another identity (a fork, a `heads/main` pipeline), is exit 1: the chart was published outside `helm-publish`.
    - A missing cosign binary exits 2, never a pass. `check-chart-registry` installs cosign from `.cosign-pin`; the MR-time self-test stubs it.
    - Registry reads only (anonymous GHCR token), no cluster. An unreadable registry exits 2 (red), never "absent".
    - Not `allow_failure`.
    - The `--self-test` covers the shadowing case, a stable chart from a pre-release tag, re-publishing an existing version, the healthy case, a pre-release-only registry, highest-stable selection, cosign `sha256-*` tags not counting as versions, the signature assertion (signed passes; unsigned, another identity, and a main-pipeline identity fail; missing cosign exits 2), the manifest status mapping (only `404` is a missing image; `401`, `429`, `5xx` and no connection exit 2), and the fail-closed paths.
    - **Red means**, in the scheduled mode: a missing image (exit 1) should first be confirmed and republished if possible, and only otherwise the named chart version deleted from GHCR (the failure message prints the web UI and API steps; a pipeline cannot do it, it needs package admin rights on GitHub).
    - Exit 2 means the registry could not be read and nothing should be deleted.
- **`scripts/docker-push-retry.sh`:**
    - That runner's daemon can hit a transient cross-repo blob-mount failure a fresh kaniko container never sees.
    - 3-case self-test with a stubbed `docker` (the stub hook is honored only under `--self-test`, never from a CI variable): succeeds on a later attempt, gives up after exactly the max, and never re-pushes a clean push.
    - Needs no daemon, so it runs on the preflight's plain alpine image.
- **`scripts/attest-image-sbom.sh`:**
    - Signs each released image (`cosign sign --recursive`: index + both platform manifests) and attests a syft CycloneDX SBOM to **each** platform digest, on both registries, then verifies in the same job (#1153). 
        - 67-case self-test. The pure assertions against fixture JSON cover: single-arch manifest, missing `linux/arm64`, temp-path or wrong-arch SBOM name, foreign-arch package purl, zero packages
        - `verify-attestation` returning nothing or a wrong-arch SBOM among several, an attestation whose subject is another digest, the CI-only refusal, a multi-line/empty/metacharacter `--tag`
        - a `VERIFY_IDENTITY` variable that must not override the checked identity, and the documented tag-only and backfill identity regexps accepting/rejecting tag, `main` and `visiban-enterprise` identities.
        - And the whole flow against stubbed `crane`/`syft`/`cosign` covers: attests platform digests never the index, idempotent re-run, `--force`
        - nothing signed when an arch is missing, a skip that logs which certificate identity matched, a mutated copy without `--recursive` failing its post-sign verify, and a tag job refusing to skip on a backfill `main`-identity signature while backfill accepts a tag one
        - an index-only signature that must not count as a skip, and a single missing platform SBOM that gets re-attested alone.
    - The stub `cosign` records who signed and honors `--recursive` and `--certificate-identity(-regexp)`, so those cases exercise the real matching. Refuses to sign or attest unless `GITLAB_CI`, `CI_JOB_ID` and `SIGSTORE_ID_TOKEN` are set; `--dry-run` resolves digests read-only anywhere.
    - See [Verifying release images](../administration/image-verification.md).
- **`scripts/check-pipeline-schedules.sh`:**
    - Self-test stubs `SCHEDULE_PROBE` with fixed JSON covering a covered variable, one with no schedule at all, one on an `active:false` schedule, one set to `"false"`, an `SCHEDULE_AUDIT_ACCEPTED_GAPS` entry, a probe failure (must fail open, not report a false MISSING), a CI file with no schedule-gated rules at all, and (#1383) the real probe falling through from a rejected `CI_JOB_TOKEN` to `GITLAB_API_TOKEN`.
    - See [Nightly load test § The schedule](nightly-load-test.md#the-schedule).
- **`scripts/check_mutation_score.py`:**
    - #1384, ported from TruePPM's `check_mutation_score.py`.
    - Exports mutmut 2.5.1's `.mutmut-cache` to a stats JSON (2.x has no `export-cicd-stats`), merges the parallel shards per target and then over all targets (`--expect-shards NAME=N,...`, printed by `backend/mutmut_config.py expect-shards`: a missing shard, a missing or unexpected target is exit 2, so a dead shard is never summed into a smaller complete run)
        - A target's shards must agree on `total` and their non-skipped mutants must add up to it
        - prints each target's score and the merged one, and gates the merged adjusted score with `MUTATION_MIN=0.90` (#1384; exit 1 below it; `backend-mutation-report` is blocking, `allow_failure: false`, and the `backend-mutation` shards stay `allow_failure: true` because the report judges them).
    - `--export-cache` drops mutmut 2.5.1's phantom cache rows (a mutant filed under another line with the same text, which is never run) and limits a class target to its lines (`--line-range`).
    - Reports a **raw** and an **adjusted** score (#1503): adjusted leaves out mutants proven equivalent with `# pragma: no mutate -- <reason>`, which mutmut never generates, so `--export-cache` counts them from the source (`excluded`, per target like `total`; a class target counts only its own lines); `MUTATION_MIN` gates the adjusted number.
    - `--check-pragmas backend` (also run by `mutation-score-selftest` (member of `lint-selftests-python`)) fails any pragma with no reason and exits 2 on a missing path or a tree with no `.py` files.
    - `--export-cache` exits 2 if a file with pragmas yields equal mutant counts, if the cache holds no generated mutant (or, with `--source`, none for the target's file: the run died before mutating), or if a non-generated row carries a verdict.
    - The report exits 2 for any target with `total` 0 or nothing scoreable, so a dead target never drops out of the merged score. Report-only when `MUTATION_MIN` is unset (the weekly job sets it).
    - Exit 2 (not measured: missing, malformed or inconsistent shard stats, untested mutants, or zero scoreable mutants) applies even then, and a floor outside (0, 1], such as `95` or `0`, is exit 2 (a config error, raised before any stats are read, so no merged file is written).
    - 111-check self-test (120 with mutmut importable; the weekly `backend-mutation` job runs it with mutmut installed) 
        - (run on MRs by `mutation-score-selftest` (member of `lint-selftests-python`), and in the report `script:` before the real call)
        - : above, at and one mutant below a floor, a floor of exactly 1, timeouts counted as killed, `suspicious` not, `skipped` excluded
        - shards summed, a missing shard, shards with unequal totals, an uncovered or doubly covered mutant, a shard with no `total`, malformed and missing inputs, unfinished and empty runs
        - report-only, out-of-range floors from `--min` and `MUTATION_MIN`, `--write-merged` writing the real module total and still writing (with a `not_measured` reason) on a not-measured run and a missing shard, raw versus adjusted scores and the pragma reason rule
        - several targets merged (the floor failing on the merged score while one target passes, a missing, extra or short target, per-target consistency, the per-target lines and artifact section)
        - a cache export that drops a phantom row (and refuses, exit 2, a non-generated row that carries a verdict), counts a generated mutant with no row as untested and honors `--line-range`
        - a cache export from a SQLite fixture in mutmut's schema (including a path containing `?`, `#`, `%` and spaces, to prove the read-only URI is percent-quoted)
        - and path containment (a stats, `--write-merged` or `--export-cache` path outside the allowed roots, or reached through an escaping symlink, is exit 2 with nothing written).
- **`backend/mutmut_config.py`:**
    - #1384. The mutation target table (`TARGETS`): every source file, test file and class exists.
    - A class target's `ast` range equals the class span read from the text. The hook's skip decision, run for every shard, runs each in-range mutant exactly once and nothing outside the range, with shard sizes within one mutant.
    - A hand run (no `MUTATION_SHARD`) runs the whole range. The shard total is at most 50 (GitLab's `needs:` cap for the report).
    - And `parallel:` on `backend-mutation` equals the shard total. With mutmut importable it uses the real mutants, otherwise stand-ins on every line.
- **`scripts/fuzz_deep_file_issue.py`:**
    - This script, run from `after_script` on failure, keeps one open tracking issue: it files it, or comments on it when it's already open.
    - Self-test (run in `script:` before the fuzz) covers report-only with no token (no API call at all), a comment on an existing exact-title match (a near-miss search hit must not count), a new issue via the `KAIZEN_API_TOKEN` fallback, failing open on an API error, and quick-action smuggling: a multi-line `FUZZ_SEED` becomes `invalid`, and no CI-variable text can start a body line with `/`.
    - The job files only when a marker written after the self-test exists, so a self-test or setup failure is never reported as a schema-fuzz finding.
- **`scripts/fuzz_partitions.py`:**
    - #2521: the MR fuzz job is split into path partitions so its 600 s cap stops truncating the run. A gap between partitions would leave operations fuzzed by nobody, and a green job would look identical.
    - `check` reads the live schema and fails when a path matches no partition or more than one, when a partition selects no operation, when the schema has no operations, or when the job's matrix does not list every partition exactly once. `regex` gives a shard its `--include-path-regex`, and `baseline` writes the shard's partition-filtered copy of the baseline.
    - #2675: `check` validates `--schema-url` by parsing it, not by prefix. Only an `http` URL on `localhost` or `127.0.0.1` with an integer port and no userinfo is accepted, and the request is built from the parsed parts.
    - The schema fetch follows no redirects and ignores proxy environment variables, so the token file's contents cannot reach another host.
    - Self-test (run in each shard's `script:`) covers the real partitions on representative paths, the uncovered, overlapping and empty-partition failures, absent schemas, matrix drift, baseline filtering, the rejected `--schema-url` bypass shapes (userinfo, look-alike hosts, bad ports, other schemes), and a fetch against local servers that proves the no-redirect, no-proxy opener.
- **`scripts/resolve_fuzz_seed.py`:**
    - #1207: MR pipelines can't take pipeline variables, so the documented `FUZZ_SEED` replay was impossible on a feature branch. The script picks the seed: explicit `FUZZ_SEED` variable, then a `Fuzz-Seed: <n>` trailer on the MR head commit (`CI_COMMIT_MESSAGE`, merge request pipelines only), then random, and logs which.
    - Every value is validated as a plain non-negative integer below 2**64 because it comes from a commit message. Self-test (run in `script:` before the fuzz) covers trailer parsing, case-insensitivity, last-trailer-wins, variable precedence, ignoring the trailer off MR pipelines, and rejecting non-integer, shell-metacharacter, negative, empty, unicode-digit and oversized values.
- **`scripts/sonar-scan.sh`:** Self-test fixtures the backend `<source>` injection (and a non-empty `<source>` no-op), the lcov `SF:src/` prefix, untouched originals, and missing-report tolerance. Runs `sh` on alpine; the scan itself is the scheduled `sonar:scan`.
- **`scripts/sonar-open-issues.sh`:**
    - It fails open (`sonar: lookup unavailable (<reason>)`, exit 0), so a broken parser would look like a clean branch.
    - Self-test, with no network, on alpine plus `apk add python3 curl` inside the member: findings present (hotspot too, `./` prefix normalized, untouched file ignored), none present, no arguments, the 2500-result paging cap, a missing or malformed response, a curl connection failure and an HTTP 404 from a local stub server.
- **`scripts/check-sonar-exclusions.sh`:**
    - #1380, ported from TruePPM's `check-sonar-exclusions.sh`: a `sonar.issue.ignore.multicriteria` glob that matches no tracked file is dead or has silently drifted (a rename un-suppresses findings with nothing going red). Pure `git ls-files` matching, no network or `SONAR_TOKEN`.
    - Globs use real Ant semantics (`**/est/**` is dead).
    - Self-test plants a dead glob, an Ant-dead glob, `*.ts` globs (literal, `**/` and mid-`**` spellings) over a directory that also holds `.tsx`, an unlisted criterion, an orphan `.resourceKey`, an indexed criterion with no `.resourceKey`, and a ghost index id; each case must fail with its own check's message, and the real file must pass.
    - #1425 added check 4b (each criterion's own comment must name its rule by S-number or RULE_TITLES title; self-test: rule not named, wrong rule named, title accepted) and an opt-in `--online` check 5 (every `ruleKey` is active in the SonarCloud quality profile) run nightly by `sonar:rules-check`, never on MRs.
    - It fails open on no token, network error or unparseable or empty response, and its self-test drives it from fixture JSON (`SONAR_API_FIXTURE_DIR`) for rule-inactive, no-token, API-error, unparseable, zero-rules and token-not-leaked cases.
- **`scripts/cost-ledger`, `scripts/cost_ledger_lines.py`, `scripts/subagent-tokens.py`, `scripts/orchestrator-tokens.py`, `scripts/est-cost.py`, `scripts/cost-table.py`, `scripts/post-mr-cost.py`, `scripts/kaizen_gate_ledger.py`:**
    - #2128, ported from Blueprint: the MR [cost ledger](cost-ledger.md). None runs in CI for real (they read a maintainer's local transcripts and post MR comments), so the self-tests are the only CI signal.
    - `cost-ledger`: every cell of project on/off x local and global unset/false/true, the local-`true` negative control, malformed values and files (exit 2), a byte-stable round trip. The three measuring scripts: fixture transcripts for sums, descendants, duplicates, windows, fail-closed exits, the ledger-off exit 3 that opens nothing, and a path argument outside the allowed roots.
    - `est-cost.py` also covers stale, rowless and malformed price tables, fast mode and the shipped table loading. `cost-table.py`: rendering, `n/a` never 0, never echoing hostile ledger, split or note text, and record 1 / record K posting against a fake `glab api` (foreign authors, forged and malformed records, overlaps, gaps, pagination, the 2,000-note cap).
    - `post-mr-cost.py` (macrodream/blueprint#387, the only code that measures and posts a record): the golden fixture `scripts/tests/cost-ledger-golden/` replayed through the real hook, `--round`, the per-session state files and `cost-table.py` with a fake `glab` (non-overlap, brief attribution, resumed agents, empty rows, the compact table, one repo per hook), each fix with a negative control. The fixture is byte-identical to the other repos' copy.
    - `cost_ledger_lines.py`: accepted and rejected cost-line shapes (the self-test prints the current counts), and a 20,000-space heading line that must check in under a second. `kaizen_gate_ledger.py`: yield and cost states, the `rescue:` line (counts by choice and outcome, the unrecordable-counts note, the malformed-line warning), plus `scripts/tests/kaizen_gate_ledger.test.sh` in the same job (it had no CI job before).
    - `scripts/cost-ledger` has no extension, so the parity gate doesn't see it; its self-test runs in the same job anyway.
- **`scripts/cost-record-gaps.py`, `scripts/lib/forge_http.py`:**
    - #3152, ported from macrodream/blueprint#500: lists MRs older than 2 hours with no `## Cost of this MR` record by their author, with the `Claude-Host` ids from their commits, so the owner knows which machine has to run `scripts/cost-ledger sweep`. Report-only: CI holds no transcripts and cannot post a record, and gaps never fail the pipeline.
    - Reads this public project anonymously through the shared HTTP helper (`COST_RECORD_GAPS_TOKEN` only when set). The self-test covers the fixture report, a record and a young MR leaving the list, refused API URLs and routing variables making no request, and a redirect probe that a plain urllib read is seen to fail.
- **`scripts/wait-for-main-pipeline.py`:**
    - #1154: every tag-pipeline publish job `needs:` the guard, which refuses unless the tagged commit's own `main` pipeline is green job by job, `allow_failure` jobs included.
    - The self-test stubs the GitLab API and covers: green, any top-level pipeline status (`manual`, `running`, `failed`, ...) when every required job is green, top-level `success` with a required job failed, a failed `allow_failure` job
        - a missing always-required job, a legitimately absent change-conditional job, skipped/manual/canceled, no pipeline, HTTP/non-JSON/wrong-shape errors, newest push pipeline over a schedule one
        - a failure on the second jobs page, retried jobs in either order, running then timeout, the `dep-scan-osv` warn exit, parallel instances, an unknown status, an unset `GITLAB_API_TOKEN` (refused before any request)
        - 401/403/404 refusing at once while 429/5xx are retried, and the token never being sent as `JOB-TOKEN` or printed.
    - `--check-ci-file` fails when a listed job isn't in `.gitlab-ci.yml` or a publish job doesn't list the guard in its `needs:`.
    - It fails when a publish job needs the guard only with `optional: true`, when an `ALWAYS_REQUIRED` job no longer runs automatically on every `main` pipeline (`changes:` or `when: manual` on its main rule), when a job outside `EXEMPT_JOBS` can be `manual` on `main`, and when an unlisted job that can run on a tag pipeline sits in the `deploy` stage or `needs:` a publish job without being in `PUBLISH_JOBS` or `TAG_READONLY`.
    - Rules are read through `extends:` and `<<:` anchors, first match wins. Each `if:` is evaluated (`||`, `&&`, `==`/`!=`), and an unknown condition always counts against the job.
    - The one shape it doesn't claim to catch is a job that publishes from a non-deploy stage and needs no publish job. The self-test also covers a pipeline with no jobs, and a `CI_COMMIT_SHA` overridden to a commit other than the checked-out one.
    - Both refuse.
- **`scripts/security-deferred-verdict.sh`:**
    - Accepted-risk verdict for `security::deferred` issues, used by `/pre-release` Step 1.5 (via `check-security-deferred.sh`, below). 44-case self-test:
    - Cases: valid, expired, blank fields, impossible dates, duplicate `expires`, `;` in reason, no note, multiple lines, and the 1-year cap boundary,
    - Month/day ranges, leap-year rules (2000, 2028, 2100), handle/author shape, plus process-level checks of stdout and exit codes (0 accepted, 1 blocker, 2 bad argument).
- **`scripts/check-security-deferred.sh`:**
    - Same job; also triggers on this path and `scripts/release.sh`, and also triggers on `scripts/tests/release.test.sh`.
    - The job runs `scripts/tests/release.test.sh`, which includes `release.sh --self-test`, the end-to-end rollback cases, and end-to-end runs through the merge and tag steps against a stubbed `glab` and a local bare origin ([#1822](https://gitlab.com/visiban/visiban/-/issues/1822); the `exit 1` guards at the merge and merge-commit call sites, redundant under errexit, are pinned by `--self-test`'s wiring check), now that release.sh's in-place edits are portable across BSD, GNU and busybox sed, [#1539](https://gitlab.com/visiban/visiban/-/issues/1539).

`scripts/assemble-changelog.sh` is not a gate, but its `--self-test` runs in
`security-deferred-verdict-selftest` (member of `lint-selftests-alpine`), next to
`release.sh --self-test`. It covers the version-dotted slug that motivated #1093, and (#2824)
that `--help`, `-h` and unknown or extra arguments change no file: only a run with no argument
assembles and deletes fragments.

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

## Scheduled pipelines

**Why it matters:** A scheduled pipeline on `main` runs the **whole** pipeline, not just the schedule-gated jobs: the `$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH` rules match a schedule, and `changes:` rules evaluate true on one. Every extra schedule costs a full pipeline (about 48 jobs).

So the project keeps **three** schedules (#1383, #1384), not one per job. All three use the `America/New_York` time zone so their local start times hold across daylight saving. They sit in the 00:00 to 07:00 ET window, at least 90 minutes apart (the weekly mutation run's worst case is now up to 165 minutes per shard, #2111 and #3277, plus the report job, so check the gap before moving a schedule), clear of the TruePPM project's own schedules:

| Schedule (id) | Cron (`America/New_York`) | Variables | Owner | Jobs it adds | What red means |
|---|---|---|---|---|---|
| Nightly (CVE/OSV, Sonar, deep fuzz, kaizen) (4176726) | `0 3 * * *` (03:00 ET) | `CVE_SCAN`, `OSV_SCAN`, `SONAR_SCHEDULED`, `FUZZ_DEEP`, `KAIZEN_YIELD_WATCH` (all `true`) | maintainers (schedule owner: `kellyhair`) | The nightly dependency, security, fuzz and housekeeping jobs (listed below) | **Red** or **Yellow:** see below |
| Nightly load test (#1082) (4463581) | `0 0 * * *` (00:00 ET) | `LOAD_TEST_SCHEDULE=true` | maintainers (schedule owner: `kellyhair`) | `nightly-load-test` (blocking); `playwright-e2e-real` (`allow_failure: true`, #1422) | A p95 budget was exceeded on the first pass and on its one re-measure (#2726), or a peak-RSS budget was exceeded; see [Nightly load test](nightly-load-test.md). |
| Weekly mutation testing (#1384) (4485984) | `0 6 * * 0` (Sunday 06:00 ET) | `MUTATION_TEST=true` | maintainers (schedule owner: `kellyhair`) | `backend-mutation` (50 shards) and `backend-mutation-report` (blocking since #1384; the shards are `allow_failure: true`, the report judges them) | **Red `backend-mutation-report`:** see below |

**Yes, but:**

- **Nightly:**
    - `backend-dep-scan`, `frontend-dep-scan` (blocking).
    - `dep-scan-osv` (blocking on HIGH/CRITICAL, warns otherwise).
    - `trivy-scan` (blocking since #1072: HIGH/CRITICAL vulnerability, misconfiguration and secret findings all count; it runs on MRs that change its inputs and on Nightly via `CVE_SCAN=true`, not on every `main` push (#1267), and accepted findings live in `.trivyignore.yaml` with an expiry).
    - `sonar:scan`, `backend-schema-fuzz-deep`, `backend-test-slow` (blocking, #2524), `check-release-attestations` (blocking, #1542).
    - `kaizen-yield-watch` (`allow_failure: true`).
    - `stale-mr-report` (`allow_failure: true`, #2867: lists open MRs more than 100 commits behind `main` or with a head pipeline over 14 days old, via `scripts/check-stale-mrs.sh`; needs `GITLAB_API_TOKEN`, otherwise it only warns)
    - **Red:** a dependency on `main` has a new HIGH/CRITICAL advisory, a `trivy-scan` finding appears (a new misconfiguration or secret counts too) or a `.trivyignore.yaml` entry expires, or one of the `main` jobs it still runs failed (see below).
    - Fix or document it (an expiring `IgnoredVulns` entry for OSV).
    - **Yellow `backend-schema-fuzz-deep`:** a real API contract defect, never a flake (#1165); see its tracking issue.
    - **Yellow `sonar:scan`:** the SonarCloud dashboard didn't refresh that night.
- **Weekly mutation testing:**
    - **Red `backend-mutation-report`:** either the merged adjusted mutation score is under the 0.90 floor (exit 1; the log names any target under it on its own), or the run wasn't measured (exit 2: a shard or target died, or finished with untested mutants). The log says which.
    - See [Mutation testing](mutation-testing.md).

The load-test and mutation schedules also run every ordinary `main` job. Nightly does not run the `changes:`-gated ones (next list). All three run the jobs that use any scheduled pipeline as their slot: `schedule-config-check`, `check-release-images`, `check-chart-registry`, `cleanup-merged-branches`.

- **`check-release-attestations`** is narrower: it runs only on the schedule that sets `CVE_SCAN` (Nightly), so it needs no schedule of its own.
- **`renovate`** (#2464) is narrower too: it runs only on the schedule that sets `CVE_SCAN` (Nightly), and only when the `RENOVATE_TOKEN` variable exists. See [Renovate](../maintainers/renovate.md).
- **`changes:`-gated jobs skip Nightly** (#2471).
    - `changes:` is always true on a schedule, so every such job starts its `rules:` with `$SONAR_SCHEDULED == "true"` / `when: never`. They run on the load-test schedule three hours earlier.
    - The exceptions are the jobs `sonar:scan` takes coverage from: `backend-test`, `backend-test-migrations`, `backend-test-git-lens`, `backend-test-mcp`, `backend-test-coverage` and `frontend-test` (`backend-test-slow`, which also feeds it, is gated on `FUZZ_DEEP`). Jobs on `main` that have no `changes:` rule, including the image pushes and cache warmers, still run.
    - A new `changes:`-gated job needs the same first rule unless `sonar:scan` needs it.
- **Helm and compose jobs** (`helm-lint`, `helm-template`, `helm-install`, `helm-netpol`, `compose-prod-drill`) skip any schedule that sets `SONAR_SCHEDULED` (#2471), so the Helm drills run on the load-test and weekly mutation schedules, and `helm-lint` and `helm-template` run on those only when their paths changed.
- **Load test:** it keeps its own schedule, three hours earlier than the Nightly one, because its latency budgets are noisy on a busy runner.
- **Mutation testing:** it keeps its own weekly schedule because 50 shards are about 27-29 runner-hours (see [Runner load](mutation-testing.md#runner-load)), which didn't fit alongside the Nightly jobs.
- **`backend-schema-fuzz`**, the MR job, never runs on a schedule; `backend-schema-fuzz-deep` replaces it there.

- **`seed-demo-data`** has no schedule on purpose (#1232). It's manual-only on `main`, because the try.visiban.com demo now runs from the Helm chart's demo mode (see [Demo deployment](../maintainers/demo-deploy.md)) rather than a weekly CI reseed.
- **`SCHEDULE_AUDIT_ACCEPTED_GAPS`** is empty, so every schedule-gated variable must have an active schedule. Its last temporary entry, `MUTATION_TEST` (#1384), was removed once a schedule carried the variable (first the Nightly one, now the Weekly mutation testing one).

### Changing a schedule

Schedules are GitLab project configuration (**Build → Pipeline schedules**), not files in this repository. `schedule-config-check` runs on every scheduled pipeline. It fails if any `$CI_PIPELINE_SOURCE == "schedule" && $VAR == "true"` rule in `.gitlab-ci.yml` has no active schedule setting `VAR=true`, unless the variable is listed in `SCHEDULE_AUDIT_ACCEPTED_GAPS`.

!!! warning "The check only asserts anything when `GITLAB_API_TOKEN` is configured"
    A job's `CI_JOB_TOKEN` can't read pipeline schedules. Without a `GITLAB_API_TOKEN` CI
    variable, the lookup is inconclusive and the job **warns and passes**. A schedule missing a variable then goes
    unreported, which is the gap #1213 was filed over.

    - The variable has existed on `visiban/visiban` since 2026-10-31 (#1996), owned by a Maintainer bot, so the check
      asserts from the next scheduled pipeline on. A red `schedule-config-check` there names a
      real gap the check couldn't see before.
    - If it's ever removed or its owner drops below Maintainer, the check either
      falls back to warning or reports every schedule-only variable as `MISSING`.
    - Before #1383 the script also stopped at the rejected job token instead of trying
      `GITLAB_API_TOKEN`. It now falls through to it.
    - The variable is a personal access token with `read_api` scope. For this check its owner needs **Maintainer**, or must own the
      schedules, because GitLab returns schedule `variables` only to them. Project access tokens
      need Premium on GitLab.com, and the `visiban` group is on Free.

    See [Tokens and Rotation](../maintainers/tokens-and-rotation.md#gitlab_api_token-and-the-release-guard).

Once `GITLAB_API_TOKEN` is configured, the order of a change matters:

- **Adding a schedule-gated job:** add the variable to a schedule **first**.
    - Extra variables
  that no rule reads are harmless. Then merge the rule. In the reverse order, the next
  scheduled pipeline reports the variable `MISSING`.
- **Removing a schedule-gated job:** merge the removal first, then drop the variable from the
  schedule.

The check only reads `.gitlab-ci.yml` from the commit the schedule runs, so it never fails an
MR or push pipeline. It fails the next scheduled pipeline on `main` after the merge.

### The README pipeline badge

**Decision (#1383): the README badge keeps tracking the latest `main` pipeline, schedules included.** A red scheduled pipeline turns the badge red, which is deliberate. Both schedules feed it, including the 03:00 load-test pipeline.

- **No schedule-free option:** GitLab's pipeline badge can filter by ref and `ignore_skipped` but not by pipeline source, and the shields.io GitLab pipeline badge reads the same latest-pipeline-per-ref data. A schedule-free badge would mean running and maintaining a new endpoint, a service this project doesn't have.
- **Every red is real:** every reason the badge can go red is a real problem with `main`, not a stochastic or external blip. Visiban is self-hosted, so for someone deciding whether to deploy `main`, that's exactly what a public status badge should show.

The badge can go red for three reasons:

- `nightly-load-test` goes over a latency budget.
    - It's blocking and the noisiest of the
  three, because budgets move on a busy shared runner. The 2026-09-30 red was this. Since #2726
  a p95 breach is re-measured once and fails only if it breaches again.
- A real HIGH/CRITICAL CVE or OSV advisory lands against a dependency of `main`, or `trivy-scan` (blocking since #1072) finds an unsuppressed HIGH/CRITICAL vulnerability, misconfiguration or secret, or an entry in `.trivyignore.yaml` expires.
- An ordinary `main` job fails in a scheduled run (for example, the 2026-10-01
  `frontend-test` red).

Deep fuzz, Sonar and kaizen are `allow_failure: true` and **can't** turn the badge red.

**Yes, but:** The load test is the case most likely to reopen this decision. If its noise starts making the badge meaningless, the fix belongs in the load test's budgets, not in the badge. To revisit the decision, change this section and `README.md` together.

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
    - The gate is a line-based scan, not a shell parser, so a pass does not prove a script is free of these pipelines: a pipeline held in a plain quoted string (`bash -c '...'`) is not scanned, and some multi-line, quoting and `head` spellings are missed. The script header lists them under "Known misses"; they are tracked in #2821.
    - In `helm-structure-check.sh`, use its `first_line` helper (`sed -n '1p'`), which `scripts/tests/helm-structure-check.test.sh` also enforces.
- `backend-lint` already ends a line with `|| true` (on its secondary Code Quality report step, not its blocking `ruff check` line), but the shape is exactly the hazard this page exists to guard against elsewhere.
