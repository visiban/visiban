#!/usr/bin/env bash
# scripts/check-release-attestations.sh — fail when a recent release's images
# no longer carry their cosign signatures and CycloneDX SBOM attestations
# (#1542, follow-up from #1153).
#
# `check-release-images.sh` (#1074) proves the image exists. It does not look
# at the `sha256-<digest>.sig` / `.att` tags cosign stores in the SAME
# repository, so a registry cleanup sweep (the GitLab registry's current
# policy can delete them ~90 days after a release, #1541) or a manual delete
# removes every signature and SBOM while that job and the release pipeline
# stay green. Nothing else notices. This is the same failure shape as #1074
# one layer up, and the same answer: look, on a schedule.
#
# For each of the newest ATTEST_CHECK_COUNT `v*` tags, on BOTH registries, for
# BOTH images:
#   1. Read the manifest list and resolve each required platform digest
#      (linux/amd64, linux/arm64). No index, or a platform missing from it, is
#      a failure. Each platform manifest is then read by digest: an index that
#      references a manifest the registry no longer has is a failure of its
#      own, distinct from a missing signature (#1651).
#   2. `cosign verify` the index digest and each platform digest.
#   3. `cosign verify-attestation --type cyclonedx` each platform digest, and
#      require at least one attestation back whose in-toto subject is that
#      digest. "Verified, returned nothing" is a failure, never a pass.
# Only releases cut AFTER image signing shipped (#1153) are checked: a tag is
# in scope when the .gitlab-ci.yml at that tag defines every job in
# ATTEST_SIGNING_JOBS, i.e. that release's own pipeline signed and attested its
# images. Older releases were never signed, so they have nothing that could
# have been swept, and this gate is about signatures SURVIVING (#1606: the
# first nightly checked three pre-#1153 alphas and reported 60 "failures" for
# signatures that had never existed). A pre-signing release that a Maintainer
# backfills is brought back into scope by listing it in ATTEST_BACKFILLED_TAGS.
# A tag that lacks the signing jobs but DESCENDS (git ancestry, not version
# order) from a release that had them is a failure (signing was dropped from
# the release pipeline), never a skip; so is a tag that does not resolve to a
# commit, and a shallow clone, where ancestry cannot be trusted.
# If no release has been cut since signing shipped, the job says so and exits
# 0; the self-test pins that the current .gitlab-ci.yml still defines the
# signing jobs, so a rename cannot turn that notice into a permanent pass.
#
# ## Releases past the cleanup age (#1651)
#
# The newest releases are too young for the GitLab registry's cleanup policy to
# have touched them, so the job also checks releases older than
# ATTEST_SWEPT_DAYS (by git tag date) whose .gitlab-ci.yml at that tag defines
# every job in ATTEST_MANIFEST_JOBS, skipping tags already checked above.
#   - The swept window, the newest ATTEST_SWEPT_COUNT of them: a signing-era or
#     backfilled tag gets the same full check. A release that was never signed
#     gets the manifest checks only (index and each platform digest), never a
#     signature failure.
#   - Every other one, signed or not: the manifest checks only, so a late sweep
#     or garbage collection is still seen after a release leaves the window.
#     Its signatures and attestations are NOT verified.
# For every such release past the threshold, including already-checked ones, the
# log also says whether each `<tag>-<arch>` working tag is still present, gone
# (not found), or unknown (the lookup failed for another reason). That is
# information only and never a failure. No eligible release is a notice; a tag
# whose age cannot be read is a failure.
#
# Identity is the documented tag-only regexp
# (docs/administration/image-verification.md). A tag listed in
# ATTEST_BACKFILLED_TAGS (releases signed later by the manual
# `image-attest-backfill` job on main) uses the documented main-or-tag regexp
# instead. The wider regexp is never a silent fallback for any other tag: that
# would let a backfill signature quietly stand in for a missing release one.
#
# Every failure is collected and printed naming registry/image/tag/digest, then
# the script exits non-zero. There is no `|| true` anywhere: this gate's whole
# job is to make absence read red, and some GitLab components exit 0 on
# findings (see the repo's CI notes), so the exit status is computed here.
#
# ## Overrides
#
# ATTEST_CHECK_COUNT      how many of the newest `v*` tags to check (default 3).
# RELEASE_REGISTRIES      space-separated registry image-path prefixes (default
#                         "$CI_REGISTRY_IMAGE ghcr.io/visiban/visiban"; an
#                         explicit empty value is exit 2).
# RELEASE_IMAGES          image names under each registry (default
#                         "backend frontend").
# ATTEST_ARCHES           required platform architectures (default
#                         "amd64 arm64").
# ATTEST_BACKFILLED_TAGS  space-separated tags documented as backfilled from
#                         main. Empty by default; a maintainer adds a tag here
#                         (in .gitlab-ci.yml, naming the issue) after running
#                         `image-attest-backfill` for it.
# ATTEST_ACCEPTED_GAPS    space-separated exact "<registry>/<image>:<tag>"
#                         references reported SKIP instead of FAIL. Empty by
#                         default; for documented, permanent exceptions only
#                         (for example a pre-#1153 release that was never
#                         signed and will not be backfilled).
# ATTEST_SIGNING_JOBS     CI job names whose presence in a tag's
#                         .gitlab-ci.yml marks it as cut after image signing
#                         shipped (default "backend-image-attest
#                         frontend-image-attest").
# ATTEST_SWEPT_COUNT      how many releases older than the cleanup age get the
#                         full check (default 3; 0 leaves every one of them
#                         with the manifest checks only).
# ATTEST_SWEPT_DAYS       age in days past which a release is old enough to
#                         have been swept (default 90, the policy's
#                         `older_than`).
# ATTEST_MANIFEST_JOBS    CI job names whose presence in a tag's
#                         .gitlab-ci.yml marks it as a multi-arch release
#                         (default "backend-manifest frontend-manifest").
# ATTEST_TAGS             space-separated tags to check instead of resolving
#                         them from git (used by --self-test and by a
#                         maintainer running one release on demand). Bypasses
#                         the signing-era filter: an explicit tag is checked,
#                         and no swept-release window is added.
# CRANE, COSIGN           the crane / cosign commands (default `crane`,
#                         `cosign`); overridable so --self-test can drive the
#                         decision logic with stubs and no registry.
#
# Usage:
#   scripts/check-release-attestations.sh
#   scripts/check-release-attestations.sh --self-test
#
# Exit codes: 0 = every checked digest verified; 1 = at least one missing or
# unreadable platform manifest, or missing or failing signature/attestation; 2 =
# invocation error (no registry, no tag, non-numeric ATTEST_SWEPT_*).
#
# Tools: bash, git, jq, crane, cosign. Portable to bash 3.2 (no associative
# arrays).

set -euo pipefail

ISSUER="https://gitlab.com"
# Keep these two byte-identical to docs/administration/image-verification.md;
# --self-test fails if the doc drifts from them.
IDENTITY_TAG='^https://gitlab\.com/visiban/visiban//\.gitlab-ci\.yml@refs/tags/v[0-9][^/]*$'
IDENTITY_BACKFILL='^https://gitlab\.com/visiban/visiban//\.gitlab-ci\.yml@refs/(tags/v[0-9][^/]*|heads/main)$'

ATTEST_CHECK_COUNT="${ATTEST_CHECK_COUNT:-3}"
RELEASE_IMAGES="${RELEASE_IMAGES:-backend frontend}"
ATTEST_ARCHES="${ATTEST_ARCHES:-amd64 arm64}"
ATTEST_BACKFILLED_TAGS="${ATTEST_BACKFILLED_TAGS:-}"
ATTEST_ACCEPTED_GAPS="${ATTEST_ACCEPTED_GAPS:-}"
ATTEST_TAGS="${ATTEST_TAGS:-}"
ATTEST_SIGNING_JOBS="${ATTEST_SIGNING_JOBS:-backend-image-attest frontend-image-attest}"
CRANE="${CRANE:-crane}"
COSIGN="${COSIGN:-cosign}"
ATTEST_SWEPT_COUNT="${ATTEST_SWEPT_COUNT:-3}"
ATTEST_SWEPT_DAYS="${ATTEST_SWEPT_DAYS:-90}"
ATTEST_MANIFEST_JOBS="${ATTEST_MANIFEST_JOBS:-backend-manifest frontend-manifest}"

