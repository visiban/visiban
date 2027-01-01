# Match a red CI job to its known fix

Grep this page for the failure text before you debug: each entry maps a failure signature to its root cause and fix.

Re-deriving a diagnosis that's already been done once wastes a pipeline run, and the obvious fix (a retry, a longer timeout) is often wrong.

**How it works:** Failure signature → root cause → fix.

## `oidc-smoke`: "did not become ready within 240s"

**Signature:** `oidc-smoke` job fails with `Keycloak master realm ... did not become ready
within 240s` (or whatever the current wait-timeout value is).

**Root cause:** **not** a slow boot, and raising the timeout will not fix it.

- GitLab's CI service DNS returns both an A record and an IPv6 ULA (`fd76::/8`) for the
  `keycloak` service alias, and glibc prefers IPv6.
- Reached over IPv6, Keycloak classifies the client as *external*: `SslRequired.EXTERNAL` only
  recognizes IPv4 private ranges as local.
- So the master realm's default `sslRequired=external` immediately refuses plain HTTP with:

```
403 {"error":"invalid_request","error_description":"HTTPS required"}
```

**Watch out:** Check the service log before trusting a "timeout" at face value
(`CI_DEBUG_SERVICES: "true"` is already enabled on this job). Keycloak's own log shows
`started in 17s`-ish *before* polling even begins. Pinning `/etc/hosts` does not help; the
resolver still returns both records.

**Fix:** address Keycloak by its resolved **IPv4 literal** (`getent ahostsv4 keycloak`).

- Substitute it into both `KEYCLOAK_BASE` and `OIDC_SERVER_URL`, so the provisioner and Django
  agree on the issuer.
- Already implemented as of **!853**, in `scripts/oidc_provision.py` and `.gitlab-ci.yml`'s
  `oidc-smoke` job (see the `before_script` comment there). `oidc-smoke` went from a ~5 minute
  failure to green in 1m36s.
- If this regresses, check that the IPv4-literal substitution wasn't reverted.

**What hid this for six weeks:** `_wait_for_url` in `scripts/oidc_provision.py` had a bare
`except Exception: pass`, so every failure mode looked identical. Someone had already raised
the timeout 120→240s on the (wrong) slow-boot assumption before the real cause was found.

