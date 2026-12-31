"""Django message storage for Visiban (``settings.MESSAGE_STORAGE``)."""
from django.conf import settings
from django.contrib.messages.storage.cookie import CookieStorage
from django.contrib.messages.storage.session import SessionStorage


class MessageStorage(SessionStorage):
    """Keep messages in the session, under Visiban's own key.

    Django's default storage uses a ``messages`` cookie and the ``_messages``
    session key. This one reads neither, and deletes that cookie when a request
    carries it.
    """

    session_key = "visiban_messages"

    def update(self, response):
        unstored = super().update(response)
        if CookieStorage.cookie_name in self.request.COOKIES:
            response.delete_cookie(
                CookieStorage.cookie_name,
                domain=settings.SESSION_COOKIE_DOMAIN,
                samesite=settings.SESSION_COOKIE_SAMESITE,
            )
        return unstored