FAILURES=0
CHECKED_MANIFESTS=0
CHECKED_ATTESTATIONS=0

fail() { echo "  FAIL    $*" >&2; FAILURES=$((FAILURES + 1)); }

# Same version-sort rules as check-release-images.sh: without the suffix
# config git sorts v1.1.0-rc.3 AFTER v1.1.0.
all_release_tags() {
  git -c versionsort.suffix=-alpha -c versionsort.suffix=-beta -c versionsort.suffix=-rc \
    for-each-ref --sort=-v:refname \
    --format='%(refname:short)' 'refs/tags/v*' 2>/dev/null
}

# signing_era <tag> → 0 when the .gitlab-ci.yml at <tag> defines every job in
# ATTEST_SIGNING_JOBS (that release's pipeline signed its images), 1 when it
# does not (or has no .gitlab-ci.yml), 2 when the tag's commit is not in the
# clone. 2 is never treated as "pre-signing": an unreadable tag is a failure.
# Here-strings, not `printf | grep -q`: grep -q exits on the first match and
# the SIGPIPE'd printf would fail the pipeline under pipefail.
signing_era() { tag_defines_jobs "$1" "$ATTEST_SIGNING_JOBS"; }

# tag_defines_jobs <tag> <job names> — same return codes as signing_era.
tag_defines_jobs() {
  local t="$1" cfg j
  git cat-file -e "${t}^{commit}" 2>/dev/null || return 2
  cfg="$(git show "${t}:.gitlab-ci.yml" 2>/dev/null)" || return 1
  for j in $2; do
    grep -qx "${j}:" <<<"$cfg" || return 1
  done
  return 0
}

# resolve_release_tags → sets RESOLVED_TAGS (the newest ATTEST_CHECK_COUNT
# signing-era or backfilled tags), UNSIGNED_AFTER (tags without the signing
# jobs that descend from a signing-era release), PRE_SIGNING (tags without the
# signing jobs that descend from none), UNREADABLE and ANY_TAG. Called
# directly, not in $(…), so it can set globals.
#
# "After signing" is decided by commit ancestry, never by version order: a
# release whose pipeline dropped the signing jobs and a later one that
# restored them (alpha.5 signed, alpha.6 not, alpha.7 signed), or a patch tag
# on an older release line branched from a signed release (v1.2.1 sorts
# below a signed v1.3.0), both have unsigned tags BELOW a signed one in
# version order, and neither is "pre-signing". Only tags whose .gitlab-ci.yml
# really defines the jobs anchor the ancestry: a backfilled tag predates
# signing, so its descendants are not "cut after signing" because of it.
# The scan is full (no early stop) so every unsigned tag is classified.
resolve_release_tags() {
  local t rc picked=0 anchors="" unsigned="" a after mb
  RESOLVED_TAGS=""; UNSIGNED_AFTER=""; PRE_SIGNING=""; UNREADABLE=""; ANY_TAG=0
  for t in $(all_release_tags); do
    ANY_TAG=1
    rc=0
    signing_era "$t" || rc=$?
    case "$rc" in
      0) anchors="${anchors:+$anchors }$t" ;;
      2) UNREADABLE="${UNREADABLE:+$UNREADABLE }$t"; continue ;;
    esac
    if [ "$rc" -eq 0 ] || in_list "$t" "$ATTEST_BACKFILLED_TAGS"; then
      if [ "$picked" -lt "$ATTEST_CHECK_COUNT" ]; then
        RESOLVED_TAGS="${RESOLVED_TAGS:+$RESOLVED_TAGS }$t"
        picked=$((picked + 1))
      fi
    else
      unsigned="${unsigned:+$unsigned }$t"
    fi
  done
  for t in $unsigned; do
    # merge-base --is-ancestor: 0 = ancestor, 1 = not; anything else (128:
    # missing object, corrupt or partial clone) is "cannot tell", which must
    # fail and name the tag, never fall through to a pre-signing skip.
    after=0
    for a in $anchors; do
      mb=0
      git merge-base --is-ancestor "$a" "$t" 2>/dev/null || mb=$?
      case "$mb" in
        0) after=1; break ;;
        1) ;;
        *) after=2; break ;;
      esac
    done
    if [ "$after" -eq 2 ]; then
      UNREADABLE="${UNREADABLE:+$UNREADABLE }$t"
    elif [ "$after" -eq 1 ]; then
      UNSIGNED_AFTER="${UNSIGNED_AFTER:+$UNSIGNED_AFTER }$t"
    else
      PRE_SIGNING="${PRE_SIGNING:+$PRE_SIGNING }$t"
    fi
  done
  return 0
}

# resolve_swept_tags <tags already being checked> → sets SWEPT_TAGS (the newest
# ATTEST_SWEPT_COUNT other multi-arch releases older than ATTEST_SWEPT_DAYS),
# OLDER_TAGS (every remaining one, checked by manifest only), AGED_TAGS (both,
# plus already-checked tags past the threshold, for the per-arch report) and
# UNDATED. Epoch seconds come from git because `date -d`
# is not portable. A tag that does not resolve to a commit is skipped here only
# because resolve_release_tags has already failed it.
resolve_swept_tags() {
  local t created now picked=0
  SWEPT_TAGS=""; OLDER_TAGS=""; AGED_TAGS=""; UNDATED=""
  now="$(date +%s)"
  for t in $(all_release_tags); do
    tag_defines_jobs "$t" "$ATTEST_MANIFEST_JOBS" || continue
    created="$(git for-each-ref --format='%(creatordate:unix)' "refs/tags/${t}")" || created=""
    case "$created" in
      ''|*[!0-9]*) UNDATED="${UNDATED:+$UNDATED }$t"; continue ;;
    esac
    [ $((now - created)) -gt $((10#$ATTEST_SWEPT_DAYS * 86400)) ] || continue
    AGED_TAGS="${AGED_TAGS:+$AGED_TAGS }$t"
    if in_list "$t" "$1"; then
      continue
    elif [ "$picked" -lt "$ATTEST_SWEPT_COUNT" ]; then
      SWEPT_TAGS="${SWEPT_TAGS:+$SWEPT_TAGS }$t"
      picked=$((picked + 1))
    else
      OLDER_TAGS="${OLDER_TAGS:+$OLDER_TAGS }$t"
    fi
  done
  return 0
}

# report_arch_tags <registry> <image> <tag> — information for #1651, never a
# failure: is each per-arch working tag still there? Only a not-found answer
# counts as gone; any other lookup error says nothing about a sweep.
report_arch_tags() {
  local reg="$1" img="$2" tag="$3" arch ref err
  for arch in $ATTEST_ARCHES; do
    ref="${reg}/${img}:${tag}-${arch}"
    if err="$("$CRANE" manifest "$ref" 2>&1 >/dev/null)"; then
      echo "  info    ${ref}: per-arch tag present"
    else
      case "$err" in
        *MANIFEST_UNKNOWN*|*"404 Not Found"*)
          echo "  info    ${ref}: per-arch tag gone (not found)" ;;
        *) echo "  info    ${ref}: per-arch tag state unknown, lookup failed: ${err%%$'\n'*}" ;;
      esac
    fi
  done
}

