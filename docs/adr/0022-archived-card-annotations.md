# ADR 0022: Writes to an archived card's comments, attachments, checklist and relations

<a id="archived-card-annotations"></a>

| | |
|---|---|
| **Status** | Accepted, option C (decided 2026-12-18, implemented under #1957). See the dated note at the end of this record. |
| **Date** | 2026-12-18 (decision); the record has earlier dated notes |
| **Issues** | #1957 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**The question:** editing, deleting and blocking an archived card are refused, but adding and changing its comments, attachments, checklist items and relations still work. Is that the rule, or a gap?

**Where the question came from:** the `/pre-release full` audit of 2026-10-26 (`rbac-check`), not a user report. The audit rated it a decision, not a vulnerability: no role gets more than it has on an active card.

## What the code does today

Measured on SQLite with a throwaway API test (not committed) on a board with one archived card, as owner (admin), member, collaborator and viewer; "not run" cells were read from code only. Line numbers are at `main` of 2026-11-25.

| Write on an archived card | Admin and member | Collaborator | Viewer | Where |
|---|---|---|---|---|
| Edit fields (`PATCH`) | 404 | 403 | 403 | `get_queryset` filters `archived_at__isnull=True` (`backend/boards/views/cards.py:936`); `update_card` guard (`backend/boards/services/cards.py:1289`) |
| Delete | 404 (code read, not run) | not run | not run | `delete_card` guard (`services/cards.py:2957`, rechecked under the lock at `:2984`) |
| Block (unblock read from code) | 404 | 403 | 403 | `services/cards.py:2796` and `:2850`, `:2909` |
| Archive again (`POST .../archive/`) | 200, a no-op: no movement row, broadcast or hook (code read, not run; a member needs to have created the card) | 403 (code read) | 403 (code read) | `archive_card` fetches archived cards on purpose (`_fetch_for_archive`, `services/cards.py:2571`) and writes only when `archived_at` is unset, rechecked under the lock (`:2650`) |
| Move | **200** | 403 | 403 | deliberate exemption, `services/cards.py:1573–1579`, pinned by `test_archived_cards_can_still_be_moved` (`backend/boards/tests/test_card_services.py:1223`) |
| Add a child | 400 `parent_archived` (code read, not run) | not run | not run | `backend/boards/services/card_links.py:591` (#2447) |
| New relation **to** an archived card | 400 `archived_card` | 403 | 403 | `CardRelationCreateSerializer.validate` (`backend/boards/serializers.py:3185`), pinned at `test_card_relations.py:327` |
| Add a comment; delete your own | **201; 204** | **201; 204** | 403 | no archived check: `views/cards.py:2120`, `:2234` |
| Upload an attachment; delete your own | **201; 204** | **201; 204** | 403 | no archived check: `views/cards.py:2305`, `:2398` |
| Add, edit, reorder, delete a checklist item | **201, 200, 200, 204** | **201, 200, 200, 204** | 403 | no archived check: `views/cards.py:2450`, `:2525`, `:2623` |
| New relation **from** an archived card; delete a relation through it | **201; 204** | 403 | 403 | no archived check on the URL card: `views/cards.py:2744`, `:2878` |
| Link an archived card to a parent; remove its parent link (`POST`, `DELETE .../parent/`) | **201; 204** (code read, not run; linking needs Member on both boards) | 403 | 403 | `views/cards.py:2948`; `create_link` checks only the **parent** for `archived_at` (`services/card_links.py:591`), `remove_link` (`:943`) checks neither end |
| Change an archived child's Needed (`POST .../needed/`) | **200** (code read, not run; the other Needed rules still apply) | 403 | 403 | `views/cards.py:2989`; no `archived` check anywhere in `services/planned_children.py` |
| Unlink a child from an archived parent (`DELETE .../children/{child_id}/`) | **204** (code read, not run; needs a role on the child's board too) | 403 | 403 | `views/cards.py:3329`; no archived check on the URL card |

Each of the unguarded handlers looks the card up with `get_object_or_404(..., pk=pk, board=board)`, which has no `archived_at` filter. The locks they take do not read `archived_at` either. Adding a comment, uploading an attachment, and adding or editing a checklist item lock the card with `lock_card_for_write` (`services/cards.py:2149`), which returns the locked row (`:2181–2184`), but the handlers discard it and never read its `archived_at`. Reordering the checklist (`views/cards.py:2613`) takes no card lock at all: it runs one `bulk_update` of the item positions in a transaction. A new relation locks the URL card and the target with its own `select_for_update()...values_list("pk")` (`views/cards.py:2817`), which reads only their ids. The parent link writes lock both cards through `_lock_endpoints` (`services/card_links.py:305`), which returns only each card's board. `set_needed` holds `lock_card_row` (`services/cards.py:1834`), which does return `archived_at`, but nothing reads it.

Two details of #1957's body need correcting: the line numbers above replace the ones it gives, and its claim that a relation can **target** an archived `to_card` was already untrue when the issue was filed on 2026-10-26. `CardRelationCreateSerializer` has refused one with `archived_card` since e5538134d (2026-09-16, first tagged in v1.2.0-alpha.1), and `CHANGELOG.md` lists the code among the relation create errors under 1.2.0-beta.2. A relation can still be drawn **from** one.

**What the app shows.** Nothing in the web app reaches these writes. Every path that opens the card detail panel takes the card from `board.cards`, which holds only unarchived cards, and an open panel closes when its card is archived (`frontend/src/components/Board/BoardView.tsx:1812–1843`). The Archived tab offers only **Unarchive** (`ArchivedCardsPanel.tsx`), and a `?card=` link to an archived card says "This card has been archived." (`BoardView.tsx:1484–1489`). The MCP server writes no comments, attachments, checklist items or relations. These writes are therefore reachable only by a direct API client.

**Side effects of such a write.** A comment on an archived card writes a `COMMENT_ADDED` row to the card's activity history (`views/cards.py:2146`), records and broadcasts `card.updated` with the card's payload (`:2150–2152`), and sends notifications: to anyone it @mentions, and to the card's implicit watchers, its creator and assignee, while they are still board members (`:2191–2198`). Web clients ignore the frame because the card is not in their `board.cards` (`replaceCardUnlessStale`, `frontend/src/hooks/useBoard.ts:232–234`), so the card does not reappear on anyone's board. Other consumers do get it: `record_board_event` also persists the event to the board's change feed (`backend/boards/broadcast.py:465`), `card.updated` is a subscribable webhook event type (`SUBSCRIBABLE_EVENT_TYPES`, `backend/webhooks/models.py:53`), and neither the feed query (`services/feed.py:71`) nor webhook dispatch (`backend/webhooks/dispatch.py`) filters out archived cards. Feed readers and webhook subscribers therefore receive `card.updated` for the archived card (code read, not run). An attachment counts against the per-card quotas (`ATTACHMENT_MAX_PER_CARD`, `ATTACHMENT_MAX_BYTES_PER_CARD`, `views/cards.py:181`), the same as on an active card.

**Getting back in costs more than it looks.** Restoring needs Member, and a member who did not create the card gets `403` unless they are a board admin or hold the `is_moderator` entitlement. A restore is then checked like a move into the card's column: `409` (`wip_limit_exceeded`, `wip_hard_blocked` or `weight_limit_exceeded`) when the column's WIP or weight limit is full. Only a board admin, or the card's assignee when the board enables the assignee override, can override a soft limit with `?force=true`; a hard WIP limit has no override (`docs/api/cards.md` § Unarchive; `unarchive_card`, `services/cards.py:2676`). A collaborator cannot restore a card at all.

**Not verified:** behavior on PostgreSQL (the run was on SQLite, where the row lock is a no-op; the guards above do not depend on it); and whether any enterprise code or outside API client relies on these writes.

## Options

**A. Keep today's behavior and document it.** Archived means "off the board", not "frozen". Add a test that pins each 2xx in the table and a sentence in the docs.
- *For:* no behavior change. Matches the move exemption's reasoning ("tidying archived history is a legitimate operation").
- *Against:* the rule is hard to state: you cannot fix a typo in an archived card's title, but you can add a comment, a checklist item or a 10 MB file to it, and draw a relation from it that no one can draw to it. Writes no one on the board can see still notify the card's creator and assignee and anyone @mentioned, add to the card's activity history, broadcast and count against quotas, and their `card.updated` events reach feed readers and webhook subscribers, which do not drop them the way web clients do.
- *Backward compatibility:* none affected.

**B. Refuse every write listed above on an archived card with `404`**, as `update_card`, `delete_card` and block do. Removals included.
- *For:* one rule, "archived is read-only except move and restore". Same answer as the other card writes.
- *Against:* removing anything from an archived card means restoring it first. A collaborator who attached the wrong file cannot remove it at all, and a member cannot when the restore is refused: another member's card without the moderator entitlement, a full hard WIP limit, or a full soft limit they may not override. That matters most for a file that should not have been uploaded. A relation through an archived card can still be removed from its active end, which `docs/api/cards.md` already describes.
- *Backward compatibility:* calls that succeed today (201/200/204) start answering 404. No field or endpoint is removed or retyped, and the REST rules in `CLAUDE.md` do not say whether a behavior-only tightening counts as a breaking change. The relations view says it does: tightening a permission "is a breaking change for anyone who had come to rely on it", and "the reverse would need a major version" (`views/cards.py:2765–2769`). This record does not settle which reading applies; that is the owner's call. Either way the change needs a `changed` changelog fragment and an upgrade note. What is already shipped: the comment, attachment, checklist and relation writes are in GA releases (relations since v1.2.0); only the parent link and Needed writes are new in 1.3 and unreleased.

**C. Refuse additions and changes, keep removals.** `404` for adding a comment, uploading an attachment, adding, editing or reordering a checklist item, drawing a new relation from an archived card, linking it to a parent, and changing its Needed. Deleting a comment, an attachment, a checklist item or a relation, and unlinking its parent or a child, stays allowed, under the ownership rules it has today.
- *For:* an archived card takes no new content, which is what the existing guards already say about edits, blocks, children and relation targets. Removal stays possible without a restore, which is the case B breaks: a collaborator removing their own file, or an admin removing one from a card a hard WIP limit will not take back. Matches the relation rule already in the docs: existing relations to a card archived later "are kept and flagged, but a new one is refused" (`docs/api/cards.md:1068`), which the serializer explains as "listed and flagged so they can be removed" (`serializers.py:3186–3187`).
- *Against:* two rules instead of one. Deleting a comment from an archived card still changes its history, as it does on an active card today.
- *Backward compatibility:* as B, for the additions and changes only, including the open question of whether a behavior-only tightening is a breaking change. Every removal that works today keeps working.

**D. Answer `400` or `409` with `code: "card_archived"` instead of `404`** (a variant of B or C). It tells a client "archived" from "gone", which `404` does not, and matches `parent_archived` and `archived_card`. Against: the other archived-card writes (edit, delete, block) answer `404`, and changing those is out of scope. Not recommended unless the owner wants to move all of them in one release. *Backward compatibility:* as B or C, with the same open question of whether the tightening is breaking, which is left to the owner.

## Recommendation

> **RECOMMENDATION (implementer proposal, not a decision): option C**, with `404`, in 1.3.

Why C:

1. It extends the rule the code already follows: no new edits, blocks, children or relation targets on an archived card. Today's exceptions are the inconsistency the audit found.
2. It keeps removal possible without a restore, which B takes away from collaborators entirely and from members whenever a restore is refused (another member's card, or a full limit they cannot override).
3. The behavior change lands only on calls the web app never makes. Whether it is a breaking change does not depend on 1.3: the comment, attachment, checklist and relation writes already shipped in GA releases (relations in v1.2.0). Under the strict reading in the relations view (`views/cards.py:2765–2769`), tightening them is breaking now, so C needs the owner to accept that in a minor release or hold it for a major one. Under the loose reading it is not breaking, before 1.3 or after. Which reading applies is the owner's call (see B). The parent link and Needed writes are new in 1.3; guarding them before 1.3 ships means they never ship unguarded, under either reading.
4. `404` matches the other archived-card writes, so clients have one answer to handle. D is better as a separate decision covering all of them.

*What would change this to A:* a real report of a team commenting on, or attaching to, archived cards as part of its workflow (for example, a post-incident note on a closed card). *To B:* the owner preferring one rule over removal without a restore.

## If the owner approves

- **Any option:** add a dated note under this record ("Decided \<date\>: option X; see #1957") and change **Status** to Accepted. Close #1957 from the implementation MR.
- **A:** a test that pins every 2xx in the table above, and the A sentence below in `docs/features/card-archiving.md`. No changelog fragment.
- **C (and B, removals included):** one implementation MR with:
  - The guard in each handler, checked on the card row read under a lock, not on the earlier lookup, so an archive that commits between the lookup and the lock is still refused (the pattern `delete_card` uses at `services/cards.py:2984`). What that takes differs by handler (see the paragraph under the table): comment create, attachment upload, and checklist create and edit already hold `lock_card_for_write`, which returns the locked row (`services/cards.py:2181–2184`); each needs to keep that row and check its `archived_at`. The helper itself should not change: it has 11 callers outside tests (5 in `views/cards.py`, 5 in `services/cards.py`, 1 in `admin.py`), and some lock archived cards on purpose (`unarchive_card`, and `archive_card`'s no-op on an already-archived card); checklist reorder takes no card lock today and needs one added before its `bulk_update`; relation create's own `select_for_update()...values_list("pk")` reads only ids and needs to read `archived_at` for the URL card, and it runs only when `connection.features.has_select_for_update` (`views/cards.py:2802`), so the other branch's existence check (`:2829`) needs the guard too; the parent link create's `_lock_endpoints` returns only board ids and needs the same; `set_needed` already holds `lock_card_row`, which returns `archived_at`, so it needs only the check. Under B, each removal handler needs the same treatment. The guard denies when it cannot read the card (#1075): a missing row stays `404`.
  - A test per endpoint and role (the table above as the test plan), next to the active-card case, and one that a removal still works (C).
  - The text below in `docs/features/card-archiving.md` and `docs/api/cards.md`: the five POST and PATCH sections (comment create, attachment upload, relation create, checklist create and checklist edit), plus the reorder section, and the parent link `POST` and Needed sections.
  - A `changed` fragment in `changelog.d/` and a 1.3 note in `docs/administration/upgrade/1.3.md`.
  - Gates: `regression-check`, `rbac-check`, `security-review`, `api-docs`.

**Docs text pending the ruling (option C).** Not published; true only once the implementation MR lands. For `docs/features/card-archiving.md`, after the **Permission** line:

> **An archived card takes no new content.** You cannot add comments, attachments, checklist items or relations to an archived card, edit its checklist, link it to a parent or change its Needed; restore it first. You can still remove them: delete a comment, an attachment, a checklist item or a relation, or unlink its parent or a child, with the same permissions as on an active card. *Changed in 1.3 (#1957).*

For each refused endpoint in `docs/api/cards.md`, after its role line:

> Returns `404 Not Found` if the card is archived (*since 1.3*, #1957); nothing is saved.

Under A, the `card-archiving.md` sentence would instead read: "Comments, attachments, checklist items and relations on an archived card can still be added and changed over the API; the web app does not offer it."

## Decision note, 2026-12-18

**Decided 2026-12-18: option C; see #1957.** Adding or editing comments, attachments, checklist items, relations and card links (`references`, #2890) on an archived card returns `404`, as do linking it to a parent and changing its Needed; removing them (and unlinking a parent or child) stays allowed. The owner accepted the behavior tightening for a minor release, with a changelog note, because the web app never makes these writes. Implemented by `lock_card_for_annotation_write` (`backend/boards/services/cards.py`), which checks `archived_at` on the row read under the card lock. The parent link (`card_links.create_link`) and Needed (`planned_children.set_needed`) writes check the same flag under their own locks. Card links (`references`) were added after the ADR was written and take the same guard. Relation create is the exception to `lock_card_for_annotation_write`: it checks inside the view (`backend/boards/views/cards.py`, in the `relations` handler), on the `archived_at` it reads with its own `select_for_update()` on the URL card and the target, and on the existence check of the branch used where row locks are unavailable; the target side is still refused by the serializer (`archived_card`).
