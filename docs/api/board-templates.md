# Board templates over the API

List the templates a new board can start from.

**Why it matters:** the template decides which columns a new board gets.

## Templates

### `GET /api/v1/boards/templates/`
List all active board templates. Requires authentication. Used by the board creation modal to populate the template picker.

This endpoint and board creation (`POST /api/v1/boards/`, `POST /api/v1/groups/{id}/boards/`) read the same `BoardTemplate` table, so a template's listed columns are exactly the columns a new board gets (#1115).

**Response**

The example shows one template of the list.

```json
[
  {
    "id": "3fa85f64-5717-4562-b3fc-2c963f66afa6",
    "name": "Sales Pipeline",
    "slug": "sales_pipeline",
    "description": "Track deals through your sales stages.",
    "icon": "chart-up",
    "lane_label": "Account",
    "lane_placeholder": "e.g. Acme Corp",
    "columns_json": [
      { "name": "Prospect", "color": "#6B7280", "position": 0 },
      { "name": "Qualified", "color": "#3B82F6", "position": 1 },
      { "name": "Discovery", "color": "#8B5CF6", "position": 2 },
      { "name": "Demo", "color": "#F59E0B", "position": 3 },
      { "name": "Proposal Sent", "color": "#F97316", "position": 4 },
      { "name": "Negotiation", "color": "#EF4444", "position": 5 },
      { "name": "Closed Won", "color": "#10B981", "position": 6, "is_done": true },
      { "name": "Closed Lost", "color": "#9CA3AF", "position": 7, "is_done": true }
    ],
    "sort_order": 1
  }
]
```

| Field | Description |
|---|---|
| `id` | UUID — not an integer |
| `slug` | Stable identifier (used by integrations) — snake_case, e.g. `sales_pipeline`, `simple_kanban` |
| `lane_label` | Label for the "first swimlane" step in board creation (e.g. "Account", "Project") |
| `lane_placeholder` | Placeholder text shown in the swimlane name input |
| `columns_json` | Native JSON array of column objects that will be created: `{name, color, position}` |

**Yes, but:**

- **`columns_json`:**
    - A template's terminal column(s) (e.g. "Done", "Closed Won") also carry `is_done: true`. The key is omitted (not `false`) on every other column.
    - Since 1.3 a column may also carry a [`policy`](board-columns.md#column-policy-since-13), applied to the new column; a malformed one is dropped rather than failing board creation.
    - Since 1.3 a column may also carry `staleness_threshold_days` and `never_stale`, with the [column rules](board-columns.md#column-staleness-since-13); an invalid value falls back to the default (board threshold, `false`).
    - Since 1.3 a column may also carry [`last_sub_column_is_work`](board-columns.md#last-sub-column-since-13); anything but `true` counts as `false`.
    - Since 1.3 a column may also carry `sub_columns` and `tracks`, lists of names; each track becomes a [dimension](../features/dimension-fields.md#dimension-fields-13) dropdown field, shared by name across columns.
    - A template creates no cards, so it carries no card content such as [dimension plans](cards.md#dimension-plans-since-13) (see [Decision record](../adr/0019-dimension-plans-templates-csv.md#dimension-plans-templates-csv)).

Available templates: **Sales Pipeline**, **Customer Support**, **Customer Success**, **Simple Kanban**, **Product Roadmap**, **Project Delivery**, **Content Production**, **Hiring & Recruiting**, **Legal & Compliance**, **Infrastructure & DevOps**, **Blank Board**.

**Registering additional templates.** Any installed package (not just enterprise) can register templates, with no OSS code change or migration, via `boards.hooks.TEMPLATE_PROVIDERS` — see that module for the callable signature and conflict policy (new slugs only; the sync never overwrites an existing built-in or provider-registered row). See [`docs/architecture/open-core-boundary-extension-points.md`](../architecture/open-core-boundary-extension-points.md) for the OSS extension-point conventions.
