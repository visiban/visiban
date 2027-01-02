# Import limits

Size and count limits for board imports. Other limits are linked from [Set upload, analytics and rate limits](limits.md).

## Import limits

| Variable | Description | Default |
|---|---|---|
| **`IMPORT_MAX_SIZE_BYTES` <span class="vb-version" title="Added in 1.2">1.2+</span>** | Largest import file, **in bytes**: a Trello JSON export and, since 1.3, a native Visiban JSON or CSV import | `26214400` (25 MB) |

**Yes, but:**

- It applies to the [Trello import wizard](../features/trello-import.md). Oversized uploads get `413`.
- Since 1.3 it also applies to [native board imports](../features/export-import.md), which accept the **larger** of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES` (25 MB by default). Oversized files get `400` with code `file_too_large`. An install that raised `MAX_UPLOAD_SIZE_BYTES` keeps that higher limit for native imports.
- The import dialog reads the native limit from the server (`board_import_max_bytes` on [`GET /api/v1/auth/site-config/`](../api/auth-registration.md#get-apiv1authsite-config)), states it, and refuses a larger file before uploading it.
- Helm: `backend.settings.importMaxSizeBytes`.
- Deprecated alias: `VISIBAN_IMPORT_MAX_SIZE` (see [Deprecated names](configuration-env-vars.md#deprecated-environment-variable-names)).

**Per-import count limits.** Besides the byte limits, every import is capped by count. These are fixed in code, not settings; a file over any of them is refused with `400` and code `limit_exceeded`, and the message names the limit.

| Import | Cards | Columns / lists | Swimlanes | Rows written | File size |
|---|---|---|---|---|---|
| Native JSON | 5,000 | 50 | 100 | 50,000 | Larger of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES` (25 MB) |
| Group export file (1.3+) | 5,000 on each board, 20 boards | 50 on each board | 100 on each board | 50,000 across the file | As native JSON |
| Native CSV | 5,000 rows | 50 | 100 | 50,000 (1.3+) | Larger of `IMPORT_MAX_SIZE_BYTES` and `MAX_UPLOAD_SIZE_BYTES` (25 MB) |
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
- For a native JSON export with typical history (about 5.5 KB and 17.5 rows per card) the 50,000-row limit is reached first, at about 2,850 cards; the 25 MB file holds about 4,700 such cards.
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
| **`IMPORT_ARCHIVE_MAX_ENTRIES`** | Most entries in the zip. It also bounds the zip's list of entries (its central directory), checked before the zip is opened: 400 bytes per allowed entry, and never less than 64 KiB | `5000` | 5,000 | `archive_too_many_entries` |
| **`IMPORT_USER_DAILY_BYTES`** | File bytes one user may import in a rolling 24 hours; `0` turns it off | `1073741824` (1 GiB) | — | `import_daily_limit` |

The hard ceiling is in code: a larger value is read as the ceiling. Fixed in code, not settings:

| Limit | Value | Refused with |
|---|---|---|
| One file | `MAX_UPLOAD_SIZE_BYTES` (10 MB by default) | `archive_file_too_large` |
| All files, uncompressed, counted while reading | 1 GiB | `archive_uncompressed_too_large` |
| Compression ratio of any entry | 100:1 | `archive_compression_ratio` |
| `board.json` | 64 MiB | `archive_board_json_too_large` |
| Archive imports running at once, per site | 2 | `429 import_busy`, with `Retry-After: 60` |

