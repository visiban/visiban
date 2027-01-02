"""The Valkey/Redis cache stores JSON and keeps clear of older entries (``visiban/cache_format.py``)."""
import ast
import json
import os
import pickle
import subprocess
import sys
import uuid
from collections import OrderedDict, namedtuple
from datetime import date, datetime, timedelta, timezone as dt_timezone
from decimal import Decimal
from pathlib import Path
from unittest import mock, skipUnless

import redis
from django.contrib.auth.models import AnonymousUser
from django.contrib.sessions.backends.cache import SessionStore
from django.core.cache import caches
from django.core.cache.backends.redis import RedisCache
from django.test import SimpleTestCase, override_settings
from django.utils.functional import lazystr
from rest_framework.utils.serializer_helpers import ReturnDict

from boards.models import BoardMembership
from boards.tests import cache_format_check
from boards.tests.cache_format_check import round_trip
from visiban.cache_format import JSONCacheSerializer, JSONRedisCache, UnreadableCacheEntry

BACKEND_ROOT = Path(__file__).resolve().parents[2]
NOW = datetime(2027, 1, 2, 3, 4, 5, 678901, tzinfo=dt_timezone.utc)

# One value of every shape that goes through the cache, by the module that stores
# it. A module that starts using the cache must be added (InventoryTests), and
# conftest.py checks the values the whole suite really stores.
CACHED_SHAPES = {
    "accounts/adapter.py": [],  # deletes only
    "accounts/authentication.py": [1],
    "accounts/models.py": [
        "invite_only", True, False, "", NOW,
        (True, "Back at 5", NOW, None), (False, "", None, None),
    ],
    "accounts/no_password_notices.py": [1],
    "accounts/ws_auth.py": [
        {"user_id": 7, "credential": {"kind": "session", "sealed_ref": "gAAAAA=="}},
        {"user_id": 7, "credential": {"kind": "pat", "ref": 12}},
    ],
    "boards/services/card_links.py": [1],
    "boards/services/dimension_matrix.py": [
        {
            "keys": [(0, -3, 12), (1, 0, 7)],
            "counts": {41: {"open": 1, "done": 0, "na": 0, "unset": 1}},
            "groups": [{"id": 3, "total": 2, "not_ready": 1}],
        },
    ],
    "boards/services/share_cache.py": [
        1798858800123456789,
        {"id": 1, "name": "Board", "columns": [{"id": 2, "wip_limit": None}], "cards": []},
    ],
    "boards/views/health.py": ["ok"],
    "git_lens/metrics.py": [1],
    "git_lens/providers.py": [
        {"map": {"1.3": 4}, "complete": True},
        {"public": True, "issues": True, "repository": False, "merge_requests": False},
    ],
    "git_lens/views.py": [1, "1", {"payload": {"cards": [{"id": "9", "labels": ["a"]}]}, "soft_expires": 1798858800.25}],
    "mcp_server/throttling.py": [[1798858800.5, 1798858801.25]],
    "visiban/invite_email.py": [[1798858800.5]],
    "webhooks/host_limits.py": [0, 1, "0123456789abcdef"],
    # Libraries: DRF throttle histories; allauth rate limits and locks; a
    # cache-backed session.
    "rest_framework": [[1798858801.25, 1798858800.5]],
    "allauth": [[1798858800.5], True, "y"],
    "django.contrib.sessions": [{"_auth_user_id": "7", "_password_hash": "x", "socialaccount_states": {"s": [{"a": 1}, 1.5]}}],
}


def same(a, b):
    """Equal, and of the same types all the way down."""
    if type(a) is not type(b) or a != b:
        return False
    if isinstance(a, dict):
        return all(same(x, y) for x, y in zip(a.items(), b.items()))
    if isinstance(a, (list, tuple)):
        return all(same(x, y) for x, y in zip(a, b))
    return True


