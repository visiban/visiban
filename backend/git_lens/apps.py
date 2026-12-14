import logging

from django.apps import AppConfig

logger = logging.getLogger("git_lens")


class GitLensConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "git_lens"
    verbose_name = "Issue Board Lens"

    def ready(self):
        # Importing the providers module registers the built-in GitHub/GitLab
        # backends into the internal registry.
        #
        # The PUBLIC ``boards.hooks.GIT_LENS_PROVIDER_BACKENDS`` extension hook is
        # intentionally NOT shipped in this experiment: publishing it would freeze
        # a permanent 1.0+ enterprise contract for a feature that may be removed.
        # The internal registry keeps the provider seam clean and promotable to a
        # public hook at keep-time without forcing a fork in the meantime.
        # Note the ``lens_connection.*`` WS events and ``git_lens_enabled`` are already
        # frozen under the 1.x contract, so removing the feature needs the deprecation process.
        from . import providers  # noqa: F401  (import triggers provider registration)

        # Say once, at startup, how the lens reads GitLab (#1645), so an operator can
        # confirm GIT_LENS_GITLAB_TOKEN / GIT_LENS_GITLAB_URL took effect without
        # waiting for a 429. Only the mode and the host: never the token.
        from urllib.parse import urlsplit

        try:
            host = urlsplit(providers.gitlab_base()).netloc
        except ValueError:
            host = "invalid"
        logger.info(
            "git_lens gitlab mode=%s host=%s", providers.gitlab_auth_mode(), host,
        )
