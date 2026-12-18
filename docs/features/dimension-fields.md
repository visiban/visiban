# Track open and done work with dimension fields

<a id="dimension-fields-13"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

A **dimension** is a dropdown field whose choices each count as **open**, **done** or **not applicable**.

**Why it matters:** A dimension (a security review, a legal sign-off) can be filtered by where it stands, planned with an owner and a date, and flagged when it is overdue.

**How it works:**

- A choice with no setting, and a card with no value, count as open.
- Only dropdown fields can be dimensions.
- A value can move between any two choices in any order.
- Every change to any custom field value, dimension or not, appears in the card's history with the old value, the new value and who made it.

## Make a field a dimension

Board admins set this up in **Board Settings → Card fields**:

1. Open a dropdown field with ✎, or choose **+ Add field** and pick **Dropdown**.
2. Turn on **Dimension**.
3. For each choice, pick **Open**, **Done** or **Not applicable**.
4. Choose **Save field**.

The field's row then reads **Dimension** where a plain dropdown reads **Dropdown**. While **Dimension** is on, the field's type cannot be changed.

**Other ways to create one:** in [Stage settings](sub-columns.md#sub-columns-and-tracks), **Add track** creates a dimension with the choices "Done" and "Not applicable". API clients use the [custom fields API](../api/boards.md#custom-fields-since-12): set `is_dimension: true` and `choice_resolutions`, a map from choice to `open`, `satisfied` (shown as "done") or `not_applicable`.

**Pins.** A pinned field keeps its pin when you turn **Dimension** on or off, and moves to the other pin pool. If that pool is already full (3 dimensions, or 2 other fields), the editor says so and saving unpins the field.

**Renaming or removing a choice.** Renaming a choice in the editor keeps its done/open setting, but stored card values are not rewritten, so cards that hold the old name read as open until their value is updated. Removing a choice drops its setting.

**Tracks.** A dimension is what a stage's **tracks** are: a board admin binds dimension fields to a column as its tracks, and can mark a dimension not applicable for a whole swimlane. The lane's mark overrides each card's own value for display, and the card's value is kept. Tracks count toward the 30-fields-per-board limit.

### When a value last changed

Each card value records when it last really changed, for age in state; saving the value a card already has does not count. The time is `dimension_states` in the [card payload](../api/cards.md).

- **Older values** (set before 1.3) take the time from the card's history where it has the change, and read as unknown otherwise.
- **CSV import and the seed and demo commands** record no time, so their values read as unknown.
- **A cleared dimension** has no time of its own: it is "not set", aged from when the card entered its column.
- **JSON export and import** carry the time.

## Turn a dimension off

!!! warning "Turning a dimension off deletes its plans"
    Saving deletes every card's [dimension plan](#dimension-plans-owner-next-action-target-date) for the field and writes no history entry. The editor asks you to confirm. Card values are kept. Deleting the field deletes its plans too.

**Yes, but:** the switch stays on, and says why, in two cases:

- **A stage's [entry requirement](entry-requirements.md) needs the dimension to be done,** since no card could meet that requirement afterwards. The switch names the stages: change those requirements in **Rules & limits** first.
- **The field is a stage track.** Remove the track in the stage settings first.

**Swimlane marks.** Removing a field's last track also removes its swimlane "not applicable" marks. A mark that an earlier pre-release build left on an untracked field is deleted by the upgrade to 1.3 and, if one is left, when you turn **Dimension** off; a board import drops such marks.

## Dimension filters

In the [Filter panel](filtering.md#filter-panel), a dimension field's row filters by where the dimension stands, not only by its exact value:

| Filter | Matches |
|---|---|
| **Resolution** | **Open**, **Not set**, **Done** or **Not applicable** |
| **Unassigned** | Open or not set, with no [plan](#dimension-plans-owner-next-action-target-date) owner |
| **Stale** | Open or not set, and unchanged for the staleness threshold or more |
| **Pick exact states** | The field's choices |

**Yes, but:**

- **Resolution:** a value's resolution comes from the field's choice mapping. A value whose choice has no resolution counts as **Open**, and an empty value is **Not set**. A swimlane that marks the dimension not applicable makes every card in it **Not applicable**, whatever the card holds. A card still holding a removed choice, or the old name of a renamed one, counts as **Open**.
- **Stale:** the threshold is the board's [staleness threshold](notifications.md#staleness-threshold). A dimension with a value ages from [when its value last changed](#when-a-value-last-changed); a cleared one, or a value whose change time is unknown, ages from when the card entered its column. A card with neither time never counts as stale.
- **Pick exact states:** collapsed by default, and open when the filter already has one picked.

**Combining within one field:** the checked resolutions and exact states are **or**-ed ("Open" or "Approved"); **Unassigned** and **Stale** then narrow that set, so **Open** with **Unassigned** shows open dimensions with no owner. Different fields, and every other filter, are **and**-ed as usual.

- **Chips:** each part has its own, for example `Security review: open, not set`, `Budget: unassigned` and `Legal: stale`, and removing one keeps the others.
- **Filter bar:** while one of these filters is set, the bar's own control for the field is read-only; change it in the Filter panel, or click it to open that filter's editor.
- **Saved filters** keep them. A Visiban release before 1.3 shows only the exact states on that field, or no filter if none are picked.

## Dimension chips on the card face

A board admin can pin up to **3 dimensions** with **Pin** on the field's row in Board Settings → Card fields. This pool is separate from the [2 pinned fields](custom-fields.md#pinned-fields-on-the-card-face).

A pinned dimension shows as a chip under the card title at Comfortable and Standard density: the dimension's name with an icon for its state (a check for done, a hollow circle for open, a dash for not applicable). The state is spelled out for screen readers and in the tooltip ("Security: open"), so it never depends on color. A dimension that is already a track of the card's column shows once, as a track chip. A swimlane that marks a dimension not applicable shows its chip as not applicable, whatever the card holds.

**Needs attention:** a dimension needs attention when it is still open and its plan's target date has passed.

- When any dimension on the card does, the row ends with **N need attention** in amber words with the warning icon (the red flag stays for an overdue card); its tooltip names the dimensions.
- Dimensions with no target date never count, so a card nobody has planned shows nothing. Set target dates in the card's [Dimensions section](#dimensions-in-the-card-sheet).
- At Dense density, and in the compact layout, the chips and the count are not drawn; screen readers still read them from text on the card.

## Dimension plans: owner, next action, target date

Each dimension on a card can carry an owner (an assignable board member), a next action (up to 200 characters) and an optional target date. The plan is kept apart from the value: a dimension can be planned before it has a value, and clearing its value keeps the plan.

**Set a plan** in the card's [Dimensions section](#dimensions-in-the-card-sheet), through the [dimension plan API](../api/cards.md#dimension-plans-since-13), or with the [MCP server](mcp-server.md)'s `set_dimension_plan` tool, to plan at scale. Every open board updates live.

**History:** every plan change appears in the card's history, one entry per changed part with the old and new value and who made it: "Security owner: priya → marcus", "Security next action: … → …", "Security target date: Nov 20, 2026 → Dec 4, 2026" (an empty owner reads Unassigned). The next action is recorded in full. The one exception is [turning a dimension off](#turn-a-dimension-off) or deleting the field, which writes no history entry (that is a board settings change, not a card edit).

**Export and import:**

- The JSON board export carries each card's plans under `dimension_plans`, keyed by dimension name, and JSON import restores them.
- An owner is matched the same way a card's assignee is: only against people the importer can already see. An owner who can't be matched imports as Unassigned, never as a guessed user.
- A malformed entry, or one naming no imported dimension, is dropped.
- CSV export and import and board templates do not carry plans, by decision (see the [decision record](../adr/0019-dimension-plans-templates-csv.md#dimension-plans-templates-csv)). A CSV import brings a dimension back as an ordinary field, so a plan would have nothing to attach to, and a template creates no cards. A [sample board](../getting-started/sample-boards.md) is a JSON import, so its plans come in with their next actions and target dates moved along with the rest of the board.

## Dimensions in the card sheet

A board with at least one dimension field shows a **Dimensions** section in the card sheet, after Custom fields. On a board with none, board admins see **No dimensions on this board** in that place, with an **Open Board settings** button that opens Card fields, where you make a field a dimension; everyone else sees nothing. A board admin can hide that empty state with the board's Dimensions section switch.

- **Summary:** it reads "2 of 4 done · 1 needs attention · 1 not applicable". Not applicable dimensions are left out of the count.
- **Readiness:** this key fact in the sheet's key-facts row ("Readiness: 2 of 4 done · 1 needs attention") jumps to the section.
- **Tone:** a dimension that needs attention shows in the warning (amber) tone with an icon and words; red stays for overdue cards and errors.

Each dimension is a block with its state (Open, Done, Not applicable), its current value and a **Change value** link (**Set value** when there is no value) that jumps to the field's control in Custom fields and highlights its row for 2 seconds.

- **Plan:** the block expands to **Owner** (an assignable board member, or Unassigned), **Target date** (optional) and **Next action** (a counter shows from 160 of 200 characters).
- **Saving:** the plan saves when you leave a field. If a save fails, your text stays in the field and a message offers Retry; a failed owner change reverts and says so. A failed save is retried by itself when your connection comes back. A retry, by you or on reconnect, reads the card again first, so it does not send back values that were already replaced when it read them. A change saved in the moment between that read and the retry can still be overwritten.
- **Someone else edits the plan:** if they change the next action or target date while you have an unsaved one, your draft is kept and a box shows theirs with **Keep mine** (saves yours) and **Use theirs**. If your save failed and they have changed that same part since, the retry sends nothing and shows the same box; for an owner change the box names the choice that was not saved. Fields you are not editing update in place and say "Updated by {person} just now" for 10 seconds.
- **Order:** needs attention, open with a target date (soonest first), open without one, then done and not applicable. Blocks that need attention and open blocks start expanded, the others collapsed. At 12 or more dimensions the done and not applicable blocks fold behind one button.
- **History in the block:** "Plan updated by {person}, {date}", "Last value change" and a **Value history (n)** list of the 5 most recent value changes. Plan edits are listed in the card's History, not here.
- **Load error:** if the section's history read fails, a line reads "Dimensions didn't load." with **Retry** (it also retries when your connection comes back). The dimension blocks still show what the card holds; only the last-change and value-history lines wait for the read.
- **Viewers**, and members on a card someone else created, see the same information as plain text. If a save is refused because you are not allowed to edit the card, the block says "Only the card's creator or an admin can edit this. Your change was not saved.", keeps what you typed, and does not offer or attempt a retry.
- **Not applicable in a lane:** the chip reads "Not applicable in {lane}", the track never needs attention, the card's own value is kept, and the plan stays editable but collapsed.

The card's hover peek and its phone sheet carry a **Dimensions** row: the same count, up to two lines naming what needs attention (for example "Legal review: open, target Nov 20 passed, Marcus Hale"), then "and N more open".
