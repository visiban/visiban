# Set upload, analytics and rate limits

Every limit on this page has a default that works out of the box; change one only when users hit it or your server needs tighter bounds.

**Why it matters:** These limits stop one user or one heavy request from filling the media volume, exhausting memory or flooding another server.

**The big picture:** [import](#import-limits), [attachments](#attachment-limits), [analytics](#analytics-limits), [comments and checklists](#comment-and-checklist-limits), [card links](#card-link-write-limit), [webhooks](#webhooks). Limits fixed in code and the scale tested are in [Application limits](application-limits.md). For pod and database capacity, see [Sizing](sizing.md).

## Import limits

| Variable | Description | Default |
|---|---|---|
| **`IMPORT_MAX_SIZE_BYTES` <span class="vb-version" title="Added in 1.2">1.2+</span>** | Largest import file, **in bytes**: a Trello JSON export and, since 1.3, a native Visiban JSON or CSV import | `26214400` (25 MB) |

**Yes, but:**

- It applies to the [Trello import wizard](../features/trello-import.md). Oversized uploads get `413`.
- Since 1.3 it also applies to [native board imports](../features/export-import.md), which accept the **larger** of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES` (25 MB by default). Oversized files get `400` with code `file_too_large`. Before 1.3 a native import was capped by `MAX_UPLOAD_SIZE_BYTES` alone (10 MB by default); an install that raised it keeps that higher limit (#3166).
- The import dialog reads the native limit from the server (`board_import_max_bytes` on [`GET /api/v1/auth/site-config/`](../api/auth-registration.md#get-apiv1authsite-config)), states it, and refuses a larger file before uploading it.
- Helm: `backend.settings.importMaxSizeBytes`.
- Deprecated alias: `VISIBAN_IMPORT_MAX_SIZE` (see [Deprecated names](configuration.md#deprecated-environment-variable-names)).

**Per-import count limits.** Besides the byte limits, every import is capped by count. These are fixed in code, not settings; a file over any of them is refused with `400` and code `limit_exceeded`, and the message names the limit.

| Import | Cards | Columns / lists | Swimlanes | Rows written | File size |
|---|---|---|---|---|---|
| Native JSON | 5,000 (500 before 1.3) | 50 | 100 | 50,000 | Larger of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES` (25 MB; 10 MB before 1.3) |
| Group export file (1.3+) | 5,000 on each board, 20 boards | 50 on each board | 100 on each board | 50,000 across the file | As native JSON |
| Native CSV | 5,000 rows | 50 | 100 | 50,000 (1.3+) | Larger of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES` (25 MB; 10 MB before 1.3) |
| Trello | 5,000 | 50 lists | — | — | `IMPORT_MAX_SIZE_BYTES` (25 MB) |

Other native import caps:

- A CSV import also caps distinct label names at 1,000, distinct `Assignee` names at 1,000 and its header line at 100 columns (1.3+).
- A JSON import also caps labels, per-card child lists and distinct usernames; see [Import limits in the API reference](../api/board-import.md#post-apiv1boardsimport).

Since 1.3 a native JSON import, including the `board.json` in an [import with files](#import-with-files), is also refused before it is parsed when any of these applies. All three answer `limit_exceeded`.

- It holds more than 500,000 JSON objects and arrays. A board at the 50,000-row cap holds roughly a quarter of that.
- It holds more than 2,000,000 separators between values. A board at the 50,000-row cap holds roughly a third of that.
- Its text would take more than 256 MB of memory to read. Only a `board.json` in an import with files is large enough for that, from about 50 MB, and only if it contains emoji, which take the most memory.

**What the 50,000-row limit means in practice:** it bounds the work of one import.

- On PostgreSQL, a 5,000-card file writing 49,435 rows imported in about 8 seconds.
- 20-board group files writing 46,700 to 49,900 rows took 6 to 22 seconds on a heavily loaded development machine, and 14 to 29 seconds to export again.
- For a native JSON export with typical history (about 5.5 KB and 17.5 rows per card) the 50,000-row limit is reached first, at about 2,850 cards; the 25 MB file (since 1.3) holds about 4,700 such cards.
- 5,000 cards fit when they carry little history.

!!! warning "Every proxy in front must accept the upload"
    The import runs synchronously inside the request, so every hop in front of Django must accept a body this large and wait long enough for the board to be created.

- **Docker Compose nginx** (`nginx/*.conf.template`): `client_max_body_size` is `35M` (25 MB + 10 MB multipart headroom). Raise it if you raise `IMPORT_MAX_SIZE_BYTES`, or `MAX_UPLOAD_SIZE_BYTES` past 25 MB. `proxy_read_timeout` on `/api/` is `90s`, well above the few seconds a capped import takes (about 8 seconds for a native import at its 5,000-card and 50,000-row limits on PostgreSQL).
- **Helm**: nginx `client_max_body_size` and the ingress `proxy-body-size` annotation are derived automatically from the larger of `maxUploadSizeBytes` and `importMaxSizeBytes`.
- **Your own reverse proxy / load balancer**: nginx defaults to a 1 MB body limit and returns its own `413` before Visiban sees the request. Allow at least the larger of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES`, plus 10 MB.
- The application server (daphne) and the web client set no request timeout of their own.

### Import with files

<span class="vb-version" title="Added in 1.3">1.3+</span>

An [import with files](../features/export-import.md#export-with-files) (a `.zip`) is checked while it is read, before anything is stored, and runs inside the request. Each limit is refused with its own `code` (`400` unless noted), and the import creates nothing.

| Variable | Description | Default | Hard ceiling | Refused with |
|---|---|---|---|---|
| **`IMPORT_ARCHIVE_MAX_BYTES`** | Largest `.zip`, in bytes | `268435456` (256 MiB) | 256 MiB | `archive_too_large` |
| **`IMPORT_ARCHIVE_MAX_ENTRIES`** | Most entries in the zip | `5000` | 5,000 | `archive_too_many_entries` |
| **`IMPORT_USER_DAILY_BYTES`** | File bytes one user may import in a rolling 24 hours; `0` turns it off | `1073741824` (1 GiB) | — | `import_daily_limit` |

The hard ceiling is in code: a larger value is read as the ceiling. Fixed in code, not settings:

| Limit | Value | Refused with |
|---|---|---|
| One file | `MAX_UPLOAD_SIZE_BYTES` (10 MB by default) | `archive_file_too_large` |
| All files, uncompressed, counted while reading | 1 GiB | `archive_uncompressed_too_large` |
| Compression ratio of any entry | 100:1 | `archive_compression_ratio` |
| `board.json` | 64 MiB | `archive_board_json_too_large` |
| Archive imports running at once, per site | 2 | `429 import_busy`, with `Retry-After: 60` |

Also refused: a symlink, encrypted, duplicate or unexpected entry (`archive_unsafe_entry`), a file whose SHA-256 does not match the manifest (`archive_checksum_mismatch`), a missing or unreadable `board.json` or `manifest.json`, or a newer `format_version` (`archive_invalid`), and a file the upload type check refuses (`archive_file_refused`). The [attachment limits](#attachment-limits) per card, per board and per site apply to the whole archive, with their own codes, before any file is written. Files written by an import that then fails are removed in the same request.

- **Memory and disk:** an import keeps each checked file until it is stored. At most 32 MiB of one import's files stay in memory (8 MiB for any one file); the rest go to temporary files on the backend's disk, so allow `IMPORT_ARCHIVE_MAX_BYTES` of temporary space per running import. Export with files is streamed and never holds the archive in memory.
- **Inline images:** one import cleans a bounded amount of inline image data (2,000,000 parsing steps, fixed in code). Images past the limit are imported as ordinary attachments with their bytes unchanged and counted in the import's warning; the import is not refused.
    - A screenshot takes tens to a few hundred steps and a photo about one step per 256 bytes of image data (a 5 MB photo about 20,000), so a full archive of ordinary photos (about a million steps for 256 MiB) stays below the limit.
    - The daily allowance counts the bytes stored, after cleaning.
- Helm: `backend.settings.importArchiveMaxBytes`, `importArchiveMaxEntries`, `importUserDailyBytes`.
- **Proxies:** the bundled nginx (Compose) allows `266M` on `/api/v1/boards/import/` only; every other path keeps `35M`. Helm derives the import path's limit (frontend nginx and the ingress `proxy-body-size`) from `importArchiveMaxBytes` plus 10 MB. Your own proxy must allow `IMPORT_ARCHIVE_MAX_BYTES` plus 10 MB on that path, and wait long enough: the bundled nginx allows 300 seconds there.
- **Export with files** is capped at the smaller of 1 GiB and `IMPORT_ARCHIVE_MAX_BYTES`, so it can always be imported again; over the cap it is refused with `export_too_large`, never truncated. It has its own rate limit (`board_export_files`, 5 per hour per user).

## Attachment limits

<span class="vb-version" title="Added in 1.3">1.3+</span>

Card attachments are capped per file, per card and per user, and optionally per board and per site.

| Variable | Description | Default |
|---|---|---|
| `MAX_UPLOAD_SIZE_BYTES` | Largest single attachment, **in bytes** | `10485760` (10 MB) |
| `ATTACHMENT_MAX_PER_CARD` | Most attachments one card may hold | `100` |
| `ATTACHMENT_MAX_BYTES_PER_CARD` | Most attachment bytes one card may hold | `1073741824` (1 GiB) |
| `ATTACHMENT_MAX_BYTES_PER_BOARD` | Most attachment bytes one board may store | `0` (no limit) |
| `ATTACHMENT_MAX_BYTES_PER_INSTANCE` | Most attachment bytes the whole site may store | `0` (no limit) |
| `ATTACHMENT_THROTTLE_UPLOAD_RATE` | Attachment uploads per user | `120/hour` |
| `REFERENCE_MAX_PER_CARD` | Most links one card may hold in its Links and files list | `100` |

**Yes, but:**

- **`MAX_UPLOAD_SIZE_BYTES`:** a native board import accepts the larger of this and `IMPORT_MAX_SIZE_BYTES` (1.3+; before 1.3 this alone capped it), see [Import limits](#import-limits). Helm: `backend.settings.maxUploadSizeBytes`.
- **`ATTACHMENT_MAX_PER_CARD`:** `0` = no limit. Helm: `backend.settings.attachmentMaxPerCard`.
- **`ATTACHMENT_MAX_BYTES_PER_CARD`:** counts the file being uploaded. `0` = no limit. Helm: `backend.settings.attachmentMaxBytesPerCard`.
- **`ATTACHMENT_MAX_BYTES_PER_BOARD`, `ATTACHMENT_MAX_BYTES_PER_INSTANCE`:** see [Storage budgets](#storage-budgets). Helm: `backend.settings.attachmentMaxBytesPerBoard`, `attachmentMaxBytesPerInstance`.
- **`REFERENCE_MAX_PER_CARD`:** <span class="vb-version" title="Added in 1.3">1.3+</span> counts links (`references`) only; files count against `ATTACHMENT_MAX_PER_CARD`.
    - It is checked under the card's row lock, so two people adding at once cannot pass it.
    - Over the cap, adding a link returns `400` with `code: "reference_quota_exceeded"`.
    - `0` = no limit; a negative value refuses to start.
    - Set it as an environment variable (no dedicated Helm key yet).
- **`ATTACHMENT_THROTTLE_UPLOAD_RATE`:** written `<n>/<second|minute|hour|day>`; anything else refuses to start. Empty = the default.
    - It counts on top of the general per-user API limit, and listing attachments is not counted.
    - It applies in development (`DEBUG`) too, where the default is otherwise `9999/hour`.
    - Helm: `backend.settings.attachmentUploadRate`.

**How it works:**

- An upload that would break a per-card quota gets `400` with `"code": "attachment_quota_exceeded"` and nothing is stored. An upload over the rate limit gets `429` with a `Retry-After` header.
- The defaults are chosen so an existing install keeps working: few cards hold anywhere near 100 files. At the default 10 MB file size the count quota is reached before the byte quota, which starts to matter when you raise `MAX_UPLOAD_SIZE_BYTES`.
- Plain-text and CSV uploads are scanned in full for HTML markup before they are stored, so raising `MAX_UPLOAD_SIZE_BYTES` far beyond the default also lengthens each such upload request.
- Lowering a quota never deletes anything. A card already over it keeps its attachments and accepts new ones only once it is back under the quota.
- <span class="vb-version" title="Added in 1.3">1.3+</span> A JPEG, PNG, WebP or GIF image put inline in a comment (or uploaded inline for a description through the API) is stored without its location and camera metadata (Exif, XMP, IPTC, PNG text chunks).

    The same applies to such an image brought in by [importing with files](../features/export-import.md#import); one that cannot be handled this way is imported as an ordinary attachment. The image data itself is not decoded.

    **What each format keeps:**

    | Format | Kept | Removed |
    |---|---|---|
    | JPEG | image data, headers and the tables its scans use, plus JFIF, ICC profile and Adobe segments | everything else |
    | PNG and WebP | only the chunks needed to render the image | unknown or private chunks, and spare copies |
    | GIF | image data, standard 4-byte graphic control extensions, the `NETSCAPE2.0` and `ANIMEXTS1.0` looping extensions | every other extension (comment, application, plain text, unknown, or an oversized graphic control extension) |

    - In a JPEG, a JFIF, ICC profile or Adobe segment that does not match its specified length is dropped, and a JFIF thumbnail is removed.
    - A JPEG with a malformed frame header, scan header or table is refused.
    - Kept PNG and WebP chunks are also held to their specified lengths: an image with a wrong length in a chunk it cannot be shown without is refused, and any other wrong chunk is dropped.

    **What is refused:**

    - A file that is not one of those four image types cannot be uploaded inline at all (`400`, `"code": "inline_image_rejected"`); add it under Links and files instead.
    - An image over 40 megapixels is refused with `400` `"code": "inline_image_rejected"`. The cap is fixed, not a setting.
    - An image the server cannot read well enough to remove that metadata is refused the same way rather than stored with it.
    - So is an inline upload whose file name has an image extension but whose declared type is not the matching image type (`photo.jpg` sent as `text/plain`).

    **Memory:** removing the metadata holds the image in memory, so an inline upload peaks at about three to four times its file size (40 MiB for a 10 MiB upload) while it is processed. Size the API workers' memory for `MAX_UPLOAD_SIZE` times your concurrent uploads accordingly.

    Files added under Links and files are stored unchanged, and are never shown inline: an image in a description or comment can only show a file uploaded there.
- Comments and checklist items have their own per-card caps; see [Comment and checklist limits](#comment-and-checklist-limits).
- The quota is checked while the card row is locked, so two uploads racing for a card's last slot cannot both succeed.

**Yes, but:** the per-card quotas bound one card. A user can still spread uploads over many cards, which is what the rate limit and the storage budgets below bound: at the default rate one account can add at most about 1.2 GB an hour.

Size the media volume, or lower the rate, with that in mind. Turning uploads off entirely is in **Site admin → General**.

### Storage budgets

<span class="vb-version" title="Added in 1.3">1.3+</span>

`ATTACHMENT_MAX_BYTES_PER_BOARD` caps the attachment bytes stored on one board, across all its cards. `ATTACHMENT_MAX_BYTES_PER_INSTANCE` caps the attachment bytes stored on the whole site. Both are off (`0`) by default, so upgrading changes nothing until you set them.

**How it works:**

- An upload that would take the board over its budget gets `400` with `"code": "board_storage_quota_exceeded"`; one that would take the site over its budget gets `400` with `"code": "instance_storage_quota_exceeded"`. Nothing is stored. The message names the limit, never how much is stored, so a board member does not learn how much the rest of the site holds.
- The per-card quotas are checked first, then the board budget, then the site budget.
- Every file on the board's cards counts, archived cards included, because they still take up storage. A file attached to several cards counts once for each card, including when a board [import with files](../features/export-import.md) stores one shared copy of it. Deleting attachments makes room. Lowering a budget never deletes anything; a board or site over it accepts new uploads once it is back under.
- The budget is checked while a lock for the board (and one for the site, when that budget is set) is held, so two uploads to different cards cannot both take the last bytes.
    - With the site budget set, uploads across the site are stored one at a time: each waits until the one before it has written its file to storage and committed.
    - The check sums every attachment on the site, which takes longer as the number of attachments grows.
    - At the default 10 MB file size on local storage this costs little. On slow object storage, with large files or many people uploading at once, uploads queue behind each other.
    - That is why the site budget is off by default; on a busy site prefer board budgets, which only queue uploads to the same board.
    - A board import with files writes all its files first and holds the site lock from its final check until COMMIT (the new board's health pass, response and `board.created` event run in that window), not while it writes its files, so a large import does not hold up uploads while it stores files (since 1.3, #3355). An import refused at that check removes the files it wrote.
- `0` = no limit; a negative value refuses to start.

**What counts:** only attachment (file) bytes. Comments, descriptions and checklist items are not counted.

Each is capped in length (a comment at 10,000 characters, a description at 50,000) and in number per card (see [Comment and checklist limits](#comment-and-checklist-limits)), so a card's text is bounded, though not small: at the defaults 1,000 comments of 10,000 characters is at least 10 MB of ASCII and up to about 40 MB of UTF-8, plus a description of up to 50,000 characters. A card's files may reach the 1 GiB per-card quota, so files dominate and are what fill a volume.

**Sizing:** set the site budget below the media volume's free space, leaving room for backups and for growth until you next resize. Set a board budget when one team's boards should not be able to use the whole budget.

## Analytics limits

<span class="vb-version" title="Added in 1.3">1.3+</span>

Every Analytics request (the Summary tab, the dwell time heatmap, each `metrics/*` chart and the MCP flow tools) replays the board's card history in the server process. Three settings bound that work.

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
- **MCP results:** the MCP server library encodes a tool's result itself, after the tool has returned and given its slot back. Visiban keeps it that way: encoding inside the slot would be extra work on top of the library's own, not instead of it. The results are small: at most 100 cards for `aging_cards` and `needs_attention`, and for `board_flow_metrics` at most a year of weekly counts plus totals per column, swimlane and blocked reason.
- **Connection poolers:** the `statement_timeout` is a per-session setting, so behind a pooler use session pooling (PgBouncer `pool_mode = session`), not transaction pooling. The deadline checks between queries and row reads apply either way.

### Sizing analytics for your pod

One Analytics request's memory grows with the movement rows it holds, so the size limit is what bounds it. Size a pod so that:

```
baseline memory + ANALYTICS_MAX_CONCURRENT × (one request's peak at ANALYTICS_MAX_MOVEMENTS) < the pod's memory limit
```

- **Two server processes by default:** since 1.3 the bundled proxies send board analytics to a second `daphne` process, the [analytics process](configuration.md#analytics-process) (Compose: the `backend-analytics` service; Helm: the `analytics` container in the backend pod, with its own memory limit). The limits are counted in each process, not across them.
    - Apply the formula to the analytics process on its own: it serves the REST analytics requests, so its baseline plus `ANALYTICS_MAX_CONCURRENT` requests must fit its own limit (Helm: `backend.analyticsProcess.resources`).
    - The main process still serves the MCP analytics tools, which take slots from its own counter. So in the worst case a pod computes `2 × ANALYTICS_MAX_CONCURRENT` analytics requests at once, one set in each process, and one user can have `2` requests in flight in each.
    - With the analytics process turned off, or behind a proxy that does not carry its route, everything runs in one process and the formula applies to it as before.
    - Replicas each get their own pod, so they need no change to the formula.

- **Streamed rows:** rows a pass reads one card at a time and drops are not held, and are meant to cost CPU time rather than memory. They are bounded by the fixed ceiling of four times `ANALYTICS_MAX_MOVEMENTS`, so even a runaway pass ends. Do not read that as a guarantee that such a pass uses little memory: on a board with years of history, the cumulative-flow `?date=` drill-down, a streamed pass, peaked far above the estimate below.
- **Counting:** the main movement-history load is counted first, with a bounded count, so a request whose history is over the limit is refused up front, before it reads that history. Some later steps of a request are still counted as their rows are read, so such a request can be refused part-way through, once it has read up to the limit, and holds its slot until then.
- **Rough estimate:** the defaults are a starting point for the chart's default `1Gi` memory and `500m` CPU limits, to be tuned for each deployment. At that size `ANALYTICS_MAX_CONCURRENT=1` leaves headroom for the rest of the process's work under the memory limit.
    - Measured on a board with about a year of history (about 2,400 active cards and 125,000 movements), the analytics process peaked at 163-166 MB with 1 to 8 Overviews opened at once at `ANALYTICS_MAX_CONCURRENT=1`, while the main process stayed at about 120 MB ([Analytics process](configuration.md#analytics-process)).
    - That is one board shape on one runner, not a figure for your data: a longer range or an older board holds more, and a single chart less.
- **Measure first:** measure your own peak (the `analytics.replay` log line reports each request's `movements` held and `streamed`) before raising either setting.

**Yes, but:** that estimate does not hold for a board with years of history. A `512Mi` limit is too small for a board of that age. See [Backend memory and CPU sizing](sizing.md#backend-memory-and-cpu-sizing).

On a board with 11,990 active and 143,880 archived cards (about 3 years), one cumulative-flow `?date=` drill-down (218,843 streamed rows) peaked at 676-720 MB of process memory, with `ANALYTICS_MAX_CONCURRENT=1` and the default `ANALYTICS_MAX_MOVEMENTS`. That was measured before 1.3 cut what one drill-down holds; it has not been measured again on that runner.

!!! warning "Leave headroom above the high-water mark"
    The baseline in the formula is not only idle memory: `daphne` keeps its high-water mark after a burst of Analytics requests, so a process that has already served one heavy request starts the next one higher. Leave headroom above that, not just above idle. See [Backend memory and CPU sizing](sizing.md#backend-memory-and-cpu-sizing) for the measured peaks, the suggested memory tiers and the restart options.

**When to raise each:**

- **`ANALYTICS_MAX_MOVEMENTS`:** when a board's Analytics page says the board has more history than the server is set up to analyze. Raise the pod's memory limit with it, using the tiers in [Backend memory and CPU sizing](sizing.md#backend-memory-and-cpu-sizing).
- **`ANALYTICS_MAX_CONCURRENT`:** only with more CPU and memory per pod. Analytics is CPU-bound, so two requests at once in one process take about twice as long each. A request waiting for a slot uses a database connection, so with connection pooling on keep `ANALYTICS_MAX_CONCURRENT` + 4 (the waiting requests) well under `DATABASE_POOL_MAX_SIZE`.

**Watch out:** the slot count bounds how much analytics work and memory a process takes on at once. It does not guarantee how fast the rest of the server answers while a request is running: analytics shares the process's CPU with everything else, so other requests can still slow down during a long replay.

**What the page sends:**

- Opening the Analytics page sends one request, `metrics/overview/`. The heatmap's `analytics/` request is sent only when the How work flows Table view opens (after the overview has answered) or Export CSV is clicked.
- An export can overlap another of the page's requests, such as the Table view's, and then the later one waits for a slot. A request that waits more than 8 seconds for a slot is refused and retried once by the web app after `Retry-After`.
- A "busy" message therefore means something else held the slot beyond that wait: an export, a request of yours in another tab, or another user's.
- On boards whose Analytics takes longer than that, or when several people or tabs open Analytics at once, expect a "busy" message, and raise `ANALYTICS_MAX_CONCURRENT` together with the pod's CPU and memory.

### The analytics log line

Each Analytics computation (REST or MCP), served or refused by these limits, writes one line to the console of the process that ran it, from the `boards.services.analytics_admission` logger.

- With the [analytics process](configuration.md#analytics-process) on (the default), REST lines come from that process: `docker compose -f docker-compose.prod.yml logs backend-analytics` on Compose, `kubectl logs <backend pod> -c analytics` on Helm.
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

## Comment and checklist limits

<span class="vb-version" title="Added in 1.3">1.3+</span>

One card's comments and checklist items are capped, so a single member (or a leaked API token) cannot grow one card without bound, and with it the card detail response and every change-feed event that copies the card.

| Variable | Description | Default |
|---|---|---|
| `COMMENT_MAX_PER_CARD` | Most comments one card may hold | `1000` |
| `CHECKLIST_MAX_ITEMS_PER_CARD` | Most checklist items one card may hold | `500` |

**Yes, but:**

- **Both:** `0` = no limit. A negative value refuses to start.
- **Helm:** `backend.settings.commentMaxPerCard` and `backend.settings.checklistMaxItemsPerCard`.

**How it works:**

- A comment or checklist item past its cap gets `400` with `"code": "comment_quota_exceeded"` or `"code": "checklist_quota_exceeded"` and a readable `detail`, which the card detail panel shows; nothing is stored.
- The defaults are far above normal use, so an existing install keeps working.
- Lowering a cap never deletes anything. A card already over it keeps its rows and accepts new ones only once it is back under the cap.
- The count is checked while the card row is locked, so two creates racing for a card's last slot cannot both succeed.
- Board import (Visiban JSON and Trello) is not capped: it fills a board it is creating, bounded by the import size limit.
- Django admin adds of comments and checklist items are not capped (site admins only).
- There is no per-board or instance-wide byte budget for comments, checklist items or descriptions.

## Card link write limit

<span class="vb-version" title="Added in 1.3">1.3+</span>

Linking a card to a parent on another board, adding a child card to a parent (**Add child**), and removing a link from either end share a per-user rate limit.

**Why it matters:** Each link write records history on two cards and notifies two boards, which the general per-user API limit alone does not bound tightly enough.

| Variable | Description | Default |
|---|---|---|
| `CARD_LINK_THROTTLE_WRITE_RATE` | Card link writes per user | `300/hour` |

**Yes, but:**

- It counts link, Add child, child-side unlink and parent-side unlink together, written `<n>/<second|minute|hour|day>`; anything else refuses to start.
- It counts on top of the general per-user API limit; reading a card's children is not counted.
- Empty = the default. It applies in development (`DEBUG`) too, where the default is otherwise `9999/hour`.
- Helm: `backend.settings.cardLinkWriteRate`.

A write over the limit gets `429` with a `Retry-After` header and changes nothing. 300 an hour fills a parent to its 100-child cap three times over, so the default only refuses scripted churn.

## Webhooks

<span class="vb-version" title="Added in 1.3">1.3+</span>

[Outbound webhooks](../features/webhooks.md) are off until `WEBHOOKS_ENABLED=true`, and nothing is delivered until the dispatcher runs: the Compose `webhooks` profile, the Helm `webhooks.dispatcher.enabled` Deployment, or `manage.py dispatch_webhooks` from host cron.

!!! warning "Not available in demo mode"
    `WEBHOOKS_ENABLED` together with `DEMO_MODE` is a startup error (`webhooks.E001`).

| Variable | Default | Description |
|---|---|---|
| `WEBHOOKS_ENABLED` | `false` | Turns the feature on |
| `WEBHOOK_ALLOWED_PRIVATE_TARGETS` | empty | Private destinations webhooks may reach |
| `WEBHOOK_EGRESS_PROXY` | empty | Explicit HTTP proxy every delivery tunnels through |
| `WEBHOOK_CONNECT_TIMEOUT_SECONDS` | `3` | Connect timeout per delivery |
| `WEBHOOK_TIMEOUT_SECONDS` | `10` | Overall timeout per delivery, connect included |
| `WEBHOOK_MAX_PER_BOARD` | `10` | Webhooks per board |
| `WEBHOOK_MAX_PER_USER` | `25` | Webhooks owned by one account, across boards |
| `WEBHOOK_MAX_TOTAL` | `1000` | Webhooks on the server |
| `WEBHOOK_MAX_EVENTS_PER_RUN` | `100` | Events read for one webhook in one dispatcher run |
| `WEBHOOK_RUN_BUDGET_SECONDS` | `50` | Wall-clock budget of one dispatcher run |
| `WEBHOOK_SUBSCRIPTION_BUDGET_SECONDS` | `15` | Longest one webhook keeps the dispatcher in one turn |
| `WEBHOOK_BACKOFF_BASE_SECONDS` | `30` | First retry delay after a failure |
| `WEBHOOK_BACKOFF_MAX_SECONDS` | `3600` | Longest retry delay |
| `WEBHOOK_DISABLE_AFTER_FAILURES` | `20` | Consecutive failures that turn a webhook off |
| `WEBHOOK_DISABLE_AFTER_HOURS` | `24` | Hours of continuous failure that turn a webhook off |
| `WEBHOOK_REFUSAL_FLOOR_SECONDS` | `WEBHOOK_CONNECT_TIMEOUT_SECONDS` | Minimum time a refused address takes at save |
| `WEBHOOK_SETTLE_SECONDS` | `10` | Events younger than this wait for the next run |
| `WEBHOOK_DISPATCHER_STALE_SECONDS` | `300` | Silence after which the board's Webhooks tab warns its admins |
| `WEBHOOK_HOST_MAX_PER_MINUTE` | `120` | Deliveries to one destination host per minute |
| `WEBHOOK_HOST_MAX_CONCURRENCY` | `2` | Deliveries to one destination host in flight at once |
| `WEBHOOK_LOG_LEVEL` | `INFO` | Level of the `webhooks` logger |

**Yes, but:**

- **`WEBHOOKS_ENABLED`:** Helm `backend.settings.webhooksEnabled`.
- **`WEBHOOK_ALLOWED_PRIVATE_TARGETS`:** see [Private destinations](#private-destinations).
- **`WEBHOOK_EGRESS_PROXY`:** `http://host:port`; empty delivers directly, and `HTTPS_PROXY` is never read for webhooks. A malformed value stops startup.
    - Helm: `backend.settings.webhookEgressProxy`. See [Webhooks: through an egress proxy](../features/webhooks.md#through-an-egress-proxy).
- **`WEBHOOK_RUN_BUDGET_SECONDS`:** keep it below the run interval for cron.
- **`WEBHOOK_SUBSCRIPTION_BUDGET_SECONDS`:** the dispatcher sends one request at a time, so this bounds how long a slow receiver delays the others. The request already in flight is finished (up to `WEBHOOK_TIMEOUT_SECONDS`), and at least one event is attempted per turn. Once every due webhook has had a turn, one that was cut short gets further turns while the run has time left (still at most `WEBHOOK_MAX_EVENTS_PER_RUN` events per run). `0` turns the cap off.
- **`WEBHOOK_BACKOFF_BASE_SECONDS`:** the delay doubles per consecutive failure.
- **`WEBHOOK_REFUSAL_FLOOR_SECONDS`:** every "can't send to this address" refusal at save time takes at least this long, so its timing does not reveal which address rule matched. Lowering it trades that for a faster answer.
- **`WEBHOOK_SETTLE_SECONDS`:** the dispatcher never skips an event whose transaction commits late, whatever this value is; the window only delays delivery.
- **`WEBHOOK_HOST_MAX_PER_MINUTE`:** counted across every board's webhooks and every dispatcher (in the shared cache; per process without one).
    - The budget is per destination host and shared by every board on the instance, so a hosted receiver that many boards use (Slack, a SaaS automation service) gets 120 a minute in total, not 120 per board; raise this value for such a receiver.
    - A webhook whose host is at the limit waits for a later run, taking turns with the other webhooks waiting on that host; it is not a failure.
    - `0` turns the limit off. Helm: `backend.settings.webhookHostMaxPerMinute`.
- **`WEBHOOK_HOST_MAX_CONCURRENCY`:** counted across dispatchers. `0` turns the limit off.
    - One dispatcher sends one at a time, so this binds only with several (Helm replicas, a loop beside a cron).
    - Helm: `backend.settings.webhookHostMaxConcurrency`.
- **`WEBHOOK_LOG_LEVEL`:** the logger covers dispatcher runs and delivery failures. It logs ids and fixed codes only, never an address or secret.

**API throttles:** two scopes bound the endpoints that resolve or contact a destination, per user: `webhook_config` (create, URL change, rotate) at 30/hour and `webhook_test` at 10/hour.

### Private destinations

`WEBHOOK_ALLOWED_PRIVATE_TARGETS` takes comma-separated exact hostnames, IPs or CIDRs of private destinations webhooks may reach. Helm: `backend.settings.webhookAllowedPrivateTargets`. See [Private and LAN destinations](../features/webhooks.md#private-and-lan-destinations).

- Hostname and CIDR entries admit RFC 1918, CGNAT and IPv6 unique-local addresses.
- Loopback, link-local and cloud-metadata addresses need an exact single-address entry (`127.0.0.1`, `::1/128`).
- `http://` and ports below 1024 other than 443 are allowed only for these destinations.
- A `/0`, a public range or a reserved address is a startup error (`webhooks.E002`).

!!! warning "The Helm egress policy needs the destination too"
    With the Helm dispatcher egress policy on, add each private destination to `webhooks.dispatcher.networkPolicy.allowedCIDRs` as well, or the network policy still blocks it. See [Dispatcher egress policy](../features/webhooks.md#dispatcher-egress-policy-kubernetes).
