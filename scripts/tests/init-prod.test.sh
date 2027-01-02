#!/usr/bin/env bash
# init-prod.sh: the .env checks and the nginx config it renders (#3346, #3347).
#
# Runs the real script in a scratch directory with `docker` stubbed, so nothing
# boots. scripts/prod-compose-drill.sh covers the real boot.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
PASS=0 FAIL=0

ok()  { PASS=$((PASS + 1)); echo "  ok: $1"; }
bad() { FAIL=$((FAIL + 1)); echo "  FAIL: $1" >&2; }
has() { if grep -qF -- "$2" "$3"; then ok "$1"; else bad "$1 (no '$2')"; sed 's/^/      /' "$3" >&2; fi; }
hasnt() { if grep -qF -- "$2" "$3"; then bad "$1 (found '$2')"; else ok "$1"; fi; }

mkdir -p "$WORK/bin"
# `docker volume inspect` succeeds only for the one volume the test says exists;
# every other docker call succeeds and does nothing.
cat > "$WORK/bin/docker" <<'STUB'
#!/bin/sh
[ "$1 $2" = "volume inspect" ] || exit 0
[ -n "$STUB_VOLUME" ] && [ "$3" = "$STUB_VOLUME" ]
STUB
chmod +x "$WORK/bin/docker"

