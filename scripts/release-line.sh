#!/usr/bin/env bash
# scripts/release-line.sh — the `--line X.Y` mode of scripts/release.sh (#3640).
#
# Sourced by release.sh when `--line` is given, never run by itself: it uses that
# script's functions, and release.sh's file rewrites and version checks run for a
# patch exactly as they do for a release from main.
#
# A patch goes through four stages. Each is its own command, so that nothing is
# pushed, merged or tagged without a separate decision, and each reads the state
# of the remote again:
#
#   release.sh --line X.Y --status    say which of these comes next; writes nothing
#   release.sh --line X.Y --dry-run   name the version and print the steps
#   release.sh --line X.Y             commit the version bumps and notes locally
#   release.sh --line X.Y --push      push the branch, open the merge request
#   release.sh --line X.Y --tag       after the merge: tag the MR's head, create the release
#   release.sh --line X.Y --docs      on a branch from main: the docs and changelog port, and
#                                     the record of what the patch was judged against
#
# It never merges. The rules it holds a patch to are the ones the tag pipeline's
# release-main-pipeline-guard applies afterwards (scripts/wait-for-main-pipeline.py).
#
# Run it with the patch worktree as the working directory. The script itself may
# come from another checkout: a line that was cut earlier has an older release.sh.
#
# Tests: scripts/tests/release-line.test.sh

LINE_STAGE=prepare
LINE_SECURITY=false
LINE_GO_AHEAD=false
LINE_PREV_TAG=""
LINE_JUDGED=""
LINE_ARGS=()

line_usage() {
  echo "Usage: release.sh --line X.Y [--status | --dry-run | --push | --tag | --docs [--judged <SHA>]] [--security] [--go-ahead] [-y|--yes] [--summary-file <path>]" >&2
}

line_py() { python3 "$(dirname "${BASH_SOURCE[0]}")/patch-line.py" "$@"; }

# line_parse_args <args...> — sets LINE and the LINE_* variables, and LINE_ARGS to the
# arguments release.sh goes on to parse, ending with the computed version.
line_parse_args() {
  local stages=0 next
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --line) [[ $# -ge 2 ]] || { line_usage; return 2; }; LINE="$2"; shift ;;
      --line=*) LINE="${1#--line=}" ;;
      --status) LINE_STAGE=status; stages=$((stages + 1)) ;;
      --dry-run) LINE_STAGE=plan; stages=$((stages + 1)) ;;
      --push) LINE_STAGE=push; stages=$((stages + 1)) ;;
      --tag) LINE_STAGE=tag; stages=$((stages + 1)) ;;
      --docs) LINE_STAGE=docs; stages=$((stages + 1)) ;;
      --judged) [[ -n "${2:-}" ]] || { line_usage; return 2; }; LINE_JUDGED="$2"; shift ;;
      --judged=?*) LINE_JUDGED="${1#--judged=}" ;;
      --security) LINE_SECURITY=true ;;
      --go-ahead) LINE_GO_AHEAD=true ;;
      -y|--yes) LINE_ARGS+=("$1") ;;
      --summary-file) [[ $# -ge 2 ]] || { line_usage; return 2; }; LINE_ARGS+=("$1" "$2"); shift ;;
      --summary-file=*) LINE_ARGS+=("$1") ;;
      # A version is refused too: this mode computes it.
      *) echo "Error: unexpected argument '$1' with --line" >&2; line_usage; return 2 ;;
    esac
    shift
  done
  if [[ $stages -gt 1 || -z "$LINE" || ( -n "$LINE_JUDGED" && "$LINE_STAGE" != docs ) ]]; then line_usage; return 2; fi
  # The working directory's repository is the one that is rewritten and tagged.
  if [[ -n "$(git rev-parse --show-prefix)" ]]; then
    echo "Error: run this from the top of the working tree" >&2
    return 1
  fi
  next="$(line_py next "$LINE")" || return 1
  LINE_PREV_TAG="${next%%$'\t'*}"
  LINE_ARGS+=("${next#*$'\t'}")
  # --status says which number is in hand, which is the last tag's until that one is finished.
  [[ "${LINE_STAGE:-}" == status ]] || echo "Line ${LINE}: the last stable release is ${LINE_PREV_TAG}; the next patch is v${next#*$'\t'}."
}

