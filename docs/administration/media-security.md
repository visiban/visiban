# Keep attachments private, on disk or in a bucket

Visiban validates every attachment before it's written to storage and serves downloads through an authenticated view, not a public file mount. Attachments are stored on a local or shared filesystem, or, since 1.3, in an [S3-compatible bucket](#external-object-storage-s3-compatible) (not yet verified on a live service).

**Why it matters:** attachments hold sensitive user content.

This page covers upload validation, authenticated serving, general bucket hardening, and cleaning up orphaned files.

---

## Attachment upload validation

Three checks validate every card attachment before it is written to storage.

### MIME type allowlist

The browser-supplied `Content-Type` header is checked against an allowlist. Anything not listed is rejected with `HTTP 400` before any bytes are stored.

| Category | Allowed MIME types |
|---|---|
| Images | `image/jpeg`, `image/png`, `image/gif`, `image/webp` |
| Documents | `application/pdf` |
| Office (OOXML) | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` (DOCX), `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` (XLSX), `application/vnd.openxmlformats-officedocument.presentationml.presentation` (PPTX) |
| Archives | `application/zip` |
| Text | `text/plain`, `text/csv` |

!!! warning
    The allowlist is enforced on the declared `Content-Type`. The magic-byte
    check described below provides an additional layer of defense for binary
    types, but text types (`text/plain`, `text/csv`) are trusted on their
    declared MIME alone because they have no distinguishing byte signatures.

### File name extension

The file name's extension must match the declared type, ignoring case. A mismatch, or a name with no extension, is rejected with `HTTP 400`. The [API reference](../api/card-content.md#post-apiv1boardsboard_idcardsidattachments) lists the accepted extensions.

### Magic-byte validation

For all binary file types, Visiban reads the first 12 bytes of the upload and compares them against known file signatures. This stops a renamed or misrepresented file (for example, an executable renamed to `.jpg`) from bypassing the allowlist by manipulating its `Content-Type` header. If the magic bytes match no recognized signature for the declared type, the upload is rejected with `HTTP 400` and never written to storage.

### Content-Disposition

The stored file name decides how a download is sent:

| File name | `Content-Type` | `Content-Disposition` |
|---|---|---|
| JPEG, PNG, GIF or WebP extension | The image type | `inline` |
| Anything else | `application/octet-stream` | `attachment`, so browsers save the file instead of showing it |

This applies to files stored by earlier releases too. The frontend also sets the HTML `download` attribute on attachment links as defense-in-depth.

### Authenticated serving, not a bare static-file mount

`/media/` is **not** a raw Nginx file mount, which would serve any attachment to anyone who guessed its URL. Every download is proxied through Django's `ServeMediaView`, which checks board membership before serving the file. It then delivers the file in one of three ways. `MEDIA_STORAGE` and `USE_X_ACCEL_REDIRECT` control which:

- **Bucket** (`MEDIA_STORAGE=s3`): Django reads the file from the bucket and
  sends it. `USE_X_ACCEL_REDIRECT` is ignored.
- **On** (local storage, production default): Django returns an `X-Accel-Redirect` header
  and Nginx streams the file itself from the internal-only
  `/protected-media/` location — no Python I/O in the transfer path, and that
  location rejects any request that doesn't come from Django's redirect.
- **Off** (local storage, development default and the Helm chart): Django streams the file
  body directly via `FileResponse`. Helm sets this because the frontend Nginx
  pod doesn't mount the media PVC; only the backend does. A `ReadWriteOnce`
  volume attaches to one node, so backend replicas on different nodes need a
  `ReadWriteMany` storage class.

Every `/media/` response carries `Cache-Control: private, no-store`, so browsers and proxies keep no copy. A proxy or CDN in front of Visiban must honor that header and must not cache `/media/`.

A request that matches no real, permitted attachment gets `404` (never `403`), so a guessed path can't confirm a file exists.

---

## External object storage (S3-compatible)

Visiban stores attachments on the local filesystem (`MEDIA_ROOT`) by default. Since 1.3 you can keep them in an S3-compatible bucket with `MEDIA_STORAGE=s3` (see [Configuration](configuration-env-vars.md)). It is **not yet verified on a live service**, and no provider is listed as supported.

Files still download through `/media/` with the same access check, and Visiban never gives out a bucket address or a presigned link. Protect the bucket too. Use one bucket per install: two installs on one bucket, a restored copy included, delete each other's files.

### Block public access

!!! warning
    Attachment files contain potentially sensitive user content. The storage
    bucket **must not** be publicly accessible.

- **AWS S3:** Enable "Block all public access" on the bucket.
- **Google Cloud Storage:** Do not grant `allUsers` or `allAuthenticatedUsers` any role on the bucket.

### Set a restrictive bucket policy

Restrict `s3:GetObject` (or equivalent) to only the IAM role or service
account used by the Visiban backend. Example AWS S3 bucket policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::your-visiban-media-bucket/*",
      "Condition": {
        "StringNotEquals": {
          "aws:PrincipalArn": "arn:aws:iam::123456789012:role/visiban-backend"
        }
      }
    }
  ]
}
```

