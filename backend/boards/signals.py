from django.db.models import QuerySet
from django.db.models.signals import post_delete, post_save
from django.dispatch import Signal, receiver

from accounts.models import User
from .models import Board, CardMovement, Card, Column, Notification, Swimlane

# Custom field value change signal (#371) — an OSS extension point for the
# enterprise field-change audit trail, which is out of scope for this repo.
#
# sender:           boards.models.CustomFieldValue
# card:             the Card whose value changed
# field_definition: the CustomFieldDefinition it belongs to
# old_value:        the previous stored value, "" when the field was unset
# new_value:        the new stored value, "" when the field was cleared
# actor:            the User who made the change, or None for a non-HTTP caller
#
# Sent from ``boards.services.custom_fields.apply_custom_field_values`` inside
# the card-mutation transaction, once per value that actually changed — a
# submitted value identical to the stored one sends nothing. Since #3489 also
# from ``rename_choice_values``, once per card, when an admin renames a
# dimension's choice and has its cards updated: that can be many sends in one
# transaction, so a receiver should not do slow work per call. Receivers run
# inside that transaction, so a receiver that raises rolls the card update back;
# a receiver that must not be able to do that should defer its own work with
# ``transaction.on_commit``.
#
# Value format: ``old_value``/``new_value`` are the stored strings. For a
# ``multi_select`` field (#1391) that is a canonical JSON array string such as
# ``'["EMEA","APAC"]'`` (deduplicated, in choice order), so a receiver that
# wants entries should ``json.loads`` it; the whole set is reported, never a
# per-entry diff. Canonical encoding is what keeps a re-ordered resubmission of
# the same set from firing this signal at all. For a ``person`` field (#1392) it
# is a user id in decimal digits, which may name someone who has since left the
# board or been deleted. Both apply to ``swimlane_custom_field_value_changed``
# below.
#
# Stability: this signal's name and keyword arguments are part of the 1.0+
# extension surface. Arguments may be added; none may be removed or renamed
# without a major version bump.
#
# NOTE: ``post_notification_created`` below uses the *opposite* dispatch
# convention (post-commit, ``send_robust``). Do not assume one from the other.
custom_field_value_changed = Signal()

# Swimlane custom field value change signal (#1140) — the row-level counterpart
# to the card-level signal above, and likewise an OSS extension point for the
# enterprise field-change audit trail.
#
# sender:           boards.models.SwimlaneCustomFieldValue
# swimlane:         the Swimlane whose value changed
# field_definition: the SwimlaneCustomFieldDefinition it belongs to
# old_value:        the previous stored value, "" when the field was unset
# new_value:        the new stored value, "" when the field was cleared
# actor:            the User who made the change, or None for a non-HTTP caller
#
# **Why a second signal rather than a `swimlane=` kwarg on the card signal:**
# `custom_field_value_changed` guarantees its `card` argument above, and
# reusing it for rows would mean sending `card=None`. That is additive on the
# signature and breaking in meaning — an existing receiver doing `card.board`
# starts raising the moment a row value changes, and the receivers live in a
# private repo this one cannot grep. A separate signal makes enterprise
# adoption an opt-in second `connect()` and breaks nothing that exists.
#
# Sent from ``boards.services.custom_fields.apply_swimlane_custom_field_values``
# inside the swimlane-mutation transaction, once per value that actually
# changed. Receivers run inside that transaction, with the same caveat as
# above: a receiver that raises rolls the swimlane update back.
#
# Stability: this signal's name and keyword arguments are part of the 1.0+
# extension surface. Arguments may be added; none may be removed or renamed
# without a major version bump.
#
# Same in-transaction dispatch convention as the card-level signal above, and
# the same contrast with ``post_notification_created`` below.
swimlane_custom_field_value_changed = Signal()


