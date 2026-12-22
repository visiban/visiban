# Architecture decision records

One file per architecture decision, numbered in order: records 0001 to 0033 keep the former log's order, and later records are numbered in the order they are recorded. Each record is individually linkable, shows its own history in `git log`, and can be found by number. A new decision is a new file, so it never edits a shared one (#1354). This directory replaces the single log that was `docs/architecture/decisions.md`; that page now links to each record, so old links keep working.

## Records

| No. | Decision | Status | Date |
|---|---|---|---|
| [0001](0001-guiding-principle.md) | Guiding principle | Accepted | not recorded |
| [0002](0002-django-drf.md) | Django + Django REST Framework | Accepted | not recorded |
| [0003](0003-channels-asgi.md) | Django Channels + ASGI (daphne) | Accepted | not recorded |
| [0004](0004-mcp-in-process.md) | MCP server (in-process, not a REST client) | Accepted | not recorded |
| [0005](0005-postgresql-17.md) | PostgreSQL 17 | Accepted | not recorded |
| [0006](0006-react-typescript-vite.md) | React 19 + TypeScript + Vite | Accepted | not recorded |
| [0007](0007-dnd-kit.md) | @dnd-kit | Accepted | not recorded |
| [0008](0008-tiptap.md) | Tiptap (ProseMirror) | Accepted | not recorded |
| [0009](0009-django-allauth-headless.md) | django-allauth headless | Accepted | not recorded |
| [0010](0010-valkey.md) | Valkey (replacing Redis) | Accepted | not recorded |
| [0011](0011-docker-compose-helm.md) | Docker Compose + Helm | Accepted | not recorded |
| [0012](0012-ci-pipeline-design.md) | CI pipeline design | Accepted | not recorded |
| [0013](0013-api-pagination-shapes.md) | API pagination shapes | Accepted | not recorded |
| [0014](0014-flow-metric-definitions.md) | Flow metric definitions | Accepted | 2026-11-01 |
| [0015](0015-flow-metrics-charting.md) | Charting approach for the flow-metrics dashboard | Accepted | 2026-11-02 |
| [0016](0016-default-card-density.md) | Default card density after the board redesign | Proposed | not recorded |
| [0017](0017-csv-deleted-card-history.md) | Deleted-card history in the CSV export | Accepted | 2026-12-16 |
| [0018](0018-csv-custom-field-type-inference.md) | Custom field types on CSV import | Accepted | 2026-12-16 |
| [0019](0019-dimension-plans-templates-csv.md) | Dimension plans in board templates and the CSV | Accepted | 2026-12-16 |
| [0020](0020-parent-links-export-import.md) | Parent/child links in JSON export and import | Accepted | 2026-12-16 |
| [0021](0021-member-export-import.md) | Board members and roles in JSON export and import | Proposed | 2026-12-12 |
| [0022](0022-archived-card-annotations.md) | Writes to an archived card's comments, attachments, checklist and relations | Accepted | 2026-12-18 |
| [0023](0023-registry-retention.md) | Registry retention and release image tags | Accepted | not recorded |
| [0024](0024-public-demo-mode.md) | Public demo mode | Accepted | not recorded |
| [0025](0025-group-membership-board-frames.md) | Board-channel frames for a group join or group role change | Accepted | 2026-12-16 |
| [0026](0026-bounded-blocked-peer-fan-out.md) | Bounded blocked-peer fan-out | Accepted | 2026-12-16 |
| [0027](0027-websocket-access-recheck-cost.md) | WebSocket access re-check cost | Proposed | 2026-12-12 |
| [0028](0028-computed-values.md) | Computed values | Accepted | 2026-12-02 |
| [0029](0029-invite-links-limited-authority.md) | Invite links carry limited authority | Accepted | not recorded |
| [0030](0030-webhooks-proxy-checked-address.md) | Webhooks tunnel through a proxy to the checked address | Accepted | not recorded |
| [0031](0031-saved-filter-number-operators.md) | Saved-filter number operators require an empty legacy equals | Accepted | 2026-12-16 |
| [0032](0032-custom-field-is-required-deprecated.md) | Custom field `is_required` is deprecated, not enforced | Accepted | 2026-12-16 |
| [0033](0033-connect-account-via-api.md) | Connect account starts through the API | Accepted | 2026-12-13 |
| [0034](0034-full-event-cursor.md) | An event cursor on `/full/` closes the load-to-connect gap | Accepted | 2026-12-21 |
| [0035](0035-object-storage-media-backend.md) | Object storage for attachments | Proposed | 2026-12-21 |
| [0036](0036-container-base-images-ubi.md) | Container base images stay on Debian slim and Alpine, not Red Hat UBI | Proposed | 2026-12-21 |

"Date" is the date in the record's status line. A record whose status line has no date shows "not recorded" (the stack choices were written before each decision carried one); its dated notes hold the history, including owner sign-off. "Proposed" means the owner has not ruled; read the record for what holds until then.

## Writing a new record

1. Take the next number. Run `ls docs/adr/` and use the highest number plus one. Numbers are never reused or renumbered, even when a record is superseded or withdrawn. If two branches pick the same number, the one that merges second renumbers its file and fixes its links.
2. Copy [0000-template.md](0000-template.md) to `docs/adr/NNNN-short-title.md`. The title is lowercase words joined by hyphens, a few words long, and names the subject rather than the outcome (`websocket-access-recheck-cost`, not `keep-the-window`).
3. Fill in the **Status**, **Date** and **Issues** table, then the sections the template lists. Keep a record to the decision and its reasons: a measured table or a spec the code must match belongs in it, but a feature guide belongs in `docs/features/`.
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
