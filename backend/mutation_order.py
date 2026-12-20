"""pytest plugin for the mutation runner: run the tests that need no database first.

pytest-django sorts collected tests into Django ``TestCase`` tests, then transactional
tests, then tests that use no database, so the pure-helper gap tests (``SimpleTestCase``,
most of the ``*_mutation_gaps_*`` files) run after every database test however
``mutmut_config.py`` orders the files. Under ``-x`` that makes a mutant only a pure-helper
test kills cost as much as the database part of the list. This hook runs after
pytest-django's sort and moves the no-database tests to the front, keeping their order and
the database tests' order. It changes which test fails first, never the set of tests that
run, so a mutant's verdict is the same (#3277).

Loaded only by ``mutmut_config.runner_command`` (``-p mutation_order``); the ordinary test
jobs do not use it.
"""

import pytest


def _uses_db(item: pytest.Item) -> bool:
    from django.test import TransactionTestCase

    cls = getattr(item, "cls", None)
    if cls is not None and issubclass(cls, TransactionTestCase):
        return True
    if item.get_closest_marker("django_db") is not None:
        return True
    fixtures = getattr(item, "fixturenames", ())
    return any(f in fixtures for f in ("db", "transactional_db", "live_server"))


@pytest.hookimpl(trylast=True)
def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    no_db = [item for item in items if not _uses_db(item)]
    if not no_db:
        return
    db = [item for item in items if _uses_db(item)]
    items[:] = no_db + db
