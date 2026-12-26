---
title: "Architecture"
lastUpdated: false
---

Technical documentation for developers and self-hosters.

| Document | Description |
|---|---|
| [Overview](/v1.2/architecture/overview/) | System diagram, full tech stack, REST and WebSocket request lifecycles |
| [Data Model](/v1.2/architecture/data-model/) | Database schema, key models, and their relationships |
| [Deployment](/v1.2/architecture/deployment/) | Docker Compose, production images, Helm chart for Kubernetes |
| [Scaling](/v1.2/architecture/scaling/) | Single-server ceilings, when to scale each component, and the recommended scaling sequence |
| [Service Layer](https://gitlab.com/visiban/visiban/-/blob/v1.2.0/docs/architecture/service-layer.md) | Where board-mutation invariants live, why they are not in the views, and the write paths that still bypass them |
| [Field Enforcement](/v1.2/architecture/field-enforcement/) | Which constraint-shaped API fields are binding, advisory, or scaffold, and how the OpenAPI schema says so |
| [API Versioning](/v1.2/architecture/api-versioning/) | The `/api/v1/` backward-compatibility contract and how deprecation works |
| [Open-Core Boundary](/v1.2/architecture/open-core-boundary/) | OSS vs Enterprise classification for every feature area, and the extension points enterprise plugs into |
| [Technology Decisions](/v1.2/architecture/decisions/) | Technology choices and the reasoning behind each decision |
