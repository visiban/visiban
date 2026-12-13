"""Validation of the operator-set GitLab base URL for the Git Lens (#1645).

``GIT_LENS_GITLAB_URL`` points the lens at a self-managed GitLab instead of
gitlab.com. It is read from the environment only, never from a board setting:
a board admin who could choose the host would turn the lens into a server-side
request forgery primitive, and would also choose where the instance token
(``GIT_LENS_GITLAB_TOKEN``) is sent.

Pure standard library on purpose: ``settings.py`` imports this module to refuse
a bad value at boot, before Django is configured.
"""
from __future__ import annotations

import re
import urllib.parse

DEFAULT_GITLAB_URL = "https://gitlab.com"
_MAX_LENGTH = 2048
# One path segment of a GitLab served under a relative URL root
# ("https://example.com/gitlab"). Percent-escapes, dot segments and anything a
# browser or proxy might normalize differently are refused, so the URL the lens
# builds and the URL the operator wrote always name the same resource.
_SEGMENT_RE = re.compile(r"^[A-Za-z0-9_~-][A-Za-z0-9._~-]*$")


class InvalidGitLabURL(ValueError):
    """``GIT_LENS_GITLAB_URL`` is not an acceptable base URL.

    The message never repeats the value: an operator who pasted a URL with a
    token in its userinfo must not find that token in a crash log.
    """


def normalize_gitlab_base_url(raw) -> str:
    """Return the canonical base URL, or raise :class:`InvalidGitLabURL`.

    Empty or unset means gitlab.com, which keeps the behavior of every install
    that never sets the variable unchanged. Accepted: ``https`` only, a host,
    an optional port, and an optional plain path. Refused: any other scheme,
    userinfo (``user:pass@``), a query or fragment, percent-escapes, dot
    segments, whitespace and control characters. A trailing slash is dropped.
    """
    if raw is None:
        return DEFAULT_GITLAB_URL
    if not isinstance(raw, str):
        raise InvalidGitLabURL("GIT_LENS_GITLAB_URL must be a string.")
    value = raw.strip()
    if not value:
        return DEFAULT_GITLAB_URL
    if len(value) > _MAX_LENGTH or any(c.isspace() or ord(c) < 0x20 or ord(c) == 0x7F for c in value):
        raise InvalidGitLabURL("GIT_LENS_GITLAB_URL contains characters a URL may not.")
    if "\\" in value or "%" in value:
        raise InvalidGitLabURL("GIT_LENS_GITLAB_URL may not contain '\\' or percent-escapes.")
    try:
        parts = urllib.parse.urlsplit(value)
        port = parts.port
    except ValueError:
        raise InvalidGitLabURL("GIT_LENS_GITLAB_URL is not a valid URL.") from None
    if parts.scheme.lower() != "https":
        raise InvalidGitLabURL("GIT_LENS_GITLAB_URL must use https.")
    if "@" in parts.netloc or parts.username is not None or parts.password is not None:
        raise InvalidGitLabURL("GIT_LENS_GITLAB_URL may not contain credentials.")
    if parts.query or parts.fragment or value.endswith(("?", "#")):
        raise InvalidGitLabURL("GIT_LENS_GITLAB_URL may not contain a query or fragment.")
    host = (parts.hostname or "").lower()
    if not host:
        raise InvalidGitLabURL("GIT_LENS_GITLAB_URL has no host.")
    if port is not None and not 1 <= port <= 65535:
        raise InvalidGitLabURL("GIT_LENS_GITLAB_URL has an invalid port.")
    path = parts.path.rstrip("/")
    if path:
        segments = path.split("/")[1:]
        if any(not _SEGMENT_RE.match(s) for s in segments):
            raise InvalidGitLabURL("GIT_LENS_GITLAB_URL has an unsupported path.")
    netloc = f"[{host}]" if ":" in host else host
    if port is not None:
        netloc = f"{netloc}:{port}"
    return f"https://{netloc}{path}"
