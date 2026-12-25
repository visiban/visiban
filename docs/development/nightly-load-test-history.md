# Load test history: drifts and regressions

Investigations of the October 2026 drifts, the November 2026 flow-metric regression and the cumulative flow whole-history read.

**Why it matters:** read it before you blame a new slowdown on your change.

## The October 2026 `board_full` drift — #1800

**Verdict: a real regression, partly attributed and mitigated in code.** The evidence is the local experiment below, not the CI history. Two parts:

- In a local 2x2 run, switching from psycopg2 to psycopg 3 ([#1252](https://gitlab.com/visiban/visiban/-/issues/1252), merged 2026-10-04 at 10:47 EDT) added 11-12% to the `board_full` mean. The endpoint ran the same 17 queries and returned byte-identical JSON.
- Django ticket [#36960](https://code.djangoproject.com/ticket/36960) is the mechanism for the largest identified part of that cost.

A backport mitigates the parser part. [#1807](https://gitlab.com/visiban/visiban/-/issues/1807) attributed the rest and fixed nothing further in Visiban code; one in-app option is untried ([#1813](https://gitlab.com/visiban/visiban/-/issues/1813)). See [The remaining driver step](#the-remaining-driver-step--1807).

### What the scheduled runs show

The CI history is consistent with a step after #1252 but doesn't establish one on its own. The data before Oct 5 is too noisy.

There were 25 completed scheduled `nightly-load-test` jobs between 2026-09-29 and 2026-10-20, including 3 retried jobs on Sep 29-30 that a default job listing hides. Card count was 2388 in every one. The jobs ran on:

- `gitlab-runner-nuc-2-visiban` (12),
- `Runner-03-NUC` (11),
- `gitlab-runner-dell-01-visiban` (1, Oct 8, before the `nuc` pin),
- `runner-04-NUC` (1, Oct 20).

The table uses `board_full` p50, which is less noisy than p95. It covers all 23 NUC jobs from Sep 29 to Oct 19, split at the first run that included #1252 (Oct 5). It leaves out the dell-01 job (different hardware class) and the runner-04 job (a single run, after the #1723 fixture change).

| Runner | Before (Sep 29 to Oct 4, without #1252) | After (Oct 5 to Oct 19, with #1252) |
|---|---|---|
| `gitlab-runner-nuc-2-visiban` | 6 jobs: 910-1144ms, median 980ms | 6 jobs: 1074-1200ms, median 1128ms |
| `Runner-03-NUC` | 3 jobs: 944-1231ms, median 1180ms | 8 jobs: 1050-1326ms, median 1154ms |

Per job, before Oct 5 (job id, p50):

- `gitlab-runner-nuc-2-visiban`: 16796278537 1143.7ms (Sep 29, retried, where the lighter endpoints were slow), 16796708105 959.1ms (Sep 29), 16825562214 1124.0ms (Sep 30, retried), 16854145294 995.5ms, 16885874829 910.5ms, 16918108892 965.1ms (Oct 1-4).
- `Runner-03-NUC`: 16796417688 1230.8ms (Sep 29, retried), 16826298383 1179.5ms (Sep 30), 16909453148 943.6ms (Oct 3).

Four of the 9 NUC jobs before Oct 5 fall inside the "after" range, all of them on Sep 29-30. The other 5 (one on Sep 29 and the 4 from Oct 1-4) were 910-996ms.

- On `gitlab-runner-nuc-2-visiban` the medians moved from 980ms to 1128ms (+15%).
- On `Runner-03-NUC` they didn't move: 1180ms before, 1154ms after.
- A reader who sets Sep 29-30 aside sees a clean step, and one who keeps it doesn't. That is why the verdict rests on the local measurement.

Between the last job without #1252 (Oct 4, `7dee839ca`) and the first job with it (Oct 5, `724fbdd4b`), the job used the same `python:3.12-slim` image and the same job definition, and neither the load-test script nor `seed_demo_data` changed. Two direct dependency bumps in `backend/requirements.lock` account for every lock change between them:

- `psycopg2-binary` 2.9.11 became `psycopg` 3.3.6 plus `psycopg-binary` 3.3.6 (#1252).
- `mcp` 1.30.0 became 2.3.0 (#1253). Its transitive set changed with it:
  - `httpx` and `httpcore` were replaced by `httpx2` and `httpcore2`, and `httpx2-jsfetch` was added.
  - `mcp-types`, `opentelemetry-api` and `truststore` were added.
  - `httpx-sse`, `pydantic-settings` and `python-dotenv` were dropped.

The MCP SDK and its dependencies aren't on the request path (`MCP_SERVER_ENABLED` is off in the job, so the SDK is never imported). The `board_full` serializer change in the same window (#1077) only adds schema `help_text`.

The 2026-10-12 failure (job 17100891040, p95 1650.7ms against the then-1430ms budget) was a tail outlier. Its p50 was 1304ms, inside the post-Oct-5 range. The next two runs, on a commit with no change to the board serializer, view or requirements, measured p95 1228ms and 1155ms.

### Root cause, measured

Django 5.2 parses every `timestamptz` value through `django.db.backends.postgresql.psycopg_any.BaseTzLoader`. That class subclasses psycopg's **pure-Python** `TimestamptzLoader`, so each datetime is parsed by a regex in Python, even with `psycopg[binary]` installed. The C loader that package ships is never used.

- This is Django ticket [#36960](https://code.djangoproject.com/ticket/36960), fixed upstream only in Django 6.1 (commit `994fa77`).
- psycopg2 parsed these values in C.
- One `board_full` response on the load-test board loads about 44,000 `timestamptz` values (cards, movements and the other prefetched rows).

    *(Measured before #1883, when every card's full movement history was loaded; `board_full` no longer loads movement rows, so the current figure is lower. The budgets were re-derived on the deeper fixture from job 18346366386, 2026-11-25; this per-response value count was not taken again.)*

The cause was measured locally on a scale-20 fixture against PostgreSQL 17, not inferred from the dates.

- **Same SQL, same payload.** Under both drivers the endpoint runs 17 queries and returns byte-identical JSON. A query-count guard can't see this regression.
- **The driver accounts for the step.** A 2x2 run crossed pre-drift code (`7dee839ca`) and current code with each driver: 4 interleaved rounds of 40 requests each, `DEBUG=True` as in CI.
    - Changing the driver added about 11-12% to the mean on either code base: 622ms to 696ms on the old code, 630ms to 700ms on the current code.
    - Changing the code under psycopg2 added about 1% (622ms to 630ms).
    - p95 rose more than the mean (about 667ms to 839ms on the old code), which matches the ~25% p95 rise CI saw.
- **The Python timestamptz parser is the largest single identified part.** A profile of 5 requests showed about 44,000 calls per request to `psycopg/types/datetime.py` `_load_iso`.
    - In a micro-benchmark that loads 14,014 `timestamptz` values from the fixture, the per-value cost was about 1.5µs under psycopg 3 and 0.47µs under psycopg2. At 44,000 values that comes to about 45ms per request, out of a 74ms mean step on the old code.
    - #1800 didn't attribute the rest of the driver difference. [#1807](https://gitlab.com/visiban/visiban/-/issues/1807) did. See [The remaining driver step](#the-remaining-driver-step--1807).

### The mitigation

`backend/visiban/db_psycopg.py` backports Django 6.1's change onto 5.2's `BaseTzLoader`. It wraps the loader psycopg registers by default (the C one with `psycopg[binary]`) and then re-applies the connection timezone exactly as Django did before.

`boards.apps.BoardsConfig.ready()` applies it. Results are byte-identical to psycopg2's for the whole `board_full` response. With the backport in place:

- In the micro-benchmark, per-value loading drops from about 1.5µs to about 0.69µs (psycopg2: 0.47µs). At 44,000 values per response that saves about 36ms per request. The remaining 0.22µs per value is the Python wrapper and `.replace(tzinfo=...)`, which upstream Django 6.1 keeps too.
- End to end, a 3-arm run on current code (psycopg2, psycopg 3, psycopg 3 with the backport) was too noisy to resolve the effect well.
    - It used 6 interleaved rounds of 30 requests each, `DEBUG=True`, on a development machine.
    - The median of the per-round means was 649ms, 722ms and 701ms. The median per-round saving from the backport was 35ms, against a median driver step of 98ms.
    - Several individual rounds had the opposite sign, so read this only as agreeing with the micro-benchmark.
- `boards/tests/test_db_psycopg.py` pins the backport:
  - Values, tzinfo and errors must match Django's original `load`, captured from the unpatched class, for three session TimeZones and three Django timezones. The inputs include the overflow fallback, `infinity`, `-infinity` and BC values.
  - A real query on PostgreSQL must never call the Python ISO parser. That check fails without the backport.
  - The backport turns itself off on a Django that already has the upstream fix, and on a `BaseTzLoader` whose source no longer matches the reviewed fingerprint (logged as a warning).
- **Delete the module once the `Django` pin reaches 6.1.**

The backport removes roughly a third to a half of the driver step, not all of it. The remainder is attributed in [the next section](#the-remaining-driver-step--1807). Expect `board_full` to settle above its level without psycopg 3, not back at it.

The committed budget (1695ms) was derived from a run before this fix.

- [#1808](https://gitlab.com/visiban/visiban/-/issues/1808) re-derived it from a NUC run that includes the fix (job 17348200339): measured p95 was 1227.5ms and the budget was then 1720ms, higher than before, so the backport doesn't show as a lowering on that single sample.
- The 2026-11-19 re-derivation (job 18170442650) measured 824.5ms and set it to 1155ms.

Never hand-edit it.

### The remaining driver step — #1807

**Verdict: the remaining step comes from psycopg 3, from Django's timestamptz loader and from the garbage collector's response to psycopg 3. Nothing further was fixed in Visiban code. One in-app option is untried and tracked in [#1813](https://gitlab.com/visiban/visiban/-/issues/1813).**

With the backport in place, psycopg 3 still made the local `board_full` mean about 45ms slower (7%): the median of the four per-round differences against psycopg2. The medians of the per-round means in the table at the end of this section give a larger 52ms (668ms against 720ms), because a median of differences isn't the difference of two medians. Every step and part here is a paired per-round median; every absolute time is a median of per-round means.

With the collector on, which is how CI runs, the 45ms splits by phase of the request:

| Part | Effect on the step | Where it comes from |
|---|---|---|
| Garbage-collector pauses | +40ms | The collector's response to psycopg 3's allocations, inferred to come mostly from the binding below |
| Django's per-value timestamptz wrapper (fetch phase) | +26ms | Django: 6.1 keeps the same wrapper |
| Client-side binding of the six prefetch `IN` lists (execute phase) | +5ms | psycopg 3 |
| Row loading in C, which is faster than psycopg2's (fetch phase, without the wrapper) | -22ms | psycopg 3 |
| Everything else in the request | -4ms | Not attributed further |

The parts add up to 45ms. Each one is the median of its own per-round differences, so in general they add up only to within a millisecond or two.

With the collector off, the step was +26ms. The same split gives +27ms for the wrapper, +10ms for the binding, -15ms for row loading and +4ms for everything else.

**Watch out:** Don't combine the collector-off view with the one above. Turning the collector off isn't the same as removing its pauses: no reference cycle is freed, so the heap grows from request to request and the other phases change too.

That is why the binding costs 10ms there and 5ms with the collector on, and why the step with the collector off (+26ms) plus the pauses (+40ms) is more than the step with it on (+45ms). The off view only helps isolate CPU costs.

- **Garbage-collector pauses (+40ms).** `gc.callbacks` measured 204ms of collector pauses per request under psycopg 3 and 161ms under psycopg2. Most of that's in the three full collections each request runs under both drivers: 179ms against 137ms.
  - The C-loader arm below had the same pauses as the shipped arm, 1ms apart, so the wrapper isn't the cause.
  - Python starts a collection after a set number of container allocations. psycopg 3 adds about 29,000 per request: 418 young-generation collections against 377, at the default threshold of 700. More allocations likely move the full collections to later points, when more of the board is in memory.
  - That the extra allocations come from the placeholder parsing below is **inferred**, not isolated: the parsing creates objects per placeholder, both psycopg 3 arms show the same 418 collections, and the import footprint is ruled out below. But no arm removes the parsing on its own.
  - The collector is 161ms of psycopg2's 668ms mean. A step made of collector timing varies more between runs and runners than plain CPU time does.
- **The timestamptz wrapper (+26ms).** The backport delegates to psycopg's C loader and then calls `.replace(tzinfo=self.timezone)` on each value, exactly as Django 6.1 does. That is a Python call per value, about 43,800 per response.
    - A counterfactual arm registered psycopg's C loader directly, with no Python wrapper. Its fetch phase was 26ms shorter than the shipped arm's (24.3ms against 50.7ms), and its whole request was 23ms shorter (per round +24, +27, +22, +14).
    - In the request, the wrapper costs about 0.6µs per value, more than the 0.22µs the #1800 micro-benchmark measured in isolation.
- **Client-side binding (+5ms).** `prefetch_related` renders as `WHERE card_id IN (%s, %s, ...)`, with one placeholder per card. Six of the request's queries carry 2,388 or 2,389 placeholders each, 14,329 in total.
  - Django's psycopg 3 backend binds parameters client-side (`ClientCursor`).
  - psycopg 3 splits the query text on its placeholders in Python (`psycopg/_queries.py`, `_split_query`). That creates a regex match, a tuple and a `QueryPart` for every placeholder.
  - psycopg caches the split only for queries of at most 4,096 bytes and 50 parameters (`MAX_CACHED_STATEMENT_LENGTH`, `MAX_CACHED_STATEMENT_PARAMS`), so these six are split again on every request. psycopg2 did this in C.
  - Composing one of them took about 2.5ms under psycopg 3 and 1.1ms under psycopg2, about 8ms over the six.
- **Row loading (-22ms).** Without the wrapper, psycopg 3's fetch phase was 22ms shorter than psycopg2's (24.3ms against 45.6ms). psycopg 3's C row loading is faster, and it absorbs most of the wrapper's cost.

Ruled out, each by measurement or by reading the path:

- **psycopg 3's import footprint.** psycopg 3 adds about 8,100 GC-tracked objects at startup, so it looked like a cause of the slower collections. A psycopg2 arm with psycopg 3 imported, but not used, measured the same as plain psycopg2: 8ms faster with the collector on and 3ms faster with it off, both within noise.
- **Network and server time.** Replaying the request's `SELECT`s with their SQL already composed took 103.7ms under psycopg2 and 101.7ms under psycopg 3.
- **Other Python-side loaders.** Every other column type in the response (varchar, text, bool, int2, int4, int8, uuid, date, jsonb) loads through psycopg's C loaders. Django registers psycopg's `TextLoader` for jsonb, inet and cidr, and psycopg substitutes its C version for it.
- **Row factory.** Django uses psycopg 3's default tuple rows, built in C. They are faster than psycopg2's (above).
- **Server-side cursors.** Not used on this path. Django opens a named cursor only for chunked `.iterator()` reads, and `board_full` makes none.
- **Server-side binding.** Django's `OPTIONS["server_side_binding"]` wouldn't help. psycopg's server-side `PostgresQuery` splits the query with the same `_split_query`, behind the same 4,096-byte and 50-parameter cache limits as the client-side `PostgresClientQuery` (`psycopg/_queries.py`, the two `convert` methods).
- **Pipeline mode.** Django doesn't use it. Each prefetch query also needs the ids returned by the query before it, so the round trips couldn't be pipelined anyway.
- **The previous response staying in memory.** Each request's first full collection frees about 207,000 objects from the previous `board_full` response.
  - The `@extend_schema` decorator on the `full` action passes its schema class through the view's init kwargs, and DRF's schema descriptor then stores each new view instance on that class. So the last view, its response and the serialized board stay referenced until the next request to the same action.
  - Removing that reference didn't change latency: the objects are reference cycles that only the collector frees in either case.
  - It's the same under both drivers and isn't part of this step.
  - **Superseded (#3007):** the retention cost every *later* request, not this one: each full collection on any endpoint walked the retained response. The holder was the `@extend_schema` schema class, not an instance, and it is fixed; see [the December 2026 `card_search` tail](nightly-load-test-card-search-history.md#the-december-2026-card_search-tail--3007).

Why the parts aren't fixed here:

- **The wrapper.** Registering psycopg's C loader directly returns the same values when the session TimeZone is UTC, which Django sets.
    - It doesn't return the same values for the overflow fallback values that `boards/tests/test_db_psycopg.py` pins: Django relabels a fixed-offset fallback value with its own timezone, and the C loader keeps the offset.
    - Django's `create_cursor` also reads `.timezone` from the registered loader class, which the C class doesn't have, so this would need a second patch to Django.
    - Django 6.1 keeps the wrapper, so the change would depart from upstream instead of backporting it.
- **The binding.** Raising psycopg's cache limits would keep a parsed copy of each large query in memory for each distinct board size. Those would be long-lived objects for the collector to walk, so the change would add to its work instead of removing it. The real fix is to not send thousands of placeholders.
  - Inside Django, that would mean one array parameter with `= ANY(%s)`, a change to how Django builds `prefetch_related` lookups.
  - Visiban could also do it without a Django change: `board_full` loads a single board, so it could fetch each child relation filtered by the board and attach the rows to the cards itself. That would remove the `IN` lists under psycopg2 too.
  - It's untried. The experiment is tracked in [#1813](https://gitlab.com/visiban/visiban/-/issues/1813).
- **The collector.** Tuning it is a process-wide change to every endpoint, not a driver change.
    - As a data point, calling `gc.freeze()` after startup made each arm faster than the same arm with default settings in the same round: by about 53ms under psycopg2 (668ms to 616ms in the table) and about 77ms under psycopg 3 (720ms to 646ms).
    - It shrank the psycopg 3 step from about 45ms to about 24ms (30ms from the table's medians).
    - This is recorded as an observation only. No work on collector tuning is planned.
    - **Superseded (#3007):** the `gc.freeze()` decision is tracked in [#3008](https://gitlab.com/visiban/visiban/-/issues/3008).
    - **Superseded (#3008):** `gc.freeze()` after startup now ships, on by default; see [the December 2026 `card_search` tail after the fix](nightly-load-test-card-search-history.md#the-december-2026-card_search-tail-after-the-fix--3008).

How it was measured, so it can be repeated:

- **Setup.** A throwaway `postgres:17-alpine` container (PostgreSQL 17.11). The fixture was seeded with `manage.py seed_demo_data --force --scale 20 --with-notifications` (2,395 cards). The run used Python 3.12.6, Django 5.2.17, psycopg 3.3.6 with `psycopg-binary`, and psycopg2-binary 2.9.11, on a development machine.
  - The measurement predates [#1810](https://gitlab.com/visiban/visiban/-/issues/1810), which adds 199 small boards to the nightly fixture and makes the cards table about 67% larger.
  - To repeat it on the current nightly fixture, seed with `manage.py seed_demo_data --force --scale 20 --extra-boards 199 --with-notifications --aged-generations 4 --linked-boards`. The extra boards belong to `demo3`, and the aged and linked boards to `loadtest_analytics`; all are separate from the `board_full` board, but this measurement wasn't repeated on that fixture.
- **Requests.** Each request ran in-process through Django's test `Client`, with `demo2`'s PAT from `manage.py provision_fuzz_token` and `DEBUG=True` as in CI. That is 19 queries per request: the 17 the endpoint runs, plus the two token queries.
- **Arms.** Each arm ran in a fresh process.
    - The psycopg2 arm sets `sys.modules["psycopg"] = None` before Django loads, so `psycopg_any` falls back to psycopg2.
    - The C-loader arm replaces `psycopg_any.register_tzloader` to register psycopg's default timestamptz loader for UTC, and skips the `.timezone` check in `create_cursor`. It's a timing counterfactual, not a candidate fix. Its responses were byte-identical to the other arms' on this fixture.
- **Phases.** Phase times come from wrapping `django.db.backends.utils.CursorWrapper._execute` and its `fetchone`, `fetchmany` and `fetchall`.
    - Collector time comes from `gc.callbacks`.
    - "Collector off" means `gc.disable()` in that process. "`gc.freeze()`" means `gc.collect()` then `gc.freeze()` after Django loads, before the warm-up requests.
- **Rounds.** Four interleaved rounds. Each round ran every arm under each collector setting once, with 3 warm-up requests and 15 timed requests.
    - The table gives the median of the four per-round means.
    - The step column gives the median of the four differences against psycopg2 under the same collector setting in the same round. Phase times in the text are medians of per-round means too.

| Arm | Collector on: mean | Collector on: step | Collector off: mean | Collector off: step | `gc.freeze()`: mean | `gc.freeze()`: step |
|---|---|---|---|---|---|---|
| psycopg2 | 668ms | — | 491ms | — | 616ms | — |
| psycopg2, with psycopg 3 imported but not used | 659ms | -8ms | 489ms | -3ms | 618ms | -3ms |
| psycopg 3 with the backport | 720ms | +45ms | 517ms | +26ms | 646ms | +24ms |
| psycopg 3, C timestamptz loader with no wrapper (counterfactual) | 700ms | +22ms | 483ms | -7ms | 614ms | -5ms |

Per round, the psycopg 3 step was +45, +78, +44 and +36ms with the collector on, and +25, +27, +25 and +28ms with it off. This was measured on a development machine, not a NUC runner. The `board_full` budget was re-derived from a NUC run that includes #1800 in [#1808](https://gitlab.com/visiban/visiban/-/issues/1808); see the note under "Re-deriving the baseline".

### What #1800 did not explain

- **`card_search` and `notifications_unread`** show no driver effect locally: psycopg2, psycopg 3 and psycopg 3 with the backport measured within noise of each other. Their smaller rise (`card_search` p50 about 80ms to 84-90ms over the same period, and 100.7ms on `runner-04-NUC`) isn't the timestamptz loader.
  - Locally, `card_search` was about 14% slower on current code than on `7dee839ca`, with the same queries on both.

    (Measured with token auth, as in the load test, that's 10 queries. The token lookup and the token `last_used_at` update account for the extra two.) (Since #1964 the token `last_used_at` update runs at most about once a minute per token, so steady-state token-auth requests run one query fewer than these measurements.)
  - That comparison spans two separately seeded databases and wasn't taken further here.
  - #1805 explains these two, and also the `card_timeline` and `notifications_list` rises that the #1767 re-derivation absorbed. See [the #1805 section](#the-october-2026-card_search-and-notifications_unread-drift--1805) below.
- **Unpinned inputs.** The job installs `backend/requirements.txt`, not the hash-pinned `requirements.lock`, and its `python:3.12-slim` and `postgres:17-alpine` images are floating tags.
    - Transitive dependency and base-image versions can therefore change between two runs on the same commit.
    - Those unpinned versions aren't visible in the lock diff above, and this investigation didn't rule them out from the CI data. The local measurement reproduces a step of the observed size from the driver alone. When attributing a future drift, check them.

## The October 2026 `card_search` and `notifications_unread` drift — #1805

**Verdict: three separate effects. One was a code regression, now fixed. One was a runner change. The third is unattributed, sits inside the budget headroom, and wasn't pursued.**

1. **`card_search` on Oct 20 was a regression in the code.** [#1723](https://gitlab.com/visiban/visiban/-/issues/1723) rewrote the board access filter (merged Oct 19) and made the cross-board card query slower to *plan*. The query count and the payload stayed the same. #1805 fixes it in `CardQueryViewSet.get_queryset()`.
2. **All four light endpoints on Oct 20 ran on a different runner.** That run was the first scheduled run on `runner-04-NUC`. On endpoints whose code didn't change, it measured 6-10% slower than the other two NUC runners. This is one sample.
3. **All four light endpoints stepped up 2-6% at p50 at the Oct 4/5 boundary**, on both NUC runners.
    - That is 0.8-2.1ms on the three lightest and 3.2-4.4ms on `card_search`. It's the same boundary as the `board_full` step above.
    - A local driver A/B didn't reproduce it, so it's **unattributed**. It sits inside the 1.4x budget headroom and wasn't pursued.

`card_timeline` and `notifications_list`, which the #1767 re-derivation also moved up, rose only through effects 2 and 3. The budgets were **not** re-derived here, because no NUC run had measured the fix yet. [#1808](https://gitlab.com/visiban/visiban/-/issues/1808) then re-derived them from job 17348200339: the `card_search` budget fell from 155 to 105ms against a NUC p95 of 73.1ms (about 57ms locally).

### What the scheduled runs show

This uses the same 25 scheduled jobs and the same per-runner p50 method as #1800 above. The dell-01 job is excluded, and so is job 16796278537 (Sep 29, retried), where `notifications_unread`, `notifications_list` and `card_timeline` were 50-60% slower than in every other job. Each cell gives the median p50 across that runner's jobs:

| Endpoint | `gitlab-runner-nuc-2-visiban` before / after Oct 5 (5 / 6 jobs) | `Runner-03-NUC` before / after Oct 5 (3 / 8 jobs) | `runner-04-NUC` Oct 20 (1 job) |
|---|---|---|---|
| `card_search` | 81.0 / 84.2ms (+4%) | 80.3 / 84.7ms (+5%) | 100.7ms |
| `notifications_unread` | 23.8 / 24.9ms (+4%) | 24.5 / 25.8ms (+5%) | 28.1ms |
| `notifications_list` | 32.3 / 33.5ms (+4%) | 32.9 / 35.0ms (+6%) | 36.3ms |
| `card_timeline` | 32.3 / 33.1ms (+2%) | 32.5 / 34.4ms (+6%) | 36.7ms |

On the Oct 20 run, the light endpoints were above both other runners' post-Oct-5 medians (84.2, 25.5, 34.3 and 33.5ms): `card_search` by 20%, `notifications_unread` by 10%, `card_timeline` by 9% and `notifications_list` by 6%. `board_full` wasn't: 1136ms against a 1151ms median.

That run is the first after #1723 and #1721 merged (`37ad2d8e0` to `b1f1cf76b`), so the CI data alone can't separate the runner from the code. The local A/B below does.

### `card_search`: the access-filter rewrite (#1723)

Measured locally on one scale-20 database (PostgreSQL 17, `DEBUG=True` and no `CONN_MAX_AGE`, as in CI). The method was 6 interleaved rounds of 40 timed requests per endpoint, with the servers for both commits running against that same database. This answers #1800's open question: its 14% difference spanned two separately seeded databases.

- **Only `card_search` moved.** From `37ad2d8e0` (Oct 19 run) to `b1f1cf76b` (Oct 20 run), the median per-round p50 went from 69.1ms to 77.6ms, slower in every round, and p95 went from 72.9ms to 106.7ms. `notifications_unread`, `notifications_list` and `card_timeline` were unchanged within 1ms. All four returned byte-identical JSON on both commits.
- **Same queries, slower planning.** Both commits ran 10 queries with token auth (8 without the token lookup and its `last_used_at` update). Only the main card SELECT got slower, 25ms to 33ms. `EXPLAIN ANALYZE` on that statement:
  - Execution: unchanged (15.2ms and 15.1ms).
  - Planning: 11-15ms before, 19-23ms after, in fresh and warm sessions alike.
- **Mechanism.** The view filters cards with `board_id__in=get_accessible_boards_queryset(user)`. Before #1723 that subquery was `SELECT DISTINCT ... LEFT JOIN board_memberships`. #1723 replaced it with `owner = ... OR EXISTS(...)`.
  - PostgreSQL pulls the subquery up into the card SELECT's 7-table join (cards, board, column, swimlane, two users, external ref). With the `OR EXISTS` form, the planner spends longer on that join than the executor spends running it.
  - #1723's `Exists()` alone accounts for the rise (planning 19-20ms). [#1721](https://gitlab.com/visiban/visiban/-/issues/1721)'s role filter added nothing measurable.

**The fix.** `get_queryset()` now evaluates the accessible board ids as a list (one small extra query) and passes the literal list to `board_id__in`. The access rule itself is untouched: the same `get_accessible_boards_queryset()` decides which ids are in the list. On the same statement:

| Access filter in the card SELECT | Planning | Execution |
|---|---|---|
| Subquery, before #1723 | 11-15ms | 15ms |
| Subquery, after #1723 | 19-23ms | 15ms |
| Literal list, 1 board (this fixture) | 4.5ms | 0.65ms |
| Literal list, 200 ids | 5ms | 13.5ms |
| Literal list, 20,000 ids | 15-17ms | 14-15ms |

With this fixture's single board, the planner can walk `card_board_updated_idx` in cursor order and stop at the 51st row instead of sorting every match. With 200 ids it went back to the old scan-and-sort, at the old execution time. Even 20,000 ids plan faster than the subquery did after #1723.

End to end, with all three servers on one database (6 interleaved rounds, median per-round p50 / p95):

| Code | `card_search` p50 | `card_search` p95 |
|---|---|---|
| `37ad2d8e0` (before #1723) | 67.9ms | 85.8ms |
| `b1f1cf76b` (Oct 20 run) | 74.3ms | 106.8ms |
| `b1f1cf76b` with the #1805 fix | 48.0ms | 57.2ms |

The other three endpoints were unchanged within noise in all three arms. The response was byte-identical, and the request now runs 11 queries instead of 10.

- `CardQueryCountTests.test_access_filter_is_a_literal_id_list` in `boards/tests/test_card_query.py` pins the shape. It fails if the card SELECT's `WHERE` contains a `boards` or `board_memberships` subquery, or if the inlined ids aren't exactly the caller's accessible boards.
- `test_access_filter_is_a_literal_id_list_for_site_admin` pins the same shape for a `can_access_all_content` user, whose list holds every board.
- Like the #1800 regression, this one left the query count unchanged, so a query-count guard wouldn't have caught it.

**What the `card_search` scenario now measures, and what it doesn't.**

- **It measures only the single-board plan.** The scenario runs as `demo2`, who can access one board, so after the #1808 fix it timed the single-board index walk on `card_board_updated_idx`.
    - Since [#3076](https://gitlab.com/visiban/visiban/-/issues/3076) the page is picked by a lean id read, which took the sort plan in 12 of 12 measured rounds on this fixture, so the scenario no longer times that index walk (see [the `card_search` plan flip](nightly-load-test-card-search-history.md#the-card_search-plan-flip--3076)).
    - The plan most multi-board users get (scan and sort, 13.5ms execution at 200 ids in the table above) isn't measured by this scenario. A budget derived from it can't see a regression on that path.
- **`card_search_multi_board` measures the many-board plan.** [#1810](https://gitlab.com/visiban/visiban/-/issues/1810) added it: the same request as `card_search`, run as `demo3`, who owns 199 small extra boards (`--extra-boards 199`) and is a member of the load-test board, so the card SELECT filters on a 200-id literal list. Its budget is 130ms in the baseline (125ms when re-derived 2026-11-19 from NUC job 18170442650, measured p95 89.1ms; first set to 120ms in [#1808](https://gitlab.com/visiban/visiban/-/issues/1808)). Don't hand-edit it.
- **It never exercised the trigram indexes.** Django's `icontains` renders as `UPPER(col) LIKE UPPER('%term%')`. The `card_title_trgm_idx` and `card_desc_trgm_idx` indexes from migration 0030 are on the bare columns, so PostgreSQL can't use them for that expression:
  - Before the fix the plan is a sequential scan on `cards`.
  - After the fix it's the index walk above.
  - With a selective term and `enable_seqscan=off`, the planner picks `cards_board_id_*` and filters, still without the trigram indexes. They are used only by `ILIKE`, which no card query issued at the time.

  Neither search site (`boards/views/cards.py` or `boards/views/card_query.py`) could use the indexes, yet they still cost a GIN update on every card write. Fixed in [#1809](https://gitlab.com/visiban/visiban/-/issues/1809): both sites now use the `ci_contains` lookup, which renders `ILIKE`.

  So the scenario measures the access filter, the per-card serialization of one 51-row page, and the substring filter applied row by row.

### `runner-04-NUC`: one slower run

Locally, the `37ad2d8e0` to `b1f1cf76b` change didn't move `notifications_unread`, `notifications_list` or `card_timeline`. So their Oct 20 rise (6-10% over the other NUC runners' medians, above) isn't the code.

`runner-04-NUC` is `nuc`-tagged and was correctly eligible, but this was its first scheduled `nightly-load-test` run, and there's no second sample yet. `card_search`'s 20% on that run fits both causes together: about 10% from #1723 and about 10% from the runner.

**Watch out:** Don't treat `runner-04-NUC` as interchangeable with the other two NUC runners until more runs land on it. When a budget fails on that runner, first compare its p50 with the other runners' recent runs, as above. The 2026-10-20 budgets (#1767) were derived from this run, so their light endpoint budgets carried the runner's extra 6-10%; later re-derivations replaced them.

### The Oct 4/5 step on the light endpoints

All four light endpoints rose 2-6% (0.8-2.1ms at p50, 3.2-4.4ms on `card_search`) between the Oct 4 run on `7dee839ca` and the runs from Oct 5 on, on both NUC runners. That is the boundary where #1800 found the `board_full` step.

Per #1800, the only lock changes in that window are psycopg 3 (#1252) and the MCP SDK, and the MCP SDK isn't imported in the job. The settings changes in the window add no per-request work.

The driver doesn't reproduce it locally. On `b1f1cf76b`, with one database and 8 interleaved rounds, psycopg 3 wasn't slower than psycopg2 on any of these endpoints. On the three lightest it was 1.4-2.2ms faster at p50, and `card_search` measured 77.5ms against 77.9ms.

- That commit predates #1800's backport, so psycopg 3 was still parsing `timestamptz` in Python and was still not slower.
- psycopg2 was forced by shadowing the `psycopg` import, so Django fell back to psycopg2 2.9.11.
- A new connection per request (`CONN_MAX_AGE` unset, `DATABASE_POOL` off) is part of both arms.
- The development machine is macOS on arm64, while CI is `python:3.12-slim` on x86_64. This test doesn't cover a platform-specific driver cost, nor the unpinned transitive dependencies and floating images #1800 lists.

This step is therefore **unattributed**. It's 0.8-2.1ms per request on the three lightest endpoints and 3.2-4.4ms on `card_search`, which is 2-6% and well inside the 1.4x budget factor, so it wasn't pursued. If it grows, run the same driver A/B on a NUC runner rather than on a development machine.

## The November 2026 flow-metric regression — #2502

The 2026-11-21 scheduled run failed on `flow_wip_age` (p95 577.4 ms against a 510 ms budget). Every range metric moved with it: from 2026-11-16 to 11-20 `flow_wip_age` sat at 360-375 ms, then the first run at `cafd0ad9e` measured 530.7 ms.

The non-flow endpoints stayed within the run-to-run noise. `flow_blocked` did not:

| Scenario (p95) | Before | After | Rise |
|---|---|---|---|
| `flow_blocked` | 282.2 ms (11-20) | 316.8 ms (11-21), 361.6 ms (the retry) | +12% and +28% |
| `throughput` | 302.0 ms | 372.9 ms | about the same size |
| `cycle_time` | 306.8 ms | 377.0 ms | about the same size |

The range-loader predicate change below can't explain that rise on `flow_blocked`, because it reads through `load_live_wip` and never touches the range loader. This section has no local measurement of `flow_blocked`, so the cause of its nightly rise is not attributed. It is the same unattributed residual described at the end of this section.

### Root cause, measured

Commit `c49825214` (#2425) narrowed every range metric to the cards `flow_metrics.can_affect_range` keeps. Its movement term was a correlated `EXISTS (SELECT … FROM card_movements WHERE card_id = cards.id AND moved_at >= boundary)` inside an `OR`.

PostgreSQL can't turn a correlated `EXISTS` under an `OR` into a semi-join, so it stays a per-row filter on `cards`. With that filter in place, the planner stopped driving the history read from the board's cards. It walked the whole `card_movements_card_id` index instead, every board's movements, and probed `cards` once per row.

`EXPLAIN (ANALYZE, BUFFERS)` on the history statement, local PostgreSQL, the current nightly fixture (151,674 movements in the database, 24,919 on the load-test board):

| | Driven from | Rows read | Buffers | Time |
|---|---|---|---|---|
| Correlated `EXISTS` (`c49825214`) | `card_movements_card_id`, all boards | 151,674 | 51,811 | 56.6 ms |
| Uncorrelated `IN` (#2502) | the board's 2,395 cards | 24,919 | 10,085 | 20.1 ms |

On the load-test board the narrowing can't prune anything, because every card is live. So that board paid the instance-wide read and got nothing back for it. Migration 0117 (#2408, dropping `movement_board_moved_idx`) is ruled out: neither plan uses a `board_id` movement index.

### The fix

The movement term is now `pk IN (SELECT card_id FROM card_movements JOIN cards … WHERE cards.board_id = <board> AND cards.archived_at < boundary AND cards.created_at < boundary AND moved_at >= boundary)`.

It's uncorrelated, so it runs as a hashed SubPlan, at most once per statement and only when a row reaches it (a live card never does). It names the same cards: the term only matters for a card that's archived and was created before the boundary. `RangeNarrowingEquivalenceTests` still holds, and `test_flow_range_plan_2502.py` fails on any range-load statement that correlates `card_movements` to the card, or on a movement subquery without the board bound.

DRF client, local, warm, 20 requests per arm, p50 / p95 in ms:

| Endpoint (load-test board) | `2655a9f81` | `c49825214` predicate | #2502 |
|---|---|---|---|
| `wip-age` | 148.1 / 168.2 | 185.9 / 198.1 | 159.7 / 178.9 |
| `attention` | 137.0 / 160.0 | 162.8 / 185.7 | 140.5 / 161.0 |
| `cycle-time` | 129.5 / 137.2 | 154.3 / 173.4 | 129.6 / 148.9 |
| `cumulative-flow` | 135.5 / 150.9 | 161.2 / 182.1 | 138.1 / 161.8 |

The aged board keeps the #2425 win. Its `wip-age` was 324 ms p50 with either predicate, against 756 ms for the whole-history load. No budget changed.

The residual of about 5-8% over `2655a9f81` on the load-test board wasn't attributed. It's inside the 1.4x budget factor.

The closing check is the manual `nightly-load-test` job on the NUC: its p95 for all eight flow scenarios (`cycle-time`, `throughput`, `cumulative-flow`, `wip-age`, `dwell`, `blocked`, `attention`, `swimlanes`) must come back under their budgets. The local DRF-client table above covers only four of the eight (`wip-age`, `attention`, `cycle-time`, `cumulative-flow`); `throughput`, `dwell`, `blocked` and `swimlanes` were not measured locally.

### The dwell loader's movement term — #2506, #2567

`flow_metrics.load_recent_dwell` (the analytics heatmap and the MCP aging tool, not `summary`) had the same correlated `EXISTS` inside an `OR`. #2506 made it an uncorrelated `IN`, but bounded only by `card__board`, so its subquery still read every board's movements in the range from `card_movements_moved_at`.

#2567 narrows it to the cards the other two terms skip: this board's cards archived before the range, or live in a done column (named by id from the `columns` argument). That is the exact complement of the other terms, so the kept set is unchanged; `RecentDwellNarrowedMovementTests` in `test_flow_range_plan_2502.py` pins it against the old correlated rule with another board's cards moving inside the range.

`EXPLAIN (ANALYZE, BUFFERS)`, local PostgreSQL 17.11, the nightly fixture (`seed_demo_data --force --scale 20 --extra-boards 199 --with-notifications --aged-generations 4`, then `VACUUM ANALYZE`; 151,674 movements in the database). Buffers summed over every statement the loader issues that reads `card_movements` (the cards load, the history read, and on the load-test board the gate history read), with the heatmap's `also_matching` term, as `analytics/` sends it:

| Board, range | Kept cards | Before (#2506) | After (#2567) |
|---|---|---|---|
| Load-test (2,395 cards), 30 days | 2,395 / 2,395 | 90,043 | 13,726 |
| Load-test, 90 days | 2,395 / 2,395 | 26,011 | 8,740 |
| Aged (12,050 cards), 30 days | 2,410 / 2,410 | 64,752 | 64,752 |
| Aged, 90 days | 2,410 / 2,410 | 17,542 | 17,546 |

On the load-test board the subquery now drives from the board's 479 narrowed cards with index-only probes of `movement_card_moved_idx` (2,883 buffers) instead of reading 29,428 rows over 2 loops from `card_movements_moved_at` (28,534 buffers); the cards load goes 28,984 -> 3,545 buffers.

On the aged board the plans do not change (the 4-buffer difference at 90 days is the narrowed predicate's extra filter on the same plan): 10,150 of its cards are narrowed-in (9,640 archived, 510 live done), and at 30 days the planner still prefers the instance-wide `moved_at` range scan to that many probes. That residual is the planner's choice of driver, not a wider bound.

One variant was measured and rejected: reading `is_done` through a join to `columns` inside the subquery flipped the aged board's 90-day plan to one probe per narrowed card, 17,542 -> 131,712 buffers. Execution times were too noisy at this size (median of 3, 2-40 ms per statement) to quote as a gain.

### The board-scoped movement read — #2579

The aged board's residual was not the predicate but the driver. Bounded only by `card__board`, the subquery's one board-scoped path was a probe of `movement_card_moved_idx` per candidate card (about 10,150 on the aged board), so the planner read every board's movements in the range from `card_movements_moved_at`, a heap fetch per row.

#2579 adds `movement_board_moved_card_idx` on `(board, moved_at, card)` (migration 145, built concurrently; `card` is a key column rather than `INCLUDE` so the index is covering on SQLite too) and has the subquery name the movement's own `board` column too (`flow_metrics.movements_on_board`), so the read is an index-only range scan of this board's rows.

The term is redundant with `card__board`, so the kept set is unchanged: every writer fills `board` from the card and the admin's card move rewrites it, and the rows a pre-0080 release wrote during a rolling upgrade (board NULL) are kept by a second `UNION` arm. An `OR board IS NULL` form was measured and rejected: it can only be served by a bitmap heap scan, kept the `moved_at` scan on the aged board, and made the load-test board's 30-day read 3,545 -> 28,954 buffers.

The heatmap's `also_matching` term reads movements the same way and is narrowed to live cards in a done column, the only ones the dwell load's first term does not already keep (#2579 comment); with no done column it compiles away.

`EXPLAIN (ANALYZE, BUFFERS)`, local PostgreSQL 17.11, the same fixture (151,674 movements, `VACUUM ANALYZE`), the cards-load statement with the heatmap's `also_matching` term, as `analytics/` sends it. These are that one statement's buffers, so they are lower than the table above, which summed every statement that reads `card_movements`:

| Board, range | Kept cards | Before (#2567) | After (#2579) |
|---|---|---|---|
| Load-test, 30 days | 2,395 / 2,395 | 3,545 | 493 |
| Load-test, 90 days | 2,395 / 2,395 | 1,883 | 579 |
| Aged, 30 days | 2,410 / 2,410 | 30,706 | 2,246 |
| Aged, 90 days | 2,410 / 2,410 | 7,047 | 2,334 |

On the aged board at 30 days the movement read goes from 14,714 rows over 2 loops of `card_movements_moved_at` (28,504 buffers) to 7,449 rows of this board from `movement_board_moved_card_idx` (41 buffers), plus 3 buffers for the empty NULL arm. Without the heatmap term the aged 30-day figures are the same (30,706 -> 2,246): the narrowed term is never reached on this fixture.

**Yes, but:** these are best-case figures. They were taken right after `VACUUM ANALYZE`, and an index-only scan still visits the heap for rows on pages not yet marked all-visible, which recent movements are the likeliest to be. Production should see some heap fetches, at most about one per matched row, still well under the scan it replaces; the nightly p95 is the closing check.

`can_affect_range` (the range loader) was converted separately, after its own measurement (#2630, below). `RecentDwellBoardScopedMovementTests` in `test_flow_range_plan_2502.py` pins the answers on a board with archived history and a NULL-board row against the whole-board load.

### The range loader's movement term — #2630

`can_affect_range` (every range metric's card set, and the settled cards `load_cumulative_flow` excludes) kept the `card__board`-only movement term after #2579. On the aged board its subquery had no board-scoped movement index to drive from, so it read every board's movements since the boundary from `movement_board_moved_card_idx` with only `moved_at` in the index condition (it is not the leading column, so the read walks every board's slice) and hash-joined them to the board's 9,640 archived cards.

It now reads through `movements_on_board` too, the same redundant `board` term and NULL-board `UNION` arm, so the read is an index-only range scan of this board's slice. `RangeLoadBoardScopedMovementTests` in `test_flow_range_plan_2502.py` pins the kept set against the old rule, and cycle time, WIP age, throughput and cumulative flow against the whole-board load, on the #2579 fixture (archived generations and a NULL-board row).

`EXPLAIN (ANALYZE, BUFFERS)`, local PostgreSQL 17.11, the same fixture (151,674 movements, `VACUUM ANALYZE`), summed over every statement the loader issues that reads `card_movements` (for `load_cumulative_flow`, the range load plus the settled-cards read):

| Board, range, loader | Kept cards | Before | After (#2630) |
|---|---|---|---|
| Aged, 30 days, `load_range_flow` | 2,410 / 12,050 | 2,953 | 2,246 |
| Aged, 90 days, `load_range_flow` | 2,410 / 12,050 | 2,953 | 2,334 |
| Aged, 30 days, `load_cumulative_flow` | 2,410 / 12,050 | 5,893 | 4,479 |
| Aged, 90 days, `load_cumulative_flow` | 2,410 / 12,050 | 5,893 | 4,655 |
| Load-test, 30 or 90 days, either loader | 2,395 / 2,395 | 238 / 463 | 238 / 463 |

On the aged board at 30 days the movement read goes from 14,714 rows of every board (751 buffers) to 7,449 rows of this board (41 buffers) plus 3 for the empty NULL arm; at 90 days from 50,248 rows of every board to this board's slice.

The before figure does not grow with the range because the instance-wide read is the whole index either way; it would grow with the instance's history, which is the shape #2579 removed elsewhere. The load-test board does not change: every card is live, so no row reaches the hashed subquery. Best-case figures after `VACUUM ANALYZE`, for the reason given under #2579.

## Cumulative flow's whole-history read — #2444

After [#2425](https://gitlab.com/visiban/visiban/-/issues/2425), `metrics/cumulative-flow` still streamed every skipped card's whole movement history to find the band it rests in. The `?date=` drill-down still loaded the board's whole history through `load_board_flow`.

Both now go through `flow_metrics._deciding_rows`, which reads per card only the rows `_replay_placements` can depend on:

- the first row;
- the last transition;
- the last archive-type row;
- for a drill-down day only, the last archive-type row after that day. That row decides whether an admin-set `archived_at` counts.

The rows are chosen in one uncorrelated statement with two `ROW_NUMBER()` windows, and the replay is unchanged, so every response is byte-identical. `load_cumulative_day` serves the drill-down.

### Measured (local, not the NUC)

Setup:

- The numbers are in-process service calls (load plus payload, the drill-down's card directory included) on local PostgreSQL. No HTTP request was timed.
- The fixture is `seed_demo_data --force --scale 20 --aged-generations 12` followed by `VACUUM ANALYZE`. The aged board has 31,330 cards and 329,563 movements. The load-test board has 2,395 cards and 24,919 movements, and it stands in for the "80 days" row.
- The drill-down day is 540 days back.
- Each figure is the median of 7 runs, in ms.
- "py-peak" is the `tracemalloc` peak, not RSS: `/proc` is not available on macOS.

| Request | Board | main | #2444 | py-peak main → #2444 |
|---|---|---|---|---|
| `cumulative-flow` (90 days) | aged | 1,083 | 772 | 31.6 → 31.4 MiB |
| `cumulative-flow` (90 days) | load-test | 130 | 128 | 11.7 → 11.7 MiB |
| `cumulative-flow?date=` | aged | 1,488 | 653 | 150.0 → 43.3 MiB |
| `cumulative-flow?date=` | load-test | 120 | 45 | 11.7 → 3.3 MiB |
| `wip-age`, for reference | aged / load-test | — | 295 / 137 (2.15x) | — |

`EXPLAIN (ANALYZE, BUFFERS)` on the deciding-rows statement:

| | Rows read by the windows | Rows returned | Time |
|---|---|---|---|
| Range (skipped cards) | 278,861 | 46,750 | 398 ms |
| Drill-down (all cards) | 329,563 | 44,212 | 500 ms |

Both windows are fed by an incremental sort presorted on `card_id` from `card_movements_card_id`. That sort is an in-memory quicksort with a 31 kB peak per group and no spill.

An index on `(card, moved_at, id)` would not remove it, because the second window partitions on the computed `kind`. No index was added.

**The #2425 1.5x acceptance is not met, for latency or for memory.**

| Request | Latency, aged / load-test | `tracemalloc` peak, aged / load-test |
|---|---|---|
| `cumulative-flow` | 6.0x (772 / 128 ms) | 2.7x (31.4 / 11.7 MiB) |
| `cumulative-flow?date=` | 14.5x (653 / 45 ms) | 13.1x (43.3 / 3.3 MiB) |

Caveat: the load-test board has no history 540 days back, so its drill-down day is empty and the drill-down ratio (14.5x here, 11.4x for the probes) is not a like-for-like comparison. The range ratio (about 6x) is the meaningful one. The "not met" verdict stands either way.

The remaining cost is server-side: the windows still read every row of the selected cards (about 400-500 ms), although only three or four per card reach Python. Both requests also place every card older than the range, so the rows that reach Python grow with the archived card count.

Per-card `LIMIT 1` probes through a new `(card, moved_at, id)` index were also tried. In a same-run A/B of the deciding read alone (same rows), the window statement took 575 ms for the range and 708 ms for the drill-down, and the probes 610 ms and 861 ms, so the probes were slightly slower and were not kept.

The 6.4x and 11.4x ratios above come from a different run than the 6.0x and 14.5x, on a machine about 40% slower in the second, so the two sets are not comparable with each other. Only a stored placement per settled card (or per day) could reach 1.5x.

**Date drill-down day.** The scheduled nightly reads the aged board's oldest movement (the last row of `movements/`, two small untimed page reads before the first aged scenario) and asks for the day halfway between it and today. If the oldest movement cannot be read, the run fails there, before any aged scenario is timed.

The `?date=` drill-down is then read once, untimed, right after `aged_flow_cumulative_flow` is measured and just before `aged_flow_cumulative_flow_day` is, so no extra heap lands ahead of the other aged scenarios (their peak-RSS budgets are absolute).

When it lists no cards the run fails at that point: the board, linked, computed-values and children-view scenarios and the aged scenarios up to and including `aged_flow_cumulative_flow` have been measured, but no results artifact is written, so an empty response is never timed as a fast one.

The earlier budget (850 ms, 390 MB, from NUC job 18346366386) was measured on a day 540 days back that very likely listed no cards on the 4-generation fixture, so it was removed. The scenario is gated at 1005 ms p95 and 415 MB peak RSS, set from the 2026-12-07 NUC run on this day.

Follow-up: #2559 (stored per-card resting placements).
