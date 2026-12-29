# Turn card sections on or off

Hide card sections a board does not use.

Part of [Board layout](board.md).

## Card sections

!!! info "Since 1.3"

A board admin chooses the card sections in **Board settings → Cards**. Turning one off hides it on the card face, summary and opened card, and never deletes saved values: the API still returns and accepts them, the export carries them, and notifications and lane health are unchanged.

| Section | Off means |
|---|---|
| Priority | No priority chip and no priority in the summary or the card's About. |
| Due date | No due date on the face, the summary or the card's first screen |
| Weight | No weight anywhere. |
| Checklist | No checklist count or section. Entry requirements and confirm-on-entry checklists keep working. |
| Child cards | Not a separate switch: the row links to the board's **Child cards** setting in Rules & limits, which keeps its own turn-off rules. |
| Relations | No Relations section |
| Pull / merge requests | No reference on the face or in the card. |
| Checks | No check chips or section |

**Yes, but:**

- **Due date:** **Overdue** and **Due soon** still show (without the date) and still come from the stored date, and due-soon emails still send.
- **Relations:** a card blocked by another card still shows **Blocked**, on the card face and in the opened card's key facts.
- **Checks:**
    - Turning it off is refused while an entry requirement needs a check to be done, or while a column shows a check; change the requirement or remove the check from the column first.
    - While it is off, a new entry requirement that a check is done and a new check in a column are refused too, and an imported board (or a board made from a template) that has either comes in with Checks turned back on.

- **Start from a setup** sets several switches at once: *Dates and checklist* (due date and checklist), *Everything* (all on) or *Minimal* (due date only). A setup is not saved; changing any switch afterward shows *Custom*.
- When a section is off and cards still hold values in it, the row says how many. Quick search still matches hidden values, but filters stop offering a hidden section; an applied or saved filter on one still shows so it can be removed.
- Each change is recorded in the setting history. Only board admins can change the switches; everyone else sees which sections are shown.
- The public share page follows the same switches (priority stripe, due date, checklist count and weight).

### Turning weight off on a board with weight limits

If a column or swimlane limits work by weight, hiding **Weight** would leave limits refusing moves by a number nobody can see. So when a board admin turns Weight off while any weight limit is enforced, a choice opens under the switch, **This board limits work by weight**:

- **Switch these limits to card counts.** Weight enforcement turns off and every weight limit is kept, unused.
    - Each column or swimlane whose weight limit was enforced and that has no WIP limit gets one: the weight limit divided by the average weight of the open cards it counts, rounded up (weight-0 cards are left out; a swimlane counts the columns its limits count).
    - With no weighted card there, the board's average is used, and with none on the board, one card per weight point.
    - An existing WIP limit is kept.
    - This covers swimlanes with their own **When the row is full** rule too: their weight limit stops applying and their WIP rule stays.

    The switch never changes how WIP limits are enforced, and the choice says what that means for each limit:

    - **WIP limits off:** with **Enforce WIP limits** and hard WIP limits both off, a card count (or that of a swimlane following the board settings) is informational. The choice marks it "not enforced while WIP limits are off", and after the switch the status line says the limits now have card counts but nothing enforces them. A swimlane with its own **When the row is full** rule enforces its card count regardless.
    - **Hard WIP limits:** with hard WIP limits on, or a swimlane whose own rule is hard, the card count is a hard limit that even an admin cannot override, while a weight limit can be. The choice marks it "hard: an admin cannot override it", and the status line says so too.
- **Remove these limits.** The enforced weight limits are deleted. This cannot be undone. Other limits are unchanged.
- **Keep weight on** (or Escape). Nothing changes.

Both answers act only on the weight limits that were enforced. With **Enforce weight limits** already off, only swimlanes with their own **When the row is full** rule enforce one, so only they are switched or removed.

Card weights are kept either way. After a switch to card counts, turning **Weight** back on asks **Restore the N weight limits?**:

- **Restore** puts weight enforcement back as it was, and the kept weight limits that were enforced apply again. The card-count limits the switch set stay and are never overwritten; change them in column and swimlane settings. If **Enforce weight limits** was off before the switch, it stays off, except on an imported board: there, **Restore** turns it on.
- **Keep card counts** just shows weight again.

Turning **Enforce weight limits** on in **Rules & limits** also ends the switch: every weight limit applies and the Weight section turns back on in the same change. A board whose weight enforcement was simply off is never offered a restore.

A JSON [export](export-import.md#board-settings-in-a-json-export) carries the switch, so an imported board can still restore its limits. Restoring on an imported board turns **Enforce weight limits** on, so every column and swimlane weight limit is enforced again, because the file does not say whether only a swimlane's own limit was enforced before the switch. Each outcome is one change, recorded in the board's setting history with every limit it set or removed. Only board admins can choose; the API is [`/boards/{id}/weight-limits/`](../api/boards.md).
