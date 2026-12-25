#!/usr/bin/env bash
# scripts/tests/wt-prune.test.sh
#
# Unit test for how `wt prune` decides a worktree's branch has landed.
#
# The bug: prune counted a branch as merged only when its local tip was an
# ancestor of origin/<default>. That fails whenever the branch's work reached
# the default branch by any path other than a plain merge commit — a tip
# rewritten after its last push (amend, local rebase, GitLab server-side
# rebase), a squash merge, or a default branch whose own history was rewritten
# (e.g. release-time compaction) after the merge landed. In all of those cases
# prune warned "commits NOT in origin/<default>" and kept the worktree
# forever, silently eating the WIP cap (visiban issue: worktrees for !37, !38,
# !39, !855, !856, !857 sat unpruned after main's history was rewritten past
# their merge commits).
#
# The fix must not trade a false keep for a false prune, so each widened path
# has a near-identical negative twin that must SURVIVE: a squash merge whose MR
# head does not match the local tip, and a branch where only SOME of the
# patches reached the default branch.
#
# `glab` is stubbed: the sandbox has no GitLab. A real glab would fail every MR
# lookup (so the squash case could never pass) and, through clear_lock, could
# act on the real project's issues. `lock_available` also requires the origin
# URL to look like a GitLab remote, so the stub repos' origins are named with
# "gitlab" in the path.
#
# Run: bash scripts/tests/wt-prune.test.sh   (WT_UNDER_TEST=<path> points it at a mutated copy)

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WT="${WT_UNDER_TEST:-$REPO_ROOT/scripts/wt}"

TMP="$(mktemp -d)"
# u+w: a failed run can leave case 19's read-only directory behind.
trap 'chmod -R u+w "$TMP" 2>/dev/null; rm -rf "$TMP"' EXIT

fail=0
pass=0
check() {
  local desc="$1" rc="$2"
  if [[ "$rc" -eq 0 ]]; then
    pass=$((pass + 1))
  else
    echo "  FAIL: $desc"
    fail=$((fail + 1))
  fi
}

# The stub answers `glab api` by URL. The MR list is $GLAB_STUB_JSON (default:
# no MRs), filtered by the request's own target_branch= param the way GitLab
# would — this is what lets case 6 prove wt actually SENDS target_branch.
# GLAB_STUB_NOFILTER=1 returns it unfiltered, to prove wt re-checks each row.
# MR versions are $GLAB_STUB_VERSIONS, printed verbatim and then exiting
# $GLAB_STUB_VERSIONS_RC. Every `api` call drains stdin, so a call that was
# handed cmd_prune's worktree list would eat it. GLAB_STUB_LIST_RC is the MR
# list's exit code, after it has printed. Every other call — the issue
# label/note writes clear_lock makes — succeeds and does nothing. Every call is
# appended to $GLAB_STUB_LOG when set.
#
# `git` is shimmed too, and is the real git for everything but these: it fails
# `worktree remove` for $GIT_STUB_FAIL_REMOVE; `status` in $GIT_STUB_FAIL_STATUS,
# except a call limited to tracked files, so a check split over two calls is
# caught when only its second one fails; `rev-parse` of the ref
# $GIT_STUB_FAIL_REF; the commit-date `log` in $GIT_STUB_FAIL_DATE; and, with $GIT_STUB_CHERRY_PARTIAL set, `cherry` prints one
# landed line and then exits 1.
mkdir -p "$TMP/bin"
cat > "$TMP/bin/glab" <<'EOF'
#!/usr/bin/env bash
[[ -z "${GLAB_STUB_LOG:-}" ]] || printf '%s\n' "$*" >> "$GLAB_STUB_LOG"
[[ "${1:-}" == "api" ]] || exit 0
cat >/dev/null
url="${2:-}"
case "$url" in
  */versions*)
    printf '%s' "${GLAB_STUB_VERSIONS:-[]}"
    exit "${GLAB_STUB_VERSIONS_RC:-0}"
    ;;
  *merge_requests\?*)
    want_target="$(printf '%s' "$url" | sed -n 's/.*target_branch=\([^&]*\).*/\1/p')"
    [[ -z "${GLAB_STUB_NOFILTER:-}" ]] || want_target=""
    printf '%s' "${GLAB_STUB_JSON:-[]}" | python3 -c '
import json, sys, urllib.parse
want = urllib.parse.unquote(sys.argv[1]) if sys.argv[1] else None
try:
    mrs = json.load(sys.stdin)
except Exception:
    mrs = []
if want is not None:
    mrs = [m for m in mrs if isinstance(m, dict) and m.get("target_branch") == want]
json.dump(mrs, sys.stdout)
' "$want_target"
    exit "${GLAB_STUB_LIST_RC:-0}"
    ;;
  *) printf '[]' ;;
esac
exit 0
EOF
cat > "$TMP/bin/git" <<EOF
#!/usr/bin/env bash
REAL_GIT="$(command -v git)"
EOF
cat >> "$TMP/bin/git" <<'EOF'
if [[ -n "${GIT_STUB_FAIL_REMOVE:-}" && " $* " == *" worktree remove "* ]]; then
  [[ "${!#}" != *"$GIT_STUB_FAIL_REMOVE" ]] || { echo "stub: remove failed" >&2; exit 128; }
fi
if [[ -n "${GIT_STUB_FAIL_STATUS:-}" && "${1:-}" == "-C" && "${3:-}" == "status" ]]; then
  [[ "$2" != *"$GIT_STUB_FAIL_STATUS" || " $* " == *" --untracked-files=no "* ]] || exit 128
fi
if [[ -n "${GIT_STUB_FAIL_REF:-}" && "${3:-}" == "rev-parse" ]]; then
  [[ "${!#}" != "$GIT_STUB_FAIL_REF" ]] || exit 128
fi
if [[ -n "${GIT_STUB_FAIL_DATE:-}" && "${3:-}" == "log" && "${!#}" == "--format=%ct" ]]; then
  [[ "$2" != *"$GIT_STUB_FAIL_DATE" ]] || exit 128
fi
if [[ -n "${GIT_STUB_CHERRY_PARTIAL:-}" && "${3:-}" == "cherry" ]]; then
  echo "- 1111111111111111111111111111111111111111"; exit 1
fi
exec "$REAL_GIT" "$@"
EOF
chmod +x "$TMP/bin/glab" "$TMP/bin/git"
export PATH="$TMP/bin:$PATH"

# mk_repo <dir> — a repo on main with a "gitlab"-named bare origin holding
# main (forge_cli/lock_available key off "gitlab" appearing in the remote URL).
mk_repo() {
  local d="$1"
  mkdir -p "$d"
  ( cd "$d"
    git init -q -b main
    git config user.email t@t.co
    git config user.name  t
    echo base > README.md
    git add -A
    git commit -qm init
    git init -q --bare "$d.gitlab-origin.git"
    git remote add origin "$d.gitlab-origin.git"
    git push -q origin main
    git fetch -q origin
  )
}

