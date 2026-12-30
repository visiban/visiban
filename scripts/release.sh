#!/usr/bin/env bash
# Usage: ./scripts/release.sh [-y|--yes] [--summary-file <path>] <version>
# Example: ./scripts/release.sh 0.2.0-beta.1
#
# A patch on a release line, from its last tag: ./scripts/release.sh --line X.Y [stage]
# The stages are in scripts/release-line.sh.
set -euo pipefail

# sed_inplace <expr> <file> -- portable in-place edit (#1539). BSD sed needs `-i ''`
# while GNU sed and busybox read the '' as the script, so use the `-i.bak` form that
# both accept and remove the backup ourselves. Output is identical to `sed -i`.
sed_inplace() {
  sed -i.bak "$1" "$2" && rm -f "$2.bak"
}

# ─── CHANGELOG rotation ──────────────────────────────────────────────────────
#
# rotate_changelog <file> <version> <date>  — writes the rotated file to stdout.
#
# ONE pass, not a `sed` rename followed by an `awk` prepend. The two-step version
# renamed the `## [Unreleased]` heading in place and then wrote a fresh
# `## [Unreleased]` + `---` above it — but the `---` divider that had been sitting
# UNDER the old Unreleased heading did not move, so it landed between the newly
# released heading and its first entry (or, on an empty Unreleased, immediately
# above the next heading with nothing between). It reproduces itself at every
# subsequent release and is invisible in review because the result is still
# valid markdown — see the cleanup in CHANGELOG.md's 1.0.0 and 1.1.0 sections.
rotate_changelog() {
  awk -v version="$2" -v date="$3" '
    # Rename the Unreleased heading to this version and emit a fresh Unreleased
    # block above it, then swallow the separator that belonged to the OLD
    # Unreleased block: blank lines and at most one `---` immediately after the
    # heading we just renamed.
    /^## \[Unreleased\]/ && !seen {
      print "## [Unreleased]"
      print ""
      print "---"
      print ""
      print "## [" version "] — " date
      seen = 1
      eating = 1
      next
    }
    eating && /^[[:space:]]*$/     { next }
    eating && /^---[[:space:]]*$/  { eating = 0; next }
    eating                         { eating = 0; print "" }
    { print }
  ' "$1"
}

# ─── Already-published guard ─────────────────────────────────────────────────
#
# refuse_if_published <remote> <tag>  — returns 1 (with a message) when the tag
# already exists on <remote>.
#
# The local `git tag` check below only sees tags this clone has fetched. A tag
# another machine or session already pushed is otherwise discovered only when
# the publish job fails after the tag is pushed — which is also the moment the
# milestone was just closed. An unreachable remote fails closed rather than
# silently proceeding as if the tag were absent.
refuse_if_published() {
  local remote="$1" tag="$2" listing
  if ! listing="$(git ls-remote --tags "$remote" "refs/tags/${tag}" 2>/dev/null)"; then
    echo "Error: could not list tags on ${remote} — check connectivity before releasing" >&2
    return 1
  elif [[ -n "$listing" ]]; then
    echo "Error: tag ${tag} already exists on ${remote}" >&2
    return 1
  fi
}

_RELEASE_SELFTEST=0   # assigned, not inherited; the --self-test block sets it to 1

# ─── security::deferred pre-tag gate (#1520) ─────────────────────────────────
#
# check_security_deferred_clear — returns 1 when ANY open `security::deferred`
# issue, in ANY milestone, lacks a valid unexpired accepted-risk note.
#
# /pre-release full runs about a sprint before the tag, so a deferral filed since
# then was never checked; this re-runs the same query immediately before tagging.
# All milestones, not just this release's: the unfixed gap is in `main` and ships
# whichever milestone the issue sits on (see docs/maintainers/security-deferred-label.md).
#
# Unlike check_latest_not_drifted this FAILS CLOSED: an API/auth/network error blocks,
# because no later job backstops it and "could not check" must never read as "clean".
# RELEASE_SKIP_SECURITY_DEFERRED_CHECK=1 bypasses it deliberately (note it inline).
# Scope (maintainer decision): GA tags only. The caller invokes this only when the tag is
# stable; pre-releases (alpha/beta/rc) are not gated, and `/pre-release full` still runs it.
check_security_deferred_clear() {
  local script; script="$(dirname "$0")/check-security-deferred.sh"
  # Test-only override: honored solely under --self-test (_RELEASE_SELFTEST is assigned below,
  # never inherited), so a stray exported SECURITY_DEFERRED_SCRIPT cannot neuter the gate.
  [[ "$_RELEASE_SELFTEST" == 1 ]] && script="${SECURITY_DEFERRED_SCRIPT:-$script}"
  if [[ "${RELEASE_SKIP_SECURITY_DEFERRED_CHECK:-}" == "1" ]]; then
    echo "WARN: RELEASE_SKIP_SECURITY_DEFERRED_CHECK=1 — skipping the security::deferred gate." >&2
    # Leave a trace of what is being shipped past: list open issues to stderr, ignoring the
    # result. Never changes the outcome of the bypass.
    bash "$script" >&2 2>&1 || true
    return 0
  fi
  if ! bash "$script"; then
    echo "Error: open security::deferred issue(s) without a valid accepted-risk note, or the check could not run." >&2
    echo "       Fix or close them, or add an accepted-risk note (docs/maintainers/security-deferred-label.md)." >&2
    return 1
  fi
}

# security_deferred_gate_for_tag <stable:true|false> <tag> — applies the gate to GA tags only.
security_deferred_gate_for_tag() {
  if [[ "$1" == "true" ]]; then
    check_security_deferred_clear
  else
    echo "Note: $2 is a pre-release; skipping the security::deferred gate (GA tags only; /pre-release full still runs it)." >&2
  fi
}

# ─── Chart version pre-flight (#2375) ────────────────────────────────────────
#
# chart_version_for_tag <tag> <Chart.yaml> — prints the chart version the tag
# pipeline's `helm-publish` WILL publish. Mirrors that job's computation in
# .gitlab-ci.yml exactly: Chart.yaml's top-level `version:` for a stable tag,
# `<version>-<pre-release>` (everything after the first `-` of the tag) for a
# pre-release tag (v1.3.0-beta.1 -> 0.8.0-beta.1). Returns 1 when Chart.yaml has
# no readable top-level version.
chart_version_for_tag() {
  local tag="$1" base
  base="$(awk '/^version:/{print $2; exit}' "$2" 2>/dev/null | tr -d '"')"
  [[ -n "$base" ]] || return 1
  case "$tag" in
    *-*) printf '%s\n' "${base}-${tag#*-}" ;;
    *)   printf '%s\n' "$base" ;;
  esac
}

# check_chart_version_free <tag> — returns 1 when the chart version helm-publish
# would push is already in GHCR, BEFORE anything is tagged or pushed.
#
# helm-publish refuses an existing chart version (`helm push` would overwrite it
# under everyone who pinned it, #1155), but it runs after the images are already
# published. Chart.yaml's `version:` is bumped by hand (#1194), so a patch
# release with no chart change would fail there, late. This runs the SAME guard
# helm-publish runs (scripts/check-chart-registry.sh --candidate), with
# CI_COMMIT_TAG set the way the job sets it, so the two cannot disagree.
#
# FAILS CLOSED like check_security_deferred_clear: an unreadable registry blocks,
# because the tag pipeline would only discover the problem after publishing.
# RELEASE_SKIP_CHART_VERSION_CHECK=1 bypasses it deliberately (note it inline).
check_chart_version_free() {
  local tag="$1" cand rc=0 out
  local script; script="$(dirname "$0")/check-chart-registry.sh"
  local chart="helm/visiban/Chart.yaml"
  # Test-only overrides: honored solely under --self-test (_RELEASE_SELFTEST is
  # assigned below, never inherited), so a stray exported variable cannot neuter
  # the gate. The child script has its own override env vars (CHART_TAGS skips the
  # registry read entirely), so the call below scrubs every one of them: an
  # operator's exported CHART_TAGS must not turn this pre-flight into a no-op.
  if [[ "$_RELEASE_SELFTEST" == 1 ]]; then
    script="${CHART_REGISTRY_SCRIPT:-$script}"
    chart="${CHART_YAML:-$chart}"
  fi
  if [[ "${RELEASE_SKIP_CHART_VERSION_CHECK:-}" == "1" ]]; then
    echo "WARN: RELEASE_SKIP_CHART_VERSION_CHECK=1 — skipping the chart version pre-flight; helm-publish may refuse ${tag} after its images are published." >&2
    return 0
  fi
  if ! cand="$(chart_version_for_tag "$tag" "$chart")"; then
    echo "Error: could not read the chart version from ${chart}; refusing to cut ${tag} without knowing what helm-publish will push." >&2
    return 1
  fi
  out="$(env -u CHART_TAGS -u GHCR_HOST -u CHART_REPO -u CHART_IMAGE_PROBE \
    -u CHART_APPVERSION_OF -u CHART_MANIFEST_STATUS_OF -u CHART_DIGEST_OF \
    -u CHART_COSIGN -u CHART_DEFAULT_IMAGES -u IMAGE_REGISTRY \
    -u CHART_SIGN_IDENTITY_REGEXP -u CHART_SIGN_ISSUER \
    CI_COMMIT_TAG="$tag" bash "$script" --candidate "$cand" 2>&1)" || rc=$?
  if [[ $rc -eq 0 ]]; then
    echo "Chart version pre-flight: OK (helm-publish would push chart ${cand}; it is not in the registry)."
    return 0
  fi
  sed 's/^/  /' <<<"$out" >&2
  if [[ $rc -eq 1 ]]; then
    echo "Error: helm-publish would refuse chart version ${cand} for ${tag}. Bump \`version:\` in helm/visiban/Chart.yaml (via a merged MR), then re-run this release. To cut anyway: RELEASE_SKIP_CHART_VERSION_CHECK=1." >&2
  else
    echo "Error: could not read the chart registry (exit ${rc}); failing closed rather than tagging blind. Retry, or bypass deliberately with RELEASE_SKIP_CHART_VERSION_CHECK=1." >&2
  fi
  return 1
}

# ─── Idempotent release-MR merge + merge-commit SHA (#1821) ──────────────────
#
# mr_api_field <mr-num> <field> — prints one top-level field of the MR's API
# object ('' when absent/null or the API call fails). Callers decide what an
# empty answer means; this never aborts under `set -e`.
mr_api_field() {
  glab api "projects/:id/merge_requests/$1" 2>/dev/null \
    | python3 -c "import json,sys; v=json.load(sys.stdin).get('$2'); print('' if v is None else v)" 2>/dev/null || true
}

# merge_release_mr <mr-num> — merges the release MR unless something else already did.
#
# GitLab auto-merge on the release MR (or a human) can merge it the moment its
# pipeline goes green, before this script reaches `glab mr merge`. That call then
# exits non-zero on an already-merged MR and `set -e` used to kill the script before
# the main-pipeline gate, the tag and the GitLab release (v1.2.0-beta.1, beta.3).
# So read the state first, and on a merge failure re-read it (the merge can land
# between our read and our call). Only "still not merged" stays fatal.
merge_release_mr() {
  local mr="$1" state
  state="$(mr_api_field "$mr" state)"
  if [[ "$state" == "merged" ]]; then
    echo "MR !${mr} already merged (e.g. by auto-merge); continuing."
    return 0
  fi
  if glab mr merge "$mr" --yes; then
    return 0
  fi
  state="$(mr_api_field "$mr" state)"
  if [[ "$state" == "merged" ]]; then
    echo "MR !${mr} was merged while we were merging it (e.g. by auto-merge); continuing."
    return 0
  fi
  echo "Error: 'glab mr merge ${mr}' failed and MR !${mr} is not merged (state: '${state:-unknown}'). Merge manually, then tag." >&2
  return 1
}

# resolve_mr_merge_sha <mr-num> — prints the commit the MR produced on main.
#
# Not `git rev-parse HEAD` after `git pull`: if anything else landed on main
# between the merge and the pull, HEAD is a later commit and we would gate and
# tag the wrong one. Uses merge_commit_sha, falling back to squash_commit_sha
# (squash/fast-forward projects leave merge_commit_sha empty). Fails closed when
# neither is set or the commit is not in the local checkout's history.
resolve_mr_merge_sha() {
  local mr="$1" sha="" attempt delay=5
  # Test-only: honored solely under --self-test (same gating as SECURITY_DEFERRED_SCRIPT).
  [[ "$_RELEASE_SELFTEST" == 1 ]] && delay="${MR_SHA_RETRY_SLEEP:-$delay}"
  # state=merged can be visible a moment before GitLab populates the SHA fields; failing
  # closed there would leave the release half-done (merged, untagged). Retry the lookup only
  # for the missing-SHA case; the local-history check below stays immediately fatal.
  for attempt in 1 2 3 4 5; do
    sha="$(mr_api_field "$mr" merge_commit_sha)"
    [[ -n "$sha" ]] || sha="$(mr_api_field "$mr" squash_commit_sha)"
    [[ -n "$sha" ]] && break
    [[ $attempt -lt 5 ]] && sleep "$delay"
  done
  if [[ -z "$sha" ]]; then
    echo "Error: could not determine MR !${mr}'s merge commit (no merge_commit_sha or squash_commit_sha after 5 attempts). Refusing to tag an unverified commit." >&2
    return 1
  fi
  if ! git merge-base --is-ancestor "$sha" HEAD 2>/dev/null; then
    echo "Error: MR !${mr}'s merge commit ${sha:0:8} is not in local main's history. Fetch/pull and re-check before tagging." >&2
    return 1
  fi
  echo "$sha"
}

# ─── Pipeline waits (#2992) ──────────────────────────────────────────────────
#
# The script waits twice: for the release MR's pipeline before merging, and for
# main's own pipeline at the merge commit before tagging. Those waits used to
# be a fixed 30 and 15 minutes; a pipeline takes about 30 now, so the
# v1.3.0-alpha.2 cut gave up with the MR merged and no tag. One setting covers
# both; its default matches the tag pipeline's own guard
# (MAIN_PIPELINE_GUARD_TIMEOUT_SECONDS in scripts/wait-for-main-pipeline.py).
PIPELINE_DEFAULT_TIMEOUT=2700
PIPELINE_POLL_SECONDS=10

