#!/usr/bin/env bash
# scripts/tests/wt-path.test.sh
#
# `wt path <branch>` is how /mass_merge finds a branch's working copy (#2813;
# the awk it replaced lived in the skill body, where its field references were
# rewritten by argument substitution and truncated a path at the first space).
#
# Run: bash scripts/tests/wt-path.test.sh

set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WT="$REPO_ROOT/scripts/wt"

TMP="$(cd -P "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$TMP"' EXIT

fail=0
expect() { # expect <desc> <want-output> <dir> <branch>
  local got rc=0
  got="$(cd "$3" && bash "$WT" path "$4" 2>&1)" || rc=$?
  if [[ "$rc" -ne 0 || "$got" != "$2" ]]; then
    echo "  FAIL: $1 (rc=$rc, got '$got', want '$2')"; fail=$((fail + 1))
  fi
}

D="$TMP/repo"
mkdir -p "$D"
git -C "$D" init -q -b main
git -C "$D" config user.email t@t.co
git -C "$D" config user.name t
echo base > "$D/README.md"
git -C "$D" add -A
git -C "$D" commit -qm init

git -C "$D" worktree add -q -b feat/1-branch "$TMP/wt-branch" main
git -C "$D" worktree add -q -b feat/2-spaced "$TMP/with space/wt spaced" main
git -C "$D" worktree add -q -b feat/1 "$TMP/wt-prefix" main
git -C "$D" worktree add -q --detach "$TMP/wt-detached" main
git -C "$D" branch feat/3-unheld main

expect "branch in a worktree" "$TMP/wt-branch" "$D" feat/1-branch
expect "path with spaces is whole" "$TMP/with space/wt spaced" "$D" feat/2-spaced
expect "a prefix of another branch matches only itself" "$TMP/wt-prefix" "$D" feat/1
expect "branch in the main checkout" "$D" "$D" main
expect "run from a secondary worktree" "$TMP/with space/wt spaced" "$TMP/wt-branch" feat/2-spaced
expect "branch in no worktree is empty" "" "$D" feat/3-unheld
expect "unknown branch is empty" "" "$D" feat/nope

if (cd "$D" && bash "$WT" path >/dev/null 2>&1); then
  echo "  FAIL: missing branch argument must fail"; fail=$((fail + 1))
fi

if [[ "$fail" -ne 0 ]]; then echo "wt-path: $fail failure(s)"; exit 1; fi
echo "wt-path: all checks passed"
