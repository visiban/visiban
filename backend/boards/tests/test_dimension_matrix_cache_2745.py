"""The dimension matrix cursor-page snapshot cache (#2745).

Page 1 computes the whole filtered set and stores its order, counts and groups
per (board version, viewer, params); a cursor page slices that snapshot and
computes cells for its own rows only. These tests pin that a cached page is
byte-identical to a full recompute, that a board write invalidates it, that
one viewer's snapshot is never read by another, and that page 1 never reads it.
"""
import pickle
from datetime import timedelta
from unittest import mock

from django.core.cache import cache
from django.db import connection
from django.http import QueryDict
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from django.utils import timezone
from rest_framework.test import APIClient

from accounts.models import User
from boards.broadcast import broadcast_board_event
from boards.models import (
    BoardMembership, CardDimensionPlan, ColumnEntryRequirement, CustomFieldValue, SwimlaneTrackException,
)
from boards.services import dimension_matrix, share_cache
from boards.tests.test_dimension_matrix_2652 import _Base

#: Param sets covering every sort mode, both groupings and the Python-side filters.
PARAM_SETS = (
    {"group": "column", "sort": "{sec}:age"},
    {"group": "lane", "sort": "{sec}:state"},
    {"sort": "attention"},
    {"sort": "sitting", "seg": "{fit}:not_set,open"},
    {"group": "column", "outstanding": "true", "join": "or", "priority": "high", "seg": "{fit}:done"},
)


class _CacheBase(_Base):
    def setUp(self):
        super().setUp()
        cache.clear()
        ColumnEntryRequirement.objects.create(column=self.demo, field_definition=self.fit, operator="satisfied")
        SwimlaneTrackException.objects.create(swimlane=self.lane_b, field_definition=self.sec)
        now = timezone.now()
        columns = (self.todo, self.demo, self.done)
        self.cards = []
        for i in range(14):
            card = self.card(
                f"C{i}", column=columns[i % 3], lane=self.lane_b if i % 4 == 0 else self.lane,
                sec=(("Pending", "Approved", "Skip", "")[i % 4], now - timedelta(days=i % 5, hours=i)),
                **({"fit": ("Yes", now - timedelta(days=i))} if i % 3 == 0 else {}),
            )
            if i % 5 == 1:
                card.priority = "high"
                card.save(update_fields=["priority"])
            if i % 2:
                CardDimensionPlan.objects.create(
                    card=card, field_definition=self.sec, target_date=timezone.localdate() - timedelta(days=i % 3),
                )
            self.cards.append(card)

    def params(self, template):
        return {k: v.format(sec=self.sec.pk, fit=self.fit.pk) for k, v in template.items()}

    def walk(self, page_size=4, client=None, **params):
        """Every page of a read, page 1 first; each response's data."""
        client = client or self.client
        pages, cursor = [], None
        for _ in range(50):
            query = {**params, "page_size": page_size}
            if cursor:
                query["cursor"] = cursor
            resp = client.get(self.url, query)
            self.assertEqual(resp.status_code, 200, resp.data)
            pages.append(resp.data)
            cursor = resp.data["next_cursor"]
            if cursor is None:
                return pages
        self.fail("the cursor never ended")


