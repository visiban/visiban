# Registries to update when you add a resource, helper or field
<a id="new-resource-checklist"></a>

Adding a model, view action, helper, broadcast, webhook type or serializer field means updating hand-maintained registries in several scripts and tests. Nothing else lists them in one place, so this page does.

!2257 (computed values, #1851) missed four registries at once and !2253 missed one. Each miss was a red CI job that the author could have caught locally.

**Watch out:** A new helper call inside a view can make the `scripts/tests/*.test.sh` fixture tests fail even when the real checker passes. In !2257, `record_cascade_updated(board_id, ids, user_id)` inside `LabelViewSet.perform_destroy` broke both the rbac-coverage and broadcast-deferral fixture tests. The checkers can't classify a call they haven't been told about.

The `regression-check` agent maps the diff's new symbols to the rows below and reports any triggered row the diff left untouched. The `architect` agent lists the triggered rows so you plan them up front.

## Triggers

| You add | Update these rows |
|---|---|
| A new model | Schemathesis real-id hooks, `COMPONENT_MAP`, Serializer and TS parity |
| A new models module that holds board- or card-scoped models | `MODEL_MODULES` |
| A new field or model in the `boards` app | Export parity |
| A new view action or viewset | `PUBLIC_BY_DESIGN`, `VIEWER_PERMITTED_WRITES`, `AGENT_REVIEWED`, `AGENT_REVIEWED_GUARDS`, `NO_BROADCAST_BY_DESIGN`, `REST_GATE_ALLOWLIST`, `ANONYMOUS_POST_REASONS`, `DEMO_ALLOWED_WRITES` |
| A new non-DRF Django view or route | `NON_DRF_ALLOWLIST`, `CSRF_EXEMPT_REASONS`, `OPTIONAL_CSRF_EXEMPT_REASONS`, `DEMO_ALLOWED_WRITES` |
| A new route under `/accounts/` or `/admin/` | `FORCED_CHANGE_ROUTE_DECISIONS`, `FORCED_CHANGE_ADMIN_SITE_EXEMPT`, `PENDING_ACTION_EXEMPT_VIEWS`, `PENDING_ACTION_EXEMPT_PATHS` |
| A new write route that must work during maintenance | `_MAINTENANCE_EXEMPT_PREFIXES` |
| A new writer of a board's group, a group's parent or a group membership | `GROUP_PLACEMENT_PINS`, `ALLOWLIST`, `PARENT_ALLOWLIST`, `ROLE_ALLOWLIST` |
| A new attachment writer | `_RULE21_EXEMPT` |
| A new view module or directory | `SCOPE_DIRS`, `SCOPE_FILES`, `VIEW_DIRS`, `VIEW_FILES` |
| A new backend app | `SOURCE_ROOTS`, `BOARD`, `GROUP` |
| A new view base class (new `*APIView` or `*ViewSet` suffix) | `VIEW_BASE_SUFFIXES` |
| A new helper called from a view | `NOT_A_GATE_NAMES`, `NOT_A_GATE_SUBSTRINGS`, `RAW_EMIT_FUNCS`, `DEFERRING_EMIT_FUNCS` |
| A new authorization helper (a call or boolean predicate that decides who may act) | `GATE_CALL_NAMES`, `GATE_PREDICATE_NAMES`, `ROLE_RESOLVERS` |
| A new emit helper (a function that sends a board or group event, the !2253 shape) | `RAW_EMIT_FUNCS`, `DEFERRING_EMIT_FUNCS`, `EMIT_DEFINITION_SITES`, `BOARD`, `GROUP` |
| A new frontend file that handles board or group socket events | `BOARD`, `GROUP` |
| A new code path that sets a board's group | `GROUP_PLACEMENT_ALLOWLIST`, `_PLACEMENT_CHAIN`, `AGENT_REVIEWED_GUARDS` |
| A new `*_services` module that takes `role=` | `ROLE_DELEGATION_ROOTS` |
| A new role vocabulary (new role enum, owner-like or site-admin-like predicate) | `STRONG_ROLE_MARKERS`, `SUBJECT_ROLE_MARKERS`, `GATE_SUBJECT_MARKERS`, `ROLE_RESOLVERS` |
| A new membership model | `RAW_MEMBERSHIP_LOOKUPS` |
| A new ORM write shape the broadcast checker should see | `ORM_CALL_SUBSTRINGS`, `ORM_CALL_TAILS`, `ORM_NAMES` |
| A new broadcast or event type | `LOOP_FANOUT_BY_DESIGN`, Webhook subscribable types, WebSocket event registry, WebSocket deprecated and unhandled maps |
| A new WebSocket channel | `CHANNELS`, WebSocket event registry, WebSocket deprecated and unhandled maps |
| A new serializer the frontend reads | `COMPONENT_MAP`, Serializer and TS parity |
| A new serializer field or TS type alias | `TS_ONLY_FIELDS`, `SUPPRESSIONS`, Serializer and TS parity |
| A new writable field on `CurrentUserSerializer` | `ALLOWED_WRITABLE` |

Each item in the second column is either a backticked constant from a table below or the first cell of a row in "Registries that are not constants in a checker", written the same way. `bash scripts/tests/new-resource-checklist.test.sh` checks both directions: an item that names no row fails, and so does a registry row that no trigger names.

## Registry constants in `scripts/check-*.py`

`bash scripts/tests/new-resource-checklist.test.sh` fails when any module-level
UPPER_CASE collection constant in `scripts/check-*.py` has neither a row in this
section nor a row in "Not a registry" below. There is no name-suffix list,
because a list of suffixes would itself go stale.

The first cell of each row is the backticked constant name and the second cell
names its script. A name shared by two scripts (`AGENT_REVIEWED`) has one row
per script.

A "collection" is a dict, set, tuple or list literal, a call to `frozenset`,
`set`, `dict`, `list` or `tuple`, or any other call with a collection argument.
That last case covers a dataclass value such as
`BOARD = ChannelSpec(emit_funcs=frozenset({...}), handlers=(...))`. A leading underscore
does not exempt a constant: only self-test fixtures named `_FIXTURE*`, `_FIX_*`
or `_SELF_TEST*` are skipped.

Classify honestly: if adding a resource, helper, view or role vocabulary could
require extending the constant, it is a registry and needs a row here with a
trigger and verify command.

Verify rbac rows with `python3 scripts/check-rbac-coverage.py && bash scripts/tests/check-rbac-coverage.test.sh`. Verify broadcast rows with `python3 scripts/check-broadcast-deferral.py && bash scripts/tests/check-broadcast-deferral.test.sh`. Verify serializer rows with `bash scripts/tests/check-serializer-ts-parity.test.sh` and `python3 scripts/check-serializer-ts-parity.py`.

| Constant | Script | Add an entry when | Verify |
|---|---|---|---|
| `NOT_A_GATE_NAMES` | check-rbac-coverage.py | A view calls a new non-auth helper (lock, parser, cascade recorder, utility) | rbac commands above |
| `NOT_A_GATE_SUBSTRINGS` | check-rbac-coverage.py | A family of new non-auth helpers share a name fragment | rbac commands above |
| `GATE_CALL_NAMES` | check-rbac-coverage.py | A new helper is itself an authorization gate (decides who may act) | rbac commands above |
| `GATE_PREDICATE_NAMES` | check-rbac-coverage.py | A new boolean predicate is used as an `if` gate in a view | rbac commands above |
| `ROLE_RESOLVERS` | check-rbac-coverage.py | A new function resolves the caller's role | rbac commands above |
| `PUBLIC_BY_DESIGN` | check-rbac-coverage.py | A new endpoint is deliberately anonymous | rbac commands above |
| `VIEWER_PERMITTED_WRITES` | check-rbac-coverage.py | A new write action is deliberately open to the viewer role | rbac commands above |
| `AGENT_REVIEWED` | check-rbac-coverage.py | A handler's gate is correct but the checker can't prove it | rbac commands above |
| `AGENT_REVIEWED_GUARDS` | check-rbac-coverage.py | An `AGENT_REVIEWED` handler's guard chain changes | rbac commands above |
| `RAW_EMIT_FUNCS` | check-broadcast-deferral.py | A new function emits a board event without deferring it | broadcast commands above |
| `DEFERRING_EMIT_FUNCS` | check-broadcast-deferral.py | A new function emits a board event through `transaction.on_commit()` | broadcast commands above |
| `EMIT_DEFINITION_SITES` | check-broadcast-deferral.py | A new emit function is defined (its definition is not a call site) | broadcast commands above |
| `ORM_CALL_SUBSTRINGS` | check-broadcast-deferral.py | A new ORM call shape counts as a write the checker should see | broadcast commands above |
| `ORM_NAMES` | check-broadcast-deferral.py | A new ORM helper name counts as a write the checker should see | broadcast commands above |
| `NO_BROADCAST_BY_DESIGN` | check-broadcast-deferral.py | A new write action deliberately emits no event | broadcast commands above |
| `LOOP_FANOUT_BY_DESIGN` | check-broadcast-deferral.py | A new emit call sits inside a loop over channels, not rows (otherwise send one broadcast) | broadcast commands above |
| `AGENT_REVIEWED` | check-broadcast-deferral.py | A handler's broadcast is correct but the checker can't prove it | broadcast commands above |
| `AGENT_REVIEWED_GUARDS` | check-broadcast-deferral.py | An `AGENT_REVIEWED` handler's guard chain changes | broadcast commands above |
| `COMPONENT_MAP` | check-serializer-ts-parity.py | A new serializer maps to a TypeScript interface | `python3 scripts/check-serializer-ts-parity.py` |
| `TS_ONLY_FIELDS` | check-serializer-ts-parity.py | A TS interface deliberately carries a field its serializer omits | `python3 scripts/check-serializer-ts-parity.py` |
| `SUPPRESSIONS` | check-serializer-ts-parity.py | Never for new drift; fix the schema. Each entry cites a filed issue | `python3 scripts/check-serializer-ts-parity.py` |
| `SCOPE_DIRS` | check-rbac-coverage.py | A new directory of view modules joins the RBAC scan | rbac commands above |
| `SCOPE_FILES` | check-rbac-coverage.py | A new single view module joins the RBAC scan | rbac commands above |
| `MODEL_MODULES` | check-rbac-coverage.py | A new models module holds board- or card-scoped models | rbac commands above |
| `VIEW_BASE_SUFFIXES` | check-rbac-coverage.py | A view inherits from a base class whose name ends in a new suffix | rbac commands above |
| `RAW_MEMBERSHIP_LOOKUPS` | check-rbac-coverage.py | A new membership model could be queried raw instead of through a role resolver | rbac commands above |
| `STRONG_ROLE_MARKERS` | check-rbac-coverage.py | A new role enum or owner/site-admin-like predicate makes a comparison a gate on its own | rbac commands above |
| `SUBJECT_ROLE_MARKERS` | check-rbac-coverage.py | A new role-like name on the left of a comparison makes it a gate | rbac commands above |
| `GATE_SUBJECT_MARKERS` | check-rbac-coverage.py | A gate call takes an argument named for a new subject (a word not yet in the list) | rbac commands above |
| `ROLE_DELEGATION_ROOTS` | check-rbac-coverage.py | A new `*_services` module takes `role=` and owns the gate | rbac commands above |
| `SOURCE_ROOTS` | check-broadcast-deferral.py | A new backend app contains emit sites or services | broadcast commands above |
| `VIEW_DIRS` | check-broadcast-deferral.py | A new directory of view modules with board/group write handlers | broadcast commands above |
| `VIEW_FILES` | check-broadcast-deferral.py | A new single view module with board/group write handlers | broadcast commands above |
| `ORM_CALL_TAILS` | check-broadcast-deferral.py | A new ORM method name (last call segment) counts as a write | broadcast commands above |
| `_PLACEMENT_CHAIN` | check-rbac-coverage.py | The guard chain from an import handler to `_require_group_admin` changes (a link renamed, added or removed) | rbac commands above |
| `CHANNELS` | check-ws-event-reachability.py | A new WebSocket channel with its own event registry | `python3 scripts/check-ws-event-reachability.py` |
| `BOARD` | check-ws-event-reachability.py | A new board emit helper (`emit_funcs`), a new backend app with board emit sites (`source_roots`), or a new frontend file that handles board events (`handlers`) | `python3 scripts/check-ws-event-reachability.py` |
| `GROUP` | check-ws-event-reachability.py | A new group emit helper (`emit_funcs`), a new backend app with group emit sites (`source_roots`), or a new frontend file that handles group events (`handlers`) | `python3 scripts/check-ws-event-reachability.py` |

## Registries that are not constants in a checker

These live in backend code and tests, not in `scripts/check-*.py`. When the first cell is a backticked constant, the Where cell must name a file that still contains it, or the checker reports the row as stale.

| Registry | Where | Add an entry when | Verify |
|---|---|---|---|
| Export parity | `EXPORTED`, `EXPORT_ONLY`, `EXEMPT`, `EXEMPT_MODELS` and `EXEMPT_FOREIGN_MODELS` in `backend/boards/tests/export_parity_registry.py`; `backend/boards/tests/fixtures/board_export_schema_keys.json` | A field or model is added to the `boards` app: carry it in the JSON export and import, or exempt it with a category and reason (#2973). Set a non-default value for a new exported key in the test's `BASE_PAYLOAD`; a `pending` reason cites its issue as `SUPPRESSED-UNTIL(#NNNN)`. A new export key regenerates the snapshot with `UPDATE_EXPORT_SCHEMA_SNAPSHOT=1`; a removed, renamed or re-meant key bumps `schema_version` and adds a `board_export_v<N>.json` fixture in `backend/boards/tests/fixtures/` (the test suite imports one of each version; every earlier version stays importable) | `cd backend && pytest boards/tests/test_export_import_parity_2973.py -q` (or `bash scripts/pre-push-guards.sh --only export-import-parity`) |
| Webhook subscribable types | `backend/webhooks/tests/test_dispatch.py::SubscribableTypesTests` and the "Event coverage" list in `docs/api/events.md` | A new event type on the board channel that webhooks may subscribe to | `cd backend && pytest webhooks/tests/test_dispatch.py -q` |
| Schemathesis real-id hooks | `backend/boards/tests/test_schemathesis_hooks.py` (`LoadRealIdsTests` expected keys) | A new resource with an id path parameter | `cd backend && pytest boards/tests/test_schemathesis_hooks.py -q` |
| Serializer and TS parity | `frontend/src/types/index.ts` | A new serializer field or TS type alias | `python3 scripts/check-serializer-ts-parity.py` |
| WebSocket event registry | `BOARD_CHANNEL_EVENTS` in `backend/boards/broadcast.py`, `GROUP_CHANNEL_EVENTS` in `backend/groups/broadcast.py`, `docs/api/websocket-events-*.md` or `docs/api/websocket-group-channel.md`, the frontend handler | A new `board_*` or group event | `python3 scripts/check-ws-event-reachability.py` |
| WebSocket deprecated and unhandled maps | `DEPRECATED_BOARD_EVENTS` and `INTENTIONALLY_UNHANDLED_BOARD_EVENTS` in `backend/boards/broadcast.py`, `DEPRECATED_GROUP_EVENTS` and `INTENTIONALLY_UNHANDLED_GROUP_EVENTS` in `backend/groups/broadcast.py` | A new event the frontend deliberately does not handle (with the reason), or an event being retired | `python3 scripts/check-ws-event-reachability.py` |
| `REST_GATE_ALLOWLIST` | `backend/accounts/tests/test_auth_entry_points.py` | A new DRF view (or one method of it) serves requests without the forced-change gates, such as an anonymous endpoint | `cd backend && pytest accounts/tests/test_auth_entry_points.py -q` |
| `NON_DRF_ALLOWLIST` | `backend/accounts/tests/test_auth_entry_points.py` | A new non-DRF Django view or route (it runs no DRF permission classes, so each one is a decision) | `cd backend && pytest accounts/tests/test_auth_entry_points.py -q` |
| `ANONYMOUS_POST_REASONS` | `backend/accounts/tests/test_session_origin_3603.py` | A new DRF view takes a `POST` from an anonymous caller and does not use `SessionStartOriginMixin`: say why it needs no origin check | `cd backend && pytest accounts/tests/test_session_origin_3603.py -q` |
| `CSRF_EXEMPT_REASONS` | `backend/accounts/tests/test_session_origin_3603.py` | A new non-DRF view or route is exempt from Django's CSRF middleware, with the reason that is safe | `cd backend && pytest accounts/tests/test_session_origin_3603.py -q` |
| `OPTIONAL_CSRF_EXEMPT_REASONS` | `backend/accounts/tests/test_session_origin_3603.py` | The same, for a view that exists only under some settings (an OIDC provider), with the reason that is safe | `cd backend && pytest accounts/tests/test_session_origin_3603.py -q` |
| `GROUP_PLACEMENT_ALLOWLIST` | `backend/accounts/tests/test_auth_entry_points.py` | A new function writes a board's `group`/`group_id` without the shared placement check, with the reason that is safe | `cd backend && pytest accounts/tests/test_auth_entry_points.py -q` |
| `DEMO_ALLOWED_WRITES` | `backend/visiban/demo.py` (pinned by `backend/accounts/tests/test_demo_mode.py`) | A new write the public demo visitor must be able to make; every other write is refused in `DEMO_MODE` | `cd backend && pytest accounts/tests/test_demo_mode.py -q` |
| `ALLOWED_WRITABLE` | `backend/accounts/tests/test_views.py` | A new field on `CurrentUserSerializer` that `PATCH /api/auth/me/` may write | `cd backend && pytest accounts/tests/test_views.py -q` |
| `FORCED_CHANGE_ROUTE_DECISIONS` | `backend/accounts/tests/test_auth_entry_points.py` | A new session route under `/accounts/` or `/admin/` (or an extra gated prefix) that the Django admin site does not serve: record `gated` or `exempt: <reason>` | `cd backend && pytest accounts/tests/test_auth_entry_points.py -q` |
| `FORCED_CHANGE_ADMIN_SITE_EXEMPT` | `backend/accounts/tests/test_auth_entry_points.py` | A Django admin site route a user with a pending password or 2FA change must still reach (admin site routes are otherwise `gated` with no entry) | `cd backend && pytest accounts/tests/test_auth_entry_points.py -q` |
| `GROUP_PLACEMENT_PINS` | `backend/accounts/tests/test_auth_entry_points.py` | A new wrapper around the shared group placement check, so the scan can count its callers as checked | `cd backend && pytest accounts/tests/test_auth_entry_points.py -q` |
| `PENDING_ACTION_EXEMPT_VIEWS` | `backend/visiban/middleware.py` | A view under a gated prefix that a user with a pending change may still reach, under the admission rule in [Authorization entry points](authorization-entry-points.md) | `cd backend && pytest accounts/tests/test_auth_entry_points.py -q` |
| `PENDING_ACTION_EXEMPT_PATHS` | `backend/visiban/middleware.py` | An exact path (sign-out only today) that a user with a pending change may still reach | `cd backend && pytest accounts/tests/test_auth_entry_points.py -q` |
| `_MAINTENANCE_EXEMPT_PREFIXES` | `backend/visiban/middleware.py` | A write route that must keep working during maintenance mode, such as a sign-in or recovery path | `cd backend && pytest accounts/tests/test_maintenance_mode.py -q` |
| `ALLOWLIST` | `backend/groups/tests/test_group_member_guards.py` | A function removes or demotes a group membership without `lock_membership_for_removal_or_demotion`, with the reason that is safe | `cd backend && pytest groups/tests/test_group_member_guards.py -q` |
| `PARENT_ALLOWLIST` | `backend/groups/tests/test_group_parent_writer_scan_3036.py` | A function assigns a group `parent` outside `reparent_group`, with the reason that is safe | `cd backend && pytest groups/tests/test_group_parent_writer_scan_3036.py -q` |
| `ROLE_ALLOWLIST` | `backend/groups/tests/test_group_parent_writer_scan_3036.py` | A function writes a group membership role outside `set_member_role`, with the reason that is safe | `cd backend && pytest groups/tests/test_group_parent_writer_scan_3036.py -q` |
| `_RULE21_EXEMPT` | `backend/boards/tests/test_storage_budget_2418.py` | An operator-run or fixture writer of `CardAttachment` with no user-supplied bytes skips the storage budget check | `cd backend && pytest boards/tests/test_storage_budget_2418.py -q` |

**Watch out:** A `type X = ...` alias in `frontend/src/types/index.ts` without a trailing semicolon swallows the next alias in the parity regex. That caused the !2257 parity failure. End every alias with `;`.

## Backend names that need no update

The checker also requires every module-level `*ALLOWLIST*` or `*EXEMPT*` assignment under `backend/` to be named on this page, in the table above or here, so the list cannot grow unseen (#2868).

- `EXEMPT_MARKER`, `EXEMPT_LOOKBACK`: the inline-comment syntax of the two migration checkers, not a list of entries.
- `EMPTY_ALLOWLIST` (`visiban/egress.py`): the empty default of the egress allowlist type.
- `EXTENSION_ALLOWLIST_MODULE`: the module name an extension package registers its auth entries in.
- `PENDING_ACTION_EXTRA_EXEMPT_VIEWS` (`visiban/settings.py`): the extension setting, empty in OSS.
- `_COMPOSE_BACKEND_ONLY_ALLOWLIST`: docs pages allowed to restart only `backend`; a new view or write path never extends it.

## Actor fields in a new response

A new board-scoped actor field is a nested `BoardUser`. A new invite-link serializer uses `created_by_username`, so the invite family stays uniform. No other resource gains a new `*_username` field. The shapes are listed in the [API overview](../api/index.md).

## Not a registry

Constants the checker finds that need no update when you add a resource. Same row shape: first cell the backticked constant, second cell its script, then the reason. A row here whose constant no longer exists fails the check, like a stale registry row.

| Constant | Script | Why it is not a registry |
|---|---|---|
| `HTTP_METHODS` | check-api-compat.py | The fixed OpenAPI/HTTP verb vocabulary |
| `RANK` | check-release-cves.py | The fixed severity labels |
| `TRIVYIGNORES` | check-release-cves.py | The file names trivy reads by default |
| `KEEP_ENV` | check-release-cves.py | The environment a scanner may see; ported allowlist, not per resource |
| `KEEP_ENV_TRIVY` | check-release-cves.py | The extra environment trivy may see |
| `PATH_ENV` | check-release-cves.py | Which of those hold paths |
| `WRITE_HTTP_METHODS` | check-rbac-coverage.py | The fixed set of mutating HTTP verbs |
| `DRF_ACTION_GROUPS` | check-rbac-coverage.py | DRF's own method-to-action mapping, not extended per resource |
| `CALLER_IDENTITY_ROOTS` | check-rbac-coverage.py | The spellings of the caller's identity in a DRF view; fixed by the framework |
| `SKIP_DIR_PARTS` | check-broadcast-deferral.py | Directory names that never hold emit sites (tests, migrations, caches, seed data, management commands) |
| `SKIP_DIRS` | check-ws-event-reachability.py | Path fragments that never hold emit sites (tests, migrations, caches, seed data) |
| `_SKIP_DIRS` | check-api-compat.py | Directory names that never hold runtime env var reads (tests, virtualenvs, `node_modules`, caches, migrations) |
| `_NOISE_KEYS` | check-api-compat.py | OpenAPI keys with no contract meaning (descriptions, examples); fixed by the OpenAPI spec |
| `_SCHEMA_FAMILIES` | check-serializer-ts-parity.py | The fixed OpenAPI primitive type vocabulary mapped to TS families |
| `_TS_PRIMITIVES` | check-serializer-ts-parity.py | The fixed TypeScript primitive type vocabulary |
| `COLLECTION_CALLS` | check-new-resource-checklist.py | Python's builtin collection constructors, which this page's own checker matches on |
