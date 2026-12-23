# Schema validation and fuzzing in CI

How CI keeps the OpenAPI schema valid and fuzzes the API against it. This page is for contributors; it moved out of the API reference.

**Go deeper:** [OpenAPI spec](../api/openapi.md) for the contract itself, [CI/CD pipeline](ci-pipeline.md), [Testing](testing.md).

## CI validation

The CI pipeline runs `manage.py spectacular --validate` on every change to the backend. This catches schema regressions (missing serializers, ambiguous response shapes) before merge.

**Not yet enforced: `--fail-on-warn`.** [#1108](https://gitlab.com/visiban/visiban/-/issues/1108) proposed also running `--fail-on-warn` in CI so the schema cannot acquire a new warning (`--validate` alone catches only OpenAPI-document-level errors).

**Yes, but:** The codebase currently carries ~90 unique pre-existing warnings, mostly `@action`/APIView endpoints with no declared serializer and nested viewsets where drf-spectacular cannot resolve `board_pk`-scoped path parameter types without a request. Enabling `--fail-on-warn` today would fail CI on every branch.

Enforcement is a tracked follow-up once that backlog shrinks; until then a clean `--validate --fail-on-warn` run is informative, not a merge gate.

### Fuzz testing the contract against real responses (`backend-schema-fuzz`)

`--validate` only proves the generated *document* is internally well-formed — it has no way
to know whether a view actually returns what its declared schema says. A view that bypasses
its serializer (a bare `Response({...})` from an error path, an `@action` method, an admin
endpoint) can be syntactically valid in the document while describing a response the server
never sends.

**How it works:** [#1080](https://gitlab.com/visiban/visiban/-/issues/1080) closes that gap with a
second job, `backend-schema-fuzz`, that boots a real backend against seeded demo data
(`manage.py seed_demo_data`), authenticates as a normal, non-admin board member (see
`accounts/management/commands/provision_fuzz_token.py` — it refuses to mint a token for a
superuser/site-admin/`can_access_all_content` account), and drives
[schemathesis](https://schemathesis.readthedocs.io/) against every operation the schema
describes, checking `response_schema_conformance`, `status_code_conformance`, and
`content_type_conformance`.

Runs on any MR or `main`-branch push that touches `backend/**/views/**`, `**/serializers.py`,
`**/urls.py`, `backend/visiban/settings.py`, `backend/visiban/schema_hooks.py`,
`backend/schemathesis_hooks.py`, or `scripts/fuzz_partitions.py` — no unconditional fallback on `main`, since nothing downstream depends on
this job (#1266). It never runs on a scheduled pipeline.

The job sets `VISIBAN_DISABLE_THROTTLING=True` (#1569). Without it, a ~20k-request run from one
token exhausted the DEBUG-time `9999/hour` budgets (and the public share-link scopes, which have
no DEBUG bypass), so about 23% of responses were `429` from the DRF throttle rather than the view
under test.

**Watch out:** The variable defaults to off, lifts every DRF throttle rate plus allauth's
`login_failed` gate, and `settings.py` refuses to start with it set unless `DEBUG=True`; it is not
a production setting.

**Three shards, one per path partition (#2521).** One `st run` over all ~227 operations hit
its 600-second `--max-time` cap on every run and never finished `--max-examples 10`, so the
operations at the end of the list got the least search. `backend-schema-fuzz` is now a
`parallel: matrix:` of three jobs, `backend-schema-fuzz: [board-children]`,
`[boards-groups]` and `[other]`. Each boots its own Postgres, seed, token and server and fuzzes
only the paths its partition's regex selects (`--include-path-regex`):

| Shard | Paths | Operations (2026-11-22) |
|---|---|---|
| `board-children` | `/api/v1/boards/{board_pk}/...` (cards, columns, swimlanes, comments...) | 89 |
| `boards-groups` | `/api/v1/boards/` and `/api/v1/boards/{id}/...`, plus `/api/v1/groups/...` | 85 |
| `other` | everything else (auth, admin, notifications, health, share, media), including any new top-level prefix | 55 |

The partitions live in `scripts/fuzz_partitions.py`. Before fuzzing, every shard runs its `check` against the schema it is about to fuzz. The check fails the job if a path matches no partition or more than one, if a partition selects no operation, or if the job's matrix does not list exactly the partitions.

The matrix half of that check also runs, with the partition self-test, in the `fuzz-baseline-unobserved-selftest` job, which fires on a CI-file-only change that the shard jobs skip.

**Why it matters:** an operation can never go unfuzzed, or be fuzzed twice,
without a job turning red.

**By the numbers:** Each shard has `FUZZ_MAX_TIME=300`, so the total budget is
900 seconds against 600 before, and the wall clock drops to about 300 seconds plus boot.
`FUZZ_MAX_TIME` is the one knob for retuning the budget.

**How it works:** To change the partitions, edit
`PARTITIONS` in the script and the matrix's `FUZZ_SHARD` list together; the check fails until
they agree. Each shard fuzzes against `backend/schemathesis-baseline.json` filtered to its own
partition. That keeps `st run`'s unobserved count and the after-script listing below from
reporting an entry as unobserved only because another shard owns its path.

**Deep nightly run (`backend-schema-fuzz-deep`).** The Nightly schedule (`FUZZ_DEEP=true`,
#1383) runs one unsharded `st run` over the whole schema with a bigger budget:
`--max-examples 100` and `--max-time 2400` seconds, against each MR shard's 10 and 300. Boot,
seed, token, checks, and `backend/schemathesis-baseline.json` are shared, because the deep job
and the MR job both `extends:` the same hidden template (`.backend-schema-fuzz-base`).
It gets a fresh seed each night, printed the same way.

**Watch out:** It is `allow_failure: true` so a finding does not turn the shared Nightly pipeline red. A finding is still a real defect: when the fuzz itself ran and failed, the job files one tracking issue titled `backend-schema-fuzz-deep: nightly schema-fuzz finding`, or comments on it if it is already open. That needs a `FUZZ_DEEP_API_TOKEN` (or `KAIZEN_API_TOKEN`) CI variable with `api` scope.

Without one, the job log shows what would have been filed.

**Unobserved baseline entries (#1582).** `st run` reports only a count ("Unobserved entries: N").
Every fuzz job also writes the JSON run report (`schemathesis-report.json`, a job artifact), and
`after_script` runs `scripts/fuzz_baseline_unobserved.py`, which logs the id, operation and
check of each unobserved baseline entry.

**How it works:** It is log-only and never changes the job result. Prune an
entry from `backend/schemathesis-baseline.json` only when both an MR-style run and the deep
nightly list it as unobserved.

**Lone surrogates (#2121).** schemathesis generates strings with `codec="utf-8"`, which cannot
hold a lone surrogate (U+D800..U+DFFF), so the 500 fixed in #2085 was invisible to the fuzz. Clearing
the codec does not help (hypothesis still excludes surrogates), so `backend/schemathesis_surrogates.py`
wraps the `requests` transport's JSON serializer, loaded through `schemathesis_hooks.py`.

**How it works:** It runs on the way out, so the recorded `Case` keeps its valid body (schemathesis re-validates it after the scenario and a surrogate there crashes `st run`), and it acts only on cases sent as JSON: drf-spectacular declares JSON, form-urlencoded and multipart on nearly every serializer-bodied operation (only 2 of 80 are JSON-only), and a surrogate in a form body would crash the client rather than the server.

For about one JSON case in ten it replaces the last character of one string value with a lone surrogate, which `requests` sends as the ASCII escape `\ud800`.

**By the numbers:** Reach on the current schema: 198 operations, 80
with a request body, 77 declaring JSON, 62 with a string in the JSON body, so roughly 20 injections
in a 10-example MR run and about ten times that in the deep nightly.

The choice is a pure function of
the body, so `--seed` replay stays deterministic, and no requests are added, so the budget is
unchanged. A 5xx fails `status_code_conformance` like any undocumented status; a documented 400
rejection passes.

**How it works:** `boards/tests/test_schemathesis_surrogates.py` is the negative control: it runs the
real `st run` CLI against a stub declaring all three media types and asserts that a handler which 500s
on a surrogate fails the run and one that rejects it passes, that form and multipart cases are never
mutated, and that `schemathesis_hooks.py` really imports and registers the hook.

**Issue Board Lens routes (`backend-schema-fuzz-git-lens`, #1338).** The `git_lens` app and
its routes exist only with `GIT_LENS_ENABLED=true`, and `backend-schema-fuzz` runs with the flag
off, so the lens endpoints were never fuzzed. A third job, `backend-schema-fuzz-git-lens`,
`extends:` the MR job (same boot, seed, token, checks, seed replay and triage) with the flag on,
and narrows the run to the lens routes (`FUZZ_INCLUDE_PATH_REGEX=git-lens`) with its own
baseline file, `backend/schemathesis-baseline-git-lens.json`. Two things make the routes
reachable without touching the network:

- `schemathesis_hooks.py` gives the demo board a GitLab `LensConnection` when the app is
  installed (null `created_by`, so the nullable field from #1331 is on every response) and maps
  `{board_id}` on both lens routes to that board. It is seeded by the hook, not by
  `seed_demo_data`, because that command also seeds real demo installs.
- `VISIBAN_GIT_LENS_STUB_PROVIDERS=True` makes `git_lens.providers` answer every GitHub/GitLab
  request from a fixed in-process fixture (`backend/git_lens/fuzz_stub.py`) instead of calling
  out. Everything after the HTTP call (status mapping, normalization, pipeline linking, pivot,
  cache and fetch budget) still runs for real. `settings.py` refuses to start with the variable
  set unless `DEBUG=True` and `DEMO_MODE` is off, and the stub re-checks `DEBUG` and `DEMO_MODE` when it
  is called, so it cannot be turned on in production.

The fuzz user is a plain board member, so connection `PUT`/`DELETE` answer their declared `403`,
and `/admin/git-lens/usage/` is out of reach as for every admin route (#1080). The job runs on
changes to `backend/git_lens/`, any `urls.py` (the lens routes are mounted in
`visiban/urls.py`), any `permissions.py` and `accounts/admin_views.py` (the lens views reuse
their permission chains), its baseline, the hook, `settings.py`, `schema_hooks.py`,
`accounts/serializers.py` (`created_by` nests `BoardUserSerializer`) and `seed_demo_data`. It
never runs on a schedule; there is no deep variant.

It cannot pass with nothing fuzzed.

- `st run` exits `0` when its include regex selects no operation, so a renamed route prefix or a flag that stopped mounting the app would otherwise leave the job green forever.
- Before the run, the job fails unless the served schema has at least one path matching `FUZZ_INCLUDE_PATH_REGEX`; after it, the job fails unless the junit report has at least one test case and `schema-fuzz-server.log` shows, for both lens reads (`GET /git-lens/connections/{board_id}/` and `GET /git-lens/board/{board_id}/`), at least one `2xx` and no `404`.
- A junit test case alone proves nothing: one is written even when every call answered a declared `404`, which is what happens if a renamed route parameter stops matching the hook's mapping. `git_lens/tests/test_fuzz_stub.py` also derives the lens paths from the generated schema and fails if any of them is missing from the hook's table.

**The fuzz user keeps its token for the whole run (#1607).** The seeded `demo2` account has
no usable password (social-only). Both password-change routes
(`/auth/password/change/`, `/auth/change-password/`) skip the current-password check for such
an account, but only from an interactive session; a request authenticated with the fuzz token
is refused with `403` and nothing changes (#1609).

Before that, the deep budget generated a
matching, valid new-password pair on 2026-10-11, the change revoked every Personal Access
Token, and every request after it returned `401` (#1607).

All three fuzz jobs still run
`provision_fuzz_token --set-random-password` as defense in depth: it gives a password-less
target a random password that is never recorded, so those routes also require a current
password the fuzzer cannot supply and answer `400`. The flag is off by default and is for
throwaway CI databases only. On a real social-only account, a usable password would lift the
verified-email gate on password reset.

**Watch out:** A run
of `401`s in a fuzz job means the token stopped authenticating. It is not an API finding.

**Server output is a job artifact, not job log.** All three fuzz jobs redirect `runserver` output (one access line per request, plus `django.request` lines for every 4xx/5xx) to `schema-fuzz-server.log`, kept with `when: always`. The deep run makes over 100k requests, and with that output in the job log it hit GitLab's 16 MB limit, which cut off schemathesis's summary and unobserved-baseline report (#1607).

On failure, `after_script` prints the `Internal Server Error:` lines and a `401` count from that file. Full tracebacks are in the artifact.

**Error envelope.** Visiban's DRF `EXCEPTION_HANDLER` (`visiban.exceptions.api_exception_handler`) only adds a JSON `400` for Django's upload-limit errors and delegates to DRF's default for everything else, so authentication,
permission, lookup, and throttling failures all render as DRF's default `{"detail": "<message>"}`.
`visiban/schema_hooks.py` (a drf-spectacular `POSTPROCESSING_HOOKS` entry) documents that
envelope for 401/403/404/429 on every operation that doesn't already declare a response for
that status code, so `backend-schema-fuzz` has something to validate a real error response
against instead of silently skipping an undocumented one.

It never overwrites a response an
operation already declares — the card-mutation 409s (`WipLimitExceeded`, `VersionConflict`,
etc. — see `boards/services/errors.py`) and the move/comments/checklist/share/members
`@extend_schema` blocks from #1108 still win. The one exception is a declared `400`, which is
widened rather than replaced (see below).

**Validation errors (`400`).** The same hook documents a `400` on every operation — including
a path-parameter-only `GET` or `DELETE` — using DRF's validation-error
shape: an object keyed by field name (or `detail`), or an array of messages
([#1165](https://gitlab.com/visiban/visiban/-/issues/1165), closing the gap tracked in
[#1124](https://gitlab.com/visiban/visiban/-/issues/1124)). A path-parameter-only lookup has
no input of its own to refuse, but it can still answer the server-limit `400` described
below ([#2140](https://gitlab.com/visiban/visiban/-/issues/2140)).

**Why it matters:** Because it is a whole-class rule, a new
write endpoint gets its `400` for free and never needs a per-operation baseline entry.

A form body over one of Django's upload limits is in that class too:
`DATA_UPLOAD_MAX_NUMBER_FILES` and `DATA_UPLOAD_MAX_NUMBER_FIELDS` for a multipart or
urlencoded body, and `DATA_UPLOAD_MAX_MEMORY_SIZE` for the non-file parts of a multipart body.
Django raises those as a `SuspiciousOperation`, which DRF does not catch and Django answers with
an HTML page, so `visiban/parsers.py` re-raises them as DRF's `ParseError` from the form parsers
in `DEFAULT_PARSER_CLASSES` ([#2072](https://gitlab.com/visiban/visiban/-/issues/2072)).

**Watch out:** A
view that pins `parser_classes` must use those classes, not DRF's, or its oversize bodies go
back to HTML.

A JSON body holding a lone UTF-16 surrogate (`"\ud800"`, valid JSON that PostgreSQL cannot store) is a `400` as well ([#2085](https://gitlab.com/visiban/visiban/-/issues/2085)), from `StrictJSONParser` in the same `DEFAULT_PARSER_CLASSES`. For an object body it names the first offending top-level field, `{"<field>": ["Surrogate characters are not allowed: U+D800."]}`, the message a text field already gave.

It answers `{"detail": "JSON parse error - ..."}` instead when the surrogate is in a key or in a non-object body, or when that field name is not a short plain identifier (a client-chosen name is never echoed unbounded).

**Yes, but:** Two differences from before: only the
first offending field is named, and a surrogate in a field the endpoint would have ignored (an
unknown key, say) is now a `400` where it was a `200`.

A valid pair such as an emoji
(`"\ud83d\ude00"`) is accepted unchanged. A JSON-encoded value inside a string, such as a
multi-select custom field value, is checked after it is decoded. The same refusal applies to a `JSONField` value sent form-encoded or multipart.

A request whose `Content-Type` declares a `charset` that Django must not decode a request with is a
`400` with `{"detail": "Unsupported request charset. Use UTF-8."}`
([#2120](https://gitlab.com/visiban/visiban/-/issues/2120)). That is `utf-7`, `unicode-escape`,
`raw-unicode-escape`, `punycode`, `idna` and `undefined`, and any non-text codec such as `hex`,
`base64` or `rot13`.

**Why it matters:** Django decodes form fields and multipart field and file names with the declared charset, and a codec such as `utf-7` turns plain ASCII (`+2AA-`) into a lone surrogate that PostgreSQL cannot store; a multipart import with such a charset used to answer `500`.

Every other charset (ISO-8859-2, Windows-1251, Shift_JIS, GBK, KOI8-R and so on) is accepted as before, and an unknown charset name is ignored, as before. The check runs in Django middleware, so it applies to every operation Django serves (the `/mcp` mount is outside Django and never sees it); the schema hook documents the `400` error envelope on every operation.

**Yes, but:** The same codec test does not apply to a
multipart part's own header: a part whose RFC 2231 `filename*` names a non-text codec (`hex`,
`base64`) answers `400` with `{"detail": "Multipart form parse error - unsupported charset in a part header."}`
([#2151](https://gitlab.com/visiban/visiban/-/issues/2151)), where it used to be a `500` (Django 5.2.19 and later decode or ignore such a codec themselves).

*(Changed in 1.3, #2073)* Two limits are raised where no parser runs: a JSON or urlencoded
body over `DATA_UPLOAD_MAX_MEMORY_SIZE` (DRF reads `request.body` before calling the parser),
and a query string over `DATA_UPLOAD_MAX_NUMBER_FIELDS`. The project `EXCEPTION_HANDLER` answers both
with the same JSON `400`. Because content negotiation reads the query string on every request, any
operation can answer it, so the hook documents the `400` on every operation
([#2140](https://gitlab.com/visiban/visiban/-/issues/2140)).

*(Changed in 1.3, #2178)* An operation that declares its own `400` with `@extend_schema` keeps
that schema, and the hook widens it to `anyOf: [<declared>, <pre-view 400s>]` so the `400`s raised
before the view runs still conform. The declared body (move's `CardMoveVersionTypeError`, the invite
`InviteEmailBadRequest`, and so on) stays documented, as the first branch. The pre-view branches are:

- `{"detail": "<string>"}` and nothing else, for a malformed body, a refused charset or a server
  limit. Every declared `400` that has a schema gets it, a `GET` or `DELETE` included, because the query-string limit
  and the charset check apply to every operation.
- `{"<field>": ["<string>", ...]}`, `StrictJSONParser`'s refusal of a lone surrogate under any key,
  one the endpoint would ignore included. Every operation except a `GET` gets it (and a `GET` that
  declares a request body): DRF parses a body only when the view reads it, and no `GET` view does.

The branches are deliberately narrower than the validation-error shape above, which accepts any
object: a union with that would stop a declared `400` constraining anything, such as the coded
query-parameter `400`'s required `detail` and `code`.

**Yes, but:** The union is `anyOf`, not `oneOf`: a body
such as `{"detail": "x"}` can match both the declared schema and a pre-view branch, which `oneOf`
would reject. A declared `400` with no body (a description only) gains the validation-error body
instead, since it never described one.

This changes the document, not the server: those `400`s
were already sent, and `backend-schema-fuzz` failed on them depending on the seed.
`test_schema_hooks.py` checks every operation's `400` against the pre-view bodies that operation
can answer, so a new
declared `400` needs no per-operation baseline entry.

*(Changed in 1.3, #2181)* A declared `401` or `403` is widened the same way, to
`anyOf: [<declared>, {"detail": "<string>"}]`. `POST /api/v1/boards/join/{token}/` and
`POST /api/v1/groups/join/{token}/` declare the coded `invite_recipient_mismatch` `403`
(`code` and `detail` both required), but they also answer DRF's own refusals, which carry
`detail` and no `code`: a token missing a scope, a pending password or username change, a
session CSRF failure. The declared component stays first and keeps its name.

**Server-layer multipart rejections are filtered, not baselined.** When a request's `Content-Type` is `multipart/form-data` but the body is malformed, the ASGI server (Twisted, under daphne) answers a bare `400` — no body, no `Content-Type` — before Django or DRF runs, so the application cannot shape or document it.

Fuzzing sends such bodies at every POST, and baselining them one operation at a time made the job's result depend on which operation the seed happened to pick. `schemathesis_hooks.py`'s `filter_failure` hook drops exactly that shape (status `400`, empty body, no response `Content-Type`, multipart request) and nothing else, so an application `400`/`500`, or a bare `400` to a non-multipart body, is still reported.

#### A red `backend-schema-fuzz` job is never a flake

The job uses a fresh random seed each run so it keeps exploring new inputs, but a failing
case is deterministic for its input: a green re-run only means a different seed did not reach
it. Do **not** retry the job or add a baseline entry to turn it green. (Only runner-infrastructure
failures are auto-retried, by the pipeline-wide `default:` block.)

1. Read the `FAILURES` section of the job log for the operation, status, and `Test Case ID`.
2. A **5xx** is an endpoint bug — validation belongs in the serializer and must answer `400`,
   never raise. An **undocumented 4xx** means declaring the response (`@extend_schema`, or a
   `schema_hooks.py` rule if it is a whole class). A **schema mismatch** means fixing the
   serializer or its annotation.
3. Replay it: the job prints `seed=<n>` at the start and the failure block ends with an
   `st replay <id>` line. On `backend-schema-fuzz`, each shard draws its own seed and prints it
   with its shard name and path regex (`seed=<n> ... shard=boards-groups include-path-regex=...`),
   so take the seed from the log of the shard that failed. To pin the same seed **on a merge request**, push an empty commit
   to the MR branch with a `Fuzz-Seed` trailer:

   ```bash
   git commit --allow-empty -m "ci: replay fuzz seed" -m "Fuzz-Seed: <n>"
   git push
   ```

   MR pipelines cannot take pipeline variables, so the trailer is the supported way.

   - The job reads it from the MR head commit message, so it applies only while that commit is the head (if the message holds several `Fuzz-Seed:` lines, the last one wins); push any newer commit to return to a random seed. The trailer pins that seed on all three shards.
   - The shard that owns the failing operation replays its run; the other two run the same seed over their own partitions, which is harmless. Compare the failing shard's log, not the others.
   - Because the trailer is read from the MR head commit, it relies on non-merged-results pipelines, which is the only kind this repo runs today.
   - The value must be a plain non-negative integer (anything else fails the job with an error rather than being ignored), and the job log states whether the seed came from the trailer, the `FUZZ_SEED` variable (which takes precedence), or was random.
   - To replay a deep nightly run, start a pipeline on `main` (**Build → Pipelines → Run pipeline**) with `FUZZ_SEED=<n>`, `FUZZ_MAX_EXAMPLES=100` and `FUZZ_MAX_TIME=2400`. That runs the `backend-schema-fuzz` shards at the deep budget.
   - The deep run is unsharded, so the failing operation is fuzzed by whichever shard's partition matches its path (`python3 scripts/fuzz_partitions.py regex <shard>` prints each regex). Locally, boot the app against `seed_demo_data` and run `st run <url>/api/schema/ --seed <n> ...` with the flags from the job.

   > **Warning: use a throwaway database.** `schemathesis_hooks.py` writes to the database it is loaded against ([#1570](https://gitlab.com/visiban/visiban/-/issues/1570)): it mints non-expiring, multi-use `MEMBER` join links (named "schemathesis fuzz fixture"), sets a public share token on the demo board, and creates a pool of disposable rows for DELETE operations. Replay against a scratch database, not one you keep.

**Path-parameter seeding.**

- `backend/schemathesis_hooks.py`, loaded via the job's `SCHEMATHESIS_HOOKS` variable, substitutes real ids pulled from `seed_demo_data`'s board for `board_pk`/`id`/etc. on nested board-resource routes — otherwise a randomly-generated id almost never matches a seeded row, and schemathesis never exercises the operation's real 200-path logic.
- [#1125](https://gitlab.com/visiban/visiban/-/issues/1125) extended `seed_demo_data` with one Group (owning the demo board), `CustomFieldDefinition`, `SavedFilter`, `CardAttachment`, `GroupInviteLink`, and `GroupLabel`, and `schemathesis_hooks.py` now maps their path parameters the same way, so these resource families are also reachable instead of always 404ing under fuzzing.
- [#1570](https://gitlab.com/visiban/visiban/-/issues/1570) added three more fixtures: the board's non-owner members are group MEMBERs (the fuzz user must belong to the group or every `/groups/{id}/...` route 404s), `schemathesis_hooks.py` mints board and group join tokens and maps the board share token and the seeded attachment's media path, and one card created by the fuzz user carries its own attachment, comment, checklist item, and relation so the authorship-gated deletes can reach their success path.

**Enforced (`allow_failure: false`) as of [#1120](https://gitlab.com/visiban/visiban/-/issues/1120).** Per #1080's own phased plan, the job ran non-blocking for one release to establish a baseline.

That baseline's findings were triaged in #1120: version-prefix fuzzing noise and an unhandled 500 on non-numeric board-scoped path parameters were fixed outright (see the `backend-schema-fuzz` job comment in `.gitlab-ci.yml` for the mechanism); admin-only 403s were accepted as documented residual scope (only 9 operations sit behind `IsSiteAdmin`, all separately covered by `accounts/tests/test_admin_api.py` and friends).

Seeding real ids for reachability (above) then surfaced the same bug class that #1108 fixed on `CardSerializer`, and that #1119 tracked for `Group`/`GroupDetail`, on several more serializers (`Board`, `BoardFull`, `BoardUser`, `CurrentUser`; filed as [#1123](https://gitlab.com/visiban/visiban/-/issues/1123)). It also surfaced a structural gap: most write endpoints' `400` validation-error response was not documented at all (filed as [#1124](https://gitlab.com/visiban/visiban/-/issues/1124)).

Neither blocked this flip: both were recorded as scoped, justified entries in `backend/schemathesis-baseline.json` ([schemathesis's baseline mechanism](https://schemathesis.readthedocs.io/) — matched by operation + check + failure class, not by the random value generated, so it doesn't need touching on every run) alongside #1119's findings.

- The `400` entries were pruned once the generic `400` rule above landed (#1165).
- #1119 and #1123 closed without their entries being pruned; [#1170](https://gitlab.com/visiban/visiban/-/issues/1170) pruned them by running the job's exact `st run ... --baseline-update --baseline-prune` invocation twice, full-length (600s each, different seeds) against a CI-equivalent Postgres — a short run reports valid entries as unobserved, so only entries unobserved by *both* full runs were dropped.
- That took the baseline from 41 entries to 12. Every surviving entry now carries a `"reason"` field — schemathesis's baseline format round-trips any key it doesn't itself define (see the `extra` dict in `schemathesis/baseline/model.py`), so this is a plain documentation field, not something `st run` reads.
- As of this prune none of the 12 survivors cite an open issue — all name a specific, inline cause instead (most are `@action`/APIView endpoints with no `@extend_schema`, where drf-spectacular's automatic inference doesn't match the real response — the same class of gap `@extend_schema` closes elsewhere per the "Adding annotations" section below).
- A future entry's reason should name an open issue instead, once one exists. Read the entries themselves for the current list; this paragraph is not re-synced on every future prune.
