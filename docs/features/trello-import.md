# Import a Trello board in minutes

<a id="import-from-trello"></a>

<span class="vb-version" title="Added in 1.2">1.2+</span>

Export the board from Trello as JSON, click **Import** on the Dashboard or a group page, then **Import a Trello export**. Review the preview, and Visiban creates a **new board** from it.

**Why it matters:** Lists, cards, labels, checklists, comments, and attachment links come across, and a preview shows how they map before anything is created.

!!! note "What is not supported"
    - Importing into an **existing** board. The import always creates a new board.
    - Attachment files. Only attachment links are imported, as card references.
    - Jira or other tools. Only Trello JSON exports are supported.

**By the numbers:** files up to 25 MB by default (administrators can change this with `IMPORT_MAX_SIZE_BYTES`), 5,000 cards, 10 imports per hour. See [Limits](#limits).

## Export your board from Trello

1. Open the board in Trello.
2. Open the board menu and choose **Print, export, and share**.
3. Choose **Export as JSON** and save the file.

Files up to 25 MB are accepted by default. Administrators can change this limit with `IMPORT_MAX_SIZE_BYTES`. See [Import limits](../administration/limits-import.md#import-limits).

## Start the import

1. Go to the **Dashboard**, or open a group page.
2. Click **Import**.
3. Click the **Import a Trello export** link.

From the Dashboard, the new board is created in your personal boards. From a group page, it is created in that group, and you must be an admin of the group to import into it.

## Step 1: Choose the file

Click the drop area and select your Trello `.json` file, or drag the file onto it. Then click **Continue**.

Visiban uploads the file and reads it. Nothing is created yet.

## Step 2: Review and configure

The review step shows what the import will create. Change any option you like. The summary updates as you go, and nothing is created until you click **Create board**.

**Board name.** Defaults to the Trello board name. The text below the field tells you where the board will be created.

**Warnings.** If some Trello data cannot be imported, a warning box lists it. Everything else still imports normally.

**Summary tiles.** Counts of columns, cards, labels, checklist items, comments, attachments, members, and checklists.

**Columns.** Each Trello list becomes a column, in the same order.

If the export contains archived lists, turn on **Include archived lists** to import them too. Their cards are imported as archived. A table shows each list, its card count, and whether it will be imported or skipped.

**Swimlanes.** Optional. Turn on **Make swimlane** for any Trello labels you want as swimlanes.

- A card goes to the swimlane of its first selected label, in that card's own label order.
- Cards with no selected label go to a default swimlane. Set its name in **Default swimlane name** (default: `Unassigned`). It must differ from the names of the labels you turned into swimlanes.
- Unnamed labels can't be swimlanes.
- If you select no labels, all cards go into a single swimlane.

**Members.** See [Member matching and privacy](#member-matching-and-privacy).

Click **Create board**. You see an upload progress bar, then **Creating board…**.

**Watch out:** keep the window open until it finishes. The import runs while you wait (there is no background job yet), so very large boards can take a minute.

## What gets imported

| Trello | Visiban |
|--------|---------|
| Lists | Columns, in the same order. |
| Cards | Cards with the title, description, due date, archived state, and original creation time. |
| Labels | Labels. |
| Checklists | One checklist per card. |
| Comments | Comments, with their original timestamps. |
| Attachments | Each attachment link becomes a card reference. |
| Members | Matched to Visiban users when possible. See below. |

**Yes, but:**

- **Lists:** archived lists are skipped by default. If you include them, they are imported along with their archived cards.
- **Cards:** the title holds up to 500 characters. The due date is imported as a date, in UTC.
- **Labels:** each Trello color maps to the closest Visiban color. Unnamed labels are named after their color. Duplicate names get a " (2)" suffix.
- **Checklists:**
    - Visiban supports one checklist per card, so multiple Trello checklists are combined, and each item is prefixed with `Checklist name: `.
    - New in 1.3: each item keeps its due date and its assigned member (matched like card members, see below).
- **Comments:**
    - Posted under your name with the Trello author's name kept beside it. See [Comment authors](#comment-authors).
    - Comments over 10,000 characters are shortened; card descriptions over 50,000 characters are too. The preview warns when this happens.
- **Attachments:**
    - The reference has the attachment's name as its title and sits in the card's References section. The files themselves are not copied.
    - *Changed in 1.3:* links are imported as card references.
    - A link that is not `http` or `https` is left out.

**Not imported:** Power-Up data, custom fields, start dates, stickers, attachment files, votes, and covers. The preview lists what applies to your board.

## Member matching and privacy

Visiban matches a Trello member to a Visiban user when the Trello username equals the Visiban username, ignoring case.

Only people you can already see in Visiban are checked: people who share a board or group with you, and members of the target group. Site admins can match everyone.

!!! note "Why the preview does not name matched people"
    The preview shows only **how many** members matched, never who. This stops the import from revealing which accounts exist on the instance. People who did not match are listed by their Trello name.

**Add matched members to this board** is off by default.

- **On:** matched users become board members with the Member role. They are assigned to their cards (the first matched Trello member on each card) and to their checklist items. *(1.3+)* Each person added gets a [board invite notification](notifications.md#board-invite-notifications) saying you added them while importing from Trello, unless they turned board invite notifications off (#2122).
- **Off:** cards and checklist items are unassigned.

A checklist item assigned to someone who did not match imports unassigned.

Either way, comments are attributed to you (see below). Apart from that board invite notice, importing sends no notifications: nobody is told about the cards, checklist items, comments or @mentions it creates.

## Comment authors

> **Changed in 1.2** (#1702)

Every imported comment is posted under your name, the person who ran the import, whether or not its Trello author matched a Visiban user. This matches how a [JSON import](export-import.md#import) records comments and [card history](card-history.md#imported-history). Each comment:

- keeps its original Trello time;
- keeps the Trello author's name as text in `imported_from_username`, shown after the time in the card's comment list, for example "imported, originally Ada Lovelace". The name is never matched to an account;
- starts with the plain-text line "(imported from Trello)", which names where the comment came from.

Because the comments are yours, you can delete them like any comment you posted. Comments imported by earlier versions are unchanged: they kept the matched user as the author (when **Add matched members** was on) or started with "Name (imported from Trello):", and carry `imported_from_username: null`.

## Limits

| Limit | Value |
|-------|-------|
| File size | 25 MB (configurable) |
| Lists | 50 |
| Cards | 5,000 |
| Labels | 200 |
| Checklist items | 20,000 |
| Comments | 20,000 |
| Members | 1,000 |
| Trello actions (activity, including comments) | 50,000 |
| Attachments | 20,000 |
| Previews | 60 per hour |
| Imports | 10 per hour |

Trello imports share the 10-per-hour import budget with the regular [board import](export-import.md#import).

Trello's own export includes only the most recent 1,000 actions, so older comments may be missing. The preview warns you when this is likely.

If your board exceeds a count limit, split it into smaller boards in Trello and import each one.

## Troubleshooting

**"File too large…" / "This file is too large for this server."** Your export is over the size limit (25 MB by default). The second message means a reverse proxy in front of Visiban rejected the upload before it reached Visiban.

Ask your administrator to check [Import limits](../administration/limits-import.md#import-limits).

**"This does not look like a Trello board export."** The file is not a board export from Trello.

Export the board again using **Print, export, and share** then **Export as JSON**. Make sure you choose the board export and not another file.

**"Unsupported file format."** Upload the `.json` file exported from Trello.

**"You don't have permission to create boards in this group."** You are not allowed to create boards in that group. Ask a group admin to add you, or import from the Dashboard to create a personal board.

**"Too many previews" or "Import limit reached".** You hit a rate limit. The message tells you how many minutes to wait.

**The window closed or the connection dropped while creating.** The board may already have been created. Check your boards before trying again.
