"""#3507: a sample and its child board, served as one group export and imported linked."""

import collections
import datetime
import hashlib
import io
import json
from unittest import mock

import pytest
from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import SCOPE_READ, SCOPE_WRITE, PersonalAccessToken
from boards.management.commands import _sample_export as sample_export
from boards.models import Board, Card, CardActivity, CardParentLink
from boards.services import sample_boards
from boards.tests.history_reconciliation import board_history_problems
from boards.views.import_export import BoardImportThrottle
from groups.models import Group, GroupMembership
from groups.views import GroupBundleImportThrottle

User = get_user_model()
LIST_URL = "/api/v1/boards/samples/"

#: The five pairs (#3507, #2978): parent sample -> child sample. Two parents share a child board.
PAIRS = {
    "sales_overlay": "deal_support",
    "platform_program": "software_team",
    "product_roadmap": "software_development",
    "sales_pipeline": "deal_desk",
    "product_launch": "software_development",
}


def _url(sample_id):
    return f"{LIST_URL}{sample_id}/bundle/"


def _bundle(sample_id):
    return json.loads(sample_boards.read_bundle(sample_boards.get_entry(sample_id)))


def _time(value):
    return datetime.datetime.fromisoformat(value)


class SampleBundleEndpointTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username="gallery", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_the_list_names_each_parents_child_and_nothing_else_about_the_bundle(self):
        listed = self.client.get(LIST_URL).json()
        self.assertEqual({s["id"]: s["child_sample_id"] for s in listed if s["child_sample_id"]}, PAIRS)
        for sample in listed:
            self.assertIn("child_sample_id", sample)
            self.assertNotIn("bundle", sample)
        titles = {s["id"]: s["title"] for s in listed}
        for parent, child in PAIRS.items():
            self.assertIn(child, titles)
            self.assertEqual(_bundle(parent)["group"]["name"], f"{titles[parent]} and {titles[child]}")

    def test_the_bundle_is_the_two_samples_with_a_strong_etag(self):
        resp = self.client.get(_url("platform_program"))
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp["Content-Type"], "application/json")
        self.assertEqual(resp["Cache-Control"], "private, max-age=3600")
        self.assertEqual(resp["ETag"], f'"{hashlib.sha256(resp.content).hexdigest()}"')
        data = resp.json()
        self.assertEqual((data["bundle"], data["bundle_version"]), ("visiban-group", 1))
        self.assertEqual([b["name"] for b in data["boards"]], ["Platform Program", "Software Team"])
        self.assertEqual(data["default_child_boards"], [{"board": 0, "child_board": 1}])

    def test_if_none_match_is_a_304_that_assembles_nothing(self):
        etag = self.client.get(_url("platform_program"))["ETag"]
        with mock.patch.object(sample_boards, "read_bundle", side_effect=AssertionError("assembled")):
            for header in (etag, f"W/{etag}", f'"other", {etag}'):
                resp = self.client.get(_url("platform_program"), HTTP_IF_NONE_MATCH=header)
                self.assertEqual((resp.status_code, resp.content, resp["ETag"]), (304, b"", etag))
        self.assertEqual(self.client.get(_url("platform_program"), HTTP_IF_NONE_MATCH='"stale"').status_code, 200)

    def test_an_unknown_id_and_a_sample_without_a_child_board_get_the_same_404(self):
        for sample_id in ("nope", "manifest", "software_development", "deal_support", "deal_desk", "customer_implementation"):
            resp = self.client.get(_url(sample_id))
            self.assertEqual((resp.status_code, resp.json()), (404, {"detail": "Sample not found."}), sample_id)
        for bad in ("..%2Fmanifest", "../sales_overlay", "Sales_Overlay", "%00"):
            self.assertEqual(self.client.get(_url(bad)).status_code, 404, bad)

    def test_same_access_as_the_other_sample_endpoints(self):
        url = _url("platform_program")
        self.assertEqual(APIClient().get(url).status_code, 401)
        for method in ("post", "put", "patch", "delete"):
            self.assertEqual(getattr(self.client, method)(url).status_code, 405, method)
        for scopes, expected in (([SCOPE_READ], 200), ([SCOPE_WRITE], 403), ([], 403)):
            _, raw = PersonalAccessToken.generate(self.user, "t", scopes=scopes)
            self.assertEqual(APIClient().get(url, HTTP_AUTHORIZATION=f"Token {raw}").status_code, expected, scopes)
        for flag in ("must_change_password", "must_change_username"):
            user = User.objects.create_user(username=flag, password="pass", **{flag: True})
            client = APIClient()
            client.force_authenticate(user)
            self.assertEqual(client.get(url).status_code, 403, flag)


