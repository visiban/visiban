"""Computed values on public share links (#3224).

Each class maps to a requirement of the #3224 threat model:

* R1 whole lane only, no caller-supplied card set;
* R2 per-value opt-in, closed by default;
* R3 explicit allow-list for the anonymous shape;
* R4 swimlane placement only, never ``groups``;
* R5 values only behind the share gate, revocation immediate with a warm cache;
* R6 one card-set predicate for the cards and the values;
* R7 the accepted single-card disclosure, pinned;
* R8 writes invalidate the cached body at once;
* R10 absent-input guards fail closed (#1075);
* R11 no new anonymous route or throttle;
* R12 ``Cache-Control: no-store`` on every share response.

R9 (query budget) lives in ``test_query_counts.py``.

The leak sentinel is never a pure digit string (#2866): ids and timestamps
share the response.
"""

from datetime import timedelta
from unittest.mock import patch

from django.core.cache import cache
from django.test import TestCase, override_settings
from django.urls import Resolver404, resolve
from django.utils import timezone
from rest_framework.test import APIClient

from boards.models import (
    Board, BoardMembership, Card, ComputedValueDefinition, CustomFieldDefinition, CustomFieldValue,
)
from boards.serializers import (
    ComputedValueDefinitionSerializer, ComputedValueLaneResultSerializer, PublicBoardSerializer,
)
from boards.tests.conftest import _make_board, _make_card, _make_column, _make_swimlane, _make_user
from boards.views.share import ShareBoardView, ShareLinkThrottle, ShareLinkTokenThrottle

A = ComputedValueDefinition.Aggregate
P = ComputedValueDefinition.Placement
G = ComputedValueDefinition.GroupBy
FM = ComputedValueDefinition.FilterMode
F = CustomFieldDefinition.FieldType

SENTINEL = "7319.58"
HIDDEN_LABEL = f"Hidden {SENTINEL}"
CHOICE = f"Acme-{SENTINEL}"
LOCMEM = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache", "LOCATION": "share-3224"}}

DEFINITION_KEYS = {"uid", "label", "aggregate", "number_format", "lanes"}
FORMAT_KEYS = {"number_prefix", "number_suffix", "number_decimals"}
LANE_KEYS = {"swimlane_id", "value", "cards", "without_number"}


