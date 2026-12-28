#!/usr/bin/env python3
"""Fail when docs/development/new-resource-checklist.md and the registries it lists disagree (#2865).

What counts as a constant to classify. Every module-level UPPER_CASE assignment in
scripts/check-*.py (plain or annotated) whose value is a collection:

  * a dict/set/tuple/list literal;
  * a call to frozenset/set/dict/list/tuple;
  * any other call with at least one positional or keyword argument that is itself a
    collection by these rules, recursively. This covers dataclass-shaped values such as
    ``BOARD = ChannelSpec(emit_funcs=frozenset({...}), handlers=(...))`` and wrappers such
    as ``MappingProxyType({...})``. A call with no collection argument
    (``re.compile(r"...")``) is not a collection.

A leading underscore does not exempt a name. Only self-test fixtures are out of scope, and
they are recognized by the marker prefixes the scripts actually use: ``_FIXTURE``, ``_FIX_``
and ``_SELF_TEST`` (see FIXTURE_NAME). Every other underscore-prefixed constant goes through
the same rule as a public one.

Each such constant must appear in exactly one of two tables, as a row whose first cell is the
backticked constant and whose second cell names its script (a name shared by two scripts
needs one row per script):

  * "## Registry constants ..." section: a registry. Adding a resource, helper, view or role
    vocabulary may require extending it; the row carries trigger and verify command.
  * "## Not a registry" section: same row shape, with a one-line reason.

There is deliberately no name-suffix allow-list: it would itself be a registry that goes stale.

The Triggers table is checked in both directions. Its second cell is a comma-separated list;
each item is either a backticked registry constant, or the first cell of a row in the
"## Registries that are not constants ..." table, written the same way. So:

  * a trigger item that names neither fails (no free text);
  * a trigger item naming an exempt constant fails (it is not a registry);
  * a registry-constant row, or a non-constant registry row, named by no trigger fails.

Stale rows fail too: a constants-table row whose constant no longer exists in the named
script, and a non-constant registry row whose first cell is a backticked constant name that
none of the files named in its "Where" cell contains.

Backend names: every module-level assignment under backend/ whose name contains ALLOWLIST or
EXEMPT must appear backticked somewhere in the doc (#2868).

Usage: check-new-resource-checklist.py [--root DIR]
Exit: 0 ok, 1 missing/stale/untriggered rows, 2 cannot run (doc or a required section missing).
"""
import ast
import os
import re
import sys
import warnings
from pathlib import Path

# `python3 scripts/check-new-resource-checklist.py` puts scripts/ on sys.path.
from _paths import PathEscapeError, cli_roots, resolve_within  # noqa: E402  (#2969: confine --root)

UPPER = re.compile(r"^_?[A-Z][A-Z0-9_]*$")
FIXTURE_NAME = re.compile(r"^_(FIXTURE|FIX_|SELF_TEST)")
COLLECTION_CALLS = ("frozenset", "set", "dict", "list", "tuple")
DOC = "docs/development/new-resource-checklist.md"
REGISTRY_HEADING = "Registry constants"
NONCONST_HEADING = "Registries that are not constants"
EXEMPT_HEADING = "Not a registry"
TRIGGERS_HEADING = "Triggers"
ROW = re.compile(r"^\|\s*`(_?[A-Z][A-Z0-9_]*)`\s*\|([^|]*)\|", re.MULTILINE)
TABLE_ROW = re.compile(r"^\|([^|\n]*)\|([^|\n]*)\|", re.MULTILINE)
WHERE_PATH = re.compile(r"`((?:backend|frontend|docs|scripts)/[^`:\s]+)")


def is_collection(value) -> bool:
    if isinstance(value, (ast.Dict, ast.Set, ast.Tuple, ast.List)):
        return True
    if isinstance(value, ast.Call):
        if ast.unparse(value.func) in COLLECTION_CALLS:
            return True
        return any(is_collection(a) for a in value.args) or any(is_collection(k.value) for k in value.keywords)
    return False


def registries(path: Path):
    tree = ast.parse(path.read_text())
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            name, value = node.targets[0].id, node.value
        elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name) and node.value is not None:
            name, value = node.target.id, node.value
        else:
            continue
        if not UPPER.match(name) or FIXTURE_NAME.match(name):
            continue
        if is_collection(value):
            yield name


def backend_exempt_names(root: Path):
    """(name, repo-relative path) of each backend module-level *ALLOWLIST*/*EXEMPT* assignment."""
    backend = root / "backend"
    for dirpath, dirs, files in os.walk(backend):
        dirs[:] = [d for d in dirs if not d.startswith((".", "venv")) and d != "migrations"]
        for f in sorted(files):
            if not f.endswith(".py"):
                continue
            path = Path(dirpath) / f
            with warnings.catch_warnings():  # other files' invalid escapes are not this check's business
                warnings.simplefilter("ignore", SyntaxWarning)
                tree = ast.parse(path.read_text())
            for node in tree.body:
                targets = node.targets if isinstance(node, ast.Assign) else [getattr(node, "target", None)]
                for t in targets:
                    if isinstance(t, ast.Name) and UPPER.match(t.id) and ("ALLOWLIST" in t.id or "EXEMPT" in t.id):
                        yield t.id, path.relative_to(root).as_posix()


