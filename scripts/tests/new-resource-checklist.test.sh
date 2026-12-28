#!/usr/bin/env bash
# scripts/tests/new-resource-checklist.test.sh (#2865)
#
# Tests scripts/check-new-resource-checklist.py: every registry constant in
# scripts/check-*.py needs a row in docs/development/new-resource-checklist.md,
# and the Triggers table and the registry tables agree in both directions.
# Runs the real tree, then synthetic trees (--root) for the failure modes.
# NRC_CHECK overrides the checker path (break-and-restore runs a mutant through it).
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CHECK="${NRC_CHECK:-$REPO_ROOT/scripts/check-new-resource-checklist.py}"
DOC="docs/development/new-resource-checklist.md"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail=0
check() { # check "<description>" <0-if-true>: on failure, print the checker output too
  if [[ "$2" -ne 0 ]]; then
    echo "  FAIL: $1"
    sed 's/^/    | /' "$TMP/out" "$TMP/err" 2>/dev/null || true
    fail=$((fail + 1))
  fi
}

mk_tree() { # mk_tree <dir>: minimal tree with one script and a matching doc
  mkdir -p "$1/scripts" "$1/docs/development" "$1/backend"
  cat > "$1/scripts/check-demo.py" <<'PY'
import re
FOO_BY_DESIGN = {"a": "b"}
BAR_NAMES = frozenset({"x"})
_FIXTURE_BY_DESIGN = {"hidden": "fixture"}
_FIX_TABLE = {"hidden": "fixture"}
_SELF_TEST_SCHEMA = {"hidden": "fixture"}
PLAIN_CONSTANT = ("not", "a", "registry")
FOO_TAILS = ("a",)
BAR_ROOTS = {"x"}
SPEC_A = Spec(label="a", funcs=frozenset({"f"}), roots=("backend/a",))
PATTERN = re.compile(r"not a collection")
PY
  cat > "$1/backend/registry.py" <<'PY'
DEMO_ALLOWLIST = {"view": "reason"}
PY
  cat > "$1/$DOC" <<'MD'
## Triggers

| You add | Update these rows |
|---|---|
| A thing | `FOO_BY_DESIGN`, `BAR_NAMES`, `FOO_TAILS` |
| Another thing | `BAR_ROOTS`, `SPEC_A`, `DEMO_ALLOWLIST`, Free registry |

## Registry constants

| Constant | Script | When |
|---|---|---|
| `FOO_BY_DESIGN` | check-demo.py | x |
| `BAR_NAMES` | check-demo.py | y |
| `FOO_TAILS` | check-demo.py | z |
| `BAR_ROOTS` | check-demo.py | w |
| `SPEC_A` | check-demo.py | s |

## Registries that are not constants in a checker

| Registry | Where | When |
|---|---|---|
| Free registry | `backend/elsewhere.py` | f |
| `DEMO_ALLOWLIST` | `backend/registry.py` | d |

## Not a registry

| Constant | Script | Why |
|---|---|---|
| `PLAIN_CONSTANT` | check-demo.py | v |
MD
}

run() { python3 "$CHECK" --root "$1" >"$TMP/out" 2>"$TMP/err"; }
expect_pass() { # expect_pass "<description>" <tree>
  if run "$2"; then check "$1" 0; else check "$1" 1; fi
}
expect_fail() { # expect_fail "<description>" <tree> <name the error must mention>
  if run "$2"; then check "$1 must fail" 1
  elif grep -q -- "$3" "$TMP/err"; then check "$1 names $3" 0
  else check "$1 names $3" 1; fi
}
expect_exit2() { # expect_exit2 "<description>" <tree>: a cannot-run error, not a pass or a finding
  local rc=0
  run "$2" || rc=$?
  if [[ $rc -eq 2 ]]; then check "$1" 0; else check "$1 (got exit $rc)" 1; fi
}
drop_row() { # drop_row <tree> <pattern>: remove matching doc lines
  grep -v -- "$2" "$1/$DOC" > "$TMP/d" && mv "$TMP/d" "$1/$DOC"
}
add_reg_row() { # add_reg_row <tree> <row>: add a Registry constants row (after SPEC_A's; portable, no sed \n)
  awk -v row="$2" '{ print } /^\| `SPEC_A` \| check-demo\.py \| s \|$/ { print row }' "$1/$DOC" > "$TMP/d" && mv "$TMP/d" "$1/$DOC"
}

# 1. The real tree is covered.
if python3 "$CHECK" >"$TMP/out" 2>"$TMP/err"; then check "real tree is covered" 0; else check "real tree is covered" 1; fi

# 2. Synthetic tree: complete doc passes; fixture-marked _names and non-collection calls are ignored.
mk_tree "$TMP/ok"
expect_pass "complete synthetic doc passes" "$TMP/ok"

