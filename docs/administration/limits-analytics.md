# Analytics limits

Concurrency, size and time limits for board analytics, and how to size for them. Other limits are linked from [Set upload, analytics and rate limits](limits.md).

## Analytics limits

<span class="vb-version" title="Added in 1.3">1.3+</span>

Every Analytics request (the Summary tab, the dwell time heatmap, each `metrics/*` chart and the MCP flow tools) replays the board's card history in the server process. Three settings bound that work.

The [Matrix view](../features/dimension-matrix.md) reads every live card's checks, so it uses the same slots and time limit. It reads no card history, so `ANALYTICS_MAX_MOVEMENTS` does not apply to it.

| Variable | Description | Default |
|---|---|---|
| `ANALYTICS_MAX_CONCURRENT` | Analytics requests one server process computes at once | `1` |
| `ANALYTICS_MAX_MOVEMENTS` | Card movement rows one Analytics request may hold in memory | `150000` |
| `ANALYTICS_MAX_SECONDS` | Wall-clock seconds one admitted Analytics request may run | `45` |

**Yes, but:**

- **All three are per server process,** so with several pods or worker processes the instance-wide figure is that many times larger. These codes and settings follow the 1.0+ compatibility rules.
- **Values:** each must be a whole number of at least 1; blank keeps the default. Unlike the attachment and comment quotas, `0` does **not** mean "no limit": there is no off switch, and `0`, a negative number or a non-integer stops the server at startup with a configuration error.
- **`ANALYTICS_MAX_CONCURRENT`:** a request that finds every slot taken waits up to 8 seconds for one (REST) or is refused at once (MCP) with `503` `analytics_busy` and `Retry-After: 10`. Helm: `backend.settings.analyticsMaxConcurrent`.
- **`ANALYTICS_MAX_MOVEMENTS`:** a pass that reads rows one card at a time and drops them (the cumulative flow diagram's cards that rest outside the range, and its day drill-down) has a fixed ceiling of four times this instead. A request that needs more is refused with `422` `analytics_too_large`; it is never answered from part of the history. Helm: `backend.settings.analyticsMaxMovements`.
- **`ANALYTICS_MAX_SECONDS`:** see [The time limit](#the-time-limit). Helm: `backend.settings.analyticsMaxSeconds`.
- **Per user:** no account is exempt, site admins included. Each user may also have at most two Analytics requests running or waiting at once (the Analytics page sends one, and a second, after it, only for the heatmap's Table view or Export), and at most four requests wait for a slot per process. In [demo mode](demo-data.md) every visitor shares one login, so the per-user limit there is effectively the process-wide one.

### The time limit

`ANALYTICS_MAX_SECONDS` counts from when a request gets its slot. A request that runs past it is stopped and refused with `503` `analytics_timeout` (no `Retry-After`), and its slot is freed for the next request.

- **How it is enforced:** a request that finishes past the limit is refused rather than answered late.
    - Each query the request starts checks the time left first and, on PostgreSQL, runs under a `statement_timeout` of that time (never looser than one you set yourself).
    - The row loops check it as they read, and the computation after the last query checks it once per card and between the sections of a response.
    - On the REST endpoints the response is encoded while the request still holds its slot, so encoding counts against both `ANALYTICS_MAX_CONCURRENT` and this limit.
    - The MCP flow tools' results are encoded after the slot is released, so that encoding is not counted (see **MCP results** below).
- **Proxy timeouts:** keep the slot wait (8 seconds) plus this limit under your proxy's read timeout, so a slow request gets this refusal rather than a proxy `504`. The default gives 53 seconds, under both bundled proxies.
    - The Compose stack's nginx allows 90 seconds for `/api/`.
    - The Helm chart's frontend nginx sets no read timeout for `/api/`, so nginx's own 60-second default applies, and a value above 51 there lets a slow request reach the proxy limit first.
- **Disconnects:** a REST request whose client disconnects (a closed tab, a proxy that gave up) is stopped at its next check, the same checks the time limit uses, and its slot is freed.
    - A query already running finishes first, or meets its `statement_timeout`. A request still waiting for a slot leaves the queue within about half a second.
    - Your proxy must pass the disconnect on; nginx does by default (`proxy_ignore_client_abort off`).
    - Where nothing reports the disconnect, `ANALYTICS_MAX_SECONDS` is the bound. It is the only one for the MCP flow tools: in MCP's Streamable HTTP transport, a dropped connection does not by itself cancel a call.
- **MCP results:** the MCP server library encodes a tool's result itself, after the tool has returned and given its slot back. Visiban keeps it that way: encoding inside the slot would be extra work on top of the library's own, not instead of it. The results are small: at most 100 cards for `aging_cards` and `needs_attention`, and for `board_flow_metrics` at most a year of weekly counts plus totals per column, swimlane and blocked reason; `throughput_forecast` returns a fixed-size answer with at most 20 histogram bins.
- **Connection poolers:** the `statement_timeout` is a per-session setting, so behind a pooler use session pooling (PgBouncer `pool_mode = session`); transaction pooling is not supported ([why](../architecture/scaling.md#postgresql)). The deadline checks between queries and row reads apply either way.

### Sizing analytics for your pod

One Analytics request's memory grows with the movement rows it holds, so the size limit is what bounds it. Size a pod so that:

```
baseline memory + ANALYTICS_MAX_CONCURRENT × (one request's peak at ANALYTICS_MAX_MOVEMENTS) < the pod's memory limit
```

- **Two server processes by default:** the bundled proxies send board analytics to a second `daphne` process, the [analytics process](configuration-network.md#analytics-process) (Compose: the `backend-analytics` service; Helm: the `<fullname>-analytics` Deployment, with its own memory limit). The limits are counted in each process, not across them.
    - Apply the formula to the analytics process on its own: it serves the REST analytics requests, so its baseline plus `ANALYTICS_MAX_CONCURRENT` requests must fit its own limit (Helm: `backend.analyticsProcess.resources`).
    - The main process still serves the MCP analytics tools, which take slots from its own counter. So in the worst case one of each process computes `2 × ANALYTICS_MAX_CONCURRENT` analytics requests at once, one set in each, and one user can have `2` requests in flight in each.
    - With the analytics process turned off, or behind a proxy that does not carry its route, everything runs in one process and the formula applies to it as before.
    - Replicas each get their own pod, so they need no change to the formula.

- **Streamed rows:** rows a pass reads one card at a time and drops are not held, and are meant to cost CPU time rather than memory. They are bounded by the fixed ceiling of four times `ANALYTICS_MAX_MOVEMENTS`, so even a runaway pass ends. Do not read that as a guarantee that such a pass uses little memory: on a board with years of history, the cumulative-flow `?date=` drill-down, a streamed pass, peaked far above the estimate below.
- **Counting:** the main movement-history load is counted first, with a bounded count, so a request whose history is over the limit is refused up front, before it reads that history. Some later steps of a request are still counted as their rows are read, so such a request can be refused part-way through, once it has read up to the limit, and holds its slot until then.
- **Rough estimate:** the defaults are a starting point for the chart's default `1Gi` memory and `500m` CPU limits, to be tuned for each deployment. At that size `ANALYTICS_MAX_CONCURRENT=1` leaves headroom for the rest of the process's work under the memory limit.
    - Measured on a board with about a year of history (about 2,400 active cards and 125,000 movements), the analytics process peaked at 163-166 MB with 1 to 8 Overviews opened at once at `ANALYTICS_MAX_CONCURRENT=1`, while the main process stayed at about 120 MB ([Analytics process](configuration-network.md#analytics-process)).
    - That is one board shape on one runner, not a figure for your data: a longer range or an older board holds more, and a single chart less.
- **Measure first:** measure your own peak (the `analytics.replay` log line reports each request's `movements` held and `streamed`) before raising either setting.

That estimate does not hold for a board with years of history. A `512Mi` limit is too small for a board of that age. See [Backend memory and CPU sizing](sizing.md#backend-memory-and-cpu-sizing).

On a board with 11,990 active and 143,880 archived cards (about 3 years), one cumulative-flow `?date=` drill-down (218,843 streamed rows) peaked at 676-720 MB of process memory, with `ANALYTICS_MAX_CONCURRENT=1` and the default `ANALYTICS_MAX_MOVEMENTS`. That was measured before 1.3 cut what one drill-down holds; it has not been measured again on that runner.

!!! warning "Leave headroom above the high-water mark"
    The baseline in the formula is not only idle memory: `daphne` keeps its high-water mark after a burst of Analytics requests, so a process that has already served one heavy request starts the next one higher. Leave headroom above that, not only above idle. See [Backend memory and CPU sizing](sizing.md#backend-memory-and-cpu-sizing) for the measured peaks, the suggested memory tiers and the restart options.

**When to raise each:**

- **`ANALYTICS_MAX_MOVEMENTS`:** when a board's Analytics page says the board has more history than the server is set up to analyze. Raise the pod's memory limit with it, using the tiers in [Backend memory and CPU sizing](sizing.md#backend-memory-and-cpu-sizing).
- **`ANALYTICS_MAX_CONCURRENT`:** only with more CPU and memory per pod. Analytics is CPU-bound, so two requests at once in one process take about twice as long each. A request waiting for a slot uses a database connection, so with connection pooling on keep `ANALYTICS_MAX_CONCURRENT` + 4 (the waiting requests) well under `DATABASE_POOL_MAX_SIZE`.

**Watch out:** the slot count bounds how much analytics work and memory a process takes on at once. It does not guarantee how fast the rest of the server answers while a request is running: analytics shares the process's CPU with everything else, so other requests can still slow down during a long replay.

**What the page sends:**

- Opening the Analytics page sends one request, `metrics/overview/`. The heatmap's `analytics/` request is sent only when the How work flows Table view opens (after the overview has answered) or Export CSV is clicked.
- An export can overlap another of the page's requests, such as the Table view's, and then the later one waits for a slot. A request that waits more than 8 seconds for a slot is refused and retried once by the web app after `Retry-After`.
- The Matrix view sends one request when it opens, and another when the board changes. A refused one is retried once in the same way, and the rows already on screen stay. If a re-read after a change is still refused, those rows can be out of date; the view says so until a later read succeeds. The web app adds a short random delay to `Retry-After`, so that several viewers do not all retry at once.
- A "busy" message therefore means something else held the slot beyond that wait: an export, a request of yours in another tab, or another user's.
- On boards whose Analytics takes longer than that, or when several people or tabs open Analytics at once, expect a "busy" message, and raise `ANALYTICS_MAX_CONCURRENT` together with the pod's CPU and memory.

### The analytics log line

Each Analytics computation (REST or MCP), served or refused by these limits, writes one line to the console of the process that ran it, from the `boards.services.analytics_admission` logger.

- With the [analytics process](configuration-network.md#analytics-process) on (the default), REST lines come from that process: `docker compose -f docker-compose.prod.yml logs backend-analytics` on Compose, `kubectl logs deploy/<fullname>-analytics -c analytics` on Helm.
- MCP lines stay in the main process (`backend`, or `-c backend` on Helm), as do REST lines when the analytics process is off or a custom proxy sends all of `/api/` to the main process:

```
analytics.replay user_id=7 board_id=3 endpoint=metrics_overview movements=1200 streamed=0 duration_ms=840 outcome=ok
```

A served request and a `disconnected` one log at `INFO`; every other outcome logs at `WARNING`. `duration_ms` includes any wait for a slot.

| `outcome` | What happened | What to tune |
|---|---|---|
| `ok` | The request was computed | Nothing |
| `busy` | Refused with `503` `analytics_busy` | `ANALYTICS_MAX_CONCURRENT`, with the CPU and memory to match |
| `too_large` | Refused with `422` `analytics_too_large` | `ANALYTICS_MAX_MOVEMENTS`, with the pod's memory limit |
| `timeout` | Stopped with `503` `analytics_timeout` | `ANALYTICS_MAX_SECONDS` |
| `disconnected` | Stopped because its client had gone; no response was sent | Nothing |
| `error` | Any other exception ended the request | Not a limit |

**Yes, but:**

- **`ok`:** use `movements` and `streamed` to [size your pod](#sizing-analytics-for-your-pod).
- **`busy`:** no slot became free, 4 requests were already waiting, or this user already had 2 running or waiting (both fixed).
- **`too_large`:** the request passed the row limit.
- **`timeout`:** the request ran too long.
- **`disconnected`:** normal when people close or reload the page. Many of them with a `duration_ms` near your proxy's read timeout mean the proxy gives up first: see **Proxy timeouts** above.
- **`error`:** look for the matching error in the server log.
