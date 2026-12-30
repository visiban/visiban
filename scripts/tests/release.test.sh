#!/usr/bin/env bash
# scripts/tests/release.test.sh
#
# Unit test for scripts/release.sh — specifically the CHANGELOG rotation and
# already-published guard, which are pure functions the script exposes via
# `--self-test` (see scripts/release.sh's own self-test cases for the
# regression coverage: the orphan `---` divider left by the old two-step
# sed-rename + awk-prepend rotation, cleaned up in CHANGELOG.md's 1.0.0 and
# 1.1.0 sections — #<see MR>).
#
# This file covers what `--self-test` cannot: the command-line surface (usage
# error, invalid semver rejection) that a `bash -n` syntax check alone would
# miss, the version-consistency rollback, and an end-to-end run through the
# merge and tag steps against stubbed `glab` and a local bare origin (#1822).
#
# Run: bash scripts/tests/release.test.sh
set -euo pipefail

# The fixtures below commit and push. Git exports GIT_DIR and friends inside some
# hooks and `rebase --exec`, and `cd` or `git -C` do not override them, so drop them
# or fixture setup would act on the real repository. Only local transports are
# allowed, so nothing here can push to a real remote.
# shellcheck disable=SC2046  # word splitting wanted: one variable name per word
unset $(git rev-parse --local-env-vars)
export GIT_ALLOW_PROTOCOL=file

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$REPO_ROOT/scripts/release.sh"
[ -f "$SCRIPT" ] || { echo "FAIL: $SCRIPT not found"; exit 1; }

fail=0
pass=0
check() { # <desc> <rc>
  if [ "$2" -eq 0 ]; then pass=$((pass + 1)); else echo "  FAIL: $1"; fail=$((fail + 1)); fi
}

# Tripwires, first on PATH for every case below: no run here may reach a real
# networked CLI with the operator's (or the runner's) credentials. A stub's non-zero
# exit alone can be swallowed (`|| true`, a warn-and-continue probe), so each hit is
# also recorded and the log is asserted empty at the end. Cases that need a working
# fake prepend their own stub ahead of these.
TRIP="$(mktemp -d)"
TRIP_LOG="$TRIP/hits"
mkdir -p "$TRIP/bin"
for tool in glab gh curl wget docker crane helm kubectl ssh scp cosign skopeo; do
  printf '%s\n' '#!/usr/bin/env bash' "echo \"$tool \$*\" >> \"$TRIP_LOG\"" \
    "echo \"TRIPWIRE: unexpected $tool call\" >&2" 'exit 97' > "$TRIP/bin/$tool"