class CursorPageEqualsFullRecomputeTests(_CacheBase):
    def test_every_cached_page_is_identical_to_a_recompute(self):
        for template in PARAM_SETS:
            params = self.params(template)
            with self.subTest(params=params):
                # page_size 2: even the narrowest set here spans several pages.
                cached = self.walk(page_size=2, **params)
                with override_settings(DIMENSION_MATRIX_CACHE_TTL_SECONDS=0):
                    fresh = self.walk(page_size=2, **params)
                self.assertGreater(len(cached), 1)
                self.assertEqual(cached, fresh)

    def test_cursor_pages_read_only_their_own_cards(self):
        params = self.params(PARAM_SETS[0])
        first = self.get(page_size=4, **params).data
        with mock.patch.object(dimension_matrix, "_entries", wraps=dimension_matrix._entries) as entries:
            second = self.get(page_size=4, cursor=first["next_cursor"], **params).data
        self.assertEqual(entries.call_count, 1)
        only = entries.call_args.kwargs["only_ids"]
        self.assertEqual(only, [r["id"] for r in second["rows"]])
        self.assertEqual(len(only), 4)

    def test_cursor_page_query_count_matches_page_one(self):
        params = self.params(PARAM_SETS[0])
        with CaptureQueriesContext(connection) as first_q:
            first = self.get(page_size=4, **params).data
        with CaptureQueriesContext(connection) as second_q:
            self.get(page_size=4, cursor=first["next_cursor"], **params)
        # The same 9 (#1886 guard): a hit swaps the whole-board reads for page-sized ones, it adds none.
        self.assertEqual(len(first_q.captured_queries), 9)
        self.assertEqual(len(second_q.captured_queries), 9)


class InvalidationTests(_CacheBase):
    def _second_page(self, params, cursor):
        return self.get(page_size=4, cursor=cursor, **params).data

    def test_snapshot_is_in_effect_until_the_board_version_moves(self):
        params = self.params(PARAM_SETS[0])
        first = self.get(page_size=4, **params).data
        # A write that does not broadcast (an ORM edit) is invisible to cursor pages until the TTL ...
        CustomFieldValue.objects.filter(field_definition=self.sec).update(value="Approved")
        stale = self._second_page(params, first["next_cursor"])
        self.assertEqual(stale["counts"], first["counts"])
        # ... and the broadcast every write path sends invalidates it at once.
        broadcast_board_event(self.board.pk, "card.updated", {})
        fresh = self._second_page(params, first["next_cursor"])
        self.assertNotEqual(fresh["counts"], first["counts"])
        self.assertEqual(fresh["counts"][str(self.sec.pk)]["open"], 0)
        with override_settings(DIMENSION_MATRIX_CACHE_TTL_SECONDS=0):
            self.assertEqual(fresh, self._second_page(params, first["next_cursor"]))

    def test_a_dimension_plan_write_through_the_api_invalidates(self):
        params = self.params({"sort": "attention"})
        # A card inside page 2's window (positions 5-7), with Fit cleared so an overdue plan on it needs attention.
        with override_settings(DIMENSION_MATRIX_CACHE_TTL_SECONDS=0):
            target = [r["id"] for page in self.walk(page_size=4, **params) for r in page["rows"]][5]
            CustomFieldValue.objects.filter(card_id=target, field_definition=self.fit).delete()
            natural = [r["id"] for page in self.walk(page_size=4, **params) for r in page["rows"]]
        self.assertIn(target, natural[4:7])
        plan_url = f"/api/v1/boards/{self.board.pk}/cards/{target}/dimension-plans/{self.fit.pk}/"
        # Overdue: the target rises to the top of page 1 and pushes page 2's window down by one. The
        # broadcast discards any snapshot, so this is the state the cursor page below is cached under.
        CardDimensionPlan.objects.create(
            card_id=target, field_definition=self.fit, target_date=timezone.localdate() - timedelta(days=3),
        )
        broadcast_board_event(self.board.pk, "card.updated", {})
        first = self.get(page_size=4, **params).data
        self.assertEqual(first["rows"][0]["id"], target)
        before = self._second_page(params, first["next_cursor"])
        self.assertNotIn(target, [r["id"] for r in before["rows"]])
        # Through the API, a future date: the target drops back onto page 2. A snapshot that survived this
        # write would keep serving `before`, so only the write path's own invalidation can make the pages differ.
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.put(
                plan_url, {"target_date": (timezone.localdate() + timedelta(days=3)).isoformat()}, format="json",
            )
        self.assertEqual(resp.status_code, 200, resp.data)
        after = self._second_page(params, first["next_cursor"])
        self.assertNotEqual(after, before)
        self.assertIn(target, [r["id"] for r in after["rows"]])
        with override_settings(DIMENSION_MATRIX_CACHE_TTL_SECONDS=0):
            self.assertEqual(after, self._second_page(params, first["next_cursor"]))

    def test_a_dimension_field_change_misses_without_a_broadcast(self):
        params = self.params(PARAM_SETS[1])
        first = self.get(page_size=4, **params).data
        # The field definitions are part of the key, read fresh on every request.
        self.sec.choice_resolutions = {"Pending": "satisfied"}
        self.sec.save(update_fields=["choice_resolutions"])
        after = self._second_page(params, first["next_cursor"])
        with override_settings(DIMENSION_MATRIX_CACHE_TTL_SECONDS=0):
            self.assertEqual(after, self._second_page(params, first["next_cursor"]))

    def test_page_one_never_reads_the_snapshot(self):
        params = self.params(PARAM_SETS[0])
        first = self.get(page_size=4, **params).data
        CustomFieldValue.objects.filter(field_definition=self.sec).update(value="Approved")
        again = self.get(page_size=4, **params).data
        self.assertNotEqual(again["counts"], first["counts"])
        # ... and it replaces the snapshot, so its own next page agrees with it.
        nxt = self._second_page(params, again["next_cursor"])
        self.assertEqual(nxt["counts"], again["counts"])

    def test_archived_card_on_a_cached_page_is_dropped_not_served(self):
        params = self.params(PARAM_SETS[0])
        first = self.get(page_size=4, **params).data
        second_ids = [r["id"] for r in self._second_page(params, first["next_cursor"])["rows"]]
        from boards.models import Card
        Card.objects.filter(pk=second_ids[0]).update(archived_at=timezone.now())  # no broadcast
        rows = self._second_page(params, first["next_cursor"])["rows"]
        self.assertEqual([r["id"] for r in rows], second_ids[1:])


