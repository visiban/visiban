"""Freeze the startup heap out of the garbage collector's reach (#3008).

Why this module exists
----------------------
Django, DRF, drf-spectacular and the app create about 190,000 long-lived objects
at import. Every full (generation 2) collection walks all of them, so on a light
request a full collection costs several times the request itself: about 35ms
locally and about 60ms on the NUC runner, against a ``card_search`` request of
about 20ms of real work. #3007 measured that tail and fixed the part of each pause
caused by a retained response (``visiban/schema_view_ref.py``).

That fix made full collections *more frequent*, which is the #3008 finding.
CPython (3.12) runs a full collection only when the objects promoted into the
oldest generation since the last one exceed 25% of the objects that survived it
(``long_lived_pending > long_lived_total / 4``). The retained response had been
~107,000 of those survivors, so removing it lowered the threshold, and each
``card_search`` request promotes about the same number of objects as before. A
full collection that had landed on 2-3 of 40 timed requests now lands on 3-4, and
the nearest-rank p95 (the 38th of 40) is a collection on every run.

``gc.freeze()`` moves every object alive at that moment into a permanent
generation the collector never scans. Full collections then walk only what was
created since, so a pause drops to a few milliseconds. They also run more often
(the 25% threshold is now measured against a small heap), which costs a few
milliseconds of median; the trade is measured in
``docs/development/nightly-load-test-card-search-history.md``.

Where it runs, and where it must not
------------------------------------
``visiban/asgi.py`` and ``visiban/wsgi.py`` call ``freeze_startup_heap()`` once,
after the application object exists. Both production (``daphne
visiban.asgi:application``) and the nightly load test (daphne's ``runserver``,
which loads ``ASGI_APPLICATION``) go through ``asgi.py``.

About 15 test modules import ``visiban.asgi``, some with a reload, so the call is
gated on ``settings.GC_FREEZE_AFTER_STARTUP``. That setting defaults to off under
pytest or ``manage.py test`` and on everywhere else; ``GC_FREEZE_AFTER_STARTUP``
in the environment overrides the default either way, so an operator can turn it
off without a code change. A missing setting means off: the guard never freezes
on an absent input.
"""

import gc

from django.conf import settings

SETTING_NAME = "GC_FREEZE_AFTER_STARTUP"


def freeze_startup_heap(enabled=None):
    """Collect, then freeze, everything alive now. Returns True if it froze.

    ``enabled`` defaults to ``settings.GC_FREEZE_AFTER_STARTUP``; a missing
    setting, or any value other than ``True``, freezes nothing.
    """
    if enabled is None:
        enabled = getattr(settings, SETTING_NAME, False)
    if enabled is not True:
        return False
    # Import the URLconf, and through it every view and serializer module, before
    # freezing. daphne does not run system checks, so without this the first
    # request would import them after the freeze, and the collector would keep
    # walking them.
    from django.urls import get_resolver

    get_resolver().url_patterns  # noqa: B018 - the import is the side effect
    # Collect first so that garbage alive at startup is freed, not frozen forever.
    gc.collect()
    gc.freeze()
    return True