# resolve_pipeline_timeout — prints each wait, in seconds, from
# RELEASE_PIPELINE_TIMEOUT (default 2700). Refuses anything but a positive
# whole number, so a typo stops the cut before the release branch exists rather
# than turning into a zero-length wait after the MR has merged.
resolve_pipeline_timeout() {
  local v="${RELEASE_PIPELINE_TIMEOUT:-$PIPELINE_DEFAULT_TIMEOUT}"
  # At most 6 digits before the arithmetic, so a huge value cannot overflow into a
  # negative poll count (an instant "timeout" after the merge); capped at 24 hours.
  if ! [[ "$v" =~ ^[0-9]{1,6}$ ]] || (( 10#$v == 0 || 10#$v > 86400 )); then
    echo "Error: RELEASE_PIPELINE_TIMEOUT must be a whole number of seconds from 1 to 86400 (got '$v')." >&2
    return 1
  fi
  echo "$((10#$v))"
}

# print_finish_by_hand <tag> <merge-sha> <notes-file> <stable:true|false>
# The release MR is already merged when the main-pipeline wait gives up, so the
# only thing left is what this script does after it. Prints those steps exactly.
print_finish_by_hand() {
  echo "The release MR is merged; nothing is tagged. Once main's pipeline at ${2:0:8} is green" >&2
  echo "(apart from an exit-3 'pages', which is expected on a release merge commit), finish by hand:" >&2
  echo "  git tag $1 $2 && git push origin $1" >&2
  echo "  glab release create $1 --name $1 --notes-file $3" >&2
  if [[ "$4" == "true" ]]; then
    local ms="${1#v}"; ms="${ms%.*}"
    echo "  scripts/close-milestone-issues.sh \"$ms\"" >&2
  fi
}

# ─── :latest drift guard ─────────────────────────────────────────────────────
#
# check_latest_not_drifted — returns 1 (with the repair commands) when :latest
# on a registry does not point at the newest STABLE release.
#
# Runs scripts/check-latest-tag-stability.sh read-only before anything is
# branched or tagged. That check also runs in the tag pipeline, but there it
# fails *after* the tag is pushed — the one moment nothing can be undone
# cheaply — and it flags drift that predates the tag (v1.2.0-alpha.4's red
# pipeline was GitLab :latest left on a pre-release by earlier alphas, not
# anything alpha.4 did). Catching it here makes the cut stop first.
#
# Only a real MISMATCH blocks. A probe failure (no crane/docker, no network,
# no registry login) warns and continues: the tag pipeline's check is the
# backstop, and an unreachable registry must not make a release impossible.
# RELEASE_SKIP_LATEST_CHECK=1 bypasses it deliberately.
check_latest_not_drifted() {
  local script="${LATEST_CHECK_SCRIPT:-$(dirname "$0")/check-latest-tag-stability.sh}"
  local out rc=0 probe="" made_probe=""
  if [[ "${RELEASE_SKIP_LATEST_CHECK:-}" == "1" ]]; then
    echo "WARN: RELEASE_SKIP_LATEST_CHECK=1 — skipping the :latest drift guard." >&2
    return 0
  fi
  if [[ -z "${DIGEST_PROBE:-}" ]] && ! command -v crane >/dev/null 2>&1; then
    if command -v docker >/dev/null 2>&1 && docker buildx version >/dev/null 2>&1; then
      probe="$(mktemp)"; made_probe=1
      printf '%s\n' '#!/usr/bin/env bash' \
        'docker buildx imagetools inspect "$1" 2>/dev/null | sed -n "s/^Digest:[[:space:]]*//p" | sed -n 1p | grep .' > "$probe"
      chmod +x "$probe"
    else
      echo "WARN: neither crane nor docker buildx is available — skipping the :latest drift guard; the tag pipeline's latest-tag-stability-check is the backstop." >&2
      return 0
    fi
  fi
  out="$(RELEASE_REGISTRIES="${RELEASE_REGISTRIES-registry.gitlab.com/visiban/visiban ghcr.io/visiban/visiban}" \
         DIGEST_PROBE="${DIGEST_PROBE:-$probe}" bash "$script" 2>&1)" || rc=$?
  [[ -n "$made_probe" ]] && rm -f "$probe"
  if [[ $rc -eq 0 ]]; then
    echo ":latest drift guard: OK (:latest tracks the newest stable release on every registry)."
    return 0
  fi
  if grep -q 'MISMATCH' <<<"$out"; then
    echo "Error: :latest has drifted off the newest stable release — fix it BEFORE cutting a release," >&2
    echo "otherwise the tag pipeline's latest-tag-stability-check fails red. Details:" >&2
    sed 's/^/  /' <<<"$out" >&2
    echo "Repair needs registry write access and no rebuild — run the 'docker buildx imagetools create' command printed above for each MISMATCH, then re-run this release. To cut anyway: RELEASE_SKIP_LATEST_CHECK=1." >&2
    return 1
  fi
  echo "WARN: could not verify :latest (check exited ${rc}, no MISMATCH reported) — continuing; the tag pipeline's latest-tag-stability-check is the backstop." >&2
  sed 's/^/  /' <<<"$out" >&2
  return 0
}

# ─── Helm chart tag pin ──────────────────────────────────────────────────────
#
# pin_helm_tags <file> <tag> — writes the rewritten file to stdout.
#
# Only rewrites a `tag:` line when it is the first one encountered after a
# `repository: ghcr.io/visiban/visiban/backend` or `.../frontend` line — the
# bundled Valkey and the `helm test` curl probe image also have `tag:` lines
# at the same indentation and must never be touched (#1254).
pin_helm_tags() {
  awk -v tag="$2" '
    /repository: ghcr\.io\/visiban\/visiban\/(backend|frontend)/ { pin=1 }
    pin && /^    tag: / { sub(/tag: .*/, "tag: \"" tag "\""); pin=0 }
    { print }
  ' "$1"
}

# docs_patch_slug <version> — prints vX.Y for a GA patch release (X.Y.Z, Z > 0),
# nothing otherwise (#2019).
docs_patch_slug() {
  if grep -Eq '^[0-9]+\.[0-9]+\.[1-9][0-9]*$' <<<"$1"; then printf 'v%s' "${1%.*}"; fi
}

# pin_docs_snapshot <snapshot-dir> <tag> — re-pins the release tag in an archived
# docs version's snapshot (#2019). A patch release does not cut a version, but
# `/` and `/vX.Y/` are built from the vX.Y snapshot, so its install pins must
# name the patch: APP_VERSION on the installation page (also re-pinned in docs/
# on every release), and the `--set ...image.tag=` pins that the Kubernetes and
# zero-downtime upgrade pages up to v1.2 carry. Neither page in docs/ has those now
# (#3387), so on a snapshot of the newer pages the image.tag seds change nothing.
# Prints each file it rewrote, for `git add`.
pin_docs_snapshot() {
  local dir="$1/getting-started" f
  for f in "$dir/installation.md" "$dir/installation.mdx"; do
    [ -f "$f" ] || continue
    sed_inplace "s|^APP_VERSION=.*|APP_VERSION=$2|" "$f"; printf '%s\n' "$f"
  done
  for f in "$dir/kubernetes.md" "$dir/kubernetes.mdx" "$1"/administration/zero-downtime-upgrade.{md,mdx}; do
    [ -f "$f" ] || continue
    sed_inplace "s|backend\.image\.tag=v[^ ]*|backend.image.tag=$2|" "$f"
    sed_inplace "s|frontend\.image\.tag=v[^ ]*|frontend.image.tag=$2|" "$f"; printf '%s\n' "$f"
  done
}

# bump_chart_app_version <file> <version> — writes the rewritten file to stdout.
#
# Only the top-level `appVersion:` line is rewritten. The chart's own
# `version:` field (its packaging semver) is deliberately untouched here — it
# is bumped independently, on changes to the chart templates themselves, not
# on every app release. Anchored to column 0 so a same-named field nested
# under a `dependencies:` entry (none currently exists, but nothing prevents
# one) can never be mistaken for the top-level field (#1268).
bump_chart_app_version() {
  awk -v version="$2" '
    /^appVersion: / { sub(/appVersion: .*/, "appVersion: \"" version "\"") }
    { print }
  ' "$1"
}

# rc_banner_is_current <file> <version> — true if <file> carries the RC banner
# for exactly <version>, in the bolded, full-version form the script's own
# writer blocks (both the first-RC-of-cycle awk block and the subsequent-RC
# sed, above) actually produce. A bare "rc.N is the current..." substring
# never appears in the real file (#1263) — this function is the single source
# of truth both the live check and its self-test call, so a regression of one
# can't hide behind an out-of-sync copy in the other.
rc_banner_is_current() {
  grep -qF "**${2}** is the current stable release candidate" "$1"
}

# dev_banner_is_current <file> <version> — same role as rc_banner_is_current,
# for the alpha/beta stage's own (more cautious) banner wording (#1265). Kept
# as a separate function/phrase rather than reusing the RC one: an alpha/beta
# is deliberately never called "the current release candidate".
dev_banner_is_current() {
  grep -qF "**${2}** is a pre-release development build" "$1"
}

# ─── Roll-up release summary (#1995) ─────────────────────────────────────────
#
# A stable release's notes must say what changed since the last real release,
# not just since the last tag: after an alpha/beta/rc series, [Unreleased]
# holds only the fragments merged since the final rc. The /release skill
# drafts and gets approval for a roll-up summary (see its Step 1c) and hands it
# to this script as a file (--summary-file <path> or RELEASE_SUMMARY_FILE).
# The script does not write the summary; it only refuses to ship without one
# where one is mandatory, and puts the approved text ahead of the assembled
# fragment notes in both the dated CHANGELOG section and the Release body.
#
# resolve_release_summary <version> <summary-file-or-empty>
#   Prints the summary to stdout; returns 1 (message on stderr) when:
#   - a file is given for a pre-release (alpha/beta/rc notes are per-tag),
#   - a file is given but missing, unreadable or blank (never ship silently
#     without a summary the operator thought they were attaching),
#   - no file is given for a stable X.Y.0 (a minor/major feature release),
#     unless RELEASE_SKIP_SUMMARY=1. Stable patch releases (X.Y.Z, Z>0) and
#     pre-releases with no file print nothing and behave exactly as before.
#   A patch that shipped features can still opt in by passing a file.
resolve_release_summary() {
  local version="$1" file="${2:-}" text
  local is_pre=false needs=false
  [[ "$version" == *-* ]] && is_pre=true
  if [[ "$is_pre" == false && "$version" =~ ^[0-9]+\.[0-9]+\.0$ ]]; then needs=true; fi

  if [[ -n "$file" ]]; then
    if [[ "$is_pre" == true ]]; then
      echo "Error: a roll-up summary is only for stable releases; ${version} is a pre-release (its notes cover what is new since the previous tag). Drop --summary-file / RELEASE_SUMMARY_FILE." >&2
      return 1
    fi
    if [[ ! -r "$file" || ! -f "$file" ]]; then
      echo "Error: summary file '${file}' does not exist or is not readable." >&2
      return 1
    fi
    text="$(cat "$file")"
    if [[ -z "$(printf '%s' "$text" | tr -d '[:space:]')" ]]; then
      echo "Error: summary file '${file}' is empty. Write the approved roll-up summary into it (see the /release skill, Step 1c)." >&2
      return 1
    fi
    # A line shaped like a CHANGELOG version heading would end the dated
    # section early in every extractor (release.sh and the github-release job).
    if grep -qE '^## \[' <<<"$text"; then
      echo "Error: summary file '${file}' has a line starting with '## [' — that reads as a CHANGELOG version heading and would truncate the release notes. Use ### or bold headings." >&2
      return 1
    fi
    # A '---' divider line is dropped by the github-release extractor but kept
    # in the CHANGELOG and GitLab bodies, so the bodies would differ.
    if grep -qE '^---[[:space:]]*$' <<<"$text"; then
      echo "Error: summary file '${file}' has a '---' line; the release tooling strips those from some bodies and not others. Remove it (use a blank line or a bold heading instead)." >&2
      return 1
    fi
    # A bare <placeholder> is read as HTML by GitLab and hides the rest of the
    # Release body (#2991). Fragments are checked in CI; the summary never is.
    if ! bash "$(dirname "${BASH_SOURCE[0]}")/check-changelog-markup.sh" "$file" >&2; then
      echo "Error: summary file '${file}' has a bare HTML tag (above); wrap it in backticks." >&2
      return 1
    fi
    printf '%s\n' "$text"
    return 0
  fi

  if [[ "$needs" == true && "${RELEASE_SKIP_SUMMARY:-}" != "1" ]]; then
    echo "Error: ${version} is a stable feature release and needs a roll-up summary of everything since the last non-bug-fix stable release. Pass --summary-file <path> (or RELEASE_SUMMARY_FILE) with the approved summary; RELEASE_SKIP_SUMMARY=1 bypasses this deliberately." >&2
    return 1
  fi
  if [[ "$needs" == true ]]; then
    echo "WARN: RELEASE_SKIP_SUMMARY=1 — shipping ${version} without a roll-up summary." >&2
  fi
  return 0
}

# combine_release_notes <summary> <notes> — the Release body / confirmation
# text: summary first, then the assembled fragment notes. With no summary the
# notes pass through untouched.
combine_release_notes() {
  if [[ -z "$1" ]]; then
    printf '%s\n' "$2"
  else
    printf '%s\n\n%s\n' "$1" "$2"
  fi
}

# insert_release_summary <changelog> <version> <summary> — writes to stdout the
# rotated changelog with <summary> opening the dated [<version>] section,
# ahead of its ### categories. A no-op copy when <summary> is empty.
insert_release_summary() {
  if [[ -z "$3" ]]; then cat "$1"; return 0; fi
  SUMMARY_TEXT="$3" awk -v version="$2" '
    { print }
    !done && index($0, "## [" version "] — ") == 1 {
      print ""
      print ENVIRON["SUMMARY_TEXT"]
      done = 1
    }
  ' "$1"
}

# rotate_changelog_with_summary <file> <version> <date> <summary> — the rotated
# changelog with the summary (if any) opening the dated section; stdout.
# The release main flow calls this one function, so a self-test of it plus a
# check that the main flow calls it pins the wiring (#1995).
rotate_changelog_with_summary() {
  local f="$1" version="$2" date="$3" summary="$4" rot
  rot="$(mktemp)"
  rotate_changelog "$f" "$version" "$date" > "$rot"
  insert_release_summary "$rot" "$version" "$summary"
  rm -f "$rot"
}

# release_body_is_empty <summary> <notes> — true when there is nothing to ship.
# A non-empty summary is enough: the normal rc -> GA cut has no fragments since
# the last rc, and its roll-up summary is the whole release text (#1995).
release_body_is_empty() {
  [[ -z "$(printf '%s' "$1$2" | tr -d '[:space:]')" ]]
}

# close_milestone_issues_or_warn <milestone> <script> — run the milestone-closing
# script. The tag is already pushed by the time this runs, so a failure must not
# abort the release, but it must not pass silently either (#1904): the script exits
# nonzero on any glab failure, and we surface that with the manual re-run command.
close_milestone_issues_or_warn() {
  if ! "$2" "$1"; then
    echo "WARNING: could not close all issues in milestone '$1'." >&2
    echo "         Re-run: scripts/close-milestone-issues.sh \"$1\"" >&2
  fi
  return 0
}

# write_release_notes_file <body> <path> — the file glab release create reads.
write_release_notes_file() {
  if [[ -z "$1" ]]; then
    echo "See CHANGELOG.md for details." > "$2"
  else
    printf '%s\n' "$1" > "$2"
  fi
}

# confirm_release_notes <notes>
#
# Shows the release body about to ship — the roll-up summary (if one was
# given, #1995) followed by the notes extracted verbatim from CHANGELOG.md's
# [Unreleased] section — and gates on human approval before
# the release branch carries any further edit. Mirrors the release-summary
# gate in TruePPM's scripts/release.sh (release-default-summary.py): getting
# the version number right says nothing about whether the prose describing
# it is still correct — a stale bullet, a fragment filed under the wrong
# category, or an empty [Unreleased] all used to ship silently to
# CHANGELOG.md and the GitLab Release page.
#
# Enter accepts; anything else (including 'q'/'n') aborts. This function only
# reads and prints — the caller owns cleaning up the release branch on abort.
# RELEASE_ASSUME_YES=1 / -y accepts non-interactively (the /release skill
# sets this after the user has already approved the notes in chat); a
# non-TTY run without it fails closed rather than shipping unreviewed notes.
confirm_release_notes() {
  local notes="$1"

  if [[ "$ASSUME_YES" == true ]]; then
    echo "Release notes confirmed via --yes." >&2
    return 0
  fi

  if [[ ! -t 0 ]]; then
    echo "Error: no TTY to confirm release notes. Re-run with -y/--yes (or RELEASE_ASSUME_YES=1) to accept them non-interactively — normally only after showing them to the user and getting approval first." >&2
    return 1
  fi

  {
    echo ""
    echo "Release notes for ${TAG} (ship in CHANGELOG.md's [${VERSION}] section and the GitLab Release page):"
    echo "--------------------------------------------------------------------------------------------------"
    printf '%s\n' "$notes"
    echo "--------------------------------------------------------------------------------------------------"
    if [[ -n "${RELEASE_SUMMARY_TEXT:-}" ]]; then
      echo "To change them, abort here, edit the summary file (the roll-up) or CHANGELOG.md's [Unreleased] section (the notes), and re-run."
    else
      echo "To change them, abort here, edit CHANGELOG.md's [Unreleased] section, and re-run."
    fi
  } >&2

  local reply
  read -r -p "Enter to accept and continue, anything else to abort: " reply
  [[ -z "$reply" ]]
}

if [[ "${1:-}" == "--self-test" ]]; then
  rc=0; _RELEASE_SELFTEST=1; tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
  _rot_case() { # <label> <input> <expected>
    printf '%s\n' "$2" > "$tmp/in.md"
    local got; got="$(rotate_changelog "$tmp/in.md" 0.3.0 2026-09-05)"
    if [[ "$got" == "$3" ]]; then
      echo "SELF-TEST OK: $1"
    else
      echo "SELF-TEST FAILED: $1" >&2
      echo "--- got ---"    >&2; printf '%s\n' "$got" >&2
      echo "--- wanted ---" >&2; printf '%s\n' "$3"   >&2
      rc=1
    fi
  }

  # The regression: the divider under Unreleased must NOT follow the heading
  # into the released section.
  _rot_case "a divider under Unreleased stays with Unreleased" \
'## [Unreleased]

---

### Added
- new thing

## [0.2.0] — 2026-08-29' \
'## [Unreleased]

---

## [0.3.0] — 2026-09-05

### Added
- new thing

## [0.2.0] — 2026-08-29'

  _rot_case "no divider under Unreleased still rotates cleanly" \
'## [Unreleased]

### Added
- new thing

## [0.2.0] — 2026-08-29' \
'## [Unreleased]

---

## [0.3.0] — 2026-09-05

### Added
- new thing

## [0.2.0] — 2026-08-29'

  # An empty Unreleased (nothing new since the last RC) must not leave an
  # orphan divider under the newly-released heading — the exact defect fixed
  # in CHANGELOG.md's 1.0.0 and 1.1.0 sections.
  _rot_case "an empty Unreleased rotates with no orphan divider" \
'## [Unreleased]

---

## [0.2.0] — 2026-08-29' \
'## [Unreleased]

---

## [0.3.0] — 2026-09-05

## [0.2.0] — 2026-08-29'

  # refuse_if_published: a tag already on the remote refuses; a clean remote
  # passes; an unreachable remote fails closed.
  git init -q --bare "$tmp/origin.git"
  git -C "$tmp" init -q work && git -C "$tmp/work" -c user.email=t@t -c user.name=t commit -q --allow-empty -m x
  git -C "$tmp/work" tag v9.9.9 && git -C "$tmp/work" push -q "$tmp/origin.git" v9.9.9
  _pub_case() { # <label> <want-rc> <remote> <tag>
    local got=0
    refuse_if_published "$3" "$4" 2>/dev/null || got=1
    if [[ "$got" == "$2" ]]; then echo "SELF-TEST OK: $1"; else echo "SELF-TEST FAILED: $1" >&2; rc=1; fi
  }
  _pub_case "tag already on the remote refuses" 1 "$tmp/origin.git" v9.9.9
  _pub_case "new tag on a clean remote passes" 0 "$tmp/origin.git" v1.0.0
  _pub_case "unreachable remote fails closed" 1 "$tmp/nope.git" v1.0.0

  # pin_helm_tags: only the backend/frontend tag: lines get pinned — the
  # bundled Valkey's tag at the same indentation must survive untouched (#1254).
  printf '%s\n' \
'backend:
  image:
    repository: ghcr.io/visiban/visiban/backend
    pullPolicy: IfNotPresent
    tag: "v1.1.0"

frontend:
  image:
    repository: ghcr.io/visiban/visiban/frontend
    pullPolicy: IfNotPresent
    tag: "v1.1.0"

valkey:
  image:
    repository: valkey/valkey
    tag: "8-alpine"
    pullPolicy: IfNotPresent' > "$tmp/values.yaml"
  got="$(pin_helm_tags "$tmp/values.yaml" v1.2.0-rc.1)"
  if [[ "$got" == *'repository: ghcr.io/visiban/visiban/backend'$'\n''    pullPolicy: IfNotPresent'$'\n''    tag: "v1.2.0-rc.1"'* ]] \
     && [[ "$got" == *'repository: ghcr.io/visiban/visiban/frontend'$'\n''    pullPolicy: IfNotPresent'$'\n''    tag: "v1.2.0-rc.1"'* ]] \
     && [[ "$got" == *'repository: valkey/valkey'$'\n''    tag: "8-alpine"'* ]]; then
    echo "SELF-TEST OK: pin_helm_tags pins backend/frontend, leaves valkey untouched"
  else
    echo "SELF-TEST FAILED: pin_helm_tags pins backend/frontend, leaves valkey untouched" >&2
    echo "--- got ---" >&2; printf '%s\n' "$got" >&2
    rc=1
  fi

  # bump_chart_app_version: only the top-level appVersion: line changes; the
  # chart's own `version:` field and a same-indentation dependency line must
  # survive untouched (#1268).
  printf '%s\n' \
'apiVersion: v2
name: visiban
description: Self-hosted Kanban board with customer swimlanes and card movement audit trail
type: application
version: 0.6.0
appVersion: "1.1.0"

dependencies:
  - name: postgresql
    version: "16.x.x"
    repository: https://charts.bitnami.com/bitnami
    condition: postgresql.subchartEnabled' > "$tmp/Chart.yaml"
  got="$(bump_chart_app_version "$tmp/Chart.yaml" 1.2.0-rc.1)"
  if [[ "$got" == *$'\n''appVersion: "1.2.0-rc.1"'$'\n'* ]] \
     && [[ "$got" == *$'\n''version: 0.6.0'$'\n'* ]] \
     && [[ "$got" == *'version: "16.x.x"'* ]]; then
    echo "SELF-TEST OK: bump_chart_app_version rewrites appVersion, leaves chart version and dependency version untouched"
  else
    echo "SELF-TEST FAILED: bump_chart_app_version rewrites appVersion, leaves chart version and dependency version untouched" >&2
    echo "--- got ---" >&2; printf '%s\n' "$got" >&2
    rc=1
  fi

  # rc_banner_is_current: exercises the actual function the live check calls
  # (not a hardcoded copy of its pattern), against the exact bolded-full-
  # version text the script's writer blocks produce (#1263).
  printf '%s\n' '    **1.2.0-rc.1** is the current stable release candidate for the upcoming release.' > "$tmp/index.md"
  if rc_banner_is_current "$tmp/index.md" "1.2.0-rc.1"; then
    echo "SELF-TEST OK: rc_banner_is_current matches the script's actual banner text"
  else
    echo "SELF-TEST FAILED: rc_banner_is_current matches the script's actual banner text" >&2
    rc=1
  fi
  if rc_banner_is_current "$tmp/index.md" "1.2.0-rc.2"; then
    echo "SELF-TEST FAILED: rc_banner_is_current wrongly matches a different RC version" >&2
    rc=1
  else
    echo "SELF-TEST OK: rc_banner_is_current does not match a different RC version"
  fi

  # dev_banner_is_current: same coverage as rc_banner_is_current, for the
  # alpha/beta stage's own banner wording (#1265).
  printf '%s\n' '    **1.2.0-alpha.1** is a pre-release development build of the upcoming release — expect bugs and breaking changes.' > "$tmp/index.md"
  if dev_banner_is_current "$tmp/index.md" "1.2.0-alpha.1"; then
    echo "SELF-TEST OK: dev_banner_is_current matches the script's actual banner text"
  else
    echo "SELF-TEST FAILED: dev_banner_is_current matches the script's actual banner text" >&2
    rc=1
  fi
  if dev_banner_is_current "$tmp/index.md" "1.2.0-beta.1"; then
    echo "SELF-TEST FAILED: dev_banner_is_current wrongly matches a different pre-release version" >&2
    rc=1
  else
    echo "SELF-TEST OK: dev_banner_is_current does not match a different pre-release version"
  fi
  if rc_banner_is_current "$tmp/index.md" "1.2.0-alpha.1"; then
    echo "SELF-TEST FAILED: rc_banner_is_current wrongly matches an alpha/beta banner" >&2
    rc=1
  else
    echo "SELF-TEST OK: rc_banner_is_current does not match an alpha/beta banner"
  fi

  # confirm_release_notes: ASSUME_YES=true accepts without touching stdin;
  # a non-TTY run without it fails closed instead of shipping unreviewed
  # notes. Both exercised with stdin redirected from /dev/null (never a TTY
  # under CI or this self-test harness) so the fail-closed path is the one
  # actually reached rather than assumed.
  TAG="v9.9.9"; VERSION="9.9.9"
  ASSUME_YES=true
  if confirm_release_notes "- fake note" < /dev/null; then
    echo "SELF-TEST OK: confirm_release_notes accepts via ASSUME_YES without reading stdin"
  else
    echo "SELF-TEST FAILED: confirm_release_notes accepts via ASSUME_YES without reading stdin" >&2
    rc=1
  fi
  ASSUME_YES=false
  if confirm_release_notes "- fake note" < /dev/null; then
    echo "SELF-TEST FAILED: confirm_release_notes wrongly accepted with no TTY and no ASSUME_YES" >&2
    rc=1
  else
    echo "SELF-TEST OK: confirm_release_notes fails closed with no TTY and no ASSUME_YES"
  fi

  # Roll-up summary (#1995): resolve_release_summary / combine_release_notes /
  # insert_release_summary. Pre-releases and bug-fix patches without a file
  # behave as before; a stable X.Y.0 refuses without one.
  printf '%s\n' '### Highlights' '' '- Big thing' > "$tmp/sum.md"
  : > "$tmp/sum-empty.md"; printf '  \n\n' > "$tmp/sum-blank.md"
  _sum_case() { # <label> <want-rc> <want-stdout> <version> <file>
    local out grc=0
    out="$(resolve_release_summary "$4" "$5" 2>/dev/null)" || grc=$?
    if [[ $grc -eq $2 && "$out" == "$3" ]]; then echo "SELF-TEST OK: $1"
    else echo "SELF-TEST FAILED: $1 (rc=$grc out='$out')" >&2; rc=1; fi
  }
  _sum_case "summary: pre-release without a file is unchanged" 0 "" 1.2.0-rc.2 ""
  _sum_case "summary: alpha without a file is unchanged" 0 "" 1.2.0-alpha.1 ""
  _sum_case "summary: bug-fix patch without a file is unchanged" 0 "" 1.1.1 ""
  _sum_case "summary: pre-release with a file is refused" 1 "" 1.2.0-rc.2 "$tmp/sum.md"
  _sum_case "summary: stable feature release with a file prints it" 0 "$(cat "$tmp/sum.md")" 1.2.0 "$tmp/sum.md"
  _sum_case "summary: bug-fix patch may opt in with a file" 0 "$(cat "$tmp/sum.md")" 1.1.1 "$tmp/sum.md"
  _sum_case "summary: stable feature release without a file is refused" 1 "" 1.2.0 ""
  _sum_case "summary: missing file is refused" 1 "" 1.2.0 "$tmp/nope.md"
  _sum_case "summary: empty file is refused" 1 "" 1.2.0 "$tmp/sum-empty.md"
  _sum_case "summary: whitespace-only file is refused" 1 "" 1.2.0 "$tmp/sum-blank.md"
  printf '%s\n' '### Highlights' '' '- Card summary: <title>' > "$tmp/sum-tag.md"
  printf '%s\n' '### Highlights' '' '- Card summary: `<title>`' > "$tmp/sum-tag-ok.md"
  _sum_case "summary: a bare HTML tag is refused (#2991)" 1 "" 1.2.0 "$tmp/sum-tag.md"
  _sum_case "summary: a backticked placeholder is kept" 0 "$(cat "$tmp/sum-tag-ok.md")" 1.2.0 "$tmp/sum-tag-ok.md"
  _sum_case "summary: empty file is refused for a patch too" 1 "" 1.1.1 "$tmp/sum-empty.md"
  if [[ "$(RELEASE_SKIP_SUMMARY=1 resolve_release_summary 1.2.0 "" 2>/dev/null; echo "rc=$?")" == "rc=0" ]]; then
    echo "SELF-TEST OK: summary: RELEASE_SKIP_SUMMARY=1 bypasses the stable-feature requirement"
  else echo "SELF-TEST FAILED: summary: RELEASE_SKIP_SUMMARY=1 bypass" >&2; rc=1; fi
  if [[ "$(combine_release_notes "" "- n")" == "- n" ]]; then
    echo "SELF-TEST OK: summary: no summary leaves the notes untouched"
  else echo "SELF-TEST FAILED: summary: no summary must leave notes untouched" >&2; rc=1; fi
  got="$(combine_release_notes "$(cat "$tmp/sum.md")" "### Added
- n")"
  if [[ "$got" == "$(printf '### Highlights\n\n- Big thing\n\n### Added\n- n')" ]]; then
    echo "SELF-TEST OK: summary precedes the notes in the release body"
  else echo "SELF-TEST FAILED: summary must precede the notes in the release body (got '$got')" >&2; rc=1; fi
  printf '%s\n' '# Changelog' '' '## [Unreleased]' '' '---' '' '## [1.2.0] — 2026-11-01' '' '### Added' '- n' '' '## [1.1.0] — 2026-06-06' '- old' > "$tmp/cl.md"
  got="$(insert_release_summary "$tmp/cl.md" 1.2.0 "$(cat "$tmp/sum.md")")"
  want="$(printf '%s\n' '# Changelog' '' '## [Unreleased]' '' '---' '' '## [1.2.0] — 2026-11-01' '' '### Highlights' '' '- Big thing' '' '### Added' '- n' '' '## [1.1.0] — 2026-06-06' '- old')"
  if [[ "$got" == "$want" ]]; then
    echo "SELF-TEST OK: insert_release_summary opens the dated section ahead of the categories"
  else echo "SELF-TEST FAILED: insert_release_summary placement (got '$got')" >&2; rc=1; fi
  if [[ "$(insert_release_summary "$tmp/cl.md" 1.2.0 "")" == "$(cat "$tmp/cl.md")" ]]; then
    echo "SELF-TEST OK: insert_release_summary with no summary leaves the changelog unchanged"
  else echo "SELF-TEST FAILED: insert_release_summary with no summary must be a no-op" >&2; rc=1; fi
  # '## [' lines are refused (they would truncate extraction).
  printf '%s\n' 'intro' '## [9.9.9] — fake' > "$tmp/sum-badhead.md"
  _sum_case "summary: a line starting '## [' is refused" 1 "" 1.2.0 "$tmp/sum-badhead.md"

  # Wiring (#1995): the rotation function puts the summary in the dated
  # section, the shared extractor (also used by the github-release job) starts
  # with it, and the main flow / CI job actually call these.
  printf '%s\n' '# Changelog' '' '## [Unreleased]' '' '---' '' '### Added' '- n' '' '## [1.1.0] — 2026-06-06' '- old' > "$tmp/cl2.md"
  rotate_changelog_with_summary "$tmp/cl2.md" 1.2.0 2026-11-01 "$(cat "$tmp/sum.md")" > "$tmp/cl2-out.md"
  got="$(sh "$(dirname "$0")/extract-release-notes.sh" 1.2.0 "$tmp/cl2-out.md")"
  want="$(printf '%s\n' '### Highlights' '' '- Big thing' '' '### Added' '- n')"
  if [[ "$got" == "$want" ]]; then
    echo "SELF-TEST OK: rotated changelog + extractor yield summary then notes"
  else echo "SELF-TEST FAILED: rotate+extract end to end (got '$got')" >&2; rc=1; fi
  rotate_changelog_with_summary "$tmp/cl2.md" 1.2.0 2026-11-01 "" > "$tmp/cl2-nosum.md"
  got="$(sh "$(dirname "$0")/extract-release-notes.sh" 1.2.0 "$tmp/cl2-nosum.md")"
  if [[ "$got" == "$(printf '%s\n' '### Added' '- n')" ]]; then
    echo "SELF-TEST OK: extractor without a summary yields only the notes"
  else echo "SELF-TEST FAILED: extractor without summary (got '$got')" >&2; rc=1; fi
  write_release_notes_file "$(combine_release_notes "$(cat "$tmp/sum.md")" "- n")" "$tmp/nf.md"
  if [[ "$(head -1 "$tmp/nf.md")" == "### Highlights" ]] && grep -qxF -- '- n' "$tmp/nf.md"; then
    echo "SELF-TEST OK: write_release_notes_file writes summary then notes"
  else echo "SELF-TEST FAILED: write_release_notes_file body" >&2; rc=1; fi
  write_release_notes_file "" "$tmp/nf.md"
  [[ "$(cat "$tmp/nf.md")" == "See CHANGELOG.md for details." ]] \
    && echo "SELF-TEST OK: write_release_notes_file falls back when the body is empty" \
    || { echo "SELF-TEST FAILED: write_release_notes_file empty fallback" >&2; rc=1; }
  # #1904: a failing close-milestone script warns with the re-run hint and does not abort.
  printf '#!/bin/sh\nexit 1\n' > "$tmp/fail-close-1904.sh"; chmod +x "$tmp/fail-close-1904.sh"
  printf '#!/bin/sh\nexit 0\n' > "$tmp/ok-close-1904.sh"; chmod +x "$tmp/ok-close-1904.sh"
  out="$(close_milestone_issues_or_warn 1.2 "$tmp/fail-close-1904.sh" 2>&1)"; grc=$?
  if [[ $grc -eq 0 && "$out" == *"WARNING: could not close all issues in milestone '1.2'"* \
      && "$out" == *'Re-run: scripts/close-milestone-issues.sh "1.2"'* ]]; then
    echo "SELF-TEST OK: close_milestone_issues_or_warn warns and continues on failure"
  else echo "SELF-TEST FAILED: close_milestone_issues_or_warn failure path (rc=$grc out=$out)" >&2; rc=1; fi
  out="$(close_milestone_issues_or_warn 1.2 "$tmp/ok-close-1904.sh" 2>&1)"; grc=$?
  if [[ $grc -eq 0 && -z "$out" ]]; then echo "SELF-TEST OK: close_milestone_issues_or_warn silent on success"
  else echo "SELF-TEST FAILED: close_milestone_issues_or_warn success path (rc=$grc out=$out)" >&2; rc=1; fi
  # Pipeline waits (#2992).
  _to_case() { # <label> <env value or UNSET> <want-rc> <want-stdout>
    local out grc=0
    if [[ "$2" == UNSET ]]; then out="$(unset RELEASE_PIPELINE_TIMEOUT; resolve_pipeline_timeout 2>/dev/null)" || grc=$?
    else out="$(RELEASE_PIPELINE_TIMEOUT="$2" resolve_pipeline_timeout 2>/dev/null)" || grc=$?; fi
    if [[ $grc -eq $3 && "$out" == "$4" ]]; then echo "SELF-TEST OK: $1"
    else echo "SELF-TEST FAILED: $1 (rc=$grc out='$out')" >&2; rc=1; fi
  }
  _to_case "pipeline wait: default is 45 minutes" UNSET 0 2700
  _to_case "pipeline wait: override is used" 600 0 600
  _to_case "pipeline wait: leading zero is decimal" 010 0 10
  _to_case "pipeline wait: zero is refused" 0 1 ""
  _to_case "pipeline wait: negative is refused" -5 1 ""
  _to_case "pipeline wait: fraction is refused" 1.5 1 ""
  _to_case "pipeline wait: word is refused" 30m 1 ""
  _to_case "pipeline wait: 24 hours is allowed" 86400 0 86400
  _to_case "pipeline wait: over 24 hours is refused" 86401 1 ""
  _to_case "pipeline wait: an overflowing value is refused" 99999999999999999999 1 ""
  _to_case "pipeline wait: empty means the default, like the other RELEASE_* variables" "" 0 2700
  out="$(print_finish_by_hand v1.2.0 0123456789abcdef /x/notes.md true 2>&1)"
  if [[ "$out" == *"git tag v1.2.0 0123456789abcdef && git push origin v1.2.0"* \
      && "$out" == *"glab release create v1.2.0 --name v1.2.0 --notes-file /x/notes.md"* \
      && "$out" == *'scripts/close-milestone-issues.sh "1.2"'* ]]; then
    echo "SELF-TEST OK: main-pipeline wait: stable timeout prints tag, release and milestone steps"
  else echo "SELF-TEST FAILED: main-pipeline wait: stable finish-by-hand steps (out=$out)" >&2; rc=1; fi
  out="$(print_finish_by_hand v1.2.0-rc.1 0123456789abcdef /x/notes.md false 2>&1)"
  if [[ "$out" == *"git tag v1.2.0-rc.1 0123456789abcdef"* && "$out" != *close-milestone-issues* ]]; then
    echo "SELF-TEST OK: main-pipeline wait: pre-release timeout leaves the milestone alone"
  else echo "SELF-TEST FAILED: main-pipeline wait: pre-release finish-by-hand steps (out=$out)" >&2; rc=1; fi
  _self="$0"  # the script under test itself (so a mutated copy is judged, not release.sh)
  _ci="$(dirname "$0")/../.gitlab-ci.yml"
  # The main flow is everything after the self-test block; matching only there
  # (and whole lines, -x) means this harness's own text can never satisfy a
  # check (#1995: the first version grepped the whole file, so its own
  # arguments always matched and no mutation turned it red).
  _main="$(awk '/^# -y\/--yes \(also RELEASE_ASSUME_YES/{go=1} go{print}' "$_self")"
  _wire() { # <label> <exact main-flow line>
    if grep -qxF -- "$2" <<<"$_main"; then echo "SELF-TEST OK: wiring: $1"
    else echo "SELF-TEST FAILED: wiring: $1 (main-flow line missing: $2)" >&2; rc=1; fi
  }
  _wire "summary is resolved" 'RELEASE_SUMMARY_TEXT="$(resolve_release_summary "$VERSION" "$SUMMARY_FILE")" || exit 1'
  _wire "body is summary + notes" 'RELEASE_BODY="$(combine_release_notes "$RELEASE_SUMMARY_TEXT" "$RELEASE_NOTES")"'
  _wire "emptiness guard sees the summary" 'if release_body_is_empty "$RELEASE_SUMMARY_TEXT" "$RELEASE_NOTES"; then'
  _wire "milestone close goes through the warn wrapper" '  close_milestone_issues_or_warn "$MILESTONE_TITLE" "$(dirname "$0")/close-milestone-issues.sh"'
  _wire "confirm gate gets the combined body" 'confirm_release_notes "$RELEASE_BODY" || {'
  _wire "rotation inserts the summary" 'rotate_changelog_with_summary CHANGELOG.md "$VERSION" "$TODAY" "$RELEASE_SUMMARY_TEXT" > "$TMP" && mv "$TMP" CHANGELOG.md'
  _wire "GitLab release body comes from RELEASE_BODY" 'write_release_notes_file "$RELEASE_BODY" "$NOTES_FILE"'
  # Merge and tag call sites (#1822). The `|| exit 1`s are redundant while errexit
  # is on, so no end-to-end case can see one go missing; pin the lines here.
  # release.test.sh covers the behavior (what gets merged, gated and tagged).
  _wire "a failed release-MR merge stops the release" 'merge_release_mr "$MR_NUM" || exit 1'
  _wire "an unresolved merge commit stops the release" 'MERGE_SHA=$(resolve_mr_merge_sha "$MR_NUM") || exit 1'
  _wire "the tag goes on the MR's merge commit" 'git tag "$TAG" "$MERGE_SHA"'
  _wire "the pipeline wait is resolved" 'PIPELINE_TIMEOUT="$(resolve_pipeline_timeout)" || exit 1'
  _wire "the MR-pipeline wait uses it" 'for _ in $(seq 1 "$PIPELINE_POLLS"); do  # MR wait'
  _wire "the main-pipeline wait uses it" 'for _ in $(seq 1 "$PIPELINE_POLLS"); do  # main wait'
  _wire "a timed-out wait says how to finish" '  print_finish_by_hand "$TAG" "$MERGE_SHA" "$NOTES_KEEP" "$STABLE"'
  # Order: the wait must be validated before the release branch exists.
  _l_to="$(grep -m1 -nxF 'PIPELINE_TIMEOUT="$(resolve_pipeline_timeout)" || exit 1' <<<"$_main" | cut -d: -f1)"
  _l_co="$(grep -m1 -nxF 'git checkout main' <<<"$_main" | cut -d: -f1)"
  if [[ -n "$_l_to" && -n "$_l_co" && "$_l_to" -lt "$_l_co" ]]; then
    echo "SELF-TEST OK: wiring: pipeline wait is validated before the release branch is created"
  else echo "SELF-TEST FAILED: wiring: pipeline wait must be validated before 'git checkout main' (wait=$_l_to branch=$_l_co)" >&2; rc=1; fi
  # Order: the summary must be resolved before the release branch exists.
  # grep -m1, not `| head -1`: with several matches head exits early and, under
  # pipefail, busybox grep dies of SIGPIPE (141) in CI while macOS grep does not.
  _l_res="$(grep -m1 -nxF 'RELEASE_SUMMARY_TEXT="$(resolve_release_summary "$VERSION" "$SUMMARY_FILE")" || exit 1' <<<"$_main" | cut -d: -f1)"
  _l_br="$(grep -m1 -nxF 'git checkout main' <<<"$_main" | cut -d: -f1)"
  if [[ -n "$_l_res" && -n "$_l_br" && "$_l_res" -lt "$_l_br" ]]; then
    echo "SELF-TEST OK: wiring: summary is resolved before the release branch is created"
  else echo "SELF-TEST FAILED: wiring: summary must be resolved before 'git checkout main' (res=$_l_res branch=$_l_br)" >&2; rc=1; fi
  # release_body_is_empty: summary alone is enough; neither is empty.
  release_body_is_empty "" "" && _e1=ok || _e1=bad
  release_body_is_empty "" "  " && _e2=ok || _e2=bad
  release_body_is_empty "summary" "" && _e3=bad || _e3=ok
  release_body_is_empty "" "- n" && _e4=bad || _e4=ok
  if [[ "$_e1$_e2$_e3$_e4" == okokokok ]]; then echo "SELF-TEST OK: release_body_is_empty accepts a summary with no fragments (rc -> GA)"
  else echo "SELF-TEST FAILED: release_body_is_empty ($_e1 $_e2 $_e3 $_e4)" >&2; rc=1; fi
  printf '%s\n' 'intro' '---' 'x' > "$tmp/sum-rule.md"
  _sum_case "summary: a '---' line is refused" 1 "" 1.2.0 "$tmp/sum-rule.md"
  if [[ -f "$_ci" ]]; then
    if grep -qF -- 'sh scripts/extract-release-notes.sh "${VERSION}" CHANGELOG.md' "$_ci"; then
      echo "SELF-TEST OK: wiring: github-release job uses the shared extractor"
    else echo "SELF-TEST FAILED: wiring: github-release job must call scripts/extract-release-notes.sh" >&2; rc=1; fi
    # #2537: GitHub refuses a body over 125,000 characters; the job must cap it.
    if grep -qF -- '| sh scripts/cap-release-notes.sh 124000 ' "$_ci"; then
      echo "SELF-TEST OK: wiring: github-release job caps the body under GitHub's limit"
    else echo "SELF-TEST FAILED: wiring: github-release job must pipe the notes through scripts/cap-release-notes.sh" >&2; rc=1; fi
  fi

  # The summary must reach confirm_release_notes' input: the gate sees the combined body.
  ASSUME_YES=true
  if confirm_release_notes "$(combine_release_notes "$(cat "$tmp/sum.md")" "- n")" < /dev/null 2>/dev/null; then
    echo "SELF-TEST OK: confirm_release_notes accepts the combined summary + notes body"
  else echo "SELF-TEST FAILED: confirm_release_notes with combined body" >&2; rc=1; fi

  # check_latest_not_drifted: only a reported MISMATCH blocks; a probe failure
  # warns and continues; the skip env bypasses. Stub check scripts stand in
  # for check-latest-tag-stability.sh so no registry is touched.
  printf '%s\n' '#!/usr/bin/env bash' 'exit 0' > "$tmp/stub-ok.sh"
  printf '%s\n' '#!/usr/bin/env bash' 'echo "  MISMATCH registry.example/backend:latest"' 'exit 1' > "$tmp/stub-drift.sh"
  printf '%s\n' '#!/usr/bin/env bash' 'echo "ERROR: probe failed"' 'exit 1' > "$tmp/stub-probe-err.sh"
  export DIGEST_PROBE=/bin/true
  if LATEST_CHECK_SCRIPT="$tmp/stub-ok.sh" check_latest_not_drifted >/dev/null 2>&1; then
    echo "SELF-TEST OK: check_latest_not_drifted passes when :latest tracks stable"
  else
    echo "SELF-TEST FAILED: check_latest_not_drifted passes when :latest tracks stable" >&2; rc=1
  fi
  if LATEST_CHECK_SCRIPT="$tmp/stub-drift.sh" check_latest_not_drifted >/dev/null 2>&1; then
    echo "SELF-TEST FAILED: check_latest_not_drifted must block on a MISMATCH" >&2; rc=1
  else
    echo "SELF-TEST OK: check_latest_not_drifted blocks on a MISMATCH"
  fi
  if LATEST_CHECK_SCRIPT="$tmp/stub-probe-err.sh" check_latest_not_drifted >/dev/null 2>&1; then
    echo "SELF-TEST OK: check_latest_not_drifted warns but continues on a probe error"
  else
    echo "SELF-TEST FAILED: check_latest_not_drifted must not block on a probe error" >&2; rc=1
  fi
  if RELEASE_SKIP_LATEST_CHECK=1 LATEST_CHECK_SCRIPT="$tmp/stub-drift.sh" check_latest_not_drifted >/dev/null 2>&1; then
    echo "SELF-TEST OK: check_latest_not_drifted honors RELEASE_SKIP_LATEST_CHECK=1"
  else
    echo "SELF-TEST FAILED: check_latest_not_drifted honors RELEASE_SKIP_LATEST_CHECK=1" >&2; rc=1
  fi
  unset DIGEST_PROBE

  # check_chart_version_free (#2375): stub check-chart-registry.sh stands in for the registry.
  printf '%s\n' 'version: 0.8.0' 'appVersion: "1.2.0"' > "$tmp/chart-ok.yaml"
  if [[ "$(chart_version_for_tag v1.3.1 "$tmp/chart-ok.yaml")" == "0.8.0" ]] \
     && [[ "$(chart_version_for_tag v1.3.0-alpha.1 "$tmp/chart-ok.yaml")" == "0.8.0-alpha.1" ]] \
     && [[ "$(chart_version_for_tag v1.3.0-rc.2 "$tmp/chart-ok.yaml")" == "0.8.0-rc.2" ]]; then
    echo "SELF-TEST OK: chart_version_for_tag mirrors helm-publish (stable plain, pre-release suffixed)"
  else
    echo "SELF-TEST FAILED: chart_version_for_tag mirrors helm-publish" >&2; rc=1
  fi
  printf '%s\n' '#!/usr/bin/env bash' 'exit 0' > "$tmp/cr-ok.sh"
  printf '%s\n' '#!/usr/bin/env bash' 'echo "FAIL already published"' 'exit 1' > "$tmp/cr-taken.sh"
  printf '%s\n' '#!/usr/bin/env bash' 'echo "could not read the tag list"' 'exit 2' > "$tmp/cr-unreadable.sh"
  # Passes only when it is handed the pre-release chart version AND the tag, as helm-publish does.
  printf '%s\n' '#!/usr/bin/env bash' '[[ "$1" == --candidate && "$2" == 0.8.0-alpha.1 && "${CI_COMMIT_TAG:-}" == v1.3.0-alpha.1 ]]' > "$tmp/cr-expect.sh"
  if CHART_YAML="$tmp/chart-ok.yaml" CHART_REGISTRY_SCRIPT="$tmp/cr-ok.sh" check_chart_version_free v1.3.1 >/dev/null 2>&1; then
    echo "SELF-TEST OK: check_chart_version_free passes when the chart version is free"
  else
    echo "SELF-TEST FAILED: check_chart_version_free passes when the chart version is free" >&2; rc=1
  fi
  cv_rc=0  # set -e: capture the nonzero status instead of aborting the self-test
  cv_err=$(CHART_YAML="$tmp/chart-ok.yaml" CHART_REGISTRY_SCRIPT="$tmp/cr-taken.sh" check_chart_version_free v1.3.1 2>&1 >/dev/null) || cv_rc=$?
  if [[ $cv_rc -ne 0 ]] && grep -q 'Bump `version:`' <<<"$cv_err"; then
    echo "SELF-TEST OK: check_chart_version_free blocks a taken chart version and says to bump Chart.yaml"
  else
    echo "SELF-TEST FAILED: check_chart_version_free must block a taken chart version with a bump message" >&2; rc=1
  fi
  if CHART_YAML="$tmp/chart-ok.yaml" CHART_REGISTRY_SCRIPT="$tmp/cr-unreadable.sh" check_chart_version_free v1.3.1 >/dev/null 2>&1; then
    echo "SELF-TEST FAILED: check_chart_version_free must fail closed on an unreadable registry" >&2; rc=1
  else
    echo "SELF-TEST OK: check_chart_version_free fails closed on an unreadable registry"
  fi
  if CHART_YAML="$tmp/missing.yaml" CHART_REGISTRY_SCRIPT="$tmp/cr-ok.sh" check_chart_version_free v1.3.1 >/dev/null 2>&1; then
    echo "SELF-TEST FAILED: check_chart_version_free must fail closed when Chart.yaml is unreadable" >&2; rc=1
  else
    echo "SELF-TEST OK: check_chart_version_free fails closed when Chart.yaml is unreadable"
  fi
  if RELEASE_SKIP_CHART_VERSION_CHECK=1 CHART_YAML="$tmp/chart-ok.yaml" CHART_REGISTRY_SCRIPT="$tmp/cr-taken.sh" check_chart_version_free v1.3.1 >/dev/null 2>&1; then
    echo "SELF-TEST OK: check_chart_version_free honors RELEASE_SKIP_CHART_VERSION_CHECK=1"
  else
    echo "SELF-TEST FAILED: check_chart_version_free honors RELEASE_SKIP_CHART_VERSION_CHECK=1" >&2; rc=1
  fi
  if CHART_YAML="$tmp/chart-ok.yaml" CHART_REGISTRY_SCRIPT="$tmp/cr-expect.sh" check_chart_version_free v1.3.0-alpha.1 >/dev/null 2>&1; then
    echo "SELF-TEST OK: the guard receives the suffixed pre-release chart version and CI_COMMIT_TAG"
  else
    echo "SELF-TEST FAILED: the guard must receive the suffixed pre-release chart version and CI_COMMIT_TAG" >&2; rc=1
  fi
  # The child script's own overrides (CHART_TAGS et al.) must be scrubbed: a stub
  # that asserts CHART_TAGS is unset passes only because of the `env -u`.
  printf '%s\n' '#!/usr/bin/env bash' '[[ -z "${CHART_TAGS+set}" && -z "${GHCR_HOST+set}" && -z "${CHART_IMAGE_PROBE+set}" ]]' > "$tmp/cr-noenv.sh"
  if CHART_TAGS=x GHCR_HOST=x CHART_IMAGE_PROBE=x CHART_YAML="$tmp/chart-ok.yaml" CHART_REGISTRY_SCRIPT="$tmp/cr-noenv.sh" check_chart_version_free v1.3.1 >/dev/null 2>&1; then
    echo "SELF-TEST OK: check_chart_version_free scrubs the registry script's override env vars"
  else
    echo "SELF-TEST FAILED: check_chart_version_free must scrub CHART_TAGS and the other registry-script overrides" >&2; rc=1
  fi
  # Outside the self-test the stub script must NOT run. The stub leaves a marker;
  # the real script runs instead, with curl stubbed to fail fast so no network is
  # touched. If the override gate were removed the marker would appear.
  mkdir -p "$tmp/bin"
  printf '%s\n' '#!/usr/bin/env bash' 'exit 22' > "$tmp/bin/curl"; chmod +x "$tmp/bin/curl"
  printf '%s\n' '#!/usr/bin/env bash' ": > \"$tmp/stub-ran\"" 'exit 0' > "$tmp/cr-marker.sh"
  repo_root="$(cd "$(dirname "$0")/.." && pwd)"
  rm -f "$tmp/stub-ran"
  (cd "$repo_root" && PATH="$tmp/bin:$PATH" _RELEASE_SELFTEST=0 CHART_YAML="$tmp/chart-ok.yaml" CHART_REGISTRY_SCRIPT="$tmp/cr-marker.sh" check_chart_version_free v1.3.1) >/dev/null 2>&1 || true
  if [[ -e "$tmp/stub-ran" ]]; then
    echo "SELF-TEST FAILED: CHART_REGISTRY_SCRIPT/CHART_YAML must be ignored outside --self-test" >&2; rc=1
  else
    echo "SELF-TEST OK: CHART_REGISTRY_SCRIPT/CHART_YAML are ignored outside --self-test"
  fi

  # check_security_deferred_clear: fails closed on a nonzero child, passes on zero, skip env bypasses.
  printf '%s\n' '#!/usr/bin/env bash' 'exit 0' > "$tmp/sd-ok.sh"
  printf '%s\n' '#!/usr/bin/env bash' 'echo "#7 milestone=1.1 BLOCKER"' 'exit 1' > "$tmp/sd-block.sh"
  if SECURITY_DEFERRED_SCRIPT="$tmp/sd-ok.sh" check_security_deferred_clear >/dev/null 2>&1; then
    echo "SELF-TEST OK: check_security_deferred_clear passes when the check is clean"
  else
    echo "SELF-TEST FAILED: check_security_deferred_clear passes when the check is clean" >&2; rc=1
  fi
  if SECURITY_DEFERRED_SCRIPT="$tmp/sd-block.sh" check_security_deferred_clear >/dev/null 2>&1; then
    echo "SELF-TEST FAILED: check_security_deferred_clear must block on a blocker or a failed check" >&2; rc=1
  else
    echo "SELF-TEST OK: check_security_deferred_clear blocks on a blocker or a failed check"
  fi
  if SECURITY_DEFERRED_SCRIPT="$tmp/missing.sh" check_security_deferred_clear >/dev/null 2>&1; then
    echo "SELF-TEST FAILED: check_security_deferred_clear must fail closed when the script is missing" >&2; rc=1
  else
    echo "SELF-TEST OK: check_security_deferred_clear fails closed when the script is missing"
  fi
  # Scope: stable tag with a blocker blocks; alpha/rc with the same blocker passes with a note.
  if SECURITY_DEFERRED_SCRIPT="$tmp/sd-block.sh" security_deferred_gate_for_tag true v1.2.0 >/dev/null 2>&1; then
    echo "SELF-TEST FAILED: stable tag with a security::deferred blocker must block" >&2; rc=1
  else
    echo "SELF-TEST OK: stable tag with a security::deferred blocker blocks"
  fi
  for pre_tag in v1.2.0-rc.1 v1.2.0-alpha.3; do
    sd_note=$(SECURITY_DEFERRED_SCRIPT="$tmp/sd-block.sh" security_deferred_gate_for_tag false "$pre_tag" 2>&1 >/dev/null); sd_rc=$?
    if [[ $sd_rc -eq 0 ]] && grep -q 'pre-release' <<<"$sd_note"; then
      echo "SELF-TEST OK: pre-release tag $pre_tag is not gated by security::deferred (note printed)"
    else
      echo "SELF-TEST FAILED: pre-release tag $pre_tag must pass with a note" >&2; rc=1
    fi
  done
  # An exported override must be ignored outside the self-test.
  mkdir -p "$tmp/nobin"; printf '%s\n' '#!/usr/bin/env bash' 'exit 1' > "$tmp/nobin/glab"; chmod +x "$tmp/nobin/glab"
  # (a failing glab on PATH makes the real script fail closed, so rc!=0 proves sd-ok.sh was not used)
  if _RELEASE_SELFTEST=0 SECURITY_DEFERRED_SCRIPT="$tmp/sd-ok.sh" PATH="$tmp/nobin:$PATH" check_security_deferred_clear >/dev/null 2>&1; then
    echo "SELF-TEST FAILED: SECURITY_DEFERRED_SCRIPT must be ignored outside --self-test" >&2; rc=1
  else
    echo "SELF-TEST OK: SECURITY_DEFERRED_SCRIPT is ignored outside --self-test"
  fi
  sd_err=$(RELEASE_SKIP_SECURITY_DEFERRED_CHECK=1 SECURITY_DEFERRED_SCRIPT="$tmp/sd-block.sh" check_security_deferred_clear 2>&1 >/dev/null); sd_rc=$?
  if [[ $sd_rc -eq 0 ]] && grep -q '#7 milestone=1.1 BLOCKER' <<<"$sd_err"; then
    echo "SELF-TEST OK: check_security_deferred_clear honors RELEASE_SKIP_SECURITY_DEFERRED_CHECK=1 and traces open issues to stderr"
  else
    echo "SELF-TEST FAILED: check_security_deferred_clear honors RELEASE_SKIP_SECURITY_DEFERRED_CHECK=1" >&2; rc=1
  fi

  # merge_release_mr / resolve_mr_merge_sha (#1821): stub `glab` replays numbered API
  # responses ($stub/api.N, the last one repeats) and a configurable `mr merge` exit code.
  stub="$tmp/1821-stub"; mkdir -p "$stub/bin"
  cat > "$stub/bin/glab" <<'STUB'
#!/usr/bin/env bash
d="$GLAB_STUB_DIR"
if [[ "$1" == "api" ]]; then
  n=$(( $(cat "$d/n" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$d/n"
  f="$d/api.$n"; [[ -f "$f" ]] || f="$(ls "$d"/api.* | sort -V | tail -1)"
  cat "$f"
elif [[ "$1 $2" == "mr merge" ]]; then
  echo x > "$d/merge-called"; exit "$(cat "$d/merge_rc")"
fi
STUB
  chmod +x "$stub/bin/glab"
  _stub_reset() { rm -f "$stub"/api.* "$stub"/n "$stub"/merge-called; echo "$1" > "$stub/merge_rc"; }
  _mr_case() { # <label> <merge_rc> <want_rc> <want_merge_called:0|1> <api-json>...
    local label="$1" mrc="$2" want="$3" wantcall="$4" i=0 got=0 called=0; shift 4
    _stub_reset "$mrc"; for j in "$@"; do i=$((i+1)); echo "$j" > "$stub/api.$i"; done
    GLAB_STUB_DIR="$stub" PATH="$stub/bin:$PATH" merge_release_mr 7 >/dev/null 2>&1 || got=$?
    [[ -f "$stub/merge-called" ]] && called=1
    if [[ $got -eq $want && $called -eq $wantcall ]]; then echo "SELF-TEST OK: $label"
    else echo "SELF-TEST FAILED: $label (rc=$got merge_called=$called)" >&2; rc=1; fi
  }
  _mr_case "merge_release_mr skips the merge call when the MR is already merged" 1 0 0 '{"state":"merged"}'
  _mr_case "merge_release_mr tolerates a merge that lands during the race" 1 0 1 '{"state":"opened"}' '{"state":"merged"}'
  _mr_case "merge_release_mr merges an open MR" 0 0 1 '{"state":"opened"}'
  _mr_case "merge_release_mr stays fatal on a genuine merge failure" 1 1 1 '{"state":"opened"}' '{"state":"opened"}'

  git init -q "$tmp/1821-repo" && git -C "$tmp/1821-repo" -c user.name=t -c user.email=t@t commit -q --allow-empty -m a \
    && git -C "$tmp/1821-repo" -c user.name=t -c user.email=t@t commit -q --allow-empty -m b
  sha_a="$(git -C "$tmp/1821-repo" rev-parse HEAD~1)"
  _sha_case() { # <label> <want> <api-json>
    _stub_reset 0; echo "$3" > "$stub/api.1"
    local got; got="$(cd "$tmp/1821-repo" && GLAB_STUB_DIR="$stub" PATH="$stub/bin:$PATH" resolve_mr_merge_sha 7 2>/dev/null)" || true
    if [[ "$got" == "$2" ]]; then echo "SELF-TEST OK: $1"
    else echo "SELF-TEST FAILED: $1 (got '$got', wanted '$2')" >&2; rc=1; fi
  }
  # sha_a is an ancestor of HEAD but not HEAD: proves the MR's commit is used, not main's tip.
  _sha_case "resolve_mr_merge_sha uses merge_commit_sha, not HEAD" "$sha_a" "{\"merge_commit_sha\":\"$sha_a\",\"squash_commit_sha\":null}"
  _sha_case "resolve_mr_merge_sha falls back to squash_commit_sha" "$sha_a" "{\"merge_commit_sha\":null,\"squash_commit_sha\":\"$sha_a\"}"
  _sha_case "resolve_mr_merge_sha fails closed with no SHA" "" '{"merge_commit_sha":null,"squash_commit_sha":null}'
  # Retry: SHA populated only on a later read succeeds; never populated fails closed after 5 reads.
  _stub_reset 0; echo '{"merge_commit_sha":null,"squash_commit_sha":null}' > "$stub/api.1"
  echo '{"merge_commit_sha":null,"squash_commit_sha":null}' > "$stub/api.2"
  echo "{\"merge_commit_sha\":\"$sha_a\"}" > "$stub/api.5"
  got="$(cd "$tmp/1821-repo" && MR_SHA_RETRY_SLEEP=0 GLAB_STUB_DIR="$stub" PATH="$stub/bin:$PATH" resolve_mr_merge_sha 7 2>/dev/null)" || true
  if [[ "$got" == "$sha_a" ]]; then echo "SELF-TEST OK: resolve_mr_merge_sha retries until the SHA is populated"
  else echo "SELF-TEST FAILED: resolve_mr_merge_sha retries until the SHA is populated (got '$got')" >&2; rc=1; fi
  _stub_reset 0; echo '{"merge_commit_sha":null,"squash_commit_sha":null}' > "$stub/api.1"
  got="$(cd "$tmp/1821-repo" && MR_SHA_RETRY_SLEEP=0 GLAB_STUB_DIR="$stub" PATH="$stub/bin:$PATH" resolve_mr_merge_sha 7 2>/dev/null)" && gotrc=0 || gotrc=$?
  if [[ $gotrc -ne 0 && -z "$got" && "$(cat "$stub/n")" -eq 10 ]]; then echo "SELF-TEST OK: resolve_mr_merge_sha fails closed after 5 attempts (merge+squash read each)"
  else echo "SELF-TEST FAILED: resolve_mr_merge_sha must fail closed after 5 attempts (rc=$gotrc reads=$(cat "$stub/n"))" >&2; rc=1; fi
  _sha_case "resolve_mr_merge_sha fails closed when the SHA is not in local history" "" '{"merge_commit_sha":"0123456789abcdef0123456789abcdef01234567"}'

  # #2019: a GA patch re-pins the archived snapshot's install pages; nothing else does.
  [[ "$(docs_patch_slug 1.3.1)" == "v1.3" && -z "$(docs_patch_slug 1.3.0)" && -z "$(docs_patch_slug 1.3.1-rc.1)" ]] \
    && echo "SELF-TEST OK: docs_patch_slug names the minor only for a GA patch" \
    || { echo "SELF-TEST FAILED: docs_patch_slug" >&2; rc=1; }
  snap="$tmp/2019-snap/v1.3"; mkdir -p "$snap/getting-started"
  printf 'x\nAPP_VERSION=v1.3.0\ny\n' > "$snap/getting-started/installation.md"
  printf -- '  --set backend.image.tag=v1.3.0 \\\n  --set frontend.image.tag=v1.3.0\nSet `backend.image.tag` too.\n' > "$snap/getting-started/kubernetes.mdx"
  mkdir -p "$snap/administration"
  printf -- '  --set backend.image.tag=v1.3.0 \\\n  --set frontend.image.tag=v1.3.0\nFrom 1.4 back to 1.3.0.\n' > "$snap/administration/zero-downtime-upgrade.md"
  changed="$(pin_docs_snapshot "$snap" v1.3.1)"
  if grep -qx 'APP_VERSION=v1.3.1' "$snap/getting-started/installation.md" \
    && grep -q 'backend.image.tag=v1.3.1 ' "$snap/getting-started/kubernetes.mdx" \
    && grep -q 'frontend.image.tag=v1.3.1$' "$snap/getting-started/kubernetes.mdx" \
    && grep -q 'Set `backend.image.tag` too.' "$snap/getting-started/kubernetes.mdx" \
    && [[ "$(grep -c 'image.tag=v1.3.1' "$snap/administration/zero-downtime-upgrade.md")" == 2 ]] \
    && grep -qx 'From 1.4 back to 1.3.0.' "$snap/administration/zero-downtime-upgrade.md" \
    && [[ "$(printf '%s\n' "$changed" | wc -l | tr -d ' ')" == 3 ]]; then
    echo "SELF-TEST OK: pin_docs_snapshot re-pins the snapshot's installation, kubernetes and zero-downtime upgrade pages"
  else
    echo "SELF-TEST FAILED: pin_docs_snapshot (changed: $changed)" >&2; rc=1
  fi

  [[ $rc -eq 0 ]] && echo "release: self-test passed."
  exit $rc
fi

# A patch on a release line (#3640). It computes the version, runs one stage at a time, and
# shares the checks and file rewrites below. Without --line, LINE is empty and the script
# releases from main.
LINE=""
for arg in "$@"; do
  case "$arg" in
    --line|--line=*)
      # shellcheck source=scripts/release-line.sh
      source "$(dirname "$0")/release-line.sh"
      line_parse_args "$@" || exit $?
      if [[ "$LINE_STAGE" == status ]]; then line_py status "$LINE" || exit 1; exit 0; fi
      if [[ "$LINE_STAGE" == docs ]]; then line_docs || exit 1; exit 0; fi
      set -- "${LINE_ARGS[@]}"
      break
      ;;
  esac
done

# -y/--yes (also RELEASE_ASSUME_YES=1) skips the release-notes confirmation
# gate below (confirm_release_notes). Stripped from "$@" before the
# positional VERSION arg is read so it can appear in either position:
# `release.sh -y 1.2.0` or `release.sh 1.2.0 -y`.
ASSUME_YES=false
[[ "${RELEASE_ASSUME_YES:-0}" == "1" ]] && ASSUME_YES=true
# --summary-file <path> (also RELEASE_SUMMARY_FILE) names the approved roll-up
# summary for a stable release (#1995); captured into its own variable, not the
# space-joined REST, so a path with spaces survives.
SUMMARY_FILE="${RELEASE_SUMMARY_FILE:-}"
EXPECT_SUMMARY_FILE=false
REST=""
for arg in "$@"; do
  if $EXPECT_SUMMARY_FILE; then SUMMARY_FILE="$arg"; EXPECT_SUMMARY_FILE=false; continue; fi
  case "$arg" in
    -y|--yes) ASSUME_YES=true ;;
    --summary-file) EXPECT_SUMMARY_FILE=true ;;
    --summary-file=*) SUMMARY_FILE="${arg#--summary-file=}" ;;
    *) REST="$REST $arg" ;;
  esac
