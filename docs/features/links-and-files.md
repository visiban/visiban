# Keep a card's links and files in one list

<span class="vb-version" title="Added in 1.3">1.3+</span>

Open a card and expand **Links and files** (collapsed by default). It lists the card's links, its uploaded files and its [pull or merge request](card-links.md) in one place.

**Why it matters:** the spec, the tracking sheet and the screenshot sit with the work, named so others know what they are, instead of buried in the description or the comments.

## Add a link

1. Click **Add link**.
2. Paste the URL. Visiban recognizes Google Docs, Sheets, Slides and Drive, Dropbox, Box, OneDrive and SharePoint, GitHub and GitLab from the address alone and shows, for example, *Recognized: Google Sheets · docs.google.com*. It never opens or fetches the link.
3. Give it a **Title** (left empty, the domain is used) and, if useful, a one-line **Description**.
4. Click **Add link** or press Enter. Esc cancels.

Only `http` and `https` links are accepted.

## Upload a file

Click **Upload** (or **Upload file** in an empty list). A file can then get a title and description with **Edit**. **Replace file** (in the row's **⋯** menu, or in **Edit**) uploads the new file first and only then removes the old one, keeping its title, description and pin; if the upload is refused, the old file stays.

## Pin, edit and remove

- **Pin** moves an item into the pinned group at the top of the list. Any number can be pinned; pinned items stay in the order they were pinned, oldest first, so a new pin joins the end of the group.
- **Edit** changes the title, description, link or pin. It is shown on items you can change; clear a file's title to show the file name again.
- **Remove** takes the item out of the list with an **Undo** for 12 seconds. After that it is gone for good.

**Who can do what:**

- **Viewers** see the list, with no add, edit or remove controls.
- **Anyone who can comment on the card** (collaborators and up) can add links and files and pin or unpin any item, and can edit or remove items they added.
- **Editing or removing someone else's item** (or one whose author left) needs the same right as deleting someone else's comment.

Every add, edit, pin and remove is recorded in the card's [History](card-history.md).

**Limits:** a card holds up to 100 links (`REFERENCE_MAX_PER_CARD`) and the usual attachment limits for files; see [Limits](../administration/limits.md).

**On the public demo** the list is read-only.

**Go deeper:** the API is `GET/POST /api/v1/boards/{board}/cards/{card}/references/` and `PATCH/DELETE .../references/{id}/`; see [Cards API](../api/cards.md).
