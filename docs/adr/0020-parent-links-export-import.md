# ADR 0020: Parent/child links in JSON export and import

<a id="parent-links-export-import"></a>

| | |
|---|---|
| **Status** | Accepted 2026-12-16 (owner sign-off, #2762). Dated 2026-12-12. The recommendation (option B) is accepted. Built by #2972 in 1.3 as the group export and import, under its eight constraints. The owner's ruling is recorded as a dated note under this record. |
| **Date** | 2026-12-16 |
| **Issues** | #2762, #2972 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**The question:** should JSON export and import carry parent/child links, left out today (#1104)? #2762 proposes one option; the owner filed #2972 (export connected boards as one bundle, so both ends of each link are in the file) as the implementation.

## What the code does today

- **No transport but REST carries a link.** The JSON and CSV exports name no link, and an import of a file with link-shaped keys creates none (`boards/tests/test_card_link_transport_parity.py`; Security Invariants Rule 10, row "Cross-board card links on MCP and export"). `boards/tests/export_parity_registry.py` marks the link tables and `default_child_board` `SUPPRESSED-UNTIL(#2972)`.
- **A link crosses an authorization boundary.** Every read is per viewer: a parent on a board the reader cannot open is `{"hidden": true}` with no other key, and the analytics breakdown makes two hidden-parent cards look the same whether they share a parent or not (`boards/services/card_links.py` `parents_for_viewer`, `children_for_viewer`).
- **The write rules** (`_check_link_rules_under_lock`, under row locks on both boards and cards): member or higher on both boards, two tiers, one parent, a parent's children on one board, at most 100, no new child under an archived parent.
- **Imports always create a new board** with fresh card uids (64 random bits, `boards/uid.py`), resolve user names only within the importer's pool (Rule 5), and write card relations only between cards of that file, by index (`_imported_relations`).

## Threat model (STRIDE, per trust boundary)

R is #2762's option (a child exports its parent as a bare card uid; a same-instance import relinks after a permission check; a cross-instance import drops it). B is the #2972 bundle.

| Boundary | Threat | R: bare uid, relink | B: bundle |
|---|---|---|---|
| Export to file | **I** | The uid is broader than REST, which gives a reader with no role on the parent board no id at all; it is also a stable key that groups siblings under a hidden parent (Rule 10) | Both ends are boards the exporter exports; links read through the per-viewer helpers |
| File to import | **T**, **E** | The file chooses which existing cards get linked. A permission check makes each write authorized, but it is still an import writing to boards it did not create, which #1104's first constraint forbids | Links are indexes into the file's own cards; no database lookup |
| File to import | **S** | "Same instance" cannot be established: any marker in the file is the uploader's to forge, so the cross-instance drop is not a control | Not needed |
| Import to existing boards | **I** | The skipped count is an existence oracle for card uids unless missing, unreadable and rule-refused targets count alike (Rule 7) | No existing board is read |
| Import to existing boards | **R** | Activity, rollups and frames land on another board under the importer's name, from a file its members never saw | No existing board is written |
| API to database | **D** | Up to 500 link writes in one import transaction, each locking rows on a board other people are using; bypasses the `card_link_write` throttle | Locks only rows the import creates |

R also fails in the common case: a copy's children land on a new board while the originals still exist (`children_on_other_board`, `already_has_parent`), so it works only once the originals are deleted.

## Options

**A. No links in any export (today).** Safe and pinned; a restored setup is relinked by hand.

**R. Bare uid with same-instance relink (#2762).** Rejected: a Rule 10 violation on export, and on import a cross-board write from an untrusted file that #1104 ruled out. Emitting the uid only to an exporter who can read the parent board fixes the export half only.

**B. Bundle (#2972).** The import creates every board, so no reference leaves the file.

## Recommendation

**B for #2972, and A stays the rule for a single-board export.** No single-board export ever carries a link, a parent uid or a child count. #2972 must meet these constraints:

1. **Links name cards only by index into the bundle**, like `relations`; never a uid, pk, title or board name of anything outside it. Import never looks up an existing card or board for a link.
2. **Every board in a bundle passes that board's export gate** (`_can_export_at_min_role`) and Rule 8 field gating for the exporter's role on it. A board the exporter cannot export is left out, and links to it are dropped; the file carries no trace of it (no id, title or count).
3. **The export reads links through `parents_for_viewer` / `children_for_viewer`**, never the link table directly; `test_card_link_transport_parity.py` and the Rule 10 row change to REST-parity assertions in the same MR. `board_flows_for_viewer` may suggest which boards to include, but it omits archived pairs, so it is not the link source.
4. **Import applies the structural link rules to the file**: parent board flag on (relaxed for a group import by the 2026-12-24 note below, #3513) and child board flag off, never one board, one parent per child, one child board per parent, a child is never a parent, at most 100 children. A link that breaks one is dropped and counted in `skipped`, never fixed up. `needed_at_column` and `default_child_board` may only name a column or board in the bundle.
5. **`CardParentUnlink` is never exported or imported**: it is the only exception to "no new child under an archived parent".
6. **All boards in one transaction**, all or nothing; each board's group placement passes Rule 6; one Rule 5 user pool for the whole bundle; links recorded under the importer.
7. **Caps are per bundle**: the row cap counts across all boards, plus a board cap; the export is bounded by the same board cap.
8. **A bundle is its own marker in the file**, and the single-board importer refuses it with a `400` rather than importing one board. Each board entry uses the single-board format, so its validators run unchanged.

**Left to #2972's architect:** the board cap, whether a bundle counts once or per board against `BoardImportThrottle`, and whether the exporter picks boards or starts from one board's connected set.

## Dated notes

- 2026-12-16: owner accepted the recommended option (B for #2972, A stays the rule for a single-board export); #2762 closed. The eight constraints above are now binding on #2972.
- 2026-12-21: decided with the rbac review (#2972): the estimate lists a board the caller holds a role on but cannot export as `included: false` (id and name only), because holding a role is what lets a caller see the name; a board with no role is never listed, and no board left out of the file leaves a trace in it. The estimate is not counted against the export budget but keeps the default per-user throttle.
- 2026-12-21: built (#2972): `boards/views/group_bundle.py`. What was left to the architect: at most 20 boards; a bundle counts once against the board import and export limits; the exporter names a group, and every exportable board directly in it is included. "What the code does today" above describes the code before that.
- 2026-12-21: **Open question (owner):** #2972's Direction bullet 2 ("child boards land in a group by default, or prompt") is not built and has no ruling. Nothing here decides it; the requirement stays open on #2972 until the owner rules.
- 2026-12-24: sample boards use the bundle (#3507): `GET /boards/samples/{id}/bundle/` serves a sample and its child board as one group export, put together on request from the two single-board samples and link data in the sample manifest. The constraints above are unchanged: the single-board samples still carry no link, and the pair goes through `POST /groups/import/` like any other file. One import rule was missing and is added: `links[].planned_released_at` moves with the child board when that board's `date_anchor` moves its dates. An export writes no `date_anchor`, so an ordinary group export imports as before.
- 2026-12-24, owner-accepted (#3513): constraint 4 is relaxed for a group import. "Parent board flag on" no longer applies: a link whose parent is on a board with **Cards on this board can have children** turned off is accepted, as REST keeps such a board's leftover parents (#2446), and the setting stays off on the imported board, where the per-card rule (`card_links.card_can_have_children`) then lets those parents get more children and no other card on that board. The other rules of constraint 4 stand. Since the board flags no longer guarantee them, "never one board" is checked explicitly and "a child is never a parent" is checked per card across the file's entries: the later of two conflicting entries is dropped and counted, whichever is listed first. The fallback (leave these links out of the export and count them in its dialog) was not needed. `bundle_version` stays 1. Built in `boards/views/group_bundle.py` (`_resolve_link`, `resolve_links`).
- 2026-12-25 (#3512): the dialogs say what an export loses, before the download. The estimates, never the files, carry `links_left_out`: links with one end in the file and the other on a board that is not in it and that the caller can open. Links to a board the caller can't open are not counted, so the number is a minimum. Counting them would total hidden links across boards, which no other read gives. Constraint 2 stands: the file carries no title, id or count of anything left out. Constraint 3 stands for the file's links; the count is one per-viewer query, `card_links.links_left_out_for_viewer`. The single-board estimate also says whether the caller can export the board's group (`can_export_group`).

To reopen R, first show that a same-instance file can be established without trusting the file, and get the owner to lift #1104's first constraint.

> **Note (2026-12-22, #3405):** the finished "If the owner approves" checklist was removed from this record. Git history has it.
