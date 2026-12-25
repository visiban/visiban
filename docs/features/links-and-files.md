# Keep a card's links and files in one list

<span class="vb-version" title="Added in 1.3">1.3+</span>

Open a card and expand **Links and files**. On a card with nothing there yet, press **Link** or **File or image** in the **Add to this card** row first. It lists the card's links, its uploaded files and its [pull or merge request](card-links.md) in one place.

**Why it matters:** the spec, the tracking sheet and the screenshot sit with the work, named so others know what they are, instead of buried in the description or the comments.

## Add a link

1. Click **Add link**.
2. Paste the URL. Visiban recognizes Google Docs, Sheets, Slides and Drive, Dropbox, Box, OneDrive and SharePoint, GitHub and GitLab from the address alone and shows, for example, *Recognized: Google Sheets · docs.google.com*. It never opens or fetches the link.
3. Give it a **Title** (left empty, the domain is used) and, if useful, a one-line **Description**.
4. Click **Add link** or press Enter. Esc cancels.

Only `http` and `https` links are accepted.

## Upload a file

Click **Upload** (or **File or image** in the **Add to this card** row on a card with no files yet). A file can then get a title and description with **Edit**. **Replace file** (in the row's **⋯** menu, or in **Edit**) uploads the new file first and only then removes the old one, keeping its title, description and pin; if the upload is refused, the old file stays.

## Paste or drop onto the card

<span class="vb-version" title="Added in 1.3">1.3+</span>

With a card open and no text field selected, paste (<kbd>Ctrl</kbd>+<kbd>V</kbd>, <kbd>⌘V</kbd> on a Mac) adds what is on your clipboard to **Links and files**:

- **A screenshot or image** uploads at once. While it uploads you can name it (it starts as *Screenshot* and the date and time) and describe what people should notice. Press <kbd>Enter</kbd> to save, or <kbd>Esc</kbd> to keep the default name.
- **Several files** upload one after another with their own names.
- **A link** (`https://` or `http://`) opens **Add link** with the address filled in, ready for a title. Visiban never opens or fetches the link.
- **Plain text** goes nowhere: select a field first.

Select an image, its name in the list or an image in a comment to open the image viewer. Escape closes it, the arrow keys step through the card's images in list order (pinned first), from a comment image as from the list, and it offers Download and Open in new tab. Ctrl/Cmd-click or middle-click on the name opens the file in a new tab.

Paste into a text field works as usual. An image pasted into a field such as the title is not inserted there; a message offers to add it to Links and files instead. The description and comment editors do take images: paste or drop one there to show it inline in the text.

You can also **drag files onto the open card**: an outline shows how many files will be added, and dropping uploads them.

Each upload shows its progress and can be canceled. If one fails you see why: a lost connection (with **Retry**), a file over the site's size limit (with the limit, and **Add as link** to link to it instead), or a workspace that has used its file storage. Uploads go through the same checks as any upload: allowed types, size, matching content and the card's and workspace's storage limits.

Right after an add, **Undo** (or **Undo all**) in the list and in the message at the bottom of the screen removes the files at once. After 12 seconds the add is final.

**Keyboard:** <kbd>Alt</kbd>+<kbd>L</kbd> adds a link, <kbd>Alt</kbd>+<kbd>U</kbd> uploads a file, and on a focused item <kbd>Alt</kbd>+<kbd>P</kbd> pins it and <kbd>F2</kbd> renames it. See [Keyboard shortcuts](keyboard-shortcuts.md#card-sheet).

**On a phone**, **Add** in Links and files opens a sheet with **Take photo**, **Photo library**, **Files** and **Link**. Photos are taken as JPEG; HEIC is not an accepted upload type.

When uploads are turned off on your site, **Upload** is hidden and a pasted file says so; links still work. Readers cannot add anything, and on the public demo nothing can be pasted or dropped.

## Pin, edit and remove

- **Pin** moves an item into the pinned group at the top of the list. Any number can be pinned; pinned items stay in the order they were pinned, oldest first, so a new pin joins the end of the group.
- **Edit** changes the title, description, link or pin. It is shown on items you can change; clear a file's title to show the file name again.
- **Remove** takes the item out of the list with an **Undo** for 12 seconds. After that it is gone for good.

**Who can do what:**

- **Viewers** see the list, with no add, edit or remove controls.
- **Anyone who can comment on the card** (collaborators and up) can add links and files and pin or unpin any item, and can edit or remove items they added.
- **Editing or removing someone else's item** (or one whose author left) needs the same right as deleting someone else's comment.

Every add, edit, pin and remove is recorded in the card's [History](card-history.md).

**Limits:** a card holds up to 100 links (`REFERENCE_MAX_PER_CARD`) and the usual attachment limits for files; see [Limits](../administration/limits-attachments.md#attachment-limits).

**On the public demo** the list is read-only.

**Go deeper:** the API is `GET/POST /api/v1/boards/{board}/cards/{card}/references/` and `PATCH/DELETE .../references/{id}/`; see [Cards API](../api/card-content.md#links-references-since-13).