class SampleBundleContentTests(SimpleTestCase):
    """The committed link data, joined to the committed samples."""

    def test_the_hash_is_that_of_the_assembled_bytes(self):
        for parent, child in PAIRS.items():
            entry = sample_boards.get_entry(parent)
            self.assertEqual(entry["bundle"]["child"], child)
            self.assertEqual(
                entry["bundle"]["sha256"], hashlib.sha256(sample_boards.read_bundle(entry)).hexdigest(), parent,
            )

    def test_its_boards_are_the_samples_plus_the_link_history(self):
        for ids in PAIRS.items():
            data = _bundle(ids[0])
            for sample_id, board in zip(ids, data["boards"]):
                for card in board["cards"]:
                    times = [_time(a["created_at"]) for a in card["activities"]]
                    self.assertEqual(times, sorted(times), card["title"])
                    card["activities"] = [
                        a for a in card["activities"] if a["event_type"] not in sample_export.LINK_EVENT_TYPES
                    ]
                self.assertEqual(board, json.loads(sample_boards.get_sample(sample_id)[1]), sample_id)

    def test_a_sales_pair_holds_every_card_of_its_own_child_board_and_none_of_the_others(self):
        """#3529: each sales board has a child board of its own, and every card on it belongs to one of its deals."""
        titles = {}
        for parent_id in ("sales_overlay", "sales_pipeline"):
            bundle = sample_boards.get_entry(parent_id)["bundle"]
            cards = json.loads(sample_boards.get_sample(PAIRS[parent_id])[1])["cards"]
            children = {link["child"][1] for link in bundle["links"]}
            self.assertEqual(children, {i for i, card in enumerate(cards) if not card["archived_at"]})
            self.assertEqual({a["card"] for a in bundle["activities"] if a["board"] == 1}, children)
            titles[parent_id] = {card["title"] for card in cards}
        self.assertFalse(titles["sales_overlay"] & titles["sales_pipeline"])

    def test_the_link_history_reads_as_the_app_writes_it(self):
        anchor = sample_export.SAMPLE_DATE_ANCHOR
        for parent_id in PAIRS:
            data = _bundle(parent_id)
            boards = data["boards"]
            rows = [
                [[a for a in c["activities"] if a["event_type"] in sample_export.LINK_EVENT_TYPES] for c in b["cards"]]
                for b in boards
            ]
            explained = 0
            on_parents = collections.defaultdict(list)
            for link in data["links"]:
                self.assertEqual((link["parent"][0], link["child"][0]), (0, 1))
                parent, child = boards[0]["cards"][link["parent"][1]], boards[1]["cards"][link["child"][1]]
                history = rows[1][link["child"][1]]
                explained += len(history)
                with self.subTest(parent=parent["title"], child=child["title"]):
                    kinds = [a["event_type"] for a in history]
                    joined = kinds[:kinds.index("needed_changed")] if link["needed_at_column"] else kinds
                    # Linked last, and each step undone by the next.
                    self.assertEqual(joined, (["parent_linked", "parent_unlinked"] * 2)[:len(joined)])
                    self.assertEqual(joined[-1], "parent_linked")
                    expected = ["needed_changed"] * bool(link["needed_at_column"])
                    expected += ["planned_released"] * bool(link["planned_released_at"])
                    self.assertEqual(kinds[len(joined):], expected)
                    on_parents[link["parent"][1]] += [
                        (a["event_type"].replace("parent_", "child_"), a["created_at"], a["actor"])
                        for a in history[:len(joined)]
                    ]
                    self.assertGreaterEqual(_time(history[0]["created_at"]), _time(child["created_at"]))
                    self.assertGreaterEqual(_time(history[0]["created_at"]), _time(parent["created_at"]))
                    for row in history:
                        self.assertLessEqual(_time(row["created_at"]), anchor)
                        if row["event_type"] == "needed_changed":
                            self.assertEqual((row["from_value"], row["to_value"]), ("manual", "planned"))
                        elif row["event_type"] == "planned_released":
                            self.assertEqual(
                                (row["from_value"], row["to_value"], row["actor"], row["created_at"]),
                                ("parent_reached", child["due_date"] or "", None, link["planned_released_at"]),
                            )
                            # With the parent's own move into the column, as the service releases it.
                            arrived = [m["moved_at"] for m in parent["movements"] if m["to_column"] == link["needed_at_column"]]
                            self.assertIn(row["created_at"], arrived)
                        else:
                            self.assertIn(row["actor"], ("demo1", "demo2", "demo3"))
                            self.assertEqual((row["from_value"], row["to_value"]), ("", ""))
            # Every row on a parent is the other end of one on a child, and no row is left over.
            for i, history in enumerate(rows[0]):
                self.assertEqual(
                    sorted((a["event_type"], a["created_at"], a["actor"]) for a in history), sorted(on_parents[i]),
                    boards[0]["cards"][i]["title"],
                )
            self.assertEqual(explained, sum(len(history) for history in rows[1]))