# Notification created signal (#356) — the OSS extension point for additional
# notification *delivery* backends. OSS ships email; an installed package can
# attach another channel here without editing any OSS file.
#
# sender:       boards.models.Notification
# notification: the Notification row, with its pk populated
# recipient:    the recipient User, pre-fetched so a receiver needs no FK query
# actor:        the User who triggered the event, or None for system events
#               (staleness and due-date scans). Also pre-fetched.
# context:      a dict of best-effort structured detail about the originating
#               event, keyed per ``action_type``. It exists because
#               ``Notification`` stores only a prose ``verb`` plus card/board FKs
#               — there is no FK to the comment or the card movement behind the
#               event, so without this a delivery backend would have to parse
#               English out of ``verb``. Keys currently populated:
#                 mentioned  → source ("comment"|"description"),
#                              comment_id, comment_body, comment_body_format
#                              (comment source only)
#                 assigned   → previous_assignee_name; a checklist-item
#                              assignment (#2196) adds checklist_item_id and
#                              checklist_item_text
#                 card_moved → from_column_name, to_column_name
#                 due_soon   → due_date (ISO date string)
#                 comment_added → comment_id, comment_body, comment_body_format
#               comment_body_format (#2896) is "plain" or "markdown": a markdown
#               body may hold ``![alt](attachment:<id>)`` references, which are
#               card attachment ids, never file URLs, so a backend that cannot
#               resolve them shows the alt text.
#                 webhook_disabled → subscription_id, reason (#863; never the
#                              URL or any response from the receiver)
#                 needs_reassignment → source ("needs_reassignment"; #3033,
#                              card is None and the verb is a count only. Fired
#                              when a bell row is first created, not on the
#                              in-place count updates that follow)
#               Treat every key as optional and absent-by-default: keys may be
#               added, and no key may be removed or retyped without a major bump.
#
# Dispatch convention — READ THIS, it differs from the two signals above:
#
# * Sent from ``boards.services.notifications.create_notifications`` via
#   ``transaction.on_commit``, so the row is committed and visible before any
#   receiver runs. A delivery backend must not be able to roll back the very
#   notification it is reporting, and must not re-query a row that may vanish.
# * Sent with ``send_robust``, so a receiver that raises is logged (with its
#   module and qualified name) and dropped. It cannot fail the request or
#   affect other receivers. A delivery failure is never allowed to break the
#   write that caused it.
# * When no atomic block is open — both notification management commands, and
#   ``notify_new_mentions``, which is itself already called from an on_commit
#   hook — ``on_commit`` runs the callback **immediately and synchronously**.
#   A receiver doing network I/O therefore blocks the caller and owns its own
#   timeout. OSS email does this via ``NOTIFICATION_EMAIL_TIMEOUT``.
# * Sent once per notification row, not once per batch, even though the rows are
#   created with ``bulk_create``.
#
# Receiver responsibility — a notification row can outlive the recipient's access
# to the board it is about. ``Card.assignee`` is not cleared when a member is
# removed, and a stale scan can still pick that card up. In-app this is invisible
# (``_accessible_unread_notifications`` drops such rows when the inbox is read), and
# OSS email re-checks effective membership before sending. A receiver that
# delivers **off-instance** — Slack, Teams, a webhook — must do the same check
# itself: ``boards.utils._get_effective_member_ids(notification.board)``. Neither
# the signal nor the row asserts that the recipient still has access.
#
# Stability: this signal's name and keyword arguments are part of the 1.0+
# extension surface. Arguments may be added; none may be removed or renamed
# without a major version bump.
post_notification_created = Signal()