Also refused: a symlink, encrypted, duplicate or unexpected entry (`archive_unsafe_entry`), a file whose SHA-256 does not match the manifest (`archive_checksum_mismatch`), a missing or unreadable `board.json` or `manifest.json`, or a newer `format_version` (`archive_invalid`), and a file the upload type check refuses (`archive_file_refused`). The [attachment limits](limits-attachments.md#attachment-limits) per card, per board and per site apply to the whole archive, with their own codes, before any file is written. Files written by an import that then fails are removed in the same request.

- **Memory and disk:** an import keeps each checked file until it is stored. At most 32 MiB of one import's files stay in memory (8 MiB for any one file); the rest go to temporary files on the backend's disk. The request body, the uploaded `.zip` and the checked files, which count at their uncompressed size, are each on disk while it runs: allow twice `IMPORT_ARCHIVE_MAX_BYTES` plus 1 GiB per running import. That is about 1.5 GiB with the defaults, and 3 GiB for the two that may run at once. Export with files is streamed and never holds the archive in memory. A larger JSON export, with or without files, is written to a temporary file of its own size, removed when the export ends. In the production Docker Compose file these files are on the `upload-tmp` volume, on the host's disk. There is nothing to back up in it. On Helm they are in the backend pod's `/tmp`, on the node's disk.
- **Inline images:** one import cleans a bounded amount of inline image data (2,000,000 parsing steps, fixed in code). Images past the limit are imported as ordinary attachments with their bytes unchanged and counted in the import's warning; the import is not refused.
    - A screenshot takes tens to a few hundred steps and a photo about one step per 256 bytes of image data (a 5 MB photo about 20,000), so a full archive of ordinary photos (about a million steps for 256 MiB) stays below the limit.
    - The daily allowance counts the bytes stored, after cleaning.
- Helm: `backend.settings.importArchiveMaxBytes`, `importArchiveMaxEntries`, `importUserDailyBytes`.
- **Proxies:** the bundled nginx (Compose) allows `266M` on `/api/v1/boards/import/` only; other `/api/` paths keep `35M` (see Large request bodies below). Helm derives the import path's limit (frontend nginx and the ingress `proxy-body-size`) from `importArchiveMaxBytes` plus 10 MB. Your own proxy must allow `IMPORT_ARCHIVE_MAX_BYTES` plus 10 MB on that path, and wait long enough: the bundled nginx allows 300 seconds there.
- **Export with files** is capped at the smaller of 1 GiB and `IMPORT_ARCHIVE_MAX_BYTES`, so it can always be imported again; over the cap it is refused with `export_too_large`, never truncated. It has its own rate limit (`board_export_files`, 5 per hour per user).

## Large request bodies

*(Added in 1.3)* nginx stores a request body before it passes it on, so the bundled configs limit what a caller who isn't signed in can send.

| Request | Largest body |
|---|---|
| Under `/api/`, not signed in | Just under 1 MB, with a declared length |
| Under `/api/`, signed in with a session or a token | `35M`; `266M` on `/api/v1/boards/import/` |
| `/accounts/`, `/mcp`, `/media/`, `/static/`, `/ws/`, and the board analytics routes under `/api/` (on Helm, only while `backend.analyticsProcess.enabled` is on, the default) | `1M` |

One account can have this many bodies of 1 MB or more, or of undeclared length, in transit at once. One more gets a `429` from nginx, without a JSON body; send it again when another has finished.

| Request | At once per account |
|---|---|
| `/api/v1/boards/import/` | 2 |
| Everything else under `/api/`, such as attachment uploads | 10 |

The limits count the account, whatever session, token or address it uses, so people behind one address don't share them. On Helm each frontend pod counts for itself.

**How it works:** for a body of 1 MB or more, or a chunked one, nginx first asks `GET /api/v1/auth/me/` with the caller's cookie or token. Smaller requests cost no extra call.

- **Backend unavailable:** if the backend can't answer that question, for example during a restart, the large request gets a `500`. Send it again.
- **Who is counted:** the answer carries the account's id in an `X-Visiban-Account` header. If a backend answers without it, as 1.2 does, those requests share one limit until it is upgraded.
- **Extensions:** an endpoint under `/api/` with its own kind of credentials can't receive a large or chunked body through the bundled nginx. Give its path its own `location`.

**Temporary space:** bodies and large responses in transit share one directory. With the default limits, the bodies counted under [Large request bodies](#large-request-bodies) can hold at most 882 MB per account (2 imports x 266 MB + 10 uploads x 35 MB), on Helm in each frontend pod. Smaller bodies are not counted. Several accounts together can hold more, so size the space for the number of people importing.

- **Compose:** it is in memory, limited by `NGINX_TEMP_SIZE` (default `25%` of the host's RAM). Keep it above 266 MB for each import you expect at the same time. An export waiting for a slow download uses it too, and one with files can be up to 1 GiB, so leave room for the largest export you expect. When it is full, uploads fail with a `500` and large downloads can be cut short until space is free.
- **Helm:** it is on the node's disk, limited by `frontend.cacheSizeLimit` (default `4Gi`). It holds large downloads too, so size it for the largest export. Kubernetes replaces a frontend pod that goes over it.

**Your own proxy or ingress controller** stores bodies too, before the bundled nginx sees them. To pass them straight on, turn its request buffering off: `proxy_request_buffering off` in nginx, or this annotation for ingress-nginx:

```yaml
ingress:
  annotations:
    nginx.ingress.kubernetes.io/proxy-request-buffering: "off"
```

**No per-address limit is set.** Behind another proxy, every visitor reaches the bundled nginx from the same address, so such a limit would apply to the whole site. Set one on the outermost proxy, which sees the real addresses.
