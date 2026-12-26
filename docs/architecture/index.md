<a id="architecture"></a>

# How Visiban is built, deployed, and scaled

Technical documentation for developers and self-hosters.

**Why it matters:** these pages are for developers and self-hosters; the table below says what each covers.

## Running it

| Document | Description |
|---|---|
| [Deployment](deployment.md) | Docker Compose, production images, Helm chart for Kubernetes |
| [Scaling](scaling.md) | Single-server ceilings, when to scale each component, and the recommended scaling sequence |

## How it's built

| Document | Description |
|---|---|
| [Diagram](diagram.md) | The production services and how they connect, in one picture |
| [Overview](overview.md) | System diagram, full tech stack, REST and WebSocket request lifecycles |
| [Data Model](data-model.md) | Database schema, key models, and their relationships |
| [Service Layer](../development/service-layer.md) | Where board-mutation invariants live, why they are not in the views, and the write paths that still bypass them |
| [Field Enforcement](field-enforcement.md) | Which constraint-shaped API fields are binding, advisory, or scaffold, and how the OpenAPI schema says so |
| [API Versioning](api-versioning.md) | The `/api/v1/` backward-compatibility contract and how deprecation works |
| [Open-Core Boundary](open-core-boundary.md) | OSS vs Enterprise classification for every feature area, and the extension points enterprise plugs into |
| [Architecture Decision Records](../adr/index.md) | One file per decision: technology choices and the reasoning behind each |

**Yes, but:**

- **Architecture Decision Records:** the former Technology Decisions page ([`decisions.md`](decisions.md)) links to each record.

The CI/CD pipeline moved to the contributor docs: [CI/CD pipeline](../development/ci-pipeline.md).
