#!/usr/bin/env bash
#
# Structural invariants for the Visiban Helm chart (#1116).
#
# `helm lint` and `helm template` prove the chart RENDERS. They do not prove the
# rendered manifests still honor the runtime contract a deploy depends on. That
# gap is not hypothetical: #1038 found the chart could not deploy 1.1 at all —
# an OIDC_SECRET/OIDC_CLIENT_SECRET env-var name mismatch that silently disabled
# SSO, a pre-upgrade hook ordering bug that made SECRET_KEY rotation impossible,
# and zero email wiring — and every one of those rendered green. It was found by
# a human upgrading production by hand.
#
# This script asserts that contract statically, with no cluster, so the same
# class of defect fails in the lint stage instead of at deploy time. The runtime
# half lives in scripts/helm-install-drill.sh.
#
# Requires: helm, yq (mikefarah v4) on PATH.
#
# Modes:
#   bash scripts/helm-structure-check.sh [chart-dir]   # assert the contract
#   bash scripts/helm-structure-check.sh --self-test   # prove it can still fail
#       SELF_TEST_JOBS=N   concurrent cases (default: CPU count; 1 = serial)
#       SELF_TEST_ONLY=re  local-only fixture filter; refused when CI is set
#   bash scripts/helm-structure-check.sh --lint-tmp    # reject literal temp paths
#
# ---------------------------------------------------------------------------
# Self-test (#1093)
# ---------------------------------------------------------------------------
# This gate's failure mode is a GREEN pipeline over a chart that no longer holds
# the contract, so "it passed" is not evidence that it can still fail. The
# --self-test mode injects each defect class into a throwaway copy of the chart
# and asserts the corresponding section rejects it. Each fixture names its
# section(s) (the check_* function without the prefix) and only those run
# against the damaged chart (#2493); the undamaged-chart control runs them all.
#
# SCOPE, stated plainly because a self-test that looks comprehensive and is not
# is worse than none: the fixtures cover sections 1, 2, 3, 4, 4b, 4h, 6, 8, 9, 10, 11 (incl. 11d, 11e),
# 11b3, 12, 13, 15, 16, 17, 17c, 23 and 24. Section 5 (probe paths) is asserted against the real chart only,
# and section 7 (NetworkPolicy client coverage) is fixture-covered only
# through the demo render in section 9 — see the notes on those sections.

set -euo pipefail

