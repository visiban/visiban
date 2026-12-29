"""Native import input limits: CSV header width and row reads, JSON username counting.

CSV: the header line is limited to ``_IMPORT_MAX_CSV_COLUMNS`` columns and
checked before any row is read; rows are read only up to one past the card
cap. JSON: swimlane ``default_team`` names and dimension plan owners count
toward the distinct-username cap like every other name the resolver reads,
``default_team`` names are bounded like other usernames, and a card's
``dimension_plans`` map holds at most one entry per possible dimension field.
"""

import csv
import io
import itertools
import json
import tracemalloc
import types
from unittest import mock

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from accounts.models import User
from boards.import_errors import ImportErrorCode
from boards.models import (
    Board,
    BoardMembership,
    Card,
    Column,
    CustomFieldDefinition,
    Swimlane,
    SwimlaneCustomFieldDefinition,
)
from boards.tests.import_error_asserts import assert_import_error
from boards.views import import_export

IMPORT_URL = "/api/v1/boards/import/"
WIDTH = import_export._IMPORT_MAX_CSV_COLUMNS
CAP = import_export._IMPORT_MAX_CARDS
NAMES = import_export._IMPORT_MAX_USERNAMES


def _module_islice(replacement):
    """Swap ``islice`` for the import module only, leaving the shared
    ``itertools`` module untouched for every other caller in the request."""
    namespace = types.SimpleNamespace(
        **{n: getattr(itertools, n) for n in dir(itertools) if not n.startswith("_")}
    )
    namespace.islice = replacement
    return mock.patch.object(import_export, "itertools", namespace)
PLANS = CustomFieldDefinition.MAX_PER_BOARD
USERNAME_LEN = User._meta.get_field("username").max_length


class _Base(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="importer", password="pass")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def post(self, name, body, content_type):
        cache.clear()
        upload = SimpleUploadedFile(name, body.encode("utf-8"), content_type=content_type)
        return self.client.post(IMPORT_URL, {"file": upload}, format="multipart")

    def post_csv(self, text):
        return self.post("board.csv", text, "text/csv")

    def post_json(self, data):
        return self.post("board.json", json.dumps(data), "application/json")

    def assert_refused(self, resp, detail, code=ImportErrorCode.LIMIT_EXCEEDED):
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST, resp.content[:300])
        assert_import_error(self, resp, detail, code=code)
        self.assertEqual(Board.objects.count(), 0)


def _header(width):
    extra = [f"Extra {i}" for i in range(width - 3)]
    return ",".join(["Title", "Column", "Swimlane", *extra]) + "\n"


