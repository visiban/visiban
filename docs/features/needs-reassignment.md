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
| **No access** | The assignee has no role on the board any more, or their account has been deactivated |
| **View only** | The assignee is now a viewer |

**Yes, but:**

- **No access:** a deactivated account is listed even though it still holds a role there ("Assignee no longer has access"). The assignee can't see the card, and Visiban sends them nothing about it.
- **View only:** they can still read the card, but a viewer can't own work, so it needs a new assignee.

Nothing is stored on the card. The list is worked out from current access every time it is read, so a card leaves it as soon as its assignee gets access back (by any route: a direct membership, another group, a role change) or the card is reassigned or unassigned.

## Who can see it

Only board admins, and only for boards where they are an admin right now. A group admin sees the boards their group role makes them admin of; a board where they hold a lower explicit role is left out. Members, collaborators and viewers see an empty queue.

Open it from any of these:

- the bell notice (**Review cards →** opens the queue filtered to that board)
- the digest email
- **Cards needing reassignment** on a group's page (shown to admins of that group; it opens the queue filtered to that group's boards)
- `/needs-reassignment`

Filter by board with the chips at the top; each chip shows how many cards that board has, and **All** shows the total. The list shows 50 cards per page.

Add `?board=<id>` to the address to open it on one board, or `?group=<id>` to open it on the boards of one group (and its subgroups) that you administer. The group filter only narrows the list; it never adds boards you don't administer.

## On the board

Board admins also see the cue on the board itself. A card whose assignee can no longer be assigned shows a **Needs reassignment** chip under its title; on Dense and compact cards it reads **Reassign**.

- On a Dense card in a narrow column (a sub-column, or the narrowest column width) the chip shrinks to **⇄** instead of disappearing: the status word, the idle days and the pinned field give way first, and in the narrowest sub-columns the title shortens so the chip and the assignee both stay on the card.
- Hover the chip for the reason ("assignee no longer has access to this board" or "assignee can only view this board").
- Screen readers hear it as part of the card's name, for example "Mobile nav, needs reassignment, assignee no longer has access to this board".
- Opening the card (click it, or press Enter on the focused card) opens the card on **Details** with focus on **Assignee**, so you can pick the new owner straight away.

The board's **Filter** panel gives board admins a **Needs reassignment** option under **Assignee**, with the number of cards it matches. That number comes from the same rule as this page, so it matches the board's count here.

It combines with the other Assignee choices like any of them in the **Cards** view, and it is kept in the address and in saved filters. The **Matrix** view does not apply it: a note above the matrix says the filter works only in Cards.

Only board admins see the chip and the filter option, the same people who can open this page for that board. Members, collaborators and viewers see neither, and nothing about it is added to the card data anyone else receives: the chip would tell them that a teammate lost access or had it reduced. A deactivated account is the exception: every board reader can already tell from `is_active` on the board's member rows. A shared link or saved filter that includes **Needs reassignment** has no effect for them.

!!! note "Experimental in 1.3"
    The board cue is read from `GET /api/v1/boards/{id}/needs-reassignment/`, which is experimental in 1.3 and may change in a minor release. See [Cards API](../api/card-query.md#needs-reassignment-queue-since-13).

## Reassigning

- **Reassign** on a row opens a picker of the people who can be assigned on that card's board (members, collaborators and admins; never viewers). Pick a person to assign the card to them, or choose **Unassign** to leave it with no assignee.
- Tick the box at the start of a row (or the box in the header for every card on the page) and use **Reassign selected**. When the selected cards are on more than one board, the picker lists only people who can be assigned on every one of those boards. **Reassign selected** stays inactive until at least one card is selected.
- **Assign all to…** assigns every card on the current page of the current filter to one person.

Each card is checked on its own when you save, while its board and the card are locked. A card is skipped when:

- the person you picked can't be assigned on that card's board;
- someone already reassigned the card, or its assignee got access back;
- you are no longer an admin of its board, or the card was archived.

The other cards are still assigned. Only a card skipped because the person you picked can't be assigned there keeps its place in the list, with the reason on its row and still selected, so you can try again with someone else.

The other skipped cards drop out of the list when it reloads. A status line under the banner says how many cards changed.

Every change is recorded in the card's activity with your name, and connected boards update in real time.

On a phone each card is a stacked row: the card title, its board, who it was assigned to, and a full-width **Reassign** button.

## Bell notice and daily digest

The `notify_needs_reassignment` [scheduled job](../administration/scheduled-jobs.md) (07:30 UTC by default) keeps one bell notice per board admin per board, such as "3 cards need reassignment". It holds a count, never card titles.

- It is updated in place, comes back as unread when the count changes, and disappears when the board's queue is empty or you stop being an admin of that board.
- The notice changes only when the job runs, so it can be up to a day behind: a card reassigned or a queue emptied in the meantime still shows the old count until the next run, and an admin who is demoted keeps the count-only notice until then.
- The queue itself is always current, and opening it from a stale notice shows only the boards you administer now.
- A large move never sends one notification per card.

Admins who have both **card assignments** and **email for card assignments** turned on in their notification preferences also get one digest email per day while any of their boards has cards to reassign. It is grouped by board and lists at most 20 cards per board and 50 in total; the rest appear as "and N more" with a link to the queue.
