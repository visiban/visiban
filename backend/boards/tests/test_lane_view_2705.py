"""My view: a user's own swimlane order per board (#2705, ADR 0040)."""

import threading
from unittest import skipUnless
from unittest.mock import patch

from django.db import IntegrityError, connection, connections, transaction
from django.test import TestCase, TransactionTestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APIClient

from accounts.models import User
from boards.models import (
    Board, BoardEvent, BoardLaneView, BoardMembership, CustomFieldDefinition, Swimlane,
    SwimlaneCustomFieldDefinition,
)
from boards.services import lane_view
from groups.models import Group, GroupMembership

ROLES = ("admin", "member", "collaborator", "viewer")
#: A field name no other fixture uses, for the assertions that it never leaks.
SECRET = "Margin tier zq"


def _client(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


class _Base(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="owner", password="x", display_name="Olga Owner")
        self.board = Board.objects.create(name="B", owner=self.owner)
        self.users = {"owner": self.owner}
        for role in ROLES:
            user = User.objects.create_user(username=role, password="x", display_name=f"{role.title()} Person")
            BoardMembership.objects.create(board=self.board, user=user, role=role)
            self.users[role] = user
        self.member = self.users["member"]
        self.lanes = [
            Swimlane.objects.create(board=self.board, name=f"L{i}", position=i) for i in range(4)
        ]
        self.ids = [lane.pk for lane in self.lanes]
        self.region = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Region", field_type="text", is_admin_only=False, position=0,
        )
        self.secret = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name=SECRET, field_type="text", is_admin_only=True, position=1,
        )
        self.value = CustomFieldDefinition.objects.create(
            board=self.board, name="Deal value", field_type="number", position=0,
        )
        self.url = f"/api/v1/boards/{self.board.pk}/lane-view/"
        self.seen_url = f"{self.url}seen/"
        self.summary_url = f"/api/v1/boards/{self.board.pk}/lane-order-summary/"

    def get(self, user=None):
        response = _client(user or self.member).get(self.url)
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def put(self, body, user=None, expect=200):
        response = _client(user or self.member).put(self.url, body, format="json")
        self.assertEqual(response.status_code, expect, response.content)
        return response.json()

    def seen(self, body, user=None, expect=204):
        response = _client(user or self.member).post(self.seen_url, body, format="json")
        self.assertEqual(response.status_code, expect, response.content)

    def manual(self, lane_ids=None, **extra):
        return {
            "is_active": True, "kind": "manual",
            "lane_ids": self.ids[::-1] if lane_ids is None else lane_ids, **extra,
        }

    def sorted_by(self, key, **sort):
        return {"is_active": True, "kind": "sort", "sort": {"key": key, **sort}}

    def reorder(self, order, user=None, reason="manual"):
        """As the web app sends a lane moved by hand; ``reason=None`` is a plain API reorder."""
        body = {"order": order, **({"board_order": {"reason": reason}} if reason else {})}
        response = _client(user or self.owner).post(
            f"/api/v1/boards/{self.board.pk}/swimlanes/reorder/", body, format="json",
        )
        self.assertEqual(response.status_code, 200, response.content)

    def order(self):
        return list(self.board.swimlanes.order_by("position", "id").values_list("id", flat=True))

    def add_lane(self, user=None):
        response = _client(user or self.owner).post(
            f"/api/v1/boards/{self.board.pk}/swimlanes/", {"name": f"New {len(self.order())}"}, format="json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        return response.json()["id"]

    def place(self, lane_id, at, user=None):
        """The second request of the web app's "insert a lane here"."""
        order = [i for i in self.order() if i != lane_id]
        self.reorder([*order[:at], lane_id, *order[at:]], user, reason=None)


class AccessTests(_Base):
    def test_every_role_can_save_read_mark_seen_and_delete_their_own_view(self):
        for name, user in self.users.items():
            with self.subTest(role=name):
                self.assertEqual(self.get(user), {"view": None, "board_order_change": None})
                saved = self.put(self.manual(), user)
                self.assertEqual(saved["view"], {
                    "is_active": True, "kind": "manual", "sort": None, "lane_ids": self.ids[::-1],
                })
                self.assertEqual(self.get(user), saved)
                self.seen({"board_order": True}, user)
                self.assertEqual(_client(user).delete(self.url).status_code, 204)
                self.assertIsNone(self.get(user)["view"])

    def test_no_board_access_is_404_and_writes_nothing(self):
        stranger = User.objects.create_user(username="stranger", password="x")
        client = _client(stranger)
        for method, url in (
            ("get", self.url), ("put", self.url), ("delete", self.url), ("post", self.seen_url),
            ("get", self.summary_url),
        ):
            with self.subTest(method=method, url=url):
                body = self.manual() if method == "put" else {"board_order": True}
                self.assertEqual(getattr(client, method)(url, body, format="json").status_code, 404)
        self.assertFalse(BoardLaneView.objects.exists())

    def test_a_removed_member_loses_access_to_their_view(self):
        self.put(self.manual())
        BoardMembership.objects.filter(board=self.board, user=self.member).delete()
        self.assertEqual(_client(self.member).get(self.url).status_code, 404)
        self.assertEqual(_client(self.member).put(self.url, self.manual(), format="json").status_code, 404)

    def test_anonymous_is_refused(self):
        client = APIClient()
        self.assertIn(client.get(self.url).status_code, (401, 403))
        self.assertIn(client.put(self.url, self.manual(), format="json").status_code, (401, 403))
        self.assertIn(client.delete(self.url).status_code, (401, 403))
        self.assertIn(client.post(self.seen_url, {"board_order": True}, format="json").status_code, (401, 403))
        self.assertIn(client.get(self.summary_url).status_code, (401, 403))

    def test_two_users_never_touch_each_others_view(self):
        viewer = self.users["viewer"]
        self.put(self.manual([self.ids[3], self.ids[0]]))
        # A user key in the body names nobody: the row written is the caller's.
        self.put({**self.sorted_by("name"), "user": self.member.pk, "user_id": self.member.pk}, viewer)
        self.assertEqual(self.get()["view"]["lane_ids"], [self.ids[3], self.ids[0]])
        self.assertEqual(self.get(viewer)["view"]["kind"], "sort")
        self.assertEqual(_client(viewer).delete(self.url).status_code, 204)
        self.assertEqual(self.get()["view"]["kind"], "manual")

    def test_a_view_belongs_to_one_board(self):
        other = Board.objects.create(name="Other", owner=self.member)
        self.put(self.manual())
        self.assertIsNone(_client(self.member).get(f"/api/v1/boards/{other.pk}/lane-view/").json()["view"])


class HeadTests(_Base):
    def test_head_answers_like_get_and_the_view_stays_as_it_was(self):
        self.put(self.manual())
        response = _client(self.member).head(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.get()["view"]["lane_ids"], self.ids[::-1])


class PrivacyTests(_Base):
    def test_no_write_changes_the_board_order_or_records_or_sends_an_event(self):
        before = list(Swimlane.objects.order_by("pk").values_list("pk", "position"))
        with patch("boards.broadcast.broadcast_board_event") as sent, self.captureOnCommitCallbacks(execute=True):
            self.put(self.manual())
            self.put(self.sorted_by("name"))
            self.seen({"lanes": self.ids, "board_order": True})
            _client(self.member).delete(self.url)
        sent.assert_not_called()
        self.assertFalse(BoardEvent.objects.filter(board_id=self.board.pk).exists())
        self.assertEqual(list(Swimlane.objects.order_by("pk").values_list("pk", "position")), before)

    def test_deleting_the_user_or_the_board_deletes_the_view(self):
        self.put(self.manual())
        self.put(self.manual(), self.users["viewer"])
        self.member.delete()
        self.assertEqual(BoardLaneView.objects.count(), 1)
        self.board.delete()
        self.assertEqual(BoardLaneView.objects.count(), 0)


class PutValidationTests(_Base):
    def test_a_missing_part_is_a_400_that_names_it_and_keeps_the_saved_view(self):
        self.put(self.manual())
        cases = {
            "kind": {"is_active": True, "lane_ids": self.ids},
            "is_active": {"kind": "manual", "lane_ids": self.ids},
            "sort": {"is_active": True, "kind": "sort"},
            "lane_ids": {"is_active": True, "kind": "manual"},
        }
        for field, body in cases.items():
            with self.subTest(missing=field):
                self.assertIn(field, self.put(body, expect=400))
        self.assertIn("sort", self.put({"is_active": True, "kind": "sort", "sort": None}, expect=400))
        self.assertIn("kind", self.put({"is_active": True, "kind": "other", "lane_ids": []}, expect=400))
        self.assertEqual(self.get()["view"]["lane_ids"], self.ids[::-1])

    def test_a_body_that_is_not_an_object_is_a_400(self):
        for body in ([], 1, "x"):
            with self.subTest(body=body):
                self.put(body, expect=400)
                self.seen(body, expect=400)

    def test_ids_must_be_json_integers(self):
        for bad in ("1", 1.5, True, None, -1, 2**63, [1], {}):
            with self.subTest(bad=bad):
                self.put(self.manual([bad]), expect=400)
                self.put(self.sorted_by("name", pins=[bad]), expect=400)
                self.seen({"lanes": [bad]}, expect=400)

    def test_the_caps(self):
        self.put(self.manual([self.ids[0]] * 2000))
        self.put(self.manual([self.ids[0]] * 2001), expect=400)
        self.put(self.sorted_by("name", pins=[self.ids[0]] * 200))
        self.put(self.sorted_by("name", pins=[self.ids[0]] * 201), expect=400)
        self.seen({"lanes": [self.ids[0]] * 2001}, expect=400)

    def test_unknown_lanes_are_dropped_and_repeats_removed(self):
        foreign_board = Board.objects.create(name="F", owner=self.owner)
        foreign = Swimlane.objects.create(board=foreign_board, name="X", position=0)
        a, b = self.ids[:2]
        view = self.put(self.manual([b, foreign.pk, a, b, 999999999]))["view"]
        self.assertEqual(view["lane_ids"], [b, a])
        view = self.put(self.sorted_by("name", pins=[b, b, foreign.pk]))["view"]
        self.assertEqual(view["sort"]["pins"], [b])

    def test_a_sort_is_stored_with_defaults_and_server_written_labels(self):
        view = self.put(self.sorted_by(
            f"f:{self.region.pk}", then_by=f"sum:{self.value.pk}", reverse=True, label="Forged", then_by_label="Forged",
        ))["view"]
        self.assertEqual(view["sort"], {
            "key": f"f:{self.region.pk}", "reverse": True, "then_by": f"sum:{self.value.pk}",
            "empty_first": False, "pins": [], "label": "Region", "then_by_label": "Sum of Deal value",
        })
        view = self.put(self.sorted_by("health", then_by="health"))["view"]
        self.assertIsNone(view["sort"]["then_by"])
        self.assertIsNone(view["sort"]["label"])

    def test_the_key_grammar(self):
        for key in ("name", "health", "card_count", "wip"):
            with self.subTest(key=key):
                self.assertEqual(self.put(self.sorted_by(key))["view"]["sort"]["key"], key)
        for key in ("", "f:", "f:x", "f:12345678901", "x:1", "Name", "name\x00", "f:\u0661", 7, None):
            with self.subTest(key=key):
                self.put(self.sorted_by(key), expect=400)
                if key is not None:
                    self.put(self.sorted_by("name", then_by=key), expect=400)

    def test_every_unusable_field_gets_the_same_400(self):
        foreign_board = Board.objects.create(name="F", owner=self.member)
        foreign = SwimlaneCustomFieldDefinition.objects.create(
            board=foreign_board, name="Foreign", field_type="text", is_admin_only=False,
        )
        foreign_sum = CustomFieldDefinition.objects.create(board=foreign_board, name="FS", field_type="number")
        text = CustomFieldDefinition.objects.create(board=self.board, name="Txt", field_type="text", position=1)
        answers = set()
        for key in (
            f"f:{self.secret.pk}", f"f:{foreign.pk}", "f:999999999",
            f"sum:{foreign_sum.pk}", f"sum:{text.pk}", "sum:999999999",
        ):
            for body in (self.sorted_by(key), self.sorted_by("name", then_by=key)):
                with self.subTest(body=body):
                    answers.add(str(self.put(body, expect=400)))
        self.assertEqual(len(answers), 1, answers)
        self.assertNotIn(SECRET, answers.pop())
        self.assertFalse(BoardLaneView.objects.exists())

    def test_put_replaces_and_both_halves_are_kept_when_both_are_sent(self):
        both = {**self.sorted_by("name"), "lane_ids": self.ids[::-1]}
        view = self.put(both)["view"]
        self.assertEqual((view["kind"], view["sort"]["key"], view["lane_ids"]), ("sort", "name", self.ids[::-1]))
        view = self.put({**both, "kind": "manual"})["view"]
        self.assertEqual((view["kind"], view["sort"]["key"], view["lane_ids"]), ("manual", "name", self.ids[::-1]))
        self.assertIsNone(self.put(self.manual())["view"]["sort"])
        self.assertEqual(BoardLaneView.objects.count(), 1)

    def test_board_order_keeps_the_view_and_an_empty_inactive_one_is_deleted(self):
        self.put(self.manual())
        view = self.put({**self.manual(), "is_active": False})["view"]
        self.assertEqual((view["is_active"], view["lane_ids"]), (False, self.ids[::-1]))
        empty = {"is_active": False, "kind": "manual", "sort": None, "lane_ids": []}
        self.assertIsNone(self.put(empty)["view"])
        self.assertFalse(BoardLaneView.objects.exists())
        self.assertIsNone(self.put(empty)["view"])

    def test_delete_is_idempotent(self):
        self.put(self.manual())
        for _ in range(2):
            self.assertEqual(_client(self.member).delete(self.url).status_code, 204)


class FieldLabelTests(_Base):
    def _label(self, user=None):
        return self.get(user)["view"]["sort"]["label"]

    def test_a_renamed_field_has_its_current_name_and_a_deleted_one_its_last_saved_name(self):
        self.put(self.sorted_by(f"f:{self.region.pk}", then_by=f"sum:{self.value.pk}"))
        SwimlaneCustomFieldDefinition.objects.filter(pk=self.region.pk).update(name="Territory")
        self.assertEqual(self._label(), "Territory")
        self.region.delete()
        self.value.delete()
        sort = self.get()["view"]["sort"]
        self.assertEqual((sort["label"], sort["then_by_label"]), ("Region", "Sum of Deal value"))

    def test_an_admin_only_name_is_never_stored_and_is_gone_after_a_demotion(self):
        admin = self.users["admin"]
        self.put(self.sorted_by(f"f:{self.secret.pk}"), admin)
        self.assertEqual(self._label(admin), SECRET)
        self.assertNotIn(SECRET, str(BoardLaneView.objects.values_list("sort", flat=True).get()))
        BoardMembership.objects.filter(board=self.board, user=admin).update(role="member")
        self.assertNotIn(SECRET, str(self.get(admin)))
        self.assertIsNone(self._label(admin))
        self.secret.delete()
        self.assertIsNone(self._label(admin))

    def test_a_field_that_turned_admin_only_has_no_label_for_a_member(self):
        self.put(self.sorted_by(f"f:{self.region.pk}"))
        SwimlaneCustomFieldDefinition.objects.filter(pk=self.region.pk).update(is_admin_only=True)
        self.assertIsNone(self._label())

    def test_an_unknown_role_reads_an_admin_only_field_as_hidden(self):
        key = f"f:{self.secret.pk}"
        for role in (None, "", "bogus"):
            with self.subTest(role=role):
                field = lane_view._fields(self.board, role, [key])[key]
                self.assertEqual((field.readable, field.label), (False, None))


class SeenTests(_Base):
    def test_neither_key_is_a_400(self):
        self.put(self.manual())
        self.seen({}, expect=400)
        self.seen({"other": True}, expect=400)

    def test_without_a_view_it_is_204_and_creates_none(self):
        self.seen({"lanes": self.ids, "board_order": True})
        self.assertFalse(BoardLaneView.objects.exists())

    def test_a_new_lane_is_unlisted_until_it_is_seen_then_joins_the_end(self):
        self.put(self.manual())
        new = Swimlane.objects.create(board=self.board, name="New", position=1)
        self.assertNotIn(new.pk, self.get()["view"]["lane_ids"])
        self.seen({"lanes": [new.pk, self.ids[0], 999999999]})
        self.assertEqual(self.get()["view"]["lane_ids"], [*self.ids[::-1], new.pk])
        self.assertNotIn(999999999, BoardLaneView.objects.get().lane_ids)

    def test_a_view_that_was_only_ever_a_sort_gains_no_manual_order(self):
        self.put(self.sorted_by("name"))
        self.seen({"lanes": self.ids})
        self.assertEqual(self.get()["view"]["lane_ids"], [])

    def test_a_deleted_lane_drops_out(self):
        self.put(self.manual())
        self.lanes[2].delete()
        self.assertEqual(self.get()["view"]["lane_ids"], [self.ids[3], self.ids[1], self.ids[0]])


class BoardOrderChangeTests(_Base):
    def change(self, user=None):
        return self.get(user)["board_order_change"]

    def test_someone_elses_reorder_is_named_and_moves_nothing_until_it_is_seen(self):
        self.put(self.manual([self.ids[1], self.ids[0]]))
        self.assertIsNone(self.change())
        self.reorder(self.ids[::-1])
        self.assertEqual(self.change(), {"changed_by": "Olga Owner"})
        self.assertEqual(self.get()["view"]["lane_ids"], [self.ids[1], self.ids[0]])
        # Saving again is not looking at the board order.
        self.assertEqual(self.put(self.manual())["board_order_change"], {"changed_by": "Olga Owner"})
        self.seen({"lanes": self.ids})
        self.seen({"board_order": False})
        self.assertIsNotNone(self.change())
        self.seen({"board_order": True})
        self.assertIsNone(self.change())

    def test_your_own_reorder_is_not_news(self):
        admin = self.users["admin"]
        self.put(self.manual(), admin)
        self.reorder(self.ids[::-1], admin)
        self.assertIsNone(self.change(admin))

    def test_your_own_reorder_stays_yours_when_someone_adds_a_lane_or_its_event_is_pruned(self):
        admin = self.users["admin"]
        self.put(self.manual(), admin)
        self.reorder(self.ids[::-1], admin)
        self.place(self.add_lane(), 1)
        self.assertIsNone(self.change(admin))
        BoardEvent.objects.all().delete()
        self.assertIsNone(self.change(admin))

    def test_your_own_reorder_does_not_hide_a_change_you_have_not_seen(self):
        admin = self.users["admin"]
        a, b, c, d = self.ids
        self.put(self.manual(), admin)
        self.reorder([b, a, c, d])
        self.reorder([b, a, d, c], admin)
        self.assertEqual(self.change(admin), {"changed_by": "Olga Owner"})
        self.seen({"board_order": True}, admin)
        self.reorder([a, b, c, d], admin)
        self.assertIsNone(self.change(admin))

    def test_someone_elses_reorder_leaves_your_seen_order_alone_and_an_inactive_view_too(self):
        self.put(self.manual())
        viewer = self.users["viewer"]
        self.put({**self.manual(), "is_active": False}, self.owner)
        self.put(self.manual(), viewer)
        self.reorder(self.ids[::-1])
        self.assertEqual(
            set(map(tuple, BoardLaneView.objects.values_list("seen_board_order", flat=True))), {tuple(self.ids)},
        )

    def test_whoever_only_adds_a_lane_is_not_named(self):
        admin = self.users["admin"]
        self.put(self.manual())
        self.reorder(self.ids[::-1])
        self.assertEqual(self.change(), {"changed_by": "Olga Owner"})
        self.place(self.add_lane(admin), 1, admin)
        self.assertEqual(self.change(), {"changed_by": None})
        self.reorder(self.ids + [i for i in self.order() if i not in self.ids], admin)
        self.assertIsNone(self.change())

    def test_a_plain_api_reorder_is_reported_without_a_name(self):
        self.put(self.manual())
        self.reorder(self.ids[::-1], reason=None)
        self.assertEqual(self.change(), {"changed_by": None})

    def test_a_lane_added_since_then_moved_is_a_change_once_it_was_seen(self):
        see = {
            "seen lanes": lambda new: self.seen({"lanes": [new]}),
            "a save": lambda new: self.put(self.sorted_by("name")),
        }
        for name, look in see.items():
            for reason in ("manual", None):
                with self.subTest(look=name, reason=reason):
                    self.put({**self.manual(), "is_active": False})
                    self.put(self.sorted_by("name") if name == "a save" else self.manual())
                    new = self.add_lane()
                    self.place(new, len(self.order()) - 1)
                    look(new)
                    self.assertIsNone(self.change())
                    self.reorder([new, *[i for i in self.order() if i != new]], reason=reason)
                    self.assertIsNotNone(self.change())

    def test_a_new_lane_moved_by_hand_is_a_change_even_before_any_other_reorder(self):
        self.put(self.manual())
        new = self.add_lane()
        self.seen({"lanes": [new]})
        self.reorder([new, *self.ids])
        self.assertEqual(self.change(), {"changed_by": "Olga Owner"})

    def test_looking_at_a_new_lane_does_not_mark_an_unseen_change_as_seen(self):
        self.put(self.manual())
        self.reorder(self.ids[::-1])
        new = self.add_lane()
        self.seen({"lanes": [new]})
        self.assertIsNotNone(self.change())
        self.assertIsNotNone(self.put(self.manual())["board_order_change"])

    def test_adding_a_lane_at_a_place_is_never_a_change_whenever_it_is_seen(self):
        # The lane is created at the end and placed by a second request; the client can look in between.
        looks = {
            "between, seen": (lambda new: self.seen({"lanes": [new]}), None),
            "between, saved": (lambda new: self.put(self.manual()), None),
            "after": (None, lambda new: self.seen({"lanes": [new]})),
            "never": (None, None),
        }
        for by in (self.owner, self.users["admin"]):
            for name, (between, after) in looks.items():
                with self.subTest(by=by.username, look=name):
                    for user in (self.member, self.users["admin"]):
                        self.put({**self.manual(), "is_active": False}, user)
                        self.put(self.manual(), user)
                    new = self.add_lane(by)
                    if between:
                        between(new)
                    self.place(new, 1, by)
                    if after:
                        after(new)
                    self.assertIsNone(self.change())
                    self.assertIsNone(self.change(self.users["admin"]))

    def test_the_whole_sequence(self):
        admin = self.users["admin"]
        a, b, c, d = self.ids
        self.put(self.manual(), admin)
        self.reorder([b, a, c, d])
        self.assertEqual(self.change(admin), {"changed_by": "Olga Owner"})
        self.seen({"board_order": True}, admin)
        self.assertIsNone(self.change(admin))
        new = self.add_lane()
        self.seen({"lanes": [new]}, admin)
        self.place(new, 2)
        self.assertEqual(self.order(), [b, a, new, c, d])
        self.assertIsNone(self.change(admin))
        self.reorder([new, b, a, c, d])
        self.assertEqual(self.change(admin), {"changed_by": "Olga Owner"})
        # Their own reorder does not count as looking at it; after a look, their next one is not news.
        self.reorder([new, b, a, d, c], admin)
        self.assertEqual(self.change(admin), {"changed_by": "Olga Owner"})
        self.seen({"board_order": True}, admin)
        self.reorder([d, c, b, a, new], admin)
        self.assertIsNone(self.change(admin))
        self.reorder([a, b, c, d, new])
        self.assertEqual(self.change(admin), {"changed_by": "Olga Owner"})

    def test_a_reorder_that_was_put_back_and_added_or_deleted_lanes_are_not_a_change(self):
        self.put(self.manual())
        self.reorder(self.ids[::-1])
        self.reorder(self.ids)
        self.assertIsNone(self.change())
        Swimlane.objects.create(board=self.board, name="New", position=0)
        self.lanes[1].delete()
        self.assertIsNone(self.change())

    def test_it_still_reports_after_the_event_was_pruned(self):
        self.put(self.manual())
        self.reorder(self.ids[::-1])
        BoardEvent.objects.all().delete()
        self.assertEqual(self.change(), {"changed_by": None})

    def test_someone_who_left_the_board_is_not_named(self):
        self.put(self.manual())
        self.reorder(self.ids[::-1], self.users["admin"])
        self.assertEqual(self.change(), {"changed_by": "Admin Person"})
        BoardMembership.objects.filter(user=self.users["admin"]).delete()
        self.assertEqual(self.change(), {"changed_by": None})
        self.users["admin"].delete()
        self.assertEqual(self.change(), {"changed_by": None})

    def test_a_site_admin_without_a_role_here_is_named_to_site_admins_only(self):
        hidden = User.objects.create_user(username="hidden", password="x", display_name="Hidden Root")
        other = User.objects.create_user(username="other", password="x")
        User.objects.filter(pk__in=[hidden.pk, other.pk]).update(can_access_all_content=True)
        hidden.refresh_from_db()
        other.refresh_from_db()
        self.put(self.manual())
        self.put(self.manual(), other)
        self.reorder(self.ids[::-1], hidden)
        self.assertEqual(self.change(), {"changed_by": None})
        self.assertEqual(self.change(other), {"changed_by": "Hidden Root"})

    def test_nothing_is_reported_while_the_view_is_off_and_turning_it_on_starts_fresh(self):
        self.put({**self.manual(), "is_active": False})
        self.reorder(self.ids[::-1])
        self.assertIsNone(self.change())
        self.assertIsNone(self.put(self.manual())["board_order_change"])


class SummaryTests(_Base):
    def summary(self, user=None):
        response = _client(user or self.owner).get(self.summary_url)
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()

    def test_admins_only(self):
        for role in ("member", "collaborator", "viewer"):
            with self.subTest(role=role):
                self.assertEqual(_client(self.users[role]).get(self.summary_url).status_code, 403)
        site_admin = User.objects.create_user(username="root", password="x")
        User.objects.filter(pk=site_admin.pk).update(can_access_all_content=True)
        site_admin.refresh_from_db()
        for user in (self.owner, self.users["admin"], site_admin):
            with self.subTest(user=user.username):
                self.summary(user)

    def test_it_holds_counts_and_the_last_reorder_and_no_member_data(self):
        self.assertEqual(self.summary(), {
            "last_changed_by": None, "last_changed_at": None, "member_count": 5, "own_order_count": 0,
        })
        self.put(self.manual())
        self.put(self.sorted_by("name"), self.users["viewer"])
        self.put({**self.manual(), "is_active": False}, self.users["collaborator"])
        self.reorder(self.ids[::-1], self.users["admin"])
        body = self.summary()
        self.assertEqual(set(body), {"last_changed_by", "last_changed_at", "member_count", "own_order_count"})
        self.assertEqual((body["last_changed_by"], body["member_count"], body["own_order_count"]), ("Admin Person", 5, 2))
        self.assertIsNotNone(body["last_changed_at"])

    def test_it_does_not_name_whoever_only_added_a_lane(self):
        self.reorder(self.ids[::-1])
        self.assertEqual(self.summary()["last_changed_by"], "Olga Owner")
        self.place(self.add_lane(self.users["admin"]), 1, self.users["admin"])
        body = self.summary()
        self.assertIsNone(body["last_changed_by"])
        self.assertIsNotNone(body["last_changed_at"])

    def test_a_removed_member_and_a_hidden_site_admin_are_not_counted(self):
        hidden = User.objects.create_user(username="hidden", password="x")
        User.objects.filter(pk=hidden.pk).update(can_access_all_content=True)
        hidden.refresh_from_db()
        self.put(self.manual(), hidden)
        self.put(self.manual())
        BoardMembership.objects.filter(user=self.member).delete()
        body = self.summary()
        self.assertEqual((body["member_count"], body["own_order_count"]), (4, 0))

    def test_a_member_through_the_group_is_counted(self):
        group = Group.objects.create(name="G", owner=self.owner)
        joined = User.objects.create_user(username="joined", password="x")
        GroupMembership.objects.create(group=group, user=joined, role="member")
        Board.objects.filter(pk=self.board.pk).update(group=group)
        self.put(self.manual(), joined)
        body = self.summary()
        self.assertEqual((body["member_count"], body["own_order_count"]), (6, 1))


class QueryCountTests(_Base):
    def _count(self):
        with CaptureQueriesContext(connection, ) as queries:
            self.get()
        return len(queries)

    def test_the_read_costs_the_same_however_many_lanes_and_members_there_are(self):
        self.put({**self.sorted_by(f"f:{self.region.pk}", then_by=f"sum:{self.value.pk}"), "lane_ids": self.ids})
        self.reorder(self.ids[::-1])
        self.get()  # warm the per-process caches
        before = self._count()
        for i in range(25):
            Swimlane.objects.create(board=self.board, name=f"M{i}", position=10 + i)
            BoardMembership.objects.create(
                board=self.board, user=User.objects.create_user(username=f"m{i}", password="x"), role="member",
            )
        self.assertEqual(self._count(), before)

    def test_a_reorder_pays_one_lane_view_query_and_one_more_only_to_write(self):
        def lane_view_queries(run):
            with CaptureQueriesContext(connection) as queries:
                run()
            return [q["sql"].split()[0] for q in queries if "board_lane_views" in q["sql"]]

        self.put(self.manual())
        new = self.add_lane()
        self.assertEqual(lane_view_queries(lambda: self.reorder(self.order()[::-1])), ["SELECT"])
        self.reorder([*self.ids, new])
        self.assertEqual(lane_view_queries(lambda: self.place(self.add_lane(), 0)), ["SELECT"])
        self.put(self.manual(), self.owner)
        self.assertEqual(lane_view_queries(lambda: self.reorder(self.order()[::-1])), ["SELECT", "UPDATE"])

    def test_every_board_load_pays_three_queries_when_there_is_no_view(self):
        self.get()  # warm the per-process caches
        # The board, the reader's own membership, the view: never the whole roster.
        self.assertLessEqual(self._count(), 3)


class OneRowTests(_Base):
    def test_the_database_refuses_a_second_row(self):
        self.put(self.manual())
        with self.assertRaises(IntegrityError), transaction.atomic():
            BoardLaneView.objects.create(board=self.board, user=self.member, kind="manual")


@skipUnless(connection.vendor == "postgresql", "SQLite has no row locks")
class ConcurrentFirstSaveTests(TransactionTestCase):
    def test_two_first_saves_leave_one_row_and_both_succeed(self):
        owner = User.objects.create_user(username="owner", password="x")
        board = Board.objects.create(name="B", owner=owner)
        lanes = [Swimlane.objects.create(board=board, name=f"L{i}", position=i).pk for i in range(3)]
        start = threading.Barrier(2)
        statuses = []

        def save():
            try:
                client = _client(User.objects.get(pk=owner.pk))
                start.wait(timeout=10)
                response = client.put(
                    f"/api/v1/boards/{board.pk}/lane-view/",
                    {"is_active": True, "kind": "manual", "lane_ids": lanes}, format="json",
                )
                statuses.append(response.status_code)
            finally:
                connections.close_all()

        threads = [threading.Thread(target=save) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
        self.assertEqual(statuses, [200, 200])
        self.assertEqual(BoardLaneView.objects.filter(board=board, user=owner).count(), 1)
