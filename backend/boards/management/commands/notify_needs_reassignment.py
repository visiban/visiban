"""Daily digest and bell notice for the Needs reassignment queue (#3033).

For every board with at least one card whose assignee is no longer assignable
(``boards.services.reassignment``), each of the board's current admins gets:

* **A bell notice**: one ``needs_reassignment`` notification per (admin,
  board), ``card=None``, upserted in place. The verb carries a count only,
  never card titles. Rows are deleted when the board's queue empties or the
  recipient is no longer an admin of it. A large move therefore never sends a
  notification per card (AC3b).
* **One digest email per admin**, grouped per board, listing at most
  ``PER_BOARD_CAP`` cards per board and ``TOTAL_CAP`` in all, the rest as
  "and N more" with a link to the queue. Sent only to admins who opted in to
  assignment notices (both the in-app ``notif_card_assigned`` toggle and
  ``email_notif_card_assigned``, as for every assignment email) and whose address passes the
  same gates as notification email.

Recipients are re-derived at send time: active, admin of the board right now
(owner, explicit admin row, or inherited group admin -- not accounts that see
every board only through ``can_access_all_content``, as for webhook notices).
Titles come only from boards the recipient administers at that moment.

Usage:
    python manage.py notify_needs_reassignment
    # Scheduled daily by the Helm chart (scheduledJobs.notifyNeedsReassignment)
    # and the Compose scheduler.
"""

import logging

from django.core.mail import EmailMessage
from django.core.management.base import BaseCommand
from django.db import transaction

from accounts.email_confirmation import email_confirmation_required
from accounts.models import User
from boards.models import Board, Card, Notification
from boards.notifications_email import (
    _address_is_sendable,
    _flatten,
    _flatten_subject,
    _frontend_url,
    _send_batch,
    notification_email_enabled,
)
from boards.permissions import GROUP_ANCESTOR_SELECT_RELATED
from boards.services.notifications import create_notifications
from boards.services.reassignment import (
    AccessSnapshot,
    cards_needing_reassignment,
)

logger = logging.getLogger(__name__)

PER_BOARD_CAP = 20
TOTAL_CAP = 50
NR = Notification.ActionType.NEEDS_REASSIGNMENT


def bell_verb(count: int) -> str:
    """Count only, never titles (see Notification.ActionType.NEEDS_REASSIGNMENT)."""
    noun = "card needs" if count == 1 else "cards need"
    return f"{count} {noun} reassignment"


def queue_url(board_id=None) -> str:
    base = f"{_frontend_url()}/needs-reassignment"
    return f"{base}?board={board_id}" if board_id else base


