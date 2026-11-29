#!/usr/bin/env bash
# scripts/check-pipefail-grep-q.sh — keeps the #2729 flake from coming back.
#
# Under `set -o pipefail`, `echo "$OUT" | grep -q PAT` is a race: grep -q exits
# on its first match, and if echo/printf is still writing it dies of SIGPIPE,
# so the pipeline reports failure although the pattern matched (false failure),
# or `! echo | grep -q` reports success on a real match (false pass). It showed
# up as a 1-in-500 flake in the rbac-coverage self-test under CPU pressure.
#
# This gate fails any shell script that enables pipefail and feeds echo/printf
# into a pipeline whose last stage is `grep -q`. Use a here-string instead:
#   grep -q PAT <<<"$OUT"          # bash only; `<<<` is not POSIX sh
# or `[[ $OUT == *pat* ]]`. POSIX-sh scripts can use `case`.
#
# Scope: tracked *.sh files (plus scripts/wt) that contain a `set ... pipefail`
# line. Producers other than echo/printf (a command, `cat`) were surveyed in
# #2729 and are not matched: they stream real output, not a single buffered
# write, and rewriting them would need the output captured into a variable.
#
# Escape hatch: a line comment `# pipefail-grep-q-exempt: <reason>` anywhere in
# the file exempts the whole file (grep-able, never silent).
#
# Usage: scripts/check-pipefail-grep-q.sh [--root <dir>] | --self-test
# Exit 0 = clean, 1 = violation or self-test failure.
# Portable bash 3.2 + BusyBox grep (no -P, no associative arrays).

# pipefail-grep-q-exempt: the self-test fixtures below are deliberately bad snippets held in strings
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SELF_TEST=0
while [ $# -gt 0 ]; do
  case "$1" in
    --root) ROOT="$2"; shift 2 ;;
    --self-test) SELF_TEST=1; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

# echo/printf, later a pipe, later a `grep` carrying a quiet flag (-q, -qE, -Eq, --quiet).
PATTERN='(echo|printf)[^<]*\|.*grep[[:space:]]+(-[a-zA-Z]+[[:space:]]+)*(-[a-zA-Z]*q|--quiet)'

scan() {
  local root="$1" bad=0 f hits files
  if files="$(git -C "$root" ls-files '*.sh' 'scripts/wt' 2>/dev/null)" && [ -n "$files" ]; then :; else
    files="$(cd "$root" && find . -name '*.sh' -not -path './node_modules/*' -not -path './.git/*' | sed 's|^\./||')"
  fi
  while IFS= read -r f; do
    [ -n "$f" ] && [ -f "$root/$f" ] || continue
    grep -Eq '^[[:space:]]*set[[:space:]].*pipefail' "$root/$f" || continue
    grep -Eq '^[[:space:]]*#[[:space:]]*pipefail-grep-q-exempt:' "$root/$f" && continue
    # Drop comment-only lines, keep line numbers.
    hits="$(grep -nE "$PATTERN" "$root/$f" | grep -vE '^[0-9]+:[[:space:]]*#' || true)"
    if [ -n "$hits" ]; then
      while IFS= read -r line; do
        echo "VIOLATION: $f:${line%%:*}: echo/printf piped into grep -q under pipefail (#2729); use a here-string"
      done <<<"$hits"
      bad=1
    fi
  done <<<"$files"
  return "$bad"
}

if [ "$SELF_TEST" -eq 1 ]; then
  tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
  fail=0
  expect() { # name, expected rc, root
    local rc=0; scan "$3" >"$tmp/out" 2>&1 || rc=$?
    if [ "$rc" -ne "$2" ]; then echo "self-test FAIL: $1 (rc=$rc, want $2)"; cat "$tmp/out"; fail=1; fi
  }
  mk() { mkdir -p "$tmp/$1"; printf '%s\n' "$2" >"$tmp/$1/s.sh"; }
  mk bad1 $'set -euo pipefail\nif echo "$out" | grep -q foo; then :; fi'
  mk bad2 $'set -o pipefail\nprintf \'%s\\n\' "$out" | grep -Eq \'^x\' || exit 1'
  mk bad3 $'set -euo pipefail\n! echo "$out" | grep -E y | grep -qi foo'
  mk ok1  $'set -euo pipefail\ngrep -q foo <<<"$out"'
  mk ok2  $'set -eu\necho "$out" | grep -q foo'
  mk ok3  $'set -euo pipefail\n# echo "$out" | grep -q foo'
  mk ok4  $'# pipefail-grep-q-exempt: POSIX sh, reviewed\nset -euo pipefail\necho "$out" | grep -q foo'
  mk ok5  $'set -euo pipefail\necho "$out" | grep -c foo'
  expect "bad1 detected" 1 "$tmp/bad1"
  expect "bad2 detected" 1 "$tmp/bad2"
  expect "bad3 detected" 1 "$tmp/bad3"
  for ok in ok1 ok2 ok3 ok4 ok5; do expect "$ok clean" 0 "$tmp/$ok"; done
  if [ "$fail" -ne 0 ]; then exit 1; fi
  echo "check-pipefail-grep-q: self-test PASSED"
  exit 0
fi

if scan "$ROOT"; then
  echo "check-pipefail-grep-q: OK"
else
  exit 1
fi