class SerializerTests(SimpleTestCase):
    def test_every_cached_shape_round_trips(self):
        for module, values in CACHED_SHAPES.items():
            for value in values:
                with self.subTest(module=module, value=value):
                    self.assertTrue(same(round_trip(value), value), round_trip(value))

    def test_types_json_has_no_spelling_for_round_trip(self):
        for value in (
            (), (1, ("a", [2, (3,)])), {1: "a", "1": "b"}, {(1, 2): {3}}, {None: 1, True: 2},
            {1, 2}, frozenset({"a"}), NOW, NOW.replace(tzinfo=None),
            NOW.astimezone(dt_timezone(timedelta(hours=-5))), date(2027, 1, 2), Decimal("1.10"),
            uuid.UUID(int=5), b"\x00\xff", None, True, 1.0, "12", "", "\ud800 \x00 é", 10**30,
        ):
            with self.subTest(value=value):
                self.assertTrue(same(round_trip(value), value), round_trip(value))

    def test_a_callers_own_dollar_key_is_only_data(self):
        for value in (
            {"$tuple": [1, 2]}, {"$dict": 1}, {"$new": None, "a": 1}, {"a": {"$bytes": "AA=="}}, {"$datetime": NOW},
        ):
            with self.subTest(value=value):
                self.assertTrue(same(round_trip(value), value), round_trip(value))

    def test_subclasses_come_back_as_the_plain_equal_type(self):
        for value, plain in (
            (BoardMembership.Role.ADMIN, "admin"),
            (ReturnDict([("id", 1)], serializer=None), {"id": 1}),
            (OrderedDict(a=1), {"a": 1}),
            (lazystr("Text"), "Text"),
        ):
            with self.subTest(value=value):
                self.assertTrue(same(round_trip(value), plain))

    def test_integers_are_stored_raw_for_incr(self):
        self.assertEqual(JSONCacheSerializer().dumps(5), 5)
        self.assertIs(type(JSONCacheSerializer().dumps(5)), int)
        self.assertEqual(JSONCacheSerializer().dumps(True), b"true")

    def test_an_object_is_refused_when_stored(self):
        for value in (AnonymousUser(), namedtuple("Point", "x y")(1, 2), object(), [timedelta(1)], {"a": print}):
            with self.subTest(value=type(value).__name__), self.assertRaisesMessage(TypeError, "cache plain data"):
                JSONCacheSerializer().dumps(value)

    def test_anything_else_is_unreadable(self):
        with mock.patch("pickle.loads") as loads:
            for data in (
                pickle.dumps([1.5]), pickle.dumps({"a": 1}), pickle.dumps("x", 0), b"", b"{", b"\xff\xfe", b"[1",
                b'{"$later": 1}', b'{"$datetime": "soon"}', b'{"$datetime": 5}', b'{"$decimal": "x"}',
                b'{"$uuid": []}', b'{"$dict": [[[], 1]]}', b'{"$bytes": "a"}', b"[" * 200_000,
            ):
                with self.subTest(data=data[:20]), self.assertRaises(UnreadableCacheEntry):
                    JSONCacheSerializer().loads(data)
        loads.assert_not_called()


class FakePipeline:
    """Runs each command at once; ``changed`` stores a new value just before the delete."""

    def __init__(self, store):
        self.store, self.results = store, []

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return None

    def watch(self, key):
        if self.store.fail_pipeline:
            raise redis.exceptions.ResponseError("no WATCH here")
        if self.store.changed is not None:
            self.store.data[key] = self.store.changed

    def multi(self):
        """Nothing to queue: commands run at once."""

    def get(self, key):
        return self.store.get(key)

    def delete(self, *keys):
        self.results.append(self.store.delete(*keys))

    def execute(self):
        return self.results


class FakeServer:
    """The few redis-py calls the cache client makes, on a dict of bytes."""

    def __init__(self):
        self.data, self.changed, self.fail_pipeline = {}, None, False

    def get(self, key):
        return self.data.get(key)

    def mget(self, keys):
        return [self.data.get(key) for key in keys]

    def set(self, key, value, ex=None, nx=False):
        if nx and key in self.data:
            return None
        self.data[key] = value if isinstance(value, bytes) else str(value).encode()
        return True

    def delete(self, *keys):
        return sum(self.data.pop(key, None) is not None for key in keys)

    def exists(self, key):
        return key in self.data

    def incr(self, key, delta):
        self.data[key] = str(int(self.data[key]) + delta).encode()
        return int(self.data[key])

    def pipeline(self, transaction=True):
        return FakePipeline(self)