CHART_DIR="${1:-helm/visiban}"
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Per-run scratch directory (#1427). Every temp file this script writes lives
# under it: the render-error captures used to be fixed /tmp/helm-*-err.txt
# paths, so two worktrees checking concurrently read each other's render
# errors. TMPDIR is pointed at it so every bare `mktemp` lands here too and one
# EXIT trap cleans the lot. Self-test fixtures run as separate worker processes (#2420), each with its
# own RUN_TMP, so concurrent fixtures never share a scratch file. Do not write a
# hardcoded system temp path in this file: --lint-tmp (run in CI) rejects it.
RUN_TMP="$(mktemp -d)"
trap 'rm -rf "$RUN_TMP"' EXIT
export TMPDIR="$RUN_TMP"

# Values the chart's render-time guards (templates/_validate.tpl) demand before
# it will render at all. Arbitrary — only the wiring downstream is asserted.
RENDER_ARGS=(
  --set-string secret.djangoSecretKey=structure-check-not-a-real-secret
  --set-string postgresql.auth.password=structure-check-not-a-real-password
  --set backend.settings.allowedHosts=structure-check.visiban.local
  --set backend.email.backend=smtp
  --set backend.email.host=smtp.visiban.local
  --set backend.email.fromAddress=noreply@visiban.local
  # OIDC is behind a serverUrl conditional, so the default render never reaches
  # the OIDC env block — and that block is where #1038's blocker 1 lived. Turn
  # it on so section 3 actually sees those variables.
  --set backend.oauth.oidc.serverUrl=https://idp.visiban.local/realms/visiban
  # The NetworkPolicies are off by default; section 7 needs them rendered.
  --set networkPolicy.enabled=true
  # The scheduled-job CronJobs (#1157) are off by default, and every one of
  # them opens a database connection — section 7 must see their pods, and
  # section 8 must see the manage.py commands they run. Prune jobs are off
  # individually, so turn them on too.
  --set scheduledJobs.enabled=true
  --set scheduledJobs.pruneBoardEvents.enabled=true
  --set scheduledJobs.pruneNotifications.enabled=true
  --set scheduledJobs.pruneBoardPreviewLogs.enabled=true
  # The webhook dispatcher Deployment (#863) is off by default and opens a
  # database connection: section 7 must see its pod, section 8 its command.
  --set webhooks.dispatcher.enabled=true
  --set backend.settings.webhooksEnabled=true
  # The backup CronJob (#1464) is off by default and opens a database
  # connection: section 7 must see its pod, sections 11/12 its image and
  # hardening, section 22 its wiring.
  --set backup.enabled=true
)

# Public demo mode (#1180) renders a second shape of the chart: the shipped
# values-demo.yaml plus the secrets it deliberately leaves out. Read from the
# chart UNDER TEST (the damaged copy during --self-test), never from CHART_DIR.
demo_args() {
  local chart="$1"
  printf '%s\n' \
    -f "$chart/values-demo.yaml" \
    --set-string secret.djangoSecretKey=structure-check-not-a-real-secret \
    --set-string postgresql.auth.password=structure-check-not-a-real-password \
    --set-string demo.loginHint.password=structure-check-visitor-pw \
    --set-string demo.adminPassword=structure-check-admin-pw \
    --set-string demo.memberPassword=structure-check-member-pw
}

RELEASE="visiban"
FAILURES=0
RENDERED=""
# The chart directory that produced $RENDERED. Section 2 re-renders that SAME
# chart with a rotated secret, so under --self-test it must follow the damaged
# copy, not CHART_DIR — otherwise the fixture damages one chart while the check
# reads another and reports a clean pass.
CHART_UNDER_TEST="$CHART_DIR"

fail() {
  echo "  ✗ FAIL: $*" >&2
  FAILURES=$((FAILURES + 1))
}

pass() {
  echo "  ✓ $*"
}

section() {
  echo
  echo "── $* ─────────────────────────────────────────"
}

# first_line: print the first line of stdin, reading ALL of it (#2819).
# Never `cmd | head -1` in this file: head exits after one line, and under
# pipefail a cmd that writes again after that dies of SIGPIPE (status 141),
# which fails the pipeline, so an assignment from it kills the section under
# errexit with no output at all. Whether cmd writes again after head exits is a
# scheduling race (GNU grep on musl writes its matches in more than one write),
# so it failed ~1.5% of standalone runs of check_spa_cache_policy under load.
# sed without `q` never closes the pipe early. The test file lints for `| head`.
first_line() {
  sed -n '1p'
}

render() {
  local chart="$1" out="$2"
  CHART_UNDER_TEST="$chart"
  if ! helm template "$RELEASE" "$chart" "${RENDER_ARGS[@]}" > "$out" 2>"$RUN_TMP/helm-render-err.txt"; then
    echo "ERROR: helm template failed for chart '$chart':" >&2
    cat "$RUN_TMP/helm-render-err.txt" >&2
    exit 1
  fi
}

# Pull one document out of the render by kind + a name substring. yq's document
# separation is what makes this safe against a name that appears in two kinds.
doc() {
  local kind="$1" name_match="$2"
  yq "select(.kind == \"$kind\" and (.metadata.name | test(\"$name_match\")))" "$RENDERED"
}

# ---------------------------------------------------------------------------
# 1. Migrations run inside the backend pod, never from an install-phase hook.
# ---------------------------------------------------------------------------
# This IS the #1117 fix. Helm runs pre-install hooks BEFORE it creates any
# release resource, so a migrate Job annotated `pre-install` resolves the bundled
# PostgreSQL Service before that Service exists: every `helm install` with the
# chart's own default values failed on "could not translate host name",
# unconditionally, on the documented quick-start path. `helm upgrade` hid it,
# because PostgreSQL already existed from the previous revision.
#
# Two invariants, and the second is the one a refactor is most likely to undo:
#
#   a) NOTHING in the render carries an install/upgrade-phase hook annotation.
#      This also happens to be the static proof that `helm uninstall` removes
#      everything the chart created: hook resources are precisely what Helm does
#      NOT record in the release, so a hook-annotated StatefulSet or Secret
#      outlives the uninstall. `helm.sh/hook: test` is exempt — a test hook is
#      instantiated only by `helm test` and is never part of an install.
#
#   b) The backend pod runs migrate in an init container, ordered before the
#      `bootstrap` init container (which needs migrated tables) and therefore
#      before the app container. Init-container order in a pod spec is list
#      order, so this is a real ordering assertion, not a formality.
MIGRATE_COMMAND="migrate_with_lock"

check_migrate_placement() {
  section "1. Migrations run in the backend pod, not in an install-phase hook"

  # Every hook annotation in the render, with the document's kind and name, so a
  # violation names the offending object rather than just its existence.
  local hooks bad=0
  hooks="$(yq 'select(.metadata.annotations."helm.sh/hook" != null)
               | .kind + "/" + .metadata.name + " " + .metadata.annotations."helm.sh/hook"' "$RENDERED" \
           | grep -vE '^(null|---)?$' || true)"
  while IFS= read -r entry; do
    [ -z "$entry" ] && continue
    # Field 2 is the comma-joined hook list.
    local phases="${entry##* }"
    # The ONE exemption (#1180): the public-demo seed Job, a POST-install/
    # POST-upgrade hook. #1117's defect was a PRE-install hook reaching for a
    # database Helm had not created yet; a post-install hook runs after the whole
    # release exists and its migrate init container waits for the database. It
    # must still delete itself on success, or it outlives `helm uninstall`.
    if [ "$phases" = "post-install,post-upgrade" ] && [[ "$entry" == Job/*-demo-seed\ * ]]; then
      local name="${entry#Job/}"; name="${name%% *}"
      local policy
      policy="$(yq "select(.kind == \"Job\" and .metadata.name == \"$name\") | .metadata.annotations.\"helm.sh/hook-delete-policy\" // \"\"" "$RENDERED")"
      if [[ ",$policy," != *",hook-succeeded,"* ]]; then
        fail "demo seed hook '$name' has hook-delete-policy '$policy' without hook-succeeded — Helm does not track hook resources, so a completed seed Job would outlive 'helm uninstall'"
        bad=1
      fi
      continue
    fi
    if [ "$phases" != "test" ]; then
      fail "'$entry' is an install-phase Helm hook. Hooks run before Helm creates the release's own resources (so a database client cannot reach the bundled PostgreSQL on a fresh install, #1117) and are not tracked in the release (so 'helm uninstall' leaves them behind)"
      bad=1
    fi
  done <<< "$hooks"
  [ "$bad" -eq 0 ] && pass "no install-phase hooks — every resource is an ordinary, uninstallable release resource (the demo seed hook excepted, and self-deleting)"

  # Init container ORDER, read as a list so position is meaningful.
  local init_cmds migrate_idx=-1 bootstrap_idx=-1 idx=0
  init_cmds="$(doc Deployment 'backend$' \
    | yq '.spec.template.spec.initContainers[] | (.command // []) | join(" ")')"

  if [ -z "$init_cmds" ]; then
    fail "backend Deployment declares no init containers — nothing applies migrations before the app container starts"
    return
  fi

  while IFS= read -r cmd; do
    case "$cmd" in
      *"manage.py $MIGRATE_COMMAND"*) [ "$migrate_idx" -lt 0 ] && migrate_idx=$idx ;;
      *"manage.py ensure_site_admin"*) [ "$bootstrap_idx" -lt 0 ] && bootstrap_idx=$idx ;;
    esac
    idx=$((idx + 1))
  done <<< "$init_cmds"

  if [ "$migrate_idx" -lt 0 ]; then
    fail "no backend init container runs 'manage.py $MIGRATE_COMMAND' — with the migrate hook Job gone (#1117) nothing would apply migrations at all"
  else
    pass "backend init container $migrate_idx runs 'manage.py $MIGRATE_COMMAND'"
  fi

  if [ "$bootstrap_idx" -lt 0 ]; then
    fail "no backend init container runs 'manage.py ensure_site_admin' — a fresh install would have no admin account to log in with"
  elif [ "$migrate_idx" -ge 0 ] && [ "$migrate_idx" -gt "$bootstrap_idx" ]; then
    fail "the migrate init container (position $migrate_idx) runs AFTER bootstrap (position $bootstrap_idx) — ensure_site_admin needs migrated tables and would crash-loop on every fresh install"
  else
    pass "migrate is ordered before the bootstrap init container"
  fi
}

# ---------------------------------------------------------------------------
# 2. A secret rotated in one `helm upgrade` reaches the pod that migrates.
# ---------------------------------------------------------------------------
# #1038 blocker 2, re-proved against the #1117 shape. It used to be guaranteed by
# a hook-managed bootstrap Secret at a lower hook-weight than the migrate Job.
# With migrations in the pod there is only ONE Secret, and two things have to
# hold instead:
#
#   a) every container in the backend pod reads the chart's runtime Secret, so
#      the value in effect is the one Helm has just applied (Helm applies a
#      Secret before a Deployment); and
#   b) the pod template carries a checksum over the Secret's contents, so that
#      rotating a value actually CHANGES the pod template and forces a rollout.
#      Without (b) `helm upgrade` writes the new Secret, no pod is replaced, the
#      running app keeps the old key indefinitely, and the migrate init container
#      — which only runs when a pod is created — never sees the rotation at all.
#
# (b) is asserted by rendering the chart TWICE with different secret values and
# requiring the annotation to differ. A checksum that is present but constant
# passes every single-render check and provides nothing.
check_secret_rotation_reaches_migrate() {
  section "2. A rotated Secret reaches the migrating pod"

  local runtime_name refs
  runtime_name="$(yq 'select(.kind == "Secret" and (.metadata.name | test("visiban$"))) | .metadata.name' "$RENDERED" | first_line)"
  if [ -z "$runtime_name" ] || [ "$runtime_name" = "null" ]; then
    fail "no chart-managed runtime Secret rendered"
    return
  fi

  # Every secretKeyRef across the backend pod — app container AND init
  # containers, since the migrate init container is now one of them. The email
  # password is allowed to come from elsewhere (backend.email.existingSecret is
  # an operator-supplied Secret), so it is excluded by name rather than by
  # position — an index-based check breaks the moment a variable is inserted.
  # The parentheses around the two sources are load-bearing: yq binds `|` tighter
  # than `,` inside a collect, so `[a, b | f]` filters only `b` and passes every
  # env entry of `a` through raw. That is not a hypothetical — it is what this
  # expression did on its first run, reporting 14 "violations" whose names were
  # fragments of unrelated YAML.
  refs="$(doc Deployment 'backend$' \
    | yq '[(.spec.template.spec.containers[].env[], .spec.template.spec.initContainers[].env[])
           | select(.name != "EMAIL_HOST_PASSWORD")
           | .valueFrom.secretKeyRef.name] | map(select(. != null)) | unique | .[]')"

  if [ -z "$refs" ]; then
    fail "backend pod has no secretKeyRef env at all — it cannot reach the database"
    return
  fi

  local bad=0
  while IFS= read -r ref; do
    [ -z "$ref" ] && continue
    if [ "$ref" != "$runtime_name" ]; then
      fail "backend pod reads Secret '$ref', expected the chart's runtime Secret '$runtime_name' — anything else is either not reconciled before the pod starts or not deleted by 'helm uninstall'"
      bad=1
    fi
  done <<< "$refs"
  [ "$bad" -eq 0 ] && pass "all backend pod secret refs point at '$runtime_name'"

  # The analytics pod (#3006) runs the same migrate init container.
  local an_refs an_sum
  an_refs="$(doc Deployment '-analytics$' \
    | yq '[(.spec.template.spec.containers[].env[], .spec.template.spec.initContainers[].env[])
           | select(.name != "EMAIL_HOST_PASSWORD")
           | .valueFrom.secretKeyRef.name] | map(select(. != null)) | unique | .[]')"
  an_sum="$(doc Deployment '-analytics$' | yq '.spec.template.metadata.annotations."checksum/secret" // ""')"
  if [ "$an_refs" != "$runtime_name" ] \
    || [ "$an_sum" != "$(doc Deployment 'backend$' | yq '.spec.template.metadata.annotations."checksum/secret" // ""')" ]; then
    fail "analytics pod must read only Secret '$runtime_name' (got '${an_refs}') and carry the backend pod's checksum/secret annotation"
  fi

  # (b) the checksum must exist AND vary with the secret contents.
  local sum_a sum_b alt_rendered
  sum_a="$(doc Deployment 'backend$' | yq '.spec.template.metadata.annotations."checksum/secret" // ""')"
  if [ -z "$sum_a" ] || [ "$sum_a" = "null" ]; then
    fail "backend pod template carries no checksum/secret annotation — rotating a secret would change no field of the pod template, so no pod is replaced and the migrate init container never re-runs with the new value (#1038 blocker 2)"
    return
  fi

  alt_rendered="$(mktemp)"
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" \
        --set-string secret.djangoSecretKey=structure-check-ROTATED-key-value \
        > "$alt_rendered" 2>/dev/null; then
    fail "the rotation render failed — cannot prove the checksum varies"
    rm -f "$alt_rendered"
    return
  fi
  sum_b="$(yq 'select(.kind == "Deployment" and (.metadata.name | test("backend$")))
               | .spec.template.metadata.annotations."checksum/secret" // ""' "$alt_rendered")"
  rm -f "$alt_rendered"

  if [ "$sum_a" = "$sum_b" ]; then
    fail "checksum/secret is identical across two renders with DIFFERENT djangoSecretKey values — the annotation is constant, so it forces no rollout and buys nothing"
  else
    pass "checksum/secret changes when a secret value changes, so a rotation forces a rollout"
  fi
}

# ---------------------------------------------------------------------------
# 3. Chart env vars ↔ the code that reads them.
# ---------------------------------------------------------------------------
# #1038 blocker 1 verbatim: the chart injected OIDC_SECRET, settings.py read
# OIDC_CLIENT_SECRET, so _OIDC_ENABLED stayed False, the provider was never
# registered, the login button never appeared — and there was no error anywhere,
# because an env var nothing reads is not an error. Both directions matter:
#   forward  — every var the chart injects must be read somewhere in backend/
#   backward — a curated list of vars a production deploy cannot go without must
#              still be wired (this is #1038 blocker 3, "no email env vars at
#              all", which the forward direction cannot see)
#
# The backward list is deliberately short and explicit rather than derived from
# settings.py: most env vars settings.py reads are legitimately not chart-
# exposed, so a derived list would be all false positives and would be silenced.
#
# EMAIL_VERIFICATION is not listed: the chart leaves it out unless the value is
# set, and section 17c checks both that and the wiring (#3647).
REQUIRED_ENV=(
  DJANGO_SECRET_KEY DATABASE_URL ALLOWED_HOSTS REDIS_URL REDIS_CACHE_URL
  EMAIL_BACKEND DEFAULT_FROM_EMAIL
  FRONTEND_URL SITE_DOMAIN
)

# Variables the chart injects for the C library or the runtime, not for backend
# code: glibc reads MALLOC_ARENA_MAX itself (#2879), so no `env("...")` lookup
# exists or should. Exact names only; a typo of one (MALLOC_ARENA_MAXX) is
# still rejected. Add a name here only if a non-Python reader consumes it.
PLATFORM_READ_ENV=(MALLOC_ARENA_MAX)

check_env_contract() {
  section "3. Chart env vars are read by backend code"

  # Scoped to Visiban's own workloads by component label. The bundled PostgreSQL
  # and Valkey set their own env (POSTGRES_DB, VALKEY_TLS_ENABLED, ...) which is
  # read by those images, not by backend/ — sweeping the whole render would make
  # this section all false positives, and a section that is always red is a
  # section nobody reads.
  local names
  # `demo-seed` (#1180) is the public-demo seed hook: a backend-image pod with
  # its own seed-only variables, so it is held to the same contract.
  names="$(yq 'select(.kind == "Deployment" or .kind == "Job")
               | select(.spec.template.metadata.labels."app.kubernetes.io/component"
                        | . == "backend" or . == "demo-seed")
               | .spec.template.spec.containers[].env[].name,
                 (.spec.template.spec.initContainers[]?.env[]?.name // "")' "$RENDERED" \
             | grep -vE '^(null|---)?$' | sort -u)"

  # Match an actual LOOKUP — env("X"), env.bool("X"), os.getenv("X"),
  # os.environ["X"] — not a bare mention of the name. The difference is
  # load-bearing: settings.py names "OIDC_SECRET" in a deprecation warning whose
  # own comment says the old name is no longer read, so a substring grep would
  # accept the chart re-introducing exactly the #1038 defect this section exists
  # to catch. (It did, on the first run of the self-test.)
  #
  # Flattened to one line first because a lookup is routinely split across lines
  # by the formatter — EMAIL_BACKEND is written as `env(\n    "EMAIL_BACKEND",`
  # — and a per-line grep silently misses every one of those.
  #
  # settings._env_alias_name("NEW", "OLD") (#1873) is a lookup of BOTH names:
  # it picks which one settings then reads, so either argument counts.
  local blob
  blob="$(mktemp)"
  find "$REPO_ROOT/backend" -name '*.py' -exec cat {} + | tr '\n' ' ' > "$blob"

  local unread=0
  while IFS= read -r name; do
    [ -z "$name" ] && continue
    if grep -qFx -- "$name" <<< "$(printf '%s\n' "${PLATFORM_READ_ENV[@]}")"; then continue; fi
    if ! grep -qE "(env|env\.[a-z_]+|os\.getenv|os\.environ\.get)\([[:space:]]*[\"']${name}[\"']|os\.environ\[[[:space:]]*[\"']${name}[\"']|_env_alias_name\([[:space:]]*([\"'][A-Z0-9_]+[\"'][[:space:]]*,[[:space:]]*)?[\"']${name}[\"']" "$blob"; then
      fail "chart injects '$name' but nothing under backend/ LOOKS IT UP — the value silently reaches nothing, which is #1038 blocker 1 verbatim"
      unread=$((unread + 1))
    fi
  done <<< "$names"
  rm -f "$blob"
  [ "$unread" -eq 0 ] && pass "$(wc -l <<< "$names" | tr -d ' ') rendered env vars all have a reader in backend/"

  local missing=0
  for name in "${REQUIRED_ENV[@]}"; do
    if ! grep -qFx -- "$name" <<< "$names"; then
      fail "required env var '$name' is not wired by the chart — a deploy cannot be configured without it (#1038)"
      missing=$((missing + 1))
    fi
  done
  [ "$missing" -eq 0 ] && pass "all ${#REQUIRED_ENV[@]} required env vars are wired"
}

# ---------------------------------------------------------------------------
# 4b. nginx passes an upstream https on to Django (#3347).
# ---------------------------------------------------------------------------
# nginx listens on plain HTTP, so `X-Forwarded-Proto $scheme` turned the TLS
# ingress's https into http, and Django built http:// links and sent no HSTS.
check_forwarded_proto() {
  section "4b. nginx passes the ingress's X-Forwarded-Proto on (#3347)"

  local conf map total mapped cleared bad=0
  conf="$(doc ConfigMap 'nginx$' | yq '.data."nginx.conf"')"
  map="$(awk '/^map \$http_x_forwarded_proto \$visiban_forwarded_proto/,/^}/' <<< "$conf")"
  grep -qE '^[[:space:]]+default[[:space:]]+\$scheme;' <<< "$map" \
    || { fail "the X-Forwarded-Proto map must fall back to \$scheme"; bad=1; }
  grep -qE '^[[:space:]]+"~\*\^https \*\(,\|\$\)"[[:space:]]+https;' <<< "$map" \
    || { fail "the X-Forwarded-Proto map must pass https through"; bad=1; }
  total="$(grep -cE '^[[:space:]]*proxy_pass[[:space:]]' <<< "$conf" || true)"
  mapped="$(grep -cE '^[[:space:]]*proxy_set_header[[:space:]]+X-Forwarded-Proto[[:space:]]+\$visiban_forwarded_proto;' <<< "$conf" || true)"
  if [ "$total" -eq 0 ] || [ "$total" -ne "$mapped" ]; then
    fail "$mapped of $total proxied locations send X-Forwarded-Proto from the map"; bad=1
  fi
  # The app is served from the root path, so no location passes a prefix on.
  cleared="$(grep -cE '^[[:space:]]*proxy_set_header[[:space:]]+Daphne-Root-Path[[:space:]]+"";' <<< "$conf" || true)"
  if [ "$total" -ne "$cleared" ]; then
    fail "$cleared of $total proxied locations clear Daphne-Root-Path"; bad=1
  fi
  [ "$bad" -eq 0 ] && pass "all $total proxied locations pass an upstream https on and fall back to nginx's own scheme"
}

# The analytics location block of the nginx config passed as $1.
analytics_location() {
  awk '/^[[:space:]]*location ~ \^\/api\/v1\/boards\// {on=1} on {print} on && /^[[:space:]]*}[[:space:]]*$/ {exit}' <<< "$1"
}

# ---------------------------------------------------------------------------
# 4h. The frontend's nginx writes the route-shaped request log.
# ---------------------------------------------------------------------------
# The same map and format ship in all four nginx configs, and
# backend/boards/tests/test_request_log_nginx.py compares them. A chart-only
# change does not run that test, so the rendered config is checked here too.
check_request_log() {
  section "4h. nginx writes the route-shaped request log"

  local conf server line want got bad=0
  # Comments are dropped, so a commented-out directive does not count.
  conf="$(doc ConfigMap 'nginx$' | yq '.data."nginx.conf"' | sed '/^[[:space:]]*#/d')"
  server="$(awk '/^server \{/,/^}/' <<< "$conf")"
  grep -qE '^map \$request_uri \$visiban_log_path \{' <<< "$conf" \
    || { fail "nginx has no \$visiban_log_path map"; bad=1; }
  awk '/^log_format visiban /,/;$/' <<< "$conf" | grep '\$visiban_log_path' >/dev/null \
    || { fail "nginx has no 'visiban' log_format writing \$visiban_log_path"; bad=1; }
  local block='/^map \$request_uri /,/^}/p; /^log_format visiban /,/;$/p'
  want="$(sed '/^[[:space:]]*#/d' "$REPO_ROOT/frontend/nginx.default.conf" | sed -n "$block")"
  got="$(sed -n "$block" <<< "$conf")"
  # A reference without both blocks would let two empty extractions compare equal.
  { grep -q '^map ' <<< "$want" && grep -q '^log_format ' <<< "$want" && [ "$got" = "$want" ]; } \
    || { fail "the request log map or format differs from frontend/nginx.default.conf"; bad=1; }
  for line in 'access_log /var/log/nginx/access.log visiban;' 'error_log /var/log/nginx/error.log emerg;'; do
    # Four spaces: a directive of the server block itself, not of a location.
    grep -qE "^    ${line/ / +}\$" <<< "$server" \
      || { fail "the nginx server block lacks '$line'"; bad=1; }
    # A second directive of the same name, deeper down, would override it.
    [ "$(grep -cE "^[[:space:]]*${line%% *}[[:space:]]" <<< "$conf" || true)" -le 1 ] \
      || { fail "nginx declares more than one ${line%% *}"; bad=1; }
  done
  [ "$bad" -eq 0 ] && pass "nginx writes the route-shaped request log from its server block"
  return 0
}

# ---------------------------------------------------------------------------
# 4. The frontend's nginx upstream must be the release-scoped Service.
# ---------------------------------------------------------------------------
# nginx resolves a literal proxy_pass host ONCE at startup. The host baked into
# the published frontend image's own nginx.conf is `backend` — correct under
# docker-compose, absent in Kubernetes. If the chart's ConfigMap ever stops
# overriding it, or renders the bare name, every frontend pod crash-loops with
# "host not found in upstream" and the SPA is simply down. TruePPM's equivalent
# drill caught exactly this shape on a real chart.
check_nginx_upstream() {
  section "4. nginx proxies to the release-scoped backend Service"

  # Derived from the render, not composed by hand: visiban.fullname collapses
  # the release name into the chart name when one contains the other, so a
  # hardcoded "<release>-visiban-backend" is wrong for a release actually named
  # "visiban" — and a check that is wrong at the defaults gets deleted, not fixed.
  local conf expected
  expected="$(yq 'select(.kind == "Service" and (.metadata.name | test("backend$"))) | .metadata.name' "$RENDERED" | first_line)"
  if [ -z "$expected" ]; then
    fail "no backend Service rendered — nothing for the frontend to proxy to"
    return
  fi
  conf="$(doc ConfigMap 'nginx$' | yq '.data."nginx.conf"')"

  if [ -z "$conf" ] || [ "$conf" = "null" ]; then
    fail "no nginx ConfigMap rendered — the frontend would fall back to the image-baked compose config"
    return
  fi

  # The analytics location has its own Service (#3006) and is checked against
  # it below; every proxy_pass outside that location must name the backend.
  local hosts bad=0 count=0 outside an_svc an_hosts
  outside="$(awk '/^[[:space:]]*location ~ \^\/api\/v1\/boards\// {on=1} !on {print} on && /^[[:space:]]*}[[:space:]]*$/ {on=0}' <<< "$conf")"
  an_svc="$(yq -N 'select(.kind == "Service" and (.metadata.name | test("-analytics$"))) | .metadata.name' "$RENDERED" | sed '/^$/d')"
  an_hosts="$(analytics_location "$conf" | grep -oE 'proxy_pass[[:space:]]+http://[^:;]+' | awk '{print $2}' | sed 's|http://||')"
  if [ -n "$an_hosts" ] && [ "$an_hosts" != "$an_svc" ]; then
    fail "the analytics location targets '$an_hosts', expected the analytics Service '${an_svc}'"
    bad=1
  fi
  hosts="$(grep -oE 'proxy_pass[[:space:]]+http://[^:;]+' <<< "$outside" | awk '{print $2}' | sed 's|http://||' | sort -u)"
  if [ -z "$hosts" ]; then
    fail "nginx config has no proxy_pass at all — /api/ would be served by the SPA catch-all"
    return
  fi
  while IFS= read -r host; do
    [ -z "$host" ] && continue
    count=$((count + 1))
    if [ "$host" != "$expected" ]; then
      fail "nginx proxy_pass targets '$host', expected the release-scoped Service '$expected' — nginx resolves the upstream at startup, so a compose-only host crash-loops every frontend pod"
      bad=1
    fi
  done <<< "$hosts"
  [ "$bad" -eq 0 ] && pass "all $count proxy_pass upstreams target '$expected'"

  # The Deployment has to actually MOUNT the ConfigMap over the baked file — a
  # rendered-but-unmounted config is the same outage with a healthier-looking diff.
  local mounted
  mounted="$(doc Deployment 'frontend$' \
    | yq '[.spec.template.spec.volumes[] | .configMap.name] | map(select(. != null)) | .[]')"
  if ! grep -q "nginx" <<< "$mounted"; then
    fail "frontend Deployment does not mount the nginx ConfigMap — the image-baked compose config would be used instead"
  else
    pass "frontend Deployment mounts the nginx ConfigMap"
  fi
}

# ---------------------------------------------------------------------------
# SPA cache policy (#1633): a stale index.html must never blank the app.
# ---------------------------------------------------------------------------
# After a deploy, a browser holding the previous index.html requests hashed
# /assets/* files that no longer exist. If the SPA catch-all answers those with
# 200 text/html the user sees a MIME-type error and a blank page, and only a
# hard reload recovers. Three things must hold in the rendered nginx.conf:
# /assets/ is a real-404 location, the entry files are no-cache, and the
# hashed bundles are immutable. The headers ride a server-level add_header
# (via a map) so they cannot drop HSTS/CSP/X-Frame-Options by inheritance.
check_spa_cache_policy() {
  section "SPA cache policy: stale index.html cannot blank the app (#1633)"

  local conf
  conf="$(doc ConfigMap 'nginx$' | yq '.data."nginx.conf"')"
  if [ -z "$conf" ] || [ "$conf" = "null" ]; then
    fail "no nginx ConfigMap rendered — cannot check the SPA cache policy"
    return
  fi

  local bad=0
  if ! grep -qE 'location[[:space:]]+/assets/[[:space:]]*\{' <<< "$conf" \
     || ! grep -A3 -E 'location[[:space:]]+/assets/' <<< "$conf" | grep >/dev/null -E 'try_files[[:space:]]+\$uri[[:space:]]+=404;'; then
    fail "nginx has no 'location /assets/' with 'try_files \$uri =404' — a missing hashed asset falls back to index.html (200 text/html) and blanks the SPA after a deploy"
    bad=1
  fi
  # Bind each entry to its value: the map line that names the file must be the
  # line that carries the value, not merely coexist with it somewhere in the conf.
  # `|| true` on these lookups: no match (grep exit 1) is a state the check
  # below reports; under pipefail it would instead kill the section silently.
  local f line
  for f in 'index\\.html' 'theme-init\\.js' 'site\\.webmanifest' 'favicon' 'apple-touch-icon' 'android-chrome-' '\^/brand/'; do
    line="$(grep -E "^[[:space:]]*~.*${f}.*\"[^\"]*\";[[:space:]]*\$" <<< "$conf" | first_line || true)"
    if ! grep -q '"no-cache";' <<< "$line"; then
      fail "nginx cache map does not bind '${f}' to \"no-cache\" — a stale copy survives a deploy"
      bad=1
    fi
  done
  line="$(grep -E '^[[:space:]]*~\^/assets/' <<< "$conf" | first_line || true)"
  if ! grep -q '"public, max-age=31536000, immutable";' <<< "$line"; then
    fail "nginx cache map does not bind ^/assets/ to \"public, max-age=31536000, immutable\""
    bad=1
  fi
  if ! grep -qE '^[[:space:]]*add_header[[:space:]]+Cache-Control[[:space:]]+\$visiban_cache_control;' <<< "$conf"; then
    fail "nginx never emits the Cache-Control map — the cache policy is declared but not applied"
    bad=1
  fi
  # Structure of the map itself. Presence checks above pass mutations that keep
  # the words but change behavior (first matching regex wins; the key variable
  # decides what is matched), so pin the source, the ordering and the fallback.
  local mapblk firstre
  mapblk="$(awk '/^[[:space:]]*map[[:space:]]+\$uri[[:space:]]+\$visiban_cache_control[[:space:]]*\{/,/^[[:space:]]*\}/' <<< "$conf")"
  if [ -z "$mapblk" ]; then
    fail "nginx cache map is not keyed on \$uri — \$request_uri keeps the query/original URI, so the SPA fallback's /index.html never matches"
    bad=1
  else
    firstre="$(grep -E '^[[:space:]]*~' <<< "$mapblk" | first_line || true)"
    if ! grep -qE '^[[:space:]]*~\^/\(index\\\.html\|' <<< "$firstre"; then
      fail "first regex in the cache map is not the anchored no-cache entry rule — nginx uses the first matching regex, so an earlier or re-prefixed rule changes what is cached"
      bad=1
    fi
  fi
  if ! awk '/location[[:space:]]+\/[[:space:]]*\{/{f=1} f&&/try_files[[:space:]]+\$uri[[:space:]]+\$uri\/[[:space:]]+\/index\.html;/{ok=1} END{exit !ok}' <<< "$conf"; then
    fail "'location /' no longer falls back to /index.html — SPA deep links like /boards/1 would 404"
    bad=1
  fi
  # The app's /admin page. Without an exact match nginx redirects it to the
  # Django admin at /admin/ (#3668).
  if ! awk '/location[[:space:]]*=[[:space:]]*\/admin[[:space:]]*\{/{f=1}
            f&&/try_files[[:space:]]+\/index\.html[[:space:]]+=404;/{ok=1}
            f&&/proxy_pass|return|rewrite/{no=1}
            f&&/\}/{f=0}
            END{exit !(ok && !no)}' <<< "$(sed 's/#.*//' <<< "$conf")"; then
    fail "nginx has no 'location = /admin' serving /index.html — reloading Site admin redirects to the Django admin (#3668)"
    bad=1
  fi
  [ "$bad" -eq 0 ] && pass "nginx: /assets/ 404s, index.html is no-cache, hashed assets are immutable, /admin is the SPA"
}

# Known limits: this is a conservative line scan, not an nginx parser. It can
# flag an add_header that only appears in a comment inside a location, or on a
# line after a closed one-line location; and it does not detect an add_header
# when `location` and its opening `{` are on separate lines.
# Succeeds when any nginx `location` block declares its own add_header (which
# drops every inherited server-level header). Tracks brace depth so the
# one-line form `location / { add_header X 1; }` is caught as well as the
# multi-line one; text before a location's opening brace is ignored.
location_declares_add_header() {
  awk '
    {
      line = $0
      if (!inloc && line ~ /^[[:space:]]*location[[:space:]]/) {
        if (index(line, "{") == 0) next
        inloc = 1; depth = 0
        line = substr(line, index(line, "{"))
      }
      if (inloc) {
        if (line ~ /add_header[[:space:]]/) f = 1
        n = gsub(/\{/, "{", line); m = gsub(/\}/, "}", line)
        depth += n - m
        if (depth <= 0) inloc = 0
      }
    }
    END { exit !f }'
}

# ---------------------------------------------------------------------------
# Frontend security headers must match the bundled nginx templates (#1952).
# ---------------------------------------------------------------------------
# The Helm ConfigMap is a third nginx config next to nginx/app.conf.template and
# nginx/app-http.conf.template. It must send the same Content-Security-Policy
# and X-Frame-Options DENY, and the headers must stay server-level: a location
# that declares its own add_header silently drops every inherited one.
check_frontend_security_headers() {
  section "Frontend security headers match the bundled nginx templates (#1952)"

  local conf bad=0
  conf="$(doc ConfigMap 'nginx$' | yq '.data."nginx.conf"')"
  if [ -z "$conf" ] || [ "$conf" = "null" ]; then
    fail "no nginx ConfigMap rendered — cannot check the security headers"
    return
  fi

  if ! grep -qE "^[[:space:]]*add_header[[:space:]]+X-Frame-Options[[:space:]]+DENY[[:space:]]+always;" <<< "$conf"; then
    fail "nginx does not send 'X-Frame-Options DENY always' (the bundled templates do)"
    bad=1
  fi

  if ! grep -qE "^[[:space:]]*add_header[[:space:]]+X-Content-Type-Options[[:space:]]+nosniff[[:space:]]+always;" <<< "$conf"; then
    fail "nginx does not send 'X-Content-Type-Options nosniff always' (the bundled templates do) (#1073)"
    bad=1
  fi

  # Referrer-Policy goes through a map so Django's own (possibly stricter,
  # e.g. the password-reset redirect's no-referrer) value is never overridden:
  # nginx adds same-origin only when the upstream sent none (#1531).
  if ! grep -qE '^[[:space:]]*add_header[[:space:]]+Referrer-Policy[[:space:]]+\$visiban_referrer_policy[[:space:]]+always;' <<< "$conf"; then
    fail "nginx does not send 'Referrer-Policy \$visiban_referrer_policy always' (the bundled templates do) (#1531)"
    bad=1
  fi
  if ! tr -s '[:space:]' ' ' <<< "$conf" | grep >/dev/null -E 'map \$upstream_http_referrer_policy \$visiban_referrer_policy \{ default ""; "" "same-origin"; \}'; then
    fail "nginx lacks the Referrer-Policy fallback map (empty when Django set one, same-origin otherwise) (#1531)"
    bad=1
  fi

  # The policy value of an add_header line, or empty. `|| true`: grep exits 1
  # on no match and set -e/pipefail would otherwise kill the script before the
  # explicit FAIL below can print.
  local csp_re='^[[:space:]]*add_header[[:space:]]+Content-Security-Policy[[:space:]]'
  local csp tpl tpl_csp
  csp="$(grep -E "$csp_re" <<< "$conf" | first_line || true)"
  if [ -z "$csp" ]; then
    fail "nginx sends no Content-Security-Policy header"
    bad=1
  else
    if ! grep -qE '"[[:space:]]+always;[[:space:]]*$' <<< "$csp"; then
      fail "nginx Content-Security-Policy is not sent with 'always'"
      bad=1
    fi
    # Compare the WHOLE policy against the bundled template, normalizing only
    # the connect-src host list (the templated part), so any other drift —
    # a widened img-src or style-src included — fails.
    tpl="$(dirname "${BASH_SOURCE[0]}")/../nginx/app.conf.template"
    tpl_csp="$(grep -E 'add_header[[:space:]]+Content-Security-Policy' "$tpl" 2>/dev/null | first_line | sed -E 's/.*"([^"]*)".*/\1/' || true)"
    if [ -z "$tpl_csp" ]; then
      echo "  - skipped: nginx/app.conf.template not found; CSP parity not compared" >&2
    else
      local norm_chart norm_tpl
      norm_chart="$(sed -E 's/.*"([^"]*)".*/\1/; s/connect-src[^;]*/connect-src X/' <<< "$csp")"
      norm_tpl="$(sed -E 's/connect-src[^;]*/connect-src X/' <<< "$tpl_csp")"
      if [ "$norm_chart" != "$norm_tpl" ]; then
        fail "chart CSP differs from nginx/app.conf.template (ignoring connect-src hosts): chart='$norm_chart' template='$norm_tpl'"
        bad=1
      fi
    fi
  fi
  # No location may declare its own add_header (inheritance drop).
  if location_declares_add_header <<< "$conf"; then
    fail "a nginx location declares its own add_header — it drops the server-level security headers"
    bad=1
  fi

  # connect-src per ingress variant: host unset / ingress off -> 'self' only;
  # TLS on -> wss:// only; TLS off -> ws:// and wss:// (upstream terminator).
  local variant args want got h="csp-check.visiban.local" out
  for variant in "tls-off|--set ingress.host=$h|ws://$h ws://$h:* wss://$h wss://$h:*" \
                 "tls-on|--set ingress.host=$h --set ingress.tls.enabled=true|wss://$h wss://$h:*" \
                 "no-host|--set ingress.host=|" \
                 "ingress-off|--set ingress.enabled=false --set ingress.host=$h|"; do
    args="$(cut -d'|' -f2 <<< "$variant")"
    want="connect-src 'self'$(cut -d'|' -f3 <<< "$variant" | sed -E 's/^(.)/ \1/')"
    out="$RUN_TMP/csp-variant.yaml"
    # shellcheck disable=SC2086
    if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" $args > "$out" 2>/dev/null; then
      fail "CSP variant '${variant%%|*}' does not render"
      bad=1
      continue
    fi
    got="$(yq 'select(.kind == "ConfigMap" and (.metadata.name | test("nginx$"))) | .data."nginx.conf"' "$out" \
           | grep -E "$csp_re" | grep -oE "connect-src[^;]*" | first_line || true)"
    if [ "$got" != "$want" ]; then
      fail "CSP variant '${variant%%|*}': expected '$want', got '$got'"
      bad=1
    fi
  done
  [ "$bad" -eq 0 ] && pass "nginx sends X-Frame-Options DENY, X-Content-Type-Options nosniff and a CSP identical to the bundled template (connect-src host list aside), with the right connect-src per ingress variant"
  return 0
}

# ---------------------------------------------------------------------------
# The frontend image's own default config sends the same headers (#1994).
# ---------------------------------------------------------------------------
# frontend/nginx.default.conf is what both frontend Dockerfiles install as the
# image's conf.d/default.conf. Compare its X-Frame-Options, X-Content-Type-Options
# and Content-Security-Policy lines against nginx/app-http.conf.template. The
# template's connect-src host list is templated (${DOMAIN}), so it is normalized
# on both sides; every other directive must match exactly.
check_frontend_image_headers() {
  section "Frontend image default config matches the bundled template headers (#1994)"

  local root img tpl bad=0 h
  # IMAGE_CHECK_ROOT lets --self-test point this at a damaged throwaway tree.
  root="${IMAGE_CHECK_ROOT:-$(dirname "${BASH_SOURCE[0]}")/..}"
  img="$root/frontend/nginx.default.conf"
  tpl="$root/nginx/app-http.conf.template"
  if [ ! -f "$img" ] || [ ! -f "$tpl" ]; then
    fail "frontend/nginx.default.conf or nginx/app-http.conf.template not found — cannot compare headers"
    return
  fi

  # One normalized line per header: name + quoted value (connect-src hosts
  # collapsed), whitespace squeezed.
  norm() {
    grep -E "^[[:space:]]*add_header[[:space:]]+$2[[:space:]]" "$1" | first_line \
      | sed -E 's/"//g; s/connect-src[^;]*/connect-src X/; s/\$visiban_referrer_policy/same-origin/; s/[[:space:]]+/ /g; s/^ //' || true
  }
  for h in X-Frame-Options X-Content-Type-Options Referrer-Policy Content-Security-Policy; do
    local a b
    a="$(norm "$img" "$h")"
    b="$(norm "$tpl" "$h")"
    if [ -z "$a" ]; then
      fail "frontend/nginx.default.conf sends no $h (the bundled template does)"
      bad=1
    elif [ "$a" != "$b" ]; then
      fail "frontend/nginx.default.conf $h differs from nginx/app-http.conf.template: image='$a' template='$b'"
      bad=1
    fi
  done
  if location_declares_add_header < "$img"; then
    fail "a location in frontend/nginx.default.conf declares its own add_header — it drops the server-level headers"
    bad=1
  fi
  for h in frontend/Dockerfile frontend/Dockerfile.prod; do
    if ! grep -qE '^COPY[[:space:]]+nginx\.default\.conf[[:space:]]+/etc/nginx/conf\.d/default\.conf' "$root/$h"; then
      fail "$h does not install frontend/nginx.default.conf as conf.d/default.conf"
      bad=1
    fi
  done
  [ "$bad" -eq 0 ] && pass "frontend image default config sends the bundled template's headers, and both Dockerfiles install it"
  return 0
}

# ---------------------------------------------------------------------------
# 5. Probe paths must be routes the backend actually serves.
# ---------------------------------------------------------------------------
# A renamed health URL makes every backend pod fail its readiness gate: the
# rollout hangs until progressDeadlineSeconds and the chart says nothing useful.
# Not fixture-covered — the assertion is a grep against the real urls.py, and a
# fixture would have to fake that file, testing the fake rather than the rule.
check_probe_paths() {
  section "5. Probe paths exist in backend/visiban/urls.py"

  local urls="$REPO_ROOT/backend/visiban/urls.py"
  if [ ! -f "$urls" ]; then
    fail "cannot find $urls"
    return
  fi

  local paths
  paths="$(doc Deployment 'backend$' \
    | yq '[.spec.template.spec.containers[].livenessProbe.httpGet.path,
           .spec.template.spec.containers[].readinessProbe.httpGet.path] | unique | .[]')"

  if [ -z "$paths" ]; then
    fail "backend Deployment declares no HTTP probes"
    return
  fi

  local bad=0
  while IFS= read -r p; do
    [ -z "$p" ] || [ "$p" = "null" ] && continue
    # urls.py declares routes without the leading slash.
    local route="${p#/}"
    if ! grep -qF "\"$route\"" "$urls"; then
      fail "probe path '$p' has no matching route in urls.py — every pod would fail its gate and the rollout would hang"
      bad=1
    fi
  done <<< "$paths"
  [ "$bad" -eq 0 ] && pass "all probe paths resolve to declared routes"

  # The helm test hook's readiness steps must require "status":"ok" (#1465):
  # since 1.3 a Valkey outage answers 200 {"status":"degraded"}, so a check on
  # the status code alone would pass a release whose Valkey URL is wrong.
  local test_script
  test_script="$(doc Pod 'api-connection' | yq '.spec.containers[0].command[2]')"
  if [ -z "$test_script" ] || [ "$test_script" = "null" ]; then
    fail "the helm test hook (api-connection) did not render a probe script"
  elif ! grep -qF "\"status\":\"ok\"" <<< "$test_script" \
      || grep -E '^[[:space:]]*probe "[^"]*" "[^"]*/api/health/readiness/' <<< "$test_script" >/dev/null; then
    fail "the helm test hook checks readiness by status code alone; it must require {\"status\":\"ok\"} (a degraded Valkey answers 200)"
  else
    pass "the helm test hook's readiness steps require {\"status\":\"ok\"}, not just 200"
  fi
}

# ---------------------------------------------------------------------------
# 6. Transport limits must clear the application's own upload cap.
# ---------------------------------------------------------------------------
# If nginx or the ingress caps the body BELOW the app cap, an over-size upload
# dies at the edge with a bare 413 and Django never sees the request — so the
# user gets no message naming the real limit, and the app's own, friendlier
# rejection is unreachable. Both limits are derived from
# backend.settings.maxUploadSizeBytes; this proves the derivation still holds
# after any values-file tidy-up, which is exactly how such a limit regresses.
check_transport_limits() {
  section "6. Transport limits clear the application upload cap"

  local app_bytes app_mb nginx_mb ingress_mb conf
  app_bytes="$(doc Deployment 'backend$' \
    | yq '.spec.template.spec.containers[].env[] | select(.name == "MAX_UPLOAD_SIZE_BYTES") | .value' \
    | tr -d '"' | first_line)"
  if [ -z "$app_bytes" ] || [ "$app_bytes" = "null" ]; then
    fail "MAX_UPLOAD_SIZE_BYTES is not wired — the app cap is invisible to the chart and the transport limits cannot be checked against it"
    return
  fi
  # The Trello import cap (IMPORT_MAX_SIZE_BYTES, #456; VISIBAN_IMPORT_MAX_SIZE
  # before #1873) is usually the larger
  # of the two app caps; the transport limits must clear whichever is bigger.
  local import_bytes
  import_bytes="$(doc Deployment 'backend$' \
    | yq '.spec.template.spec.containers[].env[] | select(.name == "IMPORT_MAX_SIZE_BYTES") | .value' \
    | tr -d '"' | first_line)"
  if [ -z "$import_bytes" ] || [ "$import_bytes" = "null" ]; then
    fail "IMPORT_MAX_SIZE_BYTES is not wired — the Trello import cap is invisible to the chart"
    return
  fi
  if [ "$import_bytes" -gt "$app_bytes" ]; then
    app_bytes="$import_bytes"
  fi
  app_mb=$(( (app_bytes + 1048575) / 1048576 ))

  conf="$(doc ConfigMap 'nginx$' | yq '.data."nginx.conf"')"
  nginx_mb="$(grep -oE 'client_max_body_size[[:space:]]+[0-9]+[Mm]' <<< "$conf" | grep -oE '[0-9]+' | first_line || true)"
  if [ -z "$nginx_mb" ]; then
    fail "nginx declares no client_max_body_size — it inherits the 1m default and 413s every upload above 1 MB against a ${app_mb} MB app cap"
  elif [ "$nginx_mb" -lt "$app_mb" ]; then
    fail "nginx client_max_body_size is ${nginx_mb}M but the app accepts ${app_mb} MB — uploads between the two die at the edge with a bare 413"
  else
    pass "nginx client_max_body_size ${nginx_mb}M clears the ${app_mb} MB app cap"
  fi

  ingress_mb="$(doc Ingress '.' | yq '.metadata.annotations."nginx.ingress.kubernetes.io/proxy-body-size" // ""' | grep -oE '[0-9]+' | first_line || true)"
  if [ -z "$ingress_mb" ]; then
    fail "ingress declares no proxy-body-size annotation — ingress-nginx defaults to 1m, and /api reaches the app through the ingress on a default install"
  elif [ "$ingress_mb" -lt "$app_mb" ]; then
    fail "ingress proxy-body-size is ${ingress_mb}m but the app accepts ${app_mb} MB"
  else
    pass "ingress proxy-body-size ${ingress_mb}m clears the ${app_mb} MB app cap"
  fi

  # Where nginx stores bodies in transit is bounded, and holds several imports.
  local cache_limit
  cache_limit="$(doc Deployment 'frontend$' \
    | yq '.spec.template.spec.volumes[] | select(.name == "cache") | .emptyDir.sizeLimit // ""' | first_line)"
  if [ "$cache_limit" = "4Gi" ]; then
    pass "the frontend cache emptyDir has sizeLimit 4Gi"
  else
    fail "the frontend cache emptyDir has sizeLimit '${cache_limit}', want the 4Gi default -- uploads in transit could fill the node's disk"
  fi
}

# ---------------------------------------------------------------------------
# 7. Every workload that opens a datastore connection is in the allow-list.
# ---------------------------------------------------------------------------
# The NetworkPolicies name their allowed clients by `app.kubernetes.io/component`,
# so ADDING a template that talks to PostgreSQL or Valkey breaks isolation
# without touching networkpolicy.yaml. That is precisely how the migrate Job was
# omitted before #1116: on kind's default kindnetd the policies are admitted and
# ignored, so it passed every gate, and on Calico the migrate hook hung. (That
# Job is gone as of #1117 — migrations run as an init container of the backend
# pod, so they are covered by `backend` — but the omission shape it demonstrates
# is exactly what this section exists to catch for the NEXT such template.)
#
# Not fixture-covered: the assertion is a set comparison over the real chart's
# rendered workloads, and a fixture chart would have its own workload set —
# proving the fixture's arithmetic rather than the chart's coverage. The runtime
# proof is scripts/helm-netpol-drill.sh, which asserts behavior on Calico.
#
# `frontend` is deliberately NOT a datastore client: it is nginx, it holds no
# database connection, and listing it would widen the policy for nothing.
# `frontend` is nginx: it holds no database connection, and listing it would
# widen the policy for nothing. `test` is the `helm test` probe, which talks to
# the backend Service and never to a datastore. `postgresql` and `valkey` are the
# chart's own StatefulSets (#1200 moved Valkey off the Bitnami subchart and onto
# this chart's labels) — they are the datastores these policies protect, not
# clients of them.
NON_DATASTORE_COMPONENTS=(frontend test postgresql valkey)

check_netpol_coverage() {
  section "7. NetworkPolicy datastore allow-list covers every datastore client"

  local allowed components
  allowed="$(yq 'select(.kind == "NetworkPolicy" and (.metadata.name | test("allow-backend-postgresql$")))
                 | [.spec.ingress[].from[].podSelector.matchLabels."app.kubernetes.io/component"] | .[]' "$RENDERED" | sort -u)"

  if [ -z "$allowed" ]; then
    fail "the PostgreSQL NetworkPolicy allows no component at all — every client is denied"
    return
  fi

  # Every distinct component VISIBAN renders as a workload, from the POD template
  # labels — which is what a NetworkPolicy selects on, not the object's own
  # labels. Scoped by app.kubernetes.io/name to Visiban's own workloads; the
  # bundled PostgreSQL and Valkey carry that name too and are excluded through
  # NON_DATASTORE_COMPONENTS, because they are the datastores being protected.
  local own_name
  own_name="$(doc Deployment 'backend$' | yq '.spec.template.metadata.labels."app.kubernetes.io/name"')"
  # A CronJob's pod template is one level deeper (.spec.jobTemplate.spec.template);
  # normalize it to the same path so the scheduled jobs (#1157) are covered.
  components="$(yq "select(.kind == \"Deployment\" or .kind == \"Job\" or .kind == \"StatefulSet\" or .kind == \"CronJob\")
                    | (select(.kind == \"CronJob\") | .spec.jobTemplate.spec.template) // .spec.template
                    | select(.metadata.labels.\"app.kubernetes.io/name\" == \"$own_name\")
                    | .metadata.labels.\"app.kubernetes.io/component\"" "$RENDERED" \
                 | grep -vFx -e 'null' -e '---' | sort -u)"

  local bad=0
  while IFS= read -r c; do
    [ -z "$c" ] && continue
    local skip=0
    for known in "${NON_DATASTORE_COMPONENTS[@]}"; do
      [ "$c" = "$known" ] && skip=1
    done
    [ "$skip" -eq 1 ] && continue
    if ! grep -qFx -- "$c" <<< "$allowed"; then
      fail "workload component '$c' is neither in the datastore allow-list nor in NON_DATASTORE_COMPONENTS — if it opens a database connection it is denied on an enforcing CNI; if it does not, add it to the exclusion list in this script and say why"
      bad=1
    fi
  done <<< "$components"
  [ "$bad" -eq 0 ] && pass "every datastore-client component is allowed: $(tr '\n' ' ' <<< "$allowed")"

  # Valkey's allow-list must match PostgreSQL's — the backend pod holds
  # connections to each, and a policy pair that disagrees is a deploy that
  # half-works.
  local valkey_allowed
  valkey_allowed="$(yq 'select(.kind == "NetworkPolicy" and (.metadata.name | test("allow-backend-valkey$")))
                        | [.spec.ingress[].from[].podSelector.matchLabels."app.kubernetes.io/component"] | .[]' "$RENDERED" | sort -u)"
  if [ "$valkey_allowed" != "$allowed" ]; then
    fail "the Valkey and PostgreSQL allow-lists differ (valkey: $(tr '\n' ' ' <<< "$valkey_allowed"); postgresql: $(tr '\n' ' ' <<< "$allowed"))"
  else
    pass "Valkey and PostgreSQL allow-lists agree"
  fi
}

# ---------------------------------------------------------------------------
# 8. Every `manage.py <command>` the chart invokes must exist.
# ---------------------------------------------------------------------------
# The chart runs three Django management commands across the backend pod's init
# containers and its app container. One is built into Django; the other two,
# `migrate_with_lock` (#1117) and `ensure_site_admin`, are Visiban's own.
# Renaming or moving either crash-loops an init container on EVERY deploy — no
# pod ever reaches Ready — and nothing else in this repo connects the chart's
# string literal to the command that has to answer it. The command name is not in
# any Python import graph, so a rename tool will not catch it either.
check_manage_commands() {
  section "8. manage.py commands named by the chart exist"

  # Django's own; not shipped under backend/*/management/commands/.
  local builtin="migrate collectstatic makemigrations shell dbshell createsuperuser clearsessions"

  local invoked bad=0 count=0
  # Read from the RENDER, not from the template source. Every other section
  # here asserts against rendered manifests, and a section that reads the chart
  # directory instead cannot be exercised by the self-test at all — its fixture
  # damages a copy while the check keeps reading the original. (This one did,
  # and reported a clean pass on a deliberately broken chart.)
  # Join each command array to one line before matching: yq emits short arrays
  # in flow style (["python", "manage.py", "migrate"]) and long ones as block
  # sequences, so any line-oriented match handles only half the render.
  invoked="$(yq '.. | select(has("command")) | .command | join(" ")' "$RENDERED" \
            | sed -n 's/.*manage\.py \([a-z_][a-z_]*\).*/\1/p' | sort -u)"

  if [ -z "$invoked" ]; then
    fail "the chart invokes no manage.py command at all — migrations and the admin bootstrap would never run"
    return
  fi

  while IFS= read -r cmd; do
    [ -z "$cmd" ] && continue
    count=$((count + 1))
    case " $builtin " in *" $cmd "*) continue ;; esac
    if ! find "$REPO_ROOT/backend" -path "*/management/commands/$cmd.py" -print -quit | grep >/dev/null .; then
      fail "chart runs 'manage.py $cmd' but no management command by that name exists under backend/ — the init container crash-loops on every deploy"
      bad=1
    fi
  done <<< "$invoked"
  [ "$bad" -eq 0 ] && pass "all $count invoked manage.py commands resolve"
}

# ---------------------------------------------------------------------------
# 9. Public demo mode (#1180): off means absent, on means one coherent shape.
# ---------------------------------------------------------------------------
# Three renders:
#
#   a) the main render (demo OFF, the default): NOTHING demo-shaped may appear —
#      no demo-seed workload, no DEMO_* env, no demo Secret or egress policy.
#      "helm upgrade on an existing release changes nothing" is this assertion.
#   b) values-demo.yaml: sections 1, 3, 7 and 8 re-run against it (so the seed
#      hook and reset CronJob are held to the same hook, env, NetworkPolicy and
#      manage.py contracts as everything else), plus the demo invariants:
#        - DEMO_MODE=true reaches the backend (TruePPM #3932: a chart that
#          rendered demo mode and set the variable nowhere);
#        - the countdown's DEMO_RESET_SCHEDULE IS the CronJob's schedule, and the
#          CronJob runs in UTC, Forbid, like the countdown assumes;
#        - the seed hook and the reset run the identical pod spec, and that spec
#          is the whole-database reset command;
#        - demo passwords reach pods only through secretKeyRef;
#        - the egress policy selects exactly the datastore clients and opens
#          nothing outside the cluster (no ipBlock);
#        - the `helm test` fence probe exists and goes through the frontend.
#   c) values-demo.yaml with demo.reset.enabled=false: no reset CronJob, and
#      DEMO_RESET_SCHEDULE rendered EMPTY so the login page promises nothing.
render_demo() {
  local out="$1"; shift
  local args=()
  while IFS= read -r a; do
    # `--set-json demo.loginHint=null` is applied BEFORE --set-string, so the
    # base password below would then be set on a nil map and Helm would fail to
    # parse the flags — for the wrong reason. Drop it for that one case.
    if [[ "$a" == demo.loginHint.password=* && " $* " == *"demo.loginHint=null"* ]]; then
      unset 'args[${#args[@]}-1]'
      continue
    fi
    args+=("$a")
  done < <(demo_args "$CHART_UNDER_TEST")
  helm template "$RELEASE" "$CHART_UNDER_TEST" "${args[@]}" "$@" > "$out" 2>"$RUN_TMP/helm-demo-render-err.txt"
}

check_demo_mode() {
  section "9. Public demo mode: absent by default, coherent when on (#1180)"

  # (a) demo off
  local leaks
  leaks="$(yq '[select(.metadata.labels."app.kubernetes.io/component" == "demo-seed"
                       or (.kind == "Secret" and (.metadata.name | test("-demo$")))
                       or (.kind == "NetworkPolicy" and (.metadata.name | test("demo-egress$")))
                       or (.kind == "Pod" and (.metadata.name | test("demo-read-only$"))))
                | .kind + "/" + .metadata.name] | .[]' "$RENDERED" | grep -vE '^(---)?$' || true)"
  if [ -n "$leaks" ]; then
    fail "demo objects render with demo.enabled=false: $(tr '\n' ' ' <<< "$leaks")— an upgrade of an existing release would create them"
  else
    pass "demo.enabled=false renders no demo object"
  fi
  if yq '.. | select(tag == "!!map") | select(has("name") and (has("value") or has("valueFrom"))) | .name' "$RENDERED" \
       | grep >/dev/null -E '^DEMO_[A-Z_]+$'; then
    fail "DEMO_* env renders with demo off — the default render must be unchanged (#1180)"
  else
    pass "no DEMO_* env in the default render"
  fi

  # (b) demo on
  local demo_rendered saved="$RENDERED"
  demo_rendered="$(mktemp)"
  if ! render_demo "$demo_rendered"; then
    fail "values-demo.yaml (with its secrets supplied) does not render: $(head -3 "$RUN_TMP/helm-demo-render-err.txt")"
    rm -f "$demo_rendered"; return
  fi
  RENDERED="$demo_rendered"
  echo "  (re-running sections 1, 3, 7 and 8 against the demo render)"
  check_migrate_placement
  check_env_contract
  check_netpol_coverage
  check_manage_commands
  section "9. Public demo mode (continued)"

  local backend_env
  backend_env="$(doc Deployment 'backend$' | yq '.spec.template.spec.containers[0].env')"
  if [ "$(yq '.[] | select(.name == "DEMO_MODE") | .value' <<< "$backend_env")" != "true" ]; then
    fail "the backend container does not get DEMO_MODE=true in demo mode — the write fence is OFF while the login page publishes a credential"
  else
    pass "DEMO_MODE=true reaches the backend container"
  fi

  # The login page publishes DEMO_LOGIN_PASSWORD from the backend pod, so a
  # rotated demo.loginHint.password must replace that pod — otherwise the page
  # advertises the old password while the seed sets the new one.
  if [ -z "$(doc Deployment 'backend$' | yq '.spec.template.metadata.annotations."checksum/demo-secret" // ""')" ]; then
    fail "the backend pod template carries no checksum/demo-secret — rotating the published password would not roll the pods, and the login page would keep showing the old one"
  else
    pass "the demo Secret is checksummed into the backend pod template"
  fi

  local countdown cron tz policy
  countdown="$(yq '.[] | select(.name == "DEMO_RESET_SCHEDULE") | .value' <<< "$backend_env")"
  cron="$(yq 'select(.kind == "CronJob" and (.metadata.name | test("demo-reset$"))) | .spec.schedule' "$RENDERED")"
  tz="$(yq 'select(.kind == "CronJob" and (.metadata.name | test("demo-reset$"))) | .spec.timeZone' "$RENDERED")"
  policy="$(yq 'select(.kind == "CronJob" and (.metadata.name | test("demo-reset$"))) | .spec.concurrencyPolicy' "$RENDERED")"
  if [ -z "$cron" ]; then
    fail "no demo reset CronJob renders with demo.reset.enabled=true"
  elif [ "$countdown" != "$cron" ]; then
    fail "the backend's DEMO_RESET_SCHEDULE ('$countdown') differs from the reset CronJob's schedule ('$cron') — visitors would be shown a countdown to a reset that does not happen then (TruePPM ADR-1197 D9)"
  else
    pass "DEMO_RESET_SCHEDULE and the reset CronJob share one schedule ('$cron')"
  fi
  if [ -n "$cron" ] && { [ "$tz" != "Etc/UTC" ] || [ "$policy" != "Forbid" ]; }; then
    fail "the reset CronJob runs with timeZone '$tz' / concurrencyPolicy '$policy'; it must be Etc/UTC (the backend computes the countdown in UTC) and Forbid (two overlapping wipes delete each other's rows)"
  elif [ -n "$cron" ]; then
    pass "the reset CronJob runs in Etc/UTC with concurrencyPolicy Forbid"
  fi

  local seed_spec reset_spec
  seed_spec="$(yq 'select(.kind == "Job" and (.metadata.name | test("demo-seed$"))) | .spec.template.spec' "$RENDERED")"
  reset_spec="$(yq 'select(.kind == "CronJob" and (.metadata.name | test("demo-reset$"))) | .spec.jobTemplate.spec.template.spec' "$RENDERED")"
  if [ -z "$seed_spec" ] || [ "$seed_spec" = "null" ]; then
    fail "no demo seed hook Job renders in demo mode"
  elif [ "$seed_spec" != "$reset_spec" ]; then
    fail "the reset CronJob's pod spec differs from the seed hook's — the reset must be exactly the install-time seed, or the published login can end up pointing at an account the reset did not re-password"
  else
    pass "the seed hook and the reset CronJob run the identical pod spec"
  fi
  if ! yq '.containers[0].command | join(" ")' <<< "$seed_spec" | grep >/dev/null 'manage.py seed_demo_data .*--demo-site.*--reset-database'; then
    fail "the demo seed does not run 'seed_demo_data ... --demo-site --reset-database' — without the database reset, sessions and visitor leftovers survive the reset"
  else
    pass "the seed/reset command is the whole-database demo reset"
  fi

  local literal
  literal="$(yq '.. | select(tag == "!!map") | select(has("name") and has("value")) | select(.name | test("^DEMO_.*PASSWORD$")) | .name' "$RENDERED" | grep -vE '^(---)?$' || true)"
  if [ -n "$literal" ]; then
    fail "demo password(s) rendered as literal env values: $(sort -u <<< "$literal" | tr '\n' ' ')— they must come from the demo Secret"
  else
    pass "every DEMO_*PASSWORD reaches its pod through a secretKeyRef"
  fi

  local egress selected allowed
  egress="$(yq 'select(.kind == "NetworkPolicy" and (.metadata.name | test("demo-egress$")))' "$RENDERED")"
  if [ -z "$egress" ]; then
    fail "no demo egress NetworkPolicy renders in demo mode (TruePPM ADR-1197 D7)"
  else
    selected="$(yq '.spec.podSelector.matchExpressions[] | select(.key == "app.kubernetes.io/component") | .values[]' <<< "$egress" | sort -u)"
    allowed="$(yq 'select(.kind == "NetworkPolicy" and (.metadata.name | test("allow-backend-postgresql$")))
                   | [.spec.ingress[].from[].podSelector.matchLabels."app.kubernetes.io/component"] | .[]' "$RENDERED" | sort -u)"
    if [ "$(yq '.spec.policyTypes | join(",")' <<< "$egress")" != "Egress" ]; then
      fail "the demo egress policy does not declare policyTypes [Egress]"
    elif [ "$selected" != "$allowed" ]; then
      fail "the demo egress policy selects ($(tr '\n' ' ' <<< "$selected")) but the datastore clients are ($(tr '\n' ' ' <<< "$allowed")) — a datastore client outside it keeps unrestricted egress"
    elif yq '.. | select(tag == "!!map") | select(has("ipBlock"))' <<< "$egress" | grep >/dev/null .; then
      fail "the demo egress policy contains an ipBlock — it may only allow DNS and the release's own datastores"
    else
      pass "the demo egress policy covers every datastore client and opens nothing outside the cluster"
    fi
  fi

  local probe_target
  probe_target="$(yq 'select(.kind == "Pod" and (.metadata.name | test("demo-read-only$"))) | .spec.containers[0].env[] | select(.name == "FRONTEND") | .value' "$RENDERED")"
  local frontend_svc
  frontend_svc="$(yq 'select(.kind == "Service" and (.metadata.name | test("frontend$"))) | .metadata.name' "$RENDERED" | first_line)"
  if [ -z "$probe_target" ]; then
    fail "no demo-read-only helm test renders in demo mode — nothing proves the fence after a deploy"
  elif [[ "$probe_target" != "http://${frontend_svc}:"* ]]; then
    fail "the demo helm test targets '$probe_target', not the frontend Service '$frontend_svc' — it must cross the nginx a visitor's request crosses"
  else
    pass "the demo helm test goes through the frontend Service"
  fi

  # (c) reset disabled
  local off_rendered
  off_rendered="$(mktemp)"
  if render_demo "$off_rendered" --set demo.reset.enabled=false; then
    local off_sched off_cron
    off_sched="$(yq 'select(.kind == "Deployment" and (.metadata.name | test("backend$"))) | .spec.template.spec.containers[0].env[] | select(.name == "DEMO_RESET_SCHEDULE") | .value' "$off_rendered")"
    off_cron="$(yq 'select(.kind == "CronJob" and (.metadata.name | test("demo-reset$"))) | .metadata.name' "$off_rendered")"
    if [ -n "$off_cron" ]; then
      fail "demo.reset.enabled=false still renders the reset CronJob '$off_cron'"
    elif [ -n "$off_sched" ]; then
      fail "demo.reset.enabled=false renders DEMO_RESET_SCHEDULE='$off_sched' — the login page would promise a reset that never runs"
    else
      pass "demo.reset.enabled=false: no CronJob, DEMO_RESET_SCHEDULE rendered empty"
    fi
  else
    fail "values-demo.yaml with demo.reset.enabled=false does not render: $(head -3 "$RUN_TMP/helm-demo-render-err.txt")"
  fi

  RENDERED="$saved"
  rm -f "$demo_rendered" "$off_rendered"
}

# ---------------------------------------------------------------------------
# 10. The demo render guards fail closed (#1180).
# ---------------------------------------------------------------------------
# templates/_validate.tpl refuses demo values that would publish a credential
# on a writable instance, or give a public demo a path out (SSO, SMTP, a media
# PVC, no egress policy). A guard that stopped firing looks exactly like one
# that never fires, so each is asserted: the render must FAIL, and fail with
# its own message — a render that fails for an unrelated reason would otherwise
# pass for the wrong one. The positive control is section 9's demo render.
# Each case: name|message the render must fail with|helm flag[|helm flag...],
# each flag one `--flag=value` token. The demo's secrets arrive as --set-string,
# which Helm applies AFTER every --set, so a case that overrides one of them
# must use --set-string (or --set-json, applied later still) to win.
DEMO_GUARD_CASES=(
  "loginHint set while demo.enabled is false|demo.loginHint is set but demo.enabled is false|--set=demo.enabled=false"
  "loginHint.password missing|are not both set|--set-string=demo.loginHint.password="
  "loginHint.username missing|are not both set|--set-string=demo.loginHint.username="
  "loginHint null|are not both set|--set-json=demo.loginHint=null"
  "username outside the charset|demo.loginHint.username may contain only|--set-string=demo.loginHint.username=vis\"itor"
  "username collides with a seeded account|must not be admin, maya or jordan|--set-string=demo.loginHint.username=Admin"
  "password with a quote|demo.loginHint.password must be 8-128|--set-string=demo.loginHint.password=has\"quote1"
  "password too short|demo.loginHint.password must be 8-128|--set-string=demo.loginHint.password=short"
  "admin password missing|demo.adminPassword is required|--set-string=demo.adminPassword="
  "member password missing|demo.memberPassword is required|--set-string=demo.memberPassword="
  "admin password equals the published one|must differ from demo.loginHint.password|--set-string=demo.adminPassword=structure-check-visitor-pw"
  "OIDC configured|an SSO/OAuth provider is configured|--set=backend.oauth.oidc.serverUrl=https://idp.example.test"
  "GitHub OAuth configured|an SSO/OAuth provider is configured|--set=backend.oauth.github.clientId=abc"
  "SMTP backend|real SMTP is configured|--set=backend.email.backend=smtp"
  "SMTP host|real SMTP is configured|--set=backend.email.host=smtp.example.test|--set=backend.email.fromAddress=noreply@visiban.test"
  "media PVC writable|backend.mediaPersistence.enabled is true|--set=backend.mediaPersistence.enabled=true"
  "DEBUG on|backend.settings.debug is|--set-string=backend.settings.debug=true"
  "DEBUG on via a non-'true' truthy string|backend.settings.debug is|--set-string=backend.settings.debug=yes"
  "DEBUG on via a nonzero integer string|backend.settings.debug is|--set-string=backend.settings.debug=2"
  "DEBUG on via a negative integer string|backend.settings.debug is|--set-string=backend.settings.debug=-1"
  "DEBUG on via a padded truthy string|backend.settings.debug is|--set-string=backend.settings.debug= yes "
  "NetworkPolicy off|networkPolicy.enabled is false|--set=networkPolicy.enabled=false"
  "external database|postgresql.enabled and/or valkey.enabled is false|--set=valkey.enabled=false"
  "numProxies unset|backend.settings.numProxies is not set|--set-json=backend.settings.numProxies=null"
  "numProxies zero|backend.settings.numProxies is less than 1|--set=backend.settings.numProxies=0"
  "reset schedule the backend cannot evaluate|demo.reset.schedule must be a minute/hour cron|--set-string=demo.reset.schedule=0 0 1 * *"
  "malformed user throttle rate|demo.throttle.userRate must look like|--set=demo.throttle.userRate=lots"
  "unsafe-allowedHosts opt-in (#1360)|backend.settings.allowUnsafeHosts is true|--set=backend.settings.allowUnsafeHosts=true"
  "object storage (#1466)|backend.objectStorage.enabled cannot be used with demo.enabled|--set=backend.objectStorage.enabled=true|--set=backend.objectStorage.bucket=drill|--set=backend.objectStorage.region=us-east-1"
)

check_demo_guards() {
  section "10. Demo render guards fail closed (#1180)"
  local case_ name expect out bad=0
  out="$(mktemp)"
  for case_ in "${DEMO_GUARD_CASES[@]}"; do
    local fields=()
    IFS='|' read -r -a fields <<< "$case_"
    name="${fields[0]}"
    expect="${fields[1]}"
    local flags=("${fields[@]:2}")
    if render_demo "$out" "${flags[@]}"; then
      fail "demo guard '$name' did not fire: the render SUCCEEDED with ${flags[*]}"
      bad=1
    elif ! grep -qF -- "$expect" "$RUN_TMP/helm-demo-render-err.txt"; then
      fail "demo guard '$name' failed the render, but not with its own message ('$expect'): $(head -2 "$RUN_TMP/helm-demo-render-err.txt" | tr '\n' ' ')"
      bad=1
    fi
  done
  rm -f "$out"
  [ "$bad" -eq 0 ] && pass "all ${#DEMO_GUARD_CASES[@]} demo guards refuse their render, each with its own message"
}

# ---------------------------------------------------------------------------
# 11. Every rendered image carries a pinned tag (#1200).
# ---------------------------------------------------------------------------
# The Helm-side twin of scripts/check-compose-image-pins.sh. The bundled Valkey
# ran the Bitnami subchart's default `bitnami/valkey:latest` on main: every
# install and every pod reschedule pulled whatever `latest` meant that day
# (Valkey 9.x on 2026-09-27, while Compose pinned 8), with no diff and no
# pipeline event. Nothing caught it because the tag was never in this repo — it
# came from a subchart default — so the assertion is on the RENDER, not on
# values.yaml.
#
# A reference is pinned when it carries a digest, or a tag other than `latest`
# after the last `/` (so `registry:5000/img` is untagged, not tagged `5000/img`).
# Checked on three renders: the chart's plain defaults (the quick-start path),
# the main render above (every optional workload on), and values-demo.yaml.
#
# Also asserted here: the bundled-Valkey render guards (_validate.tpl,
# visiban.valkeyGuards). Until chart 0.5.0 the `valkey` block configured the
# Bitnami subchart, so an existing values file can still ask for replicas, a
# password or a Bitnami image; each must fail the render, not be ignored.
# name|message the render must fail with|helm flag[|helm flag...]
VALKEY_GUARD_CASES=(
  "replication architecture|the bundled Valkey is standalone only|--set=valkey.architecture=replication"
  "auth enabled without a password source (#1211)|no password source is set|--set=valkey.auth.enabled=true"
  "auth with both password and existingSecret (#1211)|are both set|--set=valkey.auth.enabled=true|--set=valkey.auth.password=x|--set=valkey.auth.existingSecret=y"
  "non-Docker-Hub registry key|valkey.image.registry is|--set=valkey.image.registry=quay.io"
  "Bitnami repository|a Bitnami image|--set=valkey.image.repository=bitnamilegacy/valkey"
  "latest tag|valkey.image must name a repository and a pinned tag|--set=valkey.image.tag=latest"
  "empty tag|valkey.image must name a repository and a pinned tag|--set-string=valkey.image.tag="
  "null tag|valkey.image must name a repository and a pinned tag|--set-json=valkey.image.tag=null"
  "legacy redis.auth (#2002)|values block was renamed to|--set=redis.auth.enabled=false"
  "legacy redis.image (#2002)|no longer read: image|--set=redis.image.tag=7.4.3"
  "redis.enabled=true vs valkey.enabled=false (#2002)|redis.enabled is true but valkey.enabled is false|--set=redis.enabled=true|--set=valkey.enabled=false"
  "reuse-values from a subchart release|a Bitnami image|--set=valkey.image.registry=registry-1.docker.io|--set=valkey.image.repository=bitnami/valkey|--set=valkey.image.tag=latest"
)

# The other half of the guards' contract: the fix a guard PRINTS must clear it.
# `helm upgrade --reuse-values` from a subchart-era release carries the
# subchart's registry-1.docker.io / bitnami/valkey / latest, and before this
# case the printed fix left the registry behind and the guard looped on it.
VALKEY_GUARD_FIX_ARGS=(
  --set valkey.image.registry=registry-1.docker.io
  --set valkey.image.repository=bitnami/valkey
  --set valkey.image.tag=latest
  --set valkey.image.repository=valkey/valkey
  --set valkey.image.tag=8-alpine
)

unpinned_images() {
  yq '.. | select(tag == "!!map" and has("image")) | .image | select(tag == "!!str")' "$1" \
    | grep -vE '^(---)?$' | sort -u | while IFS= read -r ref; do
      case "$ref" in *@sha256:*) continue ;; esac
      local after_host="${ref##*/}"
      case "$after_host" in
        *:*) [ "${after_host##*:}" = "latest" ] && echo "$ref (tagged latest)" ;;
        *)   echo "$ref (no tag, resolves to latest)" ;;
      esac
    done
  return 0
}

check_image_pins() {
  section "11. Every rendered image carries a pinned tag (#1200)"

  local default_out demo_out
  default_out="$(mktemp)"; demo_out="$(mktemp)"
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" \
         --set-string secret.djangoSecretKey=structure-check-not-a-real-secret \
         --set-string postgresql.auth.password=structure-check-not-a-real-password \
         --set backend.settings.allowedHosts=structure-check.visiban.local \
         > "$default_out" 2>"$RUN_TMP/helm-default-render-err.txt"; then
    fail "the chart's default values do not render: $(cat "$RUN_TMP/helm-default-render-err.txt")"
    rm -f "$default_out" "$demo_out"
    return
  fi
  if ! render_demo "$demo_out"; then
    fail "values-demo.yaml does not render: $(cat "$RUN_TMP/helm-demo-render-err.txt")"
    rm -f "$default_out" "$demo_out"
    return
  fi

  local label file bad=0 found total
  for pair in "default:$default_out" "main:$RENDERED" "demo:$demo_out"; do
    label="${pair%%:*}"; file="${pair#*:}"
    total="$(yq '.. | select(tag == "!!map" and has("image")) | .image | select(tag == "!!str")' "$file" | grep -cvE '^(---)?$' || true)"
    if [ "$total" -eq 0 ]; then
      fail "the $label render contains no image at all — the check scanned nothing"
      bad=1
      continue
    fi
    found="$(unpinned_images "$file")"
    if [ -n "$found" ]; then
      while IFS= read -r line; do
        fail "$label render: image $line — its version changes under the release on any pod reschedule; pin a released tag"
      done <<< "$found"
      bad=1
    fi
  done
  rm -f "$default_out" "$demo_out"
  [ "$bad" -eq 0 ] && pass "every image in the default, main and demo renders is pinned"

  # The bundled-Valkey guards: a leftover bitnami/valkey subchart value that
  # would change what runs must fail the render with its own message, never be
  # silently ignored. Same case shape as section 10.
  local case_ name expect out gbad=0
  out="$(mktemp)"
  for case_ in "${VALKEY_GUARD_CASES[@]}"; do
    local fields=()
    IFS='|' read -r -a fields <<< "$case_"
    name="${fields[0]}"; expect="${fields[1]}"
    local flags=("${fields[@]:2}")
    if helm template "$RELEASE" "$CHART_UNDER_TEST" \
         --set-string secret.djangoSecretKey=structure-check-not-a-real-secret \
         --set-string postgresql.auth.password=structure-check-not-a-real-password \
         --set backend.settings.allowedHosts=structure-check.visiban.local \
         "${flags[@]}" > "$out" 2>"$RUN_TMP/helm-valkey-guard-err.txt"; then
      fail "valkey guard '$name' did not fire: the render SUCCEEDED with ${flags[*]}"
      gbad=1
    elif ! grep -qF -- "$expect" "$RUN_TMP/helm-valkey-guard-err.txt"; then
      fail "valkey guard '$name' failed the render, but not with its own message ('$expect'): $(head -2 "$RUN_TMP/helm-valkey-guard-err.txt" | tr '\n' ' ')"
      gbad=1
    fi
  done
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" \
         --set-string secret.djangoSecretKey=structure-check-not-a-real-secret \
         --set-string postgresql.auth.password=structure-check-not-a-real-password \
         --set backend.settings.allowedHosts=structure-check.visiban.local \
         "${VALKEY_GUARD_FIX_ARGS[@]}" > "$out" 2>"$RUN_TMP/helm-valkey-guard-err.txt"; then
    fail "the fix the Valkey image guard prints does not clear it on a --reuse-values-shaped render: $(grep -m1 'Visiban:' "$RUN_TMP/helm-valkey-guard-err.txt")"
    gbad=1
  fi
  rm -f "$out"
  [ "$gbad" -eq 0 ] && pass "all ${#VALKEY_GUARD_CASES[@]} bundled-Valkey guards refuse their render, each with its own message, and the printed fix clears them"
}

# ---------------------------------------------------------------------------
# 11b. The bundled Valkey's password stays in Secrets (#1211).
# ---------------------------------------------------------------------------
# valkey.auth.enabled=true is opt-in. The password must reach pods ONLY through
# a secretKeyRef — never a ConfigMap, a plain env `value`, or a URL the chart
# renders — and every Valkey client and the server itself must read the SAME
# Secret key, or the install boots with a backend that cannot authenticate.
# Rendered twice: the chart-managed valkey.auth.password (a stress password
# holding "/" and "@", the #1229 characters that split a URL spliced in raw),
# and valkey.auth.existingSecret together with secret.existingSecret.
#
# Asserted per render:
#   a) the password appears nowhere in the render as plaintext — ConfigMap,
#      env value, args, annotations — (chart-managed case; the existingSecret
#      case renders no password at all, by construction);
#   b) every backend-image container that gets REDIS_URL also gets
#      REDIS_URL_PASSWORD from the expected Secret and key, and REDIS_URL /
#      REDIS_CACHE_URL carry no credentials of their own;
#   c) the Valkey container reads REDISCLI_AUTH from that same Secret and key,
#      and starts with --requirepass "$REDISCLI_AUTH";
#   d) backend/ actually LOOKS UP REDIS_URL_PASSWORD (section 3's rule — its
#      own render has auth off, so it never sees this variable).
# And once, on the chart's plain defaults: auth off renders none of it.
VALKEY_AUTH_STRESS_PW='$structure/check@pw:1211#x'

check_valkey_auth() {
  section "11b. The bundled Valkey's password stays in Secrets (#1211)"

  local out err bad=0 mode
  out="$(mktemp)"; err="$(mktemp)"
  for mode in chart-managed existing-secret; do
    local extra=() want_secret want_key
    if [ "$mode" = chart-managed ]; then
      extra=(--set valkey.auth.enabled=true --set-string "valkey.auth.password=$VALKEY_AUTH_STRESS_PW")
      want_secret=""; want_key="valkey-password"  # name read from the render below
    else
      extra=(--set valkey.auth.enabled=true --set valkey.auth.existingSecret=sc-valkey
             --set valkey.auth.existingSecretPasswordKey=sc-key --set secret.existingSecret=sc-runtime)
      want_secret="sc-valkey"; want_key="sc-key"
    fi
    if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" "${extra[@]}" \
          > "$out" 2>"$err"; then
      fail "$mode: the valkey.auth.enabled=true render failed: $(grep -m1 -v '^$' "$err")"
      bad=1; continue
    fi

    if [ "$mode" = chart-managed ]; then
      want_secret="$(yq 'select(.kind == "Secret" and .metadata.labels."app.kubernetes.io/component" == "valkey") | .metadata.name' "$out" | grep -vE '^(---)?$' || true)"
      if [ -z "$want_secret" ] || [ "$(wc -l <<< "$want_secret" | tr -d ' ')" -ne 1 ]; then
        fail "$mode: expected exactly one chart-managed Valkey password Secret, found: '${want_secret//$'\n'/, }'"
        bad=1; continue
      fi
    elif yq 'select(.kind == "Secret" and .metadata.labels."app.kubernetes.io/component" == "valkey") | .metadata.name' "$out" | grep >/dev/null -vE '^(---)?$'; then
      fail "$mode: the chart renders its own Valkey password Secret although valkey.auth.existingSecret is set"
      bad=1
    fi

    # a) No plaintext password anywhere in the render.
    if grep -qF -- "$VALKEY_AUTH_STRESS_PW" "$out"; then
      fail "$mode: the Valkey password appears as plaintext in the render ($(grep -nF -- "$VALKEY_AUTH_STRESS_PW" "$out" | first_line | cut -c1-80)…) — it must reach pods only through a secretKeyRef"
      bad=1
    fi

    # b) Every backend-image container with REDIS_URL also reads the password
    # from the expected Secret key, and the URLs carry no credentials.
    local rows cname has_pw pw_ref url_bad clients=0
    rows="$(yq '
      select(.kind == "Deployment" or .kind == "Job" or .kind == "CronJob")
      | (.spec.template // .spec.jobTemplate.spec.template) as $t
      | ($t.spec.containers + ($t.spec.initContainers // []))[]
      | select((.env // []) | map(.name) | contains(["REDIS_URL"]))
      | [ .name,
          ((.env | map(select(.name == "REDIS_URL_PASSWORD")) | length) > 0),
          ((.env | map(select(.name == "REDIS_URL_PASSWORD"))[0].valueFrom.secretKeyRef // {} | (.name // "") + "/" + (.key // ""))),
          ((.env | map(select(.name == "REDIS_URL" or .name == "REDIS_CACHE_URL") | (.value // "") | test("@")) | any))
        ] | @tsv' "$out" | grep -vE '^(---)?$' || true)"
    while IFS=$'\t' read -r cname has_pw pw_ref url_bad; do
      [ -z "$cname" ] && continue
      clients=$((clients + 1))
      if [ "$has_pw" != "true" ]; then
        fail "$mode: container '$cname' gets REDIS_URL but no REDIS_URL_PASSWORD — it cannot authenticate to the bundled Valkey"
        bad=1
      elif [ "$pw_ref" != "$want_secret/$want_key" ]; then
        fail "$mode: container '$cname' reads REDIS_URL_PASSWORD from '$pw_ref', want secretKeyRef '$want_secret/$want_key'"
        bad=1
      fi
      if [ "$url_bad" = "true" ]; then
        fail "$mode: container '$cname' renders credentials into REDIS_URL/REDIS_CACHE_URL as a plain env value"
        bad=1
      fi
    done <<< "$rows"
    if [ "$clients" -eq 0 ]; then
      fail "$mode: no container in the render gets REDIS_URL — the client query matched nothing"
      bad=1
    fi

    # No pod-template annotation may carry anything derived from the password:
    # `get pods` is a weaker permission than `get secrets`, and an unsalted
    # hash of a weak password cracks offline (security-review on #1211).
    local pw_sum
    if command -v sha256sum >/dev/null; then
      pw_sum="$(printf '%s' "$VALKEY_AUTH_STRESS_PW" | sha256sum | cut -d' ' -f1)"
    else
      pw_sum="$(printf '%s' "$VALKEY_AUTH_STRESS_PW" | shasum -a 256 | cut -d' ' -f1)"
    fi
    if [ -z "$pw_sum" ]; then
      fail "$mode: could not hash the stress password (no sha256sum or shasum) — the password-hash check would prove nothing"
      bad=1
    elif grep -qF -- "$pw_sum" "$out"; then
      fail "$mode: a sha256 of the Valkey password appears in the render (an annotation?) — crackable offline by anyone who can read pods"
      bad=1
    fi

    # c) The server reads the same Secret key and requires it.
    local server_ref server_cmd
    server_ref="$(yq 'select(.kind == "StatefulSet" and .spec.template.metadata.labels."app.kubernetes.io/component" == "valkey")
                      | .spec.template.spec.containers[0].env // [] | map(select(.name == "REDISCLI_AUTH"))[0].valueFrom.secretKeyRef // {}
                      | (.name // "") + "/" + (.key // "")' "$out" | grep -vE '^(---)?$' || true)"
    server_cmd="$(yq 'select(.kind == "StatefulSet" and .spec.template.metadata.labels."app.kubernetes.io/component" == "valkey")
                      | .spec.template.spec.containers[0].command | join(" ")' "$out" | grep -vE '^(---)?$' || true)"
    if [ "$server_ref" != "$want_secret/$want_key" ]; then
      fail "$mode: the Valkey container reads REDISCLI_AUTH from '$server_ref', want secretKeyRef '$want_secret/$want_key' — the server and its clients must share one password"
      bad=1
    fi
    case "$server_cmd" in
      *'--requirepass "$REDISCLI_AUTH"'*) ;;
      *) fail "$mode: the Valkey container does not start with --requirepass \"\$REDISCLI_AUTH\" — it would run without a password while the backend presents one"; bad=1 ;;
    esac
  done

  # d) The backend reads REDIS_URL_PASSWORD (same lookup rule as section 3).
  if ! find "$REPO_ROOT/backend" -name '*.py' -exec cat {} + | tr '\n' ' ' \
       | grep >/dev/null -E "(env|env\.[a-z_]+|os\.getenv|os\.environ\.get)\([[:space:]]*[\"']REDIS_URL_PASSWORD[\"']"; then
    fail "the chart injects REDIS_URL_PASSWORD but nothing under backend/ looks it up — the backend would connect without a password"
    bad=1
  fi

  # Auth off (the default) renders none of it, so existing installs are unchanged.
  if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" > "$out" 2>/dev/null \
     && grep -qE 'REDIS_URL_PASSWORD|REDISCLI_AUTH|valkey-auth|requirepass' "$out"; then
    fail "the default render (valkey.auth.enabled=false) contains Valkey auth wiring — auth must be opt-in"
    bad=1
  fi
  rm -f "$out" "$err"
  [ "$bad" -eq 0 ] && pass "valkey.auth: the password reaches the server and every client only via one secretKeyRef, never as plaintext; chart-managed and existingSecret both; off by default"
}

# 11b2. The bundled Valkey is bounded (#1130): the default render carries
# `maxmemory 128mb` and `maxmemory-policy volatile-lru`, and an empty
# valkey.primary.maxmemory removes both lines (the documented opt-out).
check_valkey_maxmemory() {
  section "11b2. The bundled Valkey has a memory ceiling and eviction policy (#1130)"

  local out bad=0
  out="$(mktemp)"
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" > "$out" 2>/dev/null; then
    fail "the default render failed"; rm -f "$out"; return
  fi
  grep -qE '^ +maxmemory 128mb$' "$out" || { fail "the default render has no 'maxmemory 128mb' line"; bad=1; }
  grep -qE '^ +maxmemory-policy volatile-lru$' "$out" || { fail "the default render has no 'maxmemory-policy volatile-lru' line"; bad=1; }
  if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set-string valkey.primary.maxmemory= > "$out" 2>/dev/null; then
    grep -qE '^ +maxmemory(-policy)? ' "$out" && { fail "valkey.primary.maxmemory='' still renders a maxmemory or maxmemory-policy line"; bad=1; }
  else
    fail "the render with valkey.primary.maxmemory='' failed"; bad=1
  fi
  rm -f "$out"
  [ "$bad" -eq 0 ] && pass "valkey: default render carries maxmemory 128mb + volatile-lru; an empty maxmemory removes both"
}

# ---------------------------------------------------------------------------
# 11b3. An unprotected bundled Valkey is called out in NOTES.txt (#3346).
# ---------------------------------------------------------------------------
# valkey.auth and networkPolicy both default to off so an upgrade changes
# nothing, which leaves NOTES.txt as the only thing that tells the operator.
check_valkey_unprotected_notes() {
  section "11b3. NOTES.txt warns about an unprotected bundled Valkey (#3346)"

  local label want notes bad=0 err
  err="$(mktemp)"
  # label|expected line (empty: no Valkey message at all)|helm flags
  # RENDER_ARGS turns networkPolicy on, so the default is restated here.
  local case flags
  for case in \
    "defaults|WARNING: The bundled Valkey is unprotected|--set networkPolicy.enabled=false" \
    "networkPolicy only|NOTE: The bundled Valkey has no password|--set networkPolicy.enabled=true" \
    "password only||--set valkey.auth.enabled=true --set-string valkey.auth.password=sc-notes" \
    "password, no networkPolicy||--set networkPolicy.enabled=false --set valkey.auth.enabled=true --set-string valkey.auth.password=sc-notes" \
    "external Valkey||--set valkey.enabled=false --set externalRedis.url=redis://h:6379/0 --set externalRedis.cacheUrl=redis://h:6379/1"; do
    label="${case%%|*}"; want="${case#*|}"; flags="${want#*|}"; want="${want%%|*}"
    # shellcheck disable=SC2086
    if ! notes="$(render_notes "$CHART_UNDER_TEST" $flags 2>"$err")"; then
      fail "$label: NOTES.txt does not render: $(head -3 "$err" | tr '\n' ' ')"; bad=1; continue
    fi
    if [ -n "$want" ]; then
      grep -qF "$want" <<< "$notes" || { fail "$label: NOTES.txt lacks '$want'"; bad=1; }
    elif grep -qF 'The bundled Valkey' <<< "$notes"; then
      fail "$label: NOTES.txt warns about the bundled Valkey although it is protected or unused"; bad=1
    fi
    # The closing warning follows networkPolicy.enabled alone.
    local open_want=1 open_got=0
    case "$flags" in *networkPolicy.enabled=true*) open_want=0 ;; *networkPolicy.enabled=false*) ;; *) continue ;; esac
    if grep -qF 'SECURITY WARNING' <<< "$notes"; then open_got=1; fi
    [ "$open_got" = "$open_want" ] || { fail "$label: NOTES.txt shows the closing network warning ${open_got} times, want ${open_want}"; bad=1; }
  done
  rm -f "$err"
  [ "$bad" -eq 0 ] && pass "NOTES.txt warns when the bundled Valkey has no password and no NetworkPolicy, notes the missing password with a NetworkPolicy, and is silent otherwise"
}

# ---------------------------------------------------------------------------
# 11c. An external Valkey/Redis password stays in a Secret (#1361).
# ---------------------------------------------------------------------------
# The external-instance half of 11b. With valkey.enabled=false and
# externalRedis.existingSecret set, every backend-image container that gets
# REDIS_URL must also get REDIS_URL_PASSWORD from that Secret and key — one
# client without it connects unauthenticated and fails only at runtime — and
# the URLs keep their (ACL) username but carry no password.
#
# Backward compatibility is asserted too, because it is half the issue: with
# existingSecret unset, a password embedded in externalRedis.url is rendered
# exactly as given and NO REDIS_URL_PASSWORD appears (settings.py refuses a
# URL password when REDIS_URL_PASSWORD is also set, so emitting it here would
# break every pre-#1361 install). And the two render guards fail closed: a
# URL password alongside existingSecret, and existingSecret with the bundled
# Valkey on.
check_external_redis_auth() {
  section "11c. An external Valkey/Redis password stays in a Secret (#1361)"

  local out err bad=0
  out="$(mktemp)"; err="$(mktemp)"
  local ext=(--set valkey.enabled=false
             --set-string 'externalRedis.url=rediss://sc-user@sc-redis.example:6380/0'
             --set-string 'externalRedis.cacheUrl=rediss://sc-user@sc-redis.example:6380/1')

  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" "${ext[@]}" \
        --set externalRedis.existingSecret=sc-redis --set externalRedis.existingSecretPasswordKey=sc-redis-key \
        > "$out" 2>"$err"; then
    fail "the externalRedis.existingSecret render failed: $(grep -m1 -v '^$' "$err")"
    bad=1
  else
    local rows cname pw_ref url_bad clients=0
    rows="$(yq '
      select(.kind == "Deployment" or .kind == "Job" or .kind == "CronJob")
      | (.spec.template // .spec.jobTemplate.spec.template) as $t
      | ($t.spec.containers + ($t.spec.initContainers // []))[]
      | select((.env // []) | map(.name) | contains(["REDIS_URL"]))
      | [ .name,
          ((.env | map(select(.name == "REDIS_URL_PASSWORD"))[0].valueFrom.secretKeyRef // {} | (.name // "") + "/" + (.key // ""))),
          ((.env | map(select(.name == "REDIS_URL" or .name == "REDIS_CACHE_URL") | (.value // "") | test("://[^/@]*:[^/@]*@")) | any))
        ] | @tsv' "$out" | grep -vE '^(---)?$' || true)"
    while IFS=$'\t' read -r cname pw_ref url_bad; do
      [ -z "$cname" ] && continue
      clients=$((clients + 1))
      if [ "$pw_ref" != "sc-redis/sc-redis-key" ]; then
        fail "container '$cname' gets REDIS_URL but reads REDIS_URL_PASSWORD from '$pw_ref', want secretKeyRef 'sc-redis/sc-redis-key' — it cannot authenticate to the external instance"
        bad=1
      fi
      if [ "$url_bad" = "true" ]; then
        fail "container '$cname' renders a password into REDIS_URL/REDIS_CACHE_URL as a plain env value"
        bad=1
      fi
    done <<< "$rows"
    if [ "$clients" -eq 0 ]; then
      fail "no container in the externalRedis render gets REDIS_URL — the client query matched nothing"
      bad=1
    fi
    if ! grep -qF 'rediss://sc-user@sc-redis.example:6380/0' "$out"; then
      fail "externalRedis.url (with its ACL username) is not rendered as given"
      bad=1
    fi
  fi

  # Backward compatibility: a password kept in the URL, no existingSecret.
  local legacy='redis://:sc-legacy-pw@sc-redis.example:6379/0'
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set valkey.enabled=false \
        --set-string "externalRedis.url=$legacy" \
        --set-string 'externalRedis.cacheUrl=redis://:sc-legacy-pw@sc-redis.example:6379/1' \
        > "$out" 2>"$err"; then
    fail "a pre-#1361 externalRedis.url carrying its own password no longer renders: $(grep -m1 -v '^$' "$err")"
    bad=1
  else
    if grep -q 'REDIS_URL_PASSWORD' "$out"; then
      fail "without externalRedis.existingSecret the render still sets REDIS_URL_PASSWORD — settings.py would refuse the URL's own password and every pre-#1361 install would crash"
      bad=1
    fi
    if ! grep -qF -- "$legacy" "$out"; then
      fail "a pre-#1361 externalRedis.url is no longer rendered unchanged"
      bad=1
    fi
  fi

  # The render guards fail closed.
  if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set valkey.enabled=false \
       --set-string 'externalRedis.url=redis://sc-user:sc-url-pw@sc-redis.example:6379/0' \
       --set-string 'externalRedis.cacheUrl=redis://sc-redis.example:6379/1' \
       --set externalRedis.existingSecret=sc-redis > /dev/null 2>"$err"; then
    fail "externalRedis.existingSecret with a password still in externalRedis.url renders — two password sources must fail the render"
    bad=1
  elif grep -qF 'sc-url-pw' "$err"; then
    fail "the two-password-sources render error echoes the URL's password"
    bad=1
  fi
  if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" \
       --set externalRedis.existingSecret=sc-redis > /dev/null 2>&1; then
    fail "externalRedis.existingSecret with the bundled Valkey on renders — the Secret would be silently ignored"
    bad=1
  fi

  rm -f "$out" "$err"
  [ "$bad" -eq 0 ] && pass "externalRedis: the password reaches every client only via existingSecret; URL-embedded passwords still render unchanged; both misconfigurations fail the render"
}

# ---------------------------------------------------------------------------
# 11d. The deprecated 1.1 `redis.enabled` alias (#2002).
# ---------------------------------------------------------------------------
# 1.1 gated the bundled cache on `redis.enabled`; 1.2 renamed the block to
# `valkey`. The alias must (a) turn the bundled Valkey off and route the backend
# to externalRedis when `redis.enabled=false`, (b) leave the defaults untouched
# (values.yaml must not define `redis`), and (c) warn in NOTES.txt. The failing
# half (other redis.* keys, contradictions) is in VALKEY_GUARD_CASES above.
check_legacy_redis_alias() {
  section "11d. Deprecated redis.enabled alias selects externalRedis (#2002)"
  local out err bad=0
  out="$(mktemp)"; err="$(mktemp)"
  local ext=(--set-string 'externalRedis.url=redis://sc-alias.example:6379/0'
             --set-string 'externalRedis.cacheUrl=redis://sc-alias.example:6379/1')

  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set redis.enabled=false "${ext[@]}" \
        > "$out" 2>"$err"; then
    fail "redis.enabled=false with externalRedis no longer renders: $(grep -m1 -v '^$' "$err")"
    bad=1
  else
    if grep -q -- '-valkey' "$out"; then
      fail "redis.enabled=false still renders bundled Valkey resources"
      bad=1
    fi
    if ! grep -qF 'redis://sc-alias.example:6379/0' "$out" || grep -q 'valkey-primary' "$out"; then
      fail "redis.enabled=false: the backend does not use externalRedis.url"
      bad=1
    fi
  fi
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" > "$out" 2>"$err" \
     || ! grep -q 'valkey-primary:6379/0' "$out"; then
    fail "the defaults no longer render the bundled Valkey (a stray default redis key?)"
    bad=1
  fi
  if yq -e '.redis' "$CHART_UNDER_TEST/values.yaml" > /dev/null 2>&1; then
    fail "values.yaml defines a top-level redis key; the alias must apply only when a user sets it"
    bad=1
  fi
  # NOTES.txt warns while redis is set, and only then.
  local notes
  if ! notes="$(render_notes "$CHART_UNDER_TEST" --set redis.enabled=false "${ext[@]}" 2>"$err")" \
     || ! grep -qF 'key is deprecated' <<< "$notes"; then
    fail "NOTES.txt does not warn that the top-level redis key is deprecated when redis.enabled is set"
    bad=1
  fi
  if notes="$(render_notes "$CHART_UNDER_TEST" 2>"$err")" && grep -qF 'key is deprecated' <<< "$notes"; then
    fail "NOTES.txt warns about the deprecated redis key although redis is not set"
    bad=1
  fi
  # The 1.1 to 1.2 route the guard and docs/administration/upgrade/1.2-deployment.md describe,
  # run on the REAL 1.1 block (scripts/fixtures/helm-v1.1.0-redis-values.yaml,
  # verbatim from v1.1.0 because CI clones lack the tag). A blind rename is
  # wrong: redis.image.tag 7.4.3 would become the nonexistent
  # valkey/valkey:7.4.3 and valkey.master.* would be silently ignored, so the
  # documented translation drops image/architecture/commonConfiguration and maps
  # master to primary. Each assertion below is one way the blind rename broke.
  local v11="$REPO_ROOT/scripts/fixtures/helm-v1.1.0-redis-values.yaml"
  local fixvals="$RUN_TMP/2002-renamed-values.yaml"
  if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" -f "$v11" > /dev/null 2>"$err"; then
    fail "the untranslated v1.1.0 redis block renders: the leftover keys must fail the render"
    bad=1
  elif ! grep -qF 'no longer read' "$err"; then
    fail "the untranslated v1.1.0 redis block fails, but not with the redis guard's message: $(grep -m1 -v '^$' "$err")"
    bad=1
  fi
  yq '{"valkey": (.redis | del(.image) | del(.architecture) | del(.commonConfiguration) | .primary = .master | del(.master)), "externalRedis": .externalRedis}' "$v11" > "$fixvals"
  if [ "$(yq '.valkey | has("master") or has("image")' "$fixvals")" != "false" ]; then
    fail "the translated v1.1.0 values still carry valkey.master or valkey.image"
    bad=1
  fi
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" -f "$fixvals" > "$out" 2>"$err"; then
    fail "the translated v1.1.0 redis block does not render: $(grep -m1 'Visiban:' "$err")"
    bad=1
  else
    local vimg vpvc
    vimg="$(yq 'select(.kind == "StatefulSet" and (.metadata.name | test("-valkey$"))) | .spec.template.spec.containers[0].image' "$out" | grep -vE '^(---)?$' || true)"
    if [ "$vimg" != "valkey/valkey:8-alpine" ]; then
      fail "the translated v1.1.0 block yields Valkey image '$vimg', want the pullable default valkey/valkey:8-alpine"
      bad=1
    fi
    vpvc="$(yq 'select(.kind == "StatefulSet" and (.metadata.name | test("-valkey$"))) | (.spec.volumeClaimTemplates // []) | length' "$out" | grep -vE '^(---)?$' || true)"
    if [ "$vpvc" != "0" ]; then
      fail "the translated v1.1.0 block (master.persistence.enabled: false) rendered $vpvc Valkey volumeClaimTemplates: the persistence setting was not carried over"
      bad=1
    fi
  fi
  # An existing Bitnami Secret keeps its key (redis-password) when the documented
  # existingSecretPasswordKey mapping is applied; the default would be valkey-password.
  yq '.valkey.auth = {"enabled": true, "existingSecret": "sc-old-redis", "existingSecretPasswordKey": "redis-password"}' "$fixvals" > "$RUN_TMP/2002-renamed-auth-values.yaml"
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" -f "$RUN_TMP/2002-renamed-auth-values.yaml" > "$out" 2>"$err"; then
    fail "the translated v1.1.0 block with an existing auth Secret does not render: $(grep -m1 'Visiban:' "$err")"
    bad=1
  else
    local refs
    refs="$(yq '.. | select(tag == "!!map" and has("secretKeyRef")) | .secretKeyRef | .name + "/" + .key' "$out" | grep -vE '^(---)?$' | sort -u || true)"
    if ! grep -qx 'sc-old-redis/redis-password' <<< "$refs" || grep -q 'sc-old-redis/valkey-password' <<< "$refs"; then
      fail "an existing redis Secret does not keep its redis-password key after translation; secretKeyRefs: $(tr '\n' ' ' <<< "$refs")"
      bad=1
    fi
  fi
  rm -f "$RUN_TMP/2002-renamed-auth-values.yaml"
  rm -f "$out" "$err" "$fixvals"
  [ "$bad" -eq 0 ] && pass "redis.enabled=false drops bundled Valkey and uses externalRedis; defaults unchanged; NOTES.txt warns; the real v1.1.0 redis block fails untranslated and renders (pullable image, persistence carried, Secret key kept) once translated"
}

# ---------------------------------------------------------------------------
# 11e. The SMTP password follows the host, not only backend=smtp (#2016).
# ---------------------------------------------------------------------------
# backend.email.backend defaulted to "smtp" in 1.1 and defaults to "" in 1.2 (so
# Admin -> Settings -> Email stays usable, #306). A 1.1 values file with
# host/user/password and no backend must keep authenticating, so EMAIL_HOST_PASSWORD
# is wired for backend=smtp OR (backend empty AND host set) -- while EMAIL_BACKEND
# stays UNSET for the empty case (emitting it would pin the backend and disable the
# admin UI). The env var must also point at a Secret key the chart really creates.
check_email_password_wiring() {
  section "11e. EMAIL_HOST_PASSWORD wired for backend=smtp or empty backend with a host (#2016)"
  local out err bad=0 refs
  out="$(mktemp)"; err="$(mktemp)"
  local pw=(--set-string backend.email.password=sc-2016-smtp-pw --set backend.email.user=mailer)

  # (a) 1.1-style values: host/user/password, backend unset.
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backend.email.backend= "${pw[@]}" > "$out" 2>"$err"; then
    fail "1.1-style email values (host set, backend empty) no longer render: $(grep -m1 -v '^$' "$err")"
    bad=1
  else
    refs="$(yq '.. | select(tag == "!!map" and .name == "EMAIL_HOST_PASSWORD") | .valueFrom.secretKeyRef | .name + "/" + .key' "$out" | grep -vE '^(---)?$' | sort -u || true)"
    if [ "$refs" != "$RELEASE/email-password" ] && ! grep -qE '/email-password$' <<< "$refs"; then
      fail "backend empty + host set: EMAIL_HOST_PASSWORD is not wired from email-password (got: '$refs')"
      bad=1
    elif [ "$(yq 'select(.kind == "Secret") | (.data // {}) * (.stringData // {}) | has("email-password")' "$out" | grep -c '^true$')" -lt 1 ]; then
      fail "backend empty + host set: EMAIL_HOST_PASSWORD references a Secret key the chart does not create"
      bad=1
    fi
    if grep -q 'name: EMAIL_BACKEND$' "$out"; then
      fail "backend empty + host set: EMAIL_BACKEND is rendered, which pins the backend and disables Admin -> Settings -> Email (#306)"
      bad=1
    fi
  fi

  # (b) Admin-UI flow: no backend, no host -> no password env, no Secret key.
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backend.email.backend= --set backend.email.host= > "$out" 2>"$err"; then
    fail "empty email block no longer renders: $(grep -m1 -v '^$' "$err")"
    bad=1
  elif grep -q 'name: EMAIL_HOST_PASSWORD' "$out" || grep -q 'email-password:' "$out"; then
    fail "backend and host both empty: the chart wires an SMTP password it has no use for"
    bad=1
  fi

  # (c) backend=smtp is unchanged: pinned backend, password wired.
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" "${pw[@]}" > "$out" 2>"$err"; then
    fail "backend=smtp no longer renders: $(grep -m1 -v '^$' "$err")"
    bad=1
  elif ! grep -q 'name: EMAIL_HOST_PASSWORD' "$out" || ! grep -q 'name: EMAIL_BACKEND$' "$out"; then
    fail "backend=smtp: EMAIL_BACKEND / EMAIL_HOST_PASSWORD are not both rendered"
    bad=1
  fi

  # (d) existingSecret with empty backend + host: env references it, chart creates no key.
  if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backend.email.backend= --set backend.email.existingSecret=sc-2016-mail > "$out" 2>"$err"; then
    refs="$(yq '.. | select(tag == "!!map" and .name == "EMAIL_HOST_PASSWORD") | .valueFrom.secretKeyRef.name' "$out" | grep -vE '^(---)?$' | sort -u || true)"
    if [ "$refs" != "sc-2016-mail" ] || grep -q 'email-password:' "$out"; then
      fail "backend empty + existingSecret: password not read from the operator Secret, or chart also stores one (got: '$refs')"
      bad=1
    fi
  else
    fail "backend empty + existingSecret does not render: $(grep -m1 -v '^$' "$err")"
    bad=1
  fi
  rm -f "$out" "$err"
  [ "$bad" -eq 0 ] && pass "EMAIL_HOST_PASSWORD wired for smtp and for empty backend + host (EMAIL_BACKEND stays unset); absent when both empty; existingSecret honored"
}

# ---------------------------------------------------------------------------
# 12. Every pod hardens like the bundled Valkey (#1210, #1224).
# ---------------------------------------------------------------------------
# #1200 hardened the bundled Valkey StatefulSet (runAsNonRoot, a read-only root
# filesystem, no Linux capabilities). #1210 brought the bundled PostgreSQL
# StatefulSet and the backend Deployment — its migrate/collectstatic/bootstrap
# init containers included — up to the same bar. #1224 brought the frontend
# (nginx) Deployment up to the same bar too, so this now asserts it on EVERY
# long-running or scheduled workload the chart renders, with no exclusions
# (the scheduledJobs CronJobs, and the demo seed Job / reset CronJob
# included), so the next new template does not quietly regress below it.
#
# Checked on the main render (every optional workload on, including the
# scheduledJobs CronJobs) AND the demo render (the demo seed Job and reset
# CronJob) — the same two renders section 11 already produces.
#
# Two assertions per pod: pod-level securityContext.runAsNonRoot is true, and
# EVERY container (containers and initContainers) drops the ALL capability.
# Not asserted here: readOnlyRootFilesystem and the numeric runAsUser/Group —
# backend.securityContext, postgresql.securityContext and
# frontend.securityContext are deliberately overridable so an operator on an
# unusual image can relax them, so a chart default is not a contract this
# script can enforce without also failing a legitimate override.
check_pod_hardening() {
  section "12. Every pod hardens like the bundled Valkey (#1210, #1224)"

  local query
  query='
    select((.kind == "Deployment" or .kind == "StatefulSet" or .kind == "Job" or .kind == "CronJob"))
    | .kind as $k | .metadata.name as $n
    | (.spec.template // .spec.jobTemplate.spec.template) as $t
    | ($t.spec.securityContext.runAsNonRoot // false) as $podNonRoot
    | ($t.spec.containers + ($t.spec.initContainers // [])) as $cs
    | $cs[]
    | [$k, $n, .name, $podNonRoot, ((.securityContext.capabilities.drop // []) | contains(["ALL"]))] | @tsv
  '

  local demo_out
  demo_out="$(mktemp)"
  if ! render_demo "$demo_out"; then
    fail "values-demo.yaml does not render: $(cat "$RUN_TMP/helm-demo-render-err.txt")"
    rm -f "$demo_out"
    return
  fi

  local label file k n cname nonroot dropall bad=0 checked=0
  for pair in "main:$RENDERED" "demo:$demo_out"; do
    label="${pair%%:*}"; file="${pair#*:}"
    while IFS=$'\t' read -r k n cname nonroot dropall; do
      [ -z "$k" ] && continue
      checked=$((checked + 1))
      if [ "$nonroot" != "true" ]; then
        fail "$label render: $k/$n's pod securityContext does not set runAsNonRoot: true (container $cname)"
        bad=1
      fi
      if [ "$dropall" != "true" ]; then
        fail "$label render: $k/$n container '$cname' does not drop the ALL capability"
        bad=1
      fi
    done < <(yq "$query" "$file" | grep -vE '^(---)?$')
  done
  rm -f "$demo_out"

  if [ "$checked" -eq 0 ]; then
    fail "the hardening check scanned zero containers — the query matched nothing"
    return
  fi
  [ "$bad" -eq 0 ] && pass "every pod in the main and demo renders sets runAsNonRoot and drops ALL capabilities ($checked containers checked)"
}

# ---------------------------------------------------------------------------
# 13. Database credentials are percent-encoded into database-url.
# ---------------------------------------------------------------------------
# The chart splices the database username and password into a postgres:// URL.
# Raw, a "/" (about half of all `openssl rand -base64` outputs) or "?", "#",
# "[", "]" splits it in the wrong place and the backend refuses to start; "%"
# and a space are mis-decoded. visiban.urlCredential encodes them. Asserted on
# both the bundled-PostgreSQL and externalDatabase branches, against a password
# holding every character class that matters — including "+", which urlquery
# already escapes and a space, which urlquery turns into "+" and the helper must
# rewrite to %20.
check_database_url_encoding() {
  section "13. Database credentials are percent-encoded in database-url"

  local vals out got expected_pw bad=0
  vals="$(mktemp)"; out="$(mktemp)"
  # Single-quoted YAML so every character reaches the chart verbatim. RENDER_ARGS
  # carries a --set password (#1864), which outranks -f, so it is re-set below.
  cat > "$vals" <<'VALUES'
postgresql:
  auth:
    username: 'us er'
    password: 'a/b+c d@e:f?g#h%i[j]k'
externalDatabase:
  host: db.example.com
  port: 5432
  database: visiban
  username: 'us er'
  password: 'a/b+c d@e:f?g#h%i[j]k'
VALUES
  expected_pw='a%2Fb%2Bc%20d%40e%3Af%3Fg%23h%25i%5Bj%5Dk'

  local mode extra expected
  for mode in bundled external; do
    if [ "$mode" = bundled ]; then
      extra=()
      expected="postgres://us%20er:${expected_pw}@${RELEASE}-postgresql:5432/"
    else
      extra=(--set postgresql.enabled=false)
      expected="postgres://us%20er:${expected_pw}@db.example.com:5432/visiban"
    fi
    if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" -f "$vals" \
          --set-string 'postgresql.auth.password=a/b+c d@e:f?g#h%i[j]k' \
          ${extra[@]+"${extra[@]}"} > "$out" 2>"$RUN_TMP/helm-dburl-err.txt"; then
      fail "database-url render ($mode) failed: $(head -2 "$RUN_TMP/helm-dburl-err.txt" | tr '\n' ' ')"
      bad=1; continue
    fi
    got="$(yq 'select(.kind == "Secret" and (.metadata.name | test("visiban$"))) | .stringData."database-url"' "$out")"
    case "$got" in
      "$expected"*) ;;
      *) fail "database-url ($mode) is not percent-encoded as expected: want prefix '$expected', got '$got'"; bad=1 ;;
    esac
  done
  rm -f "$vals" "$out"
  [ "$bad" -eq 0 ] && pass "database-url percent-encodes the username and password on the bundled and external branches"
}

# Render a chart's NOTES.txt with no cluster: `helm template` skips NOTES.txt,
# so copy the chart and add NOTES.txt as a template whose every line is a YAML
# comment, then print just that file. Each source line is prefixed, so the
# template actions are the real NOTES.txt's; a NOTES.txt this cannot render
# fails loudly instead of passing. Extra args are helm flags.
render_notes() {
  local chart="$1" t rc=0; shift
  t="$(mktemp -d)"
  cp -R "$chart" "$t/chart"
  sed 's/^/# /' "$t/chart/templates/NOTES.txt" > "$t/chart/templates/zz-notes-probe.yaml"
  helm template "$RELEASE" "$t/chart" "${RENDER_ARGS[@]}" "$@" \
    --show-only templates/zz-notes-probe.yaml | sed 's/^# //' || rc=$?
  rm -rf "$t"
  return "$rc"
}

# ---------------------------------------------------------------------------
# 14. ALLOWED_HOSTS holds operator-configured hosts only (#1230).
# ---------------------------------------------------------------------------
# The frontend nginx is a catch-all (`server_name _`) that forwards the client's
# Host header, so a localhost/127.0.0.1 entry appended by the chart lets any
# client that reaches the frontend Service directly (NodePort/LoadBalancer,
# host-less Ingress) send `Host: localhost` and be accepted -- defeating the pin
# to the public domain. The in-pod callers that used to need it (kubelet probes,
# helm tests) send an explicit Host instead, so this section also proves every
# backend probe's Host is one ALLOWED_HOSTS accepts: removing the widening
# without moving the callers would take every pod out of rotation.
#
# The operator-opt-in half (#1360): a "*" or loopback entry the operator lists
# themselves re-opens the same exposure, so the render must FAIL on each one
# unless backend.settings.allowUnsafeHosts=true -- matched per exact entry, so
# a hostname that merely contains "localhost" must still render.
check_allowed_hosts_not_widened() {
  section "14. ALLOWED_HOSTS is operator-configured hosts only"

  local expected="structure-check.visiban.local" got bad=0
  got="$(doc Deployment 'backend$' \
    | yq '.spec.template.spec.containers[] | select(.name == "backend")
          | .env[] | select(.name == "ALLOWED_HOSTS") | .value')"
  if [ "$got" != "$expected" ]; then
    fail "ALLOWED_HOSTS renders '$got', want exactly the configured '$expected' -- the chart must not append localhost/127.0.0.1 behind a catch-all nginx that forwards the client Host"
    bad=1
  fi

  local hosts h
  hosts="$(doc Deployment 'backend$' \
    | yq '.spec.template.spec.containers[].livenessProbe.httpGet.httpHeaders[]?
            | select(.name == "Host") | .value,
          .spec.template.spec.containers[].readinessProbe.httpGet.httpHeaders[]?
            | select(.name == "Host") | .value')"
  if [ -z "$hosts" ]; then
    fail "backend probes send no explicit Host header -- kubelet would send <podIP>:<port>, which ALLOWED_HOSTS rejects"
    bad=1
  fi
  while IFS= read -r h; do
    [ -z "$h" ] && continue
    case ",$got," in
      *",$h,"*) ;;
      *) fail "backend probe sends Host '$h', which is not in ALLOWED_HOSTS ('$got') -- every pod would fail its probe"; bad=1 ;;
    esac
  done <<< "$hosts"

  # Value shapes beyond the single host: each is rendered on its own and must
  # (a) pass ALLOWED_HOSTS through verbatim and (b) hand the probes a Host that
  # Django's own matcher accepts -- a leading-dot entry matches the bare domain
  # and its subdomains, "*" matches anything.
  local shape want_probe out probe_hosts allowed ok errf
  errf="$(mktemp)"
  for shape in 'a.com,b.com|a.com' '.a.com|a.com' '*|localhost'; do
    allowed="${shape%%|*}"; want_probe="${shape##*|}"
    out="$(mktemp)"
    # "*" is refused by the #1360 guard unless opted in; the opt-in is what
    # lets this shape prove the probe-Host fallback still works.
    if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" \
          --set-string "backend.settings.allowedHosts=${allowed//,/\\,}" \
          --set backend.settings.allowUnsafeHosts=true > "$out" 2>"$errf"; then
      fail "allowedHosts='$allowed' does not render: $(head -2 "$errf" | tr '\n' ' ')"
      bad=1; rm -f "$out"; continue
    fi
    got="$(yq 'select(.kind == "Deployment" and (.metadata.name | test("backend$")))
               | .spec.template.spec.containers[] | select(.name == "backend")
               | .env[] | select(.name == "ALLOWED_HOSTS") | .value' "$out")"
    [ "$got" = "$allowed" ] || { fail "allowedHosts='$allowed' renders ALLOWED_HOSTS='$got', want it verbatim"; bad=1; }
    probe_hosts="$(yq -N 'select(.kind == "Deployment" and (.metadata.name | test("(backend|analytics)$")))
               | .spec.template.spec.containers[] | (.readinessProbe, .livenessProbe)
               | .httpGet.httpHeaders[]?
               | select(.name == "Host") | .value' "$out" | sed '/^$/d' | sort -u)"
    # sort -u: the backend container's readiness and liveness probes and the
    # analytics container's liveness probe (its readiness probe is TCP, see
    # section 24) each carry the Host; they must agree, and two different
    # Hosts still print two lines and fail.
    [ "$probe_hosts" = "$want_probe" ] || { fail "allowedHosts='$allowed': probe Host is '$probe_hosts', want '$want_probe'"; bad=1; }
    ok=0
    [ "$allowed" = "*" ] && ok=1
    case ",$allowed," in *",$probe_hosts,"*) ok=1 ;; esac
    case ",$allowed," in *",.$probe_hosts,"*) ok=1 ;; esac
    [ "$ok" -eq 1 ] || { fail "allowedHosts='$allowed': probe Host '$probe_hosts' would be rejected by Django"; bad=1; }
    rm -f "$out"
  done

  rm -f "$errf"

  # Empty value: the render-time guard must refuse it.
  if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" \
       --set-string 'backend.settings.allowedHosts= ' >/dev/null 2>&1; then
    fail "an empty/blank allowedHosts rendered -- Django would reject every request and no pod would become ready"
    bad=1
  fi

  # Catch-all / loopback entries (#1360): each must fail the render with the
  # guard's own message when the opt-in is left at its default. Deliberately
  # does NOT pass allowUnsafeHosts=false, so a default flipped to true in
  # values.yaml is caught too.
  local unsafe
  errf="$(mktemp)"
  for unsafe in '*' 'localhost' 'LocalHost' ' localhost ' '.localhost' '..localhost' \
                'localhost.localdomain' 'ip6-localhost' '127.0.0.1' '.127.0.0.1' '0.0.0.0' '0' \
                '[::1]' '::1' '[0:0:0:0:0:0:0:1]' '[0::1]' '[::]' '::' '[::ffff:127.0.0.1]' 'a.com,localhost'; do
    if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" \
         --set-string "backend.settings.allowedHosts=${unsafe//,/\\,}" >/dev/null 2>"$errf"; then
      fail "allowedHosts='$unsafe' rendered -- a catch-all/loopback entry re-opens Host-header poisoning (#1360) and must need backend.settings.allowUnsafeHosts=true"
      bad=1
    elif ! grep -qF "backend.settings.allowUnsafeHosts=true" "$errf"; then
      fail "allowedHosts='$unsafe' failed the render, but not with the #1360 guard's message: $(head -3 "$errf" | tr '\n' ' ')"
      bad=1
    fi
  done
  # Exact-entry match: hostnames that merely contain a loopback name render.
  for unsafe in 'localhost.example.com' 'mylocalhost' '127.0.0.1.nip.io' '.example.com' '10.0.0.1'; do
    if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" \
         --set-string "backend.settings.allowedHosts=$unsafe" >/dev/null 2>"$errf"; then
      fail "allowedHosts='$unsafe' was refused -- the #1360 guard must match whole entries, not substrings: $(head -3 "$errf" | tr '\n' ' ')"
      bad=1
    fi
  done
  # The opt-in is not silent: NOTES.txt must name the entries (#1360). `helm
  # template` never renders NOTES.txt, and `helm install --dry-run=client`
  # still dials the cluster on Helm 3.16 (CI's pin) despite its help text, so
  # render_notes renders the real NOTES.txt offline as a comment-only template.
  # A NOTES warning that silently disappeared would otherwise leave every gate
  # green.
  local notes
  if ! notes="$(render_notes "$CHART_UNDER_TEST" \
         --set-string 'backend.settings.allowedHosts=a.com\,LocalHost\,*' \
         --set backend.settings.allowUnsafeHosts=true 2>"$errf")"; then
    fail "NOTES.txt does not render with the opt-in: $(head -3 "$errf" | tr '\n' ' ')"
    bad=1
  elif ! grep -qF 'WARNING: backend.settings.allowedHosts contains "localhost", "*"' <<< "$notes"; then
    fail "allowUnsafeHosts=true with 'a.com,LocalHost,*': NOTES.txt does not warn naming \"localhost\", \"*\" -- the opt-in would be silent (#1360)"
    bad=1
  fi
  if ! notes="$(render_notes "$CHART_UNDER_TEST" --set backend.settings.allowUnsafeHosts=true 2>"$errf")"; then
    fail "NOTES.txt does not render with the opt-in and safe hosts: $(head -3 "$errf" | tr '\n' ' ')"
    bad=1
  elif grep -qF 'WARNING: backend.settings.allowedHosts contains' <<< "$notes"; then
    fail "NOTES.txt warns about unsafe allowedHosts entries when there are none (allowedHosts=structure-check.visiban.local)"
    bad=1
  fi
  # The opt-in renders, and passes the entries through verbatim.
  if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" \
       --set-string 'backend.settings.allowedHosts=a.com\,localhost' \
       --set backend.settings.allowUnsafeHosts=true >/dev/null 2>"$errf"; then
    fail "allowedHosts='a.com,localhost' with allowUnsafeHosts=true does not render: $(head -3 "$errf" | tr '\n' ' ')"
    bad=1
  fi
  rm -f "$errf"

  [ "$bad" -eq 0 ] && pass "ALLOWED_HOSTS is exactly the configured hosts, every backend probe sends one of them, and catch-all/loopback entries need the explicit opt-in"
}

check_postgres_password_guard() {
  section "15. The placeholder PostgreSQL password is refused with the default bundled PostgreSQL (#1864); the removed subchart mode fails the render (#1911)"

  local errf bad=0
  errf="$(mktemp)"
  # Re-apply the literal values.yaml placeholder AFTER RENDER_ARGS' real-looking
  # password. The bundled StatefulSet is the only bundled mode: the
  # bitnami/postgresql subchart (postgresql.subchartEnabled) was removed in
  # chart 0.8.0 (#1911), and true must FAIL the render rather than be ignored:
  # on a release that runs the subchart, the chart's StatefulSet has the same
  # name with an immutable, different selector, so `helm upgrade` would fail
  # partway after re-pointing the <release>-postgresql Service at no pods.
  # That guard is asserted below, with the placeholder and with a real
  # password, so it cannot be mistaken for (or masked by) the password guard.
  # So is the empty-image guard: `postgresql.image: null` (how such a values
  # file reached the subchart's own image) would otherwise render `image:`
  # empty and fail only at apply time.
  local case_ name
  # Must FAIL on the password guard: name|flags
  local must_fail=(
    "placeholder|--set-string postgresql.auth.password=visiban"
    "empty password|--set-string postgresql.auth.password="
    "placeholder with only secret.existingSecret|--set-string postgresql.auth.password=visiban --set secret.existingSecret=my-secret"
  )
  for case_ in "${must_fail[@]}"; do
    name="${case_%%|*}"
    # shellcheck disable=SC2086  # flags are deliberately word-split
    if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" ${case_#*|} >/dev/null 2>"$errf"; then
      fail "PostgreSQL password guard '$name': the render SUCCEEDED -- the guard must refuse it"
      bad=1
    elif ! grep -qF 'postgresql.auth.password' "$errf"; then
      fail "PostgreSQL password guard '$name': the render failed, but not on the password guard: $(head -2 "$errf" | tr '\n' ' ')"
      bad=1
    fi
  done
  # Must FAIL on the removed-subchart guard (#1911): name|flags
  local subchart_fail=(
    "subchart with a real password|--set postgresql.subchartEnabled=true"
    "subchart with the placeholder password|--set postgresql.subchartEnabled=true --set-string postgresql.auth.password=visiban"
    "subchart with postgresql.auth.existingSecret|--set postgresql.subchartEnabled=true --set postgresql.auth.existingSecret=my-pg-secret"
    "subchart with an external database|--set postgresql.subchartEnabled=true --set postgresql.enabled=false"
  )
  for case_ in "${subchart_fail[@]}"; do
    name="${case_%%|*}"
    # shellcheck disable=SC2086  # flags are deliberately word-split
    if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" ${case_#*|} >/dev/null 2>"$errf"; then
      fail "removed-subchart guard '$name': the render SUCCEEDED -- postgresql.subchartEnabled=true must fail, not be ignored (#1911)"
      bad=1
    elif ! grep -qF 'postgresql.subchartEnabled is true, but the bitnami/postgresql subchart was removed' "$errf"; then
      fail "removed-subchart guard '$name': the render failed, but not on the removed-subchart guard: $(head -3 "$errf" | tr '\n' ' ')"
      bad=1
    fi
  done
  # Must FAIL on the empty-image guard (#1911): name|flags
  local image_fail=(
    "postgresql.image null|--set postgresql.image=null"
    "postgresql.image empty|--set-string postgresql.image="
  )
  for case_ in "${image_fail[@]}"; do
    name="${case_%%|*}"
    # shellcheck disable=SC2086  # flags are deliberately word-split
    if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" ${case_#*|} >/dev/null 2>"$errf"; then
      fail "empty-image guard '$name': the render SUCCEEDED -- the StatefulSet would carry an empty image (#1911)"
      bad=1
    elif ! grep -qF 'postgresql.image is empty or null' "$errf"; then
      fail "empty-image guard '$name': the render failed, but not on the empty-image guard: $(head -3 "$errf" | tr '\n' ' ')"
      bad=1
    fi
  done
  # Must render: name|flags
  local must_pass=(
    "postgresql.image null with an external database|--set postgresql.image=null --set postgresql.enabled=false"
    "postgresql.subchartEnabled=false set explicitly (#1911)|--set postgresql.subchartEnabled=false"
    "a real password with only postgresql.auth.existingSecret (backward compatible, #1910)|--set-string postgresql.auth.password=a-real-looking-password --set postgresql.auth.existingSecret=my-pg-secret"
    "the placeholder password with postgresql.auth.existingSecret (the password is unused, #1910)|--set-string postgresql.auth.password=visiban --set postgresql.auth.existingSecret=my-pg-secret"
    "both existing Secrets set|--set-string postgresql.auth.password=visiban --set postgresql.auth.existingSecret=my-pg-secret --set secret.existingSecret=my-secret"
    "external database|--set-string postgresql.auth.password=visiban --set postgresql.enabled=false"
    "a real password|--set-string postgresql.auth.password=a-real-looking-password"
  )
  for case_ in "${must_pass[@]}"; do
    name="${case_%%|*}"
    # shellcheck disable=SC2086
    if ! helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" ${case_#*|} >/dev/null 2>"$errf"; then
      fail "PostgreSQL password guard '$name' is refused: $(head -2 "$errf" | tr '\n' ' ')"
      bad=1
    fi
  done
  # postgresql.auth.existingSecret feeds the BACKEND too (#1910): every
  # backend-image container gets DATABASE_URL_PASSWORD via a secretKeyRef to
  # that Secret's "password" key, and the chart Secret's database-url carries no
  # password (settings.py fills it in). Without existingSecret, or with
  # secret.existingSecret supplying the whole URL, the variable is absent and
  # database-url is the password-bearing URL it always was.
  local rendered n_with n_total
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set postgresql.auth.existingSecret=my-pg-secret 2>"$errf")" \
    || { fail "render with postgresql.auth.existingSecret failed: $(head -2 "$errf" | tr '\n' ' ')"; bad=1; rendered=""; }
  if [ -n "$rendered" ]; then
    n_total="$(yq 'select(.kind == "Deployment" and (.metadata.name | test("backend$"))) | .spec.template.spec | (.containers + .initContainers)[] | .name' <<< "$rendered" | { grep -vE '^(---)?$' || true; } | wc -l | tr -d ' ')"
    n_with="$(yq 'select(.kind == "Deployment" and (.metadata.name | test("backend$"))) | .spec.template.spec | (.containers + .initContainers)[] | select(.env[]? | select(.name == "DATABASE_URL_PASSWORD" and .valueFrom.secretKeyRef.name == "my-pg-secret" and .valueFrom.secretKeyRef.key == "password")) | .name' <<< "$rendered" | { grep -vE '^(---)?$' || true; } | wc -l | tr -d ' ')"
    if [ "$n_with" -lt 1 ] || [ "$n_with" -ne "$n_total" ]; then
      fail "with postgresql.auth.existingSecret, $n_with of $n_total backend containers read DATABASE_URL_PASSWORD from my-pg-secret/password -- all of them must"
      bad=1
    fi
    if ! yq 'select(.kind == "Secret" and (.stringData."database-url" != null)) | .stringData."database-url"' <<< "$rendered" | grep >/dev/null -E '^postgres://visiban@[^:@]+-postgresql:5432/visiban$'; then
      fail "with postgresql.auth.existingSecret, the chart Secret's database-url is not the password-free postgres://visiban@<release>-postgresql:5432/visiban"
      bad=1
    fi
  fi
  # NOTES.txt only asks for postgresql.auth.password when it is used.
  local notes
  if ! notes="$(render_notes "$CHART_UNDER_TEST" --set postgresql.auth.existingSecret=my-pg-secret 2>"$errf")" \
     || grep -qF -- '--set postgresql.auth.password=' <<< "$notes"; then
    fail "NOTES.txt still tells the operator to set postgresql.auth.password although postgresql.auth.existingSecret supplies it"
    bad=1
  fi
  if ! notes="$(render_notes "$CHART_UNDER_TEST" 2>"$errf")" || ! grep -qF -- '--set postgresql.auth.password=' <<< "$notes"; then
    fail "NOTES.txt no longer tells the operator to set postgresql.auth.password without postgresql.auth.existingSecret"
    bad=1
  fi
  local nowire
  for nowire in "" "--set postgresql.auth.existingSecret=my-pg-secret --set secret.existingSecret=my-secret" "--set postgresql.enabled=false"; do
    # shellcheck disable=SC2086
    rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" $nowire 2>"$errf")" \
      || { fail "render ($nowire) failed: $(head -2 "$errf" | tr '\n' ' ')"; bad=1; continue; }
    if grep -q 'name: DATABASE_URL_PASSWORD' <<< "$rendered"; then
      fail "DATABASE_URL_PASSWORD is rendered for '${nowire:-the default}' -- it must only appear for postgresql.auth.existingSecret without secret.existingSecret"
      bad=1
    fi
  done
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" 2>/dev/null || true)"
  if ! yq 'select(.kind == "Secret" and (.stringData."database-url" != null)) | .stringData."database-url"' <<< "$rendered" | grep >/dev/null -E '^postgres://visiban:structure-check-not-a-real-password@'; then
    fail "without existingSecret the chart Secret's database-url no longer carries the password (byte-for-byte compatibility)"
    bad=1
  fi

  rm -f "$errf"

  [ "$bad" -eq 0 ] && pass "the placeholder PostgreSQL password (and an empty one) fails the render with the default bundled StatefulSet; postgresql.auth.existingSecret (the password is unused) clears it and feeds the backend via DATABASE_URL_PASSWORD (#1910); otherwise only a real password, both existing Secrets, or an external database clear it; postgresql.subchartEnabled=true fails the render in every mode, and an empty or null postgresql.image fails it with the bundled StatefulSet (#1911)"
}

# ---------------------------------------------------------------------------
# 16. The proxy-hop setting matches the chart's proxy chain (#1951).
# ---------------------------------------------------------------------------
# Per-IP rate limits key on the client address the backend derives from
# X-Forwarded-For using NUM_PROXIES. This chart's frontend nginx appends one
# entry and an ingress controller in front of it appends another, so with the
# ingress enabled, a ClusterIP frontend Service and the value unset the chart renders 2. An explicit value
# always wins, and with the ingress disabled nothing is rendered (the backend
# keeps its own default of 1).
backend_num_proxies() {
  # Prints the NUM_PROXIES value of the backend Deployment's app container, or
  # nothing when the variable is absent. Extra args are extra helm flags.
  # A render failure prints RENDER-ERROR, so it can never read as "absent".
  local rendered
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" "$@" 2>&1)" \
    || { echo "RENDER-ERROR"; return 0; }
  yq 'select(.kind == "Deployment" and (.metadata.name | test("backend$")))
      | .spec.template.spec.containers[].env[] | select(.name == "NUM_PROXIES") | .value' <<< "$rendered" \
    | grep -vE '^(---)?$' | first_line || true
}

check_num_proxies_default() {
  section "16. NUM_PROXIES is 2 by default when ingress is enabled, explicit values win (#1951)"
  local got bad=0
  got="$(backend_num_proxies --set ingress.enabled=true)"
  if [ "$got" != "2" ]; then
    fail "ingress enabled and numProxies unset renders NUM_PROXIES='${got:-<absent>}', expected 2"; bad=1
  fi
  got="$(backend_num_proxies --set ingress.enabled=true --set backend.settings.numProxies=3)"
  if [ "$got" != "3" ]; then
    fail "an explicit numProxies=3 with ingress enabled renders NUM_PROXIES='${got:-<absent>}', expected 3"; bad=1
  fi
  got="$(backend_num_proxies --set ingress.enabled=true --set backend.settings.numProxies=1)"
  if [ "$got" != "1" ]; then
    fail "an explicit numProxies=1 with ingress enabled renders NUM_PROXIES='${got:-<absent>}', expected 1"; bad=1
  fi
  got="$(backend_num_proxies --set ingress.enabled=true --set backend.settings.numProxies=0)"
  if [ "$got" != "0" ]; then
    fail "an explicit numProxies=0 with ingress enabled renders NUM_PROXIES='${got:-<absent>}', expected 0 (zero is a value, not unset)"; bad=1
  fi
  for svc in NodePort LoadBalancer; do
    got="$(backend_num_proxies --set ingress.enabled=true --set frontend.service.type=$svc)"
    if [ -n "$got" ]; then
      fail "ingress enabled with a $svc frontend Service and numProxies unset renders NUM_PROXIES='$got', expected absent (traffic can reach the Service directly)"; bad=1
    fi
  done
  got="$(backend_num_proxies --set ingress.enabled=false)"
  if [ -n "$got" ]; then
    fail "ingress disabled and numProxies unset renders NUM_PROXIES='$got', expected the variable to be absent"; bad=1
  fi
  got="$(backend_num_proxies --set ingress.enabled=false --set backend.settings.numProxies=2)"
  if [ "$got" != "2" ]; then
    fail "an explicit numProxies=2 with ingress disabled renders NUM_PROXIES='${got:-<absent>}', expected 2"; bad=1
  fi

  # With ingress on and a directly reachable frontend Service the chart renders
  # nothing, so NOTES.txt must tell the operator to set the value. It must stay
  # quiet for ClusterIP and when the value is set. `helm template` skips
  # NOTES.txt, hence render_notes.
  local notes errf
  errf="$(mktemp)"
  if ! notes="$(render_notes "$CHART_UNDER_TEST" --set ingress.enabled=true --set frontend.service.type=NodePort 2>"$errf")"; then
    fail "NOTES.txt does not render with a NodePort frontend: $(head -3 "$errf" | tr '\n' ' ')"; bad=1
  elif ! grep -qF 'Proxy hops:' <<< "$notes"; then
    fail "ingress on + NodePort frontend + numProxies unset: NOTES.txt does not mention backend.settings.numProxies (#1951)"; bad=1
  fi
  local quiet
  for quiet in "--set ingress.enabled=true" "--set ingress.enabled=true --set frontend.service.type=NodePort --set backend.settings.numProxies=1"; do
    # shellcheck disable=SC2086  # flags are deliberately word-split
    if ! notes="$(render_notes "$CHART_UNDER_TEST" $quiet 2>"$errf")"; then
      fail "NOTES.txt does not render with '$quiet': $(head -3 "$errf" | tr '\n' ' ')"; bad=1
    elif grep -qF 'Proxy hops:' <<< "$notes"; then
      fail "NOTES.txt shows the proxy-hop note for '$quiet', where it does not apply"; bad=1
    fi
  done
  rm -f "$errf"
  [ "$bad" -eq 0 ] && pass "NUM_PROXIES: 2 with ingress on and unset; explicit values respected; absent with ingress off or a directly reachable frontend (with a NOTES.txt hint); render errors never read as absent"
}

# ---------------------------------------------------------------------------
# 16b. Trusted proxy ranges and the admin sign-in rate render only when set.
# ---------------------------------------------------------------------------
check_client_address_settings() {
  section "16b. trustedProxyRanges and frontend.adminSignInRate render only when set"
  local got bad=0 conf render
  got="$(backend_env_value TRUSTED_PROXY_RANGES)"
  [ -z "$got" ] || { fail "trustedProxyRanges unset renders TRUSTED_PROXY_RANGES='$got', expected the variable to be absent"; bad=1; }
  got="$(backend_env_value TRUSTED_PROXY_RANGES --set backend.settings.trustedProxyRanges=10.42.0.0/16)"
  grep -qx 'deployment/backend=10.42.0.0/16' <<< "$got" || { fail "trustedProxyRanges=10.42.0.0/16 renders TRUSTED_PROXY_RANGES='${got:-<absent>}'"; bad=1; }
  conf="$(doc ConfigMap 'nginx$' | yq '.data."nginx.conf"')"
  if grep -q 'limit_req' <<< "$conf"; then fail "adminSignInRate unset still renders limit_req"; bad=1; fi
  if ! render="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set frontend.adminSignInRate=5r/m --set backend.settings.numProxies=3 2>&1)"; then
    fail "adminSignInRate=5r/m does not render: $(tail -1 <<< "$render")"; bad=1
  else
    conf="$(yq 'select(.kind == "ConfigMap" and (.metadata.name | test("nginx$"))) | .data."nginx.conf"' <<< "$render")"
    grep -qF 'limit_req_zone $visiban_admin_sign_in zone=admin_login:1m rate=5r/m;' <<< "$conf" \
      || { fail "adminSignInRate=5r/m does not declare its zone"; bad=1; }
    grep -qF 'limit_req zone=admin_login burst=2 nodelay;' <<< "$conf" \
      || { fail "adminSignInRate=5r/m is not applied to /admin/"; bad=1; }
    # Two proxies stand in front of this nginx, so one entry is to the right.
    grep -qF '(?:,[^,]*){1}$" $visiban_admin_address;' <<< "$conf" \
      || { fail "the admin sign-in limit does not read the client address numProxies=3 names"; bad=1; }
  fi
  if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set frontend.adminSignInRate=often >/dev/null 2>&1; then
    fail "adminSignInRate=often renders; the schema must refuse it"; bad=1
  fi
  [ "$bad" -eq 0 ] && pass "both settings render nothing by default, and what they say when set"
}

# ---------------------------------------------------------------------------
# 17. Optional feature flags render only when enabled (#1835).
# ---------------------------------------------------------------------------
backend_env_value() {
  # Prints one "<workload>/<container>=<value>" line per backend-image container
  # that carries env var $1: the backend Deployment's containers AND init
  # containers (the `migrate` init container) plus every CronJob container, all
  # of which share the visiban.backendEnv block. Empty when absent everywhere.
  # Extra args are helm flags. A render failure prints RENDER-ERROR so it never
  # reads as "absent".
  local name="$1" rendered
  shift
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" "$@" 2>&1)" \
    || { echo "RENDER-ERROR"; return 0; }
  NAME="$name" yq '(select(.kind == "Deployment" and (.metadata.name | test("backend$"))) | .spec.template.spec | ((.containers // []) + (.initContainers // [])) | .[] | select(.env[].name == env(NAME)) | "deployment/" + .name + "=" + (.env[] | select(.name == env(NAME)) | .value)),
      (select(.kind == "CronJob") | .spec.jobTemplate.spec.template.spec | ((.containers // []) + (.initContainers // [])) | .[] | select(.env[].name == env(NAME)) | "cronjob/" + .name + "=" + (.env[] | select(.name == env(NAME)) | .value))' <<< "$rendered" \
    | grep -vE '^(---)?$' || true
}

check_feature_flags() {
  section "17. MCP_SERVER_ENABLED / GIT_LENS_ENABLED render only when enabled, in every backend-image container (#1835)"
  local got bad=0 pair name value
  for pair in "MCP_SERVER_ENABLED:mcpServerEnabled" "GIT_LENS_ENABLED:gitLensEnabled"; do
    name="${pair%%:*}"; value="${pair##*:}"
    got="$(backend_env_value "$name")"
    if [ -n "$got" ]; then
      fail "$name renders by default, expected absent: $got"; bad=1
    fi
    got="$(backend_env_value "$name" --set "backend.settings.$value=false")"
    if [ -n "$got" ]; then
      fail "backend.settings.$value=false renders $name, expected absent: $got"; bad=1
    fi
    got="$(backend_env_value "$name" --set "backend.settings.$value=true")"
    if [ "$got" = "RENDER-ERROR" ]; then
      fail "backend.settings.$value=true does not render"; bad=1
      continue
    fi
    # Every container that has the shared env block must carry the flag; the
    # `migrate` init container (it applies the git_lens tables) and at least
    # one CronJob must be among them.
    if ! grep -qE '^deployment/backend=true$' <<< "$got"; then
      fail "backend.settings.$value=true: the backend (daphne) container does not get $name=true: ${got:-<none>}"; bad=1
    fi
    if ! grep -qE '^deployment/migrate=true$' <<< "$got"; then
      fail "backend.settings.$value=true: the migrate init container does not get $name=true: ${got:-<none>}"; bad=1
    fi
    if ! grep -qE '^cronjob/.*=true$' <<< "$got"; then
      fail "backend.settings.$value=true: no CronJob container gets $name=true: ${got:-<none>}"; bad=1
    fi
    if grep -vqE '=true$' <<< "$got"; then
      fail "backend.settings.$value=true renders a non-true $name: $got"; bad=1
    fi
  done
  [ "$bad" -eq 0 ] && pass "MCP_SERVER_ENABLED and GIT_LENS_ENABLED are absent by default and when false, and true in the backend container, migrate init container and CronJobs when their backend.settings value is true"
}

# ---------------------------------------------------------------------------
# 17b. PAT_REFUSE_LEGACY_TOKENS passes through only when set (#1571).
# ---------------------------------------------------------------------------
check_pat_refuse_legacy_tokens() {
  section "17b. PAT_REFUSE_LEGACY_TOKENS is absent when null and renders true/false when set (#1571)"
  local got bad=0 value
  got="$(backend_env_value PAT_REFUSE_LEGACY_TOKENS)"
  if [ -n "$got" ]; then
    fail "PAT_REFUSE_LEGACY_TOKENS renders by default (null), expected absent: $got"; bad=1
  fi
  for value in true false; do
    got="$(backend_env_value PAT_REFUSE_LEGACY_TOKENS --set "backend.settings.patRefuseLegacyTokens=$value")"
    if [ "$got" = "RENDER-ERROR" ]; then
      fail "backend.settings.patRefuseLegacyTokens=$value does not render"; bad=1
      continue
    fi
    if ! grep -qE "^deployment/backend=$value\$" <<< "$got"; then
      fail "backend.settings.patRefuseLegacyTokens=$value: the backend container does not get PAT_REFUSE_LEGACY_TOKENS=$value: ${got:-<none>}"; bad=1
    fi
    if grep -vqE "=$value\$" <<< "$got"; then
      fail "backend.settings.patRefuseLegacyTokens=$value renders a different value: $got"; bad=1
    fi
  done
  [ "$bad" -eq 0 ] && pass "PAT_REFUSE_LEGACY_TOKENS is absent when backend.settings.patRefuseLegacyTokens is null, and renders true or false in the backend container when set"
}

# 17c. An EMAIL_VERIFICATION variable makes the site admin switch "Require email
# confirmation" read-only, so the default render must not have one (#3647). The
# shipped production, development and demo values set the mode on purpose.
check_email_verification() {
  section "17c. EMAIL_VERIFICATION is absent by default and renders when set (#3647)"
  local got bad=0 value
  got="$(backend_env_value EMAIL_VERIFICATION)"
  if [ -n "$got" ]; then
    fail "EMAIL_VERIFICATION renders by default, which makes the site admin switch read-only: $got"; bad=1
  fi
  for value in optional mandatory none; do
    got="$(backend_env_value EMAIL_VERIFICATION --set "backend.settings.emailVerification=$value")"
    if ! grep -qE "^deployment/backend=$value\$" <<< "$got"; then
      fail "backend.settings.emailVerification=$value: the backend container does not get EMAIL_VERIFICATION=$value: ${got:-<none>}"; bad=1
    fi
  done
  for value in prod:mandatory dev:none demo:none; do
    got="$(yq '.backend.settings.emailVerification' "$CHART_UNDER_TEST/values-${value%%:*}.yaml")"
    if [ "$got" != "${value#*:}" ]; then
      fail "values-${value%%:*}.yaml sets emailVerification to '$got', expected '${value#*:}'"; bad=1
    fi
  done
  [ "$bad" -eq 0 ] && pass "EMAIL_VERIFICATION is absent by default, renders when backend.settings.emailVerification is set, and the shipped values files set it"
}

# ---------------------------------------------------------------------------
# 17d. CSRF_COOKIE_DOMAIN passes through only when set (#3579).
# ---------------------------------------------------------------------------
check_csrf_cookie_domain() {
  section "17d. CSRF_COOKIE_DOMAIN is absent when empty and renders the set value (#3579)"
  local got bad=0
  got="$(backend_env_value CSRF_COOKIE_DOMAIN)"
  if [ -n "$got" ]; then
    fail "CSRF_COOKIE_DOMAIN renders by default, expected absent: $got"; bad=1
  fi
  got="$(backend_env_value CSRF_COOKIE_DOMAIN --set backend.settings.csrfCookieDomain=example.com)"
  if ! grep -qE "^deployment/backend=example\.com\$" <<< "$got"; then
    fail "backend.settings.csrfCookieDomain: the backend container does not get CSRF_COOKIE_DOMAIN: ${got:-<none>}"; bad=1
  fi
  [ "$bad" -eq 0 ] && pass "CSRF_COOKIE_DOMAIN is absent by default, and renders the set value"
}

# ---------------------------------------------------------------------------
# 17c. SECURE_HSTS_SECONDS passes through only when set, 0 included (#3347).
# ---------------------------------------------------------------------------
check_secure_hsts_seconds() {
  section "17c. SECURE_HSTS_SECONDS is absent when null and renders the set value, 0 included (#3347)"
  local got bad=0 value
  got="$(backend_env_value SECURE_HSTS_SECONDS)"
  if [ -n "$got" ]; then
    fail "SECURE_HSTS_SECONDS renders by default (null), expected absent: $got"; bad=1
  fi
  for value in 0 31536000; do
    got="$(backend_env_value SECURE_HSTS_SECONDS --set "backend.settings.secureHstsSeconds=$value")"
    if ! grep -qE "^deployment/backend=$value\$" <<< "$got" || grep -vqE "=$value\$" <<< "$got"; then
      fail "backend.settings.secureHstsSeconds=$value: the backend container does not get SECURE_HSTS_SECONDS=$value: ${got:-<none>}"; bad=1
    fi
  done
  [ "$bad" -eq 0 ] && pass "SECURE_HSTS_SECONDS is absent when backend.settings.secureHstsSeconds is null, and renders the set value, 0 included"
}

# ---------------------------------------------------------------------------
# 18. The opt-in DB connection pool renders only when enabled (#1958).
# ---------------------------------------------------------------------------
check_db_pool() {
  section "18. DATABASE_POOL is absent by default and renders without error when backend.settings.dbPool is missing or null (#1958)"
  local got bad=0
  got="$(backend_env_value DATABASE_POOL)"
  if [ -n "$got" ]; then
    fail "DATABASE_POOL renders by default, expected absent: $got"; bad=1
  fi
  # `helm upgrade --reuse-values` from 1.2 carries no dbPool key at all.
  got="$(backend_env_value DATABASE_POOL --set backend.settings.dbPool=null)"
  if [ "$got" = "RENDER-ERROR" ]; then
    fail "backend.settings.dbPool=null does not render (nil pointer on .enabled?)"; bad=1
  elif [ -n "$got" ]; then
    fail "backend.settings.dbPool=null renders DATABASE_POOL, expected absent: $got"; bad=1
  fi
  got="$(backend_env_value DATABASE_POOL --set backend.settings.dbPool.enabled=true)"
  if ! grep -qE '^deployment/backend=true$' <<< "$got"; then
    fail "backend.settings.dbPool.enabled=true: the backend container does not get DATABASE_POOL=true: ${got:-<none>}"; bad=1
  fi
  # Distinct values so a min/max swap fails.
  local sizes=(--set backend.settings.dbPool.enabled=true --set backend.settings.dbPool.minSize=3 --set backend.settings.dbPool.maxSize=7)
  got="$(backend_env_value DATABASE_POOL_MIN_SIZE "${sizes[@]}")"
  if ! grep -qE '^deployment/backend=3$' <<< "$got" || grep -vqE '=3$' <<< "$got"; then
    fail "dbPool.minSize=3 does not render DATABASE_POOL_MIN_SIZE=3 everywhere: ${got:-<none>}"; bad=1
  fi
  got="$(backend_env_value DATABASE_POOL_MAX_SIZE "${sizes[@]}")"
  if ! grep -qE '^deployment/backend=7$' <<< "$got" || grep -vqE '=7$' <<< "$got"; then
    fail "dbPool.maxSize=7 does not render DATABASE_POOL_MAX_SIZE=7 everywhere: ${got:-<none>}"; bad=1
  fi
  # minSize above maxSize (also minSize 11 against the default maxSize 10) must fail the render.
  got="$(backend_env_value DATABASE_POOL --set backend.settings.dbPool.enabled=true --set backend.settings.dbPool.minSize=8 --set backend.settings.dbPool.maxSize=4)"
  if [ "$got" != "RENDER-ERROR" ]; then
    fail "dbPool.minSize=8 > maxSize=4 should fail the render but did not: ${got:-<none>}"; bad=1
  fi
  got="$(backend_env_value DATABASE_POOL --set backend.settings.dbPool.enabled=true --set backend.settings.dbPool.minSize=11)"
  if [ "$got" != "RENDER-ERROR" ]; then
    fail "dbPool.minSize=11 with the default maxSize 10 should fail the render but did not: ${got:-<none>}"; bad=1
  fi
  [ "$bad" -eq 0 ] && pass "DATABASE_POOL is absent by default and with dbPool null, and true in the backend container when enabled"
}

check_git_lens_max_pages() {
  section "18b. GIT_LENS_MAX_PAGES is absent by default and renders the set value in every backend-image container (#1580)"
  local got bad=0
  got="$(backend_env_value GIT_LENS_MAX_PAGES)"
  if [ -n "$got" ]; then
    fail "GIT_LENS_MAX_PAGES renders by default, expected absent: $got"; bad=1
  fi
  got="$(backend_env_value GIT_LENS_MAX_PAGES --set backend.settings.gitLensMaxPages=5)"
  if ! grep -qE '^deployment/backend=5$' <<< "$got" || grep -vqE '=5$' <<< "$got"; then
    fail "gitLensMaxPages=5 does not render GIT_LENS_MAX_PAGES=5 everywhere: ${got:-<none>}"; bad=1
  fi
  # The schema bounds it to 1..10, matching the backend clamp.
  for v in 0 11; do
    got="$(backend_env_value GIT_LENS_MAX_PAGES --set "backend.settings.gitLensMaxPages=$v")"
    if [ "$got" != "RENDER-ERROR" ]; then
      fail "gitLensMaxPages=$v should fail schema validation but rendered: ${got:-<none>}"; bad=1
    fi
  done
  [ "$bad" -eq 0 ] && pass "GIT_LENS_MAX_PAGES is absent by default, renders the set value in the backend container, and is bounded 1..10 by the schema"
}

check_git_lens_instance_fetch_budget() {
  section "18b2. GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET is absent by default and renders the set value in every backend-image container (#3147)"
  local got bad=0
  got="$(backend_env_value GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET)"
  if [ -n "$got" ]; then
    fail "GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET renders by default, expected absent: $got"; bad=1
  fi
  got="$(backend_env_value GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET --set backend.settings.gitLensGitlabInstanceFetchBudget=40)"
  if ! grep -qE '^deployment/backend=40$' <<< "$got" || grep -vqE '=40$' <<< "$got"; then
    fail "gitLensGitlabInstanceFetchBudget=40 does not render GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET=40 everywhere: ${got:-<none>}"; bad=1
  fi
  got="$(backend_env_value GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET --set backend.settings.gitLensGitlabInstanceFetchBudget=-1)"
  if [ "$got" != "RENDER-ERROR" ]; then
    fail "gitLensGitlabInstanceFetchBudget=-1 should fail schema validation but rendered: ${got:-<none>}"; bad=1
  fi
  [ "$bad" -eq 0 ] && pass "GIT_LENS_GITLAB_INSTANCE_FETCH_BUDGET is absent by default, renders the set value in the backend container, and the schema refuses a negative value"
}

check_git_lens_gitlab() {
  section "18c. GIT_LENS_GITLAB_URL / GIT_LENS_GITLAB_TOKEN are absent by default; the URL is https-only; the token needs the lens on (#1645)"
  local got bad=0
  for name in GIT_LENS_GITLAB_URL GIT_LENS_GITLAB_TOKEN; do
    got="$(backend_env_value "$name")"
    if [ -n "$got" ]; then
      fail "$name renders by default, expected absent: $got"; bad=1
    fi
  done
  got="$(backend_env_value GIT_LENS_GITLAB_URL --set backend.settings.gitLensGitlabUrl=https://git.example.com)"
  if ! grep -qE '^deployment/backend=https://git.example.com$' <<< "$got"; then
    fail "gitLensGitlabUrl does not render GIT_LENS_GITLAB_URL on the backend: ${got:-<none>}"; bad=1
  fi
  got="$(backend_env_value GIT_LENS_GITLAB_URL --set backend.settings.gitLensGitlabUrl=http://git.example.com)"
  if [ "$got" != "RENDER-ERROR" ]; then
    fail "an http:// gitLensGitlabUrl should fail schema validation but rendered: ${got:-<none>}"; bad=1
  fi
  # A token with the lens off renders nothing: the variable would be dead weight.
  got="$(backend_env_value GIT_LENS_GITLAB_TOKEN --set secret.gitLensGitlabToken=structure-check-token)"
  if [ -n "$got" ]; then
    fail "GIT_LENS_GITLAB_TOKEN renders with the lens off: $got"; bad=1
  fi
  got="$(backend_env_value GIT_LENS_GITLAB_TOKEN --set backend.settings.gitLensEnabled=true --set secret.gitLensGitlabToken=structure-check-token)"
  if ! grep -qE '^deployment/backend=' <<< "$got"; then
    fail "gitLensEnabled + secret.gitLensGitlabToken does not render GIT_LENS_GITLAB_TOKEN on the backend: ${got:-<none>}"; bad=1
  fi
  # The token is a secretKeyRef, never a literal value in the pod spec.
  if grep -q 'structure-check-token' <<< "$got"; then
    fail "GIT_LENS_GITLAB_TOKEN renders the token as a literal env value: $got"; bad=1
  fi
  # existingSecret path: an optional secretKeyRef, so a Secret without the key
  # keeps the lens anonymous instead of failing the pod.
  got="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set secret.existingSecret=my-secret --set backend.settings.gitLensEnabled=true 2>&1)"
  got="$(NAME=GIT_LENS_GITLAB_TOKEN yq 'select(.kind == "Deployment" and (.metadata.name | test("backend$"))) | .spec.template.spec.containers[].env[] | select(.name == env(NAME)) | .valueFrom.secretKeyRef | .name + "/" + .key + "/" + (.optional | tostring)' <<< "$got" | grep -vE '^(---)?$' | sort -u)"
  if [ "$got" != "my-secret/git-lens-gitlab-token/true" ]; then
    fail "existingSecret + gitLensEnabled does not render GIT_LENS_GITLAB_TOKEN as an optional secretKeyRef to git-lens-gitlab-token: ${got:-<none>}"; bad=1
  fi
  # existingSecret without the lens on renders no token variable.
  got="$(backend_env_value GIT_LENS_GITLAB_TOKEN --set secret.existingSecret=my-secret)"
  if [ -n "$got" ]; then
    fail "GIT_LENS_GITLAB_TOKEN renders with existingSecret but the lens off: $got"; bad=1
  fi
  [ "$bad" -eq 0 ] && pass "GIT_LENS_GITLAB_URL / GIT_LENS_GITLAB_TOKEN are absent by default, the URL is https-only, and the token is a Secret reference rendered only with the lens on"
}

# ---------------------------------------------------------------------------
# 19. The webhook-secret sweep CronJob survives `--reuse-values` (#2119).
# ---------------------------------------------------------------------------
check_sweep_webhook_secrets_fallback() {
  section "19. The sweep_webhook_secrets CronJob renders when scheduledJobs.sweepWebhookSecrets is missing, and not when scheduledJobs is off (#2119)"
  local got bad=0 rendered
  # `helm upgrade --reuse-values` from 1.2 carries no sweepWebhookSecrets key.
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set scheduledJobs.enabled=true --set scheduledJobs.sweepWebhookSecrets=null 2>&1)" \
    || { fail "scheduledJobs.sweepWebhookSecrets=null does not render: $(head -c 300 <<< "$rendered")"; return 0; }
  got="$(grep -c 'sweep_webhook_secrets' <<< "$rendered" || true)"
  if [ "$got" -lt 1 ]; then
    fail "scheduledJobs.sweepWebhookSecrets=null renders no sweep_webhook_secrets CronJob (the sweep is silently lost on --reuse-values)"; bad=1
  fi
  if ! grep -qF 'schedule: "0 4 * * *"' <<< "$rendered"; then
    fail "the missing-key fallback does not use the shipped schedule 0 4 * * *"; bad=1
  fi
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set scheduledJobs.enabled=false 2>&1)" \
    || { fail "scheduledJobs.enabled=false does not render"; return 0; }
  got="$(grep -c 'sweep_webhook_secrets' <<< "$rendered" || true)"
  if [ "$got" -ne 0 ]; then
    fail "scheduledJobs.enabled=false still renders the sweep_webhook_secrets CronJob"; bad=1
  fi
  # The expired-session cleanup has the same fallback.
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set scheduledJobs.enabled=true --set scheduledJobs.clearSessions=null 2>&1)" \
    || { fail "scheduledJobs.clearSessions=null does not render: $(head -c 300 <<< "$rendered")"; return 0; }
  if ! grep -qw 'clearsessions' <<< "$rendered" || ! grep -qF 'schedule: "30 4 * * *"' <<< "$rendered"; then
    fail "scheduledJobs.clearSessions=null renders no clearsessions CronJob at 30 4 * * * (the cleanup is silently lost on --reuse-values)"; bad=1
  fi
  [ "$bad" -eq 0 ] && pass "the sweep CronJob renders with the key missing (0 4 * * *) and is absent when scheduledJobs is off"
}

# ---------------------------------------------------------------------------
# 20. The dispatcher egress NetworkPolicy is opt-in and shaped right (#2067).
# ---------------------------------------------------------------------------
check_dispatcher_egress_policy() {
  section "20. The webhook dispatcher egress NetworkPolicy renders only when both the dispatcher and its networkPolicy are enabled, and denies cluster-internal ranges (#2067)"
  local bad=0 rendered name="webhook-dispatcher-egress"
  # RENDER_ARGS already turns the dispatcher on (section 7), so the default
  # render proves "dispatcher on, networkPolicy off renders no policy".
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" 2>&1)" || { fail "default render failed"; return; }
  if grep -q "$name" <<< "$rendered"; then
    fail "the dispatcher egress policy renders by default, expected absent"; bad=1
  fi
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set webhooks.dispatcher.enabled=true --set webhooks.dispatcher.networkPolicy.enabled=true --set-json 'webhooks.dispatcher.networkPolicy.allowedCIDRs=["10.20.0.5/32"]' 2>&1)" || { fail "render with the dispatcher egress policy on failed"; return; }
  local pol excepts cidrs
  pol="$(yq "select(.kind == \"NetworkPolicy\" and (.metadata.name | test(\"$name\")))" <<< "$rendered")"
  if [ -z "$pol" ]; then
    fail "the dispatcher egress policy does not render when enabled"; bad=1
  else
    if ! grep -q "app.kubernetes.io/component: webhook-dispatcher" <<< "$pol"; then
      fail "the dispatcher egress policy does not select the webhook-dispatcher pod"; bad=1
    fi
    if [ "$(yq '.spec.policyTypes | join(",")' <<< "$pol")" != "Egress" ]; then
      fail "the dispatcher egress policy is not Egress-only"; bad=1
    fi
    # Captured, not piped into `grep -q`: its early exit SIGPIPEs yq under pipefail.
    excepts="$(yq '.spec.egress[].to[].ipBlock.except[]?' <<< "$pol")"
    cidrs="$(yq '.spec.egress[].to[].ipBlock.cidr?' <<< "$pol")"
    if ! grep -qx "169.254.0.0/16" <<< "$excepts"; then
      fail "the public egress rule does not except the cluster-internal ranges"; bad=1
    fi
    if ! grep -qx "10.20.0.5/32" <<< "$cidrs"; then
      fail "an allowedCIDRs entry does not reach the policy"; bad=1
    fi
  fi
  # Demo mode: the demo egress policy already selects the dispatcher (it is a
  # datastore client) and allows only DNS and the datastores. NetworkPolicies are
  # additive, so this policy's public egress rule must never render on top of it.
  local demo_out="$RUN_TMP/helm-demo-dispatcher.yaml"
  if ! render_demo "$demo_out" --set webhooks.dispatcher.enabled=true --set webhooks.dispatcher.networkPolicy.enabled=true; then
    fail "demo render with the dispatcher and its egress policy on failed: $(head -3 "$RUN_TMP/helm-demo-render-err.txt")"; bad=1
  else
    if grep -q "$name" "$demo_out"; then
      fail "the dispatcher egress policy renders in demo mode, reopening public egress the demo egress policy closes"; bad=1
    fi
    if ! grep -q "demo-egress" "$demo_out"; then
      fail "the demo render has no demo-egress policy, so the case above proves nothing"; bad=1
    fi
  fi
  [ "$bad" -eq 0 ] && pass "the dispatcher egress policy is absent unless dispatcher and networkPolicy are both enabled (the dispatcher alone renders none) and never renders in demo mode, is Egress-only on the dispatcher pod, excepts the internal ranges, and carries allowedCIDRs"
}

# ---------------------------------------------------------------------------
# 27. Object storage for attachments (#1466).
# ---------------------------------------------------------------------------
# Off renders no trace of it. On, the non-secret settings reach every container
# that loads settings, the access key reaches the backend app container alone,
# and the backup CronJob records the run as database only.
check_object_storage() {
  section "27. Object storage: off leaves no trace, keys in the backend app container only, bad values refused (#1466)"
  local bad=0 out got cj
  # Env entries and the pod key, not any mention: the backup ConfigMap carries backup.sh.
  if grep -qE 'name: MEDIA_STORAGE|name: MEDIA_S3_|serviceAccountName:' "$RENDERED"; then
    fail "the default render mentions object storage or a ServiceAccount — it must be unchanged"; bad=1
  fi
  local on=(--set backend.objectStorage.enabled=true --set backend.objectStorage.bucket=drill
    --set backend.objectStorage.region=us-east-1 --set backend.objectStorage.existingSecret=s3-keys
    --set backend.serviceAccountName=drill-sa --set backup.enabled=true)
  if out="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" "${on[@]}" 2>&1)"; then
    got="$(yq -N '.. | select(tag == "!!map" and has("env") and has("name")) | select([.env[] | select(.name == "MEDIA_S3_ACCESS_KEY_ID" or .name == "MEDIA_S3_SECRET_ACCESS_KEY")] | length > 0) | .name' <<< "$out" | tr '\n' ' ')"
    [ "$got" = "backend " ] || { fail "the object-storage keys must reach the backend app container only (got '$got')"; bad=1; }
    got="$(yq -N '.. | select(tag == "!!map" and has("env")) | select([.env[] | select(.name == "DJANGO_SECRET_KEY")] | length > 0) | "secret=" + ([.env[] | select(.name == "DJANGO_SECRET_KEY")] | length | tostring) + " v=" + ([.env[] | select(.name == "MEDIA_STORAGE") | .value] | join(","))' <<< "$out" | grep '^secret=1' | sort -u)" || true
    [ "$got" = "secret=1 v=s3" ] || { fail "every container that loads settings needs MEDIA_STORAGE=s3 (got '$(tr '\n' ';' <<< "$got")')"; bad=1; }
    got="$(yq -N 'select(.kind == "Deployment" and .spec.template.spec.serviceAccountName == "drill-sa") | .metadata.name' <<< "$out")"
    [[ "$got" == *-backend && "$got" != *$'\n'* ]] || { fail "serviceAccountName must be set on the backend Deployment only (got '$got')"; bad=1; }
    cj="$(yq 'select(.kind == "CronJob" and (.metadata.name | test("-backup$")))' <<< "$out")"
    got="$(yq '.spec.jobTemplate.spec.template.spec | ([.volumes[] | select(.name == "media")] | length | tostring) + " " + ([.containers[0].env[] | select(.name == "BACKUP_SKIP_MEDIA") | .value] | join(""))' <<< "$cj")"
    [ "$got" = "0 1" ] || { fail "with object storage the backup must mount no media volume and skip media (got '$got')"; bad=1; }
  else
    fail "backend.objectStorage does not render: $(first_line <<< "$out")"; bad=1
  fi
  local refused
  for refused in backend.objectStorage.enabled=true backend.objectStorage.bucket=drill; do
    if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set "$refused" >/dev/null 2>&1; then
      fail "--set $refused alone must fail the render: the backend would not start"; bad=1
    fi
  done
  if out="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" "${on[@]}" \
      --set backend.objectStorage.endpointUrl=https://drilluser:drillpw@s3.example.test 2>&1)"; then
    fail "an endpointUrl with a user name and password must fail the render"; bad=1
  elif ! grep -qF "must not contain a user name or password" <<< "$out" || grep -qE 'drilluser|drillpw' <<< "$out"; then
    fail "the endpointUrl userinfo refusal must give its own message and never repeat the value"; bad=1
  fi
  [ "$bad" -eq 0 ] && pass "object storage is absent when off, gives keys to the backend app container only, and refuses incomplete values"
  return 0
}

run_all_checks() {
  check_migrate_placement
  check_secret_rotation_reaches_migrate
  check_env_contract
  check_nginx_upstream
  check_forwarded_proto
  check_request_log
  check_spa_cache_policy
  check_frontend_security_headers
  check_frontend_image_headers
  check_probe_paths
  check_transport_limits
  check_netpol_coverage
  check_manage_commands
  check_demo_mode
  check_demo_guards
  check_image_pins
  check_valkey_auth
  check_valkey_maxmemory
  check_valkey_unprotected_notes
  check_external_redis_auth
  check_legacy_redis_alias
  check_email_password_wiring
  check_pod_hardening
  check_database_url_encoding
  check_allowed_hosts_not_widened
  check_postgres_password_guard
  check_num_proxies_default
  check_client_address_settings
  check_feature_flags
  check_pat_refuse_legacy_tokens
  check_email_verification
  check_csrf_cookie_domain
  check_secure_hsts_seconds
  check_db_pool
  check_git_lens_max_pages
  check_git_lens_instance_fetch_budget
  check_git_lens_gitlab
  check_sweep_webhook_secrets_fallback
  check_dispatcher_egress_policy
  check_share_cache_and_rollout
  check_backup_job
  check_outbound_ca
  check_analytics_process
  check_metrics
  check_log_format
  check_object_storage
}

# ---------------------------------------------------------------------------
# 22. The backup CronJob runs the shipped scripts and keeps data on uninstall (#1464).
# ---------------------------------------------------------------------------
# One backup engine for Compose and Helm (#2626/#1464): the chart ships
# files/backup.sh and files/restore.sh, which must be byte-identical to
# scripts/ — a drift would let the two install paths disagree about the dump
# format or the integrity checks, and only the Compose path is drilled live
# (scripts/prod-compose-drill.sh step 9). The CronJob must actually run that
# script in container mode, read media through a READ-ONLY mount, and be absent
# unless enabled. Both PVCs carry helm.sh/resource-policy: keep by default, so
# `helm uninstall` deletes neither the attachments nor their backups.
STRUCTURE_CHECK_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
check_backup_job() {
  section "22. Backup CronJob runs files/backup.sh (== scripts/backup.sh), media read-only, PVCs kept on uninstall (#1464)"
  local bad=0 f cj got rendered
  for f in backup.sh restore.sh; do
    if ! cmp -s "$CHART_UNDER_TEST/files/$f" "$STRUCTURE_CHECK_ROOT/scripts/$f"; then
      fail "helm/visiban/files/$f differs from scripts/$f — copy it (cp scripts/$f helm/visiban/files/) so Compose and Helm run the same backup code"; bad=1
    fi
  done
  got="$(yq 'select(.kind == "ConfigMap" and (.metadata.name | test("-backup-scripts$"))) | .data."backup.sh"' "$RENDERED")"
  if [ "$got" != "$(cat "$STRUCTURE_CHECK_ROOT/scripts/backup.sh")" ]; then
    fail "the rendered backup-scripts ConfigMap's backup.sh is not scripts/backup.sh verbatim"; bad=1
  fi
  cj="$(yq 'select(.kind == "CronJob" and (.metadata.name | test("-backup$")))' "$RENDERED")"
  if [ -z "$cj" ]; then
    fail "backup.enabled=true renders no backup CronJob"; return 0
  fi
  got="$(yq '.spec.jobTemplate.spec.template.spec.containers[0].command | join(" ")' <<< "$cj")"
  [ "$got" = "/bin/sh /opt/visiban/backup.sh" ] || { fail "the backup CronJob runs '$got', not /bin/sh /opt/visiban/backup.sh"; bad=1; }
  got="$(yq '.spec.jobTemplate.spec.template.spec.containers[0].env[] | select(.name == "VISIBAN_BACKUP_MODE") | .value' <<< "$cj")"
  [ "$got" = "container" ] || { fail "the backup CronJob does not set VISIBAN_BACKUP_MODE=container (got '$got')"; bad=1; }
  got="$(yq '.spec.jobTemplate.spec.template.spec.containers[0].volumeMounts[] | select(.mountPath == "/app/media") | .readOnly' <<< "$cj")"
  [ "$got" = "true" ] || { fail "the backup CronJob mounts /app/media read-write (readOnly: '$got') — a backup must never be able to change the data it copies"; bad=1; }
  got="$(yq '.spec.jobTemplate.spec.template.spec.containers[0].env[] | select(.name == "DATABASE_URL") | .valueFrom.secretKeyRef.key' <<< "$cj")"
  [ "$got" = "database-url" ] || { fail "the backup CronJob does not read DATABASE_URL from the database-url secret key (got '$got')"; bad=1; }
  got="$(yq 'select(.kind == "PersistentVolumeClaim" and (.metadata.name | test("-media$"))) | .metadata.annotations."helm.sh/resource-policy"' "$RENDERED")"
  [ "$got" = "keep" ] || { fail "the media PVC lacks helm.sh/resource-policy: keep (got '$got') — helm uninstall deletes every attachment"; bad=1; }
  got="$(yq 'select(.kind == "PersistentVolumeClaim" and (.metadata.name | test("-backup$"))) | .metadata.annotations."helm.sh/resource-policy"' "$RENDERED")"
  [ "$got" = "keep" ] || { fail "the backup PVC lacks helm.sh/resource-policy: keep (got '$got') — helm uninstall deletes the backups with the data"; bad=1; }
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backup.includeMedia=false 2>&1)" \
    || { fail "backup.includeMedia=false does not render: $(head -c 300 <<< "$rendered")"; return 0; }
  got="$(yq 'select(.kind == "CronJob" and (.metadata.name | test("-backup$"))) | .spec.jobTemplate.spec.template.spec.containers[0].env[] | select(.name == "BACKUP_SKIP_MEDIA") | .value' <<< "$rendered")"
  [ "$got" = "1" ] || { fail "backup.includeMedia=false does not set BACKUP_SKIP_MEDIA=1 (got '$got')"; bad=1; }
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backup.enabled=false 2>&1)" \
    || { fail "backup.enabled=false does not render"; return 0; }
  if grep -qE 'name: .*-backup(-scripts)?$' <<< "$rendered"; then
    fail "backup.enabled=false still renders a backup CronJob, PVC or ConfigMap — an upgrade must create nothing"; bad=1
  fi
  [ "$bad" -eq 0 ] && pass "the backup CronJob runs the shipped scripts/backup.sh in container mode, mounts media read-only, both PVCs are kept on uninstall, and nothing renders when off"
  return 0
}

# ---------------------------------------------------------------------------
# 23. Extra outbound-TLS roots (#3001).
# ---------------------------------------------------------------------------
# backend.outboundTls.extraCA mounts an operator's CA bundle and sets
# OUTBOUND_TLS_EXTRA_CA_FILE. settings.py refuses to start when that file is
# missing, so the variable and the read-only mount must travel together into
# EVERY backend-image container (anything carrying DJANGO_SECRET_KEY, i.e.
# visiban.backendEnv), and each such pod must declare the volume. Off, nothing
# renders. Both sources at once, or an empty key, must refuse to render.
OUTBOUND_CA_BASE_ARGS=()
outbound_ca_rows() {
  # One "<kind>/<container> var=<b> mount=<b> vol=<b>" line per container that
  # imports Django settings. Extra args are helm flags; RENDER-ERROR on failure.
  local rendered
  # OUTBOUND_CA_BASE_ARGS, when set, replaces RENDER_ARGS (the demo render, below).
  local base=("${RENDER_ARGS[@]}")
  [ "${#OUTBOUND_CA_BASE_ARGS[@]}" -gt 0 ] && base=("${OUTBOUND_CA_BASE_ARGS[@]}")
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${base[@]}" "$@" 2>&1)" \
    || { echo "RENDER-ERROR"; return 0; }
  yq '.kind as $k | (.spec.template.spec // .spec.jobTemplate.spec.template.spec // .spec) as $p
    | (($p.containers // []) + ($p.initContainers // []))[]
    | select((.env // []) | any_c(.name == "DJANGO_SECRET_KEY"))
    | $k + "/" + .name
      + " var=" + ((.env // []) | any_c(.name == "OUTBOUND_TLS_EXTRA_CA_FILE" and .value == "/etc/visiban/outbound-ca/ca-bundle.pem") | tostring)
      + " mount=" + ((.volumeMounts // []) | any_c(.name == "outbound-tls-extra-ca" and .mountPath == "/etc/visiban/outbound-ca" and .readOnly == true) | tostring)
      + " vol=" + (($p.volumes // []) | any_c(.name == "outbound-tls-extra-ca") | tostring)' <<< "$rendered" \
    | grep -vE '^(---)?$' || true
}

check_outbound_ca() {
  section "23. backend.outboundTls.extraCA: nothing by default; when set, every backend-image container gets OUTBOUND_TLS_EXTRA_CA_FILE with a read-only mount and its pod the volume (#3001)"
  local bad=0 got src rendered
  if grep -qE 'OUTBOUND_TLS_EXTRA_CA_FILE|outbound-tls-extra-ca' "$RENDERED"; then
    fail "the default render carries OUTBOUND_TLS_EXTRA_CA_FILE or the outbound-tls-extra-ca volume; it must render nothing when unset"; bad=1
  fi
  for src in existingConfigMap existingSecret; do
    got="$(outbound_ca_rows --set webhooks.dispatcher.enabled=true --set "backend.outboundTls.extraCA.$src=corp-ca")"
    if [ "$got" = "RENDER-ERROR" ] || [ -z "$got" ]; then
      fail "backend.outboundTls.extraCA.$src=corp-ca does not render any backend-image container"; bad=1; continue
    fi
    if grep -q '=false' <<< "$got"; then
      fail "with extraCA.$src set, a backend-image container lacks the env var, the read-only mount or its pod volume: $(grep '=false' <<< "$got" | tr '\n' ';')"; bad=1
    fi
    if ! grep -q '^Deployment/backend ' <<< "$got" || ! grep -q '^Deployment/webhook-dispatcher ' <<< "$got"; then
      fail "with extraCA.$src set, the backend or webhook-dispatcher container is missing from the scan: $(tr '\n' ';' <<< "$got")"; bad=1
    fi
  done
  # The demo seed Job and demo reset CronJob also include visiban.backendEnv and
  # run settings.py (the reset CronJob's container is also named demo-seed), so they need the same env var, read-only mount and volume.
  local demo_base=() a
  while IFS= read -r a; do demo_base+=("$a"); done < <(demo_args "$CHART_UNDER_TEST")
  OUTBOUND_CA_BASE_ARGS=("${demo_base[@]}")
  got="$(outbound_ca_rows --set backend.outboundTls.extraCA.existingConfigMap=corp-ca)"
  OUTBOUND_CA_BASE_ARGS=()
  if [ "$got" = "RENDER-ERROR" ] || [ -z "$got" ]; then
    fail "the demo render with extraCA set does not render any backend-image container"; bad=1
  else
    grep -q '=false' <<< "$got" && { fail "demo render with extraCA set: a backend-image container lacks the env var, the read-only mount or its pod volume: $(grep '=false' <<< "$got" | tr '\n' ';')"; bad=1; }
    if ! grep -q '^Job/demo-seed ' <<< "$got" || ! grep -q '^CronJob/demo-seed ' <<< "$got"; then
      fail "demo render with extraCA set: the demo seed Job or demo reset CronJob is missing from the scan: $(tr '\n' ';' <<< "$got")"; bad=1
    fi
  fi
  rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backend.outboundTls.extraCA.existingConfigMap=corp-ca 2>&1)" || true
  got="$(yq 'select(.kind == "Deployment" and (.metadata.name | test("backend$"))) | .spec.template.spec.volumes[] | select(.name == "outbound-tls-extra-ca") | .configMap.name + ":" + .configMap.items[0].key + ":" + .configMap.items[0].path' <<< "$rendered")"
  [ "$got" = "corp-ca:ca-bundle.pem:ca-bundle.pem" ] || { fail "the ConfigMap source does not project key ca-bundle.pem to ca-bundle.pem from corp-ca (got '$got')"; bad=1; }
  if rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backend.outboundTls.extraCA.existingConfigMap=a --set backend.outboundTls.extraCA.existingSecret=b 2>&1)"; then
    fail "extraCA with both existingConfigMap and existingSecret renders; it must refuse"; bad=1
  fi
  if rendered="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backend.outboundTls.extraCA.existingSecret=b --set backend.outboundTls.extraCA.key= 2>&1)"; then
    fail "extraCA with an empty key renders; it must refuse"; bad=1
  fi
  [ "$bad" -eq 0 ] && pass "OUTBOUND_TLS_EXTRA_CA_FILE and its read-only mount render together in every backend-image container only when set, and conflicting or keyless sources are refused"
  return 0
}

# ---------------------------------------------------------------------------
# 21. Share-board cache TTL, backend autoscaling and graceful shutdown (#2380, #1466).
# ---------------------------------------------------------------------------
check_share_cache_and_rollout() {
  section "21. SHARE_BOARD_CACHE_TTL_SECONDS keeps 0, backendAutoscaling drops replicas, graceful-shutdown knobs render (#2380, #1466)"
  local got bad=0 out
  got="$(backend_env_value SHARE_BOARD_CACHE_TTL_SECONDS)"
  if [ -n "$got" ]; then
    fail "SHARE_BOARD_CACHE_TTL_SECONDS renders by default, expected absent: $got"; bad=1
  fi
  # 0 is falsy in a Go template; it must still render (it turns the cache off).
  got="$(backend_env_value SHARE_BOARD_CACHE_TTL_SECONDS --set backend.settings.shareBoardCacheTtlSeconds=0)"
  if ! grep -qE '^deployment/backend=0$' <<< "$got"; then
    fail "shareBoardCacheTtlSeconds=0 does not render SHARE_BOARD_CACHE_TTL_SECONDS=\"0\": ${got:-<none>}"; bad=1
  fi
  got="$(backend_env_value SHARE_BOARD_CACHE_TTL_SECONDS --set backend.settings.shareBoardCacheTtlSeconds=-5)"
  if ! grep -qE '^deployment/backend=-5$' <<< "$got"; then
    fail "shareBoardCacheTtlSeconds=-5 does not render SHARE_BOARD_CACHE_TTL_SECONDS=\"-5\": ${got:-<none>}"; bad=1
  fi

  got="$(backend_env_value DIMENSION_MATRIX_CACHE_TTL_SECONDS)"
  if [ -n "$got" ]; then
    fail "DIMENSION_MATRIX_CACHE_TTL_SECONDS renders by default, expected absent: $got"; bad=1
  fi
  got="$(backend_env_value DIMENSION_MATRIX_CACHE_TTL_SECONDS --set backend.settings.dimensionMatrixCacheTtlSeconds=0)"
  if ! grep -qE '^deployment/backend=0$' <<< "$got"; then
    fail "dimensionMatrixCacheTtlSeconds=0 does not render DIMENSION_MATRIX_CACHE_TTL_SECONDS=\"0\": ${got:-<none>}"; bad=1
  fi

  out="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backendAutoscaling.enabled=true 2>&1)" || {
    fail "backendAutoscaling.enabled=true does not render: $out"; out=""; bad=1; }
  if [ -n "$out" ]; then
    if [ "$(yq 'select(.kind == "Deployment" and (.metadata.name | test("backend$"))) | .spec | has("replicas")' <<< "$out" | grep -c true)" -ne 0 ]; then
      fail "backendAutoscaling.enabled=true: the backend Deployment still sets replicas"; bad=1
    fi
    if [ "$(yq 'select(.kind == "HorizontalPodAutoscaler") | .kind' <<< "$out" | grep -c HorizontalPodAutoscaler)" -ne 1 ]; then
      fail "backendAutoscaling.enabled=true does not render exactly one HorizontalPodAutoscaler"; bad=1
    fi
    if [ "$(yq 'select(.kind == "PodDisruptionBudget" and (.metadata.name | test("backend$"))) | .kind' <<< "$out" | grep -c PodDisruptionBudget)" -ne 1 ]; then
      fail "backendAutoscaling.enabled=true does not render the backend PodDisruptionBudget"; bad=1
    fi
  fi

  out="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" \
    --set backend.terminationGracePeriodSeconds=60 --set backend.preStopSleepSeconds=7 \
    --set backend.startupProbe.enabled=true 2>&1)" || { fail "graceful-shutdown values do not render: $out"; out=""; bad=1; }
  if [ -n "$out" ]; then
    local dep
    dep="$(yq 'select(.kind == "Deployment" and (.metadata.name | test("backend$")))' <<< "$out")"
    [ "$(yq '.spec.template.spec.terminationGracePeriodSeconds' <<< "$dep")" = "60" ] \
      || { fail "terminationGracePeriodSeconds=60 does not render in the backend Deployment"; bad=1; }
    [ "$(yq '.spec.template.spec.containers[] | select(.name == "backend") | .lifecycle.preStop.exec.command | join(" ")' <<< "$dep")" = "sleep 7" ] \
      || { fail "preStopSleepSeconds=7 does not render a preStop sleep 7 in the backend container"; bad=1; }
    # Every app container gets one.
    [ "$(yq '[.spec.template.spec.containers[] | select(.startupProbe == null)] | length' <<< "$dep")" = "0" ] \
      || { fail "startupProbe.enabled=true does not render a startupProbe on every backend pod container"; bad=1; }
    local an_dep
    an_dep="$(yq 'select(.kind == "Deployment" and (.metadata.name | test("-analytics$")))' <<< "$out")"
    [ "$(yq '.spec.template.spec.terminationGracePeriodSeconds' <<< "$an_dep")" = "60" ] \
      && [ "$(yq '.spec.template.spec.containers[] | select(.name == "analytics") | .lifecycle.preStop.exec.command | join(" ")' <<< "$an_dep")" = "sleep 7" ] \
      && [ "$(yq '.spec.template.spec.containers[] | select(.name == "analytics") | has("startupProbe")' <<< "$an_dep")" = "true" ] \
      || { fail "the analytics Deployment must get terminationGracePeriodSeconds, the preStop sleep and the startupProbe"; bad=1; }
  fi
  # #1466: minReplicas > maxReplicas fails the render; equal bounds render.
  if out="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" \
    --set backendAutoscaling.enabled=true --set backendAutoscaling.minReplicas=6 2>&1)"; then
    fail "backendAutoscaling.minReplicas above maxReplicas renders"; bad=1
  elif ! grep -q "is greater than backendAutoscaling.maxReplicas" <<< "$out"; then
    fail "backendAutoscaling.minReplicas above maxReplicas fails for another reason: $out"; bad=1
  fi
  helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" \
    --set backendAutoscaling.enabled=true --set backendAutoscaling.minReplicas=5 >/dev/null 2>&1 \
    || { fail "backendAutoscaling.minReplicas equal to maxReplicas does not render"; bad=1; }

  # #1466: the ReadWriteOnce warning follows the HPA, not only backendReplicaCount.
  out="$(render_notes "$CHART_UNDER_TEST" --set backendAutoscaling.enabled=true)" || { fail "NOTES.txt does not render with autoscaling"; bad=1; }
  grep -q "with mediaPersistence.accessModes = \[ReadWriteOnce\]" <<< "$out" \
    || { fail "NOTES.txt does not warn about ReadWriteOnce media when autoscaling is on"; bad=1; }
  out="$(render_notes "$CHART_UNDER_TEST")" || { fail "default NOTES.txt does not render"; bad=1; }
  if grep -q "with mediaPersistence.accessModes = \[ReadWriteOnce\]" <<< "$out"; then
    fail "NOTES.txt warns about ReadWriteOnce media on the single-replica default"; bad=1
  fi
  # #1466: without persistence each replica has its own emptyDir, which must warn too.
  out="$(render_notes "$CHART_UNDER_TEST" --set backendReplicaCount=2 --set backend.mediaPersistence.enabled=false)" \
    || { fail "NOTES.txt does not render with media persistence disabled"; bad=1; }
  grep -q "with mediaPersistence.enabled=false" <<< "$out" \
    || { fail "NOTES.txt does not warn about per-pod media with 2 replicas and persistence disabled"; bad=1; }
  [ "$bad" -eq 0 ] && pass "share-cache TTL keeps 0 and negatives and is absent by default; autoscaling drops replicas and renders HPA + PDB; grace period, preStop and startupProbe render; HPA bounds and the RWO warning hold"
}

# ---------------------------------------------------------------------------
# 24. The analytics process renders as a set, and not at all when disabled.
# ---------------------------------------------------------------------------
# The chart's nginx sends the board analytics routes to their own Deployment
# (#3006), so a CPU-heavy replay cannot slow the interactive requests the
# backend serves and restarting analytics does not affect boards and cards. The
# pieces only work together: a location without the Deployment is an error on
# every analytics page, a pod the NetworkPolicy does not admit is the same with
# NetworkPolicies on, and a policy that admits more than the frontend widens who
# can reach the pod. With backend.analyticsProcess.enabled=false none of them
# may render. The regex itself is pinned against the views by
# backend/boards/tests/test_analytics_process_routing_2881.py.
analytics_dep() {
  yq -N 'select(.kind == "Deployment" and (.metadata.name | test("-analytics$")))' <<< "$1"
}

analytics_process_pieces() {
  # Prints one line per piece present in the render passed as $1. Multi-document
  # yq prints a blank line per non-matching document; sed drops those.
  local render="$1" conf dep loc
  dep="$(analytics_dep "$render")"
  if [ "$(yq -N '.spec.template.spec.containers[] | select(.name == "analytics") | (.command | join(" "))' <<< "$dep" | sed '/^$/d')" = "daphne -b 0.0.0.0 -p 8001 visiban.asgi:application" ]; then
    echo deployment
  fi
  if [ -n "$(yq -N 'select(.kind == "Service" and (.metadata.name | test("-analytics$")) and .spec.selector."app.kubernetes.io/component" == "analytics") | .spec.ports[] | select(.port == 8001 and .targetPort == "analytics") | .name' <<< "$render" | sed '/^$/d')" ]; then
    echo service
  fi
  conf="$(yq 'select(.kind == "ConfigMap" and (.metadata.name | test("nginx$"))) | .data."nginx.conf"' <<< "$render")"
  loc="$(analytics_location "$conf")"
  if grep -qE "proxy_pass[[:space:]]+http://[^;]*-analytics:8001;" <<< "$loc"; then
    echo nginx-location
  fi
  if grep -qE "^[[:space:]]*proxy_connect_timeout 2s;$" <<< "$loc"; then
    echo nginx-connect-timeout
  fi
  # Port 8001 must be admitted from the frontend component and nothing else.
  if [ "$(yq -N 'select(.kind == "NetworkPolicy" and .spec.podSelector.matchLabels."app.kubernetes.io/component" == "analytics") | .spec.ingress[] | select(.ports | any_c(.port == 8001)) | [.from[].podSelector.matchLabels."app.kubernetes.io/component"] | join(",")' <<< "$render" | sed '/^$/d')" = "frontend" ]; then
    echo netpol
  fi
  # Any trace of the analytics process at all, for the disabled render.
  if grep -qE '(port|containerPort): 8001|:8001[ ;]|^  name: .*-analytics$' <<< "$render"; then
    echo any-analytics
  fi
}

check_analytics_process() {
  section "24. Analytics process: Deployment, Service, nginx location and NetworkPolicy render together, and none when disabled"
  local bad=0 on off piece render dep conf
  render="$(cat "$RENDERED")"
  on="$(analytics_process_pieces "$render")"
  for piece in deployment service nginx-location nginx-connect-timeout netpol; do
    if ! grep -qx "$piece" <<< "$on"; then
      fail "default render is missing the analytics $piece (Deployment <fullname>-analytics with daphne on 8001; Service <fullname>-analytics 8001; nginx regex location -> that Service with proxy_connect_timeout 2s; NetworkPolicy 8001 from the frontend only)"
      bad=1
    fi
  done
  local out
  out="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backend.analyticsProcess.enabled=false 2>&1)" || {
    fail "backend.analyticsProcess.enabled=false does not render: $out"; out=""; bad=1; }
  if [ -n "$out" ]; then
    off="$(analytics_process_pieces "$out")"
    if [ -n "$off" ]; then
      fail "backend.analyticsProcess.enabled=false still renders: $(tr '\n' ' ' <<< "$off")"
      bad=1
    fi
  fi
  # The backend pod and Service carry nothing of analytics, and the backend
  # Service selector must not pick up analytics pods.
  if [ -n "$(yq -N 'select(.kind == "Deployment" and (.metadata.name | test("-backend$"))) | .spec.template.spec.containers[] | select(.name == "analytics") | .name' <<< "$render" | sed '/^$/d')" ] \
    || [ -n "$(yq -N 'select(.kind == "Service" and (.metadata.name | test("-backend$"))) | .spec.ports[] | select(.port == 8001) | .port' <<< "$render" | sed '/^$/d')" ]; then
    fail "the backend Deployment and Service must carry no analytics container and no port 8001"
    bad=1
  fi
  if [ "$(yq -N 'select(.kind == "Service" and (.metadata.name | test("-backend$"))) | .spec.selector."app.kubernetes.io/component"' <<< "$render" | sed '/^$/d')" != "backend" ]; then
    fail "the backend Service selector must pin component=backend, or it also selects the analytics pods"
    bad=1
  fi
  dep="$(analytics_dep "$render")"
  if [ -n "$(yq -N '.spec.template.spec.volumes[] | select(.name == "media") | .name' <<< "$dep" | sed '/^$/d')" ]; then
    fail "the analytics Deployment must not mount media"
    bad=1
  fi
  local probes
  probes="$(yq -N '.spec.template.spec.containers[] | select(.name == "analytics") | "readiness=" + (.readinessProbe.tcpSocket.port // "none") + " liveness=" + (has("livenessProbe") | tostring)' <<< "$dep" | sed '/^$/d')"
  if [ "$probes" != "readiness=analytics liveness=true" ]; then
    fail "the analytics container must have a tcpSocket readinessProbe and a livenessProbe (got '${probes}')"
    bad=1
  fi
  # No fallback: nginx does not send analytics requests to the main process.
  conf="$(yq 'select(.kind == "ConfigMap" and (.metadata.name | test("nginx$"))) | .data."nginx.conf"' <<< "$render")"
  if grep -qE "^[[:space:]]*(upstream[[:space:]]|server[[:space:]][^{]*backup;|proxy_next_upstream)" <<< "$conf"; then
    fail "the nginx config must have no upstream block, backup server or proxy_next_upstream line"
    bad=1
  fi
  # Replicas follow the backend unless backend.analyticsProcess.replicaCount is set.
  local want args got
  for want in "3|--set backendReplicaCount=3" \
    "1|--set backendReplicaCount=null" \
    "0|--set backendReplicaCount=0" \
    "4|--set backendAutoscaling.enabled=true --set backendAutoscaling.minReplicas=4" \
    "5|--set backendReplicaCount=3 --set backend.analyticsProcess.replicaCount=5"; do
    read -r -a args <<< "${want#*|}"
    got="$(analytics_dep "$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" "${args[@]}" 2>&1)" | yq -N '.spec.replicas' | sed '/^$/d')"
    if [ "$got" != "${want%%|*}" ]; then
      fail "analytics replicas must be ${want%%|*} with '${want#*|}' (got '${got}')"
      bad=1
    fi
  done
  # Two or more analytics pods get the backend's availability rules: a
  # PodDisruptionBudget and preferred anti-affinity, both on the analytics pods.
  local many pdb anti
  many="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backendReplicaCount=3 2>&1)" || {
    fail "backendReplicaCount=3 does not render: $many"; many=""; bad=1; }
  if [ -n "$many" ]; then
    pdb="$(yq -N 'select(.kind == "PodDisruptionBudget" and (.metadata.name | test("-analytics$"))) | .spec.selector.matchLabels."app.kubernetes.io/component" + " " + (.spec.minAvailable | tostring)' <<< "$many" | sed '/^$/d')"
    if [ "$pdb" != "analytics 1" ]; then
      fail "with 3 replicas a PodDisruptionBudget (minAvailable 1) must select the analytics pods (got '${pdb}')"
      bad=1
    fi
    anti="$(analytics_dep "$many" | yq -N '.spec.template.spec.affinity.podAntiAffinity.preferredDuringSchedulingIgnoredDuringExecution[].podAffinityTerm.labelSelector.matchLabels."app.kubernetes.io/component"' | sed '/^$/d')"
    if [ "$anti" != "analytics" ]; then
      fail "with 3 replicas the analytics pods must prefer anti-affinity against each other (got '${anti}')"
      bad=1
    fi
  fi
  # A long release or override name must not push the Service name past the
  # 63-character limit, and nginx must still name that same Service.
  local long svc host
  long="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set fullnameOverride="$(printf 'a%.0s' {1..55})" 2>&1)" || {
    fail "a 55-character fullnameOverride does not render: $long"; long=""; bad=1; }
  if [ -n "$long" ]; then
    svc="$(yq -N 'select(.kind == "Service" and .spec.selector."app.kubernetes.io/component" == "analytics") | .metadata.name' <<< "$long" | sed '/^$/d')"
    host="$(analytics_location "$(yq 'select(.kind == "ConfigMap" and (.metadata.name | test("nginx$"))) | .data."nginx.conf"' <<< "$long")" | grep -oE 'proxy_pass[[:space:]]+http://[^:;]+' | sed 's|.*http://||')"
    if [ -z "$svc" ] || [ "${#svc}" -gt 63 ] || [ "$host" != "$svc" ]; then
      fail "the analytics Service name must be at most 63 characters and be the nginx analytics host (service='${svc}' host='${host}')"
      bad=1
    fi
  fi
  # The nginx ConfigMap is mounted with subPath, which a running pod never
  # re-reads, so the frontend pod template must carry a checksum of it that
  # changes with the opt-out; otherwise the proxy keeps routing to a removed Service.
  local sum_on sum_off
  sum_on="$(yq -N 'select(.kind == "Deployment" and (.metadata.name | test("frontend$"))) | .spec.template.metadata.annotations."checksum/nginx-config"' "$RENDERED" | sed '/^$/d')"
  if [ -n "$out" ]; then
    sum_off="$(yq -N 'select(.kind == "Deployment" and (.metadata.name | test("frontend$"))) | .spec.template.metadata.annotations."checksum/nginx-config"' <<< "$out" | sed '/^$/d')"
    if [ -z "$sum_on" ] || [ "$sum_on" = "null" ] || [ "$sum_on" = "$sum_off" ]; then
      fail "the frontend pod's checksum/nginx-config annotation must exist and differ between analyticsProcess.enabled=true and false (on='${sum_on}' off='${sum_off}'), or a helm upgrade leaves nginx proxying to a removed Service"
      bad=1
    fi
  fi
  # The production overlay caps the backend at its own CPU limit; analytics must
  # match it, or it falls back to the 500m chart default and CPU throttling
  # slows the replays it exists to serve.
  local prod prod_be prod_an
  if [ -f "$CHART_UNDER_TEST/values-prod.yaml" ]; then
    if prod="$(helm template "$RELEASE" "$CHART_UNDER_TEST" -f "$CHART_UNDER_TEST/values-prod.yaml" "${RENDER_ARGS[@]}" 2>&1)"; then
      prod_be="$(yq -N 'select(.kind == "Deployment" and (.metadata.name | test("-backend$"))) | .spec.template.spec.containers[] | select(.name == "backend") | .resources.limits.cpu' <<< "$prod" | sed '/^$/d')"
      prod_an="$(analytics_dep "$prod" | yq -N '.spec.template.spec.containers[] | select(.name == "analytics") | .resources.limits.cpu' | sed '/^$/d')"
      if [ -z "$prod_be" ] || [ -z "$prod_an" ] || [ "$prod_be" != "$prod_an" ]; then
        fail "the values-prod render must give the analytics container the backend container's cpu limit (backend='${prod_be}' analytics='${prod_an}'); set backend.analyticsProcess.resources in values-prod.yaml"
        bad=1
      fi
    else
      fail "the values-prod.yaml overlay does not render: $prod"
      bad=1
    fi
  fi
  [ "$bad" -eq 0 ] && pass "analytics Deployment (TCP readiness, liveness, no media), Service, nginx location (2s connect timeout, no fallback) and frontend-only NetworkPolicy render by default; none with enabled=false; replicas follow the backend, with a disruption budget and anti-affinity above one; long names stay within 63 characters; the nginx checksum follows the opt-out"
}

# ---------------------------------------------------------------------------
# 25. Operational metrics: off leaves no trace, on exposes only what was asked (#1467).
# ---------------------------------------------------------------------------
# The metrics ports bypass nginx, so what must never happen is a Service or an
# Ingress carrying them, a NetworkPolicy peer the operator did not write, or the
# token anywhere but the Secret. And metrics without a token must not render: the
# backend would refuse to start, as a crash loop.
METRICS_CHECK_TOKEN="structure-check-metrics-token-0123456789"
METRICS_TRACE_RE='METRICS_|metrics-token|94(64|65)|PodMonitor|allow-metrics'

# metrics_render <out> <helm flags...>
metrics_render() {
  local out="$1"; shift
  helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" "$@" > "$out" 2>"$RUN_TMP/helm-metrics-err.txt"
}

check_metrics() {
  section "25. Operational metrics: no trace when off, token only in the Secret, no Service or Ingress port, peers only from values"
  local bad=0 out got want label flags
  out="$(mktemp "$RUN_TMP/metrics.XXXXXX")"

  if got="$(grep -nE "$METRICS_TRACE_RE" "$RENDERED")"; then
    fail "the default render mentions metrics: $(tr '\n' ' ' <<< "$got")"; bad=1
  fi
  # A release from before the block existed (helm upgrade --reuse-values), and
  # one that has the block without its nested keys.
  for flags in "--set metrics=null" "--set metrics.podMonitor=null --set metrics.networkPolicy=null"; do
    # shellcheck disable=SC2086
    if ! metrics_render "$out" $flags || ! cmp -s "$out" "$RENDERED"; then
      fail "a values set with '$flags' must render exactly like the default: $(first_line < "$RUN_TMP/helm-metrics-err.txt")"; bad=1
    fi
  done
  # shellcheck disable=SC2086
  if ! metrics_render "$out" --set metrics.enabled=true --set-string metrics.token="$METRICS_CHECK_TOKEN" $flags; then
    fail "metrics on without the nested blocks does not render: $(first_line < "$RUN_TMP/helm-metrics-err.txt")"; bad=1
  fi

  # No usable token source: the render fails, and never repeats the token.
  while IFS='|' read -r label flags; do
    # shellcheck disable=SC2086
    if metrics_render "$out" --set metrics.enabled=true $flags; then
      fail "metrics on with $label must fail to render"; bad=1
    elif ! grep -q "metrics.enabled is true" "$RUN_TMP/helm-metrics-err.txt"; then
      fail "metrics on with $label fails for another reason: $(first_line < "$RUN_TMP/helm-metrics-err.txt")"; bad=1
    elif grep -q "tooshortvalue" "$RUN_TMP/helm-metrics-err.txt"; then
      fail "the metrics token error repeats the token"; bad=1
    fi
  done <<EOF
no token|
a short token|--set-string metrics.token=tooshortvalue
secret.existingSecret and only metrics.token|--set secret.existingSecret=mine --set-string metrics.token=$METRICS_CHECK_TOKEN
EOF

  # Everything on, with the chart-managed Secret.
  if ! metrics_render "$out" --set metrics.enabled=true --set-string metrics.token="$METRICS_CHECK_TOKEN" \
      --set metrics.podMonitor.enabled=true --set metrics.podMonitor.labels.release=prom \
      --set 'metrics.networkPolicy.from[0].namespaceSelector.matchLabels.team=monitoring'; then
    fail "metrics on does not render: $(first_line < "$RUN_TMP/helm-metrics-err.txt")"
    return 0
  fi
  got="$(TOKEN="$METRICS_CHECK_TOKEN" yq -N 'select(. != null) | select(@json | contains(strenv(TOKEN))) | .kind' "$out" | sort -u | tr '\n' ' ')"
  [ "$got" = "Secret " ] || { fail "the metrics token must be in the Secret and nowhere else (found in: '${got}')"; bad=1; }

  got="$(yq -N 'select(.kind == "Service" or .kind == "Ingress" or .kind == "ConfigMap") | @json' "$out" | grep -cE '94(64|65)|"(an-)?metrics"' || true)"
  [ "$got" = "0" ] || { fail "a Service, Ingress or nginx ConfigMap carries a metrics port"; bad=1; }

  got="$(yq -N 'select(.kind == "Deployment" or .kind == "Job" or .kind == "CronJob" or .kind == "StatefulSet")
      | (.spec.template.spec // .spec.jobTemplate.spec.template.spec) | ((.containers // []) + (.initContainers // []))[]
      | select([.env[]?.name] | contains(["METRICS_TOKEN"]))
      | .name + " " + (.env[] | select(.name == "METRICS_PORT") | .value) + " "
        + (.env[] | select(.name == "METRICS_TOKEN") | .valueFrom.secretKeyRef | .name + "/" + .key) + " "
        + ([.ports[] | select(.name | test("metrics$")) | .name + "=" + (.containerPort | tostring)] | join(","))' "$out" | sed '/^$/d' | sort)"
  want="$(printf '%s\n' "analytics 9464 visiban/metrics-token metrics=9464" "backend 9464 visiban/metrics-token metrics=9464")"
  [ "$got" = "$want" ] || { fail "exactly the backend and analytics containers must serve metrics on 9464 with the token from the Secret (got '${got}')"; bad=1; }

  got="$(yq -N 'select(.kind == "NetworkPolicy" and (.metadata.name | test("allow-metrics$"))) | .spec.ingress[] | ([.ports[].port | tostring] | join(",")) + " " + (.from | @json)' "$out" | sed '/^$/d')"
  want='9464 [{"namespaceSelector":{"matchLabels":{"team":"monitoring"}}}]'
  [ "$got" = "$want" ] || { fail "the metrics NetworkPolicy must admit exactly metrics.networkPolicy.from to exactly the metrics port (got '${got}')"; bad=1; }
  got="$(yq -N 'select(.kind == "NetworkPolicy" and (.metadata.name | test("allow-metrics$") | not)) | @json' "$out" | grep -cE '94(64|65)|"team"' || true)"
  [ "$got" = "0" ] || { fail "another NetworkPolicy names a metrics port or the metrics peers"; bad=1; }

  got="$(yq -N 'select(.kind == "PodMonitor") | .metadata.labels.release + " " + ([.spec.podMetricsEndpoints[] | .port + ":" + .path + ":" + .authorization.type + ":" + .authorization.credentials.name + "/" + .authorization.credentials.key] | join(" "))' "$out" | sed '/^$/d')"
  want="prom metrics:/metrics:Bearer:visiban/metrics-token"
  [ "$got" = "$want" ] || { fail "the PodMonitor must scrape both containers with the token by reference (got '${got}')"; bad=1; }

  # Both Deployments' pods are admitted and scraped (#3006).
  got="$(yq -N 'select((.kind == "NetworkPolicy" and (.metadata.name | test("allow-metrics$"))) or .kind == "PodMonitor")
      | (.spec.podSelector // .spec.selector).matchExpressions[] | select(.key == "app.kubernetes.io/component") | .values | join(",")' "$out" | sed '/^$/d' | tr '\n' ' ')"
  [ "$got" = "backend,analytics backend,analytics " ] || { fail "the metrics NetworkPolicy and PodMonitor must both select the backend and analytics pods (got '${got}')"; bad=1; }

  # A rotated token must replace the pods.
  local sum_a sum_b
  sum_a="$(yq -N 'select(.kind == "Deployment" and (.metadata.name | test("backend$"))) | .spec.template.metadata.annotations."checksum/secret"' "$out" | sed '/^$/d')"
  metrics_render "$out" --set metrics.enabled=true --set-string metrics.token="${METRICS_CHECK_TOKEN}-rotated" || bad=1
  sum_b="$(yq -N 'select(.kind == "Deployment" and (.metadata.name | test("backend$"))) | .spec.template.metadata.annotations."checksum/secret"' "$out" | sed '/^$/d')"
  if [ -z "$sum_a" ] || [ "$sum_a" = "$sum_b" ]; then
    fail "rotating metrics.token must change the backend's checksum/secret"; bad=1
  fi
  # That render sets no peers and no PodMonitor: neither may appear.
  if grep -qE 'allow-metrics|kind: PodMonitor' "$out"; then
    fail "a NetworkPolicy or PodMonitor for metrics renders without being asked for"; bad=1
  fi

  # An operator-managed Secret, without the analytics process.
  if metrics_render "$out" --set metrics.enabled=true --set secret.existingSecret=mine --set metrics.existingSecret=scrape \
      --set metrics.existingSecretKey=tok --set metrics.podMonitor.enabled=true --set backend.analyticsProcess.enabled=false; then
    got="$(yq -N '(select(.kind == "Deployment") | .spec.template.spec.containers[].env[]? | select(.name == "METRICS_TOKEN") | .valueFrom.secretKeyRef | .name + "/" + .key), (select(.kind == "PodMonitor") | .spec.podMetricsEndpoints[] | .authorization.credentials | .name + "/" + .key)' "$out" | sed '/^$/d' | tr '\n' ' ')"
    [ "$got" = "scrape/tok scrape/tok " ] || { fail "metrics.existingSecret must supply the backend and the PodMonitor (got '${got}')"; bad=1; }
    if grep -qE '^  name: .*-analytics$' "$out"; then
      fail "an analytics resource renders with the analytics process off"; bad=1
    fi
  else
    fail "metrics.existingSecret does not render: $(first_line < "$RUN_TMP/helm-metrics-err.txt")"; bad=1
  fi

  local notes
  notes="$(render_notes "$CHART_UNDER_TEST" --set networkPolicy.enabled=true --set metrics.enabled=true --set-string metrics.token="$METRICS_CHECK_TOKEN" 2>/dev/null)" || true
  grep -qF "admits nobody to the metrics" <<< "$notes" || { fail "NOTES.txt must warn when the NetworkPolicy blocks every scraper"; bad=1; }

  [ "$bad" -eq 0 ] && pass "metrics leave no trace when off or absent, refuse to render without a usable token, keep it in the Secret, and reach only the peers in values"
}

# ---------------------------------------------------------------------------
# 26. backend.settings.logFormat reaches every backend-image container (#1467).
# ---------------------------------------------------------------------------
check_log_format() {
  section "26. backend.settings.logFormat sets LOG_FORMAT wherever settings load, and nothing else is accepted"
  local bad=0 out got
  # One LOG_FORMAT per container that gets DJANGO_SECRET_KEY, i.e. loads settings.
  if out="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backend.settings.logFormat=json 2>&1)"; then
    got="$(yq -N '.. | select(tag == "!!map" and has("env")) | "secret=" + ([.env[] | select(.name == "DJANGO_SECRET_KEY")] | length | tostring) + " format=" + ([.env[] | select(.name == "LOG_FORMAT") | .value] | join(","))' <<< "$out" | grep '^secret=1' | sort -u)" || true
    [ "$got" = "secret=1 format=json" ] || { fail "logFormat=json must set LOG_FORMAT=json once in every container that loads settings (got '$(tr '\n' ';' <<< "$got")')"; bad=1; }
  else
    fail "backend.settings.logFormat=json does not render: $(first_line <<< "$out")"; bad=1
  fi
  if ! out="$(helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backend.settings.logFormat=null 2>&1)" || grep -q LOG_FORMAT <<< "$out"; then
    fail "a values set without logFormat must render without LOG_FORMAT (helm upgrade --reuse-values)"; bad=1
  fi
  if helm template "$RELEASE" "$CHART_UNDER_TEST" "${RENDER_ARGS[@]}" --set backend.settings.logFormat=yaml >/dev/null 2>&1; then
    fail "backend.settings.logFormat=yaml must be refused: the backend would not start"; bad=1
  fi
  [ "$bad" -eq 0 ] && pass "logFormat reaches every container that loads settings, may be absent, and accepts text or json only"
}

# ---------------------------------------------------------------------------
# Self-test
# ---------------------------------------------------------------------------
# Fixture table, shared by the orchestrator and the per-fixture workers.
selftest_define_fixtures() {
  SELF_TEST_FIXTURES=(
    # 27 (#1466): the setting stops reaching the pods; the backup keeps the volume.
    "object_storage|27 MEDIA_STORAGE renamed|templates/_backend-env.tpl|s/- name: MEDIA_STORAGE/- name: MEDIA_STORE/"
    "object_storage|27 backup still archives the media volume|templates/backup.yaml|s/ (not \$objectStorage.enabled)//"
    # 1a: an install-phase hook comes back — #1117 verbatim. Re-annotating an
    # existing hook is the cheapest faithful injection: it needs no newline in
    # the replacement, which matters because BSD and busybox sed disagree about
    # \n on the right-hand side and this file has to run on both.
    "migrate_placement demo_mode|1 install-phase hook reintroduced|templates/tests/api-connection.yaml|s/helm.sh\/hook: test/helm.sh\/hook: pre-install/"
    # 1b: nothing applies migrations any more.
    "migrate_placement demo_mode|1 migrate init container has no command|templates/backend-deployment.yaml|/command: \[\"python\", \"manage.py\", \"migrate_with_lock\"\]/d"
    # 1c: migrate ordered AFTER the bootstrap init container, which needs the
    # tables migrate creates. Swapped via a temporary token so the two
    # substitutions cannot chase each other on the same line.
    "migrate_placement demo_mode|1 migrate ordered after bootstrap|templates/backend-deployment.yaml|s/\"migrate_with_lock\"]/\"ZZSWAP\"]/; s/\"ensure_site_admin\"]/\"migrate_with_lock\"]/; s/\"ZZSWAP\"]/\"ensure_site_admin\"]/"
    # 2a: the backend pod stops reading the chart's own runtime Secret.
    "secret_rotation_reaches_migrate|2 backend reads a foreign Secret|templates/_backend-env.tpl|s/name: {{ \$secret }}/name: not-the-runtime-secret/"
    # 2b: the checksum is present but constant, so it forces no rollout and a
    # rotated secret never reaches a newly created pod.
    "secret_rotation_reaches_migrate demo_mode|2 secret checksum frozen|templates/backend-deployment.yaml|s/| sha256sum }}/| trunc 0 }}/"
    "env_contract|3 env var name drift (#1038 blocker 1)|templates/_backend-env.tpl|s/- name: OIDC_CLIENT_SECRET/- name: OIDC_SECRET/"
    "env_contract demo_mode email_password_wiring|3 required env removed (#1038 blocker 3)|templates/_backend-env.tpl|/- name: EMAIL_BACKEND/,+1d"
    "nginx_upstream|4 nginx upstream|templates/frontend-configmap.yaml|s|http://{{ include \"visiban.fullname\" . }}-backend|http://backend|g"
    # 4 (#2881): an `upstream` block's server lines name a compose-only host.
    "forwarded_proto|4b one location sends nginx's own scheme|templates/frontend-configmap.yaml|/location \/accounts\//,/X-Forwarded-Proto/s/\$visiban_forwarded_proto/\$scheme/"
    "forwarded_proto|4b one location does not clear Daphne-Root-Path|templates/frontend-configmap.yaml|/location \/ws\//,/Daphne-Root-Path/{/Daphne-Root-Path/d;}"
    "forwarded_proto|4b upstream https dropped from the map|templates/frontend-configmap.yaml|/\"~\*^https/d"
    # 4h: each part of the route-shaped request log goes missing on its own.
    "request_log|4h request log map renamed|templates/frontend-configmap.yaml|/map \$request_uri/s/visiban_log_path/other_log_path/"
    "request_log|4h request log format renamed|templates/frontend-configmap.yaml|s/log_format visiban /log_format other /"
    "request_log|4h access_log dropped|templates/frontend-configmap.yaml|/access_log .* visiban;/d"
    "request_log|4h error_log level lowered|templates/frontend-configmap.yaml|s/error\.log emerg;/error.log warn;/"
    "request_log|4h access_log commented out|templates/frontend-configmap.yaml|s/access_log .* visiban;/# &/"
    "request_log|4h referer added to the log format|templates/frontend-configmap.yaml|/log_format visiban /,/;\$/s/\"-\"/\"\$http_referer\"/"
    # 17c (#3347): a truthiness test drops 0, the value that turns the header off.
    "csrf_cookie_domain|17d csrfCookieDomain not rendered|templates/_backend-env.tpl|s/name: CSRF_COOKIE_DOMAIN\$/name: CSRF_COOKIE_DOMAINX/"
    "secure_hsts_seconds|17c secureHstsSeconds 0 not rendered|templates/_backend-env.tpl|s/if not (kindIs \"invalid\" \$ctx.Values.backend.settings.secureHstsSeconds)/if \$ctx.Values.backend.settings.secureHstsSeconds/"
    # 4b (#1633): a missing hashed asset falls back to index.html again.
    "spa_cache_policy|SPA assets fall back to index.html|templates/frontend-configmap.yaml|s/try_files \$uri =404;/try_files \$uri \$uri\/ \/index.html;/"
    # 4e (#1633): behavior-changing mutations that keep the words in place.
    "spa_cache_policy|SPA cache map keyed on request_uri|templates/frontend-configmap.yaml|s#map \$uri \$visiban_cache_control#map \$request_uri \$visiban_cache_control#"
    "spa_cache_policy|SPA cache map catch-all regex first|templates/frontend-configmap.yaml|s#~^/(index#~.* \"\";   ~^/(index#"
    "spa_cache_policy|SPA cache map entry re-prefixed|templates/frontend-configmap.yaml|s#~^/(index#~^/static/(index#"
    # 4d (#1633): theme-init.js falls out of the no-cache list.
    "spa_cache_policy|SPA theme-init.js not no-cache|templates/frontend-configmap.yaml|s/theme-init/theme-removed/"
    # 4c (#1633): the cache header stops being emitted.
    "spa_cache_policy|SPA cache header not applied|templates/frontend-configmap.yaml|s/add_header Cache-Control \$visiban_cache_control;/add_header X-Cache-Policy-Removed 1;/"
    # #3668: without the exact match, /admin redirects to the Django admin.
    "spa_cache_policy|bare /admin left to the Django redirect|templates/frontend-configmap.yaml|s#location = /admin {#location = /admin-removed {#"
    # 4f (#1952): the chart's frontend stops sending the CSP / reverts to SAMEORIGIN.
    "frontend_security_headers|frontend CSP header removed|templates/frontend-configmap.yaml|s/add_header Content-Security-Policy /add_header X-Policy-Removed /"
    "frontend_security_headers|frontend Referrer-Policy removed|templates/frontend-configmap.yaml|s/add_header Referrer-Policy /add_header X-Policy-Removed-RP /"
    "frontend_security_headers|frontend Referrer-Policy fallback map removed|templates/frontend-configmap.yaml|s/\"\"      \"same-origin\";/\"\"      \"\";/"
    "frontend_security_headers|frontend X-Content-Type-Options removed|templates/frontend-configmap.yaml|s/add_header X-Content-Type-Options    nosniff always;/add_header X-Nosniff-Removed 1;/"
    "frontend_security_headers|frontend X-Frame-Options weakened|templates/frontend-configmap.yaml|s/X-Frame-Options           DENY/X-Frame-Options           SAMEORIGIN/"
    # 4g (#1952): CSP img-src widened; an add_header inside a location (drops the
    # inherited server-level headers); the `:*` (port) connect-src entry dropped.
    "frontend_security_headers|frontend CSP img-src widened|templates/frontend-configmap.yaml|s/img-src 'self' data: blob:/img-src 'self' data: blob: https:/"
    "frontend_security_headers|frontend add_header inside a location|templates/frontend-configmap.yaml|s/proxy_cache off;/add_header X-Location-Header 1;/"
    "frontend_security_headers|frontend connect-src port entry dropped|templates/frontend-configmap.yaml|s/printf \" wss:\/\/%s wss:\/\/%s:\*\" [$]h [$]h/printf \" wss:\/\/%s\" \$h/"
    "transport_limits|6 transport limit below app cap|templates/frontend-configmap.yaml|s/client_max_body_size {{ include \"visiban.transportBodyLimitMB\" . }}M;/client_max_body_size 1M;/"
    "transport_limits|6 frontend cache volume unbounded|templates/frontend-deployment.yaml|/sizeLimit:/d"
    "migrate_placement manage_commands demo_mode|8 renamed manage.py command|templates/backend-deployment.yaml|s/\"manage.py\", \"ensure_site_admin\"/\"manage.py\", \"ensure_admin_site\"/"
    # 8b: a scheduled-job CronJob (#1157) names a command that does not exist —
    # every run fails, and nothing else connects the chart's string to the file.
    "manage_commands|8 renamed scheduled-job command|templates/cronjobs.yaml|s/\"command\" \"prune_notifications\"/\"command\" \"prune_notification\"/"
    # 1 (#1180): the demo seed hook stops deleting itself on success, so a
    # completed Job outlives `helm uninstall`.
    "demo_mode|1 demo seed hook kept after success|templates/demo-seed-job.yaml|s/before-hook-creation,hook-succeeded/before-hook-creation/"
    # 9a: a demo object leaks into the default render.
    "demo_mode|9 demo Secret renders with demo off|templates/demo-secret.yaml|s/{{- if include \"visiban.demoEnabled\" . }}/{{- if true }}/"
    # 9b: the fence is not armed on the backend.
    "demo_mode|9 DEMO_MODE not true|templates/_backend-env.tpl|/- name: DEMO_MODE/{n;s/\"true\"/\"false\"/;}"
    # 9b: the countdown and the CronJob drift apart (TruePPM ADR-1197 D9).
    "demo_mode|9 reset schedule not shared with the countdown|templates/demo-reset-cronjob.yaml|s/schedule: {{ \$schedule | quote }}/schedule: \"30 * * * *\"/"
    # 9b: the reset loses the whole-database wipe.
    "demo_mode|9 reset command loses --reset-database|templates/_helpers.tpl|s/, \"--reset-database\"]/]/"
    # 9b + 7: the seed/reset pods fall off the datastore allow-list.
    "demo_mode|9 demo-seed missing from the allow-list|templates/_helpers.tpl|s/ demo-seed{{ end }}/{{ end }}/"
    # 9b: the egress policy opens the internet.
    "demo_mode|9 egress policy opened to the internet|templates/networkpolicy.yaml|s|        - namespaceSelector: {}|        - ipBlock: {cidr: 0.0.0.0/0}|"
    # 9b: the helm test bypasses the frontend.
    "demo_mode|9 demo helm test skips the frontend|templates/tests/demo-read-only.yaml|s/-frontend:{{ .Values.frontend.service.port }}/-backend:{{ .Values.backend.service.port }}/"
    # 10: the most dangerous guard stops firing.
    "demo_guards|10 loginHint-without-demo guard removed|templates/_validate.tpl|s/{{- if and (or \$user \$pass) (not (include \"visiban.demoEnabled\" .)) -}}/{{- if false -}}/"
    # 11 (#1200): the bundled Valkey loses its tag — the exact drift this issue
    # was, reintroduced in the template rather than in values.
    "image_pins legacy_redis_alias|11 valkey image loses its tag|templates/valkey.yaml|s/image: \"{{ .Values.valkey.image.repository }}:{{ .Values.valkey.image.tag }}\"/image: \"{{ .Values.valkey.image.repository }}\"/"
    # 11: a floating `latest` through values, on the one datastore image whose
    # schema entry is a free string.
    "image_pins|11 postgresql image floats on latest|values.yaml|s/image: \"postgres:17\"/image: \"postgres:latest\"/"
    # 11 (#1211): the no-password-source guard stops firing, so auth.enabled
    # with no password renders a Valkey that refuses to start.
    "image_pins|11 valkey auth no-source guard removed|templates/_validate.tpl|s/{{- if and (eq \$pw \"\") (eq \$es \"\") -}}/{{- if false -}}/"
    # 11b (#1211): the password leaks into the Valkey ConfigMap.
    "valkey_auth|11b valkey password written into the ConfigMap|templates/valkey.yaml|s/^    # (#1211), never written here: this file is a ConfigMap. Protected mode/    requirepass {{ .Values.valkey.auth.password }}/"
    # 11b: the backend loses the password env (a rename settings.py never reads).
    "valkey_auth external_redis_auth|11b backend loses REDIS_URL_PASSWORD|templates/_backend-env.tpl|s/- name: REDIS_URL_PASSWORD/- name: REDIS_PASSWORD/"
    # 11b: a crackable hash of the password comes back as a pod annotation.
    "valkey_auth|11b password sha256 in a pod annotation|templates/valkey.yaml|s/checksum\/config: .*/checksum\/config: {{ printf \"%v\" .Values.valkey.auth.password | sha256sum }}/"
    # 11b2 (#1130): the ceiling stops rendering, so Valkey grows until OOM-killed.
    "valkey_maxmemory|11b2 valkey maxmemory line not rendered|templates/valkey.yaml|s/^    maxmemory {{ . }}/    # maxmemory removed {{ . }}/"
    # 11b2 (#1130): the eviction policy stops rendering.
    "valkey_maxmemory|11b2 valkey maxmemory-policy line not rendered|templates/valkey.yaml|s/^    maxmemory-policy /    # policy-removed /"
    # 11b3 (#3346): the warning about an unprotected Valkey disappears.
    "valkey_unprotected_notes|11b3 closing network warning removed|templates/NOTES.txt|s/SECURITY WARNING/NOTE/"
    "valkey_unprotected_notes|11b3 unprotected Valkey warning removed|templates/NOTES.txt|s/WARNING: The bundled Valkey is unprotected/The bundled Valkey/"
    # 11b: the server starts without --requirepass while clients present one.
    "valkey_auth|11b valkey server started without requirepass|templates/valkey.yaml|s/ --requirepass \"\$REDISCLI_AUTH\"'/'/"
    # 11c (#1361): one backend container loses the external password env.
    "external_redis_auth|11c external REDIS_URL_PASSWORD not wired|templates/_backend-env.tpl|s/key: {{ include \"visiban.externalRedisAuthSecretKey\" \$ctx }}/key: wrong-key/"
    # 11c: the external password is emitted even without existingSecret,
    # which breaks every install that keeps its password in the URL.
    "external_redis_auth|11c REDIS_URL_PASSWORD emitted without existingSecret|templates/_helpers.tpl|s/(dig \"existingSecret\" \"\" (.Values.externalRedis | default dict))/true/"
    # 11c: the two-password-sources guard stops firing.
    "external_redis_auth|11c URL-password-plus-existingSecret guard removed|templates/_validate.tpl|s/{{- if contains \":\" \$userinfo -}}/{{- if false -}}/"
    # 11c: the bundled-Valkey-plus-existingSecret guard stops firing.
    "external_redis_auth|11c existingSecret-with-bundled-Valkey guard removed|templates/_validate.tpl|/externalRedis.existingSecret is set, but valkey.enabled is true/d"
    # 11d (#2002): the redis.enabled alias is no longer read, so a 1.1 external-Redis
    # upgrade silently deploys the bundled Valkey again.
    "legacy_redis_alias|11d redis.enabled alias ignored|templates/_helpers.tpl|s/dig \"enabled\" nil (.Values.redis/dig \"enabledX\" nil (.Values.redis/"
    # 11d (#2002): the NOTES.txt deprecation warning disappears.
    "legacy_redis_alias|11d NOTES redis deprecation warning removed|templates/NOTES.txt|s/{{- if .Values.redis }}/{{- if false }}/"
    # 11d (#2002): leftover redis.* keys (auth, image, ...) are ignored again.
    "image_pins legacy_redis_alias|11d legacy redis keys guard removed|templates/_validate.tpl|s/{{- if \$extra -}}/{{- if false -}}/"
    # 11d (#2002): redis.enabled=true with valkey.enabled=false stops failing.
    "image_pins|11d redis-vs-valkey contradiction guard removed|templates/_validate.tpl|s/\$r.enabled (not .Values.valkey.enabled) -}}/false -}}/"
    # 11e (#2016): the password gate goes back to backend=smtp only, so a 1.1
    # values file (host set, backend unset) silently loses SMTP auth again.
    "email_password_wiring|11e email password gate ignores host|templates/_helpers.tpl|s/(and (eq \$b \"\") .Values.backend.email.host)/false/"
    # 16 (#1951): the ingress-enabled default stops being 2.
    "num_proxies_default|16 ingress default changed|templates/_helpers.tpl|s/^2$/1/"
    # 16b: the range is not passed on; the limit ignores the proxies in front.
    "client_address_settings|16b trusted ranges not passed on|templates/_backend-env.tpl|s/- name: TRUSTED_PROXY_RANGES/- name: TRUSTED_PROXY_OTHER/"
    "client_address_settings|16b admin sign-in limit not applied|templates/frontend-configmap.yaml|/limit_req zone=admin_login/d"
    # 20 (#2067): the dispatcher egress policy stops excepting the internal
    # ranges, so "public egress" quietly includes the whole cluster.
    "dispatcher_egress_policy|20 dispatcher egress policy loses its except list|templates/webhook-dispatcher-networkpolicy.yaml|s/with \$np.denyCIDRs }}/with false }}/"
    # 20 (#2067): the policy renders without its own opt-in.
    "dispatcher_egress_policy|20 dispatcher egress policy ignores its opt-in|templates/webhook-dispatcher-networkpolicy.yaml|s/and \$dispatcher.enabled \$np.enabled/and \$dispatcher.enabled true/"
    # 20 (#1465 round 2): the policy renders in demo mode, on top of demo-egress.
    "dispatcher_egress_policy|20 dispatcher egress policy renders in demo mode|templates/webhook-dispatcher-networkpolicy.yaml|s/ (not \$demo)//"
    # 17 (#1835): the MCP flag is wired to the wrong variable name, so enabling it
    # in values never reaches the backend.
    "feature_flags|17 mcpServerEnabled renders the wrong env name|templates/_backend-env.tpl|s/- name: MCP_SERVER_ENABLED/- name: MCP_SERVER_ENABLE/"
    # 17 (#1835): the Git Lens flag is dropped from the shared env block, so the
    # migrate init container (and CronJobs) no longer see it.
    "feature_flags|17 gitLensEnabled not rendered|templates/_backend-env.tpl|s/{{- if \$ctx.Values.backend.settings.gitLensEnabled }}/{{- if false }}/"
    # 17 (#1835): only the serving (daphne) container loses the flag; migrate and
    # CronJobs keep it, so only the backend-container assertion can catch this.
    "feature_flags|17 backend container renames MCP_SERVER_ENABLED|templates/backend-deployment.yaml|/command: \\[\"daphne\"/,/visiban.backendEnv/ s/{{- include \"visiban.backendEnv\" . | nindent 12 }}/{{- include \"visiban.backendEnv\" . | replace \"MCP_SERVER_ENABLED\" \"MCP_SERVER_ENABLE\" | nindent 12 }}/"
    "demo_guards|10 SMTP guard removed|templates/_validate.tpl|s/{{- if or (eq (toString .Values.backend.email.backend) \"smtp\") .Values.backend.email.host -}}/{{- if false -}}/"
    # 12 (#1210, #1224): every overridable hardened workload (backend,
    # postgresql, frontend) loses its capability drop through their shared
    # values.yaml default at once.
    "pod_hardening|12 capabilities.drop ALL removed from values|values.yaml|s/drop: \[\"ALL\"\]/drop: []/"
    # 13: the credential helper stops encoding — the pre-fix behavior.
    "database_url_encoding|13 database credentials spliced raw|templates/_helpers.tpl|s/{{- . | urlquery | replace \"+\" \"%20\" }}/{{- . }}/"
    # 13: the space rewrite is dropped, so a space decodes as a literal "+".
    "database_url_encoding|13 space left as + in database-url|templates/_helpers.tpl|s/ | replace \"+\" \"%20\" }}/ }}/"
    # 14 (#1230): the localhost/127.0.0.1 widening comes back.
    "allowed_hosts_not_widened|14 ALLOWED_HOSTS widened with localhost|templates/_backend-env.tpl|s/value: {{ \$ctx.Values.backend.settings.allowedHosts | quote }}/value: {{ printf \"%s,127.0.0.1,localhost\" \$ctx.Values.backend.settings.allowedHosts | quote }}/"
    # 14: the probes send a Host ALLOWED_HOSTS does not accept.
    "allowed_hosts_not_widened|14 probe Host not in ALLOWED_HOSTS|templates/backend-deployment.yaml|s/value: {{ include \"visiban.probeHost\" . | quote }}/value: localhost/"
    # 14: the empty-allowedHosts render guard stops firing.
    "allowed_hosts_not_widened|14 empty allowedHosts guard removed|templates/_validate.tpl|s/{{- if eq (trim (toString .Values.backend.settings.allowedHosts)) \"\" }}/{{- if false }}/"
    # 14 (#1360): the catch-all/loopback guard stops firing.
    "allowed_hosts_not_widened|14 unsafe allowedHosts guard removed|templates/_validate.tpl|s/{{- if and \$unsafeHosts (not .Values.backend.settings.allowUnsafeHosts) }}/{{- if false }}/"
    # 14: the guard degrades to a substring match ("localhost.example.com" refused).
    "allowed_hosts_not_widened|14 unsafe allowedHosts matched as substrings|templates/_helpers.tpl|s/{{- if and (or (has \$bare \$unsafe)/{{- if and (or (contains \"localhost\" \$bare) (has \$bare \$unsafe)/"
    # 14: leading dots no longer stripped, so ".127.0.0.1" (Django: matches 127.0.0.1) slips through.
    "allowed_hosts_not_widened|14 leading-dot form not normalized|templates/_helpers.tpl|s/regexReplaceAll \"^[^\"]*\" \$e \"\"/\$e/"
    # 14: the opt-in defaults to on, so the guard never fires on a default install.
    "demo_mode demo_guards image_pins pod_hardening allowed_hosts_not_widened dispatcher_egress_policy|14 allowUnsafeHosts defaults to true|values.yaml|s/allowUnsafeHosts: false/allowUnsafeHosts: true/"
    # 14 (#1360): the NOTES.txt opt-in warning disappears, so the opt-in is silent.
    "allowed_hosts_not_widened|14 NOTES opt-in warning removed|templates/NOTES.txt|s/{{- if and \$unsafeHosts .Values.backend.settings.allowUnsafeHosts }}/{{- if false }}/"
    # 10 (#1360): the demo stops refusing the unsafe-hosts opt-in.
    "demo_guards|10 demo unsafe-hosts opt-in guard removed|templates/_validate.tpl|s/{{- if .Values.backend.settings.allowUnsafeHosts -}}/{{- if false -}}/"
    # 15 (#1864): the guard stops covering postgresql.enabled, so the default
    # bundled StatefulSet accepts the placeholder password again.
    "postgres_password_guard|15 postgres password guard no longer keyed on postgresql.enabled|templates/_validate.tpl|s/{{- if and .Values.postgresql.enabled (not .Values.postgresql.auth.existingSecret) }}/{{- if and false (not .Values.postgresql.auth.existingSecret) }}/"
    # 15 (#1911): postgresql.subchartEnabled=true is silently ignored again, so
    # on a release that runs the removed subchart `helm upgrade` fails partway
    # (immutable StatefulSet selector) after re-pointing the Service.
    "postgres_password_guard|15 removed-subchart guard removed|templates/_validate.tpl|s/{{- if .Values.postgresql.subchartEnabled }}/{{- if false }}/"
    # 15 (#1911): an empty or null postgresql.image renders `image:` empty again.
    "postgres_password_guard|15 empty postgresql.image guard removed|templates/_validate.tpl|s/{{- if and .Values.postgresql.enabled (eq (toString (.Values.postgresql.image | default \"\")) \"\") }}/{{- if false }}/"
    # 19 (#2119): the missing-key fallback is dropped, so --reuse-values from 1.2
    # silently loses the sweep CronJob.
    "sweep_webhook_secrets_fallback|19 sweep fallback removed|templates/cronjobs.yaml|s/ | default \$job.fallback//"
    # 22 (#1464): helm uninstall deletes every attachment again.
    "backup_job|22 media PVC keep annotation removed|templates/media-pvc.yaml|s/helm.sh\/resource-policy: keep/helm.sh\/resource-policy: delete/"
    # 22: the chart's copy of the backup engine drifts from scripts/backup.sh.
    "backup_job|22 files/backup.sh drifted from scripts/backup.sh|files/backup.sh|s/^umask 077$/umask 022/"
    # 22: the backup pod could write to the media it copies.
    "backup_job|22 backup CronJob media mount loses readOnly|templates/backup.yaml|s/^                  mountPath: \/app\/media$/                  mountPath: \/app\/media-rw/"
    "secret_rotation_reaches_migrate|2 analytics pod loses the secret checksum|templates/analytics-deployment.yaml|/checksum\\/secret:/d"
    "outbound_ca|23 dispatcher loses the outbound CA mount|templates/webhook-dispatcher.yaml|/visiban.outboundCA.volumeMount/,+2d"
    "outbound_ca|23 outbound CA mount made writable|templates/_helpers.tpl|/mountPath: \/etc\/visiban\/outbound-ca/{n;s/readOnly: true/readOnly: false/;}"
    "outbound_ca|23 outbound CA env rendered by default|templates/_backend-env.tpl|s/{{- if include \"visiban.outboundCA.enabled\" \$ctx }}/{{- if true }}/"
    "outbound_ca|23 both-sources guard removed|templates/_validate.tpl|s/{{- if and \$cm \$sec -}}/{{- if false -}}/"
    "outbound_ca|23 demo seed pod loses the outbound CA mount|templates/_helpers.tpl|/- name: DEMO_ADMIN_PASSWORD/,/mountPath: \/app\/media/{/visiban.outboundCA.volumeMount/,+2d;}"
    # 23 (#2881): the analytics container includes visiban.backendEnv too, so
    # without the mount it exits at startup whenever extraCA is set.
    "outbound_ca|23 analytics container loses the outbound CA mount|templates/analytics-deployment.yaml|/- name: analytics$/,/resources:/{/visiban.outboundCA.volumeMount/,+2d;}"
    # 24: the analytics container is gone but nginx still routes to it.
    "analytics_process|24 analytics container removed|templates/analytics-deployment.yaml|s/- name: analytics$/- name: analytics-renamed/"
    # 24: nginx sends analytics to the backend again.
    "analytics_process|24 nginx analytics location targets the backend|templates/frontend-configmap.yaml|s/visiban.analytics.fullname\" . }}:8001;/visiban.fullname\" . }}-backend:8000;/"
    # 24: a backup server for analytics comes back.
    "analytics_process|24 nginx analytics backup reintroduced|templates/frontend-configmap.yaml|s/^    server {$/    upstream visiban_analytics { server localhost:8000 backup; }\\n    server {/"
    # 24: a connection that gets no reply waits out nginx's 60 s default.
    "analytics_process|24 nginx analytics connect timeout removed|templates/frontend-configmap.yaml|/proxy_connect_timeout 2s;/d"
    # 24: the analytics pod mounts media.
    "analytics_process|24 analytics mounts media|templates/analytics-deployment.yaml|s/^      volumes:$/      volumes:\\n        - name: media\\n          emptyDir: {}/"
    # 7: the analytics pods lose their datastore admission.
    "netpol_coverage|7 analytics dropped from datastoreClients|templates/_helpers.tpl|s/backend analytics scheduler/backend scheduler/"
    # 24: the readiness probe is dropped.
    "analytics_process|24 analytics readinessProbe removed|templates/analytics-deployment.yaml|s/^          readinessProbe:$/          x-readinessProbe:/"
    # 24: the NetworkPolicy no longer admits the analytics port.
    "analytics_process|24 NetworkPolicy drops port 8001|templates/networkpolicy.yaml|s/- port: 8001/- port: 8002/"
    # 24: the frontend pods no longer restart when the nginx ConfigMap changes.
    "analytics_process|24 frontend nginx checksum annotation removed|templates/frontend-deployment.yaml|/checksum\/nginx-config:/d"
    # 24: the opt-out stops removing the Service.
    "analytics_process|24 Service ignores the opt-out|templates/analytics-service.yaml|s/{{- if include \"visiban.analyticsEnabled\" . }}/{{- if true }}/"
    # 24: a long release name pushes the Service name past 63 characters.
    "analytics_process|24 analytics name truncation removed|templates/_helpers.tpl|s/trunc 53 /trunc 63 /"
    # 24: several analytics pods lose their disruption budget.
    "analytics_process|24 analytics PodDisruptionBudget never renders|templates/pdb.yaml|s/include \"visiban.analytics.replicas\" . | int) 1)/include \"visiban.analytics.replicas\" . | int) 99)/"
    # 24: several analytics pods may all land on one node.
    "analytics_process|24 analytics anti-affinity removed|templates/analytics-deployment.yaml|s/^        podAntiAffinity:$/        x-podAntiAffinity:/"
    # 25 (#1467): each promise of the metrics section, broken one at a time.
    "metrics|25 metrics token guard removed|templates/_validate.tpl|s/{{- if not (regexMatch .*metrics.token.*/{{- if false }}/"
    "metrics|25 metrics existingSecret guard removed|templates/_validate.tpl|/metrics.enabled is true and secret.existingSecret is set/d"
    "metrics|25 metrics token rendered into the PodMonitor|templates/podmonitor.yaml|s/type: Bearer/type: {{ \$.Values.metrics.token }}/"
    "metrics|25 metrics NetworkPolicy opens the application port|templates/networkpolicy.yaml|s/- port: 9464/- port: 8000/"
    "metrics|25 metrics NetworkPolicy renders without peers|templates/networkpolicy.yaml|s/{{- if and (include \"visiban.metricsEnabled\" .) \$metricsPeers }}/{{- if include \"visiban.metricsEnabled\" . }}/"
    "metrics|25 metrics port on the backend Service|templates/backend-service.yaml|s/targetPort: http\$/targetPort: metrics/"
    "metrics|25 metrics on by default|values.yaml|/^metrics:\$/,/token:/{s/enabled: false/enabled: true/;s/token: \"\"/token: structure-check-metrics-token-0123456789/;}"
    "metrics|25 metrics token missing from the chart Secret|templates/_helpers.tpl|/^metrics-token: /d"
    "metrics|25 analytics pod serves no metrics|templates/analytics-deployment.yaml|/visiban.metricsEnv/d"
    "metrics|25 metrics NetworkPolicy and PodMonitor miss analytics|templates/networkpolicy.yaml|s/values: \\[backend, analytics\\]/values: [backend]/"
    "metrics|25 metrics block not nil-safe|templates/_helpers.tpl|s/{{- if (.Values.metrics | default dict).enabled -}}/{{- if .Values.metrics.enabled -}}/"
    "metrics|25 metrics scrape warning removed from NOTES|templates/NOTES.txt|/admits nobody to the metrics/d"
    "log_format|26 LOG_FORMAT not wired|templates/_backend-env.tpl|s/- name: LOG_FORMAT/- name: LOG_FORMAT_X/"
    # 24: values-prod.yaml loses its analytics resources override, so the container is throttled to the chart default.
    "analytics_process|24 values-prod analytics resources override removed|values-prod.yaml|s/^  analyticsProcess:$/  analyticsProcessRemoved:/"
  )
}

# The check sections a fixture may target (#2493): exactly the check_*
# functions run_all_checks calls, without the prefix. Derived from
# run_all_checks itself so a section added there is targetable at once, and a
# section removed there makes every fixture still naming it FAIL.
selftest_known_sections() {
  declare -f run_all_checks | grep -oE 'check_[a-z0-9_]+' | sed 's/^check_//'
}

# One self-test case, run as its own process (#2420). Everything a fixture
# touches is therefore per-worker by construction: the damaged chart copy, the
# rendered manifest, and this process's own RUN_TMP (every `mktemp` and every
# $RUN_TMP/helm-*-err.txt capture inside the checks). The orchestrator reads
# back <resultdir>/<id>.log (the lines to print) and <resultdir>/<id>.status
# (pass or fail). A worker that dies before writing .status counts as a
# failure, never as a pass. Case "control" is the undamaged chart.
selftest_worker() {
  local resultdir="$1" idx="$2"
  selftest_define_fixtures
  if [ "$idx" = "control" ]; then
    selftest_run_case "$resultdir" control ""
  else
    selftest_run_case "$resultdir" "$idx" "${SELF_TEST_FIXTURES[$idx]}"
  fi
}

# selftest_run_case <resultdir> <id> <fixture>
# A fixture is "<sections>|<name>|<file>|<sed program>". <sections> is a
# space-separated list of check sections (selftest_known_sections) that are
# each expected to reject the damaged chart.
#
# Targeted, not whole-check (#2493): the damaged chart is rendered ONCE and
# then only the named sections run against it. Running the entire check (~52
# renders, ~94 yq calls) for every one of 76 fixtures was ~303 s of
# helm-template. What a fixture proves is "THIS section catches THIS defect",
# and that is what is asserted now, more strictly than before: EVERY named
# section must reject the damage on its own, so a fixture whose defect is only
# caught incidentally by some other section is reported, not scored a pass.
# The undamaged-chart control still runs EVERY section, so a section that
# fails on everything still cannot score a perfect self-test.
#
# A fixture naming no section, or a section run_all_checks does not run, is a
# FAILURE, never a skip (absent-input rule, #1075): a typo there would
# otherwise run nothing and look like a detection-free pass.
selftest_run_case() {
  local resultdir="$1" idx="$2" fixture="$3" tmp sections rest name file prog broken s known undetected=""
  tmp="$RUN_TMP/w"; mkdir -p "$tmp"
  exec >"$resultdir/$idx.log" 2>&1

  if [ "$idx" = "control" ]; then
    # Control: the UNDAMAGED chart must pass. Without this, a
    # check that fails on everything would score a perfect self-test.
    local control="$tmp/control" control_log="$tmp/control-run.log"
    cp -R "$CHART_DIR" "$control"
    local alone_failed=""
    # Fixtures run each section ALONE in a subshell, but run_all_checks runs
    # them in one shell where an earlier section may set a global a later one
    # needs. A section that errors standalone (unset global under set -u, a
    # hidden dependency, an exit) would be scored "detected" for every fixture
    # of that section, so the control must prove each section also PASSES alone
    # on the undamaged chart, in the fixture's exact subshell form.
    # SELF_TEST_STANDALONE_SABOTAGE=<section> is a test-only hook that makes one
    # section fail standalone (scripts/tests/helm-structure-check.test.sh).
    if ( RENDERED="$tmp/control.yaml"; render "$control" "$RENDERED"; FAILURES=0; run_all_checks > "$control_log" 2>&1; [ "$FAILURES" -eq 0 ] ); then
      RENDERED="$tmp/control.yaml"
      # The sections are independent processes, so run them concurrently
      # (#2522), at most selftest_jobs at a time (bash 3.2 has no `wait -n`,
      # so launch a batch and `wait` for it). Each gets a private RUN_TMP and
      # TMPDIR: the checks write fixed-name scratch files under RUN_TMP, which
      # concurrent sections must not share. A section reports success only by
      # writing its .status file, so one that dies (or is sabotaged) without a
      # verdict is a failure. Results are collected in section order.
      local secdir="$tmp/sec" sec_jobs sec_running=0
      mkdir -p "$secdir"
      sec_jobs="$(selftest_jobs)"
      for s in $(selftest_known_sections); do
        (
          RUN_TMP="$secdir/$s"; mkdir -p "$RUN_TMP"; TMPDIR="$RUN_TMP"
          CHART_UNDER_TEST="$control"; FAILURES=0
          exec >"$secdir/$s.log" 2>&1 9>&2
          # A section killed by errexit prints nothing of its own (#2819: a
          # SIGPIPE'd pipeline in an assignment left only the section header),
          # so record what killed it. ERR fires exactly where errexit exits;
          # set -E carries it into the check function, and the level test keeps
          # it out of command substitutions, which must not gain output. Fd 9
          # is the log whatever the failing command redirected.
          sec_level="$BASH_SUBSHELL"; __sec_rc=0  # a name no check uses: the trap also runs in substitutions
          set -E
          trap '__sec_rc=$?; [ "$BASH_SUBSHELL" -ne "$sec_level" ] || echo "  ✗ $s: \`$BASH_COMMAND\` failed with status $__sec_rc (line $LINENO)" >&9' ERR
          trap '__sec_rc=$?; [ -f "$secdir/$s.status" ] || echo "  ✗ $s ran alone and reached no pass verdict: exit status $__sec_rc, $FAILURES fail line(s)" >&9' EXIT
          if [ "${SELF_TEST_STANDALONE_SABOTAGE:-}" = "$s" ]; then
            # Die the way #2819 did: errexit inside a function the section
            # calls (which only set -E lets the ERR trap see), status 141, no output.
            # shellcheck disable=SC2034 # never read: the failing assignment is the point
            __selftest_sabotage() { sabotaged="$(exit 141)"; }
            __selftest_sabotage
          fi
          "check_$s"
          [ "$FAILURES" -eq 0 ] && echo pass >"$secdir/$s.status"
          exit 0
        ) &
        sec_running=$((sec_running + 1))
        if [ "$sec_running" -ge "$sec_jobs" ]; then wait; sec_running=0; fi
      done
      wait
      for s in $(selftest_known_sections); do
        [ "$(cat "$secdir/$s.status" 2>/dev/null)" = "pass" ] || alone_failed="$alone_failed $s"
      done
    else
      alone_failed="(whole check)"
    fi
    if [ -z "$alone_failed" ]; then
      echo "  ✓ control: the undamaged chart passes (whole check and each section alone)"
      echo pass > "$resultdir/$idx.status"
    elif [ "$alone_failed" != "(whole check)" ]; then
      echo "  ✗ SELF-TEST FAIL: section(s)${alone_failed} fail ALONE on the undamaged chart, so every fixture naming them would be scored detected without proving anything"
      # The whole check passed, so its log is no lead; each failing section's
      # own standalone output is (#2819).
      for s in $alone_failed; do
        echo "      ── output of $s, run alone:"
        if [ -s "$secdir/$s.log" ]; then sed 's/^/      /' "$secdir/$s.log"; else echo "      (none)"; fi
      done
      echo fail > "$resultdir/$idx.status"
    else
      # Unlike every fixture, a control failure has no injected damage to
      # name — it means the undamaged chart itself trips one of the checks, so
      # the failing check's own output is the only lead.
      echo "  ✗ SELF-TEST FAIL: the undamaged chart does not pass — every fixture result is meaningless"
      sed 's/^/      /' "$control_log"
      echo fail > "$resultdir/$idx.status"
    fi
    return 0
  fi

  sections="${fixture%%|*}"
  rest="${fixture#*|}"
  name="${rest%%|*}"
  file="$(cut -d'|' -f2 <<< "$rest")"
  prog="$(cut -d'|' -f3- <<< "$rest")"

  if [ -z "${sections//[[:space:]]/}" ] || [ "$rest" = "$fixture" ]; then
    echo "  ✗ SELF-TEST FAIL: fixture '$name' names no check section to run"
    echo fail > "$resultdir/$idx.status"; return 0
  fi
  known=" $(selftest_known_sections | tr '\n' ' ') "
  for s in $sections; do
    if [[ "$known" != *" $s "* ]]; then
      echo "  ✗ SELF-TEST FAIL: fixture '$name' names unknown check section '$s' (not run by run_all_checks)"
      echo fail > "$resultdir/$idx.status"; return 0
    fi
  done

  broken="$tmp/fixture"
  rm -rf "$broken"
  # Copied WHOLE. When Chart.yaml still declared the postgresql subchart
  # (removed in 0.8.0, #1911), a copy without charts/ failed to render at
  # all — and a render failure is indistinguishable from a detection unless
  # the two are separated, as they are below. That mistake scored a perfect
  # 6/6 on the first run of this self-test; the control is what exposed it.
  cp -R "$CHART_DIR" "$broken"
  sed -i.bak "$prog" "$broken/$file"
  rm -f "$broken/$file.bak"
  # A fixture that changes nothing is a fixture that proves nothing — and an
  # unanchored sed silently becomes one the moment the line it targets is
  # reworded. Compare against the pristine copy rather than trusting sed's
  # exit status, which is 0 for "no lines matched".
  if diff -q "$CHART_DIR/$file" "$broken/$file" >/dev/null 2>&1; then
    echo "  ✗ SELF-TEST FAIL: fixture '$name' changed nothing in $file — its sed program no longer matches"
    echo fail > "$resultdir/$idx.status"; return 0
  fi

  # A fixture must RENDER and then FAIL the contract. A fixture that merely
  # breaks `helm template` proves nothing about this script — helm already
  # catches that — so it is reported as a broken fixture, not a pass.
  if ! helm template "$RELEASE" "$broken" "${RENDER_ARGS[@]}" > "$tmp/rendered.yaml" 2>"$tmp/render-err.txt"; then
    echo "  ✗ SELF-TEST FAIL: fixture '$name' does not render, so it cannot exercise the check:"
    sed 's/^/      /' "$tmp/render-err.txt"
    echo fail > "$resultdir/$idx.status"; return 0
  fi

  # CHART_UNDER_TEST must follow the DAMAGED copy: section 2 re-renders it to
  # prove the secret checksum varies, and pointing that re-render at the
  # pristine chart would report a clean pass on a broken one. Each section
  # runs in its own subshell, so one section's globals cannot leak into the
  # next and the result is exactly what that section alone decides.
  for s in $sections; do
    if ( RENDERED="$tmp/rendered.yaml"; CHART_UNDER_TEST="$broken"; FAILURES=0; "check_$s" >/dev/null 2>&1; [ "$FAILURES" -eq 0 ] ); then
      undetected="$undetected $s"
    fi
  done
  if [ -n "$undetected" ]; then
    echo "  ✗ SELF-TEST FAIL: '$name' was injected and section(s)${undetected} still passed"
    echo fail > "$resultdir/$idx.status"
  else
    echo "  ✓ '$name' is detected ($sections)"
    echo pass > "$resultdir/$idx.status"
  fi
}

# Worker count: SELF_TEST_JOBS, else the CPU count (nproc on Linux/busybox,
# sysctl on macOS/BSD, getconf as a last resort), else 4.
selftest_jobs() {
  local n="${SELF_TEST_JOBS:-}"
  [ -n "$n" ] || n="$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)"
  case "$n" in ''|*[!0-9]*|0) n=4 ;; esac
  echo "$n"
}

self_test() {
  echo "helm-structure-check.sh --self-test: proving each section can still fail"
  echo

  # SELF_TEST_ONLY is a local-iteration aid. CI must never run a partial
  # self-test, so refuse it there rather than let it quietly disarm the gate.
  if [ -n "${SELF_TEST_ONLY:-}" ] && [ -n "${CI:-}" ]; then
    echo "SELF_TEST_ONLY is not allowed when CI is set: CI must run every fixture and control" >&2
    exit 2
  fi

  local tmp passes=0 selftest_failures=0 matched=0
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN

  # Each fixture is (sections, name, chart file, sed program). Run each named
  # section against the damaged chart and require every one to fail (#2493) —
  # asserting on the failure count rather than on message text, so a reworded
  # failure message does not silently disarm the fixture.

  selftest_define_fixtures
  local idx name jobs resultdir="$tmp/results" order=()
  mkdir -p "$resultdir"
  for idx in "${!SELF_TEST_FIXTURES[@]}"; do
    name="$(cut -d'|' -f2 <<< "${SELF_TEST_FIXTURES[$idx]}")"
    # SELF_TEST_ONLY=<regex> runs only the matching fixtures (and skips the
    # controls below) so a new fixture can be proven without the full run.
    # CI never sets it.
    if [ -n "${SELF_TEST_ONLY:-}" ] && ! [[ "$name" =~ $SELF_TEST_ONLY ]]; then continue; fi
    matched=$((matched + 1))
    order+=("$idx")
  done
  # The undamaged-chart control is a full check run too, so it joins the pool
  # (first, so the longest single case starts immediately).
  [ -n "${SELF_TEST_ONLY:-}" ] || order=(control ${order[@]+"${order[@]}"})

  # Fixtures are independent, so run each as its own process through a bounded
  # pool (#2420). xargs -P is in GNU findutils (CI installs it), busybox and
  # BSD. Workers always exit 0 and report through files: an xargs child that
  # exits non-zero would otherwise stop the pool early.
  jobs="$(selftest_jobs)"
  if [ "${#order[@]}" -gt 0 ]; then
    echo "running ${#order[@]} cases, $jobs at a time (SELF_TEST_JOBS to change)"
    export SELF_TEST_CHART_DIR="$CHART_DIR"
    printf '%s\n' "${order[@]}" \
      | xargs -P "$jobs" -n 1 bash "${BASH_SOURCE[0]}" --self-test-worker "$resultdir" \
      || { echo "  ✗ SELF-TEST FAIL: the worker pool itself failed" >&2; selftest_failures=$((selftest_failures + 1)); }
  fi

  # Report in fixture order, whatever order the workers finished in. A missing
  # .status means the worker died: that is a failure, never a pass.
  for idx in ${order[@]+"${order[@]}"}; do
    if [ -f "$resultdir/$idx.log" ]; then
      # Failure lines belong on stderr, as before.
      if grep -q 'SELF-TEST FAIL' "$resultdir/$idx.log"; then cat "$resultdir/$idx.log" >&2; else cat "$resultdir/$idx.log"; fi
    fi
    if [ "$(cat "$resultdir/$idx.status" 2>/dev/null)" = "pass" ]; then
      passes=$((passes + 1))
    else
      if [ ! -f "$resultdir/$idx.status" ]; then
        echo "  ✗ SELF-TEST FAIL: case '$idx' produced no result (the worker died)" >&2
      fi
      selftest_failures=$((selftest_failures + 1))
    fi
  done

  if [ -n "${SELF_TEST_ONLY:-}" ]; then
    if [ "$matched" -eq 0 ]; then
      echo "SELF_TEST_ONLY=$SELF_TEST_ONLY matched no fixture: nothing was tested" >&2
      exit 1
    fi
    echo
    echo "SELF_TEST_ONLY=$SELF_TEST_ONLY: controls skipped; $passes passed, $selftest_failures failed (partial run, not a CI result)"
    [ "$selftest_failures" -eq 0 ] || exit 1
    return 0
  fi

  # Negative control for check_frontend_image_headers (#1994). Its inputs are
  # repo files, not chart files, so the chart fixtures above cannot damage them;
  # instead copy the four files into a throwaway tree, apply one defect each via
  # IMAGE_CHECK_ROOT, and require the check to fail. The undamaged copy must pass.
  local ic="$tmp/image-check" ic_ok=1 ic_case ic_prog ic_rc
  local ic_cases=(
    "img-src differs from template|s/img-src 'self' data: blob:/img-src * data: blob:/"
    "x-frame-options differs from template|s/X-Frame-Options           \"DENY\"/X-Frame-Options           \"SAMEORIGIN\"/"
    "referrer-policy absent|s/add_header Referrer-Policy /add_header X-Removed-RP /"
    "x-content-type-options absent|s/add_header X-Content-Type-Options /add_header X-Removed /"
    "location-level add_header present|s/index  index.html index.htm;/index index.html; add_header X-Loc 1;/"
    "Dockerfile COPY absent|DOCKERFILE"
  )
  for ic_case in "control|" "${ic_cases[@]}"; do
    rm -rf "$ic"; mkdir -p "$ic/frontend" "$ic/nginx"
    cp "$REPO_ROOT/frontend/nginx.default.conf" "$REPO_ROOT/frontend/Dockerfile" "$REPO_ROOT/frontend/Dockerfile.prod" "$ic/frontend/"
    cp "$REPO_ROOT/nginx/app-http.conf.template" "$ic/nginx/"
    ic_prog="${ic_case#*|}"
    if [ "$ic_prog" = "DOCKERFILE" ]; then
      sed -i.bak 's/^COPY nginx.default.conf/COPY other.conf/' "$ic/frontend/Dockerfile.prod"
    elif [ -n "$ic_prog" ]; then
      sed -i.bak "$ic_prog" "$ic/frontend/nginx.default.conf"
      cmp -s "$ic/frontend/nginx.default.conf" "$ic/frontend/nginx.default.conf.bak" && ic_ok=0
    fi
    ic_rc=0
    ( IMAGE_CHECK_ROOT="$ic"; FAILURES=0; check_frontend_image_headers >/dev/null 2>&1; [ "$FAILURES" -eq 0 ] ) || ic_rc=1
    if [ "${ic_case%%|*}" = "control" ]; then
      [ "$ic_rc" -eq 0 ] || ic_ok=0
    else
      [ "$ic_rc" -eq 1 ] || { ic_ok=0; echo "  ✗ image-config case not rejected: ${ic_case%%|*}" >&2; }
    fi
  done
  if [ "$ic_ok" -eq 1 ]; then
    echo "  ✓ frontend image config: undamaged copy passes; header differences, a location-level add_header and an absent Dockerfile COPY are rejected"
    passes=$((passes + 1))
  else
    echo "  ✗ SELF-TEST FAIL: check_frontend_image_headers did not behave on the image-config cases" >&2
    selftest_failures=$((selftest_failures + 1))
  fi

  # Negative control for --lint-tmp (#1646): a lint that always passes would
  # leave the per-run-temp-dir rule unenforced. The literal path is built from
  # pieces so this block does not trip the lint on this very file.
  local lt="$tmp/lint-tmp" lt_bad='/''tmp/x.log' lt_out
  local lt_self="$REPO_ROOT/scripts/helm-structure-check.sh" lt_file lt_ok=1
  mkdir -p "$lt"
  for lt_file in helm-structure-check.sh helm-install-drill.sh; do
    printf '# mentions %s in a comment only\n:\n' "$lt_bad" > "$lt/$lt_file"
  done
  LINT_TMP_DIR="$lt" bash "$lt_self" --lint-tmp >/dev/null 2>&1 || lt_ok=0
  for lt_file in helm-structure-check.sh helm-install-drill.sh; do
    cp "$lt/$lt_file" "$lt/$lt_file.keep"
    printf 'echo hi > %s\n' "$lt_bad" >> "$lt/$lt_file"
    if lt_out="$(LINT_TMP_DIR="$lt" bash "$lt_self" --lint-tmp 2>&1)"; then
      lt_ok=0
    elif ! grep -q "scripts/$lt_file" <<<"$lt_out"; then
      lt_ok=0
    fi
    mv "$lt/$lt_file.keep" "$lt/$lt_file"
  done
  if [ "$lt_ok" -eq 1 ]; then
    echo "  ✓ --lint-tmp: flags a literal temp path in each covered file, ignores comments"
    passes=$((passes + 1))
  else
    echo "  ✗ SELF-TEST FAIL: --lint-tmp did not flag a temp path in a covered file, or flagged a comment" >&2
    selftest_failures=$((selftest_failures + 1))
  fi

  echo
  if [ "$selftest_failures" -gt 0 ]; then
    echo "SELF-TEST FAILED: $selftest_failures of $((passes + selftest_failures)) cases" >&2
    exit 1
  fi
  echo "SELF-TEST PASSED: $passes/$passes cases"
}

# ---------------------------------------------------------------------------

if [ "${1:-}" = "--lint-tmp" ]; then
  # Reject any hardcoded system temp path in this script (#1427): /tmp with or
  # without a trailing slash (so `cd /tmp`, "/tmp" and ${TMPDIR:-/tmp} all
  # trip), and /var/tmp. Comment lines are skipped. The pattern is built from
  # pieces so this block does not match itself.
  lint_re='/(var/)?''tmp([^[:alnum:]_]|$)'
  # LINT_TMP_DIR lets the self-test point the lint at a throwaway tree.
  lint_dir="${LINT_TMP_DIR:-$REPO_ROOT/scripts}"
  # #1646: the install drill is covered by the same lint.
  lint_rc=0
  for lint_file in helm-structure-check.sh helm-install-drill.sh; do
    if hits="$(grep -nE -- "$lint_re" "$lint_dir/$lint_file" | grep -vE '^[0-9]+:[[:space:]]*#')"; then
      echo "FAIL: hardcoded temp path in scripts/$lint_file; use \$RUN_TMP:" >&2
      echo "$hits" >&2
      lint_rc=1
    fi
  done
  [ "$lint_rc" -eq 0 ] || exit 1
  echo "PASSED: no literal temp paths in scripts/helm-structure-check.sh or scripts/helm-install-drill.sh"
  exit 0
fi

if [ "${1:-}" = "--self-test-worker" ]; then
  # Internal: one self-test case as its own process; see selftest_worker.
  CHART_DIR="${SELF_TEST_CHART_DIR:?}"
  selftest_worker "$2" "$3"
  exit 0
fi

if [ "${1:-}" = "--self-test-case" ]; then
  # Internal, for scripts/tests/helm-structure-check.test.sh (#2493): run ONE
  # fixture spec given on the command line, exactly as a worker runs a table
  # entry. It only writes <resultdir>/<id>.{log,status}; it cannot change what
  # --self-test runs or reports.
  CHART_DIR="${SELF_TEST_CHART_DIR:-helm/visiban}"
  selftest_run_case "$2" "$3" "$4"
  exit 0
fi

if [ "${1:-}" = "--self-test" ]; then
  CHART_DIR="${2:-helm/visiban}"
  self_test
  exit 0
fi

command -v helm >/dev/null || { echo "ERROR: helm not on PATH" >&2; exit 1; }
command -v yq   >/dev/null || { echo "ERROR: yq (mikefarah v4) not on PATH" >&2; exit 1; }

echo "helm-structure-check.sh: asserting the deploy contract for '$CHART_DIR'"
RENDERED="$(mktemp)"
render "$CHART_DIR" "$RENDERED"

run_all_checks

echo
if [ "$FAILURES" -gt 0 ]; then
  echo "FAILED: $FAILURES deploy-contract violation(s)" >&2
  exit 1
fi
echo "PASSED: the rendered chart honors the deploy contract"
