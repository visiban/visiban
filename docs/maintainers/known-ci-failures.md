# Known CI Failures

Failure signature → root cause → fix. Grep this page before re-deriving a diagnosis that's
already been done once.

## `oidc-smoke`: "did not become ready within 240s"

**Signature:** `oidc-smoke` job fails with `Keycloak master realm ... did not become ready
within 240s` (or whatever the current wait-timeout value is).

**Root cause:** this is **not** a slow boot, and raising the timeout will not fix it. GitLab's
CI service DNS returns both an A record and an IPv6 ULA (`fd76::/8`) for the `keycloak`
service alias, and glibc prefers IPv6. Reached over IPv6, Keycloak classifies the client as
*external* — `SslRequired.EXTERNAL` only recognizes IPv4 private ranges as local — so the
master realm's default `sslRequired=external` immediately refuses plain HTTP with:

```
403 {"error":"invalid_request","error_description":"HTTPS required"}
```

Keycloak's own service log shows `started in 17s`-ish *before* polling even begins — always
check the service log (`CI_DEBUG_SERVICES: "true"` is already enabled on this job) before
trusting a "timeout" at face value. Pinning `/etc/hosts` does not help; the resolver still
returns both records.

**Fix:** address Keycloak by its resolved **IPv4 literal** (`getent ahostsv4 keycloak`),
substituted into both `KEYCLOAK_BASE` and `OIDC_SERVER_URL` so the provisioner and Django
agree on the issuer. This is already implemented in `scripts/oidc_provision.py` and
`.gitlab-ci.yml`'s `oidc-smoke` job (see the `before_script` comment there) as of **!853**
— `oidc-smoke` went from a ~5 minute failure to green in 1m36s. If this regresses, check
that the IPv4-literal substitution wasn't reverted.

**What hid this for six weeks:** `_wait_for_url` in `scripts/oidc_provision.py` had a bare
`except Exception: pass`, so every failure mode looked identical, and someone had already
raised the timeout 120→240s on the (wrong) slow-boot assumption before the real cause was
found.