@override_settings(SHARE_BOARD_CACHE_TTL_SECONDS=0)
class ShareComputedValuesBase(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.admin = _make_user("share3224_admin")
        self.board = _make_board(self.admin, name="Shared 3224")
        self.col = _make_column(self.board, "Todo", 0)
        self.north = _make_swimlane(self.board, "North", 0)
        self.south = _make_swimlane(self.board, "South", 1)
        self.seats = CustomFieldDefinition.objects.create(
            board=self.board, name="Seats", field_type=F.NUMBER, position=0, number_prefix="$",
        )
        self.admin_client = APIClient()
        self.admin_client.force_authenticate(self.admin)
        self.token = self.admin_client.post(f"/api/v1/boards/{self.board.id}/share/").data["share_token"]
        self.anon = APIClient()
        self.url = f"/api/share/{self.token}/"

    def card(self, lane, seats=None, field=None, **kwargs):
        card = _make_card(self.col, lane, **kwargs)
        if seats is not None:
            CustomFieldValue.objects.create(card=card, field_definition=field or self.seats, value=str(seats))
        return card

    def define(self, aggregate=A.SUM, field="seats", shared=True, **kwargs):
        position = ComputedValueDefinition.objects.filter(board=self.board).count()
        return ComputedValueDefinition.objects.create(
            board=self.board, aggregate=aggregate, field=self.seats if field == "seats" else field,
            position=position, label=kwargs.pop("label", "Seats total"),
            show_on_share_link=shared, **kwargs,
        )

    def get(self, query=""):
        response = self.anon.get(self.url + query)
        self.assertEqual(response.status_code, 200, response.content)
        return response

    def lane(self, response, definition, lane):
        entry = next(v for v in response.json()["computed_values"] if v["uid"] == definition.uid)
        return next(row for row in entry["lanes"] if row["swimlane_id"] == lane.id)


class WholeLaneOnlyTests(ShareComputedValuesBase):
    """R1: the anonymous read takes no card set, whatever the filter mode."""

    def test_query_params_are_ignored(self):
        definition = self.define(filter_mode=FM.FOLLOW)
        one = self.card(self.north, 1)
        two = self.card(self.north, 2)
        secret = self.card(self.north, SENTINEL)
        bare = self.get()
        self.assertAlmostEqual(self.lane(bare, definition, self.north)["value"], 7322.58)
        for query in (
            f"?hidden={one.id},{two.id}", f"?cards={secret.id}", "?placement=summary",
        ):
            with self.subTest(query=query):
                response = self.get(query)
                self.assertEqual(response.json(), bare.json())
                self.assertNotIn(SENTINEL.encode(), response.content)

    @override_settings(CACHES=LOCMEM, SHARE_BOARD_CACHE_TTL_SECONDS=60)
    def test_query_params_are_ignored_with_the_cache_on(self):
        definition = self.define(filter_mode=FM.FOLLOW)
        one = self.card(self.north, 1)
        self.card(self.north, SENTINEL)
        cache.clear()
        first = self.get(f"?hidden={one.id}")
        self.assertAlmostEqual(self.lane(first, definition, self.north)["value"], 7320.58)
        self.assertEqual(self.get().json(), first.json())


class OptInTests(ShareComputedValuesBase):
    """R2: only definitions an admin opted in are served; none by default."""

    def test_only_opted_in_values_are_served(self):
        shown = self.define(label="Seats total")
        secret_field = CustomFieldDefinition.objects.create(
            board=self.board, name="Margin", field_type=F.NUMBER, position=1,
        )
        hidden = self.define(field=secret_field, label=HIDDEN_LABEL, shared=False)
        self.card(self.north, 3)
        self.card(self.north, SENTINEL, field=secret_field)
        response = self.get()
        uids = [v["uid"] for v in response.json()["computed_values"]]
        self.assertEqual(uids, [shown.uid])
        self.assertNotIn(hidden.uid.encode(), response.content)
        self.assertNotIn(HIDDEN_LABEL.encode(), response.content)
        self.assertNotIn(SENTINEL.encode(), response.content)

    def test_default_is_off_in_python_and_in_the_database(self):
        definition = ComputedValueDefinition.objects.create(board=self.board, field=self.seats)
        self.assertFalse(definition.show_on_share_link)
        # The database default is what existing rows read after the migration.
        self.assertIs(ComputedValueDefinition._meta.get_field("show_on_share_link").db_default, False)
        self.assertEqual(self.get().json()["computed_values"], [])

    def test_no_opted_in_value_serves_an_empty_list(self):
        self.define(shared=False)
        self.assertEqual(self.get().json()["computed_values"], [])


class AllowListTests(ShareComputedValuesBase):
    """R3: the anonymous shape is an explicit allow-list."""

    def test_key_sets_are_pinned(self):
        self.define()
        self.card(self.north, 4)
        entry = self.get().json()["computed_values"][0]
        self.assertEqual(set(entry), DEFINITION_KEYS)
        self.assertEqual(set(entry["number_format"]), FORMAT_KEYS)
        self.assertEqual(entry["number_format"], {"number_prefix": "$", "number_suffix": "", "number_decimals": None})
        for lane in entry["lanes"]:
            self.assertEqual(set(lane), LANE_KEYS)
        self.assertEqual([lane["swimlane_id"] for lane in entry["lanes"]], [self.north.id, self.south.id])

    def test_no_field_names_are_served(self):
        CustomFieldDefinition.objects.create(board=self.board, name="Budgetzz", field_type=F.NUMBER, position=1)
        CustomFieldDefinition.objects.create(board=self.board, name="Costqq", field_type=F.NUMBER, position=2)
        self.seats.name = "Seatsxx"
        self.seats.save()
        self.define(label="Headcount")
        content = self.get().content
        for name in (b"Budgetzz", b"Costqq", b"Seatsxx"):
            self.assertNotIn(name, content)

    def test_count_of_cards_has_no_number_format(self):
        self.define(aggregate=A.COUNT, field=None, label="Cards")
        self.card(self.north)
        entry = self.get().json()["computed_values"][0]
        self.assertIsNone(entry["number_format"])
        self.assertEqual(self.lane(self.get(), ComputedValueDefinition.objects.get(), self.north)["value"], 1)

    def test_authenticated_serializer_growth_does_not_reach_the_share(self):
        self.define()
        before = self.get().json()["computed_values"][0]
        fields = ComputedValueDefinitionSerializer.Meta.fields + ["board"]
        lane_fields = dict(ComputedValueLaneResultSerializer._declared_fields)
        with patch.object(ComputedValueDefinitionSerializer.Meta, "fields", fields), \
                patch.object(ComputedValueLaneResultSerializer, "_declared_fields", {**lane_fields, "extra": None}):
            after = self.get().json()["computed_values"][0]
        self.assertEqual(set(after), set(before))
        self.assertEqual(set(after["lanes"][0]), LANE_KEYS)


class SwimlaneOnlyTests(ShareComputedValuesBase):
    """R4: Summary widgets and ``groups`` never reach the share."""

    def test_summary_widget_forced_true_is_not_served(self):
        self.define()
        stage = CustomFieldDefinition.objects.create(
            board=self.board, name="Stage", field_type=F.DROPDOWN, position=1, choices_json=[CHOICE],
        )
        widget = ComputedValueDefinition.objects.create(
            board=self.board, aggregate=A.COUNT, placement=P.SUMMARY, group_by=G.FIELD,
            group_field=stage, label="By stage", position=0,
        )
        ComputedValueDefinition.objects.filter(pk=widget.pk).update(show_on_share_link=True)
        card = self.card(self.north, 5)
        CustomFieldValue.objects.create(card=card, field_definition=stage, value=CHOICE)
        response = self.get()
        self.assertNotIn(b'"groups"', response.content)
        self.assertNotIn(widget.uid.encode(), response.content)
        self.assertNotIn(CHOICE.encode(), response.content)
        self.assertEqual(len(response.json()["computed_values"]), 1)

    def test_api_refuses_the_flag_on_a_summary_widget(self):
        base = f"/api/v1/boards/{self.board.id}/computed-values/"
        response = self.admin_client.post(
            base, {"aggregate": "count", "placement": "summary", "show_on_share_link": True}, format="json",
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertIn("show_on_share_link", response.json())
        widget = ComputedValueDefinition.objects.create(
            board=self.board, aggregate=A.COUNT, placement=P.SUMMARY, label="W",
        )
        response = self.admin_client.patch(f"{base}{widget.id}/", {"show_on_share_link": True}, format="json")
        self.assertEqual(response.status_code, 400, response.content)
        widget.refresh_from_db()
        self.assertFalse(widget.show_on_share_link)
        # False is accepted on a widget (a client may echo the field back).
        response = self.admin_client.patch(f"{base}{widget.id}/", {"show_on_share_link": False}, format="json")
        self.assertEqual(response.status_code, 200, response.content)

    def test_only_admins_can_set_the_flag(self):
        definition = self.define(shared=False)
        url = f"/api/v1/boards/{self.board.id}/computed-values/{definition.id}/"
        for role in (BoardMembership.Role.MEMBER, BoardMembership.Role.VIEWER):
            with self.subTest(role=role):
                user = _make_user(f"share3224_{role}")
                BoardMembership.objects.create(board=self.board, user=user, role=role)
                client = APIClient()
                client.force_authenticate(user)
                response = client.patch(url, {"show_on_share_link": True}, format="json")
                self.assertEqual(response.status_code, 403, response.content)
                response = client.post(
                    f"/api/v1/boards/{self.board.id}/computed-values/",
                    {"aggregate": "count", "show_on_share_link": True}, format="json",
                )
                self.assertEqual(response.status_code, 403, response.content)
                definition.refresh_from_db()
                self.assertFalse(definition.show_on_share_link)
        self.assertEqual(ComputedValueDefinition.objects.filter(board=self.board).count(), 1)

    def test_api_sets_the_flag_on_a_swimlane_value(self):
        base = f"/api/v1/boards/{self.board.id}/computed-values/"
        response = self.admin_client.post(
            base, {"aggregate": "sum", "field": self.seats.id, "show_on_share_link": True}, format="json",
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertIs(response.json()["show_on_share_link"], True)
        response = self.admin_client.post(base, {"aggregate": "sum", "field": self.seats.id}, format="json")
        self.assertIs(response.json()["show_on_share_link"], False)


@override_settings(CACHES=LOCMEM, SHARE_BOARD_CACHE_TTL_SECONDS=60)
class GateTests(ShareComputedValuesBase):
    """R5: values come only after the share gate; a warm cache never outlives it."""

    def setUp(self):
        super().setUp()
        self.define()
        self.card(self.north, SENTINEL)
        cache.clear()
        self.assertIn(SENTINEL.encode(), self.get().content)  # warm

    def assert_gone(self, status):
        response = self.anon.get(self.url)
        self.assertEqual(response.status_code, status)
        self.assertNotIn(b"computed_values", response.content)
        self.assertNotIn(SENTINEL.encode(), response.content)

    def test_revoke(self):
        self.admin_client.delete(f"/api/v1/boards/{self.board.id}/share/")
        self.assert_gone(404)

    def test_rotate(self):
        self.admin_client.post(f"/api/v1/boards/{self.board.id}/share/")
        self.assert_gone(404)

    def test_enabler_demoted(self):
        other = _make_user("share3224_other")
        BoardMembership.objects.create(board=self.board, user=other, role=BoardMembership.Role.ADMIN)
        # The owner always has admin standing, so ownership moves first.
        Board.objects.filter(pk=self.board.pk).update(owner=other)
        BoardMembership.objects.filter(board=self.board, user=self.admin).update(role=BoardMembership.Role.MEMBER)
        self.assert_gone(404)

    def test_expired(self):
        Board.objects.filter(pk=self.board.pk).update(share_token_expires_at=timezone.now() - timedelta(seconds=1))
        self.assert_gone(410)


class CardSetTests(ShareComputedValuesBase):
    """R6: the values count exactly the cards the share serves."""

    def test_archived_cards_are_excluded(self):
        definition = self.define()
        self.card(self.north, 2)
        self.card(self.north, SENTINEL, archived_at=timezone.now())
        response = self.get()
        self.assertEqual(self.lane(response, definition, self.north)["value"], 2)
        self.assertNotIn(SENTINEL.encode(), response.content)

    def test_lane_counts_match_served_cards(self):
        definition = self.define(aggregate=A.COUNT, field=None, label="Cards")
        for lane, n in ((self.north, 3), (self.south, 1)):
            for _ in range(n):
                self.card(lane)
        self.card(self.south, archived_at=timezone.now())
        body = self.get().json()
        entry = next(v for v in body["computed_values"] if v["uid"] == definition.uid)
        for lane in entry["lanes"]:
            served = sum(1 for c in body["cards"] if c["swimlane"] == lane["swimlane_id"])
            self.assertEqual(lane["cards"], served)

    def test_one_helper_feeds_both(self):
        self.define(aggregate=A.COUNT, field=None, label="Cards")
        self.card(self.north, 1)
        with patch("boards.services.public_share.public_share_cards", return_value=Card.objects.none()):
            body = self.get().json()
        self.assertEqual(body["cards"], [])
        self.assertTrue(all(lane["cards"] == 0 for lane in body["computed_values"][0]["lanes"]))


class AcceptedRiskTests(ShareComputedValuesBase):
    """R7: by owner decision 2 (no suppression threshold), a one-card lane
    serves that card's exact value. Pinned so any later suppression is a
    visible decision, not drift."""

    def test_one_card_lane_serves_the_exact_value(self):
        definition = self.define()
        self.card(self.north, SENTINEL)
        self.assertAlmostEqual(self.lane(self.get(), definition, self.north)["value"], float(SENTINEL))


@override_settings(CACHES=LOCMEM, SHARE_BOARD_CACHE_TTL_SECONDS=60)
class InvalidationTests(ShareComputedValuesBase):
    """R8: each write that changes a served value changes the next read (no clock advance)."""

    def setUp(self):
        super().setUp()
        self.definition = self.define()
        self.item = self.card(self.north, 10)
        self.base = f"/api/v1/boards/{self.board.id}/computed-values/{self.definition.id}/"
        cache.clear()
        self.get()  # warm

    def write(self, method, url, body=None):
        with self.captureOnCommitCallbacks(execute=True):
            response = getattr(self.admin_client, method)(url, body, format="json")
        self.assertLess(response.status_code, 300, response.content)

    def values(self):
        return self.get().json()["computed_values"]

    def test_flag_off_then_on(self):
        self.write("patch", self.base, {"show_on_share_link": False})
        self.assertEqual(self.values(), [])
        self.write("patch", self.base, {"show_on_share_link": True})
        self.assertEqual(len(self.values()), 1)

    def test_field_format_edit(self):
        self.write("patch", f"/api/v1/boards/{self.board.id}/custom-fields/{self.seats.id}/", {"number_prefix": "€"})
        self.assertEqual(self.values()[0]["number_format"]["number_prefix"], "€")

    def test_card_value_edit(self):
        self.write(
            "patch", f"/api/v1/boards/{self.board.id}/cards/{self.item.id}/",
            {"custom_field_values": [{"field_definition": self.seats.id, "value": "15"}]},
        )
        self.assertEqual(self.lane(self.get(), self.definition, self.north)["value"], 15)

    def test_aggregate_change(self):
        self.card(self.north, 30)
        cache.clear()
        self.get()
        self.write("patch", self.base, {"aggregate": "max"})
        self.assertEqual(self.lane(self.get(), self.definition, self.north)["value"], 30)

    def test_delete(self):
        self.write("delete", self.base)
        self.assertEqual(self.values(), [])


class AbsentInputTests(ShareComputedValuesBase):
    """R10 (#1075): a missing input means no values, never an ungated evaluation."""

    def test_serializer_without_context_serves_empty(self):
        self.define()
        self.card(self.north, SENTINEL)
        self.assertEqual(PublicBoardSerializer(self.board).data["computed_values"], [])

    def test_serializer_with_none_in_context_serves_empty(self):
        self.define()
        from boards.services.public_share import PUBLIC_COMPUTED_VALUES_CONTEXT_KEY
        data = PublicBoardSerializer(self.board, context={PUBLIC_COMPUTED_VALUES_CONTEXT_KEY: None}).data
        self.assertEqual(data["computed_values"], [])

    def test_field_retyped_away_from_number_serves_null(self):
        definition = self.define()
        self.card(self.north, 5)
        CustomFieldDefinition.objects.filter(pk=self.seats.pk).update(field_type=F.TEXT)
        lane = self.lane(self.get(), definition, self.north)
        self.assertIsNone(lane["value"])
        self.assertEqual(lane["without_number"], 1)


class TransportTests(ShareComputedValuesBase):
    """R11 and R12: no new route or throttle; no shared-proxy caching."""

    def test_throttles_and_no_values_route(self):
        self.assertEqual(ShareBoardView.throttle_classes, [ShareLinkThrottle, ShareLinkTokenThrottle])
        with self.assertRaises(Resolver404):
            resolve(f"/api/share/{self.token}/computed-values/")

    def test_cache_control_no_store_on_every_status(self):
        self.assertEqual(self.get()["Cache-Control"], "no-store")
        missing = self.anon.get("/api/share/00000000-0000-4000-8000-000000000000/")
        self.assertEqual(missing.status_code, 404)
        self.assertEqual(missing["Cache-Control"], "no-store")
        Board.objects.filter(pk=self.board.pk).update(share_token_expires_at=timezone.now() - timedelta(seconds=1))
        expired = self.anon.get(self.url)
        self.assertEqual(expired.status_code, 410)
        self.assertEqual(expired["Cache-Control"], "no-store")
