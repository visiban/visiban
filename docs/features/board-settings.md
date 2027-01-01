# Configure and share a board

Board admins change settings, members, and the public share link here.

## Board settings

Open **Board settings** from **Board actions ⋮** in the board header (or press `⌘,` / `Ctrl+,`). Board settings has a left sidebar of sections, grouped:

| Group | Sections |
|---|---|
| Board | Display, Cards, Rules & limits |
| Fields | Card fields, Field sets, Swimlane fields, [Swimlane values](computed-values.md), Summary widgets |
| Access | Members, Sharing (admins) |
| Integrations | Webhooks (admins), Issue lens (admins, when enabled) |
| Data | Export, Danger zone (admins) |

Use the Up and Down arrow keys to move through the sidebar and Enter to open a section; Tab then moves into the section's panel. On a phone the sidebar is a **Section** menu above the panel, with the sections listed under the same group headings.

**Find a setting.** Type in the box at the top (for example `export`, `WIP` or `stale`). Matching settings are listed under it; press Enter or click one to open its section and highlight the control.

If nothing matches, the box says so. Escape clears the search.

**Cards** turns card sections (priority, due date, weight, checklist, relations, pull / merge requests, checks) on or off for the whole board; see [Card sections](board-card-sections.md#card-sections).

**Export** holds the export format and button, the export permission (who can export) and the export history. **Issue lens** and **Danger zone** are their own sections.

**Stale card threshold.** The board default applies to every column that has no number of its own; a column can override it or never go stale, shown as a pill on its header (see [Column stale threshold](board-column-limits.md#column-stale-threshold)).

## Stale card thresholds

<span class="vb-version" title="Added in 1.3">1.3+</span>

**Board settings → Rules & limits → Stale card threshold** holds the board default and one row per column. A card is stale once it has been in its column longer than the column's threshold.

- The clock counts from when a card enters a column, or from its release for a card released from planned if that is later; moving between swimlanes does not restart it.
- A blocked card that is [waiting until a date](blocked-cards.md#waiting-until) is not stale before that date.

Each column row is tagged with where its number comes from (**Board default**, **Custom**, **Never**, or **Done column**) with a sentence such as "Stale after 14 days".

- **Stale now** counts the cards that are stale with the numbers on screen; while you edit a column it also says what was counted before ("was 1 at 14 days").
- **Card aging** beside the board default shows where the card tint starts.
- On a phone each column is its own card with its days field, a **Never** checkbox and a status line.
- Members who cannot edit see the same tags, sentences and counts.

**Always show column rules on this board** sits beside the stale threshold. Column rules are a column's stale threshold pill and its entry-requirement marker.

- Board admins always see them.
- Members, collaborators and viewers see them only when they turn on **View → Show column rules** (saved on their account; local to the tab in the public demo), except that an entry-requirement marker with unmet cards always shows.
- With this box checked, everyone sees the rules on this board and the View switch shows on and can't be changed.

What decides this: this board's lock if set, otherwise each person's own switch.

Every column header also shows its stale count to everyone, in amber, while the column holds a stale card: "1 stale card", "3 stale cards", or "3 stale cards, 1 shown" while your filters hide some (a done column never shows one).

- Select it to show that column's stale cards at once; a **Stale in Review** chip appears in the toolbar, and its × or Escape clears it.
- A swimlane holding one of those cards is shown while the filter is on, even if you hid it in View or a swimlane filter hides it. Under **Focus lane**, you stay focused and the other swimlanes holding one open too. Clearing the filter brings your hidden swimlanes and focus back as they were.
- On a tablet or other touch screen the count, the stale threshold pill, the entry-requirement marker and the commitment point symbol sit on a second line of the column header, under the column name. On a phone held sideways that line is above the column name and scrolls away with the board, to leave room for the cards.
- On a collapsed column the count takes the strip's one status glyph only when no WIP or entry glyph needs it, and is always part of the strip's accessible name.

| Column | Meaning |
|---|---|
| Stale after | Days for this column. Empty uses the board default. |
| Never goes stale | Cards here are never flagged |
| Uses | A tag (Board default, Custom, Never, or Done column) with a sentence saying what it means |
| Stale now | How many cards in the column are stale with the values on screen, before you save |

**Yes, but:**

- **Never goes stale:** the days you typed are kept, so unchecking restores them.
- **Stale now:** while an edit changes a column's days, "was N at X days" (or "was N while never stale") shows the saved count, unless both counts are zero.

A done column has a locked row. It keeps the board default, but its cards show no Stale badge on the board and are left out of the stale digest, board health and Needs attention. (The API's `is_stale` still follows the board default there.)

A new column starts on the board default.

- **Save thresholds** saves the board default and the edited columns together. **Discard** drops unsaved edits. Edits also stay while you move between settings sections; closing Board settings with edits asks first (below).
- **Live hints.** Under the Board default and each edited days field (here and in Column settings) a line reads back what it will do: "Uses board default (7 days).", "Stale after 14 days. Board default is 7 days.", and at the 36500-day cap "Stale after 36500 days. If you mean never, use Never goes stale."
    - An invalid value shows its error instead.
    - Spaces around a number and a pasted unit ("14 days", "14d") are trimmed when you leave the field; words like "two weeks" stay an error.
- **Save message.** After **Save thresholds** the status line says what changed, for example "Lead and Qualified now use 10 days. 3 custom columns kept their own."
- **Closing with unsaved edits** asks "Discard your unsaved stale threshold changes?" first. **Cancel** or Escape keeps you in Board settings with your edits; **Discard** closes.
- **Set all to board default** clears every column's days and never-stale switch (save to apply it).
- **Keyboard:** Tab moves along a row; Enter or the Down arrow jumps to the next column's days field. On a phone, use the keyboard's Next key where it has one.
- A value must be a whole number of days from 1 to 36500. An invalid value is reported under its field, and Save moves focus to the first one.
- **Last change** shows the newest threshold change, with who made it. See the [setting-changes endpoint](../api/board-health-events.md#get-apiv1boardsidsetting-changes).

You can also set one column from its header menu: **Column settings…**, then **Stale after** in **Limits & aging**. Members and viewers see only **Column**, **Uses** and **Stale now**, as text marked **View only** (**Stale after** and **Never goes stale** are for board admins), and get **Column details** in the column menu instead.

## Board member management

Admins manage board members in **Board settings → Members**. It assigns all four roles (admin, member, collaborator, viewer) independently of group membership.

Press **Escape** or click **×** to close the dialog. See [Roles & Permissions](rbac/roles.md) for what each role can do.

## Board sharing

Board admins can generate a public read-only link that lets anyone view the board without signing in.

### How fresh the public view is

<span class="vb-version" title="Added in 1.3">1.3+</span>

The share page also shows any swimlane values a board admin set to **Show on public share links** (off by default for each value; see [Computed values](computed-values.md#on-public-share-links)). The **Sharing** tab says so under its introduction.

The board an anonymous visitor sees, including those values, is cached for up to 15 seconds, which keeps a widely shared link from loading the database on every visit. A change to a card, column, swimlane or label shows on the next visit after it is saved. A change that does not announce itself to the board's live feed, and time-based fields such as a card turning stale, can lag by up to the cache window.

The cache never keeps a link alive: turning sharing off, rotating the link, its expiry, and the enabling admin losing admin standing or being deactivated all take effect on the next visit. Operators can change the window with the `SHARE_BOARD_CACHE_TTL_SECONDS` environment variable (a whole number of seconds; `0` or a negative value turns the cache off; on Helm set `backend.settings.shareBoardCacheTtlSeconds`; see [Configuration](../administration/configuration-env-vars.md#variables-documented-on-other-pages)). For a board that is shared widely and read far more often than it changes, leave it on.

### Enabling a share link

1. Open **Board Settings** and go to the **Sharing** tab.
2. Toggle **Enable public share link** to the on position.
3. Optionally change the **expiry**: choose 7 days, 30 days, 90 days, or **Never**. The tab pre-selects **30 days**; pick **Never** for a link that does not expire.

    (The API default differs: a request without an expiry creates a link that never expires; see the [API reference](../api/board-members.md#post-apiv1boardsidshare).)
4. A URL in the format `https://<host>/share/<token>` is displayed with a **Copy** button. Copy it now: the link is shown only this once. Click **Done** when you have it.

Share that URL with anyone — recipients do not need a Visiban account.

### Rotating a share link

<span class="vb-version" title="Added in 1.2">1.2+</span>

When you open the **Sharing** tab later, it shows that a public share link is active and when it expires, but not the link itself.

To get a link you can copy again, choose an expiry under **New link expires in** and click **Rotate link**. Rotating creates a new link, shows it once, and stops the previous link working straight away, so send the new one to anyone who still needs it.

<span class="vb-version" title="Added in 1.1">1.1+</span>

When a share link expires, visitors who follow the URL receive a `410 Gone` response and a "This link has expired" page. Toggling sharing back on after expiry generates a new token — the expired token cannot be restored.

### When a share link ends automatically

<span class="vb-version" title="Added in 1.2">1.2+</span>

If the admin who turned sharing on leaves the board or loses admin rights, the link stops working. Visitors see the same "This board is no longer shared" page as for a link that was turned off by hand.

In detail, the link is turned off automatically, as if that admin had toggled it off, when their account is:

- deactivated or deleted,
- changed to a role below board admin, or removed from the board,
- added to the board directly with a role below board admin while they were an admin through a group (a direct board role takes precedence over a group role),
- demoted or removed in the group that made them an admin of the board, or joined a group nearer the board with a lower role, or that group arrangement changes (the board moves to another group or out of one, or a group is moved or deleted),
- no longer given access to all content (site admin), when that is how they administered the board.

An admin who still administers the board another way (for example as its owner, or through a direct board admin role) keeps the link.

- For the changes listed above, the **Sharing** tab shows sharing as off straight away, even if it is open at the time.
- The public page also checks this every time it is opened, so the link never stays usable after the admin's role ends, however that happens.
- Another board admin can turn sharing back on, which creates a new link.

A link turned on before the enabler was recorded (for example under 1.1, or 1.2.0-beta.3 and earlier) has no recorded admin, so it stops working at the upgrade to 1.2. The **Sharing** tab shows sharing as off on such a board.

A board admin restores sharing by turning **Enable public share link** on, which creates a new link and shows it once; the old URL does not come back. See the [upgrade notes](../administration/upgrade/1.2-behavior.md).

### What the public view shows

The public view renders the full board grid (columns, swimlane rows, and cards) in read-only mode. The following card metadata is visible:

- Title
- Labels
- Checklist progress (e.g. 2/5)
- Due date
- Weight
- Assignee name

A column split into sub-columns shows each sub-column's name and card count under the column name, and its cards sit in their own sub-column of the cell, side by side with a dashed divider. The column's checks are listed by name under the header. The public view shows check names only, never a card's state for one, so a visitor sees which checks the column has but not which are done.

Drag-and-drop, card click-to-open, and all editing actions are disabled in the public view.

### Revoking a share link

Toggle **Enable public share link** off to revoke the current token immediately. Any visitor who follows the old URL will see a "This board is no longer shared" page with a link to sign in. Toggling sharing back on generates a new token; the previous link cannot be restored.

Other board admins who have the board open see the change without a reload, including in a **Sharing** tab they already have open. That tab switches to off when you revoke the link, and to on, with the new expiry, when you enable or rotate it. If you revoke or rotate the link while another admin still has its one-time copy on screen, that copy is removed and the tab says why, because the link no longer works.

### Protecting stored links

Visiban's database and its backups hold share link tokens, so protect both as you would any store of credentials.

### Rate limiting

The public board endpoint is rate-limited to **120 requests per hour per IP address** to prevent token enumeration, with a separate, higher per-token limit (240/hour) layered on top for a legitimately busy shared link.

### API

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| `POST` | `/api/v1/boards/{id}/share/` | Board admin, signed in with a browser session (1.3+) | Generate or regenerate the share token |
| `DELETE` | `/api/v1/boards/{id}/share/` | Board admin | Revoke the share token |
| `GET` | `/api/share/{token}/` | None (public) | Read-only board payload; rate-limited |

## Lane order

<span class="vb-version" title="Added in 1.3">1.3+</span>

Under **Display**, board admins see who last changed the board order and when (left out when the last change does not name anyone, for example a new lane put in its place), and how many members use their own order, for example "3 of 14 members use their own lane order". It never says who or shows their order, though on a board with two members the count can give it away. There is nothing to set here: each person resets their own [My view](swimlane-sorting.md#my-view).