# commit_in <dir> <name> — one commit adding <name>.txt.
commit_in() {
  echo "$2" > "$1/$2.txt"
  git -C "$1" add "$2.txt"
  git -C "$1" commit -qm "$2"
}

# add_wt <repo> <branch> <commits> — a worktree on <branch> with N commits,
# pushed WITH an upstream (prune decides a never-pushed branch by its patches
# alone; cases 10 and 11 cover that). Prints the path.
add_wt() {
  local d="$1" b="$2" n="$3" p i
  p="$d.wt.${b//\//-}"
  git -C "$d" worktree add -q -b "$b" "$p" main 2>/dev/null
  for (( i = 1; i <= n; i++ )); do commit_in "$p" "${b//\//-}-$i"; done
  git -C "$p" push -q -u origin "$b" 2>/dev/null
  printf '%s' "$p"
}

# land <repo> <branch> — publish main and delete the branch on origin, which is
# what GitLab's merge + remove_source_branch_after_merge leaves behind.
land() {
  git -C "$1" push -q origin main 2>/dev/null
  git -C "$1" push -q origin --delete "$2" 2>/dev/null
}

RUN_OUT=""
RUN_RC=0
prune_in() { # prune_in <repo> [glab json] [prune args...]
  local d="$1" json="${2:-[]}"
  shift; [[ $# -eq 0 ]] || shift
  set +e
  RUN_OUT="$( cd "$d" && GLAB_STUB_JSON="$json" bash "$WT" prune "$@" 2>&1 )"
  RUN_RC=$?
  set -e
}

not_ancestor() { # 0 when the branch tip is NOT in main's history
  ! git -C "$1" merge-base --is-ancestor "$2" main
}

# --- Case 1 (control): a merge-commit merge is pruned -----------------------
echo "Case 1: merge-commit merge"
D="$TMP/c1"; mk_repo "$D"
P="$(add_wt "$D" feat/1-merge 1)"
git -C "$D" merge -q --no-ff feat/1-merge -m "Merge feat/1-merge"
land "$D" feat/1-merge
prune_in "$D"
check "a merged, remote-deleted worktree is removed"  "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…with the standard report line"                "$(grep -q 'removed (merged to main, remote gone)' <<<"$RUN_OUT"; echo $?)"

# --- Case 2: tip rewritten after its last push -------------------------------
echo "Case 2: local tip rewritten after push"
D="$TMP/c2"; mk_repo "$D"
P="$(add_wt "$D" chore/2-amended 1)"
git -C "$D" merge -q --no-ff chore/2-amended -m "Merge chore/2-amended"
land "$D" chore/2-amended
git -C "$P" commit -q --amend -m "reworded after the push"
check "precondition: the rewritten tip is not an ancestor of main" "$(not_ancestor "$D" chore/2-amended; echo $?)"
prune_in "$D"
check "a rewritten tip whose patch is in main is removed"  "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…and says why"                                      "$(grep -q 'every patch already in main' <<<"$RUN_OUT"; echo $?)"

# --- Case 3: squash merge, merged MR head == local tip -----------------------
echo "Case 3: squash merge matched by MR head"
D="$TMP/c3"; mk_repo "$D"
P="$(add_wt "$D" feat/3-squash 2)"
git -C "$D" merge -q --squash feat/3-squash >/dev/null && git -C "$D" commit -qm "squashed"
land "$D" feat/3-squash
TIP="$(git -C "$D" rev-parse feat/3-squash)"
check "precondition: not an ancestor"               "$(not_ancestor "$D" feat/3-squash; echo $?)"
CHERRY="$(git -C "$D" cherry main feat/3-squash)"
check "precondition: git cherry cannot see it"      "$(if [[ "$CHERRY" == *"+ "* ]]; then echo 0; else echo 1; fi)"
prune_in "$D" "[{\"iid\": 1, \"sha\": \"$TIP\", \"target_branch\": \"main\"}]"
check "a squash merge whose MR head is the tip is removed" "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…and says why"                                       "$(grep -q 'merged MR head matches the local tip' <<<"$RUN_OUT"; echo $?)"

# --- Case 4: squash merge, but the MR head is NOT the local tip -------------
# The local branch carries a commit the merged MR never had. Must survive.
echo "Case 4: squash merge, MR head differs"
D="$TMP/c4"; mk_repo "$D"
P="$(add_wt "$D" feat/4-squash 2)"
git -C "$D" merge -q --squash feat/4-squash >/dev/null && git -C "$D" commit -qm "squashed"
land "$D" feat/4-squash
prune_in "$D" '[{"iid": 1, "sha": "0000000000000000000000000000000000000000", "target_branch": "main"}]'
check "a squash merge whose MR head differs is kept"  "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…with the not-in-main warning"                 "$(grep -q 'NOT in origin/main' <<<"$RUN_OUT"; echo $?)"

# --- Case 5: only some of the branch's patches reached main -----------------
echo "Case 5: partially landed branch"
D="$TMP/c5"; mk_repo "$D"
P="$(add_wt "$D" fix/5-partial 2)"
git -C "$D" cherry-pick "$(git -C "$P" rev-parse HEAD~1)" >/dev/null
land "$D" fix/5-partial
prune_in "$D"
check "a branch with an unlanded patch is kept"       "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"

# --- Case 6: squash merge, MR head matches but it merged onto a DIFFERENT
# target branch (a release branch, a mistakenly-retargeted MR) — must survive.
# Also proves wt's query actually sends target_branch: the stub filters on it
# exactly like GitLab's real API would, so this fails closed if that regresses.
echo "Case 6: squash merge, MR head matches but wrong target branch"
D="$TMP/c6"; mk_repo "$D"
P="$(add_wt "$D" feat/6-squash 2)"
git -C "$D" merge -q --squash feat/6-squash >/dev/null && git -C "$D" commit -qm "squashed"
land "$D" feat/6-squash
TIP="$(git -C "$D" rev-parse feat/6-squash)"
prune_in "$D" "[{\"iid\": 1, \"sha\": \"$TIP\", \"target_branch\": \"release/1.0\"}]"
check "a squash merge onto a different target branch is kept" "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…with the not-in-main warning"                          "$(grep -q 'NOT in origin/main' <<<"$RUN_OUT"; echo $?)"

# --- Case 7: worktree path containing a space --------------------------------
# prune parsed the path with awk $2, truncating at the space, so `git -C` hit a
# nonexistent dir and the entry was silently skipped forever (#1485).
echo "Case 7: merged worktree under a path with a space"
D="$TMP/c7"; mk_repo "$D"
P="$TMP/c7 spaced/wt-merge"
git -C "$D" worktree add -q -b feat/7-space "$P" main 2>/dev/null
commit_in "$P" feat-7-1
git -C "$P" push -q -u origin feat/7-space 2>/dev/null
git -C "$D" merge -q --no-ff feat/7-space -m "Merge feat/7-space"
land "$D" feat/7-space
prune_in "$D"
check "a merged worktree whose path has a space is removed"  "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"

# --- Cases 8-9: an MR rebased before it merged -------------------------------
# rebased_repo <dir> — branch feat/8-rebased is pushed at OLD, then rebased
# "elsewhere" through a conflict (so the patch-id changes), merged, and deleted
# on origin. The local branch stays at OLD. Sets D, P, OLD, NEW.
rebased_repo() {
  D="$1"; mk_repo "$D"
  P="$D.wt.a-rebased"
  git -C "$D" worktree add -q -b feat/8-rebased "$P" main 2>/dev/null
  echo branch > "$P/README.md"; git -C "$P" commit -qam "branch edit"
  git -C "$P" push -q -u origin feat/8-rebased 2>/dev/null
  OLD="$(git -C "$P" rev-parse HEAD)"
  echo upstream > "$D/README.md"; git -C "$D" commit -qam "main edit"
  git -C "$D" checkout -q -b elsewhere "$OLD"
  git -C "$D" rebase -q main >/dev/null 2>&1 || true
  echo resolved > "$D/README.md"; git -C "$D" add README.md
  GIT_EDITOR=true git -C "$D" rebase --continue >/dev/null 2>&1
  NEW="$(git -C "$D" rev-parse HEAD)"
  git -C "$D" checkout -q main
  git -C "$D" merge -q --no-ff elsewhere -m "Merge feat/8-rebased"
  land "$D" feat/8-rebased
}

mr_row() { # mr_row <sha> [state] [target]
  printf '[{"iid": 8, "sha": "%s", "state": "%s", "target_branch": "%s"}]' "$1" "${2:-merged}" "${3:-main}"
}
versions() { # versions <sha>... — a versions payload
  local s out=""
  for s in "$@"; do out="$out{\"head_commit_sha\": \"$s\"},"; done
  printf '[%s]' "${out%,}"
}
ZERO=0000000000000000000000000000000000000000

echo "Case 8: local tip is an older version of the merged MR"
rebased_repo "$TMP/c8"
check "precondition: not an ancestor"                  "$(not_ancestor "$D" feat/8-rebased; echo $?)"
CHERRY="$(git -C "$D" cherry main feat/8-rebased)"
check "precondition: cherry shows the patch missing"   "$(if [[ "$CHERRY" == "+ "* ]]; then echo 0; else echo 1; fi)"
check "precondition: the MR head differs from the tip" "$(if [[ "$NEW" != "$OLD" ]]; then echo 0; else echo 1; fi)"
# Two more merged worktrees listed after it: the glab calls must not eat the list.
for n in b c; do
  git -C "$D" worktree add -q -b "feat/$n-merge" "$D.wt.$n-merge" main 2>/dev/null
  commit_in "$D.wt.$n-merge" "$n-merge"
  git -C "$D.wt.$n-merge" push -q -u origin "feat/$n-merge" 2>/dev/null
  git -C "$D" merge -q --no-ff "feat/$n-merge" -m "Merge feat/$n-merge"
  land "$D" "feat/$n-merge"
done
GLAB_STUB_VERSIONS="$(versions "$NEW" "$OLD")" prune_in "$D" "$(mr_row "$NEW")"
check "an older MR version is removed"                 "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…and says why"                                  "$(grep -q 'remote gone; local tip is an earlier version of the merged MR' <<<"$RUN_OUT"; echo $?)"
check "…the branch ref survives at the old tip"        "$(if [[ "$(git -C "$D" rev-parse feat/8-rebased)" == "$OLD" ]]; then echo 0; else echo 1; fi)"
check "…later worktrees are still visited"             "$(if [[ ! -d "$D.wt.b-merge" && ! -d "$D.wt.c-merge" ]]; then echo 0; else echo 1; fi)"

# keep_rebased <desc> <MR list> <versions payload> [versions rc] [nofilter] —
# twins of case 8 that must keep the worktree. @NEW@/@OLD@ are substituted.
keep_rebased() {
  rebased_repo "$TMP/c9-$((pass + fail))"
  local list="${2//@NEW@/$NEW}" vers="${3//@OLD@/$OLD}"
  vers="${vers//@NEW@/$NEW}"
  GLAB_STUB_VERSIONS="$vers" GLAB_STUB_VERSIONS_RC="${4:-0}" GLAB_STUB_NOFILTER="${5:-}" prune_in "$D" "$list"
  check "$1: kept"                "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
  check "$1: not-in-main warning" "$(grep -q 'feat/8-rebased: remote gone but commits NOT in origin/main' <<<"$RUN_OUT"; echo $?)"
}

echo "Case 9: rebased MR, nothing proves the tip"
keep_rebased "tip matches no version"        "$(mr_row @NEW@)" "$(versions @NEW@ "$ZERO")"
keep_rebased "no merged MR"                  '[]' "$(versions @OLD@)"
keep_rebased "MR into another branch"        "$(mr_row @NEW@ merged release/1.0)" "$(versions @OLD@)" 0 1
keep_rebased "open MR"                       "$(mr_row @NEW@ opened)" "$(versions @OLD@)" 0 1
keep_rebased "closed, unmerged MR"           "$(mr_row @NEW@ closed)" "$(versions @OLD@)" 0 1
keep_rebased "non-integer iid"               '[{"iid": "8", "state": "merged", "target_branch": "main"}]' "$(versions @OLD@)"
keep_rebased "failed lookup with a match"    "$(mr_row @NEW@)" "$(versions @OLD@)" 1
keep_rebased "timed-out lookup with a match" "$(mr_row @NEW@)" "$(versions @OLD@)" 124
keep_rebased "unparseable versions"          "$(mr_row @NEW@)" '[{"head_commit_sha": "@OLD@"'

# --- Cases 10-11: never pushed -----------------------------------------------
# unpushed_repo <dir> <commits> — branch feat/10-bundled with N commits and no
# upstream; main has moved on, so a cherry-pick gets a new SHA. Sets D and P.
unpushed_repo() {
  D="$1"; mk_repo "$D"
  P="$D.wt.bundled"
  git -C "$D" worktree add -q --no-track -b feat/10-bundled "$P" main 2>/dev/null
  local i
  for (( i = 1; i <= $2; i++ )); do commit_in "$P" "bundled-$i"; done
  commit_in "$D" elsewhere
  git -C "$D" push -q origin main 2>/dev/null
}
bundle() { # bundle <commit-or-range> — cherry-pick into main and publish
  git -C "$D" cherry-pick "$1" >/dev/null
  git -C "$D" push -q origin main 2>/dev/null
}
keep_unpushed() { # keep_unpushed <desc> <expected line>
  prune_in "$D"
  check "$1: kept"     "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
  check "$1: says why" "$(grep -qF "$2" <<<"$RUN_OUT"; echo $?)"
}
NEVER='feat/10-bundled: never pushed — skipped'

echo "Case 10: never pushed, every patch bundled into main"
unpushed_repo "$TMP/c10" 2
bundle main..feat/10-bundled
TIP="$(git -C "$D" rev-parse feat/10-bundled)"
check "precondition: not an ancestor"   "$(not_ancestor "$D" feat/10-bundled; echo $?)"
prune_in "$D"
check "a bundled branch is removed"     "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…and says why"                   "$(grep -qF 'feat/10-bundled: removed (merged to main, never pushed; every patch already in main)' <<<"$RUN_OUT"; echo $?)"
check "…without claiming 'remote gone'" "$(if grep -q 'remote gone' <<<"$RUN_OUT"; then echo 1; else echo 0; fi)"
check "…the branch ref survives"        "$(if [[ "$(git -C "$D" rev-parse feat/10-bundled)" == "$TIP" ]]; then echo 0; else echo 1; fi)"

echo "Case 11: never pushed, not provably landed or not safe to remove"
unpushed_repo "$TMP/c11a" 0
keep_unpushed "no commits of its own" "$NEVER"

unpushed_repo "$TMP/c11b" 2
bundle "$(git -C "$P" rev-parse HEAD~1)"
keep_unpushed "one patch missing" "$NEVER"

# Only the merge guard may keep this one: the merge brings in another file, so it
# is no empty commit, and the pick comes after it, so `git cherry` still calls the
# branch's patch landed.
unpushed_repo "$TMP/c11c" 1
ONE="$(git -C "$P" rev-parse HEAD)"
git -C "$P" merge -q --no-ff main -m "merge main into the branch"
bundle "$ONE"
check "a merge commit: precondition, it changes the tree" "$(if [[ "$(git -C "$P" rev-parse 'HEAD^{tree}')" != "$(git -C "$P" rev-parse 'HEAD^1^{tree}')" ]]; then echo 0; else echo 1; fi)"
CHERRY="$(git -C "$D" cherry main feat/10-bundled)"
check "a merge commit: precondition, cherry calls the branch landed" "$(if [[ "$CHERRY" == "- $ONE" ]]; then echo 0; else echo 1; fi)"
keep_unpushed "a merge commit" "$NEVER"

unpushed_repo "$TMP/c11d" 1
bundle feat/10-bundled
echo scratch > "$P/scratch.txt"
keep_unpushed "landed but untracked file" "feat/10-bundled: merged but has local work"

unpushed_repo "$TMP/c11e" 1
bundle feat/10-bundled
echo edited > "$P/bundled-1.txt"
keep_unpushed "landed but dirty" "feat/10-bundled: merged but has local work"

unpushed_repo "$TMP/c11f" 1
bundle feat/10-bundled
git -C "$P" push -q origin feat/10-bundled 2>/dev/null
keep_unpushed "landed but still on origin" "feat/10-bundled: still on origin"

echo "Case 12: squash-merge MR row with the tip's SHA that must not count"
squash_row_kept() { # squash_row_kept <desc> <state> <target>
  D="$TMP/c12-$((pass + fail))"; mk_repo "$D"
  P="$(add_wt "$D" feat/12-squash 2)"
  git -C "$D" merge -q --squash feat/12-squash >/dev/null && git -C "$D" commit -qm "squashed"
  land "$D" feat/12-squash
  TIP="$(git -C "$D" rev-parse feat/12-squash)"
  GLAB_STUB_NOFILTER=1 prune_in "$D" "$(mr_row "$TIP" "$2" "$3")"
  check "$1: kept" "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
}
squash_row_kept "tip MR into another branch" merged release/1.0
squash_row_kept "tip MR still open"          opened main
squash_row_kept "tip MR closed, unmerged"    closed main

echo "Case 13: the version path still honors local work and the list's exit code"
rebased_repo "$TMP/c13a"
echo scratch > "$P/scratch.txt"
GLAB_STUB_VERSIONS="$(versions "$NEW" "$OLD")" prune_in "$D" "$(mr_row "$NEW")"
check "an older version with an untracked file: kept" "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…and says why" "$(grep -qF 'feat/8-rebased: merged but has local work' <<<"$RUN_OUT"; echo $?)"

rebased_repo "$TMP/c13b"
GLAB_STUB_LIST_RC=124 GLAB_STUB_VERSIONS="$(versions "$NEW" "$OLD")" prune_in "$D" "$(mr_row "$NEW")"
check "a timed-out MR list with a match: kept" "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"

# --- Cases 14-16: one worktree must never end the run ------------------------
# two_landed <dir> — two never-pushed, bundled worktrees, listed in this order:
# P1 (feat/21-first, path with a space) then P2 (feat/22-second).
two_landed() {
  D="$1"; mk_repo "$D"
  P1="$D.wt.a first"; P2="$D.wt.b-second"
  git -C "$D" worktree add -q --no-track -b feat/21-first "$P1" main 2>/dev/null
  git -C "$D" worktree add -q --no-track -b feat/22-second "$P2" main 2>/dev/null
  commit_in "$P1" first
  commit_in "$P2" second
  commit_in "$D" elsewhere
  git -C "$D" cherry-pick feat/21-first feat/22-second >/dev/null
  git -C "$D" push -q origin main 2>/dev/null
}
no_unlabel() { # 0 when the run logged to $D.glab.log changed no label on issue $1
  [[ -s "$D.glab.log" ]] && ! grep -q "issue update $1 " "$D.glab.log"
}
survived_first() { # survived_first <desc> <line for the first worktree>
  check "$1: the first is kept"         "$(if [[ -d "$P1" ]]; then echo 0; else echo 1; fi)"
  check "$1: says why"                  "$(grep -qF "$2" <<<"$RUN_OUT"; echo $?)"
  check "$1: the second is removed"     "$(if [[ ! -d "$P2" ]]; then echo 0; else echo 1; fi)"
  check "$1: exit 0"                    "$RUN_RC"
  check "$1: summary line, one kept"    "$(grep -qF 'Pruned: 1. Skipped (had local work): 0. Kept: 1.' <<<"$RUN_OUT"; echo $?)"
  check "$1: no lock released for it"   "$(no_unlabel 21; echo $?)"
}

echo "Case 14: a locked worktree"
two_landed "$TMP/c14a"
git -C "$D" worktree lock --reason "in use" "$P1"
GLAB_STUB_LOG="$D.glab.log" prune_in "$D"
survived_first "locked" 'feat/21-first: locked — skipped'
two_landed "$TMP/c14b"
git -C "$D" worktree lock "$P1"
GLAB_STUB_LOG="$D.glab.log" prune_in "$D" '[]' --force
survived_first "locked, --force" 'feat/21-first: locked — skipped'

D="$TMP/c14c"; mk_repo "$D"
P="$(add_wt "$D" feat/23-merge 1)"
git -C "$D" merge -q --no-ff feat/23-merge -m "Merge feat/23-merge"
land "$D" feat/23-merge
git -C "$D" worktree lock "$P"
prune_in "$D"
check "a locked pushed-and-merged worktree is kept" "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…exit 0"                                     "$RUN_RC"
check "…and says why"                               "$(grep -qF 'feat/23-merge: locked — skipped' <<<"$RUN_OUT"; echo $?)"

echo "Case 15: a removal that fails for another reason"
two_landed "$TMP/c15"
GIT_STUB_FAIL_REMOVE="/c15.wt.a first" GLAB_STUB_LOG="$D.glab.log" prune_in "$D"
survived_first "failed remove" 'feat/21-first: could not remove the worktree — kept'

echo "Case 16: a worktree whose status cannot be read"
corrupt_index() { # corrupt_index <worktree>
  echo junk > "$(git -C "$1" rev-parse --path-format=absolute --git-path index)"
}
two_landed "$TMP/c16a"
echo scratch > "$P1/scratch.txt"
GIT_STUB_FAIL_STATUS="/c16a.wt.a first" GLAB_STUB_LOG="$D.glab.log" prune_in "$D"
survived_first "failed status" 'feat/21-first: could not read the worktree status — kept'
for arg in "" --force; do
  two_landed "$TMP/c16b$arg"
  echo scratch > "$P1/scratch.txt"
  corrupt_index "$P1"
  GLAB_STUB_LOG="$D.glab.log" prune_in "$D" '[]' $arg
  survived_first "corrupt index $arg" 'feat/21-first: could not read the worktree status — kept'
done

unpushed_repo "$TMP/c16c" 1
bundle feat/10-bundled
git -C "$D" config status.showUntrackedFiles no
echo scratch > "$P/scratch.txt"
check "precondition: the config hides the file" "$(if [[ -z "$(git -C "$P" status --porcelain)" ]]; then echo 0; else echo 1; fi)"
keep_unpushed "untracked file, showUntrackedFiles=no" "feat/10-bundled: merged but has local work (tracked=0, untracked=1)"

# `wt remove` reads the same status.
remove_in() { # remove_in <repo> <needle> [--force]
  set +e
  RUN_OUT="$( cd "$1" && WT_BASE="$1.wts" bash "$WT" remove "$2" ${3:+"$3"} 2>&1 )"
  RUN_RC=$?
  set -e
}
remove_repo() { # remove_repo <dir> — a clean worktree 24-remove. Sets D and P.
  D="$1"; mk_repo "$D"
  P="$D.wts/24-remove"
  git -C "$D" worktree add -q --no-track -b feat/24-remove "$P" main 2>/dev/null
}
remove_repo "$TMP/c16d"
remove_in "$D" 24
check "wt remove: a clean worktree is removed" "$(if [[ ! -d "$P" && "$RUN_RC" -eq 0 ]]; then echo 0; else echo 1; fi)"
remove_repo "$TMP/c16e"
git -C "$D" config status.showUntrackedFiles no
echo scratch > "$P/scratch.txt"
remove_in "$D" 24
check "wt remove: a file hidden by config is kept" "$(if [[ -f "$P/scratch.txt" && "$RUN_RC" -ne 0 ]]; then echo 0; else echo 1; fi)"
remove_repo "$TMP/c16f"
echo scratch > "$P/scratch.txt"
GIT_STUB_FAIL_STATUS="/24-remove" remove_in "$D" 24
check "wt remove: an unreadable status is kept" "$(if [[ -f "$P/scratch.txt" && "$RUN_RC" -ne 0 ]]; then echo 0; else echo 1; fi)"
check "…and says why" "$(grep -qF 'could not read the status of' <<<"$RUN_OUT"; echo $?)"
remove_repo "$TMP/c16g"
echo scratch > "$P/scratch.txt"
corrupt_index "$P"
remove_in "$D" 24 --force
check "wt remove --force, corrupt index: refused, nothing deleted" "$(if [[ -f "$P/scratch.txt" && -f "$P/README.md" && "$RUN_RC" -ne 0 ]]; then echo 0; else echo 1; fi)"
check "…git still lists it" "$(git -C "$D" worktree list --porcelain | grep -F '/24-remove' >/dev/null; echo $?)"
check "…and names the leftover step" "$(grep -qF 'scripts/wt release 24' <<<"$RUN_OUT"; echo $?)"
D="$TMP/c16h"; mk_repo "$D"; P="$D.wts/24-remove"
echo 'export A=1' > "$D/.envrc"
git -C "$D" add -f .envrc && git -C "$D" commit -qm envrc
git -C "$D" worktree add -q --no-track -b feat/24-remove "$P" main 2>/dev/null
echo 'export A=2' > "$P/.envrc"
remove_in "$D" 24
check "wt remove: an edited tracked .envrc is kept" "$(if [[ -d "$P" && "$RUN_RC" -ne 0 ]] && grep -qF 'uncommitted change' <<<"$RUN_OUT"; then echo 0; else echo 1; fi)"

# --- Case 17: a new worktree on a reused, already-landed branch ref ----------
# prune keeps the ref and `wt new` reuses it, so the tip already counts as landed
# before anything is committed in the new worktree. reuse gives the tip an old
# committer date and makes the worktree again, as time passing would.
echo "Case 17: a new worktree on a reused, landed branch"
PAST="2001-02-03T04:05:06Z"
NOCOMMIT='no commit since this worktree was created — skipped'
backdate() { # backdate — give HEAD in $P an old committer date
  GIT_COMMITTER_DATE="$PAST" git -C "$P" commit -q --amend --no-edit
}
reuse() { # reuse <branch> — remove the worktree and make it again on the same ref
  git -C "$D" worktree remove --force "$P"
  git -C "$D" worktree add -q "$P" "$1" 2>/dev/null
}
reused_landed() { # reused_landed <path-name> <commit in it? 0|1> — sets D, P, B, JSON, VERS
  local how="$1" again="$2"
  D="$TMP/c17-$((pass + fail))"; JSON='[]'; VERS='[]'
  if [[ "$how" == version ]]; then
    rebased_repo "$D"; B=feat/8-rebased
    backdate; reuse "$B"
    [[ "$again" == 0 ]] || commit_in "$P" again
    JSON="$(mr_row "$NEW")"; VERS="$(versions "$NEW" "$(git -C "$P" rev-parse HEAD)")"
    return
  fi
  mk_repo "$D"; P="$D.wt.reused"; B=feat/17-reused
  git -C "$D" worktree add -q --no-track -b "$B" "$P" main 2>/dev/null
  commit_in "$P" first
  [[ "$how" != squash ]] || commit_in "$P" second
  backdate
  [[ "$how" == bundled ]] || git -C "$P" push -q -u origin "$B" 2>/dev/null
  reuse "$B"
  [[ "$again" == 0 ]] || commit_in "$P" again
  commit_in "$D" elsewhere
  case "$how" in
    ancestor) git -C "$D" merge -q --no-ff "$B" -m "Merge $B" ;;
    patch)    git -C "$D" cherry-pick "main..$B" >/dev/null ;;
    bundled)  git -C "$D" cherry-pick "main..$B" >/dev/null; git -C "$D" push -q origin main 2>/dev/null; return ;;
    squash)   git -C "$D" merge -q --squash "$B" >/dev/null 2>&1; git -C "$D" commit -qm squashed
              JSON="$(mr_row "$(git -C "$P" rev-parse HEAD)")" ;;
  esac
  land "$D" "$B"
}
for how in ancestor patch squash version bundled; do
  for arg in "" --force; do
    reused_landed "$how" 0
    GLAB_STUB_VERSIONS="$VERS" prune_in "$D" "$JSON" $arg
    check "reused ref, $how $arg: kept"           "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
    check "reused ref, $how $arg: says why"       "$(grep -qF "  $B: $NOCOMMIT" <<<"$RUN_OUT"; echo $?)"
    check "reused ref, $how $arg: counts as kept" "$(grep -qF 'Pruned: 0. Skipped (had local work): 0. Kept: 1.' <<<"$RUN_OUT"; echo $?)"
  done
  reused_landed "$how" 1
  GLAB_STUB_VERSIONS="$VERS" prune_in "$D" "$JSON"
  check "reused ref with a commit made in it, $how: removed" "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"