class _ImportCase(TestCase):
    def setUp(self):
        for throttle in (BoardImportThrottle, GroupBundleImportThrottle):
            patcher = mock.patch.object(throttle, "allow_request", return_value=True)
            patcher.start()
            self.addCleanup(patcher.stop)
        # The cast shares a board with the importer, so assignees resolve as on the demo.
        self.user = User.objects.create_user(username="importer", password="pass")
        cast = Board.objects.create(name="Team", owner=self.user)
        cast.memberships.create(user=self.user, role="admin")
        for i in range(1, 4):
            cast.memberships.create(user=User.objects.create_user(username=f"demo{i}", password="pass"), role="member")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _post(self, url, body, **fields):
        file = io.BytesIO(body)
        file.name = "sample.json"
        resp = self.client.post(url, {"file": file, **fields}, format="multipart")
        self.assertEqual(resp.status_code, 201, getattr(resp, "data", None))
        return resp.json()


class SamplePairImportTests(_ImportCase):
    def _import_pair(self, parent_id):
        """Fetch the pair and import it as the dialog does; ``(file, response, [parent board, child board])``."""
        body = self.client.get(_url(parent_id)).content
        result = self._post("/api/v1/groups/import/", body)
        return json.loads(body), result, [Board.objects.get(pk=b["id"]) for b in result["boards"]]

    def _check_pair(self, parent_id):
        data, result, boards = self._import_pair(parent_id)
        summary = result["import_summary"]
        self.assertEqual((summary["links_imported"], summary["skipped"]["parent_links"]), (len(data["links"]), 0))
        # Nothing else is left out, so the dialog has nothing to report (assignees are hidden for a sample).
        self.assertEqual({k: n for k, n in summary["skipped"].items() if n and k != "assignees"}, {})
        self.assertEqual((summary["warnings"], sum(summary["files"].values())), ([], 0))
        self.assertEqual(boards[0].default_child_board_id, boards[1].pk)
        self.assertEqual({b.group_id for b in boards}, {result["group"]["id"]})
        self.assertIsNone(Group.objects.get(pk=result["group"]["id"]).parent_id)

        shift = datetime.datetime.now(datetime.timezone.utc).date() - datetime.date.fromisoformat(
            data["boards"][1]["date_anchor"]
        )
        titles = [[c["title"] for c in b["cards"]] for b in data["boards"]]
        expected = sorted(
            (
                titles[0][link["parent"][1]], titles[1][link["child"][1]], link["needed_at_column"] or "",
                str(_time(link["planned_released_at"]) + shift) if link["planned_released_at"] else "",
            )
            for link in data["links"]
        )
        links = CardParentLink.objects.filter(child__board=boards[1]).select_related("parent", "child", "needed_at_column")
        self.assertEqual(
            sorted(
                (
                    x.parent.title, x.child.title, x.needed_at_column.name if x.needed_at_column else "",
                    str(x.planned_released_at or ""),
                )
                for x in links
            ),
            expected,
        )
        # Once each: the import adds no link row of its own and loses none.
        in_file = collections.Counter(
            a["event_type"] for b in data["boards"] for c in b["cards"] for a in c["activities"]
            if a["event_type"] in sample_export.LINK_EVENT_TYPES
        )
        stored = collections.Counter(
            CardActivity.objects.filter(card__board__in=boards, event_type__in=sample_export.LINK_EVENT_TYPES)
            .values_list("event_type", flat=True)
        )
        self.assertEqual(stored, in_file)
        # A release and its history entry are one moment, on the day the import dates it.
        for link in links.exclude(planned_released_at=None):
            entry = link.child.activities.get(event_type="planned_released")
            self.assertEqual(entry.created_at, link.planned_released_at)
            self.assertLessEqual(link.planned_released_at, timezone.now())
        for board in boards:
            self.assertEqual(board_history_problems(board, imported=True), {}, board.name)

    @pytest.mark.slow
    def test_every_pair_imports_linked_with_its_history(self):
        for parent_id in PAIRS:
            with self.subTest(parent_id):
                self._check_pair(parent_id)

    def test_a_pair_imports_linked_with_its_history(self):
        # The smallest pair, so the fast suite covers the path; the slow test has them all.
        self._check_pair("platform_program")


