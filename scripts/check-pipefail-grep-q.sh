#!/usr/bin/env bash
# scripts/check-pipefail-grep-q.sh — keeps the #2729 flake from coming back,
# and its `| head` sibling (#2819, #2820). The name predates the second rule and
# stays: the CI job and its callers use it.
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
# `| head` (#2820) is the same race: `head` exits once it has its lines, the
# producer takes SIGPIPE (141) and the pipeline fails although the output is
# complete. A pipe into `head` that the scan sees (see Accepted limits below) is
# rejected, whatever its flags (bare, `-1`, `-n N`, `-c N`), including inside
# `$(...)`. A `|| true` after the pipeline or
# on the producer does NOT satisfy the gate: it also hides real failures, and
# telling a harmless guard from a harmful one needs a parser. Use a consumer
# that reads all of its input:
#   cmd | sed -n '1p'              # first line;  sed -n '1,20p' for the first 20
#   cmd | awk 'NR<=20'
#   grep -m1 PAT <<<"$OUT"         # bash only
# `head file` and `head -c 300 file` are not pipelines.
#
# `| grep -m N` / `--max-count` (#2821) stops early too and is rejected under the
# grep-q rule: `cmd | grep PAT | sed -n '1p'`, or `grep -m1 PAT <<<"$OUT"`.
#
# Scope: tracked *.sh files (plus scripts/wt) that contain a `set ... pipefail`
# line or a `#!... pipefail` shebang, including helm/visiban/files, repo-root
# and .claude/hooks scripts; and the CI YAML (.gitlab-ci.yml, .gitlab/**/*.yml),
# whose script lines are treated as pipefail-on: GitLab Runner may enable it
# for `sh` scripts when the shell supports it (busybox ash does). YAML
# script lines are POSIX sh there, so the fix is `grep >/dev/null` or `case`,
# never `<<<` (`sed -n '1p'` is fine there). A YAML item quoted as a whole (`- 'cmd | grep -q x'`) is
# unwrapped first; a quoted `key: '...'` scalar is not scanned.
# Quoted text is blanked, but a `$(...)` or backtick substitution that follows
# its opening double quote on the same logical line is code and is scanned
# (`x="$(cmd | head -1)"` is the common shape), as is the pipeline that follows a
# multi-line single-quoted program.
# Single-stage `grep -q PAT file` and `grep -q PAT <<<"$x"` are not pipelines.
#
# Accepted limits (#2821): this is a line-based scan, not a shell parser, so a
# clean run does not prove there is no such pipeline. It passes:
#   - a pipe after a `case` pattern's `)` inside a quoted `$(...)` (telling
#     that `)` from the one closing the substitution needs a parser)
#   - a pipeline inside a plain quoted string (`bash -c '...'`, a generated
#     script)
#   - a reader other than grep and head that exits early (`awk '... exit'`,
#     `sed q`, `read`): its program is quoted text. Write awk so it reads all
#     input (`cmd | awk '$1==k && !f{print; f=1}'`)
#   - a reader reached through a wrapper not listed above (`xargs`, `timeout`,
#     `$HEAD`)
#   - a heredoc body with an unbalanced quote, which can leave the carried
#     reading inverted until the next such quote (the line's own reading still
#     applies)
#
# Escape hatches (grep-able, never silent), one per rule so that exempting one
# never silences the other: `# pipefail-grep-q-exempt: <reason>` (grep -q) and
# `# pipefail-head-exempt: <reason>` (head). On its own line the comment exempts
# the whole file from that rule; at the end of a logical line, just that line.
#
# Usage: scripts/check-pipefail-grep-q.sh [--root <dir>] | --self-test
# Exit 0 = clean, 1 = violation or self-test failure.
# Portable bash 3.2 + BusyBox grep (no -P, no associative arrays).

# pipefail-grep-q-exempt: the self-test fixtures below are deliberately bad snippets held in strings
# pipefail-head-exempt: the self-test fixtures below are deliberately bad snippets held in strings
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

