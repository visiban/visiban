# Why Visiban, and when to pick something else

> **Reflects 1.3.** Blocked state, the flow charts (cycle time, throughput, cumulative flow, WIP age), the bottleneck panel, the Swimlanes view, checks, entry requirements and the Matrix view are new in 1.3; 1.2 does not have them.

<a id="the-one-sentence-answer"></a>

**See how work flows. Know what needs attention.**

Visiban is a Kanban board where every row is an entity, the thing the work is about, such as a customer, a project or a workstream. We call this entity-centric Kanban.

Every card movement is permanently recorded, and that history becomes cycle time, throughput, aging work in progress, and bottlenecks. Cards that are stuck can be marked blocked. It is open source, self-hosted, and Apache 2.0. Any AI agent you already run can query and update the board through your own API token.

**Why it matters:** Picking the wrong tool is expensive for a team. So this page names the four things that set it apart, and says plainly where other tools are better.

**In short:** See how work actually moves, on a board whose rows are your customers or projects, where every move is on the record.

**For your manager:** *"It's the board, but each row is one client, it shows where work is slow or stuck from a full audit trail of what moved when, and it runs on our own infrastructure with our own SSO."*

!!! note "Competitive claims are dated"
    Each claim about another product carries the date it was checked. Projects change their licensing and feature gating without notice.

    If a claim is more than a few months old, verify it before you rely on it. We'd rather you catch us out of date than trust a stale page.

<a id="what-actually-makes-it-different"></a>

## Four things that make it different

Visiban does many things, but other tools do those too. These four are what set it apart.

<a id="1-rows-are-entities-and-rows-carry-data"></a>

### 1. Rows are entities, and they carry data

Many boards treat rows as an afterthought: a label, or nothing at all. In Visiban a swimlane is a first-class object, such as one customer, one project, or one team. It has a name, a position, and *(as of 1.2)* **typed custom fields of its own**.

**Why it matters:** That last part is why teams stop keeping a spreadsheet beside the board. The spreadsheet exists because many boards hold *cards* but not *the thing the cards are about*. A renewal date, an account tier, a contract value, or a region belongs to the row, not to any one card.

See [Custom Fields](../features/custom-fields.md)

<a id="2-movement-history-is-not-an-activity-log"></a>

### 2. Flow intelligence is built on the movement history

Visiban records every card movement as structured data: from column, to column, from swimlane, to swimlane, actor, and timestamp. It keeps the records permanently.

