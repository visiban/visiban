---
title: "Find the feature you need"
lastUpdated: false
---

<a id="features"></a>

Start with [Board & Cards](/v1.2/features/board/); every other feature builds on the grid.

**Why it matters:** Every card's journey through your pipeline should be visible, measurable, and actionable. This page is a map of the features that make that true.

**Go deeper:** each section below links to the full page.

| If you want to... | Read |
|---|---|
| Work a board day to day | [Board & Cards](/v1.2/features/board/) |
| Choose between a checklist, child cards, sub-columns, tracks and entry criteria | [Breaking work down: which tool?](/v1.2/features/breaking-work-down/) |
| Look up what a term means (stage settings, track, checklist item, child card, field set...) *(1.3+)* | [Concepts at a glance](/v1.2/features/concepts/) |
| See who moved what, and when | [Card History](/v1.2/features/card-history/) |
| Spot bottlenecks and velocity | [Analytics](/v1.2/features/analytics/) |
| Organize boards and invite a team | [Groups](/v1.2/features/groups/) |
| See at a glance which workstreams are in trouble *(1.3+)* | [Health Status](/v1.2/features/health-status/) |
| Control who can do what | [Roles & Permissions](/v1.2/features/rbac/roles/) |
| Script the API or connect an AI agent | [Personal Access Tokens](/v1.2/features/personal-access-tokens/) · [MCP Server](/v1.2/features/mcp-server/) |
| Send board changes to Zapier, n8n or your own script | [Webhooks](/v1.2/features/webhooks/) |

---

## The board

The kanban grid is the heart of Visiban. Columns are pipeline stages; swimlanes are the entities moving through them: customers, projects, epics, or anything else.

```
              Backlog   │  To Do   │  Doing   │   Done
────────────────────────┼──────────┼──────────┼──────────
Acme Corp         ■     │    ■ ■   │    ■     │
────────────────────────┼──────────┼──────────┼──────────
Globex Inc              │    ■     │    ■ ■   │    ■
────────────────────────┼──────────┼──────────┼──────────
Initech           ■ ■   │          │    ■     │    ■ ■
```

Cards are dragged between cells. Every move that changes column or swimlane is logged automatically to an immutable audit trail.

Keyboard shortcuts make common actions instant: `f` toggles the filter bar, `/` focuses search, and `?` shows the full shortcut reference.

**Grid overlays** shade each cell by card count or by how long its cards have been in their column, without hiding or resizing anything, so you can spot hot spots and stuck work at a glance.

**Board presets** (1.3+) switch card density and the grid overlay together in one step. **Classic** keeps the board's own density with no overlay, and admins can set a default preset per board.

**Column policies** (1.3+) write down each column's entry criteria and definition of done, shown from the column header, while you drag, and in card detail.

