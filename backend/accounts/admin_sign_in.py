"""Sign-in for the Django admin, under the same failed-attempt limit as the REST login."""

from allauth.account.adapter import get_adapter
from django.contrib.admin.forms import AdminAuthenticationForm
from django.core.exceptions import ValidationError

from visiban.cache_outage import CACHE_OUTAGE_ERRORS, log_cache_outage

UNAVAILABLE_MESSAGE = "Sign-in is unavailable right now. Try again in a few minutes."


class LimitedAdminAuthenticationForm(AdminAuthenticationForm):
    """Check the password through allauth's adapter, not bare ``authenticate()``.

    The adapter consumes the account's ``login_failed`` budget before the
    password is looked at, gives it back on success, and raises a
    ``ValidationError`` once the budget is spent, which the page shows as an
    ordinary form error. The admin, the REST login and allauth's sign-in page
    therefore share one budget per account.

    The budget lives in the cache. While the cache cannot be reached the
    attempt is refused with a form error: nobody signs in uncounted.

    No demo-account exemption, unlike ``LoginSerializer``: demo mode refuses
    this page's POST before the form runs.
    """

    def clean(self):
        username = self.cleaned_data.get("username")
        password = self.cleaned_data.get("password")
        if username is not None and password:
            try:
                self.user_cache = get_adapter(self.request).authenticate(
                    self.request, username=username, password=password
                )
            except CACHE_OUTAGE_ERRORS as exc:
                log_cache_outage("the admin sign-in limit", exc)
                self.user_cache = None
                raise ValidationError(UNAVAILABLE_MESSAGE, code="unavailable") from None
            if self.user_cache is None:
                raise self.get_invalid_login_error()
            self.confirm_login_allowed(self.user_cache)
        return self.cleaned_data