done

# Same second: the commit may have been made in this worktree, so it counts.
D="$TMP/c17eq"; mk_repo "$D"; P="$D.wt.equal"
GIT_COMMITTER_DATE="$PAST" git -C "$D" worktree add -q --no-track -b feat/18-equal "$P" main 2>/dev/null
commit_in "$P" equal
backdate
commit_in "$D" elsewhere
git -C "$D" cherry-pick feat/18-equal >/dev/null
git -C "$D" push -q origin main 2>/dev/null
check "precondition: created and committed in the same second" "$(
  log="$(git -C "$P" rev-parse --path-format=absolute --git-path logs/HEAD)"
  if [[ "$(sed -n '1s/^[^>]*> \([0-9]*\) .*/\1/p' "$log")" == "$(git -C "$P" log -1 --format=%ct)" ]]; then echo 0; else echo 1; fi)"
prune_in "$D"
check "a commit in the creation second is removed" "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"

for how in missing empty; do
  unpushed_repo "$TMP/c17-reflog-$how" 1
  bundle feat/10-bundled
  LOG="$(git -C "$P" rev-parse --path-format=absolute --git-path logs/HEAD)"
  if [[ "$how" == missing ]]; then rm -f "$LOG"; else : > "$LOG"; fi
  keep_unpushed "worktree reflog $how" "feat/10-bundled: $NOCOMMIT"
