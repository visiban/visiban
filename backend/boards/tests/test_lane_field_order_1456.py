"""A swimlane's own field order: ``Board.per_swimlane_field_order`` and ``Swimlane.custom_field_order`` (#1456)."""

import json
from unittest.mock import patch

from django.contrib.admin.sites import AdminSite
from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import TestCase
from django.test.utils import CaptureQueriesContext
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from boards.admin import BoardAdmin, SwimlaneAdmin
from boards.models import Board, BoardMembership, Swimlane, SwimlaneCustomFieldDefinition
from boards.serializers import (
    PublicBoardSerializer, PublicSwimlaneSerializer, SwimlaneAdminSerializer, SwimlaneSerializer,
)
from boards.services.lane_field_order import ORDER_OFF_MSG, resolve_order_under_lock
from boards.tests.conftest import _make_board, _make_column, _make_membership, _make_swimlane, _make_user
from boards.views import swimlanes as swimlane_views
from boards.tests.session_client import session_client
from groups.models import Group, GroupMembership

FLAG = "per_swimlane_field_order"
ORDER = "custom_field_order"


def _defn(board, name, position, **kwargs):
    kwargs.setdefault("is_admin_only", False)
    return SwimlaneCustomFieldDefinition.objects.create(board=board, name=name, position=position, **kwargs)


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        patcher = patch("boards.broadcast.broadcast_board_event")
        self.broadcast = patcher.start()
        self.addCleanup(patcher.stop)
        self.admin = _make_user("lfo_admin")
        self.board = _make_board(self.admin, name="Order board", **{FLAG: True})
        _make_column(self.board, "Todo", 0, allow_card_creation=True)
        self.lanes = [_make_swimlane(self.board, name, i) for i, name in enumerate(("Acme", "Globex", "Initech"))]
        self.lane = self.lanes[0]
        self.a, self.b, self.c = (_defn(self.board, n, i) for i, n in enumerate("ABC"))
        self.board_url = f"/api/v1/boards/{self.board.pk}/"
        self.client = self._client(self.admin)

    def _client(self, user=None):
        client = APIClient()
        if user is not None:
            client.force_authenticate(user)
        return client

    def _lane_url(self, lane=None):
        return f"{self.board_url}swimlanes/{(lane or self.lane).pk}/"

    def _patch(self, order, lane=None, client=None):
        return (client or self.client).patch(self._lane_url(lane), {ORDER: order}, format="json")

    def _stored(self, lane=None):
        return Swimlane.objects.values_list(ORDER, flat=True).get(pk=(lane or self.lane).pk)

    def _store(self, order, lane=None):
        Swimlane.objects.filter(pk=(lane or self.lane).pk).update(**{ORDER: order})

    def _frames(self):
        """``[(event, data)]`` in the order they were sent to the board channel."""
        return [(c.args[1], c.args[2]) for c in self.broadcast.call_args_list]


class DefaultsTests(_Base):
    def test_a_new_board_and_lane_follow_the_board_order(self):
        board = Board.objects.create(name="New", owner=self.admin)
        self.assertIs(getattr(board, FLAG), False)
        self.assertIsNone(Swimlane.objects.create(board=board, name="L").custom_field_order)

    def test_both_lane_serializers_carry_the_order_and_the_public_ones_carry_neither(self):
        self.assertIn(ORDER, SwimlaneSerializer.Meta.fields)
        self.assertIn(ORDER, SwimlaneAdminSerializer.Meta.fields)
        self.assertNotIn(ORDER, PublicSwimlaneSerializer().fields)
        self.assertNotIn(FLAG, PublicBoardSerializer().fields)

    def test_the_share_link_payload_omits_both(self):
        self._store([self.c.pk, self.a.pk])
        token = session_client(self.admin).post(f"{self.board_url}share/").data["share_token"]
        res = self._client().get(f"/api/share/{token}/")
        self.assertEqual(res.status_code, 200)
        self.assertNotIn(ORDER, res.content.decode())
        self.assertNotIn(FLAG, res.content.decode())

    def test_every_role_reads_the_order_and_the_flag(self):
        self._store([self.c.pk, self.a.pk])
        for role in ("viewer", "collaborator", "member", "admin"):
            user = _make_user(f"lfo_read_{role}")
            _make_membership(self.board, user, role)
            full = self._client(user).get(f"{self.board_url}full/").json()
            with self.subTest(role=role):
                self.assertIs(full[FLAG], True)
                self.assertEqual(full["swimlanes"][0][ORDER], [self.c.pk, self.a.pk])

    def test_full_costs_no_extra_query_with_orders_set(self):
        url = f"{self.board_url}full/"
        self.client.get(url)
        with CaptureQueriesContext(connection) as before:
            self.client.get(url)
        for lane in self.lanes:
            self._store([self.c.pk, self.a.pk], lane)
        with CaptureQueriesContext(connection) as after:
            self.client.get(url)
        self.assertEqual(len(after), len(before))


