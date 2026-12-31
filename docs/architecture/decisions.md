<a id="technology-decisions"></a>
<a id="why-the-stack-is-a-boring-monolith"></a>

# Technology decisions

This page used to hold every architecture decision in one running log. Since #1354 each decision is its own file under [`docs/adr/`](../adr/index.md), numbered and individually linkable. The section headings (`##`) below and every explicit anchor are kept so that old links and anchors to them still resolve; each points to the decision record.

## Guiding principle

[ADR 0001](../adr/0001-guiding-principle.md)

## Django + Django REST Framework

[ADR 0002](../adr/0002-django-drf.md)

## Django Channels + ASGI (daphne)

[ADR 0003](../adr/0003-channels-asgi.md)

## MCP server (in-process, not a REST client)

[ADR 0004](../adr/0004-mcp-in-process.md)

## PostgreSQL 17

[ADR 0005](../adr/0005-postgresql-17.md)

## React 19 + TypeScript + Vite

[ADR 0006](../adr/0006-react-typescript-vite.md)

## @dnd-kit

[ADR 0007](../adr/0007-dnd-kit.md)

## Tiptap (ProseMirror)

[ADR 0008](../adr/0008-tiptap.md)

<a id="django-allauth-headless"></a>

## django-allauth for authentication

[ADR 0009](../adr/0009-django-allauth-headless.md)

## Valkey (replacing Redis)

[ADR 0010](../adr/0010-valkey.md)

## Docker Compose + Helm

[ADR 0011](../adr/0011-docker-compose-helm.md)

## CI pipeline design

[ADR 0012](../adr/0012-ci-pipeline-design.md)

## API pagination shapes

[ADR 0013](../adr/0013-api-pagination-shapes.md)

<a id="swimlane-comparison-2266"></a>
<a id="bottleneck-overlay-459"></a>
## Flow metric definitions

[ADR 0014](../adr/0014-flow-metric-definitions.md)

## Charting approach for the flow-metrics dashboard

[ADR 0015](../adr/0015-flow-metrics-charting.md)

<a id="default-card-density"></a>
## Default card density after the board redesign

[ADR 0016](../adr/0016-default-card-density.md)

<a id="csv-deleted-card-history"></a>
## Deleted-card history in the CSV export

[ADR 0017](../adr/0017-csv-deleted-card-history.md)

<a id="csv-custom-field-type-inference"></a>
## Custom field types on CSV import

[ADR 0018](../adr/0018-csv-custom-field-type-inference.md)

<a id="dimension-plans-templates-csv"></a>
## Dimension plans in board templates and the CSV

[ADR 0019](../adr/0019-dimension-plans-templates-csv.md)

<a id="parent-links-export-import"></a>
## Parent/child links in JSON export and import

[ADR 0020](../adr/0020-parent-links-export-import.md)

<a id="member-export-import"></a>
## Board members and roles in JSON export and import

[ADR 0021](../adr/0021-member-export-import.md)

<a id="archived-card-annotations"></a>
## Writes to an archived card's comments, attachments, checklist and relations

[ADR 0022](../adr/0022-archived-card-annotations.md)

## Registry retention and release image tags

[ADR 0023](../adr/0023-registry-retention.md)

## Public demo mode

[ADR 0024](../adr/0024-public-demo-mode.md)

<a id="group-membership-board-frames"></a>
<a id="group-tree-move-board-frames"></a>
## Board-channel frames for a group join or group role change

[ADR 0025](../adr/0025-group-membership-board-frames.md)

<a id="bounded-blocked-peer-fan-out"></a>
## Bounded blocked-peer fan-out

[ADR 0026](../adr/0026-bounded-blocked-peer-fan-out.md)

<a id="websocket-access-recheck-cost"></a>
## WebSocket access re-check cost

[ADR 0027](../adr/0027-websocket-access-recheck-cost.md)

<a id="computed-values"></a>
## Computed values

[ADR 0028](../adr/0028-computed-values.md)

## Invite links carry limited authority

[ADR 0029](../adr/0029-invite-links-limited-authority.md)

<a id="webhooks-tunnel-through-a-proxy-to-the-checked-address"></a>
## Webhooks tunnel through a proxy to the checked address

[ADR 0030](../adr/0030-webhooks-proxy-checked-address.md)

<a id="saved-filter-number-operators-require-an-empty-legacy-equals"></a>
## Saved-filter number operators require an empty legacy equals

[ADR 0031](../adr/0031-saved-filter-number-operators.md)

<a id="custom-field-is-required-is-deprecated-not-enforced"></a>
## Custom field `is_required` is deprecated, not enforced

[ADR 0032](../adr/0032-custom-field-is-required-deprecated.md)

## Connect account starts through the API

[ADR 0033](../adr/0033-connect-account-via-api.md)

## Object storage for attachments

[ADR 0035](../adr/0035-object-storage-media-backend.md) (Proposed)

## Container base images

[ADR 0036](../adr/0036-container-base-images-ubi.md)

## A person custom field type

[ADR 0037](../adr/0037-person-custom-field.md) (Proposed)

## Classes of service

[ADR 0039](../adr/0039-classes-of-service.md)

## Personal swimlane order

[ADR 0040](../adr/0040-my-view-own-record.md)

## Starting a provider sign-in

[ADR 0041](../adr/0041-provider-sign-in-via-api.md)
