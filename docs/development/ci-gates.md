# CI gate self-tests

A bespoke CI gate that stops detecting anything does not fail — it goes **green**,
permanently, and looks exactly like a codebase with no violations. There is no signal
distinguishing "the check passed" from "the check is broken." This is the house rule that
closes that gap, and the record of which scripts follow it.

## The rule

**Every bespoke gate script under `scripts/` ships a `--self-test` mode** that constructs a
known-bad input, runs its own detection logic against it, and asserts the detection fires.
CI runs `<script> --self-test` on the same image, immediately before the real invocation, so
a change that silently broke detection (a tooling upgrade, a refactor, a BusyBox-vs-GNU
behavior difference) is caught before its verdict is trusted on that same run.

```bash
# The shape every wired gate follows, e.g. dep-scan-osv:
- sh scripts/osv-severity-gate.sh --self-test
- sh scripts/osv-severity-gate.sh osv-report.json
```

A self-test failure must hard-block regardless of the real check's own exit-code contract —
see `osv-severity-gate.sh`'s self-test, which always exits 0 (pass) or 1 (fail), never the
non-blocking `2` the real gate uses for a MEDIUM/LOW warning.

## The meta-gate: `gate-selftest-parity`

Nothing above is self-enforcing on its own — a new script can be added to `.gitlab-ci.yml`
without a self-test, or a self-test can be written and never wired into the job that would
run it (exactly what happened to `migration-numbering-check` before #1093: the script had a
working `--self-test`, but the job never called it with that flag).

`scripts/check-gate-selftest-parity.sh` closes that gap. It derives its list of gate scripts
by scanning `.gitlab-ci.yml` **at run time** for every literal `scripts/<name>.(sh|py|mjs)`
reference on a non-comment line, and fails if any of them:

- has no `--self-test` mode at all, or
- has one, but no job in `.gitlab-ci.yml` actually invokes it with that flag.

Nothing here is hardcoded: when a new bespoke script is wired into the CI file (for example
`check-suppression-issues.sh`), the parity check picks it up automatically the next run — no
edit to the checker itself. Wired as its own job (`gate-selftest-parity`, `lint` stage),
which runs `check-gate-selftest-parity.sh --self-test` before the real scan, same pattern as
every gate it audits.

```bash
bash scripts/check-gate-selftest-parity.sh            # scan the real .gitlab-ci.yml
bash scripts/check-gate-selftest-parity.sh --self-test # prove the scanner still fires
```

### Scope

Only `scripts/*.sh`, `*.py`, and `*.mjs` files referenced by literal path in
`.gitlab-ci.yml`. It does **not** reach into:

- the inline `- |` shell blocks scattered across the CI file (there is no script file to
  point `--self-test` at),
- Django management commands such as `manage.py check_migration_concurrency` (not a file
  under `scripts/`),
- scripts that are never invoked from `.gitlab-ci.yml` at all (e.g. `assemble-changelog.sh`
  and `close-milestone-issues.sh`, called only from `scripts/release.sh` at release time).

