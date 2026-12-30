# Scheduled CI pipelines

This page lists the project's pipeline schedules, what a red run means and how to change one.

**Go deeper:** The scripts that run on them are in [Self-tested gate scripts](ci-gates-selftests.md).

## Scheduled pipelines

A scheduled pipeline on `main` runs the **whole** pipeline, not just the schedule-gated jobs: the `$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH` rules match a schedule, and `changes:` rules evaluate true on one. Every extra schedule costs a full pipeline (about 48 jobs).

So the project keeps **three** schedules (#1383, #1384), not one per job. All three use the `America/New_York` time zone so their local start times hold across daylight saving. They sit in the 00:00 to 07:00 ET window, when few other pipelines run, and are slotted so that no two scheduled pipelines overlap, including the TruePPM project's own:

| Start (ET) | Days | Pipeline | Slowest recent run, from the cron time |
|---|---|---|---|
| 00:30 | Daily | Visiban load test | 1 h 6 min |
| 01:45 | Sunday | Visiban weekly mutation testing | 3 h 40 min |
| 02:00 | Monday to Friday | TruePPM nightly | 1 h 29 min |
| 02:00 | Saturday | TruePPM weekly mutation testing and nightly suite | about 3 h 20 min (estimate) |
| 05:45 | Daily | Visiban Nightly | 51 min |

The durations are from the scheduled runs of 2026-12-06 to 2026-12-25; the TruePPM nightly figure counts only runs from 2026-12-21 on, after its mutation jobs left the weekday pipeline. Check them again before moving a schedule: Sunday has the least slack, and a mutation shard may run for up to 180 minutes (#2111, #3277, #3276) before the report job starts.

The Visiban schedules:

| Schedule (id) | Cron (`America/New_York`) | Variables | Owner | Jobs it adds | What red means |
|---|---|---|---|---|---|
| Nightly (CVE/OSV, Sonar, deep fuzz, kaizen) (4176726) | `45 5 * * *` (05:45 ET) | `CVE_SCAN`, `OSV_SCAN`, `SONAR_SCHEDULED`, `FUZZ_DEEP`, `KAIZEN_YIELD_WATCH` (all `true`) | maintainers (schedule owner: `kellyhair`) | The nightly dependency, security, fuzz and housekeeping jobs (listed below) | **Red** or **Yellow:** see below |
| Nightly load test (#1082) (4463581) | `30 0 * * *` (00:30 ET) | `LOAD_TEST_SCHEDULE=true` | maintainers (schedule owner: `kellyhair`) | `nightly-load-test` (blocking); `playwright-e2e-real` (`allow_failure: true`, #1422) | A p95 budget was exceeded on the first pass and on every re-measure (#2726), or a peak-RSS budget was exceeded; see [Nightly load test](nightly-load-test.md). |
| Weekly mutation testing (#1384) (4485984) | `45 1 * * 0` (Sunday 01:45 ET) | `MUTATION_TEST=true` | maintainers (schedule owner: `kellyhair`) | `backend-mutation` (50 shards) and `backend-mutation-report` (blocking since #1384; the shards are `allow_failure: true`, the report judges them) | **Red `backend-mutation-report`:** see below |

**Yes, but:**

- **Nightly:**
    - `backend-dep-scan`, `frontend-dep-scan` (blocking).
    - `dep-scan-osv` (blocking on HIGH/CRITICAL, warns otherwise).
    - `trivy-scan` (blocking since #1072: HIGH/CRITICAL vulnerability, misconfiguration and secret findings all count; it runs on MRs that change its inputs and on Nightly via `CVE_SCAN=true`, not on every `main` push (#1267), and accepted findings live in `.trivyignore.yaml` with an expiry).
    - `sonar:scan`, `backend-schema-fuzz-deep`, `backend-test-slow` (blocking, #2524), `check-release-attestations` (blocking, #1542).
    - `cve-scan` (blocking, #3639: scans `main` and every supported release line and its images, and files confidential issues; needs `CVE_SCAN_ISSUES_TOKEN` and fails naming it until then; no job waits on it). See [Release CVE scan](../maintainers/release-cve-scan.md).
    - `kaizen-yield-watch` (`allow_failure: exit_codes: 3`, a partial run).
    - `docs-external-links` (`allow_failure: true`, #3428: checks every external link written in `docs/`; see [Documentation site](../maintainers/docs-site.md)).
    - `stale-mr-report` (`allow_failure: true`, #2867: lists open MRs more than 100 commits behind `main` or with a head pipeline over 14 days old, via `scripts/check-stale-mrs.sh`; needs `GITLAB_API_TOKEN`, otherwise it only warns)
    - **Red `cve-scan`:** it could not scan or file (exit 2 or 3; a missing token is one), or an issue could not be filed safely or the new-issue cap was reached (exit 1). A finding alone does not turn it red.
    - **Red:** a dependency on `main` has a new HIGH/CRITICAL advisory, a `trivy-scan` finding appears (a new misconfiguration or secret counts too) or a `.trivyignore.yaml` entry expires, or one of the `main` jobs it still runs failed (see below).
    - Fix or document it (an expiring `IgnoredVulns` entry for OSV).
    - **Yellow `backend-schema-fuzz-deep`:** a real API contract defect, never a flake (#1165); see its tracking issue.
    - **Yellow `sonar:scan`:** the SonarCloud dashboard didn't refresh that night.
    - **Yellow `docs-external-links`:** a link answered 404 or 410, or its host did not resolve. The job log names it. Fix or remove the link in `docs/` in an MR. If the address opens for you, the failure was temporary, and the next Nightly run checks it again.
- **Weekly mutation testing:**
    - **Red `backend-mutation-report`:** either the merged adjusted mutation score is under the 0.90 floor (exit 1; the log names any target under it on its own), or the run wasn't measured (exit 2: a shard or target died, or finished with untested mutants). The log says which.
    - See [Mutation testing](mutation-testing.md).

The load-test and mutation schedules also run every ordinary `main` job. Nightly does not run the `changes:`-gated ones (next list). All three run the jobs that use any scheduled pipeline as their slot: `schedule-config-check`, `check-release-images`, `check-chart-registry`, `cleanup-merged-branches`.

- **`check-release-attestations`** is narrower: it runs only on the schedule that sets `CVE_SCAN` (Nightly), so it needs no schedule of its own.
- **`renovate`** (#2464) is narrower too: it runs only on the schedule that sets `CVE_SCAN` (Nightly), and only when the `RENOVATE_TOKEN` variable exists. See [Renovate](../maintainers/renovate.md).
- **`changes:`-gated jobs skip Nightly** (#2471).
    - `changes:` is always true on a schedule, so every such job starts its `rules:` with `$SONAR_SCHEDULED == "true"` / `when: never`. They run on the load-test schedule earlier the same night.
    - The exceptions are the jobs `sonar:scan` takes coverage from: `backend-test`, `backend-test-migrations`, `backend-test-git-lens`, `backend-test-mcp`, `backend-test-coverage` and `frontend-test` (`backend-test-slow`, which also feeds it, is gated on `FUZZ_DEEP`). Jobs on `main` that have no `changes:` rule, including the image pushes and cache warmers, still run.
    - A new `changes:`-gated job needs the same first rule unless `sonar:scan` needs it.
- **Helm and compose jobs** (`helm-lint`, `helm-template`, `helm-install`, `helm-netpol`, `compose-prod-drill`) skip any schedule that sets `SONAR_SCHEDULED` (#2471), so the Helm drills run on the load-test and weekly mutation schedules, and `helm-lint` and `helm-template` run on those only when their paths changed.
- **Load test:** it keeps its own schedule, the first of the night, because its latency budgets are noisy on a busy runner.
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

**Decision (#1383): the README badge keeps tracking the latest `main` pipeline, schedules included.** A red scheduled pipeline turns the badge red, which is deliberate. All three schedules feed it, including the 00:30 load-test pipeline.

- **No schedule-free option:** GitLab's pipeline badge can filter by ref and `ignore_skipped` but not by pipeline source, and the shields.io GitLab pipeline badge reads the same latest-pipeline-per-ref data. A schedule-free badge would mean running and maintaining a new endpoint, a service this project doesn't have.
- **Every red is real:** every reason the badge can go red is a real problem with `main`, not a stochastic or external blip. Visiban is self-hosted, so for someone deciding whether to deploy `main`, that's exactly what a public status badge should show.

The badge can go red for three reasons:

- `nightly-load-test` goes over a latency budget.
    - It's blocking and the noisiest of the
  three, because budgets move on a busy shared runner. The 2026-09-30 red was this. Since #2726
  a p95 breach is re-measured after waiting for a quiet host, and fails only if no attempt is within budget.
- A real HIGH/CRITICAL CVE or OSV advisory lands against a dependency of `main`, or `trivy-scan` (blocking since #1072) finds an unsuppressed HIGH/CRITICAL vulnerability, misconfiguration or secret, or an entry in `.trivyignore.yaml` expires.
- An ordinary `main` job fails in a scheduled run (for example, the 2026-10-01
  `frontend-test` red).

Deep fuzz and Sonar are `allow_failure: true` and **can't** turn the badge red. Nor can a partial `kaizen-yield-watch` run (exit 3); any other failure of that job does.

**Yes, but:** The load test is the case most likely to reopen this decision. If its noise starts making the badge meaningless, the fix belongs in the load test's budgets, not in the badge. To revisit the decision, change this section and `README.md` together.
