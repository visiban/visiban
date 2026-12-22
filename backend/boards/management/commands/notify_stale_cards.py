"""
Scan all boards for stale cards and create in-app notifications.

Idempotent: skips cards that already received a staleness notification today.

Recipients opt in with the ``notif_stale`` preference (``notif_due_soon`` before
1.2 — see #356; existing values were copied across by accounts/0030).

Usage:
    python manage.py notify_stale_cards
    # Production Compose, add to cron (one line):
    # 0 8 * * * cd /path/to/visiban && docker compose -f docker-compose.prod.yml run --rm backend python manage.py notify_stale_cards
"""

from django.core.management.base import BaseCommand
from django.utils import timezone

from accounts.models import User
from boards.models import Board, Card, Notification
from boards.notifications_email import drain_email_on_exit
from boards.card_signals import is_waiting
from boards.serializers import _annotate_is_stale
from boards.services.staleness import StaleRule, stale_age_start
from boards.services.notifications import clip_text, create_notifications, quoted_card_verb
from boards.utils import _get_effective_member_ids

# Boards fetched per DB round trip, and notifications written per bulk_create.
BOARD_CHUNK_SIZE = 200
NOTIFICATION_CHUNK_SIZE = 500


class Command(BaseCommand):
    help = "Create notifications for cards that exceed the board staleness threshold."

    def handle(self, *args, **options):
        # The email for what this creates is sent on a daemon thread; without
        # the drain, exiting here (cron runs this one-shot) can drop it (#2077).
        with drain_email_on_exit(self.stderr):
            self._handle(*args, **options)

    def _handle(self, *args, **options):
        now = timezone.now()
        today_start = now.replace(hour=0, minute=0, second=0, microsecond=0)
        created_count = 0
        skipped_count = 0
        # Loaded once: the effective-membership check below must not issue a
        # site-admin query per board.
        site_admin_ids = set(
            User.objects.filter(can_access_all_content=True).values_list("id", flat=True)
        )

        # Boards are read in pk-ordered keyset chunks, not materialized all at
        # once (#1960). Each chunk is a short, self-contained query, so no
        # long-lived database cursor is held open across the (slow) per-board
        # work and memory stays bounded by BOARD_CHUNK_SIZE. Only the columns
        # this command reads are loaded; _get_effective_member_ids needs
        # owner_id and group_id.
        board_qs = Board.objects.only(
            "id", "name", "owner_id", "group_id", "staleness_threshold_days"
        ).prefetch_related("columns").order_by("pk")

        def iter_boards():
            last_pk = 0
            while True:
                chunk = list(board_qs.filter(pk__gt=last_pk)[:BOARD_CHUNK_SIZE])
                yield from chunk
                if len(chunk) < BOARD_CHUNK_SIZE:
                    return
                last_pk = chunk[-1].pk

        # Notifications are buffered across boards and flushed in one
        # create_notifications call per NOTIFICATION_CHUNK_SIZE rows. Each call
        # starts its own email-delivery thread, SMTP session and DB connection,
        # so flushing per board would be unbounded and concurrent. Count rows the
        # funnel wrote, not rows offered to it.
        buffer = []

        def flush():
            nonlocal created_count
            if buffer:
                created_count += len(create_notifications(list(buffer)))
                buffer.clear()

        for board in iter_boards():
            # Each column's effective threshold (#2913 AC-4 e): a done or
            # never-stale column has none, so its cards are never in a digest.
            columns = list(board.columns.all())
            rule = StaleRule.for_board(board, now, columns=columns, skip_done=True)
            column_names = {c.pk: c.name for c in columns}

            # Finished work is never stale (#1845): the board UI shows no aging
            # tint or badge for Done-column cards (#1841), so a digest entry
            # would land on a card with no stale signal. Staleness is decided in
            # SQL by the shared latest-movement subquery (_annotate_is_stale)
            # rather than by prefetching each card's full, unbounded movement
            # history just to read its newest row (#1960). Evaluated first so a
            # board with nothing stale costs this one query and skips the
            # membership, recipient and idempotency lookups entirely.
            stale_cards = list(
                _annotate_is_stale(
                    Card.objects.filter(
                        board=board, archived_at__isnull=True, column__is_done=False
                    ),
                    rule,
                ).filter(_is_stale_annotated=True)
            )
            if not stale_cards:
                continue

            admin_users = set(
                board.memberships.filter(role="admin").values_list("user_id", flat=True)
            )
            admin_users.add(board.owner_id)

            # Hoist user opt-in lookup: fetch all opted-in user IDs for this
            # board's potential recipients in one query instead of per-card.
            all_candidate_ids = set(admin_users)
            all_candidate_ids.update(
                c.assignee_id for c in stale_cards if c.assignee_id
            )
            # Recipients are limited to current, active board members, the
            # same rule notify_due_soon applies.
            all_candidate_ids &= _get_effective_member_ids(board, site_admin_ids)
            # notif_stale, not notif_due_soon (#356). The two events were sharing
            # one flag whose own UI label described the *other* one; migration
            # accounts/0030 copies every existing value across, so no user's
            # effective setting changes here.
            opted_in_ids = set(
                User.objects.filter(pk__in=all_candidate_ids, notif_stale=True, is_active=True)
                .values_list("pk", flat=True)
            )

            if not opted_in_ids:
                continue  # no one to notify for this board

            # Batch idempotency check: fetch all (card_id, recipient_id) pairs
            # already notified today in one query instead of per-card-per-user.
            # The Notification rows ARE the "already sent" record — there is no
            # separate ledger — so prune_notifications enforces a minimum
            # retention window rather than letting a prune erase this history.
            already_notified = set(
                Notification.objects.filter(
                    card_id__in=[c.pk for c in stale_cards],
                    recipient_id__in=opted_in_ids,
                    action_type=Notification.ActionType.STALE,
                    created_at__gte=today_start,
                ).values_list("card_id", "recipient_id")
            )

            for card in stale_cards:
                # N counts from the stale age start (#2913 AC-3, AC-4 o): entry
                # into the current column, else the last move, else creation,
                # and a released planned child from its release when later.
                # The same rule as the SQL filter above, so the text never
                # shows a different day count from the one that triggered it.
                stale_since = stale_age_start(
                    column_entered_at=card._column_entered_at,
                    last_moved_at=card._last_moved_at,
                    created_at=card.created_at,
                    planned_active=bool(card._planned_active),
                    planned_released_at=card._planned_released_at,
                    # Always False here: the SQL filter above left waiting cards out (#1842).
                    waiting=is_waiting(card.blocked_at, card.blocked_until, rule.today),
                )
                days_stale = (now - stale_since).days
                day_word = "day" if days_stale == 1 else "days"
                # Column and board names are clipped: both are user-controlled
                # and sit in the suffix, which would otherwise squeeze the title out.
                verb = quoted_card_verb(
                    "",
                    card.title,
                    f" has been in {clip_text(column_names.get(card.column_id, ''), 60)} for "
                    f"{days_stale} {day_word} (board: {clip_text(board.name, 100)})",
                )

                # Recipients: assignee + board admins, filtered to opted-in
                recipients = set(admin_users)
                if card.assignee_id:
                    recipients.add(card.assignee_id)
                recipients &= opted_in_ids

                for user_id in recipients:
                    if (card.pk, user_id) in already_notified:
                        skipped_count += 1
                        continue
                    buffer.append(
                        Notification(
                            recipient_id=user_id,
                            action_type=Notification.ActionType.STALE,
                            verb=verb,
                            card=card,
                            board=board,
                        )
                    )
                    if len(buffer) >= NOTIFICATION_CHUNK_SIZE:
                        flush()

        flush()

        self.stdout.write(
            self.style.SUCCESS(
                f"notify_stale_cards: {created_count} notifications created, {skipped_count} skipped (already sent today)."
            )
        )
