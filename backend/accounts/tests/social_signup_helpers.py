"""Drive a first sign-in through a provider callback without a provider (#3555).

``callback_view`` runs allauth's real ``complete_login`` on a ``SocialLogin``
the real provider class built from a raw userinfo payload, so the tests cover
what each provider reports and not a hand-made ``EmailAddress``. Point
``ROOT_URLCONF`` at this module and call ``callback``.
"""
import json
from unittest.mock import patch
from urllib.parse import parse_qs, urlparse

from allauth.socialaccount.adapter import get_adapter
from allauth.socialaccount.internal.flows.login import complete_login
from allauth.socialaccount.providers.github.views import GitHubOAuth2Adapter
from allauth.socialaccount.providers.oauth2.client import OAuth2Client
from django.test import override_settings
from django.urls import path

from accounts.models import InviteLink, SiteSetting, User
from visiban.urls import urlpatterns as project_urlpatterns

FRONTEND = "http://localhost:5173"

PROVIDERS = {
    "google": {"APP": {"client_id": "g-id", "secret": "x"}},
    "github": {"APP": {"client_id": "gh-id", "secret": "x"}},
    "gitlab": {"APP": {"client_id": "gl-id", "secret": "x"}},
}

provider_settings = override_settings(
    ROOT_URLCONF="accounts.tests.social_signup_helpers",
    SOCIALACCOUNT_PROVIDERS=PROVIDERS,
    FRONTEND_URL=FRONTEND,
    LOGIN_REDIRECT_URL=FRONTEND,
    ACCOUNT_EMAIL_VERIFICATION="optional",
)


def callback_view(request):
    provider_id = request.GET["provider"]
    provider = get_adapter().get_provider(request, provider_id)
    sociallogin = provider.sociallogin_from_response(request, json.loads(request.GET["payload"]))
    sociallogin.state = {"process": request.GET.get("process", "login")}
    if "next" in request.GET:
        sociallogin.state["next"] = request.GET["next"]
    return complete_login(request, sociallogin)


urlpatterns = [path("test-callback/", callback_view), *project_urlpatterns]


def callback(client, provider, payload, **params):
    return client.get("/test-callback/", {"provider": provider, "payload": json.dumps(payload), **params})


def github_callback(client, start, payload=None, **params):
    """Answer a GitHub sign-in that ``start`` (the redirect to GitHub) began.

    Goes through the real middleware and allauth's callback view; only the
    token exchange and the profile fetch are replaced. Pass ``error=`` for a
    sign-in that GitHub did not complete.
    """
    def complete(adapter, request, app, token, **kwargs):
        return adapter.get_provider().sociallogin_from_response(request, payload)

    state = parse_qs(urlparse(start["Location"]).query)["state"][0]
    query = {"state": state, **(params or {"code": "c"})}
    with patch.object(GitHubOAuth2Adapter, "complete_login", complete), patch.object(
        OAuth2Client, "get_access_token", return_value={"access_token": "t"}
    ):
        return client.get("/accounts/github/login/callback/", query)


def gitlab_payload(uid=7, username="maya", email="maya@example.com", name="Maya Reyes"):
    """GitLab never reports a verified address."""
    return {"id": uid, "username": username, "email": email, "name": name}


def set_mode(mode):
    setting = SiteSetting.get()
    setting.registration_mode = mode
    setting.save()


def make_admin(username="inviter"):
    admin = User.objects.create_user(username=username, password="p", email=f"{username}@example.com")
    User.objects.filter(pk=admin.pk).update(is_site_admin=True)
    admin.refresh_from_db()
    return admin


def site_invite(**kwargs):
    kwargs.setdefault("single_use", True)
    return InviteLink.generate(created_by=make_admin(), **kwargs)
