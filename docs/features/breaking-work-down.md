# Breaking work down: which tool?

<a id="which-tool"></a>

Visiban has seven ways to break work down or track progress inside a column. Pick by asking two questions: is it about **this one card** or **every card in the column**, and does it need **its own flow** or just **done / not done**?

**Why it matters:** the seven look alike on the board. A sign-off every card in Review needs can end up hand-typed into each card's checklist, and a piece of work that needs its own team and board can end up as a checklist item nobody else sees.

**The big picture:** a checklist and a child card belong to one card. Sub-columns, tracks, entry criteria and entry requirements belong to the column, so a board admin sets them up once and they apply to every card that enters it. A dimension belongs to the board, so every card on it carries the same check. A column is also called a **stage**, and a stage split into sub-columns is a **column with sub-columns** (see [Split a column into steps and tracks](sub-columns.md)). Neither sub-columns nor tracks block a move.

## Compare the seven

<a id="compare-the-six"></a>

| Tool | Use when | Belongs to | What it shows on the board |
|---|---|---|---|
| [Checklist](cards.md#card-detail-panel) | to-dos inside one card, done or not done | the card | a check mark and a "3/7" count on the card face |
| [Child card](child-cards.md#child-cards-setting) (on another board) | a piece of the work needs its own workflow, usually on another team's board | the card | child progress on the parent card's footer |
| [Sub-columns](sub-columns.md#sub-columns-and-tracks) | every card in a column works through the same ordered steps | the column | the card's position in the column with sub-columns (or a progress bar with **Show sub-columns** off) |
| [Tracks](sub-columns.md#sub-columns-and-tracks) | every card in a column gets the same checks, in any order | the column | one chip per track on the card |
| [Dimensions](dimension-fields.md#dimension-fields-13) | the same status compared across cards, with an owner and date | the board | a chip per pinned dimension, and the [Matrix](dimension-matrix.md#dimension-matrix) |
| [Entry criteria](column-policies.md) (column policy) | remind the mover what "ready" means on entry | the column | nothing on the card; shown on the column header and when a card enters |
| [Entry requirements](entry-requirements.md) | the server checks a card's custom fields before it may enter | the column | a notice when a move is refused, or flagged in Warn mode |

## The two-question rule

1. **Is it about this one card, or every card in the column?** One card: a checklist or a child card. Every card: sub-columns, tracks, dimensions, entry criteria or entry requirements.
2. **Does it need its own flow, or just done / not done?**
    - For one card: its own flow (an owner on another team, its own columns, its own history) is a child card. Done / not done is a checklist item.
    - For every card in the column:
        - steps that happen in order are sub-columns
        - checks that can finish in any order are tracks
        - the same status compared across cards in any column, with an owner and date, is a dimension
        - a reminder of what "ready" means before a card comes in is entry criteria
        - a condition the server checks on the card's custom fields before it may enter is an entry requirement

## One example per tool

**Checklist.** A card "Renew Acme contract" needs "Send the draft", "Get the signed copy" and "File it". Only this card needs them, and each is done or not.

Add them to the card's checklist. Each item can have an assignee and a due date, but it has no columns or history of its own.

**Child card.** The same renewal needs a security review that the security team runs on its own board, with its own columns. Make it a child card: a board admin turns on **Cards on this board can have children** in **Board settings → Rules & limits → Child cards**, then **Add child** on the card's **Children** tab creates it on the board set in **Where new child cards go**. The parent card's footer shows the child's progress.

!!! note "Child cards and board export (1.3+)"
    A single board's JSON export and import do not carry parent/child links, planned children or the board set in **Where new child cards go**. To keep them, [export the group](export-import.md#export-a-group-of-boards) that holds both boards.

    From a single-board file, an imported parent board keeps the setting and the parent item names but has no children, and the cards of an imported child's board have no parent. See [Export & import](export-import.md#export-import).

**Sub-columns.** Every card in **Build** goes through "Doing", then "Review", then "Ready". The order matters, and time in "Ready" is waiting.

Split **Build** into those three sub-columns in its **Stage** tab. Cards move through them left to right, and analytics counts the last one as wait time ([you can count it as work instead](sub-columns.md#last-sub-column-work)): the Analytics page shows each split column's median time cut into work and wait, with the wait part dotted (see [Work and wait](flow-metrics.md#work-and-wait)). The split covers the visits with a sub-column record; visits with none count in the column's time but not in its split.

**Tracks.** Every card in **Review** needs a Legal sign-off and a Security sign-off, in either order. Add two tracks, "Legal" and "Security", in the **Stage** tab instead of typing them into each card's checklist.

Each card shows a chip per track, and its value is set in the card's **Custom fields**. A swimlane where Legal does not apply can mark that track not applicable for all its cards.

**Dimensions.** Every card on a sales board needs a security review, whichever column it is in, and someone has to own it by a date. Make "Security review" a dropdown field with **Dimension** on. Each card can give it an owner, a next action and a target date, and the Matrix compares it across cards.

**Entry criteria.** Before a card enters **Review**, the mover should confirm "Tests pass" and "Description is complete". Write those as the column policy's entry criteria and choose **Ask the mover to confirm**.

Nothing changes on the card; the criteria show on the column header and when a card is dropped in. They are a prompt in the web app, not a rule the server enforces.

**Entry requirements.** A card may only enter **Review** once its "Estimate" field is filled and its "Legal" dimension is satisfied.

Pick this over entry criteria when the check must hold no matter who moves the card or how (the API and MCP included), and over sub-columns when the check is about the card's data, not the order of steps. Set the conditions per column in **Board settings** and choose Warn, Block or Hard. See [Entry requirements](entry-requirements.md).

For a one-line definition of each term used here and the rest of 1.3's vocabulary, see [Concepts at a glance](concepts.md).