**Where the Django server output is:** `oidc-smoke` redirects `runserver` output to the
`oidc-smoke-server.log` job artifact (developer-only, 1 week) rather than the job log, and
prints the last 200 lines of it on failure (#1611). Check the artifact if the smoke test
reports a callback or session error that the job log does not explain.

## Docker push: `Cannot connect to the Docker daemon at unix:///var/run/docker.sock`

**Signature:** `backend-docker-push` or `frontend-docker-push` fails with this Docker daemon
connection error.

**Root cause (historical, pre-**!852**):** these jobs ran `docker buildx` against a Docker
socket mounted only by a specific self-hosted runner's `config.toml`. The jobs carried no
`tags:`, so once that runner went stale (2026-07-18), the jobs silently scheduled onto a
GitLab SaaS runner with no Docker socket at all.

**Fix:** the jobs were converted to **kaniko** in !852, which needs no Docker daemon and runs
on any runner — this failure mode should no longer occur for amd64 pushes. If you see this
error again, something has regressed the job definition back toward `docker buildx`; check
`.gitlab-ci.yml`'s `.kaniko-push-common` template first. See
[CI Runners](ci-runners.md#docker-image-push-amd64-via-kaniko-arm64-via-a-dedicated-runner)
for the full history, including how the arm64 gap this conversion left open was closed in
**#1084**.

## arm64 Docker push jobs pending forever with no runner picking them up

**Signature:** `backend-docker-push-arm64` / `frontend-docker-push-arm64` sit `pending`
indefinitely on a release tag pipeline, with no error — or `arm64-runner-preflight` fails
with "no online runner tagged 'arm64' found".

**Root cause:** the dedicated Apple Silicon runner (`Max1-Runner-Visiban`, id `56802474`,
see [CI Runners](ci-runners.md#inventory)) is offline or its `arm64` tag was removed. GitLab
has no native "pending too long" job failure — a job `timeout:` only covers execution time
once a runner has picked up the job, not queue time — so without a preflight check, this
looks identical to a slow pipeline rather than an infrastructure problem. This is the same
`no_matching_runner` shape that caused `saas-linux-medium-arm64` to hang before !852 dropped
arm64 from the kaniko conversion (verified on pipeline `2845582400`).

**Fix:** `arm64-runner-preflight` (added in **#1084**) queries the Runners API before either
arm64 leg is scheduled and fails within seconds with a clear message if no runner tagged
`arm64` is online, instead of letting the pipeline hang. If it fires, bring the runner back
online (check the host's power/network and that the `gitlab-runner` service is running) and
re-run the pipeline — do not raise a job `timeout:` to work around this, it will not help.
If the preflight job itself fails with a `RUNNER_STATUS_TOKEN`-related error, see
[Tokens and Rotation](tokens-and-rotation.md#runner_status_token).

**Do not misread the runner's reported architecture:** GitLab's Runners API reports
`architecture: amd64` for this runner (the `gitlab-runner` binary runs under Rosetta) even
though the host and every image it builds are genuinely native arm64 — this is a red herring,
not evidence the wrong runner picked up the job.

## Self-hosted runner job aborted: "Possibly zombie container ... disconnected from network bridge"

**Signature:** a job scheduled on a self-hosted NUC runner (e.g. `backend-test-git-lens`) is
aborted before any script line runs, with a GitLab Runner message resembling `Possibly zombie
container ... disconnected from network bridge` in the job trace.

**Root cause:** a transient Docker networking fault on the runner host itself — the
container's network bridge connection was lost between container creation and script start.
Not caused by the job's own script or test code.

**Fix:** retry the job. Observed once during the review of the change that added
`backend-test-git-lens` to every backend MR pipeline (rather than only `git_lens`-touching
ones) — it passed cleanly on retry with no code change. If this recurs frequently rather than
as an isolated event, check the runner's health (`glab api
"projects/visiban%2Fvisiban/runners?type=group_type"`, or a specific runner's
`glab api "runners/<id>"`) before assuming it's a code regression — see
[CI Runners](ci-runners.md#inventory).

**Why this matters more now:** `backend-test-git-lens` moved from running only on `git_lens`
changes to running on every `backend-test-coverage` run, so the self-hosted runner is drawn
on roughly 3x more often than before. A previously-rare transient failure mode becomes a
more visible source of pipeline noise.

## `backend-schema-fuzz` failing intermittently — this is NOT a known flake

**Signature:** `backend-schema-fuzz` is red on one pipeline and green on the next, on an
endpoint the MR never touched, e.g. `Undocumented HTTP status code` on a `POST`/`PUT`, or a
`500` on `POST /api/v1/groups/`.

**Root cause:** a real defect (or an undocumented response) that only some random seeds reach.
The job draws a fresh seed each run; a failing case is deterministic for its input, so a green
re-run means a different seed did not hit it — not that the code is fine. On 2026-09-26 three
main pipelines were red for exactly this reason (#1165).

**Fix:** do **not** retry it and do not add a `schemathesis-baseline.json` entry. Read the job's
`FAILURES` section (operation, status, `Test Case ID`) and the `seed=` line the job prints. A
5xx is an endpoint bug; an undocumented 4xx needs the response declared; a schema mismatch needs
the serializer or annotation fixed. Replay on an MR with a `Fuzz-Seed: <n>` trailer on an empty head commit
(or the pipeline variable `FUZZ_SEED=<n>` off MRs), or with `st replay <id>`. Full triage steps: [`docs/api/openapi.md`](../api/openapi.md#a-red-backend-schema-fuzz-job-is-never-a-flake).
Known still-open defects it can hit: #1166.

## Docker Hub `429 Too Many Requests` on image pulls

**Signature:** a job fails resolving a Docker Hub image, e.g.

```
ERROR: failed to solve: python:3.12-slim: failed to resolve source metadata for
docker.io/library/python:3.12-slim: unexpected status from HEAD request to
https://registry-1.docker.io/v2/library/python/manifests/3.12-slim: 429 Too Many Requests
```

Observed on `helm-install` and `helm-netpol` (job 16766757152/153, 2026-09-27), but the same
signature can surface on any job that pulls a Docker Hub image — a runner `image:`/`services:`
entry, a kaniko `FROM`, or a live pull inside a `helm-install`/`helm-netpol` kind cluster.

**Root cause:** self-hosted runners pull Docker Hub images **anonymously** from a shared IP,
which hits Docker Hub's anonymous-pull rate limit. The helm drills are the worst offender:
each one boots a fresh `docker:dind` daemon with no credentials and no image cache, then pulls
the full base-image + `kindest/node` + in-cluster (postgres/valkey) set again from the runner's
IP.

**Fix (#1198):** every `image:`/`services:` entry in `.gitlab-ci.yml` that points at Docker Hub
now resolves through `${DOCKERHUB_MIRROR}/<image>`, which defaults to the GitLab Dependency
Proxy prefix
(`${CI_DEPENDENCY_PROXY_GROUP_IMAGE_PREFIX}`) and which the runner authenticates to
automatically. The Dockerfiles take a `BASE_REGISTRY` build arg (default `docker.io/library`,
unchanged for local/contributor builds) that CI's kaniko jobs point at the same mirror. The
`.helm-drill-base` before_script logs the dind daemon itself in to
`$CI_DEPENDENCY_PROXY_SERVER` (skipped when that's empty — see below), and
`scripts/helm-install-drill.sh` / `scripts/helm-netpol-drill.sh` pull `kindest/node` and the
in-cluster postgres/valkey/busybox images through the mirror before side-loading them with
`kind load docker-image`, so nothing inside the kind cluster does a live Docker Hub pull either.

**Requires:** the Dependency Proxy enabled for the `visiban` group (Settings → Packages and
Registries → Dependency Proxy) — a one-time, human-applied group setting, not something a
pipeline can turn on. If this signature reappears, check that setting first before assuming the
proxy rewrite regressed. Third-party registries (`quay.io`, `ghcr.io`, `gcr.io`,
`mcr.microsoft.com`) are **not** routed through the proxy — GitLab's Dependency Proxy only
mirrors Docker Hub — so a 429 from one of those is a different problem. See
[CI Runners](ci-runners.md#dependency-proxy) for the runner-side requirement.

**On a fork or self-hosted instance:** the Dependency Proxy is a group-level-only GitLab
feature — it doesn't exist for personal namespaces — so a personal-namespace fork pipeline gets
`CI_DEPENDENCY_PROXY_GROUP_IMAGE_PREFIX` (and therefore `DOCKERHUB_MIRROR`) empty. `image:`/
`services:`/`name:` YAML keyword usages of `DOCKERHUB_MIRROR` cannot fall back on their own (no
shell, no `:-` operator); set a project CI/CD variable `DOCKERHUB_MIRROR=docker.io` (or your own
mirror) to fix those. `BASE_REGISTRY`/script usages fall back to `docker.io/library`
automatically with no configuration needed. See
[CI Runners](ci-runners.md#dependency-proxy) point 4 for the full explanation.

**arm64 release jobs (#1204):** the arm64 release jobs (`.arm64-docker-push-base`,
`backend-docker-push-arm64`, `frontend-docker-push-arm64`, #1084) were deliberately left out of
the initial #1198 rollout — they were being rewritten by the separate !964, and !964 has since
merged. Both jobs' `docker build` calls now pass the same
`--build-arg BASE_REGISTRY="${DOCKERHUB_MIRROR:-docker.io/library}"` the amd64 kaniko legs use.
Because these run on a real Docker daemon (shell executor) rather than kaniko, they need their
own `docker login "$CI_DEPENDENCY_PROXY_SERVER"` in `before_script` (guarded on that variable
being non-empty) and a matching `docker logout` in `after_script` — see
[CI Runners](ci-runners.md#dependency-proxy) for the full detail.

## `helm-publish`: `cosign sign` fails with `UNAUTHORIZED: authentication required`

**Signature:** `helm-publish` job fails after `helm push` has already succeeded — the chart is
visible in the registry, but the job still fails at the `cosign sign` step:

```
Pushed: ghcr.io/visiban/charts/visiban:0.6.0
Digest: sha256:...
Error: signing [ghcr.io/visiban/charts/visiban@sha256:...]: accessing image: GET
https://ghcr.io/token?...: UNAUTHORIZED: authentication required
```

**Root cause:** the job runs `helm registry login ghcr.io` before `helm push`, but never logs
cosign in separately. `helm registry login` only populates Helm's own registry config; cosign
resolves registry auth through go-containerregistry's default keychain (the Docker/OCI
credential store), which `helm registry login` never touches. The two tools simply don't share
a credential store, so `cosign sign` fails closed even though `helm push` — authenticated via a
completely separate path — succeeds moments earlier. This was invisible until `v1.2.0-alpha.2`'s
tag pipeline, the first one where the `appVersion` check (#1268) let execution reach this far.

**Fix:** add `printf '%s' "$GHCR_TOKEN" | cosign login ghcr.io -u "$GHCR_USER" --password-stdin`
alongside the existing `helm registry login` line, before `helm package`/`helm push`/`cosign
sign` (#1284, `.gitlab-ci.yml`'s `helm-publish` job).

**Note:** every chart published before this fix (including `v1.2.0-alpha.2`'s
`ghcr.io/visiban/charts/visiban:0.6.0`) is unsigned — the fix does not retroactively sign an
already-pushed chart. If this signature reappears, check that the `cosign login` step wasn't
dropped in a later edit to the job.

## `backend-image-attest` / `frontend-image-attest` fails on a release tag

**Signature:** one of the `*-image-attest` jobs (#1153) fails after `*-manifest` succeeded.
The multi-arch images are already live under their real tags on both registries. What is
missing is some or all of their signatures and SBOM attestations. `helm-publish` needs both
attest jobs, so **the chart is not published** for this release until they pass.
`github-release` needs only the guard and the push and manifest jobs, not the attest jobs, so
the GitHub Release is **not** blocked and may already exist.

**Read the log first.** `scripts/attest-image-sbom.sh` names the failing registry, digest and
check. Common causes:

- `refusing to sign/attest ... SIGSTORE_ID_TOKEN is not set`: the job lost its
  `id_tokens:` block (inherited from `.image-attest-common`).
- `UNAUTHORIZED` from cosign or syft: `GHCR_USER`/`GHCR_TOKEN` missing or expired, or the
  Docker config written in `before_script` was dropped. crane, syft and cosign all read
  `~/.docker/config.json`. This is the same class as the `helm-publish` entry above.
- `not a multi-arch index` / `no single linux/arm64`: the manifest job published something
  other than a two-platform list. Fix that first. Do not attest a half-covered release.
- `lists packages for foreign architecture(s)` or `image config says ...`: a platform
  entry in the index points at the wrong image. Treat this as a release defect, not a flake.
- `returned no attestations` right after `cosign attest`: the registry accepted the push
  but serves nothing back. Usually transient (registry or Rekor). Retry once.
- Sigstore (Fulcio/Rekor) outage: wait and retry.

**First run after merge.** The self-test stubs syft, cosign and crane, so their real
contracts are first exercised on the first release tag cut after #1153 merges. A failure
there most likely means one of these four assumptions was wrong:

1. syft's `--source-name`/`--source-version` set `metadata.component.name`/`.version` in
   the CycloneDX output. These were confirmed with syft 1.51.1 against `v1.2.0-alpha.4`, but
   only from a workstation.
2. Package purls carry an `arch=` qualifier (`?arch=amd64`/`aarch64`/...), which the
   foreign-arch check depends on.
3. `cosign attest --type cyclonedx` embeds the SBOM as a JSON **object** in the in-toto
   statement's `predicate`, not as a string.
4. `cosign verify-attestation` prints one DSSE envelope per line on stdout, each with a
   base64 `payload`.

Recovery: fix forward on a branch, then re-run the failed `*-image-attest` job on the tag
pipeline. Its skips make a re-run safe. The images are already live under their real tags,
so nothing is rolled back. `helm-publish` stays blocked until both attest jobs are green, so
the chart ships late rather than pointing at unverifiable images. If the tag pipeline can no
longer be re-run, use the backfill job (below).

**Retrying is safe.** On a tag pipeline the script skips any digest that already carries a
verifying signature or SBOM from a **release tag** identity, and logs which identity matched.
A retry therefore finishes only what is missing and stacks no duplicates. A signature left
by the backfill job (`@refs/heads/main`) does not count, so the tag job signs over it and
the release still verifies with the tag-only regexp. The backfill job accepts either
identity. The script's `--force`
flag re-attests digests that already verify, for example after a bad SBOM was attached. No CI
job passes it, so using it takes a deliberate one-off change on a branch. It is never a
routine retry.

**If the tag pipeline can't be retried** (e.g. it was canceled or its jobs expired), run the
manual `image-attest-backfill` job on `main` with `BACKFILL_TAG=<tag>`. Its identity ends in
`@refs/heads/main`, so that release must then be verified with the backfill regexp in
`docs/administration/image-verification.md`. Backfill is trust-on-first-use: before running
it, compare the tag's current digests (`scripts/attest-image-sbom.sh --image <img> --tag <tag>
--dry-run`) with the release pipeline's `*-manifest` log. Then publish the chart by retrying
`helm-publish`.

## `release-main-pipeline-guard` refuses to publish a release tag

**Signature:** on a `v*` tag pipeline, `release-main-pipeline-guard` (#1154) fails with
`REFUSED: ...`, and every publish job (`*-docker-push`, `*-docker-push-arm64`,
`*-manifest`, `*-image-attest`, `helm-publish`, `github-release`) is
`skipped`.

**What already happened, and what did not.** The guard gates only the tag pipeline's own
jobs. For a tag cut by `scripts/release.sh`, these happened before or beside the tag pipeline
and are **not** undone by a refusal:

- The git tag exists on GitLab, and the push mirrors have already copied it to GitHub and to
  the enterprise repository.
- `release.sh` created the **GitLab Release** for the tag, with its notes, right after pushing
  the tag.
- For a stable (non-pre-release) tag, `release.sh` closed the milestone's remaining open
  issues.
- `release.sh` printed `Release <tag> is live`. That message only means it finished. It does
  not wait for the tag pipeline.
- **The versioned docs are already live.** `release.sh` sets `APP_VERSION=<tag>` in
  `.env.example` and edits `docs/`, so the release merge's own `main` pipeline runs
  `docs-deploy`. That job resolves the version from `.env.example` and runs `mike deploy` for
  it: `<tag> v<MAJOR.MINOR> latest` (for example `v1.1`) plus `set-default` for a stable tag, or `<tag> next` for a
  pre-release. All of this happens before the tag exists. On `main` the guard exits at once,
  so it does not gate that job. A tag pipeline has no `docs-deploy`: a patch release from a
  `release/X.Y` branch does not change the docs site.

What the refusal **did** stop, one tag-pipeline job each:

| Job | What it would have published |
|---|---|
| `backend-docker-push`, `frontend-docker-push` | `<tag>-amd64` images on the GitLab registry and GHCR (intermediate tags) |
| `backend-docker-push-arm64`, `frontend-docker-push-arm64` | `<tag>-arm64` images on both registries (intermediate tags) |
| `backend-manifest`, `frontend-manifest` | the real `:<tag>` multi-arch images on both registries, plus `:MAJOR.MINOR` and `:latest` for a stable tag no newer release supersedes |
| `backend-image-attest`, `frontend-image-attest` | the cosign signatures and SBOM attestations |
| `helm-publish` | the signed Helm chart |
| `github-release` | the **GitHub** Release |

So the GitLab Release page and the docs name a version whose images cannot be pulled yet.
Treat the refusal as an open incident, not a quiet failure.

**What to do:** fix the cause from the table below, then retry the guard job in the same tag
pipeline. GitLab re-runs the publish jobs it skipped, under the same tag, and nothing needs
re-tagging. If the release has to be abandoned instead:

1. Delete the GitLab Release and the tag. The mirrors carry the deletion.
2. Reopen the milestone if it was closed.
3. Roll back the docs that `main` already deployed. From a checkout with
   `docs/requirements.txt` installed and push access to `gh-pages`, run
   `mike delete --push <tag>`, which also drops the aliases that version held.
   - For a stable tag, point the aliases back at the previous stable version:
     `mike alias --push --update-aliases <previous-tag> latest v<previous MAJOR.MINOR>`, then
     `mike set-default --push v<previous MAJOR.MINOR>`. Docs versions and aliases are always
     `v`-prefixed (for example `v1.1.0` and `v1.1`); an unprefixed alias creates a stray
     duplicate entry (#1270).
   - For a pre-release, re-point `next` the same way, or leave it unset if there is no
     earlier pre-release.

   The `pages` job republishes docs.visiban.com from `gh-pages`.
4. Cut a new version once `main` is green.

**What the guard checks:** it finds the newest `main` pipeline at the tagged commit (source
`push` or `web`; nightly `schedule` pipelines at the same commit are ignored, they run a
different job set) and reads its jobs, not its top-level status. Every job must be
`success` unless `scripts/wait-for-main-pipeline.py` lists it in `EXEMPT_JOBS` (cache
warmers, the `main` image pushes, `docs-deploy`, and the manual on-demand tools). A failed
`allow_failure: true` job counts as a failure here: a release does not ship over a red
`playwright-e2e`, `backend-lint`, `oidc-smoke` or SAST analyzer. The one tolerated failure is
`dep-scan-osv` exiting 2 (its MEDIUM/LOW warn tier). The jobs in `ALWAYS_REQUIRED` run on
every `main` pipeline, so a missing one refuses too. A change-conditional job (most lint and
drill jobs, #1266) may be absent when the merge did not touch its paths.

**A patch release from a `release/X.Y` branch** has no `main` pipeline. When the guard's
10-minute wait for one ends empty and the tag is `vX.Y.Z` with Z of 1 or more, it judges the
merge-request pipeline at the tagged commit by the same per-job rules instead. A `main`
pipeline that exists is always the only judge, even a red one. `MAIN_PIPELINE_GUARD_NOT_FOUND_SECONDS`
can lengthen that wait but not shorten it. The guard refuses unless all of
these hold:

- The tag is on the merge request's **head commit**, not its merge commit. Merge-request
  pipelines test the head; the merge commit on `release/X.Y` has no pipeline.
- The merge request comes from a branch of this project, targets exactly `release/X.Y`, and is
  merged.
- `release/X.Y` is a protected branch that only Maintainers can push and merge to, and the tag
  is protected.
- The merge request's diff starts at the previous release tag, `vX.Y.(Z-1)`, whose own tag
  pipeline has a green guard. So one merge
  request carries the whole patch release, version bumps included: path rules and the commit
  scan see only that diff. Branch it from the previous release tag, not from the tip of `release/X.Y`, which holds
  a merge commit the guard does not accept as a base. `scripts/release.sh` cuts only from
  `main`, so run `scripts/check-security-deferred.sh` and create the GitLab Release by hand.
- That pipeline started after the merge request's diff was last computed. If you change the
  target branch, run a new pipeline before you merge.
- The newest merge-request pipeline at that commit is finished, green, and has every job in
  `MR_REQUIRED`: the `ALWAYS_REQUIRED` jobs, with `gitleaks-commits` in place of the main-only
  `gitleaks-history`.

**Read the refusal line; each has one cause:**

| Refusal | Cause | Fix |
|---|---|---|
| `main pipeline N at <sha> is not green:` then a list of jobs | Those jobs failed, were canceled or skipped, or are still `manual` | Retry the failed job in that `main` pipeline (or fix forward and cut a new tag). Once it is green, retry `release-main-pipeline-guard` in the tag pipeline. GitLab re-runs the publish jobs it had skipped. |
| `<job>: not in the main pipeline, but it runs on every main pipeline` | An `ALWAYS_REQUIRED` job was renamed or removed, or its `rules:` were narrowed in a way `--check-ci-file` could not detect | Fix the list in `scripts/wait-for-main-pipeline.py` on a branch, and **cut a new tag** once it merges. The guard reads its lists from the tagged commit, so retrying it on the old tag can never pass. The same applies to a refusal over a new `manual` job missing from `EXEMPT_JOBS`. On an MR, `--check-ci-file` catches both drifts: a renamed `ALWAYS_REQUIRED` job, or one whose main rule gained `changes:` or `when: manual`, and a job that can be `manual` on main without being exempt. |
| `<tag> has no main pipeline and no merge-request pipeline that can stand in for it:` then the reason | One of the patch-release conditions above does not hold | Fix what the line names. If the tag is on the merge commit, move it to the merge request's head commit (nothing was published). If the diff does not start at the previous release, open one merge request that carries the whole release. Then retry the guard job, or tag again. |
| `merge-request pipeline N at <sha> is not green:` then a list of jobs | A job in that pipeline failed, is missing or has not finished | Retry the job in that merge-request pipeline, then retry the guard job. This path does not wait for running jobs. |
| `could not read the merge request that <tag> was cut from` | An API error, or a 404: `release/X.Y` or the previous release tag does not exist | Restore the branch or tag, or fix `GITLAB_API_TOKEN`, then retry the guard job. |
| `no main pipeline for <sha> after Ns` | The tag points at a commit that never had a `main` pipeline, usually a tag on a feature branch or an unmerged commit | Tag the merge commit on `main`. `scripts/release.sh` does this for you. |
| `still waiting after Ns` | `main`'s pipeline did not finish within `MAIN_PIPELINE_GUARD_TIMEOUT_SECONDS` (default 2700) | Let `main` finish, then retry the guard job. |
| `asked to check <sha>, but the commit checked out here is <other>` | `CI_COMMIT_SHA` (or `--sha`) was overridden, for example by a pipeline variable, to point at a different commit. The guard only vouches for the commit the job checked out | Run the tag pipeline without overriding `CI_COMMIT_SHA`. A missing `.git` (`GIT_STRATEGY: none`) refuses the same way. |
| `GITLAB_API_TOKEN is not set` | The variable is missing (in this project; the enterprise mirror needs its own), or the tag is not protected, so the protected variable was not injected | Create it (see [Tokens and Rotation](tokens-and-rotation.md#gitlab_api_token-and-the-release-guard)), or protect the `v*` tag pattern. Then retry the guard job. |
| `could not read the main pipeline ... (a definitive API error)` | A 401/403/404 (any 4xx but 408/429): `GITLAB_API_TOKEN` expired, was revoked, or lacks `read_api`/Reporter. It refuses at once, since retrying cannot change it | Rotate the token (see [Tokens and Rotation](tokens-and-rotation.md#gitlab_api_token-and-the-release-guard)), then retry the guard job. |
| `could not read the main pipeline ... (N consecutive API failures)` | gitlab.com 5xx, 429 or a network error on `MAIN_PIPELINE_GUARD_MAX_API_ERRORS` (default 5) polls in a row | Retry the guard job. |

**There is no bypass variable, on purpose.** A flaky job is fixed by retrying it in the
`main` pipeline, which leaves a record of what ran. A variable that skips the check would
leave no such record. If an exemption is truly warranted (a new job that is not a check on
the code), add it to `EXEMPT_JOBS` with its reason on a branch, so the change is reviewed.

`scripts/release.sh` still checks the merge commit's pipeline before it tags. That check runs
on the maintainer's machine and reads the aggregate status. The guard runs in CI, so it also
covers tags pushed by hand.
