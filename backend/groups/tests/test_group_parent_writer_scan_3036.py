"""One writer of ``Group.parent`` and one writer of a membership's role (#3036).

A static AST scan of ``backend/`` outside tests and migrations. A path that
writes ``parent`` without ``groups.moves.reparent_group`` would skip the move
rules re-checked under the lock, the extension guards and ``group_moved``; a
role writer other than ``groups.services.set_member_role`` would skip
``group_member_role_changed``.

Limits: it sees writes spelled with the attribute or keyword name (``x.parent =``,
``x.parent_id =``, ``setattr(x, "parent", ...)``, ``.update(parent=...)``,
``save(update_fields=[..."parent"...])``, ``bulk_update(..., ["parent"])``), not raw
SQL or a name built at runtime. Creating a group with a parent is not a move
and is not flagged.
"""

import ast
from pathlib import Path

from django.test import SimpleTestCase

BACKEND = Path(__file__).resolve().parents[2]

PARENT_NAMES = {"parent", "parent_id"}
PARENT_WRITERS = {"groups/moves.py:reparent_group"}
# In-memory assignments, never saved: each re-attaches the chain-loaded parent
# after the write so the response walks loaded rows (#1692).
PARENT_ALLOWLIST = {
    "groups/views.py:perform_create": "re-attaches the loaded parent after create",
    "groups/views.py:perform_update": "re-attaches the loaded parent after the move",
}
ROLE_WRITERS = {"groups/services.py:set_member_role"}
# ``update_or_create(defaults={"role": ...})`` is a role write; ``get_or_create`` is
# add-only (it never changes an existing row) and is not flagged.
ROLE_ALLOWLIST = {
    # The owner always holds the admin role (#2114), so for an existing row this
    # rewrites admin to admin; it only creates a missing row. The real role change
    # in an ownership transfer goes through ``set_member_role`` just above it.
    "groups/services.py:transfer_group_ownership": "no-op admin write for the previous owner's row",
}


def _str_constants(node):
    return {n.value for n in ast.walk(node) if isinstance(n, ast.Constant) and isinstance(n.value, str)}


def _writes(tree, names):
    """Yield ``(function name, line)`` for each write of an attribute in ``names``."""
    for fn in ast.walk(tree):
        if not isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        for n in ast.walk(fn):
            hit = False
            if isinstance(n, (ast.Assign, ast.AugAssign, ast.AnnAssign)):
                targets = n.targets if isinstance(n, ast.Assign) else [n.target]
                hit = any(isinstance(t, ast.Attribute) and t.attr in names for t in targets)
            elif isinstance(n, ast.Call):
                func = n.func
                attr = getattr(func, "attr", getattr(func, "id", None))
                if attr == "setattr" and len(n.args) >= 2:
                    hit = isinstance(n.args[1], ast.Constant) and n.args[1].value in names
                elif attr == "update":
                    hit = any(k.arg in names for k in n.keywords)
                elif attr == "update_or_create":
                    hit = any(
                        k.arg == "defaults"
                        and isinstance(k.value, ast.Dict)
                        and any(isinstance(key, ast.Constant) and key.value in names for key in k.value.keys)
                        for k in n.keywords
                    )
                elif attr == "save":
                    hit = any(k.arg == "update_fields" and _str_constants(k.value) & names for k in n.keywords)
                elif attr == "bulk_update":
                    hit = any(_str_constants(a) & names for a in n.args[1:]) or any(
                        k.arg == "fields" and _str_constants(k.value) & names for k in n.keywords
                    )
            if hit:
                yield fn.name, n.lineno


def _innermost_writes(tree, names):
    """Like ``_writes`` but attribute each write to its innermost function only."""
    seen = {}
    for name, line in _writes(tree, names):
        seen[line] = name  # ast.walk visits outer functions first; inner ones overwrite
    return sorted((name, line) for line, name in seen.items())