# line_is_security — true for a patch marked with --security, now or when it was prepared,
# and for any patch whose notes have a Security section. Leaving the flag off a later
# command does not turn the mode off. Neither does a check that cannot run: "could not look"
# is not "not a security patch".
line_is_security() {
  local out rc=0
  $LINE_SECURITY && return 0
  out="$(git config --get "branch.${RELEASE_BRANCH}.visibanSecurityPatch")" || rc=$?
  [[ $rc -gt 1 || "$out" == true ]] && return 0   # 1 means that it is not set
  # A dry run from another branch says nothing about the patch's own contents.
  out="$(git branch --show-current)" || return 0
  [[ "$out" == "$RELEASE_BRANCH" ]] || return 1
  out="$(git diff --name-only "$LINE_PREV_TAG" HEAD -- 'changelog.d/*.security.md')" || return 0
  [[ -n "$out" ]] && return 0
  out="$(line_notes)" || return 0
  grep -q '^### Security' <<<"$out"
}

# line_notes — the dated changelog section of this version at HEAD, empty before it is prepared.
line_notes() {
  local file rc=0
  file="$(mktemp)"
  git show HEAD:CHANGELOG.md > "$file" || rc=1
  sh "$(dirname "${BASH_SOURCE[0]}")/extract-release-notes.sh" "$VERSION" "$file" || rc=1
  rm -f "$file"
  return "$rc"
}

# line_check_chart_order — the patch's chart version sits where a bare `helm install`, which takes
# the highest stable chart, needs it. On the newest stable line: above the published ones, and
# below the chart of a newer pre-release, or that release's own stable chart would later rank below
# this patch. On an older line: below the newest stable one. helm-publish's --candidate guard
# checks neither bound on the newest line.
line_check_chart_order() {
  local cand versions top higher pre
  [[ "${RELEASE_SKIP_CHART_VERSION_CHECK:-}" == "1" ]] && return 0
  cand="$(chart_version_for_tag "$TAG" helm/visiban/Chart.yaml)" || {
    echo "Error: could not read the chart version from helm/visiban/Chart.yaml" >&2; return 1; }
  versions="$(env -u CHART_TAGS -u GHCR_HOST -u CHART_REPO \
    bash "$(dirname "${BASH_SOURCE[0]}")/check-chart-registry.sh" --versions)" || {
    echo "Error: could not read the published chart versions" >&2; return 1; }
  top="$(grep -E '^[0-9]+\.[0-9]+\.[0-9]+$' <<<"$versions" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1 || true)"
  if [[ -z "$top" ]]; then
    echo "Error: the registry lists no stable chart version, so the place of chart ${cand} cannot be checked" >&2
    return 1
  fi
  higher="$(printf '%s\n' "$top" "$cand" | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)"
  if [[ "$ALIASES" == latest,* ]]; then
    if [[ "$cand" == "$top" || "$higher" != "$cand" ]]; then
      echo "Error: chart ${cand} is not above ${top}, the last stable chart, so a bare \`helm install\` would not get ${TAG}. Set \`version:\` in helm/visiban/Chart.yaml above it (and below any newer pre-release's chart)." >&2
      return 1
    fi
    # The lowest pre-release base above $top, if there is one.
    pre="$(sed -nE 's/^([0-9]+\.[0-9]+\.[0-9]+)-.*/\1/p' <<<"$versions" | { cat; echo "$top"; } \
      | sort -u -t. -k1,1n -k2,2n -k3,3n | grep -Fx -A1 -- "$top" | sed -n 2p)"
    if [[ -n "$pre" && "$(printf '%s\n' "$pre" "$cand" | sort -t. -k1,1n -k2,2n -k3,3n | head -n 1)" == "$pre" ]]; then
      echo "Error: chart ${cand} is not below ${pre}, the chart of a newer pre-release, so a bare \`helm install\` would stay on ${TAG} after that release. Set \`version:\` in helm/visiban/Chart.yaml between ${top} and ${pre}." >&2
      return 1
    fi
  elif [[ "$cand" == "$top" || "$higher" != "$top" ]]; then
    echo "Error: chart ${cand} is not below ${top}, the newest stable chart, which belongs to a newer release. Set \`version:\` in helm/visiban/Chart.yaml below it." >&2
    return 1
  fi
}

