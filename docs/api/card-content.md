# Comments, files, checklists, and links

Add comments, attachments, checklist items, and links to a card.

**Why it matters:** the context for a piece of work stays on its card instead of in chat or email.

## Comments

### `GET /api/v1/boards/{board_id}/cards/{id}/comments/`
List comments, oldest first. Requires any board role (viewer and above). Since 1.3, accepts `limit`/`offset` and sends `X-Total-Count`/`X-Truncated`; see [Paging a card's history lists](card-history.md#paging-a-cards-history-lists).

| Field | Type | Description |
|---|---|---|
| `id` | integer | |
| `author` | object \| `null` | User who posted the comment, as `{ id, username, display_name, avatar_url }` |
| `body` | string | At most 10,000 characters, rendered as `body_format` says |
| `body_format` | string | *Since 1.3*. `"plain"` or `"markdown"`; see [Rich comments](#rich-comments) |
| `created_at` | string | ISO 8601 timestamp |
| `updated_at` | string | ISO 8601 timestamp |
| `edited_at` | string \| `null` | *Since 1.3*. Read-only. ISO 8601 timestamp of the last [edit](#patch-apiv1boardsboard_idcardsidcommentscomment_id) |
| `imported_from_username` | string \| `null` | *Since 1.2.* Read-only. The author name the import source named |

**Yes, but:**

- **`author`:** `null` if that user has since been deleted. For an imported comment, it is the user who ran the import.
- **`body_format`:**
    - `"plain"` is text with @mentions: every comment written before 1.3 and any comment posted without a format.
    - `"markdown"` is formatting, links, inline images and @mentions. The web app shows these comments, and its comment box posts `"plain"`.
- **`edited_at`:** `null` if the body was never edited.
- **`imported_from_username`:**
    - `null` unless the comment was created by a JSON or Trello board import; then `author` is the importing user.
    - The name is a JSON file's `author` or a Trello member's display name, and `""` when the source named nobody. Comments imported by versions before 1.2 carry `null`. See [Imported history](../features/card-history.md#imported-history).

### `POST /api/v1/boards/{board_id}/cards/{id}/comments/`
Add a comment. **Minimum role: Collaborator.** Returns `404 Not Found` if the card was deleted concurrently, or if it is archived (*since 1.3*); nothing is saved.

**Request** `{ "body": "Looking into this now." }` — returns the new comment, with `imported_from_username: null`. The field is read-only and ignored if sent.

`body_format` is optional (*since 1.3*): omit it and the comment is `"plain"`. Any other value than `"plain"` or `"markdown"` is a `400` on `body_format`.

#### Rich comments

A `"markdown"` body is checked on write (*since 1.3*) and refused with a `400` on `body` when it holds:

- an image whose source is not exactly `attachment:<id>` or `attachment:missing` (`![screenshot](attachment:42)`). The id is a file in the card's [Links and files](#attachments). A write whose id is not a file of this same card uploaded with `source` `description` or `comment` is refused with `400` on `body` (*since 1.3*: a file added under Links and files keeps its metadata, so it is never shown inline). The web app resolves the id only against the same card's files, so a file removed later shows a "Removed image" placeholder;
- a link whose target names a scheme other than `http:`, `https:` or `mailto:` (`attachment:` is not a link target). This covers inline links, including link text that spans lines or holds escaped brackets, and `<scheme:...>` autolinks: `<https://example.com>` is accepted, `<javascript:alert(1)>` is refused;
- a raw HTML tag, comment or declaration outside code. `<script>` or `<div>` in the text is refused; ``List<String>`` in a code span or a fenced code block is code, and a `<` that starts no tag (`a <b`, `x < y`) is text;
- a form the check cannot read with certainty: a reference definition or reference-style link (`[r]: https://...`, at any depth of blockquote or list nesting and after any line ending, a bare carriage return included), nested brackets before a destination, link text over 1,000 characters, or a `](` that belongs to no link or image it can read.

A `"plain"` body is never checked this way: it is shown as text. Mentions are `@username` in either format.

*(Changed in 1.3)* A `.`, `-` or `+` between word characters is part of the username, in comments of either format and in card descriptions: `@ana.lee` mentions `ana.lee`. Punctuation that ends the sentence (`thanks @ana.`) is not part of the name. In a `"markdown"` body, Markdown's backslash escapes are undone first (`@ana\_lee` mentions `ana_lee`).

Webhooks, email notifications and share links carry no comment body, so nothing in them changes. MCP comment tools return `body_format` next to `body`, and inline images there are `attachment:<id>` references, never file URLs.

**Error response (card comment cap reached)** — `400 Bad Request` *(since 1.3)*. A card holds at most `COMMENT_MAX_PER_CARD` comments (default 1000, operator-configurable; see [Comment and checklist limits](../administration/limits.md#comment-and-checklist-limits)). The comment that would go past it is refused and nothing is stored; comments already on the card are kept.

```json
{ "code": "comment_quota_exceeded", "detail": "This card already has the maximum of 1000 comments." }
```

### `PATCH /api/v1/boards/{board_id}/cards/{id}/comments/{comment_id}/`
*Since 1.3*. Edit your own comment. **Minimum role: Collaborator**, and only the comment's author.

The moderator entitlement and the admin role do not extend to editing someone else's comment. Returns `404 Not Found` if the card is archived (*since 1.3*); nothing is saved.

| Field | Type | Required | Description |
|---|---|---|---|
| `body` | string | yes | The new text, at most 10,000 characters, not blank |
| `body_format` | string | no | *Since 1.3*. `"plain"` or `"markdown"` |

**Yes, but:**

- **`body_format`:**
    - Omit it to keep the comment's stored format, so a client that does not know the field never changes how a comment renders.
    - A `"markdown"` result is checked as in [Rich comments](#rich-comments), against the format the comment is stored with when the edit is applied.

```json
{ "body": "Looking into this now. cc @maya" }
```

**Response** `200 OK`, the comment as in the [list](#get-apiv1boardsboard_idcardsidcomments) with `body` replaced and `edited_at` set (for example `"edited_at": "2026-07-02T14:05:11Z"`). A `body` and `body_format` identical to the stored ones are a no-op: the comment is returned as stored, with no history entry, broadcast or notification.

| Status | When |
|---|---|
| `400` | `body` missing, blank or over 10,000 characters; `body_format` not `"plain"` or `"markdown"`; a `"markdown"` body that breaks the [Rich comments](#rich-comments) rules |
| `401` | Not authenticated |
| `403` | A viewer, or not the author: `{"detail": "You can only edit your own comments."}` |
| `404` | No such comment on this card |

An edit writes a `comment_edited` [history](card-history.md#history) entry (no text stored), broadcasts `card.updated`, and notifies only members @mentioned in the new body who were not mentioned before. Card watchers are not re-notified.

### `DELETE /api/v1/boards/{board_id}/cards/{id}/comments/{comment_id}/`
Delete a comment. Writes a `comment_deleted` [history](card-history.md#history) entry (since 1.3; no text stored). **Minimum role: Collaborator.**

- Collaborators may delete only their own comments, regardless of `is_moderator`.
- Members with the `is_moderator` entitlement (or admin role) may delete any comment.
- Returns `404 Not Found` if the card was deleted concurrently; the request has no effect.

---

## Attachments

### `GET /api/v1/boards/{board_id}/cards/{id}/attachments/`
List attachments, newest first. Since 1.3, accepts `limit`/`offset` and sends `X-Total-Count`/`X-Truncated`; see [Paging a card's history lists](card-history.md#paging-a-cards-history-lists).

The upload `201` and the [`PATCH`](#patch-apiv1boardsboard_idcardsidattachmentsattachment_id) `200` return the same object.

| Field | Type | Notes |
|---|---|---|
| `id` | integer | |
| `filename` | string | Sanitized name of the uploaded file |
| `size` | integer | Bytes |
| `url` | string | Absolute download URL (scheme, host and path, built from the request) |
| `uploaded_by` | object \| `null` | `null` if the uploader has since been deleted |
| `uploaded_at` | string | ISO 8601 timestamp |
| `title` | string \| `null` | *Since 1.3.* At most 200 characters. `null` means show `filename` |
| `description` | string | *Since 1.3.* At most 500 characters; `""` when none |
| `pinned_at` | string \| `null` | *Since 1.3.* ISO 8601 time the file was pinned |
| `source` | string | *Since 1.3.* How the file reached the card: `upload`, `paste`, `description` or `comment` |

`title`, `description`, `pinned_at` and `source` are stable in 1.x.

**Yes, but:**

- **`pinned_at`:** `null` when not pinned. The server does not reorder the list by it.
- **`source`:** `upload` is also the value on every earlier file.

```json
[
  {
    "id": 31,
    "filename": "checkout-mock.png",
    "size": 48213,
    "url": "https://your-instance.example.com/media/attachments/checkout-mock.png",
    "uploaded_by": { "id": 3, "username": "jordan", "display_name": "Jordan Lee", "avatar_url": null },
    "uploaded_at": "2026-12-01T09:15:00Z",
    "title": "Checkout mock",
    "description": "Second review round",
    "pinned_at": null,
    "source": "upload"
  }
]
```

To download a file, fetch its `url` with the same `Authorization` header as API requests; attachments are served via the authenticated `/media/<path>` route. JPEG, PNG, GIF and WebP files are sent `inline` with their image type; every other file is sent as `application/octet-stream` with `Content-Disposition: attachment`. Unauthenticated requests return `401 Unauthorized`; users without board membership get `404 Not Found`. Since 1.3, a download answers `503` `storage_unavailable` when [file storage is unavailable](index.md#file-storage-unavailable-503).

**Response headers:** every response from `/media/<path>`, errors included, carries `Cache-Control: private, no-store`, so browsers and proxies keep no copy.

```bash
curl -O -J http://localhost:8000/media/attachments/abc123.pdf \
  -H "Authorization: Token 9944b09199c62bcf9418ad846dd0e4bbdfc6ee4b"
```

### `POST /api/v1/boards/{board_id}/cards/{id}/attachments/`
Upload an attachment (`multipart/form-data`). **Minimum role: Collaborator.**

- **Max size:** 10 MB by default, operator-configurable via the `MAX_UPLOAD_SIZE_BYTES` env var.
- **Quotas (since 1.3):** a card also has a count and byte quota, and uploads have their own rate limit (see the errors below and [Attachment limits](../administration/limits-attachments.md#attachment-limits)).
- Returns `404 Not Found` if the card was deleted concurrently, or if it is archived (*since 1.3*); the request has no effect.
- Returns `503` `storage_unavailable` when [file storage is unavailable](index.md#file-storage-unavailable-503) (*since 1.3*); nothing is stored.

| Form field | Type | Required | Description |
|---|---|---|---|
| `file` | file | yes | The file |
| `title` | string | no | *Since 1.3.* At most 200 characters |
| `description` | string | no | *Since 1.3.* At most 500 characters; default `""` |
| `source` | string | no | *Since 1.3.* `upload` (default), `paste`, `description` or `comment` |

**Yes, but:**

- **`title`:** blank, or equal to the sanitized file name, stores `null`.

An over-long `title` or `description`, or an unknown `source`, is a `400` with field errors (for example `{"source": ["\"email\" is not a valid choice."]}`), and nothing is stored. An upload broadcasts `card.updated` and, since 1.3, writes an `attachment_added` [history entry](#link-and-file-history).

**Allowed file types**

The server validates the declared `Content-Type`, the file name's extension and the file's magic bytes. Uploads with a disallowed type are rejected with `HTTP 400`.

- Since 1.3 the magic bytes must belong to the declared type: a PDF sent as `image/png` is rejected.
- A WebP file must carry `WEBP` after its `RIFF` header.
- Plain-text and CSV uploads are checked for HTML or script markup over the whole file, not only the first 4 KB.
- The extension must match the declared type, ignoring case. A name with no extension is rejected.

| Category | Accepted types | Accepted extensions |
|---|---|---|
| Images | JPEG, PNG, GIF, WebP | `.jpg` `.jpeg` `.jfif`, `.png`, `.gif`, `.webp` |
| Documents | PDF | `.pdf` |
| Office (OOXML) | DOCX, XLSX, PPTX | `.docx`, `.xlsx`, `.pptx` |
| Archives | ZIP | `.zip` |
| Text | Plain text, CSV | `.txt` `.text` `.log`, `.csv` |

**Error response (unsupported type)**

```json
{ "detail": "File type 'application/x-executable' is not allowed. Accepted types: images (JPEG, PNG, GIF, WebP), PDF, Office documents (DOCX, XLSX, PPTX), plain text, CSV, ZIP." }
```

**Error response (extension mismatch)**

```json
{ "detail": "The file name does not match its declared type (text/plain). Expected a name ending in .txt, .text, .log." }
```

**Error response (magic-byte mismatch)**

```json
{ "detail": "File content does not match its declared type (image/png). The file may be corrupt or its type may have been misrepresented." }
```

**Error response (markup in a text file)** — `400 Bad Request`. A `text/plain` or `text/csv` upload containing `<script`, `<svg`, `<!doctype`, `<html` or `<iframe` (any case, anywhere in the file since 1.3).

```json
{ "detail": "File contains HTML/script content and cannot be uploaded as text/plain. Rename it with an appropriate extension or remove the embedded markup." }
```

**Error response (no file provided)** — `400 Bad Request`

```json
{ "detail": "No file provided." }
```

**Error response (file too large)** — `400 Bad Request`

```json
{ "detail": "File too large. Maximum size is 10 MB." }
```

**Error response (card quota reached)** — `400 Bad Request` *(since 1.3)*. A card holds at most `ATTACHMENT_MAX_PER_CARD` files (default 100) and `ATTACHMENT_MAX_BYTES_PER_CARD` bytes (default 1 GiB), both operator-configurable (see [Attachment limits](../administration/limits-attachments.md#attachment-limits)). The upload that would break either is refused and nothing is stored.

Attachments already on the card are kept. Deleting one makes room.

```json
{ "code": "attachment_quota_exceeded", "detail": "This card already has the maximum of 100 attachments. Delete one to upload another." }
```

The byte quota uses the same `code` with a different `detail`:

```json
{ "code": "attachment_quota_exceeded", "detail": "This upload would take the card's attachments over its 1 GB limit. Delete an attachment to make room." }
```

**Inline images** *(since 1.3)*. An image (`image/jpeg`, `image/png`, `image/webp` or `image/gif`) uploaded with `source` `description` or `comment` is shown inline in the card, so the server removes its location and camera metadata before storing it.

- Uploads with any other `source` are stored unchanged.
- A non-image file (PDF, Office document, text, CSV or ZIP) with one of those two sources is refused.
- The image data itself is not re-encoded. The stored file, its `size` and its checksum are those of the cleaned image.
- Kept chunks with a specified length are also held to it, so they cannot be padded with extra bytes. The image data is not decoded, so the check cannot see inside it.

**What each format keeps:**

- **JPEG:** besides the image data, only the frame and scan headers, the Huffman, arithmetic, quantization and restart-interval tables, and JFIF, ICC profile and Adobe segments.
    - Exif, XMP, IPTC, comment and any other segments are dropped, as is a table that no scan uses.
    - APP2 segments are kept only for an ICC color profile and APP0 only as JFIF.
    - Anything after the end-of-image marker is dropped.
- **PNG and WebP:** rewritten from an allow-list, so only the chunks needed to render the image are kept.
    - PNG keeps `IHDR`, `PLTE`, `IDAT`, `IEND`, `tRNS`, `gAMA`, `cHRM`, `sRGB`, `iCCP`, `pHYs`, `sBIT`, `bKGD`, `cICP` and the animation chunks `acTL`, `fcTL` and `fdAT`.
    - WebP keeps `VP8`, `VP8L`, `VP8X`, `ALPH`, `ANIM`, `ANMF` and `ICCP`.
    - Every other chunk, including `eXIf`, text chunks, `tIME`, `XMP ` and unknown or private chunks, is dropped.
    - Anything after a PNG's `IEND` is dropped, and a PNG with more than 10,000 chunks is refused.
- **GIF:** keeps only its image data, its standard 4-byte graphic control extensions and the `NETSCAPE2.0` and `ANIMEXTS1.0` looping extensions (each exactly one small sub-block).
    - Every other extension (comment, application such as XMP, plain text, unknown, or a graphic control extension with a larger payload) is dropped, as are any bytes after its trailer.
    - A GIF the server cannot read through to its trailer is refused.

**PNG length and duplicate rules:**

- A wrong length in `IHDR`, `PLTE`, `IEND`, `acTL` or `fcTL` refuses the file.
- A wrong length in `tRNS`, `gAMA`, `cHRM`, `sRGB`, `pHYs`, `sBIT`, `bKGD` or `cICP` drops that chunk.
- A second `IHDR` or `PLTE` refuses the file.
- A second copy of any other chunk except `IDAT`, `fcTL` and `fdAT` is dropped.
- `fcTL` and `fdAT` without a kept `acTL` are dropped.
- An `iCCP` chunk that does not hold exactly one compressed color profile (at most 8 MB unpacked) is dropped.

**WebP length and structure rules:**

- A wrong length in `VP8X` or `ANIM` refuses the file.
- An `ALPH` chunk whose length does not fit its frame size is dropped (a compressed one may be up to 1,024 bytes larger than the uncompressed size).
- An `ICCP` chunk whose length differs from the size stated in the color profile is dropped.
- A second `VP8X`, `ANIM`, `ALPH` or `ICCP` chunk is dropped.
- A still image keeps one `VP8` or `VP8L` bitstream and no `ANIM` or `ANMF` chunk.
- An animation keeps one bitstream in each frame and none outside them.
- `ALPH` is kept only directly before a `VP8` bitstream.

A JPEG with a frame header, scan header or table whose length does not match its contents, or with a second frame header or more than four color components, is refused.

- Of the parts that are kept, a JPEG's JFIF, ICC profile and Adobe segments must match their specified length, or they are dropped.
- At most one JFIF and one Adobe segment are kept, and the ICC segments must together hold exactly one complete profile.
- A JFIF thumbnail is removed.

A grayscale PNG loses any palette (`PLTE`) chunk.

**Error response (inline image refused)** — `400 Bad Request` *(since 1.3)*. Nothing is stored for:

- an inline image over 40 megapixels (width times height), or one the server cannot read to remove its metadata.
- an upload with `source` `description` or `comment` whose file name has an image extension (`.jpg`, `.jpeg`, `.png`, `.webp`, `.gif`, `.avif`) that does not match its declared type (for example `photo.jpg` declared `text/plain`, or any `.avif`). The web app shows a file inline by its extension, so it must be the type the server cleans.
- any file that is not a JPEG, PNG, WebP or GIF image, with one of those two sources.

The type and content checks under **Allowed file types** run first, so a type that is not allowed at all (such as `image/avif`) or content that does not match its declared type gets that error, with no `code`. The extension check runs after these inline rules. A file refused only by these inline rules is accepted with `source` `upload` if its extension matches its declared type.

```json
{ "code": "inline_image_rejected", "detail": "This image is 8000 x 5001 pixels (40 megapixels). Images shown inline can be at most 40 megapixels; resize it, or add it under Links and files instead." }
```

The `detail` depends on the reason. For a file that is not an image:

```json
{ "code": "inline_image_rejected", "detail": "Only PNG, JPEG, WebP and GIF images can be added to a description or comment, so this file was not uploaded. Add it under Links and files instead." }
```

**Error response (storage budget reached)** — `400 Bad Request` *(since 1.3)*. An operator may cap the attachment bytes stored on one board (`ATTACHMENT_MAX_BYTES_PER_BOARD`) and on the whole site (`ATTACHMENT_MAX_BYTES_PER_INSTANCE`); both are off by default (see [Storage budgets](../administration/limits-attachments.md#storage-budgets)).

The upload that would go over either is refused and nothing is stored. The per-card quota is checked first, then the board budget, then the site budget. The `detail` names the limit, never the current usage.

```json
{ "code": "board_storage_quota_exceeded", "detail": "This upload would take the files stored on this board over its 5 GB limit. Delete files from this board's cards to make room." }
```

```json
{ "code": "instance_storage_quota_exceeded", "detail": "This upload would take the files stored on this site over its 500 GB limit. Ask a site administrator to free space or raise the limit." }
```

Branch on `code`, not on `detail`: the message names the configured limit and its wording may change.

**Error response (upload rate limit)** — `429 Too Many Requests` *(since 1.3)*. Uploads have their own per-user limit, the `attachment_upload` throttle scope (default 120 per hour, `ATTACHMENT_THROTTLE_UPLOAD_RATE`), on top of the general per-user API limit.

Listing attachments does not count against it. The `Retry-After` header gives the wait in seconds.

```json
{ "detail": "Request was throttled. Expected available in 1800 seconds." }
```

**Error response (viewer role)** — `403 Forbidden`.

```json
{ "detail": "Viewers cannot perform this action." }
```

**Error response (uploads disabled)** — `403 Forbidden`. Returned when the site administrator has disabled uploads instance-wide; applies to all roles including admins.

```json
{ "code": "feature_disabled", "detail": "File uploads are disabled by the site administrator." }
```

### `DELETE /api/v1/boards/{board_id}/cards/{id}/attachments/{attachment_id}/`
Delete an attachment. **Minimum role: Collaborator.** Returns `204 No Content`.

- Collaborators may delete only their own attachments, regardless of `is_moderator`.
- Members with the `is_moderator` entitlement (or admin role) may delete any attachment.
- Since 1.3 it writes an `attachment_deleted` [history entry](#link-and-file-history), and it broadcasts `card.updated`.
- Returns `404 Not Found` if the card was deleted concurrently; the request has no effect.

### `PATCH /api/v1/boards/{board_id}/cards/{id}/attachments/{attachment_id}/`

<span class="vb-version" title="Added in 1.3">1.3+</span>

Edit a file's title, description or pin. Stable in 1.x.

There is no `PUT`. **Minimum role: Collaborator.**

- Returns `404 Not Found` if the card is archived; nothing is saved.
- Anyone with that role may pin or unpin any file.
- Changing `title` or `description` of a file someone else uploaded (or whose uploader was deleted) needs the `is_moderator` entitlement or the admin role.

| Field | Type | Required | Description |
|---|---|---|---|
| `title` | string | no | At most 200 characters |
| `description` | string | no | At most 500 characters; `""` clears it |
| `pinned` | boolean | no | `true` sets `pinned_at` to now, `false` clears it |

**Yes, but:**

- **`title`:** a blank string, or a value equal to `filename`, clears the title (`null`). `null` is refused with `400`.
- **`pinned`:** pinning an already pinned file keeps its `pinned_at`.

```json
{ "title": "Checkout mock", "pinned": true }
```

Returns `200` with the [attachment object](#get-apiv1boardsboard_idcardsidattachments). Each part that changes writes one `attachment_changed` [history entry](#link-and-file-history), and the request broadcasts `card.updated`.

A request that changes nothing writes and broadcasts nothing. The instance-wide uploads switch and the upload rate limit do not apply.

| Status | When |
|---|---|
| `400` | A field is invalid, or `url` is sent (`{"url": ["A file has no link to edit. Upload a new file to replace it."]}`) |
| `403` | Viewer; or editing someone else's file without moderator rights (`{"detail": "You can only edit your own links and files."}`); or [public demo](#links-and-files-on-the-public-demo) |
| `404` | No access to the board, or the card or file is not there |

---

## Links (references) (since 1.3)

General links on a card: a URL with a title and an optional description. The API calls them `references`; they are not [relations](card-relations.md#relations-since-12), [parent/child links](card-relations.md#parent-and-children-since-13) or the [external ref](card-crud.md#external-ref-since-12).

Stable in 1.x. The server stores the URL and never fetches it.

**Link object**

| Field | Type | Writable | Description |
|---|---|---|---|
| `id` | integer | no | |
| `url` | string | yes | Absolute `http` or `https` URL with a host, at most 2048 characters |
| `title` | string | yes | 1-200 characters |
| `description` | string | yes | At most 500 characters; `""` when none |
| `pinned_at` | string \| `null` | no | ISO 8601 time the link was pinned |
| `position` | integer | no | Assigned on create, one past the highest on the card |
| `created_by` | object \| `null` | no | `{ id, username, display_name, avatar_url }`; `null` once that user is deleted |
| `created_at` | string | no | ISO 8601 timestamp |
| `updated_at` | string | no | ISO 8601 timestamp |

**Yes, but:**

- **`url`:** no credentials, backslashes, whitespace inside it, or control or formatting characters.
- **`pinned_at`:** set through the write-only `pinned` boolean. The server does not reorder the list by it.

```json
{
  "id": 12,
  "url": "https://docs.google.com/spreadsheets/d/1AbC/edit",
  "title": "Launch tracking sheet",
  "description": "Updated every Friday",
  "pinned_at": null,
  "position": 0,
  "created_by": { "id": 3, "username": "jordan", "display_name": "Jordan Lee", "avatar_url": null },
  "created_at": "2026-12-01T09:15:00Z",
  "updated_at": "2026-12-01T09:15:00Z"
}
```

### `GET /api/v1/boards/{board_id}/cards/{id}/references/`

List a card's links, oldest first. Requires any board role (viewer and above).

The response is a bare array of link objects, unpaginated: it takes no `limit` or `offset` and sends no count headers. `404` if you have no access to the board or the card is not on it.

### `POST /api/v1/boards/{board_id}/cards/{id}/references/`

Add a link. **Minimum role: Collaborator.**

| Field | Type | Required | Description |
|---|---|---|---|
| `url` | string | yes | See the link object |
| `title` | string | yes | 1-200 characters. The server supplies no default |
| `description` | string | no | At most 500 characters; default `""` |
| `pinned` | boolean | no | Default `false` |

```json
{ "url": "https://docs.google.com/spreadsheets/d/1AbC/edit", "title": "Launch tracking sheet" }
```

Returns `201` with the link object, writes a `reference_added` [history entry](#link-and-file-history) and broadcasts `card.updated`.

| Status | When |
|---|---|
| `400` | Missing or invalid field, as field errors: `{"url": ["Only http and https URLs are allowed."]}` |
| `400` | The card holds `REFERENCE_MAX_PER_CARD` links (default 100, `0` = no limit; see [Limits](../administration/limits-attachments.md#attachment-limits)): `{"code": "reference_quota_exceeded", "detail": "This card already has the maximum of 100 links. Remove one to add another."}` |
| `403` | Viewer, or [public demo](#links-and-files-on-the-public-demo) |
| `404` | No access to the board, the card is not on it, or the card is archived; nothing is saved |

### `PATCH /api/v1/boards/{board_id}/cards/{id}/references/{ref_id}/`

Edit a link. There is no `PUT`.

**Minimum role: Collaborator.** Anyone with that role may pin or unpin any link.

Changing `url`, `title` or `description` of a link someone else added (or whose creator was deleted) needs the `is_moderator` entitlement or the admin role.

All fields are optional: `url`, `title` (not blank), `description` (`""` clears it) and `pinned`, with the same limits as on create.

```json
{ "title": "Launch tracker", "pinned": true }
```

Returns `200` with the link object. Each part that changes writes one `reference_changed` [history entry](#link-and-file-history), and the request broadcasts `card.updated`. A request that changes nothing writes and broadcasts nothing.

| Status | When |
|---|---|
| `400` | Invalid field |
| `403` | Viewer; or editing someone else's link without moderator rights (`{"detail": "You can only edit your own links and files."}`); or public demo |
| `404` | No access to the board, the card or link is not there, or the card is archived; nothing is saved |

### `DELETE /api/v1/boards/{board_id}/cards/{id}/references/{ref_id}/`

Remove a link; there is no restore. **Minimum role: Collaborator.** Removing a link someone else added needs the `is_moderator` entitlement or the admin role.

Returns `204 No Content` with no body, writes a `reference_removed` [history entry](#link-and-file-history) and broadcasts `card.updated`.

| Status | When |
|---|---|
| `403` | Viewer; or someone else's link without moderator rights (`{"detail": "You can only remove your own links."}`); or public demo |
| `404` | No access to the board, or the card or link is not there |

### Link and file history

These writes add [activity](card-history.md#get-apiv1boardsboard_idcardsidactivities) and [timeline](card-history.md#timeline) entries in the `attachment` filter group. `item_text` is the title at the time (the file name for an untitled file).

| `event_type` | `from_value` | `to_value` |
|---|---|---|
| `reference_added` | `""` | title |
| `reference_removed` | title | `""` |
| `reference_changed` | `<part>: <old>` | `<part>: <new>` |
| `attachment_added` | `""` | title or file name |
| `attachment_deleted` | title or file name | `""` |
| `attachment_changed` | `<part>: <old>` | `<part>: <new>` |

`<part>` is `title`, `description`, `url` (links only) or `pinned` (values `yes` / `no`).

After a link's URL changes, the previous URL stays in the `reference_changed` entry's `from_value`, readable by anyone who can read the card's history. Editing or removing the link does not erase it. `attachment_added` and `attachment_deleted` are written by this API.

### Links and files on the public demo

On a [public demo](../administration/demo-data.md#hosted-demo-instance) instance, every link and file write (add, upload, edit, delete) answers `403` with `code: "demo_read_only"`. The `GET` lists work.

### Real-time for links and files

Every link and file write that changes something broadcasts [`card.updated`](websocket-events-cards.md) with the full card, including the new `reference_count` and `attachment_count`. There is no new WebSocket event type, and the event does not carry the links or files themselves: refetch the list.

---

## Checklist

!!! info "New in 1.3: checklist assignee and due date"
    Checklist items carry an optional `assignee` and `due_date`.

    - Responses add `assignee` (a nested user object, or `null`) and `due_date`
      (`YYYY-MM-DD`, or `null`).
    - Write the assignee with `assignee_id` (a user id, or `null` to unassign) on
      `POST` and `PATCH`. It must be someone you may assign (see
      [Who you can assign](card-crud.md#who-you-can-assign)) or the item's current
      assignee, otherwise the request answers `400`.
    - Assigning and dating are edits, so the creator-only rule below applies: a
      collaborator or member may change them only on items they created.
    - An assignee who later leaves the board stays assigned, as on cards.

    Each change records a History event, both in the timeline's `checklist` group:
    `checklist_item_assigned` (from/to are usernames, blank for none) and
    `checklist_item_due_changed` (from/to are ISO dates). Since 1.3 both also
    carry `item_text`, the item's text at the time of the change.

    Cards add two read-only fields for the card-face suffix:
    `checklist_open_due_dates` (sorted due dates of unchecked items) and
    `checklist_open_assignee_ids` (one entry per unchecked assigned item). The
    public share link omits both. A checklist due date never affects the card's
    own due date, urgency or staleness.

### `GET /api/v1/boards/{board_id}/cards/{id}/checklist/`
List checklist items, as a JSON array. **Minimum role: Viewer.**

**Response** `200 OK`

```json
[
  {
    "id": 1, "text": "Write tests", "is_checked": false, "position": 0,
    "created_by": {"id": 1, "username": "maria", "display_name": "", "avatar_url": ""},
    "assignee": null, "due_date": null
  }
]
```

**Errors:** `401` (no valid credential), `403` (token without the `read` scope), `404` (no such card, or no access to the board).

### `POST /api/v1/boards/{board_id}/cards/{id}/checklist/`
Add a checklist item. **Minimum role: Collaborator.** Returns `404 Not Found` if the card was deleted concurrently, or if it is archived (*since 1.3*); nothing is saved.

**Request** `{ "text": "Write tests" }`. `text` is required, at most 500 characters. `is_checked`, `assignee_id` and `due_date` are optional.

**Response** `201 Created`

```json
{
  "id": 1, "text": "Write tests", "is_checked": false, "position": 0,
  "created_by": {"id": 1, "username": "maria", "display_name": "", "avatar_url": ""},
  "assignee": null, "due_date": null
}
```

**Errors**

| Status | Cause |
|---|---|
| `400 Bad Request` | `text` missing or too long, an assignee who is not assignable, or the cap below. |
| `401 Unauthorized` | No valid credential. |
| `403 Forbidden` | Your role is viewer, or the token lacks the `write` scope. |
| `404 Not Found` | No such card, no access to the board, or the card is archived. |

**Error response (card checklist cap reached)** — `400 Bad Request` *(since 1.3)*. A card holds at most `CHECKLIST_MAX_ITEMS_PER_CARD` checklist items (default 500, operator-configurable; see [Comment and checklist limits](../administration/limits.md#comment-and-checklist-limits)). The item that would go past it is refused and nothing is stored; deleting an item makes room.

```json
{ "code": "checklist_quota_exceeded", "detail": "This card already has the maximum of 500 checklist items. Delete one to add another." }
```

### `PATCH /api/v1/boards/{board_id}/cards/{id}/checklist/{item_id}/`
Update an item (e.g. check/uncheck). **Minimum role: Collaborator.**

Returns `404 Not Found` if the card is archived (*since 1.3*); nothing is saved. Deleting an item stays allowed.

> **Concurrent card delete:** if the card is deleted while the request is in flight, the response is `404 Not Found` and the change is not saved.

> **Ownership gate:** Collaborators and members may only edit items they created. Admins and moderators may edit any item.
>
> Items with no recorded creator (created before the `created_by` field existed in migration 0044, or whose creator's account was deleted) can be edited only by admins and moderators, the same as attachments.
>
> Comments differ: only a comment's author can edit it (see [`PATCH` on a comment](#patch-apiv1boardsboard_idcardsidcommentscomment_id)), so a comment whose author account was deleted can be edited by nobody, and admins and moderators cannot edit someone else's comment (they can still delete it).
>
> Non-moderator callers who did not create the item receive `403 Forbidden` with `{"detail": "You can only edit checklist items you created."}`.

> **`position` cannot be changed via PATCH.** Echoing the item's *current* `position` is accepted, so a PUT-style client that round-trips the full representation still works. Submitting a *different* value is rejected with `400` and body `{"position": ["Changing a checklist item's position via PATCH is not allowed — ..."]}`. To reorder checklist items, use `POST /api/v1/boards/{board_id}/cards/{id}/checklist/reorder/` (since 1.2).

**Request** `{ "is_checked": true }`. Every field is optional: `text`, `is_checked`, `assignee_id`, `due_date`.

**Response** `200 OK` with the updated item (shape below).

**Errors:** `400` (invalid value), `401`, `403` (viewer, not your item, or token without `write`), `404` (no such card or item, or archived card).

### `DELETE /api/v1/boards/{board_id}/cards/{id}/checklist/{item_id}/`
Delete a checklist item. **Minimum role: Collaborator.** Same ownership gate as `PATCH` above.

**Response** `204 No Content`. **Errors:** `401`, `403` (viewer, not your item, or token without `write`), `404` (no such card or item).

Returns `404 Not Found` if the card was deleted concurrently; the request has no effect.

### `POST /api/v1/boards/{board_id}/cards/{id}/checklist/reorder/`
Reorder checklist items on a card. **Minimum role: Collaborator.**

Not ownership-gated: unlike `PATCH`/`DELETE` on one item, reordering changes the whole list's display order, not one item's content, so any collaborator+ may reorder whoever created each item. *(Since 1.2.)* Returns `404 Not Found` if the card was deleted concurrently, or is archived (*since 1.3*); the request has no effect.

**Request** `{ "order": [17, 21, 19] }`. `order` must be **exactly** this card's current checklist item IDs: every item once, no duplicates, no ID from another card.

A partial list, a duplicate, a foreign ID, or (on a card that has items) an empty list is rejected with `400` and body `{"order": "..."}`, never partially applied. Returns `200 OK` with the reordered list (same shape as `GET`). Other errors: `401`, `403` (viewer, or token without `write`), `404` (no such card, or no access to the board).

Since 1.3, every entry must be a JSON integer: `"12"`, `1.5` and `true` are a `400`, and so is `1e999`.

**Checklist item response shape**

All checklist endpoints (`GET`, `POST`, `PATCH`, `POST .../reorder/`) return checklist item objects with the following fields:

| Field | Type | Description |
|---|---|---|
| `id` | integer | Checklist item database PK |
| `text` | string | Item text |
| `is_checked` | boolean | Whether the item is checked |
| `position` | integer | Sort order within the checklist (0-based) |
| `assignee` | object / null | The assigned user, `{ id, username, display_name, avatar_url }`, or `null`. |
| `assignee_id` | integer / null | Write-only user id to assign, or `null` to unassign |
| `due_date` | string / null | `YYYY-MM-DD`, or `null`. |
| `created_by` | object / null | User who added the item, as `{ id, username, display_name, avatar_url }` |

**Yes, but:**

- **`position` of a new item:** the highest position on the card plus one, so numbers can skip after a delete. Items that share a position are listed by `id`.
- **`position` updates:** use `reorder/`; see the `PATCH` note above.
- **`created_by`:** `null` for items created before migration 0044 or by a since-deleted account; see the ownership gate above.

**Example response**

```json
{
  "id": 17,
  "text": "Write tests",
  "is_checked": false,
  "position": 0,
  "assignee": { "id": 8, "username": "bob", "display_name": "Bob Jones", "avatar_url": null },
  "due_date": "2026-04-02",
  "created_by": { "id": 7, "username": "alice", "display_name": "Alice Smith", "avatar_url": null }
}
```
