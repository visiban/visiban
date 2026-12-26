#!/usr/bin/env bash
# scripts/check-db-pooling-mode.sh — no shipped doc, Compose file or Helm example
# configures transaction-mode (or statement-mode) database pooling (#2970).
#
# Visiban needs session pooling: the analytics statement_timeout and the
# session advisory locks are per-session, and `.iterator()` opens server-side
# cursors. See docs/architecture/scaling.md, "Connection pooling (pgBouncer)".
#
# Matches a setting (`POOL_MODE: transaction`, `pool_mode = transaction`,
# `poolMode=transaction`, a `${VAR:-transaction}` default, or a Kubernetes env
# `name: POOL_MODE` / `value:` pair, with comments between them), not prose.
# In a `.md` or `.mdx` file, a line that also says "not supported" or "unsupported" is
# allowed, so a page can name the setting it forbids. No other file is.
#
# Limits, not caught: a Markdown table row (`| pool_mode | transaction |`), a
# flow-style map (`{name: POOL_MODE, value: transaction}`), `value:` written
# before `name:`, and a folded or block scalar (`value: >-`).
#
# Scanned: docs/, the released-version snapshots docs.visiban.com serves
# (docs-site/src/content/docs/), helm/, the Compose files, README.md and
# .env.example.
#
# Usage:  scripts/check-db-pooling-mode.sh [--self-test]
# Exit:   0 clean · 1 a transaction-mode setting found, or nothing to scan

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

run_check() {
  local root="$1" p hits
  local paths=()
  # The glob expands under the tree being checked, not the caller's directory.
  for p in "$root"/docs "$root"/docs-site/src/content/docs "$root"/helm \
    "$root"/README.md "$root"/.env.example "$root"/docker-compose*.yml; do
    [[ -e "$p" ]] && paths+=("${p#"$root"/}")
  done
  if (( ${#paths[@]} == 0 )); then
    echo "ERROR: nothing to scan under $root." >&2
    return 1
  fi
  # -H keeps the file name on every hit. awk, not a grep pipeline, so the
  # Kubernetes two-line env form is seen and no pipe can end early.
  hits="$(cd "$root" && grep -rIlE -i 'pool_?mode' "${paths[@]}" || true)"
  [[ -n "$hits" ]] || return 0
  local f found=0 out
  while IFS= read -r f; do
    out="$(awk -v file="$f" '
      {
        line = tolower($0)
        allowed = (file ~ /[.]mdx?$/ && line ~ /not supported|unsupported/)
        bad = (line ~ /pool_?mode["\047`]?[ \t]*[:=][ \t]*["\047`]?([$][{][a-z0-9_]+:?-["\047]?)?(transaction|statement)/)
        if (named && line ~ /^[ \t]*value[ \t]*:[ \t]*["\047]?([$][{][a-z0-9_]+:?-["\047]?)?(transaction|statement)/) bad = 1
        # A comment line between `name:` and `value:` keeps the pair open.
        if (line !~ /^[ \t]*#/) named = (line ~ /name[ \t]*:[ \t]*["\047]?[a-z_]*pool_?mode["\047]?[ \t]*(#.*)?$/)
        if (bad && !allowed) printf "  %s:%d: %s\n", file, NR, $0
      }
    ' "$root/$f")"
    if [[ -n "$out" ]]; then
      printf '%s\n' "$out"
      found=1
    fi
  done <<< "$hits"
  return "$found"
}

# --self-test: a gate seen only on a clean tree looks like one that always passes (#1093).
# shellcheck disable=SC2016 # the backticks in the samples are literal text
if [[ "${1:-}" == "--self-test" ]]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  mkdir -p "$tmp/docs" "$tmp/helm" "$tmp/docs-site/src/content/docs"

  expect() { # <pass|fail> <file> <content>
    local want="$1" got=pass
    printf '%b\n' "$3" > "$tmp/$2"
    run_check "$tmp" >/dev/null 2>&1 || got=fail
    rm -f "$tmp/$2"
    if [[ "$got" != "$want" ]]; then
      echo "SELF-TEST FAILED: $2 with '$3' should $want but did $got." >&2
      exit 1
    fi
  }

  expect fail docs/a.md '    POOL_MODE: transaction'
  expect fail docs/a.md 'Set `pool_mode = transaction`.'
  expect fail docs/a.md 'pool_mode=statement'
  expect fail docker-compose.yml '      - POOL_MODE=Transaction'
  expect fail helm/values.yaml 'poolMode: "transaction"'
  expect fail helm/values.yaml '- name: PGBOUNCER_POOL_MODE\n  value: transaction'
  expect fail docs-site/src/content/docs/a.md 'POOL_MODE: transaction'
  expect fail docker-compose.yml '      POOL_MODE: ${POOL_MODE:-transaction}'
  expect fail docker-compose.yml '      - POOL_MODE=${POOL_MODE-statement}'
  expect fail helm/values.yaml '- name: POOL_MODE\n  value: "${POOL_MODE:-transaction}"'
  expect fail helm/values.yaml '- name: POOL_MODE  # pgBouncer\n  value: transaction'
  expect fail helm/values.yaml '- name: POOL_MODE\n  # pgBouncer\n  # setting\n  value: transaction'
  expect fail docker-compose.yml 'POOL_MODE: transaction  # prepared statements are not supported'
  expect fail helm/values.yaml 'poolMode: transaction # unsupported'
  expect pass docker-compose.yml '      POOL_MODE: ${POOL_MODE:-session}'
  expect pass helm/values.yaml '- name: POOL_MODE # pgBouncer\n  # not transaction\n  value: session'
  expect pass docs/a.md 'POOL_MODE: session'
  expect pass docs/a.md 'Transaction pooling is not supported.'
  expect pass docs/a.md '`pool_mode = transaction` is not supported.'
  expect pass docs-site/src/content/docs/a.mdx '`pool_mode = transaction` is not supported.'
  expect pass helm/values.yaml '- name: POOL_MODE\n  value: session'

  echo "self-test OK: catches transaction and statement pooling settings; allows session and, in Markdown, 'not supported'."
  exit 0
fi

if run_check "$REPO_ROOT"; then
  echo "OK: no transaction-mode pooling setting in shipped docs, Compose or Helm files."
else
  cat >&2 <<'MSG'

FAIL: the line(s) above configure a pooling mode Visiban does not support.
Use session pooling. Why: docs/architecture/scaling.md, "Connection pooling (pgBouncer)".
MSG
  exit 1
fi
