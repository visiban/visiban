# Limit and staff a swimlane

Cap the work in a lane, give it a default team, and total a number field on its band.

## Swimlane limits

<span class="vb-version" title="Added in 1.3">1.3+</span>

A swimlane can carry its own WIP limit and weight limit, the same way a column does. On a board whose rows are customers, projects or candidates, this is the limit you usually want: "no more than three in flight for this client."

Set them in the **Edit Swimlane** modal (board admins), under **Limits**:

- **WIP limit** and **Weight limit.** Leave a field empty, or enter `0`, for no limit.
    - The helper under each field shows the row's current count ("Now 4").
    - When the new limit is already below that count, a note says so and says what happens next for the enforcement you selected: nothing already in the row moves.
    - With **Block, admins can override**, new cards are refused unless a board admin overrides.
    - With **Block for everyone**, they are refused for everyone.
    - When the limit is not enforced (**Follow board settings** on a board that enforces nothing), it only shows on the row.
- **Columns that count.** Only cards in the checked columns count toward the row's limits. By default every column not marked as done counts, so a finished card stops counting the moment it reaches a done column. Deleting a column removes it from every row's selection; a row left with none goes back to the default.
- **When the row is full.** **Follow board settings** (the default) applies the board's **Enforce WIP limits** (including **Hard mode (no admin override)**) and **Enforce weight limits** rules, exactly as for columns.
    - **Block, admins can override** refuses the move and lets a board admin move anyway (and the card's assignee, [when enabled](board-column-limits.md#letting-a-cards-assignee-move-it-anyway) and unless they assigned the card to themselves).
    - **Block for everyone** is the hard mode: nobody, board admins included, can add a card past the row's WIP limit. The one exception is [**Move back**](sub-columns.md#sub-columns-and-tracks) on the warning after your own move.
    - A weight limit can always be overridden by a board admin, as on columns, and by the assignee on the same terms.
    - After the board's weight limits are [switched to card counts](board-card-sections.md#turning-weight-off-on-a-board-with-weight-limits), a row's weight limit does not apply under any of these rules until they are restored.

**What the row shows.** Once a row has a limit, its band shows one state line in the right-hand stats, worst state first:

| State | Line |
|---|---|
| Under the limit | `WIP 4 / 6` |
| At the limit | `WIP 5 / 5 · at limit`, only when the board's **Show at-limit WIP indicator** setting is on; otherwise the line reads `WIP 5 / 5` |
| Over the WIP limit | `WIP 5 / 4 over` in warning (orange) text, like an over-limit column header (a blocked icon before `WIP 5 / 4 over` when the row is in hard mode) |
| Over the weight limit | `Weight 18 / 12 over` in warning text |

The words carry the state. A collapsed row hides the calm states but keeps the two over-limit ones.

## Swimlane default team

<span class="vb-version" title="Added in 1.3">1.3+</span>

A swimlane can carry a **default team**: the board members who work that row, for example the people on one customer account. New cards created in the lane, and children created with **Add child** from its cards, are pre-assigned to the team.

A card has one assignee, so only the **first** person on the team (in team order) who can be assigned is pre-assigned; the others are named in the caption ("Also on the team, not assigned: ..."). Existing cards never change when the team does.

Set it in the **Edit Swimlane** modal (board admins), under **Default team**. Each person is a row with a **Remove** button; **Add a member** lists the board's active, listed members who are not viewers. On a phone, Edit Swimlane is a full-screen sheet.

- **Pre-assignment is never silent.** The Add card input in a cell (and the phone composer) and the Add child dialog show the pre-assigned person as a chip under **Assignees**, with a caption saying where it came from:
    - For Add card: "From the Acme Corp default team. Remove anyone this card shouldn't have."
    - For Add child: "From the Acme Corp default team on Pipeline, the lane the parent is in. Delivery's own lanes are not consulted."
    - **Unassign NAME** removes them for that card only, and **+ Add** puts them back; assign someone else in card detail afterward.
    - The Add child dialog's header names the parent card and its column ("Parent: Acme: platform renewal · Qualify"), and on a phone both sheets have **‹ Board** to go back.
- **The pre-assigned person is notified.** Being pre-assigned is an assignment like any other: the person gets the usual "You were assigned to ..." notification under their **Card assigned to me** preference (in-app, and email when they turned it on). The notification is sent once per card, from Add card and Add child alike.
    - Nobody is notified when you assign yourself, when you removed the chip (Unassign), or when nobody on the team can be assigned there.
    - Only this pre-assignment notifies: a card created with an assignee any other way (the API without `notify_assignee`, MCP, import) does not.
- **Add child uses the parent's lane.** A child gets the team of the lane its parent is in; the lanes of the child's board are not consulted. A team member who can't be assigned on the child's board is skipped (the next person is used) and never shown as a chip. If the person on the chip can no longer be assigned there by the time you select **Add to \<board\>**, the child is created unassigned, never given to someone the dialog did not show.
- **Add card checks only this board.** Add card (the cell input and the phone composer) pre-assigns the first team member who can be assigned on the lane's own board. It does not skip someone who can't open a board where this lane's child cards live: the card being added lives on this board, and that board only matters later, for Add child. Add child does skip them (above), and Edit Swimlane flags them (below), so the gap is visible before it matters.
- **Warning in Edit Swimlane.** A team member who can't be assigned on a board where this lane's child cards live (the boards its parent cards already have children on, and the board set in **Where new child cards go**) is flagged with a dashed warning border and "No access to Delivery: skipped on new children". A board you can't open yourself is counted, not named. Remove them, or give them access to that board, to clear it.
- **Deactivated people.** A deactivated person who is still on a lane team is marked "Deactivated: remove to save the team". They are never pre-assigned, and a change to the team can't be saved until they are removed (one click on **Remove**).
- **On the lane band.** The team is not on the band itself. It is the first row in the band's **Details** panel: "Default team: Mia Reyes, Dan Kovacs".

- **Leaving the board.** Removing someone from the board, in the app or in the Django admin, removes them from every lane team on it. Someone who loses access another way (a group change, or becoming a viewer) keeps their id in the lane's team in the API until someone edits that team. The Edit Swimlane modal hides them in the meantime, and neither Add card nor Add child pre-assigns or notifies them.

## Swimlane rollup

<span class="vb-version" title="Added in 1.3">1.3+</span>

A board can show, in every swimlane band, the total of one card [number field](custom-fields.md) over the lane's open cards, for example `$413k open` on a sales board whose cards carry a deal amount.

- "Open" means every card in the lane that is not in a column marked done; archived cards never count.
- Cards without a value add nothing.
- The total uses the field's prefix, suffix and decimal places, so a field with prefix `$` and suffix `k` reads `$413k open`.
- It sits after the WIP line in the band and updates live as cards are created, moved, edited and archived.

To choose the field, a board admin opens **Board settings → Rules & limits → Limit enforcement → Swimlane rollup** and picks one of the board's number fields, or **None** (the default, which shows no total). Other members see the choice as a read-only line.

Deleting the field turns the rollup off. Changing the field to another type hides the totals until it is a number field again; the settings then say why.

The lane's own WIP limit is set in **Edit Swimlane** (see [Swimlane limits](#swimlane-limits) above); the rollup does not affect limits or moves.

**What a move does.** A move is checked against a row only when it adds to the row's count. That happens when the card enters one of the row's counted columns from another row, from a non-counted column of this row, or by being created or restored there. Moving between two counted columns of the same row never trips the limit.

- While you drag over a full cell it turns amber with a dashed edge and names the limit (for example "WIP limit 5/5 · Payouts"); keyboard announcements carry the same verdict.
- A refused drop shows the column-limit toast naming the row, or both when a column and a row limit trip.
- Board admins get **Move anyway (admin override)** for a soft limit, never for a hard one.
- The card's assignee gets **Move anyway (assignee override)** for a soft limit, [when enabled](board-column-limits.md#letting-a-cards-assignee-move-it-anyway) and unless they assigned the card to themselves, never for a hard one.

Board import restores row limits as exported and does not check them, as with column limits.
