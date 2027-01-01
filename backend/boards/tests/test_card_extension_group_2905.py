"""Card-detail extension ``group`` (#2905, spec #2893): accept, emit, default, refuse.

An extension may declare ``group`` (``about``, ``progress`` or ``connected``)
to choose which Card-tab section its record renders in. Missing or ``None``
means ``about``, the pre-#2905 placement. Any other value drops the section
whole and the extension is never called: a typo must not silently move a
section, and the browser drops the same value.

``SectionGroupPinnedTests`` is the boundary pin named in
``docs/architecture/open-core-boundary-extension-points.md``: the set is an enterprise-facing
contract, so changing it fails here until the server, the browser parser and
the docs agree.
"""

import logging
import pathlib
import re

from boards.models import BoardMembership
from boards.services import card_extensions
from boards.services.card_extensions import DEFAULT_GROUP, SECTION_GROUPS, sections_for_card
from boards.tests.test_card_detail_extensions_2212 import _Base, _Ext

import pytest

Role = BoardMembership.Role
REPO = pathlib.Path(__file__).resolve().parents[3]


class _GroupExt(_Ext):
    _MISSING = object()

    def __init__(self, ext_id="deal", group=_MISSING, **kw):
        super().__init__(ext_id=ext_id, **kw)
        if group is not self._MISSING:
            self.group = group


class GroupEmitTests(_Base):
    def _sections(self, *exts):
        with self._patch(*exts):
            return sections_for_card(self.card, self.owner, Role.ADMIN)

    def test_missing_group_defaults_to_about(self):
        [section] = self._sections(_GroupExt())
        self.assertEqual(section["group"], "about")

    def test_none_group_defaults_to_about(self):
        [section] = self._sections(_GroupExt(group=None))
        self.assertEqual(section["group"], "about")

    def test_each_valid_group_is_emitted_over_the_endpoint(self):
        exts = [_GroupExt(ext_id=f"ext-{g}", group=g) for g in SECTION_GROUPS]
        with self._patch(*exts):
            res = self._get(self.users[Role.VIEWER])
        self.assertEqual(res.status_code, 200)
        self.assertEqual([(s["id"], s["group"]) for s in res.json()["sections"]], [(f"ext-{g}", g) for g in SECTION_GROUPS])

    def test_section_dict_group_is_ignored_the_attribute_decides(self):
        ext = _GroupExt(group="progress", section={"title": "Deal", "group": "connected", "fields": [
            {"key": "amount", "label": "Amount", "type": "number", "value": 1},
        ]})
        [section] = self._sections(ext)
        self.assertEqual(section["group"], "progress")

    def test_invalid_group_drops_the_section_whole_and_is_never_called(self):
        good = _GroupExt(ext_id="good", group="connected")
        for bad_value in ("sidebar", "About", " about", "", 1, ["about"], True):
            bad = _GroupExt(ext_id="bad", group=bad_value)
            sections = self._sections(bad, good)
            self.assertEqual([s["id"] for s in sections], ["good"], bad_value)
            self.assertEqual(bad.calls, 0, bad_value)

    def test_invalid_group_log_names_the_reason_not_the_value(self):
        with self.assertLogs(card_extensions.logger, level=logging.WARNING) as logs:
            self._sections(_GroupExt(group="secret-group-7319x"))
        self.assertEqual(len(logs.output), 1)
        self.assertIn("(group)", logs.output[0])
        self.assertNotIn("secret-group-7319x", logs.output[0])

    def test_section_shape_keys(self):
        [section] = self._sections(_GroupExt(group="progress"))
        self.assertEqual(set(section), {"id", "title", "group", "fields"})


class SectionGroupPinnedTests(_Base):
    """Pinned extension contract (#2905): the group set, its default, and every copy of it."""

    def test_group_set_and_default_are_pinned(self):
        self.assertEqual(SECTION_GROUPS, ("about", "progress", "connected"))
        self.assertEqual(DEFAULT_GROUP, "about")

    @pytest.mark.repo_files
    def test_browser_parser_holds_the_same_set(self):
        src = (REPO / "frontend/src/components/Card/parseCardExtensionSections.ts").read_text()
        match = re.search(r"CARD_EXTENSION_GROUPS[^=]*=\s*\[([^\]]*)\]", src)
        self.assertIsNotNone(match, "CARD_EXTENSION_GROUPS not found in the browser parser")
        self.assertEqual(tuple(re.findall(r'"([a-z]+)"', match.group(1))), SECTION_GROUPS)

    @pytest.mark.repo_files
    def test_docs_name_every_group(self):
        for doc in ("docs/architecture/open-core-boundary-extension-points.md", "docs/development/card-detail-extensions.md", "docs/api/card-relations.md"):
            text = (REPO / doc).read_text()
            for group in SECTION_GROUPS:
                self.assertIn(f"`{group}`", text, f"{doc} does not name group `{group}`")
        self.assertIn("test_card_extension_group_2905.py", (REPO / "docs/architecture/open-core-boundary-extension-points.md").read_text())
