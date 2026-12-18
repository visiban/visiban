# What new users see on their first board

<span class="vb-version" title="Added in 1.1">1.1+</span>

Every new user gets a guided tour the first time they open any board: 8 steps for anyone who can comment on the board, 7 for viewers. It runs once, until someone resets it.

**Why it matters:** Occasional users learn what they came to do (open a card, change its status, leave a comment) and the ideas that make Visiban different (swimlanes, the audit trail, filters, and live updates) without anyone training them.

<a id="the-eight-steps"></a>

## The steps

| Step | Target | What it explains |
|------|--------|------------------|
| 1 | View tabs (Board / Summary / Analytics), at the start of the board toolbar, or **Board ▾** in the same spot while you are scrolled down | Lenses on the same data |
| 2 | Swimlane label | Swimlanes group a client or workstream; click (or tap) a lane's chevron to collapse it, or press C while hovering it with a mouse |
| 3 | Card | **Open card** opens it, on its **Comments and history** tab. Opening a card changes nothing; members and admins also learn to drag it or use **Move to…** to change its status (on a phone the hint says **Move to…** from the card's ⋯ menu only; on a touch tablet, press and hold, then drag, or use **Move to…**). Viewers and the [demo](../administration/demo-mode.md) see this step as text only ("After the tour, click any card…"), with **Next** |
| 4 | **Add a comment** box, in the open card | After the tour, type there and press Enter to leave a comment; @ mentions someone. **Next** closes the card. Only for people who can comment, so viewers and the demo skip it |
| 5 | Activity button, in the board header | Every card movement is recorded; Activity's **Full history** button opens the full audit trail |
| 6 | Quick filters (Overdue / Stale / Due soon), or the **Filters** button where the quick filters are not shown | The quick filters narrow the board in one click; the Filters button next to them opens the filter panel for assignee, label, or due date, with priority and more under Advanced; press F to toggle the filter bar |
| 7 | **Live**, in the board header (in the toolbar row on a phone) | Real-time connection status; changes from teammates appear instantly |
| 8 | *(full-screen)* | Space + drag to pan across a wide board |

<span class="vb-version" title="Changed in 1.3">1.3+</span> Steps 3 and 4 are new in 1.3; earlier versions had a separate step for the collapse chevron and a step that only said to drag cards.

<a id="behavior"></a>

## How it behaves

- **When it shows:** whenever the user's `has_completed_tour` flag is `false`, on any board they open. There's no minimum swimlane or card count.
- **Missing targets are skipped.** Each step points at a specific element (a swimlane, a card, and so on). If the board doesn't have that element yet, the tour skips to the next step, or completes immediately if no later step has a visible target either.
- **Moving through it:** **Next** advances a step. **Got it** on the last step completes the tour. Clicking the highlighted card or comment box does the same as the step's button, and a click on the dimmed board does not open a card, so nothing on the board changes and no comment is sent during the tour.
- **Dismissing it:** **Skip tour** at any step, or one press of **Escape**, dismisses the tour immediately, including while the tour has a card open.
- **The card it opens:** the tour closes the card it opened when you leave step 4, skip, or press Escape. If you already had a card open (for example from a link), the tour switches that card to **Comments and history** instead and leaves it open. Either way, the card tab Visiban remembers for your next card is unchanged, and anything you typed in the comment box is kept as a draft.
- **Tips wait for it:** one-time tips on the board (such as the "Moved here" notes) do not show while the tour is on screen; they show once it is gone.
- **It never comes back on its own.** Any dismissal (skip, complete, or Escape) sends `PATCH /api/v1/auth/me/` with `has_completed_tour: true`.

<a id="resetting-the-tour"></a>

## Replay the tour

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