done
if $EXPECT_SUMMARY_FILE; then
  echo "Error: --summary-file needs a path." >&2
  exit 1
fi
# shellcheck disable=SC2086
set -- $REST

# Exactly one positional argument: an unrecognized extra (`1.3.0 --dry-run`) must not
# be dropped and followed by a real release (#2824).
if [[ $# -ne 1 || -z "$1" ]]; then
  echo "Usage: $0 [-y|--yes] [--summary-file <path>] <version>  (e.g. 0.2.0-beta.1)" >&2
  exit 2
fi
VERSION="$1"

TAG="v${VERSION}"
TODAY=$(date +%Y-%m-%d)

# Validate semver: MAJOR.MINOR.PATCH or MAJOR.MINOR.PATCH-label.N
if ! grep -qE '^[0-9]+\.[0-9]+\.[0-9]+(-[a-z]+\.[0-9]+)?$' <<<"$VERSION"; then
  echo "Error: '$VERSION' is not valid semver (e.g. 1.2.3 or 1.2.3-beta.1)" >&2
  exit 1
fi

# State what this tag will do to :latest, via the same classifier
# backend-manifest/frontend-manifest use (scripts/classify-release-tag.sh) —
# printed now, before anything is tagged or pushed, so a wrong expectation is
# visible immediately rather than discovered after the fact. This can't prove
# the CI jobs themselves behave correctly (that's what
# latest-tag-stability-check, run inside the tag pipeline, is for) — it only
# proves the two agree on intent. See classify-release-tag.sh for the
# 2026-10 incident both exist to prevent a recurrence of.
if ! CLASSIFY_OUT="$(bash "$(dirname "$0")/classify-release-tag.sh" "$TAG")"; then
  echo "Error: could not tell what ${TAG} would do to :latest (see above); nothing was changed" >&2
  exit 1
fi
STABLE="$(echo "$CLASSIFY_OUT" | sed -n 's/^STABLE=//p')"
ALIASES="$(echo "$CLASSIFY_OUT" | sed -n 's/^ALIASES=//p')"
if [[ "$ALIASES" == latest,* ]]; then
  echo "This is a STABLE release: backend:latest/frontend:latest (and :${ALIASES#latest,}) will move to ${TAG} on both registries once the tag pipeline's manifest jobs run."
elif [[ "$STABLE" == "true" && -n "$ALIASES" ]]; then
  echo "This is a STABLE release on an older line: :${ALIASES} will move to ${TAG}, and backend:latest/frontend:latest will NOT be touched, because a newer stable release exists."
elif [[ "$STABLE" == "true" ]]; then
  echo "This is a STABLE release, but a newer patch of the same minor exists: no alias will be touched — only the exact ${TAG} image tag is published."
else
  echo "This is a PRE-RELEASE (${TAG}): backend:latest/frontend:latest will NOT be touched — only the exact ${TAG} image tag is published."
fi

# Clean working tree required
if ! git diff --quiet || ! git diff --cached --quiet; then
  echo "Error: working tree is not clean" >&2
  exit 1
fi

# Check tag doesn't already exist.
#
# A here-string, not `git tag | grep -q`: under `set -o pipefail`, `grep -q`
# exits at its first match and SIGPIPEs `git tag`, the pipeline reports 141,
# and an EXISTING tag reads as absent — a race on how much `git` flushed
# before the pipe closed, so it passes on a repo with few tags and fails once
# there are enough that `grep` matches before `git tag` finishes writing.
if grep -qxF "$TAG" <<<"$(git tag)"; then
  echo "Error: tag $TAG already exists" >&2
  exit 1
fi
refuse_if_published "${RELEASE_REMOTE:-origin}" "$TAG" || exit 1
check_latest_not_drifted || exit 1
if [[ -n "$LINE" && "$LINE_STAGE" == plan ]]; then
  # A line's dry run commits nothing, and /patch starts with it: list the issues and print the plan.
  security_deferred_gate_for_tag "$STABLE" "$TAG" 2>&1 | sed 's/^Error:/WARN:/' \
    || echo "WARN: only this dry run goes on. Every other stage refuses ${TAG} until the security::deferred gate passes." >&2
else
  security_deferred_gate_for_tag "$STABLE" "$TAG" || exit 1
fi
# Resolve the roll-up summary before branching so a missing/blank one stops the
# cut with nothing to clean up (#1995).
RELEASE_SUMMARY_TEXT="$(resolve_release_summary "$VERSION" "$SUMMARY_FILE")" || exit 1
# The MR- and main-pipeline waits, validated now while a bad value costs nothing (#2992).
PIPELINE_TIMEOUT="$(resolve_pipeline_timeout)" || exit 1
PIPELINE_POLLS=$(( (PIPELINE_TIMEOUT + PIPELINE_POLL_SECONDS - 1) / PIPELINE_POLL_SECONDS ))

if [[ -n "$LINE" ]]; then
# The branch exists: /patch made it from the previous tag. Every stage but the first ends here.
line_stage
else
# Create release branch from latest main
git checkout main
git pull origin main
# Before the release branch exists, so a taken chart version stops the cut with
# nothing to clean up (#2375). Reads Chart.yaml from the freshly pulled main.
check_chart_version_free "$TAG" || exit 1
RELEASE_BRANCH="chore/release-${VERSION}"
git checkout -b "$RELEASE_BRANCH"
fi

# ─── Release notes — resolved and confirmed before any manifest is touched ──
#
# Assemble pending changelog.d/ fragments into CHANGELOG.md's [Unreleased]
# section and extract the notes that will both open the new dated CHANGELOG
# section and become the GitLab Release page body (glab release create
# --notes-file, further down). Doing this immediately after the branch
# checkout — before .env.example, the frontend/README/docs seds below, and
# the CHANGELOG rotation itself — means an empty or unconfirmed summary
# aborts a tree that has had nothing but a branch checkout done to it, not
# one with a half-finished set of file edits already applied. Mirrors why
# TruePPM's release.sh resolves its own release summary before bumping
# anything (release-default-summary.py).
abort_release_branch() {
  git reset --hard HEAD
  # A patch branch holds the fixes: undo this run's edits and keep it.
  [[ -z "$LINE" ]] || return 0
  git checkout main
  git branch -D "$RELEASE_BRANCH"
}

if [[ -d changelog.d ]]; then
  scripts/assemble-changelog.sh || { echo "Error: changelog assembly failed" >&2; abort_release_branch; exit 1; }
fi

if ! grep -q "## \[Unreleased\]" CHANGELOG.md; then
  echo "Error: CHANGELOG.md has no [Unreleased] section" >&2
  abort_release_branch
  exit 1
fi

# Extract the unreleased notes (everything between [Unreleased] header and next ## heading)
RELEASE_NOTES=$(awk '/^## \[Unreleased\]/{found=1; next} found && /^## \[/{exit} found{print}' CHANGELOG.md \
  | sed '/^[[:space:]]*$/d' | sed '/^---[[:space:]]*$/d')

if release_body_is_empty "$RELEASE_SUMMARY_TEXT" "$RELEASE_NOTES"; then
  echo "Error: CHANGELOG.md [Unreleased] section is empty and there is no roll-up summary — add release notes before releasing." >&2
  abort_release_branch
  exit 1
fi

# The body shown, written to CHANGELOG.md and posted to the Release page is the
# approved roll-up summary (if any) followed by the assembled fragment notes.
RELEASE_BODY="$(combine_release_notes "$RELEASE_SUMMARY_TEXT" "$RELEASE_NOTES")"

confirm_release_notes "$RELEASE_BODY" || {
  echo "Aborted by operator — no release cut." >&2
  abort_release_branch
  exit 1
}

# Rotate CHANGELOG: rename [Unreleased] → [v{VERSION}] and prepend a fresh
# [Unreleased] — single pass; see rotate_changelog above for why a
# rename-then-prepend two-step leaves a self-perpetuating orphan divider.
TMP=$(mktemp)
rotate_changelog_with_summary CHANGELOG.md "$VERSION" "$TODAY" "$RELEASE_SUMMARY_TEXT" > "$TMP" && mv "$TMP" CHANGELOG.md

if ! grep -q "^## \[${VERSION}\] — ${TODAY}$" CHANGELOG.md; then
  echo "Error: CHANGELOG rotation did not produce a [${VERSION}] section" >&2
  abort_release_branch
  exit 1
fi

# Update .env.example
# APP_VERSION is the v-prefixed image tag (matches the tags CI actually
# publishes to GHCR), not the bare VERSION -- #1174. The backend strips the
# "v" itself before serving GET /api/v1/version/ (visiban/utils.py).
sed_inplace "s/^APP_VERSION=.*/APP_VERSION=${TAG}/" .env.example

# Update frontend/package.json — Vite injects this as __APP_VERSION__ at build time
# so the Settings → About page reads the version from here.
sed_inplace "s/\"version\": \".*\"/\"version\": \"${VERSION}\"/" frontend/package.json

# Update README.md Docker image version examples
# The release badge is now a dynamic shields.io/github badge — no sed needed.
# Matches lines like: docker pull ghcr.io/visiban/visiban/backend:v1.0.0-rc.10
sed_inplace "s|ghcr.io/visiban/visiban/backend:v[^ ]*|ghcr.io/visiban/visiban/backend:${TAG}|g" README.md
sed_inplace "s|ghcr.io/visiban/visiban/frontend:v[^ ]*|ghcr.io/visiban/visiban/frontend:${TAG}|g" README.md

# Update docs/getting-started/installation.md APP_VERSION example
# Same v-prefixed tag form as .env.example above -- #1174.
sed_inplace "s|^APP_VERSION=.*|APP_VERSION=${TAG}|" docs/getting-started/installation.md
# An older line's Kubernetes page still has the image.tag= pins that main dropped (#3387).
[[ -z "$LINE" ]] || pin_docs_snapshot docs "$TAG" >/dev/null

# Update docs/index.md's pre-release/stable banner.
#
# All three banner-rewrite blocks below (rc, alpha/beta, GA) match the same
# widened header set `(Release candidate|Pre-release|Latest release)` — not
# just their own stage's header — because a version can transition through
# any stage boundary (alpha -> beta, beta -> rc, or straight to GA) and the
# awk fallback has to recognize whatever banner the *previous* release left
# behind, not just the one its own stage normally writes (#1265).
#
# Matches "**MAJOR.MINOR.PATCH-rc.N**" (just the version bolded, not the whole phrase)
# and "Earlier release candidates (rc.1–rc.N) are superseded..."
if grep -qE '^[0-9]+\.[0-9]+\.[0-9]+-rc\.[0-9]+$' <<<"$VERSION"; then
  RC_NUM=$(echo "$VERSION" | grep -oE 'rc\.[0-9]+')
  PREV_RC_NUM=$(( $(echo "$RC_NUM" | grep -oE '[0-9]+$') - 1 ))
  sed_inplace "s|\*\*[0-9][0-9.]*-rc\.[0-9]*\*\*|**${VERSION}**|g" docs/index.md
  sed_inplace "s|Earlier release candidates (rc\.1–rc\.[0-9]*)|Earlier release candidates (rc.1–rc.${PREV_RC_NUM})|" docs/index.md
  # First RC of a cycle: docs/index.md still holds the previous cycle's GA
  # "Latest release" banner (or, now that alpha/beta are wired up, that
  # cycle's own "Pre-release" banner), so the seds above find nothing to
  # rewrite. Convert it into the release-candidate banner (mirror of the GA
  # branch below) so the RC verification and the docs gate both pass.
  if ! rc_banner_is_current docs/index.md "$VERSION"; then
    TMP_INDEX=$(mktemp)
    awk -v ver="$VERSION" '
      /^!!! (warning|note) "(Release candidate|Pre-release|Latest release)"/ {
        print "!!! warning \"Release candidate\""
        print "    **" ver "** is the current stable release candidate for the upcoming release. Help test it and [report issues](https://gitlab.com/visiban/visiban/-/issues) before the stable release. See the [installation guide](getting-started/installation.md) to get started."
        skip = 1
        next
      }
      skip && /^    / { next }
      { skip = 0; print }
    ' docs/index.md > "$TMP_INDEX" && mv "$TMP_INDEX" docs/index.md
  fi
elif grep -qE '^[0-9]+\.[0-9]+\.[0-9]+-(alpha|beta)\.[0-9]+$' <<<"$VERSION"; then
  # alpha/beta: same two-path structure as rc above (bump-in-place sed, then
  # a first-of-cycle awk fallback), but deliberately its own, more cautious
  # wording -- an alpha/beta is not "the current release candidate" (#1265).
  # No "Earlier release candidates" bookkeeping either; that list is
  # rc-cycle-specific and alpha/beta don't have an equivalent convention yet.
  sed_inplace "s|\*\*[0-9][0-9.]*-\(alpha\|beta\)\.[0-9]*\*\* is a pre-release development build|**${VERSION}** is a pre-release development build|" docs/index.md
  if ! dev_banner_is_current docs/index.md "$VERSION"; then
    TMP_INDEX=$(mktemp)
    awk -v ver="$VERSION" '
      /^!!! (warning|note) "(Release candidate|Pre-release|Latest release)"/ {
        print "!!! warning \"Pre-release\""
        print "    **" ver "** is a pre-release development build of the upcoming release — expect bugs and breaking changes. [Report issues](https://gitlab.com/visiban/visiban/-/issues) or see the [installation guide](getting-started/installation.md) if you want to try it early."
        skip = 1
        next
      }
      skip && /^    / { next }
      { skip = 0; print }
    ' docs/index.md > "$TMP_INDEX" && mv "$TMP_INDEX" docs/index.md
  fi
elif grep -qE '^[0-9]+\.[0-9]+\.[0-9]+$' <<<"$VERSION"; then
  # GA: replace whatever pre-release admonition (header + indented body) is
  # currently there with the stable "Latest release" banner. Without this the
  # GA docs shipped carrying the previous banner and it was fixed by hand
  # every release (#1083). Also matches an existing "Latest release" banner
  # so re-running is a no-op apart from the version.
  # scripts/check-docs-version-accuracy.sh asserts the result in CI and on
  # the tag pipeline.
  TMP_INDEX=$(mktemp)
  awk -v ver="$VERSION" -v tag="$TAG" '
    /^!!! (warning|note) "(Release candidate|Pre-release|Latest release)"/ {
      print "!!! note \"Latest release\""
      print "    **" ver "** is the current stable release. See the [release notes](https://gitlab.com/visiban/visiban/-/releases/" tag ") for what'"'"'s new, and the [installation guide](getting-started/installation.md) to get started."
      skip = 1
      next
    }
    skip && /^    / { next }
    { skip = 0; print }
  ' docs/index.md > "$TMP_INDEX" && mv "$TMP_INDEX" docs/index.md
fi

# CHANGELOG.md was already assembled, extracted (into $RELEASE_NOTES),
# confirmed, and rotated to [${VERSION}] — ${TODAY} right after the branch
# checkout above, before this or any other file was touched.

# Pin the Helm chart to the release version so users deploying the chart get
# the exact matching image, not a moving tag.
#
# docker-compose.prod.yml is deliberately NOT rewritten here (#1074).  It used
# to be a candidate for the same treatment — two `sed` lines used to try to
# replace the backend/frontend image references with a literal ${TAG}, but
# they matched a quoted `"...:${APP_VERSION:-...}"` form this file has not
# used since before `${APP_VERSION:-latest}` templating was introduced, so
# they had been silently no-op-ing every release (the WARN check below caught
# the resulting drift, but only as a review-time warning, never a blocker).
# Rewriting the compose file's image line per release would also remove the
# operator's ability to select a version via `.env` — the deliberate design
# check-compose-image-pins.sh documents ("an operator selects the release
# through .env"). The fix for the mutable-`latest` default is instead
# fail-closed `${APP_VERSION:?...}` in docker-compose.prod.yml itself; see the
# consistency check below, which now guards THAT instead of a release-tag pin
# that was never actually happening. That check (like the rest of the
# version-consistency block below) now aborts the release on failure — it is
# no longer a review-time-only warning (#1269).
TMP=$(mktemp)
pin_helm_tags helm/visiban/values.yaml "$TAG" > "$TMP" && mv "$TMP" helm/visiban/values.yaml

# Bump the chart's appVersion to match this release. The bare VERSION (no
# "v" prefix), matching frontend/package.json's version field and what the
# helm-publish CI job's hard-fail check compares against (#1268).
TMP=$(mktemp)
bump_chart_app_version helm/visiban/Chart.yaml "$VERSION" > "$TMP" && mv "$TMP" helm/visiban/Chart.yaml

# Cut the docs version (#2019). A GA minor (X.Y.0) gets its own archived docs
# version: docs/ as of this release is converted into
# docs-site/src/content/docs/vX.Y/, its sidebar recorded, and vX.Y added to
# docs-site/docs-versions.mjs. After the tag's pipeline publishes, / serves
# this release and /vX.Y/ keeps it at a stable address. Runs after the docs/
# rewrites above, so the snapshot carries this release's banner and pins.
# Pre-releases and patch releases do not cut a version. The cut is atomic
# (docs-site/scripts/write-version.mjs): a failure leaves no partial version.
# Recovery: docs/maintainers/docs-site.md ("When a cut fails").
DOCS_CUT=""
if grep -Eq '^[0-9]+\.[0-9]+\.0$' <<<"$VERSION"; then
  DOCS_SLUG="v${VERSION%.0}"
  echo "Cutting docs version ${DOCS_SLUG}..."
  if ! (cd docs-site && npm ci --ignore-scripts --no-audit --no-fund >/dev/null && node scripts/cut-version.mjs "$DOCS_SLUG" "$TAG"); then
    echo "ERROR: cutting docs version ${DOCS_SLUG} failed. Fix the cause (npm run check:mdx names" >&2
    echo "       an unparseable page) and rerun; see docs/maintainers/docs-site.md." >&2
    abort_release_branch
    exit 1
  fi
  DOCS_CUT="docs-site/docs-versions.mjs docs-site/src/content/docs/${DOCS_SLUG} docs-site/src/content/versions/${DOCS_SLUG}.json"
fi
# A GA patch (X.Y.Z, Z > 0) cuts nothing, but / and /vX.Y/ are built from the
# vX.Y snapshot: give its install pages the same pins as docs/ above (#2019).
DOCS_PATCH_SLUG="$(docs_patch_slug "$VERSION")"
if [ -n "$DOCS_PATCH_SLUG" ]; then
  if [ -d "docs-site/src/content/docs/${DOCS_PATCH_SLUG}" ]; then
    DOCS_CUT="$(pin_docs_snapshot "docs-site/src/content/docs/${DOCS_PATCH_SLUG}" "$TAG" | tr '\n' ' ')"
    echo "Pinned ${TAG} in the ${DOCS_PATCH_SLUG} docs snapshot: ${DOCS_CUT}"
  else
    echo "NOTE: no docs-site/src/content/docs/${DOCS_PATCH_SLUG}/ snapshot; its install pins are not updated." >&2
  fi
fi

echo "Updated .env.example, helm/visiban/values.yaml, helm/visiban/Chart.yaml, frontend/package.json, CHANGELOG.md, README.md, docs/index.md, docs/getting-started/installation.md${DOCS_CUT:+, and docs-site: ${DOCS_CUT}}"

# Verify version consistency across key files
echo "Verifying version consistency..."
ERRORS=0

# .env.example must contain the v-prefixed image tag, not the bare version
if ! grep -q "APP_VERSION=${TAG}" .env.example; then
  echo "  WARN: .env.example does not contain APP_VERSION=${TAG}" >&2
  ERRORS=$((ERRORS + 1))
fi

# frontend/package.json must contain the version
if ! grep -q "\"version\": \"${VERSION}\"" frontend/package.json; then
  echo "  WARN: frontend/package.json does not contain version ${VERSION}" >&2
  ERRORS=$((ERRORS + 1))
fi

# README.md docker pull examples must reference the tag
if ! grep -q "ghcr.io/visiban/visiban/backend:${TAG}" README.md; then
  echo "  WARN: README.md docker pull example does not reference ${TAG}" >&2
  ERRORS=$((ERRORS + 1))
fi

# docs/getting-started/installation.md must reference the v-prefixed tag
if ! grep -q "APP_VERSION=${TAG}" docs/getting-started/installation.md; then
  echo "  WARN: docs/getting-started/installation.md does not reference APP_VERSION=${TAG}" >&2
  ERRORS=$((ERRORS + 1))
fi

# docs/index.md must reference the RC number (for RC releases)
if grep -qE 'rc\.[0-9]+' <<<"$VERSION"; then
  RC_NUM=$(echo "$VERSION" | grep -oE 'rc\.[0-9]+')
  if ! rc_banner_is_current docs/index.md "$VERSION"; then
    echo "  WARN: docs/index.md does not reference ${RC_NUM} as current RC" >&2
    ERRORS=$((ERRORS + 1))
  fi
fi

# docs/index.md must reference the pre-release version (for alpha/beta releases)
if grep -qE '\-(alpha|beta)\.[0-9]+$' <<<"$VERSION"; then
  if ! dev_banner_is_current docs/index.md "$VERSION"; then
    echo "  WARN: docs/index.md does not reference ${VERSION} as the current pre-release" >&2
    ERRORS=$((ERRORS + 1))
  fi
fi

# docs/index.md must carry the stable banner for a GA release
if grep -qE '^[0-9]+\.[0-9]+\.[0-9]+$' <<<"$VERSION"; then
  if ! grep -qF "**${VERSION}** is the current stable release." docs/index.md \
     || grep -qiE 'release candidate|pre-release development build' docs/index.md; then
    echo "  WARN: docs/index.md does not carry the GA banner for ${VERSION}" >&2
    ERRORS=$((ERRORS + 1))
  fi
fi

# Cross-check with the same gate CI runs on main and on the tag pipeline
# (stale "Coming in X" callouts, RC banner on GA, stale install pins).
if ! scripts/check-docs-version-accuracy.sh >&2; then
  echo "  WARN: scripts/check-docs-version-accuracy.sh reported violations (see above)" >&2
  ERRORS=$((ERRORS + 1))
fi

# docker-compose.prod.yml must still fail closed on a missing APP_VERSION —
# not have drifted back to a silent `:-latest`/`:-` default (#1074). This
# replaces a release-tag-pin check that had been silently passing/warning on
# a rewrite (see the comment above the Helm pin, above) that was not actually
# happening; check-compose-image-pins.sh deliberately does not cover this
# (first-party ${APP_VERSION} references are out of its scope), so this is
# the only gate that would catch that regression.
if [[ "$(grep -c 'APP_VERSION:?' docker-compose.prod.yml)" -lt 4 ]]; then
  echo "  WARN: docker-compose.prod.yml no longer fail-closes on APP_VERSION in all 4 places (backend-init/backend/scheduler/frontend-build) — check it has not reverted to a silent 'latest' default" >&2
  ERRORS=$((ERRORS + 1))
fi

# helm/visiban/values.yaml must reference the release tag
if ! grep -q "tag: \"${TAG}\"" helm/visiban/values.yaml; then
  echo "  WARN: helm/visiban/values.yaml does not reference image tag ${TAG}" >&2
  ERRORS=$((ERRORS + 1))
fi

# helm/visiban/Chart.yaml's appVersion must match the release version — the
# helm-publish CI job hard-fails on this at tag time (#1268), so catching it
# here fails fast instead of after every other tag-pipeline job (images,
# manifests, GitHub release, docs deploy) has already published.
if ! grep -q "^appVersion: \"${VERSION}\"" helm/visiban/Chart.yaml; then
  echo "  WARN: helm/visiban/Chart.yaml appVersion does not match ${VERSION}" >&2
  ERRORS=$((ERRORS + 1))
fi

# Fail closed — do not let a drifted version reference reach a commit, an MR,
# or a tag. This used to only print a summary line and let ERRORS accumulate
# past it, so `git add`/`commit`/`push` ran regardless of how many checks
# failed; #1268's stale Chart.yaml appVersion shipped exactly that way, past a
# WARN this block printed and nobody blocked on. No override: every check
# above is expected to pass on every release (the RC/alpha-beta/GA docs/index.md
# checks are mutually exclusive by construction, so exactly one of them
# applies per release and none of them legitimately fires alongside a pass).
#
# Nothing has been committed yet at this point (the branch was only checked
# out and its working tree edited), so `abort_release_branch` fully undoes
# every rewrite this script made above — .env.example, frontend/package.json,
# README.md, CHANGELOG.md, docs/index.md, docs/getting-started/installation.md,
# helm/visiban/values.yaml,
# helm/visiban/Chart.yaml, and any changelog.d/ fragments assemble-changelog.sh
# deleted — via `git reset --hard`, back to `main`, release branch deleted.
if [[ "$ERRORS" -gt 0 ]]; then
  echo "" >&2
  echo "Error: ${ERRORS} version consistency check(s) failed (see WARN lines above)." >&2
  echo "Refusing to commit, push, or tag a release with drifted version references." >&2
  if [[ -n "$LINE" ]]; then
    echo "Rolling back: resetting the working tree. ${RELEASE_BRANCH} and its commits are kept." >&2
  else
    echo "Rolling back: resetting the working tree, deleting ${RELEASE_BRANCH}, and returning to main. No files were left modified — nothing to git checkout by hand." >&2
  fi
  abort_release_branch
  exit 1
fi

# Commit and push branch
# Include changelog.d/ so that fragment deletions from assemble-changelog.sh
# are committed — without this, deleted fragments are left as unstaged changes
# and re-accumulate on main after the next pull.
git add CHANGELOG.md .env.example docker-compose.prod.yml \
        frontend/package.json README.md docs/index.md docs/getting-started/installation.md \
        helm/visiban/values.yaml helm/visiban/Chart.yaml changelog.d/
# shellcheck disable=SC2086 # DOCS_CUT is a space-separated path list, or empty.
[ -z "$DOCS_CUT" ] || git add $DOCS_CUT
# The tree was clean before this script's edits, so on a line every tracked change is one of them.
[[ -z "$LINE" ]] || git add -u
git commit -m "chore: release ${TAG}"
if [[ -n "$LINE" ]]; then line_prepared; exit 0; fi
git push -u origin "$RELEASE_BRANCH"

echo "Pushed branch $RELEASE_BRANCH"

# Create MR
echo "Creating merge request..."
MR_URL=$(glab mr create --title "chore: release ${TAG}" \
  --description "Bump APP_VERSION to ${VERSION} and rotate CHANGELOG." \
  --target-branch main --yes 2>&1 | grep -oE 'https://[^ ]+')
MR_NUM=$(echo "$MR_URL" | grep -oE '[0-9]+$')

# Wait for the MR pipeline to reach a terminal state, THEN merge — a plain
# `glab mr merge`, not `--when-pipeline-succeeds`. The latter asks GitLab to
# watch for us and fired at least once before GitLab had created the pipeline
# object yet (nothing was there to watch), which 405s and nothing retries it —
# the release then sits merged-looking in the terminal but not actually merged.
# Polling for the pipeline's own status ourselves removes that race.
echo "Waiting for MR !${MR_NUM}'s pipeline..."
PIPELINE_STATUS=""
MR_WAIT_START=$SECONDS
for _ in $(seq 1 "$PIPELINE_POLLS"); do  # MR wait
  PIPELINE_STATUS=$(glab api "projects/:id/merge_requests/${MR_NUM}" 2>/dev/null \
    | python3 -c "import json,sys; d=json.load(sys.stdin); print((d.get('head_pipeline') or {}).get('status') or '')" 2>/dev/null || true)
  case "$PIPELINE_STATUS" in
    success) break ;;
    failed|canceled)
      echo "Error: MR !${MR_NUM} pipeline ${PIPELINE_STATUS}. Fix on the branch and re-run, or merge manually once green." >&2
      exit 1
      ;;
  esac
  sleep "$PIPELINE_POLL_SECONDS"
