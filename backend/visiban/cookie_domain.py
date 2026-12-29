"""Validation of the optional ``CSRF_COOKIE_DOMAIN`` env var (#3579).

A browser silently drops a cookie whose ``Domain`` it cannot use, which shows up
as sign-in or every save failing with no hint why. Refusing the value at startup
names the mistake instead.
"""

import re

from django.core.exceptions import ImproperlyConfigured

# Django's default cookie name, and the one used with a shared domain. A separate
# name because a browser may still hold a host-only ``csrftoken`` next to the
# shared cookie, and browsers disagree on which of two same-named cookies comes
# first (WebKit does not list them oldest first), so the web app and Django could
# each pick a different one and every save would fail.
DEFAULT_CSRF_COOKIE_NAME = "csrftoken"
SHARED_CSRF_COOKIE_NAME = "csrftoken_shared"

_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", re.IGNORECASE | re.ASCII)


def parse_csrf_cookie_domain(raw):
    """Return the cookie domain, or ``None`` (a host-only cookie) when unset.

    Never returns ``""``. A leading dot is accepted and dropped: browsers ignore
    it, but Django's Referer check would read it as "every subdomain".
    Public suffixes such as ``co.uk`` are not detected here; browsers refuse them.
    """
    value = (raw or "").strip()
    if not value:
        return None
    value = value.removeprefix(".")
    labels = value.split(".")
    if (
        len(labels) < 2
        or not all(_LABEL.fullmatch(label) for label in labels)
        # No top-level domain is numeric, so this is an IPv4 address or a typo.
        or labels[-1].isdigit()
    ):
        raise ImproperlyConfigured(
            f"CSRF_COOKIE_DOMAIN={value!r} is not a cookie domain. Set it to the parent "
            "domain the web app and API hostnames share, such as example.com: no "
            "scheme, port, path, spaces, IP address or single-word name. Leave it "
            "unset when both use one hostname."
        )
    return value