class BackendBehavior:
    """Run against a fake server always, and against a real one when it is configured."""

    def key(self, name):
        return f"{self.prefix}{name}"

    def test_reads_and_writes(self):
        key = self.key("value")
        self.assertEqual(self.new.get(key, "default"), "default")
        self.new.set(key, (1, NOW), 60)
        self.assertEqual(self.new.get(key), (1, NOW))
        self.assertEqual(self.new.get_many([key, self.key("none")]), {key: (1, NOW)})
        self.assertFalse(self.new.add(key, 1, 60))
        self.assertTrue(self.new.delete(key))
        self.assertFalse(self.new.delete(key))

    def test_counters_increment(self):
        key = self.key("counter")
        with self.assertRaises(ValueError):
            self.new.incr(key)
        self.assertTrue(self.new.add(key, 1, 60))
        self.assertEqual(self.new.incr(key), 2)
        self.assertEqual(self.new.get(key), 2)
        self.assertEqual(self.new.get_many([key]), {key: 2})

    def test_older_and_newer_processes_do_not_see_each_others_entries(self):
        for value in ([1.5], "text", 3, {"a": (1,)}):
            with self.subTest(value=value):
                ours, theirs = self.key(f"ours{value}".replace(" ", "")), self.key(f"theirs{value}".replace(" ", ""))
                self.new.set(ours, value, 60)
                self.old.set(theirs, value, 60)
                with mock.patch("pickle.loads", side_effect=AssertionError("unpickled")):
                    self.assertEqual(self.new.get(theirs, "default"), "default")
                    self.assertEqual(self.new.get_many([theirs]), {})
                    # The older version misses ours too, so it has nothing to unpickle.
                    self.assertEqual(self.old.get(ours, "default"), "default")
                self.assertTrue(self.new.add(theirs, value, 60))
                # Going back: the older version's own entry is as it left it.
                self.assertEqual(self.old.get(theirs), value)

    def test_deleting_an_entry_also_deletes_the_older_versions(self):
        one, two, three = self.key("one"), self.key("two"), self.key("three")
        for key in (one, two, three):
            self.old.set(key, "old", 60)
        # Nothing of ours was there: a claim decided by this value is not won.
        self.assertFalse(self.new.delete(one))
        self.assertIsNone(self.old.get(one))
        self.new.set(two, "new", 60)
        self.new.delete_many([two, three])
        self.new.delete_many([])
        for key in (two, three):
            self.assertIsNone(self.old.get(key))
            self.assertIsNone(self.new.get(key))

    def test_an_entry_that_cannot_be_read_is_a_miss(self):
        for data in (pickle.dumps([1.5]), b"{", b'{"$later": 1}'):
            with self.subTest(data=data):
                key = self.key("damaged")
                self.put_raw(key, data)
                with self.assertLogs("visiban.cache_format", "WARNING") as logs:
                    self.assertEqual(self.new.get(key, []), [])
                self.assertNotIn(key, logs.output[0])
                # A real miss: the key is free again for the caller's add().
                self.assertTrue(self.new.add(key, 1, 60))
                self.put_raw(key, data)
                with self.assertLogs("visiban.cache_format", "WARNING"):
                    self.assertEqual(self.new.get_many([key]), {})
                self.assertFalse(self.new.has_key(key))

    def test_a_damaged_cached_session_reads_as_signed_out(self):
        store = SessionStore(self.key("session"))
        self.put_raw(store.cache_key, b"\x80\x05damaged")
        store._cache = self.new
        with self.assertLogs("visiban.cache_format", "WARNING") as logs:
            self.assertEqual(store.load(), {})
        self.assertNotIn(self.key("session"), " ".join(logs.output))


class FakeServerTests(BackendBehavior, SimpleTestCase):
    prefix = "test:"

    def setUp(self):
        self.server = FakeServer()
        patcher = mock.patch(
            "django.core.cache.backends.redis.RedisCacheClient.get_client", lambda *args, **kwargs: self.server
        )
        patcher.start()
        self.addCleanup(patcher.stop)
        self.new = JSONRedisCache("redis://unused:6379/1", {})
        self.old = RedisCache("redis://unused:6379/1", {})

    def put_raw(self, key, data):
        self.server.data[self.new.make_key(key)] = data

    def test_a_value_stored_meanwhile_is_kept(self):
        self.put_raw("k", b"{")
        self.server.changed = b'"good"'
        with self.assertLogs("visiban.cache_format", "WARNING"):
            self.assertIsNone(self.new.get("k"))
        self.server.changed = None
        self.assertEqual(self.new.get("k"), "good")

    def test_a_miss_does_not_depend_on_dropping_the_entry(self):
        self.put_raw("k", b"{")
        self.server.fail_pipeline = True
        with self.assertLogs("visiban.cache_format", "WARNING"):
            self.assertEqual(self.new.get("k", "default"), "default")

    def test_a_key_prefix_of_the_operators_own_still_separates_the_formats(self):
        params = {"KEY_PREFIX": "acme"}
        self.assertNotEqual(
            JSONRedisCache("redis://unused:6379/1", params).make_key("k"),
            RedisCache("redis://unused:6379/1", params).make_key("k"),
        )

    def test_another_serializer_cannot_be_configured(self):
        cache = JSONRedisCache("redis://unused:6379/1", {"OPTIONS": {"serializer": "pickle"}})
        with self.assertRaises(TypeError):
            cache.get("k")