class SampleAloneImportTests(_ImportCase):
    """Either board of a pair still imports on its own (AC 13)."""

    def test_a_parent_into_an_existing_group_and_a_child_on_its_own(self):
        group = Group.objects.create(name="Ours", owner=self.user)
        GroupMembership.objects.create(group=group, user=self.user, role=GroupMembership.Role.ADMIN)
        parent = self._post(
            "/api/v1/boards/import/", self.client.get(f"{LIST_URL}platform_program/").content, group_id=str(group.pk),
        )
        board = Board.objects.get(pk=parent["id"])
        self.assertEqual((board.group_id, board.default_child_board_id), (group.pk, None))
        self.assertTrue(board.cards_can_have_children)
        child = self._post("/api/v1/boards/import/", self.client.get(f"{LIST_URL}deal_support/").content)
        self.assertIsNone(Board.objects.get(pk=child["id"]).group_id)
        self.assertFalse(CardParentLink.objects.exists())
        self.assertFalse(CardActivity.objects.filter(event_type__in=sample_export.LINK_EVENT_TYPES).exists())


class ReleaseDateShiftTests(_ImportCase):
    """AC 15, through the endpoint: a released planned child on a dated and an undated file."""

    RELEASED = "2026-03-13T08:00:00+00:00"

    def _file(self, *anchors):
        def board(name, anchor, **extra):
            return {
                "schema_version": 2, "name": name, "columns": [{"name": "To do", "position": 0}, {"name": "Build", "position": 1}],
                "swimlanes": [{"name": "L"}], "cards": [{"title": f"{name} card", "column": "To do", "swimlane": "L"}],
                **({"date_anchor": anchor} if anchor else {}), **extra,
            }

        return json.dumps({
            "bundle": "visiban-group", "bundle_version": 1, "group": {"name": "G", "description": ""},
            "boards": [board("Parent", anchors[0], cards_can_have_children=True), board("Child", anchors[1])],
            "default_child_boards": [],
            "links": [{"parent": [0, 0], "child": [1, 0], "needed_at_column": "Build", "planned_released_at": self.RELEASED}],
        }).encode()

    def _released(self, *anchors):
        result = self._post("/api/v1/groups/import/", self._file(*anchors))
        self.assertEqual(result["import_summary"]["links_imported"], 1)
        child = Card.objects.get(board_id=result["boards"][1]["id"])
        return child.parent_link.planned_released_at

    def test_it_moves_with_the_childs_board_and_only_with_an_anchor(self):
        written = _time(self.RELEASED)
        today = datetime.datetime.now(datetime.timezone.utc).date()
        self.assertEqual(self._released(None, None), written)
        self.assertEqual(self._released("2026-03-15", None), written)
        self.assertEqual(self._released(None, "2026-03-15"), written + (today - datetime.date(2026, 3, 15)))
