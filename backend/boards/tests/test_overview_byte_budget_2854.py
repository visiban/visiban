"""The Overview's per-section byte budget holds 1 MiB for the worst legal content (#2854).

#2848 capped the Overview's ``wip_age`` at 170 samples, but a sample count cannot see how big
each row is. With the longest legal text in every field a card-directory row is about 4.2 KB, so
each of the four sections that list cards (``wip_age``, ``cycle_time``, ``throughput``,
``attention``) passes 1 MiB on its own at ``limit=300``. ``views/analytics.py`` explains the split.

The fixture puts the worst legal content everywhere at once:

- 1,000 cards with 500-character emoji titles (``Card.title`` max, 4 bytes per character)
- a 255-character emoji swimlane name, on every card's directory row
- an assignee with a 150-character emoji display name, a 150-character username and a
  200-character avatar URL (the model maxima)
- every metric list full: 1,000 WIP-age samples, each with the six-stage work/wait split of
  ``test_overview_wip_age_size_2765.py``; 1,000 cycle-time and 1,000 lead-time samples; every
  throughput period naming all 1,000 cards; 1,000 attention items with a 255-character emoji
  block reason.

The metric functions are wrapped around the real ones (only the lists are replaced), so the
fixture builds with ``bulk_create`` and the test measures exactly what the endpoint cuts and renders.
"""

import json
from unittest import mock

from django.test import SimpleTestCase

from boards.models import Card, Column, SubColumn
from boards.services import flow_metrics
from boards.services.analytics_admission import AnalyticsTimedOut
from boards.tests.test_flow_metrics import EndpointFixture
from boards.views import analytics
from boards.views.analytics import (
    _OVERVIEW_BYTE_MARGIN, _OVERVIEW_SECTION_SHARES, OVERVIEW_BYTE_BUDGET, _fit_rows, _json_bytes, _section_budgets,
)

CARDS = 1000
LIMIT = 300
GATED_COLUMNS = 6
WIDE = 1234.5678901234567  # the widest a float day count serializes to (17 significant digits)
EMOJI = "\U0001F600"  # four bytes in UTF-8
LIST_SECTIONS = tuple(_OVERVIEW_SECTION_SHARES)


def _size(data):
    return len(json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode())


