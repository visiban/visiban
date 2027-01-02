# Run the test layer that matches your change
<a id="testing"></a>

Visiban ships several layers of automated tests. Run the one that matches what you're changing.

**Why it matters:** Add coverage in the same merge request as the behavior change, not in a follow-up.

| Layer | Location | Runner | When to add |
|---|---|---|---|
| Backend unit / integration | `backend/<app>/tests/` | `pytest` (Django test runner) | Every model change, serializer change, view change |
| Frontend unit / component | `frontend/src/test/` | Vitest + React Testing Library | Every component, hook, or utility change |
| End-to-end | `frontend/e2e/` | Playwright (Chromium) | User-visible flows that span multiple components |
| End-to-end, real backend | `frontend/e2e-real/` | Playwright (Chromium; Connect account also Firefox and WebKit), own config | The few journeys that must prove browser to database |
| Marketing screenshots (opt-in) | `frontend/e2e/marketing/` | Playwright (Chromium), own config | Only when a product surface changes; never part of the regression run |

## Backend tests

CI and local runs both go through `pytest` (`backend/setup.cfg`'s `[tool:pytest]` config),
not `manage.py test` — `pytest-django` reads the same `TestCase` classes.

```bash
cd backend
pytest                 # whole suite
pytest -q boards/tests/test_views_extra.py                                   # one file
pytest -q boards/tests/test_views_extra.py::CardAttachmentTests::test_list_attachments_empty  # one test
```

Use Django's `TestCase` for anything that touches the database. If a test spawns threads that hit the ORM, close per-thread connections before the thread exits — see [`CLAUDE.md`](https://gitlab.com/visiban/visiban/-/blob/main/CLAUDE.md#threaded-tests--always-close-db-connections) for the pattern.

### Process-global state is reset after every test *(#2815)*

An autouse fixture in `backend/conftest.py` reseeds the global `random` module from OS entropy and empties every built `InMemoryChannelLayer` at the end of each test, so it protects the test after the one that leaked (the first test of a class that seeds `random` in `setUpTestData` still sees that seed).

- Two leaks combined to fail `groups/tests/test_group_consumer_access_recheck.py` in full runs only. `seed_demo_data` calls `random.seed(42)` on the module-level generator and always makes the same draws, so every in-process run leaves `random` in the same state, and Channels names in-memory channels with `random.choice`: sockets opened after one run and sockets opened after the next get the same channel names.
- `accounts/tests/test_ws_credential_revocation_e2e.py` ends on server-side closes it never answers with a disconnect, so those channels stay joined to their `board_<id>` groups. The reset-database seed in `SeedResetDatabaseTests` restarts the id sequences and broadcasts `board_event` to the reused board ids, queueing frames for the dead channels.
- And a recheck `GroupConsumer` handed one of their names received the frame and died with `No handler for message type board_event`. The fixture docstring names the four node ids that reproduce it with the reset off.
- Either reset alone breaks that chain; both stay because each closes a separate leak. A test that needs a deterministic stream seeds `random` itself; a test that needs layer state sets it up inside the test.
- `boards/tests/test_suite_isolation_2815.py` proves both resets and that the fixture calls them at teardown.

### Query counts around a write request: warm the maintenance read *(#2982)*

`MaintenanceModeMiddleware` reads `get_maintenance_state()` on every non-SAFE request.

- The value is a 60 s entry in the process-wide `LocMemCache`, backed by `SiteSetting.get()` (`get_or_create(pk=1)`), and with `--nomigrations` no `site_settings` row exists until a test creates one, which its transaction then rolls back.
- So whether a measured POST, PATCH or DELETE pays for that read depends on what ran earlier in the shard: nothing on a warm entry, one `SELECT` on a miss with the row present, four (`SELECT`, `SAVEPOINT`, `INSERT`, `RELEASE SAVEPOINT`) on a miss without it.
- A bare `get_maintenance_state()` in `setUp` does not fix this: on an entry an earlier test left warm it neither creates the row nor restarts the TTL. That is how `DELETE relations/{id}/` measured 24 against a budget of 22 in one main pipeline and passed on the retry.
- Any test that counts queries across a write request calls `warm_maintenance_state()` from `boards/tests/query_budget.py` in `setUp`, or just before the capture. It creates the row in the test's transaction and stores a fresh entry.
- `CardMutationQueryCountTests.test_relation_delete_budget_holds_when_the_maintenance_entry_lapses_mid_test` replays the failure.

### Cached values must fit the production format

Tests run on `LocMemCache`. With a Valkey or Redis server configured, the cache stores JSON (`backend/visiban/cache_format.py`), so an autouse fixture in `backend/conftest.py` checks every value a test caches and fails the test if it would not come back unchanged.

- **Cache plain data.** Numbers, text, lists, dicts, tuples, sets, dates, `Decimal`, `UUID` and `bytes` work. A model instance or named tuple does not.
- **A module that starts using the cache** adds the shapes it stores to `CACHED_SHAPES` in `backend/boards/tests/test_cache_format.py`.
- **To run the backend tests against a real server**, set `CACHE_FORMAT_TEST_REDIS_URL`, for example `redis://127.0.0.1:6379/1`. They use their own key prefix and delete only their own keys.

### Fast test password hasher *(#2488)*

Under `pytest`, `backend/conftest.py` makes MD5 the preferred password hasher instead of the production PBKDF2 (about 1M iterations; PBKDF2 stays second in the list so a stored production hash still verifies), so `create_user()` and `set_password()` cost microseconds instead of about 100 ms each. The swap lives in the conftest and not in `visiban/settings.py`, so a production process can never pick it up; `accounts/tests/test_test_hasher_scope_2488.py` proves that.

A test that asserts real hashing behavior (a `pbkdf2_sha256$` hash format, `must_update` rehash on login) opts back in with `@override_settings(PASSWORD_HASHERS=["django.contrib.auth.hashers.PBKDF2PasswordHasher", ...])`, as `accounts/tests/test_credential_row_lock.py` does. CI test jobs also run their Postgres service with `fsync=off` (the `.pg-ci-fast-flags` anchor in `.gitlab-ci.yml`); the database is discarded with the job, so durability is not needed.

The `backend-test` shards, `backend-test-migrations`, `backend-test-slow`, `backend-test-pg-matrix` and `backend-test-pg-matrix-nightly` add `autovacuum=off` (the `.pg-ci-test-flags` anchor, which also repeats the `fsync=off` flags): a test's rows sit in a transaction that is rolled back, so an autovacuum `ANALYZE` that fires mid-test records the tables as empty and the planner picks slow plans for the rest of the job. The price is dead rows that nothing reclaims; see Dead rows under [Slow tests](#slow-tests-2524) for the mitigation.

### Migrations in tests *(#2490)*

The `backend-test` shards run `pytest --nomigrations -m "not migrations and not slow"` (see [Slow tests](#slow-tests-2524)): the test database is built straight from the models, which skips the ~70 s of applying every migration on each shard. Local `pytest` still applies migrations, since the flags live in the CI job command and not in `setup.cfg`.

The full migration graph is still applied from scratch on an empty Postgres database on every pipeline that runs the shards, by the blocking `backend-test-migrations` job. Creating its test DB is that apply, and it then runs `pytest -m migrations`. Its coverage is combined with the shards' in `backend-test-coverage`.

- **Prefer a fixture.** A test that only needs rows a data migration used to seed should create them with a fixture or factory, so it passes under `--nomigrations`.
- **Mark when the migration is under test.** Put `@pytest.mark.migrations` (or `pytestmark = pytest.mark.migrations`) on tests that use `MigrationExecutor`, run `call_command("migrate", ...)`, or migrate to or from a named migration. A test that imports a migration module and calls its `RunPython` function with a fake apps registry does not need the graph and stays unmarked.
- **Fail closed.** `backend/conftest.py` aborts the run with an error if a `migrations`-marked test would execute under `--nomigrations`, so such a test cannot pass vacuously. Run them with plain `pytest -m migrations`.
- **Postgres extensions.** Under `--nomigrations` the same `conftest.py` creates `pg_trgm` before the tables, because the `Card` trigram indexes need it and the migration that normally creates it does not run. A model that depends on another extension needs it added there.

### Slow tests *(#2524)*

A test marked `@pytest.mark.slow` (registered in `backend/setup.cfg`) leaves the `backend-test` shards.

- The CI pytest commands pass `--strict-markers` explicitly, because the `addopts` entry in `setup.cfg` was observed to only warn on a typo'd mark; `accounts/tests/test_strict_markers_guard_2524.py` pins that. Not every test that costs 10 s or more on Postgres CI is marked.
- After the #2816 refresh, 77 unmarked tests in `test_seed_demo_data.py` recorded 10 to 62 s each (about 1,715 s) and nine in `test_load_test_fixtures_2430.py` 12 to 41 s.
- Most of that was not the tests: they belong to `setUpTestData` classes that `least_duration` spread over up to eight shards, so every shard re-ran the class's seed and recorded it on the first of its tests it ran (#2818).
- `backend-test` now splits by `duration_based_chunks` (see [CI](#ci)), so there each class seeds once per job, or twice if a chunk boundary falls inside it.
- A class with both `slow` and unmarked tests, such as `DemoSiteDoesNotPerturbDefaultSeedTests` (one test marked), seeds in `backend-test` and again in `backend-test-slow`, and eight `SeedDemoSiteTests` tests and three `DemoSiteActivityVocabularyTests` tests that only read one `--demo-site` seed now share one in `SeedDemoSiteContentTests`.
- #2818 moved no test to `slow`, but #3307 did: the demo-seed classes, the 2430, 2745, 2858 and 3054 load-test fixture classes, the 2425 flow-range test and `DemoSiteAnchorTests` are `slow` now, because their seeds ran in every per-push PostgreSQL matrix leg and overran its timeout.
- These stay on the shards at 10 s or more on purpose:
    - The first test of each seeded class (it carries the class's seed).
    - The tests that must seed for themselves because they change settings, seed twice or create rows first (in `SeedDemoSiteTests`, `SeedResetDatabaseTests`, `SeedIdempotencyTests`, `SeedDeterminismTests`, `SeedDueDateAnchorTests`, `SeedExtraBoardsTests`, `SeedGroupCustomFieldAndSubResourceTests`, `SeedScaleTests` and `SeedWipeGuardTests`, 10 to 44 s each, about 350 s in all).
    - One in `test_flow_overview_2426` (39 s) and one in `test_flow_range_narrowing_2425` (30 s).
- The fixture classes have no other such test. Today the marked tests are in the seed and sample command suites (`test_seed_demo_data.py`, the 2430/2745/2858/3054 fixture files, `test_demo_site_anchor_2774.py`, `test_sample_boards.py`, `test_seed_analytics_history_2759.py`, one wipe test in `test_container_delete_vs_card_entry_lock.py`, and the gallery exporter's `test_sample_export_2774.py`, its export tests and the `SampleBoardDriftTests` drift check).
- A demo-site seed is dominated by the gallery boards (#2774), so a test whose assertions touch none of them seeds under `_demo_site_without_gallery()` from `test_seed_demo_data.py`, which can keep named gallery boards (#3168). A test that loops over every board keeps the full seed.
- The unmarked demo-site classes use it too (#3169), because `backend-test` shard 5 of 8 timed out once the gallery boards doubled every full seed.
- The tests that read every board or every row of a table (the board count, the stage, entry-requirement and parent-link reads, the largest-board and codename checks) moved to `SeedDemoSiteContentTests`, which keeps the full seed, and `DemoSiteHistoryReconciliationTests` also keeps it because it walks every board. The scale-3 title-corpus test (22.5 s) is deliberately not marked, so it stays on MRs.

- **Where they run.**
    - `backend-test` runs `-m "not migrations and not slow"`. The `backend-test-slow` job runs `-m "slow and not migrations"` as 4 parallel `pytest-split` shards (`parallel: 4`, #3157, `duration_based_chunks` over `backend/.test_durations`, #2816, #3307), instrumented like the `backend-test` shards.
    - Each shard writes its own `.coverage.slow-<n>` data file and `junit-slow-<n>.xml` report.
    - It runs on the Nightly schedule (`FUZZ_DEEP == "true"`), on every default-branch push, and on MRs that change any of the files below.
        - The seed or sample commands and their data and fixture modules, the committed gallery samples the `export_sample_boards --check` drift test compares (`backend/boards/sample_boards/**`, `sample-boards/**` including its `README.md`, and `docs/getting-started/sample-boards.md`; the drift test is marked `slow` so it runs here, #2774).
        - Any `models.py`, migrations, `backend/setup.cfg`, `conftest.py`, `.coveragerc`, requirements or `.gitlab-ci.yml`.
        - Plus the slow test files (including the `test_load_test_fixtures_2430/2745/2858/3054.py` fixture files and `test_demo_site_anchor_2774.py`, #3307), `boards/tests/history_reconciliation.py`, `boards/tests/suite_isolation.py` and the board import code the sample tests POST to (`boards/views/import_export.py`, `boards/views/analytics.py` (for the slow flow-range equivalence test), `boards/import_schemas.py`, `boards/import_errors.py`, `boards/services/date_shift.py`).
    - Tag pipelines match no rule, so on a tag `backend-test-coverage` combines without the `.coverage.slow-*` data. Every other schedule skips it, and there `backend-test-coverage` combines without it (measured impact about 5 of 31,449 statements, about 0.016%, #2489).
    - `test_seed_demo_data_demo_site_wipe` (the demo-site wipe lock guard) therefore runs only on main and nightly, while its two sibling wipe tests stay on MRs. Locally a plain `pytest` still runs everything.
- **Dead rows.** CI's test Postgres runs with `autovacuum=off`, so the rows a `TestCase` rolls back stay on disk and every later test scans them. On PostgreSQL, `backend/conftest.py` runs a plain `VACUUM` (never `ANALYZE`) on the bloated tables after each class that ran a `slow` test (in any run that selects slow tests, including the nightly pg-matrix), through `vacuum_dead_tables` in `boards/tests/suite_isolation.py`.
- **Coverage.** `backend-test-coverage` lists `backend-test-slow` with `needs: optional: true`, so an MR pipeline that did not create the job still combines the other data and keeps the 90% aggregate and 80% diff gates. When the job is present, the combine waits for all four shards.
- **Marking a test.** Mark a test (or its class) only when the class's seed costs about 10 s or more on Postgres CI, read from the JUnit time of its first test (`setUpTestData` is paid by whichever test runs first; `backend/.test_durations` can understate or omit it), and prefer a cheaper test that proves the same thing (the title-corpus test runs at scale 3 instead of 20 for that reason). Slow tests must not be the only coverage of a rule an MR can break outside the paths above.
- **Release guard.** `backend-test-slow` is in `ALWAYS_REQUIRED` in `scripts/wait-for-main-pipeline.py`, so a release tag needs all four shards green on the tagged main commit. A patch release is judged by its merge request's pipeline, so the job also runs in every MR into a `release/X.Y` branch.

### Tests that read files outside `backend/`

A test that reads a docs page, the chart, an nginx template, a script, a sample board or a frontend file carries `@pytest.mark.repo_files`. The `backend-test` shards are path-gated on `backend/**`, so on merge requests the `backend-repo-files` job runs just the marked tests (`-m "repo_files and not slow and not migrations"`) when one of those files changes.

`boards/tests/test_repo_file_triggers_3540.py` holds the list of test modules that reach outside `backend/`, what each reads and which job runs it. A new one fails there until you:

1. mark the reading test `repo_files`;
2. add the module and its paths to `REGISTRY`;
3. add any new path to the `changes:` list of `backend-repo-files` in `.gitlab-ci.yml` (GitLab allows 50 entries).

A marked test must skip or pass without the feature flags: the job sets none.

### Serializer fallback guard *(1.3+, #1731)*

Several serializer method fields (`BoardSerializer` and `GroupSerializer` counts and `is_starred`, `BoardFullSerializer.archived_card_count`, `AdminUserSerializer.owned_boards`, `GroupInviteLinkSerializer.created_by_username`, `GroupDetailSerializer.ancestors`) read an annotation or prefetch from the endpoint's queryset and fall back to a live query without it.

- On a list that fallback is one query per row. The test suite runs with `SERIALIZER_FALLBACK_GUARD = "raise"` (`visiban/settings.py`), so rendering such a list from an unannotated queryset raises `visiban.query_fallbacks.UnannotatedFallback`, naming the field.
- Fix the caller: fetch through the annotated queryset the field's comment names (for example `annotate_board_counts`, or `GroupViewSet.get_queryset()`). A single-object response is not reported, since one fallback query is what the fallback is for.
- The one exception is `GroupDetailSerializer.ancestors`: it also raises on a single object whose parent chain is not loaded, because its only caller (`retrieve`) uses the annotated queryset and a bare instance costs up to 6 queries. Under `DEBUG` the guard logs a warning instead, and in production it is off and changes nothing.

## Frontend unit tests

```bash
cd frontend
npx vitest              # watch mode
npm test                # single run with coverage off (CI mode; runs `vitest run`)
npm test -- --coverage  # single run with a coverage report
```

Prefer `@testing-library/react` queries in the order:

1. `getByRole(name: ...)` — matches how assistive technology sees the element
2. `getByLabelText` — for form fields
3. `getByPlaceholderText` — fallback when the field has no label
4. `getByText` — for non-interactive copy
5. `getByTestId` — last resort; prefer to avoid `data-testid` attributes

Mock API calls at the module boundary with Vitest (`vi.mock('../api/boards')`). Never mock `axios` directly — mock the function that uses it.

## Real-backend journeys
`frontend/e2e-real/` holds Playwright journeys that run against a real backend (#1422). The specs in `frontend/e2e/` mock the API, so they cannot see a serializer and frontend drifting apart. These can.

| Journey | What it proves |
|---|---|
| Persist | Sign in, create a card, move it, reload: it is in the destination cell |
| Collaboration | A second user's comment shows with their name after a reload |
| Roles | A viewer cannot add or comment; a collaborator comments but cannot move; a member moves |
| Realtime | A move in one browser appears in another over the WebSocket |
| Archive | An archived card is gone after a reload |
| Connect account | Connecting a sign-in provider works with the SPA and API on different origins (#3146) |
| Two hostnames | With the SPA and API on two hostnames of one site, Connect account and creating a card save (#3579) |

No spec in that directory calls `page.route()`.

### Browsers and the split-origin case

The journeys run on Chromium. Connect account also runs on Firefox and WebKit, because it depends on browser behavior: CORS, cookies, the CSRF header and referrer policy. These are Playwright's builds. WebKit is not Safari.

- **Covered:** the SPA and the API on the same hostname and different ports, so different origins on the same site. The SPA document is served with `Referrer-Policy: same-origin`, as the bundled nginx configs send it.
- **Two hostnames:** `split-hostnames.spec.ts` is configured for Chromium and Firefox on `app.e2e.localhost` and `api.e2e.localhost` with [`CSRF_COOKIE_DOMAIN`](../administration/configuration-env-vars.md#split-origin-hostnames) set: Connect account and creating a card, in a browser that already holds host-only `csrftoken` cookies. It uses a second backend (port 8113) and a second build (port 5274); override with `E2E_SPLIT_BACKEND_PORT` and `E2E_SPLIT_FRONTEND_PORT`. Playwright's WebKit sends no session cookie between two `*.localhost` hosts, so it joins only with another domain that resolves to loopback, such as `E2E_SPLIT_DOMAIN=lvh.me` (needs DNS). It has passed locally in Chromium, in WebKit (with `lvh.me`) and in Firefox, with that browser served from the `playwright:v1.59.1-noble` image.
- **Not covered:** hostnames on two different sites, and TLS.
- **Preflight:** not asserted directly, because Playwright does not report it in every engine. The cross-origin `POST` with `X-CSRFToken` and credentials cannot succeed unless the preflight passed.

The provider is a stub OpenID Connect server (`e2e-real/stub-idp.mjs`, port 8112, override with `E2E_IDP_PORT`). Only the suite's backend is configured to use it.

### Run it locally

You need a throwaway PostgreSQL database and a Valkey. Do not point the suite at your development database: it creates users and boards on every run. These containers are disposable:

```bash
docker run -d --name visiban-e2e-pg -e POSTGRES_PASSWORD=e2e -e POSTGRES_DB=e2e -p 127.0.0.1:25490:5432 postgres:17-alpine
docker run -d --name visiban-e2e-valkey -p 127.0.0.1:26490:6379 valkey/valkey:8-alpine

cd frontend
npx playwright install chromium firefox webkit   # one-time
E2E_DATABASE_URL=postgres://postgres:e2e@localhost:25490/e2e \
E2E_REDIS_URL=redis://localhost:26490/0 \
E2E_REDIS_CACHE_URL=redis://localhost:26490/1 \
E2E_PYTHON="$PWD/../backend/.venv/bin/python" \
npx playwright test -c playwright.real.config.ts

docker rm -f visiban-e2e-pg visiban-e2e-valkey
```

The config starts `daphne` on port 8111 (after `migrate`) and a production build served by `vite preview` on port 5273. The stub provider listens on port 8112. Override them with `E2E_BACKEND_PORT`, `E2E_FRONTEND_PORT` and `E2E_IDP_PORT` if they are taken. `E2E_DATABASE_URL` is required, so a missing variable cannot fall back to `backend/.env`.

### Choices

- **Backend:** `daphne` started by Playwright's `webServer`, with Postgres and Valkey as services. It serves HTTP and WebSocket like production, and needs no image build or Compose stack in CI. It does not cover nginx; `compose-prod-drill` does that side (#1364).
- **Data:** each journey calls `seed.py`, which creates its own users and board under a random suffix. Nothing is reset between journeys, so none depends on another's rows.
- **CI:** the `playwright-e2e-real` job is not required for merging. It runs when the suite itself changes and on the nightly load-test schedule, and can be started by hand on any other merge request pipeline. In a merge request into a `release/X.Y` branch it runs by itself and blocks, because the release guard judges a patch release by that pipeline.

## End-to-end tests (Playwright)

These specs mock the API; see [Real-backend journeys](#real-backend-journeys) for the suite that does not. E2E tests verify complete user flows against a real Vite server: the dev server locally, and a `vite preview` production build in CI. All API calls are intercepted with `page.route()` so no Django backend or database is required — tests run anywhere Node and Chromium can.

### Running locally

```bash
cd frontend
npx playwright install chromium   # one-time
npx playwright test               # all specs, headless
npx playwright test --ui          # Playwright UI mode (interactive)
npx playwright test filter-bar    # match by filename
npx playwright test --headed      # watch Chromium as it runs
```

`npm run test:e2e` is the same command (`playwright test`) via a package.json alias — either form works.

Locally, Playwright auto-starts the Vite dev server on port 5173 (`playwright.config.ts` → `webServer`). If you already have `npm run dev` running, Playwright reuses it. In CI it serves a production build with `vite preview` instead and runs 2 workers (#2485) in 3 parallel shards (`--shard=$CI_NODE_INDEX/$CI_NODE_TOTAL`, #3158, #3159); each shard uploads its own `playwright-report/`, `test-results/` and JUnit report.

### Directory layout

```
frontend/e2e/
├── fixtures/
│   ├── board.ts          # Single source of truth for USER, BOARD_FULL, CARD, etc.
│   └── test.ts           # The `test` every spec imports: fails on an unmocked API request
├── helpers.ts            # routeAuth(page), routeBoard(page), END_OF_LINE
├── login.spec.ts         # Unauth → login flow
├── board.spec.ts         # Board renders, card CRUD
├── filter-bar.spec.ts    # Label filters, chips, saved-filter tabs
├── swimlane.spec.ts      # Swimlane collapse/expand + persistence
├── card-peek.spec.ts     # 600ms hover popover
├── card-aging.spec.ts    # Card aging ramp overlay + idle-days badge
├── activity-drawer.spec.ts  # Cmd+\ drawer + WS events
├── card-detail.spec.ts   # Card dialog + unified activity timeline
├── command-palette.spec.ts  # Cmd+K search
├── theme.spec.ts         # Light/dark toggle + persistence
├── export.spec.ts        # Export button visibility + JSON trigger
├── mobile-nav.spec.ts    # Navigation drawer at narrow viewport
├── rich-text-editor.spec.ts  # Card description editor + markdown round-trip
├── card-description-caret.spec.ts  # Caret stays visible typing at the end of a description
├── demo.spec.ts          # Hosted demo visitor loop (explore, move a card, create-board refused)
└── marketing/            # Opt-in screenshot suite; excluded from the default run (see below)
```

### Fixture pattern

All regression-suite fixtures live in `frontend/e2e/fixtures/board.ts`. Every test imports the shared `USER`, `BOARD_FULL`, `CARD`, `SITE_CONFIG`, etc. — never inline a bespoke payload unless the test is specifically exercising a variant shape.

Most objects in that file are typed `Required<Interface>` from `src/types`, so `npx tsc -p tsconfig.e2e.json --noEmit` fails when such an interface gains a field the fixture lacks. `Required<>` is shallow: a new *optional* field on a nested type (such as a row of a board's `members`) is not caught, so add it by hand. Add the field with the value the serializer sends by default. Leave a key out of the type only when the serializer omits it from the payload. The check compares against the TypeScript interface, so the interface must still be kept in step with the serializer.

The one exception is the opt-in marketing-screenshot suite in `frontend/e2e/marketing/`. The default `playwright.config.ts` ignores it (`testIgnore`), so `npx playwright test` never runs it; it has its own config (`npm run shots:marketing`) and writes PNGs instead of asserting behavior. It keeps its own typed fixtures in `e2e/marketing/fixtures.ts` because `e2e/helpers.ts` hard-codes the test `USER` and `BOARD_LIST_ITEM`, and the shots need a realistic multi-customer dataset.

See [`frontend/e2e/marketing/README.md`](https://gitlab.com/visiban/visiban/-/blob/main/frontend/e2e/marketing/README.md) for how to run it and add a shot.

When a test needs a variant (e.g. a viewer with stricter export permissions), spread the base fixture and override only the differing fields:

```ts
const lockedBoard = {
  ...BOARD_FULL,
  current_user_role: 'viewer' as const,
  export_min_role: 'member' as const,
}
```

If you add a new serializer field on the backend, update the fixture in the same MR. A missing field silently breaks every spec that depends on the shape.

### Unmocked requests fail the spec

Import `test` and `expect` from `./fixtures/test`, not from `@playwright/test`:

```ts
import { test, expect, type Page } from './fixtures/test'
```

Any `/api/` request that no mock answers fails the spec, with the method and URL in the message. Without this, such a request left the page: CI has nothing listening on the API port, but with the local Docker stack up it reached the dev API, got a 401, and the app signed the test user out (#2533). A Vitest scan (`src/test/e2eApiGuardImport2533.test.ts`) fails when a spec imports `test` from `@playwright/test`.

The fix for a failure is a `page.route()` mock for the URL.

- There is no read allowlist (#2882): an unmocked GET fails a spec like a write, except for the reads the fixture answers empty. `fixtures/emptyReads.ts` lists them (the boards list, templates, samples, a board's sub-reads such as `columns/`, `movements/`, `children-view/` and `delete-impact/`, and the card sheet's sub-reads); the fixture installs them for every spec before the spec body runs.
- They are context routes, so any `page.route()` wins over them, registered before or after `routeAuth()` / `routeBoard()`, in a spec that calls those helpers or one that mocks the board itself. `routeBoard()` adds one more context route, the GET of a card in `board.cards`; a card it does not hold gets a 404.
- Among the page routes the helpers register (the `/full/` read, the cards list, extensions), the latest registration wins, so a spec overriding one of those registers its route after the helper call. Add a read to `emptyReads.ts` only when nearly every spec reaches it without caring about its rows; a read one spec needs is mocked in that spec.
- The guard does not cover WebSockets (use `routeWebSocket`) or a route that calls `route.continue()`.

### Route mocking

Most specs open with:

```ts
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

test.beforeEach(async ({ page }) => {
  await routeAuth(page)    // auth/me, site-config, providers, boards list
  await routeBoard(page)   // board/full, cards, saved-filters, WebSocket
})
```

Add per-test routes for endpoints not covered by the helpers:

```ts
await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/timeline/**`, (route) =>
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ count: 0, next: null, results: [] }),
  }),
)
```

**Patterns to keep consistent:**

- Use `**` prefix on routes so they match regardless of origin (`http://localhost:8000` in dev, any host in CI)
- Return `{ count, results: [...] }` for paginated endpoints — the frontend unwraps DRF pagination uniformly
- Register routes **before** `page.goto()` — routes set after navigation don't apply to the initial request
- Register the most specific route first if you have both a generic and a specific handler for the same path
- Endpoints that take query params (e.g. `?starred=true`) need a regex pattern in the helper — a bare glob like `**/api/v1/boards/` matches only the exact path and misses the query-string variant

### WebSocket stubbing

`routeBoard()` registers a stub that sends a `connected` event immediately, so the board never renders in "disconnected" state. For tests that exercise live events, override the stub:

```ts
await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
  ws.send(JSON.stringify({ event: 'connected', data: {} }))
  setTimeout(() => {
    ws.send(JSON.stringify({
      event: 'card.created',
      data: { id: 99, title: 'Remote-created card', /* ... */ },
    }))
  }, 200)
})
```

Event shape is always `{ event, data }` — never the flat `{ type, ...spread }` form. See `docs/api/websockets.md`.

### DOM query preferences

Match the semantic role whenever it exists — tests that assert on role + accessible name survive refactors that touch class names or DOM structure:

1. `page.getByRole('button', { name: 'Export board' })`
2. `page.getByRole('combobox', { name: 'Command palette search' })`
3. `page.getByLabel('Email address')` — form controls without a visible label
4. `page.getByPlaceholder('Search…')` — no label, has a placeholder
5. `page.getByText('Download started')` — status copy with no interactive role
6. `page.locator('#card-detail-title')` — last resort; the card title input has the accessible name "Card title" (`getByRole('textbox', { name: 'Card title' })`), and the card detail dialog is located with `page.getByTestId('card-detail-dialog')`

Avoid class-based selectors (`page.locator('.btn-primary')`) — they break on every Tailwind refactor.

### Moving the caret to the end of a line

Use `END_OF_LINE` from `./helpers` (`page.keyboard.press(END_OF_LINE)`), never a bare `'End'` or `'Home'`. On a macOS host, Playwright's Chromium driver maps those keys to the native editing commands `scrollToEndOfDocument:` and `scrollToBeginningOfDocument:`, which smooth-scroll the nearest scroll container without moving the caret. On Linux (CI) the same keys move the caret, so a spec that uses them behaves differently on a developer's Mac than in the pipeline (#1475).

`END_OF_LINE` is `Meta+ArrowRight` on macOS and `End` elsewhere.

### Mobile viewports

For tests that target the below-`lg` breakpoint (1024 px), scope the viewport at the `describe` level:

```ts
test.describe('mobile nav drawer', () => {
  test.use({ viewport: { width: 375, height: 720 } })
  // ...
})
```

Don't change the viewport mid-test — responsive layout transitions are expensive and flaky.

### Non-fetch side effects

Some components use `window.open()` rather than `fetch()` (e.g. board export → server-generated download). Intercept those with an init script that monkey-patches `window.open` before the page loads:

```ts
await page.addInitScript(() => {
  ;(window as unknown as { __opened: string[] }).__opened = []
  window.open = ((url?: string | URL) => {
    ;(window as unknown as { __opened: string[] }).__opened.push(String(url ?? ''))
    return null
  }) as typeof window.open
})

// later…
const opened = await page.evaluate(() => (window as unknown as { __opened: string[] }).__opened)
expect(opened.some((u) => u.includes('/api/v1/boards/1/export/'))).toBe(true)
```

Return `null` from the patched `window.open` to avoid popup blocker / `about:blank` noise.

### LocalStorage pre-seeding

Tests that assert "setting persists across reload" should pre-seed the key with `page.addInitScript()` so the value is written before any React code runs:

```ts
await page.addInitScript(() => {
  window.localStorage.setItem('user:prefs:theme', 'dark')
})
await page.goto('/settings')
await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
```

Never call `localStorage.setItem` after `page.goto()` — by then the provider has already read the initial value.

### Flake-resistance checklist

Before committing a new spec:

- [ ] Every `expect(...).toBeVisible()` on a post-navigation element includes an explicit `{ timeout: ... }` — don't rely on the default
- [ ] No raw `page.waitForTimeout(ms)` — wait on a DOM condition instead
- [ ] No race between a `page.route()` registration and a `page.goto()` that triggers the request — register first
- [ ] Assertions are keyed on role + name, not class names
- [ ] Fixtures are imported from `fixtures/board.ts`, not inlined per-test
- [ ] A before/after layout check (a `boundingBox()` read after a click or view switch) first waits on a signal that only the new state has, such as `aria-current` on the new tab or a control that only the new view renders.
    - A role query's `name` is a substring match, so `name: 'Filters'` also finds the old view's "Filters and view options" button and passes before the switch happens. Under CPU load the "after" box is then read from the outgoing view.
    - Playwright's own click can also scroll a partly clipped target into view by a pixel first, which a real press does not do (#2486, `e2e/lens-toolbar.spec.ts`)
- [ ] A spec that scrolls content to a position (a sticky band pinned at the top, a section scrolled to its start) gives that content more height than the scroller at the spec's viewport, with margin.
    - The browser clamps `scrollTop` at `scrollHeight - clientHeight`, so a last section shorter than the scroller can never reach the top, and the spec silently depends on the scroller's height: a chrome change that adds a few pixels of view height fails it with no product change.
    - Size the fixture so each section the spec scrolls to is taller than the view, and say so in a comment beside the sizing constant (`e2e/children-mode-sticky-band-2935.spec.ts`: with 10 rows per lane, `scrollTop` could pass the last lane's start by only 24px at 1440x700, and the one-row toolbar of #3123 gave the view 37px more height, so the lane no longer reached the top; the !2418 branch raised the fixture to 12 rows)

### Flake-resistance checklist (Vitest unit tests)

The Playwright list above has a unit-test counterpart. Every root-caused `frontend-test` flake so
far was a real defect that a loaded CI runner exposed, not test noise: a component defect in
#1304, #1305, #1319 and #2608 (focus left on `<body>`), and in #2608 also two test defects (a
wait on nothing, and page-wide queries too slow for the timeout):

- [ ] **Act only on a settled page.**
    - Finding the first element a fetch renders doesn't mean the page is idle: the commit that shows it can still have mount effects and further fetches queued, and on a slow runner `waitFor` returns inside that window. Before firing events, wait for the last thing the page loads.
    - `renderAdminPageSettled()` in `src/test/adminPage.test.tsx` is the pattern: it waits for `EmailSettingsSection`'s `Host` field, the last section to load.
- [ ] **Re-query after an event** (`screen.getByLabelText(...)`) instead of asserting on a node
  captured before it, so a remount can't leave the assertion reading a detached element.
- [ ] **Test the commit-to-effect window when a component holds a local input buffer.**
    - Mount it from a resolved promise (outside `act()`), call `stallEventLoopAfterWaitFor()` from `src/test/eventLoopStall.ts` inside the `waitFor` that finds the input, assert the mount effects haven't run yet, then type. `customFieldValueInput.test.tsx` and `lensFilterBar.test.tsx` show it.
    - The component rule this protects is in `frontend/ui-conventions/controls-and-settings.md` § Local input buffers and timers.
- [ ] **No timer that can outlive its component.**
    - Hold a delayed timer's id in a ref, clear it on unmount, and add a test that unmounts with the timer pending. ESLint `no-restricted-syntax` catches only a call whose id is visibly discarded (a whole statement, an arrow's expression body such as `.then(() => setTimeout(...))`, or `void setTimeout(...)`) with a delay other than a literal `0`.
    - It doesn't catch a stored id that's never cleared, so review still has to look for the cleanup.
- [ ] **No interaction loop that can outlive its test (#2177).**
    - Vitest does not cancel a timed-out test's body: a `for` loop of `await user.tab()` (or any `user.*` call) keeps dispatching keys on `document.activeElement` after the timeout, into whatever test runs next, and that test fails on both attempts because the retry's loop leaks too.
    - Stop such a loop on its own goal *and* on its test's teardown: `panel.isConnected` in the loop condition ends it once cleanup unmounts the panel (see the focus-trap Move-popover test in `cardDetail.test.tsx`). The victim is usually a later test whose portaled menu closes on Tab, not the loop's own test.
- [ ] **Wait for what the next line asserts (#2608).** A `findBy*` for text the first render already
  shows (a column name in a status strip) waits on nothing; the lines after it race the fetch.
  Wait for the fetched state itself (`No history yet.`), as `cardSummary.test.tsx` does.
- [ ] **Keep a large fixture cheap (#2608).**
    - A page-wide `getByRole` or `getByLabelText` walks the whole document, and every extra row is also rendered on each update; a test on a 50-row Users page can pass locally and exceed the 5 s timeout on a loaded runner.
    - Query `within()` the form or row (the `addUser` and `rowOf` helpers in `adminUsersFilters2501.test.tsx`), and where the server sets the page size and the size is not what is under test, serve a small page. Measure a slow test per step before raising its timeout.

## Writing tests that catch mutations

A test that only checks `status_code == 200` or `assertTrue(result)` passes when the code under it is wrong. The [mutation baseline](mutation-testing.md) shows what kills mutants instead. Four patterns account for nearly all of it.

The examples are real excerpts from `backend/boards/tests/`.

### 1. Exact values over truthiness

Assert the full value the caller sees: the whole message, every field, the wire value of an enum. A fragment check (`assertIn`, `startswith` alone) survives a mutant that wraps the message in extra text.

```python
# test_import_export_mutation_gaps.py
resp = self.post(_upload(b"x" * (1024 * 1024 + 1)))
self.assert_400(resp, "File too large. Maximum size is 1 MB.")
```

### 2. Boundary tests at N-1, N, and N+1

A `>=` to `>` change on a limit survives unless a test sits exactly on the limit. Test the last accepted value and the first rejected value, and assert the exact rejection message.

```python
# test_import_export_mutation_gaps.py
def test_cards_5000_accepted(self):
    resp = self.post(_minimal(cards=self._cards(5000)))
    self.assertEqual(resp.status_code, 201, resp.content[:300])
    self.assertEqual(Card.objects.count(), 5000)

def test_cards_5001_rejected(self):
    self.assert_400(
        self.post(_minimal(cards=self._cards(5001))),
        "Import contains 5001 cards, which exceeds the limit of 5000.",
    )
```

### 3. Persisted state after a reload

A response can be right while the row is wrong. Re-read from the database (`refresh_from_db()` or a fresh query) and assert on what was stored, including denormalized columns that must outlive the thing they point at.

```python
# test_movement_record_mutation_gaps.py
other_lane.delete()
row2.refresh_from_db()
self.assertIsNone(row2.from_swimlane)
self.assertEqual(row2.to_swimlane_name, "Other")
```

### 4. Denied paths assert that nothing happened

A rejected request must leave no row, movement, or event behind. Asserting the 4xx alone lets a mutant that writes first and rejects afterward survive. Count the rows after the denial, and check the exception detail or response body, not just the type.

```python
# test_import_export_mutation_gaps.py
def test_nothing_is_created_by_a_rejected_import(self):
    self.post(
        _minimal(cards=[{"title": "B", "column": "Nope", "swimlane": "General"}])
    )
    self.assertEqual(Board.objects.count(), 0)
```

The same applies to audit rows. This denied create asserts the exact 409 body, the unchanged count, and that no `CardMovement` row was written (a sibling suite, not a gap file):

```python
# test_limit_enforcement_paths.py
self.assertEqual(r.status_code, 409, r.content)
self.assertEqual(self._active(self.limited), 2)
# The rollback covers the audit row too.
self.assertFalse(CardMovement.objects.filter(notes="Card created").exists())
```

Do the same for broadcast events: assert nothing was queued.

### Row-lock tests (PostgreSQL only)

SQLite has no row locks, so a `select_for_update()` can be deleted without failing the SQLite suite. Test each lock with the hold-the-first-transaction pattern:

1. Pause the first request inside its transaction (after it took the lock and wrote, before it commits).
2. Start a second request only once the first is paused.
3. Assert both that the second couldn't finish before the pause ended and that the final state is consistent (distinct positions, caps respected).

Decorate the class with `@skipUnless(connection.vendor == "postgresql", ...)` and use `TransactionTestCase`. Every thread that touches the ORM must call `connections.close_all()` in a `finally`. Prove the test is meaningful by temporarily removing the lock and confirming it fails on PostgreSQL.

See `backend/boards/tests/test_concurrent_moves.py` (`ConcurrentMoveLockTests`) and `backend/boards/tests/test_concurrent_lock_sites.py`.

**Lock order** needs a different harness: the pattern above pauses after every lock is held, so it can't see the order they were taken in. Two requests that run the same lock statement can't reliably show it either: they usually lock in the same order even without `order_by("pk")`.

They can still differ if the sort column changes between their reads (a card move changes `position`), so pk order is still needed. Instead, force the opposite order from the test (#1556):

1. In the main thread, inside `transaction.atomic()`, lock the lower-pk row with `select_for_update(no_key=True)`, and use the same mode in step 3. A plain `FOR UPDATE` also blocks the `FOR KEY SHARE` that a foreign-key check takes, so a request that inserts a row referencing the locked one would wait even with its own lock removed, and the test would still pass.
2. Start the request in a thread and call `assert_blocked_on_lock` from `boards.tests.lock_wait`.
3. Lock the higher-pk row. A pk-ordered request holds neither row, so this succeeds; one that took the higher row first deadlocks.

Set up the rows so the order the query falls back to without `order_by("pk")` (for cards, `Meta.ordering` is `position`) is the reverse of pk order, or removing the call changes nothing. See `CardRelationLockOrderTests` in `test_concurrent_lock_sites.py`.

### Successful writes assert persisted state, not just a status *(#1404)*

The mirror of pattern 4: a success-path test must show the write landed correctly. Use the helpers in `backend/boards/tests/conftest.py`: `assert_response_matches_row(testcase, data, instance, fields)` compares response fields to the row re-read from the database, `last_board_event_id()` and `board_event_names(board, since_id)` check the change-feed rows the request produced. Also assert scope (board, column, swimlane), authorship, and the `CardMovement` or `CardActivity` row the endpoint owes.

`backend/boards/tests/test_write_persistence_1404.py` is the reference for card, comment, checklist, attachment, column, swimlane, and label writes. Members edit only cards they created, so build the fixture card with `created_by=<the acting member>`.

### Property-based tests (Hypothesis) *(#1424)*

`backend/boards/tests/test_card_position_invariants_1424.py` is a Hypothesis state machine. It creates, moves, reorders, archives, and unarchives cards through the HTTP API on a small board and re-checks four invariants after every step: unique positions per cell (contiguous in cells with no reorder or archive), every card's column and swimlane on the card's board, one `move` movement per cross-cell move and none per same-cell reorder, and append-only movement history.

- **CI profile:** `max_examples=40`, 16 steps, `derandomize=True`, `deadline=None`. The same examples run every time, so a red run is a real defect, not a flake. Roughly 10 to 30 seconds.
- **Deeper local or nightly run:** `HYPOTHESIS_PROFILE=deep` (300 examples, 30 steps).
- **Reading a failure:** Hypothesis prints the shrunk call sequence as `state.create(col=0, lane=0)`, `state.move(data=...)`, ... followed by the failing invariant.
    - The position invariants also print a `steps:` line (every create and move with the position the API returned) and the live `(id, column, swimlane, position)` rows. Replay those steps by hand against the API to reproduce.
    - Shrinking a deep sequence can take a minute or two; the first failing example is already enough to see which invariant broke.
- **Verified by mutation:** removing the target-cell shift in `move_card` (`F("position") + 1` becomes `+ 0`) fails the machine within seconds with `positions in (1, 1) are not contiguous from 0: [0, 0]`.
- **Both position defects it found are fixed and generated.**
    - The machine found a create after a same-cell reorder (`create_card` used the cell's row count as the next slot, #2562, now one past the highest slot) and an unarchive after a move out of the cell (the restored card returned to a slot a live card now held, #2563, now appended when the slot is taken).
    - The pinned tests in `backend/boards/tests/test_position_collisions_2562_2563.py` are the regression guard for #2562 and #2563 (the `ci` profile's 40 examples stayed green with either fix reverted); the machine generates same-cell reorders and unarchive as broader coverage.
- **Not asserted:** contiguity after a same-cell reorder (`position` is a raw slot, #2277) or after an archive (an archived card keeps its slot).

### What not to do

- **Do not write one test per mutant.** Write the smallest assertion that states the behavior; one test often kills several mutants. A suite shaped like the survivor list breaks on every refactor.
- **Do not pin the full wording of logger text.** Assert the level and a stable event-name prefix or key substring (`assertLogs(..., level="WARNING")` plus `assertIn("malformed payload", ...)`), not the whole sentence. Pin the full message only when it's a documented contract.
- **Do not assert on `.get()` defaults that are always overridden.** If no production input can reach the default, the mutant is equivalent: mark it `# pragma: no mutate -- <reason>` (a reason is required) instead of leaving it as a survivor. See the [policy](mutation-testing.md#equivalent-mutants-and-the-score-1503).
- **Do not chase equivalent mutants** (dead branches, schema constants guarded by `migration-check`); exclude them with a reasoned pragma. See "How to read the results" in the mutation baseline.

## CI

- Backend tests run in the `backend-test` job (8 parallel shards) on every MR that touches `backend/**/*` or `requirements*.txt` (`.gitlab-ci.yml` lists the few other files whose change also triggers it, such as docs pages whose text a backend test reads). The `backend-test-slow` job runs the `slow`-marked tests (see [Slow tests](#slow-tests-2524)). The companion `backend-test-migrations` job (blocking) runs `-m migrations` against a database built by applying the real migration graph; start there when a migration test is red
  - Shards are time-balanced by `pytest-split` from the committed `backend/.test_durations` file.
      - `backend-test` uses the `duration_based_chunks` algorithm, so each shard runs one contiguous run of the collected tests and a test class stays on one shard, or two when a chunk boundary falls inside it (#2818).
      - Under `least_duration` the tests of one `setUpTestData` class were spread over up to eight shards, and each shard re-ran the class's setup: a seed-command class paid up to 8 seeds of 20 to 60 s each per pipeline. JUnit times cover setup, so a class's `setUpTestData` cost is recorded on the first of its tests that a shard runs.
      - `backend-test-slow` uses `duration_based_chunks` too (#3307): a class's `setUpTestData` seed is paid on every shard the class lands on, and under `least_duration` the heavy seed classes of the slow set landed on every shard.
      - The PostgreSQL matrix (`scripts/pg-matrix-check.sh`) also keeps `least_duration`, on purpose: a pipeline runs only one of its 8 groups, and modeled with chunks, groups 4, 5 and 6 are almost all `test_seed_demo_data.py` tests, so 3 pipelines in 8 would check their PostgreSQL major against little but the seed command. Shards never write `.test_durations` (concurrent shards would overwrite each other's slice).
      - A stale file only degrades balance, never correctness. Tests missing from it get the average duration.
  - **Refresh it from CI's own timings** at each dot-release close (a `/release` pre-flight item) or after a large batch of new tests (#2422). From the repo root, with `glab` authenticated and `backend/.venv` set up, run `python3 scripts/refresh_test_durations.py --pipeline latest --collect --output backend/.test_durations`, then commit the file on a `chore/` branch.
    - **What it does:** reads the newest green `main` push pipeline's test report, which holds every shard's JUnit per-test times, and maps each row to a pytest node id from a local `pytest --collect-only -q`.
        - It drops rows whose test no longer collects. It leaves out collected tests with no CI timing, so pytest-split gives them the average.
        - Repeated rows for one node id (reruns, subtests) are summed.
    - **Why not `pytest --store-durations`:** that needs a full single-process run, and local SQLite timings do not match CI's Postgres runners. The file it left behind in 2026 covered 6,314 tests and 12.7 minutes, against ~11,800 tests and ~105 CI job-minutes, so shard estimates were off ~5x.
    - **Expiry:** the JUnit reports expire with the shards' artifacts after 1 day, so use a recent pipeline. `--pipeline <id>` picks a specific one. `--test-report <file>` (from `glab api projects/:id/pipelines/<id>/test_report`), `--junit junit-*.xml` and `--collected <file>` work offline.
    - **Test:** `bash scripts/tests/refresh_test_durations.test.sh` (in the `script-tests` job).
- <a id="change-feed-client-jobs"></a>The change-feed clients (`clients/python`, `clients/typescript`, #1178) have their own CI jobs, all triggered by `clients/**`:
    - `clients-python-unit` runs the stdlib `unittest` suite with `coverage` and fails below 80%.
    - `clients-typescript-unit` runs `tsc`, `vitest` (80% threshold) and the build. `clients-typescript-sast` runs eslint with the security plugin.
    - `clients-contract` boots a real backend, then runs both packages' live tests: a feed phase, a real `prune_board_events` run, then an expired-cursor phase. It sets `VISIBAN_CONTRACT_REQUIRED`, so missing configuration fails the job instead of skipping. An API change that breaks the clients fails the OSS pipeline.
    - `clients-contract` runs on merge request and `main` pipelines (never on schedules) when any of these change:
        - `clients/**`
        - the boards feed code (views, serializers, models, URLs, permissions, broadcast, `services/feed.py`, the pruner)
        - `backend/accounts/**`
        - `backend/visiban/` settings, URLs, permissions or exceptions
        - `backend/webhooks/**`
        - `backend/requirements.txt`
        - `.gitlab-ci.yml`
        - the events and webhooks docs
    - Both unit suites also run every scenario in `clients/contract/fixtures.json`. Add a scenario there, not in one language's test file, so the two stay in step. The shared file keeps them alike on the scenarios it covers; it does not prove they match elsewhere. Locally: `cd clients/python && PYTHONPATH=src python -m unittest discover -s tests -t .` and `cd clients/typescript && npm ci && npm test`.
- `backend-benchmark` is a **manual** job (#1341) that runs `python manage.py benchmark --fail-on-budget`.
    - **Trigger:** use the pipeline page's manual-job play button on an MR or `main` pipeline. It's `allow_failure: true` so an unrun job never blocks a merge, and it never runs on schedules or tags.
    - **What it does:** the command seeds its own throw-away board (100 cards) and counts SQL queries for the card list, `full/`, and `summary/` against committed budgets. It fails on a non-2xx response, on `DEBUG` being off, or on any endpoint over budget.
    - **Locally:** `cd backend && DEBUG=True python manage.py benchmark --fail-on-budget`
    - **Why manual:** the same `benchmark --fail-on-budget` already runs on Postgres inside `backend-test` on every backend MR via `BenchmarkCommandCiGateTests.test_within_budget_passes_with_fail_on_budget`, so an automatic job would be near-redundant and cost a Postgres + Valkey pair per MR. Run on demand it adds `DEBUG` taken from the environment, a run outside a `TestCase` transaction, and a fresh `migrate`.
    - **Latency:** regressions that keep the query count identical are covered by `nightly-load-test` ([nightly-load-test.md](nightly-load-test.md)).
    - **First measured** on Postgres in #1341: cards 9, `full/` 17 (budgets at the time were 12, 20 and 10; the current shared values are in the Budgets bullet below), `summary/` 4 (budget 10).
    - **Linked and parent-tier rows** (#2424, #2210): the command also seeds the nightly load test's linked fixture (`seed_linked_boards`) and measures `/full/` and the card list on the 500-card child board (`FULL_LINKED_BUDGET`, `CARD_LIST_LINKED_BUDGET`) and on a parent board whose reads add `children_rollup` (`FULL_ROLLUP_BUDGET` = 38, `CARD_LIST_ROLLUP_BUDGET` = 20; 27 and 18 measured on Postgres, 2026-11-25, before #2089's `event_cursor` added 8 constant `/full/` queries, inside a transaction, to `FULL_ROLLUP_BUDGET`; a group-inherited reader costs one more, which the group budget in `test_query_counts.py` covers with +9).
        - `backend/boards/tests/test_query_counts.py` also pins that the [default child board options](../api/board-parents.md#default-child-board-options-since-13) read costs the same number of queries however many boards qualify.
        - These budgets are not shared with `test_query_counts.py`; the flat query-count tests stay as they are. Latency budgets for the linked board are separate and still pending a NUC run (see [Pending budgets](nightly-load-test.md#pending-budgets)).
    - **Budgets** are shared constants (`CARD_LIST_BUDGET` = 14, `FULL_BUDGET` = 34, `SUMMARY_BUDGET` = 10) defined in `backend/boards/management/commands/benchmark.py`.
        - `backend/boards/tests/test_query_counts.py` asserts that each equals its `BUDGET` there, and `test_benchmark_command_shares_these_budgets` fails if they drift. The benchmark's cards check serializes `_card_queryset` directly (a subset of the endpoint), so it's a coarser check, not a replacement.
        - When a budget legitimately changes, update both the `benchmark.py` constant and the matching `BUDGET` in `test_query_counts.py` (the test only asserts they are equal, it does not import one from the other), then follow [perf-bench.md section 6](https://gitlab.com/visiban/visiban/-/blob/main/.claude/agents/perf-bench.md).
- Frontend unit tests run in `frontend-test`. Unlike `backend-schema-fuzz` below, a single failed test retries once automatically under CI (`vitest.config.ts`'s `test.retry`, gated on `process.env.CI` so local runs stay strict) before failing the job.
    - The retry only absorbs a one-off scheduler hiccup.
    - Every occurrence that has been root-caused was a component defect that failed on both attempts: a leaked post-save timer (#1319 occurrence 3) and an effect-seeded input buffer racing the first edit (occurrence 4; occurrence 1 was most likely the same race).
    - **A red job whose test shows `(retry x1)` means a real bug.** Investigate it; don't re-run the job until it passes.
    - Don't raise the retry to 2 either. A second retry wouldn't have saved any of these, and it would hide the next one.
- Playwright E2E runs in `playwright-e2e` — builds the frontend (`VITE_API_URL=http://localhost:8000 npm run build`), serves it with `vite preview`, and runs 2 workers (#2485) in 3 parallel shards (`--shard=$CI_NODE_INDEX/$CI_NODE_TOTAL`, #3158, #3159); each shard uploads its own `playwright-report/`, `test-results/` and JUnit report. It is blocking (`allow_failure: false`, #2392) now that the redesigned-board screenshot baseline has run green on `main`; a red e2e job fails the MR pipeline.
- `backend-schema-validate` checks the generated OpenAPI document is well-formed;
  `backend-schema-fuzz` goes further and fuzzes a real, running instance with
  [schemathesis](https://schemathesis.readthedocs.io/) to catch a response that doesn't match
  its declared schema — see [`docs/development/schema-validation-ci.md`](schema-validation-ci.md#fuzz-testing-the-contract-against-real-responses-backend-schema-fuzz).
  It's blocking (`allow_failure: false`) as of #1120.
    - A handful of already-tracked schema-accuracy gaps (#1119, #1123, now closed) were recorded as scoped, justified entries in `backend/schemathesis-baseline.json` rather than blocking on them landing first.
    - #1170 pruned the leftovers down to 12 entries (from two full-length runs, different seeds), each now carrying a `"reason"` field.
    - The undocumented-`400` gap (#1124) is closed generically by `visiban/schema_hooks.py` (#1165).
    - **A red run is a real defect, never a flake.** Don't retry it; see the
  [triage steps](schema-validation-ci.md#a-red-backend-schema-fuzz-job-is-never-a-flake)
- `backend-schema-fuzz-git-lens` is the same fuzz with `GIT_LENS_ENABLED=True`, narrowed to
  the Issue Board Lens routes, with its own `backend/schemathesis-baseline-git-lens.json` and
  the GitHub/GitLab calls answered by an in-process stub (#1338). See
  [`docs/api/openapi.md`](../api/openapi.md)
- The `changelog-check` job blocks the pipeline if no fragment is added under `changelog.d/`

### SonarCloud coverage import (#1370)

SonarCloud doesn't run tests. It imports the reports the `test` stage already produces, via `sonar.python.coverage.reportPaths` and `sonar.javascript.lcov.reportPaths` in `sonar-project.properties`. The nightly `sonar:scan` job consumes:

- the `backend-test-coverage` artifact (`backend/coverage.xml`, Cobertura);
- the `frontend-test` artifact (`frontend/coverage/lcov.info`). `lcov` is one of the vitest `coverage.reporter` formats alongside `text` and `cobertura`, which GitLab's coverage badge and `coverage_report` still depend on.

Neither report resolves from the repo root as emitted, so `scripts/sonar-scan.sh --prep-only` rewrites them into `backend/coverage.sonar.xml` (injects the `<source>` root) and `frontend/coverage/lcov.sonar.info` (prefixes `SF:src/` with `frontend/`).

- **Reproduce the CI scan locally:** generate both reports, then run `SONAR_TOKEN=... scripts/sonar-scan.sh`.
- **`--prep-only`** prints how many class entries and `SF:` files each rewritten report lists (and warns on zero), so the nightly log shows whether paths resolved.
- **`scripts/sonar-scan.sh --self-test`** fixtures both rewrites and runs in the `sonar-scan-selftest` (member of `lint-selftests-alpine`) CI job.

Test code, migrations, repo tooling, and seed/factory modules are removed from the coverage denominator by `sonar.coverage.exclusions`. Each entry is justified in the properties file, and nothing under product source is excluded.

### Mutation score (#1384)

Coverage says a line ran. A **mutation score** says whether the tests would notice if the line were wrong.

The weekly `backend-mutation` job makes one small change at a time to the code (flip `==` to `!=`, change a constant, replace a value with `None`), re-runs that code's tests, and counts the change as **killed** if a test fails or **survived** if every test still passes.

It covers `boards/permissions.py`, `boards/services/cards.py`, the `CardMovement` class in `boards/models.py` and `boards/views/import_export.py`; the list and each target's test files are `TARGETS` in `backend/mutmut_config.py`.

- **What the number means:** 92% means that of every 100 small, plausible bugs introduced into the code, the tests caught 92.
    - The other 8 are *survivors*: changes the tests couldn't tell apart from the real code. A survivor is either a missing assertion (worth a test) or an equivalent mutant (a change no production input could observe).
    - It isn't a measure of correctness, and a high score in these modules says nothing about code outside them.
- **Score:** the **adjusted** score is `(killed + timeout) / (killed + timeout + survived + suspicious)`; mutants on other shards' lines (`skipped`) aren't counted.
    - Mutants excluded with `# pragma: no mutate -- <reason>` are left out of it. The **raw** score also counts them (as not detected), so exclusions stay visible; both are printed and written to the artifact.
    - A timeout counts as killed because the change hung the suite.
- **Where to read it:** the `backend-mutation-report` job log prints one line per target and then the merged counts and score. The `mutmut-cicd-stats.json` artifact (kept 30 days) holds the merged numbers at the top level and each target under `targets`. It runs on the Weekly mutation testing schedule only (Sundays, 01:45 ET), never on an MR.
- **Floor:** `MUTATION_MIN=0.90` gates the **merged adjusted** score over all targets (exit 1 below it).
    - A target under 90% on its own is named in the log but doesn't fail the job by itself. `backend-mutation-report` is blocking (`allow_failure: false`, #1384), so a score under the floor turns the Weekly mutation testing pipeline red; the shard jobs stay `allow_failure: true` because the report judges them.
    - The floor is a fraction (`0.90`, never `90`); `0` or a value outside (0, 1] is rejected (exit 2).
- **Red can also mean not measured** (exit 2): a shard or a whole target's stats files didn't arrive (a shard timed out or failed before writing its file), a file is malformed, a target's shards aren't one consistent run (their `total` mutant counts differ, or their non-skipped mutants don't add up to that total), a run finished with untested mutants, or nothing was scoreable.
    - The export step also exits 2 if mutmut isn't importable or if a source file has pragmas that change no mutant count. The artifact is still written and carries a `not_measured` key with the reason; read the log to tell this from a low score.
    - An invalid `MUTATION_MIN` fails before any stats are read, so that run has no artifact; fix the variable. Treat not measured as a broken job, not a score.
- **Reading survivors:** survivors aren't in the artifact. Reproduce the target locally in a throwaway copy of `backend/` (see [Mutation Testing Baseline](mutation-testing.md#how-to-reproduce)), then `mutmut results` lists them and `mutmut show <id>` prints the diff of one. For each survivor ask, in order:
    1. Could any production input observe this change? If not, it's an **equivalent mutant**: mark it with a reasoned `# pragma: no mutate`.
    2. Does any test in the target's list reach the line? If not, it's **untested code**.
    3. Otherwise it's a **missing assertion**: add the smallest assertion that fails on the mutant (an exact message, a boundary value, an empty case).

    See [Writing tests that catch mutations](#writing-tests-that-catch-mutations).

### Coverage targets

Three different numbers apply. They measure different things; see
[SonarCloud § Why GitLab's coverage badge and Sonar's differ](sonarcloud.md#why-gitlabs-coverage-badge-and-sonars-differ).

| Measure | Target | Enforced by |
|---|---|---|
| SonarCloud overall coverage (backend and frontend, product source only) | **At least 85%**, with **80% as the floor** | Policy, read on the SonarCloud dashboard. Not a CI gate |
| Backend aggregate | **90%** | `backend-test-coverage` runs `coverage report --fail-under=90` and blocks the pipeline |
| Frontend aggregate | Lines **83%**, statements **80%**, functions and branches **77%** | `coverage.thresholds` in `frontend/vitest.config.ts` |
| Lines an MR adds or changes | **80%** | the diff gate in `backend-test-coverage`, and `frontend-diff-coverage` (see [Diff coverage](#diff-coverage-1076)) |

The frontend thresholds are a floor that stops the aggregate from regressing, and they are lower than the Sonar target. A change that leaves the frontend at its threshold can still pull Sonar's combined number under 85%, so aim higher on new code instead of treating the threshold as the goal.

**Watch out:** Raise a threshold when the aggregate has stayed comfortably above it. Never lower one to make a pipeline pass.

### Backend coverage core (#2491)

Every backend test job runs under `coverage run`. coverage.py's default core is a C tracer that pays a callback on every line event. On Python 3.12+ the `sysmon` core uses PEP 669 `sys.monitoring`, which disables each line after its first hit, so it has lower overhead. One local A/B on `boards/tests/test_views_cards.py` measured 35.5 s on the C tracer against 30.1 s on `sysmon`; that is a single run, not a benchmark.

`backend/.coveragerc` sets `core = sysmon` under `[run]`, so it applies to every coverage run of the backend suite, in CI and locally, with no per-job variable to drift. The setting lives in `.coveragerc`, not `backend/setup.cfg`: coverage.py reads `.coveragerc` first and ignores `setup.cfg` when it exists.

On Python 3.12 and 3.13, `sysmon` has no branch coverage and no dynamic contexts. The backend config sets neither `branch` nor `dynamic_context`. Don't add `branch = true` without moving off `sysmon` (or to Python 3.14+, the first version where `sysmon` supports branch measurement).

To compare against the old core locally, run with `COVERAGE_CORE=ctrace`, which overrides the config.

If `sysmon` can't be used (Python older than 3.12, `branch = true`, or dynamic contexts), coverage.py warns `Can't use core=sysmon` and falls back to the C tracer, so a run there loses the speedup but still measures correctly.

**Watch out:** If aggregate coverage drops by more than 0.1 percentage points after a change to this setting, lines have gone unmeasured. Treat it as a blocker, not rounding.

### Diff coverage (#1076)

**Why it matters:** `backend-test-coverage` and `frontend-test`'s vitest thresholds gate the *aggregate* coverage of the whole codebase. That number moves slowly: a large, well-tested codebase can absorb a fully untested new feature and barely notice.

The backend diff gate and `frontend-diff-coverage` close that gap. The backend diff gate runs inside `backend-test-coverage` itself (#2497): it used to be a separate `backend-diff-coverage` job chained after it, which cost a second runner wait on every backend MR for a second report over the same data. Both backend gates always run and the job fails if either one fails; the log line `FAIL: aggregate coverage is below 90%` or `FAIL: diff coverage is below 80% of changed lines` says which.

- They run only on MR pipelines (there's no diff to measure on `main`). On `main` and schedules, `backend-test-coverage` runs only the aggregate gate.
- They use [`diff-cover`](https://github.com/Bachmann1234/diff_cover) to measure coverage of only the lines the MR adds or changes, against the same `coverage.xml` / `cobertura-coverage.xml` the aggregate jobs already produce. No test re-run.
- Both are blocking at **80% of changed lines** and print the uncovered line numbers in the job log (`--show-uncovered`), not just a percentage.

Excluded from the diff denominator on both sides:

- backend `*/migrations/*` and `manage.py` (schema, not behavior; see the `backend-test-coverage` job comment in `.gitlab-ci.yml` for why the aggregate run *does* count migrations but the diff gate doesn't);
- frontend `src/test/*`, `*.test.*`, `*.spec.*` (already excluded from the coverage report itself by `vitest.config.ts`'s `coverage.exclude`; the CI job's `--exclude` is belt-and-suspenders).

Generated files, if any are ever introduced, should be added to the same exclude list.

### Diff coverage escape hatch

An MR can legitimately fail this gate without meaning "add more tests": a pure refactor that only moves lines, or a vendored file with no realistic local test. When that happens:

1. Say so explicitly in the MR description (a line under a `## Notes` heading is enough:
   *"backend-test-coverage's diff gate fails on moved-but-unchanged lines in `foo.py`;
   no new behavior to test."*).
2. A reviewer confirms the reasoning and re-runs the job manually with an adjusted
   understanding, or approves the MR with the failing job explicitly acknowledged.

**Watch out:** The override is always visible in the MR discussion and job history. Never silence the gate by weakening the threshold or broadening `--exclude` to route around a single MR.

### Added-file coverage guard (#1091)

**Why it matters:** `diff-cover` has an inverted blind spot. A **brand-new** source file with zero tests never appears in `coverage.xml` / `cobertura-coverage.xml` at all, so `diff-cover` finds no rows for it and reports **100%** for that file. A file with *some* tests gets scrutinized; a file with *none* sails through.

(The aggregate-coverage version of this same bug, an uninstrumented CI job reading as 0%, is #1090.)

`added-files-coverage-check` closes this gap. It reuses the same `coverage.xml` / `cobertura-coverage.xml` artifacts as the diff-coverage jobs above (no test re-run). For every file *added* (not modified) since the MR's merge-base, it checks:

- the file is in scope: `backend/*.py` and `frontend/src/*.ts(x)`, excluding whatever `backend/.coveragerc`'s `omit` list and `vitest.config.ts`'s `coverage.exclude` list already exclude (plus migrations and `manage.py`, same as the diff-coverage `--exclude`);
- the file has a `<class filename="...">` row in the report. If not, it fails the build, naming the file and explaining what to do about it in the job log.

The script (`scripts/check-added-files-covered.mjs`) ships a `--self-test` mode, run in its own `added-files-coverage-check-self-test` CI job on the same `node:22-alpine` image as the real check. It builds a synthetic git repo and coverage fixtures in a temp directory (no network, no database, no changes to the real working tree) and asserts detection fires on a known-bad fixture and stays clean on a known-good one. This is the house pattern for bespoke gate scripts described in #1093.

### Stale dev venv

**Symptom:** a clean branch fails with a bare `ModuleNotFoundError` that reads like a regression (#1715: `mcp` 1.x installed against the `mcp==2.3.0` pin).

**Cause:** backend tests run against the venv in `backend/.venv`, which every `scripts/wt` worktree shares by symlink, and `backend/requirements.txt` moved since the venv was last synced.

**Fix:** run `scripts/wt doctor` (also run by `scripts/wt new`). It warns, per drifted `==` pin, `<package>: requires X, installed Y`. Then run `backend/.venv/bin/pip install -r backend/requirements.txt`.

The check is covered by `scripts/tests/wt-doctor-drift.test.sh`.

Every `glab`/`gh` call in `scripts/wt` is bounded by `WT_FORGE_TIMEOUT` (a positive integer, default 20 seconds). A stalled call degrades to a warning instead of hanging, and `scripts/wt release <issue>` clears a lock left behind. `scripts/tests/wt-forge-timeout.test.sh` covers this.

`scripts/wt prune` removes a clean worktree whose branch is gone from origin when one of these holds: the tip is an ancestor of the default branch; `git cherry` finds every patch there; a merged merge request into the default branch has that exact head; or the tip was the head of an earlier version of such a merge request (the merge request `versions` API), which covers one rebased before it merged. A branch that was never pushed is removed only when it has commits of its own, no merge commits, and every patch already in the default branch (bundled into another merge request); an empty commit does not count as landed. Removing such a worktree does not release its issue lock, because the branch had no merge request of its own and the issue may still be open; the closing sweep releases it once the issue is closed. A lookup that fails or cannot be read keeps the worktree. Three kinds of worktree are kept even with `--force`: a locked one (`git worktree lock`); one with no commit made in it since it was created; and one whose status cannot be read. The second protects a session that has not committed yet: a new worktree on a reused branch starts on a tip that already landed, and one moved onto another branch's commits (`merge --ff-only`, `reset --hard`, `rebase`) counts as landed once those commits do. `prune` reads this from the worktree's own `HEAD` reflog, so it also keeps a finished worktree whose commits were all made elsewhere, or where a `git reset` to another commit, a branch switch or a branch rename came after the last commit, or an aborted `git am`; remove one of these with `scripts/wt remove`. In a repository using the reftable ref format there is no reflog file to read, so `prune` keeps every worktree there; use `scripts/wt remove`. Two cases are not protected. One is any rebase that drops all of your own commits and leaves only another branch's (an interactive rebase, `git rebase --skip`, or a plain rebase onto a branch that already has them). The other is `git rebase <upstream> <other-branch>`, which switches the worktree to that branch without a checkout entry in the reflog. Lock the worktree until you commit again. `scripts/wt remove` also refuses a worktree whose status it cannot read, even with `--force`: repair it, or run the `git worktree remove --force` command it prints and then release what is left by hand (`scripts/wt release <issue>` for the issue lock). Both commands count untracked files even when `status.showUntrackedFiles` is `no`. A removal that fails does not end the run. That worktree is kept, unless git had already stopped tracking it (for example, it holds a read-only ignored directory): then it is only partly removed, and `prune` prints the path for you to delete by hand. The local branch ref is never deleted. A branch rebased locally before its first push and changed by a conflict is kept, and so is a bundled commit whose patch changed; check those with `git range-diff`. A match shows the work was in the merge request, not that all of it landed (a commit dropped from the merge request before merge stays only on the local branch), and `git cherry` ignores whitespace-only differences. The local branch is always kept, so those commits can be recovered; ignored files are not. `scripts/tests/wt-prune.test.sh` covers this.

`scripts/wt prune` ends with a sweep that removes `status::wip` from every closed issue still carrying it (a bare `wt claim`, a branch that closed several issues, a worktree removed another way). It lists them through the REST API (`glab api ... --paginate`), never touches an open issue, posts no comment, and warns "sweep skipped" (exit 0) when the listing fails. A release that fails (for example a 403) is reported by issue number with `scripts/wt release N` as the retry and is not counted. `scripts/tests/wt-sweep.test.sh` covers this.

## Git hooks

Run `scripts/setup-hooks.sh` once per clone to install the push-time collision check, the pre-commit secret scan and the `prepare-commit-msg` session trailers.

`scripts/wt` (see its `--help`) applies a `status::wip` GitLab label when you create a worktree with `wt new`/`wt claim`, so a parallel agent or teammate doesn't grab the same issue. That lock only covers work that goes through `wt`. A plain `git checkout -b feat/N-something` bypasses it entirely, and the first sign of a collision is two merge requests solving the same issue.

`scripts/check-issue-collision.sh` closes that gap at push time, regardless of how the branch was created. Install it once per clone:

```bash
scripts/setup-hooks.sh
```

This installs a `pre-push` hook, a `pre-commit` hook and a `prepare-commit-msg` hook (the `Claude-Session` trailer). Every `scripts/wt` worktree of this clone shares them, since hooks live in the git common dir, so there's no need to re-run per worktree.

Before each push, on a branch named `(feat|fix|chore|docs)/<issue>-...`, the `pre-push`
hook:

- **Blocks the push** if an *open* merge request already exists for that issue from a
  *different* source branch — naming the MR and branch
- **Warns only** (never blocks) if the issue is already closed, or its `status::wip`
  lock is held by a different branch, possibly another worktree
- **Degrades to a warning and allows the push** whenever the forge can't be consulted —
  `glab` missing or unauthenticated, no network, origin isn't GitLab-hosted — so being
  offline never blocks a push

For the legitimate stacked-MR case (two branches against the same issue on purpose),
override a detected collision with:

```bash
ALLOW_ISSUE_COLLISION=1 git push ...
```

The `pre-commit` hook runs `scripts/gitleaks-precommit.sh`, blocking a commit that stages a hardcoded secret.

- It no-ops with a warning if `gitleaks` isn't installed locally. The merge-blocking `gitleaks-scan` CI job is the hard gate; this hook is just the earliest possible local catch.
- Install gitleaks with `brew install gitleaks` (or see [gitleaks releases](https://github.com/gitleaks/gitleaks/releases)).

`setup-hooks.sh` is idempotent and never clobbers a hook it doesn't manage (e.g. a hand-written lint hook) for any of the three.

- It prints the line to add manually so they can be chained instead.
- Run `scripts/setup-hooks.sh --check` to verify, with no side effects, that all three hooks are installed and managed.
    - It exits 1 naming each missing, unmanaged, or non-executable hook (a legacy frontend-lint-only `pre-push` is called out with replace/chain advice; a legacy hook that already invokes the managed script on a non-comment line counts as chained and passes).
    - It also exits 1 when `core.hooksPath` points git at a different directory than the one the hooks were installed in.
    - `scripts/wt new` and `scripts/wt doctor` run it, installing any missing managed hook and warning (never failing) if one is still missing.
- Run `scripts/check-issue-collision.sh --self-test` to exercise the issue-collision check offline against stubbed forge responses.

**Yes, but:** These hooks are local, best-effort checks. `gitleaks-scan` is the CI job that blocks a merge; `check-issue-collision.sh` has no CI counterpart (see [CI gate self-tests](ci-gates.md#known-gaps-and-deferred-work)).
