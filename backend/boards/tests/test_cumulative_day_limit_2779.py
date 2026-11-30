"""The cumulative-flow day drill-down takes ``limit`` (#2779).

One day's list names every card resting in each band that day, finished work
from any year included, so on a board with thousands of finished cards the
drawer downloaded and mounted all of them. ``limit`` caps each band's
``card_uids`` and adds its full size; without it the response is unchanged.
"""
import datetime

from drf_spectacular.generators import SchemaGenerator

from boards.tests import test_flow_metrics
from boards.tests.test_flow_metrics import EndpointFixture


class CumulativeDayLimitTests(EndpointFixture):
    def setUp(self):
        super().setUp()
        self.day = (self.now - datetime.timedelta(days=2)).date().isoformat()
        self.doing_cards = [self.path(self.backlog, 20, self.doing, 16) for _ in range(5)]
        self.backlog_card = self.path(self.backlog, 20)

    def get(self, **params):
        return self.client.get(self.url("cumulative-flow"), {"date": self.day, **params})

    def bands(self, body):
        return {c["column_uid"]: c for c in body["columns"]}

    def test_without_limit_the_response_is_unchanged(self):
        # The absent-input branch: no limit lists every card and adds no key.
        body = self.get().json()
        self.assertEqual(set(body), {"definition", "date", "columns", "cards"})
        for band in body["columns"]:
            self.assertEqual(set(band), {"column_uid", "card_uids"})
        self.assertEqual(len(self.bands(body)[self.doing.uid]["card_uids"]), 5)
        self.assertEqual(len(body["cards"]), 6)

    def test_limit_all_is_the_same_as_no_limit(self):
        self.assertEqual(self.get(limit="all").json()["columns"], self.get().json()["columns"])

    def test_limit_caps_each_band_and_keeps_its_total(self):
        body = self.get(limit=2).json()
        bands = self.bands(body)
        doing = bands[self.doing.uid]
        self.assertEqual(len(doing["card_uids"]), 2)
        self.assertEqual(doing["card_uids_total"], 5)
        self.assertEqual(bands[self.backlog.uid]["card_uids"], [self.backlog_card.uid])
        self.assertEqual(bands[self.backlog.uid]["card_uids_total"], 1)
        self.assertEqual(bands[None]["card_uids_total"], 0)
        self.assertIs(body["sampled"], True)
        # The directory describes only the listed cards.
        listed = {uid for band in body["columns"] for uid in band["card_uids"]}
        self.assertEqual({c["uid"] for c in body["cards"]}, listed)
        self.assertEqual(len(body["cards"]), 3)

    def test_a_limit_no_band_reaches_is_not_sampled(self):
        body = self.get(limit=10).json()
        self.assertIs(body["sampled"], False)
        self.assertEqual(self.bands(body)[self.doing.uid]["card_uids_total"], 5)

    def test_an_invalid_limit_is_refused(self):
        for bad in ("0", "-1", "abc", "1.5", "", str(2**70)):
            with self.subTest(limit=bad):
                resp = self.get(limit=bad)
                self.assertEqual(resp.status_code, 400, resp.content)
                self.assertEqual(resp.json()["code"], "invalid_query_param")
                self.assertTrue(resp.json()["detail"].startswith("limit: "))

    def test_limit_without_date_is_ignored_as_before(self):
        # The diagram has no list to cap: a stray limit stays an unknown parameter, never a 400.
        plain = self.client.get(self.url("cumulative-flow")).json()
        for value in ("0", "abc", "2", "\x00", ""):
            with self.subTest(limit=value):
                resp = self.client.get(self.url("cumulative-flow"), {"limit": value})
                self.assertEqual(resp.status_code, 200, resp.content)
                self.assertEqual(resp.json(), plain)


class CumulativeDayLimitSchemaTests(EndpointFixture):
    """The capped day matches its published schema, and ``limit`` is documented."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.schema = SchemaGenerator().get_schema(request=None, public=True)

    # Borrowed, not inherited (or imported by name), so EndpointSchemaTests' own tests do not run twice.
    assert_matches = test_flow_metrics.EndpointSchemaTests.assert_matches

    def test_capped_day_matches_its_schema(self):
        for _ in range(3):
            self.path(self.backlog, 20, self.doing, 16)
        day = (self.now - datetime.timedelta(days=2)).date().isoformat()
        body = self.client.get(self.url("cumulative-flow"), {"date": day, "limit": 1}).json()
        self.assertIn("sampled", body)
        self.assert_matches("cumulative-flow", 200, body)
        operation = self.schema["paths"]["/api/v1/boards/{id}/metrics/cumulative-flow/"]["get"]
        self.assertIn("limit", {p["name"] for p in operation["parameters"] if p["in"] == "query"})
