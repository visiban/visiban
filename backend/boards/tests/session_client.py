"""An API client signed in the way the web app is: with the session cookie.

``force_authenticate`` replaces the authenticators, so a write that needs an
interactive session (``accounts.credentials.request_is_interactive_session``:
creating a public share link, #3606) answers 403 for it, as it does for a token.
"""
from rest_framework.test import APIClient


def session_client(user):
    client = APIClient()
    client.force_login(user)
    return client
