# What new users see on their first board

<span class="vb-version" title="Added in 1.1">1.1+</span>

Every new user gets an 8-step guided tour the first time they open any board. It runs once, until someone resets it.

**Why it matters:** Occasional users learn the four ideas that make Visiban different (swimlanes, the audit trail, filters, and live updates) without anyone training them.

## The eight steps

| Step | Target | What it explains |
|------|--------|------------------|
| 1 | View tabs (Board / Summary / Analytics), at the start of the board toolbar, or **Board ▾** in the same spot while you are scrolled down | Lenses on the same data |
| 2 | Swimlane label | Swimlanes represent clients or workstreams |
| 3 | Swimlane collapse chevron | Collapse a lane to focus; press C while hovering to use the keyboard |
| 4 | Card | Drag cards between columns to update status |
| 5 | Activity button, in the board header | Every card movement is recorded; Activity's **Full history** button opens the full audit trail |
| 6 | Quick filters (Overdue / Stale / Due soon), or the **Filters** button where the quick filters are not shown | The quick filters narrow the board in one click; the Filters button next to them opens the filter panel for assignee, label, priority, or due date; press F to toggle the filter bar |
| 7 | **Live**, in the board header (in the toolbar row on a phone) | Real-time connection status; changes from teammates appear instantly |
| 8 | *(full-screen)* | Space + drag to pan across a wide board |

<a id="behavior"></a>

## How it behaves

- **When it shows:** whenever the user's `has_completed_tour` flag is `false`, on any board they open. There's no minimum swimlane or card count.
- **Missing targets are skipped.** Each step points at a specific element (a swimlane, a card, and so on). If the board doesn't have that element yet, the tour skips to the next step, or completes immediately if no later step has a visible target either.
- **Moving through it:** **Next** advances a step. **Done** on the last step completes the tour.
- **Dismissing it:** **Skip tour** at any step, or **Escape**, dismisses the tour immediately.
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
