"""Resolve the read-only ``managed_by`` label of groups (#3036).

OSS stores nothing for it: an add-on that keeps groups in sync with a
directory registers a provider in ``groups.hooks.GROUP_MANAGED_BY_PROVIDERS``
and keeps the source of truth in its own tables. With no provider registered
this costs no call and no query.
"""

import logging
from collections.abc import Mapping

from . import hooks

logger = logging.getLogger(__name__)

MAX_LABEL_LENGTH = 64


def _provider_name(provider):
    return f"{getattr(provider, '__module__', '?')}.{getattr(provider, '__qualname__', type(provider).__name__)}"


def _clean_label(value):
    """A stripped, non-empty string of at most ``MAX_LABEL_LENGTH`` characters, else None."""
    if not isinstance(value, str):
        return None
    label = value.strip()
    if not label or len(label) > MAX_LABEL_LENGTH:
        return None
    return label


def resolve_managed_by(group_ids):
    """Return ``{group_id: label}`` for the groups a registered provider manages.

    The first provider with a valid label for a group wins. A provider that
    raises or returns something other than a mapping is logged and skipped,
    and an invalid label is logged and dropped: the field is display-only, so
    a failure shows as "not managed" rather than failing the response.
    """
    providers = list(hooks.GROUP_MANAGED_BY_PROVIDERS)
    ids = list(dict.fromkeys(group_ids))
    if not providers or not ids:
        return {}
    result = {}
    for provider in providers:
        pending = [gid for gid in ids if gid not in result]
        if not pending:
            break
        try:
            mapping = provider(tuple(pending))
            # Read inside the try: a Mapping whose reads raise is a provider
            # failure too, and must not 500 the group list.
            values = (
                {gid: mapping.get(gid) for gid in pending} if isinstance(mapping, Mapping) else None
            )
        except Exception as exc:  # noqa: BLE001 - an add-on must not fail the response
            logger.error(
                "managed_by provider %s raised %s; treating its groups as unmanaged",
                _provider_name(provider), type(exc).__name__,
            )
            continue
        if values is None:
            logger.error(
                "managed_by provider %s returned %s, not a mapping; ignored",
                _provider_name(provider), type(mapping).__name__,
            )
            continue
        for gid in pending:
            value = values[gid]
            if value is None:
                continue
            label = _clean_label(value)
            if label is None:
                logger.warning(
                    "managed_by provider %s gave group %s an invalid label (%s); ignored",
                    _provider_name(provider), gid, type(value).__name__,
                )
                continue
            result[gid] = label
    return result
