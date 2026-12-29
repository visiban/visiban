# ADR 0035: Object storage for attachments

| | |
|---|---|
| **Status** | Proposed. Not implemented; no dependency added. |
| **Date** | 2026-12-21 |
| **Issues** | #1466 (related: #859, #207) |

**The question:** How should a Visiban install with more than one backend replica share attachment files?

**What is true today:**

- Uploads go through Django's `FileSystemStorage` to `MEDIA_ROOT`, on a `ReadWriteOnce` volume in the Helm chart.
- Object storage is not built in, tested or supported. The [scaling guide](../architecture/scaling.md#attachment-storage) gives no settings for it.
- A `ReadWriteMany` storage class already allows several replicas on several nodes with no code change, where the cluster offers one.

**Options considered:**

- **A. Keep local disk; require `ReadWriteMany` for multi-node scale-out.** No new dependency. Not available on every cluster.
- **B. Build an env-configured S3-compatible backend.** Works on clusters without `ReadWriteMany`. Adds the `django-storages` and `boto3` dependencies, and a second storage backend to test and maintain.

**Proposed decision:** A now. B is not scheduled; building it needs its own design and decision record.

**What must be settled before building B:**

- A dependency review of `django-storages` and `boto3` (license, size, maintenance).
- Migration of existing files, orphan cleanup, backup and restore, and the chart and Compose settings.
- Attachment downloads keep going through Visiban's own `/media/` route, under the same access rules as today. This is a design requirement.
- Whether it shares a configuration shape with the snapshot storage extension point planned in #207.

**Yes, but:** A leaves clusters without a `ReadWriteMany` class limited to replicas on one node.
