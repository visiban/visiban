# ADR 0035: Object storage for attachments

| | |
|---|---|
| **Status** | Accepted 2027-01-01 (owner sign-off, #1466): option B, built in 1.3. Proposed 2026-12-21 as option A. |
| **Date** | 2026-12-21 |
| **Issues** | #1466 (related: #859, #207) |

**The question:** How should a Visiban install with more than one backend replica share attachment files?

**Options considered:**

- **A. Keep local disk; require `ReadWriteMany` for multi-node scale-out.** No new dependency. Not available on every cluster.
- **B. Build an env-configured S3-compatible backend.** Works on clusters without `ReadWriteMany`. Adds a dependency, and a second storage backend to test and maintain.

**Decision:** B, off by default. `MEDIA_STORAGE=s3` stores attachments in one S3-compatible bucket. Without it nothing changes, and a shared volume (A) stays a valid choice.

**How it is built:**

- **Downloads stay on `/media/`.** Visiban checks board access on every download, reads the file from the bucket and sends it. It never gives a client a bucket URL, signed or not, so removing someone from a board takes effect at once.
- **`boto3` only, with a small storage class of our own** (`visiban/media_storage.py`). `django-storages` was reviewed and rejected:
    - It builds a client for each thread, and under ASGI each request has its own thread.
    - It signs public links by default.
    - It reads `AWS_*` settings we don't control, and lets errors through that name the bucket and endpoint.
- **Random object names.** S3 has no safe "create only if free", so two uploads of `report.pdf` could otherwise take the same name. This covers new uploads only: files moved by `copy_media_to_object_storage` keep their local key, which can contain the original file name, so that name can reach a bucket log.
- **An outage is a `503`.** It is never a cut-off file or an export that leaves files out. After a connection failure Visiban refuses storage requests for 10 seconds instead of waiting on each one.
- **Endpoint and keys come only from environment variables.** No admin screen or API can change them.

**Dependency review:** `boto3`, `botocore` and `s3transfer` are Apache-2.0, `jmespath` is MIT and `python-dateutil` is BSD-3-Clause. They add about 29 MB to the image. They are loaded only when the bucket is used, which costs about 75 MB of memory per process.

**Moving existing files:** `manage.py copy_media_to_object_storage` checks the bucket, then copies each file a card uses under the same name. It never deletes a local file.

**Not included:** a key prefix, signed or CDN links, native Azure or Google Cloud APIs, encryption settings (use the bucket's default), partial (`Range`) downloads, and backup of the bucket itself.

**Snapshots (#207):** separate. The cleanup command only walks `attachments/`, so snapshots can use another prefix or bucket.

**Yes, but:**

- **Not yet verified on a live service.** The tests use an in-process imitation of S3, which does not check signatures or permissions.
- **One bucket, one install.** Two installs on one bucket would delete each other's files as orphans.
- **Uploads hold the card's lock while the file is sent**, for at most the storage timeouts.
