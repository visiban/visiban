#!/usr/bin/env bash
# scripts/check-pipefail-grep-q.sh — keeps the #2729 flake from coming back.
#
# Under `set -o pipefail`, `echo "$OUT" | grep -q PAT` is a race: grep -q exits
# on its first match, and if echo/printf is still writing it dies of SIGPIPE,
# so the pipeline reports failure although the pattern matched (false failure),
# or `! echo | grep -q` reports success on a real match (false pass). It showed
# up as a 1-in-500 flake in the rbac-coverage self-test under CPU pressure.
#
# This gate fails any shell script that enables pipefail and pipes ANY producer
# (echo, printf, a command, `{ ...; }`, a `\`-continued pipeline, `|&`) into a
# `grep` carrying a quiet flag (-q, -qE, -Eq, `-m1 -q`, --quiet). A streaming
# producer is, if anything, MORE exposed than echo: it is more likely to still
# be writing when grep exits. Fix, in order of preference:
#   grep PAT <<<"$OUT"              # bash only; `<<<` is not POSIX sh
#   cmd | grep >/dev/null PAT       # no -q: grep reads all input, no SIGPIPE
#   [[ $OUT == *pat* ]]             # or `case` in POSIX sh
# Keep the same exit status as before; do not capture into `var=$(cmd)` where
# the old pipeline tolerated a failing producer (set -e would now abort).
#
# Scope: tracked *.sh files (plus scripts/wt) that contain a `set ... pipefail`
# line, including helm/visiban/files, repo-root and .claude/hooks scripts.
# Single-stage `grep -q PAT file` and `grep -q PAT <<<"$x"` are not pipelines.
#
# Escape hatches (grep-able, never silent): `# pipefail-grep-q-exempt: <reason>`
# on its own line exempts the whole file; the same comment at the end of a
# logical line exempts just that line.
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

# A real pipe (not `||`), then optionally `&`, `{`, `builtin`, then `grep` with a
# quiet flag anywhere among its leading options.
PATTERN='[^|]\|&?[[:space:]]*(\{[[:space:]]*)?(builtin[[:space:]]+)?grep[[:space:]]+([^|;&<>]*[[:space:]])?(-[a-zA-Z0-9]*q[a-zA-Z0-9]*|--quiet)([[:space:]]|$)'

# Prints "<line>:<text>" for each violating logical line (backslash continuations
# joined; the reported line is where the logical line starts).
find_hits() {
  # ENVIRON, not -v: awk -v would process the backslash escapes in the regex.
  PAT="$PATTERN" awk '
    { l = $0
      if (l ~ /\\$/) { sub(/\\$/, "", l); buf = buf l " "; if (!start) start = NR; next }
      line = buf l; s = start ? start : NR; buf = ""; start = 0
      if (line ~ /^[[:space:]]*#/) next
      if (line ~ /#[[:space:]]*pipefail-grep-q-exempt:/) next
      if (line ~ ENVIRON["PAT"]) print s ":" line }' "$1"
}

scan() {
  local root="$1" bad=0 f hits files
  if files="$(git -C "$root" ls-files '*.sh' 'scripts/wt' 2>/dev/null)" && [ -n "$files" ]; then :; else
    files="$(cd "$root" && find . -name '*.sh' -not -path './node_modules/*' -not -path './.git/*' | sed 's|^\./||')"
  fi
  while IFS= read -r f; do
    [ -n "$f" ] && [ -f "$root/$f" ] || continue
    grep -Eq '^[[:space:]]*set[[:space:]].*pipefail' "$root/$f" || continue
    grep -Eq '^[[:space:]]*#[[:space:]]*pipefail-grep-q-exempt:' "$root/$f" && continue
    hits="$(find_hits "$root/$f")"
    if [ -n "$hits" ]; then
      while IFS= read -r line; do
        echo "VIOLATION: $f:${line%%:*}: pipeline into grep -q under pipefail (#2729); use a here-string or drop -q (grep >/dev/null PAT)"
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
  mk bad4 $'set -euo pipefail\nif kubectl get x -o yaml | grep -qF "$pw"; then :; fi'
  mk bad5 $'set -euo pipefail\necho "a < b" | grep -q foo'
  mk bad6 $'set -euo pipefail\nif echo "$o" \\\n  | grep -q foo; then :; fi'
  mk bad7 $'set -euo pipefail\necho "$o" | grep -e foo -q'
  mk bad8 $'set -euo pipefail\necho "$o" | grep -m1 -q foo'
  mk bad9 $'set -euo pipefail\n{ echo "$o"; } | grep -q foo'
  mk bad10 $'set -euo pipefail\necho "$o" |& grep -q foo'
  mk bad11 $'set -euo pipefail\nuntil curl -s x | grep -q ok; do sleep 1; done'
  mk ok6  $'set -euo pipefail\ncurl -s x | grep >/dev/null ok'
  mk ok7  $'set -euo pipefail\ngrep -q foo file || grep -q bar file'
  mk ok8  $'set -euo pipefail\necho "$o" | grep -q foo # pipefail-grep-q-exempt: tiny fixed input, reviewed'
  mk ok9  $'set -euo pipefail\ngrep -q foo <<<"a < b"'
  expect "bad1 detected" 1 "$tmp/bad1"
  for b in bad4 bad5 bad6 bad7 bad8 bad9 bad10 bad11; do expect "$b detected" 1 "$tmp/$b"; done
  for ok in ok6 ok7 ok8 ok9; do expect "$ok clean" 0 "$tmp/$ok"; done
  expect "bad2 detected" 1 "$tmp/bad2"
  expect "bad3 detected" 1 "$tmp/bad3"
  for ok in ok1 ok2 ok3 ok4 ok5; do expect "$ok clean" 0 "$tmp/$ok"; done
  # The real tree must be clean: the gate is only worth anything if it is also green.
  expect "tree is clean" 0 "$ROOT"
  if [ "$fail" -ne 0 ]; then exit 1; fi
  echo "check-pipefail-grep-q: self-test PASSED"
  exit 0
fi

if scan "$ROOT"; then
  echo "check-pipefail-grep-q: OK"
else
  exit 1
fi
