---
name: release
description: Create a Visiban release with version bumps, changelog rotation, and a docs version cut. `/release <X.Y> patch` cuts a patch of a release line, running the `patch` skill first when nothing is prepared.
disable-model-invocation: true
argument-hint: "[version string, e.g. 1.2.0] | <X.Y> patch [--security]"
---

# Release

You are creating a release for Visiban. Follow these steps exactly — the release script handles the git, MR, pipeline and tagging automatically, and the tag pipeline publishes the images, chart and docs. Do not attempt to replicate what the script does manually.

If `$ARGUMENTS` is `<X.Y> patch`, or the patch is for a line that `main` has moved past, follow
[Cutting a patch from a release branch](#cutting-a-patch-from-a-release-branch) instead of Steps 0 and 2.
Everything else on this page describes a release from `main`.

## Step 0 — Get the version string

If not provided in `$ARGUMENTS`, determine it:

1. Read `CHANGELOG.md [Unreleased]` and the git log since the last tag
2. Apply these rules:
   - **PATCH** — only `### Fixed` entries → e.g. `0.1.1` (`### For contributors` entries do not count)
   - **MINOR** — any `### Added` entries → e.g. `0.2.0`
   - **MAJOR** — any breaking change (removed/renamed API endpoints, changed auth flows, destructive migrations, incompatible config changes) → e.g. `1.0.0`
   - **Pre-release** — keep the same base version, increment suffix → e.g. `0.2.0-beta.1` → `0.2.0-beta.2`
   - When in doubt between MINOR and MAJOR, prefer MINOR and call it out explicitly
3. Present the suggestion with a one-line rationale and ask the user to confirm before proceeding

### Valid version format
- Stable: `MAJOR.MINOR.PATCH` (e.g. `1.2.3`)
- Pre-release: `MAJOR.MINOR.PATCH-<stage>.N` (e.g. `1.2.3-rc.1`)
- Valid stages in ascending order: `alpha` → `beta` → `rc`
- Pre-release suffix must include a numeric component (`rc.1` not `rc`)

### Stage definitions

The ordering above has existed since the version regex was written, but no
release ever used `beta` — 1.0 and 1.1 both went straight from nothing to
`rc.1`. 1.2 is the first cycle to use `alpha`. Each stage has a specific entry
gate and meaning; don't advance a build to the next stage name without it
meeting the gate:

| Stage | Entry gate | Meaning |
|---|---|---|
| `alpha` | (none — this is where active development lives) | Active development. Committed features (`release::committed`) and/or named GA-blocker features are still being built. Breaking changes are possible between alphas. "Expect bugs." |
| `beta` | Every `release::committed` feature, and every feature named as a GA blocker in the milestone description, is merged to `main`. Committed bugs, verification checks and docs may still be open | Feature-complete for the milestone's committed scope. No new features land in a beta — only bugfixes, verification and docs for what's already there. Safe-ish for self-hosters to trial on non-production instances. Its release lists the known issues (Step 3). |
| `rc` | Every `release::committed` issue is closed, demoted or moved out of the milestone, except GA-only work (below), **and** the beta build has been run through `/pre-release full` with every 🔴 blocking finding resolved | Release candidate. Only regression fixes and the listed GA-only work from here; the next green build ships as GA. |
| GA (stable) | `rc` pipeline green, no new 🔴 finding since the last `/pre-release full`, and (GA tags only) no open `security::deferred` issue in any milestone without a valid accepted-risk note — re-checked by `release.sh` right before the tag | Stable release. |

A milestone can skip `alpha` and/or `beta` and cut straight to `rc` if the
committed tracker (GA-only work aside) and GA-blocker list are already clean
when cutting the first pre-release build — that's what 1.0 and 1.1 did. Don't skip a stage's gate
retroactively just because a build already shipped under that label; fix the
label on the next cut instead.

**What counts as a feature, and the `rc` deadline:**

- **A committed feature** is a `release::committed` issue that adds or changes
  user-visible behavior, other than by fixing a defect. Verification, docs and
  announcement issues are not features. If in doubt, the maintainer decides and
  records it on the issue.

- **GA-only work** is work that cannot be done before GA, such as docs that must
  describe the released version. Name each such issue, with the reason, in the
  milestone description. It may stay open at `rc`, and is closed at or right
  after the GA tag.
- **Demoting an issue** to `release::stretch`, or moving it out of the
  milestone, is a decision for the maintainer. It counts only with the reason
  recorded in a comment on the issue.

## Step 1 — Pre-flight checks

Before running the script:
- [ ] Confirm all open MRs intended for this release are merged into `main`
- [ ] Confirm `CHANGELOG.md [Unreleased]` is up to date — if not, stop and update it first
- [ ] Confirm the working tree is clean (`git status`) and on `main` with latest pulled
- [ ] Run `make memory-check` (`scripts/check-memory-index.sh`) from the primary checkout to
      budget-check the local Claude Code memory store — fails if `MEMORY.md` exceeds its byte
      budget or an index entry (`[[wikilink]]`, `[text](file.md)`, bare `[file.md]`) points at a
      missing file; warns on files with no `description:` frontmatter or over the size-warning
      threshold. This is per-machine developer tooling, not a CI gate — see `CLAUDE.md`'s
      "Memory discipline" section for why it matters at a release boundary. If it fails, fix the
      index (restore or remove the dangling entry; trim `MEMORY.md` toward the archive) before
      proceeding — do not tag a release on top of a broken index.
- [ ] **Every credential the tag-triggered publish jobs need already exists.** Check
      `glab variable list` for `GHCR_USER`, `GHCR_TOKEN`, `GH_TOKEN`, and `GITLAB_API_TOKEN` (a
      masked value will not print, its existence will). Without `GITLAB_API_TOKEN`,
      `release-main-pipeline-guard` refuses and nothing publishes (#1154). A missing one fails **after** the tag is pushed, which is
      the one moment in this process when nothing can be un-done cheaply. If any is missing or
      its expiry is unknown, check `docs/maintainers/tokens-and-rotation.md` before proceeding.
- [ ] **`:latest` has not drifted off the newest stable release.** `scripts/release.sh` now runs
      `check-latest-tag-stability.sh` read-only before it branches (`check_latest_not_drifted`) and
      stops on a `MISMATCH`, printing the `docker buildx imagetools create` repair commands. Those
      commands write to the shared registry — get the user's explicit go-ahead before running them.
      `RELEASE_SKIP_LATEST_CHECK=1` bypasses the guard; note it inline if used.
- [ ] **No open `security::deferred` issue, in any milestone, lacks an accepted-risk note.**
      `scripts/release.sh` runs `scripts/check-security-deferred.sh` before it branches
      (`check_security_deferred_clear`) **for GA tags only — pre-releases (alpha/beta/rc) are not gated
      (a one-line note is printed) and `/pre-release full` still runs it** — the same query as `/pre-release` Step 1.5, so a deferral
      filed after the last `/pre-release full` is still caught. It scans all milestones (the gap
      ships from `main` whatever milestone the issue sits on) and fails closed: an API error is a
      blocker, not "0 issues". Fix or close the issue, or have a maintainer add an accepted-risk
      note (`docs/maintainers/security-deferred-label.md`). `RELEASE_SKIP_SECURITY_DEFERRED_CHECK=1`
      bypasses it; note it inline if used. Never quote a confidential issue's title in release text.
- [ ] **Inventory every tag-only job that changed since the last tag.** A tag pipeline runs the
      CI config as it stood at the tag commit, and jobs gated on `$CI_COMMIT_TAG` (the kaniko
      image push, the manifests, the chart, the GitHub release job) run nowhere else — a job edited since
      the previous `v*` tag has never run in its current form. List them:
      ```bash
      git diff "$(git describe --tags --abbrev=0 --match 'v*')"..HEAD -- .gitlab-ci.yml
      ```
      and read the hunks for anything whose `rules:` matches `$CI_COMMIT_TAG`. Report each
      changed one as **unproven until the tag** and watch it first in Step 3's verification.
- [ ] **Days and commits since the last `v*` tag.** If about four weeks, or several hundred
      non-merge commits, have passed without a tag, say so in the pre-flight summary — a cut
      that large carries untested publish-path changes and a large diff surface at once.
      Informational only; it does not block the cut.
- [ ] **Stable `X.Y.0` (dot-release close): refresh `backend/.test_durations` (#2422).** On a
      `chore/` branch, run
      `python3 scripts/refresh_test_durations.py --pipeline latest --collect --output backend/.test_durations`
      and open an MR with the file. It rebuilds pytest-split's shard-balancing data from the
      newest green `main` pipeline's JUnit times. Without it, `backend-test` shards drift out of
      balance as the suite grows. Does not block the cut; see `docs/development/testing.md#ci`.

## Step 1b — Documentation audit

For every entry in `CHANGELOG.md [Unreleased]`, verify documentation is in sync:

- **New features (`### Added`)** — each must have a corresponding page or section in `docs/features/` (or `docs/getting-started/` / `docs/administration/` where appropriate), with the correct version callout (`> **Added in X.Y**`) and enterprise callout if applicable — run `/docs` if anything is missing
- **API surface changes** — any new or modified endpoint must be reflected in `docs/api/` — run `/api-docs` if anything is missing
- **Changed behaviour (`### Changed`)** — existing doc pages must reflect the new behaviour; stale screenshots or descriptions must be updated
- **Breaking changes** — if any exist, ensure a migration or upgrade note is present in `docs/getting-started/` or a dedicated upgrade guide

Do not proceed to Step 2 until the docs audit is complete. A release with stale documentation is worse than no documentation — users will follow the wrong instructions.

## Step 1c — Show the release notes and get approval (the one pause the script itself enforces)

`scripts/release.sh` assembles `changelog.d/` and extracts the notes under `CHANGELOG.md`'s
`[Unreleased]` section — the text that becomes both the new dated CHANGELOG entry and the
GitLab Release page body — immediately after branching, before touching any other file. On a
feature release the approved roll-up summary (`--summary-file`, Step 1c-ii) goes ahead of those
notes in both places. It then gates on human approval (`confirm_release_notes`) before doing anything else, mirroring
TruePPM's release-summary gate: getting the version number right says nothing about whether
the prose describing it is still accurate.

### Step 1c-i — Classify the target and choose the baseline (before drafting anything)

A stable release's notes say what changed since the last *real* release, not just since the
last tag. After an alpha/beta/rc series, `[Unreleased]` holds only what merged since the final
rc, so a 1.1 operator would otherwise have to read every pre-release section to learn what the
new minor is (#1995). Classify the target from Step 0's version and state the result, with the
reason, to the user **before** drafting:

| Class | Test | Notes |
|---|---|---|
| Pre-release | version has `-alpha.N` / `-beta.N` / `-rc.N` | No roll-up. Notes cover what is new since the previous tag, exactly as before. Do not pass a summary file (the script refuses one). |
| Bug-fix-only patch | stable `X.Y.Z`, `Z > 0`, every change since the previous stable is `### Fixed` / `### Security` (`### For contributors` entries are ignored) | No roll-up. Normal notes, exactly as before. |
| Feature release | stable and anything else: any minor/major (`X.Y.0`), or a patch that shipped `### Added` / `### Changed` features | Roll-up summary required. |

**Baseline** (feature release only): the most recent earlier *stable* release that was not
bug-fix-only. Read `git tag --list 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname` (stable tags
only; skip anything with a `-` suffix) and each candidate's CHANGELOG section. Examples:
`1.2.0` after `1.1.0` and a bug-fix-only `1.1.1` has baseline `1.1.0`; `1.2.0` after a `1.1.1`
that shipped features has baseline `1.1.1`. Every CHANGELOG section between the baseline and
the target (`alpha.1` ... `rc.N`) is an input. Say which baseline you chose and why.

**Ask the user, never guess, when:**
1. you cannot tell whether this is a feature release that needs a roll-up (for example a patch
   with a mix of fixes and small additions);
2. the baseline is ambiguous: a stable tag whose CHANGELOG section is missing or whose type you
   cannot classify, tags that do not line up with the CHANGELOG, or a previous patch that is
   mostly fixes plus a small number of `### Added` / `### Changed` entries relative to its
   `### Fixed` ones (is it bug-fix-only or did it ship features? Do not decide silently);
3. you are unsure whether an item is a major change or minutiae. Show the draft with each
   borderline item marked `[keep?]` or `[drop?]` and let the user move items.

### Step 1c-ii — Draft the roll-up summary (feature release only)

Build it from every CHANGELOG section between the baseline and the target, plus the
milestone or roadmap headline (`glab api` the milestone description; for 1.2 the themes are
replace the spreadsheet, see the work, ask your own agent, on the record). It contains only:

1. **Headline features**, grouped by the release's theme or roadmap headline.
2. **Action required**: every change an upgrader must act on (renamed config, refused values,
   behavior that stops working, required manual steps). Point at the release's own page,
   `docs/administration/upgrade/<X.Y>.md`, with an **absolute URL** (for 1.3:
   `https://docs.visiban.com/latest/administration/upgrade/1.3/`; verify the page exists
   before linking, and add it, with a `docs-site/sidebar.mjs` entry and a row in the
   "Release-specific upgrade notes" table of `docs/administration/upgrade.md`, if it does not).
   Relative paths do not resolve in a Release body.
3. **Upgrade urgency**: one line, for example "Recommended: no data migration risk" or
   "Urgent: fixes a security issue; upgrade soon". Base it on the sections you read, and ask if
   unsure.
4. An **absolute** link to the full CHANGELOG sections for detail rather than restating them,
   for example `https://gitlab.com/visiban/visiban/-/blob/main/CHANGELOG.md`.

Example shape:

```markdown
**Visiban 1.3 in short.** Upgrade urgency: recommended, zero-downtime from 1.2.x.

### Highlights
- Replace the spreadsheet: ...

### Action required
- ...; see [Upgrading to 1.3.x](https://docs.visiban.com/latest/administration/upgrade/1.3/).

Full detail: [CHANGELOG.md](https://gitlab.com/visiban/visiban/-/blob/main/CHANGELOG.md).
```

Leave out the minutiae: per-endpoint contract tweaks, schema component renames, test and
mutation work, CI and harness changes, small UI fixes, and anything only seen in a pre-release.
Never name a confidential issue.
Use `###` or bold headings only inside the summary, never `##`: it lands between the dated
`## [X.Y.0]` heading and `### Added`, and `docs/changelog.md` includes `CHANGELOG.md` verbatim,
so an H2 would become a stray top-level docs section. A line starting `## [` is refused by
`release.sh` outright (it would truncate the notes), and so is a `---` divider line (the release bodies
would differ), and a bare HTML tag such as a `<title>` placeholder (GitLab reads it as HTML and
hides the rest of the Release body; put it in backticks, #2991). Fragments get the same check in
`changelog-check`; when showing the notes in Step 1c-iii, run
`scripts/check-changelog-markup.sh` if any fragment was edited after its MR merged.

Write the approved text to a file outside the repo tree (scratchpad), for example
`$TMPDIR/release-summary-{version}.md`. It becomes the opening of the dated `CHANGELOG.md`
section and of the GitLab and GitHub Release bodies, ahead of the assembled fragment notes.

### Step 1c-iii — Show the notes and get approval

The script's own prompt reads from a TTY, which the agent driving it does not have. So:

1. Run `scripts/assemble-changelog.sh --dry-run` (or read `changelog.d/*.md` plus the current
   `[Unreleased]` section) and show the resulting notes to the user in chat. For a feature
   release, show the roll-up summary first, then these notes, exactly as they will ship.
2. Wait for explicit approval. If the notes are wrong (a stale bullet, a fragment under the
   wrong category, something missing), stop here — fix `CHANGELOG.md`/`changelog.d/` first
   (or, if the roll-up summary is what is wrong, edit the summary file), then re-show the
   notes. Do not paper over a wrong note by editing only what ships on the
   Release page; the same text goes to both places.
3. Only once approved, invoke the script with `-y` (or `RELEASE_ASSUME_YES=1`) in Step 2 so
   its own confirmation gate doesn't block on a TTY it doesn't have. This is correct *only*
   because you just got the approval it exists to collect — never pass `-y` to skip getting
   that approval, and never pass it before the notes have actually been shown.

If the user is running the script themselves interactively (not via the agent), skip this
step — the script's own prompt is the gate.

## Step 2 — Run the release script

```bash
RELEASE_ASSUME_YES=1 ./scripts/release.sh {version}
# feature release: pass the approved roll-up summary (Step 1c-ii)
RELEASE_ASSUME_YES=1 ./scripts/release.sh --summary-file "$TMPDIR/release-summary-{version}.md" {version}
```

`--summary-file <path>` (or `RELEASE_SUMMARY_FILE`) is refused for a pre-release, and refused
when the file is missing or blank. A stable `X.Y.0` with no summary file is refused before the
script branches; `RELEASE_SKIP_SUMMARY=1` bypasses that deliberately (note it inline if used).
A bug-fix patch or pre-release with no file behaves exactly as it always did.

The script will automatically:
1. Refuse if the tag already exists locally, on the remote (`git ls-remote`, `origin` unless
   `RELEASE_REMOTE` overrides it), or the local tag-listing check itself was ambiguous —
   fails closed rather than proceeding as if the tag were absent
2. Create a `chore/release-{version}` branch from `main`
3. Assemble `changelog.d/` fragments, extract the release notes, prepend the roll-up summary
   (if one was given), and gate on approval
   (`confirm_release_notes` — see Step 1c) before touching any other file. On abort, it
   leaves the tree exactly as it was: `git reset --hard`, checkout `main`, delete the release
   branch.
4. Rotate `CHANGELOG.md` — moves `[Unreleased]` to `[vX.Y.Z] — YYYY-MM-DD`, prepends a fresh
   `[Unreleased]` block, in a single pass (no intermediate state that could leave a stray
   `---` divider behind)
5. Update `.env.example`, `frontend/package.json`, `README.md`, the docs pages, and
   `helm/visiban/Chart.yaml`'s top-level `appVersion` (bare version, no `v`; the helm-publish
   job hard-fails at tag time if it differs from the tag) with the new version. The chart's own
   `version:` is **not** touched — it is the chart packaging version, bumped by hand only when
   the chart's templates/values change (#1194). `helm-publish` refuses to re-publish a chart
   version that is already in GHCR (#1155), so `release.sh` pre-flights it (#2375): before the
   release branch exists it computes the chart version the tag pipeline will publish (`version:`,
   plus `-<pre-release>` for a pre-release tag, e.g. `v1.3.0-alpha.1` -> `0.8.0-alpha.1`) and runs
   `scripts/check-chart-registry.sh --candidate` on it. A taken version stops the cut before any
   tag or push: merge an MR that bumps `version:` in `helm/visiban/Chart.yaml`, then re-run. An
   unreadable registry also stops it (fails closed); `RELEASE_SKIP_CHART_VERSION_CHECK=1` bypasses
   it deliberately. A patch release with no chart change therefore needs a chart `version:` bump
   MR first
6. Verify version consistency across those files, `docker-compose.prod.yml`, and the Helm
   chart, and **abort the release if any check fails** — `git reset --hard`, checkout `main`,
   delete the release branch, same cleanup as step 3's abort path. Nothing is committed yet at
   this point, so the abort leaves no partial state and no file for you to `git checkout`
   by hand. If this happens, the printed `WARN` lines name which file drifted; fix the
   underlying cause (e.g. an anchor in `scripts/release.sh` no longer matching) rather than
   re-running the script hoping it passes (#1269)
7. Commit and push the branch
8. Create an MR targeting `main`, then **poll the MR's own pipeline status directly** until
   it reaches `success` (not `glab mr merge --when-pipeline-succeeds`, which asks GitLab to
   watch for us and has 405'd when fired before GitLab had created the pipeline object yet).
   **Write the poll loop as `while true; do …; if [ "$s" = success ] || [ "$s" = failed ]; then
   break; fi; sleep N; done`, never `until …; case $s in …esac; do sleep N; done`** — a `case`
   statement is the last command of the loop body, and `case` returns 0 whether or not a
   branch matched, so an `until` gated on it exits after the very first iteration. The loop
   then "completes" immediately regardless of the pipeline's real state, and a background
   watcher's "finished" notification carries no information. Read the pipeline's actual
   status after the loop returns; don't trust that it returned.
9. Merge the MR only once that pipeline is confirmed green. If the MR is already merged
   (most often GitLab auto-merge fired the moment the pipeline went green), the script logs
   "already merged" and continues; so does a merge that lands between its state check and its
   `glab mr merge` call. Any other `glab mr merge` failure on a not-merged MR still aborts (#1821)
10. **Confirm the pipeline at the merge commit itself** — on `main`, at that exact SHA — is
   also green before tagging. A merge-request pipeline going green is not the same promise
   as the subsequent `push` pipeline on `main`, which can run a different job set.
   This is the client-side half. The tag pipeline re-checks the same thing in CI, job by
   job (`release-main-pipeline-guard`, #1154; see below). The wait is 45 minutes, the same
   as the guard's, and step 8's wait for the MR pipeline uses the same value;
   `RELEASE_PIPELINE_TIMEOUT` (seconds) changes both and is refused before the branch
   unless it is a whole number from 1 to 86400. If the step-8 wait runs out, nothing is merged
   or tagged. If this one runs out, the MR is merged
   and nothing is tagged: the script keeps the approved notes in a file and prints the
   tag, release and (stable only) milestone steps to finish by hand once `main` is green
   (#2992; `docs/maintainers/known-ci-failures.md`)
11. Tag the MR's merge commit (its `merge_commit_sha`, falling back to `squash_commit_sha`;
   the script fails closed if neither is set or the commit is not in local `main`) and push
   the tag — not whatever `HEAD` is after the pull
12. Create a GitLab release with notes from the CHANGELOG (the same summary and notes approved in
   Step 1c). The tag pipeline's `github-release` job reads the same dated CHANGELOG section, so
   the GitHub Release carries the identical body, unless it is over GitHub's 125,000-character
   limit: then `scripts/cap-release-notes.sh` keeps the summary and `### Security` whole, cuts
   Added/Changed/Fixed at whole entries (`### For contributors` is cut first), and links the GitLab Release (#2537). When showing the
   notes in Step 1c, say whether the GitHub copy will be capped (`wc -c` over ~124,000)

Do not interrupt the script. If it fails, read the error output before taking any action —
each failure mode above prints what to check or do manually. The docs are deployed by CI,
not by this script. For a GA minor (`X.Y.0`) the script **cuts the docs version** before the
release commit: `docs-site/scripts/cut-version.mjs vX.Y <tag>` converts `docs/` into
`docs-site/src/content/docs/vX.Y/` and adds `vX.Y` to `docs-site/docs-versions.mjs`
(#2019). Review that snapshot in the release MR as generated output. The cut is atomic; if it
fails the script aborts the release branch, and `docs/maintainers/docs-site.md` ("When a cut
fails") has the recovery. The release merge's own `main` pipeline builds the site but leaves
out a version whose tag is not on origin yet, or whose tag guard is not `success`
(`DOCS_RELEASED_ONLY`, via `resolve-docs-version.sh --require-tag`, #1997, #2398), so `/`
does not switch to the new release from `main`. A patch or a pre-release adds no version to
leave out, so the same lookup is also made for the version `.env.example` names, and while
that tag is missing or its guard is not `success` the `main` pipeline's `pages` job publishes
nothing (it exits 3, an allowed failure). That keeps a patch's re-pinned `/vX.Y/` install
pages and a pre-release's pins on `/next/` off the site until the tag pipeline's `pages` job
publishes them, once the guard passes.

**What gates publishing on the tag pipeline.** Every publish job (`*-docker-push`,
`*-docker-push-arm64`, `*-manifest`, `*-image-attest`, `helm-publish`, `github-release`,
`pages`) `needs:` `release-main-pipeline-guard` (#1154). That job finds the newest
`main` pipeline at the tagged commit and refuses unless every job in it is `success`, apart
from the non-check jobs in `EXEMPT_JOBS` in `scripts/wait-for-main-pipeline.py`. The status of
the pipeline as a whole is not used. `allow_failure: true` jobs count, so a red
`oidc-smoke` stops the release; `dep-scan-osv`'s exit-2 warn is the one tolerated
failure. The guard waits for a `main` pipeline that is still running, up to 45 minutes. A tag
pushed by hand gets the same check. It reads the API with `GITLAB_API_TOKEN` and refuses
when that variable is unset. There is no bypass variable.

**A guard refusal is not "nothing happened".** `release.sh` does not wait for the tag
pipeline. By the time the guard runs, the tag is pushed and mirrored to GitHub and the
enterprise repository, the **GitLab Release** exists, and for a stable tag the milestone
issues are closed. The script has printed "Release <tag> is live" either way. A refusal stops the
images on both registries, the manifests and aliases, the signatures and SBOMs, the Helm
chart, and the **GitHub** Release. It does not publish the docs for the new release, because the tag pipeline's `pages` is gated too. So after `release.sh` exits:

- **Open the tag pipeline and watch `release-main-pipeline-guard` first.** Report the release
  as done only once the guard and the publish jobs are green. Step 3 depends on them.
- **The first release after #1154 merges will refuse if `GITLAB_API_TOKEN` was never
  created.** (The OSS project has had one since 2026-10-31, #1996; the enterprise project
  does not yet, so its mirrored tag pipelines still refuse.) The Step 1 credential pre-flight exists to catch that before the tag. If it
  happens anyway, create the token, then retry the guard job.
- **On a refusal**, fix the cause (usually by retrying the red job in the `main` pipeline),
  then retry the guard job. GitLab re-runs the skipped publish jobs under the same tag, so
  nothing needs re-tagging. Say plainly in the release summary that the GitLab Release page
  was live before the images were. See `docs/maintainers/known-ci-failures.md` for the
  refusal table, and for how to abandon a release instead (the docs need no rollback: revert
  the release commit's snapshot with the rest of the release).
- **A refused tag cannot publish docs from `main`.** The refused tag stays on origin, but
  `--require-tag` also requires the tag pipeline's `release-main-pipeline-guard` job to be
  `success` (#2398), so a later docs push to `main` leaves that version out of the build
  and, while `.env.example` still names the refused release, publishes nothing.
  A published GitLab Release is not that signal (`release.sh` creates it before the guard
  runs). A failed guard-status lookup fails the `main` `docs-build` job instead of skipping.
- **A refusal caused by the guard's own job lists needs a new tag.** That covers a renamed
  required job and a new `manual` job missing from the exemptions. The guard reads its lists
  from the tagged commit, so fix them on `main` and cut a **new** tag. A patch release from a
  `release/X.Y` branch cannot do that; see the next bullet.
- **A refused patch release reuses its version.** Try a retry of the failed job and then the
  guard first. If that cannot clear it: the next patch number needs a green guard on
  this one, and a commit on top of the refused head moves the merge request's diff start. If
  nothing was published: delete the tag, rebuild one branch from the previous release tag with new
  commits (carrying any fix), and release the same number. Steps, including the protection
  changes, are under "Recovering a refused patch release" in
  `docs/maintainers/known-ci-failures.md`.

## Cutting a patch from a release branch

`/release <X.Y> patch [--security]`. Use this when the patch must not carry what `main` has merged
since the release, for example `v1.3.1` after 1.4 work has landed. The user types this once. The same
command also resumes after an interruption or after the merge.

**Find the stage first**, and again after each step:

```bash
git fetch origin --tags
git rev-parse --is-shallow-repository   # if true, say so and run: git fetch --unshallow origin
scripts/release.sh --line X.Y --status
```

It reads git and GitLab and writes nothing. It reports what the newest tag of the line still lacks before
anything about the next patch. If it fails, report what it says and stop.

| `stage:` | What to do |
|---|---|
| `refused` | The tag was not published. Follow what it prints. For a patch that is "Recovering a refused patch release" in `docs/maintainers/known-ci-failures.md`, which reuses the number; never start the next one. An `X.Y.0` can be fixed forward, and that recipe is not for it |
| `tag-pipeline` | Wait, then run `--status` again. Right after `--tag` this also means that GitLab has not made the pipeline yet; after 15 minutes without one, `--status` fails and names the likely causes |
| `tag-failed` | Show the failed jobs and fix or retry them, asking the user first |
| `release` | Ask with AskUserQuestion, then create the GitLab Release it names |
| `patch` | Invoke the `patch` skill with the Skill tool, with `X.Y` (and `--security`). It decides the contents and leaves `chore/release-X.Y.Z` in a worktree. Then run `--status` again. Do not ask the user to type `/patch`. If nothing was chosen, say that there is nothing to patch and stop. With a record of the last patch it counts only what is new since; without one it says so and counts everything |
| `prepare` | Stage 2. Keep a `main has N commits since` line, if printed, for the push question |
| `push` | Ask with AskUserQuestion, then stage 3. If `--status` prints that `main` has moved since `/patch` judged it, or that this is not recorded, put that line in the question |
| `pipeline` | Wait for the merge request's pipeline, then run `--status` again |
| `pipeline-failed` | Show the failed jobs and fix the cause on the branch, with its entry in the dated section, then ask and `--push` again |
| `merge` | Ask the user with AskUserQuestion to merge it, without squash and without rebase. Never merge it yourself. Run `--status` again once they say they have |
| `tag` | Ask with AskUserQuestion, then stage 5 |
| `docs` | If a merge request for the port is already open, say so and stop. Otherwise stage 6 |
| `done` | Nothing that could be patched is new since the last patch. Say so **with the counts it prints**: how many candidates earlier patches passed over, and how many security issues are open. Neither means that nothing is missing. Then stop. Image and lock file scans are not part of this: run the `patch` skill only if the user asks |

With no `release/X.Y` yet, `--status` fails once a patch branch exists, and `--dry-run` says so before
that: create it as described below.

`scripts/release.sh --line X.Y` does the rest in separate stages. Run them **with the patch worktree as
the working directory**, using the script from an up-to-date `main` checkout, because the line's own
copy may be older: `<main checkout>/scripts/release.sh --line X.Y ...`. The version is the highest stable
`vX.Y.*` tag plus one; you do not pass it. Steps 1 and 1c still apply (credentials, approved notes).

**Once per line:** create `release/X.Y` at the tag `vX.Y.0` and protect it **at once**, with push and
merge allowed for Maintainers only. Ask the user before doing this. Every stage refuses while the branch
is missing or not protected that way, and so does the tag pipeline's guard.

| Stage | Command | What it does |
|---|---|---|
| any | `--status` | Says which stage comes next. Writes nothing |
| 1 | `--dry-run` | Names the version, says which aliases move, checks the remote and prints every step. An open `security::deferred` issue is only a warning here; the other stages refuse. Changes nothing |
| 2 | (none) | Rotates the changelog, sets every version, checks them, and commits **locally**. Needs `-y` after the notes are approved (Step 1c) |
| 3 | `--push` | Pushes the branch and opens **one** merge request into `release/X.Y` |
| 4 | the user merges | See below. The script never merges |
| 5 | `--tag` | Checks the merged request and its pipeline, tags its **head commit**, pushes the tag, creates the GitLab Release |
| 6 | `--docs` | On a new branch from `main`: ports the docs version and the changelog section, and records which commit of `main` the patch was judged against |

Get the user's go-ahead with AskUserQuestion before stage 3 and again before stage 5. Each stage reads the remote again and
stops if it is not as expected. Every stage except `--docs` also refuses a line whose CI deploys docs on a
version tag.

- **Before the merge:** wait until every job of the merge request is finished and green, the
  `allow_failure` ones included. If you change its target branch, run a new pipeline. A fix goes on the
  branch as a new commit, with its entry written straight into the dated `CHANGELOG.md` section, then
  `--push` again.
- **The merge:** the user does it, **without squash and without rebasing**. The tag goes on the head
  commit, because merge-request pipelines test that and the merge commit has no pipeline.
- **After the tag:** watch `release-main-pipeline-guard`. It waits ten minutes for a `main` pipeline
  before it judges the merge request's. Refusals are in `docs/maintainers/known-ci-failures.md`.
- **The docs port must merge before the next pre-release tag.** The patch's own `pages` job publishes
  nothing once a higher tag exists, so `main` has to carry the patch's docs. `--docs` rebuilds the line's
  docs version from the tag, which brings the "current stable release" banner, its release-notes link and
  the install pins, points `docs-site/docs-versions.mjs` at the tag, and adds the dated `CHANGELOG.md`
  section. It leaves all of that uncommitted: the rebuild drops edits made to the pages by hand, and it
  lists the commits to check. Port upgrade notes to `docs/` yourself, run the docs-site checks
  (`docs/maintainers/docs-site.md`), and open a normal merge request.
- **The port also records what the patch was judged against**, in `scripts/patch-records.json`: the version and
  the full SHA of `main`, and nothing else. The next `/patch` lists only what is new since. The SHA comes from
  `visibanPatchMain`, which `/patch` sets and which goes away with the patch branch. When it is missing, `--docs`
  stops: ask the user, and pass the commit that `candidates` named as `--docs --judged <SHA>`. Never guess it: a
  commit that is too new hides fixes from the next patch.
- **Remind the user** that www.visiban.com has its own version pins, in its own repository.

### Security patches

Pass `--security` at stage 2. A patch with a security changelog entry is treated the same way without it,
and later stages remember. `--push` and `--tag` then refuse until they are given `--go-ahead`. **Pass that
only after the user has said to publish, for that stage, in this conversation.** Do not push the branch by
hand either: a pushed branch is public and is mirrored to GitHub.

For every patch, each stage reads the message, new file names and added lines of every commit, and refuses
a reference to a confidential issue or to one that GitLab does not return, unless `origin/main` already
names that number. It lists the confidential ones among those: read what the patch says about them. Rewrite the commit that has it;
a later commit does not take it out of the history that gets pushed. Only when the user
confirms that a number may be public, pass it in `RELEASE_PUBLIC_REFS="<n>"`. The check knows numbers, not
prose: read the notes yourself for text that gives away more than the fix does.

Security checklist, in order: contents ready and tested; the user picks the day; push; merge; tag; images
and chart published; **publish the advisory** (affected and fixed versions, severity, credit); open the
confidential issues if the user wants that; docs port.

The deferred-security check blocks a patch on an issue that the patch itself fixes, because that issue
closes after the tag. The user adds an accepted-risk note with a short expiry to it; see "An issue that a
patch fixes" in `docs/maintainers/security-deferred-label.md`. Do not bypass the check for this.

The chart `version:` (`/patch` Step 4) must be above the last stable chart and below the chart of any
newer pre-release while X.Y is the newest stable line, and below the newest stable chart once it is not.
Stages 2, 3 and 5 read the registry and refuse otherwise, also when it cannot be read.

Once a newer stable release exists, such a patch moves `:X.Y` and leaves `:latest`, GitHub's "Latest"
badge and a bare `helm install` where they are. Check that in Step 3 instead of expecting this
version. Until then it is the newest release and takes them all.

## Step 3 — Post-release verification

- [ ] Confirm `APP_VERSION` in the running stack matches the new version
- [ ] **For a beta:** add a `### Known issues` section to the GitLab and GitHub release
      descriptions, listing the open `release::committed` bugs a user would notice. Never
      list a confidential issue.
- [ ] Confirm docs.visiban.com shows the new version:
  - The tag pipeline's `pages` job publishes the whole site, after the guard, and only for the
    newest release tag. If it exits 3 (orange), its log says why it did not publish.
  - `/` and `/vX.Y/` serve the newest GA line; `/next/` serves `main`'s `docs/`, which is where a
    pre-release shows
- [ ] **A default, unpinned install actually resolves to this release** — not merely "the
      publish job succeeded". Registries rank by semver, and a plain `X.Y.Z` outranks every
      `X.Y.Z-rc.N`/`X.Y.Z-beta.N` **forever**, so one bad stable artifact keeps winning
      against every pre-release published after it — republishing under a new version does
      not fix what an unpinned consumer already gets. Check what actually resolves:
      - `docker pull ghcr.io/visiban/visiban/backend` with no tag (defaults to `latest`) —
        confirm it is this version
      - `helm show chart oci://ghcr.io/visiban/charts/visiban` with no `--version` — confirm
        the chart's default `appVersion`/image tag is this version and that image exists.
        For a **pre-release** the bare command must still show the previous stable chart:
        `helm-publish` publishes a pre-release tag as `<chart version>-<pre-release>`
        (`v1.3.0-beta.1` → `0.8.0-beta.1`, #1155), so check it with
        `--version <chart version>-<pre-release>` instead
      If either resolves to something else or broken, say so in the release notes rather than
      leaving a consumer to discover it — the bad artifact usually needs a permission no
      pipeline has to delete.
- [ ] **The published chart verifies** — `helm-publish` signs with the cosign pinned in
      `.cosign-pin` in `.gitlab-ci.yml` (shared with the image-attest jobs, #1543). Run, with
      `<chart-version>` from `helm show chart oci://ghcr.io/visiban/charts/visiban`:
      `cosign verify ghcr.io/visiban/charts/visiban:<chart-version> --certificate-identity-regexp '^https://gitlab\.com/visiban/visiban//\.gitlab-ci\.yml@refs/tags/v[0-9][^/]*$' --certificate-oidc-issuer https://gitlab.com`
      It must print the verified claims and exit 0. If it fails, the documented command in
      `docs/administration/image-verification.md` has drifted from what the job signs.

- [ ] **Roll the API compatibility baseline forward (GA tags only; needs the tag, so it runs
      here, after Step 2).** Regenerate `scripts/compat-baseline/<tag>/` from the tag and
      repoint `BASELINE_SCHEMA` / `BASELINE_ENV` in `scripts/check-api-compat.py`, per
      `docs/development/api-compat-gate.md`, so the next cycle's `api-compat-check` diffs
      against this release. Before regenerating, review `scripts/compat-baseline/experimental.json`
      and remove entries for operations that should freeze, since `--normalize` strips listed
      operations silently. Land it as a branch and MR, never on `main`.
- [ ] **Clear stale API allow-list entries (GA roll).** Run `python3 scripts/check-api-compat.py`
      against the rolled baseline and delete every entry it reports as stale from
      `scripts/compat-baseline/allowlist.json`; re-run until it prints OK. An entry for a break
      that is still live keeps firing and stays. Update the baseline paths in
      `docs/development/api-compat-gate.md` and `docs/development/ci-gates-selftests.md`, and delete the
      old `scripts/compat-baseline/<old-tag>/` directory.
