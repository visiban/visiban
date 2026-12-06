#!/usr/bin/env bash
# scripts/tests/helm-structure-check.test.sh — tests the targeted self-test of
# scripts/helm-structure-check.sh (#2493): each fixture names the check
# section(s) that must reject its damage, and only those run against it.
# Needs helm + yq (mikefarah v4); CI runs it in helm-template.
# Run: bash scripts/tests/helm-structure-check.test.sh
set -euo pipefail
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
GATE="$REPO_ROOT/scripts/helm-structure-check.sh"
SELF="$REPO_ROOT/scripts/tests/helm-structure-check.test.sh"  # absolute: the pool re-execs it after cd
cd "$REPO_ROOT"
# A pool worker (--run-case) reuses the parent's directory; only the parent owns it.
if [ "${1:-}" = "--run-case" ]; then TMP="${HELM_TEST_TMP:?}"
else TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT; export HELM_TEST_TMP="$TMP"; fi
fail=0
# The cases are independent (each runs --self-test-case in its own result
# directory, #2522), so they run through a bounded xargs -P pool, the same
# mechanism --self-test uses (#2420). Two cases are a full check (the control
# and the standalone-sabotage control, ~100 s each); the rest are one render
# plus one section. Serially that summed to ~156 s; concurrently it is the
# slowest single case. The two full-check cases are defined first so they start
# first. Workers report through files and always exit 0 (a non-zero xargs child
# would stop the pool early); a case with no status file is a FAILURE.
# Output is printed in definition order, whatever order the cases finished in.
CASE_DESC=(); CASE_WANT=(); CASE_SPEC=(); CASE_NEEDLE=(); CASE_SABOTAGE=()
# case_ <desc> <want: pass|fail> <fixture spec> [log substring] [sabotage section]
case_() {
  CASE_DESC+=("$1"); CASE_WANT+=("$2"); CASE_SPEC+=("$3"); CASE_NEEDLE+=("${4:-}"); CASE_SABOTAGE+=("${5:-}")
}
HOOK='templates/tests/api-connection.yaml|s/helm.sh\/hook: test/helm.sh\/hook: pre-install/'
# Kept as the only pass-direction proof of the control through this file (the
# sabotage case below also goes through --self-test-case, but only in the fail
# direction); --self-test proves the same pass in the same CI job.
case_ "control runs the whole check on the undamaged chart" pass "" "control: the undamaged chart passes"
# A section that fails only when run alone (hidden dependency on another
# section's global, an exit) must fail the control, not hide behind run_all_checks.
# The sabotage dies the way #2819 did (errexit inside a function, status 141,
# no output of its own), and the log must still say what killed it, which needs
# the gate's set -E (" && " separates needles).
case_ "control FAILS when a section fails alone on the undamaged chart, and says why" fail "" \
  "image_pins fail ALONE && output of image_pins, run alone: && image_pins: \`sabotaged= && failed with status 141 (line && image_pins ran alone and reached no pass verdict: exit status 141" image_pins
case_ "targeted section catches its defect" pass "migrate_placement|hook|$HOOK" "is detected (migrate_placement)"
case_ "unknown section FAILS, never skips" fail "no_such_section|hook|$HOOK" "unknown check section 'no_such_section'"
case_ "a typo of a real section FAILS" fail "migrate_placment|hook|$HOOK" "unknown check section"
case_ "empty section list FAILS" fail "|hook|$HOOK" "names no check section"
case_ "blank section list FAILS" fail "   |hook|$HOOK" "names no check section"
case_ "spec without a sections field FAILS" fail "hook" "names no check section"
case_ "a section that does not catch the defect FAILS" fail "image_pins|hook|$HOOK" "section(s) image_pins still passed"
case_ "every named section must catch it, not just one" fail "migrate_placement image_pins|hook|$HOOK" "image_pins still passed"
case_ "a fixture that changes nothing still FAILS" fail "migrate_placement|noop|templates/tests/api-connection.yaml|s/NO_SUCH_TEXT_2493/x/" "changed nothing"
# #2879: MALLOC_ARENA_MAX is read by glibc and exempt from the lookup rule, but
# only by exact name: a misspelled one has no reader and must still be caught.
case_ "env_contract exempts only the exact platform-read names" pass "env_contract|malloc_typo|templates/_backend-env.tpl|s/- name: MALLOC_ARENA_MAX/- name: MALLOC_ARENA_MAXX/" "is detected (env_contract)"
case_ "a fixture that breaks rendering still FAILS" fail "migrate_placement|norender|templates/_helpers.tpl|s/{{- define/{{- definex/" "does not render"