→ [Board & Cards](/v1.2/features/board/) · [Grid overlays](/v1.2/features/board/#grid-overlays) · [Board presets](/v1.2/features/board/#board-presets) · [Column Policies](/v1.2/features/column-policies/)

---

<a id="board-creation-templates"></a>

## Board creation & templates

When creating a new board you choose from ten purposeful templates (Sales Pipeline, Customer Support, Customer Success, Simple Kanban, Product Roadmap, Project Delivery, Content Production, Hiring & Recruiting, Legal & Compliance, or Infrastructure & DevOps), each pre-seeded with the right columns and a swimlane placeholder. Or start from **Blank Board**, which creates no columns at all so you can build the layout yourself.

After choosing a template, name the first swimlane using the template's label (e.g. "Account" for Sales Pipeline). You can also mark any newly created board as your **default board** so it opens automatically after login.

→ [Board & Cards](/v1.2/features/board/)

---

## Start from a sample

> **Added in 1.2** (#1452)

Open **Import** on the Dashboard and pick a ready-made board under **Start from a sample**: Software Development, Sales Overlay, Simple Kanban, Sales Pipeline and more. No file hunting or uploading.

- Samples come from your own server, so they match your installed version.
- Their dates are moved to the day you import, so the board does not open mostly overdue.

→ [Sample Boards](/v1.2/getting-started/sample-boards/)

---

## Emailed and shareable board invites

> **Added in 1.2**

Board admins can bring people onto a board without knowing their username. **Invite by email** sends a single-use link to one address, bound to that address, with a role of Member, Collaborator or Viewer. **New link** creates a shareable link for several people at once, with a role, an expiry (1, 7 or 30 days) and an optional single-use limit. Neither can grant Admin. Group admins have the same two options for groups.

- A shareable link is shown once, so copy it straight away.
- Emailed invites need working outbound email.

→ [Board invites by email](/v1.2/features/rbac/managing/#inviting-someone-by-email) · [Board shareable links](/v1.2/features/rbac/managing/#sharing-an-invite-link) · [Group invite links](/v1.2/features/groups/#invite-links) · [Boards API](/v1.2/api/boards/#board-invites)

---

## Card detail

Click any card for its full detail panel (Shift+click opens a read-only summary instead) with:

- **Priority** — low / medium / high / urgent, shown in the card's accessible name and on the hover peek; only an overdue card has a colored (red) border
- **Assignee** — any board member; triggers a notification on assignment
- **Labels** — board-scoped tags for filtering and grouping
- **Due date** — optional deadline
- **Weight** — numeric effort estimate for WIP and capacity tracking
- **Checklist** — sub-tasks with progress tracking
- **Attachments** — upload files directly to a card (up to 10 MB each)
- **Description** — rich text editor with bold, italic, code, lists, headings, blockquote, and text color; type `@username` to mention a board member and send them a notification
- **Relations** — link cards as Blocked by / Blocks / Relates to, with a red indicator for unfinished blockers
- **Blocked state** *(1.3+)* — block a card with a reason; the card shows how long it has been blocked, and Analytics ranks the reasons by days blocked
- **Pull / merge request** — link a GitHub or GitLab PR/MR to the card
- **Comments** — threaded discussion visible to collaborators and above
- **Details · Comments · History tabs** *(1.3+)* — the History tab holds the full movement timeline and activity log, filtered by event type; Details ends with a last-activity line

→ [Card History](/v1.2/features/card-history/) · [Card Descriptions](/v1.2/features/card-descriptions/) · [Card Relations](/v1.2/features/card-relations/) · [Blocked Cards](/v1.2/features/blocked-cards/) · [Pull & Merge Request Links](/v1.2/features/card-links/)

---

<a id="bulk-operations-data-portability"></a>

## Bulk operations & data portability

Select multiple cards and apply bulk actions (move to a column, assign, set priority, archive, or delete) from a toolbar at the bottom of the board.

- **Export** your board as CSV or JSON for backup or analysis.
- **Import** a previously exported board to recreate it with all its structure and cards. Import accepts lowercase and snake_case column headers (e.g. `title`, `due_date`) so files from external tools import cleanly without manual editing.
- **Coming from Trello?** Import a Trello board JSON export into a new board, with a preview of how lists, labels, checklists, comments, and members will map before anything is created.

→ [Board & Cards](/v1.2/features/board/#bulk-card-operations) · [Export & Import](/v1.2/features/board/#export--import) · [Import from Trello](/v1.2/features/trello-import/)

---

## Card history survives card deletion

> **Changed in 1.2** (#1469)

Deleting a card does not erase its movement history: the moves stay in the board's **History** view under the title recorded at each move. Operators who need to erase that history can use the `purge_card_history` command (added in 1.2, #1797).

→ [Deleted cards keep their history](/v1.2/features/card-history/#deleted-cards-keep-their-history) · [Card History Retention](/v1.2/administration/card-history-retention/)

---

## Card archiving

Archive a card instead of deleting it: it leaves the active board view, but its full history and movement audit trail stay. Restore it any time from the **Archived** tab of the Activity drawer (press <kbd>Y</kbd>, or board toolbar **View** menu, **Show archived cards**; before 1.3 it was a separate panel). Analytics dwell-time uses `archived_at` as the terminal timestamp, so only the active period is counted.

→ [Card Archiving](/v1.2/features/card-archiving/)

---

<a id="analytics-visibility"></a>

## Analytics & visibility

Analytics is in beta.

Three views are available from the board toolbar:

| View | Best for |
|---|---|
| **Board** | Day-to-day card management and drag-and-drop |
| **Summary** | Weekly standup — card counts and velocity per swimlane |
| **Analytics** | Spotting bottlenecks — which stage is slowing things down? |

The **Analytics** view computes average dwell time per stage from historical movement records, highlights outlier cells in red, and lists cards that have been stuck in the same column for too long. *(1.3+)* It also charts cycle time, throughput, cumulative flow and the age of work in progress.

→ [Analytics](/v1.2/features/analytics/)

---

## Notifications

Visiban surfaces these alerts in the notification bell:

- **Assignment** — you're notified when someone assigns a card to you
- **@mentions** — you're notified when someone mentions you in a card description
- **Comments** — opt in to be notified when someone comments on a card you created or are assigned to
- **Staleness** — cards that haven't moved in N days (configurable per board) are tinted on a graduated scale, get a `Stale 41d` status line and trigger a daily digest

**Aging tint:** aging cards are tinted on a graduated scale, yellow as they approach the threshold, then orange, red and deep red at 1×, 2× and 3× the threshold. A card idle 150 days no longer looks the same as one idle 15 days. See [Card aging tint](/v1.2/features/card-history/#card-aging-tint).

Five of these events — assigned to me, @mentioned, due date approaching, a watched card moved, and a comment on a watched card — can also be **delivered by email**, off by default, once an administrator configures outgoing SMTP and you turn the per-event toggle on in Settings → Notifications.

→ [Notifications](/v1.2/features/notifications/) · [Email notifications](/v1.2/features/notifications/#email-notifications)

---

## Real-time collaboration

When multiple people work on a board at once, changes appear instantly without a page refresh. The toolbar's connection status indicator stays quiet when healthy (a small **Live** dot at wider viewports) and becomes a prominent amber or red pill when the connection is reconnecting, stale, or failed, so a degraded connection is obvious at a glance.

Powered by Django Channels and Valkey. No configuration is required in the default Docker Compose setup.

→ [Real-time Updates](/v1.2/features/realtime/)

---

## Real-time group updates

<span class="vb-version" title="Added in 1.1">1.1+</span>

The group detail page auto-refreshes its board list over WebSocket. Boards created, renamed, deleted, or moved into or out of the group by other users appear and disappear in real time, with no manual refresh. A **Live / Reconnecting… / Offline** status indicator uses the board view's connection badge; the group page keeps **Reconnecting…** while it retries, where a board reads **Offline**.

→ [Groups — Live board list](/v1.2/features/groups/#live-board-list)

---

<a id="groups-access-control"></a>

## Groups & access control

Boards can be organized into groups and subgroups (access is inherited through up to 6 levels; creating a subgroup or moving a group past that depth is refused). Group membership cascades down the hierarchy: add someone to "Acme Corp" and they automatically gain access to all boards in "Engineering", "Backend Team", and every other descendant group.

```
Acme Corp  ← add user here
└── Engineering  ← access inherited automatically
    ├── Backend Team   ← and here
    └── Frontend Team  ← and here
```

Four board roles let you grant exactly the right level of access:

| Role | What they can do |
|---|---|
| **Admin** | Full access — manage members, columns, swimlanes, and board settings |
| **Member** | Create, edit, and move cards |
| **Collaborator** | Comment on cards and upload files — cannot create or move cards |
| **Viewer** | Read-only — cannot comment or upload |

Assigning a user **Group Admin** automatically grants them board-admin rights on every board in that group — the recommended role for team leads.

The [RBAC guide](/v1.2/features/rbac/) covers this in depth: [role definitions](/v1.2/features/rbac/roles/), [how access inherits down the group hierarchy](/v1.2/features/rbac/inheritance/), and [how to assign or revoke it](/v1.2/features/rbac/managing/).

A board or group admin can also mark a board or group **On track**, **At risk** or **Off track** *(1.3+)*. A group's status carries down to the boards and subgroups that don't set their own.

→ [Groups](/v1.2/features/groups/) · [Health Status](/v1.2/features/health-status/) · [Roles & Permissions](/v1.2/features/rbac/roles/)

---

## Personal Access Tokens

Create named, revocable tokens to authenticate scripts, CI pipelines, and integrations without sharing your password. Tokens use the `vbn_` prefix, are shown once at creation, and are automatically revoked when your password changes.

Tokens created from 1.2 onward carry explicit **scopes** (`read`, `write`, `admin`, `mcp:read`, `mcp:write`) that cap what the token can do — non-hierarchical, so a token must list every scope its requests need. Tokens created before 1.2 keep working unscoped.

→ [Personal Access Tokens](/v1.2/features/personal-access-tokens/) · [Scopes](/v1.2/features/personal-access-tokens/#scopes)

---

## MCP Server

<span class="vb-version" title="Added in 1.2">1.2+</span>

Connect Claude Desktop, Copilot, or any [Model Context Protocol](https://spec.modelcontextprotocol.io)-compatible AI agent to Visiban so it can read your boards and, with a suitably scoped token, create, move, update, and archive cards. Authenticates with the same Personal Access Token used elsewhere in the API. Off by default; operators enable it with `MCP_SERVER_ENABLED=true`.

→ [MCP Server](/v1.2/features/mcp-server/) · [Ask your agent about the demo data](/v1.2/features/mcp-demo-walkthrough/)

---

## Webhooks

<span class="vb-version" title="Added in 1.3">1.3+</span>

Board admins can register URLs that receive a signed `POST` for every change on the board, in order, with retry. Each request carries one change-feed event as a viewer sees it, so members' private activity is never sent. Off by default; operators enable it with `WEBHOOKS_ENABLED=true` and start the webhook dispatcher.

→ [Webhooks](/v1.2/features/webhooks/) · [Webhooks API](/v1.2/api/webhooks/)

---

## Stable UIDs

Every board, column, swimlane, label, and card carries a stable 16-character hex UID that never changes even after renames or moves. UIDs are included in JSON exports and are safe to reference in external integrations, webhooks, and scripts.

→ [Stable UIDs](/v1.2/features/stable-uids/)

---

## Command palette

<span class="vb-version" title="Added in 1.1">1.1+</span>

Press <kbd>⌘K</kbd> (or <kbd>Ctrl+K</kbd>) from any authenticated page to open the global command palette. Behavior adapts to the current surface:

- **Board** — searches cards on the current board by title, plus board-scoped actions (open card history, toggle filters, switch view).
- **Dashboard / Group** — jumps to a board across the user's full board set; starred boards lead the unfiltered list (alphabetical), then recent visits.
- **Settings / Admin** — jumps to settings sub-tabs and admin pages.

The palette is the single discoverable surface for cross-board search until the dedicated cross-board search feature ships in a future release. The 🔍 button in the top chrome dispatches the same window event that opens the palette, so users can reach it by clicking as well as by keyboard.

→ [Keyboard shortcuts](/v1.2/features/keyboard-shortcuts/)

---

## Navigation

Every signed-in page has one header. Its menu button (or `[`) opens a navigation drawer with Home, your starred boards, your groups as a tree and your personal boards; on a board, the board name in the header opens a board switcher. See [Navigation](/v1.2/features/navigation/).

Site admins see a **Site admin** link in the navigation drawer and the account menu that opens the administration panel directly. The link is hidden for all other users.

Navigation opens in a drawer from the header's menu button at every width; on tablets the board grid scrolls sideways inside its own box, and below 640 px the board shows one column at a time, so the app stays usable on phones and tablets (see [Navigation → Mobile behavior](/v1.2/features/navigation/#the-navigation-drawer)). Public join, share, and account-recovery pages remain accessible on any viewport.

→ [Navigation](/v1.2/features/navigation/)

---

## Site administration

Site admins can manage the instance from the `/admin` panel (accessible from the navigation drawer, the account menu, or directly):

- **Registration mode** — open (anyone can sign up), invite-only (only someone with a valid invite link can sign up), or closed (no self-registration; admins create accounts)
- **User management** — create accounts, toggle active/site-admin status, and force a password reset on next login
- **Maintenance mode** — puts the instance into read-only mode for the duration of an upgrade or migration; non-admin writes are rejected while reads keep working
- **Email (SMTP) configuration** — set up the outgoing mail server for password resets, verification, and notification email straight from the admin UI, no environment variables or restart required
- **Action log** — every settings-tab toggle change is recorded with the admin who made it and when, readable via the API (added in 1.2)

→ [Administration](/v1.2/administration/) · [Maintenance Mode](/v1.2/administration/maintenance-mode/) · [Admin Panel](/v1.2/administration/admin-panel/)

---

## User settings

Settings are accessed from the avatar menu in the top-right navbar.

**Profile** — display name, email, username, and locale preferences:

| Setting | Options |
|---|---|
| Date format | MM/DD/YYYY · DD/MM/YYYY · YYYY-MM-DD |
| Time format | 12-hour · 24-hour |
| Number format | US (1,234.56) · European (1.234,56) · French (1 234,56) · Indian (1,23,456) |
| Timezone | Any IANA timezone; defaults to browser-detected on first save |

Usernames are unique regardless of case: if someone is already `alice`, you can't become `Alice`, though you can re-case your own username. Renaming yourself is rate-limited the same way as the forced username change.

> **Added in 1.2**

**Changing your email address** — if your account has a password, Visiban asks for your current password (a **Current password** field appears under the email field once you edit it) before it saves a new address. Accounts that sign in only with an identity provider aren't asked for a password; instead, the change works only within five minutes of signing in to Visiban with one of your connected providers (changed in 1.2). After that, Settings asks you to sign out, sign in again with your provider, and then change the address straight away. Once your address changes, Visiban sends a short notice to your previous address so you'd know if someone else made the change.

> **Added in 1.2**

If your account signs in only with an identity provider, Visiban also emails your current address when another address is added to or confirmed on your account, and when a password is first set on it, from a password reset link or by you while signed in, it emails your account's address and every confirmed address on the account. Neither notice includes the other addresses.

On an instance that requires verified email addresses (`EMAIL_VERIFICATION=mandatory`), a new address doesn't take effect when you save it. Visiban sends a confirmation link to the new address and shows *Waiting for confirmation* under the field; your current address stays in use (for sign-in, password resets, and notification email) until you open the link. If you save another new address before confirming, the most recent request replaces the earlier one. Under the note, **Resend** emails the confirmation link again (at most once every few minutes; the link you already have keeps working), and **Cancel change** withdraws the change so your current address stays and the pending link stops working. If the link says the address is *already in use*, another account has already confirmed it; cancel the change and choose a different address. You also can't remove your email address on such an instance. On instances with the default `optional` policy, the new address takes effect immediately, as before.

**Appearance** — theme switcher: System (follows OS preference), Dark, or Light. Applied immediately and synced to your account, so it follows you to your other browsers and devices on their next load. See [Appearance](/v1.2/features/appearance/) for the full behavior.

**Notifications** — per-trigger toggles (card assigned, @mentioned, due date warning, card moved, comment added).

**Behavior** — card editor preferences:

| Setting | Default | Description |
|---|---|---|
| Close editor on Enter | On | Pressing Enter in the quick card-title editor confirms and closes it. Turn off to insert a newline instead (useful when titles often span multiple lines). |

**Security** — change password.

---

## WIP limits and hard enforcement

WIP limits can now be configured in two modes: **soft** (advisory, admins can override, as can the card's assignee [when enabled](/v1.2/features/board/#letting-a-cards-assignee-move-it-anyway-since-13) and unless they assigned the card to themselves) or **hard** (strict, no override for any role). When hard enforcement is enabled in **Board settings → Rules & limits → Enforce WIP limits → Hard mode (no admin override)**, moves into, new cards in, and restores into a full column are blocked for everyone — including board admins and site admins. The move, create, and restore APIs return `409` with code `wip_hard_blocked`, and the board shows a `⛔` toast rather than the `⚠` used for soft blocks.

Weight limits work the same way: the corresponding **Enforce weight limits** setting blocks moving, creating, or restoring a card that would push a column's total weight over its budget, and raising a card's weight past it.

A column sitting exactly *at* its WIP limit normally reads as an ordinary count — the optional **Show at-limit WIP indicator** board setting (off by default) adds ambient visibility for that at-limit case too, not just over-limit.

→ [Board & Cards — Hard WIP enforcement](/v1.2/features/board/#hard-wip-enforcement) · [At-limit WIP indicator](/v1.2/features/board/#at-limit-wip-indicator)

---

## Saved filters

> **Added in 1.0** · **Tab pills added in 1.1**

Save any combination of filters (search text, assignee, labels, priority, due date) under a name and restore it in one click from the **Saved** dropdown in the filter bar. Saved filters are stored server-side and persist across devices. They are private to each user — other board members cannot see or modify your presets. Any board role, including Viewer, can manage their own saved filters.

→ [Saved Filters](/v1.2/features/saved-filters/)

---

## Custom fields

<span class="vb-version" title="Added in 1.2">1.2+</span>

Board admins can define up to 30 typed metadata fields per board — text, number, date, dropdown, checkbox, URL, or multi-select — for tracking anything specific to that board's workflow. Up to 2 fields can be pinned to the card face as small chips; checkbox and dropdown chips are editable directly from the card face. Every field also gets its own input in the card detail panel, and the filter bar can filter on any of them.

Boards can also define up to 30 separate fields scoped to **swimlanes** (rows) instead of cards; each swimlane's header band shows the fields you mark **Band** and puts the rest behind a **Show N more** button (on a board set up before 1.3, the first two by field order are Band and the rest Details, with the details limit grown to fit). Swimlane fields are a fully independent per-board schema, managed on their own **Swimlane fields** tab in Board Settings, and each can be marked admin-only so only board admins see its values.

Admins can also turn off **Show field names on row chips** (Board Settings → Swimlane fields) so each swimlane row chip shows its value alone; the name stays in the tooltip and for screen readers (added in 1.2).

→ [Custom Fields](/v1.2/features/custom-fields/) · [Hiding field names on row chips](/v1.2/features/custom-fields/#hiding-field-names-on-row-chips)

---

## Card density

<span class="vb-version" title="Added in 1.1">1.1+</span>

Each board has an admin-controlled **Card density** setting (Comfortable / Standard / Dense) that controls how much metadata appears on the card face. New boards default to Comfortable — one status line, one label, checklist progress, and the assignee avatar. Only an overdue card has a colored (red) border. Dense is a single row (title, short status, first pinned field) and is the default for boards upgraded from 1.0. Boards upgraded automatically are set to Dense; admins can adjust the setting at any time in **Board Settings → Display**.

The previous per-user per-field hide toggles (Labels / Due date / Assignee / Priority badge / Last moved) are removed in 1.1. Card density is the single layout knob, and `localStorage` values for the old keys are silently ignored.

Any member can override the board's density for their own view without changing it for anyone else — turn on **Use my own density** in Board Settings → Display (added in 1.2, browser-local, board-scoped).

→ [Board & Cards — Card density](/v1.2/features/board/#card-density) · [Personal density override](/v1.2/features/board/#personal-density-override)

---

## Card information at a glance

Two new fields are visible directly on the card face without opening the detail panel:

- **Weight** — shown in the card metadata row when the card's weight is above 1, letting you scan column budgets at a glance.
- **Last moved** — a relative label (e.g. "moved yesterday", "moved 3 days ago") appears on cards not moved within the last 24 hours. Cards moved within 24 hours continue to show the existing blue-dot indicator. Card metadata visibility is controlled by the **Card density** setting in **Board Settings → Display**.

→ [Board & Cards — Cards](/v1.2/features/board/#cards)

---

## Move to from the card detail panel

The card detail panel now includes a **Move to** button in the breadcrumb row. Clicking it opens a popover where you can select a destination column and swimlane without closing the panel and without drag-and-drop. The button shows a first-encounter dot indicator for users who have not yet clicked it; the dot is dismissed permanently on first use.

→ [Board & Cards — Cards](/v1.2/features/board/#cards)

---

## URL-addressable board tabs and card history preference

The board sub-navigation tabs (Board, Summary, Analytics, History) now reflect in the URL via a `?view=` search parameter. Tab views can be bookmarked and shared, and the browser Back button skips tab transitions.

Within the card detail Activity tab (now **History**), the **Show full history** toggle now persists across card opens, page refreshes, and sessions via `localStorage`. Users who prefer the expanded view no longer need to re-enable it each time. *(Removed in 1.3: the History tab's event-type filter replaces the toggle, and the stored choice is ignored.)*

→ [Board & Cards](/v1.2/features/board/) · [Card History](/v1.2/features/card-history/)

---

<a id="analytics-heatmap-absolute-threshold-coloring"></a>

## Analytics heatmap — absolute threshold coloring

The analytics heatmap colors cells using absolute board-level thresholds instead of relative (median-based) heuristics. Green means well under threshold, yellow means within the warning band, and red means at or above the stale threshold. Both values — `staleness_threshold_days` and `stale_warning_pct` — are configurable per board in **Board Settings → Rules & limits → Card aging settings**.

→ [Analytics](/v1.2/features/analytics/#color-coding)

---

## Onboarding tour

First-time users see an 8-step contextual tooltip walkthrough when they open a board for the first time. The tour introduces swimlanes, card movement, the audit trail, and the filter bar. Completing or skipping the tour sets a persistent server-side flag — the tour never reappears. Site admins can reset the flag for any user from the admin panel.

→ [Onboarding Tour](/v1.2/getting-started/onboarding-tour/)

---

## Board sharing

Board admins can generate a public read-only link that lets anyone view the board without a Visiban account. The link serves a static board view showing the full grid (columns, swimlanes, cards) with titles, labels, checklist progress, due dates, weights, and assignee names visible. Editing and commenting are disabled in the public view. Revoking the token immediately invalidates the link.

**Share-link expiry** (added in 1.1) — admins can set an optional TTL of 7 / 30 / 90 days when enabling a share link. Once the link expires, visitors receive a `410 Gone` response. Re-enabling sharing generates a new token; the expired token cannot be restored.

→ [Board & Cards — Board sharing](/v1.2/features/board/#board-sharing)

---

## Navigation drawer group tree

The navigation drawer lists your groups as a tree: subgroups appear indented under their parent group, each with the number of boards it holds (1.3+; the persistent sidebar and its expandable tree were removed in #2473).

→ [Navigation](/v1.2/features/navigation/)

---

## Ownership-gated destructive actions

Card delete, archive, and comment delete are now ownership-gated for members. A member can only delete or archive cards they created and delete comments they authored. Board admins and members with the **moderator** entitlement can act on any content.

The **moderator** entitlement lets a board admin delegate content-moderation rights to a specific member without granting them full admin access.

→ [Board Permissions](/v1.2/features/permissions/#moderator-entitlement)

---

## Board export and per-board threshold

By default any board member (including Collaborators and Viewers) can export the full CSV or JSON dump. Board admins can restrict exports to a higher minimum role via the `export_min_role` board setting, which limits only the export action and file formats, not ordinary reads. A per-board export history log records every successful export (and, since 1.3, a CSV download interrupted partway) and is visible to board admins.

→ [Board & Cards — Export](/v1.2/features/board/#export--import)

---

## Invite link improvements

Invite links now handle group-access-gated boards correctly. When a new user follows an invite link to a board that is protected by group membership, they see a clear explanation of the pending access request and what to expect next, rather than an error page. The admin panel invite links tab now displays and copies the full join URL (`/join/<token>`) rather than the raw token.

→ [Administration](/v1.2/administration/admin-panel/)

---

## OIDC authentication

Generic OpenID Connect (OIDC) is configurable via environment variables, making it straightforward to integrate with Keycloak, Authentik, Okta, Dex, or any other standard OIDC identity provider. Set `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and `OIDC_SERVER_URL` to enable it; the provider is only registered when all three are present.

:::note[Validated against Keycloak; community feedback welcome for other providers]
The end-to-end login flow is validated in CI against Keycloak. Other providers (Okta, Authentik, Dex) have not been tested end-to-end — report findings on [issue #349](https://gitlab.com/visiban/visiban/-/issues/349).
:::

→ [Authentication](/v1.2/administration/authentication/#generic-oidc)

---

## Feature toggles

Site admins can enable or disable specific features instance-wide from **Site admin → General**. Toggling a feature takes effect within approximately 60 seconds and never deletes existing data. The current toggles control file uploads; additional toggles will be added as new gated features are introduced.

→ [Feature Toggles](/v1.2/features/feature-toggles/)

---

<a id="ui-polish-wave-1-and-wave-2"></a>

## UI polish — wave 1 and wave 2

A focused set of usability improvements landed across two waves:

- **Focus mode** on the board toolbar — a crosshair icon on any swimlane label collapses all other rows so you can work without distraction; the `?focus=<id>` URL parameter makes focus mode bookmarkable and shareable.
- **Card move discoverability** — the **Move to** button in the card detail panel shows a first-encounter indicator for users who have not yet discovered it.
- **Onboarding and offboarding navigation refinements** — improved flows for new users joining via invite link and for board ownership transfer when a user is deactivated.

→ [Board & Cards — Swimlane focus mode](/v1.2/features/board/#swimlane-focus-mode)

---

## Issue Board Lens

<span class="vb-version" title="Added in 1.2">1.2+</span>

Connect a public GitHub or GitLab repository to a board and view its issues as a read-only kanban grid, with the swimlane dimension that native provider boards lack. Columns default to a derived **Pipeline** view (Backlog → To Do → Doing → Review → Done) and can be changed to status labels, Open/Closed, or any label; swimlanes group by milestone, label, or assignee. The lens is off by default; operators enable it with `GIT_LENS_ENABLED=true`.

→ [Issue Board Lens](/v1.2/features/issue-board-lens/)

---

## What to read next

New to Visiban? We recommend this order:

1. [Board & Cards](/v1.2/features/board/) — understand the grid, cards, and how to move things
2. [Card History](/v1.2/features/card-history/) — see what the audit trail captures
3. [Groups](/v1.2/features/groups/) — organize your boards and invite your team
4. [Analytics](/v1.2/features/analytics/) — find bottlenecks and track velocity
5. [Notifications](/v1.2/features/notifications/) — stay on top of stale work
6. [Onboarding Tour](/v1.2/getting-started/onboarding-tour/) — what new users see on first login
