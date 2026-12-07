#!/usr/bin/env bash
# scripts/check-changelog-markup.sh — no bare HTML tags in release-note text (#2991).
#
# Changelog text ships verbatim as the GitLab Release body and is rendered in
# CHANGELOG.md's GitLab file view. GitLab reads a bare placeholder such as
# <title> as raw HTML: a <title> element swallows the rest of the document as
# text, so everything after it on the v1.3.0-alpha.2 Release page showed as
# literal <li> markup. GitHub and the docs site escape it, which is why it
# shipped unnoticed. Fix by wrapping the placeholder in backticks.
#
# Flags an HTML open or close tag (<name>, <name attr>, </name>, <name/>)
# outside a code span or fenced block. Autolinks (<https://...>,
# <mailto:...>, <a@b.c>) are allowed, and so are a lone < or a < before a
# digit ("<5 s"), which GitLab leaves as text. An HTML comment opener (<!--)
# is flagged too: GitLab hides everything up to its -->, or to the end.
#
# Scope: changelog.d/*.md (not README.md, which never ships) and CHANGELOG.md.
#
# Known limits, both rare in changelog text: a tag split across two lines
# (`<span` then `class="x">`) is not seen, since the scan is line by line; and
# a double-backtick code span (``x <t> y``) or an indented code block is not
# treated as code, so a tag inside one is flagged (use single backticks).
#
# Usage: scripts/check-changelog-markup.sh [--root <dir>] [file ...] | --self-test
# Exit 0 = clean, 1 = violation, nothing to scan, or self-test failure, 2 = usage.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SELF_TEST=0
FILES=()
while [ $# -gt 0 ]; do
  case "$1" in
    --root) [ $# -ge 2 ] || { echo "--root needs a directory" >&2; exit 2; }; ROOT="$2"; shift 2 ;;
    --self-test) SELF_TEST=1; shift ;;
    -*) echo "unknown argument: $1" >&2; exit 2 ;;
    *) FILES+=("$1"); shift ;;
  esac
done

# find_tags <file>... — prints "<file>:<line>: <tag>" for each bare tag (first per line).
find_tags() {
  awk '
    FNR == 1 { fence = 0 }
    /^[[:space:]]*(```|~~~)/ { fence = !fence; next }
    fence { next }
    {
      s = $0
      gsub(/`[^`]*`/, "", s)                                   # code spans
      gsub(/<[A-Za-z][A-Za-z0-9.+-]*:[^ <>]*>/, "", s)         # URI autolinks
      gsub(/<[^ <>@]+@[^ <>]+>/, "", s)                        # email autolinks
      if (match(s, /<\/?[A-Za-z][A-Za-z0-9-]*([ \t][^<>]*)?\/?>/) || match(s, /<!--/))
        print FILENAME ":" FNR ": " substr(s, RSTART, RLENGTH)
    }
  ' "$@"
}

scan() { # <root> [file ...]
  local root="$1" hits f; shift
  local files=("$@")
  if [ ${#files[@]} -eq 0 ]; then
    for f in "$root"/changelog.d/*.md; do
      [ -e "$f" ] && [ "$(basename "$f")" != README.md ] && files+=("$f")
    done
    [ -f "$root/CHANGELOG.md" ] && files+=("$root/CHANGELOG.md")
  fi
  # CHANGELOG.md always exists in this repo; finding nothing means the layout moved.
  if [ ${#files[@]} -eq 0 ]; then
    echo "ERROR: no CHANGELOG.md or changelog.d/*.md under $root"
    return 1
  fi
  hits="$(find_tags "${files[@]}")"
  [ -z "$hits" ] && return 0
  while IFS= read -r f; do
    echo "VIOLATION: ${f#"$root"/} is read as HTML by GitLab and breaks the Release page and CHANGELOG.md (#2991); wrap it in backticks"
  done <<<"$hits"
  return 1
}

if [ "$SELF_TEST" -eq 1 ]; then
  tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
  fail=0
  expect() { # <name> <want rc> <fragment text>
    local d="$tmp/$1" rc=0
    mkdir -p "$d/changelog.d"
    printf '# Changelog\n' > "$d/CHANGELOG.md"
    printf '%s\n' "$3" > "$d/changelog.d/x.added.md"
    scan "$d" >"$d/out" 2>&1 || rc=$?
    if [ "$rc" -ne "$2" ]; then echo "self-test FAIL: $1 (rc=$rc, want $2)"; cat "$d/out"; fail=1; fi
  }
  expect bare-title 1 'A dialog named "Card summary: <title>".'
  expect bare-close 1 'Ends with </name> here.'
  expect bare-attr 1 'Has <span class="x">markup</span>.'
  expect bare-selfclose 1 'A break<br/>here.'
  expect after-span 1 'Uses `code` and then <board>.'
  expect html-comment 1 'Hidden <!-- note --> text.'
  expect backticked 0 'A dialog named "Card summary: `<title>`".'
  expect url-autolink 0 'See <https://docs.visiban.com/latest/>.'
  expect mail-autolink 0 'Write to <security@visiban.com>.'
  expect less-than 0 'Under 5 s (<5 s) and a < b.'
  expect comparison 0 'Holds where a<b, and x>y.'
  expect fenced 0 "$(printf '%s\n' '```' '<title>' '```' 'after')"
  # A fence must not leak into the next file: CHANGELOG.md is scanned after the fragment.
  d="$tmp/fence-leak"; mkdir -p "$d/changelog.d"
  printf '%s\n' '```' 'open fence' > "$d/changelog.d/x.added.md"
  printf '%s\n' '- A <title> here.' > "$d/CHANGELOG.md"
  rc=0; scan "$d" >"$d/out" 2>&1 || rc=$?
  [ "$rc" -eq 1 ] || { echo "self-test FAIL: fence-leak (rc=$rc, want 1)"; fail=1; }
  # README.md in changelog.d never ships and is not scanned.
  d="$tmp/readme"; mkdir -p "$d/changelog.d"
  printf '# Changelog\n' > "$d/CHANGELOG.md"
  printf '%s\n' 'Name it <issue>.<type>.md' > "$d/changelog.d/README.md"
  rc=0; scan "$d" >"$d/out" 2>&1 || rc=$?
  [ "$rc" -eq 0 ] || { echo "self-test FAIL: readme-skipped (rc=$rc, want 0)"; fail=1; }
  # The message names the file and line.
  expect where 1 "$(printf '%s\n' 'ok line' 'bad <title> line')"
  grep -qF 'VIOLATION: changelog.d/x.added.md:2: <title>' "$tmp/where/out" \
    || { echo "self-test FAIL: message must name file:line and tag"; cat "$tmp/where/out"; fail=1; }
  # Nothing to scan is an error, not a pass.
  mkdir -p "$tmp/empty"
  rc=0; scan "$tmp/empty" >/dev/null 2>&1 || rc=$?
  [ "$rc" -eq 1 ] || { echo "self-test FAIL: empty root must fail (rc=$rc)"; fail=1; }
  if [ "$fail" -eq 0 ]; then echo "check-changelog-markup: self-test passed."; fi
  exit "$fail"
fi

scan "$ROOT" ${FILES[@]+"${FILES[@]}"}