done

if [[ "$PIPELINE_STATUS" != "success" ]]; then
  echo "Error: MR !${MR_NUM} pipeline did not reach success within ${PIPELINE_TIMEOUT}s (waited $((SECONDS - MR_WAIT_START))s; last seen: '${PIPELINE_STATUS}'). RELEASE_PIPELINE_TIMEOUT sets the wait." >&2
  echo "Nothing is merged or tagged. Once it is green, merge MR !${MR_NUM}, then wait for main's pipeline at the merge commit and tag it, push the tag and create the release (see the main-pipeline timeout steps in docs/maintainers/known-ci-failures.md)." >&2
  exit 1
fi

echo "Pipeline green. Merging MR !${MR_NUM}..."
merge_release_mr "$MR_NUM" || exit 1

# Wait for the merge to actually land.
echo "Waiting for merge to complete..."
STATE=""
for _ in $(seq 1 30); do
  STATE=$(glab mr view "$MR_NUM" 2>&1 | grep '^state:' | awk '{print $2}')
  [[ "$STATE" == "merged" ]] && break
  sleep 5
done

if [[ "$STATE" != "merged" ]]; then
  echo "Error: MR !${MR_NUM} did not merge. Merge manually, then tag." >&2
  exit 1
fi

git checkout main
git pull origin main

