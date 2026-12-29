"""The Matrix view read uses the analytics slot and time limit (#3607)."""
from unittest import mock

from django.test import override_settings

from accounts.models import User
from boards.services import analytics_admission as admission
from boards.services import dimension_matrix
from boards.services.analytics_admission import analytics_slot
from boards.tests.test_dimension_matrix_2652 import _Base


@override_settings(ANALYTICS_MAX_CONCURRENT=1)
class DimensionMatrixLimitsTests(_Base):
    def setUp(self):
        super().setUp()
        self.other = User.objects.create_user(username="other3607", password="pass")
        for i in range(3):
            self.card(f"Card {i}")

    def tearDown(self):
        self.assertEqual(admission.occupancy(), (0, 0, {}))
        super().tearDown()

    def busy(self):
        """Another user's request holds the only slot, and nobody waits."""
        no_wait = mock.patch.object(admission, "REST_WAIT_SECONDS", 0)
        no_wait.start()
        self.addCleanup(no_wait.stop)
        return analytics_slot(self.other, board_id=self.board.pk, endpoint="test")

    def test_the_read_holds_a_slot_until_it_is_rendered(self):
        seen = []
        real = dimension_matrix.matrix_for_viewer

        def spy(*args, **kwargs):
            seen.append(admission.occupancy()[0])
            return real(*args, **kwargs)

        with mock.patch.object(dimension_matrix, "matrix_for_viewer", spy), \
                self.assertLogs("boards.services.analytics_admission", "INFO") as logs:
            resp = self.get()
        self.assertEqual((resp.status_code, resp.data["total"], seen), (200, 3, [1]))
        self.assertIn("endpoint=dimension_matrix", logs.output[-1])
        self.assertIn("outcome=ok", logs.output[-1])

    def test_no_free_slot_is_503_analytics_busy_for_page_one_and_a_cursor_page(self):
        cursor = self.get(page_size=1).data["next_cursor"]
        with self.busy():
            for params in ({}, {"page_size": 1, "cursor": cursor}):
                resp = self.get(**params)
                self.assertEqual((resp.status_code, resp.json()["code"]), (503, "analytics_busy"), params)
                self.assertEqual(resp["Retry-After"], str(admission.RETRY_AFTER_SECONDS))
        self.assertEqual(self.get().status_code, 200)

    def test_a_bad_request_and_a_hidden_board_answer_the_same_while_busy(self):
        with self.busy():
            for params in ({"sort": "nope"}, {"cursor": "nope"}, {"cursor": ""}):
                resp = self.get(**params)
                self.assertEqual((resp.status_code, resp.json()["code"]), (400, "invalid_query_param"), params)
            self.client.force_authenticate(self.other)
            self.assertEqual(self.get().status_code, 404)

    def test_past_the_time_limit_is_503_analytics_timeout_and_the_next_read_is_served(self):
        with mock.patch.object(admission, "time_budget", return_value=0):
            resp = self.get()
        self.assertEqual((resp.status_code, resp.json()["code"]), (503, "analytics_timeout"))
        self.assertNotIn("Retry-After", resp)
        self.assertEqual(self.get().status_code, 200)

    def test_the_card_loops_stop_at_the_deadline(self):
        """Not only the queries: the work between them reads the clock once per card."""
        for group in ("none", "column"):
            with self.subTest(group=group), mock.patch.object(dimension_matrix, "check_deadline") as check:
                self.assertEqual(self.get(group=group).status_code, 200)
                self.assertGreaterEqual(check.call_count, 3 if group == "none" else 6)

    def test_a_board_over_the_movement_budget_is_still_served(self):
        # The read holds no movement rows, so the history size limit does not apply.
        with override_settings(ANALYTICS_MAX_MOVEMENTS=1):
            self.assertEqual(self.get().status_code, 200)