done

unpushed_repo "$TMP/c17-date" 1
bundle feat/10-bundled
export GIT_STUB_FAIL_DATE="$(basename "$P")"
keep_unpushed "commit date unreadable" "feat/10-bundled: $NOCOMMIT"
unset GIT_STUB_FAIL_DATE

echo "Case 18: git output that must not read as landed"
unpushed_repo "$TMP/c18a" 0
git -C "$P" commit -q --allow-empty -m "empty on the branch"
git -C "$D" commit -q --allow-empty -m "empty on main"
git -C "$D" push -q origin main 2>/dev/null
CHERRY="$(git -C "$D" cherry main feat/10-bundled)"
check "precondition: cherry reads the empty commit as landed" "$(if [[ "$CHERRY" == "- "* ]]; then echo 0; else echo 1; fi)"
keep_unpushed "an empty commit on each side" "$NEVER"

unpushed_repo "$TMP/c18b" 1
export GIT_STUB_CHERRY_PARTIAL=1
keep_unpushed "never pushed, git cherry fails after a landed line" "$NEVER"
unset GIT_STUB_CHERRY_PARTIAL

D="$TMP/c18c"; mk_repo "$D"
P="$(add_wt "$D" feat/18-partial 1)"
land "$D" feat/18-partial
GIT_STUB_CHERRY_PARTIAL=1 prune_in "$D"
check "pushed, git cherry fails after a landed line: kept" "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…with the not-in-main warning" "$(grep -q 'feat/18-partial: remote gone but commits NOT in origin/main' <<<"$RUN_OUT"; echo $?)"