# 3. A constant without a row fails and is named.
mk_tree "$TMP/missing"; drop_row "$TMP/missing" '`BAR_NAMES` | check-demo'
sed -i.bak 's/`BAR_NAMES`, //' "$TMP/missing/$DOC"
expect_fail "missing row" "$TMP/missing" "defines BAR_NAMES"

# 4. A row naming the wrong script does not count, even when that row is not stale:
#    check-other.py defines SHARED_NAMES too, and the only row names check-other.py.
mk_tree "$TMP/wrongscript"
echo 'SHARED_NAMES = ("x",)' >> "$TMP/wrongscript/scripts/check-demo.py"
echo 'SHARED_NAMES = ("y",)' > "$TMP/wrongscript/scripts/check-other.py"
add_reg_row "$TMP/wrongscript" '| `SHARED_NAMES` | check-other.py | o |'
sed -i.bak 's/`SPEC_A`,/`SPEC_A`, `SHARED_NAMES`,/' "$TMP/wrongscript/$DOC"
expect_fail "row naming only the other script" "$TMP/wrongscript" "check-demo.py defines SHARED_NAMES"
add_reg_row "$TMP/wrongscript" '| `SHARED_NAMES` | check-demo.py | o |'
expect_pass "one row per script passes" "$TMP/wrongscript"

# 5. A stale row (constant removed from the script) fails.
mk_tree "$TMP/stale"
add_reg_row "$TMP/stale" '| `GONE_BY_DESIGN` | check-demo.py | z |'
sed -i.bak 's/`SPEC_A`,/`SPEC_A`, `GONE_BY_DESIGN`,/' "$TMP/stale/$DOC"
expect_fail "stale row" "$TMP/stale" "stale registry row for GONE_BY_DESIGN"

# 6. A new constant added to a script (the !2257 shape) fails until documented.
mk_tree "$TMP/newconst"
echo 'NEW_HELPER_NAMES = frozenset({"record_cascade_updated"})' >> "$TMP/newconst/scripts/check-demo.py"
expect_fail "undocumented new constant" "$TMP/newconst" "defines NEW_HELPER_NAMES"

# 7. Missing doc, or a doc without its Registry constants / Triggers section, cannot run (exit 2).
# Backend *ALLOWLIST*/*EXEMPT* names must be named in the doc (#2868).
mk_tree "$TMP/backend"; printf 'NEW_EXEMPT_PATHS = ("/x/",)\n' > "$TMP/backend/backend/mw.py"
expect_fail "undocumented backend exempt name" "$TMP/backend" "defines NEW_EXEMPT_PATHS"
printf 'Needs no update: `NEW_EXEMPT_PATHS`.\n' >> "$TMP/backend/$DOC"
expect_pass "backend exempt name once the doc names it" "$TMP/backend"
mk_tree "$TMP/nodoc"; rm "$TMP/nodoc/$DOC"
expect_exit2 "missing doc exits 2" "$TMP/nodoc"
mk_tree "$TMP/notrig"; sed -i.bak 's/^## Triggers/## Something else/' "$TMP/notrig/$DOC"
expect_exit2 "doc without a Triggers section exits 2" "$TMP/notrig"

# 8. A constant whose name matches no suffix is still caught (no suffix allow-list).
mk_tree "$TMP/nosuffix"; drop_row "$TMP/nosuffix" '`FOO_TAILS` | check-demo'
expect_fail "suffix-less constant without row" "$TMP/nosuffix" "defines FOO_TAILS"
drop_row "$TMP/nosuffix" '`BAR_ROOTS` | check-demo'
expect_fail "second suffix-less constant without row" "$TMP/nosuffix" "defines BAR_ROOTS"

# 9. An exemption row satisfies the check; a stale exemption row fails.
cat >> "$TMP/nosuffix/$DOC" <<'MD'
| `FOO_TAILS` | check-demo.py | internal tuning |
| `BAR_ROOTS` | check-demo.py | internal tuning |
MD
sed -i.bak 's/, `FOO_TAILS`//; s/`BAR_ROOTS`, //' "$TMP/nosuffix/$DOC"
expect_pass "exemption rows satisfy the check" "$TMP/nosuffix"
echo '| `GONE_ROOTS` | check-demo.py | internal tuning |' >> "$TMP/nosuffix/$DOC"
expect_fail "stale exemption" "$TMP/nosuffix" "stale exemption row for GONE_ROOTS"

