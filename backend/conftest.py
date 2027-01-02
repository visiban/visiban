"""Root pytest configuration for the backend suite (#2488, #2490).

Test-only fast password hasher. Production uses Django's default PBKDF2 at
~1M iterations, which made every ``create_user()`` / ``set_password()`` in the
suite cost ~100 ms and dominated CI shard time. Under pytest the preferred
hasher is swapped for MD5, which is fast and deterministic.

This lives here, not in ``visiban/settings.py``: the ``_TESTING`` flag there is
``"pytest" in sys.modules``, so a production process that merely imported
pytest would silently hash with MD5. A conftest only ever loads under pytest.

Tests that assert real hashing behavior (hash format, ``must_update`` upgrades)
opt back in with ``@override_settings(PASSWORD_HASHERS=[...])`` -- see
``docs/development/testing.md``.

Every value a test caches is also checked against the JSON format production
stores (``boards/tests/cache_format_check.py``), because ``LocMemCache`` would
accept values a real server could not hand back.

#2490 adds the ``migrations`` marker guard and the pg_trgm pre_migrate receiver
below the hasher hook. Last is the VACUUM after each ``slow`` test class.
"""

import pytest
from pytest_django.plugin import blocking_manager_key

# The database name before pytest-django swaps in the test database's.
_configured_db_name = pytest.StashKey[str]()

# Test-only hasher: never reachable from a production settings module.
# PBKDF2 stays second so a fixture carrying a real production hash still verifies
# (Django checks a stored hash with whichever listed hasher matches its prefix);
# new hashes are always MD5, the first entry.
FAST_TEST_PASSWORD_HASHERS = [
    "django.contrib.auth.hashers.MD5PasswordHasher",
    "django.contrib.auth.hashers.PBKDF2PasswordHasher",
]


@pytest.hookimpl(trylast=True)
def pytest_configure(config):
    # trylast: pytest-django must have configured settings first.
    from django.conf import settings
    from django.contrib.auth import hashers
    from django.test.signals import setting_changed

    settings.PASSWORD_HASHERS = FAST_TEST_PASSWORD_HASHERS
    # Drop any hasher cache built before the swap.
    setting_changed.send(
        sender=settings._wrapped.__class__,
        setting="PASSWORD_HASHERS",
        value=FAST_TEST_PASSWORD_HASHERS,
        enter=True,
    )
    hashers.get_hashers.cache_clear()
    hashers.get_hashers_by_algorithm.cache_clear()

    from boards.tests import cache_format_check

    cache_format_check.install()


@pytest.fixture(autouse=True)
def _cached_values_fit_the_production_format():
    """Fail a test that cached a value ``visiban.cache_format`` would not return unchanged."""
    yield
    from boards.tests import cache_format_check

    problems = cache_format_check.take_problems()
    assert not problems, "cached values the production cache can't store as they are: " + "; ".join(problems)


@pytest.fixture(autouse=True)
def _isolate_process_global_state():
    """After every test, reseed ``random`` and empty the in-memory channel layer (#2815).

    Runs at teardown, so it protects the test after the one that leaked; the
    first test of a class that seeds ``random`` in ``setUpTestData`` still sees
    that seed. Two process-wide objects outlive a test, and together they
    failed ``groups/tests/test_group_consumer_access_recheck.py`` in full runs
    only. Reproduced with reset off by these four node ids, in this order:
    ``boards/tests/test_seed_demo_data.py::SeedCreateTests::test_label_names``,
    ``accounts/tests/test_ws_credential_revocation_e2e.py``,
    ``boards/tests/test_seed_demo_data.py::SeedResetDatabaseTests::test_reset_signs_everyone_out_and_removes_visitor_leftovers``,
    ``groups/tests/test_group_consumer_access_recheck.py``.

    The global ``random`` stream: ``seed_demo_data`` calls ``random.seed(42)``
    on the module-level generator, and a default run always makes the same
    draws, so every in-process run leaves ``random`` in the same state. The
    credential-revocation sockets opened after one run and the recheck sockets
    opened after the next (``SeedResetDatabaseTests`` is a TransactionTestCase,
    so it runs between them) draw from that same state, and Channels'
    ``InMemoryChannelLayer.new_channel`` names channels with ``random.choice``:
    the recheck tests are handed the credential-revocation tests' channel
    names.

    The channel layer: ``get_channel_layer()`` caches one
    ``InMemoryChannelLayer`` for the whole process. A credential-revocation
    test ends on a server-side close it never answers with a disconnect, so
    the consumer's ``group_discard`` never runs and its channel stays in
    ``board_<id>``. The reset-database seed restarts the id sequences, so the
    boards it creates reuse those ids, and the ``board_event`` frames it
    broadcasts are queued for the dead channels. A recheck ``GroupConsumer``
    handed one of those names receives that frame, has no handler for it,
    and dies with ``ValueError: No handler for message type board_event``.

    Either step alone breaks that chain; both stay because each closes a
    separate leak. Reseeded, not restored: restoring the state a test started
    with would hand the next test the very sequence this one drew. A test
    that wants a deterministic stream still seeds it itself, as
    ``seed_demo_data`` does. Emptying the layer means no test receives
    another test's frames, whatever channel name it is given.

    The reset itself is ``boards.tests.suite_isolation.reset_process_global_state``,
    imported here at teardown (Django is configured by then), so its test can
    call it directly and patch it.
    """
    yield
    from boards.tests.suite_isolation import reset_process_global_state

    reset_process_global_state()