REAL_SERVER = os.environ.get("CACHE_FORMAT_TEST_REDIS_URL", "")


@skipUnless(REAL_SERVER, "CACHE_FORMAT_TEST_REDIS_URL names no Valkey or Redis server")
class RealServerTests(BackendBehavior, SimpleTestCase):
    def setUp(self):
        self.prefix = f"cache-format-test:{uuid.uuid4().hex}:"
        self.client = redis.Redis.from_url(REAL_SERVER)
        self.addCleanup(self._remove_own_keys)
        self.new = JSONRedisCache(REAL_SERVER, {})
        self.old = RedisCache(REAL_SERVER, {})

    def _remove_own_keys(self):
        for key in self.client.scan_iter(match=f"*{self.prefix}*"):
            self.client.delete(key)
        self.client.close()

    def put_raw(self, key, data):
        self.client.set(self.new.make_key(key), data, ex=60)


class SettingsTests(SimpleTestCase):
    def test_a_configured_server_gets_the_json_backend(self):
        # settings.py swaps the cache under pytest, so read it in a plain process.
        script = (
            "import django; django.setup(); from django.conf import settings; import json; "
            "print('CACHE=' + json.dumps(settings.CACHES['default']['BACKEND']))"
        )
        out = subprocess.run(  # noqa: S603 - fixed arguments
            [sys.executable, "-c", script], cwd=BACKEND_ROOT, capture_output=True, text=True, check=True,
            env={**os.environ, "DJANGO_SETTINGS_MODULE": "visiban.settings", "DEBUG": "True"},
        ).stdout
        line = next(line for line in out.splitlines() if line.startswith("CACHE="))
        self.assertEqual(json.loads(line.removeprefix("CACHE=")), "visiban.cache_format.JSONRedisCache")


def modules_using_the_cache():
    """Non-test backend modules that import ``cache``/``caches`` or reach a throttle's cache."""
    found = set()
    for path in BACKEND_ROOT.rglob("*.py"):
        rel = path.relative_to(BACKEND_ROOT)
        if {"tests", "migrations", ".venv", "site-packages"} & set(rel.parts):
            continue
        for node in ast.walk(ast.parse(path.read_text())):
            imported = (
                isinstance(node, ast.ImportFrom) and node.module == "django.core.cache"
                and {"cache", "caches"} & {alias.name for alias in node.names}
            )
            written = (
                isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
                and node.func.attr in {"set", "add", "set_many", "get_or_set"}
                and isinstance(node.func.value, ast.Attribute) and node.func.value.attr == "cache"
            )
            if imported or written:
                found.add(rel.as_posix())
    return found


class InventoryTests(SimpleTestCase):
    def test_every_module_that_uses_the_cache_lists_its_shapes(self):
        listed = {name for name in CACHED_SHAPES if name.endswith(".py")}
        self.assertEqual(modules_using_the_cache(), listed, "add what the module caches to CACHED_SHAPES")


class SuiteCheckTests(SimpleTestCase):
    """The conftest check sees what tests cache, and would fail on a bad value."""

    def setUp(self):
        self.addCleanup(cache_format_check.take_problems)

    @override_settings(CACHES={"default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache", "LOCATION": "cache-format-check",
    }})
    def test_a_value_that_would_not_survive_is_reported(self):
        cache = caches["default"]
        cache.set("fine", (1, {2: NOW}))
        cache.add("fine-too", 1)
        cache.get_or_set("computed", lambda: [1.5])
        cache.set_many({"many": {"a"}})
        self.assertEqual(cache_format_check.take_problems(), [])
        cache.set("user", AnonymousUser())
        cache.add("span", timedelta(1))
        with mock.patch.object(cache_format_check, "round_trip", return_value=[1]):
            cache.set("changed", (1,))
        problems = cache_format_check.take_problems()
        self.assertEqual([p.split(":")[0] for p in problems], ["user", "span", "changed"])
