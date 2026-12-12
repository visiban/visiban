"""gc.freeze() after startup runs in the server entrypoints only (#3008).

``visiban/asgi.py`` and ``visiban/wsgi.py`` call ``visiban.gc_policy.freeze_startup_heap()``.
It must freeze when a server loads them, and must not freeze a test process that imports
``visiban.asgi`` (about 15 test modules do). The guard reads
``settings.GC_FREEZE_AFTER_STARTUP`` and must treat a missing setting as off (#1075).

The entrypoint cases run in a subprocess, the pattern of test_silenced_system_checks_env.py:
freezing this process, or reloading settings in it, would leak into later tests.
"""

import gc
import json
import os
import subprocess
import sys
from unittest import mock

from django.conf import settings
from django.test import SimpleTestCase, override_settings

from visiban import gc_policy

_BACKEND_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

_BASE_ENV = {
    "DEBUG": "true",
    "DJANGO_SECRET_KEY": "test-secret-key-not-change-me-in-production",
    "DATABASE_URL": "sqlite:///dev.db",
}

_SCRIPT = """\
import gc, json, os, sys
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "visiban.settings")
import importlib
# Some interpreters freeze a few hundred objects at startup (a site hook); count only
# what the import froze.
baseline = gc.get_freeze_count()
importlib.import_module(sys.argv[1])
from django.conf import settings
print(json.dumps({"frozen": gc.get_freeze_count() - baseline, "setting": settings.GC_FREEZE_AFTER_STARTUP,
                  "urlconf_loaded": settings.ROOT_URLCONF in sys.modules}))
"""


def _load_entrypoint(module, extra=None):
    env = {
        **_BASE_ENV,
        **(extra or {}),
        "PATH": os.environ.get("PATH", ""),
        "PYTHONPATH": _BACKEND_DIR,
    }
    result = subprocess.run(
        [sys.executable, "-c", _SCRIPT, module],
        env=env, cwd=_BACKEND_DIR, capture_output=True, text=True, timeout=120,
    )
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout.strip().splitlines()[-1])


class FreezeStartupHeapGuardTests(SimpleTestCase):
    databases = []

    def _call(self, **kwargs):
        with mock.patch.object(gc_policy, "gc") as fake_gc:
            froze = gc_policy.freeze_startup_heap(**kwargs)
        return froze, fake_gc

    def test_setting_absent_does_not_freeze(self):
        with override_settings():
            del settings.GC_FREEZE_AFTER_STARTUP
            self.assertFalse(hasattr(settings, "GC_FREEZE_AFTER_STARTUP"))
            froze, fake_gc = self._call()
        self.assertFalse(froze)
        fake_gc.freeze.assert_not_called()
        fake_gc.collect.assert_not_called()

    def test_setting_false_does_not_freeze(self):
        with override_settings(GC_FREEZE_AFTER_STARTUP=False):
            froze, fake_gc = self._call()
        self.assertFalse(froze)
        fake_gc.freeze.assert_not_called()

    def test_only_true_enables_it(self):
        # A string or other truthy value is not a decision to freeze.
        for value in ("true", 1, "false", None):
            with self.subTest(value=value), override_settings(GC_FREEZE_AFTER_STARTUP=value):
                froze, fake_gc = self._call()
                self.assertFalse(froze)
                fake_gc.freeze.assert_not_called()

    def test_setting_true_collects_then_freezes(self):
        with override_settings(GC_FREEZE_AFTER_STARTUP=True):
            froze, fake_gc = self._call()
        self.assertTrue(froze)
        self.assertEqual([c[0] for c in fake_gc.method_calls], ["collect", "freeze"])

    def test_explicit_argument_overrides_setting(self):
        with override_settings(GC_FREEZE_AFTER_STARTUP=True):
            froze, fake_gc = self._call(enabled=False)
        self.assertFalse(froze)
        fake_gc.freeze.assert_not_called()

    def test_off_under_the_test_runner(self):
        # The default, unless the environment says otherwise: pytest must never freeze.
        if "GC_FREEZE_AFTER_STARTUP" not in os.environ:
            self.assertIs(settings.GC_FREEZE_AFTER_STARTUP, False)
        import visiban.asgi  # noqa: F401 - the import is what is under test

        # A server process freezes ~180,000 objects. A site hook in some local interpreters
        # freezes a few hundred at startup, so the bound is "nothing like a server", not 0.
        self.assertLess(gc.get_freeze_count(), 10_000)


class EntrypointFreezeTests(SimpleTestCase):
    databases = []

    def test_asgi_freezes_in_a_server_process(self):
        out = _load_entrypoint("visiban.asgi")
        self.assertIs(out["setting"], True)
        self.assertGreater(out["frozen"], 50_000)
        # The URLconf (every view and serializer) is imported before the freeze.
        self.assertTrue(out["urlconf_loaded"])

    def test_wsgi_freezes_in_a_server_process(self):
        out = _load_entrypoint("visiban.wsgi")
        self.assertGreater(out["frozen"], 50_000)

    def test_env_var_turns_it_off(self):
        out = _load_entrypoint("visiban.asgi", {"GC_FREEZE_AFTER_STARTUP": "false"})
        self.assertIs(out["setting"], False)
        self.assertEqual(out["frozen"], 0)

    def test_settings_alone_do_not_freeze(self):
        # Importing settings (manage.py commands, workers) is not a server entrypoint.
        out = _load_entrypoint("django.conf")
        self.assertEqual(out["frozen"], 0)
