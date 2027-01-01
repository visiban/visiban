"""Cross-test isolation: what one test leaves behind for the next; see ``backend/conftest.py``.

Plain helpers, not inlined in the conftest fixture and hook, so that their tests
can call them and prove each inside one test (CI's pytest-split shards do not
keep two tests of one class together).
"""
import random
import warnings

from asgiref.sync import async_to_sync

# Dead rows below this cost a scan next to nothing, and most tables stay below
# it. VACUUM of the whole database is slow.
DEAD_TUPLE_THRESHOLD = 1000


def reset_process_global_state():
    """Reseed the global ``random`` from OS entropy and empty every built in-memory layer.

    Reseeded, not restored: restoring the state a test started with would hand
    the next test the very sequence that test drew. Only a layer already built
    is touched (``channel_layers.backends``), and only an ``InMemoryChannelLayer``.
    """
    random.seed()
    from channels.layers import InMemoryChannelLayer, channel_layers

    for layer in list(channel_layers.backends.values()):
        if isinstance(layer, InMemoryChannelLayer):
            async_to_sync(layer.flush)()


def is_slow_class_boundary(item, nextitem):
    """Whether ``item`` is the last test of a ``slow`` class, with more tests to run.

    After the last test of the session there is nobody left to slow down, and
    pytest-django has torn the test database down by then.
    """
    if nextitem is None or item.get_closest_marker("slow") is None:
        return False
    return nextitem.parent is not item.parent


def vacuum_dead_tables(alias="default"):
    """Reclaim the dead rows a finished test class left, and return the tables vacuumed.

    CI's test Postgres runs with ``autovacuum=off`` (``.pg-ci-test-flags``),
    because an ANALYZE that fires mid-test records the tables as empty and the
    planner then picks nested-loop plans for the rest of the job. The price is
    that the rows a ``TestCase`` rolls back stay on disk as dead tuples, and
    every later test in the process scans them. The flow-range equivalence test
    (#2425) took 23 s alone and 106 s after one demo-site seed class had left
    ``card_movements`` at 29 MB with 0 live and 122,546 dead tuples.

    Plain ``VACUUM`` only, never ``VACUUM ANALYZE``: ANALYZE is what
    autovacuum is off to avoid.

    Does nothing off PostgreSQL, and nothing inside a transaction, where
    PostgreSQL refuses VACUUM. A database error is reported as a warning: this
    only saves time, so it must not fail the test it happens to follow.
    """
    from django.db import DatabaseError, connections

    connection = connections[alias]
    if connection.vendor != "postgresql" or connection.in_atomic_block:
        return []
    was_closed = connection.connection is None
    try:
        if not connection.get_autocommit():
            return []
        with connection.cursor() as cursor:
            # n_dead_tup is reported with a delay of up to a second or more,
            # so the rows just rolled back may not show yet. PostgreSQL 15+.
            if connection.pg_version >= 150000:
                cursor.execute("SELECT pg_stat_force_next_flush()")
            cursor.execute(
                "SELECT schemaname, relname FROM pg_stat_user_tables "
                "WHERE n_dead_tup > %s ORDER BY schemaname, relname",
                [DEAD_TUPLE_THRESHOLD],
            )
            rows = cursor.fetchall()
            quote = connection.ops.quote_name
            tables = [f"{quote(schema)}.{quote(table)}" for schema, table in rows]
            if tables:
                cursor.execute(f"VACUUM {', '.join(tables)}")
        return [table for _, table in rows]
    except DatabaseError as exc:
        warnings.warn(f"VACUUM after a slow test class failed: {exc}", stacklevel=2)
        return []
    finally:
        if was_closed:
            connection.close()
