"""Clearing a login lockout deletes the buckets allauth actually wrote (#3599).

``clear_login_lockout`` builds cache keys with allauth's internal helpers. A key
built differently from the one allauth reads would delete nothing and raise
nothing, so these tests count real units through ``ratelimit.consume`` before
and after the clear.
"""

import copy
import threading
import time
from unittest.mock import patch

from allauth.core.internal import ratelimit
from django.contrib.sites.models import Site
from django.core.cache import cache
from django.db import connections
from django.test import RequestFactory, TestCase

from accounts.adapter import RegistrationAdapter, account_lockout_cache_seed, clear_login_lockout
from accounts.models import User

APP = "allauth.account"
ACTION = "login_failed"
KEY_LIMIT = 5


def _request(ip="192.0.2.1"):
    return RequestFactory().post("/api/v1/auth/login/", REMOTE_ADDR=ip)


def _consume(key, *, ip="192.0.2.1", dry_run=False):
    return ratelimit.consume(_request(ip), app=APP, action=ACTION, key=key, dry_run=dry_run)


def _rate(per):
    (rate,) = [r for r in ratelimit.get_rates(app=APP, action=ACTION) if r.per == per]
    return rate


def _cache_key(request, per, key=None):
    return ratelimit.get_cache_key(request, app=APP, action=ACTION, rate=_rate(per), key=key)


class ClearLoginLockoutTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.user = User.objects.create_user(username="Robin", email="shared@example.com")

    def _attempt_key(self, **credentials):
        return RegistrationAdapter()._get_login_attempts_cache_key(_request(), **credentials)

    def _fill(self, key):
        # A new address each time, so only the per-account rate is reached.
        for i in range(KEY_LIMIT):
            self.assertTrue(_consume(key, ip=f"198.51.100.{i + 1}"))
        self.assertFalse(_consume(key, ip="198.51.100.99", dry_run=True))

    def test_clears_the_account_bucket(self):
        key = self._attempt_key(username="Robin")
        self.assertEqual(key, account_lockout_cache_seed(Site.objects.get_current().domain, self.user))
        self._fill(key)
        clear_login_lockout(_request(), self.user)
        self.assertTrue(_consume(key, dry_run=True))

    def test_clears_the_submitted_string_bucket_of_a_shared_email(self):
        """A shared email resolves to no one account, so allauth's own key is used."""
        User.objects.create_user(username="other", email="shared@example.com")
        key = self._attempt_key(email="Shared@example.com")
        self.assertNotEqual(key, self._attempt_key(username="Robin"))
        self._fill(key)
        clear_login_lockout(_request(), self.user)
        self.assertTrue(_consume(key, dry_run=True))

    def test_clears_the_submitted_string_bucket_of_the_username(self):
        """The username typed in another case names no account."""
        key = self._attempt_key(username="ROBIN")
        self.assertNotEqual(key, self._attempt_key(username="Robin"))
        self._fill(key)
        clear_login_lockout(_request(), self.user)
        self.assertTrue(_consume(key, dry_run=True))

    def test_an_empty_email_falls_back_to_the_username(self):
        self.assertEqual(
            self._attempt_key(email="", username="Robin"), self._attempt_key(username="Robin")
        )

    def test_keeps_the_per_ip_bucket(self):
        key = self._attempt_key(username="Robin")
        self.assertTrue(_consume(key))
        ip_bucket = _cache_key(_request(), "ip")
        self.assertEqual(len(cache.get(ip_bucket)), 1)
        clear_login_lockout(_request(), self.user)
        self.assertIsNone(cache.get(_cache_key(_request(), "key", key)))
        self.assertEqual(len(cache.get(ip_bucket)), 1)

    def test_clears_while_an_attempt_holds_the_bucket_lock(self):
        key = self._attempt_key(username="Robin")
        self._fill(key)
        with ratelimit.cache_lock(_cache_key(_request(), "key", key)) as locked:
            self.assertTrue(locked)
            clear_login_lockout(_request(), self.user)
        self.assertTrue(_consume(key, dry_run=True))


class _SlowReadCache:
    """A cache whose reads are slow to return, so an unlocked read and write interleave."""

    def __init__(self, inner):
        self._inner = inner

    def get(self, *args, **kwargs):
        value = copy.copy(self._inner.get(*args, **kwargs))
        time.sleep(0.005)
        return value

    def __getattr__(self, name):
        return getattr(self._inner, name)


class SimultaneousAttemptTests(TestCase):
    def test_simultaneous_attempts_stay_within_the_limit(self):
        """No ORM in the threads: the bucket lives in the cache only."""
        cache.clear()
        self.addCleanup(cache.clear)
        attempts = 20
        barrier = threading.Barrier(attempts)
        results = []

        def attempt(i):
            try:
                barrier.wait()
                results.append(bool(_consume("one-account", ip=f"203.0.113.{i + 1}")))
            finally:
                connections.close_all()

        threads = [threading.Thread(target=attempt, args=(i,)) for i in range(attempts)]
        # Patched once, here in the main thread: a patch inside the threads would leak.
        with patch.object(ratelimit, "cache", _SlowReadCache(ratelimit.cache)):
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join()
        self.assertEqual(len(results), attempts)
        # An attempt that cannot get the bucket's lock in time is refused too,
        # so on a slow machine fewer than the limit may pass, never more.
        self.assertLessEqual(results.count(True), KEY_LIMIT)
        self.assertGreater(results.count(True), 0)
