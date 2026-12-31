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
# miss.
#
# Run: bash scripts/tests/release.test.sh
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$REPO_ROOT/scripts/release.sh"
[ -f "$SCRIPT" ] || { echo "FAIL: $SCRIPT not found"; exit 1; }

fail=0
pass=0
check() { # <desc> <rc>
  if [ "$2" -eq 0 ]; then pass=$((pass + 1)); else echo "  FAIL: $1"; fail=$((fail + 1)); fi
}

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
OUT="$(cd "$TMPCLONE/repo" && RELEASE_SKIP_LATEST_CHECK=1 RELEASE_ASSUME_YES=1 bash scripts/release.sh 9.9.9-test.1 2>&1)"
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
rm -rf "$TMPCLONE2" "$FIXTURE_SRC"

echo "release.test.sh: ${pass} passed, ${fail} failed"
[ "$fail" -eq 0 ]
