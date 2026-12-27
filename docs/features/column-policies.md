# Write down when a card may enter a column, and when it is done

<a id="column-policies"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

A board admin can give each column a short **policy**: its **entry criteria** (what must be true before a card moves in) and its **definition of done** (what must be true before the card moves on). Everyone on the board sees the policy from the column header.

"Make policies explicit" is a core Kanban practice, alongside WIP limits. When the rules for a column live only in people's heads, "Review" means something different to each person, and cards move on before they are ready.

The policy is text the board shows at the moments it matters: in the column header, while you drag a card over the column, and in card detail. In **Ask the mover to confirm** mode, a card dropped into the column first opens its entry criteria for the mover to confirm. Entry criteria belong to the column, not to one card: to choose between them, sub-columns, checks and a card's own to-dos, see [Breaking work down: which tool?](breaking-work-down.md).

**Yes, but:** a policy is guidance, not enforcement. The server never refuses a move because of it.

The entry-criteria confirm is a prompt in the web app only. These never show it:

- The API and the [MCP server](mcp-server.md)
- Bulk moves
- The card detail column (**Review ▾**) button
- **Move to…** in a card's [actions menu](cards-actions.md#card-actions-menu)
- **Move card to…** in the [command palette](keyboard-shortcuts.md#card-actions-in-the-command-palette)
- An admin's **Move anyway (admin override)** after a limit block
- Board import

Use [WIP limits](board-column-limits.md#hard-wip-enforcement) when you need a hard rule.

---

## Write a policy

You need to be a board admin. There are two ways in; both use the same editor and save the same policy.

**From Board settings** (every column in one place):

1. Open **Board settings → Rules & limits** and find **Column policies**. Every column is listed, including columns you have hidden, with its policy: **No policy**, or the criteria counts and **Advisory** / **Confirm on entry**.
2. Expand a column, edit its policy as in steps 2 to 5 below, then click **Save**. **Cancel** discards your edits.
3. One column is open at a time. If you open another column with unsaved edits, you are asked whether to discard them. Unsaved edits are also discarded if you switch Board settings tabs or close Board settings.

Everyone on the board can read these policies in **Board settings → Rules & limits**; only admins can change them.

**From a column:**

1. In the column header, open the **⋮** menu and choose **Column settings…**, then **Entering this column**. On a column that already has a policy, click **Policy** in the header, then **Edit policy**, which opens the same section. Entry criteria are **Guidance**: they are shown, or confirmed, but never enforced.
2. Under **Entry criteria**, click **+ Add criterion** and type one criterion per line, for example *Acceptance criteria written* or *Has an owner*.
3. In the **Completion** section, under **Definition of done**, add what must be true before the card leaves the column, for example *Reviewed by a second engineer*.
4. Use the **↑** and **↓** buttons to put the criteria in order, and **×** to remove one.
5. Choose what happens when a card enters:
    - **Show the criteria** (the default): the criteria appear in the header and while a card is dragged over the column.
    - **Ask the mover to confirm**: after a drop, the mover checks off every entry criterion before the card moves in.
6. Click **Save**.

Each list holds up to 8 criteria of up to 200 characters each, one line each. A list can be empty. Remove every criterion from both lists to remove the policy.

Everyone on the board sees a saved policy at once, without reloading. A public [share link](board-settings.md#board-sharing) does not show policies.

## Read a policy

A column with a policy shows a **Policy** button next to its name, at rest, not only on hover. On a narrow screen it is the clipboard icon alone.

Click it to see the entry criteria, the definition of done, and the mode (**Advisory** or **Confirm on entry**). Press Escape or click elsewhere to close it. On a touch screen the Policy button is in the column's ⋮ menu: choose **Column policy**.

A column with [class of service limits](board-column-limits.md#class-of-service-limits) has the **Policy** button too, even with no written policy. The popover then lists each class with its count and limit. Unlike the written policy, those limits are enforced when the board enforces WIP limits.

When you open a card, its column's **Definition of done** is listed in the **Progress** section of the *Card* tab (expand it; it starts collapsed) for reference. It never stops you moving the card on.

## Moving cards into a column with a policy

While you drag a card over a column with entry criteria, the drop target lists them (**Entry: …**). With the keyboard, the criteria are read aloud as you move over the column.

In **Ask the mover to confirm** mode, dropping the card opens **Move "…" to Review?** with each entry criterion as a box to tick.

- **Move to Review** stays unavailable until every criterion is ticked.
- **Keep in In progress** (named after the card's current column), Escape, or clicking outside cancels the move.
- Either way, focus returns to the card.

A [WIP or weight limit](board-column-limits.md#hard-wip-enforcement) comes first: if the drop would be blocked by a limit, the entry criteria do not open, and the move is refused as usual. If a board admin then uses **Move anyway (admin override)** on the blocked-move notice, the card moves in without the entry-criteria confirm. Moving a card within the same column never asks.

## Export, import and templates

Policies are part of the board's [JSON export](../api/board-export-json.md#get-apiv1boardsidexportformatjson), and a JSON import restores them. A board template column can carry a `policy` too. An import with a malformed policy is refused with `400`; a template's malformed policy is dropped, and the column is created without one.

## For API clients

`policy` is a field on every column object: `null`, or `{"v": 1, "entry": [...], "done": [...], "mode": "advisory" | "confirm"}`. Only board admins can change it. See the [Boards API](../api/board-columns.md#columns) and [Field Enforcement](../architecture/field-enforcement.md), where it is classified as advisory.
