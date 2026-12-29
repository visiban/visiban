#!/usr/bin/env bash
# scripts/check-chart-registry.sh — a release must never publish a Helm chart that
# overwrites a published one, hides its own pre-releases, or takes a bare
# `helm install` back to an older release (#1155, #3625).
#
# This release line carries the publish guard only. `main` also has a scheduled
# check of what a bare `helm install` resolves to; it reads the same registry, so
# it covers the charts this line publishes.
#
#   check-chart-registry.sh --candidate <version>
#       PUBLISH guard (helm-publish, before `helm push`). Refuses, in order:
#       - a STABLE chart version cut from a pre-release tag (CI_COMMIT_TAG
#         contains `-`, e.g. v1.3.0-beta.1): a plain `0.8.0` carrying beta
#         images outranks every `0.8.0-*` and becomes what a bare `helm install` resolves to. Unset CI_COMMIT_TAG
#         (a dry run) skips this one rule.
#       - a version that is ALREADY published. `helm push` overwrites the tag, so
#         a re-push silently changes what `--version <v>` installs for everyone
#         who pinned it, and leaves the old cosign signature pointing at a digest
#         the tag no longer names.
#       - a pre-release `X.Y.Z-*` when a stable `X.Y.Z` is already published:
#         the new chart could never outrank it. Publishing a pre-release AFTER
#         its stable is shadowing by definition, whereas the reverse order
#         (betas, then the stable) is the ordinary release path.
#       - a STABLE chart above the newest published one, when that one carries a
#         newer application than CI_COMMIT_TAG: a patch release on an older line
#         would then become what a bare `helm install` resolves to (#3625).
#         Unset CI_COMMIT_TAG skips this rule too.
#
#   check-chart-registry.sh --self-test
#       Proves the guard can still fail, in the job that runs it.
#
# ## Overrides (used by --self-test; also handy for a dry run)
#
# CHART_REPO           GHCR repository path            (visiban/charts/visiban)
# GHCR_HOST            registry host                   (ghcr.io)
# CHART_TAGS           whitespace-separated tag list; skips the network read
# CHART_APPVERSION_OF  command: prints the appVersion of the chart version in $1
# CI_COMMIT_TAG        the release tag (GitLab sets it)
#
# Exit codes:  0 publish it · 1 refused · 2 could not read the registry, or
# invocation error. A read failure is deliberately NOT exit 0: a guard that goes
# quiet when it cannot see is the failure it exists to end.

set -euo pipefail

CHART_REPO="${CHART_REPO:-visiban/charts/visiban}"
GHCR_HOST="${GHCR_HOST:-ghcr.io}"

STABLE_RE='^[0-9]+\.[0-9]+\.[0-9]+$'
PRE_RE='^([0-9]+\.[0-9]+\.[0-9]+)-[0-9A-Za-z.-]+$'

die() { echo "check-chart-registry: $*" >&2; exit 2; }

# The registry's tag list also carries cosign's `sha256-<digest>[.sig|.att]` tags;
# keep only chart versions.
list_versions() {
  local raw
  if [ "${CHART_TAGS+set}" = set ]; then
    raw="$(printf '%s\n' $CHART_TAGS)"
  else
    local token body
    token="$(curl -fsS --max-time 30 --retry 3 \
      "https://${GHCR_HOST}/token?scope=repository:${CHART_REPO}:pull" 2>/dev/null \
      | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')" || true
    [ -n "$token" ] || die "could not get an anonymous pull token from ${GHCR_HOST} for ${CHART_REPO}"
    body="$(curl -fsS --max-time 30 --retry 3 -H "Authorization: Bearer ${token}" \
      "https://${GHCR_HOST}/v2/${CHART_REPO}/tags/list?n=1000" 2>/dev/null)" \
      || die "could not read the tag list for ${GHCR_HOST}/${CHART_REPO}"
    raw="$(printf '%s' "$body" | sed -n 's/.*"tags":\[\([^]]*\)\].*/\1/p' | tr ',' '\n' | tr -d '"')"
  fi
  printf '%s\n' "$raw" | grep -E "${STABLE_RE}|${PRE_RE}" || true
}

