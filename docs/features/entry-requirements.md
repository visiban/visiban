# Entry requirements

<a id="entry-requirements"></a>

!!! info "New in 1.3"

Entry requirements let a column say what a card needs before it enters: an
amount above a threshold, a field filled in, a check done, or a whole
field set complete. They are the enforceable form of a [column policy's](column-policies.md)
entry criteria.

## What a requirement can check

| Field type | Conditions |
|---|---|
| Text, URL, date, dropdown, person | is filled |
| Number | is filled, is more than, is at least, is less than, is at most |
| Multi-select | is filled, has at least N choices |
| [Check](dimension-fields.md#dimension-fields-13) | is done, is filled. *Not applicable* in a swimlane counts as done. |
| Checkbox | Can't be required yet. |
| A [field set](swimlane-fields.md#field-sets) | every field in the set is filled (checkbox fields are ignored) |

A column can have up to 10 requirements. All of them must be met.

## Enforcement modes

Each column chooses one mode. New requirements start in **Warn**.

- **Warn**: the card moves in and a toast says which requirements were not
  met. The move is recorded with what was not met: the card's Comments and history tab and
  the board's History show "· N entry requirements not met" on that move, and
  the record names the requirements, never the card's values. The note is plain
  text, not an alert: it records what was true at that move. If your team doesn't
  keep those fields up to date on this board, a board admin can turn the column's
  requirements off; the conditions stay saved.
- **Block**: the move is refused. A board admin can move it anyway with a
  reason, and so can the card's assignee when the board allows
  [assignee overrides](board-column-limits.md#letting-a-cards-assignee-move-it-anyway). The reason is visible to everyone on
  the board and is saved to the card's history.
- **Hard**: the move is refused for every role.

Turning a column's requirements off keeps them saved, so you can turn them
back on later. Saving an empty requirement list is different: it removes
every requirement and turns the mode off.

Over MCP, **Block** acts as **Hard**: an MCP tool call can't send an override
reason, so a move that would need one is refused.

## When a move is refused

When a **Block** or **Hard** column refuses a move, the notice lists what the
card still needs ("Needs: Amount more than 50,000 and Owner filled.") and
offers **Fill in and move**. It opens a short form, "Required to enter
{column}", with one field per unmet requirement and the rule it must meet.
**Save and move** saves the values and then moves the card:

- If the save fails, the form stays open with your values and says why.
- If something is still not met, the form stays open and shows what is still
  needed. If you cannot move it anyway, it also says who can clear it.
- If only a WIP or weight limit still stops the move, the form closes and the
  limit notice says your values were saved.

On a phone a refused move shows no notice. A sheet opens from the bottom of
the screen instead: "Can't move to {column}", what the card needs (and any
WIP limit it also hits), then **Fill in and move**, **Move anyway** when you
can override, and **Cancel**.

- **Fill in and move** opens the form as a sheet too, with **Save and move**
  above **Cancel**.
- **Move anyway** asks for the reason; canceling the reason takes you back to
  the first sheet.

Viewers and collaborators can't edit a card's fields, so they get no actions.

On a **Block** column, a board admin also sees **Move anyway (admin
override)**, and the card's assignee sees **Move anyway (assignee override)**
when the board allows it and someone else assigned the card to them. A member
who assigned the card to themselves is told a board admin needs to move it.
When the card's assignee could override and you are someone else, the notice
asks you to ask them or a board admin. Any other member sees "A board admin can
move it anyway."

Moving anyway asks for a reason (required, at most 500 characters), which is
visible to everyone on the board and saved to the card's history. One reason
covers every limit the move trips, entry requirements and WIP together.
**Hard** columns offer no override to anyone. The notice says so, and adds that
only a board admin can change the column's requirements. A board admin is told
to change them in **Column settings** instead.

When you create or add a child card into a column that refuses it, or move one
with a child card's **Move**, the message lists what it needs and says that only
a board admin can change the column's requirements. A board admin is told to
change them in **Column settings**.

When you restore an archived card into a column that refuses it, the message in
the **Archived** tab lists what it needs. On a **Block** column, whoever can
move a card anyway gets **Unarchive anyway**, which asks for a reason. See
[When a restore is refused](card-archiving.md#when-a-restore-is-refused).

The card's own **Move** control and the card preview's **Move** behave the same
way: when the move is refused they list what is still needed, **Fill in** opens
the same form for the column you were moving to, and **Move anyway** asks for a
reason in place. **Save and move** in that form makes the move you tried, even if
you already closed the notice.

In a **Warn** column the move goes through, and the notice's **Fill in** opens
the same form, titled "Needed for {column}", with **Save** only.

### On the card

Under the column name, the card says "1 entry requirement for Proposal not
met", or "Moved in anyway · 2 not met" after an override. Each field the
column still needs is marked "Required to enter Proposal", or "Needed for
Proposal" when the column only warns.

A field set that holds one opens to at least its summary, which names the
fields, so a collapsed set never hides the reason; you can still collapse it
again. With no field sets, the Custom fields section opens for the same reason.

**Bulk moves never override.** Cards a column's requirements refuse stay where
they were, and one notice sums it up: "3 moved, 2 held at Proposal: entry
requirements not met." Choose **Select held cards** beside it to narrow the
selection to the held cards, so you can open each one and fill it in.

## When requirements are checked

- Moving a card **forward** into the column (from a column to its left).
- Creating a card directly in the column.
- Restoring an archived card into the column.

They are not checked when a card moves backward, changes swimlane inside the
same column, moves between sub-columns of a column, or changes weight. A card
already in the column is not affected when a requirement is added, and
clearing a required field later is allowed.

They also do not stop you when you
[put back a card you just moved](board-column-limits.md#putting-a-card-back),
even when that column is to the right or **Hard**: the card returns to where it
was a moment ago. A **Warn** column still flags the card.

These checks are the same in the web app, the [REST API](../api/card-moves.md#entry-requirements-since-13)
and [MCP](mcp-server.md): an API client or an AI agent can't move a card
past a column's requirements or WIP limits that a person in the web app
couldn't. Over MCP no override is possible (see above).

Board import and the demo seed commands restore boards as exported and are
not checked.

## Changing or deleting a field a column requires

Board settings tells you which columns use a field before you change it.

- **Deleting a field** also deletes every entry requirement that names it. The
  **Delete field?** dialog lists those columns: "This also removes the entry
  requirements that use it on Proposal, Commit (off)." *(off)* marks a column that
  keeps its requirements but doesn't check them. Cards no longer need the field to enter.
- **Removing a choice** from a dropdown, multi-select or check asks before
  **Save field** saves, and names every column that uses the field.
- **A change that leaves a requirement no card can meet** asks the same way and says why:
    - a column needs at least 3 choices and the field will have 1,
    - no choice of a check will count as done, or
    - the condition doesn't work with the field's new type.

The save is never refused, and Visiban never rewrites the requirement for you. Until
you change it in **Entry requirements**, a **Hard** column refuses every card that
isn't already filled in. A condition no card can meet shows a warning
under it there ("Tags has only 1 choice, so no card can meet this."), also when you
type a number higher than the field's choices.

Renaming a choice in the field editor, adding one, or reordering them doesn't ask.

Deleting a [field set](swimlane-fields.md#field-sets) names the columns that lose a
**Whole field set complete** requirement. Deleting a field that is only *in* such a
set isn't listed: the column still requires the set, without that field.

API callers get the same lists; see
[Entry requirements a change touches](../api/board-custom-fields.md#entry-requirements-a-change-touches-since-13).

## Export and import

A board export carries each column's requirements and mode, naming fields and
field sets by name rather than by id. Importing the file restores them on the
new board.

- A requirement whose field or field set name matches nothing in the file is
  skipped, and so is one the field's type can't take (for example a
  "has at least N choices" condition on a number field, or a count below 1);
  each skip is listed in `import_summary.warnings`.
- A column left with no requirements imports with the mode off.
- Override history is not exported.

## Which swimlanes a requirement applies to

You don't choose swimlanes for a requirement. It follows the field set its
field belongs to: a field in a set shown only in some swimlanes is required
only in those swimlanes, and an ungrouped field is required everywhere.
Deleting that set, or moving the field out of it, makes the requirement apply
in every swimlane; the field set editor lists the affected requirements before
you save.

## On the board

The board shows which cards don't meet their column's requirements, computed in the browser from the board itself, so it costs no extra request:

- **Card face.** A card that doesn't meet the requirements of the column it is in, in its swimlane, shows "1 requirement unmet" (or "2 requirements unmet") after its status line. The dense layout shows "2 unmet".
    - A card that an admin, or the card's eligible assignee, moved in past a Block column with an override shows "Overridden · 2 unmet" instead.
    - The override counts for the current visit to its column only: a card that leaves the column and comes back in without an override shows the plain unmet line again.
    - Clearing a required value after a card entered the column is allowed and shows the same line.
    - The line goes away once the card meets every requirement, or leaves the column.
- **Column header.** The header stays one stats line, with a marker when cards do not meet the rules.
    - Hover or focus the column name to read the rest in a tooltip: the mode and the swimlanes the rules cover ("Entry: Block · Enterprise, Mid-market") and "3 cards don't meet them". No swimlane names show when a rule covers every swimlane, and "· 3 lanes" shows beyond two. Screen readers hear the same detail.
    - A collapsed column shows the mode glyph and reads out the mode and the unmet count when cards in it do not meet the rules, and otherwise only for board admins or with **View › Show column rules** on. Without the glyph, its stale-card count can take the slot.
    - For everyone else the tooltip and screen-reader detail follow the same rule.
    - While cards in the column are unmet, the marker is a button for every role. Select it to show only that column's unmet cards, including ones your other filters hid. The first one is scrolled into view, and its swimlane is expanded if every match is in a collapsed one.
    - A swimlane holding one of those cards is shown while the filter is on, even if you hid it in View or a swimlane filter hides it. Under **Focus lane**, you stay focused and the other swimlanes holding one open too. Clearing the filter brings your hidden swimlanes and focus back as they were.
    - An **Unmet entry in Commit** chip appears in the toolbar. Its × or Escape clears it, and so does selecting the marker again. It also clears itself when the last unmet card is fixed, or the column is deleted.
    - Only one column filter is on at a time: it replaces a stale-card filter, and the reverse. It is not part of the URL or a saved filter, and it is held while Children, Matrix or Relations is shown.
    - On a tablet or other touch screen, the marker is on a second line of the column header, with the stale count and the stale threshold pill, so each is easy to tap.
    - On a phone, the column header shows **1 unmet**, which opens the same filter and switches to the sub-column that holds the first match.
- **Filter.** Filters › **Entry requirements**: Any, "Unmet entry requirements (N)" or "Overridden (N)". It is offered only when some column has a mode set, and it is saved with a saved filter.
- **Drag verdict.** Dragging a card forward into a Block or Hard column it doesn't meet shows a warning icon and "2 entry requirements unmet · Proposal" (a blocked icon for Hard) on the cell before the drop.
    - Screen readers hear "Column "Proposal" has 2 entry requirements this card doesn't meet. You can override." if you are an admin or the card's eligible assignee, "Admins can override." for anyone else (or "No one can override." on a Hard column).
    - That verdict replaces the column's policy "Entry: …" message and its confirm, since the move would be refused first.
    - A Warn column shows no verdict; screen readers hear that the move will be flagged.
    - From the moment you pick the card up, before you hover over it, every cell such a column would refuse is already marked with a light amber fill and a short warning icon and "Will refuse: needs Design link" (or "Will refuse: 2 unmet" when more than one field is missing). A Block rule you could override reads "Will refuse unless overridden: needs Design link" or "2 unmet, can override". See [Drag and drop](cards-moving.md#drag-and-drop).

Unmet is shown in amber, never red: a card that doesn't meet a requirement is not in error. Share links show none of this.

## Setting them up

Board admins set requirements in **Board settings › Rules & limits › Entry
requirements**, or from a column's **Column settings… › Entering this column**, which shows a read-only summary and links here,
which opens the same place with that column selected. Search **Find a setting**
for "entry requirements" to jump there.

1. Pick the column in the strip at the top. Each column's marker shows its
   mode: a plain ring for off, a warning icon for Warn, a lock for Block and a blocked icon for Hard.
2. Add conditions with **+ Field condition** (choose a field, then *is filled*,
   *is more than*, *is at least*, *is less than*, *is at most*, *has at least
   N choices* or *is done*, depending on the field's type) or **+ Whole
   field set complete**.

    A number condition's value box shows the field's format, such as `%` or
    `$`; type the number only.

    Every condition must hold. Checkbox fields
    can't be required yet. A column can have up to 10 conditions.
3. Choose what happens when a card doesn't meet them: **Warn** (let it in and
   flag it; the default), **Block** (board admins, and assignees when the board
   allows it, can move it anyway with a reason) or **Hard** (no override).
4. Select **Save requirements**. The "Applies to" line under the conditions
   shows which swimlanes they cover; it follows the field sets, so it is not
   chosen here.

    When it names swimlanes, a note below says "Set by the field set's lanes.
    Change them in Field sets.", and **Field sets** opens that section of
    Board settings.

While you edit, a line by **Save requirements** counts the cards in the
column just before this one that don't meet the conditions as written, for
example "12 cards in Discovery do not meet these requirements today."

When a save would newly stop some of those cards from moving in (a Block or
Hard save that is stricter than what is saved now), it asks first: "Save and
block entry? 12 cards in Discovery don't meet these requirements, so they won't
be able to move into Proposal."

**Save and block entry** saves; Cancel or
Escape goes back to the editor. Cards already in the column are not moved or
changed by a save.

Turning **Requirements on** off keeps the saved conditions but stops checking
them.

- A column with **Requirements on** and no conditions saves as off, and the
  editor says "Add at least one condition to turn requirements on."
- If the board has no card fields yet, the editor says "Add card fields first
  (Board settings > Card fields)." and hides **+ Field condition**.
- Switching columns with unsaved edits shows an inline Discard/Cancel prompt;
  Escape cancels it.
- Everyone else on the board reads one sentence per column and the note "Only
  board admins can change entry requirements."

When a move is refused, the notice reads "Can't move to {column}" and lists
what the card needs. An override always asks for a reason, which everyone on
the board can see.

After a Warn move, a notice says how many requirements are not met, with **Fill
in**, which opens the form with **Save** only. Screen readers hear the refusal
as a count (for example "2 entry requirements unmet"); the "Needs:" list is in
the visible body only.

Warn is announced after a move, including a move forced past a WIP limit.
Creating or restoring a card into a Warn column records the unmet list on the
movement and returns `entry_unmet`, but shows no toast yet.

Deleting a field set, saving a set so a field leaves a lane-limited set, or
changing a set's scope from swimlanes to all lists the requirements that would then apply in every swimlane before it goes
ahead.

## API

See [`PUT .../columns/{id}/entry-requirements/`](../api/board-columns.md#put-apiv1boardsidcolumnscol_identry-requirements-since-13)
and the [`entry_requirements_unmet` error](../api/card-moves.md#entry-requirements-since-13).