default_registries() {
  if [ -n "${CI_REGISTRY_IMAGE:-}" ]; then
    printf '%s ghcr.io/visiban/visiban' "$CI_REGISTRY_IMAGE"
  else
    printf 'ghcr.io/visiban/visiban'
  fi
}

in_list() { # in_list <needle> <space-separated haystack> — exact match only
  local n="$1" e
  for e in $2; do [ "$e" = "$n" ] && return 0; done
  return 1
}

# platform_digest <manifest-json> <arch> → digest, or empty unless exactly one.
platform_digest() {
  printf '%s' "$1" | jq -r --arg a "$2" \
    '[.manifests[]? | select(.platform.os=="linux" and .platform.architecture==$a) | .digest]
     | if length==1 then .[0] else "" end'
}

verify_sig() { # verify_sig <ref> <identity-regexp>
  "$COSIGN" verify "$1" \
    --certificate-identity-regexp "$2" \
    --certificate-oidc-issuer "$ISSUER" >/dev/null 2>&1
}

# verify_att <repo-ref-with-digest> <digest> <identity-regexp>
# Succeeds only if cosign verified AND returned at least one attestation whose
# in-toto subject is <digest>.
verify_att() {
  local ref="$1" digest="$2" idre="$3" out n
  out="$("$COSIGN" verify-attestation --type cyclonedx \
    --certificate-identity-regexp "$idre" \
    --certificate-oidc-issuer "$ISSUER" "$ref" 2>/dev/null)" || return 1
  n="$(printf '%s\n' "$out" | jq -r --arg d "${digest#sha256:}" \
    'select(.payload != null) | .payload | @base64d | fromjson
     | select([.subject[]?.digest.sha256] | index($d)) | 1' 2>/dev/null | wc -l | tr -d ' ')"
  [ "${n:-0}" -gt 0 ] || return 2
  CHECKED_ATTESTATIONS=$((CHECKED_ATTESTATIONS + n))
  return 0
}

# check_image <registry> <image> <tag> <identity-regexp> [manifests-only]
# manifests-only is for a release that was never signed: the index and platform
# manifests are still read, cosign is not called.
check_image() {
  local reg="$1" img="$2" tag="$3" idre="$4" mode="${5:-}"
  local repo="${reg}/${img}" ref manifest platform arch digest rc
  ref="${repo}:${tag}"

  if in_list "$ref" "$ATTEST_ACCEPTED_GAPS"; then
    echo "  SKIP    ${ref} (ATTEST_ACCEPTED_GAPS)"
    return 0
  fi

  if ! manifest="$("$CRANE" manifest "$ref" 2>/dev/null)" || [ -z "$manifest" ]; then
    fail "${ref}: manifest not readable (image missing, or registry error) — run check-release-images first"
    return 0
  fi

  # The index itself: signed with `cosign sign --recursive`.
  digest=""
  [ "$mode" = manifests-only ] || digest="$("$CRANE" digest "$ref" 2>/dev/null)" || digest=""
  if [ "$mode" = manifests-only ]; then
    echo "  ok      ${ref} (index) manifest"
  elif [ -z "$digest" ]; then
    fail "${ref}: cannot resolve the index digest"
  elif verify_sig "${repo}@${digest}" "$idre"; then
    echo "  ok      ${repo}@${digest} (index) signature"
  else
    fail "${repo}@${digest} (index of ${tag}): no verifying signature for identity ${idre}"
  fi

  for arch in $ATTEST_ARCHES; do
    digest="$(platform_digest "$manifest" "$arch")"
    case "$digest" in
      sha256:*) ;;
      *) fail "${ref}: index has no single linux/${arch} manifest"; continue ;;
    esac
    # An index keeps naming a platform manifest after the registry drops it.
    # Only a not-found answer means it is gone; a timeout, 5xx or auth error
    # fails too, but must not send the reader hunting for a deletion.
    if platform="$("$CRANE" manifest "${repo}@${digest}" 2>&1)" && [ -n "$platform" ]; then
      echo "  ok      ${repo}@${digest} (${arch}) manifest"
      CHECKED_MANIFESTS=$((CHECKED_MANIFESTS + 1))
    else
      case "$platform" in
        *MANIFEST_UNKNOWN*|*"404 Not Found"*)
          fail "${ref}: index references a linux/${arch} platform manifest that is gone: ${repo}@${digest}" ;;
        *) fail "${ref}: linux/${arch} platform manifest not readable (registry error): ${repo}@${digest}: ${platform%%$'\n'*}" ;;
      esac
    fi
    [ "$mode" != manifests-only ] || continue
    if verify_sig "${repo}@${digest}" "$idre"; then
      echo "  ok      ${repo}@${digest} (${arch}) signature"
    else
      fail "${repo}@${digest} (${arch} of ${tag}): no verifying signature for identity ${idre}"
    fi
    rc=0
    verify_att "${repo}@${digest}" "$digest" "$idre" || rc=$?
    case "$rc" in
      0) echo "  ok      ${repo}@${digest} (${arch}) SBOM attestation" ;;
      2) fail "${repo}@${digest} (${arch} of ${tag}): cosign verified but returned ZERO cyclonedx attestations for this digest" ;;
      *) fail "${repo}@${digest} (${arch} of ${tag}): no verifying cyclonedx attestation for identity ${idre}" ;;
    esac
  done
}