# The MR pipeline going green is not the same promise as the branch pipeline
# at this commit going green — pipelines trigger per ref, so a `push` pipeline
# on `main` can run a different job set (via `rules:`) than the
# `merge_request_event` pipeline that just passed. Tagging from a commit whose
# own branch pipeline never ran, or failed, publishes from an unproven state —
# confirm the pipeline AT THIS COMMIT, not merely the newest one on the branch.
MERGE_SHA=$(resolve_mr_merge_sha "$MR_NUM") || exit 1
echo "Confirming main's own pipeline at ${MERGE_SHA:0:8}..."
MAIN_PIPELINE_STATUS=""
MAIN_WAIT_START=$SECONDS
for _ in $(seq 1 "$PIPELINE_POLLS"); do  # main wait
  MAIN_PIPELINE_STATUS=$(glab api "projects/:id/pipelines?sha=${MERGE_SHA}&ref=main&source=push&per_page=1" 2>/dev/null \
    | python3 -c "import json,sys; d=json.load(sys.stdin); print((d[0]['status'] if d else ''))" 2>/dev/null || true)
  case "$MAIN_PIPELINE_STATUS" in
    success) break ;;
    canceled)
      # A newer merge to main auto-cancels a running main pipeline's
      # interruptible jobs (#2421). The tag still needs THIS commit green.
      echo "Error: main's pipeline at ${MERGE_SHA:0:8} was canceled, usually because a newer merge to main superseded it (#2421). Retry that pipeline's canceled jobs, then re-run once it is green. See docs/maintainers/known-ci-failures.md#superseded-pipelines-end-canceled" >&2
      exit 1
      ;;
    failed)
      echo "Error: main's pipeline at ${MERGE_SHA:0:8} ${MAIN_PIPELINE_STATUS}. Do not tag a commit whose own pipeline failed — fix forward and re-run." >&2
      exit 1
      ;;
  esac
  sleep "$PIPELINE_POLL_SECONDS"
