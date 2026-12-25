# Attachment limits

Upload sizes, per-card quotas and storage budgets. Other limits are linked from [Set upload, analytics and rate limits](limits.md).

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

- **`MAX_UPLOAD_SIZE_BYTES`:** a native board import accepts the larger of this and `IMPORT_MAX_SIZE_BYTES` (1.3+; before 1.3 this alone capped it), see [Import limits](limits-import.md#import-limits). Helm: `backend.settings.maxUploadSizeBytes`.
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
- Comments and checklist items have their own per-card caps; see [Comment and checklist limits](limits.md#comment-and-checklist-limits).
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

Each is capped in length (a comment at 10,000 characters, a description at 50,000) and in number per card (see [Comment and checklist limits](limits.md#comment-and-checklist-limits)), so a card's text is bounded, though not small: at the defaults 1,000 comments of 10,000 characters is at least 10 MB of ASCII and up to about 40 MB of UTF-8, plus a description of up to 50,000 characters. A card's files may reach the 1 GiB per-card quota, so files dominate and are what fill a volume.

**Sizing:** set the site budget below the media volume's free space, leaving room for backups and for growth until you next resize. Set a board budget when one team's boards should not be able to use the whole budget.
