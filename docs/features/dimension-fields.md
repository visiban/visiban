# Follow open and done work with checks (dimension fields)

<a id="track-open-and-done-work-with-dimension-fields"></a>

<a id="dimension-fields-13"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

A **check** is something every card needs settled, such as a security review. Underneath it is a **dimension field**: a dropdown whose choices each count as **open**, **done** or **not applicable**. The app says "check"; the API and this page's address keep "dimension".

**Why it matters:** A check (a security review, a legal sign-off) can be filtered by where it stands, planned with an owner and a date, and flagged when overdue.

Only dropdown fields can be checks. A choice with no setting counts as open. A card with no value reads **Not set**, which also counts as open. A value can move between any two choices, and every custom field change appears in the card's history with old value, new value and author.

## Make a field a check

<a id="make-a-field-a-dimension"></a>

Board admins set this up in **Board Settings → Card fields**:

1. Open a dropdown field with ✎, or choose **+ Add field** and pick **Dropdown**.
2. Turn on **Use as a check**.
3. For each choice, pick **Open**, **Done** or **Not applicable**.
4. Choose **Save field**.

While **Use as a check** is on, the field's type cannot be changed.

You can also use **Create and add** in [**Column settings… › Sub-columns & checks**](sub-columns.md#stage-settings) (choices "Done" and "Not applicable"), or the [custom fields API](../api/board-custom-fields.md#custom-fields-since-12): `is_dimension: true` and `choice_resolutions`, mapping choices to `open`, `satisfied` (shown as "done") or `not_applicable`.

- **Pins:** turning **Use as a check** on or off moves a pinned field to the other pin pool. If that pool is full (3 checks, or 2 other fields), saving unpins it.
- **Choices:** a renamed choice keeps its done/open setting; see [Rename a choice](#rename-a-choice). Removing one drops its setting, and cards that hold it read as open.
- **Checks in a column:** a column can show any of the board's checks. A board admin can mark a check not applicable for a whole swimlane, which overrides card values for display and keeps them. They count toward the 30-field limit.

### When a value last changed

Age in state uses when a card's value last really changed (`dimension_states` in the [card payload](../api/card-crud.md#get-apiv1boardsboard_idcardsid)); re-saving the same value doesn't count. A cleared check ages from when the card entered its column.

- Values set before 1.3 take the time from card history where it has the change, and otherwise read as unknown.
- Values written by CSV import or the seed and demo commands record no time and read as unknown.
- JSON export and import carry the time.

## Rename a choice

A card stores the name of its choice. When you rename a choice that cards use, the editor lists each rename with the number of cards that hold the old name, for example "Approved → Signed off: 12 cards and 3 archived cards".

- **Update these cards to the new name** is on by default. **Save field** then updates the cards with the choice, so a done card stays done. Each card gets a history entry with the old and new name, and its [age in state](#when-a-value-last-changed) does not restart. Archived cards are updated too.
- **Turn it off** and the cards keep the old name and read as open until someone changes their value.
- **You can swap two names** in one save, and rename one choice while removing another.
- **You cannot merge two choices.** If the new name is already a choice on the field, cards that hold the old name are not updated. Rename that choice too, or pick another name.

Two things do not follow a rename:

- **Color:** the renamed choice starts [automatic](custom-fields.md#choice-colors) again. A color belongs to the choice's name, as on every other field, and no card depends on it. The editor shows the reset color next to the new name, so you can set it again before you save.
- **Filters** that pick the choice by its exact name, saved ones included, keep the old name until you pick the new one. The filters in use are kept in each person's browser, where the save cannot change them, and updating only the saved ones would leave the two different. Following a rename is tracked in [#3500](https://gitlab.com/visiban/visiban/-/issues/3500).
    - **is any of** the old name no longer finds the updated cards.
    - **is none of** the old name no longer hides them, so they show again.
    - Filters on open, done or not applicable keep working.

This applies to checks. On other fields, [renaming a choice](custom-fields.md#renaming-or-removing-a-choice) never changes card values.

## Stop using a field as a check

<a id="turn-a-dimension-off"></a>

Turning **Use as a check** off hides every card's [plan](#dimension-plans-owner-next-action-target-date) for the field; it does not delete them. Turn it on again and each plan comes back as it was. The editor asks you to confirm.

| | While Use as a check is off | When you turn it on again |
|---|---|---|
| **Card values** | Kept and shown | Unchanged |
| **Plans** | Kept, but not shown, editable or exported | Back, with the same owner, next action, target date and last edit |
| **Open, done or not applicable, per choice** | Cleared | Every choice reads as **Open** until you set it again |

- **Exports:** a JSON export made while **Use as a check** is off leaves the hidden plans out. Turn it on before you export to include them.
- **Owners:** a plan whose owner's account was deleted meanwhile comes back Unassigned.
- **Past target dates:** an open check whose plan comes back past its target date counts as needing attention.

!!! warning "Deleting the field deletes its plans"
    Deleting the field deletes its values and plans for good, hidden ones included, and writes no card history. Plan edits made before then stay in each card's history.

**Yes, but:** the switch stays on, and says why, while:

- **A column's [entry requirement](entry-requirements.md) needs the check to be done:** change it in **Rules & limits** first.
- **A column shows the check:** remove it in **Column settings** first.

Taking a check off the last column that shows it also removes its swimlane "not applicable" marks. Stray marks left by a pre-release build are removed by the 1.3 upgrade or by turning **Use as a check** off, and dropped on import.

## Filter by a check

<a id="dimension-filters"></a>

In the [Filter panel](filtering.md#filter-panel), a check filters by where it stands:

| Filter | Matches |
|---|---|
| **Resolution** | **Open**, **Not set**, **Done** or **Not applicable** |
| **Unassigned** | Open or not set, with no [plan](#dimension-plans-owner-next-action-target-date) owner |
| **Stale** | Open or not set, unchanged for the [staleness threshold](notifications.md#staleness-threshold) or more |
| **Pick exact states** | The field's choices |

- **Resolution** follows the choice mapping: unmapped or removed values, and values left on a choice's old name, are **Open**, empty is **Not set**, and a lane marked not applicable makes every card **Not applicable**.
- **Stale** counts from [the last value change](#when-a-value-last-changed), or from column entry if cleared or unknown. A card with neither time is never stale.
- **Combining:** resolutions and exact states are **or**-ed, then **Unassigned** and **Stale** narrow them. Different fields are **and**-ed.
- **Chips:** one per part (`Security review: open, not set`, `Budget: unassigned`, `Legal: stale`); removing one keeps the others. The filter bar's control is read-only meanwhile: change it in the Filter panel, click it to open its editor, or remove its chip.
- **Saved filters** keep them; a release before 1.3 shows only the exact states, or no filter if none are picked.

## Pinned checks on the card face

<a id="dimension-chips-on-the-card-face"></a>

A board admin can pin up to **3 checks** with **Pin** in Board Settings → Card fields, a pool separate from the [2 pinned fields](custom-fields.md#pinned-fields-on-the-card-face).

At Comfortable and Standard density a pinned check shows as a chip under the title: its name plus a check mark (done), hollow circle (open), dashed circle (not set) or dash (not applicable), also spelled out in the tooltip ("Security: open") and for screen readers. One that [the card's column shows](sub-columns.md#sub-columns-and-tracks) appears once, with the column's checks.

A check **needs attention** when it is open and its plan's target date has passed; the row ends with an amber **N need attention** (the tooltip names them). Undated checks never count. Dense and compact layouts draw neither chips nor count, but screen readers still read them.

## Plan a check: owner, next action, target date

<a id="dimension-plans-owner-next-action-target-date"></a>

Each check on a card can have an owner (an assignable board member), a next action (up to 200 characters) and an optional target date. The plan is separate from the value: it can exist before a value, and survives clearing it.

**Set a plan** under [To finish](#dimensions-in-the-card-sheet) in the card's details, the [dimension plan API](../api/card-moves.md#dimension-plans-since-13), or the [MCP server](mcp-server.md)'s `set_dimension_plan` tool. Every open board updates live.

**Find the ones you own:** Home's [**My checks**](navigation.md#home) lists the open checks you own, including those with no value yet, across every board you can open, whoever the card is assigned to. A board whose **Checks** card section is off is left out.

**History:** each changed part gets an entry with old and new value and author, such as "Security owner: priya → marcus" (empty reads Unassigned). The next action is recorded in full. [Turning **Use as a check** off](#turn-a-dimension-off) hides the plan and turning it on shows it again, with no entry; deleting the field writes none either.

**Export and import:** JSON carries plans under `dimension_plans`, keyed by the check's name. Plans hidden because **Use as a check** is off are left out. An owner is matched only among people the importer can see, else Unassigned; a malformed entry, or one naming no imported check, is dropped.

CSV and board templates do not carry plans ([why](../adr/0019-dimension-plans-templates-csv.md#dimension-plans-templates-csv)). A [sample board](../getting-started/sample-boards.md) is a JSON import, so its plans come in, with target dates shifted along with the board.

## Checks in the card sheet

<a id="dimensions-in-the-card-sheet"></a>

A board with a check shows a **To finish** section in the card's details, after Custom fields. It lists the card's checks; the card says "To finish" so that they are not mistaken for its checklist. Its summary reads "2 of 4 done · 1 needs attention · 1 not applicable" (not applicable is left out of the count), and the **To finish** key fact at the top of the sheet jumps to it.

Needs attention shows amber with an icon and words. A board admin can turn the section off in [Board settings → Cards](board-card-sections.md#card-sections).

Each block shows the state (open, done, not set or not applicable), a value picker, and the plan: **Owner**, **Target date** and **Next action** (a counter shows from 160 of 200 characters). The picker sits beside the state, so you can change the value without expanding the block; the same value is still in **Custom fields**. You can also select the check's chip on the card face. Blocks are ordered when the card opens: needs attention, open with a target date (soonest first), open without one, then done and not applicable. Needs-attention and open ones start expanded; at 12 or more checks the done and not applicable ones fold behind one button.

- **Saving a value:** as soon as you pick it. A failed save goes back to the saved value and offers **Retry** (and retries on reconnect). There is no undo: pick the old value again. If you pick twice quickly, the last pick wins.
- **Saving the plan:** on leaving a field. A typed Next action and a picked target date are also saved if the card closes or you leave or hide the page first, unless the year is still being typed or someone else changed that field meanwhile. **Escape** puts the saved date back. Each save sends only the part you changed, so saves of different parts never undo each other, whatever order they arrive in. Two quick changes to the same part are sent one after the other, so the last one wins. If you hide or leave the page first, what is waiting is sent right away. If the page is closed while both are still being sent, the older one can still win (tracked in [#3522](https://gitlab.com/visiban/visiban/-/issues/3522)). A failed save keeps your text or date and offers Retry (and retries on reconnect); a failed owner change reverts. If more than one part failed, the message names each and one Retry sends them all. A retry rereads the card first so it doesn't replace a newer value in the same part, though a change in that moment can still be overwritten.
- **Conflicts:** if someone else changes the next action or target date while you have an unsaved one, your draft is kept and a box shows theirs with **Keep mine** and **Use theirs**. If your save failed and they have since changed that same part, the retry sends nothing and shows the same box; for an owner change it names the unsaved choice. Other fields update in place with "Updated by {person} just now" for 10 seconds.
- **History:** the block shows who last updated the plan, the last value change and **Value history (n)** (5 most recent). Plan edits are in the card's History.
- **Load error:** "The "To finish" section didn't load." with **Retry** (also retried on reconnect); blocks still show the card's values.
- **No edit right** (viewers, or members on others' cards): plain text, with no picker, and a chip that is not a button. A refused save says "Only the card's creator or an admin can edit this. Your change was not saved." and keeps your text, with no retry.
- **Not applicable in a swimlane:** the chip reads "Not applicable in {swimlane}", never needs attention, and keeps the value but shows no picker: a line under the name says the swimlane sets it. The plan stays editable, and the block starts collapsed.

The card's hover peek and phone sheet have a **To finish** row: the count, up to two lines naming what needs attention, then "and N more open".
