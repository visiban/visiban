# What new users see on their first board

<span class="vb-version" title="Added in 1.1">1.1+</span>

Every new user gets a guided tour the first time they open any board.

It has at most 8 steps: on a computer, all 8 for someone who can add cards and comment, 7 for someone who can comment but not add or move cards (a collaborator), and 6 for viewers. A phone has one step fewer (no Swimlanes step), so 7, 6 and 5. It runs once, until someone resets it.

**Why it matters:** Occasional users learn what they came to do (add a card, open it, change its status, leave a comment) and the ideas that make Visiban different (swimlanes, the audit trail, filters, and live updates) without anyone training them.

<a id="the-eight-steps"></a>

## The steps

| Step | Target | What it explains |
|------|--------|------------------|
| 1 | The board toolbar row | Switching views with Board, Summary, and Analytics, and setting card detail with **View** |
| 2 | Swimlane label | Swimlanes group a client or workstream |
| 3 | A column's header (on a phone, **Column actions** or **Column details**) | What the column menu offers |
| 4 | The first empty cell (on a phone, a lane's **+ Add card**) | Where to add a card |
| 5 | Card | **Open card** opens it, on its **Comments and history** tab |
| 6 | **Add a comment** box, in the open card | How to leave a comment; @ mentions someone |
| 7 | Quick filters (Overdue / Stale / Due soon), or the **Filters** button where the quick filters are not shown | The quick filters narrow the board in one click, and **Stale** marks cards that have sat in one column too long |
| 8 | Activity button, in the board header | Every card movement is recorded |

**Yes, but:**

- **Step 1:**
    - The views sit at the start of the row and show the same work. Except on a phone, they fold into **Board ▾** when you scroll down.
    - **View**, further along, offers Comfortable, Standard, or Dense (in Children view, it sets which lanes the board shows and whether it shows done cards or only blocked ones).
- **Step 2:**
    - Click (or tap) a lane's chevron to collapse it, or press C while hovering it with a mouse. **Lanes** in the toolbar collapses every lane, sorts lanes, or goes to one.
    - Left out on a phone, which shows lanes as bands in one column with no lane label to point at.
- **Step 3:**
    - For board admins, the column's ⋮ menu renames the column, changes its settings, or deletes it. For everyone else, the menu opens the column's details.
    - The step says to try it after the tour, since the tour covers the board; with a mouse the ⋮ shows when you point at the column's name.
- **Step 4:**
    - After the tour, click or tap an empty cell to add a card there; with a keyboard, Tab to the cell and press Enter.
    - Only for people who can add cards, and only when the board has a place to add one: an empty cell in a column that takes new cards, in a lane that is not collapsed (on a phone, the first column takes new cards).
- **Step 5:** opening a card changes nothing. Members and admins also learn to drag it or use **Move to…** to change its status.
    - On a phone the hint says **Move to…** from the card's ⋯ menu only.
    - On a touch tablet, press and hold, then drag, or use **Move to…**.
    - Viewers and the [demo](../administration/demo-mode.md) see this step as text only ("After the tour, click any card…"), with **Next**.
- **Step 6:**
    - After the tour, type there and press Enter (on a touch screen, tap **Comment**). **Next** closes the card.
    - Only for people who can comment, so viewers and the demo skip it.
- **Step 7:**
    - **Filters**, next to the quick filters, narrows by assignee, label, or due date; with a keyboard, press F to show or hide the filter bar.
    - In Matrix view, which shows no quick filters, the step names **Filters** only. Left out in Children view and Relations view, whose toolbar has no filters.
- **Step 8:** Activity's **Full history** button opens every card move on the board. Except on a phone, while the board shows **Live**, teammates' changes appear as they happen.

On a board that still has [example cards](../features/board-states.md#example-cards), steps 5 and 6 are left out, since those cards teach opening a card themselves.

A step the board has nothing to point at is left out of the list before the tour starts, so the counter always runs 1, 2, 3 with no number missing. In Children view, Matrix view and Relations view the board draws no lanes or columns, so steps 2 to 6 are left out there ("Step 2 of 3" in Matrix view); Children view and Relations view also leave out step 7, so they have 2 steps.

<span class="vb-version" title="Changed in 1.3">1.3+</span> In 1.3 the tour gained the toolbar row and View, the column menu, the empty cell, and what Stale means; Live joined the Activity step, and the full-screen "Pan the board" step was removed (holding Space and dragging still pans a wide board, see [Keyboard shortcuts](../features/keyboard-shortcuts.md)). The tour covers only what a new board shows with no setup, so features a board admin turns on first are not in it.

<a id="touch"></a>

### On a phone or touch screen

The tour names no keyboard keys on a touch screen or a phone: the C, F, Tab and Enter hints are left out, the comment step says to tap **Comment**, and the card step describes press and hold (touch tablet) or **Move to…** (phone) instead of dragging with a mouse.

<a id="behavior"></a>

## How it behaves

- **When it shows:** whenever the user's `has_completed_tour` flag is `false`, on any board they open. There's no minimum swimlane or card count.
- <span class="vb-version" title="Changed in 1.3">1.3+</span> **It waits for an open card.** If a card is open (for example from a card link you followed before signing in), the tour starts after you close it. Leaving without closing the card does not mark the tour as seen. A [restart from the keyboard shortcuts list](#resetting-the-tour) starts at once.
- **Missing targets are skipped.** Each step points at a specific element (a swimlane, a card, and so on). Steps a device or view never draws are left out of the count up front (see above). If the board still lacks a step's element when the step comes up (for example a board with no cards yet), the tour skips to the next step, or completes immediately if no later step has a visible target either.
- **Moving through it:** **Next** advances a step. **Done** on the last step completes the tour. Clicking the highlighted card or comment box does the same as the step's button, and a click on the dimmed board does not open a card, so nothing on the board changes and no comment is sent during the tour.
- **Dismissing it:** **Skip tour** at any step, or one press of **Escape**, dismisses the tour immediately, including while the tour has a card open.
- **The card it opens:** the tour closes the card it opened when you leave the **Add a comment** step, skip, or press Escape. If you already had a card open (you restarted the tour over it), the tour switches that card to **Comments and history** instead and leaves it open. Either way, the card tab Visiban remembers for your next card is unchanged, and anything you typed in the comment box is kept as a draft.
- **Tips wait for it:** short-lived tips on the board (such as the "Moved here" notes, shown on two visits and then gone) do not show while the tour is on screen; they show once it is gone.
- **It never comes back on its own.** Any dismissal (skip, complete, or Escape) sends `PATCH /api/v1/auth/me/` with `has_completed_tour: true`.

<a id="resetting-the-tour"></a>

## Replay the tour

**Any user, from a board:** open the keyboard shortcuts list (press <kbd>?</kbd>) and select **Restart tour**. The tour starts right away.

**Any user, for themselves:** patch your own profile and the tour shows on your next board visit:

```
PATCH /api/v1/auth/me/
{ "has_completed_tour": false }
```

**Site admins, for anyone:** click **Restart onboarding tour** next to the user under **Site admin → Users** (see [Admin Panel](../administration/admin-panel.md#restart-onboarding-tour)). The button appears only for users who have already completed the tour. It calls the same Admin API as the other admin user actions:

```
PATCH /api/v1/admin/users/{id}/
{ "has_completed_tour": false }
```

**Either way:** the user sees the tour the next time they open a board. A reset doesn't touch any board data or settings.

## API

The tour state is a boolean field on the User model:

- `GET /api/v1/auth/me/` returns `has_completed_tour`.
- `PATCH /api/v1/auth/me/` with `{ "has_completed_tour": true }` marks the tour as completed.
- `PATCH /api/v1/admin/users/{id}/` with `{ "has_completed_tour": false }` lets an admin reset the flag.
