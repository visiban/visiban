#!/usr/bin/env python3
"""Fail when a collection constant in scripts/check-*.py is neither a documented registry nor an exemption (#2865).

Every public (no leading underscore), module-level, UPPER_CASE assignment in
scripts/check-*.py whose value is a collection literal (dict/set/tuple/list, or
frozenset(...)/set(...)) must appear in docs/development/new-resource-checklist.md in
exactly one of two tables:

  * "## Registry constants ..." section: a row whose first cell is the backticked constant
    and whose second cell names the script (a registry: adding a resource/helper/view/role
    vocabulary may require extending it; the row carries trigger + verify command).
  * "## Not a registry" section: same row shape, with a one-line reason (internal tuning,
    DRF/HTTP vocabulary, directory exclusions).

There is deliberately no name-suffix allow-list: it would itself be a registry that goes stale.
Rows with no matching constant are stale and fail. Every UPPER_CASE_NAME in the "## Triggers"
section must be a constant documented in either table. Underscore-prefixed names are
self-test fixtures and are out of scope. A name shared by two scripts needs one row per script.

Usage: check-new-resource-checklist.py [--root DIR]
Exit: 0 ok, 1 missing/stale rows, 2 cannot run.
"""
import ast
import re
import sys
from pathlib import Path

PUBLIC_UPPER = re.compile(r"^(?!_)[A-Z][A-Z0-9_]*$")
DOC = "docs/development/new-resource-checklist.md"
EXEMPT_HEADING = "Not a registry"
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
        if not PUBLIC_UPPER.match(name):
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
    sections = re.split(r"^## ", text, flags=re.MULTILINE)
    exempt_text = "".join(x for x in sections if x.startswith(EXEMPT_HEADING))
    triggers_text = "".join(x for x in sections if x.startswith("Triggers"))
    other_text = "".join(x for x in sections if not x.startswith((EXEMPT_HEADING, "Triggers")))
    reg_rows = {(m.group(1), m.group(2).strip()) for m in ROW.finditer(other_text)}
    ex_rows = {(m.group(1), m.group(2).strip()) for m in ROW.finditer(exempt_text)}
    rc = 0
    found = set()
    for script in sorted((root / "scripts").glob("check-*.py")):
        for name in registries(script):
            found.add((name, script.name))
            if not any(n == name and script.name in cell for n, cell in reg_rows | ex_rows):
                print(f"FAIL: {script.name} defines {name} but {DOC} has neither a registry row nor a "
                      f"'{EXEMPT_HEADING}' row for it (first cell `{name}`, second cell naming {script.name}).",
                      file=sys.stderr)
                rc = 1
    for label, rows in (("registry", reg_rows), ("exemption", ex_rows)):
        for n, cell in sorted(rows):
            if re.search(r"check-[\w-]+\.py", cell) and not any(n == fn and fs in cell for fn, fs in found):
                print(f"FAIL: {DOC} has a stale {label} row for {n} ({cell}): no such constant exists.",
                      file=sys.stderr)
                rc = 1
    known = {n for n, _ in reg_rows | ex_rows}
    for name in sorted(set(re.findall(r"`([A-Z][A-Z0-9]*_[A-Z0-9_]*)`", triggers_text))):
        if name not in known:
            print(f"FAIL: {DOC} Triggers table names {name}, which is in no constants table.", file=sys.stderr)
            rc = 1
    if rc == 0:
        print(f"OK: {len(found)} collection constants covered by {DOC} ({len(reg_rows)} registry rows, {len(ex_rows)} exemptions)")
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