**Where the Django server output is:** check the `oidc-smoke-server.log` job artifact
(developer-only, 1 week) if the smoke test reports a callback or session error that the job log
does not explain. `oidc-smoke` redirects `runserver` output there rather than to the job log,
and prints the last 200 lines of it on failure (#1611).

## Docker push: `Cannot connect to the Docker daemon at unix:///var/run/docker.sock`

**Signature:** `backend-docker-push` or `frontend-docker-push` fails with this Docker daemon
connection error.

**Root cause (historical, pre-**!852**):**

- These jobs ran `docker buildx` against a Docker socket mounted only by a specific self-hosted
  runner's `config.toml`.
- The jobs carried no `tags:`, so once that runner went stale (2026-07-18), they silently
  scheduled onto a GitLab SaaS runner with no Docker socket at all.

**Fix:** !852 converted the jobs to **kaniko**, which needs no Docker daemon and runs on any
runner, so this failure should no longer occur for amd64 pushes.

**Watch out:** If you see this error again, something has regressed the job definition back
toward `docker buildx`. Check `.gitlab-ci.yml`'s `.kaniko-push-common` template first.

[CI Runners](ci-runners.md#docker-image-push-amd64-via-kaniko-arm64-via-a-dedicated-runner)
has the full history, including how the arm64 gap this conversion left open was closed in
**#1084**.

## arm64 Docker push jobs pending forever with no runner picking them up

**Signature:** `backend-docker-push-arm64` / `frontend-docker-push-arm64` sit `pending`
indefinitely on a release tag pipeline, with no error — or `arm64-runner-preflight` fails
with "no online runner tagged 'arm64' found".

**Root cause:** the dedicated Apple Silicon runner (`Max1-Runner-Visiban`, id `56802474`,
see [CI Runners](ci-runners.md#inventory)) is offline or its `arm64` tag was removed.

- GitLab has no native "pending too long" job failure: a job `timeout:` only covers execution
  time once a runner has picked up the job, not queue time.
- So without a preflight check, this looks identical to a slow pipeline rather than an
  infrastructure problem.
- It is the same `no_matching_runner` shape that caused `saas-linux-medium-arm64` to hang before
  !852 dropped arm64 from the kaniko conversion (verified on pipeline `2845582400`).

**Fix:** if `arm64-runner-preflight` fires, bring the runner back online (check the host's
power/network and that the `gitlab-runner` service is running) and re-run the pipeline. Do not
raise a job `timeout:` to work around this; it will not help.

- The preflight (added in **#1084**) queries the Runners API before either arm64 leg is
  scheduled, and fails within seconds with a clear message if no runner tagged `arm64` is online,
  instead of letting the pipeline hang.
- If the preflight job itself fails with a `RUNNER_STATUS_TOKEN`-related error, see
  [Tokens and Rotation](tokens-and-rotation.md#runner_status_token).

**Watch out:** Do not misread the runner's reported architecture. GitLab's Runners API reports
`architecture: amd64` for this runner (the `gitlab-runner` binary runs under Rosetta), but the
host and every image it builds are genuinely native arm64. This is a red herring, not evidence
the wrong runner picked up the job.

## Self-hosted runner job aborted: "Possibly zombie container ... disconnected from network bridge"

**Signature:** a job scheduled on a self-hosted NUC runner (e.g. `backend-test-git-lens`) is
aborted before any script line runs, with a GitLab Runner message resembling `Possibly zombie
container ... disconnected from network bridge` in the job trace.

**Root cause:** a transient Docker networking fault on the runner host. The container's network
bridge connection was lost between container creation and script start. The job's own script or
test code did not cause it.

**Fix:** retry the job.

- Observed once, during the review of the change that added `backend-test-git-lens` to every
  backend MR pipeline (rather than only `git_lens`-touching ones). It passed cleanly on retry
  with no code change.
- If this recurs frequently rather than as an isolated event, check the runner's health
  (`glab api
  "projects/visiban%2Fvisiban/runners?type=group_type"`, or a specific runner's
  `glab api "runners/<id>"`) before assuming it's a code regression. See
  [CI Runners](ci-runners.md#inventory).

**Why it matters now:** `backend-test-git-lens` moved from running only on `git_lens` changes to
running on every `backend-test-coverage` run, so the self-hosted runner is drawn on roughly 3x
more often than before. A previously rare transient failure becomes a more visible source of
pipeline noise.

## `backend-schema-fuzz` failing intermittently — this is NOT a known flake

**Signature:** `backend-schema-fuzz` is red on one pipeline and green on the next, on an
endpoint the MR never touched, e.g. `Undocumented HTTP status code` on a `POST`/`PUT`, or a
`500` on `POST /api/v1/groups/`.

**Root cause:** a real defect (or an undocumented response) that only some random seeds reach.

- The job draws a fresh seed each run.
- A failing case is deterministic for its input, so a green re-run means a different seed did not
  hit it, not that the code is fine.
- On 2026-09-26 three main pipelines were red for exactly this reason (#1165).

**Fix:** do **not** retry it and do not add a `schemathesis-baseline.json` entry.

1. Read the job's `FAILURES` section (operation, status, `Test Case ID`) and the `seed=` line
   the job prints.
2. Match the failure to its fix:

    | Failure | Meaning or fix |
    |---|---|
    | A 5xx | an endpoint bug |
    | An undocumented 4xx | declare the response |
    | A schema mismatch | fix the serializer or annotation |

3. Replay on an MR with a `Fuzz-Seed: <n>` trailer on an empty head commit (or the pipeline
   variable `FUZZ_SEED=<n>` off MRs), or with `st replay <id>`.

Known still-open defects it can hit: #1166.

**Go deeper:** Full triage steps are in
[`docs/development/schema-validation-ci.md`](../development/schema-validation-ci.md#a-red-backend-schema-fuzz-job-is-never-a-flake).

## Docker Hub `429 Too Many Requests` on image pulls

**Signature:** a job fails resolving a Docker Hub image, e.g.

```
ERROR: failed to solve: python:3.12-slim: failed to resolve source metadata for
docker.io/library/python:3.12-slim: unexpected status from HEAD request to
https://registry-1.docker.io/v2/library/python/manifests/3.12-slim: 429 Too Many Requests
```

Observed on `helm-install` and `helm-netpol` (job 16766757152/153, 2026-09-27). The same
signature can surface on any job that pulls a Docker Hub image: a runner `image:`/`services:`
entry, a kaniko `FROM`, or a live pull inside a `helm-install`/`helm-netpol` kind cluster.

**Root cause:** self-hosted runners pull Docker Hub images **anonymously** from a shared IP,
which hits Docker Hub's anonymous-pull rate limit. The helm drills are the worst offender:
each one boots a fresh `docker:dind` daemon with no credentials and no image cache, then pulls
the full base-image + `kindest/node` + in-cluster (postgres/valkey) set again from the runner's
IP.

**Fix (#1198):** Docker Hub pulls now go through `${DOCKERHUB_MIRROR}`, which defaults to the
GitLab Dependency Proxy prefix (`${CI_DEPENDENCY_PROXY_GROUP_IMAGE_PREFIX}`).

- Every `image:`/`services:` entry in `.gitlab-ci.yml` that points at Docker Hub resolves through
  `${DOCKERHUB_MIRROR}/<image>`. The runner authenticates to the proxy automatically, provided
  the runner host has no stale `gitlab.com` Docker credentials of its own (see the Access denied
  section below).
- The Dockerfiles take a `BASE_REGISTRY` build arg (default `docker.io/library`, unchanged for
  local/contributor builds) that CI's kaniko jobs point at the same mirror.
- The `.helm-drill-base` before_script logs the dind daemon itself in to
  `$CI_DEPENDENCY_PROXY_SERVER` (skipped when that's empty, see below).
- `scripts/helm-install-drill.sh` / `scripts/helm-netpol-drill.sh` pull `kindest/node` and the
  in-cluster postgres/valkey/busybox images through the mirror before side-loading them with
  `kind load docker-image`, so nothing inside the kind cluster does a live Docker Hub pull either.

**Requires:** the Dependency Proxy enabled for the `visiban` group (Settings → Packages and
Registries → Dependency Proxy). It is a one-time, human-applied group setting, not something a
pipeline can turn on. If this signature reappears, check that setting first before assuming the
proxy rewrite regressed.

**Yes, but:** Third-party registries (`quay.io`, `ghcr.io`, `gcr.io`, `mcr.microsoft.com`) are
**not** routed through the proxy, because GitLab's Dependency Proxy only mirrors Docker Hub. A
429 from one of those is a different problem. See
[CI Runners](ci-runners.md#dependency-proxy) for the runner-side requirement.

**On a fork or self-hosted instance:** the Dependency Proxy is a group-level-only GitLab
feature that doesn't exist for personal namespaces. A personal-namespace fork pipeline therefore
gets `CI_DEPENDENCY_PROXY_GROUP_IMAGE_PREFIX` (and so `DOCKERHUB_MIRROR`) empty.

- `image:`/`services:`/`name:` YAML keyword usages of `DOCKERHUB_MIRROR` cannot fall back on
  their own (no shell, no `:-` operator). Set a project CI/CD variable
  `DOCKERHUB_MIRROR=docker.io` (or your own mirror) to fix those.
- `BASE_REGISTRY`/script usages fall back to `docker.io/library` automatically, with no
  configuration needed.
- See [CI Runners](ci-runners.md#dependency-proxy) point 4 for the full explanation.

**arm64 release jobs (#1204):** `.arm64-docker-push-base`, `backend-docker-push-arm64` and
`frontend-docker-push-arm64` (#1084) now use the mirror too.

- They were deliberately left out of the initial #1198 rollout, because the separate !964 was
  rewriting them. !964 has since merged.
- Both jobs' `docker build` calls pass the same
  `--build-arg BASE_REGISTRY="${DOCKERHUB_MIRROR:-docker.io/library}"` the amd64 kaniko legs use.
- They run on a real Docker daemon (shell executor) rather than kaniko, so they need their own
  `docker login "$CI_DEPENDENCY_PROXY_SERVER"` in `before_script` (guarded on that variable being
  non-empty) and a matching `docker logout` in `after_script`.
- See [CI Runners](ci-runners.md#dependency-proxy) for the full detail.

## Image pull `HTTP Basic: Access denied` from the Dependency Proxy on one runner

**Signature:** jobs fail with `failure_reason: runner_system_failure` in `prepare_executor`,
before any script runs, and the log shows the runner using host credentials rather than the
job's:

```
Authenticating with credentials from /root/.docker/config.json
Pulling docker image gitlab.com:443/visiban/dependency_proxy/containers/node:22-alpine ...
WARNING: Failed to pull image ... HTTP Basic: Access denied
ERROR: Job failed: failed to pull image ...
```

**Observed:**

- 2026-11-19 on `gitlab-runner-nuc-2-visiban` (runner id 56787877): about 35 jobs failed and
  reddened !1950, !1951 and !1952 (#2406). The same jobs passed on retry on another runner.
- Recurred 2026-11-20 on the same runner, reddening `frontend-lint` on !1961 and
  `frontend-license-check` on !1958. The host's `/root/.docker/config.json` held exactly one
  `auths` key, `gitlab.com:443`. The runner was paused, that key removed, and the runner
  unpaused; a `node:22-alpine` job (`frontend-license-check`) then started on it and got past the
  image pull.

**Watch out:** The recurrence means something on the host re-creates the stale entry (a manual
`docker login gitlab.com:443`, for example). If it returns, find what writes it rather than
deleting it again.

**Confirm it is one runner:** the identical job passes when it lands on a different runner, and
the failures cluster on one `runner.description`:

```bash
glab api "projects/:id/jobs?scope[]=failed&per_page=60" \
  | jq -r '.[] | select(.failure_reason=="runner_system_failure") | .runner.description' \
  | sort | uniq -c
```

**Root cause:** the runner host's `/root/.docker/config.json` holds a stale `gitlab.com:443`
(or `gitlab.com`) auth entry. GitLab Runner prefers credentials found there over the job-scoped
`CI_DEPENDENCY_PROXY_*` credentials, so every Dependency Proxy pull uses the dead credential.

`.gitlab-ci.yml` cannot fix this, and a runner that shares a tag with healthy
runners cannot be routed around.

**Fix:**

1. Pause the runner so jobs stop landing on it:
   `glab api --method PUT runners/<id> -f paused=true`.
2. On the host, inspect which registries have entries by listing the `auths` keys only
   (`jq '.auths | keys' /root/.docker/config.json`). Never print the values; they are
   credentials. Remove the stale `gitlab.com:443`/`gitlab.com` entry, or delete the file if
   nothing else uses it.
3. Unpause (`-f paused=false`) and confirm a `node:22-alpine` job such as `frontend-test`
   passes on that runner.

Retrying without the host fix only works when the job happens to land on a different runner; it
re-fails every time the broken runner picks it up. See
[CI Runners](ci-runners.md#dependency-proxy) point 2 for the runner-side precondition.

## `helm-publish`: `cosign sign` fails with `UNAUTHORIZED: authentication required`

**Signature:** `helm-publish` fails at the `cosign sign` step, after `helm push` has already
succeeded. The chart is visible in the registry, but the job still fails:

```
Pushed: ghcr.io/visiban/charts/visiban:0.6.0
Digest: sha256:...
Error: signing [ghcr.io/visiban/charts/visiban@sha256:...]: accessing image: GET
https://ghcr.io/token?...: UNAUTHORIZED: authentication required
```

**Root cause:** the job runs `helm registry login ghcr.io` before `helm push`, but never logs
cosign in separately. The two tools don't share a credential store:

- `helm registry login` only populates Helm's own registry config.
- cosign resolves registry auth through go-containerregistry's default keychain (the Docker/OCI
  credential store), which `helm registry login` never touches.

So `cosign sign` fails closed even though `helm push`, authenticated by a completely separate
path, succeeds moments earlier. This was invisible until `v1.2.0-alpha.2`'s tag pipeline, the
first one where the `appVersion` check (#1268) let execution reach this far.

**Fix:** add `printf '%s' "$GHCR_TOKEN" | cosign login ghcr.io -u "$GHCR_USER" --password-stdin`
alongside the existing `helm registry login` line, before `helm package`/`helm push`/`cosign
sign` (#1284, `.gitlab-ci.yml`'s `helm-publish` job).

**Watch out:** Every chart published before this fix (including `v1.2.0-alpha.2`'s
`ghcr.io/visiban/charts/visiban:0.6.0`) is unsigned; the fix does not retroactively sign an
already-pushed chart. If this signature reappears, check that the `cosign login` step wasn't
dropped in a later edit to the job.

## `backend-image-attest` / `frontend-image-attest` fails on a release tag

**Signature:** one of the `*-image-attest` jobs (#1153) fails after `*-manifest` succeeded.

**What it means:**

- The multi-arch images are already live under their real tags on both registries.
- Some or all of their signatures and SBOM attestations are missing.
- `helm-publish` needs both attest jobs, so **the chart is not published** for this release until
  they pass.
- `github-release` needs only the guard and the push and manifest jobs, not the attest jobs, so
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

**First run after merge:** the self-test stubs syft, cosign and crane, so their real contracts
are first exercised on the first release tag cut after #1153 merges. A failure there most likely
means one of these four assumptions was wrong:

1. syft's `--source-name`/`--source-version` set `metadata.component.name`/`.version` in
   the CycloneDX output. These were confirmed with syft 1.51.1 against `v1.2.0-alpha.4`, but
   only from a workstation.
2. Package purls carry an `arch=` qualifier (`?arch=amd64`/`aarch64`/...), which the
   foreign-arch check depends on.
3. `cosign attest --type cyclonedx` embeds the SBOM as a JSON **object** in the in-toto
   statement's `predicate`, not as a string.
4. `cosign verify-attestation` prints one DSSE envelope per line on stdout, each with a
   base64 `payload`.

**Recovery:**

1. Fix forward on a branch.
2. Re-run the failed `*-image-attest` job on the tag pipeline. Its skips make a re-run safe.
3. If the tag pipeline can no longer be re-run, use the backfill job (below).

The images are already live under their real tags, so nothing is rolled back. `helm-publish`
stays blocked until both attest jobs are green, so the chart ships late rather than pointing at
unverifiable images.

**Retrying is safe.** On a tag pipeline the script:

- skips any digest that already carries a verifying signature or SBOM from a **release tag**
  identity, and logs which identity matched. A retry therefore finishes only what is missing and
  stacks no duplicates.
- does not count a signature left by the backfill job (`@refs/heads/main`), so the tag job signs
  over it and the release still verifies with the tag-only regexp. The backfill job accepts either
  identity.

**Watch out:** The script's `--force` flag re-attests digests that already verify, for example
after a bad SBOM was attached. No CI job passes it, so using it takes a deliberate one-off change
on a branch. It is never a routine retry.

**If the tag pipeline can't be retried** (for example it was canceled or its jobs expired):

1. Compare the tag's current digests
   (`scripts/attest-image-sbom.sh --image <img> --tag <tag>
   --dry-run`) with the release pipeline's `*-manifest` log. Backfill is trust-on-first-use, so
   do this before running it.
2. Run the manual `image-attest-backfill` job on `main` with `BACKFILL_TAG=<tag>`.
3. Publish the chart by retrying `helm-publish`.

The backfill identity ends in `@refs/heads/main`, so that release must then be
verified with the backfill regexp in `docs/administration/image-verification.md`.

## `release-main-pipeline-guard` refuses to publish a release tag

**Signature:** on a `v*` tag pipeline, `release-main-pipeline-guard` (#1154) fails with
`REFUSED: ...`, and every publish job (`*-docker-push`, `*-docker-push-arm64`,
`*-manifest`, `*-image-attest`, `helm-publish`, `github-release`, `pages`) is
`skipped`.

**What already happened:** the guard gates only the tag pipeline's own jobs. For a tag cut by
`scripts/release.sh`, these happened before or beside the tag pipeline, and a refusal does
**not** undo them:

- The git tag exists on GitLab, and the push mirrors have already copied it to GitHub and to
  the enterprise repository.
- `release.sh` created the **GitLab Release** for the tag, with its notes, right after pushing
  the tag.
- For a stable (non-pre-release) tag, `release.sh` closed the milestone's remaining open
  issues.
- `release.sh` printed `Release <tag> is live`. That message only means it finished. It does
  not wait for the tag pipeline.

!!! warning "A refused release publishes no versioned docs"
    **The versioned docs are not live.**

- For a GA minor, the release commit carries the new docs version's snapshot
  (`docs-site/src/content/docs/vX.Y/`, #2019). The release merge's own `main` pipeline builds the
  site without it: `docs-build` leaves out a version whose tag is not on origin yet
  (`resolve-docs-version.sh --require-tag`, #1997), so `/` keeps serving the previous release.
- Only the tag pipeline's `pages`, which waits for the guard, publishes the site with the new
  version, so a refusal leaves it unpublished.
- The refused tag stays on origin, but `--require-tag` also requires the tag pipeline's
  `release-main-pipeline-guard` job to be `success`, so a later docs push to `main` still leaves
  that version out (#2398).
- A patch or a pre-release adds no docs version, so nothing is left out of its build. Its release
  merge does set `APP_VERSION` in `.env.example`, and a patch re-pins the install pages of its
  `/vX.Y/` snapshot.

    So `docs-build` asks the same question of the version `.env.example` names, and until that tag
    exists and its guard is `success` it writes a `skip` decision: `pages` on `main` exits 3 and
    publishes nothing. While a refused release stays unresolved, every docs push to `main` is held
    back the same way.
- It fails closed: a failed or unreadable status lookup fails the `main` `docs-build` job rather
  than building.
- A docs edit pushed to `main` while the guard is still pending builds without the new version
  and is not published; once the tag pipeline's `pages` has run, the next `main` docs push
  includes it and publishes. To republish
  sooner, re-run `docs-build` and `pages` on `main`.

What the refusal **did** stop, one tag-pipeline job each:

| Job | What it would have published |
|---|---|
| `backend-docker-push`, `frontend-docker-push` | `<tag>-amd64` images on the GitLab registry and GHCR (intermediate tags) |
| `backend-docker-push-arm64`, `frontend-docker-push-arm64` | `<tag>-arm64` images on both registries (intermediate tags) |
| `backend-manifest`, `frontend-manifest` | the real `:<tag>` multi-arch images on both registries, plus `:MAJOR.MINOR` and `:latest` for a stable tag no newer release supersedes |
| `backend-image-attest`, `frontend-image-attest` | the cosign signatures and SBOM attestations |
| `helm-publish` | the signed Helm chart |
| `github-release` | the **GitHub** Release |
| `pages` | docs.visiban.com with the release's docs |

**Yes, but:**

- **`pages`:**
    - For a GA minor, it publishes the new version at `/` and `/vX.Y/`.
    - For a patch, its re-pinned install pages on `/vX.Y/` (and on `/` when that is the newest line).
    - For a pre-release, its pins on `/next/`.

So the GitLab Release page names a version whose images cannot be pulled yet.
Treat the refusal as an open incident, not a quiet failure.

**What to do:** fix the cause from the table below, then retry the guard job in the same tag
pipeline. GitLab re-runs the publish jobs it skipped, under the same tag, and nothing needs
re-tagging. If the release has to be abandoned instead (for a patch release from a `release/X.Y`
branch, follow [Recovering a refused patch release](#recovering-a-refused-patch-release)):

1. Delete the GitLab Release and the tag. The mirrors carry the deletion.
2. Reopen the milestone if it was closed.
3. Nothing to roll back on the docs site: the new version is published only by the tag
   pipeline's `pages` after the guard, and `main` leaves it out until then (#1997, #2398). The
   snapshot itself is in the release commit; revert it with the rest of the release.
4. Cut a new version once `main` is green.

### Recovering a refused patch release

Use this only when retrying the failed job and then the guard cannot clear the refusal.
A patch line cannot skip a number or fix forward. For `vX.Y.(Z+1)` the guard requires a protected
`vX.Y.Z` tag with a green guard, which a refused `vX.Y.Z` does not have. A fix committed on top of
the refused head fails too: that head is already in `release/X.Y`, so the new merge request's diff
starts there and not at `vX.Y.(Z-1)`. Release the same version number again instead.

**Reuse a version only if nothing was published under it.** Check that no publish job in the
refused tag's pipeline succeeded, and that there is no GitLab Release, image or chart for it. A
published artifact must never be replaced by different content under the same version.

1. Delete the tag `vX.Y.Z`. It is protected, so `git push` cannot remove it: a Maintainer deletes it
   in **Code > Tags**. Check that the mirrors dropped it too, and delete local copies
   (`git tag -d vX.Y.Z`).
2. Create one new branch from the previous release tag, `vX.Y.(Z-1)`. Put the whole release and
   the fix on it as new commits (`git cherry-pick` is fine). Do not merge or branch from the
   refused head or from `release/X.Y`.
3. Continue from stage 2 of "Cutting a patch from a release branch" in
   `.claude/skills/release/SKILL.md`. With the tag gone, `scripts/release.sh --line X.Y` picks the same
   version number again. While `release/X.Y` still holds the refused patch, it stops and lists those
   commits; set `RELEASE_ALLOW_EXTRA_LINE_COMMITS=1` to go on. The old `chore/release-X.Y.Z` branch
   on origin has to be deleted first, or the push is rejected.
4. If that merge request has conflicts, do not merge the target into the branch: that moves the
   diff start. `release/X.Y` has to go back to the commit before the refused merge (the merge
   commit's first parent). This **changes branch protection**: a Maintainer temporarily allows
   force push on `release/X.Y`, resets it, and turns force push off again before anything else.
   The reset recomputes the merge request's diff, so then run a new pipeline in the merge
   request and wait for it to finish green before merging. Check that the mirrors took the
   rewritten branch.

**What the guard checks:**

- It finds the newest `main` pipeline at the tagged commit (source `push` or `web`; nightly
  `schedule` pipelines at the same commit are ignored, they run a different job set).
- It reads that pipeline's jobs, not its top-level status.
- Every job must be `success` unless `scripts/wait-for-main-pipeline.py` lists it in
  `EXEMPT_JOBS` (cache warmers, the `main` image pushes, and the manual on-demand
  tools).
- A failed `allow_failure: true` job counts as a failure here: a release does not ship over a red
  `backend-lint`, `oidc-smoke` or SAST analyzer. The one tolerated failure is `dep-scan-osv`
  exiting 2 (its MEDIUM/LOW warn tier).
- The jobs in `ALWAYS_REQUIRED` run on every `main` pipeline, so a missing one refuses too.
- A change-conditional job (most lint and drill jobs, #1266) may be absent when the merge did not
  touch its paths.

**A patch release from a `release/X.Y` branch** has no `main` pipeline. When the guard's
10-minute wait for one ends empty and the tag is `vX.Y.Z` with Z of 1 or more, it judges the
merge-request pipeline at the tagged commit by the same per-job rules instead. A `main`
pipeline that exists is always the only judge, even a red one.
`MAIN_PIPELINE_GUARD_NOT_FOUND_SECONDS` can lengthen that wait but not shorten it. The guard
refuses unless all of these hold:

- The tag is on the merge request's **head commit**, not its merge commit. Merge-request
  pipelines test the head; the merge commit on `release/X.Y` has no pipeline.
- The merge request comes from a branch of this project, targets exactly `release/X.Y`, and is
  merged.
- `release/X.Y` is a protected branch that only Maintainers can push and merge to, and the tag
  is protected.
- The merge request's diff starts at the previous release tag, `vX.Y.(Z-1)`, whose own tag
  pipeline has a green guard. So one merge request carries the whole patch release, version bumps
  included: path rules and the commit scan see only that diff.
- That pipeline started after the merge request's diff was last computed. If you change the
  target branch, run a new pipeline before you merge.
- The newest merge-request pipeline at that commit is finished, green, and has every job in
  `MR_REQUIRED`: the `ALWAYS_REQUIRED` jobs, with `gitleaks-commits` in place of the main-only
  `gitleaks-history`. The test jobs among them run in every merge request into a `release/X.Y`
  branch, whatever its diff touches.

**Cutting a patch release that way** is what `scripts/release.sh --line X.Y` does, one stage at a
time. It checks these conditions before it pushes and again before it tags. The stages are in
`.claude/skills/release/SKILL.md`, "Cutting a patch from a release branch". Branch
from the previous release tag, not from the tip of `release/X.Y`: the tip is a merge commit, and
the guard does not accept it as a base.

#### What a patch was judged against

`scripts/patch-records.json` holds, for each release line, the last patch and the full SHA of the `main` commit
that `/patch` judged for it:

```json
{"X.Y": {"patch": "X.Y.Z", "main": "<full SHA>"}}
```

`release.sh --line X.Y --docs` writes it. `patch-line.py candidates X.Y` and `--status` read it from `main` on the
remote and leave out what has nothing new since that commit, and print how much that is. The rules:

- Reachability from the recorded commit decides what is new, not a commit's date.
- Open security issues, and anything whose date is in doubt, are always listed.
- What the line's own release notes name counts as on the line, with or without a record. A later commit on
  `main`, a trailer for a part of a fix, or a security fix that the notes have only as an ordinary one brings it back.
- A dependency fix counts as on the line when the lock files at its last stable tag have the same versions, newer ones of the same minor version, or the ones `main` has now.
- The line that starts with `Check these against the code on the line` names what counts as on it but may not be there in
  full: the security text on `main` differs from the notes, or the issue was closed after the release.
- The file is public. It holds no issue numbers, titles or reasons.

A line without a record gets the full list. To add one by hand, open a normal merge request with the entry. It
says that everything on `main` up to that commit was judged for that patch, so a maintainer decides that. The commit
must be on `main` and not newer than the patch's tag. A record that breaks a rule stops `candidates` and `--status`
until it is corrected on `main`.

#### A release tag has no pipeline

**Signature:** `release.sh --line X.Y --status` fails with `GitLab lists no tag pipeline for vX.Y.Z`.

For the first 15 minutes it answers `stage: tag-pipeline` instead, because GitLab makes the pipeline a moment
after the tag. It takes the time from the GitLab Release, or from an annotated tag. A lightweight tag without a
Release has no time that can be read, so it fails at once. Nothing is published without that pipeline. Look under
**Build > Pipelines**, and check these causes:

- **The `.gitlab-ci.yml` of the tagged commit is not valid.** **Build > Pipeline editor** shows the error.
- **The commit message has `[skip ci]`**, or the tag was pushed with `-o ci.skip`.
- **More than three tags were pushed at once.** GitLab makes no tag pipelines then.
- **GitLab has an incident.** Its status page says so.

Once the cause is gone, **Build > Pipelines > New pipeline** with the tag as its ref starts one.

#### Red `main` during a patch

`main-red-guard` runs in that merge request too, so a red `main` fails it. Fix `main` and retry the job, or
add the `main-fix` label.

**Read the refusal line; each has one cause:**

| Refusal | Cause | Fix |
|---|---|---|
| `main pipeline N at <sha> is not green:` then a list of jobs | Those jobs failed, were canceled or skipped, or are still `manual` | Retry the failed job in that `main` pipeline |
| `main pipeline N at <sha> is not green:` and the jobs read `canceled` | A newer merge to `main` landed while that pipeline ran and auto-canceled its interruptible jobs | Select **Retry** on that `main` pipeline |
| `<job>: not in the main pipeline, but it runs on every main pipeline` | An `ALWAYS_REQUIRED` job was renamed or removed, or its `rules:` were narrowed | Fix the list on a branch and **cut a new tag** (patch line: [reuse the version](#recovering-a-refused-patch-release)) |
| `no main pipeline for <sha> after Ns` | The tag points at a commit that never had a `main` pipeline | Tag the merge commit on `main` |
| `<tag> has no main pipeline and no merge-request pipeline that can stand in for it:` then the reason | One of the patch-release conditions above does not hold | Fix what the line names, then retry the guard job or tag again |
| `merge-request pipeline N at <sha> is not green:` then a list of jobs | A job in that pipeline failed, is missing or has not finished | Retry the job in that merge-request pipeline, then retry the guard job |
| `could not read the merge request that <tag> was cut from` | An API error, or a 404: `release/X.Y` or the previous release tag does not exist | Restore the branch or tag, or fix `GITLAB_API_TOKEN`, then retry the guard job |
| `still waiting after Ns` | `main`'s pipeline did not finish within `MAIN_PIPELINE_GUARD_TIMEOUT_SECONDS` (default 2700) | Let `main` finish, then retry the guard job. |
| `asked to check <sha>, but the commit checked out here is <other>` | `CI_COMMIT_SHA` (or `--sha`) was overridden to point at a different commit | Run the tag pipeline without overriding `CI_COMMIT_SHA` |
| `GITLAB_API_TOKEN is not set` | The variable is missing, or the tag is not protected | Create it, or protect the `v*` tag pattern |
| `could not read the main pipeline ... (a definitive API error)` | A 401/403/404 (any 4xx but 408/429) | Rotate the token, then retry the guard job |
| `could not read the main pipeline ... (N consecutive API failures)` | gitlab.com 5xx, 429 or a network error on `MAIN_PIPELINE_GUARD_MAX_API_ERRORS` (default 5) polls in a row | Retry the guard job. |

More on some of these refusals:

- **Jobs not green:** instead of retrying, you can fix forward and cut a new tag. Once the `main` job is green, retry `release-main-pipeline-guard` in the tag pipeline; GitLab re-runs the publish jobs it had skipped. A patch release can retry, but cannot fix forward under a new tag; see [Recovering a refused patch release](#recovering-a-refused-patch-release).
- **Jobs `canceled`:**
    - The auto-cancel is #2421; see [Superseded pipelines end `canceled`](#superseded-pipelines-end-canceled). The guard still judges the tagged commit, never a newer one.
    - **Retry** re-runs the canceled jobs at the tagged commit. Once it is green, retry `release-main-pipeline-guard` in the tag pipeline.
- **`ALWAYS_REQUIRED` job:**
    - The narrowing is one `--check-ci-file` could not detect. The list is in `scripts/wait-for-main-pipeline.py`; cut the new tag once the fix merges. The guard reads its lists from the tagged commit, so retrying it on the old tag can never pass. On a patch line the fix goes on the rebuilt branch and the [version is reused](#recovering-a-refused-patch-release).
    - The same applies to a refusal over a new `manual` job missing from `EXEMPT_JOBS`. On an MR, `--check-ci-file` catches both drifts: a renamed `ALWAYS_REQUIRED` job, or one whose main rule gained `changes:` or `when: manual`, and a job that can be `manual` on main without being exempt.
- **No merge-request pipeline that can stand in:** if the tag is on the merge commit, move it to the merge request's head commit (nothing was published). If the diff does not start at the previous release, open one merge request that carries the whole release.
- **Merge-request pipeline not green:** this path does not wait for running jobs, so let the pipeline finish first.
- **No `main` pipeline:** this is usually a tag on a feature branch or an unmerged commit. `scripts/release.sh` tags the merge commit for you.
- **`CI_COMMIT_SHA` mismatch:** a pipeline variable is one way it gets overridden. The guard only vouches for the commit the job checked out. A missing `.git` (`GIT_STRATEGY: none`) refuses the same way.
- **`GITLAB_API_TOKEN` not set:** the variable is needed in this project (the enterprise mirror needs its own). An unprotected tag means the protected variable was not injected. See [Tokens and Rotation](tokens-and-rotation.md#gitlab_api_token-and-the-release-guard), then retry the guard job.
- **Definitive API error:** `GITLAB_API_TOKEN` expired, was revoked, or lacks `read_api`/Reporter. It refuses at once, since retrying cannot change it. See [Tokens and Rotation](tokens-and-rotation.md#gitlab_api_token-and-the-release-guard).

!!! warning "No bypass variable"
    **There is no bypass variable, on purpose.** Fix a flaky job by retrying it in the
    `main` pipeline, which leaves a record of what ran.

A variable that skips the check would leave no such record. If an exemption is truly warranted (a
new job that is not a check on the code), add it to `EXEMPT_JOBS` with its reason on a branch, so
the change is reviewed.

`scripts/release.sh` still checks the merge commit's pipeline before it tags. That
check runs on the maintainer's machine and reads the aggregate status. The guard runs in CI, so
it also covers tags pushed by hand.

## `release.sh` stops with "did not reach success within Ns"

**Signature:** `scripts/release.sh` prints `Error: main's pipeline at <sha> did not reach success
within 2700s` after the release MR merged. No tag exists, and no GitLab Release.

**Cause:** the script waits for `main`'s own pipeline at the merge commit before it tags, and
that pipeline took longer than the wait. The default is 45 minutes, the same as the tag
pipeline's guard; it was 15 until #2992, which a ~30-minute `main` pipeline outran on
`v1.3.0-alpha.2`.

**Fix:** wait for that `main` pipeline to finish green. A `pages` job that failed with exit 3
is expected on a release merge commit and does not count.

Then run the steps the error printed: `git tag` on the merge SHA, `git push origin <tag>`,
`glab release create` with the notes file it kept, and for a stable tag
`scripts/close-milestone-issues.sh`.

Set `RELEASE_PIPELINE_TIMEOUT` (seconds) on the next cut if `main` pipelines run longer still.

The same wait applies before the merge: `Error: MR !<n> pipeline did not reach success within
2700s` means the release MR's own pipeline outran it. Nothing is merged or tagged then. Merge
the MR once its pipeline is green, and finish as above once `main`'s pipeline at the merge
commit is green:

```bash
git pull origin main
SHA=$(glab api "projects/:id/merge_requests/<n>" | python3 -c 'import json,sys; print(json.load(sys.stdin)["merge_commit_sha"])')
git tag v<version> "$SHA" && git push origin v<version>
scripts/extract-release-notes.sh <version> > /tmp/notes.md
glab release create v<version> --name v<version> --notes-file /tmp/notes.md
```

For a stable tag, also run `scripts/close-milestone-issues.sh "<major.minor>"`.

## Superseded pipelines end `canceled`

**Signature:** an MR or `main` pipeline shows `canceled`, with most lint/test/security jobs
`canceled` and nobody having pressed Cancel. A newer pipeline on the same ref exists.

**Cause:** this is intended (#2419, #2421). `default: interruptible: true` plus
`workflow: auto_cancel: on_new_commit: interruptible` in `.gitlab-ci.yml` means a newer
commit on the same ref cancels the older pipeline's read-only jobs.

- On an MR, the newer commit is a new push to the branch.
- On `main`, it is the next merge. Main is linear, so the newest `main` pipeline tests a superset
  of the canceled one.

During a merge burst a failure is reported against the newest commit, not the merge
that introduced it.

**What is never canceled:** jobs with an external side effect are `interruptible: false` and are
never canceled once they start. `scripts/tests/ci-interruptible.test.sh` enforces the list:

- image, manifest and attestation pushes, `helm-publish`, `github-release`, `pages`,
  `cleanup-merged-branches`, `seed-demo-data`, `kaizen-yield-watch`, `sonar:scan`
- `release-main-pipeline-guard` (seconds on `main`; `pages` needs it)
- the kind/Compose drills
- the scheduled-only long jobs (`backend-mutation`, `backend-mutation-report`,
  `nightly-load-test`, `backend-schema-fuzz-deep`)

**Watch out:** A non-interruptible job whose `needs:` were canceled is skipped. For the `main`
image pushes, that means a superseded commit gets no `:<short-sha>` image, and the newer pipeline
moves `:main` forward.

Tag pipelines are unique refs and are never superseded. A newer commit never cancels a scheduled
pipeline (`workflow:rules` sets `on_new_commit: none` on it).

**What to do:**

- **On an MR:** nothing.
- **On `main`:** read the **newest** `main` push pipeline's required jobs, not "every `main`
  pipeline is green". `/mass_merge`'s post-merge gate does that.
- **For a release:** the guard judges the tagged commit's own pipeline, so retry the canceled
  jobs there (see the `release-main-pipeline-guard` table above).

## Tool download `504 Gateway Time-out` (kind, kubectl, helm, yq, kubeconform, gitleaks, cosign, ...)

**Signature:** a job that installs a third-party binary (`helm-template`, `helm-install`,
`helm-netpol`, `dep-scan-osv`, `gitleaks-*`, the manifest/attest/publish jobs) fails with a
confusing downstream error such as `/usr/local/bin/yq: line 1: syntax error near unexpected
token '<'` or `kind: not found`. Upstream hosts (GitHub releases, `kind.sigs.k8s.io`,
`dl.k8s.io`, `get.helm.sh`) occasionally return a transient 504, and a plain retry goes green.

**Root cause:** two gaps (#2160).

- The downloads used `curl -sSL` without `-f` (so the HTML error page was saved as the binary),
  or sat in a `cmd && chmod` list or a `curl | tar` pipe that hid curl's exit status.
- The `wget` jobs and the jobs that already used `-f` had no retry, so one transient 5xx failed a
  required job.

**Fix (in place):** every tool download now runs `curl -fsSL --retry 3 --retry-all-errors
--retry-delay 5`, one step per script line, so a persistent failure stops the job at the
download line with curl's own error (`curl: (22) ... error: 504`).

- If you see that error after the retries, the upstream is genuinely down or the pinned version
  URL is wrong. Re-run later or fix the version pin.
- New tool downloads in `.gitlab-ci.yml` must follow the same pattern.

## `main-red-guard` fails an MR: "main is red"

**Signature:** the `main-red-guard` job (#2460) fails with `ERROR: main is red: <job> failed in
main pipeline ...` and names the open **`main is red`** issue (label `ci`).

In the 2026-11-21 audit, `script-tests` stayed red on 7 consecutive `main`
pipelines while seven merges landed on top, because every MR pipeline was green.

GitLab Free has no merge trains or merged-results pipelines, so the brake is
built from jobs.

- **Tripwire.** `main-red-tripwire` runs in GitLab's built-in `.post` stage (after every other
  stage) of every `main` *push* pipeline (never `schedule`, `web`, `api` or `trigger`).
    - A pipeline with any other job still `running`/`pending`/`created` is not judgeable: it never
      closes the issue then, it only logs.
    - Tripwires are serialized (`resource_group: main-red-tripwire`), and one skips every write
      when a *newer* `main` push pipeline has already finished, so a slow older pipeline can
      neither close the issue over a newer red one nor open a second issue.
    - If a non-`allow_failure` job failed, it opens the single `main is red` issue, or comments on
      it if one is open, naming the failing jobs, commit and pipeline. A later pipeline with no
      such failure comments and closes it.
- **Guard.** `main-red-guard` runs in MR pipelines, reads the latest *finished*
  (`success`/`failed`) `main` push pipeline anonymously, and fails if it failed.

**Watch out:** Writing needs an `api`-scope token. The tripwire uses `KAIZEN_API_TOKEN`, falling
back to `GITLAB_API_TOKEN`, which is `read_api` only, so the write is refused and the job prints a
`WARNING` and passes.

Until the token exists the tripwire is inert (it cannot open or close the issue); creating it is
tracked in #2470. See [Tokens and Rotation](tokens-and-rotation.md).

**Fix:**

1. Fix `main` first.
2. Put the **`main-fix`** label on the fix MR.
3. Retry `main-red-guard`. The guard reads labels live, so no new pipeline is needed.

Do not label an unrelated MR `main-fix` to get around the brake.

**After main is green again:** retry `main-red-guard` (or re-run the pipeline) on every other
open MR where it failed while main was red, once the tripwire has closed the issue. The guard
only runs when an MR pipeline runs, so those pipelines stay failed; nothing re-runs it
automatically.

The guard **fails open**. A network error, a 5xx, or no finished `main` pipeline
makes it print `WARNING: ... FAILING OPEN` and pass, the same convention as
`scripts/check-suppression-issues.sh`. A green latest `main` pipeline is authoritative even if a
change-conditional job that failed earlier did not re-run in it.

## `backend-test-pg-matrix` leg red for a failure the MR did not cause (#2481)

**Signature:** a `backend-test-pg-matrix` leg (PG 15, 16 or 18) fails on an MR whose diff cannot explain
it. Each pipeline runs one rotating group, `(CI_PIPELINE_IID mod 8) + 1`, and the job log names it.

**Why a retry will not help:** a retry reruns the same pipeline IID, so it gets the same group and
the same result. Only a new pipeline rotates to another group.

**Triage:**

1. Open the latest `backend-test-pg-matrix-nightly` run (schedules only) of that major and search
   all its groups for the failing test's name (not just the same group: per-push groups split the
   `not slow` selection, nightly groups split the full suite, so group N holds different tests). It
   runs all 8 groups on every major, so a red there confirms a pre-existing
   failure; a green there points back at the MR.
2. File a failure specific to one major (or one group) as its own issue, with the group, the major
   and the failing test names. Do not fix it inside an unrelated MR.
3. A leg that is red on a `main` push pipeline makes `main` red: `main-red-tripwire` opens the single
   `main is red` issue and `main-red-guard` fails every MR pipeline until `main` is green. See
   [`main-red-guard` fails an MR](#main-red-guard-fails-an-mr-main-is-red) for the guard.

**Unblocking:** the only escape hatch that exists is the **`main-fix`** label, which lets the fix MR
past `main-red-guard`; it does not skip the red leg itself. Fix the failing test, or its cause, on a
branch that carries the label. There is no documented revert procedure; do not label an unrelated
MR `main-fix`.

## Hermetic CI-script tests: protected variables are poisoned (#2461)

Protected variables (`GITLAB_API_TOKEN`, ...) exist on `main` pipelines but
not in MR pipelines from unprotected branches, so a test that quietly reads one passed on the MR
and failed only after merge (#2412, `resolve-docs-version.test.sh`).

**How it works:** every `scripts/tests/*.test.sh` invocation in `.gitlab-ci.yml` now runs as
`sh scripts/ci-hermetic-run.sh bash scripts/tests/<name>`, on **both** pipelines.

- The jobs: `script-tests`, `script-tests-glibc`, `cost-ledger-selftest` (member of
  `lint-selftests-alpine`), `security-deferred-verdict-selftest` (member of
  `lint-selftests-alpine`), `api-compat-check`, `rbac-coverage`, `suppressions-check` and
  `registry-keep-regex-test` (member of `lint-selftests-alpine`).
- The wrapper sources `scripts/ci-poison-env.sh` in a child shell.
- Only that command is poisoned: a job's real step after its tests (`suppressions-check` querying
  the live API) keeps its real variables.
- In the wrapped command every listed token is the sentinel
  `poisoned-by-ci-poison-env-2461` and `CI_API_V4_URL` is `http://127.0.0.1:9/api/v4` (a dead
  endpoint, so an accidental API call fails fast).
- A test that needs a variable must set it itself, as the `runrt()` helper in
  `resolve-docs-version.test.sh` does.

**Fix a poison-list failure** by adding the variable to the right list.
`scripts/ci-poison-env.sh` is the one place the list lives. `scripts/check-ci-poison-list.sh`
(run in `script-tests`) fails when `.gitlab-ci.yml` or a script under `scripts/` references a
`*_TOKEN` variable that is in neither `CI_POISON_VARS` nor `CI_POISON_EXEMPT` (which needs a
reason).

**Loopback canary.** A dead endpoint fails closed exactly like a missing token, so poison alone
cannot catch a test that quietly depends on a protected variable.

- The wrapper therefore starts `scripts/ci-api-canary.py` (stdlib listener on 127.0.0.1, answers
  every request `200 []` and logs it) and points `CI_API_V4_URL` at it.
- After the command runs, `ci-api-canary.py verify` fails the line and prints every requested path
  when the log is non-empty: "a test reached the API with inherited CI variables".
- Fix a flagged test by setting its own URL and token, or unsetting the inherited ones. A test
  that talks to a fake API (`runapi` in `resolve-docs-version.test.sh`) sets its own URL and never
  touches the canary.
- `scripts/tests/ci-api-canary.test.sh` replays #2412: with the `env -u` scrub reverted in
  `resolve-docs-version.test.sh`, the canary flags the call
  (`GET /api/v4/projects/1/pipelines?ref=v1.3.0...`).

## `runner_system_failure` is auto-retried; script failures never are (#2462)

`default: retry:` (max 2) covers infrastructure failure classes only:

- `runner_system_failure`, `runner_unsupported`, `stuck_or_timeout_failure`
- `scheduler_failure`, `api_failure`, `data_integrity_failure`, `stale_schedule`

`script_failure` and `unknown_failure` are **never** retried: red tests here have repeatedly been
real bugs.

A week in November 2026 had 42 `runner_system_failure` failures, all on
`gitlab-runner-nuc-2-visiban` (host root cause: #2406 / #2148), mostly `clients-contract`.

**Watch out:** `scripts/check-ci-retry.sh` (run in `script-tests`) fails if any `retry:` in
`.gitlab-ci.yml` includes `script_failure`, `unknown_failure`, or `always`. It also fails a retry
with no `when:` at all (`retry: 2`, `retry: {max: 2}`), because GitLab then retries every failure
class, script failures included. Use `retry: 0` to opt out.

**Which jobs opt out:** a job-level `retry:` replaces the default. Non-idempotent jobs set
`retry: 0` with a reason on the line, and any new job whose side effect is not safe to repeat
must do the same:

- `helm-publish`, `github-release`, `pages`, the image-attest jobs
- `cleanup-merged-branches`, `seed-demo-data`, `kaizen-yield-watch`
- `main-red-tripwire` (posts issue comments)
- `backend-schema-fuzz-deep` (files issues in `after_script`)

These keep the default retry:

- the kaniko build/push jobs and the manifest jobs, because re-pushing the same digest is
  idempotent
- `gitleaks-commits`, as it only reads the diff and writes nothing (it has no upload step)

A job that still shows a `runner_system_failure` after two retries points at the runner, not the
job; see #2406.

## `backend-test-slow` shard hits its 30 minute job timeout with every test passing

**Signature:** a `backend-test-slow` shard reaches the 30 minute timeout with every test passing.

**Root cause:** the test Postgres runs with `autovacuum=off` (see `.pg-ci-test-flags`), so the rows each `TestCase` class rolls back stay on disk as dead tuples and later tests scan them.
One test took 23 s alone and 106 s after one demo-site seed class, and 210 to 593 s in CI against 26 s recorded.

**Fix:** `backend/conftest.py` vacuums the bloated tables after each class that ran a `slow` test.
If the timeout returns, compare the slow tests' times in the job log with `backend/.test_durations` before raising the timeout or adding shards.
Do not turn autovacuum back on, and do not use `VACUUM ANALYZE`: an ANALYZE that sees a table as empty gives far worse plans.

## `backend-test` shard stalls: faulthandler dump, `[pg-activity-watch]`, `lock timeout` (#2534, #2536)

**Signature:** a `backend-test` shard (or a `backend-test-pg-matrix` leg) goes silent until the
job timeout.

**Why it matters:** these diagnostics exist so the next stall names its cause instead of timing
out blind.

- **faulthandler dump** (#2534): pytest runs with `-v` and `-o faulthandler_timeout=300`.
    - A single test over 300 seconds dumps every thread's stack to stderr and names the test. `backend-test-slow` uses 900 seconds (#3541): its tests run up to about 125 s, and a 300 s dump taken on a loaded runner segfaulted the shard (exit 139) under `coverage run`.
    - A `backend-test-slow` shard that exits 139 right after a `Timeout (0:05:00)!` line is that crash, not a test failure; a repeat means a test really ran past the limit.
    - A thread parked in psycopg `connection.wait` means the client is waiting on the server.
- **`[pg-activity-watch]` lines** (#2536): `scripts/pg-activity-watch.py` checks
  `pg_stat_activity` every 30 seconds.
    - It runs in the background of `backend-test` and `backend-test-pg-matrix` (and, through
      `scripts/pg-matrix-check.sh`, of `backend-test-pg-matrix-nightly`).
    - It prints one report per stuck query (deduped on pid + query_start) to stderr when a
      non-idle query runs over 90 seconds or a lock wait lasts over 60 seconds.
    - The report shows the stuck backend, `pg_blocking_pids`, each blocker's state and query, and
      the ungranted and blocking `pg_locks` rows.
    - A blocker in `idle in transaction` is a connection a test leaked.
    - It is diagnostic only and never fails the job.
- **`[pg-activity-watch] plan` lines** (#2536): for a stall that is active, with no wait event and
  no blocker, the watcher also prints an `EXPLAIN` (plan only, never `ANALYZE`) of the stuck
  statement.
    - **Origin:** the first real report (main pipeline 3105471449, `backend-test 4/8`,
      2026-11-23) ruled a lock **out**. The stuck backend was `state=active wait=None/None`,
      `blocked by pids: none`, and the same zero-row `card_parent_links` statement in
      `parents_for_viewer` started again three more times (`query_start` 21:02, 21:10, 21:16,
      21:22), so each run took minutes on CPU.
    - **Connection:** the `EXPLAIN` runs on the same database from a read-only connection with a
      5 s connect timeout and a 20 s statement timeout. The connection is to the test database
      and always closed, and the timeouts bound its life to about 25 s.
    - **Residual risk:** that is a reduced risk, not an eliminated one. A teardown inside that
      window can still meet the open session, and an open session makes the shard's
      `DROP DATABASE` fail with "being accessed by other users".
    - **Also printed:** how long planning took, the JIT thresholds to compare with the plan's
      top-line cost, and `reltuples`/`relpages`/current pages/live/dead tuples and last
      (auto)analyze for each table in the statement.
    - **Setting:** CI sets `track_activity_query_size=16384` on the `backend-test` and
      `backend-test-pg-matrix` services for this.
    - **How to read it:**

        | What you see | What it points at |
        |---|---|
        | `EXPLAIN failed after 20.0s: QueryCanceled` | the **planner** is the stall |
        | A fast EXPLAIN whose cost is over `jit_above_cost` | JIT |
        | A fast, cheap plan that still hangs | the executor or the stats rows |
        | `SyntaxError` | the statement text was cut short |

- **`lock timeout` failure** (#2536): a lock wait over 3 minutes fails the test with
  `canceling statement due to lock timeout` instead of hanging.
    - That failure is a real defect (a leaked or contended lock), not a flake. Read the
      `[pg-activity-watch]` report just above it for the blocker.
    - Five jobs set `PGOPTIONS=-c lock_timeout=180s`: `backend-test` and `backend-test-pg-matrix`
      (which have the watcher), `backend-test-migrations` and `backend-test-slow` (via the shared
      `*backend-test-variables` anchor) and `backend-test-pg-matrix-nightly` (via `extends`).
    - `backend-test-migrations` and `backend-test-slow` have the timeout but NOT the watcher, so a
      lock timeout there comes with no `[pg-activity-watch]` report.
    - There is deliberately no `statement_timeout` (it could fail legitimately slow statements)
      and no `idle_in_transaction_session_timeout` (it would kill the leaked holder and hide it).

## `nightly-load-test`: every scenario slower at once on one NUC (#2726)

**Signature:** a scheduled `nightly-load-test` breaches many budgets together, and the
analytics-free endpoints are slower too: `notifications_unread`, `board_list` and `card_search`
move with `board_full` and the aged analytics scenarios, instead of one scenario or one family
moving on its own. A retry on the same runner reproduces the same numbers.

**First seen:** 2026-11-28, pipeline 3125878005 (`main` at `d955d169e`), jobs 18447099746 and
retry 18447317507, both on `gitlab-runner-nuc-2-visiban` (runner 56787877, host
`gitlab-nuc-02`). On the retry every scenario was 1.08x to 1.90x slower; on attempt 1 all but
`board_movements_deep` (0.95x) were slower.

The baseline is the green 2026-11-27 run (job 18418835734, `main` at `90c57e992`,
`gitlab-runner-nuc-3-visiban`). Both hosts report the same CPU (AMD Ryzen 7 PRO 8845HS).

**Cause: most likely the host, found by elimination.** An A/B of the two commits on one
machine, on one fixture, found no difference. The A/B ran on a laptop, not on a NUC, with a
hand-written driver that hits the same URLs as the same users as the job but is not the job's
script (`scripts/nightly_load_test.py`). So it shows the code range did not slow those requests
there; it does not show the NUC is the cause.

**What would overturn this:** a NUC run of `90c57e992` that does not show the fast numbers, or a
run of `d955d169e` on another NUC (`Runner-03-NUC`, which logs as
`gitlab-runner-nuc-3-visiban` on `gitlab-nuc-03`, or `runner-04-NUC`, runner 56277916; see
[`ci-runners.md`](ci-runners.md)) that is also slow.

- The fixture was seeded once at `90c57e992` with the job's flags, then copied per side with
  `CREATE DATABASE ... TEMPLATE` and migrated forward with each commit's own tree. Each side ran
  `runserver --noreload` with `DEBUG=True`, as the job does.
- The runs were interleaved (four rounds of 20 timed requests per scenario, the order flipped each
  round), twice, with the order of the two servers swapped between the passes.
- New over old, by scenario:

    | scenario | p95, pass 1 | p95, pass 2 | p50, pass 1 | p50, pass 2 |
    |---|---|---|---|---|
    | `notifications_unread` | 1.01 | 0.96 | 0.99 | 1.00 |
    | `notifications_list` | 1.22 | 0.95 | 0.99 | 0.98 |
    | `board_list` | 1.00 | 1.11 | 1.00 | 1.01 |
    | `board_full` | 1.06 | 1.05 | 1.00 | 1.00 |
    | `card_search` | 1.03 | 0.88 | 1.01 | 0.96 |
    | `card_list` | 1.01 | 1.00 | 1.01 | 1.02 |
    | `board_movements` | 1.00 | 1.03 | 0.99 | 1.01 |
    | `children_view` | 1.02 | 1.02 | 1.01 | 0.98 |
    | `aged_flow_cycle_time` | 0.95 | 0.97 | 1.00 | 0.99 |

- Every p50 ratio is between 0.96 and 1.02, and no p95 ratio above 1.06 repeats across the two
  passes (`board_full` 1.06/1.05, `children_view` 1.02/1.02 and `card_list` 1.01/1.00 do repeat,
  all inside the spread), so the differences are inside the job's own run-to-run spread (a median max/min of 1.09, see
  [`nightly-load-test.md`](../development/nightly-load-test.md#pending-budgets)). CI
  saw 1.28 to 1.90 on the same scenarios.
- Neither `scripts/nightly_load_test.py`, the baseline file nor the `seed_demo_data` command
  changed between the two commits. `.gitlab-ci.yml` changed by 32 inserted lines: 24 are a new
  `frontend-claude-md-size` lint job (its rules do match `main` branch pipelines), and the rest are
  the `backend-test*` `changes:` and `script-tests` lines.

    There is still no hunk in the `nightly-load-test` job. Settings, middleware and requirements are
    unchanged. In `accounts/` and `visiban/`, two non-test files changed (plus the test file
    `backend/accounts/tests/test_user_signal_receivers_strong_2145.py`):
    `backend/accounts/signals.py` (`weak=False` on the `User` receivers) and
    `backend/visiban/field_enforcement.py`.

The same job logs carry a weaker, supporting signal: `check_email_login_plan.py` times the
`resolve_login_user` lookup at 20,000 users. Its p50 was 0.77 to 1.05 ms and its p95 0.92 to
1.50 ms in each of the 9 runs from 2026-11-20 to 2026-11-27, on both NUCs.

On 2026-11-28 it was 1.24/1.81 ms and 1.18/1.76 ms, the highest p95 on record. That is 9 samples,
all under 2 ms, and a database or authentication change could move it too, so it supports the host
reading without proving it.

The `provision_fuzz_token` steps are weaker still and are not evidence about the code (a
`manage.py` start imports the merged code and migrations 0150 to 0155). For the record, the mean over the four provisioning steps was 1.67 s on attempt 1 and 1.20 s on the retry,
against 0.81 to 1.27 s per job in the 27 earlier runs (single steps 0.78 to 1.41 s). The retry is
inside that envelope (2026-11-19 was 1.27 s on `nuc-2`, green).

**Seen again; the matrix is the leading suspect: 2026-12-21 and 2026-12-24.** Both scheduled runs
(pipelines 3226555719 and 3242314303, jobs 19169379243 and 19281306027) failed on
`Runner-03-NUC`. The 12-22, 12-23 and 12-25 runs passed on `gitlab-runner-nuc-2-visiban`.

- The job had `needs: []`, so it ran beside `backend-test-pg-matrix-nightly` legs on its own
  host: 4 or 5 legs on the two failing nights (5 on 12-21, 4 on 12-24) and 3 on the passing 12-25
  run. The 12-22 and 12-23 runs were not counted.
- On 12-24 the host's 1-minute load was 14 to 29, with CPU up to 99%, and 17 scenarios breached on
  both passes. On 12-21 only `card_search` failed (102.6 ms against 100 ms on re-measure).

**Change:** the job now has an optional `needs` on the matrix job, so it starts after the legs
finish ([The schedule](../development/nightly-load-test.md#the-schedule)). No budget changed. The
first scheduled run after the change is the test of it. If that run is slow too, look past the
matrix.

**Triage, next time:**

1. Compare the `resolve_login_user at 20000 users: p50=... p95=...` line at the end of the job log
   with earlier runs. A p95 above the 0.9 to 1.5 ms of earlier runs is a signal to check the host
   first (the range rests on 9 sub-2 ms samples, and a database or authentication change could
   also move that lookup).
2. If that line is normal and the slowdown is real, A/B the two commits on one machine as above
   before bisecting. A slowdown across the analytics-free endpoints points at a per-request cost
   (middleware, authentication, settings) or the host. A per-feature regression rarely reaches
   them.
3. Check the results artifact's per-scenario `host_load` and its top-level `remeasure.recovered`
   list, and the job log's `WARNING — breached on first pass` block (see
   [Re-measure on breach](../development/nightly-load-test.md#re-measure-on-breach-2726)). A
   scenario that recovers on re-measure with high first-pass host load is contention. The motivating
   case is the 2026-11-30 job 18475218528 on `gitlab-runner-nuc-2-visiban`: one contiguous block of 11 scenarios
   (`flow_wip_age` through `aged_board_summary`) ran 1.4x to 1.9x slower while the runner ran
   other `main` jobs at the same time, with the scenarios either side of the block in budget.
4. Never raise a budget to fit a slow host. A budget only changes by the re-derivation rule in
   [`nightly-load-test.md`](../development/nightly-load-test.md#budget-derivation-the-rule), from a run on a
   healthy NUC.

**What to check on the slow NUC** (a maintainer with shell access to the host; runner inventory
is in [`ci-runners.md`](ci-runners.md)). The slow host is `gitlab-nuc-02` (runner
`gitlab-runner-nuc-2-visiban`, id 56787877); both 2026-11-28 job logs say "via gitlab-nuc-02". The
fast 2026-11-27 job log names its runner `gitlab-runner-nuc-3-visiban` on host `gitlab-nuc-03`,
while `ci-runners.md` lists that NUC as `Runner-03-NUC` (56277672), so match by host when you
compare.

- **Jobs from other projects.** This project's CI only shows this project's jobs.
  [`ci-runners.md`](ci-runners.md) records TruePPM sharing only for `gitlab-nuc-03` (line 133);
  for `gitlab-nuc-02` it is unchecked. On `gitlab-nuc-02`, check the runner's `config.toml` (the
  `concurrent` setting and the `[[runners]]` entries in `/etc/gitlab-runner/config.toml`),
  `docker ps`, and any builds from other projects running at the same time.
- **Leftover containers, networks and volumes** from `compose-prod-drill`, the Helm drills and
  kind clusters: `docker ps -a`, `docker network ls`, `docker volume ls`, and `docker system df`
  for disk use. A stopped kind node or a drill database that did not shut down still holds memory
  and I/O.
- **Thermal state and clocks.** Both NUCs have the same CPU, so a lasting gap points at
  throttling on `gitlab-nuc-02`: compare `cat /sys/devices/system/cpu/cpu*/cpufreq/scaling_cur_freq` and
  `sensors` under load on both hosts, and check the BIOS power profile.
- **Memory and swap:** `free -h` and `vmstat 1`. Swapping makes every request slower in the same
  way.
- **Disk:** the Postgres service writes to the host's disk, so check free space and the disk's
  health (`df -h`, `smartctl -a`).

#2726 stays open until a scheduled `nightly-load-test` is green on `main` after these host checks.
The soak count on !2136 restarts at that green run.
