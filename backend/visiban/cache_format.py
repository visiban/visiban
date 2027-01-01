"""The Valkey/Redis cache stores JSON.

Django's ``RedisCache`` pickles every value except plain integers. This backend
stores JSON instead, so an entry is plain data that any tool can read.
``settings.CACHES`` uses it wherever a Valkey or Redis server is configured;
tests use ``LocMemCache``, and
``backend/conftest.py`` checks every value they cache against this format.

**What round-trips.** ``None``, ``bool``, ``int``, ``float``, ``str``, ``list``
and ``dict``, plus the types JSON has no spelling for and would otherwise change
without a word: tuples, dict keys that are not strings, sets, ``datetime``,
``date``, ``Decimal``, ``UUID`` and ``bytes``. Those are written as an object
with a single ``$``-prefixed key (``{"$tuple": [1, 2]}``). A dict of the
caller's own that has a ``$`` key is written as pairs, so a cached value can
never be mistaken for one of these. Callers rely on the types: the dimension
matrix compares cached tuples with a cursor tuple and looks its counts up by
integer field id.

Subclasses of ``str``, ``int``, ``float``, ``list`` and ``dict`` (enum members,
DRF's ``ReturnDict``) come back as the plain type, which compares equal.
Everything else, a model instance or a named tuple for example, raises
``TypeError`` when it is stored: cache the fields, not the object.

**Integers stay raw**, exactly as in Django's own serializer, so the server's
atomic ``INCR`` keeps working on counters.

**An entry that cannot be read is a miss.** ``get`` returns the default and
``get_many`` leaves the key out. The entry is dropped as well, because a miss
that still occupies its key would make the ``add`` that usually follows fail.

**Keys are separate from the pickled format's.** Releases before 1.3 write
pickled values under ``:<version>:<key>``; this backend puts ``json:`` in front.
During a rolling upgrade, or after a rollback, both kinds of process share one
server, and neither format can be read as the other. So each version sees the
other's entries as absent. The costs, and why they are acceptable:

- rate-limit windows, failed-login lockouts and one-time claims start empty once
  per upgrade, and while both versions serve each keeps its own counts. Most
  windows are an hour or less (invite emails use a day), the server may already
  drop any of these early (``volatile-lru``), and only an operator can start an
  upgrade;
- a WebSocket ticket is honored only by the version that issued it. It is refused
  by the other, never accepted twice, and lives for seconds;
- an entry evicted by only one version would outlive the change it was evicted
  for, so ``delete`` and ``delete_many`` remove the older key too. That needs no
  reading of it. A lock or slot of the same name held by an older process is
  released early by this, which those callers already tolerate (the key can
  expire under them).

Old entries are never read, and expire on their own TTL.
"""

import base64
import json

# Bound here so that a test which watches ``json.loads`` to see whether an
# uploaded file was parsed does not also see the cache reading its own entries.
from json import loads as _json_loads
import logging
from datetime import date, datetime
from decimal import Decimal
from uuid import UUID

from django.core.cache.backends.redis import RedisCache, RedisCacheClient
from django.utils.functional import Promise

logger = logging.getLogger(__name__)

KEY_MARKER = "json:"


class UnreadableCacheEntry(Exception):
    """A stored value is not in this module's format."""


def _encode(value):
    """*value* as plain JSON types; ``TypeError`` for a type that would not come back."""
    if value is None or isinstance(value, (str, int, float)):
        return value
    if isinstance(value, dict):
        if all(isinstance(key, str) and not key.startswith("$") for key in value):
            return {key: _encode(item) for key, item in value.items()}
        return {"$dict": [[_encode(key), _encode(item)] for key, item in value.items()]}
    if isinstance(value, list):
        return [_encode(item) for item in value]
    # type(), not isinstance(): a named tuple would come back without its names.
    if type(value) is tuple:
        return {"$tuple": [_encode(item) for item in value]}
    if isinstance(value, set):
        return {"$set": [_encode(item) for item in value]}
    if isinstance(value, frozenset):
        return {"$frozenset": [_encode(item) for item in value]}
    if isinstance(value, datetime):  # before date, its base class
        return {"$datetime": value.isoformat()}
    if isinstance(value, date):
        return {"$date": value.isoformat()}
    if isinstance(value, Decimal):
        return {"$decimal": str(value)}
    if isinstance(value, UUID):
        return {"$uuid": value.hex}
    if isinstance(value, bytes):
        return {"$bytes": base64.b64encode(value).decode("ascii")}
    if isinstance(value, Promise):  # a lazy translation: text once rendered
        return str(value)
    raise TypeError(
        f"{type(value).__name__} can't be stored in the cache; cache plain data instead (see visiban/cache_format.py)"
    )


