# SonarCloud is an advisory second opinion that never blocks a merge
<a id="sonarcloud"></a>

[SonarCloud](https://sonarcloud.io/project/overview?id=visiban_visiban) gives a second, independent read of code quality: bugs, vulnerabilities, security hotspots, maintainability, duplication, and test coverage. It runs on a schedule and never blocks a merge request.

**Why it matters:** Contributors and maintainers need to know what Sonar checks, how coverage gets to it, and what the quality policy is.

For the operational side, skip to the [token](#sonar_token), the [pipeline schedule](#the-pipeline-schedule), and [what to do when the nightly run is yellow](#when-the-nightly-sonarscan-is-yellow). The token's owner and expiry are not recorded anywhere yet, so the first sign of an expired token is a yellow job.

## What runs and when

| Piece | Where | Trigger |
|---|---|---|
| `sonar:scan` | `.gitlab-ci.yml`, `security` stage | Scheduled pipelines only, when the schedule sets `SONAR_SCHEDULED=true` |
| `sonar-scan-selftest` (member of `lint-selftests-alpine`) | `.gitlab-ci.yml`, `lint` stage | MRs that touch `scripts/sonar-scan.sh`, `sonar-project.properties`, or the CI file; also `main` |
| `lint:sonar-exclusions` (member of `lint-selftests-alpine`) | `.gitlab-ci.yml`, `lint` stage | MRs that touch `sonar-project.properties`, `scripts/check-sonar-exclusions.sh`, or the CI file; also `main` |
| `sonar:rules-check` | `.gitlab-ci.yml`, `security` stage | Scheduled pipelines only, when the schedule sets `SONAR_SCHEDULED=true`; advisory (`allow_failure`) |
| `sonar-open-issues-selftest` (member of `lint-selftests-alpine`) | `.gitlab-ci.yml`, `lint` stage | MRs that touch `scripts/sonar-open-issues.sh` or the CI file; also `main` |

`sonar:scan` runs on the **Nightly** pipeline schedule (05:45 ET), never on MR or push
pipelines, so day-to-day pipeline time is unchanged. It's `allow_failure: true`: a SonarCloud
or network problem shows as a yellow job in an otherwise green pipeline and doesn't turn the
nightly red. It doesn't wait for SonarCloud to finish computing the quality gate
(`-Dsonar.qualitygate.wait=false`), because it refreshes a dashboard and isn't a merge gate.

Because nothing alerts on a yellow `sonar:scan`, a broken scan is only noticed by looking at
the schedule's pipeline history or at the dashboard's last-analysis date. [When the nightly `sonar:scan` is yellow](#when-the-nightly-sonarscan-is-yellow) says how to check.

The schedule is shared with the other nightly jobs; see
[Scheduled CI pipelines](ci-gates-schedules.md) for the full schedule table.

## Checking touched files before you push

`scripts/sonar-open-issues.sh <file>...` asks SonarCloud's public API (no token) for open `BUG`, `VULNERABILITY`, and `TO_REVIEW` hotspot findings and prints the ones on the files you name. The `completeness-check` gate runs it on `git diff --name-only origin/main...HEAD`; a finding on a touched file is reported as a GAP to fix it on the branch or defer it to an open issue named in the MR.

```bash
git diff --name-only origin/main...HEAD | xargs scripts/sonar-open-issues.sh
```

**Watch out:** It sees only what the last nightly scan of `main` found. Findings your branch introduces appear after it merges. It exits 0 on every lookup outcome and prints `sonar: lookup unavailable (<reason>)` when SonarCloud cannot be reached, so read the output rather than the exit code.

## How coverage reaches Sonar

SonarCloud doesn't run tests. It imports the coverage reports that the `test` stage already
produces. `sonar:scan` declares `needs:` on both producer jobs with `artifacts: true`:

| Report | Produced by | Format | Imported through |
|---|---|---|---|
| `backend/coverage.xml` | `backend-test-coverage` | Cobertura XML | `sonar.python.coverage.reportPaths` |
| `frontend/coverage/lcov.info` | `frontend-test` | LCOV | `sonar.javascript.lcov.reportPaths` |

!!! warning "Unrewritten reports read as 0% coverage"
    The scanner runs from the repository root, and neither report resolves from there as emitted. Left alone, it reads the report, resolves zero files, and reports 0.0% coverage with no error. `scripts/sonar-scan.sh --prep-only` writes a rewritten copy of each report, and `sonar-project.properties` points at the copies:

| Original | Rewritten copy | Rewrite | Why |
|---|---|---|---|
| `backend/coverage.xml` | `backend/coverage.sonar.xml` | An empty `<source></source>` becomes `<source><repo>/backend</source>` | The report lists filenames relative to `backend/` with no source root. |
| `frontend/coverage/lcov.info` | `frontend/coverage/lcov.sonar.info` | `SF:src/...` becomes `SF:frontend/src/...` | Vitest records paths relative to `frontend/`. |

**Yes, but:**

- **`backend/coverage.xml`:** `backend/.coveragerc` sets `relative_files = true` so parallel test shards can combine, which is what causes this.

- The originals are never modified, because GitLab's coverage tooling still reads them.
- A missing report only prints a warning, so one failed producer doesn't abort the whole scan.
- The script prints how many class entries and `SF:` files each rewritten report lists and warns when the count is zero, so the nightly log shows whether paths resolved.
- `sh scripts/sonar-scan.sh --self-test` proves both rewrites against fixtures; the `sonar-scan-selftest` (member of `lint-selftests-alpine`) job runs it.

See [Testing § SonarCloud coverage import](testing.md#sonarcloud-coverage-import-1370).

## What Sonar does not count or flag

Two different lists control this, and they are easy to confuse.

**`sonar.exclusions`** removes files from analysis entirely: no issues, no duplication, no
coverage. It lists only test code, which Sonar reads through `sonar.tests` instead.

**`sonar.coverage.exclusions`** keeps files in analysis (issues and duplication are still
reported) but removes them from the coverage denominator. Each entry is justified in a comment
in `sonar-project.properties`:

| Entry | Why it's out of the coverage denominator |
|---|---|
| `**/tests/**`, `**/test_*.py`, `**/conftest.py`, `**/*.test.ts`, `**/*.test.tsx`, `frontend/src/test/**` | Test code is the measuring instrument, not the subject |
| `frontend/e2e/**` | Playwright specs assert flows; they aren't themselves covered |
| `**/migrations/**` | Auto-generated schema operations. Data-migration logic is tested through the function it calls |
| `scripts/**`, `backend/scripts/**` | Repo tooling (CI gate scripts, release helpers) |
| `backend/factories.py` | Test-data factory module |

**Yes, but:**

- **`scripts/**`, `backend/scripts/**`:** None of it ships in an image or bundle, and no test runner instruments it.

!!! warning "Do not exclude source to reach a number"
    Nothing under product source is excluded to reach a number. If you are tempted to add an exclusion because a file is hard to cover, write the test instead.

**`sonar.issue.ignore.multicriteria.*`** silences one rule for one path, for findings that were triaged and confirmed as false positives.

- Every criterion carries a comment saying why, and the comment must name its rule.
- The `lint:sonar-exclusions` (member of `lint-selftests-alpine`) job (`scripts/check-sonar-exclusions.sh`) fails when a criterion's glob matches no tracked file, which is what a rename looks like when it silently un-suppresses findings.
- The nightly `sonar:rules-check` job adds an online check that every rule key is still active in the project's quality profile (fail-open: no token or an API error warns and passes).

See [Suppression Markers § SonarCloud suppressions](suppressions.md#sonarcloud-suppressions).

These properties apply only to CI-based analysis (the `sonar:scan` job and a local `scripts/sonar-scan.sh` run). SonarCloud's Automatic Analysis ignores `sonar-project.properties`, so it must stay off for this project.

When you add a Django app that has a `tests/` directory, add that directory to `sonar.tests` and keep it in step with the `backend/*/tests/**` exclusion. The two lists are maintained by hand.

## Sonar rules mirrored in ESLint
<a id="sonar-rules-mirrored-in-eslint"></a>

Sonar scans `main` nightly, so a branch can't see the findings it introduces. Where a Sonar rule has an ESLint equivalent, a lint job enforces it on every MR instead.

| Sonar rule | What it flags | Lint rule | Config | CI job | Status |
|---|---|---|---|---|---|
| `typescript:S9383` | Floating promise | `@typescript-eslint/no-floating-promises` | `frontend/eslint.typeaware.config.js` | `frontend-lint-typeaware` | `error` (type-aware, `projectService`; four processes, see below); the job is `allow_failure: true` for now, see below |
| `typescript:S1082` | Click handler with no key handler | `jsx-a11y/click-events-have-key-events` | `frontend/eslint.config.js` | `frontend-lint` | `error` |
| `typescript:S7727` | Function reference passed to an array callback method | `unicorn/no-array-callback-reference` | `frontend/eslint.config.js` | `frontend-lint` | `error` (only this rule, not the unicorn preset) |
| `python:S1244` | Float equality | none | none | none | Uncovered: ruff runs with its default rule set and has no equivalent enabled, and `scripts/` is not linted by ruff at all (`ruff check backend/`) |
| `python:S5332` | Clear-text `http://` literal | none | none | none | Uncovered: neither ruff (default rules) nor bandit flags a bare URL literal, and `scripts/` is not scanned by either (`ruff check backend/`, `bandit -r backend/ clients/python/`) |

### Why the floating-promise rule has its own config and job

`no-floating-promises` needs type information, so ESLint has to build the TypeScript program for all of `src/` (`parserOptions.projectService`). That costs several times the memory of the untyped lint. With the rule in `eslint.config.js`, `npm run lint` died with `Reached heap limit` under `frontend-lint`'s `--max-old-space-size=1024`, and `frontend-lint` cannot raise its ESLint cap: a 1500 MB job-wide cap was already OOM-killed (exit 137) on the 2 GB runner.

Its two `tsc` steps have their own, larger caps: 1792 MB for the app project and 1536 MB for the e2e project. So the rule lives in `eslint.typeaware.config.js`, which enables only that rule, and runs in `frontend-lint-typeaware` with its own heap. `npm run lint` and editors keep the fast untyped parse and never see the rule.

`npm run lint:typeaware` is four ESLint processes, one after the other, so each heap is freed before the next starts (#2532). Peak heap tracks how many files the rule asks for types on, and the 420-odd files in `src/test` dominate it:

| Script | Config | Files |
|---|---|---|
| `lint:typeaware:app` | `eslint.typeaware.config.js` | `src/` minus `src/test/**` |
| `lint:typeaware:test-ad` | `eslint.typeaware.config.js` | `src/test/` entries whose name starts with `a`-`d` |
| `lint:typeaware:test-rest` | `eslint.typeaware.config.js` | the rest of `src/test/` (other letters, uppercase) |
| `lint:typeaware:default-project` | `eslint.typeaware.defaultproject.config.js` | `src/test/cardPeek.test.tsx` only, with `projectService.allowDefaultProject` |

The first three share one config and are partitioned with `--ignore-pattern` complements in `package.json`, not file lists, so a new file or top-level directory under `src/` is linted automatically, exactly once.

A 2026-11-28 check of the four runs' file lists against `find src -name '*.ts' -o -name '*.tsx'` gave 456 + 172 + 249 + 1 = 878 files, 878 in the find, no file in two runs and none missing. The default-project file shares a stem with `cardPeek.test.ts`, so `tsc` skips it and only the default project can parse it.

Rules, plugins and `DEFAULT_PROJECT_FILES` live in `eslint.typeaware.base.js`; add a file there if the main runs report a parse error for another file `tsc` skips.

Measured on 2026-11-28 in `node:22-alpine` with `docker --memory=2g`, using a host `node_modules` mounted read-only (the 2026-11-22 table below used `npm ci` in the container, so compare rows within a date):

| Run | Heap cap | Result | Peak RSS | Wall clock |
|---|---|---|---|---|
| Single run, all of `src/` (before #2532) | 1536 MB | passes | 1.72 GB | 37 s |
| Single run, all of `src/` (before #2532) | 1408 MB | `Reached heap limit` | 1.59 GB | 32 s |
| `app` + `src/test` without the default-project file (single run) | 1408 MB | passes | 1.59 GB | 33 s |
| `app` + `src/test` without the default-project file (single run) | 1344 MB | `Reached heap limit` | 1.53 GB | 41 s |
| `app` | 1536 MB | passes | 1.41 GB | 12 s |
| `app` | 1152 MB | passes | 1.21 GB | 15 s |
| `app` | 896 MB | passes | 1.06 GB | 19 s |
| all of `src/test` in one run | 1280 MB | passes | 1.41 GB | 26 s |
| all of `src/test` in one run | 1152 MB | `Reached heap limit` | 1.33 GB | 29 s |
| `test-ad` | 1024 MB | passes | 1.18 GB | 35 s |
| `test-ad` | 896 MB | `Reached heap limit` | 1.06 GB | 31 s |
| `test-rest` | 1152 MB | passes | 1.20 GB | 16 s |
| `test-rest` | 1024 MB | passes | 1.16 GB | 34 s |
| `test-rest` | 896 MB | `Reached heap limit` | 1.07 GB | 33 s |
| `default-project` | 1536 MB | passes | 0.40 GB | 3 s |

Splitting only the default-project file off the single run was not enough: the main run still needed 1408 MB. Splitting by file count is what helps: all of `src/test` in one process needs about 1280 MB, each half passes at 1024 MB, and non-test `src/` passes at 896 MB.

Every process therefore has at least a third of headroom under the job's 1536 MB cap and peaks well under the 2 GB runner limit. (Timings vary with whether the container was cold; the 12 to 35 s spread is not a property of the split.)

The first measurement on 2026-11-22, for reference (unsplit):

| Run | Heap cap | Result | Peak RSS | Wall clock |
|---|---|---|---|---|
| `npm run lint` (main config) | 1024 MB | passes, 0 errors, 15 warnings | 0.61 GB | 21 s |
| `npm run lint:typeaware` | 1344 MB | `Reached heap limit` | 1.52 GB | 32 s |
| `npm run lint:typeaware` | 1408 MB | passes | 1.59 GB | 25 s |
| `npm run lint:typeaware` | 1536 MB (the job's cap) | passes | 1.66 GB | 19 s |
| `npm run lint:typeaware` | none (Node's default in a 2 GB container) | `Reached heap limit` | 1.18 GB | 13 s |

The job was `allow_failure: true` when a main-pipeline run of the old single process died at the 1536 MB cap (exit 134, `Reached heap limit`) on 2026-11-28 while the same job had passed about 11 minutes earlier (pipeline 3126903899 at 15:51Z, then 3126919278 at 16:02Z).

It stays `allow_failure: true` until it has passed on the real runners: [CI Runners](../maintainers/ci-runners.md) records no runner's memory, and `frontend-lint`'s 1500 MB kill (that job also runs `tsc`) suggests the runner has less headroom than a 2 GB container. Do not raise the cap past 1536 MB; if a process starts hitting the limit as `src/test` grows, split it further with another `--ignore-pattern` pair.

Run it locally from `frontend/`:

```bash
NODE_OPTIONS=--max-old-space-size=1536 npm run lint:typeaware
```

An `eslint-disable` comment for `no-floating-promises` is used by the type-aware run and unused by `npm run lint`. ESLint has no per-rule switch for unused-directive reporting, so `eslint.config.js` filters out only that rule's unused-directive warnings (`typeAwareDirectiveFilter`); an unused directive for any other rule still counts toward `frontend-lint`'s `--max-warnings 15`. The type-aware config turns unused-directive reporting off, because every other rule's directive is unused there.

It also registers the other plugins (with no rules enabled) so their directives resolve; add a plugin there when `eslint.config.js` gains one.

`jsx-a11y/no-static-element-interactions` is deliberately not enabled: it is stricter than Sonar S1082 and would flag widespread existing sites.

Existing violations that couldn't be fixed mechanically carry a `// eslint-disable-next-line <rule> -- SUPPRESSED-UNTIL(#N): <reason>` marker; see [Suppression Markers](suppressions.md). The rules are pinned by `frontend/src/test/eslintSonarRules.test.ts`, which lints a Sonar-shaped example (must fire) and its fixed shape (must report nothing, not even a parse error) against the config that enforces each rule. It also checks that the main config neither enforces `no-floating-promises` nor reports its disable comments as unused, while still reporting an unused directive for any other rule.

## Quality policy

- **Ratings: A / A / A.** Security, Reliability, and Maintainability are each rated A on
  overall code, not only on new code. A rating below A is a defect to fix, not a number to
  explain.
- **No unreviewed security hotspots.** Every hotspot gets reviewed and marked Safe, Fixed, or
  Acknowledged, with a comment saying why. A hotspot is a prompt for a human decision, so
  "Security Review" below A means someone hasn't made one. [The "review every new hotspot" rule](#the-review-every-new-hotspot-rule) describes the
  routine.
- **Suppressions need a rationale and a narrow path.** An ignore criterion states why the
  finding is a false positive or not worth fixing, scopes to the specific file or directory,
  and never widens a glob to make a finding disappear or to make the guard pass. A suppression
  that waits on tracked work follows the `SUPPRESSED-UNTIL(#N)` convention in
  [Suppression Markers](suppressions.md); a permanent one carries a plain reason.
  `lint:sonar-exclusions` (member of `lint-selftests-alpine`) enforces the structural half of this.
- **Coverage targets.** Aim for at least 85% on Sonar, with 80% as the floor. The enforced
  gates are separate; see [Testing § Coverage targets](testing.md#coverage-targets).

Fix findings in code where you can. Suppress only a false positive, and say why in the same change.

## Running a scan locally

Use this to reproduce the nightly result or to check a fix before waiting for the next run.

1. Generate both coverage reports:

    ```bash
    cd backend && pip install -r requirements-test.txt && coverage run -m pytest && coverage xml
    cd ../frontend && npm test -- --coverage
    ```

2. Install the scanner (`brew install sonar-scanner`) or use the `sonarsource/sonar-scanner-cli`
   Docker image.
3. Run the wrapper from the repository root with a SonarCloud token that can run analysis on
   the project:

    ```bash
    SONAR_TOKEN=<your-token> scripts/sonar-scan.sh
    ```

    `scripts/sonar-scan.sh --prep-only` writes only the rewritten reports and skips the scan,
    which is a quick way to confirm both resolve a non-zero number of files.

!!! warning "A local scan publishes to the shared project"
    A scan from your checkout publishes an analysis to the shared project. Depending on the
    SonarCloud plan, it may replace the project's latest analysis or may not be analyzed at all
    for a branch other than the main one. Run it only when you are happy to see the result on
    the dashboard, and never paste the token into a file or a shell history you share.

## Reading the dashboard

Open the [project page](https://sonarcloud.io/project/overview?id=visiban_visiban).

- **Overall Code vs New Code.** The policy above applies to **Overall Code**. The quality gate
  scores **New Code** only, so a gate that passes doesn't mean the ratings are healthy.
- **Ratings.** Security, Reliability, and Maintainability each show A to E.
- **Security Hotspots.** The "Security Review" rating reflects the share of hotspots reviewed.
  Open the Security Hotspots tab and review anything in the To Review state.
- **Coverage.** Use the Measures tab to see which files are uncovered. A coverage of exactly
  0.0% almost always means the import broke, not that nothing is tested; check the
  `sonar:scan` log for the "resolved" lines first.
- **Last analysis date.** It shows when the dashboard last refreshed. A date more than a day
  old means the nightly scan isn't publishing.

## Why GitLab's coverage badge and Sonar's differ

They are two unrelated measurements and aren't expected to match.

Two jobs declare a `coverage:` regex in `.gitlab-ci.yml`: `backend-test-coverage` (the `TOTAL` line of `coverage report`) and `frontend-test` (the `All files` line of Vitest's text report). GitLab averages the values it collects into the pipeline's coverage figure, which is what the README badge shows. Check the `coverage:` lines in `.gitlab-ci.yml` if this changes.

| | GitLab coverage badge | SonarCloud |
|---|---|---|
| Source | Regexes over the job logs of `backend-test-coverage` and `frontend-test` | The imported Cobertura and LCOV reports |
| Scope | Backend and frontend, as an **average of two percentages** | Backend and frontend, as **one combined figure weighted by lines** |
| Denominator | Whatever each tool reports: everything `backend/.coveragerc` doesn't omit (`backend-test-migrations` applies every migration to build its test database, so migrations count), and no Sonar-style exclusions on either side | Product source only: tests, migrations, scripts, seed-data generators, and factories are excluded |
| Updates | Every pipeline that runs the jobs | Nightly |

- The badge averages two percentages, so a small frontend and a large backend count equally. Sonar weights each file by its lines.
- The badge never reaches the scanner, and the scanner never feeds the badge.
- The backend gate (`--fail-under=90`) applies only to the backend number, not to either combined figure.

<a id="fix-a-yellow-nightly-sonarcloud-scan"></a>

SonarCloud organization `visiban`, project key `visiban_visiban`
(`sonar.projectKey` / `sonar.organization` in `sonar-project.properties`).

## At a glance: job, schedule, and token
<a id="at-a-glance"></a>

| Item | Value |
|---|---|
| Job | `sonar:scan` (`.gitlab-ci.yml`, `security` stage), `allow_failure: true` |
| Trigger | A scheduled pipeline whose variables include `SONAR_SCHEDULED=true` |
| Schedule | The **Nightly (CVE/OSV, Sonar, deep fuzz, kaizen)** schedule, cron `45 5 * * *` in `America/New_York` (05:45 ET), target branch `main` |
| Schedule variable | `SONAR_SCHEDULED=true` |
| Credential | `SONAR_TOKEN`, a masked, protected GitLab CI/CD variable |
| Token owner | **TBD.** Not recorded anywhere in this repository; see [below](#sonar_token) |
| Token expiry | **UNKNOWN.** Not recorded anywhere in this repository; see [below](#sonar_token) |

## `SONAR_TOKEN`

`sonar-scanner` reads `SONAR_TOKEN` from the environment. There is no other credential: the
host defaults to sonarcloud.io, so `SONAR_HOST_URL` is not set.

| Property | Value |
|---|---|
| Type | SonarCloud user token |
| Needed permission | A user token inherits its owner's permissions, so the owner needs permission to run analysis on the project (the "Execute Analysis" permission in the current SonarCloud UI) |
| Stored | GitLab → Settings → CI/CD → Variables, key `SONAR_TOKEN`, **masked** and **protected** |
| Used by | `sonar:scan`, and a local `scripts/sonar-scan.sh` run if a maintainer exports their own token |
| Owner | **TBD.** A SonarCloud user token belongs to the person who generated it and stops working if that person loses access to the organization |
| Expiry | **UNKNOWN.** Record it here and in the [Tokens and Rotation](../maintainers/tokens-and-rotation.md#inventory) inventory the day the token is created or rotated |

!!! warning "The owner and expiry are not recorded yet"
    Neither value can be read from GitLab's API or from this repository, so this page does not guess them. Whoever holds the token must open SonarCloud → My Account → Security, find it, and write the expiry date in both places. Until then, treat the token as one that could expire at any time.

    The first symptom is a yellow `sonar:scan` on the nightly pipeline, and nothing alerts on it.

**Watch out:** `SONAR_TOKEN` is **protected**, so GitLab injects it only into pipelines on a protected branch
or tag. The schedule must therefore target `main`: a schedule on an unprotected branch runs
`sonar:scan` with no token.

### Create the token

1. Sign in to SonarCloud as a member of the `visiban` organization with permission to run
   analysis. Prefer a dedicated service account over a personal one, so the token outlives any
   one person's access.
2. In the current SonarCloud UI, go to **My Account → Security** and generate a token. Name it so its purpose is obvious (for
   example `visiban-gitlab-nightly`), choose an expiry if the UI offers one, and generate it. Copy the value now;
   SonarCloud shows it once.
3. In GitLab, open **Settings → CI/CD → Variables → Add variable**. Key `SONAR_TOKEN`, paste
   the value, enable **Mask variable** and **Protect variable**, and leave the environment scope
   as `*`.
4. Record the owner and the expiry in the
   [Tokens and Rotation](../maintainers/tokens-and-rotation.md#inventory) inventory.
5. Run the scan once by hand to confirm it works; see [Verify](#verify).

### Rotate the token

Follow the [general rotation procedure](../maintainers/tokens-and-rotation.md#rotation-procedure-general).
For this token:

1. Generate the replacement in SonarCloud **before** the old one expires, as above.
2. Edit the existing `SONAR_TOKEN` variable and replace its value. Do not create a second
   variable.
3. Trigger the schedule by hand (see [Verify](#verify)) and confirm `sonar:scan` publishes.
4. Revoke the old token in SonarCloud, and update the expiry in the inventory in the same MR.

## The pipeline schedule

The Sonar job rides on the **Nightly** schedule shared with the CVE/OSV scans, the deep schema fuzz, and kaizen.

**Watch out:** Schedules are GitLab project configuration, not files in the repository, so a deleted or
deactivated schedule leaves no commit to review.

The full table of what each schedule runs is in [Scheduled CI pipelines](ci-gates-schedules.md).

### Create or restore it

**Build → Pipeline schedules → New schedule**:

| Field | Value |
|---|---|
| Description | `Nightly (CVE/OSV, Sonar, deep fuzz, kaizen)` |
| Interval pattern | Custom: `45 5 * * *` |
| Cron timezone | `America/New_York` |
| Target branch | `main` |
| Variables (type: Variable) | `CVE_SCAN=true`, `OSV_SCAN=true`, `SONAR_SCHEDULED=true`, `FUZZ_DEEP=true`, `KAIZEN_YIELD_WATCH=true` |
| Activated | Yes |

If the schedule already exists, only confirm that `SONAR_SCHEDULED=true` is among its
variables.

- The Sonar job needs only that one variable; the others belong to the neighboring jobs.
- The nightly load test has its own separate schedule (`LOAD_TEST_SCHEDULE=true`) and is unrelated.

**Watch out:** A schedule runs as the user who owns it. If that user is removed from the project, GitLab can
stop running their schedules. After any membership change, check that the schedule still
shows a next-run time, and use **Take ownership** if it does not.

### Verify

Use the play button on the schedule row (**Run schedule**), or **Build → Pipelines → New
pipeline** on `main` with `SONAR_SCHEDULED=true`. Then:

1. Open the pipeline and check that `sonar:scan` ran. It is a late job: it waits for
   `backend-test-coverage` and `frontend-test`.
2. In its log, find the two lines from `scripts/sonar-scan.sh`:
   `backend/coverage.sonar.xml resolved: N class entries` and
   `frontend/coverage/lcov.sonar.info resolved: N SF files`. Both counts must be above zero.
3. Confirm the SonarCloud dashboard's last-analysis date is current and Coverage is above 0%.

!!! note "The schedule is audited only when a read token exists"
    `schedule-config-check` fails the next scheduled pipeline when a `schedule && $VAR == "true"` rule has no active schedule setting `VAR=true`. It can only read schedules when a `GITLAB_API_TOKEN` variable is configured; without one it warns and passes. See [CI Gate Self-Tests § Scheduled pipelines](ci-gates-schedules.md#scheduled-pipelines).

    The token has existed since 2026-10-31 (#1996), so a deleted schedule is now caught.

## When the nightly `sonar:scan` is yellow

!!! warning "A failed scan never turns the pipeline red"
    `sonar:scan` is `allow_failure: true`, so it never makes the pipeline red, and nothing alerts
    on it. Check the schedule's pipeline history periodically, or the dashboard's last-analysis
    date.

To diagnose a yellow job, read its log and match the symptom:

| Symptom in the log | Likely cause | Fix |
|---|---|---|
| `Not authorized`, `401`, or a token error | `SONAR_TOKEN` expired, was revoked, or its owner lost access | [Rotate the token](#rotate-the-token) |
| `SONAR_TOKEN` empty, or no token error but no analysis | The variable is missing, or the pipeline ran on a ref where a protected variable is not injected | Confirm the variable exists and the schedule targets `main` |
| An error saying CI analysis cannot run while Automatic Analysis is enabled (exact wording varies) | Someone turned on Automatic Analysis in SonarCloud | Turn it off in the project's administration settings (in the current SonarCloud UI this is under **Administration → Analysis Method**) |
| `resolved: 0 class entries` or `0 SF files`, or Coverage reads 0.0% | A report rewrite regressed, or a producer job failed and its report is missing | Check `sonar-scan-selftest` (member of `lint-selftests-alpine`), then run `scripts/sonar-scan.sh --prep-only` locally against fresh reports |
| `! backend/coverage.xml not found` or `! frontend/coverage/lcov.info not found` | `backend-test-coverage` or `frontend-test` failed on `main` that night | Fix that job first; the scan still ran for the other half |
| `MissingObjectException: Missing blob ...` from `FileBlamer.blameParent` (jgit) | Unconfirmed: most likely git state in the runner's reused builds dir that jgit could not read (#3278) | `sonar:scan` sets `GIT_STRATEGY: clone` so it never reuses that state |
| Image pull failure, or a network or timeout error | A transient registry or SonarCloud problem | Re-run the job. If it persists, check the pinned `sonar-scanner-cli` image in `.gitlab-ci.yml` |
| Job did not appear in the pipeline at all | The schedule is missing, inactive, or lacks `SONAR_SCHEDULED=true` | [Create or restore the schedule](#create-or-restore-it) |

**Yes, but:**

- **CI analysis error with Automatic Analysis enabled:** Automatic Analysis also ignores `sonar-project.properties`, so all the suppressions would stop applying.
- **`MissingObjectException`:**
    - `git checkout` succeeded but jgit could not read a blob reachable from `main`.
    - The one trace-backed candidate is a depth-20 shallow fetch by earlier jobs in the same runner slot, followed by a depth-0 fetch into the same `.git`; nothing in the trace proves it.
    - The discriminator is the `MissingObjectException` stack trace itself in `FileBlamer.blameParent` (`Reinitialized existing Git repository` is normal on every fetch-strategy job).
    - If it still occurs, reopen #3278 or file a new issue, and clear the builds dir on the runner named in the job header and re-run.
    - Do not set `sonar.scm.disabled`: it removes the blame data behind new-code detection.

A red `lint:sonar-exclusions` (member of `lint-selftests-alpine`) is a different problem: a suppression glob matches no tracked
file. Delete the criterion or repoint it at the new path. Never widen the glob to make the
guard pass.

## The "review every new hotspot" rule

The policy is **no unreviewed hotspots**.

SonarCloud security hotspots are code that is security-sensitive but not necessarily wrong. A
human must decide, and the dashboard counts unreviewed ones against the Security Review
rating.

1. When a hotspot appears (the dashboard or a new-code notification shows it), open **Security
   Hotspots** and read the finding and its guidance.
2. Decide: **Fix** it in code, or mark it **Safe** or **Acknowledged** if the code is
   deliberate.
3. Always add a comment saying why. "Safe" with no reason is the same as unreviewed.
4. If the safe call is a recurring pattern in specific files, prefer a narrowly scoped
   `sonar.issue.ignore.multicriteria` criterion with a rationale comment, per the
   [suppression policy](#quality-policy).
5. Do this when it appears, not at release time. Hotspots reviewed late are reviewed from
   memory.

**Yes, but:** Reviewing a hotspot needs a specific project permission in SonarCloud (called "Administer
Security Hotspots" in the current UI). If you cannot see the status controls, ask an
organization admin.

!!! note "SonarCloud UI details are not yet verified"
    The SonarCloud menu paths, permission names, and error wording on this page were written
    from general knowledge of the product and were last verified: not yet. SonarCloud changes
    its UI and plans; if a step does not match what you see, trust the UI and fix this page.