class ViewerIsolationTests(_CacheBase):
    def setUp(self):
        super().setUp()
        self.viewer = User.objects.create_user(username="viewer2745", password="pass")
        BoardMembership.objects.create(board=self.board, user=self.viewer, role=BoardMembership.Role.VIEWER)
        self.viewer_client = APIClient()
        self.viewer_client.force_authenticate(self.viewer)

    def test_another_viewers_cursor_page_never_reads_my_snapshot(self):
        params = self.params(PARAM_SETS[0])
        mine = self.get(page_size=4, **params).data
        CustomFieldValue.objects.filter(field_definition=self.sec).update(value="Approved")  # no broadcast
        # The same params and cursor from another user: a miss, so a recompute of current data.
        theirs = self.viewer_client.get(self.url, {"page_size": 4, "cursor": mine["next_cursor"], **params}).data
        self.assertNotEqual(theirs["counts"], mine["counts"])
        # My own cursor page is still my snapshot.
        self.assertEqual(self.get(page_size=4, cursor=mine["next_cursor"], **params).data["counts"], mine["counts"])

    def test_key_includes_user_role_and_every_result_param_but_not_the_slice(self):
        dims = dimension_matrix.board_dimensions(self.board)
        clock = (timezone.now(), timezone.localdate(), timedelta(days=5))

        def key(viewer=(1, "admin"), version=7, **query):
            q = QueryDict(mutable=True)
            q.update(query)
            p = dimension_matrix.parse_params(q, dims=dims, search=query.pop("search", ""))
            return dimension_matrix.snapshot_key(self.board, p, viewer, clock, version)

        base = key()
        self.assertNotEqual(base, key(viewer=(2, "admin")))
        self.assertNotEqual(base, key(viewer=(1, "viewer")))
        self.assertNotEqual(base, key(version=8))
        self.assertNotEqual(base, key(search="secret"))
        self.assertNotIn("secret", key(search="secret"))
        self.assertNotEqual(base, key(group="lane"))
        self.assertNotEqual(base, key(seg=f"{self.sec.pk}:open"))
        self.assertNotEqual(base, key(sort="attention"))
        self.assertNotEqual(base, key(column=str(self.todo.pk)))
        self.assertEqual(base, key(page_size="7"))
        self.assertEqual(base, key(cursor=dimension_matrix.encode_cursor((0,) * 6)))
        # Set order does not split the key.
        self.assertEqual(key(column=f"{self.todo.pk},{self.demo.pk}"), key(column=f"{self.demo.pk},{self.todo.pk}"))


