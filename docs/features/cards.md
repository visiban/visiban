# Work with cards

Add, read, move, and act on cards.

**Why it matters:** most of the day on a board is spent on cards.

## Find your task

<a id="card-density"></a><a id="overdue"></a><a id="show-chips"></a><a id="personal-density-override"></a><a id="card-layout"></a>
- [Choose what a card shows](cards-display.md): card density, chips, your own override and card layout.

<a id="card-detail-panel"></a><a id="extension-sections-in-card-details"></a>
- [Open and read a card](cards-detail.md): where the panel opens, key facts, the phone layout, pinned items and sections.

<a id="checklist"></a><a id="next-action"></a>
- [Track progress and edit a card](cards-detail-fields.md): moving from the panel, time per column, who can edit, the fields and Next action.

<a id="rich-comments-and-inline-images"></a>
- [Comment on a card and add images](cards-comments.md): adding a note, rich comments, and links and images.

<a id="drag-and-drop"></a><a id="touch-screens"></a><a id="phone-layout"></a><a id="board-panning"></a>
- [Move cards and pan the board](cards-moving.md): drag and drop, touch screens, the phone layout and board panning.

<a id="bulk-card-operations"></a><a id="right-click-to-add"></a><a id="card-actions-menu"></a>
- [Act on one card or many](cards-actions.md): bulk operations, right-click to add and the card actions menu.

## Cards

Cards are calm so the urgent ones stand out. The bold title is the text before ` -- ` (a company name, for example); the text after it is a subtitle at Comfortable density.

- **Border:** only an **overdue** card has a colored (red) border; every other card keeps a neutral one.
- **Priority:** on the card at High and Urgent only, as the first chip in the chip row. Every priority is also in the card's accessible name and the peek.
- **Status line:** the one place a card's status shows: **Overdue Nov 12** (red text, flag icon), **Stale: 39 days in Review** (amber text, clock icon) or **Due in 3 days** (secondary text, flag icon). Every status carries words and an icon as well as color.
- **Metadata:** how much appears depends on the board's [Card density](cards-display.md#card-density). The assignee avatar sits at the end of the label row. Every [preset](filtering.md#board-presets), including **Classic**, shows this same card face and changes only the density.

### Card summary

<a id="card-peek-sheet"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

