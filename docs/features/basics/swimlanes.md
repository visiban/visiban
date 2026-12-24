# Add, edit and delete swimlanes

A swimlane is a horizontal row that groups cards, for example by customer or project, and a board admin manages it from the lane's **⋮** menu.

**Why it matters:** lanes let you follow one customer or project across every column.

You need the Admin role on the board.

## Add a swimlane

1. Click **+ Add swimlane** below the last lane, or open a lane's **⋮** menu and choose **Add swimlane above…** or **Add swimlane below…**.
2. Enter a **Name**. **Contact email** and **Color** are optional.
3. Click **Add Swimlane**.

## Edit a swimlane

1. Open the lane's **⋮** menu and choose **Edit swimlane…**.
2. Change the name, color, fields, limits or default team.
3. Click **Save**.

![The menu on a swimlane band: Focus lane, Copy link, Edit swimlane, Change field order, Add swimlane above and below](../images/basics-swimlane-menu.png)

On a phone, tap **Lane actions** on the lane for **Edit**, **Field order**, **Focus**, **Move earlier** and **Move later**. To add a lane, tap **+ Add swimlane** below the board.

## Delete a swimlane

1. Move or delete the lane's cards. A lane that still has cards cannot be deleted.
2. Open **Edit swimlane…** and click **Delete swimlane**.
3. Confirm with **Delete**.

!!! warning "Archived cards go with the lane"
    Archived cards in the lane do not block the delete, and are permanently deleted with it.

!!! warning "The API does not check for cards"
    Only the web app refuses to delete a lane that has cards. Deleting a lane through the API permanently deletes the lane and all its cards.

## Go further

[Swimlanes](../swimlanes.md), [swimlane limits](../swimlanes.md#swimlane-limits) and [swimlane fields](../swimlane-fields.md).
