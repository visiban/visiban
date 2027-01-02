# Track progress and edit a card

Move a card from its panel, see time per column and edit its fields.

Part of [Cards](cards.md).

**Moving from the Card tab** <span class="vb-version" title="Added in 1.3">1.3+</span>: the first key fact is a bordered button with the card's column, for example **Review ▾** (larger on touch screens). Click it, or press <kbd>V</kbd> anywhere on the open card, to open a **Move to** popover: choose the destination swimlane and column from the dropdowns, then click **Move**.

- **Rules:** under every column the list shows its rules in one line, for example "Needs Design link · Stale after 14 days", even where a column's rules are otherwise hidden. Entry requirements that are turned off are left out. The board's **Move to…** menu, the selection toolbar's **Move to...** and the command palette's **Move card to…** show the same line. The summary's **Move to…** picker shows the chosen column's rules under it; the **Children** tab's Move dialog, and the one in the board's Children view, show it under each column of the child's board.
- **Limits** are enforced as for drag-and-drop. A blocked move's popover names the column and shows the limit's numbers.

    For a soft WIP or weight limit, board admins also get **Move anyway (admin override)** there; the card's assignee gets **Move anyway (assignee override)**, [when enabled](board-column-limits.md#letting-a-cards-assignee-move-it-anyway) and unless they assigned the card to themselves. Hard WIP limits have no override.
- **Who can't:** Collaborators and Viewers see the column as plain text.

    A Member sees plain text on a card assigned to someone else that they did not create, with the reason, for example "Assigned to Jordan. Ask Jordan or a board admin to move it." That card's **Move to…** menu on the board shows the same sentence instead of the column list.

