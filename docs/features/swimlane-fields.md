# Add fields to swimlanes and group card fields into sets

<span class="vb-version" title="Added in 1.2">1.2+</span>

Board admins define typed fields on rows in **Board Settings → Swimlane fields**, and group card fields in **Board Settings → Field sets**.

**Why it matters:** Some facts belong to a whole row, such as an owner, a region or a renewal date. And a board with many card fields needs them grouped to stay readable.

## Swimlane (row) custom fields

Swimlane fields are a separate per-board schema from [card fields](custom-fields.md), with the same [types](custom-fields.md#field-types): Text, Number, Date, Dropdown, Checkbox, URL, Multi-select, and Person (1.3+). A multi-select shows up to three picks on the band, then **+N**; **Details** shows all.

Up to **30 swimlane fields** (*changed in 1.3*), **2 to 6** of them on the lane band ([as many as fit](#band-fit)).

**Filtering:** every type can hide lanes, whatever its Show setting; see [Lane filters](lane-filters.md#lane-filters) (1.3+). Text and URL fields offer [**contains**, **does not contain** and **matches wildcard**](lane-filters.md#text-operators-and-wildcards). Only board admins can filter on admin-only fields.

**Yes, but:** `is_required` is deprecated and never enforced, with no entry-requirement equivalent; see [Limitations](custom-fields.md#limitations-in-this-release).

### Managing swimlane fields (Board Settings → Swimlane fields)

Open **Board Settings → Swimlane fields**, or **Manage swimlane fields** under a lane's open details. Only board admins can create, edit, reorder, or delete fields. Show settings apply to every swimlane, and so does the order unless you [set one per swimlane](#field-order-per-swimlane) (1.3+).

- **Reorder:** drag the `⋮⋮` handle, or with the keyboard: Tab, Space, arrows, Space.
- **Count:** the header shows, for example, `12 of 30`, warns at **28–29 fields**, and disables **+ Add field** at **30 fields**.
- **Editor:** as for [card fields](custom-fields.md#adding-or-editing-a-field), including [number format](custom-fields.md#number-formatting), [thresholds](#threshold-marks-on-swimlane-fields) (1.3+) and [choice colors](custom-fields.md#choice-colors), but with no pin toggle.
- **Admin only:** **on by default** for a new field. An admin-only value is withheld from every non-admin role over the API and WebSocket. A padlock marks it in the settings list, the band and the Edit Swimlane modal.
- **Person fields and Admin only:** only board admins can see who is named, or filter by it. A named person who isn't a board admin can't use an admin-only field to find their lanes. [Person fields](custom-fields.md#person-fields) otherwise work as on cards.

!!! note "Field type is locked once a swimlane holds a value"
    A swimlane field's **type cannot be changed once any swimlane on the board holds a value for it**, and the API enforces this. Add a new field, then delete this one. Deleting a field permanently deletes all of its values; you confirm by typing its name.

### Choosing where each field shows (Band, Details, Hidden)

<a id="field-visibility"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

Each field's **Show** control has three options:

| Option | Where the field shows | Limit |
|---|---|---|
| **Band** | Beside the lane name, as many as [fit](#band-fit); the rest first in **Details** | Up to **6** fields |
| **Details** | In the lane's **Details** panel | The **up to** value |
| **Hidden** | Under **Hidden on band**, last in the lane details | No limit |

**Yes, but:**

- **Band:** a board you have not changed has 2.
- **Details:** the limit is the **up to** select in the **In lane details** summary (4, 6, 9, 12 or 16; default 6). It can't go below the number of fields already there.
- **Hidden:** everyone who can see the field can still read, search, filter and export it.
- **Admin-only fields** are left out of the band, details and every count for members and viewers.

A full tier is disabled on other rows. The tab also has tier counters, **Find a field** and a band **Preview**. Dragging sets the order within a tier.

On a board whose fields have no [Show setting](../api/board-swimlanes.md#band-visibility-since-13), the first two are Band and the rest Details, and dragging can move a field between them.

When the Details fields would not fit the details limit, it grows to the smallest choice that holds them, and only fields past 2 + 16 are Hidden. It is never lowered. The first change to a Show setting, the limit or the field list records these, so the board looks the same.

<a id="band-fit"></a>

**How many Band fields fit** depends on the board's width, the same for every lane:

| Board width | Band fields shown |
|---|---|
| Phone, and anything under 1480px | 2 |
| 1480px to 1639px | 3 |
| 1640px to 1799px | 4 |
| 1800px to 1959px | 5 |
| 1960px and wider | 6 |

Nothing is saved when fields don't fit. A shortened name or value shows in full on hover.

!!! note "Upgrades and mixed versions"
    An older Visiban server rejects a JSON import with 3 or more Band fields. During a rolling upgrade, a server still on the old version answers `400` to a Show change on a board that already has 3 or more. A browser tab opened before the upgrade shows only two Band fields until it is reloaded.

### A different field order for one swimlane

<a id="field-order-per-swimlane"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

Every swimlane lists its fields in the board order until a board admin gives it its own. In **Board Settings → Swimlane fields**:

1. Turn off **Same for all swimlanes**. Nothing moves yet. The setting needs a board with 2 or more swimlanes.
2. Choose the swimlane in **Field order for**. **Change field order…** in the lane's `⋮` menu (**Field order** on a phone) opens the tab with that swimlane chosen.
3. Drag a field, or move it with the keyboard. It saves at once, for that swimlane only.

**What follows the swimlane's order:** the lane's **Details**, its **Hidden on band** list, and **Edit swimlane**. The lane details footer then ends with **Own field order**, for every role.

**What does not:**

- **The band** always uses the board order, so the same field sits in the same place in every lane. Band fields that did not fit still come first in **Details**, in the board order.
- **Show settings** apply to every swimlane. Choose **All swimlanes (board order)** to change them, or to add, edit or delete a field.

**Later changes:** a new field goes to the end of the board order and of every swimlane's own order. A deleted field leaves both. Changing the board order does not move fields in a swimlane that has its own.

**Going back:**

- **One swimlane:** choose it, then **Reset to board order**.
- **Every swimlane:** turn **Same for all swimlanes** on. This deletes each swimlane's own order.

Both ask first when an order would be lost, because it can't be undone. Field values and Show settings don't change.

Swimlane field orders travel with JSON export and import.

### Swimlane fields in the lane band

The [band](swimlanes.md#swimlanes) is one line, pinned under the column headers: lane name, `Label value` pairs, **Details**, the overdue and stale counts and the rollup total. Only [swimlane values](computed-values.md) wrap onto more lines.

- **Details** opens a panel: Band fields that did not fit, then one row per Details field (**—** when empty), then **Hidden on band**, and a footer such as `4 in details · 2 hidden on band` (plus **Own field order** when the lane has [its own](#field-order-per-swimlane), 1.3+). It appears only when there is something to show. Admins also get **Manage swimlane fields**.
- **Density:** every card density and the Classic preset show the same fields, collapsed lanes keep them, and the phone layout shows Band fields on the lane header and the rest in one column.

*Changed in 1.3:* swimlane fields are not pinned; **Show** decides the band. The API keeps `show_on_row`, which has no effect.

#### Threshold marks on swimlane fields

<span class="vb-version" title="Added in 1.3">1.3+</span>

A number or date swimlane field takes the same [thresholds](custom-fields.md#threshold-marking) as a card field, **Low or high** and **Fixed date** included. A value past one is bold with a chevron: one at warning, two at alert.

- **Where:** on the band, in **Details** and on the phone band. Hover, focus or tap a marked band value to read the words (`Spend: $6,500 (Alert: at or above $6,000)`); **Edit swimlane** shows them under the input.
- **The mark doesn't move the field:** one shown in Details stays there. Set **Show** to **Band** to keep it in view.
- **Admin-only fields:** only board admins receive the thresholds, like the values. Everyone else sees the field with thresholds off.

#### Hiding field names on row chips

The band shows names before values (`AD Diane Foster`). A board admin can turn off **Show field names on row chips** in **Board Settings → Swimlane fields**, for everyone, live.

The name stays in the tooltip (`Field name: value`, on hover, focus or tap) and for screen readers. **Checkbox fields always show their name**, and card chips are unaffected.

!!! tip
    Hidden names suit values that are recognizable on their own, such as a person or region. If two fields can hold similar values, keep names on: touch and screenshot viewers can't hover.

### Editing values (Edit Swimlane modal)

Set values in the modal's **Fields** section, listed in the swimlane's [own field order](#field-order-per-swimlane) if it has one (1.3+); they save together on **Save**, not field by field. Editing a swimlane is admin-only, so **only board admins can set swimlane values**. Admin only controls who *reads* a value, not who *writes* it.

## Field sets

<a id="field-sets-13"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

A **field set** groups **card** fields into a named block on the card, so a board with many fields (MEDDIC, say) shows which group is complete. Sets are display only: they hold no values, don't count toward the 30-field limit and never block a move.

### Managing field sets (Board Settings → Field sets)

Board admins create, rename, reorder and delete up to **10** sets (also via **Manage field sets** on a card); others see them read-only.

| Setting | What it is |
|---|---|
| **Name** | The set's name |
| **Description** | Optional, up to 120 characters; shown under the name on the card |
| **Default size** | Collapsed, Summary or All fields |
| **Shows on** | Every card, or only cards in chosen swimlanes |
| **Fields** | The card fields in the set |

- **Fields:** choose them in **+ Add field**, then **Done**. A field is in at most one set, so adding it moves it.
- **Ordering:** drag sets or fields (arrow buttons on a phone).
    - Set order saves at once.
    - Field order is the board's field order, so **Card fields** shows it too; it saves with **Save field set**. That tab also shows each field's set.
- **Unsaved changes:** leaving the section or closing Board settings asks before discarding them.
- **Deleting a set** moves its fields to **Other fields**; no value is deleted.

**Copy from another board** copies a set from any board you can read, without values or a link to the source. A field reuses this board's field of the same name and type if that one is in no set; otherwise it is created, named "{name} (copied)" if the name is taken.

### Field sets on the card

On a board with at least one set, the card's Custom fields section becomes **Field sets**: one block per set, then **Other fields**. Each block shows filled of total (checkbox fields and checks are not counted) and a size:

- **Collapsed:** header only.
- **Summary:** one line of chips, missing fields first, then "+N".
- **All fields:** every field.
- **Maximize:** one set fills the card sheet; Previous / Next step through sets, and **Restore** or Escape returns.

Sizes are yours, saved per card in this browser; **Collapse all** and **Reset** act on the current card. A set limited to other swimlanes is hidden, unless a field holds a value on the card: then it shows collapsed with "Not used in {swimlane}".

Field sets travel with JSON export and import.

## API and real-time events

- **Swimlane field definitions:** [Swimlane custom fields API](../api/board-swimlanes.md#swimlane-custom-fields-since-12)
- **Swimlane values** (`custom_field_values`): [Swimlanes API](../api/board-swimlanes.md#swimlanes)
- **Swimlane field events:** [WebSockets](../api/websocket-events-fields.md#swimlane-field-events-since-12)
- **Field sets:** [Field sets API](../api/board-custom-fields.md#field-sets-since-13) and [field set events](../api/websocket-events-fields.md#field-set-events-since-13)
- **Export and import:** [Export & Import API](../api/board-export.md#export-import), [JSON and ZIP export](../api/board-export-json.md#get-apiv1boardsidexportformatjson), [import](../api/board-import.md#post-apiv1boardsimport)

## Where lane fields show on the board

See [Swimlane fields in the lane band](#swimlane-fields-in-the-lane-band).