Extending the meta-gate to any of these is future work, not silently assumed to be covered —
see [Known gaps](#known-gaps-and-deferred-work) below.

## The escape hatch: `gate-selftest-exempt:`

Some scripts genuinely cannot build a synthetic known-bad input cheaply — most often a live
smoke test whose entire value is exercising real infrastructure. Rather than let the parity
check hardcode a list of exceptions (the same anti-pattern the meta-gate exists to avoid),
an exempt script documents its own exemption, the same escape-hatch shape as
`migration-check`'s `# concurrency-exempt:` comment and the OSV gate's `IgnoredVulns` entries:

```bash
# gate-selftest-exempt: <reason>
```

The comment must start the line (only leading whitespace and a single `#` before the marker)
so that prose *describing* the marker — like this page, or `check-gate-selftest-parity.sh`'s
own header — is never mistaken for a real exemption.

### Currently exempt

| Script | Why |
|---|---|
| `scripts/helm-install-drill.sh` | Live kind-cluster boot drill — a synthetic self-test would need to boot a second real cluster. Its own NEGATIVE case (a placeholder-`SECRET_KEY` install must be rejected) already is a known-bad-input assertion, run against the real chart. |
| `scripts/helm-netpol-drill.sh` | Live Calico kind-cluster NetworkPolicy enforcement drill, same reasoning — its NEGATIVE/CONTROL pairs are the known-bad/known-good proof, against real Calico rather than a fixture. |
| `scripts/prod-compose-drill.sh` | Live Docker Compose boot drill for the production stack — a synthetic self-test would need to boot a second real stack. Its own NEGATIVE cases are the known-bad-input assertions, run against the real `init-prod.sh` and `docker-compose.prod.yml` instead of a fixture: a boot with the placeholder `DJANGO_SECRET_KEY` must be rejected, and `init-prod.sh` must reject a `/`-bearing `DB_PASSWORD` or `REDIS_PASSWORD` before anything boots, with the specific error message ([#1229](https://gitlab.com/visiban/visiban/-/issues/1229)). A static check also asserts `init-prod.sh` restarts nginx after its final `up -d`. See [#1152](https://gitlab.com/visiban/visiban/-/issues/1152). |
| `scripts/oidc_provision.py` | Provisioning against a live Keycloak Admin REST API — setup, not detection logic. Its correctness is exercised end-to-end by `oidc_smoke_test.py`. |
| `scripts/oidc_smoke_test.py` | End-to-end smoke test against a live Keycloak instance — a synthetic self-test would need a mock IdP and would not exercise the real risk (discovery/token-exchange/claim-mapping drift). |

## Self-tested today

| Script | CI job | Notes |
|---|---|---|
| `scripts/check-added-files-covered.mjs` | `added-files-coverage-check` (+ its own `added-files-coverage-check-self-test` job) | First adopter, predates #1093's general rule. |
| `scripts/helm-structure-check.sh` | `helm-lint` | `--self-test` injects each defect class into a throwaway copy of the chart. `--lint-tmp` (run in the same job, #1427) rejects any hardcoded `/tmp` or `/var/tmp` path in the script and in `scripts/helm-install-drill.sh` (#1646), which must use their per-run `$RUN_TMP` directory. |
| `scripts/lock-backend-requirements.sh` | `backend-lock-check` | Network-free self-test swaps in a stub `uv` and a synthetic `backend/` tree, then proves a fresh lock passes `--check`, a drifted `requirements.txt` makes `--check` exit non-zero, and an unknown argument is rejected ([#1378](https://gitlab.com/visiban/visiban/-/issues/1378)). |
| `scripts/check-migration-numbering.sh` | `migration-numbering-check` | Self-test builds a synthetic two-branch git repo and reproduces a numbering collision. Wiring the invocation into the job was itself a #1093 fix — the script had the mode, the job just never called it. |
| `scripts/osv-severity-gate.sh` | `dep-scan-osv` | Covers the block/warn/clean/fail-safe boundary with synthetic OSV-Scanner JSON. Full 11-case regression suite lives in `scripts/tests/osv-severity-gate.test.sh`; the in-script self-test is the smaller, CI-wired proof. |
| `scripts/check-trivyignore-expiry.sh` | `trivy-scan` | #1072: fails the job when a `.trivyignore.yaml` entry is expired, has no valid `expired_at`, has no `#NNNN` reference, does not start with `- id:`, or is dated more than 366 days out (trivy alone just stops honoring an expired entry). `--self-test` run in the job before the real check: a valid file and a date exactly 366 days out are accepted; expired, missing date, missing issue reference, `- paths:`-first entry, flow-style entry, a comment-only `#NNNN`, a date more than 366 days out, and a malformed entry in a second section must each be rejected. Wider regression suite in `scripts/tests/check-trivyignore-expiry.test.sh` (not run in CI). |
| `scripts/check-issue-collision.sh` | pre-push git hook only (not a CI job — see [Known gaps](#known-gaps-and-deferred-work)) | Offline self-test against stubbed forge responses. |
| `scripts/gl-issues.sh` | not a CI job (a maintainer-side helper for `/pre-release` and `/wave`, so the parity gate does not reach it) | #1901: `--self-test` stubs `glab` on `PATH` and covers a failing `glab`, a missing `glab`, an HTTP-error object, a non-JSON body, an empty value (an unset `$WORKING_RELEASE` must not widen the query), an unknown milestone title, `&` and space URL-encoding, and the happy path. Fails closed so an empty result always means "no issues". |
| `scripts/check-memory-index.sh` | not currently a CI job | Self-test builds a synthetic memory store. |
| `scripts/check-gate-selftest-parity.sh` | `gate-selftest-parity` | The meta-gate itself — see above. |
| `scripts/check-compose-image-pins.sh` | `compose-hygiene` | Self-test plants an untagged image, an explicit `:latest`, a ported-registry reference (`host:5000/img`, whose colon must not read as a tag separator), and a first-party `${VAR}` reference that must NOT be reported. |
| `scripts/check-compose-project-names.sh` | `compose-hygiene` | Self-test plants a missing `name:`, a duplicate name, a `${VAR:-default}` colliding on its *default* (the exact shape of the original defect), and an overlay that wrongly declares a name. |
| `scripts/check-compose-dev-bind.sh` | `compose-hygiene` | #3350: development service ports listen on loopback by default. Self-test plants a port with no bind address, a non-loopback default, two port forms the script can't read, a file with no port and a missing file. |
| `scripts/check-docs-version-accuracy.sh` | `docs-version-accuracy` (MRs, `main`, and tag pipelines) | Self-test plants a stale "Coming in" claim naming the just-released version, the same in `README.md`, an RC banner on a GA version, a wrong banner version, stale `APP_VERSION=` / README image pins, and a tag that disagrees with `frontend/package.json`; it must spare a "Coming in" claim for a future version and a "new in" label. See the [release checklist](../maintainers/index.md#release-checklist). |
| `scripts/resolve-docs-version.sh` | `docs-deploy` | Resolves and v-prefix-normalizes the mike deploy VERSION from `DOCS_VERSION` / `CI_COMMIT_TAG` / `.env.example`'s `APP_VERSION=`, unconditionally across all three sources. `#1270`: a single manually-typed `DOCS_VERSION` missing the `v` prefix created a duplicate unprefixed version entry that mike/verspec's loose-version sort ranked above every real version in the docs dropdown, undetected for months. 6-case self-test plus a 9-case regression suite in `scripts/tests/resolve-docs-version.test.sh`. |
| `scripts/classify-release-tag.sh` | `backend-manifest` and `frontend-manifest` (each runs the self-test independently — the two jobs have no `needs:` on each other and run in parallel, so a self-test in only one would let the other race ahead unguarded) | Single source of truth for whether a release tag is stable (gets the `:latest`/`:MAJOR.MINOR` registry aliases) or pre-release (gets neither). A stable tag gets `latest` only when no higher stable tag exists and `MAJOR.MINOR` only when no higher patch of that minor exists, so a patch on an older line moves nothing back (#3625). It reads the tags with `git ls-remote`, not from the shallow clone, and exits 1 with no output when it cannot; every caller checks that exit status. `github-release` also calls it (no self-test of its own; it runs after both manifest jobs) so the GitHub Release `--prerelease` badge uses the same classification, and passes `--latest=false` for a stable tag that does not get `:latest` — any tag that is not strictly `vX.Y.Z` is a pre-release (#1410). A 2026-10 incident: the stable-vs-pre-release regex used to gate `:MAJOR.MINOR` alone while the alias list defaulted to including `:latest` unconditionally, so every alpha/beta/rc tag silently re-pointed `backend:latest`/`frontend:latest` at that pre-release build, on both registries, for about three days before anyone noticed — the second time this exact duplicated-regex shape has bitten this file (cf. `resolve-docs-version.sh` above, #1270). Self-test over throwaway local repositories, including an older line's patch, a superseded patch, an unreadable remote, a shallow single-tag clone, the exact alpha/beta/rc shapes `scripts/release.sh` produces and several malformed/partial tags that must not be misread as stable. |
| `scripts/extract-release-notes.sh` | `security-deferred-verdict-selftest` (same job as the release.sh self-test; its path list includes this script, so an edit to it alone runs it) | Prints the dated `## [X.Y.Z]` CHANGELOG section for the `github-release` job (#1995), so the GitHub Release body carries the same roll-up summary and notes as the GitLab Release. Shared with `release.sh --self-test`, which runs it end to end against a rotated fixture. Self-test: builds a changelog with a summary, categories, a `---` divider and a following section, and asserts the extractor returns exactly the dated section (an unknown version returns nothing). Runs under busybox sh on alpine. |
| `scripts/check-latest-tag-stability.sh` | `latest-tag-stability-check` (release tags, `needs: [backend-manifest, frontend-manifest]`) | Fails the tag pipeline itself if `backend:latest`/`frontend:latest` on either registry does not match the newest STABLE release's digest — the automatic version of the manual check that caught the incident above. "Stable" is resolved via `classify-release-tag.sh`, never re-implemented, so this can't drift out of sync with the jobs it's checking. 11-case self-test over a stubbed `DIGEST_PROBE`, including agreement with the classifier when a patch on an older line is tagged last, the resolver correctly skipping a newer-but-pre-release tag and reproducing the actual incident shape (one registry's `:latest` drifted, the other healthy). `scripts/release.sh` also runs this same check read-only **before** it branches or tags (`check_latest_not_drifted`), so drift that predates the cut stops the release instead of turning the tag pipeline red afterward. Only a reported `MISMATCH` blocks; an unreachable registry or missing `crane`/`docker buildx` warns and continues, and `RELEASE_SKIP_LATEST_CHECK=1` bypasses it. See [Container image retention](../administration/container-image-retention.md). |
| `scripts/check-chart-registry.sh` | `helm-publish` (release tags, before `helm package`), and its self-test in `security-deferred-verdict-selftest` | `--candidate <chart version>` refuses to publish a chart version that is already in the registry (`helm push` would overwrite it under everyone who pinned it), a stable chart from a pre-release tag, a pre-release chart whose stable version is published, and a stable chart above the newest published one when that one carries a newer `appVersion` than the tag: a patch on an older line would otherwise become what a bare `helm install` resolves to (#3625). An unreadable registry refuses too (exit 2). Raise `version:` in `helm/visiban/Chart.yaml` by hand before tagging; for a patch on an older line, keep it below the newest published chart. |
| `scripts/check-rbac-coverage.py` | `rbac-coverage` | 12-case self-test over a synthetic view tree: a dropped auth gate, a missing role gate, a write that never resolves a role, an unscoped board-child lookup, a raw membership lookup, and a stale entry in each recorded-exception table. See [RBAC and broadcast gates](rbac-and-broadcast-gates.md). |
| `scripts/check-api-compat.py` | `api-compat-check` | Diffs the OpenAPI schema and the env var names `settings.py` reads against the v1.1.0 baseline (#1667). Self-test covers removal, type change, required-ness change, addition, allow-listed removal, stale entry, a new finding under an already allow-listed operation (must fail), and the experimental-operation cases (skip, strip, dead or malformed entry). See [API compatibility gate](api-compat-gate.md). |
| `scripts/security-deferred-verdict.sh` | `security-deferred-verdict-selftest` | Accepted-risk verdict for `security::deferred` issues, used by `/pre-release` Step 1.5 (via `check-security-deferred.sh`, below). 44-case self-test: valid, expired, blank fields, impossible dates, duplicate `expires`, `;` in reason, no note, multiple lines, and the 1-year cap boundary, month/day ranges, leap-year rules (2000, 2028, 2100), handle/author shape, plus process-level checks of stdout and exit codes (0 accepted, 1 blocker, 2 bad argument). Runs on alpine busybox in CI and on BSD/GNU awk locally. See [Deferred security follow-ups](../maintainers/security-deferred-label.md) ([#1521](https://gitlab.com/visiban/visiban/-/issues/1521)).
| `scripts/check-security-deferred.sh` | `security-deferred-verdict-selftest` (same job; also triggers on this path and `scripts/release.sh`, and also triggers on `scripts/tests/release.test.sh`; the job runs `scripts/tests/release.test.sh`, which includes `release.sh --self-test` plus the end-to-end rollback cases, now that release.sh's in-place edits are portable across BSD, GNU and busybox sed, [#1539](https://gitlab.com/visiban/visiban/-/issues/1539)) | The single query-and-loop implementation behind `/pre-release` Step 1.5 and `scripts/release.sh`: lists every open `security::deferred` issue in **any** milestone and runs the verdict script on each (#1520). `release.sh` runs it **before** it branches or tags (`check_security_deferred_clear`) for **GA tags only** — pre-releases are not gated and `/pre-release full` still runs it — because `/pre-release full` runs about a sprint earlier. Unlike the `:latest` guard it fails **closed**: a missing `glab`/`jq`, an API error or a non-array response blocks, since no later job backstops it. `RELEASE_SKIP_SECURITY_DEFERRED_CHECK=1` bypasses it, still printing the open-issue list to stderr as a trace. Test-only overrides (`GLAB`, `PROJECT`, `TODAY`, `CAP`, `VERDICT_SCRIPT`, and `release.sh`'s `SECURITY_DEFERRED_SCRIPT`) are honored only under `--self-test`, so a stale exported `TODAY` cannot rescue an expired note. 15-case self-test over a stubbed `glab`: closed-, later- and no-milestone issues block, the query carries no `milestone=` filter, accepted/expired/system-note handling, and each fail-closed path. See [Deferred security follow-ups](../maintainers/security-deferred-label.md). |
| `scripts/check-broadcast-deferral.py` | `broadcast-deferral` | 9-case self-test: a write that broadcasts nothing, a broadcast outside `on_commit`, a commit hook holding an ORM instance, an emit in a loop, and a stale entry in each recorded-exception table. |
| `scripts/check-release-images.sh` | `check-release-images` (scheduled pipelines only) | Ported from TruePPM's beta-readiness incident #0 (#1074): a registry cleanup policy with no keep-regex deleted a released image days after it shipped, with no commit to review and no job that went red on its own. 19-check self-test over stubbed `RELEASE_IMAGE_PROBE` / `RELEASE_ARCH_PROBE` — both registries missing, one registry healthy, both healthy, a present tag whose manifest silently dropped `arm64` (#1197), a manifest that cannot be read (reported `PROBE-ERROR`, not `ARCH-MISSING`), an explicit empty `RELEASE_REGISTRIES` override, no resolvable `v*` tag, and `ACCEPTED_GAPS` skipping only the named reference. Unlike `osv-severity-gate.sh`, there is no separate `scripts/tests/` regression file — the in-script self-test already exercises every branch of the (small) decision logic, so a second copy of the same fixtures would just be duplicate maintenance. See [Container image retention](../administration/container-image-retention.md). |
| `scripts/check-release-attestations.sh` | `check-release-attestations` (Nightly schedule only: `CVE_SCAN=true`); its `--self-test` also runs on MRs via `check-release-attestations-selftest` (MRs touching the script, `docs/administration/image-verification.md` or `.gitlab-ci.yml`; also `main`) | #1542, follow-up from #1153: `check-release-images` proves a released image exists, not that its cosign `.sig` / `.att` tags do, so a registry sweep or manual delete of them (the GitLab registry's policy swept them ~90 days after a release until #1541's keep-regex went live) turns nothing red. For the newest `ATTEST_CHECK_COUNT` `v*` tags (default 3) cut after image signing shipped, on both registries, both images, it runs `cosign verify` on the index and each platform digest and `cosign verify-attestation --type cyclonedx` on each platform digest, with the tag-only identity from [Verifying release images](../administration/image-verification.md). A tag is in scope only when the `.gitlab-ci.yml` at that tag defines every job in `ATTEST_SIGNING_JOBS` (`backend-image-attest` and `frontend-image-attest`), i.e. its own release pipeline signed it. Older releases were never signed, so there is nothing of theirs that could have been swept; the job lists them as `not checked` (#1606: the first nightly checked the three pre-#1153 `v1.2.0-alpha.*` tags and reported all 60 of their digests unsigned). Whether an unsigned tag is pre-signing is decided by commit ancestry, not version order: a tag without those jobs that descends from a release that had them fails rather than being skipped. That covers signing dropped from one release and restored in the next, and a patch on an older release line branched from a signed release, both of which sort below a signed tag. A tag that does not resolve to a commit, or whose ancestry `git merge-base` cannot read, fails; a shallow clone fails, and anything other than a literal `false` from `git rev-parse --is-shallow-repository` counts as shallow (the job sets `GIT_DEPTH: "0"` and unshallows a reused build directory before fetching tags), and the self-test asserts the repo's own `.gitlab-ci.yml` still defines the jobs, so renaming them cannot quietly empty the check. Until the first release after #1153 is cut, the job prints `no release has been cut since image signing shipped` and exits 0. A tag listed in `ATTEST_BACKFILLED_TAGS` (empty by default) is brought into scope even if it predates signing, and uses the main-or-tag identity instead; nothing else is ever widened. `ATTEST_TAGS` names tags explicitly and bypasses the signing-era filter. Not `allow_failure`. cosign is the `.cosign-pin` version shared with `image-attest` and `helm-publish`. 42-check self-test over stubbed `crane` / `cosign` (the stub cosign rejects any issuer other than `https://gitlab.com` and any `--type` other than `cyclonedx`; the real entry point is also run as a subprocess to pin its exit codes 0, 1 and 2): all good, cosign verifying but returning zero attestations (must fail), an attestation whose in-toto subject is another digest, deleted `.att`, deleted `.sig`, a missing image, a platform missing from the index, a platform-digest signature missing while the index signature passes, an unresolvable index digest, `ATTEST_CHECK_COUNT` bounding the releases checked, pre-signing releases skipped with a notice while a signing-era one is checked (and still fails on a missing signature), a backfilled pre-signing release brought back into scope, a release cut after signing without the signing jobs (must fail), signing dropped then restored (the gap still fails), an older-line patch tag descended from a signed release (must fail), a tag that does not resolve to a commit (must fail, with or without a signed release to compare against), a `git merge-base` error such as a missing object (must fail, never skip), a shallow clone or an unrecognized shallow answer from an old git (must fail), a backfilled tag not making other pre-signing tags fail, a fixture naming a signing job only in a comment or as an indented key (must not count as signed), the repo's `.gitlab-ci.yml` still defining the signing jobs, backfill versus tag-only identity, every reference accepted as a gap (zero verified must fail), no tag, no registry, and the two regexps matching the documented ones. Run it on demand from a workstation with registry credentials in `~/.docker/config.json`: `ATTEST_CHECK_COUNT=1 CI_REGISTRY_IMAGE=registry.gitlab.com/visiban/visiban bash scripts/check-release-attestations.sh` (needs `crane`, `cosign`, `jq`; read-only). **Red means** a signature or SBOM attestation is missing or does not verify for a named `registry/image@digest`, or none were found at all. **Runbook:** read the failing line. If `.sig`/`.att` tags are gone from the GitLab registry, check the cleanup keep-regex (#1541, [Container image retention](../administration/container-image-retention.md)), then re-attach with the manual `image-attest-backfill` job (`BACKFILL_TAG=<tag>`) after comparing digests with the release log, and add the tag to `ATTEST_BACKFILLED_TAGS` in `.gitlab-ci.yml` because backfilled signatures carry the `@refs/heads/main` identity. **Pre-signing releases:** releases cut before #1153 are out of scope, not failures. Backfilling one is optional and is a Maintainer decision: run `image-attest-backfill` (`BACKFILL_TAG=<tag>`) after comparing digests, then add the tag to `ATTEST_BACKFILLED_TAGS` so this job starts guarding it. A tag listed there that is not signed fails like any other. Only tags whose own `.gitlab-ci.yml` defines the signing jobs anchor the ancestry check, so backfilling one old tag does not make the pre-signing tags after it fail; each backfilled tag is checked on its own. **First signed release:** the self-test checks the signing jobs in the working tree's `.gitlab-ci.yml`, not in any tag, so inspect the first Nightly run after the first release cut since #1153 once. It must show `== <that tag>` with `ok` lines, not the `no release has been cut since image signing shipped` notice. This self-test also runs in merge request pipelines (`check-release-attestations-selftest`, #1610), so renaming or dropping the signing jobs fails the MR, not the next night. The one-time inspection is tracked in #1610. A red `descends from a signed release, but its .gitlab-ci.yml does not define every job in` line means a release pipeline ran without the signing jobs: restore them, then backfill that tag. Do not lower `ATTEST_CHECK_COUNT` to dodge it. Accepting every reference as a gap still fails: the zero-verified guard exits 1 when no attestation was verified at all, so the exception list can never silence the whole job. A `manifest not readable` line is a missing image, so start with `check-release-images`. |
| `scripts/docker-push-retry.sh` | sourced in the `script:` of `backend-docker-push-arm64` / `frontend-docker-push-arm64`; self-test runs in `arm64-runner-preflight` (release tags) | Bounded retry around `docker push` for the persistent arm64 shell runner, whose daemon can hit a transient cross-repo blob-mount failure a fresh kaniko container never sees (#1205, ported from TruePPM). 3-case self-test with a stubbed `docker` (the stub hook is honored only under `--self-test`, never from a CI variable): succeeds on a later attempt, gives up after exactly the max, and never re-pushes a clean push. Needs no daemon, so it runs on the preflight's plain alpine image. |
| `scripts/attest-image-sbom.sh` | `backend-image-attest` / `frontend-image-attest` (release tags, after `*-manifest`), `image-attest-backfill` (manual, `main`), and `image-attest-selftest` (MRs touching the script, `docs/administration/image-verification.md` or `.gitlab-ci.yml`; also `main`) | Signs each released image (`cosign sign --recursive`: index + both platform manifests) and attests a syft CycloneDX SBOM to **each** platform digest, on both registries, then verifies in the same job (#1153). 67-case self-test: the pure assertions against fixture JSON (single-arch manifest, missing `linux/arm64`, temp-path or wrong-arch SBOM name, foreign-arch package purl, zero packages, `verify-attestation` returning nothing or a wrong-arch SBOM among several, an attestation whose subject is another digest, the CI-only refusal, a multi-line/empty/metacharacter `--tag`, a `VERIFY_IDENTITY` variable that must not override the checked identity, and the documented tag-only and backfill identity regexps accepting/rejecting tag, `main` and `visiban-enterprise` identities) and the whole flow against stubbed `crane`/`syft`/`cosign` (attests platform digests never the index, idempotent re-run, `--force`, nothing signed when an arch is missing, a skip that logs which certificate identity matched, a mutated copy without `--recursive` failing its post-sign verify, and a tag job refusing to skip on a backfill `main`-identity signature while backfill accepts a tag one, an index-only signature that must not count as a skip, and a single missing platform SBOM that gets re-attested alone). The stub `cosign` records who signed and honors `--recursive` and `--certificate-identity(-regexp)`, so those cases exercise the real matching. Refuses to sign or attest unless `GITLAB_CI`, `CI_JOB_ID` and `SIGSTORE_ID_TOKEN` are set; `--dry-run` resolves digests read-only anywhere. See [Verifying release images](../administration/image-verification.md). |
| `scripts/check-pipeline-schedules.sh` | `schedule-config-check` (scheduled pipelines only) | #1213: `nightly-load-test`'s GitLab pipeline schedule was never configured, and nothing asserted it existed — same failure shape as `check-release-images`. Self-test stubs `SCHEDULE_PROBE` with fixed JSON covering a covered variable, one with no schedule at all, one on an `active:false` schedule, one set to `"false"`, an `SCHEDULE_AUDIT_ACCEPTED_GAPS` entry, a probe failure (must fail open, not report a false MISSING), a CI file with no schedule-gated rules at all, and (#1383) the real probe falling through from a rejected `CI_JOB_TOKEN` to `GITLAB_API_TOKEN`. See [Nightly load test § The schedule](nightly-load-test.md#the-schedule). |
| `scripts/check_mutation_score.py` | `mutation-score-selftest` (MRs touching the script, the CI file or any `backend/**/*.py`; also main) and `backend-mutation-report` (the Weekly mutation testing schedule only, with `MUTATION_TEST=true`) | #1384, ported from TruePPM's `check_mutation_score.py`. Exports mutmut 2.5.1's `.mutmut-cache` to a stats JSON (2.x has no `export-cicd-stats`), merges the parallel shards per target and then over all targets (`--expect-shards NAME=N,...`, printed by `backend/mutmut_config.py expect-shards`: a missing shard, a missing or unexpected target is exit 2, so a dead shard is never summed into a smaller complete run; a target's shards must also agree on `total` and their non-skipped mutants must add up to it), prints each target's score and the merged one, and gates the merged adjusted score with `MUTATION_MIN=0.90` (#1384; exit 1 below it, the jobs stay `allow_failure: true` until the follow-up on #1384). `--export-cache` drops mutmut 2.5.1's phantom cache rows (a mutant filed under another line with the same text, which is never run) and limits a class target to its lines (`--line-range`). Reports a **raw** and an **adjusted** score (#1503): adjusted leaves out mutants proven equivalent with `# pragma: no mutate -- <reason>`, which mutmut never generates, so `--export-cache` counts them from the source (`excluded`, per target like `total`; a class target counts only its own lines); `MUTATION_MIN` gates the adjusted number. `--check-pragmas backend` (also run by `mutation-score-selftest`) fails any pragma with no reason and exits 2 on a missing path or a tree with no `.py` files; `--export-cache` exits 2 if a file with pragmas yields equal mutant counts, if the cache holds no generated mutant (or, with `--source`, none for the target's file: the run died before mutating), or if a non-generated row carries a verdict; the report exits 2 for any target with `total` 0 or nothing scoreable, so a dead target never drops out of the merged score. Report-only when `MUTATION_MIN` is unset (the weekly job sets it); exit 2 (not measured: missing, malformed or inconsistent shard stats, untested mutants, or zero scoreable mutants) applies even then, and a floor outside (0, 1], such as `95` or `0`, is also exit 2 (a config error, raised before any stats are read, so no merged file is written). 111-check self-test (120 with mutmut importable; the weekly `backend-mutation` job runs it with mutmut installed) (run on MRs by `mutation-score-selftest`, and in the report `script:` before the real call): above, at and one mutant below a floor, a floor of exactly 1, timeouts counted as killed, `suspicious` not, `skipped` excluded, shards summed, a missing shard, shards with unequal totals, an uncovered or doubly covered mutant, a shard with no `total`, malformed and missing inputs, unfinished and empty runs, report-only, out-of-range floors from `--min` and `MUTATION_MIN`, `--write-merged` writing the real module total and still writing (with a `not_measured` reason) on a not-measured run and a missing shard, raw versus adjusted scores and the pragma reason rule, several targets merged (the floor failing on the merged score while one target passes, a missing, extra or short target, per-target consistency, the per-target lines and artifact section), a cache export that drops a phantom row (and refuses, exit 2, a non-generated row that carries a verdict), counts a generated mutant with no row as untested and honors `--line-range`, a cache export from a SQLite fixture in mutmut's schema (including a path containing `?`, `#`, `%` and spaces, to prove the read-only URI is percent-quoted), and path containment (a stats, `--write-merged` or `--export-cache` path outside the allowed roots, or reached through an escaping symlink, is exit 2 with nothing written). |
| `backend/mutmut_config.py` | `mutation-score-selftest` (`self-test --ci-file .gitlab-ci.yml`; MRs touching the CI file or any `backend/**/*.py`; also main) | #1384. The mutation target table (`TARGETS`): every source file, test file and class exists; a class target's `ast` range equals the class span read from the text; the hook's skip decision, run for every shard, runs each in-range mutant exactly once and nothing outside the range, with shard sizes within one mutant; a hand run (no `MUTATION_SHARD`) runs the whole range; the shard total is at most 50 (GitLab's `needs:` cap for the report); and `parallel:` on `backend-mutation` equals the shard total. With mutmut importable it uses the real mutants, otherwise stand-ins on every line. |
| `scripts/fuzz_deep_file_issue.py` | `backend-schema-fuzz-deep` (Nightly schedule only) | #1383: the deep fuzz job is `allow_failure: true`, so a finding shows as a yellow job in a green pipeline and emails nobody. This script, run from `after_script` on failure, keeps one open tracking issue: it files it, or comments on it when it is already open. Self-test (run in `script:` before the fuzz) covers report-only with no token (no API call at all), a comment on an existing exact-title match (a near-miss search hit must not count), a new issue via the `KAIZEN_API_TOKEN` fallback, failing open on an API error, and quick-action smuggling: a multi-line `FUZZ_SEED` becomes `invalid`, and no CI-variable text can start a body line with `/`. The job files only when a marker written after the self-test exists, so a self-test or setup failure is never reported as a schema-fuzz finding. |
| `scripts/resolve_fuzz_seed.py` | `backend-schema-fuzz` (and, via `extends:`, the deep nightly and `backend-schema-fuzz-git-lens`) | #1207: MR pipelines cannot take pipeline variables, so the documented `FUZZ_SEED` replay was impossible on a feature branch. The script picks the seed: explicit `FUZZ_SEED` variable, then a `Fuzz-Seed: <n>` trailer on the MR head commit (`CI_COMMIT_MESSAGE`, merge request pipelines only), then random, and logs which. Every value is validated as a plain non-negative integer below 2**64 because it comes from a commit message. Self-test (run in `script:` before the fuzz) covers trailer parsing, case-insensitivity, last-trailer-wins, variable precedence, ignoring the trailer off MR pipelines, and rejecting non-integer, shell-metacharacter, negative, empty, unicode-digit and oversized values. |
| `scripts/sonar-scan.sh` | `sonar-scan-selftest` (MRs touching the script, `sonar-project.properties`, or CI file; also main) | #1370: the rewrites that make SonarCloud resolve backend/frontend coverage paths; a regression silently reads 0.0%. Self-test fixtures the backend `<source>` injection (and a non-empty `<source>` no-op), the lcov `SF:src/` prefix, untouched originals, and missing-report tolerance. Runs `sh` on alpine; the scan itself is the scheduled `sonar:scan`. |
| `scripts/check-sonar-exclusions.sh` | `lint:sonar-exclusions` (MRs touching `sonar-project.properties`, the script, or the CI file; also main) | #1380, ported from TruePPM's `check-sonar-exclusions.sh`: a `sonar.issue.ignore.multicriteria` glob that matches no tracked file is dead or has silently drifted (a rename un-suppresses findings with nothing going red). Pure `git ls-files` matching, no network or `SONAR_TOKEN`. Globs use real Ant semantics (`**/est/**` is dead). Self-test plants a dead glob, an Ant-dead glob, `*.ts` globs (literal, `**/` and mid-`**` spellings) over a directory that also holds `.tsx`, an unlisted criterion, an orphan `.resourceKey`, an indexed criterion with no `.resourceKey`, and a ghost index id; each case must fail with its own check's message, and the real file must pass. #1425 added check 4b (each criterion's own comment must name its rule by S-number or RULE_TITLES title; self-test: rule not named, wrong rule named, title accepted) and an opt-in `--online` check 5 (every `ruleKey` is active in the SonarCloud quality profile) run nightly by `sonar:rules-check`, never on MRs; it fails open on no token, network error or unparseable or empty response, and its self-test drives it from fixture JSON (`SONAR_API_FIXTURE_DIR`) for rule-inactive, no-token, API-error, unparseable, zero-rules and token-not-leaked cases. |
| `scripts/wait-for-main-pipeline.py` | `release-main-pipeline-guard` (release tags; on `main` it runs the self-test and `--check-ci-file`, then exits) and `release-main-pipeline-guard-selftest` (MRs touching the script, `scripts/_paths.py`, or the CI file; also main) | #1154: every tag-pipeline publish job `needs:` the guard, which refuses unless the tagged commit's own `main` pipeline is green job by job, `allow_failure` jobs included. The self-test stubs the GitLab API and covers: green, any top-level pipeline status (`manual`, `running`, `failed`, ...) when every required job is green, top-level `success` with a required job failed, a failed `allow_failure` job, a missing always-required job, a legitimately absent change-conditional job, skipped/manual/canceled, no pipeline, HTTP/non-JSON/wrong-shape errors, newest push pipeline over a schedule one, a failure on the second jobs page, retried jobs in either order, running then timeout, the `dep-scan-osv` warn exit, parallel instances, an unknown status, an unset `GITLAB_API_TOKEN` (refused before any request), 401/403/404 refusing at once while 429/5xx are retried, and the token never being sent as `JOB-TOKEN` or printed. `--check-ci-file` fails when a listed job is not in `.gitlab-ci.yml` or a publish job does not list the guard in its `needs:`. It also fails when a publish job needs the guard only with `optional: true`, when an `ALWAYS_REQUIRED` job no longer runs automatically on every `main` pipeline (`changes:` or `when: manual` on its main rule), when a job outside `EXEMPT_JOBS` can be `manual` on `main`, and when an unlisted job that can run on a tag pipeline sits in the `deploy` stage or `needs:` a publish job without being in `PUBLISH_JOBS` or `TAG_READONLY`. Rules are read through `extends:` and `<<:` anchors, first match wins. Each `if:` is evaluated (`||`, `&&`, `==`/`!=`), and an unknown condition always counts against the job. The one shape it does not claim to catch is a job that publishes from a non-deploy stage and needs no publish job. The self-test also covers a pipeline with no jobs, and a `CI_COMMIT_SHA` overridden to a commit other than the checked-out one. Both refuse. |

`scripts/assemble-changelog.sh` also ships a `--self-test` (added alongside this page,
covering the exact version-dotted-slug incident that motivated #1093), but is not wired into
any CI job — see below.

## What `trivy-scan` covers in the Helm chart

`trivy fs` renders a Helm chart before it scans it, and the chart's render-time guards
(`templates/_validate.tpl`) reject placeholder values. Without help trivy logs
`Skipping chart ... validate.yaml` and scans no template (#1536). The job therefore passes
`--helm-values helm/ci/trivy-values.yaml`, a render-only values file (arbitrary, non-secret
values; never use it to install), and fails if `trivy-report.json` has no result for `helm/visiban/templates/` or if the `Skipping chart` line ever reappears (two checks, so a reworded log line cannot hide a skip).

- **Scanned:** the chart's default render plus NetworkPolicies, the scheduled-job CronJobs,
  the OIDC env block and the SMTP env block (those are switched on in the values file so
  their templates render). Misconfiguration findings (for example `privileged: true`) of
  HIGH or CRITICAL severity fail the job like any other finding.
- **Not scanned:** public demo mode (`values-demo.yaml` is a different render shape that
  conflicts with the SMTP/OIDC settings above), the bundled `postgresql` subchart tarball,
  and the other `values-*.yaml` overlays. Add a template or a new optional resource to the
  values file when it is gated behind a flag that is off by default.

## Path containment for CLI arguments

Gate scripts that open files named on the command line or via `--root` do so through `scripts/_paths.py::resolve_within` (#1377). It canonicalizes the path (collapsing `..` and following symlinks) and only then checks it sits under an allowed root, so a symlink that leaves the tree is rejected too. A rejected path is a "cannot run" outcome (exit 2 for the rbac, ws-event and broadcast gates), never a clean result.

- `--root`-based gates (`check-rbac-coverage.py`, `check-ws-event-reachability.py`, `check-broadcast-deferral.py`) confine every read to `--root`.
- Other file arguments (`--input`, `--state`, `--declined`, `--write-state`, `--token-file`, `--budget-file`, `--check-ci-file`, `--output`, `--schema`, `--types`, `--evidence-out`) must resolve under the repository, the current directory, or the system temp directory (Python's `tempfile.gettempdir()`: `/tmp` on the Linux CI runners, `$TMPDIR` such as `/var/folders/...` on macOS, where a literal `/tmp/...` path is rejected; use `"${TMPDIR:-/tmp}/..."`). `kaizen_fastpath_proposal.py --table` may also resolve under `~/.claude/`, where the global fast-path table lives; it is read only. The temp roots are trusted only on ephemeral single-tenant runners; there is no ownership check. A filesystem-root working directory is never treated as a root.
- `kaizen_gate_ledger.py` validates `--window` (1..100) and `--project` (an allowlist: `visiban/visiban` or `visiban/visiban-enterprise`) before they reach the `glab` argv.
- `check-added-files-covered.mjs` rejects a `--target-ref` that starts with `-`.

Run `python scripts/_paths.py --self-test` to exercise the helper (`..` traversal, symlink escape, filesystem-root cwd); the `rbac-coverage` job runs it.

## Scheduled pipelines

A scheduled pipeline on `main` runs the **whole** pipeline, not just the schedule-gated jobs:
the `$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH` rules match a schedule, and `changes:` rules
evaluate true on one. Every extra schedule therefore costs a full pipeline (about 48 jobs).
So the project keeps **three** schedules (#1383, #1384), not one per job. All three use the `America/New_York` time zone so their local start times hold across daylight saving, and they sit in the 00:00 to 07:00 ET window, at least 90 minutes apart, clear of the TruePPM project's own schedules:

| Schedule (id) | Cron (`America/New_York`) | Variables | Owner | Jobs it adds | What red means |
|---|---|---|---|---|---|
| Nightly (CVE/OSV, Sonar, deep fuzz, kaizen) (4176726) | `0 3 * * *` (03:00 ET) | `CVE_SCAN`, `OSV_SCAN`, `SONAR_SCHEDULED`, `FUZZ_DEEP`, `KAIZEN_YIELD_WATCH` (all `true`) | maintainers (schedule owner: `kellyhair`) | `backend-dep-scan`, `frontend-dep-scan` (blocking); `dep-scan-osv` (blocking on HIGH/CRITICAL, warns otherwise); `trivy-scan` (blocking since #1072: HIGH/CRITICAL vulnerability, misconfiguration and secret findings all count; it runs on MRs that change its inputs and on Nightly via `CVE_SCAN=true`, not on every `main` push (#1267), and accepted findings live in `.trivyignore.yaml` with an expiry); `sonar:scan`, `backend-schema-fuzz-deep`, `check-release-attestations` (blocking, #1542); `kaizen-yield-watch` (`allow_failure: true`) | **Red:** a dependency on `main` has a new HIGH/CRITICAL advisory, a `trivy-scan` finding appears (a new misconfiguration or secret counts too) or a `.trivyignore.yaml` entry expires, or an ordinary `main` job failed. Fix or document it (an expiring `IgnoredVulns` entry for OSV). **Yellow `backend-schema-fuzz-deep`:** a real API contract defect, never a flake (#1165); see its tracking issue. **Yellow `sonar:scan`:** the SonarCloud dashboard did not refresh that night. |
| Nightly load test (#1082) (4463581) | `0 0 * * *` (00:00 ET) | `LOAD_TEST_SCHEDULE=true` | maintainers (schedule owner: `kellyhair`) | `nightly-load-test` (blocking) | A p95 budget was exceeded; see [Nightly load test](nightly-load-test.md). |
| Weekly mutation testing (#1384) (4485984) | `0 6 * * 0` (Sunday 06:00 ET) | `MUTATION_TEST=true` | maintainers (schedule owner: `kellyhair`) | `backend-mutation` (50 shards) and `backend-mutation-report` (both `allow_failure: true` until the follow-up on #1384 makes the report blocking) | **Yellow `backend-mutation-report`:** either the merged adjusted mutation score is under the 0.90 floor (exit 1; the log names any target under it on its own), or the run was not measured (exit 2: a shard or target died, or finished with untested mutants). The log says which. See [Mutation testing](mutation-testing.md). |

All three schedules also run every ordinary `main` job, plus the jobs that use any scheduled
pipeline as their slot: `schedule-config-check`, `check-release-images`,
`cleanup-merged-branches`. `check-release-attestations` is narrower: it runs only on the
schedule that sets `CVE_SCAN` (Nightly), so it needs no schedule of its own. The helm and compose drills (`helm-install`, `helm-netpol`,
`compose-prod-drill`) skip any schedule that sets `SONAR_SCHEDULED`, so they run on the
load-test and weekly mutation schedules. The load test keeps its own schedule, three hours
earlier than the Nightly one, because its latency budgets are noisy on a busy runner. Mutation
testing keeps its own weekly schedule because 50 shards are about 27-29 runner-hours (see
[Runner load](mutation-testing.md#runner-load)), which did not fit alongside the Nightly jobs. `backend-schema-fuzz`, the MR job, never runs on
a schedule; `backend-schema-fuzz-deep` replaces it there.

`seed-demo-data` has no schedule on purpose (#1232): it is manual-only on `main`, because the
try.visiban.com demo now runs from the Helm chart's demo mode (see
[Demo deployment](../maintainers/demo-deploy.md)) rather than a weekly CI reseed.
`SCHEDULE_AUDIT_ACCEPTED_GAPS` is empty, so every schedule-gated variable must have an active
schedule. Its last temporary entry, `MUTATION_TEST` (#1384), was removed once a schedule
carried the variable (first the Nightly one, now the Weekly mutation testing one).

### Changing a schedule

Schedules are GitLab project configuration (**Build → Pipeline schedules**), not files in this
repository. `schedule-config-check` runs on every scheduled pipeline. It fails if any
`$CI_PIPELINE_SOURCE == "schedule" && $VAR == "true"` rule in `.gitlab-ci.yml` has no
active schedule setting `VAR=true`, unless the variable is listed in
`SCHEDULE_AUDIT_ACCEPTED_GAPS`.

!!! warning "The check only asserts anything when `GITLAB_API_TOKEN` is configured"
    A job's `CI_JOB_TOKEN` cannot read pipeline schedules. Without a `GITLAB_API_TOKEN` CI
    variable, the lookup is
    inconclusive and the job **warns and passes**, and a schedule missing a variable goes
    unreported, which is the gap #1213 was filed over. The variable has existed on
    `visiban/visiban` since 2026-10-31 (#1996), owned by a Maintainer bot, so the check
    asserts from the next scheduled pipeline on. A red `schedule-config-check` there names a
    real gap the check could not see before. If it is ever removed or its owner drops below Maintainer, the check either
    falls back to warning or reports every schedule-only variable as `MISSING`. Before
    #1383 the script also stopped at the rejected job token instead of trying
    `GITLAB_API_TOKEN`. It now falls through to it. The variable is a personal access token
    with `read_api` scope. For this check its owner needs **Maintainer**, or must own the
    schedules, because GitLab returns schedule `variables` only to them. Project access tokens
    need Premium on GitLab.com, and the `visiban` group is on Free. See
    [Tokens and Rotation](../maintainers/tokens-and-rotation.md#gitlab_api_token-and-the-release-guard).

Once `GITLAB_API_TOKEN` is configured, the order of a change matters:

- **Adding a schedule-gated job:** add the variable to a schedule **first**. Extra variables
  that no rule reads are harmless. Then merge the rule. In the reverse order, the next
  scheduled pipeline reports the variable `MISSING`.
- **Removing a schedule-gated job:** merge the removal first, then drop the variable from the
  schedule.

The check only reads `.gitlab-ci.yml` from the commit the schedule runs, so it never fails an
MR or push pipeline. It fails the next scheduled pipeline on `main` after the merge.

### The README pipeline badge

**Decision (#1383): the README badge keeps tracking the latest `main` pipeline, schedules
included.** A red scheduled pipeline turns the badge red, which is deliberate. Both schedules
feed it, including the 03:00 load-test pipeline. GitLab's pipeline badge
can filter by ref and `ignore_skipped` but not by pipeline source, and the shields.io GitLab
pipeline badge reads the same latest-pipeline-per-ref data. A schedule-free badge would mean
running and maintaining a new endpoint, a service this project does not have. More
importantly, every reason the badge can go red is a real problem with `main`, not a stochastic
or external blip. Visiban is self-hosted, so for someone deciding whether to deploy `main`,
that is exactly what a public status badge should show.

The badge can go red for three reasons:

- `nightly-load-test` goes over a latency budget. It is blocking and the noisiest of the
  three, because budgets move on a busy shared runner. The 2026-09-30 red was this.
- A real HIGH/CRITICAL CVE or OSV advisory lands against a dependency of `main`, or `trivy-scan` (blocking since #1072) finds an unsuppressed HIGH/CRITICAL vulnerability, misconfiguration or secret, or an entry in `.trivyignore.yaml` expires.
- An ordinary `main` job really fails in a scheduled run (for example, the 2026-10-01
  `frontend-test` red).

Deep fuzz, Sonar and kaizen are `allow_failure: true` and **cannot** turn the badge red. The
load test is the case most likely to reopen this decision. If its noise starts making the
badge meaningless, the fix belongs in the load test's budgets, not in the badge. To revisit the
decision, change this section and `README.md` together.

## Known gaps and deferred work

Not every bespoke script called out when #1093 was filed got a self-test in the same pass.
Deferred deliberately, not silently:

- **`scripts/close-milestone-issues.sh`** — an action script (closes GitLab issues via
  `glab`), not a detection/gate script: there is no pass/fail verdict to prove still fires.
  A meaningful self-test would need to mock the `glab` API surface, which is a larger lift
  than this issue's scope. Not wired into `.gitlab-ci.yml` either, so the parity meta-gate
  does not (and should not yet) flag it.
- **`manage.py check_migration_concurrency`** — the Django management command described in
  `docs/development/database-migrations.md`. Real detection logic with the same silent-green
  failure mode as everything else on this page, but it is not a file under `scripts/`, so
  today's meta-gate cannot point at it. Giving it a `--self-test` subcommand and extending
  the meta-gate to management commands is follow-up work, not assumed done here.
- **The ~19 inline `- |` shell blocks in `.gitlab-ci.yml`** (e.g. `changelog-check`'s
  `git merge-base` / label-lookup / path-stripping logic) are the same risk class but have no
  script file to self-test. Extracting the highest-risk ones into standalone scripts (which
  would then fall under this rule automatically) is the natural next step, evaluated
  case-by-case rather than as a single sweep.

## Why this matters here specifically

Several CI jobs in this repo run on `alpine:3.19`, whose `grep`/`sed` are BusyBox, not GNU —
no `--exclude-dir`, and subtly different behavior under `set -o pipefail` (a `grep -q`
short-circuit sends `SIGPIPE` upstream, which `pipefail` turns into a false pipeline
failure — found and fixed in `check-gate-selftest-parity.sh` itself while writing it; see the
comment above `set -eu` in that script). `backend-lint` already ends a line with `|| true`
(on its secondary Code Quality report step, not its blocking `ruff check` line — but the
shape is exactly the hazard this page exists to guard against elsewhere). Write and test
gate scripts assuming BusyBox and a bare `set -eu`, not GNU tools or `pipefail`, unless you
have verified the specific behavior you rely on.
