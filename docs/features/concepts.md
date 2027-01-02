# Concepts at a glance: one definition per term

<a id="concepts"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

Each term the app uses for organizing work has one plain definition here, with what it belongs to, where to find it, and a link to its full section. The app links to these definitions, so a term in a tooltip or a settings panel lands on the entry below.

Several terms sound alike. A checklist item and a child card both break a card down, and a sub-column and a check can both sit inside a column, but each does a different job. To choose between them, see [Breaking work down: which tool?](breaking-work-down.md).

Every entry has the same four lines: what it is, what it belongs to, where to find it, and the section that explains it in full. The anchor of each entry is stable: a heading elsewhere can be renamed without breaking a link to the entry here (see [Anchors](#concept-anchors)).

**Yes, but:** this page defines terms; it does not repeat the rules. Limits, permissions and edge cases are in the linked sections.

---

## Terms by owner

| Belongs to | Terms |
|---|---|
| The basics | [board](#concept-board), [card](#concept-card), [swimlane](#concept-swimlane), [movement](#concept-movement), [group](#concept-group), [role](#concept-role) |
| A card | [checklist item](#concept-checklist-item), [child card](#concept-child-card), [planned child](#concept-planned-child) |
| A board (holding cards) | [child board](#concept-child-board) |
| A board (a way to look at it) | [Matrix](#concept-matrix) |
| A column | [stage](#concept-stage), [sub-columns & checks settings](#concept-stage-settings), [sub-column](#concept-sub-column), [entry criteria](#concept-entry-criteria), [entry requirements](#concept-entry-requirements), [column policy](#concept-column-policy), [WIP limit](#concept-wip-limit) |
| A board | [check](#concept-check), [custom field](#concept-custom-field), [field set](#concept-field-set), [Band, Details and Hidden](#concept-field-visibility) |
| A board or group | [health status](#concept-health-status) |

## The basics

### Board

<a id="concept-board"></a>

A **board** is one process laid out as a grid: columns across, swimlanes down, and cards in the cells.

- **Belongs to:** a group, or a person for a personal board.
- **Where do I find it?** **All boards** on [Home](navigation.md#home).
- **Full section:** [Board layout](board.md#board-layout).

### Card

<a id="concept-card"></a>

A **card** is one piece of work. It sits in exactly one column and one swimlane.

- **Belongs to:** the board.
- **Where do I find it?** A cell of the board grid. Click it to open its details.
- **Full section:** [Work with cards](cards.md#cards).

### Swimlane

<a id="concept-swimlane"></a>

A **swimlane** is a horizontal row that groups cards, for example by customer or project. It crosses every column.

- **Belongs to:** the board.
- **Where do I find it?** The band above each row of cards.
- **Full section:** [Swimlanes](swimlanes.md#swimlanes).

### Movement

<a id="concept-movement"></a>

A **movement** is the record of a card changing column or swimlane: from where, to where, when and by whom.

- **Belongs to:** the card.
- **Where do I find it?** The card's **Comments and history** tab, and **Full history** in the board's **⋮** menu.
- **Full section:** [Card History](card-history.md).

### Group

<a id="concept-group"></a>

A **group** is a set of people and the boards they share. A role given on a group also applies to what is inside it.

- **Belongs to:** the instance, or a parent group.
- **Where do I find it?** **Your groups** on [Home](navigation.md#home), and the Groups page.
- **Full section:** [Groups](groups.md).

### Role

<a id="concept-role"></a>

A **role** says what a person can do on a board or group: Admin, Member, Collaborator or Viewer.

- **Belongs to:** one person on one board or group.
- **Where do I find it?** **Board settings → Members** (board admins), or the group's **Members** list.
- **Full section:** [The four board roles](rbac/roles.md#the-four-board-roles).

## Work inside a column

### Stage

<a id="concept-stage"></a>

A **stage** is a column: older pages and the API use the word. One split into sub-columns is a **column with sub-columns**.

- **Belongs to:** the board.
- **Where do I find it?** The board grid. The column's header menu opens its settings.
- **Full section:** [Lay out the board: Columns](board-columns.md#columns).

### Sub-columns & checks settings

<a id="concept-stage-settings"></a><a id="stage-settings"></a>

**Sub-columns & checks** is the section of Column settings where a board admin sets up a column's sub-columns, checks and swimlane exceptions, for every card in that column.

- **Belongs to:** the column.
- **Where do I find it?** The column's **⋮** menu, then **Column settings…**, then **Sub-columns & checks**. On a phone, **Column actions**, then **Sub-columns and checks**.
- **Full section:** [Sub-columns & checks settings](sub-columns.md#stage-settings).

### Sub-column

<a id="concept-sub-column"></a>

A **sub-column** is one ordered step inside a column. The steps run from left to right; leaving early warns but does not block. A column has no sub-columns or 2 to 4 of them.

- **Belongs to:** the column.
- **Where do I find it?** On the board, as the dashed divisions under the column header. To change them, **Column settings… › Sub-columns & checks**, then **Sub-columns, in order**.
- **Full section:** [Sub-columns and checks](sub-columns.md#sub-columns-and-tracks).

### Check

<a id="concept-check"></a><a id="concept-track"></a><a id="concept-dimension"></a>

A **check** is something every card needs settled, such as a security review or a legal sign-off. On each card it is **open**, **done** or **not applicable**, and it can have an owner, a next action and a target date. A check with no value yet reads **Not set** and counts as open. For one card's to-dos, use its [checklist](#concept-checklist-item).

The same check shows in two ways. On a card, it is under **To finish** in the card's details, and it is a chip on the card face if a board admin pins it. A board admin can also show a check in a column: every card in that column then has its chip, pinned or not, until the card leaves.

- **Belongs to:** the board. Its value, owner, next action and target date belong to each card.
- **Where do I find it?** The chips on the card, and **To finish** in the card's details. If you can edit the card, select the chip to change its value.
    - To show one in a column, or create one there: **Column settings… › Sub-columns & checks**, then **Checks, any order**.
    - To edit its values: **Board settings → Card fields**.
- **Full section:** [Dimension fields](dimension-fields.md#dimension-fields-13) and [Checks in a column](sub-columns.md#sub-columns-and-tracks).

**In the API** the older names stay, so existing integrations keep working: a check is a custom field with `is_dimension: true`, the checks shown in a column are its `tracks`, and done is `satisfied`.

### Entry criteria

<a id="concept-entry-criteria"></a>

**Entry criteria** are the short list of what must be true before a card moves into a column. They are part of the column's policy and are guidance: in the web app a column can ask the mover to confirm them, but the server never refuses a move because of them.

- **Belongs to:** the column.
- **Where do I find it?** The **Policy** button in the column header (on a touch screen, the column's ⋮ menu, then **Column policy**). To write them, the column's **⋮** menu, then **Column settings…**: entry criteria are under **Entering this column**, the definition of done under **Completion**, or **Board settings → Rules & limits → Column policies**.
- **Full section:** [Column Policies](column-policies.md#column-policies).

Entry criteria are advisory text. A rule the server enforces on a move, such as a field that must be filled before a card enters a column, is a different thing, called an [entry requirement](#concept-entry-requirements).

### Entry requirements

<a id="concept-entry-requirements"></a>

**Entry requirements** are conditions on a card's fields that the server checks when a card moves into a column: an amount above a threshold, a field filled in, a check done, or a whole field set complete. They are the enforceable form of entry criteria.

Each column chooses a mode:

- **Warn** lets the move happen and says what was not met.
- **Block** refuses it unless an admin overrides with a reason, or the card's assignee when the board allows it.
- **Hard** refuses it for every role.

Entry criteria stay free text that a person reads; entry requirements are checked by the server whether or not anyone reads them.

- **Belongs to:** the column.
- **Where do I find it?** **Board settings → Rules & limits → Entry requirements**.
    - A column's **Column settings… › Entering this column** shows a summary and links there.
    - When a move is refused, the message says which requirements were not met, and **Fill in and move** lets you fix them in place.
- **Full section:** [Entry requirements](entry-requirements.md#entry-requirements).

### Column policy

<a id="concept-column-policy"></a>

A **column policy** is a column's entry criteria and its definition of done, plus a mode: **Advisory**, or **Ask the mover to confirm** (shown as a **Confirm on entry** badge).

- **Belongs to:** the column.
- **Where do I find it?** The **Policy** button in the column header (on a touch screen, the column's ⋮ menu, then **Column policy**). Admins edit it from the column's **⋮** menu or from **Board settings → Rules & limits → Column policies**.
- **Full section:** [Column Policies](column-policies.md#column-policies).

### WIP limit

<a id="concept-wip-limit"></a>

A **WIP limit** is the most active cards a column (or a swimlane) should hold at once. The column header shows `count / limit` with a meter. Whether a move past the limit is refused depends on the board's **Enforce WIP limits** setting and its **Hard mode (no admin override)** option.

- **Belongs to:** the column, or a swimlane.
- **Where do I find it?** The column header.
    - To change it, the column's **⋮** menu, then **Column settings… › Limits & aging**.
    - Enforcement is in **Board settings → Rules & limits**.
- **Full section:** [Columns](board-columns.md#wip-limit) and [Hard WIP enforcement](board-column-limits.md#hard-wip-enforcement).

## Work inside a card

### Checklist item

<a id="concept-checklist-item"></a>

A **checklist item** is a to-do inside one card, either done or not done. It can have an assignee and a due date, but no columns or history of its own.

- **Belongs to:** the card.
- **Where do I find it?** Open the card; the **Checklist** section is on the **Card** tab. The card face shows a check mark and a "3/7" count.
- **Full section:** [Card detail panel](cards-detail-fields.md#checklist).

### Child card

<a id="concept-child-card"></a>

A **child card** is a card on another board that carries a piece of a parent card's work in its own workflow, such as the security team's review of a contract. The parent's footer shows the child's progress. A card is never both a parent and a child.

- **Belongs to:** the card (the parent), with the child living on another board.
- **Where do I find it?** The card's **Children** tab, with **Add child**. A board admin turns the feature on in **Board settings → Rules & limits → Child cards** with **Cards on this board can have children**.
- **Full section:** [Child cards setting](child-cards.md#child-cards).

### Child board

<a id="concept-child-board"></a>

A **child board** is whichever board a child card lives on. It is not a special kind of board: it has its own columns and its own cards, and some of those cards belong to cards on another board.

- **Belongs to:** nothing: it is a board like any other. A parent board can say **Where new child cards go**.
- **Where do I find it?** Open a parent card's **Children** tab; it names the board each child is on.
- **Full section:** [Child cards setting](child-cards.md#child-cards).

### Planned child

<a id="concept-planned-child"></a>

A **planned child** is a child card for work the parent will need once it reaches a later column. It waits in the child's board's first column and its due date does not count until the parent reaches the column it is **Needed** at (or someone pulls it out of To do).

- **Belongs to:** the parent card.
- **Where do I find it?** **Add child**, in the **Needed** field (**Now**, or a later column on the parent's board). On the parent's **Children** tab it reads "Planned for a later column".
- **Full section:** [Planned children](planned-children.md#planned-child).

## Fields

### Custom field

<a id="concept-custom-field"></a>

A **custom field** is a named, typed value that a board admin adds to every card (a **card field**) or every swimlane (a **swimlane field**), such as a budget, a region or a sprint. A [check](#concept-check) is a custom field with extra rules.

- **Belongs to:** the board.
- **Where do I find it?** **Board settings → Card fields** or **Swimlane fields**. Values show on the card, in its **Custom fields** section, or on the lane band.
- **Full section:** [Custom Fields](custom-fields.md#custom-fields).

### Matrix

<a id="concept-matrix"></a>

The **Matrix** is a read-only view of the board with one row per card and one column per check.

- **Belongs to:** the board; it appears once the board has a check.
- **Where do I find it?** **View › Show as › Matrix**, or press <kbd>M</kbd> to cycle the views the board offers (not on phones).
- **Full section:** [Matrix view](dimension-matrix.md#dimension-matrix).

### Relations view

<a id="concept-relations-view"></a>

**Relations view** is a read-only map, or list, of the cards on a board that block or relate to each other. The board's filters apply to it.

- **Belongs to:** the board; **View** offers it once a card is blocked by another card, and any card with a relation links to it.
- **Where do I find it?** **View › Show as › Relations**, or press <kbd>M</kbd> to cycle the views the board offers (not on phones). Or press **Show in Relations view** in a card's **Connected** section.
- **Full section:** [Relations view](card-relations.md#relations-view).

### Field set

<a id="concept-field-set"></a>

A **field set** is a named block that groups some of a board's card fields in the card detail, with a progress count of how many are filled. It only changes how fields are displayed: it holds no values and never blocks a move.

- **Belongs to:** the board.
- **Where do I find it?** **Board settings → Field sets**. On a card, the **Custom fields** section becomes **Field sets** once the board has one.
- **Full section:** [Field sets](swimlane-fields.md#field-sets).

### Band, Details and Hidden

<a id="concept-field-visibility"></a>

**Band**, **Details** and **Hidden** are the three places a swimlane field can show:

- **Band** is for up to 6 fields (2 by default): on a desktop board they are listed first in the lane's **Details** panel, and on a phone they sit beside the lane name (as many as fit, 2 on a narrow phone).
- **Details** is in the same panel, after the Band fields.
- **Hidden** keeps the field off the band, though it can still be read, searched and filtered.

- **Belongs to:** the swimlane field, set per board.
- **Where do I find it?** **Board settings → Swimlane fields**, the **Show** control on each row.
- **Full section:** [Choosing where each field shows](swimlane-fields.md#field-visibility).

## Status

### Health status

<a id="concept-health-status"></a>

**Health status** is a judgment, set by hand or calculated, that a board or group is **On track**, **At risk** or **Off track**. A group's status carries down to its subgroups and boards until one sets its own.

- **Belongs to:** a board or a group.
- **Where do I find it?** Next to the star after a board's name, or under a group's name. Admins click it to set one.
- **Full section:** [Health Status](health-status.md#health-status).

---

## Anchors

<a id="concept-anchors"></a>

Every entry above has an explicit `<a id>` anchor, so a heading rename cannot break a link from the app. These are the ids on this page, and the ids on the feature pages that the entries link to. Do not rename or remove one without updating every link that uses it.

| Term | Anchor on this page | Anchor on its full section |
|---|---|---|
| Concepts (page) | `concepts.md#concepts` | none |
| Board | `concepts.md#concept-board` | `board.md#board-layout` |
| Card | `concepts.md#concept-card` | `cards.md#cards` |
| Swimlane | `concepts.md#concept-swimlane` | `swimlanes.md#swimlanes` |
| Movement | `concepts.md#concept-movement` | `card-history.md` |
| Group | `concepts.md#concept-group` | `groups.md` |
| Role | `concepts.md#concept-role` | `rbac/roles.md#the-four-board-roles` |
| Stage | `concepts.md#concept-stage` | `board-columns.md#board-columns` |
| Sub-columns & checks settings | `concepts.md#concept-stage-settings` | `sub-columns.md#stage-settings` |
| Sub-column | `concepts.md#concept-sub-column` | `sub-columns.md#sub-columns-and-tracks` |
| Check | `concepts.md#concept-check` | `dimension-fields.md#dimension-fields-13` |
| Entry criteria | `concepts.md#concept-entry-criteria` | `column-policies.md#column-policies` |
| Entry requirements | `concepts.md#concept-entry-requirements` | `entry-requirements.md#entry-requirements` |
| Column policy | `concepts.md#concept-column-policy` | `column-policies.md#column-policies` |
| WIP limit | `concepts.md#concept-wip-limit` | `board-columns.md#wip-limit` |
| Checklist item | `concepts.md#concept-checklist-item` | `cards-detail-fields.md#checklist` |
| Child card | `concepts.md#concept-child-card` | `child-cards.md#child-cards` |
| Planned child | `concepts.md#concept-planned-child` | `child-cards.md#planned-child` |
| Child board | `concepts.md#concept-child-board` | `child-cards.md#child-cards` |
| Matrix | `concepts.md#concept-matrix` | `dimension-matrix.md#dimension-matrix` |
| Custom field | `concepts.md#concept-custom-field` | `custom-fields.md#custom-fields` |
| Field set | `concepts.md#concept-field-set` | `swimlane-fields.md#field-sets` |
| Band, Details and Hidden | `concepts.md#concept-field-visibility` | `swimlane-fields.md#field-visibility` |
| Health status | `concepts.md#concept-health-status` | `health-status.md#health-status` |
