# Format card descriptions with the toolbar or markdown

<a id="card-descriptions"></a>

Click a card's description to edit it, using the toolbar or typed markdown. Select **Save** to keep your changes.

**Why it matters:** Nothing is sent to the server until you select **Save**, and no way out of the card (Escape, closing it, switching tabs, opening another card, reloading) drops a changed draft without asking.

The editor parses both toolbar formatting and typed markdown, and stores the result as markdown. Mentions notify the person you name.

Admins can edit any card; members can edit cards they created (moderators any card). Viewers and collaborators can only read.

## Editing a description

Click anywhere on the description area. A toolbar appears and the cursor lands at the end of the existing text.

- **Empty description:** view mode shows the placeholder "Add a description…". Click it to start writing.
- **Pencil icon (✎):** appears at the top right on hover. Clicking it also enters edit mode.
- **Save:** select **Save**. The editor closes and shows the formatted result once the server has confirmed the save. If the save fails, see [When a save fails](#when-a-save-fails).
- **Cancel:** select **Cancel** to discard your changes and restore the saved text. It does not ask.
- **Escape:** with no changes, Escape leaves edit mode. With unsaved changes it asks **Discard unsaved changes?** **Discard** restores the saved text; **Keep editing**, or Escape again, keeps you editing.

### When a save fails

*(1.3+)* The editor closes only after the server confirms the save. Your text is never dropped because a save did not go through.

- **The save is refused or the connection drops:** the editor stays open with your text, says why, and **Save** becomes **Try again**.
- **Your session ends:** the draft is kept for this browser tab. Sign in again with the same account, open the card, and the description opens with your draft and the note **Unsaved changes restored**.
- **You close the card while it is saving:** the save carries on. If it fails, a notice says so, and your draft is there the next time you open the card in this tab.
- **Your role changes while you are editing:** when you can no longer edit the card, typing stops and your text stays on screen, read-only. Select **Copy text** to take it with you. **Discard text** closes the editor. Nothing is sent to the server. If you leave the card first, the kept draft opens the same way, read-only, the next time you open it in this tab.

### Leaving the card with unsaved changes *(1.3+)*

Every exit that can ask asks first; the few that cannot are listed at the end of the table. Nothing is saved unless you select **Save**.

| What you do | What happens |
|---|---|
| **Escape** | Asks **Discard unsaved changes?** in the editor |
| Close (**×**), the phone **‹ Board** button, a breadcrumb name, **‹ parent**, or Enter in the title | Asks the same question |
| Pressing outside the card, on the board or on another control (a toolbar or navigation link) | Asks the same question |
| The **Comments and history** or **Children** tab, or the parent chip that opens **Children** | Asks the same question |
| Activity drawer, Archived view or **Open full history** | Asks the same question |
| Another card | Asks the same question |
| Reload, close the browser tab, or leave the site | The browser asks whether to leave the page, also while a save is still in progress |
| Anything that leaves without a chance to ask | Your draft is kept for this browser tab |

**Yes, but:**

- **Escape:** **Discard** restores the saved text and leaves edit mode; the card stays open.
- **Close and related:** this row covers the swimlane or column name in the breadcrumb, and Enter in the title when "close on Enter" is on. A Ctrl-, ⌘-, Shift- or Alt-click, or a middle-click, on **‹ parent** opens it in a new tab and does not ask.

    **Discard** drops your changes and then closes the card (or opens the parent). **Keep editing** keeps your draft and the card stays open.
- **Pressing outside the card:** that press does nothing else. **Discard** closes the card; press the control again if you still want it.
- **Tabs:** **Discard** switches tabs.
- **Activity drawer, Archived view or Open full history:** this row means opening the Activity drawer (**Ctrl+\\** or **⌘\\**), the **View in Archived** action on the "Card archived" notice, the Archived shortcut, or the command palette's **Open full history**. **Discard** closes the card and then does what you asked. **Keep editing** keeps the card open and does nothing else.
- **Another card:** this row means **Previous** / **Next**, Alt+↑ / Alt+↓, clicking a card on the board, a card opened from Analytics, the **Parent** link in the card's details, a related card, the command palette (including open, why stale, block and unblock on a search result), or a link to another card on this board, such as a notification opened with the keyboard. **Discard** opens the other card.
- **Leaving without a chance to ask:** this row means the browser's Back and Forward buttons, a link that goes straight to another board (such as a notification for a card on another board, opened with the keyboard), **Archive** and **Delete** from the card (each has its own confirmation, which does not mention the draft), the card closing because it was deleted or archived elsewhere, and your session ending.
- **The kept draft:** the next time you open the card, its description opens in edit mode with your draft and the note **Unsaved changes restored**. **Save** keeps it; **Cancel** drops it.

    If someone changed the description after your draft began, the note adds **This description changed elsewhere since; Save replaces that change.** Your draft stays in the editor until you choose.

While the question is showing, trying another way out moves you back to it rather than asking twice, and **Discard** then does the last thing you tried.

A kept draft belongs to the account that wrote it: signing out clears it, and another account signing in to the same browser tab never sees it.

!!! note "Known limitations"
    - Pressing a control outside the card can move focus to that control for a moment before the question pulls it back.

!!! tip
    Drag the description area's bottom edge to resize it vertically. This helps with long descriptions that would otherwise scroll inside the editor.

## Toolbar reference

Every toolbar action is one click. The table lists the Bold and Italic shortcuts; the editor (Tiptap StarterKit, with no custom bindings in Visiban) also binds its own default shortcuts for the other formats.

| Button | Format | Keyboard shortcut |
|---|---|---|
| **B** | Bold | Ctrl+B / Cmd+B |
| *I* | Italic | Ctrl+I / Cmd+I |
| `</>` | Inline code | — |
| ≡ | Bullet list | — |
| 1. | Numbered list | — |
| H | Heading (level 2) | — |
| " | Blockquote | — |
| **A** | Text color | — |

Active formatting is highlighted. Clicking an active button removes the formatting.

### Text color

The **A** button opens a picker with nine preset colors (Default reset, White, Red, Orange, Yellow, Green, Blue, Purple, Pink) and *(1.3+)* a tenth **Custom** swatch.

- **Apply:** select text, then click a swatch. The button shows an underline in the active color.
- **Custom color** *(1.3+)*: click **Custom** to open a color square and hue slider with hex and R/G/B fields.
    - The color is applied to the text you had selected when you opened it, only when you click **Apply**.
    - **Cancel** or Escape closes the panel and puts your selection back. Pressing outside the editor discards the unapplied color.
    - A color you chose that is not one of the presets shows as the filled, ringed **Custom** swatch.
- **Keyboard:** the **A** button, the swatches and the panel's controls are all reachable with Tab and activated with Enter or Space.
- **Remove:** select the colored text and click the **Default** swatch.
- **Legibility:** the color you pick is stored as chosen, but the read-only view and the editing view both adjust it per theme to stay readable.
    - A pale color is darkened on the light theme, and a dark color is lightened on the dark theme.
    - So colors applied in the editor show in the read-only view and stay legible, for example White on the light theme.
    - The adjustment is display only, so switching themes while editing re-adjusts the text immediately and the saved color is unchanged.
- **Storage:** colors are inline HTML spans inside the markdown. They render in both the editor and the read-only view.

## Supported markdown syntax

Type markdown directly; no toolbar needed. Pasted markdown is parsed automatically.

| Syntax | Result |
|---|---|
| `**bold**` | **bold** |
| `_italic_` | *italic* |
| `` `code` `` | `code` |
| `## Heading` | Heading |
| `- item` | Bullet list item |
| `1. item` | Numbered list item |
| `> quote` | Blockquote |
| ` ```code block``` ` | Code block |

### Tables and other Markdown the toolbar can't edit

*(1.3+)* The toolbar editor has no way to hold some Markdown, such as tables, task lists (`- [ ]`), footnotes, HTML tags, HTML comments, reference-style links and links to a relative address. It never rewrites that content:

- **Opening a description that contains it:** the description opens as plain Markdown in a text field instead, with a note that says so. Only what you type changes; everything else is saved as it was. @mentions and pasted images still work there. Deleting an image there leaves its file under **Links and files**.
- **Pasting it:** a Markdown table pasted into a description switches the editor to the same Markdown field, with the pasted text at the cursor.
- **Pasting a table from a web page or a spreadsheet:** it is turned into a Markdown table, in the same field. The first row becomes the header, and a merged cell keeps its text in its first place. A single copied cell is pasted as text.
- **Pasting text that comes with a picture of it:** a spreadsheet copies its cells as text and also as an image. The text is what is pasted, and the picture is not uploaded. A web address copied from a cell or a paragraph is text too, and is pasted as it is. An image or a file copied on its own, with no text besides its name or address, is uploaded as before.

Some other things on a web page have no place in the toolbar editor, so they are pasted as text you can see:

- A checkbox becomes `[x]` or `[ ]`.
- Raised and lowered text gets a sign: 2<sup>10</sup> becomes `2^10`, and H<sub>2</sub>O becomes `H_2O`.
- A link to anything other than an `http`, `https` or `mailto` address keeps its text, followed by the address: `call (tel:+15550100)`. A link to a place inside the page it was copied from (`#top`) keeps only its text.
- A collapsible section (`<details>`) becomes its title and its text, each in its own paragraph.
- Images are left out, because a description only shows images attached to the card. A line under the editor says so.

Pasted plain text is read as Markdown, and Markdown joins lines into a paragraph and drops the spaces at the start of each. When pasted lines were indented, such as code, a line under the editor says the spaces were not kept; paste into a code block to keep them.

Text that looks like an HTML character reference, such as `&copy;`, stays as you typed or pasted it and does not turn into ©. In the stored Markdown it is written `&amp;copy;`.

A paste into the Markdown field itself is always plain text, so a table copied from a spreadsheet keeps its tabs there. The picture a spreadsheet copies with its cells is not uploaded there either.

The description goes back to the toolbar editor the next time you open it once that content is gone. The comment editor works the same way.

The saved description keeps this Markdown exactly, but view mode does not draw tables, task lists or footnotes: they show as text.

## @mentions

Type `@` plus a username or display name to mention a board member. An autocomplete dropdown filters as you type: use the arrow keys and Enter to select, or Escape to dismiss.

- Mentions are highlighted in blue in the editor and the rendered view.
- Saving a description with a new @mention sends that user an in-app notification, the same as @mentions in comments.
- Editing an existing mention does not send a duplicate.

!!! tip
    The autocomplete list shows up to six matching members. If you don't see the person, type more characters to narrow the results.

## View mode

Outside edit mode, the description renders bold, italic, headings, lists, code, code blocks, blockquotes, and links.

<span class="vb-version" title="Changed in 1.3">1.3+</span> Links in a description open only `http`, `https` and `mailto` addresses, and an image in a description can only show a file attached to the same card. Saving a description with any other kind of link or image shows the reason and keeps your draft. A description saved before 1.3 still shows as before and still saves when you edit the card's other fields.

## Permissions

| Role | Can view | Can edit |
|---|---|---|
| Admin | ✅ | ✅ |
| Member | ✅ | ✅ |
| Viewer | ✅ | ❌ |
| Collaborator | ✅ | ❌ |

**Yes, but:** viewers and collaborators get no edit affordance at all: no hover border, no pencil icon, and clicking does not enter edit mode.