# --- publish guard ----------------------------------------------------------
check_candidate() {
  local cand="$1" base="" versions stable tag="${CI_COMMIT_TAG:-}"
  if [[ "$cand" =~ $PRE_RE ]]; then
    base="${BASH_REMATCH[1]}"
  elif ! [[ "$cand" =~ $STABLE_RE ]]; then
    die "candidate '$cand' is not a valid chart version"
  fi
  # A pre-release tag must never publish a plain stable chart: that chart would
  # outrank the whole X.Y.Z-* line and carry pre-release images (#1155). Checked
  # before any registry read, so it holds even when the registry is unreadable.
  if [ -z "$base" ] && [[ "$tag" == *-* ]]; then
    echo "check-chart-registry: FAIL  refusing to publish stable chart $cand from pre-release tag $tag." >&2
    echo "A plain $cand outranks every $cand-* under semver and Helm skips pre-releases, so a bare" >&2
    echo "\`helm install oci://${GHCR_HOST}/${CHART_REPO}\` would resolve to this pre-release build." >&2
    echo "Publish it as $cand-${tag#*-} instead (helm package --version)." >&2
    return 1
  fi
  # Plain assignment, not `local x=$(…)` and not `list_versions | grep … || true`:
  # either would swallow list_versions' exit 2, and an unreadable registry would
  # read as "no stable version to shadow" — the gate failing open.
  versions="$(list_versions)"
  if grep -Fxq -- "$cand" <<<"$versions"; then
    echo "check-chart-registry: FAIL  refusing to publish $cand: it is already in ${GHCR_HOST}/${CHART_REPO}." >&2
    echo "\`helm push\` would overwrite it, silently changing what \`--version $cand\` installs for" >&2
    echo "everyone who pinned it. Bump \`version:\` in helm/visiban/Chart.yaml and re-run the job." >&2
    return 1
  fi
  if [ -z "$base" ] && [ -n "$tag" ]; then
    # Helm resolves a bare install to the highest stable chart, whatever application
    # version it carries, so an older line must publish below the newest one.
    local top top_app
    top="$(printf '%s\n' "$versions" | grep -E "$STABLE_RE" | sort -V | tail -n 1 || true)"
    if [ -n "$top" ] && [ "$(printf '%s\n' "$top" "$cand" | sort -V | tail -n 1)" = "$cand" ]; then
      top_app="$(app_version_of "$top")"
      [[ "$top_app" =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]] || die "chart $top has no readable appVersion ('$top_app')"
      if [ "$top_app" != "${tag#v}" ] && [ "$(printf '%s\n' "$top_app" "${tag#v}" | sort -V | tail -n 1)" = "$top_app" ]; then
        echo "check-chart-registry: FAIL  refusing to publish $cand for $tag: it would outrank chart $top, which carries the newer $top_app." >&2
        echo "A bare \`helm install oci://${GHCR_HOST}/${CHART_REPO}\` would move back to $tag. Set \`version:\` in" >&2
        echo "helm/visiban/Chart.yaml to an unpublished version below $top." >&2
        return 1
      fi
    fi
  fi
  if [ -z "$base" ]; then
    echo "check-chart-registry: OK  $cand is a stable version not yet published; nothing can shadow it."
    return 0
  fi
  stable="$(printf '%s\n' "$versions" | grep -Fx "$base" || true)"
  if [ -n "$stable" ]; then
    echo "check-chart-registry: FAIL  refusing to publish $cand: stable $base is already in ${GHCR_HOST}/${CHART_REPO}." >&2
    echo "Semver ranks $base above $cand, and Helm skips pre-releases unless --version is given, so an" >&2
    echo "operator running \`helm install oci://${GHCR_HOST}/${CHART_REPO}\` — with or without --devel —" >&2
    echo "would keep getting $base and never this chart." >&2
    echo "Remove chart $base from the registry (GitHub, visiban packages, charts/visiban) if it should not be there." >&2
    return 1
  fi
  echo "check-chart-registry: OK  $cand is not yet published and no stable $base in the registry shadows it."
}

app_version_of() {
  if [ -n "${CHART_APPVERSION_OF:-}" ]; then
    $CHART_APPVERSION_OF "$1"
    return
  fi
  local token manifest cfg
  token="$(curl -fsS --max-time 30 --retry 3 \
    "https://${GHCR_HOST}/token?scope=repository:${CHART_REPO}:pull" \
    | sed -n 's/.*"token":"\([^"]*\)".*/\1/p')" || die "could not get a pull token to read chart $1"
  manifest="$(curl -fsS --max-time 30 --retry 3 -H "Authorization: Bearer ${token}" \
    -H "Accept: application/vnd.oci.image.manifest.v1+json" \
    "https://${GHCR_HOST}/v2/${CHART_REPO}/manifests/$1" | tr -d '\n ')" \
    || die "could not read the manifest for chart $1"
  cfg="$(printf '%s' "$manifest" | sed -n 's/.*"config":{[^}]*"digest":"\(sha256:[a-f0-9]*\)".*/\1/p')"
  [ -n "$cfg" ] || die "chart $1 manifest has no config digest"
  curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --max-time 30 --retry 3 \
    -H "Authorization: Bearer ${token}" \
    "https://${GHCR_HOST}/v2/${CHART_REPO}/blobs/${cfg}" | tr -d '\n ' \
    | sed -n 's/.*"appVersion":"\([^"]*\)".*/\1/p'
}

# --- self-test --------------------------------------------------------------
self_test() {
  local fails=0 self
  self="${BASH_SOURCE[0]}"
  run() { # <env assignments…> -- <args…>; sets OUT and RC
    local envs=()
    while [ "$1" != "--" ]; do envs+=("$1"); shift; done; shift
    # A real tag pipeline runs this: its own tag must not reach the cases.
    set +e; OUT="$(env -u CI_COMMIT_TAG "${envs[@]}" bash "$self" "$@" 2>&1)"; RC=$?; set -e
  }
  expect() { # <desc> <expected rc> [fragment]
    local ok=1
    [ "$RC" -eq "$2" ] || ok=0
    if [ -n "${3:-}" ] && ! grep -qF -- "$3" <<<"$OUT"; then ok=0; fi
    if [ "$ok" -eq 1 ]; then echo "  ok    $1"; else echo "  FAIL  $1 (rc=$RC, wanted $2${3:+, output containing '$3'})"; echo "$OUT" | sed 's/^/        /'; fails=$((fails+1)); fi
  }
  echo "publish guard:"
  run CHART_TAGS="0.4.0 0.4.0-beta.2 0.4.0-beta.3 sha256-3aada.sig" -- --candidate 0.4.0-beta.4
  expect "the #1155 case: beta.4 refused while stable 0.4.0 is published" 1 "refusing to publish 0.4.0-beta.4"
  expect "  …and the message names the version to delete" 1 "Remove chart 0.4.0 from the registry"
  run CHART_TAGS="0.4.0-beta.2 0.4.0-beta.3" -- --candidate 0.4.0-beta.4
  expect "beta.4 accepted when no stable 0.4.0 exists" 0
  run CHART_TAGS="0.4.0-beta.2 0.4.0-beta.3" -- --candidate 0.4.0
  expect "the stable release itself is accepted after its betas" 0
  run CHART_TAGS="0.3.0 0.4.0-beta.1" -- --candidate 0.4.0-beta.2
  expect "an older stable line does not block a newer pre-release" 0
  run CHART_TAGS="0.4.0" -- --candidate 0.4.0-rc.1
  expect "an rc after its stable is refused too" 1 "refusing to publish 0.4.0-rc.1"
  run CHART_TAGS="" -- --candidate not-a-version
  expect "a malformed candidate is an invocation error, not a pass" 2
  run GHCR_HOST=127.0.0.1:9 -- --candidate 0.4.0-beta.4
  expect "an unreadable registry fails closed (exit 2), not open" 2 "could not"
  run CHART_TAGS="0.3.0" CI_COMMIT_TAG=v1.3.0-beta.1 -- --candidate 0.4.0
  expect "the #1155 root cause: a stable chart from a pre-release tag is refused" 1 "refusing to publish stable chart 0.4.0 from pre-release tag v1.3.0-beta.1"
  expect "  …and it names the suffixed version to publish instead" 1 "0.4.0-beta.1 instead"
  run GHCR_HOST=127.0.0.1:9 CI_COMMIT_TAG=v1.3.0-rc.1 -- --candidate 0.4.0
  expect "  …refused before any registry read (holds when GHCR is down)" 1 "from pre-release tag"
  run CHART_TAGS="0.3.0 0.4.0-beta.1" CI_COMMIT_TAG=v1.3.0-beta.2 -- --candidate 0.4.0-beta.2
  expect "a suffixed chart from a pre-release tag is accepted" 0
  local line_cmd; line_cmd="$(mktemp)"
  printf '%s\n' '#!/usr/bin/env bash' 'case "$1" in 0.3.0|0.7.0) echo 1.2.0 ;; 0.10.0) echo 1.4.0 ;; esac' > "$line_cmd"
  chmod +x "$line_cmd"
  run CHART_TAGS="0.3.0 0.9.0 0.10.0 0.11.0-beta.1" CHART_APPVERSION_OF="$line_cmd" CI_COMMIT_TAG=v1.3.1 -- --candidate 0.10.1
  expect "an older line's chart that would outrank the newest release's is refused" 1 "would outrank chart 0.10.0, which carries the newer 1.4.0"
  run CHART_TAGS="0.3.0 0.9.0 0.10.0 0.11.0-beta.1" CHART_APPVERSION_OF="$line_cmd" CI_COMMIT_TAG=v1.3.1 -- --candidate 0.9.1
  expect "an older line's chart below the newest release's is accepted" 0
  run CHART_TAGS="0.3.0 0.9.0 0.10.0" CHART_APPVERSION_OF="$line_cmd" CI_COMMIT_TAG=v1.4.1 -- --candidate 0.10.1
  expect "a patch of the newest line may outrank it" 0
  run CHART_TAGS="0.10.0" CHART_APPVERSION_OF="$line_cmd" CI_COMMIT_TAG=v1.10.0 -- --candidate 0.11.0
  expect "application versions compare as numbers (1.10.0 is above 1.4.0)" 0
  run CHART_TAGS="0.5.0" CHART_APPVERSION_OF="$line_cmd" CI_COMMIT_TAG=v1.4.1 -- --candidate 0.6.0
  expect "a newest chart with no readable appVersion fails closed" 2 "no readable appVersion"
  run CHART_TAGS="0.6.0 0.7.0 0.8.0-alpha.4" CHART_APPVERSION_OF="$line_cmd" CI_COMMIT_TAG=v1.2.1 -- --candidate 0.7.1
  expect "a patch of the newest stable line is accepted beside a newer pre-release" 0
  run GHCR_HOST=127.0.0.1:9 CI_COMMIT_TAG=v1.2.1 -- --candidate 0.7.1
  expect "an unreadable registry fails closed for a stable chart too" 2 "could not"
  run CHART_TAGS="0.3.0 0.4.0-beta.1" CHART_APPVERSION_OF="$line_cmd" CI_COMMIT_TAG=v1.3.0 -- --candidate 0.4.0
  expect "a stable chart from a stable tag is accepted" 0
  run CHART_TAGS="0.3.0 0.4.0" CI_COMMIT_TAG=v1.3.1 -- --candidate 0.4.0
  expect "an already-published stable version is refused (no overwrite)" 1 "already in"
  run CHART_TAGS="0.4.0-beta.1 0.4.0-beta.2" -- --candidate 0.4.0-beta.2
  expect "an already-published pre-release version is refused (no overwrite)" 1 "already in"

  rm -f "$line_cmd"
  echo
  if [ "$fails" -gt 0 ]; then echo "SELF-TEST FAILED: $fails case(s)."; return 1; fi
  echo "SELF-TEST OK: the publish guard fails when it should."
}

case "${1:-}" in
  --self-test) self_test ;;
  --candidate) [ -n "${2:-}" ] || die "--candidate needs a chart version"; check_candidate "$2" ;;
  *) die "usage: check-chart-registry.sh --candidate <chart version> | --self-test" ;;
esac