### Disable CORS on the bucket

Do not add a permissive CORS policy to the bucket. If your infrastructure requires one, restrict `AllowedOrigins` to your application's own domain.

### Enable server-side encryption

Enable server-side encryption on the bucket with managed keys (SSE-S3 / Google-managed) or customer-managed keys (SSE-KMS / CMEK), per your compliance requirements. Visiban requires no specific key type. According to AWS documentation, a customer-managed KMS key also needs `kms:GenerateDataKey` to write and `kms:Decrypt` to read.

---

## Removing orphaned attachment files

> **Added in 1.2**

Deleting a card, column, swimlane or board, or deleting attachments in the Django admin, removes the attachment files once the delete commits. If the delete rolls back, the files stay. A file also stays while another attachment row points at the same path.

Some files can still be left with no attachment row pointing at them:

- files from deletes made before upgrading to 1.2, which never removed them
- files whose removal failed (for example, storage was unavailable at the time)
- files from an upload whose request failed after the file was written

`purge_orphaned_attachments` finds and removes them. It is a dry run unless you pass `--yes`:

```bash
# Report orphaned files without deleting anything
docker compose -f docker-compose.prod.yml exec backend python manage.py purge_orphaned_attachments

# Delete them
docker compose -f docker-compose.prod.yml exec backend python manage.py purge_orphaned_attachments --yes
```

- It only looks under `attachments/` in the configured default storage.
- It skips files modified within the last 24 hours, because an upload writes the file before its row. Change this with `--min-age-hours N` (at least 1).
- It checks the database again immediately before each deletion.
- It prints counts only. Add `--verbosity 2` to list file names, which can contain a user's original upload name; avoid that under a scheduled job whose output is collected. It never writes paths to the application log.
- Removal runs one file at a time after the delete commits, inside the request that deleted. On local storage that is quick. Deleting a board with thousands of attachments on slow network storage can take long enough to hit a proxy timeout even though the delete itself committed; any file not removed is picked up by the next run of this command.
- Bulk database operations that fire no signals, such as `TRUNCATE` (which `seed_demo_data --reset-database` uses) or raw SQL deletes, leave their files behind; this command removes them.
- With the default `FileSystemStorage` on a volume that is not shared between replicas, it sees only the files on the node it runs on. Run it on each node.

**After a move to a bucket:** the original files stay on the media volume. With `MEDIA_STORAGE=s3`, deletes and this command only touch the bucket, so a file deleted after the switch still exists on disk. As the last step of the move, once the copy is verified and the files are backed up, remove the old `attachments/` from the volume, or delete the kept PVC. This cannot be undone.

---

## Related settings

| Setting | Description |
|---|---|
| `MAX_UPLOAD_SIZE_BYTES` | Maximum attachment size in bytes (default: `10485760` — 10 MB) |
| `ATTACHMENT_MAX_PER_CARD`, `ATTACHMENT_MAX_BYTES_PER_CARD`, `ATTACHMENT_THROTTLE_UPLOAD_RATE` | Per-card attachment count and byte quotas and the per-user upload rate (defaults `100`, 1 GiB, `120/hour`; new in 1.3) |
| `ATTACHMENT_MAX_BYTES_PER_BOARD`, `ATTACHMENT_MAX_BYTES_PER_INSTANCE` | Per-board and site-wide attachment byte budgets (default `0`, no limit; new in 1.3) |
| `USE_X_ACCEL_REDIRECT` | Delivery mode for `/media/` downloads |
| `MEDIA_ROOT` | Local filesystem path where media files are stored when using the default Django file storage backend. |
| `MEDIA_URL` | URL prefix for attachment downloads (default: `/media/`) |

**Yes, but:**

- **`MAX_UPLOAD_SIZE_BYTES`:** set it in `settings.py` or override via environment.
- **Per-card quotas:** see [Attachment limits](limits-attachments.md#attachment-limits).
- **Storage budgets:** see [Storage budgets](limits-attachments.md#storage-budgets).
- **`USE_X_ACCEL_REDIRECT`:** enabled by default in production, disabled in development. See [Authenticated serving](#authenticated-serving-not-a-bare-static-file-mount) above.
- **`MEDIA_URL`:** requests are authenticated by `ServeMediaView`, not served directly by Nginx (see above).