D="$TMP/c18d"; mk_repo "$D"
P="$(add_wt "$D" feat/18-ref 1)"
git -C "$D" merge -q --no-ff feat/18-ref -m "Merge feat/18-ref"
git -C "$D" push -q origin main 2>/dev/null
GIT_STUB_FAIL_REF=origin/feat/18-ref prune_in "$D"
check "still on origin, but the ref cannot be read: kept" "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…and says why" "$(grep -qF 'feat/18-ref: could not read origin/feat/18-ref — kept' <<<"$RUN_OUT"; echo $?)"

echo "Case 19: a removal that fails halfway"
if [[ "$(id -u)" -eq 0 ]]; then
  echo "  skipped: root ignores directory modes"
else
  two_landed "$TMP/c19"
  echo 'stuck/' >> "$(git -C "$D" rev-parse --path-format=absolute --git-path info/exclude)"
  mkdir "$P1/stuck"; echo x > "$P1/stuck/file"; chmod 555 "$P1/stuck"
  GLAB_STUB_LOG="$D.glab.log" prune_in "$D"
  chmod 755 "$P1/stuck"
  survived_first "partly removed" "feat/21-first: only partly removed; git no longer tracks it — delete $(cd "$P1" && pwd -P) by hand"
  check "…and git really no longer lists it" "$(if git -C "$D" worktree list --porcelain | grep -F "$P1" >/dev/null; then echo 1; else echo 0; fi)"
  # Hook callers hide stderr, so the line has to be on stdout.
  two_landed "$TMP/c19b"
  echo 'stuck/' >> "$(git -C "$D" rev-parse --path-format=absolute --git-path info/exclude)"
  mkdir "$P1/stuck"; echo x > "$P1/stuck/file"; chmod 555 "$P1/stuck"
  OUT="$( cd "$D" && bash "$WT" prune 2>/dev/null )" || true
  chmod 755 "$P1/stuck"
  check "partly removed: reported on stdout" "$(grep -qF 'feat/21-first: only partly removed' <<<"$OUT"; echo $?)"