class LaneWriteTests(_Base):
    def test_an_admin_sets_and_resets_the_order(self):
        with self.captureOnCommitCallbacks(execute=True):
            res = self._patch([self.c.pk, self.a.pk, self.b.pk])
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(res.json()[ORDER], [self.c.pk, self.a.pk, self.b.pk])
        self.assertEqual(self._stored(), [self.c.pk, self.a.pk, self.b.pk])
        self.assertEqual(
            [(e, d["id"], d[ORDER]) for e, d in self._frames()],
            [("swimlane.updated", self.lane.pk, [self.c.pk, self.a.pk, self.b.pk])],
        )
        self.assertIsNone(self._patch(None).json()[ORDER])
        self.assertIsNone(self._stored())

    def test_role_matrix(self):
        for role, status in (("viewer", 403), ("collaborator", 403), ("member", 403), ("admin", 200)):
            user = _make_user(f"lfo_write_{role}")
            _make_membership(self.board, user, role)
            self._store(None)
            with self.subTest(role=role):
                self.assertEqual(self._patch([self.c.pk], client=self._client(user)).status_code, status)
                self.assertEqual(self._stored(), [self.c.pk] if status == 200 else None)
        self._store(None)
        self.assertEqual(self._patch([self.c.pk], client=self._client(_make_user("lfo_out"))).status_code, 404)
        self.assertIn(self._patch([self.c.pk], client=self._client()).status_code, (401, 403))
        self.assertIsNone(self._stored())

    def test_a_site_admin_with_access_to_all_content_sets_the_order(self):
        user = _make_user("lfo_site_admin")
        user.is_site_admin = user.can_access_all_content = True
        user.save(update_fields=["is_site_admin", "can_access_all_content"])
        self.assertEqual(self._patch([self.c.pk], client=self._client(user)).status_code, 200)
        self.assertEqual(self._stored(), [self.c.pk])

    def test_put_and_create_take_the_same_roles(self):
        clients = [(self._client(_make_user("lfo_out2")), (404, 404))]
        for role, put, post in (("viewer", 403, 403), ("collaborator", 403, 403), ("member", 403, 403), ("admin", 200, 201)):
            user = _make_user(f"lfo_put_{role}")
            _make_membership(self.board, user, role)
            clients.append((self._client(user), (put, post)))
        for i, (client, (put, post)) in enumerate(clients):
            self._store(None)
            lanes = self.board.swimlanes.count()
            with self.subTest(client=i):
                body = {"name": f"Lane {i}", ORDER: [self.c.pk]}
                self.assertEqual(client.put(self._lane_url(), body, format="json").status_code, put)
                self.assertEqual(self._stored(), [self.c.pk] if put == 200 else None)
                self.assertEqual(client.post(f"{self.board_url}swimlanes/", {**body, "name": f"New {i}"}, format="json").status_code, post)
                self.assertEqual(self.board.swimlanes.count(), lanes + (post == 201))

    def test_another_boards_lane_is_a_404(self):
        other = _make_board(self.admin, name="Other", **{FLAG: True})
        lane = _make_swimlane(other, "Elsewhere")
        self.assertEqual(self._patch([self.a.pk], lane=lane).status_code, 404)
        put = self.client.put(self._lane_url(lane), {"name": "Elsewhere", ORDER: [self.a.pk]}, format="json")
        self.assertEqual(put.status_code, 404)
        self.assertIsNone(self._stored(lane))

    def test_ids_that_are_not_this_boards_fields_are_dropped_silently(self):
        foreign = _defn(_make_board(self.admin, name="Other"), "X", 0)
        gone = _defn(self.board, "Gone", 9)
        gone_pk = gone.pk
        gone.delete()
        res = self._patch([foreign.pk, self.c.pk, gone_pk, 10**30, -1, 0, self.a.pk])
        self.assertEqual(res.status_code, 200, res.content)
        self.assertEqual(self._stored(), [self.c.pk, self.a.pk])

    def test_an_order_with_nothing_left_is_stored_as_null(self):
        for order in ([], [987654321]):
            self._store([self.c.pk])
            with self.subTest(order=order):
                res = self._patch(order)
                self.assertEqual(res.status_code, 200, res.content)
                self.assertIsNone(res.json()[ORDER])
                self.assertIsNone(self._stored())

    def test_malformed_orders_are_refused(self):
        self._store([self.c.pk])
        for bad in (
            [self.a.pk, self.a.pk], [True], [str(self.a.pk)], [1.0], [None], [[self.a.pk]],
            "x", 5, {"a": 1}, list(range(1, 32)),
        ):
            with self.subTest(bad=bad):
                res = self._patch(bad)
                self.assertEqual(res.status_code, 400, res.content)
                self.assertIn(ORDER, res.json())
        self.assertEqual(self._stored(), [self.c.pk])
        self.assertEqual(self._patch(list(range(10**6, 10**6 + 30))).status_code, 200)

    def test_the_cap_is_not_published_as_max_items(self):
        # As on limit_column_ids (#2072): see the field's comment.
        self.assertIsNone(SwimlaneSerializer().fields[ORDER].max_length)

    def test_a_write_without_the_key_keeps_the_order(self):
        self._store([self.c.pk, self.a.pk])
        self.assertEqual(self.client.patch(self._lane_url(), {"name": "Renamed"}, format="json").status_code, 200)
        self.assertEqual(self.client.put(self._lane_url(), {"name": "Put"}, format="json").status_code, 200)
        self.assertEqual(self._stored(), [self.c.pk, self.a.pk])

    def test_create_stores_an_order(self):
        res = self.client.post(f"{self.board_url}swimlanes/", {"name": "New", ORDER: [self.b.pk, 987654321]}, format="json")
        self.assertEqual(res.status_code, 201, res.content)
        self.assertEqual(res.json()[ORDER], [self.b.pk])

    def test_field_create_and_delete_write_no_lane(self):
        self._store([self.c.pk, self.a.pk])
        self.broadcast.reset_mock()
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(
                f"{self.board_url}swimlane-custom-fields/", {"name": "D", "field_type": "text"}, format="json",
            )
            self.assertEqual(res.status_code, 201, res.content)
            res = self.client.delete(f"{self.board_url}swimlane-custom-fields/{self.c.pk}/")
            self.assertEqual(res.status_code, 204, res.content)
        self.assertEqual(self._stored(), [self.c.pk, self.a.pk])
        self.assertNotIn("swimlane.updated", [e for e, _ in self._frames()])
        # The next write leaves the deleted field behind.
        self.assertEqual(self._patch([self.c.pk, self.b.pk, self.a.pk]).json()[ORDER], [self.b.pk, self.a.pk])