class CsvHeaderWidthTests(_Base):
    def test_ceiling_fits_the_widest_export(self):
        """A real export of a board at both field limits fits the ceiling and re-imports."""
        board = Board.objects.create(name="Wide", owner=self.user)
        BoardMembership.objects.create(
            board=board, user=self.user, role=BoardMembership.Role.ADMIN
        )
        CustomFieldDefinition.objects.bulk_create([
            CustomFieldDefinition(board=board, name=f"C{i}", field_type="text", position=i)
            for i in range(CustomFieldDefinition.MAX_PER_BOARD)
        ])
        SwimlaneCustomFieldDefinition.objects.bulk_create([
            SwimlaneCustomFieldDefinition(board=board, name=f"S{i}", field_type="text", position=i)
            for i in range(SwimlaneCustomFieldDefinition.MAX_PER_BOARD)
        ])
        column = Column.objects.create(board=board, name="To Do", position=0)
        swimlane = Swimlane.objects.create(board=board, name="General", position=0)
        Card.objects.create(
            board=board, column=column, swimlane=swimlane, title="c", position=0,
            created_by=self.user,
        )
        cache.clear()
        export = self.client.get(f"/api/v1/boards/{board.pk}/export/?format=csv")
        self.assertEqual(export.status_code, status.HTTP_200_OK)
        raw = b"".join(export.streaming_content) if export.streaming else export.content
        header = next(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
        self.assertLessEqual(len(header), WIDTH)
        # The upgrade docs say a board's own export has at most 77 columns (76 before the 1.3 References column, #2897).
        self.assertLessEqual(len(header), 77)
        before = Board.objects.count()
        cache.clear()
        resp = self.client.post(
            IMPORT_URL,
            {"file": SimpleUploadedFile("export.csv", raw, content_type="text/csv")},
            format="multipart",
        )
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        self.assertEqual(Board.objects.count(), before + 1)

    def test_header_at_the_ceiling_imports(self):
        resp = self.post_csv(_header(WIDTH) + "t,A,B\n")
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        self.assertEqual(Card.objects.count(), 1)

    def test_header_one_over_the_ceiling_is_refused(self):
        self.assert_refused(
            self.post_csv(_header(WIDTH + 1) + "t,A,B\n"),
            f"CSV header has {WIDTH + 1} columns, which exceeds the limit of {WIDTH}.",
        )

    def test_wide_header_is_refused_before_any_row_is_read(self):
        body = _header(WIDTH * 20) + "t\n" * (CAP * 2)
        with _module_islice(mock.Mock(side_effect=AssertionError("rows read"))):
            resp = self.post_csv(body)
        self.assert_refused(
            resp, f"CSV header has {WIDTH * 20} columns, which exceeds the limit of {WIDTH}.",
        )

    def test_trailing_comma_columns_count_toward_the_width(self):
        # Unnamed header cells still widen every row the reader builds.
        self.assert_refused(
            self.post_csv("Title,Column,Swimlane" + "," * (WIDTH - 2) + "\nt,A,B\n"),
            f"CSV header has {WIDTH + 1} columns, which exceeds the limit of {WIDTH}.",
        )


class CsvRowReadTests(_Base):
    def test_rows_are_read_up_to_one_past_the_card_cap(self):
        real = itertools.islice
        calls = []

        def spy(iterable, stop):
            calls.append(stop)
            return real(iterable, stop)

        body = "Title,Column,Swimlane\n" + "t,A,B\n" * (CAP + 50)
        with _module_islice(spy):
            resp = self.post_csv(body)
        self.assertEqual(calls, [CAP + 1])
        self.assert_refused(
            resp, f"Import contains more than {CAP} rows, which exceeds the card limit of {CAP}.",
        )

    def test_empty_file_is_still_reported_empty(self):
        self.assert_refused(self.post_csv(""), "CSV file is empty.", code=ImportErrorCode.INVALID_FILE)

    def test_rows_reuse_the_normalized_header_names(self):
        # 100 padded 5,000-character names at 4 bytes per character are about
        # 2 MB, and stay that size however many rows there are.
        names = ["Title", "Column", "Swimlane"]
        names += [" \U0001f600" + "x" * 5000 + str(i) for i in range(WIDTH - 3)]
        body = ",".join(names) + "\n" + "t,A,B\n" * 100
        tracemalloc.start()
        try:
            resp = self.post_csv(body)
            peak = tracemalloc.get_traced_memory()[1]
        finally:
            tracemalloc.stop()
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        self.assertLess(peak, 60 * 1024 * 1024)


class CsvAssigneeNameTests(_Base):
    HEAD = "Title,Column,Swimlane,Assignee\n"

    def test_distinct_assignees_at_the_cap_import(self):
        body = self.HEAD + "".join(f"t{i},A,B,u{i}\n" for i in range(NAMES))
        resp = self.post_csv(body)
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])

    def test_distinct_assignees_over_the_cap_are_refused(self):
        body = self.HEAD + "".join(f"t{i},A,B,u{i}\n" for i in range(NAMES + 1))
        self.assert_refused(self.post_csv(body), f"Import references more than {NAMES} distinct usernames.")

    def test_assignee_capitalization_is_one_name(self):
        body = self.HEAD + "".join(f"t{i},A,B,u{i % NAMES}\n" for i in range(NAMES)) + "x,A,B,U0\n"
        resp = self.post_csv(body)
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])

    def test_long_assignee_imports_unassigned_and_is_not_queried(self):
        long_name = "importer" + "x" * USERNAME_LEN
        real = import_export._resolve_import_users
        seen = []

        def spy(names, *args):
            names = set(names)
            seen.append(names)
            return real(names, *args)

        with mock.patch.object(import_export, "_resolve_import_users", side_effect=spy):
            resp = self.post_csv(self.HEAD + f"t,A,B,{long_name}\nu,A,B,importer\n")
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
        self.assertEqual(seen, [{"importer"}])
        self.assertIsNone(Card.objects.get(title="t").assignee)
        self.assertEqual(Card.objects.get(title="u").assignee, self.user)


def _board(cards=(), swimlanes=None):
    return {
        "name": "B",
        "columns": [{"name": "To Do"}],
        "swimlanes": swimlanes or [{"name": "General"}],
        "cards": list(cards),
    }


def _card(i, **extra):
    return {"title": f"c{i}", "column": "To Do", "swimlane": "General", **extra}