def data_rows(section: str):
    """(first cell, second cell) of each table row, header and separator rows dropped."""
    rows = [(a.strip(), b.strip()) for a, b in TABLE_ROW.findall(section)]
    return [(a, b) for a, b in rows if not set(a) <= set("-: ") and not set(b) <= set("-: ")][1:] if rows else []


def _confined(root: Path, rel: str):
    """root/rel canonicalized, or None when it escapes root (a `..` or symlink in a Where cell
    is a stale row, never a read outside the tree)."""
    try:
        return resolve_within(root, root / rel)
    except PathEscapeError:
        return None


def main(argv):
    root = Path(__file__).resolve().parent.parent
    if "--root" in argv:
        try:
            root = resolve_within(cli_roots(), argv[argv.index("--root") + 1])
        except PathEscapeError as exc:
            print(f"ERROR: --root {exc}", file=sys.stderr)
            return 2
    doc = root / DOC
    if not doc.is_file():
        print(f"ERROR: {DOC} not found under {root}", file=sys.stderr)
        return 2
    sections = re.split(r"^## ", doc.read_text(), flags=re.MULTILINE)

    def section(heading):
        return "".join(x for x in sections if x.startswith(heading))

    reg_text, ex_text, trig_text, nc_text = (section(h) for h in (
        REGISTRY_HEADING, EXEMPT_HEADING, TRIGGERS_HEADING, NONCONST_HEADING))
    for heading, text in ((REGISTRY_HEADING, reg_text), (TRIGGERS_HEADING, trig_text)):
        if not text:
            print(f"ERROR: {DOC} has no '## {heading}' section", file=sys.stderr)
            return 2
    reg_rows = {(m.group(1), m.group(2).strip()) for m in ROW.finditer(reg_text)}
    ex_rows = {(m.group(1), m.group(2).strip()) for m in ROW.finditer(ex_text)}
    nc_rows = {first.strip("`").lower(): (first, where) for first, where in data_rows(nc_text)}
    rc = 0

    def fail(msg):
        nonlocal rc
        print(f"FAIL: {msg}", file=sys.stderr)
        rc = 1

    # 1. Every collection constant has a row naming its script; every row's constant exists.
    found = set()
    for script in sorted((root / "scripts").glob("check-*.py")):
        for name in registries(script):
            found.add((name, script.name))
            if not any(n == name and script.name in cell for n, cell in reg_rows | ex_rows):
                fail(f"{script.name} defines {name} but {DOC} has neither a registry row nor a "
                     f"'{EXEMPT_HEADING}' row for it (first cell `{name}`, second cell naming {script.name}).")
    for label, rows in (("registry", reg_rows), ("exemption", ex_rows)):
        for n, cell in sorted(rows):
            if not any(n == fn and fs in cell for fn, fs in found):
                fail(f"{DOC} has a stale {label} row for {n} ({cell}): no such collection constant "
                     f"exists in the script it names.")
    for key, (first, where) in sorted(nc_rows.items()):
        name = first.strip("`")
        if first.startswith("`") and UPPER.match(name):
            paths = [_confined(root, p) for p in WHERE_PATH.findall(where)]
            if not any(p is not None and p.is_file() and re.search(rf"\b{name}\b", p.read_text()) for p in paths):
                fail(f"{DOC} has a stale non-constant registry row for {name}: none of the files "
                     f"in its Where cell ({where}) contains it.")

    doc_text = doc.read_text()
    for name, rel in sorted(backend_exempt_names(root)):
        if f"`{name}`" not in doc_text:
            fail(f"{rel} defines {name} but {DOC} does not name it: add a row under "
                 f"'{NONCONST_HEADING}', or say why it needs none under 'Backend names that need no update'.")

    # 2. Triggers <-> registries, both directions.
    reg_names = {n for n, _ in reg_rows}
    ex_names = {n for n, _ in ex_rows} - reg_names
    triggered = set()
    for you_add, items in data_rows(trig_text):
        for item in (i.strip() for i in items.split(",")):
            m = re.fullmatch(r"`(_?[A-Z][A-Z0-9_]*)`", item)
            if m and m.group(1) in reg_names:
                triggered.add(m.group(1))
            elif m and m.group(1).lower() in nc_rows:
                triggered.add(m.group(1).lower())
            elif m and m.group(1) in ex_names:
                fail(f"{DOC} Triggers row '{you_add}' names {m.group(1)}, which is in '{EXEMPT_HEADING}'.")
            elif not m and item.lower() in nc_rows:
                triggered.add(item.lower())
            else:
                fail(f"{DOC} Triggers row '{you_add}' names {item!r}, which is neither a registry-constant "
                     f"row nor the first cell of a non-constant registry row.")
    for name in sorted(reg_names - triggered):
        fail(f"{DOC} registry row {name} is named by no Triggers row, so nothing maps a change to it.")
    for key, (first, _) in sorted(nc_rows.items()):
        if key not in triggered:
            fail(f"{DOC} non-constant registry row {first} is named by no Triggers row.")
    if rc == 0:
        print(f"OK: {len(found)} collection constants covered by {DOC} ({len(reg_rows)} registry rows, "
              f"{len(ex_rows)} exemptions, {len(nc_rows)} non-constant registries, all triggered)")
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
