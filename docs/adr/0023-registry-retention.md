# ADR 0023: Registry retention and release image tags

| | |
|---|---|
| **Status** | Accepted. Tracking: #1074, #1190, #1196, #1409, #1541; open follow-ups #1541, #1650, #1651. |
| **Date** | 2026-11-30 |
| **Issues** | #1074, #1190, #1196, #1409, #1541, #1650, #1651 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

The current policy and procedures are in [Container image retention](../maintainers/container-image-retention.md).

## Why the policy is watched

An audit of another project found a GitLab cleanup policy that matched every tag and protected none. Its daily sweep deleted released images weeks after release, so neither a pinned install nor a rollback was possible. The publish jobs had passed, and nothing in the repository recorded the policy. The same audit found a production Compose file defaulting to the mutable `latest` tag, which cannot be verified against a signature or rolled back.

So Visiban records its policy in the repository, checks that released images still pull (`check-release-images`), signs release digests, and makes `APP_VERSION` [required](../administration/upgrade/1.2-deployment.md).

## What the keep-regex protects

- **Release tags**, anchored to a strict semver shape. The earlier unanchored `v.*` also retained the per-arch working tags forever. The anchored form was applied through the API with the native arm64 work, on a branch that never merged, so the setting changed before the documentation did.
- **`latest`**, explicitly. It survived only because every `main` merge re-pushed it, which fails once `main` is idle for 90 days. `main` builds now go to `:main`, so nothing else would keep `latest` alive. Before that split, GitLab `:latest` was an unreleased amd64-only build that disagreed with GHCR.
- **Cosign `.sig`/`.att` tags**, exactly that shape. No signed release had reached 90 days when this was added, so nothing was lost.
- **Not `MAJOR.MINOR` aliases.** This reads as an accident of the anchoring, not a recorded choice.

## Per-arch tags are left to each registry

Deleting them right after manifest assembly was rejected. On GHCR a version delete removes the platform manifest, breaking `docker pull` and orphaning its signature and SBOM. Pushing a throwaway manifest onto the tag and deleting that leaves untagged platform manifests, which a common cleanup workflow would delete. A manifest-level delete on GitLab has the same effect. Only GitLab's tag delete removes a tag alone, and the existing cleanup policy already does that without giving the tag pipeline a registry-delete credential.

`main` stays amd64-only because arm64 builds would serialize every merge through one runner, a cost nobody has measured.

## Not yet verified

- That a signed release older than 90 days still verifies on the GitLab registry. The first, `v1.2.0-beta.1`, reaches that age around 2027-01-10 (#1541).
- That GitLab garbage collection keeps manifests an index references. The first real sweep is expected around 2026-12-28 (#1651, due 2026-12-28). The nightly `check-release-attestations` job now probes this (the platform manifests of every multi-arch release older than 90 days, by digest, and whether each per-arch tag is still there), but it stays unverified until the sweep has run and a nightly log shows the tags gone with the manifests still readable.
- A safe way to remove per-arch tag names on GHCR (#1650).