class OverviewByteBudgetTests(EndpointFixture):
    def setUp(self):
        super().setUp()
        self.lane.name = EMOJI * 255
        self.lane.save(update_fields=["name"])
        type(self.user).objects.filter(pk=self.user.pk).update(
            display_name=EMOJI * 150, username="u" * 150, avatar_url="https://example.com/" + "a" * 180,
        )
        gated = [self.doing, self.review] + [
            Column.objects.create(board=self.board, name=f"Gate {i}", position=10 + i)
            for i in range(GATED_COLUMNS - 2)
        ]
        self.stages = {
            column.uid: [
                SubColumn.objects.create(column=column, position=i, name=f"Sub {i}").uid
                for i in range(SubColumn.MAX_PER_COLUMN)
            ]
            for column in gated
        }
        Card.objects.bulk_create(
            Card(
                board=self.board, column=self.doing, swimlane=self.lane, assignee=self.user,
                title=f"Card {i:04d} ".ljust(500, EMOJI),
            )
            for i in range(CARDS)
        )
        self.uids = list(Card.objects.filter(board=self.board, title__startswith="Card ").values_list("uid", flat=True))
        self.real = {name: getattr(flow_metrics, name) for name in ("age", "cycle_time", "lead_time", "throughput", "needs_attention")}

    # ── Worst-case lists around the real payloads ──────────────────────────

    def gated_entry(self, column_uid, sub_uids):
        stage = flow_metrics._gate_last_index(self.board)[column_uid]
        each = WIDE * flow_metrics.SECONDS_PER_DAY
        acc = {"recorded": True, "seconds": dict.fromkeys(sub_uids, each), "blocked": dict.fromkeys(sub_uids, each)}
        value = WIDE * (len(sub_uids) + 1)
        return {"column_uid": column_uid, "value_days": value, **flow_metrics._card_split(stage, acc, value)}

    def age(self, flow, flow_range):
        payload = self.real["age"](flow, flow_range)
        dwell = [{"column_uid": self.backlog.uid, "value_days": WIDE}] + [
            self.gated_entry(uid, subs) for uid, subs in self.stages.items()
        ]
        payload["samples"] = [
            {"card_uid": uid, "column_uid": self.doing.uid, "value_days": WIDE + i, "start": "2026-11-30T23:59:59.999999+00:00",
             "dwell_by_column": dwell, "is_blocked": True, "blocked_days": WIDE}
            for i, uid in enumerate(self.uids)
        ]
        return payload

    def completions(self, payload):
        payload["samples"] = [
            {"card_uid": uid, "value_days": WIDE + i, "start": "2026-09-01T23:59:59.999999+00:00",
             "end": "2026-11-30T23:59:59.999999+00:00", "reopened": True}
            for i, uid in enumerate(self.uids)
        ]
        payload["sample_size"] = len(payload["samples"])
        return payload

    def cycle_time(self, flow, flow_range):
        return self.completions(self.real["cycle_time"](flow, flow_range))

    def lead_time(self, flow, flow_range):
        return self.completions(self.real["lead_time"](flow, flow_range))

    def throughput(self, flow, flow_range, period):
        payload = self.real["throughput"](flow, flow_range, period)
        for sample in payload["samples"]:
            sample["card_uids"], sample["count"] = list(self.uids), len(self.uids)
        return payload

    def needs_attention(self, flow, flow_range, stalled_days, **kwargs):
        payload = self.real["needs_attention"](flow, flow_range, stalled_days=stalled_days, **kwargs)
        payload["items"] = [
            {"card_uid": uid, "column_uid": self.doing.uid, "swimlane_id": self.lane.pk, "age_days": WIDE,
             "unmoved_days": WIDE, "blocked_days": WIDE, "reasons": ["blocked", "past_p85", "stalled"], "block_reason": EMOJI * 255}
            for uid in self.uids
        ]
        return payload

    def overview(self, params, status=200, **headers):
        with mock.patch.multiple(
            flow_metrics, age=self.age, cycle_time=self.cycle_time, lead_time=self.lead_time,
            throughput=self.throughput, needs_attention=self.needs_attention,
        ):
            resp = self.client.get(self.url("overview"), {"days": "90", **params}, **headers)
        self.assertEqual(resp.status_code, status, resp.content[:500])
        return resp

    # ── Tests ───────────────────────────────────────────────────────────────

    def test_the_worst_legal_content_fits_1_mib_at_limit_300(self):
        resp = self.overview({"limit": str(LIMIT)})
        body = resp.json()
        print(f"\n#2854 worst-case Overview at limit={LIMIT}: {len(resp.content):,} B; "
              + ", ".join(f"{name} {_size(body[name]):,} B" for name in body)
              + f"; rows kept: wip_age {len(body['wip_age']['samples'])}, cycle_time {len(body['cycle_time']['samples'])}"
              + f"/{len(body['cycle_time']['lead_time']['samples'])} lead, throughput {len(body['throughput']['cards'])} cards, "
              + f"attention {len(body['attention']['items'])}")
        self.assertLess(len(resp.content), OVERVIEW_BYTE_BUDGET)
        room = OVERVIEW_BYTE_BUDGET - _OVERVIEW_BYTE_MARGIN - sum(
            _size(body[name]) for name in ("cumulative_flow", "dwell", "blocked")
        )
        # The four list sections together stay inside the room the aggregate sections leave.
        self.assertLessEqual(sum(_size(body[name]) for name in LIST_SECTIONS), room)

    def test_an_indented_response_fits_1_mib_too(self):
        # The budget is measured as negotiated: indentation adds bytes the compact size lacks.
        for indent in (4, 8):
            resp = self.overview({"limit": str(LIMIT)}, HTTP_ACCEPT=f"application/json; indent={indent}")
            self.assertTrue(resp.content.startswith(b"{\n" + b" " * indent), resp.content[:40])
            self.assertLess(len(resp.content), OVERVIEW_BYTE_BUDGET, indent)
            self.assertTrue(resp.json()["wip_age"]["samples"], indent)

    def test_the_trimming_loop_keeps_the_request_deadline(self):
        # Call 1 is the first render and call 2 the first trial cut. Call 3 is the second trial:
        # without the check inside the loop the only other call is the second render, so the
        # request would finish with a 200.
        with mock.patch.object(analytics, "check_deadline", side_effect=[None, None, AnalyticsTimedOut()]) as check:
            resp = self.overview({"limit": str(LIMIT)}, status=503)
        self.assertEqual(resp.json()["code"], "analytics_timeout")
        self.assertEqual(check.call_count, 3)

    def test_every_list_says_it_was_cut_and_keeps_its_full_counts(self):
        body = self.overview({"limit": str(LIMIT)}).json()
        wip, cycle, throughput, attention = (body[name] for name in LIST_SECTIONS)
        self.assertTrue(wip["sampled"])
        self.assertEqual(wip["samples_total"], CARDS)
        self.assertTrue(cycle["sampled"])
        self.assertTrue(cycle["lead_time"]["sampled"])
        self.assertEqual(cycle["samples_total"], CARDS)
        self.assertEqual(cycle["lead_time"]["samples_total"], CARDS)
        self.assertTrue(throughput["sampled"])
        self.assertTrue(all(period["count"] == CARDS for period in throughput["samples"]))
        self.assertTrue(attention["sampled"])
        self.assertEqual(attention["items_total"], CARDS)
        # Each chart still has rows to draw, and every row it draws has its directory entry.
        for name, rows, uids in (
            ("wip_age", wip["samples"], {s["card_uid"] for s in wip["samples"]}),
            ("cycle_time", cycle["samples"], {s["card_uid"] for s in cycle["samples"] + cycle["lead_time"]["samples"]}),
            ("attention", attention["items"], {item["card_uid"] for item in attention["items"]}),
        ):
            self.assertGreater(len(rows), 10, name)
            self.assertEqual({card["uid"] for card in body[name]["cards"]}, uids, name)
        named = {uid for period in throughput["samples"] for uid in period["card_uids"]}
        self.assertTrue(named)
        self.assertEqual({card["uid"] for card in throughput["cards"]}, named)
        # The tail a cycle-time chart is read for is kept: the largest sample survives the cut.
        self.assertEqual(max(s["value_days"] for s in cycle["samples"]), WIDE + CARDS - 1)

    def test_the_byte_cut_alone_marks_every_list_sampled(self):
        # ``limit`` equals the number of cards, so it cuts nothing: only the byte cut can set these.
        body = self.overview({"limit": str(CARDS)}).json()
        cycle = body["cycle_time"]
        self.assertTrue(cycle["sampled"])
        self.assertTrue(cycle["lead_time"]["sampled"])
        self.assertTrue(body["throughput"]["sampled"])
        self.assertTrue(body["attention"]["sampled"])

    def test_lists_keep_limit_rows_when_the_aggregate_sections_fill_the_budget(self):
        real = flow_metrics.cumulative_flow

        def huge(flow, flow_range):
            return {**real(flow, flow_range), "padding": "x" * OVERVIEW_BYTE_BUDGET}

        with mock.patch.object(flow_metrics, "cumulative_flow", huge):
            body = self.overview({"limit": str(LIMIT)}).json()
        self.assertEqual(len(body["wip_age"]["samples"]), analytics._OVERVIEW_WIP_AGE_SAMPLE_CAP)
        self.assertEqual(len(body["cycle_time"]["samples"]), LIMIT)
        self.assertEqual(len(body["cycle_time"]["lead_time"]["samples"]), LIMIT)
        self.assertTrue(all(len(p["card_uids"]) == LIMIT for p in body["throughput"]["samples"]))
        self.assertEqual(len(body["attention"]["items"]), LIMIT)

    def test_without_limit_nothing_is_cut(self):
        # The byte budget, like the sample cap, applies only with an integer ``limit``: without one
        # the response is unchanged, with no ``sampled`` key to say a list was cut.
        body = self.overview({}).json()
        self.assertEqual(len(body["wip_age"]["samples"]), CARDS)
        self.assertEqual(len(body["cycle_time"]["samples"]), CARDS)
        self.assertEqual(len(body["attention"]["items"]), CARDS)
        for name in LIST_SECTIONS:
            self.assertNotIn("sampled", body[name], name)

    def test_ordinary_titles_are_not_cut(self):
        # Short ASCII titles and no long names: every list keeps what ``limit`` (and the 170 cap) allow.
        Card.objects.filter(board=self.board, title__startswith="Card ").update(title="Fix the login page")
        self.lane.name = "Team A"
        self.lane.save(update_fields=["name"])
        type(self.user).objects.filter(pk=self.user.pk).update(display_name="Ana", username="ana", avatar_url="")
        heavy_age, heavy_attention = self.age, self.needs_attention

        def light_age(flow, flow_range):
            payload = heavy_age(flow, flow_range)
            for sample in payload["samples"]:
                sample["dwell_by_column"] = [{"column_uid": self.doing.uid, "value_days": 3.5}]
            return payload

        def light_attention(flow, flow_range, stalled_days, **kwargs):
            payload = heavy_attention(flow, flow_range, stalled_days, **kwargs)
            for item in payload["items"]:
                item["block_reason"] = "Waiting on review"
            return payload

        self.age, self.needs_attention = light_age, light_attention
        body = self.overview({"limit": str(LIMIT)}).json()
        self.assertEqual(len(body["wip_age"]["samples"]), analytics._OVERVIEW_WIP_AGE_SAMPLE_CAP)
        self.assertEqual(len(body["cycle_time"]["samples"]), LIMIT)
        self.assertEqual(len(body["cycle_time"]["lead_time"]["samples"]), LIMIT)
        self.assertTrue(all(len(p["card_uids"]) == LIMIT for p in body["throughput"]["samples"]))
        self.assertEqual(len(body["attention"]["items"]), LIMIT)


