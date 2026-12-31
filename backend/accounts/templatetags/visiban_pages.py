"""Template tags for the server-rendered pages under ``/accounts/`` (#3656).

Tags rather than a context processor, so no other template (the Django admin
included) gets new variables.
"""
from django import template
from django.conf import settings

register = template.Library()


@register.simple_tag
def app_url(path: str) -> str:
    """*path* on the app's origin, which may differ from the server's."""
    return f"{settings.FRONTEND_URL.rstrip('/')}{path}"


@register.filter
def with_credentials(providers) -> list:
    """The providers that can complete a sign-in: allauth also lists one with no client id."""
    return [p for p in providers if getattr(p.app, "client_id", "")]


@register.filter
def first_invalid_field(form) -> str:
    """Name of the first visible field with an error, or "" when there is none.

    Also "" when the form has a form-level error: that box takes focus instead.
    """
    if form.non_field_errors():
        return ""
    return next((field.name for field in form.visible_fields() if field.errors), "")