def _plan_cards(owners):
    """Cards carrying *owners* as dimension plan owners, at most PLANS per card."""
    owners = list(owners)
    return [
        _card(i, dimension_plans={f"d{j}": {"owner": o} for j, o in enumerate(owners[k:k + PLANS])})
        for i, k in enumerate(range(0, len(owners), PLANS))
    ]


def _team_lanes(names, per_lane=50):
    names = list(names)
    lanes = [
        {"name": f"L{i}", "default_team": names[k:k + per_lane]}
        for i, k in enumerate(range(0, len(names), per_lane))
    ]
    return [{"name": "General"}, *lanes]


class JsonPlanOwnerTests(_Base):
    def test_plan_owners_at_the_cap_import(self):
        resp = self.post_json(_board(_plan_cards(f"u{i}" for i in range(NAMES))))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])

    def test_plan_owners_over_the_cap_are_refused(self):
        self.assert_refused(
            self.post_json(_board(_plan_cards(f"u{i}" for i in range(NAMES + 1)))),
            f"Import references more than {NAMES} distinct usernames.",
        )

    def test_plan_owners_count_with_assignees(self):
        cards = _plan_cards(f"u{i}" for i in range(NAMES))
        cards.append(_card(len(cards), assignee="someone-else"))
        self.assert_refused(
            self.post_json(_board(cards)), f"Import references more than {NAMES} distinct usernames.",
        )

    def test_plan_owner_capitalization_is_one_name(self):
        owners = [f"u{i}" for i in range(NAMES)] + [f"U{i}" for i in range(NAMES)]
        resp = self.post_json(_board(_plan_cards(owners)))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])

    def test_plan_map_at_the_entry_cap_imports(self):
        plans = {f"d{j}": {"owner": None} for j in range(PLANS)}
        resp = self.post_json(_board([_card(0, dimension_plans=plans)]))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])

    def test_plan_map_over_the_entry_cap_is_refused(self):
        plans = {f"d{j}": {"owner": None} for j in range(PLANS + 1)}
        self.assert_refused(
            self.post_json(_board([_card(0, dimension_plans=plans)])),
            f"Card at index 0: 'dimension_plans' has {PLANS + 1} entries; the limit is {PLANS}",
        )

    def test_long_plan_owner_is_refused(self):
        plans = {"d0": {"owner": "x" * (USERNAME_LEN + 1)}}
        resp = self.post_json(_board([_card(0, dimension_plans=plans)]))
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST, resp.content[:300])
        self.assertIn(f"must be at most {USERNAME_LEN} characters", resp.json()["detail"])

    def test_plan_owner_at_the_length_limit_imports(self):
        plans = {"d0": {"owner": "x" * USERNAME_LEN}}
        resp = self.post_json(_board([_card(0, dimension_plans=plans)]))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])


class JsonDefaultTeamTests(_Base):
    def test_default_team_names_at_the_cap_import(self):
        resp = self.post_json(_board(swimlanes=_team_lanes(f"t{i}" for i in range(NAMES))))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])

    def test_default_team_names_over_the_cap_are_refused(self):
        self.assert_refused(
            self.post_json(_board(swimlanes=_team_lanes(f"t{i}" for i in range(NAMES + 1)))),
            f"Import references more than {NAMES} distinct usernames.",
        )

    def test_default_team_names_and_plan_owners_share_the_cap(self):
        half = NAMES // 2
        data = _board(
            _plan_cards(f"u{i}" for i in range(half + 1)),
            swimlanes=_team_lanes(f"t{i}" for i in range(NAMES - half)),
        )
        self.assert_refused(self.post_json(data), f"Import references more than {NAMES} distinct usernames.")

    def test_long_default_team_name_is_refused(self):
        lanes = [{"name": "General", "default_team": ["x" * (USERNAME_LEN + 1)]}]
        resp = self.post_json(_board(swimlanes=lanes))
        self.assertEqual(resp.status_code, status.HTTP_400_BAD_REQUEST, resp.content[:300])
        self.assertIn(f"has a username longer than {USERNAME_LEN} characters", resp.json()["detail"])
        self.assertEqual(Board.objects.count(), 0)

    def test_default_team_name_at_the_length_limit_imports(self):
        lanes = [{"name": "General", "default_team": ["x" * USERNAME_LEN]}]
        resp = self.post_json(_board(swimlanes=lanes))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])

    def test_absent_or_null_default_team_imports(self):
        lanes = [{"name": "General", "default_team": None}, {"name": "Other"}]
        resp = self.post_json(_board(swimlanes=lanes))
        self.assertEqual(resp.status_code, status.HTTP_201_CREATED, resp.content[:300])
