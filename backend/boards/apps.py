import logging

from django.apps import AppConfig

logger = logging.getLogger(__name__)


class BoardsConfig(AppConfig):
    name = "boards"
    default_auto_field = "django.db.models.BigAutoField"

    def ready(self):
        import boards.lookups  # noqa: F401  (registers ci_contains, #1809)
        import boards.signals  # noqa: F401

        from visiban import json_fields

        json_fields.install()  # #2085: lone surrogate in any JSONField -> 400

        from visiban import related_fields

        related_fields.install()  # #2872: 1e999 in any related pk field -> 400

        from visiban import schema_view_ref

        schema_view_ref.install()  # #3007: @extend_schema actions kept their last response alive

        # Process-wide DB plumbing, hooked here because the project package has
        # no AppConfig of its own. It must run before the first query loads a
        # timestamptz value, and ready() runs before any request or command
        # body (#1800, see visiban/db_psycopg.py).
        from visiban import db_psycopg

        db_psycopg.apply()

        from visiban import request_log

        request_log.install()  # method, route-shaped path, status, size in request lines

        from django.db.models.signals import post_migrate

        def _sync_board_templates(sender, **kwargs):
            # Guard against the table not existing yet (e.g. a management
            # command run before the boards app's own migrations have
            # applied) and against a misbehaving TEMPLATE_PROVIDERS callable
            # (already caught individually in template_sync, but a defensive
            # outer guard keeps `migrate` itself from failing on anything
            # unexpected here) — this is startup/deploy plumbing, not a
            # request path, so fail soft and log rather than block.
            try:
                from boards.template_sync import sync_board_templates
                sync_board_templates()
            except Exception:
                logger.warning("sync_board_templates() failed after migrate", exc_info=True)

        # Only fire for this app's own migrations, not e.g. every unrelated
        # app's post_migrate during a full `migrate` run (#1115).
        post_migrate.connect(_sync_board_templates, sender=self, dispatch_uid="boards_sync_templates")