class AbsentViewerAndOutageTests(_CacheBase):
    def _parsed(self, **query):
        q = QueryDict(mutable=True)
        q.update(query)
        return dimension_matrix.parse_params(q, dims=dimension_matrix.board_dimensions(self.board))

    def test_no_viewer_means_no_cache_read_or_write(self):
        """#1075: a caller that does not name the viewer gets a recompute, never a shared snapshot."""
        with mock.patch.object(dimension_matrix.cache, "get") as get, \
                mock.patch.object(dimension_matrix.cache, "set") as set_:
            first = dimension_matrix.matrix_for_viewer(self.board, self._parsed(page_size="4"))
            dimension_matrix.matrix_for_viewer(self.board, self._parsed(page_size="4", cursor=first["next_cursor"]))
            dimension_matrix.matrix_for_viewer(
                self.board, self._parsed(page_size="4", cursor=first["next_cursor"]), viewer=(None, "admin"),
            )
        get.assert_not_called()
        set_.assert_not_called()

    def test_viewer_without_user_or_with_unknown_role_means_no_cache(self):
        """#1075: a viewer that does not name a user and a known role neither reads nor writes."""
        for viewer in (None, (1, None), (1, "superuser"), (1, ""), (1,)):
            with self.subTest(viewer=viewer), \
                    mock.patch.object(dimension_matrix.cache, "get") as get, \
                    mock.patch.object(dimension_matrix.cache, "set") as set_:
                first = dimension_matrix.matrix_for_viewer(self.board, self._parsed(page_size="4"), viewer=viewer)
                dimension_matrix.matrix_for_viewer(
                    self.board, self._parsed(page_size="4", cursor=first["next_cursor"]), viewer=viewer,
                )
            get.assert_not_called()
            set_.assert_not_called()

    def test_cache_outage_fails_open_to_a_recompute(self):
        params = self.params(PARAM_SETS[0])
        with override_settings(DIMENSION_MATRIX_CACHE_TTL_SECONDS=0):
            fresh = self.walk(**params)
        with mock.patch.object(share_cache, "board_version", side_effect=ConnectionError("down")):
            self.assertEqual(self.walk(**params), fresh)
        # Only the matrix's own cache calls fail: the throttles share the cache object.
        down = mock.Mock(**{"get.side_effect": ConnectionError("down"), "set.side_effect": ConnectionError("down")})
        with mock.patch.object(dimension_matrix, "cache", down):
            self.assertEqual(self.walk(**params), fresh)
        self.assertTrue(down.set.called)

    @override_settings(DIMENSION_MATRIX_CACHE_TTL_SECONDS="not a number")
    def test_bad_ttl_reads_as_the_default(self):
        self.assertEqual(dimension_matrix._cache_ttl(), dimension_matrix.DEFAULT_CACHE_TTL_SECONDS)


class SnapshotStorageTests(_CacheBase):
    def _stored(self, **params):
        """The (key, snapshot) pairs ``cache.set`` received during a page-1 read."""
        with mock.patch.object(dimension_matrix.cache, "set", wraps=dimension_matrix.cache.set) as set_:
            self.get(**params)
        return [(c.args[0], c.args[1]) for c in set_.call_args_list if c.args[0].startswith("dimension_matrix:")]

    def test_a_one_page_result_stores_nothing(self):
        self.assertEqual(self._stored(page_size=50), [])
        # Exactly page_size matched rows is still one page.
        self.assertEqual(self._stored(page_size=14), [])
        self.assertEqual(len(self._stored(page_size=13)), 1)

    def test_snapshot_holds_only_sort_keys_and_stays_small(self):
        stored = self._stored(page_size=4, **self.params(PARAM_SETS[0]))
        self.assertEqual(len(stored), 1)
        snapshot = stored[0][1]
        for key in snapshot["keys"]:
            self.assertIsInstance(key, tuple)
            self.assertTrue(all(isinstance(part, int) for part in key), key)
        # Measured 641 bytes at 14 cards (2x bound); the bound leaves room for ids and sort keys, not for cell data.
        self.assertLess(len(pickle.dumps(snapshot)), 1300)

    def test_snapshot_size_is_per_card_not_per_cell(self):
        now = timezone.now()
        for i in range(300):
            self.card(f"B{i}", sec=("Pending", now), fit=("Yes", now))
        stored = self._stored(page_size=4)
        size = len(pickle.dumps(stored[0][1]))
        # Measured 4956 bytes at 314 cards (2x bound): ids and sort keys only.
        self.assertLess(size, 10000)
        self.assertNotIn(b"Pending", pickle.dumps(stored[0][1]))


