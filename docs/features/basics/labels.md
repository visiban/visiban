# Label cards

Labels are colored tags that show on a card, and they belong to one board.

**Why it matters:** labels mark a kind of work across every column and swimlane, and you can [filter](../filtering.md) by them.

## Put a label on a card

1. Click the card to open it.
2. Under **About**, find **Labels**.
3. Click a label to add it. Click it again to remove it.

![The Labels row on an open card, with Feature selected and a New label button](../images/basics-card-labels.png)

Members can label cards they created. Board admins and moderators can label any card.

## Create a label

Board admins only.

1. On any open card, click **+ New label** under **Labels**.
2. Type a name, then click a color to create the label, or press **Enter** to use the color already selected.

## Rename or delete a label

The web app has no screen for this. A board admin can do it through the [labels API](../../api/boards.md#labels).

## Start every new board with the same labels

A group can define [shared labels](../groups.md#group-shared-labels). They are copied only to boards created from the group's page.

- Imported boards, and boards created with `POST /api/v1/boards/`, do not get them.
- A board gets only that group's own labels.
- Later changes to the shared labels do not reach existing boards.
