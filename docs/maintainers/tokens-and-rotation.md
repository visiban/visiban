# Find every project credential and when it expires

This is the inventory of every credential the project depends on: scope, owner, storage location, and expiry.

An expired credential fails silently until it breaks a release.

**Watch out:** **Names and metadata only** — never paste an actual token, key, or secret value here;
describe where it lives instead.

## Inventory

| Credential | Type / scope | Owner | Stored | Used by | Expiry |
|---|---|---|---|---|---|
| Mirror bot PAT | GitLab PAT, Maintainer role on `visiban/visiban-enterprise` | `visiban-mirror-bot` service account | GitLab → Settings → Repository → Mirroring (push mirror URL for the OSS→enterprise mirror) | Automatic push-mirror of every branch/tag from OSS to enterprise on every push | **2027-03-10** |
| `SONAR_TOKEN` | SonarCloud user token (inherits its owner's permissions; the owner must be able to run analysis on the project) | TBD — confirm current owner before rotating | GitLab CI/CD variable (protected, masked) | `sonar:scan` (nightly, `SONAR_SCHEDULED=true`) — see [SonarCloud](../development/sonarcloud.md#sonar_token) | **UNKNOWN** — record the expiry from SonarCloud → My Account → Security |
| GitHub push-mirror PAT (`visiban-gitlab-mirror`) | GitHub PAT, scope `repo` | TBD — confirm current owner before rotating | GitLab → Settings → Repository → Mirroring (push mirror URL for OSS→GitHub); **also** stored as the `GH_TOKEN` GitLab CI/CD variable (protected, masked) | Push-mirrors OSS to `github.com/visiban/visiban`; `github-release` CI job (`gh release create`, which reads `GH_TOKEN` automatically — see correction below) | **UNKNOWN** — see below |
| GHCR push PAT (`visiban-ghcr-push`) | GitHub PAT, scope `write:packages` | TBD — confirm current owner before rotating | GitLab CI/CD variable `GHCR_TOKEN` (masked), paired with `GHCR_USER` (masked) | `.kaniko-push-common` / `backend-docker-push`, `frontend-docker-push`, `.arm64-docker-push-base` / `backend-docker-push-arm64`, `frontend-docker-push-arm64`, `.manifest-tool-common` / `backend-manifest`, `frontend-manifest` — pushes images and multi-arch manifests to `ghcr.io/visiban/visiban/*` | **UNKNOWN** — see below |
| `DOCS_DEPLOY_TOKEN` | GitLab token, `write_repository` scope | TBD | GitLab CI/CD variable (protected, masked) | `cleanup-merged-branches` job — deletes merged branches | Not tracked here — see note below |
| MinIO `AccessKey` / `SecretKey` | S3-compatible object storage credentials | Runner infra owner | Each self-hosted runner's local `config.toml` (`[runners.cache.s3]`), referenced via env interpolation; also present as GitLab CI/CD variables `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` (masked, protected) alongside `MINIO_ENDPOINT` / `MINIO_BUCKET` | Distributed CI cache shared across runners (`.npm-cache`, pip cache templates in `.gitlab-ci.yml`) | Not tracked here — internal-only MinIO instance, not internet-exposed (per issue #141) |
| `RUNNER_STATUS_TOKEN` | GitLab fine-grained PAT, `read_runner` permission, scoped to the `visiban` group (id 126306686) | `kellyhair` | GitLab CI/CD variable (masked, protected, description "ARM64") | `arm64-runner-preflight` job (#1084) — queries `GET /groups/visiban/runners?scope=online&tag_list=arm64` to fail loud before scheduling the arm64 Docker push legs, instead of letting them hang `pending` with no matching runner | **2027-09-26** |
| Docker Hub PAT (`DOCKERHUB_TOKEN`) | Docker Hub personal access token, "Public Repo Read-only" scope (view/search/pull public images only — no push access) | TBD — confirm current owner before rotating | GitLab CI/CD variables `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN` (masked, protected — only injected on `main` and `v*` tag pipelines) | `backend-docker-build` / `frontend-docker-build`, their `-prod` siblings and `.kaniko-push-common` — authenticated Docker Hub base-image pulls | TBD — confirm expiry set on Docker Hub |
| `GITLAB_API_TOKEN` (OSS; required for release tags since #1154) | GitLab personal access token `visiban-release-guard-read`, `read_api` scope only | `visiban-ci-bot` | GitLab CI/CD variable (protected, masked, expand off) | `release-main-pipeline-guard` (#1154) and the other jobs listed below the table | **2027-10-30** |
| `RENOVATE_TOKEN` (optional — **not yet created**, #2464) | GitLab personal access token, `api` scope, owned by a dedicated bot user (for example `visiban-renovate-bot`) with the **Developer** role on `visiban/visiban`; project access tokens need Premium on GitLab.com | TBD | GitLab CI/CD variable (protected, masked) | `renovate` job — opens the dependency-bump MRs. See [Renovate](renovate.md) | n/a until created — record the expiry here when the token is made |
| `FUZZ_DEEP_API_TOKEN` (optional — **not yet created**) | GitLab personal access token, `api` scope, owner Reporter or higher (enough to create issues and comment; project access tokens need Premium on GitLab.com) | TBD | GitLab CI/CD variable (protected, masked) | `backend-schema-fuzz-deep` `after_script` (`scripts/fuzz_deep_file_issue.py`) — files or comments on the deep-fuzz tracking issue | n/a until created |
| `CVE_SCAN_ISSUES_TOKEN` (**required** by the Nightly `cve-scan`; **not yet created**, #3639) | GitLab personal access token, `api` scope, owned by a dedicated bot user with the **Planner** role (sees every confidential issue) | TBD | GitLab CI/CD variable (protected, masked, expand off) | `cve-scan` job: files confidential issues. See [Release CVE scan](release-cve-scan.md) | n/a until created |
| `KAIZEN_API_TOKEN` (optional — **not yet created**) | GitLab personal access token, `api` scope, owner Reporter or higher | TBD | GitLab CI/CD variable (protected, masked) | `kaizen-yield-watch` issue filing (only with `KAIZEN_FILE_ISSUES=true`); also the fallback filer token for `backend-schema-fuzz-deep`, and the writer for `main-red-tripwire` (opens/closes the `main is red` issue, #2460; the tripwire is inert until this exists, creation tracked in #2470) | n/a until created |

**Yes, but:**

- **`DOCS_DEPLOY_TOKEN`:** since #2019 the docs deploy pushes nothing and needs no token. Rescope this to a token named for branch cleanup at its next rotation, keeping `write_repository`.
- **Docker Hub PAT:**
    - The jobs that use it are:
        - `backend-docker-build` / `frontend-docker-build` and their `-prod` siblings: per-commit drill images, pushed only to the CI-only `ci/` registry path with the job's own `CI_REGISTRY_*` token (#2492).
        - `.kaniko-push-common` / `backend-docker-push`, `frontend-docker-push` (main/tag pushes).
    - It populates kaniko's `/kaniko/.docker/config.json` so Docker Hub `FROM` base-image pulls (`python:3.12-slim`, `node:22-alpine`, `nginx:1.30-alpine`) use the authenticated 200-pulls/hour tier instead of the 100/hour anonymous tier shared across the runner's IP (#1198).
    - Being `protected`, it does **not** reach MR pipelines from unprotected branches; those still pull anonymously.
- **`GITLAB_API_TOKEN` owner:** has **Maintainer** on `visiban/visiban` (the guard needs Reporter; `schedule-config-check` needs Maintainer to see schedule variables) and is **not** a member of `visiban/visiban-enterprise`.
- **`GITLAB_API_TOKEN` type:** project access tokens need Premium on GitLab.com and the `visiban` group is on Free.
- **`GITLAB_API_TOKEN` use:** every `v*` tag pipeline refuses to publish without it. It is also used by:
    - `schedule-config-check` (reads pipeline schedules; `CI_JOB_TOKEN` cannot; see [Scheduled pipelines](../development/ci-gates-schedules.md#scheduled-pipelines)).
    - `stale-mr-report` (#2867; lists open MRs, a missing token makes it warn and pass).
    - `suppressions-check` / `kaizen-yield-watch`, as a read fallback.
    - `main-red-tripwire` (#2460), as a fallback when `KAIZEN_API_TOKEN` is unset (its writes are then refused, since this token is `read_api` only, and the tripwire warns and passes).
- **`GITLAB_API_TOKEN` elsewhere:** see [below](#gitlab_api_token-and-the-release-guard). The enterprise project does not have one yet (see below).
- **`RENOVATE_TOKEN`:** the job runs only on scheduled pipelines and only when this variable is set.
- **`FUZZ_DEEP_API_TOKEN`:** falls back to `KAIZEN_API_TOKEN`; see [below](#deep-fuzz-and-kaizen-issue-filing-tokens).

## `GITLAB_API_TOKEN` and the release guard

`release-main-pipeline-guard` (#1154) reads the `main` pipeline and its jobs at a release
tag's commit before anything is published (see
[Known CI Failures](known-ci-failures.md#release-main-pipeline-guard-refuses-to-publish-a-release-tag)).
**Watch out:** It needs `GITLAB_API_TOKEN` and **refuses every release tag while the variable is unset**.
It never falls back to an unauthenticated read.

**Current token (created 2026-10-31, #1996):** `visiban-release-guard-read`, owned by
`visiban-ci-bot` (Maintainer on `visiban/visiban`), `read_api` only, expires **2027-10-30**.
The owner is deliberately **not** a member of `visiban/visiban-enterprise`: this variable lives
in the public project's CI, so its token must not be able to read private enterprise code.

When rotating or recreating it, use a **personal access token** with the **`read_api`** scope.

- Its owner needs **Reporter role or higher** on `visiban/visiban` for the guard, so the token can
  still read pipelines if they ever stop being public, and **Maintainer** for
  `schedule-config-check` (below).
- Prefer a dedicated bot user over a maintainer's own account:
  the token reads with its owner's permissions and stops working when that account loses access.

Project and group access tokens and service accounts are not options here. On GitLab.com
they need Premium or Ultimate, and the `visiban` group is on the Free plan (checked
2026-10-26 via `GET /namespaces/visiban`: `plan: free`). `RUNNER_STATUS_TOKEN` is a personal
token for the same reason.

!!! warning "Minimum role depends on the reader"
    **Minimum role depends on the reader.** The guard needs Reporter. `schedule-config-check`
    needs **Maintainer**, or the token's owner must own the schedules.

GitLab's pipeline
schedules API returns a schedule's `variables` only to Maintainers, Owners and the schedule's
owner, and that check reads the variables. With a Reporter-owned token it would see every
schedule with no variables at all, report every schedule-only variable as MISSING, and turn
the scheduled pipelines red: a Developer- or Reporter-owned token is worse than none.

The
`read_api` scope keeps the token read-only whatever its owner's role, so a Maintainer bot
account with a `read_api` token serves both.

Store it as a CI/CD variable named `GITLAB_API_TOKEN`, **masked** and **protected**, with
**Expand variable reference** off.

- `v*` tags are protected on `visiban/visiban` (Maintainers), so it reaches tag pipelines.
- A GitLab.com personal access token expires within 365 days, so record its expiry in the inventory table above.
- The guard sends it as `PRIVATE-TOKEN` and never prints it.
- Creating it also turns on the other readers in the inventory row (`schedule-config-check` stops warning and starts asserting).

**The enterprise mirror needs its own.** `visiban/visiban-enterprise` receives every tag and
runs the same `.gitlab-ci.yml`, so its `v*` tag pipelines run the guard too, against the
enterprise project's own API.

They refuse to publish until that project also has a masked,
protected `GITLAB_API_TOKEN`: a personal access token with `read_api`, whose owner has Reporter or higher on the enterprise project.

They also
need a green enterprise `main` pipeline at the same commit that contains the
`ALWAYS_REQUIRED` jobs.

**As of 2026-10-31 neither holds, plus a third gap:** the enterprise
project has no `GITLAB_API_TOKEN`, **no protected tags** (so a protected variable would never
reach its tag pipelines), and its `main` pipeline has not been green since 2026-03-10 (every
`backend-test` shard fails with `ImproperlyConfigured: settings.DATABASES ... supply the NAME`,
which points at CI configuration missing on that project, not at code).

Its tag pipelines
therefore refuse to publish regardless of a token. This does not affect OSS releases, which
publish from the OSS tag pipeline.

When fixing it:

1. Get enterprise `main` green.
2. Protect `v*` there (Maintainers; `visiban-mirror-bot` is Maintainer, so mirroring still
   creates tags).
3. Add a **separate** `read_api` token owned by `visiban-mirror-bot`. Never reuse the mirror's
   write token or the OSS token.

**Verifying a token without a tag:** from a checkout detached at a commit whose `main`
pipeline exists and is green (otherwise the guard waits up to 10 minutes, then reports it not
found), run the guard directly. Read the token with `read -rs` so it never lands on the command
line or in shell history, and export it, because the guard reads it from the environment:

```bash
read -rs GITLAB_API_TOKEN && export GITLAB_API_TOKEN
CI_API_V4_URL=https://gitlab.com/api/v4 CI_PROJECT_ID=79990909 CI_DEFAULT_BRANCH=main \
  python3 scripts/wait-for-main-pipeline.py --sha "$(git rev-parse HEAD)"
unset GITLAB_API_TOKEN
```

`79990909` is `visiban/visiban`; use `80083859` for the enterprise project.

Why not something narrower:

- **`CI_JOB_TOKEN`** cannot list pipelines: the endpoint is not on GitLab's job-token
  allowlist, and a rejected `JOB-TOKEN` header turns even a public read into a 401 (TruePPM
  #4040, Visiban #1694). The guard never sends it.
- **No token.** The project and its pipelines are public, and anonymous reads of the
  pipelines and jobs endpoints did work on 2026-10-26. But gitlab.com rate-limits
  unauthenticated API traffic per IP, per hour (`ratelimit-name:
  unauthenticated_traffic_per_ip`).

    About 60 reads from one workstation that afternoon drew
    429s with `retry-after` near an hour.

    The guard may poll for up to 45 minutes from a shared
    runner IP. On that IP it would compete with every other tenant's anonymous traffic, and
    a refusal caused by someone else's traffic is noise. The private enterprise mirror, which
    receives every tag, has no anonymous option at all.

## `RUNNER_STATUS_TOKEN`

Added in **#1084** for `arm64-runner-preflight`. The GitLab Runners API is not part of the
CI_JOB_TOKEN-allowed endpoint set, so this job cannot authenticate with the ambient
`CI_JOB_TOKEN` the way most other jobs in this file do for registry pushes — it needs an
actual PAT.

It is a **fine-grained** PAT with the `read_runner` permission, scoped to the
`visiban` **group** — not a classic `read_api`/Reporter-role PAT, and not project-scoped. The
job queries the group Runners endpoint (`/groups/visiban/runners`) to match.

**Corrected 2026-09-28:** three separate mistakes found in the same #1084 re-audit:

1. This page and `.gitlab-ci.yml` both originally called this variable `RUNNERS_READ_TOKEN`
   and described it as still needing to be created.

    It was, in fact, already created — just
    as `RUNNER_STATUS_TOKEN` (confirmed present via the project variables API: masked,
    protected, description "ARM64") — and the name never got reconciled between the variable
    that was actually set up and the code/docs that expected a different one. Because a
    missing variable and a wrong variable name both fail the same way (`... not set`), this
    went unnoticed through #1084's original review.

    No release tag had actually been cut since
    that merge, so this had not yet failed a real pipeline — but the next one would have,
    skipping both arm64 legs and the manifest jobs silently.

2. The scope/type description above was also wrong (originally "`read_api`-scope PAT, at
   least Reporter on the group") — the token's own metadata (personal access tokens API)
   shows it is actually a fine-grained PAT with `read_runner`, scoped to the `visiban` group,
   not a classic PAT with `read_api`.
3. The job queried `/projects/${CI_PROJECT_ID}/runners`, a project-scoped endpoint, while the
   token's grant is group-scoped. Verified directly (`glab api
   "groups/visiban/runners?tag_list=arm64"` returns `Max1-Runner-Visiban`) that the group
   endpoint is what this token can actually authenticate against — `.gitlab-ci.yml` now
   queries that endpoint instead.

`.gitlab-ci.yml` now references `RUNNER_STATUS_TOKEN` against `/groups/visiban/runners`, to
match what's actually configured and granted.

**Watch out:** If this variable is ever rotated or recreated,
keep the name as `RUNNER_STATUS_TOKEN`, the `read_runner` group-scoped permission, and the
group endpoint — do not reintroduce `RUNNERS_READ_TOKEN` or point it back at the project
endpoint.

## Correction: the GitHub-release CI variable is `GH_TOKEN`, not `GITHUB_TOKEN`

Some earlier notes (including this page's source issue) refer to the GitHub release token as
`GITHUB_TOKEN`. That name is wrong for this repo. Verified directly against
`.gitlab-ci.yml`: the `github-release` job calls `gh release create` with no explicit
`--token` flag, so the `gh` CLI picks up `GH_TOKEN` from the environment automatically.

The
GitLab CI/CD variable is named `GH_TOKEN` — confirmed present (`protected: true, masked:
true`) via the project variables API, and there are zero references to `GITHUB_TOKEN`
anywhere in `.gitlab-ci.yml`.

If `github-release` ever fails with "set the `GH_TOKEN`
environment variable", the variable *name* is correct — check instead whether the tag is
protected (protected variables are only injected on protected branches/tags).

## Unresolved: two PAT expiries are unknown

The `visiban-gitlab-mirror` and `visiban-ghcr-push` GitHub PATs have no recorded expiry date
anywhere in this project's documentation or memory. This is exactly the "credential with an
unknown expiry is an outage with a start date nobody has written down" problem this page
exists to close — and it is **not closed yet**. GitHub PAT expiry is only visible via GitHub's
own token settings (`github.com/settings/tokens` for a classic PAT, or the fine-grained
equivalent), which is not something obtainable from GitLab's API or this repository.

**Action needed (human, on GitHub):** whoever holds `visiban-gitlab-mirror` and
`visiban-ghcr-push` must open GitHub → Settings → Developer settings → Personal access
tokens, find both tokens, and record their expiry dates here. Until that happens, treat both
as **could expire at any time** — a sudden `github-release` or GHCR push failure with an auth
error is the first symptom, and by then it's already an incident. Do not let this line sit as
long as the two memory notes below did (~5 months pending).

## Deep-fuzz and kaizen issue-filing tokens

`scripts/fuzz_deep_file_issue.py` (#1383) uses `FUZZ_DEEP_API_TOKEN` and falls back to
`KAIZEN_API_TOKEN` when that is unset, so a project can run on one issue-filing token.
A personal access token with the `api` scope, whose owner has **Reporter** role, is enough:
Reporter can create issues and comment, and nothing here needs a higher role.

It has to be a
personal token, ideally a bot user's. Project access tokens need Premium on GitLab.com, and
the `visiban` group is on Free (see [above](#gitlab_api_token-and-the-release-guard)).

Neither token exists yet. Until one
does, both jobs only report what they would have filed.

**Watch out:** The fallback **ties the two tokens' rotation together**. If only `KAIZEN_API_TOKEN` is
configured, it is also the deep-fuzz filer, so revoking or rotating it silently stops deep-fuzz
filing too.

Rotate or revoke it as a deep-fuzz credential as well as a kaizen one. To separate
them, create `FUZZ_DEEP_API_TOKEN`, which takes precedence.

## `DOCS_DEPLOY_TOKEN` — historical note and current status

**Since #2019:** mike and the `docs-deploy` job are retired, so nothing pushes `gh-pages` any more (the branch is frozen). The only consumer left is `cleanup-merged-branches`. The notes below describe the mike era.

**Yes, but:** A memory note dated 2026-04-07 recorded `DOCS_DEPLOY_TOKEN` as mistakenly set to a GitHub
PAT (`ghp_...`), which GitLab's git auth would reject when `mike` tries to push to
`gh-pages`.

As of this writing (2026-09-14), that is **not** the current failure mode: the
`gh-pages` pipeline has completed successfully multiple times today, which requires
`docs-deploy`'s `git remote set-url` + push step to have authenticated successfully — so
whatever token is currently stored works for GitLab git auth.

The project's
`access_tokens` API returns no project access tokens for `visiban/visiban`, which means the
current `DOCS_DEPLOY_TOKEN` is not a project access token registered on this project (it may
be a personal or group access token instead).

Its expiry is not visible from this project's
API and is not currently recorded anywhere — worth doing the same GitHub-style expiry
capture for it as a follow-up, since "working today" says nothing about "working next
quarter."

## MinIO credentials (issue #141)

Issue **#141** ("MinIO creds hardcoded in runner `config.toml`") is **closed**. The current
`.gitlab-ci.yml` cache-template comments document the fixed form: `config.toml` should
reference `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` / `MINIO_ENDPOINT` / `MINIO_BUCKET` via env
interpolation rather than hardcoding values, and those four variables are now present as
masked, protected GitLab CI/CD variables.

This matches the issue's recommended fix. The
MinIO instance is internal-only and the group runners are not internet-exposed, which is why
this was tracked as low-priority rather than urgent. If you provision a new runner, confirm
its `config.toml` follows the interpolated form — do not hardcode the values again.

## Rotation procedure (general)

1. Generate the replacement credential at its source (GitHub token settings, GitLab access
   token settings, or the MinIO admin console) — never reuse or extend an expiring token.
2. Update the GitLab CI/CD variable (Settings → CI/CD → Variables) or the mirroring URL
   (Settings → Repository → Mirroring), matching the "Stored" column above.
3. Trigger the smallest job that exercises the credential to confirm it works before the old
   one expires:
      - `GH_TOKEN` / `github-release`: only runs on a version-tag pipeline, so test via a
        pre-release tag or by re-running a past `github-release` job with the new variable
        value.
      - `GHCR_TOKEN` / `GHCR_USER`: there is no on-demand job for this anymore
        (`ghcr-push-backend` / `ghcr-push-frontend` were removed 2026-09-28 — they had no
        `rules:` restricting them to a specific pipeline and could overwrite the multi-arch
        GHCR `:latest` manifest with a single-arch amd64 image from any pipeline's deploy
        stage).

        Test via a pre-release tag (e.g. `v1.2.0-rc.1`) instead — it exercises
        `backend-docker-push` / `frontend-docker-push` (kaniko, pushes `-amd64`-suffixed GHCR
        tags) and, if the arm64 leg and preflight also pass, `backend-manifest` /
        `frontend-manifest` (assembles the real GHCR `:<tag>`).

        A pre-release tag only ever
        gets its own exact `:<tag>` — `backend-manifest`/`frontend-manifest` alias `:latest`
        (and `:MAJOR.MINOR`) onto a stable release tag only, so this test never touches the
        real `:latest` reference on either registry (a bug that did exactly that, from
        v1.2.0-alpha.1 through v1.2.0-alpha.3, was fixed; see the `STABLE_TAGS` gating in
        both jobs).

      - `DOCS_DEPLOY_TOKEN`: run the `cleanup-merged-branches` schedule by hand (Build →
        Pipeline schedules → play) and confirm the job authenticates.
      - Mirror bot PAT: push any commit to `main` and confirm it appears on
        `visiban/visiban-enterprise` shortly after.
      - `SONAR_TOKEN`: run the Nightly schedule by hand (Build → Pipeline schedules → play) and
        confirm `sonar:scan` publishes; see the [SonarCloud](../development/sonarcloud.md#verify).
      - `RUNNER_STATUS_TOKEN`: re-run a past `arm64-runner-preflight` job (CI/CD → Pipelines →
        find a release-tag pipeline → retry that job), or trigger a new pipeline on a
        pre-release tag; it should log "OK: N online runner(s) tagged arm64" rather than the
        "RUNNER_STATUS_TOKEN not set" or Runners-API-error message.
4. Record the new expiry in this page's inventory table in the same MR that rotates the
   credential — do not leave the row stale.
5. If a rotation fails partway, GitLab emails project maintainers after 3 consecutive mirror
   failures; ensure at least one maintainer has notifications enabled so a missed rotation
   doesn't go unnoticed for months.
