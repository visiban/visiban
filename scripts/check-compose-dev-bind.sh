#!/usr/bin/env bash
# scripts/check-compose-dev-bind.sh — development services that use built-in
# credentials publish their host ports on loopback by default (#3350).
#
# Rule: in docker-compose.yml and docker-compose.oidc.yml, every published port
# starts with `${DEV_BIND_ADDRESS:-127.0.0.1}:`, except those of the `backend`
# and `frontend` services, which people open from a phone or another machine.
# A new service is therefore covered without being listed here.
#
# Only the quoted short port syntax is accepted, one entry per line; anything
# else under `ports:` is reported, so a form this script cannot read fails
# instead of passing. docker-compose.prod.yml is out of scope: it has its own
# required credentials and publishes nginx on purpose.
#
# Usage:  scripts/check-compose-dev-bind.sh [--self-test]
# Exit:   0 every port follows the rule · 1 at least one does not

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILES=(docker-compose.yml docker-compose.oidc.yml)

# Prints "checked <n>" and one line per violation; exits non-zero on either a
# violation or a file in which it found no port to check.
scan_file() {
  awk -v file="$(basename "$1")" '
    BEGIN { want = "- \"${DEV_BIND_ADDRESS:-127.0.0.1}:" }
    /^[^ #]/ { top = $1; service = ""; in_ports = 0 }
    top != "services:" { next }
    /^  [^ #]/ { service = $1; sub(/:$/, "", service); in_ports = 0; next }
    /^    [^ #-]/ {
      in_ports = ($1 == "ports:")
      if (in_ports && NF > 1 && $2 !~ /^#/) report()
      next
    }
    !in_ports || /^ *(#|$)/ { next }
    service == "backend" || service == "frontend" { next }
    { checked++; line = $0; sub(/^ */, "", line); if (index(line, want) != 1) report() }
    function report() { printf "  %s:%d  %s: %s\n", file, NR, service, $0; bad++ }
    END {
      if (!checked && !bad) { printf "  %s: no published port found to check\n", file; bad++ }
      exit bad ? 1 : 0
    }
  ' "$1"
}

run_check() {
  local root="$1" status=0 f
  for f in "${COMPOSE_FILES[@]}"; do
    if [[ ! -f "$root/$f" ]]; then
      echo "  $f: missing"
      status=1
      continue
    fi
    scan_file "$root/$f" || status=1
  done
  return "$status"
}

if [[ "${1:-}" == "--self-test" ]]; then
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  reset() { cp "$REPO_ROOT/docker-compose.yml" "$REPO_ROOT/docker-compose.oidc.yml" "$tmp/"; }
  expect_fail() {
    if run_check "$tmp" >/dev/null 2>&1; then
      echo "SELF-TEST FAILED: $1 was not reported." >&2
      exit 1
    fi
  }

  reset
  if ! run_check "$tmp"; then
    echo "SELF-TEST FAILED: the unmodified files should pass but did not." >&2
    exit 1
  fi
  sed 's/\${DEV_BIND_ADDRESS:-127\.0\.0\.1}://' "$REPO_ROOT/docker-compose.yml" > "$tmp/docker-compose.yml"
  expect_fail "a database port with no bind address"
  reset
  sed 's/DEV_BIND_ADDRESS:-127\.0\.0\.1/DEV_BIND_ADDRESS:-0.0.0.0/' "$REPO_ROOT/docker-compose.oidc.yml" > "$tmp/docker-compose.oidc.yml"
  expect_fail "a default other than loopback"
  reset
  printf 'services:\n  probe:\n    ports:\n      - target: 9000\n        published: 9000\n' > "$tmp/docker-compose.oidc.yml"
  expect_fail "the long port syntax"
  printf 'services:\n  probe:\n    ports: ["9000:9000"]\n' > "$tmp/docker-compose.oidc.yml"
  expect_fail "an inline port list"
  printf 'services:\n  probe:\n    image: example/none:1\n' > "$tmp/docker-compose.oidc.yml"
  expect_fail "a file with no port to check"
  rm "$tmp/docker-compose.oidc.yml"
  expect_fail "a missing compose file"

  echo "self-test OK: catches a missing or non-loopback bind address and unreadable port forms."
  exit 0
fi

echo "compose dev bind — development service ports listen on loopback by default"
if run_check "$REPO_ROOT"; then
  echo "OK: every development service port uses \${DEV_BIND_ADDRESS:-127.0.0.1}."
else
  echo 'Prefix the port with ${DEV_BIND_ADDRESS:-127.0.0.1}: (see "Which addresses the development ports listen on" in docs/getting-started/installation.md).' >&2
  exit 1
fi