class FlagOffTests(_Base):
    def setUp(self):
        super().setUp()
        Board.objects.filter(pk=self.board.pk).update(**{FLAG: False})

    def test_an_order_is_refused_on_update_and_create(self):
        res = self._patch([self.c.pk])
        self.assertEqual((res.status_code, res.json()), (400, {ORDER: [ORDER_OFF_MSG]}))
        res = self.client.post(f"{self.board_url}swimlanes/", {"name": "New", ORDER: [self.b.pk]}, format="json")
        self.assertEqual((res.status_code, res.json()), (400, {ORDER: [ORDER_OFF_MSG]}))
        self.assertFalse(self.board.swimlanes.filter(name="New").exists())
        self.assertIsNone(self._stored())

    def test_null_and_empty_are_accepted(self):
        self.assertEqual(self._patch(None).status_code, 200)
        self.assertEqual(self._patch([]).status_code, 200)

    def test_a_flag_turned_off_before_the_lock_is_seen(self):
        # The viewset loaded the board while the flag was on; the PATCH that
        # turned it off committed before this request got the board row.
        Board.objects.filter(pk=self.board.pk).update(**{FLAG: True})
        real = swimlane_views.lock_board_and_row_or_404

        def turned_off_meanwhile(board, *args, **kwargs):
            Board.objects.filter(pk=board.pk).update(**{FLAG: False})
            return real(board, *args, **kwargs)

        with patch.object(swimlane_views, "lock_board_and_row_or_404", side_effect=turned_off_meanwhile):
            res = self._patch([self.c.pk])
        self.assertEqual((res.status_code, res.json()), (400, {ORDER: [ORDER_OFF_MSG]}))
        self.assertIsNone(self._stored())

    def test_an_order_for_a_board_that_is_gone_is_refused(self):
        # The guard's absent case: no stored board means no setting, so no order.
        with self.assertRaises(ValidationError):
            resolve_order_under_lock(Board(name="Unsaved"), {ORDER: [self.a.pk]})


