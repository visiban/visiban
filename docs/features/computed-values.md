# Total and average a number field per swimlane

<a id="computed-values"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

A computed value is a per-board total, average, minimum, maximum or count of a card [number field](custom-fields.md), worked out for each swimlane: "Seats total 870", "Average deal $45.9k".

**Why it matters:** a team that tracks a number per card (estimate, cost, seats) can read the total for a swimlane without exporting the board to a spreadsheet.

**The big picture:** board admins define the values; everyone who can open the board reads them. The server computes every value, so every client reads the same number. The REST API and the [MCP server](mcp-server.md)'s `list_computed_values` tool serve the results, and a [JSON board export](board.md#export-import) carries the definitions.

**By the numbers:** up to **8** computed values per board, labels up to **24** characters.

**Yes, but:** the swimlane band does not show the values yet. Until it does, read them through the API below.

## Set them up in Board settings

Open **Board settings → Swimlane values** (in the **Fields** group). Everyone who can open the board can see the section; only board admins can change it.

- **Open total, existing setting** shows the [swimlane rollup](board.md), which stays a separate setting. **Change in Rules & limits** takes an admin to it.
- **Values, in band order** lists the values with what each counts and its value on the board's first swimlane. The count shows how many of the 8 are used. The first two show on every band; the rest are marked **behind +N**.
- **Add value** and **Edit** open a form: **Calculation**, **Number field**, **Label on the band**, **Cards included** and **When someone filters the board**, with a preview on the first swimlane. A count can also count cards, with no number field.
- Reorder with the arrow buttons or drag a row.
- **Remove** takes effect at once. **Undo** adds the value back in its old position. The restored value has a new id, so an API client that stored the old id must read the list again.

On a phone, each row has **Move up** and a menu with the other actions, and the form opens full screen.

Another admin's changes appear in the open section without a reload.

## What a computed value counts

| Setting | Values | Meaning |
|---|---|---|
| `aggregate` | `sum`, `average`, `min`, `max`, `count` | The calculation |
| `field` | A card **number** field on this board | The field the calculation reads. Required unless `aggregate` is `count`; a count with no field counts cards |
| `card_scope` | `all` (default), `open`, `label`, `columns` | Every card, cards not in a done column, cards with `scope_label`, or cards in `scope_column_ids` |
| `filter_mode` | `follow` (default), `whole_lane` | While a board filter is on, count only the cards it shows, or always the whole swimlane |
| `label` | Up to 24 characters | Text on the band. Leave it empty for a default such as "Seats total" or "Average Seats" |

Rules that apply to every value:

- **Archived cards are never counted.**
- **Cards with no number are left out**, not counted as zero. The result says how many (`without_number`).
- **No numbers at all** gives `null` for a sum, average, minimum or maximum, which the band shows as an em dash. A count is a real number and can be `0`.
- **A field changed away from number** keeps its computed values, but they count no numbers until the field is a number field again.
- **Values of 10^15 or more**, and nonzero values smaller than 10^-30 (such as `1e-31`), are treated as "no number". The bound is ±10^15, exclusive: `9.9e14` counts, `1e15` does not. The bounds look at the number's leading digit only, so a value with many decimal places, such as `1.000…0001` with 40 decimals, still counts.
- **Deleting the field** deletes the computed values that read it. Deleting the label of a `label` scope keeps the value, which then counts no cards until an admin picks another label.
- The existing [swimlane rollup](board.md) ("$413k open", **Rules & limits → Swimlane rollup**) is a separate setting and keeps working unchanged.

## Who can do what

| Role | Read definitions and values | Add, edit, reorder, remove |
|---|---|---|
| Board admin, owner, site admin | Yes | Yes |
| Member, viewer | Yes | No (`403`) |
| No access to the board | `404` | `404` |

## API

All routes are under `/api/v1/boards/{board_id}/computed-values/`. See the [REST API reference](../api/index.md) for authentication.

| Method and path | What it does |
|---|---|
| `GET /` | The board's definitions, in band order |
| `POST /` | Add one (admin). `400` with "This board has 8 of 8 swimlane values…" at the cap |
| `GET /{id}/`, `PATCH /{id}/`, `PUT /{id}/`, `DELETE /{id}/` | Read, change (admin) or remove (admin) one |
| `POST /reorder/` | `{"order": [<id>, ...]}` (admin). Ids the body leaves out keep their order after the listed ones |
| `GET /results/` | Every definition's value for every swimlane |

`GET /results/` returns one entry per definition:

```json
[
  {
    "id": 12,
    "uid": "3a9f1c2d7e4b8a05",
    "shown_only": false,
    "lanes": [
      {"swimlane_id": 4, "value": 870, "cards": 9, "without_number": 1},
      {"swimlane_id": 5, "value": null, "cards": 0, "without_number": 0}
    ]
  }
]
```

While a board filter hides cards, send the cards it shows as `?cards=1,2,3`, or the cards it hides as `?hidden=7,8`, whichever list is shorter (at most 1,000 ids). Definitions with `filter_mode: "follow"` then count only the shown cards and return `"shown_only": true`; `whole_lane` definitions ignore the list. Ids that are not unarchived cards of this board match nothing.

## Live updates

Adding, changing, reordering or removing a definition sends a `computed_value.*` event on the board's WebSocket channel ([event reference](../api/websockets.md#computed-value-events-since-13)). The numbers themselves are not sent: re-read `GET /results/` on the card and swimlane events you already handle.

## Design record

Why the server computes values, how they are stored, and the aggregate set: [Computed values](../architecture/decisions.md#computed-values).
