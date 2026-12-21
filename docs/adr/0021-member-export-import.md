# ADR 0021: Board members and roles in JSON export and import

<a id="member-export-import"></a>

| | |
|---|---|
| **Status** | Proposed, implemented as recommended, owner sign-off pending (#1441). Dated 2026-12-12. The owner's ruling goes in a dated note under this record. |
| **Date** | 2026-12-12 |
| **Issues** | #1441 |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**The question:** #119 dropped its Members and Member roles flags because the JSON export carried no member data. #1441 asks for the members and roles in the export and an opt-in import that maps them to existing accounts. Three sub-questions: does the file carry emails, which accounts may an import match, and what may an import grant?

## What the code does today

- **Exports carry usernames only.** Assignee, author, actor, plan owner and swimlane default team are all usernames; no export carries an email. The JSON export is open to any board member at or above the board's `export_min_role` (viewer by default, #384, #843) and every export is logged in `BoardExportLog` (#842).
- **Every board member already sees the roster with roles.** `/full/` `members` returns each member's `user` (id, username, display name, avatar) and `role` to any reader (Rule 5).
- **Imports resolve names only within the importer's pool** (Rule 5, `trello_import.visible_users`): the importer, co-members of their boards and groups, and the target group; everyone for a site admin or all-content user. An import always creates a new board, with only the importer as `admin` (#2762's record: import never touches an existing board).
- **The Trello importer already adds matched members** (`add_matched_members`, off by default): matched by username within the same pool, always as `member`, each told with a `board_invite` notice (#2122). That is OSS today.
- **`User.email` is not unique; `username` is** (case-insensitively, `unique_username_ci`).

## Threat model (STRIDE, per trust boundary)

| Boundary | Threat | Finding | Control |
|---|---|---|---|
| Export to file | **I** | Emails would hand every viewer with export rights a contact list they cannot get from the product, and a file outlives the membership | Usernames and roles only, which `/full/` already shows the same reader. Direct membership rows of active users; no moderator flag, no site-admin flag, no all-content flag, no group-derived or owner-implied rows |
| File to import | **S** | Matching by email picks an arbitrary account when two share an address, and the uploader chooses the address | Match by username only (unique), case-insensitively, never by email or display name |
| File to import | **E** | A file could put any account on the instance onto a board, or make someone an admin | Matches only within the Rule 5 pool, the same as every other name in the file. Roles are capped at the invite ceiling (`BoardInviteLink.GRANTABLE_ROLES`: member, collaborator, viewer); `admin` imports as `member` and is counted. Moderator, group and site roles are never written |
| File to import | **E** | A direct row outranks the group role, so a file could lower someone's access or add a row that changes nothing | No row when the person already holds that role or higher on the new board through its group, or has all-content access; the same rule as invite redemption (`_would_create_membership`) |
| File to import | **I** | The summary counts could tell the importer which usernames exist on the instance | Not in the pool, inactive and nonexistent all count as `unmatched`, the same as assignees (Rule 7 shape) |
| Import to people | **R** | A file could put someone on a board without their knowledge | Each person added gets the `board_invite` notice an ordinary member add sends (#2122), after the commit, except people who turned `notif_board_invite` off: they are added without a notice, the same as the members endpoint. The importer sees who was added in `import_summary.members.added_members` |
| File to import | **S** | Usernames are local to one instance: a restore onto another instance, a deleted owner or a self-service rename can match a different person than the file's author meant | `added_members` (`{username, role}`, role after the cap) tells the importer exactly who got a row; it discloses nothing new, since the importer is the new board's admin and reads the roster anyway. The dialog toggle (built, #1441) cannot preview who will match, since matching is server-side and a preview would reveal who is in the pool; it says so in its helper text and the result note lists who was added |
| API to database | **D** | A long member list | With `import_members` the list is capped at 1000 entries (`_IMPORT_MAX_MEMBERS`; off, nothing reads it); one pool query for every name in the file (assignees, plan owners, swimlane default team names and, with `import_members`, member names), and every one of those names counts toward the same 1000 distinct-username cap; the group-role lookup for the matched people is one query, not one per person |

No existing board is read or written, and nothing here crosses the OSS/enterprise extension surface.

## OSS or enterprise

**OSS.** The small-team test: a team restoring or copying its own board needs its people back on it, and re-adding each by hand is the gap #119 left. It is the same operation the Trello importer and the members endpoint already ship in OSS. SCIM and directory sync stay enterprise: they create, deactivate and re-role accounts from an identity provider. This creates no account and touches no group or site role; it only adds existing accounts the importer can already see to a board the import creates.

## Contract (implemented)

- **Export:** a top-level `members` list, `[{"username": ..., "role": ...}]`, sorted by username, after `relations`. Additive: `schema_version` stays 2 and an older importer ignores the key.
- **Import:** a JSON-only option `import_members`, default `false`, echoed in `options_applied` only when sent. Off, the `members` key is ignored and no membership is created beyond the importer's. On, each entry is matched as above; the first entry for a name wins; a malformed entry, a duplicate, the importer and a person who needs no row are skipped. `import_summary.members` reports `in_file`, `added`, `unmatched`, `role_capped` and `skipped`, present only when the option was `true`. A `members` value that is not a list, or longer than the cap, is a `400` whether or not the option is on, like `relations`.
- **CSV** carries no members and refuses the option as unknown.

**Limits listed for owner sign-off (no cap added):** one import can notify up to 1000 people (the username cap), so about 10,000 notices an hour at `BoardImportThrottle`'s 10 imports an hour. That is the same shape as the Trello importer's `add_matched_members`; each recipient can opt out with `notif_board_invite`.

**Limit listed for owner sign-off (no code change):** the import writes no per-member `member.added` change-feed row (the members endpoint does); the record is `board.created` with the actor, `import_options` and `member_count`. The Trello importer's matched-members path has the same gap, and an enterprise audit consumer of `BOARD_EVENT_HOOKS` sees only the count today. Options: per-member `member.added` rows with the importer as actor for both importers; the added user ids in the `board.created` payload; or accept it.

**Note for future guards:** both importers write `BoardMembership` with `bulk_create`, which sends no `post_save`, so any future board-member guard for directory-managed groups (#3063, open) must cover them explicitly.

**Dialog:** the import dialog has an "Include board members" option (#1441), off by default and shown only when the JSON file lists members. It sends `import_members: true` only when ticked and reports `import_summary.members` as notes after the import (unmatched people as one count). A `.zip` archive is not read by the dialog, so it does not offer the option; the API still accepts it.

## If the owner approves

Add a dated note under this record and change **Status** to Accepted. To let an import grant `admin`, raise the cap here and in the import together; the cap is one constant (`_IMPORT_MEMBER_ROLE_CAP`). To carry emails, first answer how a non-unique email is matched without guessing.