line_require_go_ahead() { # <what would be pushed>
  if line_is_security && ! $LINE_GO_AHEAD; then
    echo "Error: ${TAG} is a security patch, and $1 is public the moment it is pushed. Nothing was pushed." >&2
    echo "       Once the user has said to go ahead, run the same command with --go-ahead." >&2
    return 1
  fi
}

# line_check_remote — the release branch and the previous tag are what a patch may build on.
# Sets LINE_TIP to the tip of release/X.Y.
line_check_remote() {
  LINE_TIP="$(line_py release-branch "$LINE" "$LINE_PREV_TAG")" || return 1
  git fetch -q --no-tags "${RELEASE_REMOTE:-origin}" "refs/heads/release/${LINE}" || {
    echo "Error: could not fetch release/${LINE}" >&2; return 1; }
  if [[ "$(git rev-parse FETCH_HEAD)" != "$LINE_TIP" ]]; then
    echo "Error: release/${LINE} moved while it was being read; run this again" >&2
    return 1
  fi
}

# line_check_base — release/X.Y holds the previous release and nothing else.
line_check_base() {
  if ! git merge-base --is-ancestor "$LINE_PREV_TAG" "$LINE_TIP"; then
    echo "Error: release/${LINE} does not contain ${LINE_PREV_TAG}" >&2
    return 1
  fi
  if ! git diff --quiet "$LINE_PREV_TAG" "$LINE_TIP" && [[ "${RELEASE_ALLOW_EXTRA_LINE_COMMITS:-}" != "1" ]]; then
    echo "Error: release/${LINE} has changes that are not in ${LINE_PREV_TAG}. A patch is built on the tag, so they would not be in it:" >&2
    git log --oneline --no-merges "${LINE_PREV_TAG}..${LINE_TIP}" >&2
    echo "Add them to the patch branch, or, if they are what a refused patch left behind (docs/maintainers/known-ci-failures.md#recovering-a-refused-patch-release), set RELEASE_ALLOW_EXTRA_LINE_COMMITS=1." >&2
    return 1
  fi
}

# line_check_branch — the checked-out branch is the patch, built on the previous tag alone.
line_check_branch() {
  local here f
  here="$(git branch --show-current)"
  if [[ "$here" != "$RELEASE_BRANCH" ]]; then
    echo "Error: this stage runs on ${RELEASE_BRANCH}, not '${here:-a detached HEAD}'. /patch ${LINE} creates it from ${LINE_PREV_TAG}." >&2
    return 1
  fi
  if ! git merge-base --is-ancestor "$LINE_PREV_TAG" HEAD; then
    echo "Error: ${RELEASE_BRANCH} is not built on ${LINE_PREV_TAG}" >&2
    return 1
  fi
  if [[ -n "$(git rev-list --merges "${LINE_PREV_TAG}..HEAD")" ]]; then
    echo "Error: ${RELEASE_BRANCH} contains a merge commit; put the fixes on it as plain commits (git cherry-pick -x)" >&2
    return 1
  fi
  if [[ "$LINE_STAGE" != tag && "$(git merge-base HEAD "$LINE_TIP")" != "$(git rev-parse "${LINE_PREV_TAG}^{commit}")" ]]; then
    echo "Error: ${RELEASE_BRANCH} shares commits with release/${LINE} after ${LINE_PREV_TAG}, so the release guard would refuse it. Branch from the tag, not from release/${LINE}." >&2
    return 1
  fi
  # The tag pipeline runs the CI scripts of the tagged commit.
  for f in "MR_REQUIRED scripts/wait-for-main-pipeline.py" "ls-remote scripts/classify-release-tag.sh"; do
    if ! grep -q "${f%% *}" "${f#* }" 2>/dev/null; then
      echo "Error: ${f#* } on ${RELEASE_BRANCH} predates patch releases (no ${f%% *}); include that change in the patch" >&2
      return 1
    fi
  done
  line_py docs-deploy-check || return 1
}

