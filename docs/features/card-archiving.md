# Hide finished cards without losing them

<a id="card-archiving"></a>

Click **Archive card** in the card detail panel to hide a card from the board. Its history stays, and you can unarchive it any time.

Archiving is a soft-delete and is reversible; deletion is not. Archive a card that is complete or on hold but may be referenced later. Delete a card you no longer need at all.

Archived cards vanish from the board grid and drag-and-drop but still count in analytics for the period they were active.

**Watch out:** deleting a column, swimlane, or board also deletes the archived cards in it. See [Column and swimlane deletion](#column-and-swimlane-deletion).

<a id="archiving-a-card"></a>
<a id="viewing-archived-cards"></a>
<a id="unarchiving-a-card"></a>

## Archive and unarchive

| Action | How | Result |
|---|---|---|
| Archive | Open the card, click **Archive card** in the footer (on a phone, at the end of the **Card** tab), confirm | Card is immediately hidden from the board |
| View | Press <kbd>Y</kbd>, or open **View** in the board toolbar and choose **Show archived cards** | The tab lists each archived card's title, its column and swimlane, and the date archived |
| Unarchive | Click **Unarchive** next to a card in that list | Card returns to its original column and swimlane, at its original position when that slot is still free, otherwise at the end of the cell |

**Yes, but:**

- **View:** *(1.3+: opens the **Archived** tab of the Activity drawer, which you can also open from **Activity** in the board header)*

**Permission:** member role or higher, for both archiving and unarchiving. Viewers and collaborators cannot.

<a id="when-a-restore-is-refused"></a>

### When a restore is refused

A restored card counts toward its column's limits again and must meet the column's entry requirements, so **Unarchive** can be refused. The reason appears under the card in the list. *(1.3+)*

| What refused it | Board admin | Member |
|---|---|---|
| A WIP or weight limit, or a Block entry requirement | **Unarchive anyway**. Past entry requirements it asks for a reason | Ask a board admin. A card's assignee gets **Unarchive anyway**, with a reason, when the board [lets assignees override](board-column-limits.md#letting-a-cards-assignee-move-it-anyway-since-13) |
| A WIP limit in Hard mode | Move a card out of the column, or raise the limit | Move a card out, or ask an admin to raise the limit |
| Entry requirements in Hard mode | Change the requirements in **Column settings** | Ask a board admin to change them |

A card always returns to the column it was archived from; you cannot pick another one while restoring it.

**An archived card takes no new content.** You cannot add comments, attachments, checklist items, relations or links (the Links and files section) to an archived card, edit its comments, attachments, checklist or links, link it to a parent or change its Needed; restore it first.

You can still remove them: delete a comment, an attachment, a checklist item, a relation or a link, or unlink its parent or a child, with the same permissions as on an active card. *Changed in 1.3.* The web app never offers these actions on an archived card, so only direct API clients notice.

## Real-time sync

Archive and unarchive events are broadcast to all board members over WebSockets:

| Event | Effect on other sessions |
|---|---|
| `card.archived` | Card is removed from the active board view |
| `card.unarchived` | Card is added back to the board in its column/swimlane |

While the **Archived** tab is open, it follows these events too: a card archived by someone else appears at the top, and a card someone else unarchives or deletes disappears from the list. The count and **Load more** stay accurate.

## Analytics and dwell time

Archived cards are included in analytics for the period they were active. Dwell time in the final column is calculated up to the archive timestamp, not the current date. See [Analytics & Summary](flow-metrics.md#dwell-time-and-archived-cards).

## Relationship to deletion

Archive when the card may be referenced later; delete when it is no longer needed at all (see the lede).

## Column and swimlane deletion

!!! warning "Deleting a column or swimlane deletes its archived cards"
    Deleting a column or swimlane also deletes all cards in it, including archived cards that were in it when archived. Both confirmation dialogs warn that archived cards will also be permanently deleted.

## Board deletion

Deleting a board permanently deletes every card on it, including archived cards. Every board-delete confirmation says so (on the dashboard, in the board switcher, and in the **Danger zone** of Board Settings), and when the board has archived cards it tells you how many.

Archived cards count toward the typed confirmation:

- If a board holds any cards, active **or** archived, you must type the board's name before **Delete** is enabled.
- A board with no active cards but hundreds of archived ones can no longer be deleted with a single click.
- Only a board with no cards at all deletes without typing its name.

> **Added in 1.2**

The active card count shown elsewhere (for example on the dashboard) still excludes archived cards; the delete dialogs report the two numbers separately.
