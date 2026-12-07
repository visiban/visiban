"""Put the maintenance-state read into a fixed state before a query count (#2982).

``MaintenanceModeMiddleware`` calls ``get_maintenance_state()`` on every
non-SAFE request. That read is a 60 s ``LocMemCache`` entry backed by
``SiteSetting.get()``, which is ``get_or_create(pk=1)``. LocMem is process-wide,
so it persists across every test in a pytest-split shard, while the
``site_settings`` row does not: with ``--nomigrations`` no migration seeds it,
a ``TransactionTestCase`` flush truncates it, and a ``TestCase`` that creates it
rolls it back. So what a cache miss costs depends on what ran earlier:

* row present in this test's transaction: 1 query (the ``SELECT``);
* row absent: 4 (``SELECT``, ``SAVEPOINT``, ``INSERT``, ``RELEASE SAVEPOINT``).

A bare ``get_maintenance_state()`` in ``setUp`` (the previous warm-up) is not
enough. When an earlier test left the entry warm, it is a cache hit: it creates
no row and does not restart the TTL. If the entry then lapses (its TTL runs out,
or LocMem culls it past ``MAX_ENTRIES``) between two requests of the test, the
request being measured pays the 4-query ``get_or_create``. That is what turned
``DELETE relations/{id}/`` from 20 queries into 24 in backend-test 4/8 of main
pipeline 3164146755: the entry was set about 60 s earlier in the shard and ran
out between the test's POST and its DELETE.
"""

from accounts.models import SiteSetting, get_maintenance_state, invalidate_maintenance_mode_cache


def warm_maintenance_state():
    """Create the ``site_settings`` row in this test's transaction and re-cache the state.

    Afterwards a request's maintenance read costs nothing for the next 60 s,
    and at most one ``SELECT`` if the entry is evicted anyway, whatever ran
    before this test.
    """
    SiteSetting.get()
    # Evict first so the read below stores a fresh entry with a full TTL
    # instead of riding one an earlier test left behind.
    invalidate_maintenance_mode_cache()
    get_maintenance_state()
