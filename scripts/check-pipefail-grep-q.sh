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
# (echo, printf, a command, `{ ...; }`, a pipeline continued by `\` or by a
# trailing `|`, `|&`) into a `grep`/`egrep`/`fgrep` carrying a quiet flag (-q,
# -qE, -Eq, `-m1 -q`, --quiet), wherever the flag sits. Quoted text is blanked
# before matching, so a `|` inside a quoted grep pattern neither hides a hit
# nor makes one. A streaming
# producer is, if anything, MORE exposed than echo: it is more likely to still
# be writing when grep exits. Fix, in order of preference:
#   grep PAT <<<"$OUT"              # bash only; `<<<` is not POSIX sh
#   cmd | grep >/dev/null PAT       # no -q: grep reads all input, no SIGPIPE
#   [[ $OUT == *pat* ]]             # or `case` in POSIX sh
# Keep the same exit status as before; do not capture into `var=$(cmd)` where
# the old pipeline tolerated a failing producer (set -e would now abort).
#
# Scope: tracked *.sh files (plus scripts/wt) that contain a `set ... pipefail`
# line or a `#!... pipefail` shebang, including helm/visiban/files, repo-root
# and .claude/hooks scripts; and the CI YAML (.gitlab-ci.yml, .gitlab/**/*.yml),
# whose script lines always run under pipefail: GitLab Runner's generated
# script turns it on whenever the shell supports it, and busybox ash does. YAML
# script lines are POSIX sh there, so the fix is `grep >/dev/null` or `case`,
# never `<<<`. A YAML item quoted as a whole (`- 'cmd | grep -q x'`) is
# unwrapped first; a quoted `key: '...'` scalar is not scanned.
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

# A real pipe (not `||`), then optionally `&`, `{`, `builtin`, then grep/egrep/
# fgrep with a quiet flag anywhere among its options (matched after quoted text
# is blanked, so `grep -E 'a|b' -q` is one grep, not two pipeline stages).
PATTERN='[^|]\|&?[[:space:]]*(\{[[:space:]]*)?(builtin[[:space:]]+)?[ef]?grep[[:space:]]+([^|;&<>]*[[:space:]])?(-[a-zA-Z0-9]*q[a-zA-Z0-9]*|--quiet)([[:space:]]|$)'