# What may stand between the pipe and the reader: `&`, `{`/`(`, `VAR=x`,
# `command`/`builtin`/`env` (with env's own flags and assignments), then `\` or
# an absolute path on the reader itself (#2821).
ASSIGN='[A-Za-z_][A-Za-z0-9_]*=[^[:space:]|;&]*[[:space:]]+'
PREFIX='&?[[:space:]]*([({][[:space:]]*)?('"$ASSIGN"')*((command|builtin|env)[[:space:]]+(-[uC][[:space:]]+[^[:space:]|;&-][^[:space:]|;&]*[[:space:]]+|-[A-Za-z0-9-]*[[:space:]]+|'"$ASSIGN"')*)?(\\|/([A-Za-z0-9_.+-]+/)*)?'

# A real pipe (not `||` or `>|`), then grep/egrep/fgrep with a quiet flag, or one
# that stops after N matches (`-m N`, `--max-count`), anywhere among its options
# (matched after quoted text is blanked, so `grep -E 'a|b' -q` is one grep, not
# two pipeline stages).
PATTERN='(^|[^|>])\|'"$PREFIX"'[ef]?grep[[:space:]]+([^|;&<>]*[[:space:]])?(-[a-zA-Z0-9]*q[a-zA-Z0-9]*([[:space:]]|$)|--quiet([[:space:]]|$)|-[a-zA-Z]*m[[:space:]]*[0-9]|--max-count)'

# The same pipe, then `head` as a whole word (not `header`, `head.sh`,
# `head_x`, `head-x`).
HEAD_PATTERN='(^|[^|>])\|'"$PREFIX"'head([^A-Za-z0-9_./=-]|$)'

