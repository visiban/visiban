"""Write, or check, the gallery sample files exported from the demo boards (#2774).

The demo boards are seeded the way ``seed_demo_data --demo-site`` seeds them
(#3507), and every spec with a ``gallery`` dict is exported through the real
board exporter and written to ``boards/sample_boards/`` (JSON and
manifest), ``sample-boards/`` (CSV) and the generated docs tables. See
``_sample_export`` for the details.

    python manage.py export_sample_boards           # rewrite the files
    python manage.py export_sample_boards --check   # exit non-zero on drift
    python manage.py export_sample_boards --force   # where DEBUG is False (CI)

The seed runs in a transaction that is rolled back, so it leaves nothing behind
in the database it runs against. It still runs the demo seeder against that
database (``--check`` too), and the seeder re-applies the passwords of existing
``admin``, ``maya``, ``jordan`` and ``visitor`` accounts before the rollback, so
the command refuses to run when ``DEBUG`` is False unless ``--force`` is passed,
like ``seed_demo_data``.
"""

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from boards.management.commands import _sample_export as sample_export
from boards.management.commands._demo_site_data import BOARDS


class Command(BaseCommand):
    help = "Export the gallery sample boards from the demo board specs (--check: fail on drift)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--check", action="store_true",
            help="Write nothing; exit non-zero when a committed sample file differs from the export.",
        )
        parser.add_argument(
            "--force", action="store_true",
            help="Run even when DEBUG is False (only safe on development, CI or dedicated demo databases).",
        )

    def handle(self, *args, **options):
        # Same guard as seed_demo_data: the export seeds the demo boards and
        # accounts inside a rolled-back transaction, and a live database must
        # never be the one it seeds into.
        if not settings.DEBUG and not options["force"]:
            raise CommandError(
                "Refusing to export: DEBUG is False. "
                "Pass --force to override (only safe on dedicated demo environments)."
            )
        outputs = sample_export.expected_outputs(BOARDS)
        if options["check"]:
            drifted = sample_export.drifted_paths(outputs)
            if drifted:
                names = "\n".join(f"  {p}" for p in drifted)
                raise CommandError(
                    "The committed sample files differ from what the demo boards export:\n"
                    f"{names}\nRun `python manage.py export_sample_boards` and commit the result."
                )
            self.stdout.write(self.style.SUCCESS(f"{len(outputs)} sample files match the demo boards."))
            return
        changed = sample_export.write_outputs(outputs)
        for path in changed:
            self.stdout.write(f"  wrote {path}")
        self.stdout.write(self.style.SUCCESS(f"{len(changed)} of {len(outputs)} sample files changed."))