# run_checks → prints a report, returns 0/1/2. Never exits (self-test calls it).
run_checks() {
  local registries tags tag reg img idre rc newest_attestations v
  FAILURES=0
  CHECKED_ATTESTATIONS=0
  CHECKED_MANIFESTS=0
  SWEPT_TAGS=""; OLDER_TAGS=""; AGED_TAGS=""; UNDATED=""

  for v in "$ATTEST_SWEPT_COUNT" "$ATTEST_SWEPT_DAYS"; do
    case "$v" in
      ''|*[!0-9]*)
        echo "ERROR: ATTEST_SWEPT_COUNT and ATTEST_SWEPT_DAYS must be whole numbers, got '${v}'." >&2
        return 2 ;;
    esac
  done

  if [ "${RELEASE_REGISTRIES+set}" = "set" ]; then
    registries="$RELEASE_REGISTRIES"
  else
    registries="$(default_registries)"
  fi
  if [ -z "$registries" ]; then
    echo "ERROR: no registry configured — set RELEASE_REGISTRIES, or CI_REGISTRY_IMAGE." >&2
    return 2
  fi

  if [ -n "$ATTEST_TAGS" ]; then
    tags="$ATTEST_TAGS"
  else
    resolve_release_tags
    if [ "$ANY_TAG" -eq 0 ]; then
      echo "ERROR: no v* release tag found to check — a gate that checks nothing must not pass." >&2
      return 2
    fi
    # Ancestry decides "pre-signing" vs "signing dropped": a shallow clone can
    # make a descendant look unrelated, so refuse rather than skip (#1606).
    # Fail closed: anything but a literal "false" (an old git that does not
    # know the flag echoes it back) counts as shallow.
    if [ "$(git rev-parse --is-shallow-repository 2>/dev/null)" != "false" ]; then
      fail "shallow clone: commit ancestry is unreliable, so unsigned tags cannot be told apart from pre-signing ones (set GIT_DEPTH 0)"
    fi
    for tag in $UNREADABLE; do
      fail "${tag}: does not resolve to a commit, or its ancestry cannot be read, in the clone — cannot tell whether it was signed"
    done
    for tag in $UNSIGNED_AFTER; do
      fail "${tag}: descends from a signed release, but its .gitlab-ci.yml does not define every job in [${ATTEST_SIGNING_JOBS}] — the release pipeline did not sign it"
    done
    if [ -n "$PRE_SIGNING" ]; then
      echo "-- not checked, descended from no signed release (cut before image signing, #1153): ${PRE_SIGNING}"
    fi
    tags="$RESOLVED_TAGS"
    resolve_swept_tags "$tags"
    for tag in $UNDATED; do
      fail "${tag}: its tag date cannot be read, so it cannot be told whether the cleanup policy has reached it"
    done
    if [ -z "$SWEPT_TAGS$OLDER_TAGS" ]; then
      echo "-- swept-release window: no multi-arch release older than ${ATTEST_SWEPT_DAYS} days to check beyond the newest ones (#1651)"
    fi
    if [ -z "$tags$SWEPT_TAGS$OLDER_TAGS" ]; then
      if [ "$FAILURES" -gt 0 ]; then
        echo "check-release-attestations: ${FAILURES} failure(s)." >&2
        return 1
      fi
      echo "check-release-attestations: no release has been cut since image signing shipped (#1153);"
      echo "nothing to verify yet. The next v* tag pipeline signs its images and this job checks them."
      return 0
    fi
  fi

  for tag in $tags; do
    if in_list "$tag" "$ATTEST_BACKFILLED_TAGS"; then
      idre="$IDENTITY_BACKFILL"
      echo "== ${tag} (documented backfill: main-or-tag identity)"
    else
      idre="$IDENTITY_TAG"
      echo "== ${tag}"
    fi
    for reg in $registries; do
      for img in $RELEASE_IMAGES; do
        check_image "$reg" "$img" "$tag" "$idre"
      done
    done
  done

  # Taken before the swept window, so its results cannot stand in for the
  # newest releases all having been skipped.
  newest_attestations="$CHECKED_ATTESTATIONS"

  for tag in $SWEPT_TAGS $OLDER_TAGS; do
    rc=0
    signing_era "$tag" || rc=$?
    idre="$IDENTITY_TAG"
    v=""
    if in_list "$tag" "$OLDER_TAGS"; then
      v="manifests-only"
      echo "== ${tag} (older than ${ATTEST_SWEPT_DAYS} days, outside the swept window: manifests only)"
    elif in_list "$tag" "$ATTEST_BACKFILLED_TAGS"; then
      idre="$IDENTITY_BACKFILL"
      echo "== ${tag} (swept window, documented backfill: main-or-tag identity)"
    elif [ "$rc" -eq 0 ]; then
      echo "== ${tag} (swept window: older than ${ATTEST_SWEPT_DAYS} days)"
    else
      v="manifests-only"
      echo "== ${tag} (swept window, never signed: manifests only)"
    fi
    for reg in $registries; do
      for img in $RELEASE_IMAGES; do
        check_image "$reg" "$img" "$tag" "$idre" "$v"
      done
    done
  done

  for tag in $AGED_TAGS; do
    echo "-- per-arch tags of ${tag}, older than ${ATTEST_SWEPT_DAYS} days (information only, #1651)"
    for reg in $registries; do
      for img in $RELEASE_IMAGES; do
        report_arch_tags "$reg" "$img" "$tag"
      done
    done
  done

  if [ "$FAILURES" -eq 0 ] && [ -n "$tags" ] && [ "$newest_attestations" -eq 0 ]; then
    echo "ERROR: zero attestations were verified across ${tags} — every image skipped or nothing was checked." >&2
    return 1
  fi
  if [ "$FAILURES" -gt 0 ]; then
    echo >&2
    echo "check-release-attestations: ${FAILURES} failure(s). A missing platform manifest or .sig/.att tag usually" >&2
    echo "means a registry cleanup sweep or manual delete (#1541, #1651); see docs/development/ci-gates-selftests.md" >&2
    echo "for the runbook." >&2
    return 1
  fi
  echo "check-release-attestations: ${CHECKED_ATTESTATIONS} attestation(s) verified, ${CHECKED_MANIFESTS} platform manifest(s) read"
  return 0
}

# ─── self-test ───────────────────────────────────────────────────────────────
self_test() {
  local tmp pass=0 fail_n=0 rc out here doc
  here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  tmp="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" EXIT

  check() { # check <desc> <0|1>
    if [ "$2" -eq 0 ]; then echo "  PASS  $1"; pass=$((pass + 1)); else echo "  FAIL  $1"; fail_n=$((fail_n + 1)); fi
  }

  # Stub registry: manifests/digests from fixtures, behavior from marker files.
  local AMD="sha256:aaaa" ARM="sha256:bbbb" IDX="sha256:cccc"
  # shellcheck disable=SC2016  # the generated stub must keep a literal $1
  write_crane() {
    {
      echo '#!/usr/bin/env bash'
      echo "[ -e '$tmp/no-image' ] && exit 1"
      # A platform manifest read by digest, then a per-arch working tag.
      echo "if [ \"\$1\" = manifest ]; then case \"\$2\" in"
      # Only v1.1.0's index names a manifest the registry no longer has.
      echo "  *:v1.1.0) [ -e '$tmp/old-manifest-lost' ] && { echo '{\"manifests\":[{\"digest\":\"$AMD\",\"platform\":{\"os\":\"linux\",\"architecture\":\"amd64\"}},{\"digest\":\"sha256:dddd\",\"platform\":{\"os\":\"linux\",\"architecture\":\"arm64\"}}]}'; exit 0; } ;;"
      echo "  *@sha256:dddd) echo 'Error: GET x: MANIFEST_UNKNOWN: manifest unknown' >&2; exit 1 ;;"
      echo "  *@$ARM) [ -e '$tmp/platform-manifest-error' ] && { echo 'Error: GET x: unexpected status code 503 Service Unavailable' >&2; exit 1; }"
      echo "    [ -e '$tmp/platform-manifest-404' ] && { echo 'Error: GET x: unexpected status code 404 Not Found' >&2; exit 1; }"
      echo "    ;;"
      echo "esac; case \"\$2\" in"
      echo "  *@$ARM) [ -e '$tmp/no-platform-manifest' ] && { echo MANIFEST_UNKNOWN >&2; exit 1; }; echo '{}'; exit 0 ;;"
      echo "  *@sha256:*) echo '{}'; exit 0 ;;"
      echo "  *-amd64|*-arm64)"
      echo "    [ -e '$tmp/arch-tag-gone' ] && { echo 'Error: GET x: MANIFEST_UNKNOWN: manifest unknown' >&2; exit 1; }"
      echo "    [ -e '$tmp/arch-tag-error' ] && { echo 'Error: dial tcp: i/o timeout' >&2; exit 1; }"
      echo "    echo '{}'; exit 0 ;;"
      echo "esac; fi"
      echo 'case "$1" in'
      if [ -e "$tmp/no-arm" ]; then
        echo "  manifest) echo '{\"manifests\":[{\"digest\":\"$AMD\",\"platform\":{\"os\":\"linux\",\"architecture\":\"amd64\"}}]}' ;;"
      else
        echo "  manifest) echo '{\"manifests\":[{\"digest\":\"$AMD\",\"platform\":{\"os\":\"linux\",\"architecture\":\"amd64\"}},{\"digest\":\"$ARM\",\"platform\":{\"os\":\"linux\",\"architecture\":\"arm64\"}}]}' ;;"
      fi
      if [ -e "$tmp/no-digest" ]; then echo "  digest) exit 1 ;;"; else echo "  digest) echo '$IDX' ;;"; fi
      echo 'esac'
    } > "$tmp/crane"
    chmod +x "$tmp/crane"
  }
  # Stub cosign: `verify` fails if no-sig exists; `verify-attestation` fails
  # on no-att, prints nothing on empty-att, wrong subject on bad-subject,
  # and logs the identity regexp it was given to identity.log.
  cat > "$tmp/cosign" <<STUB
#!/usr/bin/env bash
sub="\$1"; shift
idre=""; ref=""; issuer=""; typ=""
while [ \$# -gt 0 ]; do
  case "\$1" in
    --certificate-identity-regexp) idre="\$2"; shift 2 ;;
    --certificate-oidc-issuer) issuer="\$2"; shift 2 ;;
    --type) typ="\$2"; shift 2 ;;
    *) ref="\$1"; shift ;;
  esac
