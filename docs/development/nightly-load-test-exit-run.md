# Load test exit run: the Analytics beta bars

The exit run holds the load test to absolute latency bars for the Analytics beta exit (#2588).

**Why it matters:** it answers a different question from the nightly budgets.

## Exit run: absolute bars for the Analytics beta exit — #2588

The Analytics beta exit needs a one-off stress run that checks **absolute bars**, not ratios to a baseline (decision on [#2559](https://gitlab.com/visiban/visiban/-/issues/2559): no stored placements; the 1.5x ratio is replaced by absolute bars).

The scheduled nightly cannot do that: it serves with `runserver` and `DEBUG=True`, which keeps a query log in memory and inflates RSS, and no budget run times `unread-count` while overviews open.

The exit run is a manual mode of the same job; **the scheduled nightly is unchanged** (runserver, `DEBUG=True`, the committed budgets). The exit-run bars are never added to `backend/nightly-load-test-baseline.json` and use no `pending_budget`.

Start it from CI/CD → Run pipeline (or the job's manual button) with these variables:

| Variable | Value for the exit run | Meaning |
|---|---|---|
| `LOAD_TEST_EXIT_RUN` | `true` | Serves with `daphne` and `DEBUG=False`, as production does |
| `LOAD_TEST_SERVER` | leave at `runserver`, or `daphne` | Exit-run only |
| `LOAD_TEST_AGED_GENERATIONS` | `12` | 3 years of history |
| `LOAD_TEST_SCALE` | `100` | About 12k active cards ([#2451](https://gitlab.com/visiban/visiban/-/issues/2451)'s fixture) |
| `LOAD_TEST_EXIT_MAX_CONCURRENT` | `1` (default) | The server's `ANALYTICS_MAX_CONCURRENT` during the exit run |
| `LOAD_TEST_EXIT_CONCURRENT_OPENS` | `8` (default) | N: how many `metrics/overview/` opens are fired together on the aged board, one per distinct user |
| `LOAD_TEST_EXIT_ROUNDS` | `3` (default) | How many times that burst is repeated. |
| `LOAD_TEST_EXIT_ANALYTICS_PROCESS` | `true` (default) | Serve the analytics routes from a second `daphne` process on port 8001, as a default 1.3 install does (see [Two server processes](#exit-run-two-server-processes)) |

**Yes, but:**

- **`LOAD_TEST_EXIT_RUN`:**
    - The command is `daphne -b 0.0.0.0 -p 8000 visiban.asgi:application`, and the job then runs `scripts/nightly_load_test.py --exit-run` instead of the budget run and the email-login plan check.
    - Default `false`.
- **`LOAD_TEST_SERVER`:**
    - `daphne` is accepted only together with `LOAD_TEST_EXIT_RUN=true`, which serves with daphne anyway.
    - `LOAD_TEST_SERVER=daphne` without it fails the job at once, before the seed (see below). Default `runserver`.
- **`LOAD_TEST_AGED_GENERATIONS`:** set by whoever starts the run; the job's default (`4`) is not changed. The run fails its fixture check below 12.
- **`LOAD_TEST_SCALE`:** set by whoever starts the run; the default stays `20`. The run fails its fixture check below 11,000 active cards.
- **`LOAD_TEST_EXIT_MAX_CONCURRENT`:** it is the shipped default, not the nightly's `2`, because the over-cap bar is about the real cap ([#2428](https://gitlab.com/visiban/visiban/-/issues/2428)).
- **`LOAD_TEST_EXIT_CONCURRENT_OPENS`:** N must exceed the cap plus the server's 4 waiters (5 at the default cap), or the over-cap check fails.
- **`LOAD_TEST_EXIT_ANALYTICS_PROCESS`:** `false` measures one process serving everything: an install with the analytics process turned off, or behind a custom proxy without its route.

The server is started as a plain `daphne` command with `DEBUG`, `ANALYTICS_MAX_CONCURRENT` and `MALLOC_ARENA_MAX` as per-command variables (no `sh -c`, no subshell). So the `$!` written to `--server-pid-file` is the daphne process itself, and the VmHWM the script reads is the server's, not a wrapper's.

- **`MALLOC_ARENA_MAX`** comes from the job variable `LOAD_TEST_EXIT_MALLOC_ARENA_MAX`: default `2` as the backend images set it, `0` for glibc's default (#2879).
- **CORS.** With `DEBUG=False`, `settings.py` refuses a localhost `CORS_ALLOWED_ORIGINS` (its default is `http://localhost:5173`), so the job passes `CORS_ALLOWED_ORIGINS=https://loadtest.invalid` to daphne; the load test sends no `Origin`.
- **Settings check.** Settings were loaded under the job's environment with `DEBUG=False` and nothing else raised (only a `DEFAULT_FROM_EMAIL` placeholder warning).
- **Startup.** If daphne does not answer liveness within 30 seconds, the job fails at once and prints the server log tail.
- **Throttles.** `DEBUG=False` also lowers the DRF throttles (`user` 5000/hour, `card_query` 120/min instead of 9999), so the concurrent scenario polls `unread-count` about 4 times a second, and a 429 there is recorded as that check's failure.
- **Linux.** Reading RSS needs Linux `/proc` on the same host, as for the budget run.

**The budget run is never run under daphne**: it would go through those throttles and likely get 429s, and its budgets are derived on runserver with `DEBUG=True`. That is why `LOAD_TEST_SERVER=daphne` without `LOAD_TEST_EXIT_RUN=true` fails the job.

**Burst users.** The server admits analytics requests through two limits (`backend/boards/services/analytics_admission.py`):

- Each user may have 2 requests running or waiting (`PER_USER_MAX_IN_FLIGHT`).
- The process runs `ANALYTICS_MAX_CONCURRENT` at once, with up to 4 more waiting up to 8 seconds (`MAX_WAITERS`, `REST_WAIT_SECONDS`).

The per-user limit is checked first, so N opens from one user are refused by it whatever the cap is. In exit-run mode the job therefore:

- creates `LOAD_TEST_EXIT_CONCURRENT_OPENS` plain members of the aged board (`loadtest_exit_01`, `loadtest_exit_02`, ..., unusable passwords, created after the seed so no budget scenario's data changes)
- mints one token for each into `VISIBAN_LOAD_TEST_EXIT_BURST_TOKEN_DIR`

The script fires each open as a different one of them, after confirming through `auth/user/` that the tokens belong to that many distinct users. It mirrors the two server limits as constants, and `--self-test` fails if `analytics_admission.py` changes either.

<a id="exit-run-two-server-processes"></a>
### Two server processes, as a default install runs them

Since 1.3 the bundled proxies send the board analytics routes to a second server process, the [analytics process](../administration/configuration-network.md#analytics-process). The exit run measures that topology by default (`LOAD_TEST_EXIT_ANALYTICS_PROCESS=true`):

- **The servers:** the job starts a second plain `daphne` on port 8001 with the same per-command variables (`DEBUG=False`, `ANALYTICS_MAX_CONCURRENT`, `MALLOC_ARENA_MAX`, `CORS_ALLOWED_ORIGINS`).
    - Its PID goes in `VISIBAN_LOAD_TEST_ANALYTICS_SERVER_PID_FILE` and its output in the `nightly-load-test-analytics-server.log` artifact.
    - The job fails at once if it does not answer liveness within 30 seconds.
    - Each process gets `LOAD_TEST_EXIT_MAX_CONCURRENT`, because the limit is counted per process.
- **The routing:** `--analytics-base-url http://localhost:8001` makes the script send every request whose path matches the proxies' analytics route to that process, exactly as nginx does.
    - The script carries a copy of `ANALYTICS_PROCESS_PATH_REGEX` (`backend/boards/services/analytics_admission.py`), and `boards/tests/test_analytics_process_routing_2881.py` fails if the copy drifts.
    - `unread-count`, `full/`, `movements/`, `auth/user/` and liveness stay on port 8000, so `unread_count_p95_ms_under_load` times the main process while the burst runs in the other one.
- **The memory and CPU reads:** the RSS bars and the idle CPU check above cap 1 read both processes (`--server-pid-file` and `--analytics-server-pid-file`), so a regression in either can fail them.
    - Each RSS bar takes the higher of the two peaks (with that process's starting RSS and growth).
    - The server counts as idle only when both are quiet over the window.
    - The `analytics.replay` lines of the burst record come from the analytics process (`--exit-server-log` pointed at its log), because that is the process that runs the replays.
- **The record:** `fixture.analytics_process` in the artifact says which topology ran.

**Measured so far (topology spike, not yet confirmed by the exit run, #2644).** A spike on the NUC runner (pipelines 3163290934 and 3167271002, jobs 18710202216 and 18741517982, a temporary branch that ran each topology in turn in one job):

- used the 1-year board (`LOAD_TEST_SCALE=20`, `LOAD_TEST_AGED_GENERATIONS=4`, `ANALYTICS_MAX_CONCURRENT=1`, 3 rounds)
- fired 1, 2, 4 and 8 concurrent Overview opens, and timed `unread-count` p95 meanwhile

Idle, `unread-count` p95 was 22-25 ms in every topology. The two figures in each cell are the two pipelines:

| Topology | 1 open | 2 opens | 4 opens | 8 opens | Peak RSS over the run |
|---|---|---|---|---|---|
| One process (before) | 280 / 297 ms | 251 / 229 ms | 201 / 280 ms | 198 / 299 ms | 167 / 165 MB |
| One process, switch interval 0.001 s | 137 / 100 ms | 158 / 139 ms | 125 / 137 ms | 131 / 132 ms | 168 / 166 MB |
| Two processes (after) | 26 / 27 ms | 27 / 28 ms | 33 / 28 ms | 28 / 28 ms | main 121 / 119 MB, analytics 165 / 163 MB |
| Two processes, both pinned to CPU core 0 | 34 / 32 ms | 37 / 34 ms | 36 / 35 ms | 40 / 35 ms | main 121 / 120 MB, analytics 166 / 165 MB |

- **The bar:** only the two-process rows are under 100 ms, at every open count. At 1 open each run took only 10-13 `unread-count` samples, under the exit run's 20-sample minimum, so the 1-open column is indicative only.
- **Overview p95:** close to the single process at each open count (5.8-5.9 s against 5.5-5.9 s at 8 opens), so the second process does not slow the Overview itself. Every arm refused 9 of the 24 opens at 8 with `analytics_busy`, as the cap and waiting room should.
- **Memory:** the peak RSS is the highest high-water mark over all four open counts, not one per count. Two processes hold about 120 MB (main) plus 163-166 MB (analytics), against 165-168 MB for one.
- **Repeat runs:** with every arm limited to 2 CPUs (`taskset`), two processes measured 27 ms at 8 opens (35 ms pinned to one core) against 248 ms for one process and 154 ms with the switch interval; a switch interval of 0.0005 s was no better. Two processes passed in 3 of 3 runs. The switch interval was dropped.
- **Not measured yet:** 1 CPU, a real cgroup CPU quota, small memory limits, the 3-year board and the 12k-card scale, and the real exit run. The exit run on the default topology, and once with `LOAD_TEST_EXIT_ANALYTICS_PROCESS=false` for the before figure, confirms these; record its result here when it runs.

### The drill-down day, and what is recorded to explain a miss — #2878

**The day.** The exit run reads the board's oldest movement (the last row of `boards/{id}/movements/`, recorded as `fixture.history_start`) and asks for the day halfway between it and today, so the day is inside the seeded history at any `LOAD_TEST_AGED_GENERATIONS`.

- After the measured requests it reads the same URL once more, outside the RSS window, and counts the cards listed.
- `drill_down_peak_rss_mb` fails (status `error`, the peak still recorded) when that count is zero or unreadable, and when no day could be picked.
- Its record carries `drill_down_day` and `cards_listed`. The bar itself is unchanged.
- The scheduled nightly picks its `aged_flow_cumulative_flow_day` day the same way ([#2884](https://gitlab.com/visiban/visiban/-/issues/2884)).

**Memory.** Each memory check's record (`drill_down_peak_rss_mb`, `overview_peak_rss_mb`, `analytics_365_rss_growth_mb`, `concurrent_peak_rss_mb`) carries `start_rss_mb`, the server's RSS just before the measurement, and `rss_growth_mb`, the peak minus that, so memory left by an earlier step is not read as the measured request's.

**The burst.** The artifact's `burst` object holds:

- `host_load`: the 1-minute load average before and after, and the host-wide `cpu_busy_fraction`.
- `server_requests`: one entry per `analytics.replay` line the server logged during the burst (`endpoint`, `board_id`, `movements`, `streamed`, `duration_ms`, `outcome`), read from `--exit-server-log`.

`server_requests` is `null` when there is no readable log. A request refused before it took a slot, or still running when the burst ended, has no line.

### The bars

`--exit-run` records pass/fail for each check, prints them, writes `nightly-load-test-exit-run.json` (a job artifact), and exits 1 if any fails.

- **A refused or failed request** records its check as failed with its `status` and reason (see "What a 422 or a 503 means" below), with one exception: the overview open's `422 analytics_too_large` on a board shown to be over the movement cap is recorded `refused` with `expected_refusal: true` and passes (see "The one-overview-open memory check" below).
- **The other checks** still run, and the artifact is still written.

**The artifact is written as the run goes**, not only at the end:

- After the fixture check and after each measurement the script rewrites it (via a temporary file and a rename, so it is never half-written) with `"complete": false`, no `checks`, `passed` false, and the figures (`measured_so_far`) and failures (`failures_so_far`) so far.
- The last write has `"complete": true` and the checks.
- So a run that stops partway leaves a file that says how far it got, and an artifact with `"complete": false` is never a result.

**What reaches the artifact upload depends on how the run stops.**

- A crash or a failing check ends the script and the job fails, and the artifacts are uploaded (`artifacts: when: always`).
- A job the runner kills for exceeding its timeout is different: the mutation-testing runs recorded that a timed-out job's files were written but never uploaded (`docs/development/mutation-testing.md`).
- So the exit run's python call is wrapped in `timeout`, with a budget of the job's remaining time (`CI_JOB_TIMEOUT` minus the time since `CI_JOB_STARTED_AT`, so the seed is already subtracted) less 10 minutes, at least 60 s. The script is then terminated before the job is, the shell exits 124 (non-zero, so the job fails), and the upload runs.
- This is checked only for the budget arithmetic and `bash -n`. No run has yet hit it, so that a killed script's partial file is uploaded is expected, not shown.
- An exit run that is killed by the runner anyway (for example by a runner-side maximum timeout lower than the job's) still uploads nothing.

**Tokens, samples and limits.**

- The run needs `--token-file` (demo2) as well as the analytics token.
    - `unread-count` is timed as demo2, the only seeded user with notifications (loadtest_analytics has none, so it would time a near-empty query).
    - The single-request checks run as loadtest_analytics and the burst as the burst users.
- The `unread-count` p95 bar needs at least 20 samples (`EXIT_MIN_UNREAD_SAMPLES`) and fails below that.
- The container memory limit is the named constant `CONTAINER_MEMORY_LIMIT_MB` (512) in the script; change it there.

**The artifact records:**

- the fixture: the declared `LOAD_TEST_SCALE` and `LOAD_TEST_AGED_GENERATIONS`, the declared movement cap `declared_max_movements`, the active and archived card counts read off the board, and the board's `movement_count` read off `movements/` (null when that read fails)
- the burst's user count
- the count of each response kind
- the read timeout
- how long each measurement waited for the analytics slot (`idle_waits_s`)

**Waiting for the server to be idle (#2595).** A request that times out on the client does not stop on the server at that instant. Since #2846 it stops at its next check once the server sees the disconnect, and at the latest when the server's own request bound (`ANALYTICS_MAX_SECONDS`) stops it. It keeps the analytics slot (`ANALYTICS_MAX_CONCURRENT=1`) until then, so every later request is refused busy or shares the CPU with it.

So before each analytics measurement (the cumulative flow, the drill-down, the overview open, `analytics/?days=365` and the burst) the script probes the slot:

- The probe is one cheap analytics request, `metrics/wip-age/` on the 500-card linked board (also loadtest_analytics's).
- The script waits until a probe is admitted (a 200, or a 422, which also took the slot).
- A `503 analytics_busy`, or a probe that gets no answer within 30 s (longer than the server's own 8 s wait for a slot), means a request is still running: it probes again every 2 s, for at most `EXIT_IDLE_WAIT_SECONDS` (300 s).
- Past that, the measurement is not run and its checks fail with status `error` and a detail that starts `not run:`.
- Any other probe answer (a 400, 404 or 500, say) stops the wait at once with the same `not run:` error, naming the probe's status, error code or reason, URL and up to 200 characters of a JSON `detail`.

The wait runs outside the measurement, so neither its time nor its RSS is counted. A timed-out request is recorded as `timeout` (no value). At the shipped cap of 1, the next measurement starts only once a probe is admitted, which proves the timed-out request has left the analytics slot, so it cannot be refused busy because of it.

At a cap above 1 (`LOAD_TEST_EXIT_MAX_CONCURRENT`), an admitted probe proves only that one slot is free; the timed-out request can still hold another. Sending several probes at once proves no more, because a probe that finds the slots full waits on the server and is admitted as soon as a sibling probe releases its slot.

So above cap 1 the wait also requires the server process to be quiet: under 10% of one CPU over 2 s (`EXIT_IDLE_CPU_QUIET_FRACTION`, `EXIT_IDLE_CPU_WINDOW_SECONDS`), read from `/proc/<pid>/stat`. It keeps probing until both hold or the 300 s run out.

A request still running but blocked in the database uses no server CPU and is not seen, so above cap 1 the wait proves the server is not computing, not that every slot is free.

**The 300 s is kept** although five waits can add 25 minutes: a request the client gave up on can still be inside one long statement or section, so a shorter wait would turn a request that is slow but still finishing into a `not run` measurement.

**The job timeout.** The job instead has an explicit `timeout: 3h`, sized for the worst case (the seed, about 41 minutes on the first run, plus every measured request near its 90 s read timeout and every idle wait at its limit); the project default of 60 minutes could kill the exit run before it wrote its results.

- `timeout` is a job-level setting, so it applies to the scheduled nightly as well, not only the exit run: a hung scheduled run can now hold its runner for up to 3 hours instead of 60 minutes, on a runner shared with another project (see `docs/maintainers/ci-runners.md`).
- It is not conditional on `LOAD_TEST_EXIT_RUN`, because the job's `rules:` only choose whether it runs and GitLab has no per-rule timeout here.

**Order of measurements, and `analytics/?days=365` last** ([#2606](https://gitlab.com/visiban/visiban/-/issues/2606)). The exit run measures, in order, each analytics measurement after an idle wait for the analytics slot:

1. the fixture reads
2. the cumulative flow
3. the drill-down
4. the overview open
5. the concurrent burst (with `unread-count` and the over-cap check)
6. `analytics/?days=365`

`analytics/?days=365` is last because it is the slowest and least predictable request.

In the second run it did not answer within 90 s and kept the single analytics slot for more than five minutes, so the burst, `unread_count_p95_ms_under_load`, `concurrent_peak_rss_mb` and `over_cap_refused_cleanly` were all recorded `not run`, and its own duration was never recorded. Run last, a slow or stuck answer can block nothing. No idle wait follows it.

**`analytics/?days=365` timeout.** That one request has its own read timeout, `EXIT_ANALYTICS_365_READ_TIMEOUT_SECONDS` (900 s, with the same 10 s connect timeout), so a slow answer is measured and its real duration recorded when it finishes; when it does not, the `timeout` record names the 900 s limit.

It is sent once, with no warm-up and no repeats (`EXIT_ANALYTICS_365_SAMPLES = 1`, so its p95 is that one sample), because it used to be ten requests at 90 s and ten at 900 s would not fit the job.

Worst case against the 3 h job timeout, less the 600 s the `timeout` wrapper in `.gitlab-ci.yml` leaves:

| Step | Worst-case time |
|---|---|
| Seed and server start | about 2460 s |
| Cumulative flow | 12 x 90 s (2 warm-up, 10 timed) = 1080 s |
| Drill-down | 10 x 90 s = 900 s |
| Overview | 90 s |
| The burst | 3 rounds x 60 s = 180 s |
| Five idle waits | 5 x 300 s = 1500 s |
| The four fixture reads (always first) | 4 x 120 s = 480 s |
| The drill-down's card-count read | 90 s |
| This request | 900 s |

That is about 7680 s of the 10200 s the wrapper allows (about 2520 s headroom).

The 900 s is a per-socket-read limit, not an overall cap, so a body that trickles could run longer. If it did, the `timeout` wrapper ends the script with exit 124 and the artifact holds the last checkpoint (`complete: false`, no `analytics_365` entry). The scheduled nightly's default path is unchanged.

**Read timeout.** Every request a bar is measured on (the cumulative flow, the drill-down and the overview open; `analytics/?days=365` has its own limit, below) waits up to `EXIT_READ_TIMEOUT_SECONDS` (90 s) instead of the budget run's 30 s, with a 10 s connect timeout. Four kinds of request have their own limits:

- the `unread-count` poller: 30 s
- each open of the over-cap burst: 60 s (`EXIT_STALL_SECONDS`, and a burst open that times out or fails is counted as a stall, not a timeout record)
- the four fixture reads (`cards/archived/`, `full/`, `movements/` and its last page): 120 s each
- the idle probe: 30 s with a 10 s connect timeout

A `timeout` record's detail names the limit that applied and whether it was the connect or the read timeout.

90 s is the longest proxy read timeout Visiban ships: the Compose stack's bundled nginx sets `proxy_read_timeout 90s` for `/api/`, while the Helm chart's frontend nginx sets none for `/api/`, so nginx's own 60 s default applies there (see `GIT_LENS_MAX_PAGES` in [Configuration](../administration/configuration-features.md#lens-page-cap)). Measuring up to the longer of the two means a request a 60 s proxy would cut off is still measured, and shows up over its bar, rather than being lost.

The first run's 30 s cut `analytics/?days=365` off while the server was still allowed to finish it. The idle wait has its own budget and does not depend on this timeout.

**What a 422 or a 503 means, per check.** Every record in the artifact has a `status`:

| `status` | Meaning | Passes? |
|---|---|---|
| `measured` | The figure was measured | if inside the bar |
| `refused` | `422 analytics_too_large` or `503 analytics_timeout`, both documented limits | see below |
| `timeout` | No connection within the connect timeout, or no response within the read timeout that call used | never |
| `error` | Anything else | never |

**Yes, but:**

- **`measured`:** it passes if it is inside its bar.
- **`refused`, the two codes:** `422 analytics_too_large` means the board is over the movement cap (`ANALYTICS_MAX_MOVEMENTS`, 150,000 held rows by default). `503 analytics_timeout` means the request ran past the server's bound (`ANALYTICS_MAX_SECONDS`) and was stopped ([#2644](https://gitlab.com/visiban/visiban/-/issues/2644)).
- **`refused`, the value:** `value` is null (on `overview_payload_bytes`, the burst's overview payload when the burst ran; see below) and the detail says so.
- **`refused`, passing:** only a `422 analytics_too_large` on the one-overview-open checks passes, and only when the board is shown to be over the cap (see below); a `503 analytics_timeout` never does.
- **`timeout`:** the read timeout is 90 s for most measured requests and 900 s for `analytics_365`; the detail names the limit and which one. `value` is null.
- **`error`:** an unexpected status, a `503 analytics_busy` on a single-request check (it runs alone, after the idle wait, so a busy there is a defect, not the cap working), a measurement not run because the slot never came free, or too few `unread-count` samples.

A `refused` record still fails its bar, with one exception ([#2622](https://gitlab.com/visiban/visiban/-/issues/2622), below, which since #2961 also covers the whole-history cumulative flow). The bars are about the 3-year, 12k-card board, and a refusal means the server did not answer for that board. The status only makes the reason unambiguous, so a refusal is never read as an error or a timeout, nor any of them as a figure.

- **Single-request checks** (the cumulative flow, the drill-down, the overview open, `analytics/?days=365`): a 422 `analytics_too_large` and a 503 `analytics_timeout` are `refused`, and any other 503 (a `analytics_busy`, or one without a known code) is `error`.
- **The over-cap burst:** both are the measurement. A `503 analytics_busy` is an open refused by admission, and a `422 analytics_too_large` is an open that was **admitted** (the movement cap is checked inside the slot, so it took the slot first), see the over-cap row below.

**The cumulative flow request.** `metrics/cumulative-flow/` (no `date`) is the whole-history chart the Analytics page draws.

- Only its settled cards are read from their few deciding rows (#2444). Its live and recent cards are a range load that holds their whole history and counts it against `ANALYTICS_MAX_MOVEMENTS` (`_movement_rows` in `backend/boards/services/flow_metrics.py`).
- On the 3-year, 12k-card board that is over 150,000 rows, so the server refuses it with 422 by design, and so does `metrics/overview/`, which reads the same load.
- The `?date=` drill-down reads only each card's deciding rows, counted as streamed rows against four times the cap, so it is answered.
- In the first run's server log, the ten `streamed=218843 outcome=ok` lines were the drill-down measurement, not the cumulative flow. The cumulative flow's first request (a warm-up) was the one `outcome=too_large`, and the script prints the URL of each measurement as it starts so the two can be told apart.

<a id="exit-run-cumulative-flow-refusal-2961"></a>**Refused by design on an over-cap board ([#2961](https://gitlab.com/visiban/visiban/-/issues/2961), 2026-12-06).** Exit run 4 ([#2644](https://gitlab.com/visiban/visiban/-/issues/2644)) recorded this 422 as a failed `cumulative_flow_p95_ms` bar. The request uses the default 90-day range, the same over-cap load as the default overview, which was ruled refused by design for 1.3 ([#2622](https://gitlab.com/visiban/visiban/-/issues/2622)).

The exit run therefore applies the overview's rule to it, keyed on the 422 code and decided from the same evidence (`fixture.movement_count` over `fixture.declared_max_movements`):

- **Passes:** a `422 analytics_too_large` on a board over the cap is `status: "refused"`, `expected_refusal: true`, `value` null, with a detail naming the cap and the movement count.
- **Weakness:** the check is as weak as the overview's (it can wrongly pass, see the note under the overview decision).
- **Still fails:** anything else, meaning a 422 with another code, a `503` of any code, any other error, a timeout, or a 422 on a board not shown to be over the cap (`expected_refusal: false`).
- **A served cumulative flow** (the 1-year board) is held to the 3 s bar, and a refusal does not stop the drill-down being measured.

| Check | Bar | Source |
|---|---|---|
| The fixture: active cards (`boards/{id}/full/`) and generations | at least 11,000 active cards and at least 12 generations | [#2588](https://gitlab.com/visiban/visiban/-/issues/2588), [#2451](https://gitlab.com/visiban/visiban/-/issues/2451) |
| `metrics/cumulative-flow/` p95 on the aged board | under 3 s for a served response, or an expected refusal | [#2425](https://gitlab.com/visiban/visiban/-/issues/2425), [#2444](https://gitlab.com/visiban/visiban/-/issues/2444) |
| `metrics/cumulative-flow/?date=` drill-down, peak RSS | under 512 MB (the container limit) | [#2444](https://gitlab.com/visiban/visiban/-/issues/2444) |
| One `metrics/overview/` open, peak RSS | under 512 MB, or an expected refusal | [#2426](https://gitlab.com/visiban/visiban/-/issues/2426), [#2622](https://gitlab.com/visiban/visiban/-/issues/2622) |
| `analytics/?days=365`, RSS growth and time | under 150 MB and under 3 s | [#2451](https://gitlab.com/visiban/visiban/-/issues/2451) |
| Overview payload | under 1 MiB (1,048,576 bytes), or the same expected refusal | [#2622](https://gitlab.com/visiban/visiban/-/issues/2622) |
| Overview payload margin | at least 8 KiB left under 1 MiB | [#2854](https://gitlab.com/visiban/visiban/-/issues/2854), [#2622](https://gitlab.com/visiban/visiban/-/issues/2622) |
| `notifications/unread-count/` p95 while N overview opens run | under 100 ms | [#2428](https://gitlab.com/visiban/visiban/-/issues/2428) |
| Peak RSS during those concurrent opens | under 512 MB | [#2428](https://gitlab.com/visiban/visiban/-/issues/2428) |
| Over-cap requests | every expected response, no stall, at least one open admitted and one refused | [#2595](https://gitlab.com/visiban/visiban/-/issues/2595) |

Also true of this run:

- **The fixture:** generations are the archived cards from `cards/archived/`, divided by active cards: each generation copies every active card once.
- **`metrics/cumulative-flow/` p95:** the expected refusal is `422 analytics_too_large` on a board over `ANALYTICS_MAX_MOVEMENTS`.
- **Drill-down:** the response must also list at least one card (#2878).
- **One overview open:** the expected refusal is `422 analytics_too_large` on a board over `ANALYTICS_MAX_MOVEMENTS`.
- **Overview payload:** the record also keeps `margin_bytes`, the bar minus the body.
- **Overview payload margin:** the server cuts the Overview's card lists to a byte budget that leaves 16 KiB unused (`_OVERVIEW_BYTE_MARGIN` in `backend/boards/views/analytics.py`, mirrored as `EXIT_SERVER_OVERVIEW_BYTE_MARGIN`; `--self-test` fails on drift).
    - Less than half of that left means the budget did not hold, even if the body is still under 1 MiB.
    - The same expected refusal applies.
- **`unread-count` p95:** it is timed as demo2, with at least 20 samples.
- **Over-cap requests:** all of these must hold:
    - N exceeds the cap plus 4 waiters and every open is a distinct user.
    - Each response is 200, `503 analytics_busy` with `Retry-After`, `422 analytics_too_large`, or `503 analytics_timeout`.
    - None stalls (60 s).
    - **At least one open was admitted (a 200, a 422 or a bound-stopped 503 `analytics_timeout`, each of which took the slot) and at least one was refused (a 503).**
    - No round admitted more than the cap plus 4 (5 at the default cap).
    - The server still answers afterward (no OOM).

The fixture floor is 11,000 active cards, not 12,000. `seed_demo_data` gives each of `LOAD_TEST_SCALE` x 10 swimlanes 11 to 13 cards at random, so `LOAD_TEST_SCALE=100` is 11,000 to 13,000 active cards, about 12,000 on average, and a 12,000 floor could fail the fixture #2451 names.

11,000 is what scale 100 guarantees. The scheduled nightly's fixture (about 2,400 active cards, 4 generations) fails it, so a run started with only `LOAD_TEST_EXIT_RUN=true` can never report every bar met.

**What the over-cap check proves, and what it does not.** With one open per distinct user, the per-user limit cannot refuse anything, so a refusal comes from the process-wide admission: the cap and its waiting room.

With N above the cap plus 4 waiters, a refusal is forced on every round if the cap is applied. The check fails:

- if no open is refused (the cap was never exercised)
- if no open is admitted (nothing reached the cap, so the refusals prove nothing: the first run's 24 busy and 0 admitted came from a slot still held by an earlier timed-out request)
- if a round admitted more than the cap plus 4 (the cap was not applied)

How responses are counted:

- A 422 counts as admitted, never as a refusal: on a board over the movement cap every admitted open is a 422.
- A `503 analytics_timeout` (#2644) counts as admitted too. The server's request bound stopped an open that held the slot, so it is not a refusal by the cap, and on a slow runner every admitted open can end that way.
- Any other 503 is `unexpected`.
- In the concurrent scenario a `503 analytics_busy`, `422 analytics_too_large` or `503 analytics_timeout` is an **expected** response, counted in the artifact's `responses`, never an error; any other status is `unexpected` and fails the over-cap check.

What the concurrency bound does not prove:

- The bound assumes a round's opens all reach the server while its first admitted open is still running. On the aged board one overview open takes far longer than starting N threads, but if opens were fast enough to finish before the rest arrived, a correct server could admit more and fail the check.
- It does not prove the cap is exactly `ANALYTICS_MAX_CONCURRENT=1` rather than a slightly higher value: when an open takes longer than the 8 s wait, the waiters time out, so a cap of 1 admits 1 open a round and a cap of 2 admits 2, and both are inside the bound of 5.

The `unread-count` p95 and RSS are reported either way. A value that could not be measured fails its bar.

Since #2878 it also covers:

- the drill-down day taken from the history
- a drill-down listing no cards (or an unread or absent count) failing its check
- the starting RSS and growth beside each memory figure
- the burst's host load and logged server times

The script's `--self-test` (run first by the job) covers the pass/fail logic:

- each bar failing at its boundary, and a missing value
- the fixture check (the scheduled nightly's fixture, one card short and one generation short each fail; the floor passes)
- the response classification
- each over-cap failure mode (including a one-user burst, whose per-user refusals are not accepted as proof of the cap, an every-open-admitted burst, a round admitting more than the cap plus 4, and a burst too narrow to force a refusal)
- the sample-count guard
- a refused measurement recorded as a failed check with the others still running
- the mirrored admission limits against `analytics_admission.py`

Since #2595 it also covers:

- the all-refused burst failing
- a 422 counted as admitted and not as a refusal
- a burst of bound-stopped opens plus busy refusals passing as admitted (an unrelated 503 still `unexpected`)
- the status of each failure kind (422 `refused`, a 503 `analytics_timeout` `refused`, any other 503 `error`, read and connect timeouts `timeout`, a busy server `error` "not run")
- an idle wait before every analytics measurement and none skipped
- a timed-out measurement recorded as `timeout` with the next one still waiting for the slot and measured
- `analytics/?days=365` running after the burst with its own 900 s timeout named in its `timeout` record (a mutation that moves it first, and one that sets its timeout back to 90 s, each turn the self-test red)
- the idle wait on a fake clock: returns at once on a free slot, retries busy and probe timeouts, fails after its budget, fails at once on an unexpected answer and names its status, code and URL, keeps waiting above cap 1 while the CPU is busy, and refuses above cap 1 with no CPU check wired (the fake probe is bounded, so a wait that never ends fails the self-test instead of hanging it)
- the `/proc/<pid>/stat` CPU reading
- the artifact written after the fixture check and after each measurement with that measurement's figure in it and `"complete": false`
- the 90 s read timeout on every measured request
- the timeout detail naming the limit that applied (read or connect, and the per-call value)
- the idle probe's response-to-`(kind, detail)` mapping (a 200, a busy 503, a non-JSON 500 and a 422, each with a detail)
- the CPU-quiet comparison at its boundary (just under and exactly at the threshold)

A mutation that makes the probe return no detail, and one that inverts the quiet comparison, each turn the self-test red.

It also runs the real measurement class (`_ExitOps`) against recording stubs. It asserts which endpoint each measurement requests (`metrics/cumulative-flow/`, the `?date=` drill-down, `metrics/overview/`, `analytics/?days=365`, the four fixture reads: `cards/archived/`, `full/`, `movements/` and `movements/?offset=`) and which figure it returns: the peak RSS for the drill-down, the overview open and the burst, the RSS growth for `analytics/?days=365`. It starts no server, so the HTTP, `/proc` and CI wiring around those classes is not covered by it.

Since #2622 it also covers the overview open's expected refusal:

- A `422 analytics_too_large` passes only when the movement count is over the cap (at the cap, or with either number unread, it fails with `expected_refusal: false`).
- A `503 analytics_busy`, a `503 analytics_timeout` (also recorded as `refused`, and never called refused by design), a 422 with another code, a 500, a timeout and a connection error each still fail on an over-cap board.
- A 422 on the drill-down is never excused.
- Since #2961 a 422 `analytics_too_large` on the cumulative flow passes on an over-cap board by the same rule (at the cap or with either number unread it fails; another 422 code, a 503, a 500, a timeout and an error fail; a served figure over 3 s fails; the drill-down is still measured).
- An overview that was measured on an over-cap board is still held to 512 MB and 1 MB.
- A burst payload at the 1 MB bar fails `overview_payload_bytes` with a detail that names the payload and the bar, while one under it or none passes.
- Under an expected refusal `overview_payload_margin_bytes` passes at exactly 8 KiB of margin and fails one byte inside it.
- The cap reaches the artifact through `_exit_declared`.
- A `movements/` read that fails leaves `movement_count` null without failing the fixture read.
- The `--exit-max-movements` default matches `backend/visiban/analytics_limits.py`.

**The first run** (job 18339273830, 2026-11-24, scale 100, 12 generations, daphne, `DEBUG=False`; the fixture was right: 11,990 active and 143,880 archived cards) **was on a busy, shared NUC runner, so its latency figures are not final**.

It predates the idle wait, the 90 s read timeout and the over-cap fix above, so its over-cap pass (24 busy, 0 admitted) and its `analytics/?days=365` timeout do not count. The idle wait and the status handling are covered only by `--self-test`; neither has run against a real server yet. Rerun on the NUC runner after #2595 merges.

Out of scope here: any change to flow-metric semantics (ADR [#1532](https://gitlab.com/visiban/visiban/-/issues/1532)). The budgets were re-derived in [#2430](https://gitlab.com/visiban/visiban/-/issues/2430); see [Pending budgets](nightly-load-test.md#pending-budgets).

### The scale-100 summary probe — #2430

Deferred from [#2432](https://gitlab.com/visiban/visiban/-/issues/2432): `GET /api/v1/boards/{id}/summary/` (`board_summary`) on the `--scale 100` shape, about 1,000 swimlanes and 12k active cards.

This repo has no stress harness besides `scripts/nightly_load_test.py`, and the shape only exists on the exit-run fixture. So the probe is part of the exit run (`--exit-run`) and never part of the scheduled nightly: it adds no budget and no `pending_budget` entry, and the scheduled run's fixture (2,388 cards, 200 swimlanes) never runs it.

- **It is a probe, not a bar.** No limit is committed until a run shows what the shape costs, so the record sits in a `probes` list in `nightly-load-test-exit-run.json`, beside `checks`, and never changes the run's `passed`. The run prints it as `PROBE [status] summary_scale100_p95_ms`.
- **Same record shape and `status` values as the checks**: `measured` (a `value` in ms, the p95 of the exit run's samples on the aged board, which has the same active cards as the load-test board at the run's scale), `refused`, `timeout` or `error` (value null). Only `measured` carries `passed: true`.
- **`not-applicable`** is the probe's own extra status: it is recorded, with the reason in `detail`, when the fixture read has fewer than 11,000 active cards or fewer than 1,000 swimlanes, or when those counts were not read. It does not send a request then, and it never passes, so a small fixture cannot look like a measurement.
- It runs last, after `analytics/?days=365` and the same idle wait the other measurements use, so it cannot delay or hide a bar.
- `--self-test` covers the measured, refused, timeout, error and not-applicable records, the one-short-of-each-floor and unreadable-fixture cases, the order of the calls, and that the probe never moves `passed`.

### The one-overview-open memory check — #2430

[#2426](https://gitlab.com/visiban/visiban/-/issues/2426) asked for one overview open on the 3-year aged fixture to peak below 512 MB RSS in `daphne`; its tests prove a single history load, not that figure. That figure is the exit run's `overview_peak_rss_mb` bar (above), under `DEBUG=False` and `LOAD_TEST_AGED_GENERATIONS=12`.

**No NUC-gated RSS budget for it exists, and none can come from the scheduled nightly:** the nightly runs `runserver` with `DEBUG=True` and 4 generations (9,640 archived cards, about one year).

| Scenario (job 18346366386) | Measured peak RSS | Committed budget |
|---|---|---|
| `aged_flow_overview` | 278.5MB | 390MB |
| `aged_analytics_overview` (two reads) | 278.3MB | 390MB |

Those numbers are for one year of history under `DEBUG=True`; they do not show that a 3-year open is under 512 MB. The 3-year check stays an exit-run bar until an exit-run result on the 12-generation fixture is accepted as the evidence; a one-year nightly figure is not.

**Decision ([#2622](https://gitlab.com/visiban/visiban/-/issues/2622), 2026-11-26): refused by design on an over-cap 3-year board.**

The 2026-11-25 exit run (12 generations, `LOAD_TEST_SCALE=100`, job 18367981631) did not measure the overview open: the server refused it with `422 analytics_too_large`, because the load reached 150,001 rows, one past `ANALYTICS_MAX_MOVEMENTS=150000`. That figure is from before #2880, when the server refused at the first row past the limit, so 150,001 is where the load stopped, not the board's total; now the movement history is counted first and refused up front.

For 1.3 that clean refusal is the expected outcome on a board over the cap, so the exit run now treats it as one rather than a failed bar:

- **Over the cap, refused with `422 analytics_too_large`:** the `overview_peak_rss_mb`, `overview_payload_bytes` and `overview_payload_margin_bytes` records are `status: "refused"` with `expected_refusal: true`, `passed` true, and a detail naming the cap and the board's movement count.
    - `overview_peak_rss_mb` has `value` null.
    - `overview_payload_bytes` has `value` null, or the burst's overview payload when the burst ran: on an over-cap board that is `0`, because the burst's opens are refused the same way and the burst counts only `200` bodies. A burst payload of 1 MiB or more still fails it, and its detail then says so.
    - `overview_payload_margin_bytes` follows the same value: null, or 1 MiB minus the burst's payload, and a burst payload that leaves under 8 KiB fails it ([#2854](https://gitlab.com/visiban/visiban/-/issues/2854)).
    - No RSS figure is claimed, so there is still no evidence that a 3-year open is under 512 MB; the bar is reworded, not met.
- **Not refused:** the open is measured and held to the original bars, under 512 MB peak RSS and under 1 MiB payload with at least 8 KiB of margin.
- **Any other outcome fails:** a `503`, any other status or code, a timeout, an error, or a `422 analytics_too_large` on a board that is not over the cap.
    - A `503 analytics_timeout` is included: it is `status: "refused"` like the 422, but it is the request bound, not the movement cap, so it has no `expected_refusal` field.
    - Those records carry `expected_refusal: false` when the refusal was a 422 that could not be shown to be the cap, and stay `passed: false`.
- **Covered: the overview open and, since [#2961](https://gitlab.com/visiban/visiban/-/issues/2961), the whole-history cumulative flow.** The drill-down, `analytics/?days=365` and the concurrent checks get no such exemption; a 422 on them still fails. See [the cumulative flow request](#exit-run-cumulative-flow-refusal-2961).

"Over the cap" is decided from evidence, not assumed. The 422 body carries only its code and a message, so the script compares two numbers:

- **The board's movement count:** `count` from `boards/{id}/movements/`, recorded as `fixture.movement_count`.
- **The cap:** `--exit-max-movements`, default 150000, the shipped `ANALYTICS_MAX_MOVEMENTS`, recorded as `fixture.declared_max_movements`.

The rows the cap actually counted cannot be had without a backend change: the 422 body and its headers are constant (`backend/boards/services/analytics_admission.py` keeps refusals from saying what the limits are), and the held-row count appears only in the server log. Since #2880 a refused Overview's `analytics.replay` log line reports the rows held before the refusal (often 0), not the budget plus one.

`movement_count` is the board's total movement history, not the rows the overview held, and the cap counts only held rows: the overview holds its range and the live history, while settled history is streamed and not counted against the cap (`test_settled_pass_is_streamed_not_held`). On an aged board the total is far above the overview's held rows.

**Yes, but: the check can wrongly pass, not wrongly fail: on a board whose total history is over the cap, any `422 analytics_too_large` on the overview open is accepted**, including a spurious one on a board whose overview rows are under the cap.

- On the 3-year fixture (over the cap in total) the "refusal on an under-cap board fails" guard therefore never fires.
- A pass does not prove that the server refused at the cap, or that the overview's held rows reached it.

That guarantee belongs to the server-side tests:

- `test_over_budget_is_refused_too_large` and `test_an_old_board_gets_its_overview_while_a_held_overrun_is_refused` in `backend/boards/tests/test_analytics_admission_2428.py` (the overview refused over a small cap with the constant body, and an aged board's overview admitted with the cap set exactly to its held rows).
- `test_gate_history_counts_against_the_held_budget` in `backend/boards/tests/test_flow_gated_wait_2360.py` (refused one row under the held count, admitted exactly at it).

What the script still guards is narrower:

- A `422 analytics_too_large` on a board whose total history is at or under the cap fails, because it cannot be the movement cap.
- A genuine refusal could be wrongly failed only if the overview held more rows than the board has movements, for example through the block spans and gate transitions the cap also counts (`test_block_spans_count_as_held_rows`); that fails loudly rather than passing.
- The refusal is expected only when the count is strictly over the cap.
- If either number could not be read, the refusal is not expected and the check fails.

If the exit-run server sets another `ANALYTICS_MAX_MOVEMENTS`, pass `--exit-max-movements` to match. Keep it equal to the server's `ANALYTICS_MAX_MOVEMENTS`: a value above the real cap fails a real refusal, and one below it excuses a refusal for a board the script thinks is over the cap (`--self-test` guards the default against `backend/visiban/analytics_limits.py`).

The expected refusal does not hide the concurrent burst's payload: if the burst measured an overview payload of 1 MiB or more, `overview_payload_bytes` still fails, and if it left under 8 KiB, `overview_payload_margin_bytes` fails. The fields are additive: no existing field was removed or renamed, and the scheduled nightly's scenarios, checks and JSON are unchanged.