def _scan(names, *, membership_only=False):
    """Scan backend/. ``membership_only``: outside ``groups/`` flag only modules
    that mention ``GroupMembership`` (board memberships have a ``role`` too)."""
    found = {}
    for path in BACKEND.rglob("*.py"):
        rel = path.relative_to(BACKEND).as_posix()
        if "/tests/" in f"/{rel}" or "/migrations/" in rel or rel.startswith(("venv", ".venv")):
            continue
        text = path.read_text(encoding="utf-8")
        if membership_only and not rel.startswith("groups/") and "GroupMembership" not in text:
            continue
        tree = ast.parse(text)
        for fn_name, line in _innermost_writes(tree, names):
            found.setdefault(f"{rel}:{fn_name}", []).append(line)
    return found


class GroupParentWriterScanTests(SimpleTestCase):
    def test_only_reparent_group_writes_parent(self):
        found = _scan(PARENT_NAMES)
        stray = {k: v for k, v in found.items() if k not in PARENT_WRITERS and k not in PARENT_ALLOWLIST}
        self.assertEqual(stray, {}, "write Group.parent through groups.moves.reparent_group")
        self.assertIn("groups/moves.py:reparent_group", found)

    def test_allowlist_has_no_stale_entries(self):
        found = _scan(PARENT_NAMES)
        self.assertEqual(sorted(set(PARENT_ALLOWLIST) - set(found)), [])

    def test_only_set_member_role_writes_a_group_role(self):
        # Whole backend, but outside groups/ only modules naming GroupMembership.
        found = _scan({"role"}, membership_only=True)
        stray = {k: v for k, v in found.items() if k not in ROLE_WRITERS and k not in ROLE_ALLOWLIST}
        self.assertEqual(stray, {}, "write GroupMembership.role through groups.services.set_member_role")
        self.assertIn("groups/services.py:set_member_role", found)

    def test_scanner_catches_each_spelling(self):
        for source in (
            "def f(g, p):\n    g.parent = p\n",
            "def f(g, p):\n    g.parent_id = p\n",
            "def f(g, p):\n    setattr(g, 'parent', p)\n",
            "def f(p):\n    Group.objects.filter(pk=1).update(parent_id=p)\n",
            "def f(g):\n    g.save(update_fields=['name', 'parent'])\n",
            "def f(gs):\n    Group.objects.bulk_update(gs, ['parent'])\n",
        ):
            with self.subTest(source=source):
                self.assertEqual([n for n, _ in _innermost_writes(ast.parse(source), PARENT_NAMES)], ["f"])
        role_src = "def f(g):\n    GroupMembership.objects.update_or_create(group=g, defaults={'role': 'admin'})\n"
        self.assertEqual([n for n, _ in _innermost_writes(ast.parse(role_src), {"role"})], ["f"])
        get_src = "def f(g):\n    GroupMembership.objects.get_or_create(group=g, defaults={'role': 'admin'})\n"
        self.assertEqual(list(_innermost_writes(ast.parse(get_src), {"role"})), [])
        self.assertEqual(list(_innermost_writes(ast.parse("def f():\n    Group.objects.create(parent=None)\n"), PARENT_NAMES)), [])

    def test_role_scan_catches_group_membership_writes_outside_groups(self):
        import tempfile

        global BACKEND
        gm = "def f(m):\n    GroupMembership.objects.filter(pk=1).update(role='admin')\n"
        bm = "def f(m):\n    BoardMembership.objects.filter(pk=1).update(role='admin')\n"
        original = BACKEND
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                (root / "accounts").mkdir()
                (root / "accounts" / "gm_writer.py").write_text(gm)
                (root / "accounts" / "bm_writer.py").write_text(bm)
                BACKEND = root
                found = _scan({"role"}, membership_only=True)
        finally:
            BACKEND = original
        self.assertEqual(list(found), ["accounts/gm_writer.py:f"])