class FitRowsTests(SimpleTestCase):
    """``_fit_rows``: the largest row count that fits, measured as rendered."""

    def setUp(self):
        self.full = ["x" * 100] * 50
        self.payload = {"rows": list(self.full)}

    def apply(self, n):
        self.payload["rows"] = self.full[:n]

    def test_under_budget_is_left_alone(self):
        self.assertFalse(_fit_rows(self.payload, _json_bytes(self.payload), len(self.full), self.apply))
        self.assertEqual(len(self.payload["rows"]), 50)

    def test_keeps_the_largest_count_that_fits(self):
        budget = _json_bytes({"rows": self.full[:17]})
        self.assertTrue(_fit_rows(self.payload, budget, len(self.full), self.apply))
        self.assertEqual(len(self.payload["rows"]), 17)

    def test_an_empty_list_is_not_reported_as_cut(self):
        self.assertFalse(_fit_rows({"rows": [], "big": "x" * 500}, 5, 0, self.apply))

    def test_nothing_fits_leaves_no_rows(self):
        self.assertTrue(_fit_rows(self.payload, 5, len(self.full), self.apply))
        self.assertEqual(self.payload["rows"], [])

    def test_section_budgets_never_exceed_the_room(self):
        sizes = {"wip_age": 900, "cycle_time": 900, "throughput": 900, "attention": 900}
        budgets = _section_budgets(1000, sizes)
        self.assertLessEqual(sum(budgets.values()), 1000)
        # Every section is over its share, so each gets exactly its share.
        self.assertEqual(budgets, {name: int(1000 * share) for name, share in _OVERVIEW_SECTION_SHARES.items()})

    def test_room_a_small_section_leaves_goes_to_the_others(self):
        sizes = {"wip_age": 2000, "cycle_time": 10, "throughput": 10, "attention": 10}
        budgets = _section_budgets(1000, sizes)
        self.assertEqual(budgets["cycle_time"], 10)  # under its share: not cut
        self.assertEqual(budgets["wip_age"], 970)  # takes what the others left
        self.assertLessEqual(sum(budgets.values()), 1000)

    def test_bytes_count_line_separators_as_the_renderer_escapes_them(self):
        # DRF escapes U+2028 and U+2029 to six bytes each after json.dumps; json.dumps alone
        # counts three, which would let a title full of them pass the budget at twice its size.
        self.assertEqual(_json_bytes({"t": "\u2028\u2029"}), len('{"t":""}') + 12)

    def test_bytes_count_utf8_not_characters(self):
        self.assertEqual(_json_bytes({"t": EMOJI}), len('{"t":""}') + 4)
