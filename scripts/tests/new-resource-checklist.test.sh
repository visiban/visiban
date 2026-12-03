#!/usr/bin/env bash
# scripts/tests/new-resource-checklist.test.sh (#2865)
#
# Tests scripts/check-new-resource-checklist.py: every registry constant in
# scripts/check-*.py needs a row in docs/development/new-resource-checklist.md.
# Runs the real tree, then synthetic trees (--root) for the failure modes.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CHECK="$REPO_ROOT/scripts/check-new-resource-checklist.py"
DOC="docs/development/new-resource-checklist.md"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fail=0
check() { # check "<description>" <0-if-true>
  if [[ "$2" -ne 0 ]]; then echo "  FAIL: $1"; fail=$((fail + 1)); fi
}

mk_tree() { # mk_tree <dir>: minimal tree with one script and a matching doc
  mkdir -p "$1/scripts" "$1/docs/development"
  cat > "$1/scripts/check-demo.py" <<'PY'
FOO_BY_DESIGN = {"a": "b"}
BAR_NAMES = frozenset({"x"})
_FIXTURE_BY_DESIGN = {"hidden": "fixture"}
PLAIN_CONSTANT = ("not", "a", "registry")
PY
  cat > "$1/$DOC" <<'MD'
| Constant | Script | When |
|---|---|---|
| `FOO_BY_DESIGN` | check-demo.py | x |
| `BAR_NAMES` | check-demo.py | y |
MD
}

run() { python3 "$CHECK" --root "$1" >"$TMP/out" 2>"$TMP/err"; }

# 1. The real tree is covered.
python3 "$CHECK" >"$TMP/out" 2>"$TMP/err"; check "real tree is covered: $(cat "$TMP/err")" $?

# 2. Synthetic tree: complete doc passes; underscore and non-registry names are ignored.
mk_tree "$TMP/ok"
run "$TMP/ok"; check "complete synthetic doc passes" $?

# 3. A constant without a row fails and is named.
mk_tree "$TMP/missing"
grep -v 'BAR_NAMES' "$TMP/missing/$DOC" > "$TMP/d" && mv "$TMP/d" "$TMP/missing/$DOC"
if run "$TMP/missing"; then check "missing row must fail" 1; else grep -q "BAR_NAMES" "$TMP/err"; check "missing row is named" $?; fi

# 4. A row naming the wrong script does not count.
mk_tree "$TMP/wrongscript"
sed -i.bak 's/| `BAR_NAMES` | check-demo.py/| `BAR_NAMES` | check-other.py/' "$TMP/wrongscript/$DOC"
if run "$TMP/wrongscript"; then check "wrong-script row must fail" 1; else check "wrong-script row fails" 0; fi

# 5. A stale row (constant removed from the script) fails.
mk_tree "$TMP/stale"
echo '| `GONE_BY_DESIGN` | check-demo.py | z |' >> "$TMP/stale/$DOC"
if run "$TMP/stale"; then check "stale row must fail" 1; else grep -q "GONE_BY_DESIGN" "$TMP/err"; check "stale row is named" $?; fi

# 6. A new constant added to a script (the !2257 shape) fails until documented.
mk_tree "$TMP/newconst"
echo 'NEW_HELPER_NAMES = frozenset({"record_cascade_updated"})' >> "$TMP/newconst/scripts/check-demo.py"
if run "$TMP/newconst"; then check "undocumented new constant must fail" 1; else grep -q "NEW_HELPER_NAMES" "$TMP/err"; check "new constant is named" $?; fi

# 7. Missing doc is a cannot-run error (exit 2), not a pass.
mk_tree "$TMP/nodoc"; rm "$TMP/nodoc/$DOC"
set +e; run "$TMP/nodoc"; rc=$?; set -e
[[ $rc -eq 2 ]]; check "missing doc exits 2" $?

if [[ $fail -ne 0 ]]; then echo "new-resource-checklist.test.sh: $fail check(s) FAILED"; exit 1; fi
echo "new-resource-checklist.test.sh: all checks passed"
