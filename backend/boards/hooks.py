"""
Extension points for enterprise add-ons.

Each list holds zero or more callables registered by enterprise code at
app startup (e.g. in an AppConfig.ready() method).  OSS code calls them at
specific hook sites; the lists are empty by default so OSS behaviour is
unchanged when the enterprise package is absent.

Stability guarantee (1.0+): hook signatures, names, and the *list* type
must not change in a minor/patch release. Enterprise code mutates these
lists in place via ``.append(...)`` — rebinding any module attribute
(e.g. ``hooks.MOVEMENT_EXPORT_BACKENDS = [...]`` or
``hooks.ANALYTICS_EXTENSIONS = [...]``) or converting to a tuple would
silently drop enterprise registrations (#820). This guarantee covers all
lists in this module. Any future change to a hook container type requires
a major version bump coordinated with the enterprise repository.
"""

# Movement history export hook (#342 / enterprise delivery-report feature).
# Callable signature: (board: Board, queryset: QuerySet, request: Request) -> HttpResponse
# Register via: from boards.hooks import MOVEMENT_EXPORT_BACKENDS
#               MOVEMENT_EXPORT_BACKENDS.append(my_exporter)
# The OSS movements view renders no export UI when this list is empty.
#
# Call site (#720): ``GET /boards/{id}/movements/?export=<format>`` in
# ``boards.views.analytics``. Only the FIRST registered backend is called, and
# only when ``export`` is non-empty; the view applies the board export throttle
# and ``export_min_role`` gate before calling it and writes a
# ``BoardExportLog`` row (``movements_<format>``) after a < 400 response.
#
# The queryset: ``CardMovement`` rows of this board, newest first
# (``-moved_at, -id``), with the request's History filters applied and
# ``card``, ``moved_by`` and the from/to columns and swimlanes select_related.
# Every row carries ``imported_from_username`` (#1675, #1701): NULL means the
# move was recorded on this board; a string (``""`` when the source file named
# nobody) means the row was imported, ``moved_by`` is the importer, and the
# string is the source's name for the mover, so an export should show it as
# "imported, originally <name>" the way the OSS CSV export does.
#
# Deleted cards (#1796): by default every row has a live ``card`` (never None).
# A backend that handles retained history of hard-deleted cards (#1469) sets
#               my_exporter.accepts_deleted_cards = True
# and then also receives those rows, with ``card=None``: read the card's
# identity from ``card_uid`` / ``card_title`` (the snapshot when the row was
# written) and the board from ``board``. Only ``True`` opts in; a missing or
# other value keeps the live-cards-only queryset, so a backend written before
# 1.3 is unaffected. Like ANALYTICS_EXTENSIONS' ``min_role`` below, a bound method reads it from its
# function.
#
# Warn record (#2655): every row also carries ``entry_unmet`` (NULL, or a list
# of the entry requirements unmet when the card entered a ``warn`` column).
# Read it through ``boards.services.entry_requirements.warn_record_items``,
# which keeps only the documented keys: rule names only, never card values.
MOVEMENT_EXPORT_BACKENDS: list = []

# Analytics panel extension hook (enterprise advanced analytics feature).
# Callable signature: (board: Board, request: Request) -> dict
# Each callable returns a dict {"id": str, "title": str, "type": "stats" | "table" | "series",
# "description": str (optional), "data": {...}}. The payload shape per type is a public,
# additive-only contract: see docs/api/board-analytics.md "Extension panel payload". A panel with
# no "type" (or an unknown one) is returned by the API but not rendered by the web UI.
#
# Minimum role (#1826, 1.2): declare who may see a panel with a ``min_role``
# attribute on the callable, one of "viewer", "collaborator", "member", "admin" or
# "site_admin" (the ladder in boards.invites.ROLE_RANK):
#               my_panel.min_role = "viewer"
# The summary is readable by every board member, viewers included. The view resolves
# the caller's board role once, the same role it authorized the request with (owner =
# admin, explicit membership, then group-inherited; can_access_all_content =
# site_admin), and drops every panel whose min_role ranks above it BEFORE calling
# any panel: a dropped callable is never invoked. FAIL CLOSED: no min_role (or None)
# means "admin", so a panel registered before 1.2 is admin-only until its author
# opts it in; an invalid value (unknown, miscased or not a string) is also treated
# as "admin" and logged. A bound method reads the attribute from its function; set
# it on the function or class, not on the bound method. A panel may still narrow
# what it returns by inspecting request.user, but it no longer has to gate access.
# Register via: from boards.hooks import ANALYTICS_EXTENSIONS
#               ANALYTICS_EXTENSIONS.append(my_panel)
# Every reader goes through boards.permissions.analytics_extensions_for_role(role);
# never iterate this list directly (Security Invariants Rule 12).
# The OSS summary endpoint returns an empty extension_panels list when this list is empty.
# Called from a read-only (GET) context — no transaction.on_commit wrapping.
#
# Time limit (#3617, 1.3): panels run one after another, in list order, inside the
# summary's analytics slot, in what is left of its ANALYTICS_MAX_SECONDS after the core
# data is computed. The limit is for the whole request, not per panel.
#   - A panel that is still running at the deadline is dropped when it returns, and every
#     panel after it is dropped without being called. The core summary is still sent.
#   - OSS does not interrupt a running panel. Each query it starts inside the slot
#     raises AnalyticsTimedOut past the deadline (on PostgreSQL a running statement is
#     cancelled); a long loop can call
#     boards.services.analytics_admission.check_deadline() to stop at the same point.
#     Set your own timeout on anything else (an HTTP call, a lock): until the panel
#     returns, it holds the response and one of the server's analytics slots.
#   - Let AnalyticsTimedOut and AnalyticsAbandoned propagate.
# A dropped panel is absent from extension_panels, whatever the reason; the response does
# not say so. The server logs a warning with the callable's name and "time limit" or the
# exception type.
ANALYTICS_EXTENSIONS: list = []

