# Architecture decision records

One file per architecture decision, numbered in order: records 0001 to 0033 keep the former log's order, and later records are numbered in the order they are recorded. Each record is individually linkable, shows its own history in `git log`, and can be found by number. A new decision is a new file, so it never edits a shared one (#1354). This directory replaces the single log that was `docs/architecture/decisions.md`; that page now links to each record, so old links keep working.

## Records

| No. | Decision | Status | Date |
|---|---|---|---|
| [0001](0001-guiding-principle.md) | Guiding principle | Accepted | 2026-04-11 |
| [0002](0002-django-drf.md) | Django + Django REST Framework | Accepted | 2026-04-11 |
| [0003](0003-channels-asgi.md) | Django Channels + ASGI (daphne) | Accepted | 2026-04-11 |
| [0004](0004-mcp-in-process.md) | MCP server (in-process, not a REST client) | Accepted | 2026-09-27 |
| [0005](0005-postgresql-17.md) | PostgreSQL 17 | Accepted | 2026-04-11 |
| [0006](0006-react-typescript-vite.md) | React 19 + TypeScript + Vite | Accepted | 2026-04-11 |
| [0007](0007-dnd-kit.md) | @dnd-kit | Accepted | 2026-04-11 |
| [0008](0008-tiptap.md) | Tiptap (ProseMirror) | Accepted | 2026-04-11 |
| [0009](0009-django-allauth-headless.md) | django-allauth for authentication | Accepted | 2026-04-11 |
| [0010](0010-valkey.md) | Valkey (replacing Redis) | Accepted | 2026-06-07 |
| [0011](0011-docker-compose-helm.md) | Docker Compose + Helm | Accepted | 2026-04-11 |
| [0012](0012-ci-pipeline-design.md) | CI pipeline design | Accepted | 2026-04-11 |
| [0013](0013-api-pagination-shapes.md) | API pagination shapes | Accepted | 2026-10-23 |
| [0014](0014-flow-metric-definitions.md) | Flow metric definitions | Accepted | 2026-11-01 |
| [0015](0015-flow-metrics-charting.md) | Charting approach for the flow-metrics dashboard | Accepted | 2026-11-02 |
| [0016](0016-default-card-density.md) | Default card density after the board redesign | Accepted | 2026-11-26 |
| [0017](0017-csv-deleted-card-history.md) | Deleted-card history in the CSV export | Accepted | 2026-12-16 |
| [0018](0018-csv-custom-field-type-inference.md) | Custom field types on CSV import | Accepted | 2026-12-16 |
| [0019](0019-dimension-plans-templates-csv.md) | Dimension plans in board templates and the CSV | Accepted | 2026-12-16 |
| [0020](0020-parent-links-export-import.md) | Parent/child links in JSON export and import | Accepted | 2026-12-16 |
| [0021](0021-member-export-import.md) | Board members and roles in JSON export and import | Accepted | 2026-12-26 |
| [0022](0022-archived-card-annotations.md) | Writes to an archived card's comments, attachments, checklist and relations | Accepted | 2026-12-18 |
| [0023](0023-registry-retention.md) | Registry retention and release image tags | Accepted | 2026-11-30 |
| [0024](0024-public-demo-mode.md) | Public demo mode | Accepted | 2026-11-30 |
| [0025](0025-group-membership-board-frames.md) | Board-channel frames for a group join or group role change | Accepted | 2026-12-16 |
| [0026](0026-bounded-blocked-peer-fan-out.md) | Bounded blocked-peer fan-out | Accepted | 2026-12-16 |
| [0027](0027-websocket-access-recheck-cost.md) | WebSocket access re-check cost | Accepted | 2026-12-26 |
| [0028](0028-computed-values.md) | Computed values | Accepted | 2026-12-02 |
| [0029](0029-invite-links-limited-authority.md) | Invite links carry limited authority | Accepted | 2026-12-03 |
| [0030](0030-webhooks-proxy-checked-address.md) | Webhooks tunnel through a proxy to the checked address | Accepted | 2026-12-13 |
| [0031](0031-saved-filter-number-operators.md) | Saved-filter number operators require an empty legacy equals | Accepted | 2026-12-16 |
| [0032](0032-custom-field-is-required-deprecated.md) | Custom field `is_required` is deprecated, not enforced | Accepted | 2026-12-16 |
| [0033](0033-connect-account-via-api.md) | Connect account starts through the API | Accepted | 2026-12-13 |
| [0034](0034-full-event-cursor.md) | An event cursor on `/full/` closes the load-to-connect gap | Accepted | 2026-12-21 |
| [0035](0035-object-storage-media-backend.md) | Object storage for attachments | Accepted | 2026-12-21 |
| [0036](0036-container-base-images-ubi.md) | Container base images stay on Debian slim and Alpine, not Red Hat UBI | Accepted | 2026-12-21 |
| [0037](0037-person-custom-field.md) | A person custom field type | Proposed | 2026-12-26 |
| [0038](0038-attention-queue-ranking.md) | The attention queue uses the server's order and asks rarely | Proposed | 2026-12-27 |
| [0039](0039-classes-of-service.md) | Classes of service are a dropdown custom field with per-column limits | Accepted | 2026-12-26 |
| [0040](0040-my-view-own-record.md) | My view is its own small record, not a preset | Accepted | 2026-12-26 |
| [0041](0041-provider-sign-in-via-api.md) | Provider sign-in starts through the API | Accepted | 2026-12-31 |

"Date" is the date in the record's status line. For records that carried none, it was filled in from git on 2026-12-22 (#3405): the day the record's heading entered the former single log, which can be later than the decision itself. "Proposed" means the owner has not ruled; read the record for what holds until then.

## Writing a new record

1. Take the next number. Run `ls docs/adr/` and use the highest number plus one. Numbers are never reused or renumbered, even when a record is superseded or withdrawn. If two branches pick the same number, the one that merges second renumbers its file and fixes its links.
2. Copy [0000-template.md](0000-template.md) to `docs/adr/NNNN-short-title.md`. The title is lowercase words joined by hyphens, a few words long, and names the subject rather than the outcome (`websocket-access-recheck-cost`, not `keep-the-window`).
3. Fill in the **Status**, **Date** and **Issues** table, then the sections the template lists. Keep a record to the decision and its reasons: a measured table or a short spec the code must match belongs in it. A long spec goes in `docs/development/`, linked from the record, and a feature guide belongs in `docs/features/`.
4. Add the record to the table above, and to the "Decision records" group in `docs-site/sidebar.mjs` (`npm run check:sidebar` fails on a page the sidebar does not list).
5. Link to the record from the code or docs that depend on it, with its file name: `docs/adr/0014-flow-metric-definitions.md`. A link that names only a heading in a long page rots.

## Statuses

- **Proposed** — the record recommends something and the owner has not ruled. Say what happens until then.
- **Accepted** — the owner ruled, or the choice is in force. Give the date and the issue.
- **Superseded** — a later record replaced it. Keep the text, add a dated note at the top naming the record that replaced it, and set the status.
- **Withdrawn** — dropped before it took effect.

A change of mind about an accepted record is a dated note under it, or a new record that supersedes it. It is never a silent rewrite: the old belief is often why a later decision looks the way it does.

## Anchors

Several records keep an explicit `<a id="...">` at the top. Those names were link targets in the old single page and in code comments, so they stay. A new record does not need one.