fi

echo "Case 20: the issue lock"
two_landed "$TMP/c20a"
GLAB_STUB_LOG="$D.glab.log" prune_in "$D"
check "bundled: both worktrees are removed"        "$(if [[ ! -d "$P1" && ! -d "$P2" ]]; then echo 0; else echo 1; fi)"
check "bundled: the issue lock is not released"    "$(no_unlabel 21 && no_unlabel 22; echo $?)"
check "bundled: no released comment either"        "$(if grep -q 'issue note' "$D.glab.log"; then echo 1; else echo 0; fi)"
D="$TMP/c20b"; mk_repo "$D"
P="$(add_wt "$D" feat/25-merge 1)"
git -C "$D" merge -q --no-ff feat/25-merge -m "Merge feat/25-merge"
land "$D" feat/25-merge
GLAB_STUB_LOG="$D.glab.log" prune_in "$D"
check "pushed and merged: the issue lock is released" "$(grep -q 'issue update 25 --unlabel' "$D.glab.log"; echo $?)"

# --- Case 21: the exact-head lookup's exit code and stdin --------------------
echo "Case 21: the MR list call of the exact-head lookup"
squash_two() { # squash_two <dir> — a squash-merged worktree, then a merged one. Sets D, P, P2, TIP.
  D="$1"; mk_repo "$D"
  P="$(add_wt "$D" feat/26-asquash 2)"
  git -C "$D" merge -q --squash feat/26-asquash >/dev/null && git -C "$D" commit -qm "squashed"
  land "$D" feat/26-asquash
  TIP="$(git -C "$D" rev-parse feat/26-asquash)"
  P2="$(add_wt "$D" feat/27-merge 1)"
  git -C "$D" merge -q --no-ff feat/27-merge -m "Merge feat/27-merge"
  land "$D" feat/27-merge
}
squash_two "$TMP/c21a"
GLAB_STUB_LIST_RC=124 prune_in "$D" "$(mr_row "$TIP")"
check "a timed-out list whose row is the tip: kept"     "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…with the not-in-main warning"                   "$(grep -q 'feat/26-asquash: remote gone but commits NOT in origin/main' <<<"$RUN_OUT"; echo $?)"
squash_two "$TMP/c21b"
prune_in "$D" "$(mr_row "$TIP")"
check "twin: the same list with exit 0: removed"        "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"
check "…and the list call did not eat the later one"    "$(if [[ ! -d "$P2" ]]; then echo 0; else echo 1; fi)"