def migrations_guard_error(items, nomigrations):
    """Return an error message when a `migrations` test would run without migrations.

    Why fail instead of skip: under --nomigrations the test DB is built straight
    from the models, so a test that drives the real migration graph (or reads
    rows a data migration seeds) would pass or fail for the wrong reason. A skip
    would hide that the full-apply coverage never ran, so this errors loudly.
    CI shards avoid it by also passing `-m "not migrations"`, which deselects
    these tests before this hook sees them.
    """
    if not nomigrations:
        return None
    marked = [i.nodeid for i in items if i.get_closest_marker("migrations")]
    if not marked:
        return None
    shown = ", ".join(marked[:3]) + (" ..." if len(marked) > 3 else "")
    return (
        f"{len(marked)} test(s) marked @pytest.mark.migrations would run with "
        f"--nomigrations ({shown}). Add -m 'not migrations' or drop --nomigrations."
    )


@pytest.hookimpl(trylast=True)
def pytest_collection_modifyitems(config, items):
    # trylast: must run after the -m deselection in _pytest.mark, so `items` is
    # exactly what will execute.
    message = migrations_guard_error(items, config.getoption("nomigrations", default=False))
    if message:
        raise pytest.UsageError(message)


def _create_pg_extensions(sender, using="default", **kwargs):
    """Create the Postgres extensions the models' indexes need, before tables.

    Why: migration boards.0030 runs CREATE EXTENSION pg_trgm, and Card declares
    GIN indexes on gin_trgm_ops. Under --nomigrations the schema is built straight
    from the models and 0030 never runs, so without this the Card table fails to
    create on Postgres. The full-migration job still proves 0030 itself.
    """
    from django.db import connections

    connection = connections[using]
    if connection.vendor != "postgresql":
        return
    with connection.cursor() as cursor:
        cursor.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")


def pytest_sessionstart(session):
    # A separate hook from the hasher's pytest_configure above (one name per
    # module); runs before any fixture builds the test DB.
    from django.conf import settings

    session.config.stash[_configured_db_name] = str(settings.DATABASES["default"]["NAME"])
    if session.config.getoption("nomigrations", default=False):
        from django.db.models.signals import pre_migrate

        pre_migrate.connect(_create_pg_extensions, dispatch_uid="visiban_2490_pg_extensions")


@pytest.hookimpl(wrapper=True)
def pytest_runtest_teardown(item, nextitem):
    """VACUUM after a class that ran ``slow`` tests; see ``vacuum_dead_tables``.

    A hook, and after the ``yield``, because by then the class teardown has
    rolled back ``setUpTestData`` and no transaction is open. A class fixture
    would have no such ordering against ``TestCase``'s own class teardown.
    """
    result = yield
    from boards.tests.suite_isolation import is_slow_class_boundary, vacuum_dead_tables

    if is_slow_class_boundary(item, nextitem):
        from django.db import connection

        # An unchanged name means no test database was set up, and the
        # connection still points at the configured one: leave it alone.
        # No recorded name means pytest_sessionstart did not run: skip.
        configured = item.config.stash.get(_configured_db_name, None)
        if configured is not None and str(connection.settings_dict["NAME"]) != configured:
            with item.config.stash[blocking_manager_key].unblock():
                vacuum_dead_tables()
    return result
