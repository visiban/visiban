"""The signed-in Django admin account, read again inside a write transaction.

Django admin judges the account it loaded at the start of the request. A save
that waits for a row lock can be granted after that account was deactivated or
lost the permission, so the admin routes that write a role, a membership, an
owner or an account flag ask again here, once they hold their locks (security
invariants Rule 35).
"""

from django.contrib.auth import get_permission_codename, get_user_model
from django.core.exceptions import PermissionDenied


def admin_actor_may(actor, model, action):
    """True when ``actor`` (a stored row, or ``None``) may do ``action`` to ``model`` in the admin.

    The three conditions the admin site applies at the start of a request:
    active, staff, and the model permission. ``None`` is refused.
    """
    if actor is None or not actor.is_active or not actor.is_staff:
        return False
    return actor.has_perm(f"{model._meta.app_label}.{get_permission_codename(action, model._meta)}")


def require_current_admin_actor(request, model, action):
    """Return the acting account as stored now, or raise ``PermissionDenied`` (a 403).

    Call inside the write's transaction, after its row locks. It is a fresh
    read, not a lock: a change that commits after it is ordered after this
    write. The returned row has no cached permissions.
    """
    actor = get_user_model().objects.filter(pk=getattr(request.user, "pk", None)).first()
    if not admin_actor_may(actor, model, action):
        raise PermissionDenied
    return actor


def require_current_superuser_actor(request, model, action):
    """``require_current_admin_actor`` for the pages that only a superuser may use."""
    actor = require_current_admin_actor(request, model, action)
    if not actor.is_superuser:
        raise PermissionDenied
    return actor
