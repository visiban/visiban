"""
Group extension points for enterprise add-ons (#3036).

Each list holds zero or more callables registered by enterprise code at app
startup (for example in an ``AppConfig.ready()`` method). OSS calls them at the
sites named below; the lists are empty by default, so OSS behavior is unchanged
when no enterprise package is installed.

Stability guarantee (1.0+): hook names, call signatures and the *list* type
must not change in a minor or patch release. Enterprise code mutates these
lists in place with ``.append(...)``; rebinding a module attribute (for
example ``hooks.GROUP_MOVE_GUARDS = [...]``) or converting one to a tuple would
silently drop registrations, the same rule ``boards/hooks.py`` documents
(#820). Any change to a container type needs a major version bump coordinated
with the enterprise repository.

The full contract, with examples, is in
``docs/architecture/open-core-boundary-extension-points.md`` (OSS extension points).
"""

# Group move guards.
# Callable signature: (group: Group, new_parent: Group | None, actor: User | SYSTEM) -> None | str
# Register via: from groups.hooks import GROUP_MOVE_GUARDS
#               GROUP_MOVE_GUARDS.append(my_guard)
#
# Call site: ``groups.moves.reparent_group``, the only writer of
# ``Group.parent`` (a REST PATCH/PUT of ``parent`` goes through it). Guards run
# after the moved group and the new parent's ancestor chain are locked
# (``SELECT ... FOR UPDATE``) and the move rules have been re-checked against
# the reloaded rows, and before anything is written. They run on every real
# move, including a move to top level (``new_parent`` is None); they do not run
# when the request leaves the parent unchanged.
#
# Arguments: ``group`` is the reloaded, locked row, so ``group.parent`` is the
# current parent. ``new_parent`` is the reloaded destination, or None for top
# level. ``actor`` is the acting ``User`` or ``groups.moves.SYSTEM`` for a move
# no person made; it is never None.
#
# Return None to allow the move. Return a short plain-text reason (at most 200
# characters) to refuse it; the API answers 403
# ``{"detail": <reason>, "code": "group_move_refused"}``. Fail closed: any other
# return value (True, {}, an empty or longer string) and any exception refuse
# the move with a fixed generic reason. An exception is logged with the guard's
# qualified name, the group id and the exception class only, never its message.
# The reason is shown to the actor as written, so it must not name a
# directory, group or user the actor cannot see.
#
# Rules: no writes (the move writes ``parent`` by primary key, so mutating the
# arguments changes nothing that is saved), no network IO, keep it to a few
# indexed reads or in-memory checks: the chain rows stay locked while guards
# run, and every other move, create-with-parent and health-status write in that
# chain waits behind them.
GROUP_MOVE_GUARDS: list = []

# "Managed by" label providers.
# Callable signature: (group_ids: Sequence[int]) -> Mapping[int, str]
# Register via: from groups.hooks import GROUP_MANAGED_BY_PROVIDERS
#               GROUP_MANAGED_BY_PROVIDERS.append(my_provider)
#
# Call site: ``groups.managed_by.resolve_managed_by``, which fills the
# read-only ``managed_by`` field of ``GroupSerializer``. A list response calls
# each provider once with every visible group's id; a single group (detail,
# create, update, broadcast payloads) calls it with one id. A navigation-only
# group is never passed and always gets null.
#
# Return a mapping of group id to a display label (for example "Okta"), leaving
# out groups no directory manages. The first provider with a label for a group
# wins. A label is stripped and must be a non-empty string of at most 64
# characters; anything else is dropped (null) and logged. A provider that
# raises is logged (qualified name and exception class) and skipped, so the
# field becomes null: the field is display-only, and enforcement belongs in
# ``GROUP_MOVE_GUARDS``, which fail closed. Same performance rules as the
# guards: one bounded query for the whole batch, no network IO.
GROUP_MANAGED_BY_PROVIDERS: list = []