**Hidden on this board <span class="vb-version" title="Added in 1.3">1.3+</span>:** when the board has [card sections](board-card-sections.md#card-sections) switched off and this card still holds values in them, one line lists them, for example "Hidden on this board: Weight 3 · Priority High". The values stay saved. Board admins get **Turn back on**, which opens **Board settings → Cards**; everyone else reads the line only.

**Section chips <span class="vb-version" title="Added in 1.3">1.3+</span>:** on a **Card** tab taller than the panel, a chip row stays at the top of the body (a card that fits has none): **About**, **Progress** (checklist done and total), **Links and files** (item count) and **Connected** (relation count).

- Click a chip to scroll to its section, opening it if collapsed; the section you are reading is highlighted.
- The row is one Tab stop: <kbd>←</kbd> and <kbd>→</kbd> move between chips (wrapping), <kbd>Home</kbd> and <kbd>End</kbd> go to the first or last.
- A loading count shows no number. A section with nothing in it has no chip (see below).

**Time per column <span class="vb-version" title="Added in 1.3">1.3+</span>:** **Progress** lists every stay of the card in a column, oldest first, with how long it lasted and when, under one bar split in proportion.

The current stay is in bold and marked **(current)**. If the card comes back to a column, each return says which visit it is and the total time in that column. The total is left out when any stay in that column was not measured.

- **Lanes:** a move to another swimlane in the same column is its own line naming the column, for example **Lane change in Doing: East to West**, marked on the bar by a thin line instead of a gap.
- **Unrecorded moves:** a card that left a column without a recorded move (for example a Django admin edit) and came back reads **Returned here; the trip in between was not recorded**, even when it came back to another swimlane. One case cannot be told apart and reads as a swimlane change: the card came back to another swimlane and then left again without a recorded move (tracked in [#3631](https://gitlab.com/visiban/visiban/-/issues/3631)).
- **Blocked time:** each block is listed under the stay it happened in, and drawn in red under the bar.
- **Archived cards** stop at the date they were archived. A restored card starts a new line, **Restored from archive**; the time in the archive is not counted.
- **Not measured** means the card's history does not say how long that stay was, for example after a change made in the Django admin.
- A card with no recorded moves counts from its creation. A card with more than eight stays shows the latest eight, with a button for the earlier ones.

It updates when the card moves, is archived or is blocked, including by someone else. If it fails to load it says so, with **Retry**. Who made each move is on the **Comments and history** tab.

Section headings show item counts, for example **Attachments 2** and **Relations 0** (a zero is shown; a loading or failed count shows no number). The counts update as you add and remove items.

If the comments, the checklist, **Links and files** or the relations fail to load, that section says so for everyone who can open the card, with **Retry**, and never looks empty. The Checklist heading is unchanged.

The panel contains all editable fields in two tabs (three on a card that can have children, which adds **Children** after **Card**):

- **Card** — the parent link, blocker, Next action, assignee and due date, then the sections: **About** (description, priority, labels, custom fields, checks, weight and any extension sections), **Progress** (the column's definition of done, the checklist and **Time per column**), **Links and files**, and **Connected** (relations). The title, key facts, tabs and footer stay in place while details scroll. On a phone the header is more compact, the key facts scroll with the details, and **Archive card** and **Delete card** come at the end of the **Card** and **Children** tabs instead of a row pinned under the **Move**, **Add** and **Comment** bar. While checklist, attachments and comments load, those sections show placeholders and **Archive card** waits.
    - <span class="vb-version" title="Added in 1.3">1.3+</span> An empty checklist, **Links and files** or **Connected** shows no heading; one **Add to this card** row has a button for each (**Checklist**, **Link**, **File or image**, **Related card**) that shows the section ready to add to. You only see buttons for what you can add (a viewer sees no row; the public demo shows only **Checklist**). A section still loading or failed to load keeps its heading, and one you emptied stays until you open another card.
- **Comments and history** — the card's discussion thread, then the movement and activity timeline under it. See [Card History](card-history.md).

**Edits by other people:** the open card follows their changes to the title, description, priority, assignee, due date, Next action and pull or merge request link. If you are editing one of the title, description, due date, Next action, link or a text, number, URL or date custom field when it changes, your text is kept and a note says it changed elsewhere. Saving replaces it (for the due date or a custom field, on leaving the field or pressing Enter, never on its own). **Use theirs** (title, due date, Next action, custom fields), **Escape** (title, due date, Next action), or **Cancel** (description, link) takes theirs.

**When a change can't be saved:** if a change to the title, labels, assignee, due date or priority is refused or never reaches the server, the field goes back to its saved value (a typed title stays in its field to retry) and a message under the card's header says why, for example "Couldn't save the due date. Check your connection and try again." The message uses the server's reason when it gives one and stays until your next change saves. A custom field, the Next action and the pull or merge request link show a failed save beside the field itself. If you switched tab or collapsed the field's section before the save failed, that place is gone, so the same message under the header names the field ("Couldn't save Platforms. …") until that field's next save.

**Who can edit:** members can edit the content of cards they created: title, typed Next action, due date, description, priority, labels, custom fields, checks and their plans, weight, and the pull or merge request link.

On someone else's card these are read-only and a note says "Only the card's creator or an admin can edit this card's details." Board owners, admins and moderators can edit any card. Moving, commenting and the checklist have their own [role rules](rbac/roles.md).

<a id="checklist"></a>

Each card belongs to exactly one column and one swimlane. Cards have:

| Field | Description |
|---|---|
| Title | Required; saved when you leave the field or press Enter, or if the card closes or you leave or hide the page first, unless someone else renamed the card meanwhile |
| Description | Rich text with a toolbar (bold, italic, code, lists, heading, blockquote). |
| Priority | `low` / `medium` / `high` / `urgent`; only High and Urgent draw a chip, at Comfortable and Standard |
| Assignee | Any board member |
| Labels | Board-scoped, multi-select; displayed on the card as a neutral chip with the label's color as a dot and the full name |
| Due date | Optional; saved when you leave the field or press Enter, so a date typed digit by digit is saved once, whole (a date you picked is also saved if the card closes or you leave or hide the page first, but a year still being typed is not). **Escape** puts the saved date back. On a card with no date, days before today (in your time zone) are disabled in the picker. The date is shown in the footer at Comfortable and Standard (words, with a flag icon when overdue) and in the status line when it applies |
| Weight | Numeric effort estimate, 0 or more (default 1); on the card face only while the board has an active weight limit. A negative weight saved before 1.3 is kept and counts as 0 in weight totals |
| Checklist | Sub-tasks with checked state, an optional assignee and due date per item, and a progress bar with a session-only **Hide completed** toggle. An item's date is saved when you leave the field or press Enter, or if the card closes or you leave or hide the page first, unless the year is still being typed. **Escape** discards it. If someone else changes it while you are picking, a note shows theirs with **Use theirs**, and only leaving the field saves over it. |
| Attachments | Files up to 10 MB (configurable via `MAX_UPLOAD_SIZE_BYTES`) |
| Comments | Threaded, visible to all board members |

**Yes, but:**

- **Description:** it is stored as markdown. See [Card Descriptions](card-descriptions.md).

Limits and exceptions:

- **Checklist:** a line under the add-item field reads "Steps for this card only." (on a card that can have children it adds "For work with its own workflow on another board, use the Children tab."). For that, or a check every card in a column needs, see [Breaking work down: which tool?](breaking-work-down.md)
- **Comments:** type `@` to mention a member. Timestamps are relative ("5m ago", "3h ago") when recent, full date and time when older. See [Rich comments and inline images](cards-comments.md#rich-comments-and-inline-images).
- **Edit a comment** *(1.3+)* with **Edit** beside its delete button (Ctrl or Cmd+Enter saves, Escape cancels). It shows "edited", only newly @mentioned members are notified, and the edit is recorded in the card's [history](card-history.md).
- **Drafts** *(1.3+):* an unsent comment is kept for the card until you post it, empty the box or sign out. It stays in that browser tab and is never sent to the server.
- **Unsaved comment edits** *(1.3+):* an edit you haven't saved is kept the same way, also when your session ends or you close the card. The comment then shows **Unsaved edit** with **Resume editing**. Saving, **Cancel**, deleting the comment or signing out drops it. If the comment changed since you began, the editor says so and shows the saved text: **Save** replaces it, **Cancel** keeps it.
- **If your role drops to viewer** *(1.3+):* an unsent comment or unsaved edit stays on screen, read-only, with **Copy text** and **Discard text**. Nothing is sent.

## Next action

*Added in 1.3.* The card panel shows a **Next action**: what happens next on this card. Anyone who can edit the card can type one (up to 200 characters); it shows as plain text and every change is in the card's history. It saves on leaving the field or pressing Enter, and also if the card closes or you leave or hide the page first, unless someone else changed it meanwhile. Two quick changes to it, or to any other card field, are sent one after the other, so the last one wins. If you close the page while both are still being sent, the older one can still win (tracked in [#3522](https://gitlab.com/visiban/visiban/-/issues/3522)).

When nobody has typed one, the panel shows, first match wins:

1. the first open checklist item, items assigned to the card's owner first, then by due date;
2. the first open child card, on this board or on another board, by due date (only on a board whose cards can have children, or a card that already has some; elsewhere the rule text under the value leaves this step out).

A line under the value says where it came from (for example "checklist item 4 of 7 · Jae · due Dec 4"). Child cards on a board you can't open read "Linked card you can't open" and name nothing. Next actions planned per check stay in the card's **To finish** section and are not part of this chain.
