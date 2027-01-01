# Comment on a card and add images

Write notes, mention people and put links and images in text.

Part of [Cards](cards.md).

**Adding a note:** type in the comment box pinned at the bottom of the **Card** tab (a phone held sideways hides it until you tap **Comment**, and on **Comments and history** it sits at the end of the thread) and press <kbd>Enter</kbd> or **Post**, or press <kbd>R</kbd> to jump to it. The **Comments and history** tab has the same box and shares one draft; posting from either clears both.

After posting, the line above the box reads "Posted · You, just now" with a link to all comments (not shown on a phone held sideways). On a phone, while the keyboard is up, the section chips step aside, as do key facts that are fixed under the title.

**Rich comments <span class="vb-version" title="Added in 1.3">1.3+</span>:** the comment box and **Edit** on your own comment use a rich editor.

- Type `@` to mention someone, use **Insert link** (`http`, `https` or `mailto` only; a typed address stays text), and use **Insert image**, a paste or a drop onto the box for an image.
- A comment that holds Markdown the editor can't keep, such as a table you paste (from a spreadsheet or web page too), is written in a plain Markdown field instead ([details](card-descriptions.md#tables-and-other-markdown-the-toolbar-cant-edit)).
- An image uploads at once and also appears under **Links and files**; the toast's **Undo** (one per image) removes the file and takes it out of the comment you are writing or editing. Other pasted or dropped files are added to **Links and files**. Text copied together with a picture of it, such as spreadsheet cells, is pasted as text and the picture is not uploaded.
- While an image uploads, the box says "Uploading image…"; the image goes where you dropped it, and **Post** and **Save** wait until it finishes.
- If an image's file is removed some other way while you edit, saving says "Images can only show a file attached to this card."; delete the image and save again.
- Canceling an edit that added images asks "Discard the draft and its 2 images?" (with the count), as does closing the card, opening another card from the board, or emptying the box while an unposted comment holds images you added. **Keep editing** is the default (Escape too); **Discard** deletes those images.
- Inline images keep their space while loading, links open in a new tab, and comments written before 1.3 show as they did.
- On the public demo the **Insert link** and **Insert image** buttons are hidden.
- An image added under **Links and files** is never shown inline; that section labels inline images "In description" or "From a comment".

**Links and images in the description <span class="vb-version" title="Added in 1.3">1.3+</span>:** while you edit a description, the toolbar has **Insert link** and **Insert image** (hidden on the public demo; **Insert image** also when uploads are off). A link is `http`, `https` or `mailto`; a typed address stays text.

- A pasted or dropped image uploads at once, appears under **Links and files** as "In description", and the toast's **Undo** removes the file and takes the image out of the draft. Other pasted or dropped files go to **Links and files**.
- An image in the description follows the same rules as one in a comment: it shows only on its own card, and an imported board shows **File not included** where the import brought no file.
- Deleting an image from the description asks "Also remove the file from Links and files?"; **Keep file** is the default (Escape keeps it). **Remove file** takes effect on **Save**: the file leaves the list, "Removed image" shows wherever else it is referenced, and the toast's **Undo** restores the file (not the image in the description).
- **Cancel**, or a save that fails, keeps both the saved description and the file. Deleting a comment never removes its files.
- Under an inline image the caption reads "&lt;name&gt; · also in Links and files · Rename" when you may edit the file; **Rename** changes the file's title.
- On the demo, pasting an image says why it can't be added.

## Rich comments and inline images

<span class="vb-version" title="Added in 1.3">1.3+</span> A comment can hold links with link text, @mentions and images. Every comment written before 1.3 looks exactly as it did: its text is shown as typed, with @mentions highlighted, and characters like `*`, `#` or `1.` are not turned into formatting.

- **Images** are files in the card's [Links and files](links-and-files.md).
    - An image in a comment shows at most 360 px wide, with its name and "also in Links and files" under it; select it to open it in the image viewer (Escape closes it; the viewer has Download and Open in new tab; Ctrl/Cmd-click or middle-click opens the file in a new tab).
    - An image only ever shows on its own card: copied to another card it shows **Removed image**.
    - If the file is removed from Links and files, the comment shows **Removed image** in its place, and a comment imported from a board file shows **File not included**, because a JSON import brings no files.
- **Links** open in a new tab. Only `http`, `https` and `mailto` links are links; anything else shows as plain text.
- **Mentions** notify the same way as in a plain comment. A username is read whole, so `@ana.lee` notifies `ana.lee` ([mention rules](notifications.md#mention-notifications)).
- **Writing one:** use the card's comment box (see **Rich comments** above) or the [API](../api/cards.md#rich-comments).

**What other places show.** Email notifications, webhooks and share links carry no comment text, so nothing changes there. [MCP](mcp-server.md) comment tools return the text with `body_format` (`plain` or `markdown`); images there are `attachment:<id>` references, never file links. Extensions listening to the notification signal receive `comment_body_format` with the comment text ([API](../api/cards.md#rich-comments)).

**Public demo.** On the shared demo, comments are read-only, and a card description cannot gain a link or an image: saving one shows "This is a shared demo — links and images can't be added here." Text already on the demo boards keeps showing, and on the demo any link in a description shows as plain text.
