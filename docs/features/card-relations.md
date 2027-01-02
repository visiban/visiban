# See what's stuck without opening a card

<a id="card-relations"></a>

<span class="vb-version" title="Added in 1.2">1.2+</span>

In a card's *Card* tab, expand **Connected**, open **Relations** → **+ Add relation** to say what blocks it. On a card with nothing there yet, press **Related card** in the **Add to this card** row first. A blocked card shows a red ⊖ on the board.

You can see what is stuck while scanning a column, without opening anything.

Three relation directions link two cards on the same board.

| Direction | Meaning | Affects the board indicator |
|---|---|---|
| **Blocked by** | The other card has to land before this one can move | Yes, on this card |
| **Blocks** | This card has to land before the other one can move | Yes, on the other card |
| **Relates to** | The two cards are associated, with no ordering implied | No |

**Blocks** and **Blocked by** are the same link seen from opposite ends. Record "A is blocked by B" and card B automatically shows "Blocks A". There is nothing to keep in sync by hand.

**Yes, but:** blockers are not cleared automatically; see [Limits](#limits). For a wait that is not another card ("waiting on the customer"), [block the card](blocked-cards.md) with a reason instead (1.3+); both show the same glyph.

---

## The blocked indicator

A card with at least one blocker shows a red ⊖ glyph at the start of its metadata row. A blocker in a done column still counts. With more than one blocker, the count appears next to it. Hovering shows the exact count ("Blocked by 2 cards").

- **Where it appears:** at **every card density** and in both Compact and Expanded layouts, because seeing blocked work while scanning a column is the point.
- **What counts:** only **Blocked by** relations. A card that blocks others is not itself blocked, and **Relates to** never contributes.
- **Archived blockers stop counting:** an archived card is not on the board, so it can't be holding work up. The relation is kept and shown in the card detail panel (struck through, marked *Archived*) so you can see why and remove it.

---

## Viewing and editing relations

Open a card, expand **Connected** and find **Relations**, at the end of the *Card* tab. On a card with nothing there yet, there is no **Connected** heading: press **Related card** in the **Add to this card** row first. It groups links under **Blocked by**, **Blocks**, and **Relates to**, in that order: what you are waiting on first.

Each row shows the linked card's title and the column it is in, which usually answers "is my blocker done yet?" without another click. Click a title to open that card; the panel switches to it.

The section starts expanded when the card has any relations and collapsed when it has none.

### Adding a relation

1. Click **+ Add relation**.
2. Pick the direction: **Blocked by** (the default), **Blocks**, or **Relates to**.
3. Type at least two characters to search the board's cards, and pick one.

The picker stays open after each link so you can add several in a row. Cards that can't be linked (the card itself, and anything already linked in a conflicting way) are left out of the results.

### Removing a relation

Hover a relation row and click **✕**. Either card can remove the link; both show it. There is no confirmation step, since the relation is trivially re-addable.

---

<a id="relations-view"></a>

## Relations view

<span class="vb-version" title="Added in 1.3">1.3+</span>

**Relations view** shows every card on the board that blocks or relates to another, in one picture, so you can see what a chain of blocked work starts from.

- **Opening it.** Pick **Relations** in **View › Show as**, or press <kbd>M</kbd> until it shows. **View** offers it once a card on the board is blocked by another card. Your choice is remembered per board in your browser.
- **From a card.** In the card's **Connected** section, press **Show in Relations view**. The view opens with that card in focus. Everyone who can open the card has the link, once it has a relation to a card that is not archived. If filters are on, the card and the cards linked to it are shown even when they don't match, until you change a filter. If the view can't show the card, a note says so.
- **Only Relates to links?** Then **View** does not list it until it is open, so use the link on a card.
- **Turned off.** On a board whose **Relations** card section is off, the view is not offered, and its link opens Cards view.

### Reading the map

- A **solid line with an arrowhead** means Blocks, and points to the blocked card. Blockers are on the left.
- A **dashed line** with no arrowhead means Relates to.
- **Loop** marks cards that block each other in a circle. Loops are allowed; the mark only shows where one is. A thicker line joins the cards of a loop.
- Each card shows its title, its column, and **Blocked** or **Waiting**. Point at a card, or move to it with the arrow keys, to bring out its own lines.
- Click a card to open it. The map itself is read-only: add and remove relations [on the card](#viewing-and-editing-relations).

### As a list

**List**, beside **Map**, shows the same relations in words: one block per card, with **Blocked by**, **Blocks** and **Relates to** under it. On a phone the list is the only form.

### With filters on

[Filters](filtering.md) apply to the map and the list. **Filters** is in the toolbar, as in Cards view.

- **Linked cards stay together.** If any card in a group of linked cards matches, the whole group stays, so a chain of blocked cards is never cut in the middle. A group with no match is hidden.
- **Cards that don't match** in a group that stays are marked **Doesn't match filters**.
- **The count** says how many cards match, for example "3 of 9 related cards match filters". It counts cards in hidden groups too.
- **Lane filters** count: a card in a lane they hide does not match.
- **Nothing matches?** The view says so and offers **Clear filters**, which clears lane filters too.
- **Quick filters** (**Overdue**, **Stale**, **Due soon**) and a column's stale or unmet filter do not apply here. A note names any that are on, and they apply again in Cards view.

### What it leaves out

- **Cards with no relations, and archived cards.** An archived card takes its links off the map, as it stops counting as a blocker.
- **Relations past 500.** On a board with more, the view shows 500 and says how many there are: Blocks first, then the newest. The left-to-right order and some loops may then be incomplete. Filters cover only those 500.

---

## Permissions

| Role | View relations | Add / remove |
|---|---|---|
| Viewer | Yes | No |
| Collaborator | Yes | No |
| Member | Yes | Yes |
| Admin | Yes | Yes |

A relation changes how a *different* card reads on the board for everyone, so adding and removing requires at least the Member role. That is one tier stricter than comments, attachments, and checklist items, which collaborators can edit. Viewers and collaborators see relations, and Relations view, but no controls.

Any member can remove any relation, including one someone else created. A member can already edit both linked cards, so restricting the unlink to its author would protect nothing.

---

## Limits

- **Same board only.** Relations cannot span boards.
- **A card cannot be linked to itself.**
- **Two cards cannot block each other.** Longer chains (A blocks B blocks C blocks A) are permitted; [Relations view](#relations-view) marks them as a loop.
- **Only the JSON export carries relations** *(1.3+)*. A board exported as JSON and re-imported keeps its relations ([format](../api/board-export-json.md#get-apiv1boardsidexportformatjson)). The CSV export has none, so a board re-imported from CSV loses them.
- **Blockers are not cleared automatically.** A blocker that is finished still blocks: moving it to a done column does not remove the relation or the indicator. Archive the card, or remove the relation, when the dependency is resolved.

---

## Real-time behavior

Adding or removing a relation updates both cards for everyone viewing the board immediately, over the same WebSocket channel as every other card change. Relations view redraws within a few seconds. See [Real-time Updates](realtime.md).

Relations are visible on **public share links** only as the blocked indicator. Anonymous visitors see that a card is blocked and by how many cards, but not the relation list, who created it, or when.

---

## API

See [Cards API → Relations](../api/card-relations.md#relations-since-12) for the `blocker_count` field and the relation endpoints.