class Command(BaseCommand):
    help = "Update the Needs reassignment bell notices and send the daily digest."

    def add_arguments(self, parser):
        parser.add_argument(
            "--no-email", action="store_true",
            help="Update bell notices only; send no digest email.",
        )

    def handle(self, *args, **options):
        boards = list(
            Board.objects.filter(
                pk__in=Card.objects.filter(
                    archived_at__isnull=True, assignee_id__isnull=False
                ).values("board_id")
            ).select_related(GROUP_ANCESTOR_SELECT_RELATED)
        )
        # What a board admin's queue lists; a site admin's is the part of it the
        # full rule keeps, worked out below from the same rows.
        flagged = cards_needing_reassignment(boards, reader_roles={b.pk: "admin" for b in boards})
        by_board = {}
        for row in flagged:
            by_board.setdefault(row.board_id, []).append(row)
        flagged_boards = [b for b in boards if b.pk in by_board]

        # Admins per board, re-derived now (one snapshot over every membership
        # on the flagged boards), then narrowed to active accounts.
        snapshot = AccessSnapshot(flagged_boards) if flagged_boards else None
        admins_by_board = {
            b.pk: snapshot.admin_ids(b.pk) for b in flagged_boards
        } if snapshot else {}
        candidate_ids = {uid for ids in admins_by_board.values() for uid in ids}
        active = User.objects.in_bulk(
            list(User.objects.filter(pk__in=candidate_ids, is_active=True).values_list("pk", flat=True))
        )
        full_by_board = {
            board_id: [r for r in rows if snapshot.reason(board_id, r.assignee_id) is not None]
            for board_id, rows in by_board.items()
        }

        def rows_for(uid, board_id):
            user = active[uid]
            sees_all = user.is_site_admin or user.can_access_all_content
            return (full_by_board if sees_all else by_board)[board_id]

        desired = {
            (uid, board_id): len(rows_for(uid, board_id))
            for board_id, ids in admins_by_board.items()
            for uid in ids
            if uid in active and rows_for(uid, board_id)
        }

        created, updated, deleted = self._sync_bell(desired)
        emailed = 0
        if not options["no_email"]:
            board_names = {b.pk: b.name for b in flagged_boards}
            emailed = self._send_digests(desired, rows_for, board_names, active)
        self.stdout.write(
            f"Needs reassignment: {len(flagged)} card(s) on {len(flagged_boards)} board(s); "
            f"bell {created} created, {updated} updated, {deleted} cleared; {emailed} digest(s) sent."
        )

    def _sync_bell(self, desired):
        with transaction.atomic():
            existing = {}
            stale_ids = []
            for row in Notification.objects.select_for_update().filter(action_type=NR):
                key = (row.recipient_id, row.board_id)
                if key in desired and key not in existing:
                    existing[key] = row
                else:
                    stale_ids.append(row.pk)
            deleted = Notification.objects.filter(pk__in=stale_ids).delete()[0] if stale_ids else 0
            to_update = []
            for key, row in existing.items():
                verb = bell_verb(desired[key])
                if row.verb != verb:
                    # A changed count is news: surface it again.
                    row.verb, row.read = verb, False
                    to_update.append(row)
            if to_update:
                Notification.objects.bulk_update(to_update, ["verb", "read"])
            new = [
                Notification(
                    recipient_id=uid, board_id=board_id, card=None, actor=None,
                    action_type=NR, verb=bell_verb(count),
                )
                for (uid, board_id), count in desired.items()
                if (uid, board_id) not in existing
            ]
            # create_notifications fires post_notification_created on commit for
            # these rows only; NEEDS_REASSIGNMENT is not in the per-row email
            # map, so the digest below is the only email.
            create_notifications(new, context={"source": "needs_reassignment"})
        return len(new), len(to_update), deleted

    def _send_digests(self, desired, rows_for, board_names, active):
        # The master switch every notification email honors; the bell rows
        # above are still synced when it is off.
        if not notification_email_enabled():
            return 0
        boards_by_admin = {}
        for uid, board_id in desired:
            boards_by_admin.setdefault(uid, []).append(board_id)
        recipients = {
            uid: active[uid]
            for uid in boards_by_admin
            if active[uid].notif_card_assigned
            and active[uid].email_notif_card_assigned
            and _address_is_sendable(active[uid].email)
        }
        if recipients and email_confirmation_required():
            from allauth.account.models import EmailAddress

            # A set of (user id, lowercased address): one membership test per recipient.
            verified = {
                (v_uid, v_email.lower())
                for v_uid, v_email in EmailAddress.objects.filter(
                    user_id__in=recipients, verified=True
                ).values_list("user_id", "email")
            }
            recipients = {
                uid: u for uid, u in recipients.items() if (uid, u.email.lower()) in verified
            }
        if not recipients:
            return 0

        # Titles for only the cards a digest can list: the first PER_BOARD_CAP
        # per board. One query.
        listed_ids = {
            r.card_id for uid in recipients for pk in boards_by_admin[uid] for r in rows_for(uid, pk)[:PER_BOARD_CAP]
        }
        titles = dict(Card.objects.filter(pk__in=listed_ids).values_list("pk", "title"))

        messages = []
        for uid, user in recipients.items():
            board_ids = sorted(boards_by_admin[uid], key=lambda pk: board_names[pk].lower())
            total = sum(desired[uid, pk] for pk in board_ids)
            lines = [
                f"{total} card(s) on boards you administer are assigned to someone "
                "who can no longer be assigned there.",
                "",
            ]
            budget = TOTAL_CAP
            for pk in board_ids:
                rows = rows_for(uid, pk)
                shown = rows[:min(PER_BOARD_CAP, budget)]
                budget -= len(shown)
                lines.append(f"{_flatten(board_names[pk])} ({len(rows)})")
                lines.extend(f"  - {_flatten(titles.get(r.card_id, ''))}" for r in shown)
                if len(rows) > len(shown):
                    lines.append(f"  and {len(rows) - len(shown)} more: {queue_url(pk)}")
                lines.append("")
            lines.append(f"Open the queue: {queue_url()}")
            messages.append(
                EmailMessage(
                    subject=_flatten_subject(f"{total} card(s) need reassignment"),
                    body="\n".join(lines),
                    to=[user.email],
                    headers={
                        # Same headers as every other notification email
                        # (notifications_email.send_notification_emails).
                        "List-Unsubscribe": f"<{_frontend_url()}/settings>",
                        "Auto-Submitted": "auto-generated",
                    },
                )
            )
        # Synchronous: this is a one-shot command, so a daemon thread could be
        # cut off at exit. _send_batch logs ids only and never raises.
        return _send_batch(messages, sorted(recipients)) or 0
