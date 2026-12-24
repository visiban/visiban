# What `--demo-site` seeds

The detailed content of the hosted demo, for whoever changes the seed. Operators need only [Demo data](../administration/demo-data.md#hosted-demo-instance). The source of truth is `backend/boards/management/commands/_demo_site_data.py` and the modules beside it.

## Showcase boards

The seed creates eight showcase boards, each a different workflow with a different **swimlane entity** (#1389, #1412). The swimlane is the thing being managed (a property, a project, an account), with its own fields pinned to the row header:

| Board | Swimlane is a… | Pinned row fields | On the cards | Question it answers |
|---|---|---|---|---|
| **Software Team** | service area | Service tier, Cost center | Story points, Target release | The familiar baseline |
| **Property Management** | property | Property manager, Region, Unit count | Unit, Vendor, Cost estimate; issue-type labels (Plumbing, Electrical, HVAC, Pest, Appliance, Turnover) | Which properties have unresolved work? |
| **Construction** | project | Project manager, Region, Phase | Subcontractor, Permit #, permit portal link; due dates | What is going to delay the project? |
| **Sales Territory** | account | AE, SA, Region | Deal value, CRM record link, Stage | Which accounts are not getting attention? |
| **Sales Territory (Overlay)** | account | AD, Coverage, AE, SA, OAE, OSA, SVC and Region | Every custom field type: deal value, forecast, win probability, expected close, overlay products, overlay engaged, champion, competitor, next step, services lead, CRM link; opportunity-type labels | Which accounts have a coverage gap, and which deals does it put at risk? |
| **Content Moderation** | content queue | Moderator lead, Region, Policy tier | Report reasons (multi-select), Reporter count | What has waited longest for review? |
| **Logistics Exceptions** | shipment | Carrier, Lane, Customer | Exception type, ETA, tracking link | Which shipments need intervention? |
| **Rollout Waves** | rollout wave | Wave lead, Target go-live, Sites in wave | Workstream, Waiting on, Runbook link; Customer action, Slipping and Needs sign-off labels | Which waves are ready to go live? |

**Yes, but:**

- **Sales Territory (Overlay):**
    - Seven more row fields (segment, install base ARR, renewal date, overlay products owned, account plan link, strategic account) sit in the field panel, plus an admin-only Executive sponsor.
    - It has nine pipeline columns (Identify, Discover, Qualify, Shape, Validate, Commercial, Commit, then Won and Lost as closed outcomes).
    - One account's overlay pod is Partial and one has a Gap.

Software Team has 90 cards, Property Management 71, Construction 76, Sales Territory 66, Content Moderation 86 and Logistics Exceptions 66 (a hand-written core plus generated cards, see 1.3 board structure below), and Rollout Waves 16 (all hand-written), with comments, assignees, labels, and movement history.

**Sales Territory (Overlay) is the [Sales Overlay sample board](../getting-started/sample-boards.md)** (#1889, #2774). Both come from one definition, `SALES_OVERLAY` in `_demo_site_gallery.py`: the demo seeds it like every other board, and `export_sample_boards` exports the sample from it before the flagship layer below is added. It carries:

- 42 cards over ten accounts (the 1.3 flagship build-out below adds 89 deals, 131 cards in all)
- a full history on every card, like every other seeded board
- the Validate and Commercial columns over their WIP limits, and a weight limit
- closed deals as archived Analytics history (all finish in Won), with the lost deals as live cards in Lost

Until #2774 the board was imported from the generated sample file; the four won and lost deals that file kept archived on the face of the board were dropped, because every demo board's finished work now comes from the Analytics history below.

It also carries the sample's card relations ([#1448](https://gitlab.com/visiban/visiban/-/issues/1448)): one card blocking another, both still in progress, and a related pair. The demo adds no relations of its own to this board.

Its URL is stable across resets: the reset restarts the id sequences and creates the boards in a fixed order, which puts it at `/boards/6`.

The seven other boards each also show off (#1363):

- partly done **checklists**, such as a release checklist on Software Team and inspection steps on Construction
- **card custom fields** with values on most cards, at most two pinned to the card face. They use number formatting (a `$` prefix on Cost estimate and Deal value), colored dropdown and multi-select choices, URL fields and a date field (#1390, #1391)
- **swimlane custom fields**: on the six entity boards, three pinned row fields that the visitor can see, with a different value on every row, plus one admin-only field (for example Sales Territory's Executive sponsor, or Rollout Waves' Sponsor of record). Software Team keeps one public field and one admin-only field
- **card relations**: a few blocks / relates-to pairs, including at least one card still blocked by unfinished work
- on Software Team, linked GitLab and GitHub **merge / pull requests**
- on the seven hand-built boards, a realistic **age mix**: most cards moved in the last few days, a few aging and a few stale, with due dates that are overdue, due today, upcoming, or unset. Stale and overdue cards are always in-flight work, never in the Done column. Ages, due dates and the Logistics ETAs are counted from the day of the reset, so the mix looks the same after every reset

**Analytics history** ([#2759](https://gitlab.com/visiban/visiban/-/issues/2759)). Every showcase board also carries about 180 days of finished work behind the cards it shows, so the Analytics **Swimlanes** tab has something to say on its default 90-day view:

- **Lane verdicts:** on boards with three or more lanes, one lane slower than the board and one faster; the one-lane boards, Simple Kanban and the Trello import, get a verdict and a trend.
- **Trends:** boards with four or more lanes show trends in both directions; of the three-lane boards, Property Management and Construction show trends both ways, while Software Team and Content Moderation show steady and faster lanes but no slower one.
- Blocked time in most lanes.

**Gated stages:** In a stage with sub-columns, the demo boards' gated stages also carry work and wait data in the dwell API ([#2360](https://gitlab.com/visiban/visiban/-/issues/2360)), which the Analytics page will display once [#2750](https://gitlab.com/visiban/visiban/-/issues/2750) lands.

**History depth:** The seven hand-built showcase boards (Rollout Waves among them), Customer Implementation, Platform Program and the 11 gallery boards (Software Development, Legal & Compliance, Team Board, Sales Pipeline, Customer Support, Customer Success, Project Delivery, Content Production, Hiring & Recruiting, Infrastructure & DevOps and Product Roadmap) share one history depth.

- They get 20 finished cards in each of their first six lanes (14 in the last 90 days) and 8 in each lane after that.
- The cards are written by `_analytics_history.py` from its planner (`_analytics_plan.py`), the one history path for the demo boards and the gallery samples exported from them (#2774).
- They have a closed block on about half the cards of the lanes that get blocked and a pass through every gate of the board's gated stage.

- Sales Territory (Overlay) gets the same depth, plus gate passes through its Validate and Commercial sub-columns, which the demo adds after its spec is seeded.

**Archived:** These cards are archived (they show in the **Archived** tab, titled "*lane* -- finished item *nn*"), so the card counts above, the age mix and the stale and overdue cues are unchanged; they finish at least a day before the reset, counted from the reset day like every other date.

**Smaller boards:** Simple Kanban and the Trello import get the same 20 cards per lane, so each of their lanes has a verdict and a trend; the seed marks the Trello import's **Done** list as its done column.

The generic demo board gets 8 finished cards per lane (6 in the last 90 days), enough for a lane median.

Every card on every demo board, the generic demo board included, has a **complete history** (#1889). Its first movement is its creation, each move starts where the previous one ended, and a lost deal never passes through Won. Everything a card holds is backed by the entry the API writes when a person makes that change:

- a `+Label` activity for each label
- an assignee, priority, weight and due-date change for each value set
- a checklist-item added (and checked) entry for each item
- a comment-added entry at each comment's time
- an archive movement for each archived card

Custom-field values and attachments have no card activity in Visiban yet ([#1909](https://gitlab.com/visiban/visiban/-/issues/1909)), so none is seeded for them.

Beyond the showcase boards, **Product Roadmap (Trello import)** is a Trello export, imported ([#1908](https://gitlab.com/visiban/visiban/-/issues/1908)). The command feeds the Trello export under `backend/boards/tests/fixtures/` through the real [Trello importer](../features/trello-import.md), so the board carries genuine **import provenance**: each comment keeps the Trello author's name as text and starts "(imported from Trello)", and the cards keep their exported creation dates.

- **Created after the first seven showcase boards** (ids 2 to 8), as id 9, so Sales Territory (Overlay) stays at `/boards/6`. Simple Kanban is appended after it (see below), then the two connected boards, then Rollout Waves, then Software Development, Legal & Compliance and Team Board.
- **History:** the importer deliberately writes no movement or activity history, so the seed adds what the API would have written (a creation movement per card, an archive movement for the archived card, and an activity for each value a card holds), credited to the importing admin. The board passes the same history check as the others.
- **Dates are not moved** to the reset day: the cards keep the export's historical dates, so they read as old.
- **Shape:** the importer's test fixture (`backend/boards/tests/fixtures/trello_export.json`), so editing that fixture changes the demo.
- **Members:** the accounts seated on the showcase boards are seated here too, the visitor as a plain member.

**Software Development** is the import gallery's Software Development sample, defined as a demo board (#2774) in `_demo_site_gallery.py` and appended after Rollout Waves (id 14), so no earlier URL moves. It has 79 cards across eight squad lanes, its sample's column limits (In Progress over its WIP limit, with a weight limit), lane notes, seven card fields, four row fields, checklists, comments and merge request links, plus the same Analytics history as every other demo board. `export_sample_boards` exports it as `software_development.json`, so the board and the sample cannot drift apart.

**Legal & Compliance** is the gallery's Legal & Compliance sample, defined the same way (id 15): 108 cards across ten practice-area lanes with its sample's column limits, lane notes, card and row fields, checklists and comments. A card in **Denied** or **Closed** has no earlier stop in an outcome it did not reach. Two copy strings say "transfer documentation" and "intercompany transfers" where the generated sample said "transfer pricing", because demo copy carries no pricing words.

**Sales Pipeline, Customer Support, Customer Success, Project Delivery, Content Production, Hiring & Recruiting, Infrastructure & DevOps and Product Roadmap** (ids 17 to 24, in that order) are the gallery's samples of the same names, defined the same way and exported by `export_sample_boards` (#2774).

Each keeps its sample's column limits, lane notes, card and row fields, checklists, comments and links.

- Product Roadmap also carries a dimension plan on its Design review field and a RICE score change in its History (the spec's `dimension_plans` and `custom_field_changes` keys).
- A card on a board with a lost-type outcome never passes through a winning one first.
- Every gallery sample, Sales Overlay included, is exported from its demo board.

**Team Board** is the gallery's Simple Kanban sample (id 16): 113 cards across ten team lanes. It also carries one open block, two closed blocks, one limit override, one next action and one checklist item with an assignee and a due date. The one-lane **Simple Kanban** board is a different board and is not exported.

**Simple Kanban** ([#2600](https://gitlab.com/visiban/visiban/-/issues/2600), id 10) is the dead-simple first-run board for a visitor who just wants to see a Kanban board: one swimlane (Team), four columns (Backlog, To Do, Doing, Done) and ten cards with a few assignees and labels, a couple of comments and a short movement history, so the Activity tab is not empty. It has no custom fields, checklists, relations, links, sub-columns, tracks or overlays; simple is the feature.

- **Created after the Trello import,** ahead of the connected boards.

    The reset restarts the id sequences, so appending keeps Sales Territory (Overlay) at `/boards/6`. The connected boards (ids 11 and 12) are appended after it, and Rollout Waves (id 13) after them.

    Because the board list is ordered by most recently updated, the seeder touches Sales Territory (Overlay) last, so the flagship is listed first, ahead of Simple Kanban and the other boards ([#2456](https://gitlab.com/visiban/visiban/-/issues/2456): the account to opportunity to execution story leads; this reverses the Simple-Kanban-first order from #2600).
- **Reset:** it is part of the same board list the hourly reset seeds (`seed_demo_data --force --wipe --demo-site --reset-database`), so it is recreated on every reset. Its columns follow the Simple Kanban [template](../getting-started/board-setup.md) without the Review column.
- **Members:** the demo accounts are seated as on the showcase boards, the visitor as a plain member.

**1.3 board structure** ([#2597](https://gitlab.com/visiban/visiban/-/issues/2597)). Six of the hand-built showcase boards (Software Team, Property Management, Construction, Sales Territory, Content Moderation, Logistics Exceptions) each carry structure in their own vocabulary, defined in the `_STRUCTURE` table at the end of the boards list in `backend/boards/management/commands/_demo_site_data.py`. Rollout Waves has no `_STRUCTURE` entry: no generated cards, WIP limits, sub-columns, tracks, field sets or health status.

- **Volume:** 66 to 90 cards per board (the hand-written core plus deterministic generated cards, same age and due rules), so WIP limits and card aging have something to show. Simple Kanban stays at ten.
- **Limits:** WIP limits on the two busiest working columns of each board. Software Team (In Progress, Review) and Construction (In Progress) also carry weight limits; the other four boards have none. One per board sits slightly over its limit on purpose (about 1.1 to 1.3 times), so the visitor sees the over-limit state next to a column that is at or under its limit; the seed writes the cards directly, so no limit blocks it.
- **Stages in columns:** one stage per board is split into sub-columns, for example Content Moderation's In Review into Triage, Policy check and Decision, with each card sitting in one and the gates it passed recorded.
- **Tracks and field sets:** a dimension field (for example QA sign-off, Tenant notified) shown as a track on a stage, and the board's custom fields grouped into named field sets.
- **Health:** a board health status with a note and a history entry.
- **Time zone:** no board time zone on these boards (they use the site default); the flagship overlay board below has one set. Column entry requirements are seeded on the flagship overlay board and the two connected boards (below).

**Connected boards** ([#2598](https://gitlab.com/visiban/visiban/-/issues/2598)). Two hierarchies show upstream and downstream boards and Children mode. They are written by `_demo_site_connected.py` after every board above exists, with the same rows the link service writes (a parent link per child and a linked entry on each card's history):

- **Customer Implementation** (a delivery board, id 11) sits under Sales Territory (Overlay): 11 delivery cards are children of won deals, four planned children wait for their deal to be won (the Needed stage is Won), one planned child was released because its deal reached Commit, and one pair was linked, unlinked and linked again so the timeline shows both directions. One child is blocked, so Children mode shows done, doing, to do and blocked.
- **Platform Program** (initiatives, id 12) sits above Software Team: eleven of that team's cards are children of four initiatives, two of them planned for In Delivery. Software Team stays the child tier.
- **Structure on both** ([#2599](https://gitlab.com/visiban/visiban/-/issues/2599)), in their own vocabulary and without generated cards (their cards are the linked children Children mode counts).

    - Customer Implementation (21 cards):
        - Build split into Configure, Integrate and Verify and UAT into Customer testing, Fixes and Sign-off.
        - WIP limits on Build and UAT (Build also has a weight limit; card weight is the effort).
        - Go-live date, Customer sponsor and Environment fields in an Implementation field set.
        - Customer sign-off as a track on UAT.
        - Entry requirements: UAT blocks a card without a go-live date and an environment, and Live warns when the Implementation set is incomplete. "Cutover plan and rollback" has no go-live date yet, so it is held in Build.
    - Platform Program (8 cards): In Delivery split into Design, Build and Rollout with a WIP limit, Target quarter, Executive sponsor and Design doc in an Initiative field set, and In Delivery warns when that set is incomplete; "Operational readiness" has no design doc yet.
- **Where new child cards go:** Sales Territory (Overlay) sends them to Customer Implementation and Platform Program to Software Team, where Add child starts.
- **Visitor access:** every seeded board, these two included, seats the visitor as a plain member. Platform Program sits in the Engineering group and Sales Territory (Overlay) and Customer Implementation in Revenue (see [Group tree](#group-tree)); the visitor still opens each board, and Children mode on the two parent boards, through the direct membership, which outranks the group-inherited role.

**Rollout Waves** ([#1406](https://gitlab.com/visiban/visiban/-/issues/1406), id 13). A multi-site rollout showcase, deliberately separate from Customer Implementation (which has one lane per customer) and from Property Management and Sales Territory.

**Lanes:** Its swimlane is the rollout *wave*, a batch of customer sites cut over together: four waves, sixteen cards across Scheduled, Preparing, Cutover, Stabilizing and Complete, and the question it answers is which waves are ready to go live and what each is waiting on.

**Fields:** Each lane pins three public row fields (Wave lead, Target go-live, Sites in wave) and one admin-only field, Sponsor of record (the executive accountable for the wave, visible to board admins only). Cards carry Workstream and Waiting on dropdowns and an optional Runbook link on `runbooks.example.com`.

**Dates:** Target go-live dates count from the day of the reset, and each wave's cards agree with its date: a wave that is not yet due holds no Complete card and its open cards are due by its date, and a wave past its date holds only Stabilizing and Complete cards, none of which reached that column before the wave went live.

**Showcase rules:** It meets the same showcase rules as the other hand-built boards (above): five cards with partly done checklists, three blocking relations whose blocking card is still open plus a related pair, an age mix of fresh, aging and stale cards, and due dates that are overdue (one), due today (the pilot data reconciliation sign-off, which is also in the visitor's inbox as a due-soon alert), upcoming or unset. It also carries the same Analytics history as every other board.

It is defined in `_demo_site_data.py` with no randomness and sits last in `BOARDS`, so no earlier board id moves.

**Sales Territory (Overlay) as the flagship** ([#2599](https://gitlab.com/visiban/visiban/-/issues/2599)).

On top of its spec's 42 cards the seed adds 89 generic deals (131 cards, the largest of the demo site's own boards, ahead of the 122-card Visiban Demo Board; the gallery boards are import templates and are not compared, owner decision on #2774). It also sets:

- Card weight as deal size.
- WIP limits on Discover, Qualify and Shape alongside the sample's Validate and Commercial limits (Validate and Commercial run over on purpose).
- Per-lane WIP limits on three account lanes (Harborview Bank and Copperline Telecom run over theirs on purpose).
- Stages with sub-columns on Validate and Commercial.
- Security review and Legal review as tracks.
- Three field sets (Deal, Coverage, Next action).
- Soft limit enforcement and an at-risk health status.

**Hot spot:** Commercial is the dwell hot spot: three of its deals last moved 15 to 24 days ago, the longest waits on the board, and no card in any other open column has waited that long.

**Lane limits:** AD is a field on the account lane, and the WIP limits are per lane: each limited lane (Harborview Bank, Copperline Telecom, Granite Peak Energy) carries its own limit.

[Entry requirements](../features/entry-requirements.md) ([#1923](https://gitlab.com/visiban/visiban/-/issues/1923)) show both modes: Commercial is set to Block and requires a Deal value and a Next step; Commit is set to Warn and requires a Champion and a Win probability of at least 75.

- Two Validate deals have no next step, so they are held back from Commercial.
- One Commit deal entered without a champion, so its move carries the Warn record.
- One Commercial deal has no next step because a board admin forced it past the Block requirement and the over-limit WIP count, with a reason, one override record for each (WIP limit and entry requirements) and a single "override used" entry on its history.

The seed writes these rows directly (it is exempt from enforcement, like an import), and the unmet lists come from the same evaluator a real move uses.

**Time zone and fields:** The overlay board has a US board time zone (America/New_York) set, so its flow metrics date days and weeks there. Account-level fields such as AD are lane fields and field sets hold card fields, so the Coverage set carries the account-level detail on each deal.

Every stage on every seeded board holds at least one card.

**Activity vocabulary** ([#2607](https://gitlab.com/visiban/visiban/-/issues/2607)). Every activity type the product records appears at least once in the seeded history:

- Blocked and unblocked.
- Parent and child linked and unlinked, planned child released and Needed changed.
- Custom field changed.
- Dimension owner, next action and target date changed (with the matching dimension plans: an overdue Security review plan and a Legal review plan on the overlay board).
- Override used (with its override records).
- Attachment added and deleted (attached then removed, so no card points at a missing file; uploads are off on the demo).
- Title and description changes.
- The checklist assign, due date, check, uncheck and delete entries.
- The two "other board was deleted" entries.

A test derives the list from the model's choices, so a new activity type that is not seeded fails CI.

Not on the hosted demo, by design: an MCP connection. The demo mints no tokens, so [ask your own agent](../features/mcp-demo-walkthrough.md) on a local instance instead.

**Excluded: an Issue Board Lens board** ([#1908](https://gitlab.com/visiban/visiban/-/issues/1908)). The Lens derives its Backlog / To Do / Doing / Review / Done columns from the branches and merge requests of a live public repository, so it needs `GIT_LENS_ENABLED` and a live public repo on the demo deployment: a deployment-config decision outside the seed. The seed creates none.

Every link (merge requests, permit portals, CRM records, tracking pages) points at a fictional `*.example.com` address. The links are decorative; they do not imply an integration. All names, companies and accounts are fictional.

## Group tree

The boards above sit in one group tree (#3196), so a visitor can see a group page, subgroups, inherited access and a shared label library.

**Access:** `admin` owns every group. `visitor`, `maya` and `jordan` are plain **MEMBERs** of the top group only and reach every subgroup by inheritance; nobody but `admin` is a group admin, and no invite link is seeded (the default seed's link exists for schema-fuzz reachability and would be unusable here).

The per-board memberships stay as well, because an explicit board role outranks a group-inherited one, so the visitor's ability to move cards is unchanged.

| Group | Boards |
|---|---|
| **Acme Co** (top level) | none directly |
| Engineering (labels: Customer-facing, Internal) | Software Team, Platform Program, Rollout Waves |
| Operations | Logistics Exceptions, Property Management, Construction |
| Revenue | Sales Territory, Sales Territory (Overlay), Customer Implementation |
| Trust & Safety | Content Moderation |

Simple Kanban, the Trello import and every gallery board stay ungrouped on purpose, so the demo also shows a board that stands alone. `--wipe` deletes Acme Co (its subgroups cascade), because deleting boards only nulls `Board.group`; `--reset-database` flushes them with everything else. The data lives in `DEMO_SITE_GROUP_TOP` and `DEMO_SITE_SUBGROUPS` in `_demo_site_data.py`.

## Visitor extras

- **Saved filters** for the published visitor (#1889): Urgent and high, and Overdue, on Software Team; Coverage gaps and Exec escalations on Sales Territory (Overlay); Due this week on Logistics Exceptions. Saved filters are private to their owner, and the demo fence refuses creating one, so these are the visitor's whole list until the next reset.
- Software Team uses the **Dense** card layout (#1889), so one board shows every badge, including the aging meter on idle cards; the others keep Comfortable.
- A **notification inbox** of eighteen unread notifications across the eight showcase boards (@mentions, assignments, card moves, new comments, and stale and due-soon alerts), each from another account or the system, never from the visitor. The fence refuses marking them read, so they stay unread until the next reset.

## Demo-mode affordances in the web app

> A completeness-check on #1179 found several refused writes that still fell through to `DemoWriteBlockedToast` with no up-front affordance: deleting a comment or an attachment (card delete was already hidden outright; see `frontend/ui-conventions/shell-and-navigation.md` § Hosted demo surfaces), adding a card relation, starring or unstarring a board, and "Mark all read". Each now gets the same `aria-disabled` treatment, reason and copy template as the surfaces #1179 shipped. Three cases differ, because the write is not a control the visitor reached for:
> - **Clicking an individual notification** still navigates to the related card (its whole purpose) but silently skips the mark-read call rather than becoming aria-disabled, which would also block that navigation — the one explicit, standalone mark-read control ("Mark all read") gets the up-front affordance instead.
> - **The theme-preference sync** (`ThemeServerSync`) silently skips its PATCH; the local theme still applies via `localStorage`, only the cross-device sync is skipped.
> - **The onboarding tour's completion save** doesn't need a skip at all: `seed_demo_data` seeds the published visitor's `has_completed_tour` flag `true`, so the tour — and its completion save — never fires.
>
> Removing a card relation is refused by the fence too, and its control is hidden outright in demo mode, like card delete. When #1193 shipped no demo board had a relation, so that gate was defensive; since #1363 the seed adds relations, so it is what visitors actually see.

## GitLab CI setup for automated demo refresh

The `seed-demo-data` GitLab CI job refreshes the demo board.

It is manual-only, runs from `main` pipelines, and has no schedule.

You need it only for a separate Compose-based demo environment; try.visiban.com uses [the Helm demo mode](demo-deploy.md). It needs three GitLab CI/CD variables.

### Required GitLab CI/CD variables

In your GitLab project, go to **Settings → CI/CD → Variables** and add the following. All three must be **Protected** and **Masked**, scoped to the `demo` environment.

| Variable | Description |
|---|---|
| `DEMO_SECRET_KEY` | Django secret key for the demo environment. Generate with: `python -c "import secrets; print(secrets.token_hex(50))"` |
| `DEMO_DATABASE_URL` | PostgreSQL connection string for the demo environment's database, e.g. `postgres://user:pass@host:5432/dbname` |
| `DEMO_REDIS_URL` | Valkey (or Redis-compatible) connection string for the demo environment, e.g. `redis://host:6379/0` |

!!! warning
    If any of these variables is missing or empty, the job fails immediately with `ImproperlyConfigured: DJANGO_SECRET_KEY must be set`. If you see this after clicking **Run** on the manual job in a `main` pipeline, check that all three are set and scoped to the `demo` environment in **Settings → CI/CD → Variables**.

### Optional: custom random seed

The job seeds randomness with today's date (`YYYYMMDD`), so each refresh varies but is reproducible within a day. To override it, set `SEED_VALUE` to any integer when triggering the job from the GitLab pipeline UI:

| Variable | Example value | Effect |
|---|---|---|
| `SEED_VALUE` | `42` | Uses seed 42 — same board layout every time |
| *(unset)* | — | Uses today's date — varies per run |
