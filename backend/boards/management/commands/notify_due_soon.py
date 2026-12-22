"""Notify assignees of cards whose due date is within the next 24 hours (#356).

Recipients opt in with the ``notif_due_soon`` preference. Before 1.2 that flag
was, despite its name and its settings-UI label ("24h warning before a card you
own is due"), the opt-in for the *staleness* scan; #356 moved staleness to
``notif_stale`` so this flag finally means what it says.

Usage:
    python manage.py notify_due_soon
    # Production Compose, add to cron (one line):
    # 0 7 * * * cd /path/to/visiban && docker compose -f docker-compose.prod.yml run --rm backend python manage.py notify_due_soon
"""
import datetime
import logging

from django.conf import settings
from django.core.management.base import BaseCommand

from accounts.models import User
from boards.card_signals import not_planned_q, open_cards_q, signal_midnight, signal_today
from boards.models import Card, Notification
from boards.notifications_email import drain_email_on_exit
from boards.services.notifications import create_notifications, quoted_card_verb
from boards.utils import _get_effective_member_ids

logger = logging.getLogger(__name__)


class Command(BaseCommand):
    help = "Create notifications for cards due within the next 24 hours."

    def add_arguments(self, parser):
        parser.add_argument(
            "--days",
            type=int,
            default=1,
            help=(
                "How far ahead to look, in whole days. The default of 1 is the "
                "documented 24-hour warning. Card.due_date is a DateField, so "
                "this is deliberately expressed in days rather than hours: "
                "there is no time-of-day to compare against."
            ),
        )

    def handle(self, *args, **options):
        # The email for what this creates is sent on a daemon thread; without
        # the drain, exiting here (cron runs this one-shot) can drop it (#2077).
        with drain_email_on_exit(self.stderr):
            self._handle(*args, **options)

    def _handle(self, *args, **options):
        horizon = max(options["days"], 0)
        # The de-dup below looks back `horizon` days for an earlier DUE_SOON
        # row. If prune_notifications' retention window is not wider than that
        # look-back, a prune can erase the record and this scan re-notifies (and
        # re-emails) the same card. Warn rather than refuse: an install that
        # never schedules the prune is unaffected.
        retention = getattr(settings, "NOTIFICATION_RETENTION_DAYS", 90)
        if horizon >= retention:
            message = (
                f"notify_due_soon --days {horizon} is not shorter than "
                f"NOTIFICATION_RETENTION_DAYS ({retention}): if prune_notifications "
                "is scheduled, it can delete the rows this scan de-duplicates "
                "against, and cards will be notified twice."
            )
            logger.warning(message)
            self.stderr.write(message)
        # signal_today(), not date.today(): the window has to be anchored to
        # INSTANCE_TIMEZONE, the same clock overdue and auto health use (#2312).
        today = signal_today()
        window_end = today + datetime.timedelta(days=horizon)

        created_count = 0
        skipped_count = 0

        cards = list(
            # open_cards_q(): finished work (a done column) is not "due soon"
            # either, matching the board's Due soon status (#2313).
            Card.objects.filter(
                open_cards_q(),
                # A planned child's date is inactive until released (#2371).
                not_planned_q(),
                assignee_id__isnull=False,
                due_date__gte=today,
                due_date__lte=window_end,
            ).select_related("board")
        )
        if not cards:
            self._report(0, 0)
            return

        assignee_ids = {c.assignee_id for c in cards}
        opted_in_ids = set(
            User.objects.filter(pk__in=assignee_ids, notif_due_soon=True)
            .values_list("pk", flat=True)
        )
        if not opted_in_ids:
            self._report(0, 0)
            return

        # An assignee can outlive their board membership: the FK is not cleared
        # when a member is removed. Notifying — and, with email on, mailing — a
        # card title to somebody who has lost access to the board is an
        # information disclosure, so re-check effective membership per board
        # rather than trusting the stale FK. One query per distinct board.
        members_by_board = {}
        # Hoisted: the site-admin set is identical for every board, so resolving
        # it inside the loop would cost one query per board.
        site_admin_ids = set(
            User.objects.filter(can_access_all_content=True).values_list("pk", flat=True)
        )

        # One query for the whole idempotency check. Reference point per card is
        # (due_date - horizon), the earliest moment this card could have entered
        # the window, so the oldest row that could matter is that many days back.
        # These Notification rows ARE the "already sent" record — there is no
        # separate ledger — which is why prune_notifications refuses a retention
        # window under 14 days: pruning inside this look-back would re-notify.
        earliest = today - datetime.timedelta(days=horizon)
        already = {}
        for card_id, recipient_id, created_at in Notification.objects.filter(
            card_id__in=[c.pk for c in cards],
            recipient_id__in=opted_in_ids,
            action_type=Notification.ActionType.DUE_SOON,
            created_at__gte=signal_midnight(earliest),
        ).values_list("card_id", "recipient_id", "created_at"):
            key = (card_id, recipient_id)
            if key not in already or created_at > already[key]:
                already[key] = created_at

        to_create = []
        for card in cards:
            if card.assignee_id not in opted_in_ids:
                continue

            board = card.board
            if board.pk not in members_by_board:
                members_by_board[board.pk] = _get_effective_member_ids(board, site_admin_ids)
            if card.assignee_id not in members_by_board[board.pk]:
                continue

            # Fire exactly once per (card, recipient, due_date).
            #
            # The window is [today, due_date], so a card is visible to this
            # command on up to `horizon + 1` consecutive days. Comparing against
            # "any DUE_SOON notification created on or after (due_date - horizon)"
            # collapses those runs into one notification — and, because the
            # reference point moves with due_date, a card whose due date is
            # *changed* correctly becomes eligible again.
            cutoff_date = card.due_date - datetime.timedelta(days=horizon)
            cutoff = signal_midnight(cutoff_date)
            last_sent = already.get((card.pk, card.assignee_id))
            if last_sent is not None and last_sent >= cutoff:
                skipped_count += 1
                continue

            to_create.append(
                Notification(
                    recipient_id=card.assignee_id,
                    action_type=Notification.ActionType.DUE_SOON,
                    # Matches the string docs/features/notifications.md has
                    # documented since before the feature existed.
                    verb=quoted_card_verb("", card.title, " is due soon"),
                    card=card,
                    board=board,
                )
            )

        if to_create:
            # One create_notifications call per due_date, because context is
            # per-event and the due date is the event. Cheap: a batch per
            # distinct date in a one-or-two-day window.
            by_due_date = {}
            for notification in to_create:
                by_due_date.setdefault(notification.card.due_date, []).append(notification)
            for due_date, batch in by_due_date.items():
                created_count += len(
                    create_notifications(batch, context={"due_date": due_date.isoformat()})
                )

        self._report(created_count, skipped_count)

    def _report(self, created_count, skipped_count):
        self.stdout.write(
            self.style.SUCCESS(
                f"notify_due_soon: {created_count} notifications created, "
                f"{skipped_count} skipped (already sent for this due date)."
            )
        )
