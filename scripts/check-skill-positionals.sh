#!/usr/bin/env bash
# scripts/check-skill-positionals.sh — no numbered dollar placeholders in skill bodies (#2813).
#
# Claude Code substitutes `$0`, `$1`, ... in a skill (or slash command) body with
# the words of the invocation's arguments, so a literal shell or awk `$N`, or a
# price written with a dollar sign, is silently rewritten whenever the skill is
# invoked with arguments. The match is textual: code fences and quotes do not
# protect it. Fix by moving the logic into a script under scripts/, by using
# named variables (`read -r name <<<"$*"`), or by writing "USD 5" in prose.
#
# Scope: .claude/skills/**/SKILL.md and .claude/commands/**/*.md. Other files in
# a skill directory and .claude/agents/*.md are not argument-substituted.
#
# Usage: scripts/check-skill-positionals.sh [--root <dir>] | --self-test
# Exit 0 = clean, 1 = violation, nothing to scan, or self-test failure.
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

scan() {
  local root="$1" bad=0 files f hits line
  files="$(
    [ ! -d "$root/.claude/skills" ] || find "$root/.claude/skills" -name SKILL.md
    [ ! -d "$root/.claude/commands" ] || find "$root/.claude/commands" -name '*.md'
  )"
  # Finding nothing to scan means the layout moved, not that the tree is clean.
  if [ -z "$files" ]; then
    echo "ERROR: no skill or command files found under $root/.claude"
    return 1
  fi
  while IFS= read -r f; do
    hits="$(grep -nE '\$[0-9]' "$f" || true)"
    [ -n "$hits" ] || continue
    while IFS= read -r line; do
      echo "VIOLATION: ${f#"$root"/}:${line%%:*}: numbered dollar placeholder is replaced by the skill's arguments (#2813)"
    done <<<"$hits"
    bad=1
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
  mk() { mkdir -p "$(dirname "$tmp/$1/$2")"; printf '%s\n' "$3" >"$tmp/$1/$2"; } # dir, path, content
  s=.claude/skills/x/SKILL.md
  mk bad-awk "$s" "awk '/^worktree /{p=\$2}'"
  mk bad-zero "$s" "awk '\$0==\"branch \"b'"
  mk bad-func "$s" 'glab issue update "$1"'
  mk bad-prose "$s" 'the run cost $18.16'
  mk bad-nested .claude/skills/group/x/SKILL.md 'echo $3'
  mk bad-command .claude/commands/c.md 'echo $1'
  mk bad-command "$s" 'clean'
  mk ok-named "$s" 'echo "$VAR" "$ARGUMENTS" "$(date)" "$@" "$*" "$?" "$$" USD 5'
  mk ok-support "$s" 'clean'
  mk ok-support .claude/skills/x/reference.md 'echo $1'
  mkdir -p "$tmp/empty/.claude/skills"
  for b in bad-awk bad-zero bad-func bad-prose bad-nested bad-command empty absent; do
    expect "$b fails" 1 "$tmp/$b"
  done
  for ok in ok-named ok-support; do expect "$ok clean" 0 "$tmp/$ok"; done
  # The finding names the file and line.
  scan "$tmp/bad-func" >"$tmp/out" 2>&1 || true
  grep -F "VIOLATION: $s:1:" "$tmp/out" >/dev/null || { echo "self-test FAIL: location not reported"; fail=1; }
  expect "tree is clean" 0 "$ROOT"
  if [ "$fail" -ne 0 ]; then exit 1; fi
  echo "check-skill-positionals: self-test PASSED"
  exit 0
fi

if scan "$ROOT"; then
  echo "check-skill-positionals: OK"
else
  exit 1
fi