@receiver(post_delete, sender=Column)
def prune_swimlane_limit_columns(sender, instance, origin=None, **kwargs):
    """Drop a deleted column's id from its board's swimlane limit settings (#1150).

    ``Swimlane.limit_column_ids`` holds column ids with no foreign key, so a
    column delete would otherwise leave a stale id behind. Enforcement would
    ignore it (it matches no card), but the swimlane would report a column that
    no longer exists, and a client echoing the settings back would get a 400.
    A signal rather than code in the delete views because a column is deleted
    from several places (REST, the Django admin's delete and bulk delete, and
    any future path) and every one must clean up.

    A list that loses its last column becomes ``NULL``, the default ("every
    column not marked done"): an empty list would be a limit that counts
    nothing, which no client can create or show.

    When the delete started at a column (REST, admin), each swimlane it changed
    gets a ``swimlane.updated`` event (public serializer, persisted to the
    change feed and sent on commit like every other board event), so a feed
    or replay consumer, or a client holding a cached swimlane, learns the new
    list rather than having to re-derive it from ``column.deleted``. When a
    board or user delete started the cascade the board itself is going, so
    the rows are pruned (or are already gone) without an event: a feed row
    for a board deleted in the same transaction would fail its foreign key.

    Runs inside the delete's transaction, after the container-delete locks
    (board -> cards -> columns), so the swimlane rows it updates are taken
    last, in the card -> column -> swimlane order.
    """
    if isinstance(origin, Board) or (isinstance(origin, QuerySet) and origin.model is Board):
        return
    lanes = Swimlane.objects.filter(
        board_id=instance.board_id, limit_column_ids__isnull=False,
    ).only("pk", "limit_column_ids")
    changed = []
    for lane in lanes:
        if instance.pk not in lane.limit_column_ids:
            continue
        kept = [pk for pk in lane.limit_column_ids if pk != instance.pk]
        Swimlane.objects.filter(pk=lane.pk).update(limit_column_ids=kept or None)
        changed.append(lane.pk)
    started_at_column = isinstance(origin, Column) or (
        isinstance(origin, QuerySet) and origin.model is Column
    )
    if not (changed and started_at_column):
        return
    # Imported here: serializers and broadcast import models, and this module
    # is imported by the app config at startup.
    from . import broadcast as _broadcast
    from .serializers import SwimlaneSerializer, _swimlane_custom_field_prefetch
    from .services.swimlane_team import team_prefetch

    fresh = Swimlane.objects.filter(pk__in=changed).select_related("board", "health_status_changed_by").prefetch_related(_swimlane_custom_field_prefetch(), "track_exceptions", team_prefetch())
    for lane in fresh:
        _broadcast.record_board_event(
            lane.board_id, _broadcast.EVT_SWIMLANE_UPDATED, SwimlaneSerializer(lane).data,
        )


@receiver(post_save, sender=CardMovement)
def notify_on_card_moved(sender, instance, created, **kwargs):
    if not created:
        return
    # create_card flags the creation movement when the same create also sends
    # the #2211 "assigned" notification, so that assignee is not told twice
    # (assigned + "moved to <first column>"). Any other create keeps the
    # "moved" notification it always sent.
    if getattr(instance, "_skip_moved_notification", False):
        return
    # Re-fetch card with needed relations. The just-created CardMovement instance
    # carries only integer FKs (card_id, assignee_id, etc.), so accessing
    # instance.card, card.assignee, or card.board each issue a live DB query.
    # A single select_related fetch eliminates 4–5 lazy-FK queries per card move.
    try:
        card = Card.objects.select_related("assignee", "board").get(pk=instance.card_id)
    except Card.DoesNotExist:
        return
    if not card.assignee:
        return
    # Don't notify the person who moved it
    if card.assignee_id == instance.moved_by_id:
        return
    if not card.assignee.notif_card_moved or not card.assignee.is_active:
        return
    # Recipients are limited to current, active board members.
    from .utils import _get_effective_member_ids

    if card.assignee_id not in _get_effective_member_ids(card.board):
        return
    # Use the denormalized to_column_name (migration 0016) — avoids a FK query.
    to_col = instance.to_column_name or "a new column"
    # Resolve the mover username via a targeted PK fetch (#991).  The raw
    # ``CardMovement`` instance delivered by ``post_save`` does not pre-load
    # ``moved_by``; ``instance.moved_by.username`` would issue an extra lazy FK
    # query on every notification path.  Fetch the bare username column so the
    # query is as cheap as possible and the FK relation stays unused.
    if instance.moved_by_id:
        try:
            mover = User.objects.only("username").get(pk=instance.moved_by_id).username
        except User.DoesNotExist:
            mover = "Someone"
    else:
        mover = "Someone"
    # Imported here, not at module scope: boards.services.notifications imports
    # this module for ``post_notification_created``, so a top-level import would
    # be circular.
    from .services.notifications import create_notifications, quoted_card_verb

    create_notifications(
        [
            Notification(
                recipient=card.assignee,
                actor_id=instance.moved_by_id,
                action_type=Notification.ActionType.CARD_MOVED,
                verb=quoted_card_verb(f"{mover} moved", card.title, f" to {to_col}"),
                card=card,
                board=card.board,
            )
        ],
        context={
            "from_column_name": instance.from_column_name or "",
            "to_column_name": instance.to_column_name or "",
        },
    )