done
chmod +x "$TRIP"/bin/*
export PATH="$TRIP/bin:$PATH"
unset GLAB  # check-security-deferred.sh would take a path from it, bypassing the stub

# The script's own --self-test proves rotate_changelog and refuse_if_published
# against their known regression cases.
set +e
OUT="$(bash "$SCRIPT" --self-test 2>&1)"
RC=$?
set -e
check "release.sh --self-test passes" "$RC"
if ! grep -q "release: self-test passed." <<<"$OUT"; then
  echo "  FAIL: self-test did not report success"
  echo "${OUT}" | sed 's/^/    /'
  fail=$((fail + 1))
else
  pass=$((pass + 1))
fi

# No version argument → usage error, not a bare crash.
set +e
OUT="$(bash "$SCRIPT" 2>&1)"
RC=$?
set -e
if [ "$RC" -ne 0 ] && grep -qi "usage" <<<"$OUT"; then pass=$((pass + 1)); else
  echo "  FAIL: missing version argument should print usage and exit non-zero (rc=$RC)"
  fail=$((fail + 1))
fi

# --summary-file with no path is a usage error before anything mutates (#1995).
set +e
OUT="$(cd "$REPO_ROOT" && bash "$SCRIPT" 1.2.0 --summary-file 2>&1)"
RC=$?
set -e
if [ "$RC" -ne 0 ] && grep -q "needs a path" <<<"$OUT"; then pass=$((pass + 1)); else
  echo "  FAIL: --summary-file without a path should be rejected (rc=$RC)"
  fail=$((fail + 1))
fi

# Invalid semver is rejected before anything mutates the working tree.
set +e
OUT="$(cd "$REPO_ROOT" && bash "$SCRIPT" not-a-version 2>&1)"
RC=$?
set -e
if [ "$RC" -ne 0 ] && grep -qi "not valid semver" <<<"$OUT"; then pass=$((pass + 1)); else
  echo "  FAIL: invalid semver should be rejected (rc=$RC)"
  fail=$((fail + 1))
fi


# Version-consistency checks must fail closed (#1269): a broken check must
# exit non-zero BEFORE any commit/push/tag, and must leave the working tree
# fully rolled back (git reset --hard / checkout main / release branch
# deleted) rather than partially mutated. Exercised against an isolated local
# clone of this repo so the real branch/commit/rollback machinery runs for
# real without touching this checkout or any real remote — `origin` on the
# clone is this on-disk repo, not GitLab, so nothing here reaches the network.
# Hermetic fixture repos. release.sh runs `git checkout main` and `git pull origin main`, so
# every fixture needs a local `main` AND an origin that has one. CI checks out a detached HEAD
# with no local `main`, so cloning REPO_ROOT directly only worked where a developer had one.
# FIXTURE_SRC is a private copy of the checked-out commit with `main` pointing at it; each
# fixture clones that, never the real checkout.
FIXTURE_SRC="$(mktemp -d)"
git clone --quiet "$REPO_ROOT" "$FIXTURE_SRC/src"
git -C "$FIXTURE_SRC/src" checkout --quiet -B main "$(git -C "$REPO_ROOT" rev-parse HEAD)"
make_fixture() { # <dest-parent>
  git clone --quiet --branch main "$FIXTURE_SRC/src" "$1/repo"
}

TMPCLONE="$(mktemp -d)"
make_fixture "$TMPCLONE"
(
  cd "$TMPCLONE/repo"
  # Simulate bump_chart_app_version's anchor (`^appVersion: `) silently no
  # longer matching a future Chart.yaml reformat — the exact failure mode
  # #1269 is guarding against — by quoting the key so the line no longer
  # starts with `appVersion: `.
  sed -i.bak 's/^appVersion: /"appVersion": /' helm/visiban/Chart.yaml
  rm -f helm/visiban/Chart.yaml.bak
  # Hermetic changelog state (#1640): the fixture inherits the real repo's
  # changelog.d/ and CHANGELOG.md, and right after a release main has no
  # fragments and an empty [Unreleased]. release.sh then dies at its
  # empty-[Unreleased] guard before ever reaching the version-consistency
  # check, so this test passed or failed depending on whether anyone had
  # merged a fragment since the last release. Seed one so [Unreleased]
  # assembles non-empty regardless. No dots in the slug (assembly rejects them).
  #
  # Start from the exact post-release state first (no fragments, empty
  # [Unreleased]) so CI exercises the zero-fragment case on every run; without
  # this, the seed below could be removed and the test would still pass
  # whenever the real repo happens to carry fragments.
  for f in changelog.d/*.md; do
    [ -e "$f" ] || continue
    [ "$(basename "$f")" = "README.md" ] && continue
    git rm -q "$f"
  done
  awk '/^## \[Unreleased\]/{print; print ""; print "---"; print ""; skip=1; next}
       skip && /^## \[/{skip=0}
       !skip{print}' CHANGELOG.md > CHANGELOG.md.new && mv CHANGELOG.md.new CHANGELOG.md
  mkdir -p changelog.d
  echo "Release self-test fixture entry." > changelog.d/release-test-fixture.fixed.md
  git add changelog.d/release-test-fixture.fixed.md
  git -c user.email=t@t -c user.name=t commit -aqm "test: break appVersion anchor"
)
set +e
OUT="$(cd "$TMPCLONE/repo" && RELEASE_SKIP_LATEST_CHECK=1 RELEASE_SKIP_CHART_VERSION_CHECK=1 RELEASE_ASSUME_YES=1 bash scripts/release.sh 9.9.9-test.1 2>&1)"
RC=$?
set -e
if [ "$RC" -ne 0 ] && grep -q "version consistency check(s) failed" <<<"$OUT"; then
  pass=$((pass + 1))
else
  echo "  FAIL: a broken version-consistency check should exit non-zero and report why (rc=$RC)"
  echo "${OUT}" | sed 's/^/    /'
  fail=$((fail + 1))
fi

# No commit was made and the release branch was rolled back: back on main,
# the release branch is gone, and the working tree is clean — not left with
# the file rewrites this run made (Chart.yaml, .env.example, etc.) sitting
# uncommitted for the operator to clean up by hand.
STRAY_BRANCH=$(cd "$TMPCLONE/repo" && git branch --list "chore/release-9.9.9-test.1")
CURRENT_BRANCH=$(cd "$TMPCLONE/repo" && git branch --show-current)
DIRTY=$(cd "$TMPCLONE/repo" && git status --porcelain)
if [ -z "$STRAY_BRANCH" ] && [ "$CURRENT_BRANCH" = "main" ] && [ -z "$DIRTY" ]; then
  pass=$((pass + 1))
else
  echo "  FAIL: a failed version-consistency check should roll the release branch back completely (stray branch='${STRAY_BRANCH}' current branch='${CURRENT_BRANCH}' dirty='${DIRTY}')"
  fail=$((fail + 1))
fi
rm -rf "$TMPCLONE"

# Pre-tag :latest-intent announcement (classify-release-tag.sh wiring, added
# after the 2026-10 backend:latest/frontend:latest-tracking-a-pre-release
# incident): printed before anything is tagged or pushed, so it must appear
# before even the "tag already exists" guard. Using a tag that already
# exists stops the script immediately afterward with no network calls.
TMPCLONE2="$(mktemp -d)"
make_fixture "$TMPCLONE2"
(
  cd "$TMPCLONE2/repo"
  git -c user.email=t@t -c user.name=t tag v9.9.9
  git -c user.email=t@t -c user.name=t tag v9.9.9-rc.1
)

set +e
OUT="$(cd "$TMPCLONE2/repo" && bash scripts/release.sh 9.9.9 2>&1)"
RC=$?
set -e
if [ "$RC" -ne 0 ] && grep -q "This is a STABLE release" <<<"$OUT" && grep -q "tag v9.9.9 already exists" <<<"$OUT"; then
  pass=$((pass + 1))
else
  echo "  FAIL: a stable version should print the STABLE pre-tag announcement before the tag-exists guard stops it"
  echo "${OUT}" | sed 's/^/    /'
  fail=$((fail + 1))
fi

set +e
OUT="$(cd "$TMPCLONE2/repo" && bash scripts/release.sh 9.9.9-rc.1 2>&1)"
RC=$?
set -e
if [ "$RC" -ne 0 ] && grep -q "This is a PRE-RELEASE" <<<"$OUT" && grep -q "tag v9.9.9-rc.1 already exists" <<<"$OUT"; then
  pass=$((pass + 1))
else
  echo "  FAIL: a pre-release version should print the PRE-RELEASE pre-tag announcement before the tag-exists guard stops it"
  echo "${OUT}" | sed 's/^/    /'
  fail=$((fail + 1))
fi

# Aliases never move backwards (#3625): the announcement must say so for a patch on an
# older line, and an unreadable tag list must stop the release, not read as "newest".
LINES="$TMPCLONE2/lines"
git init -q "$LINES"
git -C "$LINES" -c user.email=t@t -c user.name=t commit -q --allow-empty -m init
for t in v9.8.0 v9.8.1 v9.9.8 v9.10.0; do git -C "$LINES" tag "$t"; done
git -C "$TMPCLONE2/repo" -c user.email=t@t -c user.name=t tag v9.8.0
announce() { # <description> <version> <remote> <expected text>
  set +e
  OUT="$(cd "$TMPCLONE2/repo" && CLASSIFY_RETRY_SECONDS=0 RELEASE_REMOTE="$3" bash scripts/release.sh "$2" 2>&1)"
  RC=$?
  set -e
  if [ "$RC" -ne 0 ] && grep -qF "$4" <<<"$OUT" && ! grep -q "frontend:latest (and" <<<"$OUT"; then
    pass=$((pass + 1))
  else
    echo "  FAIL: $1 (rc=$RC)"
    echo "${OUT}" | sed 's/^/    /'
    fail=$((fail + 1))
  fi
}
announce "a patch on an older line announces only its :MAJOR.MINOR" 9.9.9 "$LINES" ":9.9 will move to v9.9.9, and backend:latest/frontend:latest will NOT be touched"
announce "a superseded patch announces no alias" 9.8.0 "$LINES" "no alias will be touched"
announce "an unreadable tag list stops the release" 9.9.9 "$TMPCLONE2/nowhere" "could not tell what v9.9.9 would do to :latest"

# The tag pipeline's half: run the real job scripts from .gitlab-ci.yml, with stubs for
# the tools that publish, against the same tag list.
ci_block() { # <job>  — the job's last literal `- |` block, dedented
  awk -v job="$1:" '
    $0 == job { on = 1; next }
    on && /^[^ #]/ { exit }
    on && /^    - \|$/ { out = ""; lit = 1; next }
    on && lit && /^      / { out = out substr($0, 7) "\n"; next }
    on && lit && /^$/ { out = out "\n"; next }
    on { lit = 0 }
    END { printf "%s", out }' .gitlab-ci.yml
}
mkdir -p "$TMPCLONE2/bin"
for tool in gh manifest-tool; do
  printf '%s\n' '#!/bin/sh' "echo \"$tool \$*\" >> \"\$CALLS\"" > "$TMPCLONE2/bin/$tool"
  chmod +x "$TMPCLONE2/bin/$tool"
done
ci_job() { # <description> <job> <tag> <remote> <expected calls, one per line; empty = none and a failed job>
  local calls="$TMPCLONE2/calls" script="$TMPCLONE2/job.sh" want_ok=1 line ok=1 rc=0
  ci_block "$2" > "$script"
  : > "$calls"
  [ -n "$5" ] || want_ok=0
  CALLS="$calls" PATH="$TMPCLONE2/bin:$PATH" CI_COMMIT_TAG="$3" RELEASE_REMOTE="$4" CLASSIFY_RETRY_SECONDS=0 \
    CI_REGISTRY_IMAGE=registry.example/v sh -e "$script" > "$TMPCLONE2/log" 2>&1 || rc=$?
  if [ "$want_ok" -eq 1 ]; then
    [ "$rc" -eq 0 ] || ok=0
    while IFS= read -r line; do grep -qF -- "$line" "$calls" || ok=0; done <<<"$5"
    # Whatever is not expected must not appear.
    case "$5" in *"--tags latest"*) ;; *) if grep -q -- "--tags latest" "$calls"; then ok=0; fi ;; esac
    case "$5" in *"--tags"*) ;; *) if grep -q -- "--tags" "$calls"; then ok=0; fi ;; esac
    case "$5" in *"--latest=false"*) ;; *) if grep -q -- "--latest" "$calls"; then ok=0; fi ;; esac
  else
    [ "$rc" -ne 0 ] && [ ! -s "$calls" ] || ok=0
  fi
  if [ "$ok" -eq 1 ]; then
    pass=$((pass + 1))
  else
    echo "  FAIL: $1 (rc=$rc)"
    sed 's/^/    /' "$TMPCLONE2/log" "$calls"
    fail=$((fail + 1))
  fi
}
git -C "$LINES" tag v9.11.0-rc.1
for job in backend-manifest frontend-manifest; do
  img="${job%-manifest}"
  ci_job "$job: the newest stable tag moves latest and its minor" "$job" v9.10.0 "$LINES" "$(printf '%s\n' \
    "--target registry.example/v/$img:v9.10.0 --tags latest,9.10" "--target ghcr.io/visiban/visiban/$img:v9.10.0 --tags latest,9.10")"
  ci_job "$job: a patch on an older line moves only its minor" "$job" v9.9.8 "$LINES" "$(printf '%s\n' \
    "--target registry.example/v/$img:v9.9.8 --tags 9.9" "--target ghcr.io/visiban/visiban/$img:v9.9.8 --tags 9.9")"
  ci_job "$job: a superseded patch publishes only its own tag" "$job" v9.8.0 "$LINES" "--target ghcr.io/visiban/visiban/$img:v9.8.0"
  ci_job "$job: a pre-release publishes only its own tag" "$job" v9.11.0-rc.1 "$LINES" "--target ghcr.io/visiban/visiban/$img:v9.11.0-rc.1"
  ci_job "$job: an unreadable tag list publishes nothing" "$job" v9.9.8 "$TMPCLONE2/nowhere" ""
done
ci_job "github-release: the newest stable tag is left to be marked Latest" github-release v9.10.0 "$LINES" "gh release create v9.10.0 --repo visiban/visiban --title v9.10.0 --verify-tag"
ci_job "github-release: a patch on an older line is not marked Latest or pre-release" github-release v9.9.8 "$LINES" "--latest=false"
if grep -q -- "--prerelease" "$TMPCLONE2/calls"; then
  echo "  FAIL: a patch on an older line must keep its stable badge"; fail=$((fail + 1))
else
  pass=$((pass + 1))
fi
ci_job "github-release: a pre-release keeps the pre-release badge" github-release v9.11.0-rc.1 "$LINES" "--prerelease"
ci_job "github-release: an unreadable tag list creates no release" github-release v9.9.8 "$TMPCLONE2/nowhere" ""
rm -rf "$TMPCLONE2"

# ─── End to end through the merge and tag steps (#1822) ──────────────────────
#
# release.sh pushes, merges, tags and publishes, so each run here is sealed off:
#   - `origin` is a local bare repo, and GIT_ALLOW_PROTOCOL=file makes git itself
#     refuse any other transport;
#   - `env -i` drops tokens, RELEASE_* leftovers and the operator's git/glab config;
#   - glab/gh/curl/... are stubs first on PATH that record any unexpected call;
#   - `sleep` is a no-op stub, so a broken poll loop runs out at once instead of
#     taking 30 minutes, and release.sh needs no interval hook for the test's sake.
E2E_VERSION="9.9.9-rc.1"
E2E_TAG="v${E2E_VERSION}"
E2E_BRANCH="chore/release-${E2E_VERSION}"

# make_e2e <scenario> <release.sh to run>  — builds $E2E (stubs, bare origin, clone).
#   merged        MR already merged; another commit landed on main after it
#   merge-fails   `glab mr merge` fails and the MR stays open
#   bad-sha       MR reports a real, green commit that is not in main's history
#   main-running  merged like `merged`, but main's pipeline at the merge commit never finishes (#2992)
#   mr-running    the release MR's own pipeline never finishes; the MR stays open (#2992)
make_e2e() {
  E2E="$(mktemp -d)"
  mkdir -p "$E2E/bin" "$E2E/home" "$E2E/state"
  echo "$1" > "$E2E/state/scenario"

  cat > "$E2E/bin/glab" <<'STUB'
#!/usr/bin/env bash
st="$E2E_STATE"; origin="$E2E_ORIGIN"
scenario="$(cat "$st/scenario")"
echo "glab $*" >> "$st/calls"
case "$1 ${2:-}" in
  "mr create")
    # What GitLab would do: merge the pushed branch, then let another merge land on
    # top, so the merge commit and the post-pull HEAD differ.
    g() { git --git-dir="$origin" -c user.email=t@t -c user.name=t "$@"; }
    if [[ "$scenario" != "merge-fails" ]]; then
      rel="$(g rev-parse "refs/heads/$E2E_BRANCH")" || exit 1
      base="$(g rev-parse refs/heads/main)"
      merge="$(g commit-tree "$rel^{tree}" -p "$base" -p "$rel" -m merge)"
      later="$(g commit-tree "$merge^{tree}" -p "$merge" -m "another merge")"
      g update-ref refs/heads/main "$later"
      echo "$merge" > "$st/merge_sha"
      echo "$later" > "$st/later_sha"
    fi
    if [[ "$scenario" == "bad-sha" ]]; then
      # A commit that exists in the clone (cwd) but is on no branch, so only an
      # ancestry check rejects it; mere existence would not.
      git -c user.email=t@t -c user.name=t commit-tree "HEAD^{tree}" -p HEAD -m side > "$st/side_sha" || exit 1
    fi
    echo "https://gitlab.invalid/x/y/-/merge_requests/4242"
    ;;
  "api projects/:id/merge_requests/4242")
    case "$scenario" in
      merged|main-running) state=merged; sha="\"$(cat "$st/merge_sha")\"" ;;
      bad-sha)     state=merged; sha="\"$(cat "$st/side_sha")\"" ;;
      merge-fails|mr-running) state=opened; sha=null ;;
    esac
    hp=success
    [[ "$scenario" == "mr-running" ]] && hp=running
    printf '{"state":"%s","merge_commit_sha":%s,"head_pipeline":{"status":"%s"}}\n' "$state" "$sha" "$hp"
    ;;
  "api projects/:id/pipelines?sha="*)
    # Only the commit the MR reports has a green pipeline; any other commit fails. In
    # bad-sha that is the off-main one, so the ancestry check alone stands before the tag.
    green=merge_sha
    [[ "$scenario" == "bad-sha" ]] && green=side_sha
    if [[ "$2" == "projects/:id/pipelines?sha=$(cat "$st/$green" 2>/dev/null)&ref=main&source=push&per_page=1" ]]; then
      echo "main-pipeline-poll" >> "$st/polls"
      if [[ "$scenario" == "main-running" ]]; then echo '[{"status":"running"}]'; else echo '[{"status":"success"}]'; fi
    else
      echo '[{"status":"failed"}]'
    fi
    ;;
  "mr merge") exit 1 ;;
  "mr view")
    if [[ "$scenario" == "merge-fails" ]]; then printf 'state:\topen\n'; else printf 'state:\tmerged\n'; fi
    ;;
  "release create") : ;;
  *) echo "glab $*" >> "$st/unexpected"; exit 97 ;;
esac
STUB
  local tool
  for tool in gh curl wget docker crane helm kubectl ssh cosign; do
    printf '%s\n' '#!/usr/bin/env bash' "echo \"$tool \$*\" >> \"\$E2E_STATE/unexpected\"" 'exit 97' > "$E2E/bin/$tool"
  done
  printf '%s\n' '#!/usr/bin/env bash' 'exit 0' > "$E2E/bin/sleep"
  chmod +x "$E2E"/bin/*

  git clone --quiet --bare "$FIXTURE_SRC/src" "$E2E/origin.git"
  git clone --quiet --branch main "$E2E/origin.git" "$E2E/repo"
  (
    cd "$E2E/repo"
    git config user.email t@t
    git config user.name t
    git config commit.gpgsign false
    # The script under test is the working-tree one (or a mutated copy), not HEAD's.
    cp "$2" scripts/release.sh
    # Doc-content drift is check-docs-version-accuracy's own job; not under test here.
    printf '%s\n' '#!/usr/bin/env bash' 'exit 0' > scripts/check-docs-version-accuracy.sh
    # Swap the real fragments for one of our own, so [Unreleased] is never empty (#1640)
    # and a bad fragment elsewhere cannot fail these cases.
    for f in changelog.d/*.md; do
      [ -e "$f" ] || continue
      [ "$(basename "$f")" = "README.md" ] && continue
      git rm -q "$f"
    done
    mkdir -p changelog.d
    echo "Release end-to-end fixture entry." > changelog.d/release-test-fixture.fixed.md
    # Minimal stand-ins for every file release.sh rewrites or checks, so these cases
    # never depend on the real repo's content: drift there is not what is under test,
    # and lint-selftests-alpine does not run when those files change.
    mkdir -p frontend docs/getting-started helm/visiban
    printf '%s\n' '# Changelog' '' '## [Unreleased]' '' '---' '' '## [0.0.1] — 2000-01-01' '' \
      '### Fixed' '- Old entry.' > CHANGELOG.md
    echo 'APP_VERSION=v0.0.1' > .env.example
    printf '%s\n' '{' '  "version": "0.0.1"' '}' > frontend/package.json
    printf '%s\n' 'docker pull ghcr.io/visiban/visiban/backend:v0.0.1' \
      'docker pull ghcr.io/visiban/visiban/frontend:v0.0.1' > README.md
    echo 'APP_VERSION=v0.0.1' > docs/getting-started/installation.md
    # Like the real page, no image tag pins (#3387): release.sh must not require any.
    echo 'helm install visiban oci://ghcr.io/visiban/charts/visiban --version "$CHART_VERSION"' \
      > docs/getting-started/kubernetes.md
    printf '%s\n' '!!! note "Latest release"' '    **0.0.1** is the current stable release.' > docs/index.md
    printf '%s\n' 'backend:' '  image:' '    repository: ghcr.io/visiban/visiban/backend' '    tag: "v0.0.1"' \
      'frontend:' '  image:' '    repository: ghcr.io/visiban/visiban/frontend' '    tag: "v0.0.1"' \
      > helm/visiban/values.yaml
    printf '%s\n' 'version: 0.1.0' 'appVersion: "0.0.1"' > helm/visiban/Chart.yaml
    # release.sh requires four fail-closed APP_VERSION references.
    for _ in 1 2 3 4; do echo '# ${APP_VERSION:?}'; done > docker-compose.prod.yml
    git add scripts changelog.d CHANGELOG.md .env.example frontend/package.json README.md \
      docs helm/visiban docker-compose.prod.yml
    git commit -qm "test: end-to-end fixture"
    git push -q origin main
  )
}

# run_e2e [extra args]  — runs release.sh <version> [extra args] in $E2E; sets E2E_RC and E2E_OUT. Refuses to start unless
# every networked tool resolves to a stub and origin is the local bare repo. E2E_ENV (an array of
# NAME=value) adds variables to the otherwise empty environment.
run_e2e() {
  local path="$E2E/bin:$PATH" tool
  for tool in glab gh curl wget docker crane helm kubectl ssh cosign sleep; do
    if [ "$(PATH="$path" bash -c "command -v $tool")" != "$E2E/bin/$tool" ]; then
      echo "FAIL: $tool does not resolve to its stub; refusing to run release.sh"; exit 1
    fi
  done
  if [ "$(git -C "$E2E/repo" remote)" != "origin" ] \
     || [ "$(git -C "$E2E/repo" remote get-url --push origin)" != "$E2E/origin.git" ]; then
    echo "FAIL: fixture origin is not the local bare repo; refusing to run release.sh"; exit 1
  fi
  set +e
  E2E_OUT="$(cd "$E2E/repo" && env -i PATH="$path" HOME="$E2E/home" TMPDIR="${TMPDIR:-/tmp}" \
    GIT_CONFIG_NOSYSTEM=1 GIT_ALLOW_PROTOCOL=file GIT_TERMINAL_PROMPT=0 \
    E2E_STATE="$E2E/state" E2E_ORIGIN="$E2E/origin.git" E2E_BRANCH="$E2E_BRANCH" \
    RELEASE_ASSUME_YES=1 RELEASE_SKIP_LATEST_CHECK=1 RELEASE_SKIP_CHART_VERSION_CHECK=1 \
    ${E2E_ENV[@]+"${E2E_ENV[@]}"} \
    bash scripts/release.sh "$E2E_VERSION" "$@" 2>&1)"
  E2E_RC=$?
  set -e
}

origin_tag() { git --git-dir="$E2E/origin.git" rev-parse -q --verify "refs/tags/${E2E_TAG}" || true; }

e2e_fail() { # <desc>
  echo "  FAIL: $1 (rc=$E2E_RC)"
  echo "${E2E_OUT}" | sed 's/^/    /'
  sed 's/^/    call: /' "$E2E/state/calls" 2>/dev/null | sed -n '1,20p' || true
  sed 's/^/    unexpected: /' "$E2E/state/unexpected" 2>/dev/null | sed -n '1,20p' || true
  fail=$((fail + 1))
}

# Already merged, HEAD has moved on: exit 0, and the tag is the MR's merge commit.
make_e2e merged "$SCRIPT"
run_e2e
MERGE="$(cat "$E2E/state/merge_sha" 2>/dev/null || true)"
HEAD_AFTER="$(git -C "$E2E/repo" rev-parse HEAD)"
if [ "$E2E_RC" -eq 0 ] && [ -n "$MERGE" ] && [ "$MERGE" != "$HEAD_AFTER" ] \
   && [ "$HEAD_AFTER" = "$(cat "$E2E/state/later_sha")" ] \
   && [ "$(origin_tag)" = "$MERGE" ] \
   && grep -q "^glab release create ${E2E_TAG} " "$E2E/state/calls" \
   && ! grep -q "^glab mr merge" "$E2E/state/calls" \
   && [ ! -e "$E2E/state/unexpected" ]; then
  pass=$((pass + 1))
else
  e2e_fail "an already-merged MR should release, tagging merge_commit_sha ${MERGE} not HEAD ${HEAD_AFTER} (tag='$(origin_tag)')"
fi
rm -rf "$E2E"

# The merge fails and the MR stays open: stop at the merge step, publish nothing.
make_e2e merge-fails "$SCRIPT"
run_e2e
if [ "$E2E_RC" -ne 0 ] && grep -q "'glab mr merge 4242' failed" <<<"$E2E_OUT" \
   && ! grep -q "Waiting for merge to complete" <<<"$E2E_OUT" \
   && [ -z "$(origin_tag)" ] && ! grep -q "^glab release" "$E2E/state/calls" \
   && [ ! -e "$E2E/state/unexpected" ]; then
  pass=$((pass + 1))
else
  e2e_fail "a failed merge should stop the release at the merge step with no tag"
fi
rm -rf "$E2E"

# The merge commit exists but is not on main: stop before the main-pipeline gate, publish nothing.
make_e2e bad-sha "$SCRIPT"
run_e2e
SIDE="$(cat "$E2E/state/side_sha" 2>/dev/null || true)"
if [ "$E2E_RC" -ne 0 ] && grep -q "is not in local main's history" <<<"$E2E_OUT" \
   && [ -n "$SIDE" ] && git -C "$E2E/repo" cat-file -e "${SIDE}^{commit}" \
   && ! grep -q "Confirming main's own pipeline" <<<"$E2E_OUT" \
   && [ -z "$(origin_tag)" ] && ! grep -q "^glab release" "$E2E/state/calls" \
   && [ ! -e "$E2E/state/unexpected" ]; then
  pass=$((pass + 1))
else
  e2e_fail "an off-main merge commit should stop the release with no tag"
fi
rm -rf "$E2E"

# main's pipeline at the merge commit never goes green (#2992): stop before the tag, say how many
# polls the wait took, and print the steps to finish by hand with the approved notes kept on disk.
# The poll count proves the wait's length, since `sleep` is a no-op stub here.
_polls() { wc -l < "$E2E/state/polls" 2>/dev/null | tr -d ' ' || echo 0; }
_main_running_case() { # <label> <expected polls> [NAME=value ...]
  local label="$1" want="$2"; shift 2
  make_e2e main-running "$SCRIPT"
  E2E_ENV=("$@")
  run_e2e
  E2E_ENV=()
  local notes merge
  merge="$(cat "$E2E/state/merge_sha" 2>/dev/null || true)"
  notes="$(sed -n 's/^  glab release create .* --notes-file //p' <<<"$E2E_OUT")"
  if [ "$E2E_RC" -ne 0 ] && [ "$(_polls)" = "$want" ] \
     && grep -q "did not reach success within" <<<"$E2E_OUT" \
     && grep -qF "git tag ${E2E_TAG} ${merge} && git push origin ${E2E_TAG}" <<<"$E2E_OUT" \
     && [ -n "$notes" ] && [ "$(cat "$notes")" = "$(printf '%s\n' '### Fixed' '- Release end-to-end fixture entry.')" ] \
     && ! grep -q close-milestone-issues <<<"$E2E_OUT" \
     && [ -z "$(origin_tag)" ] && ! grep -q "^glab release" "$E2E/state/calls" \
     && [ ! -e "$E2E/state/unexpected" ]; then
    pass=$((pass + 1))
  else
    e2e_fail "$label (polls=$(_polls), want $want)"
  fi
  [ -n "$notes" ] && rm -f "$notes"
  rm -rf "$E2E"
}
E2E_ENV=()
_main_running_case "a main pipeline still running after the default wait should stop before the tag" 270
_main_running_case "RELEASE_PIPELINE_TIMEOUT should set the wait" 3 RELEASE_PIPELINE_TIMEOUT=25

# The release MR's own pipeline never goes green: the same wait applies, nothing is merged or tagged.
for want_env in "270:" "3:RELEASE_PIPELINE_TIMEOUT=25"; do
  want="${want_env%%:*}"; env_kv="${want_env#*:}"
  make_e2e mr-running "$SCRIPT"
  E2E_ENV=()
  [ -n "$env_kv" ] && E2E_ENV=("$env_kv")
  run_e2e
  E2E_ENV=()
  mr_polls="$(grep -c '^glab api projects/:id/merge_requests/4242$' "$E2E/state/calls" 2>/dev/null || true)"
  if [ "$E2E_RC" -ne 0 ] && [ "$mr_polls" = "$want" ] \
     && grep -q "MR !4242 pipeline did not reach success within" <<<"$E2E_OUT" \
     && grep -q "Nothing is merged or tagged" <<<"$E2E_OUT" \
     && ! grep -q "^glab mr merge" "$E2E/state/calls" \
     && [ -z "$(origin_tag)" ] && ! grep -q "^glab release" "$E2E/state/calls" \
     && [ ! -e "$E2E/state/unexpected" ]; then
    pass=$((pass + 1))
  else
    e2e_fail "an MR pipeline still running should stop before the merge (polls=$mr_polls, want $want)"
  fi
  rm -rf "$E2E"
done

# A bad RELEASE_PIPELINE_TIMEOUT is refused before anything runs: no branch, no glab call.
for bad in 0 30m -1 9223372036854775807; do
  make_e2e merged "$SCRIPT"
  E2E_ENV=("RELEASE_PIPELINE_TIMEOUT=$bad")
  run_e2e
  E2E_ENV=()
  if [ "$E2E_RC" -ne 0 ] && grep -q "RELEASE_PIPELINE_TIMEOUT must be a whole number of seconds from 1 to 86400" <<<"$E2E_OUT" \
     && [ ! -e "$E2E/state/calls" ] && [ -z "$(origin_tag)" ] \
     && [ -z "$(git -C "$E2E/repo" branch --list "$E2E_BRANCH")" ]; then
    pass=$((pass + 1))
  else
    e2e_fail "RELEASE_PIPELINE_TIMEOUT='$bad' should be refused before the release branch"
  fi
  rm -rf "$E2E"
done

# An argument after the version is refused before anything runs (#2824): it used to be
# dropped, so `release.sh 1.3.0 --dry-run` started a real release. Sealed like the cases
# above, so a regression here can only release into the fixture.
for extra in --dry-run --help 9.9.9-rc.2; do
  make_e2e merged "$SCRIPT"
  run_e2e "$extra"
  if [ "$E2E_RC" -eq 2 ] && grep -q "^Usage: " <<<"$E2E_OUT" \
     && [ -z "$(origin_tag)" ] && [ ! -e "$E2E/state/calls" ] && [ ! -e "$E2E/state/unexpected" ] \
     && [ -z "$(git -C "$E2E/repo" branch --list "$E2E_BRANCH")" ]; then
    pass=$((pass + 1))
  else
    e2e_fail "an extra argument '$extra' should print usage and release nothing"
  fi
  rm -rf "$E2E"
done

# ─── Mutations: the cases above must be able to fail (#1822) ─────────────────
MUT="$(mktemp -d)"

# mutate <exact line> <replacement> <out> — mutates $SCRIPT into <out>; fails unless exactly one line changed,
# so a reworded release.sh cannot leave a mutation case passing vacuously.
mutate() {
  OLD="$1" NEW="$2" awk '$0 == ENVIRON["OLD"] { print ENVIRON["NEW"]; n++; next } { print } END { exit n != 1 }' \
    "$SCRIPT" > "$3"
}

# Tagging HEAD instead of the merge commit must move the tag, which the first case asserts.
if mutate 'git tag "$TAG" "$MERGE_SHA"' 'git tag "$TAG"' "$MUT/tag-head.sh"; then
  make_e2e merged "$MUT/tag-head.sh"
  run_e2e
  if [ "$E2E_RC" -eq 0 ] && [ "$(origin_tag)" = "$(cat "$E2E/state/later_sha")" ]; then
    pass=$((pass + 1))
  else
    e2e_fail "tagging HEAD should be visible as a tag on the later commit (tag='$(origin_tag)')"
  fi
  rm -rf "$E2E"
else
  echo "  FAIL: tag-HEAD mutation did not apply; update it to match release.sh"; fail=$((fail + 1))
fi

# Weakening the ancestry check to an existence check must tag the off-main commit,
# which the bad-sha case asserts does not happen.
if mutate '  if ! git merge-base --is-ancestor "$sha" HEAD 2>/dev/null; then' \
     '  if ! git cat-file -e "${sha}^{commit}" 2>/dev/null; then' "$MUT/exists-only.sh"; then
  make_e2e bad-sha "$MUT/exists-only.sh"
  run_e2e
  if [ "$E2E_RC" -eq 0 ] && [ "$(origin_tag)" = "$(cat "$E2E/state/side_sha")" ]; then
    pass=$((pass + 1))
  else
    e2e_fail "an existence-only check should be visible as a tag on the off-main commit (tag='$(origin_tag)')"
  fi
  rm -rf "$E2E"
else
  echo "  FAIL: ancestry-check mutation did not apply; update it to match release.sh"; fail=$((fail + 1))
fi

# Dropping either `|| exit 1` changes no behavior under errexit, so --self-test's
# wiring check is what has to catch it. One run with both removed: each has its own
# failure line. It runs from a fixture clone, where its sibling scripts and
# .gitlab-ci.yml resolve; the no-op `sleep` skips the self-test's retry back-off.
git clone --quiet --branch main "$FIXTURE_SRC/src" "$MUT/repo"
cp "$REPO_ROOT"/scripts/*.sh "$MUT/repo/scripts/"
cp "$REPO_ROOT/.gitlab-ci.yml" "$MUT/repo/"
mkdir -p "$MUT/bin"
printf '%s\n' '#!/usr/bin/env bash' 'exit 0' > "$MUT/bin/sleep"
chmod +x "$MUT/bin/sleep"
if mutate 'merge_release_mr "$MR_NUM" || exit 1' 'merge_release_mr "$MR_NUM"' "$MUT/m1.sh" \
   && SCRIPT="$MUT/m1.sh" mutate 'MERGE_SHA=$(resolve_mr_merge_sha "$MR_NUM") || exit 1' \
        'MERGE_SHA=$(resolve_mr_merge_sha "$MR_NUM")' "$MUT/repo/scripts/release.sh"; then
  set +e
  OUT="$(cd "$MUT/repo" && PATH="$MUT/bin:$PATH" bash scripts/release.sh --self-test 2>&1)"
  RC=$?
  set -e
  for label in "a failed release-MR merge stops the release" "an unresolved merge commit stops the release"; do
    if [ "$RC" -ne 0 ] && grep -qF "SELF-TEST FAILED: wiring: $label" <<<"$OUT"; then
      pass=$((pass + 1))
    else
      echo "  FAIL: --self-test should report 'wiring: $label' with that '|| exit 1' removed (rc=$RC)"
      grep 'SELF-TEST FAILED' <<<"$OUT" | sed 's/^/    /' || true
      fail=$((fail + 1))
    fi
  done
else
  echo "  FAIL: '|| exit 1' mutations did not apply; update them to match release.sh"; fail=$((fail + 1))
fi
rm -rf "$MUT" "$FIXTURE_SRC"

if [ ! -s "$TRIP_LOG" ]; then
  pass=$((pass + 1))
else
  echo "  FAIL: a case reached a networked tool that has no fake of its own:"
  sed 's/^/    /' "$TRIP_LOG"
  fail=$((fail + 1))
fi
rm -rf "$TRIP"

echo "release.test.sh: ${pass} passed, ${fail} failed"
[ "$fail" -eq 0 ]
