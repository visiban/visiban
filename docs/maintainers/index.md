# Run the Visiban project: CI, credentials, and releases

These runbooks are for whoever runs the project itself: CI infrastructure, credentials, and known failure patterns.

These pages exist because operational facts that only live in a maintainer's personal notes
are invisible to everyone else and nothing forces them to stay current. Point-in-time facts
belong here, committed and versioned, not in a private notes file.

**Yes, but:** This is **not** end-user or self-hosted-instance
documentation; see [Administration](../administration/index.md) for that audience.

| Guide | Description |
|---|---|
| [CI Variables](ci-variables.md) | The GitLab CI/CD variables the pipeline needs, and the CI-only schema-fuzz overrides |
| [CI Runners](ci-runners.md) | Self-hosted runner inventory, which jobs need them and why, the untagged-fallthrough trap |
| [Tokens and Rotation](tokens-and-rotation.md) | Every PAT and CI credential: scope, owner, storage, expiry, and how to rotate it |
| [Release CVE Scan](release-cve-scan.md) | The nightly `cve-scan` of supported releases and their published images: its token, configuration and issues |
| [Renovate](renovate.md) | Automated dependency-bump MRs: what it covers, the policy, and the one-time bot account, `RENOVATE_TOKEN` and schedule setup |
| [Known CI Failures](known-ci-failures.md) | Failure signature → root cause → fix, so the next person greps instead of re-deriving |
| [Hosted Demo](demo-deploy.md) | try.visiban.com: where it runs, the out-of-band preconditions CI cannot check, install, tunnel, and the deployment record |
| [Demo site content](demo-site-content.md) | What `seed_demo_data --demo-site` seeds, board by board |
| [SonarCloud](../development/sonarcloud.md) | The nightly `sonar:scan`: `SONAR_TOKEN`, the pipeline schedule, what to do when it is yellow, and the hotspot-review rule |
| [Deferred Security Follow-ups](security-deferred-label.md) | The `security::deferred` label, the accepted-risk note format, and how `/pre-release` and `/release` block on open ones |
| [Security Scanners](security-scanners.md) | Which CI security scanner blocks a merge, the semgrep severity gate, and how to accept a finding with an expiring suppression, and the record of the `postcss-selector-parser` npm override |

## Release checklist

The version-string half of a release is enforced by a gate rather than by memory.

**Watch out:** Do not re-verify these by hand; run the release and read what the gate says.

- `scripts/release.sh <version>` rewrites the version-bearing files, including the
  `docs/index.md` banner: the release-candidate banner for RC tags, a pre-release banner for
  alpha/beta tags, and the stable "Latest release" banner for GA tags. It then runs the docs
  gate as a cross-check, plus its own consistency checks against `.env.example`,
  `frontend/package.json`, `README.md`, the `docs/getting-started/` pages,
  `docker-compose.prod.yml`, and the Helm chart — and **aborts the release** (rolling the
  branch back to `main`, no partial commit) if any of them fail, rather than merely warning
  (#1269).
- Roll-up summary for stable feature releases (#1995): a stable `X.Y.0` must open its notes with
  a summary of everything since the last non-bug-fix stable release, not just since the last
  tag.

    The `/release` skill drafts it (headline features, action-required changes with a link to
    `docs/administration/upgrade/<X.Y>.md`, an upgrade-urgency line), gets it approved, and passes it as
    `scripts/release.sh --summary-file <path>` (or `RELEASE_SUMMARY_FILE`). The script refuses a
    stable `X.Y.0` with no file (`RELEASE_SKIP_SUMMARY=1` bypasses it), refuses a missing or
    blank file, and refuses a file for a pre-release.

    The approved text opens the dated
    `CHANGELOG.md` section and the GitLab Release body ahead of the assembled fragment notes, goes
    through the same `confirm_release_notes` gate, and reaches the GitHub Release through the
    `github-release` job, which reads that dated section. Pre-releases and bug-fix patches are
    unchanged.

- `scripts/release.sh --line X.Y` cuts a patch of a release line from its last tag instead of from
  `main`, in separate stages that stop before the push, the merge and the tag. `/patch <X.Y>` decides
  the contents first (`scripts/patch-line.py candidates` lists what `main` has and the line lacks, without what
  the last patch passed over; see
  [What a patch was judged against](known-ci-failures.md#what-a-patch-was-judged-against)), and
  `/release <X.Y> patch` runs the stages. See
  [A patch on an older line](docs-site.md#after-a-patch-on-an-older-line) for the docs step.
- `helm/visiban/Chart.yaml`: `release.sh` rewrites and stages `appVersion` (bare version, e.g.
  `1.2.0-rc.1`) — you do not bump it by hand, and the `helm-publish` tag job hard-fails if it
  ever differs from the tag. The chart's own `version:` does **not** move with a release: it is
  the chart packaging version (SemVer for the chart's templates/values contract) and is bumped
  by hand in the MR that changes the chart, since the same app version can ship several chart
  revisions (#1194). A patch on an older line needs a chart version below the newest release's, or
  `helm-publish` refuses it (#3625).
  A patch of the newest stable line needs one above the last stable chart and below the chart of any newer pre-release, or that release would rank below the patch;
  `release.sh --line` refuses each of these mistakes (#3640).
- CI job `docs-version-accuracy` (script `scripts/check-docs-version-accuracy.sh`) runs on
  MRs, `main`, and tag pipelines. It reads the current version from `frontend/package.json`
  and fails on: a `Coming in X` / `Ships in X` / `Lands in X` / `Planned for X` claim naming
  an already-released version anywhere in `README.md` or `docs/`; an
  RC banner on a GA version; stale `APP_VERSION=` / image-tag pins in `README.md` and
  `docs/getting-started/`; and a tag that does not match `frontend/package.json`.
- A failure means fix the page (there is no allowlist).
- `New in X` labels are provenance and are intentionally not flagged.

Publishing is gated too, with one exception.

On a `v*` tag, every publish job `needs:`
`release-main-pipeline-guard`: images, manifests, attestations, the Helm chart and the GitHub
release. That job refuses unless every check in the tagged commit's own `main` pipeline is
green, including `allow_failure: true` jobs (#1154). A patch release cut from a `release/X.Y`
branch is judged by its merge request's pipeline instead.

That includes the versioned docs:
`main`'s `docs-build` leaves out a version whose tag does not exist yet, and `main` publishes
nothing while `.env.example` names an unpublished release (a patch or pre-release merge), so the
tag pipeline's `pages` publishes a release's docs after the guard (#1997, #2019).

A refused tag stays on origin, but
`main` also requires the tag pipeline's `release-main-pipeline-guard` job to be `success`
before it deploys that version, so a refusal cannot publish docs from `main` (#2398). If it refuses, see
[Known CI Failures](known-ci-failures.md#release-main-pipeline-guard-refuses-to-publish-a-release-tag).
