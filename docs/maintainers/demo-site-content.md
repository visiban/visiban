# What `--demo-site` seeds

The detailed content of the hosted demo, for whoever changes the seed. Operators need only [Demo data](../administration/demo-data.md#hosted-demo-instance). The source of truth is `backend/boards/management/commands/_demo_site_data.py` and the modules beside it.

## Showcase boards

The seed creates seven showcase boards, each a different workflow with a different **swimlane entity** (#1389, #1412). The swimlane is the thing being managed (a property, a project, an account), with its own fields pinned to the row header:

| Board | Swimlane is a… | Pinned row fields | On the cards | Question it answers |
|---|---|---|---|---|
| **Software Team** | service area | Service tier, Cost center | Story points, Target release | The familiar baseline |
| **Property Management** | property | Property manager, Region, Unit count | Unit, Vendor, Cost estimate; issue-type labels (Plumbing, Electrical, HVAC, Pest, Appliance, Turnover) | Which properties have unresolved work? |
| **Construction** | project | Project manager, Region, Phase | Subcontractor, Permit #, permit portal link; due dates | What is going to delay the project? |
| **Sales Territory (Overlay)** | account | AD, Coverage, AE, SA, OAE, OSA, SVC and Region | Every custom field type: deal value, forecast, win probability, expected close, overlay products, overlay engaged, champion, competitor, next step, services lead, CRM link; opportunity-type labels | Which accounts have a coverage gap, and which deals does it put at risk? |
| **Content Moderation** | content queue | Moderator lead, Region, Policy tier | Report reasons (multi-select), Reporter count | What has waited longest for review? |
| **Logistics Exceptions** | shipment | Carrier, Lane, Customer | Exception type, ETA, tracking link | Which shipments need intervention? |
| **Rollout Waves** | rollout wave | Wave lead, Target go-live, Sites in wave | Workstream, Waiting on, Runbook link; Customer action, Slipping and Needs sign-off labels | Which waves are ready to go live? |

**Yes, but:**

- **Sales Territory (Overlay):**
    - Seven more row fields (segment, install base ARR, renewal date, overlay products owned, account plan link, strategic account) sit in the field panel, plus an admin-only Executive sponsor.
    - It has nine pipeline columns (Identify, Discover, Qualify, Shape, Validate, Commercial, Commit, then Won and Lost as closed outcomes).
    - One account's overlay pod is Partial and one has a Gap.

Software Team has 90 cards, Property Management 71, Construction 76, Content Moderation 86 and Logistics Exceptions 66 (a hand-written core plus generated cards, see 1.3 board structure below), and Rollout Waves 16 (all hand-written), with comments, assignees, labels, and movement history.

**Every board here is also an [import sample](../getting-started/sample-boards.md) under the same name** (#3507). The demo seed and `export_sample_boards` create the boards through one helper, so a sample carries what its board shows, less the links to other boards, which a pair imported together keeps ([what differs](../getting-started/sample-boards.md#what-differs-from-the-demo)). `test_demo_boards_are_the_samples_3507.py` compares the two card by card.

**Sales Territory (Overlay)** is defined by `SALES_OVERLAY` in `_demo_site_gallery.py` (#1889, #2774), with the flagship layer below added on top. The definition carries:

- 42 cards over ten accounts (the 1.3 flagship build-out below adds 89 deals, 131 cards in all)
- a full history on every card, like every other seeded board
- the Validate and Commercial columns over their WIP limits, and a weight limit
- closed deals as archived Analytics history (all finish in Won), with the lost deals as live cards in Lost

Until #2774 the board was imported from the generated sample file; the four won and lost deals that file kept archived on the face of the board were dropped, because every demo board's finished work now comes from the Analytics history below.

It also carries the sample's card relations ([#1448](https://gitlab.com/visiban/visiban/-/issues/1448)): one card blocking another, both still in progress, and a related pair. The demo adds no relations of its own to this board.

Its URL is stable across resets: the reset restarts the id sequences and creates the boards in a fixed order, which puts it at `/boards/6`.

The six other boards each also show off (#1363):

- partly done **checklists**, such as a release checklist on Software Team and inspection steps on Construction
- **card custom fields** with values on most cards, at most two pinned to the card face. They use number formatting (a `$` prefix on Cost estimate), colored dropdown and multi-select choices, URL fields and a date field (#1390, #1391)
- **swimlane custom fields**: on the five entity boards, three pinned row fields that the visitor can see, with a different value on every row, plus one admin-only field (for example Rollout Waves' Sponsor of record). Software Team keeps one public field and one admin-only field
- **card relations**: a few blocks / relates-to pairs, including at least one card still blocked by unfinished work
- on Software Team, linked GitLab and GitHub **merge / pull requests**
- on the six hand-built boards, a realistic **age mix**: most cards moved in the last few days, a few aging and a few stale, with due dates that are overdue, due today, upcoming, or unset. Stale and overdue cards are always in-flight work, never in the Done column. Ages, due dates and the Logistics ETAs are counted from the day of the reset, so the mix looks the same after every reset

**Analytics history** ([#2759](https://gitlab.com/visiban/visiban/-/issues/2759)). Every showcase board also carries about 180 days of finished work behind the cards it shows, so the Analytics **Swimlanes** tab has something to say on its default 90-day view:

- **Lane verdicts:** on boards with three or more lanes, one lane slower than the board and one faster; the one-lane board, Simple Kanban, gets a verdict and a trend.
- **Trends:** boards with four or more lanes show trends in both directions; of the three-lane boards, Software Team, Property Management and Construction show trends both ways, while Content Moderation and Deal Desk show steady and faster lanes but no slower one.
- Blocked time in most lanes.

**Gated stages:** In a stage with sub-columns, the demo boards' gated stages also carry work and wait data in the dwell API ([#2360](https://gitlab.com/visiban/visiban/-/issues/2360)), which the Analytics page will display once [#2750](https://gitlab.com/visiban/visiban/-/issues/2750) lands.

**History depth:** The six hand-built showcase boards (Rollout Waves among them), Customer Implementation, Platform Program, Product Launch, Deal Support, Deal Desk and the 11 gallery boards (Software Development, Legal & Compliance, Team Board, Sales Pipeline, Customer Support, Customer Success, Project Delivery, Content Production, Hiring & Recruiting, Infrastructure & DevOps and Product Roadmap) share one history depth.

- They get 20 finished cards in each of their first six lanes (14 in the last 90 days) and 8 in each lane after that.
- The cards are written by `_analytics_history.py` from its planner (`_analytics_plan.py`), the one history path for the demo boards and the gallery samples exported from them (#2774).
- They have a closed block on about half the cards of the lanes that get blocked and a pass through every gate of the board's gated stage.

- Sales Territory (Overlay) gets the same depth, plus gate passes through its Validate and Commercial sub-columns, which the demo adds after its spec is seeded.

**Archived:** These cards are archived (they show in the **Archived** tab, titled "*lane* -- finished item *nn*"), so the card counts above, the age mix and the stale and overdue cues are unchanged; they finish at least a day before the reset, counted from the reset day like every other date.

**Smaller boards:** Simple Kanban gets the same 20 cards in its one lane, so it has a verdict and a trend.

The default seed's board (not on the demo site) gets 8 finished cards per lane (6 in the last 90 days), enough for a lane median.

Every card on every demo board, and on the default seed's board, has a **complete history** (#1889). Its first movement is its creation, each move starts where the previous one ended, and a lost deal never passes through Won. Everything a card holds is backed by the entry the API writes when a person makes that change:

- a `+Label` activity for each label
- an assignee, priority, weight and due-date change for each value set
- a checklist-item added (and checked) entry for each item
- a comment-added entry at each comment's time
- an archive movement for each archived card
- a custom-field change for each check's answer, dated while the card was on the stage that shows the check; the same time is the value's "changed" date

The app also records a change of any other custom field and of an attachment. The seed writes no entry for those: the other field values are part of each card as it was made up, apart from Product Roadmap's one RICE score change (below).

**Retired in #3507:** the demo site no longer creates the default "Visiban Demo Board" or the Trello import board (#1908), so that every board on the demo can be imported under its own name. Product Roadmap (id 1) and Infrastructure & DevOps (id 9) took their places in the creation order, so no other board's URL moved. `--wipe` still deletes both old boards from a database that has them.

**Retired in [#2978](https://gitlab.com/visiban/visiban/-/issues/2978):** Sales Territory, which showed a thinner version of what Sales Territory (Overlay) shows. Product Launch took its place in the creation order (id 5), so the overlay board stays at `/boards/6`. The sample `sales_territory` existed only in 1.3 alphas.

**Recipes** ([#2978](https://gitlab.com/visiban/visiban/-/issues/2978)). Six boards are also a setup for one job: Software Development, Sales Pipeline, Legal & Compliance, Product Launch, Customer Implementation and Deal Desk. The `recipe` in a board's `gallery` entry names the job, what the setup uses and what it deliberately leaves out. `test_recipe_boards_2978.py` checks the claims against the exported boards, and [each recipe has a section](../getting-started/sample-boards.md#recipes) in the user docs. Keep a recipe small: add a feature only when the job needs it.

**Software Development** is the import gallery's Software Development sample, defined as a demo board (#2774) in `_demo_site_gallery.py` and created after Rollout Waves (id 14). It has 79 cards across eight squad lanes, its sample's column limits (In Progress over its WIP limit, with a weight limit), lane notes, seven card fields, four row fields, checklists, comments and merge request links, plus the same Analytics history as every other demo board. `export_sample_boards` exports it as `software_development.json`, so the board and the sample cannot drift apart.

**Legal & Compliance** is the gallery's Legal & Compliance sample, defined the same way (id 15): 108 cards across ten practice-area lanes with its sample's column limits, lane notes, card and row fields, checklists and comments. A card in **Denied** or **Closed** has no earlier stop in an outcome it did not reach. Two copy strings say "transfer documentation" and "intercompany transfers" where the generated sample said "transfer pricing", because demo copy carries no pricing words.

**Sales Pipeline, Customer Support, Customer Success, Project Delivery, Content Production and Hiring & Recruiting** (ids 17 to 22, in that order), with **Product Roadmap** (id 1) and **Infrastructure & DevOps** (id 9), are defined the same way (#2774).

Each keeps its sample's column limits, lane notes, card and row fields, checklists, comments and links.

- Product Roadmap also carries a dimension plan on its Design review field and a RICE score change in its History (the spec's `dimension_plans` and `custom_field_changes` keys).
- A card on a board with a lost-type outcome never passes through a winning one first.

**Team Board** (id 16) keeps the sample id `simple_kanban` it had when the gallery called it Simple Kanban: 113 cards across ten team lanes. It also carries one open block, two closed blocks, one limit override, one next action and one checklist item with an assignee and a due date. The one-lane **Simple Kanban** board is a different board, exported as `simple_kanban_one_lane`.

**Simple Kanban** ([#2600](https://gitlab.com/visiban/visiban/-/issues/2600), id 10) is the dead-simple first-run board for a visitor who just wants to see a Kanban board: one swimlane (Team), four columns (Backlog, To Do, Doing, Done) and ten cards with a few assignees and labels, a couple of comments and a short movement history, so the Activity tab is not empty. It has no custom fields, checklists, relations, links, sub-columns, checks or overlays; simple is the feature.

- **Listed after the overlay.** Because the board list is ordered by most recently updated, the seeder touches Sales Territory (Overlay) last, so the flagship is listed first, ahead of Simple Kanban and the other boards ([#2456](https://gitlab.com/visiban/visiban/-/issues/2456): the account to opportunity to execution story leads; this reverses the Simple-Kanban-first order from #2600).
- **Reset:** it is part of the same board list the hourly reset seeds (`seed_demo_data --force --wipe --demo-site --reset-database`), so it is recreated on every reset. Its columns follow the Simple Kanban [template](../getting-started/board-setup.md) without the Review column.
- **Members:** the demo accounts are seated as on the showcase boards, the visitor as a plain member.

**1.3 board structure** ([#2597](https://gitlab.com/visiban/visiban/-/issues/2597)). Five of the hand-built showcase boards (Software Team, Property Management, Construction, Content Moderation, Logistics Exceptions) each carry structure in their own vocabulary, defined in the `_STRUCTURE` table at the end of the boards list in `backend/boards/management/commands/_demo_site_data.py`. Rollout Waves and the boards of `_demo_site_gallery.py` are under **Structure of the hand-written boards** below.

- **Volume:** 66 to 90 cards per board (the hand-written core plus deterministic generated cards, same age and due rules), so WIP limits and card aging have something to show. Simple Kanban stays at ten.
- **Limits:** WIP limits on the two busiest working columns of each board. Software Team (In Progress, Review) and Construction (In Progress) also carry weight limits; the other three boards have none. One per board sits slightly over its limit on purpose (about 1.1 to 1.3 times), so the visitor sees the over-limit state next to a column that is at or under its limit; the seed writes the cards directly, so no limit blocks it.
- **Stages in columns:** one stage per board is split into sub-columns, for example Content Moderation's In Review into Triage, Policy check and Decision, with each card sitting in one and the gates it passed recorded.
- **Checks and field sets:** a dimension field (for example QA sign-off, Tenant notified) shown as a check on a stage, and the board's custom fields grouped into named field sets.
- **Health:** a board health status with a note and a history entry.
- **Time zone:** no board time zone on these boards (they use the site default); the flagship overlay board below has one set.
- **Entry requirements:** every board except Simple Kanban, Deal Support and Deal Desk has at least one; these five have:

    | Board | Entry requirement (all Warn) |
    |---|---|
    | Software Team | Review: Target release |
    | Property Management | Scheduled: Vendor |
    | Construction | In Progress: Permit # |
    | Content Moderation | Escalated: Report reason |
    | Logistics Exceptions | Awaiting Carrier: Tracking link |

- **Field values:** a generated card's values follow from its subject, column and lane (`_demo_site_fill.py`), so a drain goes to the plumber. The same module says which sub-column a hand-written card is in and what its check says, where its checklist or comments already tell. A card past the check's column keeps its answer, which is never an open one.

**Structure of the hand-written boards** ([#3507](https://gitlab.com/visiban/visiban/-/issues/3507)). Thirteen boards have no generated cards. `_demo_site_structure.py` says where each card stands and what its check says; a title that matches no card, an empty sub-column or a card that does not meet a Block requirement fails the seed. The board's health note and the latest note on each lane state facts about the cards, and a test counts them: a note it cannot read fails.

| Board | Sub-columns on | Check (stage) | Entry requirement |
|---|---|---|---|
| Software Development | In Review | Security review (In Review) | Testing: Environments (Block) |
| Legal & Compliance | Under Review | Privacy review (Under Review) | Approved: Document (Block) |
| Team Board | Doing | Design sign-off (Review) | Review: Spec (Warn) |
| Sales Pipeline | Proposal Sent | Security questionnaire (Negotiation) | Negotiation: Deal value, Expected close (Block) |
| Customer Support | Investigating | Customer updated (Escalated) | Escalated: Severity, Ticket (Block) |
| Customer Success | Renewal | Executive review (Renewal) | Renewal: ARR at stake, Health score (Block) |
| Project Delivery | Execution | Budget approval (Milestone Review) | Milestone Review: Milestone date (Warn) |
| Content Production | Internal Review | Legal check (Final Approval) | Scheduled: Publish date (Warn) |
| Hiring & Recruiting | Interview | Scorecards (Interview) | Offer Extended: Level, Candidate profile (Block) |
| Infrastructure & DevOps | Testing | Change approval (Change Window) | Change Window: Maintenance window (Warn) |
| Product Roadmap | In Build | Design review (In Build) | In Build: PRD (Warn) |
| Product Launch | In Build | QA, Security, Docs and Support sign-off (Sign-offs) | Ready to ship: every sign-off done or not needed (Block) |
| Rollout Waves | Preparing | Site readiness (Cutover) | Cutover: Runbook (Warn) |

Each also has two or three field sets and a board health status; Customer Support, Project Delivery, Infrastructure & DevOps and Rollout Waves have health on some lanes. On every board, a card that entered a Warn column without the field carries the warning on the move that brought it in, also after it has moved on. Two Legal & Compliance cards entered Under Review past its WIP limit; each has an override record with the reason.

**Connected boards** ([#2598](https://gitlab.com/visiban/visiban/-/issues/2598)). Five hierarchies show upstream and downstream boards and Children mode. They are written by `_demo_site_connected.py` after every board above exists, with the same rows the link service writes (a parent link per child and a linked entry on each card's history):

A child board does not follow its parent's columns. It shows how somebody else's work gets done, so its columns answer one question the parent cannot. Four rules hold for all of them ([#3529](https://gitlab.com/visiban/visiban/-/issues/3529)):

1. The columns answer one question the parent board cannot.
2. The lanes say who does the work, and each linked card is in the right one.
3. Only the first column means nobody has started, because Children view counts every later column as in progress.
4. Work the parent's own owner does is a checklist item on the parent, not a child card.

- **Deal Support** (id 23) sits under **Sales Territory (Overlay)** and answers: who has my request?
    - **Columns:** Requested, Assigned, In progress and Done, with a WIP limit on In progress. A card in Requested has no assignee, because nobody has picked it up; every card in Assigned and In progress has one. Waiting on a customer is the blocked flag with a reason, not a column.
    - **Lanes:** Solutions engineering, Overlay specialists, Legal and deal desk, Services, Executive sponsors, each with a lead and a backup to ask.
    - **Links:** 32 cards under 19 deals, from Identify to Won. Two are planned for Commercial, one was released because its deal reached Commit, one pair was linked, unlinked and linked again, and two are blocked on the customer. Two deals wait for an overlay AE or SA nobody has assigned.
- **Deal Desk** (id 24) sits under **Sales Pipeline** and answers: who is holding the paperwork?
    - **Columns:** Submitted, In review, Needs changes and Approved, with a WIP limit on In review. Needs changes means it went back to the rep, and the card has a comment that says what to change. Most approved requests never went through it: the spec's `rework` key names the column and the cards that did, and one finished card in four behind the Analytics tab did too.
    - **Lanes:** Pricing, Contract terms, Security review. The cards are discounts, contract terms and security questionnaires only. A pitch deck or a demo is a checklist item on the deal.
    - **Check:** Finance approval on In review, the one check of the work-intake recipe. A request that was sent back has no answer until it returns.
    - **Links:** 24 cards under 14 deals, from Qualified to Closed Won. Two are planned for Negotiation and one is blocked on a customer's counsel.
- **Product Roadmap** sits above **Software Development** (#3507), which answers: is it built and tested? Ten linked cards and three planned ones, each in the lane of the squad that does the work.
- **Product Launch** (id 5) sits above **Software Development** too (#2978). A card is one release and a lane is a product; the child cards are the engineering work the release waits for: eight of them under six releases, one planned for Sign-offs. An open sign-off agrees with its child card: QA waits for the load test, security for the threat model. A child board can have two parents, but a card has one, so no card is under both a feature and a release.
- **Platform Program** (initiatives, id 12) sits above **Software Team**, which answers: is it live? Ten of that team's cards are children of four initiatives, two of them planned for In Delivery. Its Rollout column holds work that is merged and being released in stages, but not live everywhere yet; "Reduce frontend bundle below 200 KB gzipped" is there, under an initiative that has not shipped.
- **Where the cards are:** Deal Support in `_demo_site_deal_support.py`, Deal Desk in `_demo_site_deal_desk.py`, Product Launch in `_demo_site_product_launch.py`, and the links in `LINKS` in `_demo_site_connected.py`. Neither sales child board has sub-columns, field sets or entry requirements, and only Deal Desk has a check. Every card on them names its customer.
- **Who a parent waits on:** the assignee of a child card is never the assignee of its parent, so Children view shows another person. The one exception is Needs changes on Deal Desk: the request is back with the rep, so its assignee is the deal's assignee. A test holds this on all five pairs.
- **Children fit their parent:** a child must be work its parent needs, judged from the two cards alone. Help is asked for after its deal began and while the deal is open, so every child of a won deal was done before it closed, every child of a shipped initiative is done, a planned child has not left its first column, and a feature close to release has no untouched child. A test holds these rules.
- **Customer Implementation** (id 11) and **Project Delivery** (id 20) were child boards of the two sales boards until #3529 and now stand alone. Customer Implementation still holds the delivery work of customers the overlay has won, so five of the overlay's won deals are 6 to 19 days old, older than that work; a board shows no stale mark in a done column.
- **Structure on Customer Implementation and Platform Program** ([#2599](https://gitlab.com/visiban/visiban/-/issues/2599)), in their own vocabulary and without generated cards.

    - Customer Implementation (21 cards):
        - Build split into Configure, Integrate and Verify and UAT into Customer testing, Fixes and Sign-off.
        - WIP limits on Build and UAT (Build also has a weight limit; card weight is the effort).
        - Go-live date, Customer sponsor and Environment fields in an Implementation field set.
        - Three checks: Scope agreed on Kickoff, Data received on Build and Customer sign-off on UAT.
        - Row fields per customer: Delivery lead, Customer contact and Contract signed.
        - Entry requirements: UAT blocks a card without a go-live date and an environment, and Live warns when the Implementation set is incomplete. "Cutover plan and rollback" has no go-live date yet, so it is held in Build.
    - Platform Program (8 cards): In Delivery split into Design, Build and Rollout with a WIP limit, Target quarter, Executive sponsor and Design doc in an Initiative field set, a Funding check on In Delivery, and In Delivery warns when the Initiative set is incomplete; "Operational readiness" has no design doc yet.
- **Where new child cards go:** Sales Territory (Overlay) sends them to Deal Support, Sales Pipeline to Deal Desk, Platform Program to Software Team, and Product Roadmap and Product Launch to Software Development, where Add child starts.
- **Visitor access:** every seeded board, these included, seats the visitor as a plain member. Platform Program sits in the Engineering group and Sales Territory (Overlay), Deal Support and Customer Implementation in Revenue (see [Group tree](#group-tree)); the visitor still opens each board, and Children mode on the parent boards, through the direct membership, which outranks the group-inherited role.

**Rollout Waves** ([#1406](https://gitlab.com/visiban/visiban/-/issues/1406), id 13). A multi-site rollout showcase, deliberately separate from Customer Implementation (which has one lane per customer) and from Property Management.

**Lanes:** Its swimlane is the rollout *wave*, a batch of customer sites cut over together: four waves, sixteen cards across Scheduled, Preparing, Cutover, Stabilizing and Complete, and the question it answers is which waves are ready to go live and what each is waiting on.

**Fields:** Each lane pins three public row fields (Wave lead, Target go-live, Sites in wave) and one admin-only field, Sponsor of record (the executive accountable for the wave, visible to board admins only). Cards carry Workstream and Waiting on dropdowns and an optional Runbook link on `runbooks.example.com`.

**Dates:** Target go-live dates count from the day of the reset, and each wave's cards agree with its date: a wave that is not yet due holds no Complete card and its open cards are due by its date, and a wave past its date holds only Stabilizing and Complete cards, none of which reached that column before the wave went live.

**Showcase rules:** It meets the same showcase rules as the other hand-built boards (above): five cards with partly done checklists, three blocking relations whose blocking card is still open plus a related pair, an age mix of fresh, aging and stale cards, and due dates that are overdue (one), due today (the pilot data reconciliation sign-off, which is also in the visitor's inbox as a due-soon alert), upcoming or unset. It also carries the same Analytics history as every other board.

It is defined in `_demo_site_data.py` with no randomness.

**Sales Territory (Overlay) as the flagship** ([#2599](https://gitlab.com/visiban/visiban/-/issues/2599)).

On top of its spec's 42 cards the seed adds 89 generic deals (131 cards, the most active cards of any board on the demo site). It also sets:

- Card weight as deal size.
- WIP limits on Discover, Qualify and Shape alongside the sample's Validate and Commercial limits (Validate and Commercial run over on purpose).
- Per-lane WIP limits on three account lanes (Harborview Bank and Copperline Telecom run over theirs on purpose).
- Stages with sub-columns on Validate and Commercial.
- Security review and Legal review as checks. The 17 deals in Validate and Commercial are placed and answered one by one (`OVERLAY_DEALS`), so each agrees with its own comments and next step; a deal past the stage has passed the review or never needed it, and a lost one has no answer.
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

**Access:** `admin` owns every group. `visitor`, `maya` and `jordan` are plain **MEMBERs** of the top group only and reach every subgroup by inheritance; nobody but `admin` is a group admin, and no invite link is seeded (the default seed's link exists for schema-fuzz reachability; the demo site does not create that board).

The per-board memberships stay as well, because an explicit board role outranks a group-inherited one, so the visitor's ability to move cards is unchanged.

| Group | Boards |
|---|---|
| **Acme Co** (top level) | none directly |
| Engineering (labels: Customer-facing, Internal) | Software Team, Platform Program, Rollout Waves |
| Operations | Logistics Exceptions, Property Management, Construction |
| Revenue | Sales Territory (Overlay), Deal Support, Customer Implementation |
| Trust & Safety | Content Moderation |

Simple Kanban, Deal Desk, Product Launch and every board of `_demo_site_gallery.py` except Sales Territory (Overlay) stay ungrouped on purpose, so the demo also shows a board that stands alone. `--wipe` deletes Acme Co (its subgroups cascade), because deleting boards only nulls `Board.group`; `--reset-database` flushes them with everything else. The data lives in `DEMO_SITE_GROUP_TOP` and `DEMO_SITE_SUBGROUPS` in `_demo_site_data.py`.

## Visitor extras

- **Saved filters** for the published visitor (#1889): Urgent and high, and Overdue, on Software Team; Coverage gaps and Exec escalations on Sales Territory (Overlay); Due this week on Logistics Exceptions. Saved filters are private to their owner, and the demo fence refuses creating one, so these are the visitor's whole list until the next reset.
- Software Team uses the **Dense** card layout (#1889), so one board shows every badge, including the aging meter on idle cards; the others keep Comfortable.
- A **notification inbox** of sixteen unread notifications across the seven showcase boards (@mentions, assignments, card moves, new comments, and stale and due-soon alerts), each from another account or the system, never from the visitor. The fence refuses marking them read, so they stay unread until the next reset.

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
