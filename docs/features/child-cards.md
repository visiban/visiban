# Break a card into child cards

<span class="vb-version" title="Added in 1.3">1.3+</span>

Give a card child cards on another board when the work needs its own workflow.

**Why it matters:** the parent shows progress without anyone copying status between boards.

## Child cards setting

<a id="child-cards"></a>

Cards can be linked parent to child across boards, and the hierarchy is two-tier by design:

- A board whose cards can have children is a **parent board**, and the child cards live on another board.
- A board with that setting off is an ordinary board that can *hold* children. A **child board** is simply the board where child cards live; it is not a kind of board.
- A card is never both a parent and a child, so each card stays within two tiers.

To add a child, open the parent card's **Children** tab and select **Add child** ([details](#default-child-board-and-add-child)).

To back up or move boards with the links between their cards, [export their group](export-import.md#export-a-group-of-boards) (1.3+); a single board's export has no links. To decide between a child card and a checklist item, see [Breaking work down: which tool?](breaking-work-down.md).


A board admin chooses which one in **Board settings → Rules & limits → Child cards** with the **Cards on this board can have children** switch.

It is off by default, so every existing board stays an ordinary board and nothing changes until an admin turns it on. Boards that never use hierarchy are never asked to pick a role. Other members see the choice as a read-only line.

<span class="vb-version" title="Added in 1.3">1.3+</span> While the switch is off, a card with a checklist says that part of the work can be tracked on another board. A board admin gets a **Set up child cards** link that opens the switch; other members who can edit cards are told that a board admin can turn it on. The line is not shown to viewers or commenters, or on a board whose own cards are children of another board's cards (the switch is refused there), and dismissing it hides it on every board for your account.

The line still shows on two kinds of board where the switch is refused ([#3502](https://gitlab.com/visiban/visiban/-/issues/3502)):

- The board's only child cards are archived.
- Another board has this one set in **Where new child cards go**.

On both, a board admin who follows the link finds the switch dimmed, with the reason under it. Other members are told that a board admin can turn it on, though an admin has to clear that reason first.


The switch can be refused, and then it stays focusable but dimmed. Only turning it **on** can be refused. Activating it moves focus to a **"A child can't also have children"** list that says why:

- Cards on this board are children of cards on another board. **Show the N cards** closes settings and filters the board to them (Parent: Any parent).
- Another board has this one set in **Where new child cards go**, with a **Change on \<board\>** link when you administer that board, or "Ask an admin of that board".

Fix the cause and the line clears. If the server still refuses, the reason shows under the switch; if the check itself fails, "Couldn't check whether this can change" appears with **Retry**.


**Turning it off when cards already have children.** An inline confirm under the switch reads **Turn off children on \<board\>?** and says, for example, "9 cards here have children. They keep them and stay linked, and the tab and rollup stay on those 9 cards. The 9 can still Add child; no other card can get children."

- **Keep it on** cancels; **Turn off** saves.
- Focus starts on **Turn off**. Escape cancels and returns focus to the switch, but does nothing while the change is saving.
- With no such cards, the switch turns off at once.

Afterward, each card that still has children keeps its Children tab, rollup, **Add child** and **Link existing** until its last child is unlinked, moved away or deleted. A [group export](export-import.md#export-a-group-of-boards) keeps these links too: the import restores them and leaves the setting off.

The board can still be chosen in another board's **Where new child cards go**, and a card on it can be linked as a child while it has no children of its own. A card is never both a parent and a child, so the hierarchy stays two tiers per card.


On a card that has children, the card-detail header shows a **Parent chip** (named by the board's parent name, with the child count) that opens the Children tab.

On the board, a parent card's footer shows a child count such as `1/3`, with a blocked count when a child is blocked. Rest the pointer on the card, or press Shift+Enter, to see the progress bar in the card summary, where "Work moved N ago" and "Work idle" stay current without a reload.

Blocked children that [wait until a date](blocked-cards.md#waiting-until) are named ("3 blocked (1 waiting)") and never make the work idle.

### What a parent card is called

While **Cards on this board can have children** is on, a board admin can name the parent cards under **What do you call a parent card on this board?**: a **Singular** and a **Plural** field, for example "Initiative" and "Initiatives".

Both start empty, so the board says "Parent". The **Opportunity**, **Initiative** and **Release** suggestions fill both fields; choosing the active one again clears them. Any text works, up to 24 characters.


The name appears in two places: on a child card, the parent row is labeled with the parent board's singular name once a parent is linked; and in **Link a parent card**, the line under the Board picker reads, for example, "Pipeline calls these Initiatives". The word "Children", the Children tab, the rollup, the Parent filter and the public share link never change.

## Parent card (child side)

A card on a board whose cards cannot have children can be linked to one **parent** card on another board. The parent's own columns and this card's columns stay independent: moving one never moves the other.

An archived card cannot be linked to a parent and its Needed cannot be changed; restore it first. Unlinking a parent or child still works on an archived card (*since 1.3*, #1957).

- **Link a parent.** The **Parent** row at the top of the card details reads "Not linked" with a **Link a parent** button, for members and admins, when you belong to at least one parent board.
    - The picker lists those boards in a **Board** select; search by title or card number, then choose **Link to** *card* (Up, Down and Enter work).
    - Cards that can't be chosen stay listed with the reason, such as "Its children are on Onboarding" (a parent's children all live on one board) or "Has 100 children (the limit)". A card you can't open is never listed.
- **Siblings.** When the parent has two or more live children on this board, the Parent row reads, for example, "2 of 5 siblings done".

    A child counts as done in a done column unless it is blocked, the rule the parent's Children tab summary uses, so the two never disagree. Archived children and children on other boards are not counted. The line is not shown for a parent you can't open.
- **On the card face.** In the Comfortable layout a linked card shows one line above its title with the parent's title, board and column, such as "↳ Renewal · Acme › Proposal" (*since 1.3*). An archived parent adds "· Archived". Long names wrap. Standard, Dense and Compact cards show no parent line, and no lock for a hidden parent.
- **In the card summary.** The hover summary and the card summary show the same parent, board and column at every density (*since 1.3*).
- **A parent you can't open.** When the parent is on a board you don't have access to, the card face and the Parent row show only "Linked card you can't open", with a lock. No title, board or column is shown.
- **Unlink.** The **Unlink** button on the Parent row removes the link at once, without asking. It changes nothing else about the card.
    - A toast offers **Undo**, which links the same parent again; you can also link it again from the picker. Undo is offered on both sides of the link.
    - For a parent you can't open, the toast has no Undo, because you have no access to the parent's board and so can't link to it. The same holds for a visible parent whose board you can't link to: no Undo. Use **Link a parent** where you can.
    - If Undo fails, the toast says "Couldn't link \<card\> again". Both cards record the link and the unlink in their history.
- **Live.** When someone links, unlinks, renames or moves a parent, or renames its board or column, the parent line updates for everyone on the child's board; the sibling line updates when a sibling moves column, is archived, restored, blocked, unblocked, deleted, linked or unlinked.

Public share links show no parent line. On a phone the picker opens as a full-screen sheet with **‹ Card** and **Close** that shrinks above the on-screen keyboard. A parent's children are shown on its [Children tab](children-tab.md#children-tab-parent-side).

<a id="default-child-board-and-add-child"></a>

### Where new child cards go, and Add child

A parent board can set **Where new child cards go**: the board where **Add child** on one of its cards creates the new child card, in that board's first column and first lane.

It is a preference, not a link, so setting, changing or clearing it never moves or unlinks an existing child. A parent's children always stay on one board: once a card has children, Add child uses their board, and a default change only applies to parents with no children yet. Different parents on one board may still have their children on different boards.


- **Who can set it:** an admin of both boards.
    - In **Board settings → Rules & limits → Child cards**, the **Where new child cards go** select appears while the switch is on and lists the boards you administer; any that fail the rule below appear disabled, with the reason. Choose **None (ask each time)** to clear it.
    - The select and the Add child chooser list at most 100 boards, by name, always including the current default; above that they say, for example, "Showing 100 of 240 boards, by name."
    - Clearing needs admin on the parent board only. The same value is writable through the board PATCH API.
- **Which boards qualify:** a board whose cards cannot have children, that has at least one swimlane, and whose first column allows card creation. A board named as another board's default cannot turn on "cards can have children" until that default is cleared.
- **Boards that can't take children yet:** a board you can add cards to (for the Rules select, one you administer) that fails that rule still appears in the select, after the boards you can pick, grayed out with what to fix under its name.
    - The reasons are "Add a swimlane first", "Its first column doesn't allow new cards" or "Add a column first". The keyboard skips these boards.
    - When they are the only boards, Add child shows no select: it says "No board can take new children from \<board\> yet. Fix one of these first, or ask a board admin to." and lists each under "Can't take children yet:".
    - If the current default no longer qualifies, the Rules select keeps it by name, marked "Current default". Boards whose own cards can have children are never listed.
    - When more boards than shown can't take children, a line reads "Showing N of M boards that can't take children yet, by name."
- **Turning children off** on the parent board clears its default.
- **Deleting the child's board** clears the choice; Add child then asks which board to use. Each parent that lost children records "N children removed: their board was deleted", and each child of a deleted parent board records "Parent removed: its board was deleted". The deleted board is never named in that history.
- **Add child chooser:** a card on a parent board with member access or above shows an **Add child** button on its Children tab. It opens a dialog (a full-screen sheet on a phone) titled **Add child to \<board\>**.
    - The dialog has the line "Parent: \<card title\> · \<column\>".
    - Under **Title**, a line reads "A child card has its own workflow on another board. For a simple to-do, use the checklist." (see [Breaking work down: which tool?](breaking-work-down.md)).
    - With a default, the board is preselected and the button reads **Add to \<board\>**; without one, members see **Choose a board** and the button stays disabled until a board and a title are given. Admins of both boards also get **Use \<board\> as the default for \<this board\>**.
    - Once a card has children, the select is replaced by the board they are on; if you cannot open that board, Add child is unavailable. If the boards cannot be loaded, the dialog offers **Retry**.
    - An archived card cannot get new children ("This card is archived. Restore it before adding children."; the server refuses with `parent_archived`), with one exception: a card that was once its child and was unlinked may be linked back, so an unlink can be undone.
- **Delete confirm:** the confirm for deleting a board that holds children of cards on other boards says how many parents lose them, naming the parent boards you can open and "another board you can't open" for the rest.

## Go further

<a id="planned-children"></a>
<a id="planned-child"></a>
[Plan child cards before the work starts](planned-children.md): add planned children and start them later.

<a id="children-tab-parent-side"></a>
[Follow children from the parent card](children-tab.md): add, link, move and unlink children.

<a id="children-mode"></a>
[See every parent's children on the board](children-mode.md): compare children across every parent on the board.
