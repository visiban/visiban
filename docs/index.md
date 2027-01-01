# Visiban

!!! warning "Pre-release"
    **1.3.0-beta.1** is a pre-release development build of the upcoming release — expect bugs and breaking changes. [Report issues](https://gitlab.com/visiban/visiban/-/issues) or see the [installation guide](getting-started/installation.md) if you want to try it early.

**See how work flows. Know what needs attention.**

Visiban is an open-source, self-hosted Kanban board for managing how work flows through known stages. Every row is an entity, the thing the work is about, such as a customer, a project or a workstream, and each row carries its own data. Every card move is recorded with who made it and when, and Visiban uses that record to show what is aging, where the bottleneck is and when work is likely to finish. Cards that are stuck can be marked blocked, and columns can state what a card needs before it enters. It is Apache 2.0.

**Why it matters:** The data that used to live in a spreadsheet beside the board lives on the board. The movement history lets you measure how work moves instead of guessing.

<a id="highlights"></a>
<a id="what-you-get"></a>

- **A swimlane for every entity.** A row might be a customer, an account or a project. Each row shows its own cards and how long they have sat.
- **Per-swimlane limits <span class="vb-version" title="Added in 1.3">1.3+</span>.** Give a swimlane its own [WIP and weight limits](features/swimlane-limits.md#swimlane-limits).
- **Typed row fields <span class="vb-version" title="Added in 1.2">1.2+</span>.** Keep what you know about each customer or project on its swimlane.
- **Every move is on the record.** Visiban keeps a permanent audit trail of every card movement.
- **[Analytics](features/analytics.md)**. Card counts, velocity, average cycle time, a dwell-time heatmap, and stalled cards, all from the movement history.
- **Flow charts and bottlenecks <span class="vb-version" title="Added in 1.3">1.3+</span>.** Analytics adds charts for cycle time, throughput, cumulative flow and WIP age, a bottleneck panel, and a [Swimlanes view](features/analytics-views.md#swimlanes-view) that compares lanes.
- **Blocked cards <span class="vb-version" title="Added in 1.3">1.3+</span>.** [Mark what is stuck](features/blocked-cards.md), so blockers show on the board.
- **Open source and self-hosted.** Apache 2.0, running on your own infrastructure.
- **Bring your own AI with the MCP server <span class="vb-version" title="Added in 1.2">1.2+</span>.** Any AI agent you already run can query and update the board through a token you issue. Visiban ships the [interface](features/mcp-server.md), not a model, so nothing leaves your install.

<a id="quick-links"></a>
<a id="go-deeper"></a>

## Start here

Pick the path that matches what you came to do.

**Evaluate Visiban**

- [Why Visiban](getting-started/why-visiban.md): what makes it different and, honestly, when to pick something else
- [10-minute quickstart](getting-started/quickstart.md): install it, move a card, and see its history
- [Feature overview](features/index.md): everything the board does, with a link for each feature

**Run it for your team**

- [Install in production](getting-started/installation.md#production-deployment) with Docker Compose, or on [Kubernetes with Helm](getting-started/kubernetes.md)
- [First boot](getting-started/first-boot.md): bootstrap your first site admin
- [Administration](administration/index.md): users, authentication, and instance settings
- [Upgrading](administration/upgrade.md): move to a new release

**Use the board**

- [Set up a board](getting-started/board-setup.md)
- [Concepts at a Glance](features/concepts.md): one definition per term
- [Roles & Permissions](features/rbac/roles.md): who can do what
- [Analytics](features/analytics.md), [notifications](features/notifications.md), and [board sharing](features/board-settings.md#board-sharing)

**Integrate with it**

- [API overview](api/index.md): authentication, conventions, and every endpoint
- [Personal access tokens](features/personal-access-tokens.md): token-based API access
- [Webhooks](features/webhooks.md) and [WebSocket events](api/websockets.md): react to changes as they happen
- [MCP server](features/mcp-server.md): let your own AI agent work the board

**Contribute**

- [Contributing guide](../CONTRIBUTING.md): how to report, propose, and send changes
- [Run from source](development/run-from-source.md) and [testing](development/testing.md)
- [Architecture](architecture/index.md): how the system fits together
