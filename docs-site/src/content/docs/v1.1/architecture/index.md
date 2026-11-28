---
title: "Architecture"
lastUpdated: false
---

Technical documentation for developers and self-hosters.

| Document | Description |
|---|---|
| [Overview](/v1.1/architecture/overview/) | System diagram, full tech stack, REST and WebSocket request lifecycles |
| [Data Model](/v1.1/architecture/data-model/) | Database schema, key models, and their relationships |
| [Deployment](/v1.1/architecture/deployment/) | Docker Compose, production images, Helm chart for Kubernetes |
| [Scaling](/v1.1/architecture/scaling/) | Single-server ceilings, when to scale each component, and the recommended scaling sequence |
| [Service Layer](/v1.1/architecture/service-layer/) | Where board-mutation invariants live, why they are not in the views, and the write paths that still bypass them |
| [Technology Decisions](/v1.1/architecture/decisions/) | Technology choices and the reasoning behind each decision |
