"""The fixtures and URLs behind the group and flow read scenarios (#3620)."""

import importlib.util
import sys
from pathlib import Path
from unittest.mock import patch

import pytest
from django.test import override_settings
from rest_framework.test import APITestCase

from boards.management.commands import _load_test_fixtures as fixtures

_SCRIPTS = Path(__file__).resolve().parents[3] / "scripts"


def _script():
    sys.path.insert(0, str(_SCRIPTS))
    try:
        spec = importlib.util.spec_from_file_location("nightly_load_test_3620", _SCRIPTS / "nightly_load_test.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
    finally:
        sys.path.remove(str(_SCRIPTS))
    return module


def _columns(board):
    from boards.management.commands.seed_demo_data import Command

    return Command()._create_columns(board)


@pytest.mark.repo_files
@override_settings(REST_FRAMEWORK_THROTTLE_ENABLED=False)
class GroupAndFlowReadFixtureTests(APITestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = fixtures.ensure_analytics_user()
        with patch.object(fixtures, "LINKED_CHILD_CARDS", 50), \
                patch.object(fixtures, "CHILDREN_VIEW_PARENTS", 4), \
                patch.object(fixtures, "CHILDREN_VIEW_CHILDREN_PER_PARENT", 2), \
                patch.object(fixtures, "MOVE_PREVIEW_CARDS_PER_BOARD", 10):
            fixtures.seed_linked_boards(cls.owner, _columns)
            _, cls.child_board, _ = fixtures.seed_children_view_boards(cls.owner, _columns)
            cls.moved, _ = fixtures.seed_move_preview_group(cls.owner, _columns)
        cls.reads_board = fixtures.seed_reads_board(cls.owner, _columns)

    def test_the_script_names_the_fixture(self):
        script = _script()
        self.assertEqual(script.READS_BOARD_NAME, fixtures.LOAD_TEST_READS_BOARD_NAME)
        self.assertEqual(script.MOVE_SOURCE_GROUP_NAME, fixtures.LOAD_TEST_MOVE_SOURCE_GROUP_NAME)
        self.assertEqual(script.CHILDREN_VIEW_CHILD_BOARD_NAME, fixtures.LOAD_TEST_CHILDREN_VIEW_CHILD_BOARD_NAME)

    def test_every_group_and_board_read_answers_with_rows(self):
        script = _script()
        urls = {
            **script._group_read_endpoints("", self.moved.pk, self.moved.parent_id),
            **script._board_read_endpoints("", self.reads_board.pk, self.child_board.pk),
        }
        self.client.force_authenticate(self.owner)
        for name, url in urls.items():
            with self.subTest(name=name):
                res = self.client.get(url)
                self.assertEqual(res.status_code, 200, res.content[:200])
                script._check_read_body(name, res.json())

    def test_forecast_and_the_board_list_answer(self):
        self.client.force_authenticate(self.owner)
        for url in ("/api/v1/boards/", f"/api/v1/boards/{self.reads_board.pk}/metrics/forecast/?cards=20"):
            with self.subTest(url=url):
                self.assertEqual(self.client.get(url).status_code, 200)
