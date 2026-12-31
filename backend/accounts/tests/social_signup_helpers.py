"""Drive a provider callback into the Welcome step without a provider (#1318).

``callback_view`` runs allauth's real ``complete_login`` on a ``SocialLogin``
the real provider class built from a raw userinfo payload, so the tests cover
what each provider reports and not a hand-made ``EmailAddress``. Point
``ROOT_URLCONF`` at this module and call ``callback``.
"""
import json

from allauth.socialaccount.adapter import get_adapter
from allauth.socialaccount.internal.flows.login import complete_login
from allauth.socialaccount.models import SocialToken
from django.urls import path

from accounts.models import InviteLink, SiteSetting, User
from visiban.urls import urlpatterns as project_urlpatterns

FRONTEND = "http://localhost:5173"
WELCOME = f"{FRONTEND}/welcome"
API = "/api/v1/auth/social-signup/"

PROVIDERS = {
    "google": {"APP": {"client_id": "g-id", "secret": "x"}},
    "github": {"APP": {"client_id": "gh-id", "secret": "x"}},
    "gitlab": {"APP": {"client_id": "gl-id", "secret": "x"}},
    "openid_connect": {
        "APPS": [{
            "provider_id": "oidc", "name": "SSO", "client_id": "o-id", "secret": "x",
            "settings": {"server_url": "https://idp.example.com"},
        }]
    },
}


def callback_view(request):
    provider_id = request.GET["provider"]
    provider = get_adapter().get_provider(request, provider_id)
    sociallogin = provider.sociallogin_from_response(request, json.loads(request.GET["payload"]))
    sociallogin.state = {"process": request.GET.get("process", "login")}
    if "token" in request.GET:
        sociallogin.token = SocialToken(token=request.GET["token"])
    if "next" in request.GET:
        sociallogin.state["next"] = request.GET["next"]
    return complete_login(request, sociallogin)


urlpatterns = [path("test-callback/", callback_view), *project_urlpatterns]


def callback(client, provider, payload, **params):
    return client.get("/test-callback/", {"provider": provider, "payload": json.dumps(payload), **params})


def gitlab_payload(uid=7, username="maya", email="maya@example.com", name="Maya Reyes"):
    """GitLab's ``/api/v4/user`` carries no verified claim.

    Without an access token ``/oauth/userinfo`` is not read, so a callback
    built from this reaches Welcome. Pass ``token=`` to ``callback`` to read it.
    """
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