[Analytics](../features/analytics.md) turns them into cycle time, throughput, WIP age, and bottlenecks. It also reports blocked time, from the blocks that people mark. It groups these around four questions: what is happening, how fast work moves, where it is stuck, and why. Its [Swimlanes view](../features/analytics-views.md#swimlanes-view) compares lanes by cycle time and blocked time.

In an incident retrospective you can ask *"how long did this actually sit in Review, and how does that compare to the last thirty cards?"* You get an answer, not a scroll-back.

**Yes, but:** Visiban can project your recent pace forward, but that is an estimate. It does not commit to delivery dates or recommend actions.

**The board also says what a card still needs** *(new in 1.3)*:

- **[Checks](../features/dimension-fields.md)** track the parts of a stage that finish separately, such as a security review and a legal review. Each choice counts as open, done or not applicable.
- **[Entry requirements](../features/entry-requirements.md)** say what a card needs before it enters a column. A column can warn or refuse, and a move that was forced past a requirement keeps its reason on the record.
- **[The Matrix view](../features/dimension-matrix.md)** shows one board's checks in a table: a row per card and a column per check. It is read-only.

See [Card History](../features/card-history.md) and [Analytics](../features/analytics.md)

### 3. Bring your own agent: nothing leaves your install

Visiban ships a first-class [MCP server](../features/mcp-server.md). Any MCP-capable assistant you already run can list boards, query cards, and make changes. It authenticates with a [scoped personal access token](../features/personal-access-tokens.md) that you issue and can revoke.

**Be precise about this:** **Visiban does not ship AI features.** There is no bundled model, no vendor relationship, no telemetry, and no data egress.

Visiban ships the *interface*. You bring the model, which can be a local one, and your board data never leaves the machine you installed it on.

**Yes, but:** If you want a tool that summarizes your standup out of the box, Visiban is the wrong choice. Pick something else. For a self-hosting team, keeping data in-house is usually the point.

<a id="4-sso-is-in-the-open-source-core-free"></a>

### 4. SSO is in the free, open-source core

OIDC and OAuth are part of the Apache-2.0 core. That covers Google, GitHub, GitLab, and any OIDC-compliant provider such as Keycloak, Okta, or Authentik. SSO is not a paid tier or an add-on.

**Why it matters:** Planka, for example, lists SSO via OIDC only in its paid Pro edition *(checked 2026-12)*. That can force a team onto a commercial tier it otherwise wouldn't need. Ours is a deliberate position, so check it against the alternatives.

See [OAuth and SSO](oauth.md)

## How it compares

This is the honest version: each of these tools is better than Visiban at something.

| Instead of | Pick it if | Pick Visiban if | Checked |
|---|---|---|---|
| <a id="vs-trello"></a>**Trello** | You want zero setup, SaaS is fine, and cards in columns cover your needs | You need self-hosting, entity-shaped rows with their own data, or cycle-time analytics built on a permanent movement history | 2026-12 |
| <a id="vs-linear"></a>**Linear** | You're a cloud-native product team | Self-hosting is a requirement, or your rows are customers rather than sprints | 2026-12 |
| <a id="vs-gitlab-github-issue-boards"></a>**GitLab / GitHub issue boards** | All your work already lives in one GitLab group or GitHub organization | Your work or your teams don't fit one group, organization or repo mapping, or you need per-account swimlanes or time-in-column cycle time | 2026-12 |
| <a id="vs-monday-clickup-asana"></a>**Monday / ClickUp / Asana** | You need breadth: forms, docs, time tracking, dashboards, portfolio rollups, and a large integrations catalog in one product | You want one thing done well, self-hosted, without per-seat pricing | 2026-12 |
| <a id="vs-leankit"></a>**Planview LeanKit** (now marketed as Planview AgilePlace; Planview's product page says it was formerly LeanKit) | You want a commercial lean/Kanban product with a vendor behind it | You want to self-host, or you want what the free core offers (listed below) | 2026-12; **verify first** (see below) |
| <a id="vs-notion"></a>**Notion** | The board is one view of a flexible database, and the writing matters as much as the workflow | You need WIP enforcement and movement history | 2026-12 |
| <a id="vs-vikunja-plane"></a>**Vikunja / Plane** | You want a broader self-hosted task suite with several project views | You want Kanban specifically, done deeper rather than wider | 2026-12 |
| <a id="vs-planka"></a>**Planka** | You want a close, mature Trello clone and its licensing works for you | You need SSO without a commercial tier, or the swimlane data model and movement history | 2026-12; **verify first** (see below) |
| <a id="vs-wekan-kanboard-focalboard"></a>**WeKan / Kanboard / Focalboard** | They already work for you | You plan to run the tool for years | 2026-12 |

**Behind each row:**

- **Trello:**
    - Its power-up ecosystem is enormous, and Visiban has nothing like it.
    - It has no swimlane view among the views it lists (Calendar, Timeline, Table, Dashboard, Map), and its pricing FAQ says "Trello is proudly a cloud-only product."
    - Visiban imports Trello JSON exports directly: see [Import from Trello](../features/trello-import.md).
- **Linear:**
    - Its interface and keyboard model are genuinely excellent. Its cycle and triage workflow is more opinionated and polished than anything Visiban offers. For a software team that doesn't need self-hosting, it's hard to beat.
    - Its pricing page lists no self-hosted option.
    - Its board docs say swimlanes can group by fields "such as teams, cycles, assignee, lead, initiative or project health," and we found no row type with typed fields of its own in its public docs.
- **GitLab / GitHub issue boards:**
    - GitLab's docs list issue boards in the Free tier, including one group issue board that shows issues from every project in the group, and GitHub Projects work at the user or organization level.
    - So the native board already holds your issues, and another tool is real operational cost for marginal gain. This is the right call more often than vendors like us admit.
    - Pick Visiban when work spans more than one GitLab group or GitHub organization, or your accounts and teams don't map to repos. Or when you need per-account swimlanes, or time-in-column cycle time from board moves.
    - GitLab's value stream analytics measures cycle time from the first merge request commit that references an issue to the issue's close, not time on the board.
    - GitLab's docs put epic swimlanes and WIP limits in Premium and Ultimate. GitHub Projects can group a board into swimlanes by a field, and its column limits are advisory.
    - Visiban can also *mirror* a repository's issues as a read-only board with the [Issue Board Lens](../features/issue-board-lens.md). That is often a better first step than migrating anything.
- **Monday / ClickUp / Asana:**
    - Their reporting is more mature than Visiban's and will stay that way. We aren't trying to close that gap.
    - Pick Visiban when that breadth is cost rather than value to you. Monday, Asana, and ClickUp all price per user, and none of their pricing pages lists a self-hosted option.
- **Planview LeanKit:**
    - Its product page lists lane and sub-lane WIP limits, parent-child card connections, workflow automation, and built-in metrics. It also rolls data up to team and program boards and links to Planview Roadmaps.
    - Visiban has no portfolio layer, and its automation rules are planned for the free core but not built yet. For a larger organization that already runs on Planview, it's the better fit.
    - Planview's AgilePlace pages do not state a deployment model for AgilePlace, beyond a general line on the product page about Planview's SaaS solutions, and we found no self-hosted option published.
    - In the free core you get rows that are entities with typed fields of their own, permanent structured movement history, OIDC SSO, and an MCP interface where board data never leaves your install.
    - **Verify first:** Planview's pricing page says "Contact us for pricing," and its AgilePlace pages do not state a deployment model for AgilePlace, so confirm self-hosting options with Planview. Its pricing page lists SAML SSO in its single plan.
- **Notion:** Notion's board is a presentation of a database. Its board view groups and sub-groups by a property, but Notion's board help page mentions no column limits and no record of how long something sat in a state.
- **Vikunja / Plane:** Vikunja offers List, Gantt, Kanban, and Table views, and Plane offers cycles, which its docs say group work items for a set period, such as a two-week sprint. They cover more surface than Visiban.
- **Planka:**
    - Planka's Community edition is free to self-host, and its source is public under a fair-code license, which is not an OSI open-source license.
    - Planka's docs list SSO via OIDC as Pro-only, and its README lists Pro separately from the free Community edition.
    - **Verify first:** this is the claim most likely to change.
- **WeKan / Kanboard / Focalboard:**
    - WeKan and Kanboard are long-lived and battle-tested, and a tool your team already knows has real value. WeKan is MIT licensed and its README says changes land many times a day. WeKan also has swimlanes.
    - Focalboard's repository says it is currently not maintained, and Kanboard's README says it is in maintenance mode: its author is "not actively developing any new major features (only small fixes)," though community pull requests for new features are accepted. Weigh that in your evaluation.

**Yes, but: Visiban won't grow into a project suite.** Visiban [deliberately doesn't ship Gantt charts, sprints, or capacity planning](../architecture/overview.md), and there are no plans to add them. If Gantt charts or sprints are on your list, Vikunja (which has a Gantt view) or Plane (whose cycles group work items for a set period, such as a two-week sprint) is a better fit *(checked 2026-12)*.

<a id="vs-a-real-crm"></a>

### If you're running a sales pipeline, use a CRM

*Checked 2026-12.*

Kanban boards get pressed into service as sales pipelines all the time.

EspoCRM (AGPLv3), Twenty, and Odoo (LGPLv3) can be self-hosted. EspoCRM and Twenty document Docker installs, and Twenty says self-hosting its open-source core is free. All three also sell paid hosting: EspoCRM and Twenty sell cloud plans, and Odoo sells plans hosted on Odoo Online.

Any of them will beat a board at contact management, email sync, quoting, and revenue reporting, because a board isn't shaped to do those things.

**Yes, but:** Visiban is a reasonable fit for a *lightweight* pipeline, where the stages matter more than the contact history. It's the wrong tool the moment you need to know who you emailed last Tuesday.

## Who Visiban is not for

- Teams that need Gantt charts, sprint ceremonies, or capacity planning. This is a deliberate scope boundary, not a gap on the roadmap.
- Teams that want AI features rather than an AI interface.
- Anyone who needs a mature marketplace of third-party integrations.
- Sales teams who need a CRM (see above).

<a id="related"></a>

**Go deeper:** [Install it](installation.md) · [Set up swimlanes and columns](board-setup.md) · [Connect an agent](../features/mcp-server.md) · [See what the movement history buys you](../features/analytics.md)
