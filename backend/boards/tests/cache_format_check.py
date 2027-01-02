"""Check every value the suite caches against the production cache format.

Tests run on ``LocMemCache``, which pickles, so a value that
``visiban.cache_format`` cannot store, or would hand back changed, would pass
every test and break only on a real server. ``install()`` (called once from
``backend/conftest.py``) watches what reaches ``LocMemCache``; the autouse
fixture there fails the test that cached such a value. The failure is raised at
teardown, not at the write, because several callers treat any cache error as an
outage and carry on.
"""
import functools

from django.core.cache.backends.locmem import LocMemCache

from visiban.cache_format import JSONCacheSerializer

_problems: list[str] = []


def round_trip(value):
    """*value* as a real server would hand it back."""
    serializer = JSONCacheSerializer()
    stored = serializer.dumps(value)
    # redis-py sends an int as its decimal digits.
    return serializer.loads(str(stored).encode() if isinstance(stored, int) else stored)


def check(key, value):
    try:
        returned = round_trip(value)
    except Exception as exc:  # noqa: BLE001 - reported as the test's failure
        _problems.append(f"{key}: {type(exc).__name__}: {exc}")
        return
    if returned != value:
        _problems.append(f"{key}: a {type(value).__name__} comes back changed")


def take_problems():
    found = list(_problems)
    _problems.clear()
    return found


def _watched(method):
    @functools.wraps(method)
    def write(self, key, value, *args, **kwargs):
        result = method(self, key, value, *args, **kwargs)
        check(key, value)
        return result

    write.cache_format_checked = True
    return write


def install():
    for name in ("add", "set"):
        method = getattr(LocMemCache, name)
        if not getattr(method, "cache_format_checked", False):
            setattr(LocMemCache, name, _watched(method))
