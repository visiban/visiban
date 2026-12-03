# Registries to update when you add a resource, helper or field
<a id="new-resource-checklist"></a>

Adding a model, view action, helper, broadcast, webhook type or serializer field means updating hand-maintained registries in several scripts and tests. Nothing else lists them in one place, so this page does.

**Why it matters:** !2257 (computed values, #1851) missed four registries at once and !2253 missed one. Each miss was a red CI job that the author could have caught locally.

**Watch out:** A new helper call inside a view can make the `scripts/tests/*.test.sh` fixture tests fail even when the real checker passes. In !2257, `record_cascade_updated(board_id, ids, user_id)` inside `LabelViewSet.perform_destroy` broke both the rbac-coverage and broadcast-deferral fixture tests. The checkers can't classify a call they haven't been told about.

The `regression-check` agent maps the diff's new symbols to the rows below and reports any triggered row the diff left untouched. The `architect` agent lists the triggered rows so you plan them up front.

## Triggers

| You add | Update these rows |
|---|---|
| A new model | Schemathesis real-id hooks, `PUBLIC_BY_DESIGN` if the view is anonymous |
| A new view action or viewset | `PUBLIC_BY_DESIGN`, `VIEWER_PERMITTED_WRITES`, `AGENT_REVIEWED`, `NO_BROADCAST_BY_DESIGN` |
| A new helper called from a view | `NOT_A_GATE_NAMES`, `GATE_CALL_NAMES`, `RAW_EMIT_FUNCS`, `DEFERRING_EMIT_FUNCS` |
| A new broadcast or event type | `LOOP_FANOUT_BY_DESIGN`, webhook subscribable types, WebSocket event docs |
| A new serializer field or TS type alias | `COMPONENT_MAP`, `TS_ONLY_FIELDS`, `SUPPRESSIONS` |

## Registry constants in `scripts/check-*.py`

`bash scripts/tests/new-resource-checklist.test.sh` fails when a registry constant has no row here. A registry constant is a module-level, public (no leading underscore), UPPER_CASE assignment in `scripts/check-*.py` whose value is a collection literal and whose name ends in `_BY_DESIGN`, `_NAMES`, `_SUBSTRINGS`, `_REVIEWED`, `_REVIEWED_GUARDS`, `_PERMITTED_WRITES`, `_FUNCS`, `_SITES`, `_RESOLVERS`, `_MAP`, `_FIELDS` or `_EVENTS`, or is exactly `SUPPRESSIONS`. The first cell of each row is the backticked constant name and the second cell names its script. A name shared by two scripts (`AGENT_REVIEWED`) has one row per script.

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

## Registries that are not constants in a checker

| Registry | Where | Add an entry when | Verify |
|---|---|---|---|
| Webhook subscribable types | `backend/webhooks/tests/test_dispatch.py::SubscribableTypesTests` and the "Event coverage" list in `docs/api/events.md` | A new event type on the board channel that webhooks may subscribe to | `cd backend && pytest webhooks/tests/test_dispatch.py -q` |
| Schemathesis real-id hooks | `backend/boards/tests/test_schemathesis_hooks.py` (`LoadRealIdsTests` expected keys) | A new resource with an id path parameter | `cd backend && pytest boards/tests/test_schemathesis_hooks.py -q` |
| Serializer and TS parity | `frontend/src/types/index.ts` | A new serializer field or TS type alias | `python3 scripts/check-serializer-ts-parity.py` |
| WebSocket event registry | `BOARD_CHANNEL_EVENTS` in `backend/boards/broadcast.py`, `GROUP_CHANNEL_EVENTS` in `backend/groups/broadcast.py`, `docs/api/websockets.md`, the frontend handler | A new `board_*` or group event | `python3 scripts/check-ws-event-reachability.py` |

**Watch out:** A `type X = ...` alias in `frontend/src/types/index.ts` without a trailing semicolon swallows the next alias in the parity regex. That caused the !2257 parity failure. End every alias with `;`.