# --- Case 22: which HEAD reflog entries count as a commit made here ----------
echo "Case 22: reflog messages"
# A bundled worktree whose reflog is rewritten, so only the reflog decides.
# entry <time> <message> [old sha digit]: one reflog line; the new sha is always 1.
entry() { printf '%040d %040d t <t@example.com> %s +0000\t%s\n' "${3:-0}" 1 "$1" "$2"; }
relog() { # relog — sets D, P, LOG and T (HEAD's commit time)
  unpushed_repo "$TMP/c22-$((pass + fail))" 1
  bundle feat/10-bundled
  LOG="$(git -C "$P" rev-parse --path-format=absolute --git-path logs/HEAD)"
  T="$(git -C "$P" log -1 --format=%ct)"
}
log_removed() { # log_removed <desc> — prune removes $P
  prune_in "$D"
  check "$1: removed" "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"
}
log_kept() { # log_kept <desc>
  keep_unpushed "$1" "feat/10-bundled: $NOCOMMIT"
}
for msg in "commit: x" "commit (initial): x" "commit (amend): x" "cherry-pick: x" 'revert: Revert "x"' "am: x"; do
  relog; { entry "$T" ""; entry "$T" "$msg"; } > "$LOG"
  log_removed "'$msg' is a commit made here"
done
for msg in "" "rebase (pick): x" "rebase (finish): returning to refs/heads/x" "commit (merge): x" \
  "merge x: Fast-forward" "reset: moving to x" "checkout: moving from x to y" "pull: Fast-forward" \
  "pull --rebase (pick): x" "cherry-pick: fast-forward"; do
  relog; { entry "$T" ""; entry "$T" "$msg"; } > "$LOG"
  log_kept "'$msg' is not a commit made here"
done
# After a commit made here, these moves still carry it.
for msg in "merge x: Fast-forward" "rebase (start): checkout x" "pull --rebase (pick): x" \
  "commit (merge): x" "checkout: moving from x to x"; do
  relog; { entry "$T" ""; entry "$T" "commit: mine"; entry "$T" "$msg"; } > "$LOG"
  log_removed "a commit made here, then '$msg'"
done
relog; { entry "$T" ""; entry "$T" "commit: mine"; entry "$T" "reset: moving to HEAD" 1; } > "$LOG"
log_removed "a commit made here, then a reset that moves nothing"

# --- Case 23: a worktree holding only commits made elsewhere -----------------
# Its dates are new, so only the reflog tells them from its own.
echo "Case 23: commits made elsewhere"
# moved <dir> — P, a new worktree on feat/10-bundled with no commit, then a
# sibling branch `sib` with two commits made after it. Sets D and P.
moved() {
  unpushed_repo "$1" 0
  git -C "$D" checkout -q -b sib; commit_in "$D" s1; commit_in "$D" s2; git -C "$D" checkout -q main
  # main moves on, or a pick in the same second reproduces the sibling's SHAs.
  commit_in "$D" after-sib
}
n=0
for how in "merge --ff-only" "reset --hard" "rebase"; do
  n=$((n + 1)); moved "$TMP/c23-$n"
  # shellcheck disable=SC2086  # $how is a command and its option
  git -C "$P" $how sib >/dev/null 2>&1
  bundle main..sib
  CHERRY="$(git -C "$D" cherry main feat/10-bundled)"
  check "$how onto a sibling: precondition, on its tip with every patch landed" "$(if [[ "$(git -C "$P" rev-parse HEAD)" == "$(git -C "$D" rev-parse sib)" && "$CHERRY" == "- "* && "$CHERRY" != *"+ "* ]]; then echo 0; else echo 1; fi)"
  keep_unpushed "$how onto a sibling that landed" "feat/10-bundled: $NOCOMMIT"
done