# Card-detail extension sections (#2212, 1.3, EXPERIMENTAL until the first real
# extension ships; see docs/development/card-detail-extensions.md). The card-level
# counterpart of ANALYTICS_EXTENSIONS: an in-process app attaches a typed
# record to a card (a contract, an initiative's budget) and OSS renders it in the
# card's Details tab. OSS stays domain-neutral; the extension owns its own model.
#
# Each entry is an OBJECT (not a bare callable) with:
#   id        a slug matching ^[a-z][a-z0-9_-]{0,63}$. OSS stamps it onto the
#             section, so an extension cannot claim another's id. When two entries
#             share an id, the one a given viewer is allowed to see first is
#             shown (de-duplication runs after role filtering, so a viewer below
#             the first entry's min_role can see the later entry under that id).
#   min_role  "viewer" | "collaborator" | "member" | "admin" | "site_admin".
#             FAIL CLOSED: missing, None or invalid means "admin" (logged).
#   section(card, user, role) -> dict | None
#             {"title": str <=120, "fields": [{"key", "label", "type", "value",
#             "display"?, "choices"?}] <=30}; None means "not for this card".
#             Field types are closed: text, number, date, choice.
# Optional editing (#2452); without update() the section is read-only:
#   "editable": True   on a field: exactly True. Any other extra key is ignored.
#   edit_min_role      as min_role, but never below "member" and never below the
#             extension's own min_role. FAIL CLOSED: missing, None or invalid means "admin".
#   update(card, user, role, values) -> None
#             values holds only the changed, already validated keys (None clears).
#             Raise ValidationError to refuse; its text is never shown.
# update() runs inside the card's row lock and transaction, with no timeout: do
# database writes only, no network I/O, and put outbound work in
# transaction.on_commit(..., robust=True): a plain callback that raises gives the
# person a 500 although the edit is saved. If update() or the section() call after
# it raises, everything rolls back. OSS checks the role, own-content rule and values before the call.
# OSS filters by the caller's resolved board role BEFORE calling section(): an
# extension above the caller's role is never invoked. At most 10 extensions are
# called per card. A section that fails validation is dropped whole (never
# truncated) and an extension that raises is logged (class name and id only, no
# content) and dropped; the others still render.
# No request argument on purpose: headers and tokens stay out of extension code.
# Treat card and user as read-only, do no blocking I/O, and read card links only
# through boards.services.card_links.children_for_viewer / parents_for_viewer with
# the same user (Security Invariants Rule 10).
# Register via: from boards.hooks import CARD_DETAIL_EXTENSIONS
#               CARD_DETAIL_EXTENSIONS.append(MyExtension())
# Every reader goes through boards.permissions.card_detail_extensions_for_role(role);
# never iterate this list directly (Security Invariants Rule 12).
# Served only by GET /api/boards/{b}/cards/{c}/extensions/ and the PATCH on
# .../extensions/{ext_id}/ (services.card_extensions.update_section): never on the card
# serializer, the board load, MCP, export or the public share.
CARD_DETAIL_EXTENSIONS: list = []

