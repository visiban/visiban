# Make sure registry cleanup never deletes a released image

> **Added in 1.2**

Visiban publishes `backend` and `frontend` images to **two** registries on every release: the GitLab container registry (`${CI_REGISTRY_IMAGE}`, i.e. `registry.gitlab.com/visiban/visiban`) and GHCR (`ghcr.io/visiban/visiban`). Run `:latest` or a pinned release tag (`:v1.2.0`) in production, or pin by [digest](#digest-pinning).

**Why it matters:** cleanup policies live outside this repository, so one that deletes a released image shows up in no diff.

See [why the policy has this shape](../adr/0023-registry-retention.md).

<a id="why-this-page-exists"></a>

## Retention by tag

| Tag | GitLab registry | GHCR |
|---|---|---|
| Release tags `vX.Y.Z` (and `-alpha.N`, `-beta.N`, `-rc.N`) | Never swept | Kept |
| `latest` | Never swept | Kept |
| Cosign `sha256-<64 hex>.sig` / `.att` | Never swept | Kept |
| `MAJOR.MINOR` aliases (`1.2`) | Swept | Kept |
| Per-arch `<tag>-amd64` / `<tag>-arm64` | Swept | Kept |
| `:main` and `:<short-sha>` | Swept | Not published |

**Yes, but:**

- **Swept** means `keep_n: 10` / `older_than: 90d`.
- **Kept** means until someone deletes it by hand.
- **`MAJOR.MINOR`:** the pushed tag has no `v` prefix, so the keep-regex does not match it. No record says that is intended.

## GitLab container registry

Recorded 2026-10-14 via:

```bash
glab api "projects/visiban%2Fvisiban" | jq '.container_expiration_policy'
```

```json
{
  "cadence": "1d",
  "enabled": true,
  "keep_n": 10,
  "older_than": "90d",
  "name_regex": ".*",
  "name_regex_keep": "^(v[0-9]+\\.[0-9]+\\.[0-9]+(-(alpha|beta|rc)\\.[0-9]+)?|latest|sha256-[0-9a-f]{64}\\.(sig|att))\\z",
  "next_run_at": "2026-10-15T22:10:00.561Z"
}
```

A tag whose whole name matches `name_regex_keep` is **never** swept. Keep the `\z` anchor (in Ruby, `$` also matches before a newline).

<a id="1190-update-latest-added-to-the-keep-regex"></a>
<a id="1541-update-cosign-sigatt-tags-added-to-the-keep-regex"></a>

### Apply the policy

A Maintainer sets this. It is a project setting that no branch can change.

```bash
glab api --method PUT "projects/visiban%2Fvisiban" \
  -H "Content-Type: application/json" \
  --input - <<'EOF'
{"container_expiration_policy_attributes": {"name_regex_keep": "^(v[0-9]+\\.[0-9]+\\.[0-9]+(-(alpha|beta|rc)\\.[0-9]+)?|latest|sha256-[0-9a-f]{64}\\.(sig|att))\\z"}}
EOF
```

Read it back with the command above, and update the recorded JSON.

<a id="history-the-semver-anchored-form-predates-1190"></a>

### The keep-regex is pinned by a test

`scripts/tests/registry-keep-regex.test.sh` (CI job `registry-keep-regex-test`, a member of `lint-selftests-alpine`) checks the recorded JSON (the block with `next_run_at`) against the tag shapes in [Retention by tag](#retention-by-tag), and the **Apply the policy** body against that JSON. Change both together. No other JSON on this page is read.

<a id="signature-and-sbom-attestation-tags-1153"></a>

### Signature and SBOM attestation tags

[Verifying release images](../administration/image-verification.md) describes the cosign tags the keep-regex protects, and what to do if one is deleted. The nightly `check-release-attestations` job fails when the newest signed releases, or the signed ones among the next few releases older than 90 days, lose one, on either registry. It does not check the signature tags of other releases (see the [CI gates runbook](../development/ci-gates-selftests.md#self-tested-today)).

<a id="per-arch-working-tags-1196"></a>

## Per-arch working tags

Each release pushes `<tag>-amd64` and `<tag>-arm64` to both registries so `manifest-tool` can assemble the multi-arch `:<tag>` index. The index references the platform manifests **by digest**, so the per-arch **tag** is disposable (nothing reads it after the manifest jobs) but the **manifest** it points at must stay.

!!! warning "Cleaning up per-arch tags must keep the platform manifests"
    Those digests carry the signatures and SBOM attestations. A cleanup may remove the
    intermediate **tags**, but it must not delete the platform **manifests** or their
    `sha256-<digest>.sig`/`.att` tags. Deleting them breaks `docker pull` for that platform
    and removes its signature and SBOM.

- **GitLab registry:** the cleanup policy removes the tags only, about 90 days after the release. That the registry's garbage collection then keeps manifests an index references is GitLab's documented behavior. It is not yet confirmed here: no per-arch tag had been swept when the nightly probe was added. The nightly `check-release-attestations` job now reads by digest the platform manifests of the newest signed releases and of every multi-arch release older than 90 days, and fails if one cannot be read (#1651).
- **GHCR:** there is no tag-only delete. Deleting the package version that carries `v1.2.0-amd64` deletes the amd64 platform manifest itself, with every tag on it. The tags stay (two names per image per release, no extra storage).
- **Never delete by manifest digest** on either registry (`crane delete <repo>@<digest>`, or `DELETE /v2/<repo>/manifests/<digest>`).

!!! warning "A GHCR \"delete untagged versions\" workflow would break multi-arch releases"
    The common recipe (`actions/delete-package-versions` with
    `delete-only-untagged-versions: true`) treats an untagged version as garbage.

    Today the
    per-arch tags are what keep each platform manifest tagged. Moving them off with a
    throwaway manifest, or copying the index from the GitLab registry by digest
    (`crane copy` copies platform manifests without tags), leaves those manifests untagged.
    A GHCR retention workflow **must** exclude any version referenced by a release index.

## GHCR (GitHub Container Registry)

GHCR has **no per-package automatic retention setting** on any GitHub plan, so only a workflow that deletes package versions can sweep it. This repository has no GitHub Actions workflow files, so nothing sweeps it (checked 2026-12-25).

Packages and manual deletions were **not** checked (the `gh` token lacked `read:packages`, so `gh api orgs/visiban/packages` gave 403). To check:

```bash
# Re-authenticate gh with package read access, then list:
gh auth refresh -h github.com -s read:packages
gh api "orgs/visiban/packages?package_type=container"

# Or check in the browser (no scope needed — it's your own org):
# https://github.com/orgs/visiban/packages
```

If you add a GHCR retention workflow, record its keep-rule here: whether it protects `v*` tags and `latest` unconditionally, and how it spares platform manifests that a release index references.

## The scheduled check: `check-release-images`

`scripts/check-release-images.sh` runs on every scheduled pipeline and fails if the newest released `vX.Y.Z` `backend` or `frontend` image is missing from **either** `${CI_REGISTRY_IMAGE}` or `ghcr.io/visiban/visiban`.

- **Not `allow_failure`:** a documented version that cannot be pulled is a release defect.
- **Every required architecture:** a manifest that does not cover every entry in `RELEASE_REQUIRED_ARCHES` (default `amd64 arm64`) is reported `ARCH-MISSING` and fails the job.
- **`ACCEPTED_GAPS`:** an exception for one permanent, documented reference. The CI job sets it per entry with a comment naming the decision; the script never defaults it.
- **`RELEASE_IMAGE_PROBE`:** stubs the probe for the script's `--self-test` mode (see [Self-tested gate scripts](../development/ci-gates-selftests.md)).
- **No daemon:** the probe is `crane manifest <ref>`.

**If the job goes red:**

1. Check the named registry's retention policy (above).
2. Re-run the **full** tag pipeline publish chain. All of these must complete: `arm64-runner-preflight`, `backend-docker-push`, `backend-docker-push-arm64`, `frontend-docker-push`, `frontend-docker-push-arm64`, `backend-manifest` and `frontend-manifest`.

`backend-docker-push` / `frontend-docker-push` alone are not enough: on a release tag they push only `-amd64` tags. Only the manifest jobs write the real `:<tag>`.

!!! warning "Re-running a tag older than the alias rule moves `:latest` backward"
    The manifest jobs write `latest` only for the newest stable tag, and `MAJOR.MINOR` only
    for the newest patch of that minor (`scripts/classify-release-tag.sh`, #3625). A tag's
    pipeline runs the script as it was **at that tag**. If
    `git show <tag>:scripts/classify-release-tag.sh` has no `ls-remote`, the tag predates the rule.

    Re-running such a stable
    release moves both aliases back to it, on both registries. Confirm that is intended, or restore
    the tag another way (for example, re-push the digest if the other registry still has it).
    A pre-release tag recreates only its own `:<tag>`.

## GitLab-registry `:latest` is stable-only; `main` publishes `:main`

| Tag | Written by | Architectures |
|---|---|---|
| `:latest` (GHCR and GitLab) | The newest stable release tag only (`backend-manifest` / `frontend-manifest`) | linux/amd64 + linux/arm64 |
| `:main` (GitLab only) | Every `main` merge (`backend-docker-push` / `frontend-docker-push`, via kaniko) | amd64 only |
| `:<short-sha>` (GitLab only) | `main` merges, for rollback | amd64 only |

**Yes, but:**

- **`:latest`:** a pre-release tag (`-alpha`/`-beta`/`-rc`) never touches it, and neither does a patch on an older line (`v1.3.1` once `v1.4.0` is tagged). That patch moves only `:1.3`.
- **`:<short-sha>`:** a merge whose pipeline a newer merge superseded gets none.
- **Retention:** `:main` can be swept after a long idle period, so pin nothing to it.

If you tracked GitLab `:latest` to follow `main`, switch to `:main`. To build arm64 on `main`, change the `rules:` of the `*-docker-push-arm64`, `arm64-runner-preflight` and manifest jobs in `.gitlab-ci.yml`; merges then queue on the one arm64 runner.

## Digest pinning

`docker-compose.prod.yml` (`APP_VERSION`) and the Helm chart (`tag:` in `values.yaml`) select images by **tag**, which a registry lets someone recreate. A **digest** (`sha256:...`) cannot change, and release signatures and SBOM attestations target digests.

### Finding the digest for a release

```bash
# Via crane (no docker pull required):
crane digest ghcr.io/visiban/visiban/backend:v1.1.0

# Via docker, if you already have docker available:
docker buildx imagetools inspect ghcr.io/visiban/visiban/backend:v1.1.0 --format '{{.Manifest.Digest}}'

# Via the GitLab UI: Deploy → Container Registry → backend → the tag's row shows its digest.
# Via the GitHub UI: the package's page (https://github.com/orgs/visiban/packages/container/visiban%2Fbackend)
# lists each version's digest.
```

### Pinning `docker-compose.prod.yml` by digest

Compose cannot combine `${APP_VERSION}` with a fixed digest, so edit your copy of `docker-compose.prod.yml`: all four backend-image lines (`backend-init`, `backend`, `backend-analytics`, `scheduler`) and the frontend line. Replace, for example:

```yaml
image: ghcr.io/visiban/visiban/backend:${APP_VERSION:?...}
```

with:

```yaml
image: ghcr.io/visiban/visiban/backend@sha256:<digest>
```

That service now ignores `APP_VERSION` until you edit the file again for the next upgrade.

**Tip:** comment each line with its `vX.Y.Z` tag, since `docker compose -f docker-compose.prod.yml ps` (or `images`) shows only the digest.

### Pinning the Helm chart by digest

The chart renders `image: "{{ .repository }}:{{ .tag }}"` and has no separate `digest` key. Append the digest to `tag` (`repo:tag@digest`: the digest wins, the tag stays as a label):

```yaml
backend:
  image:
    repository: ghcr.io/visiban/visiban/backend
    tag: "v1.1.0@sha256:<digest>"

frontend:
  image:
    repository: ghcr.io/visiban/visiban/frontend
    tag: "v1.1.0@sha256:<digest>"
```

`values.schema.json` rejects only the literal `latest` for these two `tag` fields, so `tag@digest` passes.
