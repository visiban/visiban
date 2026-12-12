---
title: Needs reassignment
---

# Needs reassignment

!!! info "New in 1.3"

When a group move, a membership removal or a role change leaves a card assigned to someone who can no longer be assigned on that board, the card needs a new owner. **Needs reassignment** lists those cards for the board admins who can fix them.

## Which cards are listed

A card is listed when it is open (not archived), has an assignee, and that assignee is not assignable on the card's board. The reason column shows one of two chips:

| Chip | Meaning |
|---|---|
| **No access** | The assignee has no role on the board any more ("Assignee no longer has access"). They can't see the card, and Visiban sends them nothing about it. |
| **View only** | The assignee is now a viewer. They can still read the card, but a viewer can't own work, so it needs a new assignee. |

Nothing is stored on the card. The list is worked out from current access every time it is read, so a card leaves it as soon as its assignee gets access back (by any route: a direct membership, another group, a role change) or the card is reassigned or unassigned.

## Who can see it

Only board admins, and only for boards where they are an admin right now. A group admin sees the boards their group role makes them admin of; a board where they hold a lower explicit role is left out. Members, collaborators and viewers see an empty queue.

Open it from the bell notice, from the digest email, or at `/needs-reassignment`. Filter by board with the chips at the top.

## Reassigning

- **Reassign** on a row opens the assignee picker for that card's board. It lists only people who can be assigned there.
- **Unassign** clears the assignee.
- Select rows and use **Reassign selected**, or **Assign all to…** for every card in the current filter. Each card is checked on its own: a card whose board doesn't allow the person you picked, or one someone else already reassigned, is skipped and reported, and the rest are still assigned.

Every change is recorded in the card's activity with your name, and connected boards update in real time.

## Bell notice and daily digest

The `notify_needs_reassignment` [scheduled job](../administration/scheduled-jobs.md) (07:30 UTC by default) keeps one bell notice per board admin per board, such as "3 cards need reassignment". It holds a count, never card titles. It is updated in place, comes back as unread when the count changes, and disappears when the board's queue is empty or you stop being an admin of that board. A large move never sends one notification per card.

Admins who turned on **email for card assignments** in their notification preferences also get one digest email per day while any of their boards has cards to reassign. It is grouped by board and lists at most 20 cards per board and 50 in total; the rest appear as "and N more" with a link to the queue.
