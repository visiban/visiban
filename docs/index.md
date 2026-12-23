# Visiban

!!! warning "Pre-release"
    **1.3.0-alpha.3** is a pre-release development build of the upcoming release — expect bugs and breaking changes. [Report issues](https://gitlab.com/visiban/visiban/-/issues) or see the [installation guide](getting-started/installation.md) if you want to try it early.

**See how work flows. Know what needs attention.**

Visiban is a Kanban board with a swimlane for every customer, project or workstream. Every card move is recorded with who made it and when, so you can see where work is slow or stuck. It is open source, self-hosted, and Apache 2.0.

**Why it matters:** The data that used to live in a spreadsheet beside the board lives on the board. The movement history lets you measure how work moves instead of guessing.

<a id="highlights"></a>
<a id="what-you-get"></a>

**The big picture:**

- **A swimlane for every customer, account or project.** Each row shows its own cards and how long they have sat.
- **Per-swimlane limits <span class="vb-version" title="Added in 1.3">1.3+</span>.** Give a swimlane its own [WIP and weight limits](features/swimlane-limits.md#swimlane-limits).
- **Typed row fields <span class="vb-version" title="Added in 1.2">1.2+</span>.** Keep what you know about each customer or project on its swimlane.
- **Every move is on the record.** Visiban keeps a permanent audit trail of every card movement.
- **[Analytics](features/analytics.md)**. Card counts, velocity, average cycle time, a dwell-time heatmap, and stalled cards, all from the movement history.
- **Flow charts and bottlenecks <span class="vb-version" title="Added in 1.3">1.3+</span>.** Analytics adds charts for cycle time, throughput, cumulative flow and WIP age, a bottleneck panel, and a [Swimlanes view](features/analytics.md#swimlanes-view) that compares lanes.
- **Blocked cards <span class="vb-version" title="Added in 1.3">1.3+</span>.** [Mark what is stuck](features/blocked-cards.md), so blockers show on the board.
- **Open source and self-hosted.** Apache 2.0, running on your own infrastructure.
- **Bring your own AI with the MCP server <span class="vb-version" title="Added in 1.2">1.2+</span>.** Any AI agent you already run can query and update the board through a token you issue. Visiban ships the [interface](features/mcp-server.md), not a model, so nothing leaves your install.

**New here?** [Move your first card in 10 minutes](getting-started/quickstart.md).

**Comparing options?** [Why Visiban](getting-started/why-visiban.md) covers what makes it different and, honestly, when to pick something else.

<a id="quick-links"></a>

## Go deeper

| | |
|---|---|
| [10-minute quickstart](getting-started/quickstart.md) | Install, move a card, and see its history |
| [Feature overview](features/index.md) | Everything the board does, with a link for each feature |
| [Concepts at a Glance](features/concepts.md) | One definition per term |
| [Installation](getting-started/installation.md) | Get up and running with Docker or locally |
| [First boot](getting-started/first-boot.md) | Bootstrap your first site admin |
| [Roles & Permissions](features/rbac/roles.md) | Understand who can do what |
| [Analytics](features/analytics.md) | Summary and analytics views |
| [Notifications](features/notifications.md) | Assignment and staleness alerts |
| [Real-time Updates](features/realtime.md) | WebSocket live sync |
| [Board Sharing](features/board-settings.md#board-sharing) | Public read-only share links |
| Deployment: [Docker Compose](getting-started/installation.md#production-deployment), [Helm](getting-started/kubernetes.md) | Run Visiban in production |
| [Upgrading](administration/upgrade.md) | Move to a new release |
| [Administration](administration/index.md) | Users, authentication, and instance settings |
| [Personal Access Tokens](features/personal-access-tokens.md) | Token-based API access |
| [API Reference](api/boards.md) | Full endpoint documentation |