done

if [[ "$MAIN_PIPELINE_STATUS" != "success" ]]; then
  echo "Error: main's pipeline at ${MERGE_SHA:0:8} did not reach success within ${PIPELINE_TIMEOUT}s (waited $((SECONDS - MAIN_WAIT_START))s; last seen: '${MAIN_PIPELINE_STATUS}'). RELEASE_PIPELINE_TIMEOUT sets the wait." >&2
  # Keep the approved notes on disk: they are what the GitLab Release must carry.
  NOTES_KEEP="$(mktemp "${TMPDIR:-/tmp}/release-notes-${TAG}.XXXXXX")"
  write_release_notes_file "$RELEASE_BODY" "$NOTES_KEEP"
  print_finish_by_hand "$TAG" "$MERGE_SHA" "$NOTES_KEEP" "$STABLE"
  exit 1
fi

# Tag the MR's merge commit (lightweight), not whatever HEAD is after the pull.
git tag "$TAG" "$MERGE_SHA"
git push origin "$TAG"

echo "Pushed tag $TAG"

# Create GitLab release — use --notes-file to avoid shell escaping issues
NOTES_FILE=$(mktemp)
write_release_notes_file "$RELEASE_BODY" "$NOTES_FILE"

glab release create "$TAG" --name "$TAG" --notes-file "$NOTES_FILE"
rm -f "$NOTES_FILE"