# Prints "<line>:<text>" for each violating logical line (lines continued by a
# trailing `\` or `|` joined; the reported line is where the logical line
# starts). $2 = yaml unwraps a fully quoted YAML sequence item first.
find_hits() {
  # ENVIRON, not -v: awk -v would process the backslash escapes in the regex.
  PAT="$PATTERN" MODE="${2:-sh}" awk '
    BEGIN { sq = sprintf("%c", 39) }
    # Blank the contents of quoted strings, keeping the quotes themselves.
    function unquote(s,   o, i, c, q, n) {
      o = ""; q = 0; n = length(s)
      for (i = 1; i <= n; i++) {
        c = substr(s, i, 1)
        if (q == 0) {
          if (c == "\\") { o = o substr(s, i, 2); i++; continue }
          if (c == sq) q = 1; else if (c == "\"") q = 2
          o = o c
        } else if (q == 1) { if (c == sq) { q = 0; o = o c } }
        else if (c == "\\") i++
        else if (c == "\"") { q = 0; o = o c }
      }
      return o
    }
    # `- '\''cmd'\''` / `- "cmd"`: YAML quoting around a whole script item.
    function unyaml(s,   pre, rest) {
      if (!match(s, /^[[:space:]]*-[[:space:]]+/)) return s
      pre = substr(s, 1, RLENGTH); rest = substr(s, RLENGTH + 1)
      if (rest ~ ("^" sq ".*" sq "[[:space:]]*$")) {
        sub(/[[:space:]]*$/, "", rest); rest = substr(rest, 2, length(rest) - 2)
        gsub(sq sq, sq, rest); return pre rest
      }
      if (rest ~ /^".*"[[:space:]]*$/) {
        sub(/[[:space:]]*$/, "", rest); rest = substr(rest, 2, length(rest) - 2)
        gsub(/\\"/, "\"", rest); return pre rest
      }
      return s
    }
    { l = $0
      if (ENVIRON["MODE"] == "yaml") l = unyaml(l)
      if (l ~ /\\$/) { sub(/\\$/, "", l); buf = buf l " "; if (!start) start = NR; next }
      # A trailing pipe continues the pipeline; a YAML block-scalar indicator
      # (`- |`, `script: |`) and a comment do not.
      if (l ~ /[^|]\|[[:space:]]*$/ && l !~ /^[[:space:]]*#/ &&
          l !~ /^[[:space:]]*(-[[:space:]]+)?([^[:space:]]+:[[:space:]]+)?\|[[:space:]]*$/) {
        buf = buf l " "; if (!start) start = NR; next }
      line = buf l; s = start ? start : NR; buf = ""; start = 0
      if (line ~ /^[[:space:]]*#/) next
      if (line ~ /#[[:space:]]*pipefail-grep-q-exempt:/) next
      if (unquote(line) ~ ENVIRON["PAT"]) print s ":" line }' "$1"
}

# 0 when the file turns pipefail on: a `set ... pipefail` line, or a shebang
# that passes it (`#!/bin/bash -o pipefail`, `#!/usr/bin/env -S bash -eo pipefail`).
has_pipefail() {
  awk 'NR == 1 && /^#!.*pipefail/ { f = 1 }
       /^[[:space:]]*set[[:space:]].*pipefail/ { f = 1 }
       END { exit !f }' "$1"
}

scan() {
  local root="$1" bad=0 f hits files yamls mode
  if files="$(git -C "$root" ls-files '*.sh' 'scripts/wt' 2>/dev/null)" && [ -n "$files" ]; then
    yamls="$(git -C "$root" ls-files '.gitlab-ci.yml' '.gitlab/*.yml' '.gitlab/*.yaml')"
  else
    files="$(cd "$root" && find . -name '*.sh' -not -path './node_modules/*' -not -path './.git/*' | sed 's|^\./||')"
    yamls="$(cd "$root" && find . \( -path './.gitlab-ci.yml' -o -path './.gitlab/*.yml' -o -path './.gitlab/*.yaml' \) | sed 's|^\./||')"
  fi
  while IFS=' ' read -r mode f; do
    [ -n "$f" ] && [ -f "$root/$f" ] || continue
    if [ "$mode" = sh ]; then has_pipefail "$root/$f" || continue; fi
    grep -Eq '^[[:space:]]*#[[:space:]]*pipefail-grep-q-exempt:' "$root/$f" && continue
    hits="$(find_hits "$root/$f" "$mode")"
    if [ -n "$hits" ]; then
      while IFS= read -r line; do
        echo "VIOLATION: $f:${line%%:*}: pipeline into grep -q under pipefail (#2729); use a here-string (bash) or drop -q (grep >/dev/null PAT)"
      done <<<"$hits"
      bad=1
    fi
  done <<<"$(sed 's/^/sh /' <<<"$files"; [ -z "$yamls" ] || sed 's/^/yaml /' <<<"$yamls")"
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
  mky() { mkdir -p "$(dirname "$tmp/$1/$2")"; printf '%s\n' "$3" >"$tmp/$1/$2"; } # dir, path, content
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
  mk bad12 $'set -euo pipefail\nif echo "$o" |\n  grep -q foo; then :; fi'
  mk bad13 $'set -euo pipefail\necho "$o" | egrep -q \'^x\''
  mk bad14 $'set -euo pipefail\necho "$o" | fgrep -q x'
  mk bad15 $'set -euo pipefail\necho "$o" | grep -E \'a|b\' -q'
  mk bad16 $'#!/bin/bash -o pipefail\necho "$o" | grep -q foo'
  mk ok10 $'set -euo pipefail\ngrep -Eq \'a|b\' "$f"\ngrep -c \'x| grep -q y\' "$f"\necho "it\'s | grep -q x"'
  mk ok11 $'#!/bin/bash\necho "$o" | grep -q foo'
  mky ybad1 .gitlab-ci.yml $'job:\n  script:\n    - |\n      if echo "$L" | tr , "\\n" | grep -qx foo; then exit 0; fi'
  mky ybad2 .gitlab/ci/x.yml $'job:\n  script:\n    - echo "$L" | grep -q foo'
  mky ybad3 .gitlab-ci.yml $'job:\n  script:\n    - \'echo "$L" | grep -q foo\''
  mky yok1 .gitlab-ci.yml $'job:\n  rules:\n    - if: \'$X =~ /a|b/\'\n  script:\n    - |\n      grep -q foo file\n    - echo "$L" | grep >/dev/null -x foo\n    # echo "$L" | grep -q foo\n    - grep -A2 x f | grep >/dev/null y'
  expect "bad1 detected" 1 "$tmp/bad1"
  for b in bad4 bad5 bad6 bad7 bad8 bad9 bad10 bad11; do expect "$b detected" 1 "$tmp/$b"; done
  for ok in ok6 ok7 ok8 ok9; do expect "$ok clean" 0 "$tmp/$ok"; done
  for b in bad12 bad13 bad14 bad15 bad16 ybad1 ybad2 ybad3; do expect "$b detected" 1 "$tmp/$b"; done
  for ok in ok10 ok11 yok1; do expect "$ok clean" 0 "$tmp/$ok"; done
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
