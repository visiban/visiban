"""Delete Preview as… history rows older than the retention window (#3202).

``BoardPreviewLog`` is a narrow operational log, not an audit product, so it
keeps a bounded window and nothing older. It is an opt-in scheduled job
(``SCHEDULE_PRUNE_BOARD_PREVIEW_LOGS`` for ``run_scheduler``, Helm
``scheduledJobs.pruneBoardPreviewLogs``); an unscheduled install keeps every row.

Usage::

    python manage.py prune_board_preview_logs
    python manage.py prune_board_preview_logs --days 30 --dry-run
    # Production Compose, add to cron (one line):
    # 45 3 * * * cd /path/to/visiban && docker compose -f docker-compose.prod.yml run --rm backend python manage.py prune_board_preview_logs
"""

import datetime

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from boards.models import BoardPreviewLog

DEFAULT_RETENTION_DAYS = 90
_BATCH = 1000


class Command(BaseCommand):
    help = "Delete Preview as… history rows older than --days (default 90)."

    def add_arguments(self, parser):
        parser.add_argument("--days", type=int, default=DEFAULT_RETENTION_DAYS)
        parser.add_argument("--dry-run", action="store_true")

    def handle(self, *args, days, dry_run, **options):
        if days < 1:
            raise CommandError("--days must be at least 1.")
        cutoff = timezone.now() - datetime.timedelta(days=days)
        stale = BoardPreviewLog.objects.filter(created_at__lt=cutoff)
        if dry_run:
            self.stdout.write(f"Would delete {stale.count()} preview history row(s) older than {days} day(s).")
            return
        deleted = 0
        # Batches by id keep each DELETE short on a large table.
        while True:
            ids = list(stale.order_by("id").values_list("id", flat=True)[:_BATCH])
            if not ids:
                break
            deleted += BoardPreviewLog.objects.filter(id__in=ids).delete()[0]
        self.stdout.write(f"Deleted {deleted} preview history row(s) older than {days} day(s).")