done
echo "\$idre" >> "$tmp/identity.log"
# The documented issuer, and the SBOM predicate type, are part of the contract.
[ "\$issuer" = "https://gitlab.com" ] || { echo "stub: wrong issuer '\$issuer'" >&2; exit 1; }
case "\$sub" in
  verify) [ -e "$tmp/no-sig" ] && exit 1
          if [ -e "$tmp/no-platform-sig" ]; then case "\$ref" in *@$AMD|*@$ARM) exit 1 ;; esac; fi
          exit 0 ;;
  verify-attestation)
    [ "\$typ" = "cyclonedx" ] || { echo "stub: wrong --type '\$typ'" >&2; exit 1; }
    [ -e "$tmp/no-att" ] && exit 1
    [ -e "$tmp/empty-att" ] && exit 0
    d="\${ref#*@sha256:}"
    [ -e "$tmp/bad-subject" ] && d="ffff"
    payload="\$(printf '{"subject":[{"digest":{"sha256":"%s"}}]}' "\$d" | base64 | tr -d '\n')"
    printf '{"payload":"%s"}\n' "\$payload" ;;
esac
STUB
  chmod +x "$tmp/cosign"

  reset() { rm -f "$tmp"/old-manifest-lost "$tmp"/platform-manifest-error "$tmp"/platform-manifest-404 "$tmp"/no-platform-manifest "$tmp"/arch-tag-gone "$tmp"/arch-tag-error "$tmp"/no-digest "$tmp"/no-platform-sig "$tmp"/no-image "$tmp"/no-arm "$tmp"/no-sig "$tmp"/no-att "$tmp"/empty-att "$tmp"/bad-subject "$tmp"/identity.log; write_crane; }
  run() { rc=0; out="$(run_checks 2>&1)" || rc=$?; }

  CRANE="$tmp/crane"; COSIGN="$tmp/cosign"
  RELEASE_REGISTRIES="reg.example.com/v/v ghcr.example/v/v"
  RELEASE_IMAGES="backend frontend"
  ATTEST_TAGS="v1.2.0"
  ATTEST_BACKFILLED_TAGS=""
  ATTEST_ACCEPTED_GAPS=""
  ATTEST_SWEPT_COUNT=3
  ATTEST_SWEPT_DAYS=90

  echo "case: everything signed and attested"
  reset; run
  check "exits 0" "$([ "$rc" -eq 0 ] && echo 0 || echo 1)"
  check "counts 8 attestations (2 registries x 2 images x 2 arches)" \
    "$(grep -q '8 attestation(s) verified' <<<"$out" && echo 0 || echo 1)"
  check "uses the tag-only identity" \
    "$(grep -qF "$IDENTITY_TAG" "$tmp/identity.log" && ! grep -qF "$IDENTITY_BACKFILL" "$tmp/identity.log" && echo 0 || echo 1)"

  echo "case: zero attestations returned by cosign"
  reset; : > "$tmp/empty-att"; run
  check "exits 1 (never a silent pass)" "$([ "$rc" -eq 1 ] && echo 0 || echo 1)"
  check "names ZERO attestations and the digest" \
    "$(grep -q "reg.example.com/v/v/backend@$AMD (amd64 of v1.2.0).*ZERO" <<<"$out" && echo 0 || echo 1)"

  echo "case: attestation for the wrong subject"
  reset; : > "$tmp/bad-subject"; run
  check "exits 1" "$([ "$rc" -eq 1 ] && echo 0 || echo 1)"

  echo "case: attestation tag deleted"
  reset; : > "$tmp/no-att"; run
  check "exits 1" "$([ "$rc" -eq 1 ] && echo 0 || echo 1)"
  check "names the registry, image and digest" \
    "$(grep -q "ghcr.example/v/v/frontend@$ARM (arm64 of v1.2.0)" <<<"$out" && echo 0 || echo 1)"

  echo "case: signature tag deleted"
  reset; : > "$tmp/no-sig"; run
  check "exits 1" "$([ "$rc" -eq 1 ] && echo 0 || echo 1)"
  check "reports the index signature too" \
    "$(grep -q "(index of v1.2.0): no verifying signature" <<<"$out" && echo 0 || echo 1)"

  echo "case: release image missing"
  reset; : > "$tmp/no-image"; run
  check "exits 1" "$([ "$rc" -eq 1 ] && echo 0 || echo 1)"
  check "names the missing reference" \
    "$(grep -q 'reg.example.com/v/v/backend:v1.2.0: manifest not readable' <<<"$out" && echo 0 || echo 1)"

  echo "case: platform missing from the index"
  reset; : > "$tmp/no-arm"; write_crane; run
  check "exits 1 and names linux/arm64" \
    "$([ "$rc" -eq 1 ] && grep -q 'no single linux/arm64 manifest' <<<"$out" && echo 0 || echo 1)"

  echo "case: backfilled tag uses the main-or-tag identity, others do not"
  reset; ATTEST_BACKFILLED_TAGS="v1.2.0"; run
  check "exits 0" "$([ "$rc" -eq 0 ] && echo 0 || echo 1)"
  check "used the backfill identity, not the tag-only one" \
    "$(grep -qF "$IDENTITY_BACKFILL" "$tmp/identity.log" && ! grep -qF "$IDENTITY_TAG" "$tmp/identity.log" && echo 0 || echo 1)"
  ATTEST_BACKFILLED_TAGS="v9.9.9"; reset; run
  check "an unrelated backfilled tag does not widen v1.2.0" \
    "$(grep -qF "$IDENTITY_TAG" "$tmp/identity.log" && ! grep -qF "$IDENTITY_BACKFILL" "$tmp/identity.log" && echo 0 || echo 1)"
  ATTEST_BACKFILLED_TAGS=""

  echo "case: everything accepted as a gap leaves nothing verified"
  reset
  ATTEST_ACCEPTED_GAPS="reg.example.com/v/v/backend:v1.2.0 reg.example.com/v/v/frontend:v1.2.0 ghcr.example/v/v/backend:v1.2.0 ghcr.example/v/v/frontend:v1.2.0"
  run
  check "exits 1 (zero attestations verified)" "$([ "$rc" -eq 1 ] && echo 0 || echo 1)"
  ATTEST_ACCEPTED_GAPS=""

  echo "case: nothing to check"
  reset; ATTEST_TAGS=""
  rc=0
  ( cd "$tmp" && git init -q . && run_checks >/dev/null 2>&1 ) || rc=$?
  check "exits 2 when no v* tag resolves" "$([ "$rc" -eq 2 ] && echo 0 || echo 1)"
  ATTEST_TAGS="v1.2.0"
  RELEASE_REGISTRIES=""; run
  check "exits 2 when no registry is configured" "$([ "$rc" -eq 2 ] && echo 0 || echo 1)"

  RELEASE_REGISTRIES="reg.example.com/v/v ghcr.example/v/v"  # restore after the empty-registry case
  echo "case: only a platform-digest signature is missing"
  reset; : > "$tmp/no-platform-sig"; run
  check "exits 1 even though the index signature verifies" \
    "$([ "$rc" -eq 1 ] && grep -q "(amd64 of v1.2.0): no verifying signature" <<<"$out" && ! grep -q '(index of' <<<"$out" && echo 0 || echo 1)"

  echo "case: index digest cannot be resolved"
  reset; : > "$tmp/no-digest"; write_crane; run
  check "exits 1 and says so" \
    "$([ "$rc" -eq 1 ] && grep -q 'cannot resolve the index digest' <<<"$out" && echo 0 || echo 1)"

  # Test repos: commit_ci <dir> <signed|unsigned> commits a .gitlab-ci.yml that
  # does or does not define the image signing jobs (#1606). The unsigned one
  # defines frontend-image-attest for real and names backend-image-attest only
  # in a comment and as an indented key, so a match that is not anchored to a
  # whole top-level line would wrongly count it as signed.
  commit_ci() {
    if [ "$2" = signed ]; then
      printf 'backend-manifest:\n  stage: deploy\nfrontend-manifest:\n  stage: deploy\nbackend-image-attest:\n  stage: deploy\nfrontend-image-attest:\n  stage: deploy\n' > "$1/.gitlab-ci.yml"
    elif [ "$2" = single-arch ]; then
      printf 'backend-docker-push:\n  stage: deploy\n' > "$1/.gitlab-ci.yml"
    else
      printf 'backend-manifest:\n  stage: deploy\nfrontend-manifest:\n  stage: deploy\n# backend-image-attest: (comment, not a job)\nfrontend-image-attest:\n  stage: deploy\n  backend-image-attest:\n    nested: true\n' > "$1/.gitlab-ci.yml"
    fi
    ( cd "$1" && git add .gitlab-ci.yml \
      && git -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m "$2" )
  }
  in_repo() { # in_repo <dir> — run_checks over that repo's tags, sets rc/out
    rc=0
    out="$( cd "$1" && ATTEST_TAGS="" && ATTEST_CHECK_COUNT=3 && run_checks 2>&1 )" || rc=$?
  }

  echo "case: ATTEST_CHECK_COUNT bounds the releases checked"
  reset
  mkdir "$tmp/repo"
  ( cd "$tmp/repo" && git init -q . )
  commit_ci "$tmp/repo" signed
  ( cd "$tmp/repo" && git tag v1.0.0 && git tag v1.1.0 && git tag v1.2.0 )
  rc=0
  out="$( cd "$tmp/repo" && ATTEST_TAGS="" && ATTEST_CHECK_COUNT=2 && run_checks 2>&1 )" || rc=$?
  check "exactly 2 releases are checked, the newest 2" \
    "$([ "$(grep -c '^== ' <<<"$out")" -eq 2 ] && grep -q '^== v1.2.0' <<<"$out" && grep -q '^== v1.1.0' <<<"$out" && ! grep -q '^== v1.0.0' <<<"$out" && echo 0 || echo 1)"

  # #1606: the first nightly checked the three newest tags, all cut before
  # image signing existed, and reported every digest as unsigned.
  echo "case: releases cut before image signing are not checked (#1606)"
  reset
  mkdir "$tmp/era"
  ( cd "$tmp/era" && git init -q . )
  commit_ci "$tmp/era" unsigned
  ( cd "$tmp/era" && git tag v1.1.0 && git tag v1.2.0-alpha.3 && git tag v1.2.0-alpha.4 )
  in_repo "$tmp/era"
  check "no signing-era release yet: exits 0 with a notice, verifies nothing" \
    "$([ "$rc" -eq 0 ] && grep -q 'no release has been cut since image signing' <<<"$out" && [ ! -e "$tmp/identity.log" ] && echo 0 || echo 1)"
  check "names the pre-signing releases it skipped" \
    "$(grep -q 'not checked, descended from no signed release (cut before image signing, #1153): v1.2.0-alpha.4 v1.2.0-alpha.3 v1.1.0$' <<<"$out" && echo 0 || echo 1)"
  commit_ci "$tmp/era" signed
  ( cd "$tmp/era" && git tag v1.2.0-alpha.5 )
  reset; in_repo "$tmp/era"
  check "only the signing-era release is checked, and it passes" \
    "$([ "$rc" -eq 0 ] && [ "$(grep -c '^== ' <<<"$out")" -eq 1 ] && grep -q '^== v1.2.0-alpha.5$' <<<"$out" && echo 0 || echo 1)"
  ATTEST_BACKFILLED_TAGS="v1.2.0-alpha.3"; reset; in_repo "$tmp/era"
  check "a backfilled pre-signing release is in scope, and does not make other pre-signing tags fail" \
    "$([ "$rc" -eq 0 ] && grep -q '^== v1.2.0-alpha.3 (documented backfill' <<<"$out" && ! grep -q 'descends from a signed release' <<<"$out" && echo 0 || echo 1)"
  ATTEST_BACKFILLED_TAGS=""
  : > "$tmp/no-sig"; in_repo "$tmp/era"
  check "a signing-era release with a missing signature still fails" \
    "$([ "$rc" -eq 1 ] && grep -q '(index of v1.2.0-alpha.5): no verifying signature' <<<"$out" && echo 0 || echo 1)"
  commit_ci "$tmp/era" unsigned
  ( cd "$tmp/era" && git tag v1.2.0-beta.1 )
  reset; in_repo "$tmp/era"
  check "a release cut AFTER signing without the signing jobs fails, never skips" \
    "$([ "$rc" -eq 1 ] && grep -q 'v1.2.0-beta.1: descends from a signed release' <<<"$out" && echo 0 || echo 1)"
  # Signing dropped (beta.1) and then restored (beta.2): beta.1 now sorts
  # BELOW a signed tag, but it is still a release cut after signing.
  commit_ci "$tmp/era" signed
  ( cd "$tmp/era" && git tag v1.2.0-beta.2 )
  reset; in_repo "$tmp/era"
  check "signing dropped then restored: the gap still fails, not 'pre-signing'" \
    "$([ "$rc" -eq 1 ] && grep -q 'v1.2.0-beta.1: descends from a signed release' <<<"$out" && ! grep -q 'not checked.*v1.2.0-beta.1' <<<"$out" && echo 0 || echo 1)"

  echo "case: a patch on an older release line, cut after signing (#1606)"
  reset
  mkdir "$tmp/line"
  ( cd "$tmp/line" && git init -q . )
  commit_ci "$tmp/line" signed
  ( cd "$tmp/line" && git tag v1.2.0 )
  commit_ci "$tmp/line" signed
  ( cd "$tmp/line" && git tag v1.3.0 && git checkout -q -b release-1.2 v1.2.0 )
  commit_ci "$tmp/line" unsigned
  ( cd "$tmp/line" && git tag v1.2.1 )
  in_repo "$tmp/line"
  check "v1.2.1 sorts below signed v1.3.0 but descends from signed v1.2.0: fails" \
    "$([ "$rc" -eq 1 ] && grep -q 'v1.2.1: descends from a signed release' <<<"$out" && echo 0 || echo 1)"

  echo "case: a tag that does not resolve to a commit"
  reset
  ( cd "$tmp/line" && git checkout -q release-1.2 && git tag v1.2.2 "$(git hash-object -w .gitlab-ci.yml)" )
  in_repo "$tmp/line"
  check "fails and names it, never treats it as pre-signing" \
    "$([ "$rc" -eq 1 ] && grep -q 'v1.2.2: does not resolve to a commit' <<<"$out" && ! grep -q 'not checked.*v1.2.2' <<<"$out" && echo 0 || echo 1)"
  # Same, with no signed release to compare ancestry against: only the
  # commit check itself stands between this tag and a pre-signing skip.
  mkdir "$tmp/blob"
  ( cd "$tmp/blob" && git init -q . )
  commit_ci "$tmp/blob" unsigned
  ( cd "$tmp/blob" && git tag v1.0.0 && git tag v1.0.1 "$(git hash-object -w .gitlab-ci.yml)" )
  reset; in_repo "$tmp/blob"
  check "fails even when no signed release exists (no ancestry fallback)" \
    "$([ "$rc" -eq 1 ] && grep -q 'v1.0.1: does not resolve to a commit' <<<"$out" && echo 0 || echo 1)"

  echo "case: git merge-base errors (missing object, corrupt or partial clone)"
  reset
  mkdir "$tmp/mb"
  ( cd "$tmp/mb" && git init -q . )
  commit_ci "$tmp/mb" unsigned
  ( cd "$tmp/mb" && git tag v1.0.0 )
  commit_ci "$tmp/mb" signed
  ( cd "$tmp/mb" && git tag v1.1.0 )
  # A git function that fails merge-base with 128, like a missing object
  # would, and passes everything else through; scoped to the subshell.
  rc=0
  out="$( cd "$tmp/mb" \
    && git() { if [ "$1" = merge-base ]; then return 128; fi; command git "$@"; } \
    && ATTEST_TAGS="" && ATTEST_CHECK_COUNT=3 && run_checks 2>&1 )" || rc=$?
  check "fails and names the tag, never skips it as pre-signing" \
    "$([ "$rc" -eq 1 ] && grep -q 'v1.0.0: does not resolve to a commit, or its ancestry cannot be read' <<<"$out" && ! grep -q 'not checked.*v1.0.0' <<<"$out" && echo 0 || echo 1)"

  echo "case: a shallow clone"
  reset
  git clone -q --depth 1 "file://$tmp/era" "$tmp/shallow" 2>/dev/null
  in_repo "$tmp/shallow"
  check "fails: ancestry cannot be trusted (GIT_DEPTH 0)" \
    "$([ "$rc" -eq 1 ] && grep -q 'shallow clone: commit ancestry is unreliable' <<<"$out" && echo 0 || echo 1)"
  # An old git (< 2.15) does not know --is-shallow-repository and echoes it
  # back; anything but "false" must count as shallow (fail closed).
  reset; rc=0
  out="$( cd "$tmp/era" \
    && git() { if [ "$1" = rev-parse ] && [ "${2:-}" = --is-shallow-repository ]; then echo "$2"; return 0; fi; command git "$@"; } \
    && ATTEST_TAGS="" && ATTEST_CHECK_COUNT=3 && run_checks 2>&1 )" || rc=$?
  check "an unrecognized shallow answer fails closed" \
    "$([ "$rc" -eq 1 ] && grep -q 'shallow clone: commit ancestry is unreliable' <<<"$out" && echo 0 || echo 1)"

  # #1651: releases old enough for the cleanup policy to have reached them.
  # aged <dir> <kind> <days-ago> <tag> — a commit dated in the past, tagged.
  aged() {
    local when
    when="@$(( $(date +%s) - $3 * 86400 )) +0000"
    GIT_COMMITTER_DATE="$when" commit_ci "$1" "$2"
    ( cd "$1" && git tag "$4" )
  }
  swept() { # swept <dir> <newest-count> [env assignments already in scope]
    rc=0
    out="$( cd "$1" && ATTEST_TAGS="" && ATTEST_CHECK_COUNT="$2" && run_checks 2>&1 )" || rc=$?
  }
  has() { grep -qF -- "$1" <<<"$out"; }
  headers() { grep -c "^== $1" <<<"$out" || [ $? -eq 1 ]; }

  mkdir "$tmp/swept" "$tmp/pre" "$tmp/undated"
  ( cd "$tmp/swept" && git init -q . )
  aged "$tmp/swept" single-arch 400 v1.0.0
  aged "$tmp/swept" unsigned 200 v1.1.0
  aged "$tmp/swept" signed 150 v1.2.0
  aged "$tmp/swept" signed 80 v1.2.5
  aged "$tmp/swept" signed 1 v1.3.0

  echo "case: swept window, signed and never-signed releases (#1651)"
  reset; swept "$tmp/swept" 1
  check "passes, verifying the old signed release in full" \
    "$([ "$rc" -eq 0 ] && has '16 attestation(s) verified, 24 platform manifest(s) read' && has '== v1.2.0 (swept window: older than 90 days)' && echo 0 || echo 1)"
  check "checks the never-signed multi-arch release by manifest only" \
    "$(has '== v1.1.0 (swept window, never signed: manifests only)' && echo 0 || echo 1)"
  check "a release younger than the threshold, or without manifest jobs, is not selected" \
    "$([ "$(headers v1.2.5)" -eq 0 ] && [ "$(headers v1.0.0)" -eq 0 ] && echo 0 || echo 1)"
  check "reports the old releases' per-arch tags as present" \
    "$(has 'reg.example.com/v/v/backend:v1.2.0-amd64: per-arch tag present' && has 'ghcr.example/v/v/frontend:v1.1.0-arm64: per-arch tag present' && ! has ':v1.3.0-amd64' && echo 0 || echo 1)"
  : > "$tmp/no-sig"; swept "$tmp/swept" 1
  check "fails when an old signed release lost its .sig, never for the unsigned one" \
    "$([ "$rc" -eq 1 ] && has '(index of v1.2.0): no verifying signature' && ! has 'of v1.1.0)' && echo 0 || echo 1)"
  reset; : > "$tmp/no-att"; swept "$tmp/swept" 1
  check "fails when an old signed release lost its .att" \
    "$([ "$rc" -eq 1 ] && has '(arm64 of v1.2.0): no verifying cyclonedx attestation' && ! has 'of v1.1.0)' && echo 0 || echo 1)"

  # One registry and image from here: these cases are about which tags are
  # picked, and every extra reference costs a second of process spawns.
  RELEASE_REGISTRIES="reg.example.com/v/v"; RELEASE_IMAGES="backend"

  echo "case: swept window bounds and dedupe"
  reset; ATTEST_SWEPT_COUNT=1; swept "$tmp/swept" 1
  check "ATTEST_SWEPT_COUNT bounds the old releases verified in full, newest first; the rest are manifests only" \
    "$(has '== v1.2.0 (swept window: older than' && has '== v1.1.0 (older than 90 days, outside the swept window: manifests only)' && has '4 attestation(s) verified, 6 platform manifest(s) read' && has ':v1.1.0-arm64: per-arch tag present' && [ "$(headers v1.0.0)" -eq 0 ] && echo 0 || echo 1)"
  : > "$tmp/old-manifest-lost"; swept "$tmp/swept" 1
  check "a release outside the window that lost a platform manifest still fails" \
    "$([ "$rc" -eq 1 ] && has 'check-release-attestations: 1 failure(s).' && has 'backend:v1.1.0: index references a linux/arm64 platform manifest that is gone: reg.example.com/v/v/backend@sha256:dddd' && echo 0 || echo 1)"
  reset
  ATTEST_SWEPT_COUNT=3; ATTEST_SWEPT_DAYS=70; swept "$tmp/swept" 1
  check "ATTEST_SWEPT_DAYS moves the threshold" "$([ "$(headers v1.2.5)" -eq 1 ] && echo 0 || echo 1)"
  ATTEST_SWEPT_DAYS=90; swept "$tmp/swept" 3
  check "a tag among the newest is checked once, and still gets its per-arch report" \
    "$([ "$rc" -eq 0 ] && [ "$(headers v1.2.0)" -eq 1 ] && has ':v1.2.0-amd64: per-arch tag present' && echo 0 || echo 1)"
  ATTEST_BACKFILLED_TAGS="v1.1.0"; swept "$tmp/swept" 1
  check "an old backfilled release is verified in full with the main-or-tag identity" \
    "$([ "$rc" -eq 0 ] && has '== v1.1.0 (swept window, documented backfill' && has '6 attestation(s) verified' && grep -qF "$IDENTITY_BACKFILL" "$tmp/identity.log" && echo 0 || echo 1)"
  ATTEST_BACKFILLED_TAGS=""
  ATTEST_ACCEPTED_GAPS="reg.example.com/v/v/backend:v1.3.0"
  swept "$tmp/swept" 1
  check "old releases cannot stand in for newest ones that were all skipped" \
    "$([ "$rc" -eq 1 ] && has 'zero attestations were verified' && echo 0 || echo 1)"
  ATTEST_ACCEPTED_GAPS=""
  ATTEST_TAGS="v1.3.0"; rc=0
  out="$( cd "$tmp/swept" && run_checks 2>&1 )" || rc=$?
  check "explicit ATTEST_TAGS adds no swept window" \
    "$([ "$rc" -eq 0 ] && [ "$(headers v)" -eq 1 ] && ! has 'per-arch' && echo 0 || echo 1)"
  ATTEST_TAGS="v1.2.0"

  echo "case: per-arch tag lookups are information only"
  reset; : > "$tmp/arch-tag-gone"; swept "$tmp/swept" 1
  check "not found reads gone, and does not fail" \
    "$([ "$rc" -eq 0 ] && has ':v1.2.0-amd64: per-arch tag gone (not found)' && echo 0 || echo 1)"
  reset; : > "$tmp/arch-tag-error"; swept "$tmp/swept" 1
  check "any other lookup error reads unknown, never gone" \
    "$([ "$rc" -eq 0 ] && has 'state unknown, lookup failed: Error: dial tcp' && ! has 'tag gone' && echo 0 || echo 1)"

  echo "case: never-signed releases only"
  ( cd "$tmp/pre" && git init -q . )
  aged "$tmp/pre" unsigned 200 v1.1.0
  reset; : > "$tmp/no-sig"; : > "$tmp/no-att"; swept "$tmp/pre" 3
  check "passes without signatures and never calls cosign" \
    "$([ "$rc" -eq 0 ] && has '== v1.1.0 (swept window, never signed' && [ ! -e "$tmp/identity.log" ] && echo 0 || echo 1)"
  : > "$tmp/no-platform-manifest"; swept "$tmp/pre" 3
  check "fails when a platform manifest is gone" \
    "$([ "$rc" -eq 1 ] && has 'reg.example.com/v/v/backend:v1.1.0: index references a linux/arm64 platform manifest that is gone: reg.example.com/v/v/backend@sha256:bbbb' && echo 0 || echo 1)"

  echo "case: platform manifest gone while the index and signatures are fine"
  reset; : > "$tmp/no-platform-manifest"; run
  check "exits 1 and says the manifest is gone, not the signature" \
    "$([ "$rc" -eq 1 ] && has 'backend:v1.2.0: index references a linux/arm64 platform manifest that is gone' && ! has 'no verifying' && echo 0 || echo 1)"

  ATTEST_SWEPT_COUNT=0; swept "$tmp/pre" 3
  check "with no swept window, old manifests are still read and a lost one fails" \
    "$([ "$rc" -eq 1 ] && has 'outside the swept window: manifests only' && has 'platform manifest that is gone' && echo 0 || echo 1)"
  ATTEST_SWEPT_COUNT=3

  echo "case: platform manifest lookup errors are not reported as a deletion"
  reset; : > "$tmp/platform-manifest-error"; run
  check "a registry error fails as not readable, never as gone" \
    "$([ "$rc" -eq 1 ] && has 'backend:v1.2.0: linux/arm64 platform manifest not readable (registry error)' && has '503 Service Unavailable' && ! has 'that is gone' && echo 0 || echo 1)"
  reset; : > "$tmp/platform-manifest-404"; run
  check "a 404 reads as gone" \
    "$([ "$rc" -eq 1 ] && has 'platform manifest that is gone' && ! has '(registry error)' && echo 0 || echo 1)"

  echo "case: nothing old enough"
  reset; swept "$tmp/repo" 3
  check "prints the notice and passes" \
    "$([ "$rc" -eq 0 ] && has 'swept-release window: no multi-arch release older than 90 days' && echo 0 || echo 1)"
  ATTEST_SWEPT_DAYS="ninety"; run
  check "a non-numeric threshold is exit 2" "$([ "$rc" -eq 2 ] && echo 0 || echo 1)"
  ATTEST_SWEPT_DAYS=90

  echo "case: a release whose tag date cannot be read"
  ( cd "$tmp/undated" && git init -q . )
  commit_ci "$tmp/undated" signed
  # An annotated tag object with no tagger line has no creator date.
  ( cd "$tmp/undated" \
    && oid="$(printf 'object %s\ntype commit\ntag v1.0.0\n\nx\n' "$(git rev-parse HEAD)" | git hash-object -t tag -w --stdin --literally)" \
    && git update-ref refs/tags/v1.0.0 "$oid" )
  reset; swept "$tmp/undated" 3
  check "fails and names it, never skips it" \
    "$([ "$rc" -eq 1 ] && has 'v1.0.0: its tag date cannot be read' && echo 0 || echo 1)"

  RELEASE_REGISTRIES="reg.example.com/v/v ghcr.example/v/v"; RELEASE_IMAGES="backend frontend"

  check "the repo's own .gitlab-ci.yml still defines every ATTEST_MANIFEST_JOBS job" \
    "$(cfg="$(cat "$here/../.gitlab-ci.yml")"; r=0; for j in $ATTEST_MANIFEST_JOBS; do grep -qx "${j}:" <<<"$cfg" || r=1; done; echo "$r")"

  check "the repo's own .gitlab-ci.yml still defines every ATTEST_SIGNING_JOBS job" \
    "$(cfg="$(cat "$here/../.gitlab-ci.yml")"; r=0; for j in $ATTEST_SIGNING_JOBS; do grep -qx "${j}:" <<<"$cfg" || r=1; done; echo "$r")"

  echo "case: the real entry point's exit status (subprocess, stubs on PATH)"
  mkdir "$tmp/bin"; ln -s "$tmp/crane" "$tmp/bin/crane"; ln -s "$tmp/cosign" "$tmp/bin/cosign"
  entry() { # entry <env assignments...> — runs the script itself, not run_checks
    rc=0
    out="$(cd "$tmp/repo" && env -u CRANE -u COSIGN PATH="$tmp/bin:$PATH" "$@" bash "$here/check-release-attestations.sh" 2>&1)" || rc=$?
  }
  reset; entry RELEASE_REGISTRIES="reg.example.com/v/v" ATTEST_TAGS="v1.2.0"
  check "exits 0 when everything verifies" "$([ "$rc" -eq 0 ] && echo 0 || echo 1)"
  : > "$tmp/no-att"; entry RELEASE_REGISTRIES="reg.example.com/v/v" ATTEST_TAGS="v1.2.0"
  check "exits 1 on a verify failure" "$([ "$rc" -eq 1 ] && echo 0 || echo 1)"
  reset; entry RELEASE_REGISTRIES="" ATTEST_TAGS="v1.2.0"
  check "exits 2 with no registry" "$([ "$rc" -eq 2 ] && echo 0 || echo 1)"
  mkdir "$tmp/empty" && ( cd "$tmp/empty" && git init -q . )
  rc=0
  out="$(cd "$tmp/empty" && env -u ATTEST_TAGS -u CRANE -u COSIGN PATH="$tmp/bin:$PATH" RELEASE_REGISTRIES="reg.example.com/v/v" bash "$here/check-release-attestations.sh" 2>&1)" || rc=$?
  check "exits 2 with no tag" "$([ "$rc" -eq 2 ] && echo 0 || echo 1)"

  echo "case: regexps match the documented ones"
  doc="$here/../docs/administration/image-verification.md"
  check "tag-only identity is in image-verification.md" "$(grep -qF "IDENTITY='$IDENTITY_TAG'" "$doc" && echo 0 || echo 1)"
  check "backfill identity is in image-verification.md" "$(grep -qF "IDENTITY='$IDENTITY_BACKFILL'" "$doc" && echo 0 || echo 1)"

  echo
  if [ "$fail_n" -gt 0 ]; then
    echo "check-release-attestations.sh --self-test: $pass passed, $fail_n FAILED" >&2
    return 1
  fi
  echo "check-release-attestations.sh --self-test: $pass passed"
}

main() {
  if [ "${1:-}" = "--self-test" ]; then
    self_test
    exit $?
  fi
  local rc=0
  run_checks || rc=$?
  exit "$rc"
}

main "$@"
