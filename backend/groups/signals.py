"""Group change signals for enterprise add-ons (#3036).

Dispatch convention (both signals):

* Sent after the write commits, from the same service that made the write:
  ``transaction.on_commit(..., robust=True)`` and then ``send_robust``. A
  receiver never sees a change that rolled back, and a write that rolls back
  sends nothing.
* A receiver that raises is logged (receiver module and qualified name, the
  group id, the exception class; never the payload or the exception message)
  and dropped. It cannot fail the request or stop other receivers.
* Keyword arguments are plain ids, role strings and a ``source`` string, never
  ORM instances or membership lists. Receivers re-read whatever state they
  need, defer their own IO (a receiver runs on the request thread after
  commit), and must not log personal data.
* ``source`` is ``"api"`` (a person, through the REST API or the Django
  admin), ``"system"`` (server code with no acting person) or ``"extension"``
  (an add-on's own writer). A receiver that writes back, for example a
  directory sync, ignores changes whose ``source`` is its own, so a write does
  not echo back and forth.

Stability: signal names and keyword arguments are part of the 1.0+ extension
surface. Arguments may be added; none may be removed or renamed without a
major version bump.
"""

import logging

from django.db import transaction
from django.dispatch import Signal

logger = logging.getLogger(__name__)

# Sent when a group's parent changed, from ``groups.moves.reparent_group``.
# Keyword arguments: group_id, old_parent_id (None: was top level),
# new_parent_id (None: now top level), actor_id (None for a system move),
# source, history_entry_id (the move's ``GroupHistoryEntry`` id, #3032) and
# undo_of_entry_id (the entry an undo reversed; None for any other move).
group_moved = Signal()

# Sent when an existing membership's role changed (both roles non-null), from
# ``groups.services.set_member_role``: today the member role change endpoint
# and an ownership transfer that raises the new owner's direct row to admin
# (Django admin, or over REST an admin of a parent group whose direct role is
# lower, #3712). Adding or removing a member does NOT send it.
# Keyword arguments: group_id, user_id, old_role, new_role, actor_id (None for
# a system change), source, history_entry_id (the change's ``GroupHistoryEntry`` id).
group_member_role_changed = Signal()

SOURCES = frozenset({"api", "system", "extension"})


def send_after_commit(signal, name, **kwargs):
    """Schedule ``signal.send_robust(**kwargs)`` for after the current transaction commits.

    ``name`` labels the log line for a failing receiver. Sender is the Group
    model, so a receiver can connect with ``sender=Group``.
    """
    from .models import Group

    def _send():
        for receiver, response in signal.send_robust(sender=Group, **kwargs):
            if isinstance(response, Exception):
                logger.error(
                    "%s receiver %s.%s failed for group %s: %s",
                    name,
                    getattr(receiver, "__module__", "?"),
                    getattr(receiver, "__qualname__", type(receiver).__name__),
                    kwargs.get("group_id"),
                    type(response).__name__,
                )

    transaction.on_commit(_send, robust=True)