# run_case <i>: run case i in <TMP>/r<i>; write r<i>/verdict ("ok" or a FAIL line).
run_case() {
  local i="$1" dir="$TMP/r$1" id want got log needle one
  mkdir -p "$dir"
  want="${CASE_WANT[$i]}"; needle="${CASE_NEEDLE[$i]}"
  id="c$i"; [ -n "${CASE_SPEC[$i]}" ] || id=control   # the worker's control case is keyed by its id
  SELF_TEST_STANDALONE_SABOTAGE="${CASE_SABOTAGE[$i]}" SELF_TEST_CHART_DIR=helm/visiban \
    bash "$GATE" --self-test-case "$dir" "$id" "${CASE_SPEC[$i]}" || true
  got="$(cat "$dir/$id.status" 2>/dev/null || echo missing)"
  log="$(cat "$dir/$id.log" 2>/dev/null || true)"
  if [ "$got" != "$want" ]; then
    echo "  FAIL: ${CASE_DESC[$i]} (status=$got, want $want): $log" > "$dir/verdict"
  else
    echo ok > "$dir/verdict"
    while [ -n "$needle" ]; do
      one="${needle%% && *}"
      if [[ "$log" != *"$one"* ]]; then
        echo "  FAIL: ${CASE_DESC[$i]}: log lacks '$one': $log" > "$dir/verdict"; break
      fi
      [ "$needle" = "$one" ] && needle="" || needle="${needle#* && }"
    done
  fi
}
if [ "${1:-}" = "--run-case" ]; then run_case "$2"; exit 0; fi

# Worker count: TEST_JOBS, else the CPU count (nproc on Linux/busybox, sysctl
# on macOS/BSD), else 4. 1 is serial.
jobs="${TEST_JOBS:-$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 4)}"
case "$jobs" in ''|*[!0-9]*|0) jobs=4 ;; esac
n="${#CASE_DESC[@]}"
for ((i = 0; i < n; i++)); do echo "$i"; done \
  | xargs -P "$jobs" -n 1 bash "$SELF" --run-case \
  || { echo "  FAIL: the worker pool itself failed"; fail=1; }
for ((i = 0; i < n; i++)); do
  v="$(cat "$TMP/r$i/verdict" 2>/dev/null || echo "  FAIL: ${CASE_DESC[$i]}: worker died without a verdict")"
  [ "$v" = ok ] || { echo "$v"; fail=1; }
done
# Every section run_all_checks runs is targetable, and the table names only
# known sections (the runtime check would fail the case anyway; this names the
# offender without a full --self-test run).
# The script's function definitions without its trailing dispatch/main block.
sed '/^if \[ "\${1:-}" = "--lint-tmp" \]/,$d' "$GATE" > "$TMP/lib.sh"
known="$(bash -c 'set -- helm/visiban; . "$0"; selftest_known_sections | tr "\n" " "; echo; selftest_define_fixtures; for f in "${SELF_TEST_FIXTURES[@]}"; do echo "${f%%|*}"; done' "$TMP/lib.sh")"
sections_line="$(head -1 <<< "$known")"
[ "$(wc -w <<< "$sections_line")" -ge 20 ] || { echo "  FAIL: selftest_known_sections returned too few sections: $sections_line"; fail=1; }
while IFS= read -r tags; do
  [ -n "${tags//[[:space:]]/}" ] || { echo "  FAIL: a table fixture names no section"; fail=1; continue; }
  for t in $tags; do
    [[ " $sections_line " == *" $t "* ]] || { echo "  FAIL: table fixture names unknown section '$t'"; fail=1; }
  done
done < <(tail -n +2 <<< "$known")
# #2819: `cmd | head -1` under pipefail fails whenever cmd writes after head has
# exited (SIGPIPE, 141), a scheduling race that killed check_spa_cache_policy
# ~1.5% of the time. first_line reads all of its input, so it cannot. The
# head -1 arm is the control: seq's output overfills the pipe, so head exiting
# early SIGPIPEs it every time, proving this environment exercises the race.
pipe_rc() { bash -c 'set -- helm/visiban; . "$0"; set +e; seq 1 300000 | '"$1"' >/dev/null; echo "$?"' "$TMP/lib.sh"; }
[ "$(pipe_rc 'head -1')" = 141 ] || { echo "  FAIL: control: seq | head -1 did not die of SIGPIPE (got $(pipe_rc 'head -1')), so the first_line check below proves nothing"; fail=1; }
[ "$(pipe_rc first_line)" = 0 ] || { echo "  FAIL: seq | first_line failed under pipefail (status $(pipe_rc first_line)); it must read all of its input"; fail=1; }
[ "$(bash -c '. "$0"; printf "a\nb\n" | first_line' "$TMP/lib.sh")" = a ] || { echo "  FAIL: first_line does not print the first line"; fail=1; }
# No early-closing reader may come back into the gate (comment lines exempt).
if hits="$(grep -nE '\|[[:space:]]*head([^[:alnum:]_.-]|$)' "$GATE" | grep -vE '^[0-9]+:[[:space:]]*#')"; then
  echo "  FAIL: scripts/helm-structure-check.sh pipes into head, which races SIGPIPE under pipefail (#2819); use first_line:"
  echo "$hits"; fail=1
fi
[ "$fail" -eq 0 ] && echo "helm-structure-check.test: all $n cases + table, first_line and head-lint checks pass"
exit "$fail"