# Card lifecycle hook for enterprise audit-log and notification integrations.
# Callable signature: (event: str, card_id: int, board_id: int, actor_id: int | None) -> None
#
# These are *hook* event names, NOT WebSocket event names, and the two surfaces
# are deliberately not the same list (#1078). The WebSocket board-channel
# contract is the registry in ``boards.broadcast``; this list is the 1.0+
# enterprise extension contract and is frozen independently of it. They agree on
# five names and diverge on one:
#
#   hook event        WebSocket event     fired from
#   ---------------   -----------------   -------------------------------------
#   card.created      card.created        services.cards.create_card
#   card.updated      card.updated        services.cards.update_card
#   card.moved        card.moved          services.cards.move_card
#   card.deleted      card.deleted        services.cards.delete_card
#   card.archived     card.archived       services.cards.archive_card
#   card.restored     card.unarchived     services.cards.unarchive_card
#
# ``card.restored`` has no WebSocket counterpart under that name and never had
# one — do not "fix" it to card.unarchived, and do not add it to the WebSocket
# registry. Both strings are frozen (see test_card_mutation_hooks.py). The
# ws-event-reachability CI gate reads the WebSocket registry only, so nothing
# here is reachable from it; this table is the only place the mapping is stated.
#
# ``card.deleted`` hooks fire only from ``services.cards.delete_card``; admin
# card deletes and container cascades (a column, swimlane or board delete,
# #1615) fire no hook; consume the change feed to observe them.
#
# Register via: from boards.hooks import CARD_MUTATION_HOOKS
#               CARD_MUTATION_HOOKS.append(my_handler)
# Called inside transaction.on_commit — all related data is already committed when
# the handler fires. card_id / board_id are plain integers (not ORM instances) so
# handlers can safely issue their own DB queries without reference to a potentially
# stale Python object.
# A handler that raises is logged (name, ids, event, exception class — no payload)
# and swallowed: the write is already committed, so it must not 500 the request,
# and it never prevents later handlers from running (#1476).
# OSS behavior is unchanged when this list is empty: the on_commit callback is
# always registered and re-reads the list when it runs, so it calls nothing
# (#2009). A handler appended after the write but before the commit is called.
CARD_MUTATION_HOOKS: list = []

# Board template registration hook (#1115) — lets an installed package (e.g. an
# enterprise or other downstream add-on) register its own board templates
# without an OSS code change or a data migration in this repo.
# Callable signature: () -> list[dict]
# Each dict has the same shape as one entry of boards.templates.BOARD_TEMPLATES
# plus an explicit "slug" key (BOARD_TEMPLATES doesn't need one — its dict keys
# already are the slug; a provider returns free-standing dicts so it must
# include it):
#   {"slug": str, "name": str, "description": str, "icon": str,
#    "sort_order": int, "is_active": bool, "lane_label": str,
#    "lane_placeholder": str,
#    "columns": [{"name": str, "color": str, "is_done": bool}, ...]}
# Register via: from boards.hooks import TEMPLATE_PROVIDERS
#               TEMPLATE_PROVIDERS.append(my_provider)
# Consumed by boards.template_sync.sync_board_templates(), which runs at
# every `migrate` for the boards app (via a post_migrate signal connected in
# BoardsConfig.ready()) — see that module for the idempotent insert-only
# conflict policy. A provider callable that raises, or returns a dict with an
# already-registered slug, is skipped with a logged warning rather than
# failing the sync for every other provider or for the built-in templates —
# same defensive pattern as ANALYTICS_EXTENSIONS in boards/views/analytics.py.
# OSS behaviour (11 built-in templates, no others) is unchanged when this
# list is empty.
TEMPLATE_PROVIDERS: list = []

# Custom field value validation hook (#371).
# Callable signature: (definition: CustomFieldDefinition, value: str) -> str | None
# Called at the serializer boundary, once per submitted value, AFTER the built-in
# per-type validation and normalization have run — so `value` is already the
# normalized string that would be stored. A validator either:
#   * returns None (or the value unchanged) to accept it, or
#   * returns a replacement string to normalize it further, or
#   * raises django.core.exceptions.ValidationError to reject it, which the
#     serializer surfaces as a 400 on the `custom_field_values` field.
# Validators run in registration order and each sees the previous one's output.
# For a "multi_select" definition (#1391) `value` is the canonical JSON array
# string the built-in validation produced (e.g. '["EMEA","APAC"]', or "" to
# clear), never a Python list; a replacement must be a string of the same shape.
# After the last validator runs, a multi_select replacement is re-canonicalized
# (deduplicated, choice order, compact JSON) and re-checked against the
# 500-character cap; a replacement that is not a JSON array of strings is
# refused with a 400 rather than stored or silently dropped. The same applies to
# SWIMLANE_CUSTOM_FIELD_VALIDATORS below.
# For a "person" definition (#1392) `value` is a user id in decimal digits. A
# replacement must be "" or the id of an active member of the board; during an
# import, which has no member list to check, only "" or the value it was given.
# Both hook lists apply this.
# Register via: from boards.hooks import CUSTOM_FIELD_VALIDATORS
#               CUSTOM_FIELD_VALIDATORS.append(my_validator)
# OSS behaviour is unchanged when this list is empty. Per the stability guarantee
# above, call sites must read the module attribute rather than a copy taken at
# import time, and must never rebind it.
CUSTOM_FIELD_VALIDATORS: list = []