# Close any remaining open issues in the milestone so the milestone ends clean.
# Issues closed by MR auto-close are already handled at merge time; this catches
# any audit-generated or manually-created issues that were fixed without an
# explicit "Closes #N" reference in the MR description.
#
# Only for a stable release. A pre-release (alpha/beta/rc) tags a milestone that
# is still open by definition — closing every remaining issue in it would mark
# the GA blockers as done the moment the first alpha ships. The milestone is
# closed by the stable tag that ends it.
if grep -qE '\-[a-z]+\.[0-9]+$' <<<"$VERSION"; then
  echo "Pre-release ${VERSION}: leaving milestone issues open."
else
  MILESTONE_TITLE="${VERSION%.*}.x"  # e.g. "1.0" from "1.0.3", "1.x" from "1.2.0"
  # For a major.minor.patch version, derive the milestone as major.minor.
  if [[ "$VERSION" =~ ^([0-9]+)\.([0-9]+)\.[0-9]+ ]]; then
    MILESTONE_TITLE="${BASH_REMATCH[1]}.${BASH_REMATCH[2]}"
  fi
  echo "Closing open milestone issues for '${MILESTONE_TITLE}'..."
  close_milestone_issues_or_warn "$MILESTONE_TITLE" "$(dirname "$0")/close-milestone-issues.sh"
fi

echo ""
echo "Done. Release $TAG is live. The CI tag pipeline will deploy docs.visiban.com."