# fixture <name> [ENV_LINE...]: a checkout with an .env; sets $D.
fixture() {
  D="$WORK/$1"; shift
  mkdir -p "$D/nginx" "$D/scripts"
  cp "$ROOT/init-prod.sh" "$D/"
  cp "$ROOT"/nginx/*.conf.template "$D/nginx/"
  rm -f "$D/nginx/active.conf.template"
  cp "$ROOT/scripts/render-nginx-hsts.sh" "$D/scripts/"
  printf '%s\n' DOMAIN=boards.example.com APP_VERSION=v0.0.0 \
    DB_PASSWORD=aaaa REDIS_PASSWORD=bbbb TLS_MODE=none "$@" > "$D/.env"
}

# run [VOLUME]: init-prod.sh in $D with a clean environment, with VOLUME as the
# only docker volume; sets RC, output in $D/out.
run() {
  (cd "$D" && env -i STUB_VOLUME="${1:-}" PATH="$WORK/bin:$PATH" HOME="$WORK" bash ./init-prod.sh) > "$D/out" 2>&1
  RC=$?
}
expect_rc() { if [ "$RC" -eq "$2" ]; then ok "$1"; else bad "$1 (exit $RC, want $2)"; sed 's/^/      /' "$D/out" >&2; fi; }

echo "placeholder passwords (#3346)"
for var in REDIS_PASSWORD DB_PASSWORD; do
  fixture "first-$var" "$var=change-me-in-production"
  run
  expect_rc "$var placeholder is refused on a first install" 1
  has "$var refusal names the variable" "ERROR: $var in .env is still the placeholder" "$D/out"
  if [ -e "$D/nginx/active.conf.template" ]; then bad "$var refusal came after rendering"; else ok "$var refused before anything is rendered"; fi

  fixture "rerun-$var" "$var=change-me-in-production"
  : > "$D/nginx/active.conf.template"
  run
  expect_rc "$var placeholder does not block an existing install" 0
  has "$var placeholder warns on an existing install" "WARNING: $var in .env is still the public placeholder" "$D/out"

  fixture "volume-$var" "$var=change-me-in-production"
  run visiban_pgdata
  expect_rc "$var placeholder does not block an upgrade from a fresh checkout" 0
  has "$var placeholder warns when the database volume exists" "WARNING: $var in .env is still the public placeholder" "$D/out"

  fixture "named-$var" "$var=change-me-in-production" COMPOSE_PROJECT_NAME=other
  run visiban_pgdata
  expect_rc "$var: another project's database volume does not count" 1
done
fixture real-passwords
run
expect_rc "real passwords pass" 0
hasnt "real passwords are not called placeholders" "placeholder" "$D/out"
has ".env.example still ships the value init-prod.sh refuses" "REDIS_PASSWORD=change-me-in-production" "$ROOT/.env.example"

echo "TLS_MODE=none and an upstream TLS proxy (#3347)"
ENTRY='"~*^https *(,|$)"    https;'
fixture plain
run
expect_rc "plain HTTP runs" 0
hasnt "plain HTTP ignores the client's X-Forwarded-Proto" "$ENTRY" "$D/nginx/active.conf.template"
has "plain HTTP turns Secure cookies off" "FORCE_INSECURE_COOKIES=true" "$D/.env"

fixture upstream UPSTREAM_TLS_PROXY=true
run
expect_rc "upstream TLS runs" 0
has "upstream TLS passes https on" "$ENTRY" "$D/nginx/active.conf.template"
hasnt "upstream TLS leaves no placeholder" "__UPSTREAM_TLS_PROXY__" "$D/nginx/active.conf.template"
hasnt "upstream TLS keeps Secure cookies" "FORCE_INSECURE_COOKIES" "$D/.env"

fixture switched UPSTREAM_TLS_PROXY=true "# Auto-set by init-prod.sh for TLS_MODE=none" FORCE_INSECURE_COOKIES=true
run
expect_rc "switching an existing install runs" 0
hasnt "switching removes the automatic cookie setting" "FORCE_INSECURE_COOKIES" "$D/.env"

hasnt "an exact line leaves no cookie warning" "FORCE_INSECURE_COOKIES is still on" "$D/out"

fixture other-spelling UPSTREAM_TLS_PROXY=true 'FORCE_INSECURE_COOKIES="True"'
run
expect_rc "another spelling of the cookie setting runs" 0
has "another spelling of the cookie setting is called out" "FORCE_INSECURE_COOKIES is still on" "$D/out"

fixture cookies-off UPSTREAM_TLS_PROXY=true FORCE_INSECURE_COOKIES=false
run
hasnt "FORCE_INSECURE_COOKIES=false is not called out" "FORCE_INSECURE_COOKIES is still on" "$D/out"

fixture invalid UPSTREAM_TLS_PROXY=yes
run
expect_rc "an unknown UPSTREAM_TLS_PROXY value is refused" 1
has "the refusal names the setting" "Invalid UPSTREAM_TLS_PROXY='yes'" "$D/out"

t="$ROOT/nginx/app-http.conf.template"
if [ "$(grep -cE '^[[:space:]]*proxy_pass[[:space:]]' "$t")" -eq "$(grep -cE 'X-Forwarded-Proto[[:space:]]+\$visiban_forwarded_proto;' "$t")" ]; then
  ok "every proxied location in app-http.conf.template uses the map"
else
  bad "a proxied location in app-http.conf.template does not use the map"
fi

# Every proxied location clears Daphne-Root-Path: the app is served from the
# root path. Prints the line of each location that proxies without clearing it,
# and fails when no location proxies at all.
locations_passing_root_path() {
  awk '
    { sub(/#.*/, "") }
    /^[ \t]*location[ \t]/ { inloc = NR; proxied = 0; cleared = 0 }
    inloc && /proxy_pass[ \t]/ { proxied = 1; total++ }
    inloc && /proxy_set_header[ \t]+Daphne-Root-Path[ \t]+"";/ { cleared = 1 }
    inloc && /\}[ \t]*$/ { if (proxied && !cleared) print inloc; inloc = 0 }
    END { exit !total }' "$1"
}
for name in app.conf.template app-http.conf.template; do
  if open="$(locations_passing_root_path "$ROOT/nginx/$name")" && [ -z "$open" ]; then
    ok "every proxied location in $name clears Daphne-Root-Path"
  else
    bad "$name: proxied locations that do not clear Daphne-Root-Path, by line: ${open:-no proxied location}"
  fi
done

echo
echo "init-prod: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