# line_check_prepared — HEAD carries this version's bumps and all of its notes.
line_check_prepared() {
  local left
  if ! grep -q "\"version\": \"${VERSION}\"" frontend/package.json || [[ -z "$(line_notes)" ]]; then
    echo "Error: ${RELEASE_BRANCH} has no ${VERSION} release commit yet; run release.sh --line ${LINE} first" >&2
    return 1
  fi
  left="$(git ls-tree --name-only HEAD changelog.d/)" || return 1
  left="$(grep -vx 'changelog.d/README.md' <<<"$left" || true)"
  if [[ -n "$left" ]]; then
    echo "Error: these entries were added after the ${VERSION} section was written, so its notes would lack them:" >&2
    sed 's/^/  /' <<<"$left" >&2
    echo "Move each one into the ${VERSION} section of CHANGELOG.md, delete the file, and commit." >&2
    return 1
  fi
}

# line_check_public_text — everything this patch would publish: the message, the new file names
# and the added lines of every commit, and the summary file. Each commit is read, not the sum of
# them: a line that a later commit removes is still pushed. --text, because .gitattributes calls
# some text files binary. Lock files and images hold no references.
line_check_public_text() {
  local range="${LINE_PREV_TAG}..HEAD"
  if ! {
    git log --format='%an%n%B' "$range" &&
    git log --diff-filter=AR --name-only --format= "$range" | sed 's/^/file: /' &&
    git log -p --format= --no-color --no-ext-diff --no-textconv --text "$range" -- . ':!*package-lock.json' ':!*.lock' \
      ':!*.png' ':!*.jpg' ':!*.jpeg' ':!*.gif' ':!*.webp' ':!*.ico' ':!*.woff' ':!*.woff2' | sed -n 's/^+//p' &&
    { [[ -z "$SUMMARY_FILE" ]] || cat "$SUMMARY_FILE"; }
  } | line_py public-refs; then
    echo "Error: the text this patch would publish did not pass that check. Nothing was pushed." >&2
    return 1
  fi
}

line_steps_after_tag() {
  echo "  - Watch release-main-pipeline-guard, then the publish jobs, in the tag pipeline."
  echo "  - Before the next pre-release tag, on a new branch from main: release.sh --line ${LINE} --docs. This patch's own"
  echo "    pages job publishes nothing once a higher tag exists, so main has to carry its docs."
  if line_is_security; then
    echo "  - Publish the security advisory once the images are out: affected and fixed versions, severity, credit."
  fi
  echo "  - Remind the user that www.visiban.com has its own version pins, in its own repository."
}

line_print_plan() {
  local go=""
  if line_is_security; then go=" --go-ahead, once the user says so"; fi
  echo "Dry run: nothing is committed, pushed, tagged or changed on GitLab. The steps for ${TAG}:"
  echo "  1. /patch ${LINE}: ${RELEASE_BRANCH} from ${LINE_PREV_TAG}, with the chosen fixes and dependency updates."
  echo "  2. release.sh --line ${LINE}: move the changelog fragments into a dated ${VERSION} section, set the version in"
  echo "     .env.example, README.md, frontend/package.json, the docs pages and the Helm chart, check them, and commit locally."
  echo "  3. release.sh --line ${LINE} --push${go}: push ${RELEASE_BRANCH} and open one merge request into release/${LINE}."
  echo "  4. The user merges it once every job is green. No squash and no rebase."
  echo "  5. release.sh --line ${LINE} --tag${go}: tag the merge request's head commit ${TAG}, push the tag, create the GitLab Release."
  echo "After the tag:"
  line_steps_after_tag
}

# line_stage — runs after release.sh's own tag, drift and deferred-security checks. Returns only
# for `prepare`, which goes on to release.sh's file rewrites.
line_stage() {
  RELEASE_BRANCH="chore/release-${VERSION}"
  line_check_remote || exit 1
  if [[ "$LINE_STAGE" != tag ]]; then line_check_base || exit 1; fi
  if [[ "$LINE_STAGE" == plan ]]; then
    if [[ "$(git branch --show-current)" == "$RELEASE_BRANCH" ]]; then
      line_check_branch || exit 1
      line_check_public_text || exit 1
    else
      echo "Not checked: ${RELEASE_BRANCH} is not checked out here, so its commits, text and chart version were not read."
    fi
    line_print_plan
    exit 0
  fi
  line_check_branch || exit 1
  if $LINE_SECURITY; then git config "branch.${RELEASE_BRANCH}.visibanSecurityPatch" true; fi
  case "$LINE_STAGE" in
    push) line_push; exit 0 ;;
    tag) line_tag; exit 0 ;;
  esac
  if [[ -n "$(line_notes)" ]]; then
    echo "Error: ${RELEASE_BRANCH} already has a ${VERSION} section; the next step is --push" >&2
    exit 1
  fi
  line_check_public_text || exit 1
  check_chart_version_free "$TAG" || exit 1
  line_check_chart_order || exit 1
  if line_is_security; then git config "branch.${RELEASE_BRANCH}.visibanSecurityPatch" true; fi
}