# Prints "<line>:<rule>:<text>" (rule: grep-q or head) for each violating logical line (lines continued by a
# trailing `\` or `|` joined; the reported line is where the logical line
# starts). $2 = yaml unwraps a fully quoted YAML sequence item first.
# $3 / $4 = 1 turns the grep-q / head rule off (file-level exemption).
find_hits() {
  # ENVIRON, not -v: awk -v would process the backslash escapes in the regex.
  PAT="$PATTERN" HPAT="$HEAD_PATTERN" MODE="${2:-sh}" SKIPQ="${3:-0}" SKIPH="${4:-0}" awk '
    BEGIN { sq = sprintf("%c", 39) }
    # Blank the contents of quoted strings, keeping the quotes themselves.
    # A substitution inside double quotes is code again, so keep a stack:
    # c = code, s = single quoted, a = ANSI-C `$\x27...\x27` (a backslash
    # escapes there), d = double quoted, b = backtick code.
    # carry = 1 starts in the state the previous logical line left open (kst);
    # either way the state this text ends in is left in st/depth/top. An
    # unquoted `#` starting a word ends the scan, at position CUTPOS.
    function unquote(s, carry,   o, i, c, n, m) {
      CUT = 0; o = ""; top = 0; st[0] = "c"; depth[0] = 0; n = length(s)
      if (carry) for (i = 1; i <= ktop; i++) { st[i] = kst[i]; depth[i] = kdepth[i]; top = i }
      for (i = 1; i <= n; i++) {
        c = substr(s, i, 1); m = st[top]
        if (m == "s") { if (c == sq) { top--; o = o c }; continue }
        if (m == "a") { if (c == "\\") i++; else if (c == sq) { top--; o = o c }; continue }
        if (m == "d") {
          if (c == "\\") i++
          else if (c == "\"") { top--; o = o c }
          else if (c == "$" && substr(s, i + 1, 1) == "(") {
            st[++top] = "c"; depth[top] = 0; o = o "$("; i++ }
          else if (c == "`") { st[++top] = "b"; depth[top] = 0; o = o c }
          continue
        }
        if (c == "\\") { o = o substr(s, i, 2); i++; continue }
        if (c == "#" && (i == 1 || substr(s, i - 1, 1) ~ /[[:space:]]/)) { CUT = 1; CUTPOS = i; break }
        if (c == "$" && substr(s, i + 1, 1) == sq) { st[++top] = "a"; o = o "$" sq; i++; continue }
        if (c == sq) st[++top] = "s"
        else if (c == "\"") st[++top] = "d"
        else if (c == "(") depth[top]++
        else if (c == ")") { if (depth[top] > 0) depth[top]--; else if (top > 0 && m == "c") top-- }
        else if (c == "`" && m == "b") top--
        o = o c
      }
      return o
    }
    # 1 when the text ends in a comment under both readings, so a trailing
    # `|` or `\` in it continues nothing.
    function in_comment(s) {
      unquote(s, 0); if (!CUT) return 0
      unquote(s, 1); return CUT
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
      if (buf != "" && l ~ /^[[:space:]]*#/) next  # comment inside a continued pipeline
      # `cmd | # comment` still continues: drop the comment first.
      if (l ~ /\|&?[[:space:]]+#/) {
        unquote(buf l, 0)
        if (CUT && substr(buf l, 1, CUTPOS - 1) ~ /[^|]\|&?[[:space:]]*$/) l = substr(l, 1, CUTPOS - 1 - length(buf))
      }
      if (l ~ /\\$/ && !in_comment(buf l)) { sub(/\\$/, "", l); buf = buf l " "; if (!start) start = NR; next }
      # A trailing pipe continues the pipeline; a YAML block-scalar indicator
      # (`- |`, `script: |`) and a comment do not.
      if (l ~ /[^|]\|&?[[:space:]]*$/ && !in_comment(buf l) &&
          l !~ /^[[:space:]]*(-[[:space:]]+)?([^[:space:]]+:[[:space:]]+)?\|[[:space:]]*$/) {
        buf = buf l " "; if (!start) start = NR; next }
      line = buf l; s = start ? start : NR; buf = ""; start = 0
      if (line ~ /^[[:space:]]*#/ && !ktop) next  # not inside an open string
      # Two readings, either one flags: the line on its own, and the line as
      # the rest of a multi-line quoted string or substitution (an awk, jq or
      # yq program, a long message) opened above. A misread quote can still
      # hide a hit (Accepted limits, above).
      code = unquote(line, 0)
      carried = unquote(line, 1); was_open = (ktop > 0)
      ktop = top; for (i = 1; i <= top; i++) { kst[i] = st[i]; kdepth[i] = depth[i] }
      if (was_open) code = code "\n" carried
      if (ENVIRON["SKIPQ"] != "1" && line !~ /#[[:space:]]*pipefail-grep-q-exempt:/ &&
          code ~ ENVIRON["PAT"]) print s ":grep-q:" line
      if (ENVIRON["SKIPH"] != "1" && line !~ /#[[:space:]]*pipefail-head-exempt:/ &&
          code ~ ENVIRON["HPAT"]) print s ":head:" line }' "$1"
}

# 0 when the file turns pipefail on: a `set ... pipefail` line, or a shebang
# that passes it (`#!/bin/bash -o pipefail`, `#!/usr/bin/env -S bash -eo pipefail`).
has_pipefail() {
  awk 'NR == 1 && /^#!.*pipefail/ { f = 1 }
       /^[[:space:]]*set[[:space:]].*pipefail/ { f = 1 }
       END { exit !f }' "$1"
}

scan() {
  local root="$1" bad=0 f hits files yamls mode skipq skiph line rest
  if files="$(git -C "$root" ls-files '*.sh' 'scripts/wt' 2>/dev/null)" && [ -n "$files" ]; then
    yamls="$(git -C "$root" ls-files '.gitlab-ci.yml' '.gitlab/*.yml' '.gitlab/*.yaml')"
  else
    files="$(cd "$root" && find . -name '*.sh' -not -path './node_modules/*' -not -path './.git/*' | sed 's|^\./||')"
    yamls="$(cd "$root" && find . \( -path './.gitlab-ci.yml' -o -path './.gitlab/*.yml' -o -path './.gitlab/*.yaml' \) | sed 's|^\./||')"
  fi
  while IFS=' ' read -r mode f; do
    [ -n "$f" ] && [ -f "$root/$f" ] || continue
    if [ "$mode" = sh ]; then has_pipefail "$root/$f" || continue; fi
    skipq=0; skiph=0
    if grep -Eq '^[[:space:]]*#[[:space:]]*pipefail-grep-q-exempt:' "$root/$f"; then skipq=1; fi
    if grep -Eq '^[[:space:]]*#[[:space:]]*pipefail-head-exempt:' "$root/$f"; then skiph=1; fi
    hits="$(find_hits "$root/$f" "$mode" "$skipq" "$skiph")"
    if [ -n "$hits" ]; then
      while IFS= read -r line; do
        rest="${line#*:}"
        case "${rest%%:*}" in
          head) echo "VIOLATION: $f:${line%%:*}: pipeline into head under pipefail (#2820); use sed -n '1p' or sed -n '1,Np', which read all input" ;;
          *) echo "VIOLATION: $f:${line%%:*}: pipeline into grep -q under pipefail (#2729); use a here-string (bash) or drop -q (grep >/dev/null PAT)" ;;
        esac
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
  # `| head` (#2820).
  pre=$'set -euo pipefail\n'
  mk hbad1 "$pre"'cmd | head -1'
  mk hbad2 "$pre"'cmd | head -n 5 | sort'
  mk hbad3 "$pre"'gzip -dc f | head -c 100 >out'
  mk hbad4 "$pre"'cmd | head'
  mk hbad5 "$pre"'x=$(cmd | head -1)'
  mk hbad6 "$pre"'x="$(sed -n s/a//p "$f" | head -n 1)"'
  mk hbad7 "$pre"'echo "found: $(grep -E "$p" "$f" | head -1 | sed s/a//)"'
  mk hbad8 "$pre"'x="`cmd | head -1`"'
  mk hbad9 "$pre"'cmd | head; echo done'
  mk hbad10 "$pre"'bash -c "$(cmd | head)"'
  mk hbad11 "$pre"'x="$(find . | head -1 || true)"'
  mk hbad12 "$pre"'{ gzip -dc f || true; } | head -n 50'
  mk hbad13 "$pre"$'cmd \\\n  | head -1'
  mk hbad14 "$pre"$'cmd |\n  head -1'
  mk hbad15 "$pre"'cmd |& head -1'
  mk hbad16 "$pre"'cmd|head -1'
  mk hbad17 "$pre"'cmd | LC_ALL=C head -1'
  mk hbad18 "$pre"'x="$(echo "$(date)" | head -1)"'
  mk hbad19 "$pre"'cmd | head -1 # pipefail-grep-q-exempt: wrong rule'
  mk hbad20 $'# pipefail-grep-q-exempt: wrong rule\nset -euo pipefail\ncmd | head -1'
  mk hbad21 "$pre"$'yq \'select(.a)\n  | .b\' <<<"$r" \\\n  | grep -v x | head -1 || true'
  mk hbad22 "$pre"$'awk \'\n  { print }\n\' "$f" | head -1'
  mk hok8 "$pre"$'echo ok # don\'t pipe | head\necho "a | head"'
  mk hbad23 "$pre"$'x=1 # columns: a |\ncmd | head -1'
  mk hbad24 "$pre"$'x=1 # note \\\ncmd | head -1'
  mk hbad25 "$pre"$'# note \\\ncmd | head -1'
  mk hbad26 "$pre"'x="$( (cd d && ls) | head -1)"'
  mk hbad27 "$pre"'cmd | (head -1)'
  mk hbad28 "$pre"'cmd | command head -1'
  mk hok1 "$pre"$'head -1 "$f"\nx="$(head -c 300 "$f")"\ncmd || head -1 "$f"'
  mk hok2 "$pre"$'cmd | header\ncmd | head.sh\ncmd | head_x\ncmd | head-x\ncmd | ./head'
  mk hok3 "$pre"$'cmd | sed -n \'1p\'\ncmd | awk \'NR<=20\''
  mk hok4 "$pre"$'# cmd | head -1\necho "never | head -1"\ngrep \'a|head\' "$f"\necho "$(date) | head"'
  mk hok5 $'set -eu\ncmd | head -1'
  mk hok6 "$pre"'cmd | head -1 # pipefail-head-exempt: tiny fixed input, reviewed'
  mk hok7 $'# pipefail-head-exempt: reviewed\nset -euo pipefail\ncmd | head -1'
  mk hok9 "$pre"'echo ok # was: cmd | head -1'
  mk bad17 "$pre"'x="$(cmd | grep -q foo)"'
  mk bad18 $'# pipefail-head-exempt: wrong rule\nset -euo pipefail\necho "$o" | grep -q foo'
  mky yhbad1 .gitlab-ci.yml $'job:\n  script:\n    - kind version && kubectl version 2>/dev/null | head -1 && helm version'
  mky yhbad2 .gitlab-ci.yml $'job:\n  script:\n    - |\n      BIN="$(find /tmp -type f | head -1)"'
  mky yhok1 .gitlab-ci.yml $'job:\n  script:\n    - kubectl version | sed -n \'1p\'\n    - head -5 file'
  for b in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25 26 27 28; do expect "hbad$b detected" 1 "$tmp/hbad$b"; done
  for ok in 1 2 3 4 5 6 7 8 9; do expect "hok$ok clean" 0 "$tmp/hok$ok"; done
  for b in bad17 bad18 yhbad1 yhbad2; do expect "$b detected" 1 "$tmp/$b"; done
  expect "yhok1 clean" 0 "$tmp/yhok1"
  # Former blind spots and the other early-exit reader (#2821).
  mk xbad1 "$pre"$'x="first\nlast" | head -1'
  mk xbad2 "$pre"$'x="$(\n  cmd\n)" | head -1'
  mk xbad3 "$pre"$'x="a\n# b" | head -1'
  mk xbad4 "$pre"$'x=$\'don\\\'t\' ; cmd | head -1'
  mk xbad5 "$pre"$'cmd | # why\n  head -1'
  mk xbad6 "$pre"$'cmd |\n  # why\n  head -1'
  mk xbad7 "$pre"'cmd | env X=1 head'
  mk xbad8 "$pre"'cmd | env -u X Y=1 head -1'
  mk xbad9 "$pre"'cmd | /usr/bin/head -1'
  mk xbad10 "$pre"'cmd | \head -1'
  mk xbad11 "$pre"'cmd | \grep -q x'
  mk xbad12 "$pre"'cmd | LC_ALL=C /bin/grep -q x'
  mk xbad13 "$pre"'x="$(printf %s "$b" | grep -m1 ^k | sed s/a//)"'
  mk xbad14 "$pre"'cmd | grep --max-count=1 x'
  mk xok1 "$pre"$'x=$\'don\\\'t | head\'\ncmd || # why\n  head -1 f\ngrep -m1 x f\ncmd | grep x | sed -n 1p'
  for b in 1 2 3 4 5 6 7 8 9 10 11 12 13 14; do expect "xbad$b detected" 1 "$tmp/xbad$b"; done
  expect "xok1 clean" 0 "$tmp/xok1"
  # The message names the rule that fired.
  scan "$tmp/hbad1" >"$tmp/out" 2>&1 || true
  grep >/dev/null 'pipeline into head' "$tmp/out" || { echo "self-test FAIL: head message"; fail=1; }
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