moved "$TMP/c23p"
git -C "$P" reset -q --hard sib; commit_in "$D" newer; git -C "$P" rebase -q main >/dev/null 2>&1
commit_in "$D" later; bundle main..feat/10-bundled
check "rebased sibling commits: precondition, real picks" "$(grep -q 'rebase (pick): s2' "$(git -C "$P" rev-parse --path-format=absolute --git-path logs/HEAD)"; echo $?)"
keep_unpushed "a sibling's commits rebased onto a newer main" "feat/10-bundled: $NOCOMMIT"

D="$TMP/c23o"; mk_repo "$D"; P="$(add_wt "$D" feat/28-pushed 0)"
commit_in "$D" newer; git -C "$P" merge -q --ff-only main; land "$D" feat/28-pushed
prune_in "$D"
check "once-pushed branch moved onto a newer main: kept" "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
check "once-pushed branch moved onto a newer main: says why" "$(grep -qF "feat/28-pushed: $NOCOMMIT" <<<"$RUN_OUT"; echo $?)"

# Own commits left behind: the branch again holds only the sibling's.
n=0
for how in "reset -q --hard sib" "checkout -q -B feat/29-next sib" "update-ref HEAD sib"; do
  n=$((n + 1)); moved "$TMP/c23l-$n"; commit_in "$P" mine
  # shellcheck disable=SC2086  # $how is a command and its options
  git -C "$P" $how; git -C "$P" reset -q --hard
  bundle main..sib
  prune_in "$D"
  check "own commit, then '$how': kept" "$(if [[ -d "$P" ]]; then echo 0; else echo 1; fi)"
  check "own commit, then '$how': says why" "$(grep -qF "$NOCOMMIT" <<<"$RUN_OUT"; echo $?)"
done

# Twins: the session made a commit of its own, and all of it landed.
moved "$TMP/c23t"
git -C "$P" merge -q --ff-only sib; commit_in "$P" mine
bundle main..feat/10-bundled
prune_in "$D"
check "moved onto a sibling, then a commit made here, all landed: removed" "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"

moved "$TMP/c23a"
commit_in "$P" mine; echo more >> "$P/mine.txt"; git -C "$P" commit -qam mine --amend
commit_in "$D" newer; git -C "$P" rebase -q main >/dev/null 2>&1
commit_in "$D" later; bundle main..feat/10-bundled
prune_in "$D"
check "committed, amended and rebased here, landed: removed" "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"

# An abort moves HEAD back, so what was made since the start is gone again.
# clash <branch> <file> — a branch off main whose <file> differs from ours.
clash() {
  git -C "$D" checkout -q -b "$1" main; echo theirs > "$D/$2"
  git -C "$D" add "$2"; git -C "$D" commit -qm "$1"; git -C "$D" checkout -q main
}
head_log() { git -C "$P" log -g --no-show-signature --format=%gs HEAD; }

moved "$TMP/c23am"
git -C "$D" checkout -q -b patches main; commit_in "$D" clean; git -C "$D" checkout -q main
clash add-s1 s1.txt
git -C "$D" format-patch -q -1 -o "$TMP/c23am.patches" patches
git -C "$D" format-patch -q -1 --start-number 2 -o "$TMP/c23am.patches" add-s1
git -C "$P" merge -q --ff-only sib
git -C "$P" am -q "$TMP/c23am.patches"/*.patch >/dev/null 2>&1 || true
git -C "$P" am --abort
check "aborted am: precondition, one patch applied and then taken back" "$(if grep -q '^am: clean' <<<"$(head_log)" && grep -qx 'am --abort' <<<"$(head_log)" && [[ "$(git -C "$P" rev-parse HEAD)" == "$(git -C "$D" rev-parse sib)" ]]; then echo 0; else echo 1; fi)"
bundle main..sib
keep_unpushed "an aborted am" "feat/10-bundled: $NOCOMMIT"

moved "$TMP/c23rb"
clash add-s1 s1.txt
git -C "$P" merge -q --ff-only sib
git -C "$P" rebase add-s1 >/dev/null 2>&1 || true
echo resolved > "$P/s1.txt"; git -C "$P" add s1.txt; git -C "$P" commit -qm mid
git -C "$P" rebase --abort
check "commit in an aborted rebase: precondition" "$(if grep -q '^commit: mid' <<<"$(head_log)" && grep -q '^rebase (abort)' <<<"$(head_log)" && [[ "$(git -C "$P" rev-parse HEAD)" == "$(git -C "$D" rev-parse sib)" ]]; then echo 0; else echo 1; fi)"
bundle main..sib
keep_unpushed "a commit during a stopped rebase, then abort" "feat/10-bundled: $NOCOMMIT"

moved "$TMP/c23rt"
commit_in "$P" mine
clash add-mine mine.txt
git -C "$P" rebase add-mine >/dev/null 2>&1 || true
git -C "$P" rebase --abort
check "own commit, aborted rebase: precondition" "$(grep -q '^rebase (abort)' <<<"$(head_log)"; echo $?)"
bundle main..feat/10-bundled
prune_in "$D"
check "own commit, rebase conflict, abort, later landed: removed" "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"

# log.showSignature puts the signature report into `git log` output.
D="$TMP/c23sig"; mk_repo "$D"
if ssh-keygen -q -t ed25519 -N '' -C t -f "$TMP/sigkey" </dev/null >/dev/null 2>&1; then
  printf 't@t.co %s\n' "$(cat "$TMP/sigkey.pub")" > "$TMP/signers"
  git -C "$D" config gpg.format ssh
  git -C "$D" config user.signingkey "$TMP/sigkey"
  git -C "$D" config gpg.ssh.allowedSignersFile "$TMP/signers"
  git -C "$D" config commit.gpgsign true
fi
P="$D.wt.signed"
git -C "$D" worktree add -q --no-track -b feat/30-signed "$P" main 2>/dev/null
if (commit_in "$P" signed) 2>/dev/null && git -C "$P" cat-file commit HEAD | grep '^gpgsig' >/dev/null; then
  git -C "$D" config log.showSignature true
  check "signed HEAD: precondition, git log output is not only the date" "$(if [[ "$(git -C "$P" log -1 --format=%ct 2>/dev/null)" =~ ^[0-9]+$ ]]; then echo 1; else echo 0; fi)"
  commit_in "$D" elsewhere
  git -C "$D" cherry-pick feat/30-signed >/dev/null 2>&1
  git -C "$D" push -q origin main 2>/dev/null
  prune_in "$D"
  check "log.showSignature and a signed HEAD that landed: removed" "$(if [[ ! -d "$P" ]]; then echo 0; else echo 1; fi)"
else
  echo "  skipped: cannot sign with an ssh key here"
fi

echo ""
echo "wt-prune: $pass passed, $fail failed"
[[ "$fail" -eq 0 ]]
