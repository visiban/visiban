# Saved filters over the API

List, save and delete your own named filters on a board. They are private to each user.

## Saved Filters

Saved filters are per-user filter presets on a board. Any board member (including viewers) can save and restore their own. Filters are private: no user can see or modify another's.

### `GET /api/v1/boards/{id}/saved-filters/`
List all saved filters belonging to the requesting user on this board.

**Response**
```json
[
  {
    "id": 1,
    "name": "My urgent cards",
    "state_json": { "priorities": ["urgent", "high"], "assigneeIds": [3] },
    "state_version": 1,
    "created_at": "2026-03-20T10:00:00Z"
  }
]
```

| Field | Type | Description |
|---|---|---|
| `id` | integer | Filter preset ID |
| `name` | string | User-defined name (unique per user per board, max 100 characters) |
| `state_json` | object | Filter state — see [shape](#state_json-shape) below |
| `state_version` | integer | Schema version of `state_json` (currently `1`; rows predating v1.1 backfill to `1`) |
| `created_at` | string | ISO 8601 timestamp |

### `POST /api/v1/boards/{id}/saved-filters/`
Create a new saved filter preset.

**Request**

| Field | Required | Description |
|---|---|---|
| `name` | ✓ | Filter name (max 100 characters, unique per user per board) |
| `state_json` | ✓ | Filter state object — see [shape](#state_json-shape) below |
| `state_version` |  | Schema version the client is writing (integer from 1 to 32767; defaults to `1`) |

**Yes, but:**

- **`state_version`:** clients should send `1`; the server accepts higher values unchanged so a mixed-version deploy does not lose the user's save.

#### `state_json` shape

The server rejects unknown top-level keys and type-checks each known key, but does not validate values semantically (the frontend must confirm, for example, that an `assigneeId` is a real user):

| Key | Type | Notes |
|---|---|---|
| `search` | string | Free-text search term |
| `assigneeIds` | integer[] | User IDs to include |
| `labelIds` | integer[] | Label IDs to include |
| `priorities` | string[] | Subset of `low`, `medium`, `high`, `urgent` |
| `dueDate` | string \| null | One of `overdue`, `today`, `this_week`, `none`, or `null` for "no filter" |
| `dueRange` | object | The Due date Custom range: `{from?, to?}` (*Added in 1.3*) |
| `blockedOnly` | boolean | `true` shows only blocked cards (manual or relation) (*Added in 1.3*) |
| `customFields` | object | Custom-field filter values keyed by numeric field id (digit string), at most 50 entries |
| `cardJoin` | string | How the card filters combine: `"and"` (every active filter must match) or `"or"` (any one may match) (*Added in 1.3*) |
| `labelJoin` | string | How the picked `labelIds` combine within the Label filter: `"and"` (a card must have all of them) or `"or"` (any one) (*Added in 1.3*) |
| `visibleCustomFieldFilterIds` | integer[] | IDs of custom-field filters shown in the filter bar, at most 50 |
| `laneFilter` | object | Rules that hide swimlanes by swimlane field values: `{items: [...]}` (*Added in 1.3*) |
| `subColumnIds` | integer[] | Show only cards in these sub-columns (*Added in 1.3*) |
| `trackStates` | string[] | Show only cards with at least one track of their own column in one of these states: `done`, `open`, `not_applicable` (*Added in 1.3*) |
| `parentFilter` | string \| integer | The Parent filter on a board whose cards have parents: `"any"`, `"none"` or a parent card's id (*Added in 1.3*) |
| `parentLaneFilter` | integer | The Parent lane filter on a board whose cards have parents: a lane id on a parent board (a positive integer) (*Added in 1.3*) |
| `plannedFilter` | string | The Planned filter on a board whose cards have parents: `"hide"` (leave planned children out) or `"only"` (only planned children) (*Added in 1.3*) |
| `entryFilter` | string | The Entry requirements filter: `"unmet"` or `"overridden"` (*Added in 1.3*) |

**Yes, but:**

- **`dueRange`, bounds:** each is a calendar date `YYYY-MM-DD`, both inclusive. Either key may be left out for an open range; no other key is accepted.
- **`dueRange`, bad bound:** a bound that is not a real date (`2026-02-30`, `20260301`, an empty string) is a `400` with `state_json.dueRange must be an object with optional "from" and "to" dates (YYYY-MM-DD).`
- **`dueRange`, matching:** the server does not order the bounds: a `from` after `to` is saved and matches nothing. Matched in the browser on each card's `due_date`.
- **`dueRange`, separate key:** it is separate from `dueDate` so a client that predates it reads a saved range as no due-date filter.
- **`customFields`, value shapes:** each value is `{kind: "text", query}`, `{kind: "number" | "date", equals}` (strings), or `{kind: "choice" | "multi_choice", values}` (at most 50 strings). Strings are capped at 500 characters.
- **`customFields`, number ranges:** *added in 1.3*: a `number` value may also carry `op`, one of `eq` (the default when absent), `between`, `empty` or `not_empty`, and `min` / `max` strings. A `between` needs a non-blank `min` or `max`. One empty bound means "at least" or "at most", both bounds are inclusive, and `min` greater than `max` is accepted (it matches no card).
- **`customFields`, number `equals`:** every number value still carries `equals`, and it must be `""` for any op other than `eq`. An unknown `op` returns `400`.
- **`customFields`, number `equals` rule:** *changed in 1.3*: a non-empty `equals` with `between`, `empty` or `not_empty` is a `400` with `state_json.customFields number equals must be empty unless op is eq.`, so an older client never reads a range as an exact match. An entry a 1.3 alpha stored against this rule still lists unchanged.
- **`customFields`, other ops:** *added in 1.3*: `date`, `text`, `choice` and `multi_choice` values may carry an `op` too, and absent `op` keeps the legacy meaning (a saved entry stays valid).
- **`customFields`, legacy key:** a non-legacy `op` must carry the legacy key empty (`equals: ""`, `query: ""`, `values: []`) so an older client reads it as inactive, not as a wrong filter. A `date`, `text`, `choice` or `multi_choice` entry that sets `equals`, `query` or `values` together with a non-legacy `op` is a `400` with a plain-string `detail`. The `number` entry follows the same rule (above).
- **`dueRange`, absent:** optional; absent means no range.
- **`blockedOnly`:** absent means `false`.
- **`cardJoin`:**
    - Optional; absent means `"and"`.
    - Any other value (including a non-string) is a `400` with `state_json.cardJoin must be "and" or "or".`
- **`laneFilter`:** absent means no lane filter.
- **`subColumnIds`:**
    - The ids come from a column's `sub_columns`; at most 50 integers.
    - Absent means no sub-column filter.
- **`trackStates`:** absent means no track-state filter.
- **`plannedFilter`:**
    - Optional; absent means Any.
    - It is matched in the browser on each card's own `planned` field, so it names no column.
    - Any other value is a `400`.
- **`entryFilter`:**
    - `"unmet"` shows cards that don't meet their column's entry requirements in their lane; `"overridden"` shows those overridden into their current column.
    - Optional; absent means Any.
    - It is matched in the browser.
    - Any other value (including a non-string) is a `400` with `state_json.entryFilter must be "unmet" or "overridden".`
- **`customFields`, `date`:** `{kind, equals, op?, min?, max?, preset?}`. `op` is `eq` (the default), `between` (needs a non-blank `min` or `max`), `before` (needs `max`), `after` (needs `min`), `empty`, `not_empty` or `relative` (needs `preset`, one of `overdue`, `today`, `next_7`, `last_30`).
- **`customFields`, `text`:** `{kind, query, op?, operand?}`. `op` is `contains` (the default), `exact`, `starts` (both need a non-blank `operand`), `empty` or `not_empty`.
- **`customFields`, `choice`:** `{kind, values, op?, operands?}`. `op` is `in` (the default), `not_in` (needs at least 1 operand), `empty` or `not_empty`.
- **`customFields`, person fields:** *added in 1.3*: the web app stores a [person field](board-custom-fields.md#person-fields-since-13) filter as `{"kind": "choice", "values": [], "op": ..., "operands": [...]}`. `op` is `in`, `not_in`, `empty` or `not_empty`; `empty` and `not_empty` carry no `operands`. Each operand is a token:
    - A user id as a string, for that person.
    - `"me"`, for whoever is viewing.
    - `"former"`, for any stored person who is not an active member of the board.

    The server checks the shape only. It does not resolve or validate the tokens.

- **`customFields`, `multi_choice`:** `{kind, values, op?, operands?}`. `op` is `any` (the default), `all`, `none` (both need at least 1 operand), `empty` or `not_empty`.
- **`customFields`, limits and errors:** `operands` has at most 50 strings; `min`, `max`, `operand` and `preset` are strings of at most 500 characters. An unknown `op`, a missing required operand or bound, or an unknown `preset` is a `400` with a plain-string `detail`.
- **`customFields`, dimension fields:** *added in 1.3*: a `choice` value, used for a dimension field, may also carry `resolutions` (distinct strings from `open`, `not_set`, `done`, `not_applicable`), `unassigned` (boolean) and `stale` (boolean), all optional. A `{kind, values}` entry saved earlier stays valid. Unknown keys on a `choice` or `multi_choice` entry are ignored, and so are these three keys on a `multi_choice` entry.
- **`laneFilter`, size:** at most 20 items and 50 rules in all. A group is `{kind: "group", id, join, rules: [rule, ...]}`; groups do not nest.
- **`laneFilter`, rule shape:** `{kind: "rule", id, join, field, op, value?, values?, min?, max?}`. `id` is a non-negative integer, and `join` is `"and"` or `"or"` (ignored on the first).

    `value` / `min` / `max` are strings of at most 500 characters. Unknown keys are rejected.

- **`laneFilter`, `field`:** a swimlane field id, `null` (not chosen yet), or one of the built-ins below.
- **`laneFilter`, `"name"` and `"contact_email"`:** *added in 1.3*: the lane's built-in name and contact email, matched as text; they take no `between`, `min` or `max`.
- **`laneFilter`, `"lane"`:** *added in 1.3*: one swimlane by id. It takes `is` / `is_not` with a `value` that is the swimlane id as a string of at most 10 ASCII digits no larger than 2147483647, for example `"42"` (a JSON number is rejected), and no `values`, `min` or `max`.

    An absent or `""` `value` is accepted as a rule not finished yet. A client drops a rule on a swimlane the board no longer has, and a client that predates `"lane"` rules drops every one.

- **`laneFilter`, `"health_status"`:** *added in 1.3*: the lane's effective health status. It takes `is` / `is_not` with a `value` of `on_track`, `at_risk` or `off_track`, or `is_set` / `is_empty` with no `value`, `min` or `max`. Any other op or value is rejected, except that an absent or `""` `value` on `is` / `is_not` is accepted as a rule not finished yet, which the client ignores.
- **`laneFilter`, `op`:** one of `is`, `is_not`, `between`, `contains` (*added in 1.3*, for text and URL fields), `is_set` and `is_empty` (*added in 1.3*, valid only on `health_status`), `not_contains` and `wildcard` (*added in 1.3*, text and URL fields). `not_contains` is a case-insensitive negative substring match; `wildcard` matches any part of the value, where `*` is any run of characters and `?` one character. The op list only grows; a client drops a rule whose op it does not know.
- **`laneFilter`, text ops:** a `contains`, `not_contains` or `wildcard` rule must carry a `value` string (empty while the user has not typed yet) and no `min` or `max`.
- **`laneFilter`, checkbox and multi-select:** *added in 1.3*: a rule on a **checkbox** swimlane field uses `is` with a `value` of `"true"` or `"false"` (a lane with no stored value counts as `"false"`). A rule on a **multi-select** field uses `is` or `is_not` with a `value` holding one entry.

    The server checks the shape and not the field's type, and neither type takes `is_set` or `is_empty`. A client that does not know these types treats such a rule as unusable and ignores it.

- **`laneFilter`, person:** *added in 1.3*: a rule on a [person](board-custom-fields.md#person-fields-since-13) swimlane field uses `is` or `is_not` with the tokens above (a user id as a string, `"me"` or `"former"`). The web app stores one token in `value`, including the default `"me"`, and several in `values`, a list under the limits for several entries below. `is` matches a lane holding any of them and `is_not` a lane holding none of them; a lane with no value fails `is` and passes `is_not`. The server does not check the tokens.
- **`laneFilter`, several entries:** *added in 1.3*: a multi-select rule may instead name several entries in `values`, a list of 1 to 100 non-empty strings (the most choices a multi-select field may have) of at most 500 characters each. `is` matches a lane holding any of them and `is_not` a lane holding none of them; a lane with no value fails `is` and passes `is_not`.
- **`laneFilter`, `values` rules:** `values` is valid only with `is` or `is_not` on a swimlane field id (not a built-in or `null`) and never together with `value`, `min` or `max`; any other use is a `400`. As with `value` on a custom field, the server does not check entries against the field's choices; an entry no lane holds matches nothing.
- **`laneFilter`, older clients:** clients write a one-entry rule as `value`, so a single-value rule keeps its shape, and `value` is never removed. A client that predates `values` reads only `value`, so it sees a `values` rule as unfinished and ignores it rather than applying part of it.
- **`laneFilter`, `hideUnmatched`:** *added in 1.3*: an optional boolean beside `items` that hides lanes with no matching card while a card filter is active. It is a setting, not a rule, so `{items: [], hideUnmatched: true}` is valid.
- **`labelJoin`:**
    - Optional; absent means `"and"`, so filters saved earlier keep their results. Matched in the browser.
    - Any other value (including a non-string) is a `400` with `state_json.labelJoin must be "and" or "or".`
- **`parentFilter`:**
    - `"any"` is cards with a parent, `"none"` is cards without one, and an id is a positive integer. Absent means any card.
    - The server checks the shape only; the client matches it on each card's `parent`, so an id that names a card the viewer cannot open matches nothing.
- **`parentLaneFilter`:**
    - The server checks the shape only; the client matches it on each card's `parent.swimlane_id`, so a lane of a parent the viewer cannot open matches nothing.
    - Absent means any card. Any other value is a `400`.

All keys are optional. The total serialized size of `state_json` must not exceed 64 KB. String values (`search`, custom-field `query`, `equals`, `min`, `max`, `operand`, `preset`, `values` and `operands` entries, and lane-rule `value`, `values` entries, `min`, and `max`) must not contain NUL (0x00) characters; they return `400`.

**Compatibility:** the number `op`, `min` and `max` keys are additive and follow the 1.0+ API stability rules: the op list only grows, and `equals` is never removed or retyped.

A client released before 1.3 reads only `equals`, so it treats a range, "is empty" or "has a value" entry (whose `equals` is `""`) as no filter on that field. It keeps the `op`, `min` and `max` keys when it saves a preset again, unless the user edits that field's filter in the old client, which rewrites the entry as `equals` only.

**Dimension filter keys (*Added in 1.3*):** a `choice` entry may carry `resolutions`, `unassigned` and `stale` next to `values`:

```json
{
  "state_json": {
    "customFields": {
      "12": {
        "kind": "choice",
        "values": ["Platform"],
        "resolutions": ["open", "not_set"],
        "unassigned": true,
        "stale": false
      }
    }
  }
}
```

| Key | Type | Description |
|---|---|---|
| `resolutions` | string[] | Distinct values from `open`, `not_set`, `done`, `not_applicable` (at most 4) |
| `unassigned` | boolean | Narrows to cards that are open or not set and have no plan owner |
| `stale` | boolean | Narrows to cards whose dimension is open or not set and unchanged for the board's `staleness_threshold_days` or more |

The server checks shape only and does not check the keys against the field. The client applies them to dimension fields.

Matching is client-side: `resolutions` and the exact `values` are OR-ed, then `unassigned` and `stale` narrow the result. Additive, so older `{kind, values}` entries and clients are unaffected.

**Due date Custom range (*Added in 1.3*):** `dueRange` is optional and additive. The client writes `dueDate: null` alongside it; the server does not enforce that pairing.

```json
{
  "state_json": {
    "dueDate": null,
    "dueRange": { "from": "2026-03-01", "to": "2026-03-31" }
  }
}
```

`{"from": "2026-03-01"}` (no end) and `{"to": "2026-03-31"}` (no start) are valid. A malformed `dueRange` returns `400` with the message given in the `dueRange` row above. A filter saved without `dueRange` reads back unchanged.

**Errors:** `400 Bad Request` with the error body `{"detail": "..."}` if:

- name is empty or exceeds 100 characters;
- a filter with the same name already exists for this user on this board;
- `state_json` contains unknown keys or wrong-typed values;
- `state_version` is not an integer between 1 and 32767;
- (since 1.3) a `choice` entry's `resolutions` is not a list of distinct values from `open`, `not_set`, `done`, `not_applicable`, or `unassigned` / `stale` is not a boolean;
- (since 1.3) a `laneFilter` rule on `"lane"` uses an op other than `is` / `is_not`, carries `values`, `min` or `max`, or has a `value` that is neither `""` nor a swimlane id as described for `laneFilter` above. The server does not check that the id names a swimlane on the board.

### `DELETE /api/v1/boards/{id}/saved-filters/{filter_id}/`
Delete a saved filter preset. Only its owner can delete it; deleting another user's filter returns `404 Not Found`.

---