_DECODERS = {
    "$dict": dict,
    "$tuple": tuple,
    "$set": set,
    "$frozenset": frozenset,
    "$datetime": datetime.fromisoformat,
    "$date": date.fromisoformat,
    "$decimal": Decimal,
    "$uuid": UUID,
    "$bytes": base64.b64decode,
}


def _decode_object(obj):
    """``json`` object hook; called innermost first, so the parts are decoded already."""
    for key in obj:
        if key.startswith("$"):
            # KeyError for an unknown name: written by something newer, or damaged.
            return _DECODERS[key](obj[key])
    return obj


class JSONCacheSerializer:
    """``dumps``/``loads`` in the shape Django's Redis cache client expects."""

    def dumps(self, obj):
        # type(), not isinstance(): a bool is an int too, and must come back a bool.
        if type(obj) is int:
            return obj
        return json.dumps(_encode(obj), separators=(",", ":")).encode("ascii")

    def loads(self, data):
        try:
            return int(data)
        except ValueError:
            pass
        try:
            # Most entries hold no marked value, and the hook is a Python call
            # per object: about 15 ms on a large shared board.
            return _json_loads(data, object_hook=_decode_object if b'"$' in data else None)
        except Exception as exc:  # noqa: BLE001 - whatever is wrong with the bytes, they are not an entry of ours
            # Not chained: a parser error can quote the stored value.
            raise UnreadableCacheEntry(type(exc).__name__) from None


class JSONRedisCacheClient(RedisCacheClient):
    def __init__(self, servers, **options):
        # Passing another serializer in OPTIONS is a TypeError, not an override:
        # the key marker promises that everything under it is JSON.
        super().__init__(servers, serializer=JSONCacheSerializer, **options)

    def get(self, key, default):
        data = self.get_client(key).get(key)
        if data is None:
            return default
        try:
            return self._serializer.loads(data)
        except UnreadableCacheEntry as exc:
            self._drop_unreadable(key, data, exc)
            return default

    def get_many(self, keys):
        keys = list(keys)
        found = {}
        for key, data in zip(keys, self.get_client(None).mget(keys)):
            if data is None:
                continue
            try:
                found[key] = self._serializer.loads(data)
            except UnreadableCacheEntry as exc:
                self._drop_unreadable(key, data, exc)
        return found

    def _drop_unreadable(self, key, data, exc):
        """Remove *key* if it still holds *data*, so the miss is a real one.

        Best effort: the caller gets its miss whether or not this works. The
        comparison keeps a good value another process stored in the meantime.
        The key is not logged, because it can be a credential (a session key).
        """
        logger.warning("Dropped a cache entry that could not be read (%s).", exc)
        try:
            with self.get_client(key, write=True).pipeline() as pipe:
                pipe.watch(key)
                if pipe.get(key) == data:
                    pipe.multi()
                    pipe.delete(key)
                    pipe.execute()
        except self._lib.RedisError:
            pass

    def delete_pair(self, key, older_key):
        """Delete both in one round trip; whether *key* existed."""
        pipe = self.get_client(key, write=True).pipeline(transaction=False)
        pipe.delete(key)
        pipe.delete(older_key)
        return bool(pipe.execute()[0])


class JSONRedisCache(RedisCache):
    """``RedisCache`` storing JSON under its own keys. See the module docstring."""

    def __init__(self, server, params):
        super().__init__(server, params)
        self._class = JSONRedisCacheClient

    def _older_key(self, key, version=None):
        """Where a release before 1.3 keeps *key*."""
        return super().make_key(key, version=version)

    def make_key(self, key, version=None):
        # Here and not in KEY_PREFIX, so a settings include that sets its own
        # prefix still gets keys no older process reads.
        return KEY_MARKER + super().make_key(key, version=version)

    def delete(self, key, version=None):
        # The return value is about the new key alone: a one-time claim is
        # decided by it (accounts/ws_auth.py).
        return self._cache.delete_pair(
            self.make_and_validate_key(key, version=version), self._older_key(key, version=version)
        )

    def delete_many(self, keys, version=None):
        keys = list(keys)
        super().delete_many(keys, version=version)
        if keys:
            self._cache.delete_many([self._older_key(key, version=version) for key in keys])