# Swimlane (row) custom field value validation hook (#1140).
# Callable signature: (definition: SwimlaneCustomFieldDefinition, value: str) -> str | None
# The row-level counterpart to CUSTOM_FIELD_VALIDATORS above, with an identical
# contract: same call position (serializer boundary, after built-in per-type
# normalization), same accept / replace / raise semantics, same registration
# order rule, same read-the-module-attribute requirement.
#
# **Why a second list rather than reusing CUSTOM_FIELD_VALIDATORS**, given the
# two definition models are duck-type compatible for everything the built-in
# validation reads (`name`, `field_type`, `choices_json`):
#
# An already-registered validator was written against the signature above,
# where `definition` is always a CustomFieldDefinition. Feeding it a
# SwimlaneCustomFieldDefinition would work for a validator that only switches
# on `field_type`, and would raise AttributeError — surfacing as a 500 on a
# swimlane write — for one that reads a card-only attribute such as
# `show_on_card`, or that walks `definition.values` expecting CustomFieldValue
# rows. Those validators live in the enterprise repo, which this one cannot
# grep, so the failure could not be ruled out by inspection.
#
# This is the same reasoning, and the same resolution, as the separate
# `swimlane_custom_field_value_changed` signal in boards/signals.py: widening a
# published extension point in place is a silent break for consumers we cannot
# see, while a sibling hook makes adoption an explicit opt-in that breaks
# nothing that already exists. A validator that is genuinely generic across
# both levels is registered in both lists — one line, and deliberately visible.
#
# OSS behaviour is unchanged when this list is empty.
SWIMLANE_CUSTOM_FIELD_VALIDATORS: list = []

# Board change-feed nudge hook (#863).
# Callable signature: (board_id: int, event_type: str, event_id: int) -> None
#
# Fired once per persisted change-feed row (``boards.broadcast.persist_board_event``),
# so it covers every writer: ``record_board_event`` and every site that calls
# ``persist_board_event`` directly, bulk board import included (one call per row,
# so an import of thousands of cards makes thousands of calls).
#
# The contract:
#   * It is a NUDGE, not a delivery. The arguments are ids only and carry no
#     payload. A handler that wants the event reads it from the feed. A handler
#     that misses a call (process restart, exception) catches up from its own
#     cursor, so nothing is lost by a missed nudge.
#   * Readers MUST go through ``boards.services.feed.feed_queryset`` and
#     ``serialize_feed_rows`` with an explicit role and reader id, never
#     ``BoardEvent.data`` directly: the stored row is unredacted, and the feed's
#     two redaction layers are what keep it in line with the socket
#     (security-invariants Rules 8 and 10).
#   * Registered with ``transaction.on_commit(..., robust=True)``, so it fires
#     only after the row commits, and never for a rolled-back write.
#   * It runs SYNCHRONOUSLY on the committing request's thread, after commit.
#     No blocking I/O: an HTTP call here holds up the request that wrote the
#     row. Queue work and return.
#   * No ordering guarantee across rows: two transactions can commit in the
#     opposite order to their row ids (#2053), so a handler must not assume it
#     sees ids in increasing order. A handler that keeps a cursor must also
#     bound every read that moves it by ``boards.services.feed.feed_horizon``,
#     as the REST feed and the OSS dispatcher do. Without it, the cursor can
#     step past a lower id that commits a moment later. One exemption:
#     ``board.deleted`` draws its id without the writer lock (see
#     ``persist_board_event``), so the horizon does not cover it, and a cursor
#     can step past it when another event on that board commits first. No OSS
#     reader can see it (the REST feed answers 404 after the delete, webhooks
#     cascade and never take it); a handler that must see it should not treat
#     its feed position as proof it was not written.
#   * A handler that raises is logged (hook name, ids, exception class, no
#     payload) and swallowed; it never fails the request and never prevents the
#     next handler from running.
#
# OSS registers nothing here; the OSS webhook dispatcher polls the feed on its
# own schedule. Stable for 1.x, append-only, pinned by
# boards/tests/test_board_event_hooks.py.
# Register via: from boards.hooks import BOARD_EVENT_HOOKS
#               BOARD_EVENT_HOOKS.append(my_nudge)
BOARD_EVENT_HOOKS: list = []