line_prepared() {
  echo ""
  echo "Prepared ${TAG} as a local commit on ${RELEASE_BRANCH}. Nothing was pushed."
  if line_is_security; then
    echo "This is a security patch: show the user what will be public, and run release.sh --line ${LINE} --push --go-ahead only when they say so."
  else
    echo "Next, when the user says so: release.sh --line ${LINE} --push"
  fi
}

line_push() {
  local remote="${RELEASE_REMOTE:-origin}" mr
  line_require_go_ahead "the branch" || exit 1
  line_check_prepared || exit 1
  line_check_public_text || exit 1
  check_chart_version_free "$TAG" || exit 1
  line_check_chart_order || exit 1
  mr="$(line_py open-mr "$LINE" "$VERSION")" || exit 1
  git push -u "$remote" "refs/heads/${RELEASE_BRANCH}:refs/heads/${RELEASE_BRANCH}" || exit 1
  if [[ -n "$mr" ]]; then
    echo "Updated the open merge request !${mr}."
  else
    glab mr create --title "chore: release ${TAG}" \
      --description "Release ${TAG} from ${LINE_PREV_TAG}. Merge without squash and without rebase: the tag goes on this merge request's head commit." \
      --source-branch "$RELEASE_BRANCH" --target-branch "release/${LINE}" --squash-before-merge=false --yes || {
        echo "Error: the branch is pushed, but the merge request was not created. Run this command again." >&2; exit 1; }
  fi
  echo ""
  echo "Stopped before the merge. Wait until every job of the merge request is green, the allow_failure ones included."
  echo "The user merges it, without squash and without rebase. Then: release.sh --line ${LINE} --tag"
}

line_tag() {
  local remote="${RELEASE_REMOTE:-origin}" head mr notes
  line_require_go_ahead "the tag" || exit 1
  line_check_prepared || exit 1
  line_check_public_text || exit 1
  head="$(git rev-parse HEAD)"
  mr="$(line_py mr-ready "$TAG" "$head")" || exit 1
  if ! git merge-base --is-ancestor "$head" "$LINE_TIP"; then
    echo "Error: ${head:0:9}, the head of !${mr}, is not in release/${LINE}; was it squashed or rebased?" >&2
    exit 1
  fi
  check_chart_version_free "$TAG" || exit 1
  line_check_chart_order || exit 1
  notes="$(mktemp "${TMPDIR:-/tmp}/release-notes-${TAG}.XXXXXX")"
  line_notes > "$notes" || exit 1
  git tag "$TAG" "$head"
  if ! git push "$remote" "refs/tags/${TAG}"; then
    git tag -d "$TAG" >/dev/null; rm -f "$notes"
    echo "Error: the tag was not pushed, and the local tag is removed. Fix the cause and run this again." >&2
    exit 1
  fi
  echo "Pushed ${TAG} at ${head:0:9}, the head of !${mr}."
  if ! glab release create "$TAG" --name "$TAG" --notes-file "$notes"; then
    echo "Error: ${TAG} is pushed, but the GitLab Release was not created. Finish by hand:" >&2
    echo "  glab release create ${TAG} --name ${TAG} --notes-file ${notes}" >&2
    exit 1
  fi
  rm -f "$notes"
  echo ""
  echo "${TAG} is tagged. It is not published until its tag pipeline is green. Next:"
  line_steps_after_tag
}