class CursorAuthorizationTests(_CacheBase):
    def setUp(self):
        super().setUp()
        self.member = User.objects.create_user(username="member2745", password="pass")
        self.membership = BoardMembership.objects.create(
            board=self.board, user=self.member, role=BoardMembership.Role.MEMBER,
        )
        self.member_client = APIClient()
        self.member_client.force_authenticate(self.member)
        self.params_ = self.params(PARAM_SETS[0])

    def test_a_removed_member_gets_404_on_a_cursor_page_with_a_warm_snapshot(self):
        first = self.member_client.get(self.url, {"page_size": 4, **self.params_}).data
        warm = self.member_client.get(self.url, {"page_size": 4, "cursor": first["next_cursor"], **self.params_})
        self.assertEqual(warm.status_code, 200)
        self.membership.delete()
        gone = self.member_client.get(self.url, {"page_size": 4, "cursor": first["next_cursor"], **self.params_})
        self.assertEqual(gone.status_code, 404)

    def test_a_role_downgrade_does_not_read_the_old_snapshot(self):
        first = self.member_client.get(self.url, {"page_size": 4, **self.params_}).data
        CustomFieldValue.objects.filter(field_definition=self.sec).update(value="Approved")  # no broadcast
        self.membership.role = BoardMembership.Role.VIEWER
        self.membership.save(update_fields=["role"])
        after = self.member_client.get(self.url, {"page_size": 4, "cursor": first["next_cursor"], **self.params_}).data
        self.assertNotEqual(after["counts"], first["counts"])

    def test_two_users_on_one_board_get_distinct_keys(self):
        dims = dimension_matrix.board_dimensions(self.board)
        p = dimension_matrix.parse_params(QueryDict(mutable=True), dims=dims)
        clock = (timezone.now(), timezone.localdate(), timedelta(days=5))
        a = dimension_matrix.snapshot_key(self.board, p, (self.admin.pk, "admin"), clock, 1)
        b = dimension_matrix.snapshot_key(self.board, p, (self.member.pk, "admin"), clock, 1)
        self.assertNotEqual(a, b)

    def test_archiving_between_pages_makes_page_two_consistent(self):
        first = self.get(page_size=4, **self.params_).data
        # The page-2 ids as they stand before the archive (fresh, cache off).
        with override_settings(DIMENSION_MATRIX_CACHE_TTL_SECONDS=0):
            before = self.get(page_size=4, cursor=first["next_cursor"], **self.params_).data
        victim = before["rows"][0]["id"]
        with self.captureOnCommitCallbacks(execute=True):
            resp = self.client.post(f"/api/v1/boards/{self.board.pk}/cards/{victim}/archive/")
        self.assertEqual(resp.status_code, 200, resp.data)
        after = self.get(page_size=4, cursor=first["next_cursor"], **self.params_).data
        with override_settings(DIMENSION_MATRIX_CACHE_TTL_SECONDS=0):
            fresh = self.get(page_size=4, cursor=first["next_cursor"], **self.params_).data
        self.assertEqual(after, fresh)
        self.assertEqual(after["total"], first["total"] - 1)
        self.assertNotIn(victim, [r["id"] for r in after["rows"]])
