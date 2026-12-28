# Mark your Done column so analytics stay honest

Create a board from a template, adjust its columns, then mark every column where work finishes as **done**. Do it after [First boot](first-boot.md) and before you invite your team.

**Why it matters:** These steps are what make analytics accurate from day one. Until a Done column is marked, finished work counts as work in progress.

## Create your first board

Click **New board** (**Create a board** if you have none yet). The Create Board modal offers 11 templates:

- **10 pre-built pipelines** (Sales Pipeline, Customer Support, Product Roadmap, and more), each with columns and a first swimlane tailored to that workflow
- **Blank Board**, which starts with no columns or swimlanes at all, so you add your own

Tick **Add three example cards** to start with [cards that show how to move, open and archive a card](../features/board-states.md#example-cards). You can clear them in one click.

**Yes, but:** a template applies once, at creation. Afterward you can rename, reorder, add, or remove columns freely.

The full template list is in [Lay out the board: Board creation](../features/board.md#board-creation).

## Customizing columns

Columns are the steps in your pipeline, for example Backlog, In Progress, Review, Done. If a template already gave you the right ones, skip to [Marking the Done column](#marking-the-done-column).

- **Add a column:** only board admins can add columns. The **Add Column** dialog has a **Position** field that says where the new column will go, and you can change it. There are three ways, and the first two work from the keyboard:

    - To add one before your done columns (or at the end, if the last column is not a done column), choose **Add column…** in **Board actions ⋮** or in the command palette (<kbd>⌘K</kbd> / <kbd>Ctrl+K</kbd>). **Add and add another** in the dialog keeps it open for the next.
    - To insert one beside a column, open that column header's **`⋮`** menu and choose **Insert column left** or **Insert column right**.
    - As a mouse shortcut, hover over the vertical separator between two columns: a blue **+** handle appears at its center, and clicking it opens a name field that adds a column there (**More options…** opens the full dialog).
- **Rename a column:** click its name in the header. Press Enter to confirm or Escape to cancel.
- **Everything else:** open the header's **`⋮`** menu and choose **Column settings…**: General, Limits & aging, Entering this column, Completion and Sub-columns & checks.

**Go deeper:** WIP limits, weight limits, and every other column option are in [Lay out the board: Columns](../features/board-columns.md#columns).

## Marking the Done column

Mark every column where work finishes as **done** (for example "Done", "Closed", or "Released") before your team moves its first card.

!!! warning "Required for accurate analytics"
    Until at least one column is marked as done, the dwell-time heatmap includes all columns: closed work stays in the data and distorts column timing. Mark your completion column before your team starts moving cards.

<a id="why-this-matters"></a>

Without a marked done column:

- completed cards keep accumulating dwell time in their current column
- the heatmap shows those columns as bottlenecks even though the work is finished
- the **Finished (7d)** and **Finished (30d)** counts in the Summary view stay at zero

Marking a column done tells Visiban to:

- **Exclude it from the dwell-time heatmap**, so completed work doesn't inflate time-in-column figures for active columns
- **Count a card's first entry into it as completion**, which powers the **Finished (7d)** and **Finished (30d)** figures in the Summary view and the [flow metric](../features/analytics-flow-charts.md#flow-metrics) charts

Archived cards use their archive timestamp as the exit time, so they don't accumulate dwell time after archiving.

<a id="steps"></a>

**To mark it:**

1. Open the header's **`⋮`** menu on your Done column (with a mouse, it appears when you point at the column name).
2. Choose **Column settings…**.
3. Open the **Completion** section.
4. Check **Count as completed**.
5. Click **Save**.

The built-in pipeline templates already mark their finishing columns, so check before you change anything.

**Yes, but:** the column label doesn't change on the board. The "done" designation shows up only in analytics views. You can mark more than one column as done, for example both "Closed Won" and "Closed Lost".

!!! tip "Check that it took"
    Open the Analytics view. A note below the heatmap shows how many done columns are excluded from the calculation.

<a id="demo-board"></a>

**Want a reference board?** If you seeded the instance with demo data (`python manage.py seed_demo_data`), the demo board already has `is_done` set on its terminal column. Inspect it before configuring your own.

<a id="next-steps"></a>

**Next:** Import a [sample board](sample-boards.md) to see a full one. To add people, see [Inviting your team](first-boot.md#inviting-your-team). [Analytics](../features/analytics.md) covers the dwell-time heatmap, stalled cards, and CSV export.
