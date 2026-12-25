# Total and average a number field per swimlane

<a id="computed-values"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

A computed value is a per-board total, average, minimum, maximum or count of a card [number field](custom-fields.md), worked out for each swimlane: "Seats total 870", "Average deal $45,912.5".

**Why it matters:** a team that tracks a number per card (estimate, cost, seats) can read the total for a swimlane without exporting the board to a spreadsheet.

**The big picture:** board admins define the values; everyone who can open the board reads them. The server computes every value, so every client reads the same number. The REST API and the [MCP server](mcp-server.md)'s `list_computed_values` tool serve the results, and a [JSON board export](board-toolbar.md#export-import) carries the definitions.

**By the numbers:** up to **8** swimlane values and, separately, up to **8** [Summary widgets](#summary-widgets) per board; labels up to **24** characters.

**Yes, but:** a value counts only the cards on one board, and the band shows two values per swimlane; the rest sit behind **+N**. A board admin can show individual swimlane values on the board's public share link; see [On public share links](#on-public-share-links).

## Set them up in Board settings

Open **Board settings → Swimlane values** (in the **Fields** group). Everyone who can open the board can see the section; only board admins can change it.

- **Open total, existing setting** shows the [swimlane rollup](swimlane-limits.md#swimlane-rollup), which stays a separate setting. **Change in Rules & limits** takes an admin to it.
- **Values, in band order** lists the values with what each counts and its value on the board's first swimlane. The count shows how many of the 8 are used. The first two show on every band; the rest are marked **behind +N**.
- **Add value** and **Edit** open a form: **Calculation**, **Number field**, **Label on the band**, **Cards included** and **When someone filters the board**, with a preview on the first swimlane. A count can also count cards, with no number field.
- Reorder with the arrow buttons or drag a row.
- **Remove** takes effect at once. **Undo** adds the value back in its old position; if the server refuses the move back, the value is restored at the end of the list and Board settings says so. The restored value has a new id, so an API client that stored the old id must read the list again.
- **A count whose number field was deleted** (or changed to another type) cannot be saved, not even with a new label, until you choose another number field or **None** to count every card. The form says so instead of quietly counting every card.
- **If another admin removes the value you are editing,** the form closes, the section says so (your changes were not saved), and focus moves to **Add value**.

On a phone, each row has **Move up** and a menu with the other actions, and the form opens full screen.

Another admin's changes appear in the open section without a reload.

## On the swimlane band

Each swimlane band shows the values after the existing rollup, as words: "Seats total 870", "Average deal $45,912.5". The numbers use the field's prefix, suffix and decimals; an average shows one more decimal than the field, at most two. Numbers are never abbreviated: a total of 1.2 million shows as 1,200,000, not 1.2M.

- **Two values show on every band.** The rest are behind a **+N** button; **Less** hides them again. Each swimlane remembers this on your device.
- **A collapsed swimlane hides its values.**
- **No numbers** shows an em dash ("Seats total —"). A count shows `0`.
- **While a filter is on** (the Filter panel, a Show chip or search text), a value that follows the filter counts only the cards you can see and reads "of shown".

    A whole-swimlane value reads "whole lane". With no filter, neither word shows. The first time you filter in a session, a line beside the Show chips says so.
- **Very large boards:** when a filter shows more than 1,000 cards and hides more than 1,000, values that follow the filter cannot count only the shown cards. Those values are therefore not shown while that filter is on, and a notice above the first swimlane says so. Whole-swimlane values still show. Clear the filter, or narrow it so it shows or hides 1,000 cards or fewer, to see them.
- **While loading,** each label shows with a gray bar in place of its number. The same bar shows after an admin changes what a value counts (its calculation, field, cards or filter mode), and while a search is still finding its cards, so a number never shows beside a label or "of shown" it was not worked out for.
- **If the values do not load,** one notice above the first swimlane reads "Swimlane values didn't load. Cards and counts are up to date." with **Retry**. The bands show no values until then.

    If the list of values itself cannot be read, the notice shows even on a board that has no swimlane values, because the board cannot tell it has none until the read succeeds.
- **When a number changes** because someone moved or edited a card, the band updates without a reload and underlines the number for two seconds. A new filter or an edited value is not underlined. The underline does not move, so it shows with reduced motion too.
- **Everyone who can open the board sees the same values,** including read-only members.
- With more values open (**+N**), the values wrap onto extra lines inside the swimlane band instead of running past the edge of the board.
- On a phone, the values have their own line under each swimlane's details. The note about "of shown" appears under the toolbar.
- When the board is wide enough for more lane fields, the values take room first: each value shown uses the space of one lane field.

## What a computed value counts

| Setting | Values | Meaning |
|---|---|---|
| `aggregate` | `sum`, `average`, `min`, `max`, `count` | The calculation |
| `field` | A card **number** field on this board | The field the calculation reads |
| `card_scope` | `all` (default), `open`, `label`, `columns` | Every card, cards not in a done column, cards with `scope_label`, or cards in `scope_column_ids` |
| `filter_mode` | `follow` (default), `whole_lane` | While a board filter is on, count only the cards it shows, or always the whole swimlane |
| `label` | Up to 24 characters | Text on the band |

**Yes, but:**

- **`field`:** required unless `aggregate` is `count`; a count with no field counts cards.
- **`label`:** leave it empty for a default such as "Seats total" or "Average Seats".

Rules that apply to every value:

- **Archived cards are never counted.**
- **Cards with no number are left out**, not counted as zero. The result says how many (`without_number`).
- **No numbers at all** gives `null` for a sum, average, minimum or maximum, which the band shows as an em dash. A count is a real number and can be `0`.
- **A field changed away from number** keeps its computed values, but they count no numbers until the field is a number field again.
- **Values of 10^15 or more**, and nonzero values smaller than 10^-30 (such as `1e-31`), are treated as "no number". The bound is ±10^15, exclusive: `9.9e14` counts, `1e15` does not. The bounds look at the number's leading digit only, so a value with many decimal places, such as `1.000…0001` with 40 decimals, still counts.
- **Deleting the field** deletes the computed values that read it. Deleting the label of a `label` scope keeps the value, which then counts no cards until an admin picks another label.
- The existing [swimlane rollup](swimlane-limits.md#swimlane-rollup) ("$413k open", **Rules & limits → Swimlane rollup**) is a separate setting and keeps working unchanged.

## Summary widgets

<a id="summary-widgets"></a>

A Summary widget is a computed value shown as a table on the board's **Summary** tab instead of on the swimlane bands. It breaks the number down by **column**, by **swimlane** or by the choices of a **dropdown field**: "Seats total by column", "Deals by Region".

- **Set them up** in **Board settings → Summary widgets** (in the Fields group, after Swimlane values). **Add widget** opens the same form as a swimlane value, plus **Group by**: Column (the default), Swimlane or Dropdown field. A board with no dropdown fields shows Dropdown field as unavailable and says why.
- **Their own limit:** up to **8** Summary widgets per board, separate from the 8 swimlane values.
- **Where they show:** at the top of the Summary tab, above the swimlane table, in the order the list in Board settings sets. Each widget is a small table: one row per group, the value, the number of cards and a total row (Total, Lowest overall or Highest overall; an average has no total row, since an average of averages would be wrong).
- **Groups:** columns and swimlanes in board order; dropdown choices in the field's order, then **Not a current choice** (cards whose stored value is no longer a choice) and **No value** (cards with nothing set), each only when it has cards.
- **Threshold marks:** a lowest or highest of a field with [thresholds](custom-fields.md#threshold-marking) is bold with a chevron when it crosses one, in each row and in the overall row. Totals, averages and counts are never marked.
- **No numbers:** a sum, average, lowest or highest with no numbers shows a dash, never 0. A count of 0 is a real 0. Cards in scope that have no number are named under the table: "2 cards have no Seats number and are left out."
- **Filters:** a widget follows the board filter (the Filter panel, Show chips and search) unless it is set to **Whole board**.
    - While a filter is on, Summary says how many cards are shown, marks each widget **of shown** or **whole board**, and offers **Clear filter** (with Undo).
    - The swimlane table under the widgets always counts every card.
    - On a board with more than 1,000 shown and 1,000 hidden cards, widgets that follow the filter are not shown until the filter is cleared.
- **Who sees them:** every board member, viewers included. Public share links show only the swimlane values an admin opted in (see [On public share links](#on-public-share-links)). Only board admins add, edit, reorder or remove them; an admin with no widgets sees a short note on Summary with **Add a widget**.
- **A dropdown field that changes type:** a widget grouped by a field that is no longer a dropdown says so on Summary and has nothing to group by until an admin regroups it.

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
| `POST /` | Add one (admin) |
| `GET /{id}/`, `PATCH /{id}/`, `PUT /{id}/`, `DELETE /{id}/` | Read, change (admin) or remove (admin) one |
| `POST /reorder/` | `{"order": [<id>, ...]}` (admin) |
| `GET /results/` | Every definition's value for every swimlane, and its `groups` (#2664) |

**Yes, but:**

- **`POST /`:** returns `400` with "This board has 8 of 8 swimlane values…" at the cap.
- **`POST /reorder/`:** ids the body leaves out keep their order after the listed ones.

`GET /results/` returns one entry per definition:

```json
[
  {
    "id": 12,
    "uid": "3a9f1c2d7e4b8a05",
    "version": "5f0c2e9a41d7b386",
    "shown_only": false,
    "lanes": [
      {"swimlane_id": 4, "value": 870, "cards": 9, "without_number": 1},
      {"swimlane_id": 5, "value": null, "cards": 0, "without_number": 0}
    ]
  }
]
```

While a board filter hides cards, send the cards it shows as `?cards=1,2,3`, or the cards it hides as `?hidden=7,8`, whichever list is shorter (at most 1,000 ids). Definitions with `filter_mode: "follow"` then count only the shown cards and return `"shown_only": true`; `whole_lane` definitions ignore the list. Ids that are not unarchived cards of this board match nothing.

Each entry's `version` *(since #3228)* names the definition content it was computed for, and every definition read carries its current `version`. Show an entry only under a definition with the same `version`: when another admin edits a value, a results read can land before the `computed_value.updated` event does, and its numbers answer the edited definition, not the one you hold. A rename does not change the `version`.

## Live updates

Adding, changing, reordering or removing a definition sends a `computed_value.*` event on the board's WebSocket channel ([event reference](../api/websocket-events-fields.md#computed-value-events-since-13)). The numbers themselves are not sent: re-read `GET /results/` on the card and swimlane events you already handle.

## Design record

Why the server computes values, how they are stored, and the aggregate set: [Computed values](../adr/0028-computed-values.md#computed-values).

## On public share links

*Added in 1.3 (#3224).*

Each swimlane value has a **Show on public share links** checkbox under **Public share link** in its form. It is off for every new value and for every value that existed before this setting, so nothing changes on a board that is already shared. When a board admin turns it on, anyone holding the board's [public share link](board-settings.md) sees that value in the share page's lane panel (on a phone, in the lane's header card).

What a share-link visitor sees:

- **The whole swimlane, always.** The share page has no filter, and a value set to follow the board filter still counts every card in the swimlane there. Its card scope still applies: a value over open cards or over one label counts only those cards.
- **The label and the number format** (prefix, suffix and decimals). A value with no label of its own is shown under its field's name; no other field name is shown, and no other field, card field value or setting is.
- **Swimlane values only.** Summary widgets are never shown on a share link, and the setting cannot be turned on for one.
- **The value as of the visit.** The share page does not update live; turning the setting off, deleting the value or turning the link off takes effect on the next visit.

**What it reveals.** Sharing a value is a deliberate choice, and the form says so beside the checkbox:

- A minimum, a maximum, or a swimlane with one card in scope shows that card's exact number, and because the share page shows every card's title and swimlane, a visitor can tell which card it is.
- A visitor who loads the page before and after a card moves between swimlanes can also work out that card's value from the change in the two totals.

Visiban does not hide small groups; share only values you are content to publish.

In Board settings, the swimlane values list marks each shared value **On share link**, and the **Sharing** tab notes that these values appear on the link. An exported board carries the setting; an import keeps it, and never turns on a share link by itself.