# 10. A constant named in the Triggers table must be a registry row (one-word names too).
mk_tree "$TMP/trig"
sed -i.bak 's/`FOO_TAILS` |$/`FOO_TAILS`, `NOT_DEFINED_ANYWHERE` |/' "$TMP/trig/$DOC"
expect_fail "unknown Triggers constant" "$TMP/trig" "NOT_DEFINED_ANYWHERE"
mk_tree "$TMP/trig1"
sed -i.bak 's/`FOO_TAILS` |$/`FOO_TAILS`, `CHANNELZ` |/' "$TMP/trig1/$DOC"
expect_fail "unknown one-word Triggers constant" "$TMP/trig1" "CHANNELZ"
mk_tree "$TMP/trigex"
sed -i.bak 's/`FOO_TAILS` |$/`FOO_TAILS`, `PLAIN_CONSTANT` |/' "$TMP/trigex/$DOC"
expect_fail "Triggers naming an exempt constant" "$TMP/trigex" "PLAIN_CONSTANT, which is in"

# 11. A free-text Triggers item must be a non-constant registry row.
mk_tree "$TMP/trigtext"
sed -i.bak 's/Free registry |$/Free registry, Some prose nobody listed |/' "$TMP/trigtext/$DOC"
expect_fail "free-text Triggers item with no row" "$TMP/trigtext" "Some prose nobody listed"

# 12. Every registry row and every non-constant registry row is named by some trigger.
mk_tree "$TMP/untrig"; sed -i.bak 's/, `FOO_TAILS`//' "$TMP/untrig/$DOC"
expect_fail "registry row with no trigger" "$TMP/untrig" "registry row FOO_TAILS is named by no Triggers row"
mk_tree "$TMP/untrignc"; sed -i.bak 's/, Free registry//' "$TMP/untrignc/$DOC"
expect_fail "non-constant registry row with no trigger" "$TMP/untrignc" "Free registry is named by no Triggers row"

# 13. A non-constant registry row naming a constant its Where file no longer holds is stale.
mk_tree "$TMP/ncstale"; echo 'RENAMED_ALLOWLIST = {}' > "$TMP/ncstale/backend/registry.py"
expect_fail "stale non-constant registry row" "$TMP/ncstale" "stale non-constant registry row for DEMO_ALLOWLIST"

# 14. A dataclass-shaped value (a call wrapping collection literals, the ChannelSpec shape).
mk_tree "$TMP/spec"; drop_row "$TMP/spec" '`SPEC_A` | check-demo'; sed -i.bak 's/`SPEC_A`, //' "$TMP/spec/$DOC"
expect_fail "call-shaped constant without row" "$TMP/spec" "defines SPEC_A"
echo '| `SPEC_A` | check-demo.py | a fixed spec |' >> "$TMP/spec/$DOC"
expect_pass "call-shaped constant with an exemption row" "$TMP/spec"
mk_tree "$TMP/specstale"
sed -i.bak 's/^SPEC_A = .*/SPEC_A = make_spec()/' "$TMP/specstale/scripts/check-demo.py"
expect_fail "row for a call-shaped constant that no longer holds a collection" "$TMP/specstale" "stale registry row for SPEC_A"

# 15. A leading underscore alone does not exempt a constant; only fixture markers do.
mk_tree "$TMP/under"
echo '_HIDDEN_BY_DESIGN = {"a": "b"}' >> "$TMP/under/scripts/check-demo.py"
expect_fail "underscore constant without row" "$TMP/under" "defines _HIDDEN_BY_DESIGN"
add_reg_row "$TMP/under" '| `_HIDDEN_BY_DESIGN` | check-demo.py | h |'
sed -i.bak 's/`SPEC_A`,/`SPEC_A`, `_HIDDEN_BY_DESIGN`,/' "$TMP/under/$DOC"
expect_pass "underscore constant with a row and trigger" "$TMP/under"

# 16. (#2969) --root outside the allowed roots is a cannot-run error; a Where cell escaping root FAILs unread.
rc=0; python3 "$CHECK" --root /etc >"$TMP/out" 2>"$TMP/err" || rc=$?
if [[ $rc -eq 2 ]] && grep -q "escapes the allowed" "$TMP/err"; then check "--root outside allowed roots exits 2" 0; else check "--root outside allowed roots exits 2 (got $rc)" 1; fi
mk_tree "$TMP/esc"
echo 'DEMO_ALLOWLIST = {}' > "$TMP/esc-secret.py"
sed -i.bak 's#`backend/registry.py`#`backend/../../esc-secret.py`#' "$TMP/esc/$DOC"
expect_fail "Where cell escaping root is a stale row, not a read" "$TMP/esc" "stale non-constant registry row for DEMO_ALLOWLIST"

if [[ $fail -ne 0 ]]; then echo "new-resource-checklist.test.sh: $fail check(s) FAILED"; exit 1; fi
echo "new-resource-checklist.test.sh: all checks passed"
