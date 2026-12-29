"""Field errors on endpoints and keys new since 1.2.0 are lists (#3600).

DRF keeps a dict detail as given, so ``ValidationError({"f": "x"})`` raised
outside ``Serializer.validate()`` renders a bare string. Each endpoint and key
is read back through ``response.json()``. Shapes that shipped in 1.2 stay
strings (#1902).
"""

from unittest import mock

from boards.models import CustomFieldSet, SwimlaneCustomFieldDefinition
from boards.serializers import CustomFieldSetSerializer
from boards.services import lane_field_tiers as tiers
from boards.tests.test_custom_fields import CustomFieldTestBase, T, _definition
from boards.views import field_sets as views_field_sets


class FieldErrorShapeTests(CustomFieldTestBase):
    def setUp(self):
        super().setUp()
        self.base = f"/api/v1/boards/{self.board.id}/"

    def assertFieldError(self, response, key, message=None):
        self.assertEqual(response.status_code, 400, response.content)
        value = response.json()[key]
        self.assertIsInstance(value, list, value)
        self.assertIsInstance(value[0], str)
        if message is not None:
            self.assertEqual(value, [message])

    def post(self, path, body):
        return self.client.post(f"{self.base}{path}", body, format="json")

    def test_attention_counts_ids(self):
        url = "/api/v1/boards/attention-counts/"
        cases = {
            "": "Pass one or more board ids, separated by commas.",
            "x": "Every entry must be a board id.",
            "99999999999999999999": "Every entry must be a board id.",
            ",".join(str(i) for i in range(1, 300)): None,
        }
        for ids, message in cases.items():
            with self.subTest(ids=ids[:10]):
                self.assertFieldError(self.client.get(url, {"ids": ids}), "ids", message)

    def test_computed_values_read(self):
        url = f"{self.base}computed-values/"
        self.assertFieldError(self.client.get(url, {"placement": "nope"}), "placement")
        for key in ("cards", "hidden"):
            for raw in ("x", "99999999999999999999", ",".join(["1"] * 1001)):
                with self.subTest(key=key, raw=raw[:10]):
                    self.assertFieldError(self.client.get(f"{url}results/", {key: raw}), key)

    def test_computed_values_reorder_order(self):
        for order in ("x", ["x"]):
            with self.subTest(order=order):
                self.assertFieldError(self.post("computed-values/reorder/", {"order": order}), "order")

    def test_field_sets_reorder_order(self):
        for order in ("x", ["x"]):
            with self.subTest(order=order):
                self.assertFieldError(self.post("field-sets/reorder/", {"order": order}), "order")

    def test_field_sets_copy_source_board_and_source_set(self):
        self.assertFieldError(
            self.post("field-sets/copy/", {"source_set": 1}),
            "source_board", "A valid integer is required.",
        )
        self.assertFieldError(
            self.post("field-sets/copy/", {"source_board": self.board.id}),
            "source_set", "A valid integer is required.",
        )

    def test_field_sets_copy_name(self):
        source = CustomFieldSet.objects.create(board=self.board, name="MEDDIC", position=0)
        body = {"source_board": self.board.id, "source_set": source.id, "name": 5}
        self.assertFieldError(self.post("field-sets/copy/", body), "name", "Must be a string.")
        del body["name"]
        # Every candidate name taken: unreachable through a board capped at a
        # few sets, so the name search is pointed at a full one.
        real = views_field_sets._unique_name
        everything = mock.MagicMock(__contains__=lambda *_: True)
        with mock.patch.object(views_field_sets, "_unique_name", lambda n, _taken, s: real(n, everything, s)):
            self.assertFieldError(
                self.post("field-sets/copy/", body), "name", "Could not find a free name for the copy.",
            )

    def test_field_set_references_rechecked_under_the_lock(self):
        CustomFieldSet.objects.create(board=self.board, name="Taken", position=0)
        real = CustomFieldSetSerializer.check_references
        cases = {
            "name": {"name": "Taken"},
            "field_ids": {"name": "A", "field_ids": [999999]},
            "swimlanes": {"name": "B", "scope": "swimlanes", "swimlanes": [self.lane.id]},
        }
        for key, body in cases.items():
            calls = []

            # The first call is validate()'s, which DRF already renders as a
            # list. Skip it, so the view's call under the lock is what answers.
            def skip_first(serializer, board, attrs, calls=calls, key=key):
                calls.append(1)
                if len(calls) == 1:
                    return
                if key == "swimlanes":
                    # The lane is deleted between validation and the lock.
                    attrs = {**attrs, "swimlanes": [999999]}
                real(serializer, board, attrs)

            with self.subTest(key=key), mock.patch.object(CustomFieldSetSerializer, "check_references", skip_first):
                self.assertFieldError(self.post("field-sets/", body), key)

    def test_swimlane_reorder_new_keys_are_lists(self):
        order = [self.lane.id]
        self.assertFieldError(
            self.post("swimlanes/reorder/", {"order": order, "expected_order": "x"}), "expected_order",
        )
        for value in (
            "x",
            {"reason": "nope"},
            {"reason": "sort"},
            {"reason": "sort", "sort_field": ""},
            {"reason": "sort", "sort_field": None, "card_filters": "x"},
        ):
            with self.subTest(board_order=value):
                self.assertFieldError(
                    self.post("swimlanes/reorder/", {"order": order, "board_order": value}), "board_order",
                )

    def test_swimlane_reorder_order_keeps_its_1_2_string(self):
        response = self.post("swimlanes/reorder/", {"order": "x"})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["order"], "order must be a list of integer swimlane IDs.")

    def test_lane_view_sort(self):
        secret = SwimlaneCustomFieldDefinition.objects.create(
            board=self.board, name="Cost", position=0, field_type="number", is_admin_only=True,
        )
        self.client.force_authenticate(self.member)
        response = self.client.put(
            f"{self.base}lane-view/",
            {"is_active": True, "kind": "sort", "sort": {"key": f"f:{secret.id}"}},
            format="json",
        )
        self.assertFieldError(response, "sort")

    def test_stage_keys(self):
        url = f"{self.base}columns/{self.column.id}/stage/"
        cases = (
            ("sub_columns", {"sub_columns": "x"}),
            ("tracks", {"tracks": "x"}),
            ("not_applicable", {"not_applicable": "x"}),
        )
        for key, body in cases:
            with self.subTest(key=key):
                self.assertFieldError(self.client.put(url, body, format="json"), key)

    def test_lane_field_band_visibility_rechecked_under_the_lock(self):
        for i in range(tiers.BAND_MAX):
            SwimlaneCustomFieldDefinition.objects.create(
                board=self.board, name=f"B{i}", position=i, band_visibility="band",
            )
        real = tiers.assert_band_tiers
        calls = []

        def skip_first(*args, **kwargs):
            calls.append(1)
            if len(calls) > 1:
                real(*args, **kwargs)

        with mock.patch.object(tiers, "assert_band_tiers", skip_first):
            response = self.post(
                "swimlane-custom-fields/", {"name": "One more", "field_type": "text", "band_visibility": "band"},
            )
        self.assertFieldError(response, "band_visibility", tiers.BAND_FULL_MESSAGE)

    def test_board_patch_lane_details_cap(self):
        for i in range(7):
            SwimlaneCustomFieldDefinition.objects.create(
                board=self.board, name=f"D{i}", position=i, band_visibility="details",
            )
        self.board.lane_details_cap = 9
        self.board.save(update_fields=["lane_details_cap"])
        response = self.client.patch(self.base, {"lane_details_cap": 6}, format="json")
        self.assertFieldError(response, "lane_details_cap")