Hold **Shift** and click a card, or focus it and press **Shift+Enter**, to open its editable **summary** (it replaced the 1.2 peek sheet). A plain click, **Enter** or **Space** opens the [detail panel](cards-detail.md#card-detail-panel) as in 1.2. On touch, choose **Summary** in the card's [actions menu](cards-actions.md#card-actions-menu).

- **Editing:** the summary is a 400 px sheet that does not trap focus. Every pinned field edits in place (a checkbox toggles; a dropdown lists its choices; text, number, date, URL and multi-select open a small editor with **Save** and **Cancel**, and **Escape** closes just that editor). If the card's value changed while the editor was open, the editor keeps what you typed, says what the value is now, and a second **Save** replaces it. In a multi-select field there is nothing to replace: **Save** applies your picks to the current value, so a choice someone else added or removed meanwhile is kept.
- **Actions:** **Move to…** moves the card and **Open card** opens the detail panel.
- **Placement:** it floats over the grid next to the card's column (or its sub-column), as the detail panel does, without resizing the grid. Below 1280 px, or when the card is not on screen, it sits at the right edge. At 640 px and narrower it fills the screen.
- **Dock to edge:** above 640 px its header has the same button as the detail panel (left of **Close**). The choice is shared (docking one docks the other) and remembered in this browser.

Top to bottom it shows:

- the swimlane name and a **Close** button, then the title and a short description;
- a banner when the card is overdue (**Was due Nov 12**) or stale (**In Review for 39 days**);
- **Status**: the previous column, the current column (marked, with a border and bold text, not color alone) and the next column;
- **Fields**: every custom field on the board, with **Not set** for an empty one, plus the assignee, due date, labels (**None** when the card has none) and when the card last moved (**Never moved** for a card that has not), and, when the board has custom fields, a note such as **2 of 8 pinned to the card**;
- **Open card** (opens the full [detail panel](cards-detail.md#card-detail-panel)) and **Move to…** (a column and swimlane picker; shown to people who can edit the card). A picker you have not touched follows the card if someone else moves it while the picker is open.

The open card is marked on the board with the same ring as the detail panel.

- Click or Shift+click another card to swap the summary to it.
- An empty part of the board, **Escape** or **Close** closes it, and focus returns to the card.
- Only one of the summary, the detail panel and the [Activity drawer](board-activity.md#activity-drawer) is open at a time. While the detail panel is open, a click or Shift+click on another card switches the panel.
- Opening a card from a link, the command palette or a relation opens the detail panel directly.

### Card peek

<span class="vb-version" title="Added in 1.1">1.1+</span>

Hover over a card for 600 ms to open a read-only **peek popover**. It shows:

- the description (rendered markdown), then a **Needs attention** list with every signal in words (Blocked with its reason, Overdue, Due soon, Needed now, Planned, unmet entry requirements, Stale), because the card face draws only the lead one as a word
- the due date, labels, checklist progress (`done / total`), and **Pinned fields** with every populated one in full as `Name: value`
- <span class="vb-version" title="Added in 1.3">1.3+</span> on a board with [checks](dimension-fields.md), how many are done, and up to two that need attention
- the non-pinned custom fields, a metrics line (weight, links and files, the reference link), the child-card progress bar for a parent, and the last-activity timestamp

**Using it:**

- It closes when the pointer leaves the card or any movement begins. <kbd>Esc</kbd> closes only the popover (a second press does what it normally does). Any other non-modifier key, scrolling, switching windows, pressing elsewhere, or opening the card's ⋯ or right-click menu also closes it.
- It never covers the toolbar or filter row, and is not shown while the detail panel is open (closing the panel does not bring it back; hover again).
- Its one control, **Edit**, switches to the editable [summary](#card-peek-sheet). Click the card for the detail panel, or Shift+click for the summary. The footer reads "Shift+Enter to edit · Enter to open".

<span class="vb-version" title="Added in 1.3">1.3+</span> **On a tablet**, press and hold a card for about half a second, then lift without moving, to open the same read-only summary; tap **Edit** for the editable one. Lifting without moving never moves the card; moving while holding drags it. On a phone (below 600 px) a long press opens the card, like a tap; use **Summary** in the [actions menu](cards-actions.md#card-actions-menu).

## Notifications

<span class="vb-version" title="Added in 1.3">1.3+</span>

Short notices appear at the bottom center of the screen for: a refused move, an import result, an archived or unblocked card, a preset you just applied (with **Undo**), a card link that no longer points to a card on the board, a card action result, the confirmation after joining from an invite, or (on the shared demo) a change that cannot be saved. Up to three show at once, the most important nearest the bottom. With the bulk action toolbar showing, notices sit just above it.

**How long they stay:**

| Notice | Stays |
|---|---|
| Success | 4 seconds (5 for "Card archived") |
| Other information | 6 seconds (8 for import and preset notices, 20 for a preset applied from a link) |
| Warning | 8 seconds (4 for a card no longer on the board) |
| Refused move | Until you dismiss it or make another move |
| Failed card action, "You've joined" confirmation | Until you dismiss it |

- **Pausing:** hovering a notice, tabbing into it, or switching browser tabs pauses the countdown, which restarts when you come back.
- **When more than three arrive**, a less important notice makes room (a refused move is never pushed out), and a **+N waiting** line counts the rest.
- **Dismissing:** every notice has a **×**. Press **Tab** from the board to reach notices; **Escape** dismisses the focused one and returns focus.
- **Screen readers** hear each once, politely, except refused moves and failures (right away). A notice raised inside the card detail panel (for example after **Unblock card**) is announced by the panel only.
