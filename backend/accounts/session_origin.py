"""Which web pages may start a session (#3603, registry Rule 30).

Signing in and registering are anonymous requests, so DRF's session CSRF check
does not run on them (it runs only once a session has authenticated the
caller). ``SessionStartOriginMixin`` gives those views their own check: a
request sent by a web page must come from an origin this instance trusts, the
same set Django's CSRF check trusts (the request's own host, or an entry in
``CSRF_TRUSTED_ORIGINS``).

Why the origin and not a CSRF token: scripts and native clients post
credentials to these endpoints and read the API token from the response. They
have no page to load a CSRF cookie from, and that contract has to keep working.
"""

from urllib.parse import urlsplit

from django.conf import settings
from django.core.exceptions import DisallowedHost
from django.utils.http import is_same_domain
from rest_framework.exceptions import PermissionDenied

UNTRUSTED_ORIGIN_CODE = "untrusted_origin"
UNTRUSTED_ORIGIN_DETAIL = (
    "This request came from a web address this server doesn't accept sign-ins from."
)

# ``none`` is a request the person started themselves, not one a page sent.
_OWN_FETCH_SITES = frozenset({"same-origin", "none"})


def origin_is_trusted(request, origin: str) -> bool:
    """True when *origin* is one Django's CSRF check accepts for *request*.

    The rule of ``CsrfViewMiddleware._origin_verified``, which is private and
    reads only the ``Origin`` header; ``test_session_origin_3603`` compares the
    two so they cannot drift. The text ``null`` (a page with an opaque origin)
    is never trusted.
    """
    try:
        own = f"{'https' if request.is_secure() else 'http'}://{request.get_host()}"
    except DisallowedHost:
        own = None
    if own is not None and origin == own:
        return True
    if origin in settings.CSRF_TRUSTED_ORIGINS:
        return True
    try:
        parsed = urlsplit(origin)
    except ValueError:
        return False
    for trusted in settings.CSRF_TRUSTED_ORIGINS:
        if "*" not in trusted:
            continue
        pattern = urlsplit(trusted)
        if parsed.scheme == pattern.scheme and is_same_domain(parsed.netloc, pattern.netloc.lstrip("*")):
            return True
    return False


def _origin_of_url(url: str) -> str:
    """The ``scheme://host[:port]`` of *url*, or ``""``, which is never trusted."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return ""
    return f"{parts.scheme}://{parts.netloc}" if parts.scheme and parts.netloc else ""


def request_may_start_session(request) -> bool:
    """True when *request* may start a session, judged by where it was sent from.

    The first header present decides:

    1. ``Origin`` must be trusted (``origin_is_trusted``).
    2. ``Sec-Fetch-Site`` must be ``same-origin`` or ``none``.
    3. ``Referer`` must be on a trusted origin.

    **None of the three present: allowed, on purpose.** This is the one guard
    here whose missing input does not refuse. Browsers put ``Origin`` on every
    POST and a page cannot remove or change it, so a request with none of these
    headers was not sent by a web page. It is a script or a native client that
    supplies its own credentials, and refusing it would break the documented
    token sign-in.
    """
    origin = request.META.get("HTTP_ORIGIN")
    if origin is not None:
        return origin_is_trusted(request, origin)
    fetch_site = request.META.get("HTTP_SEC_FETCH_SITE")
    if fetch_site is not None:
        return fetch_site.strip().lower() in _OWN_FETCH_SITES
    referer = request.META.get("HTTP_REFERER")
    if referer is not None:
        return origin_is_trusted(request, _origin_of_url(referer))
    return True


class SessionStartOriginMixin:
    """For an anonymous DRF view whose POST can sign the caller in.

    Runs ahead of authentication and throttling, so a refused request does not
    use up the caller's sign-in or registration budget. Raises
    ``PermissionDenied`` itself instead of being a permission class: DRF turns
    a failed permission on an anonymous request into a ``401``, and this
    refusal does not mean "sign in first".
    """

    def initial(self, request, *args, **kwargs):
        if request.method == "POST" and not request_may_start_session(request):
            # ``detail`` first: the sign-in form shows the first value of the body.
            raise PermissionDenied(
                {"detail": UNTRUSTED_ORIGIN_DETAIL, "code": UNTRUSTED_ORIGIN_CODE},
                code=UNTRUSTED_ORIGIN_CODE,
            )
        super().initial(request, *args, **kwargs)
