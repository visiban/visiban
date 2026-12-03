#!/usr/bin/env python3
"""Fail when a registry constant in scripts/check-*.py has no row in the new-resource checklist (#2865).

A "registry constant" is a module-level, public (no leading underscore), UPPER_CASE
assignment in scripts/check-*.py whose name matches REGISTRY_NAME and whose value is
a collection literal (dict/set/tuple/list, or frozenset(...)/set(...)).
Underscore-prefixed names are self-test fixtures and are out of scope.

The doc, docs/development/new-resource-checklist.md, must carry a table row whose first
cell is the backticked constant name, e.g. "| `NOT_A_GATE_NAMES` | ... |". A name shared by
two scripts (AGENT_REVIEWED) needs one row per script: the row's first cell may be
`AGENT_REVIEWED` and its second cell must name the script.

Usage: check-new-resource-checklist.py [--root DIR]
Exit: 0 ok, 1 missing/stale rows, 2 cannot run.
"""
import ast
import re
import sys
from pathlib import Path

REGISTRY_NAME = re.compile(
    r"^(?!_)[A-Z][A-Z0-9_]*"
    r"(_BY_DESIGN|_NAMES|_SUBSTRINGS|_REVIEWED|_REVIEWED_GUARDS|_PERMITTED_WRITES"
    r"|_FUNCS|_SITES|_RESOLVERS|_MAP|_FIELDS|_EVENTS)$|^SUPPRESSIONS$"
)
DOC = "docs/development/new-resource-checklist.md"
ROW = re.compile(r"^\|\s*`([A-Z][A-Z0-9_]*)`\s*\|([^|]*)\|", re.MULTILINE)


def registries(path: Path):
    tree = ast.parse(path.read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            name, value = node.targets[0].id, node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.value is not None:
            name, value = node.target.id, node.value
        else:
            continue
        if not REGISTRY_NAME.match(name):
            continue
        is_call = isinstance(value, ast.Call) and ast.unparse(value.func) in ("frozenset", "set")
        if isinstance(value, (ast.Dict, ast.Set, ast.Tuple, ast.List)) or is_call:
            yield name


def main(argv):
    root = Path(__file__).resolve().parent.parent
    if "--root" in argv:
        root = Path(argv[argv.index("--root") + 1])
    doc = root / DOC
    if not doc.is_file():
        print(f"ERROR: {DOC} not found under {root}", file=sys.stderr)
        return 2
    text = doc.read_text()
    rows = {(m.group(1), m.group(2).strip()) for m in ROW.finditer(text)}
    rc = 0
    found = set()
    for script in sorted((root / "scripts").glob("check-*.py")):
        for name in registries(script):
            found.add((name, script.name))
            if not any(n == name and script.name in cell for n, cell in rows):
                print(f"FAIL: {script.name} defines {name} but {DOC} has no row for it "
                      f"(first cell `{name}`, second cell naming {script.name}).", file=sys.stderr)
                rc = 1
    for n, cell in sorted(rows):
        if re.search(r"check-[\w-]+\.py", cell) and not any(n == fn and fs in cell for fn, fs in found):
            print(f"FAIL: {DOC} has a row for {n} ({cell}) but no such registry constant exists.", file=sys.stderr)
            rc = 1
    if rc == 0:
        print(f"OK: {len(found)} registry constants covered by {DOC}")
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