class ResetTests(_Base):
    def test_turning_the_flag_off_clears_every_lane_then_sends_the_board(self):
        self._store([self.c.pk], self.lanes[0])
        self._store([self.b.pk], self.lanes[2])
        other = _make_swimlane(_make_board(self.admin, name="Other", **{FLAG: True}), "Elsewhere")
        self._store([1], other)
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.patch(self.board_url, {FLAG: False}, format="json")
        self.assertEqual(res.status_code, 200, res.content)
        self.assertIs(res.json()[FLAG], False)
        self.assertFalse(self.board.swimlanes.filter(custom_field_order__isnull=False).exists())
        self.assertEqual(self._stored(other), [1])
        frames = [f for f in self._frames() if f[0] in ("swimlane.updated", "board.updated")]
        self.assertEqual(
            [(e, d["id"]) for e, d in frames],
            [("swimlane.updated", self.lanes[0].pk), ("swimlane.updated", self.lanes[2].pk),
             ("board.updated", self.board.pk)],
        )
        self.assertEqual([d[ORDER] for _, d in frames[:2]], [None, None])
        self.assertIs(frames[2][1][FLAG], False)

    def test_other_board_writes_and_turning_it_on_keep_the_orders(self):
        self._store([self.c.pk])
        for body in ({"name": "Renamed"}, {FLAG: True}):
            with self.subTest(body=body):
                self.assertEqual(self.client.patch(self.board_url, body, format="json").status_code, 200)
                self.assertEqual(self._stored(), [self.c.pk])

    def test_a_refused_board_write_keeps_the_orders(self):
        for i, name in enumerate("DEFGHIJ", start=3):
            _defn(self.board, name, i, band_visibility="details")
        self._store([self.c.pk])
        res = self.client.patch(self.board_url, {FLAG: False, "lane_details_cap": 4}, format="json")
        self.assertEqual(res.status_code, 400, res.content)
        self.assertEqual(self._stored(), [self.c.pk])

    def test_only_an_admin_changes_the_flag(self):
        self._store([self.c.pk])
        clients = [(self._client(_make_user("lfo_flag_out")), (404,)), (self._client(), (401, 403))]
        for role in ("viewer", "collaborator", "member"):
            user = _make_user(f"lfo_flag_{role}")
            _make_membership(self.board, user, role)
            clients.append((self._client(user), (403,)))
        for current in (True, False):
            Board.objects.filter(pk=self.board.pk).update(**{FLAG: current})
            for i, (client, refused) in enumerate(clients):
                for method in ("patch", "put"):
                    with self.subTest(client=i, method=method, current=current):
                        res = getattr(client, method)(self.board_url, {"name": "B", FLAG: not current}, format="json")
                        self.assertIn(res.status_code, refused)
                        self.assertIs(Board.objects.values_list(FLAG, flat=True).get(pk=self.board.pk), current)
                        self.assertEqual(self._stored(), [self.c.pk])


class DjangoAdminTests(_Base):
    def test_both_are_read_only(self):
        self.assertIn(ORDER, SwimlaneAdmin.readonly_fields)
        self.assertIn(FLAG, BoardAdmin.readonly_fields)

    def test_a_save_does_not_bring_back_an_order_reset_meanwhile(self):
        self._store([self.c.pk])
        stale = Swimlane.objects.get(pk=self.lane.pk)
        self._store(None)
        SwimlaneAdmin(Swimlane, AdminSite())._under_board_lock(stale)
        self.assertIsNone(stale.custom_field_order)

    def test_a_lane_moved_to_another_board_leaves_its_order(self):
        self._store([self.c.pk])
        lane = Swimlane.objects.get(pk=self.lane.pk)
        lane.board = _make_board(self.admin, name="Other", **{FLAG: True})
        SwimlaneAdmin(Swimlane, AdminSite())._under_board_lock(lane)
        self.assertIsNone(lane.custom_field_order)