# line_dropped_lines <dir> — what the rebuild took out of the pages. A commit name does not show
# which hand edit is gone.
line_dropped_lines() {
  local out
  out="$(git diff --no-color --no-ext-diff --no-textconv -U0 -- "$1" | awk '
    /^diff --git / { file = $NF; sub(/^b\//, "", file); hunk = 0; named = 0; next }
    /^@@/ { hunk = 1; next }
    hunk && /^-./ { if (!named) { print "  " file ":"; named = 1 } print "    " $0 }')" || return 1
  [[ -n "$out" ]] || return 0
  echo "Lines that the rebuild removed. Some are what the patch changed; carry a hand edit among them over:"
  printf '%s\n' "$out"
}

# line_docs — the port to main. The line's docs version is a copy of docs/ at its tag, so it is
# rebuilt from the patch tag: that carries the banner, the install pins and the pages together.
# Leaves the result uncommitted, because it drops hand edits made to the snapshot since.
line_docs() {
  local tag="$LINE_PREV_TAG" slug="v${LINE}" remote="${RELEASE_REMOTE:-origin}" main here dir f stale judged
  dir="docs-site/src/content/docs/${slug}"
  if [[ "$tag" == *.0 ]]; then
    echo "Error: ${tag} is the line's newest release and is not a patch; there is nothing to port" >&2
    return 1
  fi
  if [[ -n "$(git status --porcelain)" ]]; then echo "Error: working tree is not clean" >&2; return 1; fi
  # The list of hand edits below comes from the history, so a cut-off one would leave some out.
  if [[ "$(git rev-parse --is-shallow-repository)" != false ]]; then
    echo "Error: this clone is shallow, so its history cannot show what the line is missing. Use a full clone, or run: git fetch --unshallow ${remote}" >&2
    return 1
  fi
  here="$(git branch --show-current)"
  main="$(git ls-remote "$remote" refs/heads/main | cut -f1)"
  if [[ -z "$here" || "$here" == main || "$here" == release/* || -z "$main" ]] \
     || ! git merge-base --is-ancestor "$main" HEAD 2>/dev/null; then
    echo "Error: run this on a new branch from the current ${remote}/main (git fetch ${remote} first)" >&2
    return 1
  fi
  if [[ ! -d "$dir" ]]; then echo "Error: ${dir} does not exist" >&2; return 1; fi
  # Before the rebuild, so that a refusal leaves nothing to restore.
  judged="$(line_py judged "$LINE" "$tag" "$LINE_JUDGED")" || return 1
  echo "Commits that changed ${dir}. The rebuild drops any edit made to the pages by hand; carry over what still applies:"
  git log --format='  %h %s' -- "$dir"
  (cd docs-site && npm ci --ignore-scripts --no-audit --no-fund >/dev/null && node scripts/snapshot-from-tag.mjs "$tag" "$slug" --replace) \
    && line_dropped_lines "$dir" && line_py port "$LINE" "$tag" "$judged" || {
      echo "Error: the port stopped partway. See git status; restore docs-site, CHANGELOG.md and scripts/patch-records.json before running it again." >&2; return 1; }
  # What the site root would show. A page that is missing counts as wrong.
  for f in "index:**${tag#v}** is the current stable release" "index:/releases/${tag}" "getting-started/installation:APP_VERSION=${tag}"; do
    if ! cat "$dir/${f%%:*}".md* 2>/dev/null | grep -F -- "${f#*:}" >/dev/null; then
      echo "Error: the rebuilt ${dir}/${f%%:*} page does not say '${f#*:}'" >&2
      return 1
    fi
  done
  # Older lines also pin the images on these pages.
  stale="$(grep -E 'image\.tag=v[0-9]' "$dir"/getting-started/kubernetes.md* "$dir"/administration/zero-downtime-upgrade.md* 2>/dev/null \
    | grep -vF -- "image.tag=${tag}" || true)"
  if [[ -n "$stale" ]]; then
    echo "Error: the rebuilt ${dir} still pins another release than ${tag}:" >&2
    sed 's/^/  /' <<<"$stale" >&2
    return 1
  fi
  echo ""
  echo "Ported ${tag} to ${here}, uncommitted. Review git diff, run the docs-site build and checks (docs/maintainers/docs-site.md),"
  echo "commit, and open a merge request into main. It must merge before the next pre-release tag."
}