class ImportExportTests(_Base):
    def _export(self, client=None):
        res = (client or self.client).get(f"{self.board_url}export/?format=json")
        self.assertEqual(res.status_code, 200)
        return json.loads(res.getvalue())

    def _import(self, payload, status=201):
        f = SimpleUploadedFile("board.json", json.dumps(payload).encode(), content_type="application/json")
        res = self.client.post("/api/v1/boards/import/", {"file": f}, format="multipart")
        self.assertEqual(res.status_code, status, res.content)
        return Board.objects.get(pk=res.data["id"]) if status == 201 else res

    def _names(self, board):
        names = dict(board.swimlane_custom_field_definitions.values_list("pk", "name"))
        return [
            None if order is None else [names[pk] for pk in order]
            for order in board.swimlanes.order_by("position").values_list(ORDER, flat=True)
        ]

    def test_round_trip_by_name(self):
        gone = _defn(self.board, "Gone", 9)
        gone_pk = gone.pk
        gone.delete()
        self._store([self.c.pk, gone_pk, self.a.pk])
        payload = self._export()
        self.assertEqual(payload["schema_version"], 2)
        self.assertIs(payload[FLAG], True)
        self.assertEqual([lane[ORDER] for lane in payload["swimlanes"]], [["C", "A"], None, None])
        copy = self._import({**payload, "name": "Copy"})
        self.assertIs(copy.per_swimlane_field_order, True)
        self.assertEqual(self._names(copy), [["C", "A"], None, None])

    def test_a_non_admins_file_never_names_an_admin_only_field(self):
        secret = _defn(self.board, "Margin", 9, is_admin_only=True)
        self._store([secret.pk, self.c.pk], self.lanes[0])
        self._store([secret.pk], self.lanes[1])
        member = _make_user("lfo_export_member")
        _make_membership(self.board, member, BoardMembership.Role.MEMBER)
        payload = self._export(self._client(member))
        self.assertNotIn("Margin", json.dumps(payload))
        self.assertEqual([lane[ORDER] for lane in payload["swimlanes"]], [["C"], None, None])
        self.assertEqual(self._export()["swimlanes"][0][ORDER], ["Margin", "C"])

    def test_an_older_file_imports_with_one_order(self):
        payload = self._export()
        payload.pop(FLAG)
        for lane in payload["swimlanes"]:
            lane.pop(ORDER)
        copy = self._import({**payload, "name": "Old"})
        self.assertIs(copy.per_swimlane_field_order, False)
        self.assertEqual(self._names(copy), [None, None, None])

    def test_unknown_names_are_dropped_and_orders_need_the_flag(self):
        payload = self._export()
        payload["swimlanes"][0][ORDER] = ["Nope", "B"]
        payload["swimlanes"][1][ORDER] = ["Nope"]
        self.assertEqual(self._names(self._import({**payload, "name": "On"})), [["B"], None, None])
        self.assertEqual(self._names(self._import({**payload, "name": "Off", FLAG: False})), [None, None, None])

    def test_wrong_types_are_refused(self):
        payload = self._export()
        self._import({**payload, FLAG: "yes"}, status=400)
        for bad in ("B", [1], {"B": 1}, ["B", "B"]):
            payload["swimlanes"][0][ORDER] = bad
            with self.subTest(bad=bad):
                self.assertIn(ORDER, self._import(payload, status=400).data["detail"])

    def test_a_group_bundle_carries_it(self):
        group = Group.objects.create(name="Bundle", owner=self.admin)
        GroupMembership.objects.create(group=group, user=self.admin, role=GroupMembership.Role.ADMIN)
        Board.objects.filter(pk=self.board.pk).update(group=group)
        self._store([self.c.pk, self.a.pk])
        res = self.client.get(f"/api/v1/groups/{group.pk}/export/")
        self.assertEqual(res.status_code, 200)
        f = SimpleUploadedFile("group.json", res.getvalue())
        res = self.client.post("/api/v1/groups/import/", {"file": f}, format="multipart")
        self.assertEqual(res.status_code, 201, res.content)
        copy = Group.objects.get(pk=res.json()["group"]["id"]).boards.get()
        self.assertIs(copy.per_swimlane_field_order, True)
        self.assertEqual(self._names(copy), [["C", "A"], None, None])
