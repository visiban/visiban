# Add fields to swimlanes and group card fields into sets

<span class="vb-version" title="Added in 1.2">1.2+</span>

Board admins define typed fields on rows in **Board Settings → Swimlane fields**, and group card fields in **Board Settings → Field sets**.

**Why it matters:** Some facts belong to a whole row, such as an owner, a region or a renewal date. And a board with many card fields needs them grouped to stay readable.

## Swimlane (row) custom fields

Swimlane fields are a separate per-board schema from [card fields](custom-fields.md). They use the same seven [types](custom-fields.md#field-types): Text, Number, Date, Dropdown, Checkbox, URL, and Multi-select. A multi-select swimlane field shows up to three of its picks on the band, with the rest as **+N**; the **Details** panel shows every pick.

**By the numbers:** up to **30 swimlane fields** (*changed in 1.3*). The lane band is one line (unless it shows [swimlane values](computed-values.md), which wrap onto extra lines when they do not fit): the name, then up to **2 to 6** Band fields as `Label value` pairs ([as many as fit](#band-fit)), **Details**, and the overdue and stale counts. Band fields that do not fit go first in the **Details** panel. A board whose fields have no [Show setting](../api/boards.md#band-visibility-since-13) yet treats the first two as Band and the rest as Details.

**Filtering:** every swimlane field type can hide lanes from the board, whatever its Show setting; see [Lane filters](filtering.md#lane-filters) (1.3+). Text and URL fields offer **contains**, **does not contain**, and **matches wildcard** (`*` any text, `?` one character, matches any part of the value); see [Text operators and wildcards](filtering.md#text-operators-and-wildcards). Admin-only fields are offered there to board admins only.

**Yes, but:** `is_required` is deprecated and never enforced, and swimlane fields have no entry-requirement equivalent; see [Limitations](custom-fields.md#limitations-in-this-release).

### Managing swimlane fields (Board Settings → Swimlane fields)

Open **Board Settings** and select **Swimlane fields**, beside **Card fields**. Only board admins can create, edit, reorder, or delete swimlane fields.

**Shortcut:** when a swimlane's details are open, admins can choose **Manage swimlane fields** in the footer. It opens Board Settings on this tab. The order and the Show settings are shared by every swimlane on the board.

- **List:** fields show in display order with the same glyph, name, and type label as the Card fields tab.
- **Reorder:** drag the `⋮⋮` handle, or with the keyboard Tab to the handle, Space to pick up, arrow keys to move, Space to drop.
- **Count:** the header shows, for example, `12 of 30`. At **28–29 fields**, a warning line shows how many are left; at **30 fields**, **+ Add field** is disabled with an inline explanation.
- **Editor:** it matches the card field editor (name, type, help text, choices for dropdowns and multi-selects, [number format](custom-fields.md#number-formatting) for number fields, and [choice colors](custom-fields.md#choice-colors)). There is no pin toggle.
- **Admin only:** a toggle, **on by default** for a new field. An admin-only field's values are withheld from every non-admin role entirely: members and viewers never receive the value over the API or the WebSocket. A padlock glyph marks the field in the settings list, beside its value in the swimlane band, and next to its input in the Edit Swimlane modal.

!!! note "Field type is locked once a swimlane holds a value"
    A swimlane field's **type cannot be changed once any swimlane on the board holds a value for it**, and the API enforces this. The field editor disables the other type buttons and explains why: add a new field of the type you want, then delete this one. Deleting a field permanently deletes all of its values; they can't be recovered. **Delete field** at the bottom left of the editor opens the same type-the-name confirmation as the row's ✕.

### Choosing where each field shows (Band, Details, Hidden)

<a id="field-visibility"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

Each row of the Swimlane fields tab has a **Show** control with three options:

| Option | Where the field shows | Limit |
|---|---|---|
| **Band** | Beside the lane name on the band, as many as [fit](#band-fit); the rest first in the **Details** panel | Up to **6** fields |
| **Details** | In the lane's **Details** panel, after any Band fields that did not fit | The **up to** value |
| **Hidden** | Under **Hidden on band**, last in the lane details | No limit |

**Yes, but:**

- **Band:** a board you have not changed has 2. When 6 are marked, **Band** is disabled on every other row ("The band holds 6 fields. Move one to Details first."). The band shows only [as many as fit](#band-fit); the rest are first in **Details**.
- **Details:** the **In lane details** summary sets the limit with the **up to** select (4, 6, 9, 12 or 16; default 6). When the details are full, **Details** is disabled the same way. A limit below the number of fields already in Details can't be chosen.
- **Hidden:** the field leaves the band and the details count, but everyone who can see it can still read it. Whatever its Show setting, every field can be searched and used in filters, and stays in exports.
- **Admin-only fields** are left out of the band, the details, the Hidden on band group and every count for members and viewers.

Two counters in the summary bar (for example `2 / 6` and `4 / 6`) show how full each tier is, **Find a field** narrows the list, and the **Preview** at the bottom shows the lane band built from the current settings (name, the Band fields that fit this screen, and **Details**; the rest are listed first under Details). Dragging sets the order within each tier and, once a board has explicit tiers, never moves a field between tiers.

*Changed in 1.3:* a board whose fields have no Show setting still has these tiers:

- The first two fields are Band and the rest Details, with the **Details** toggle, **Hidden on band**, the counts and the **Manage swimlane fields** link.
- When the Details fields would not fit the details limit, the limit grows to the smallest choice that holds them (4, 6, 9, 12 or 16), and only fields past 2 + 16 go to Hidden. A limit an admin set higher is kept.
- Tiers come from position here, so dragging can move a field between Band and Details.
- The first change to a Show setting, the details limit or the field list records the setting for every field, and the grown limit, so the board looks the same before and after.

<a id="band-fit"></a>

**How many Band fields fit.** The width of the board decides, and every lane shows the same number:

| Board width | Band fields shown |
|---|---|
| Phone, and anything under 1480px | 2 |
| 1480px to 1639px | 3 |
| 1640px to 1799px | 4 |
| 1800px to 1959px | 5 |
| 1960px and wider | 6 |

Band fields that do not fit show first in the lane's **Details** panel, so none are left out. Nothing is changed or saved when this happens. A long name or value is shortened to fit the one-line band; hover it (the name also shows on focus) to read it in full.

!!! note "Upgrades and mixed versions"
    An older Visiban server rejects a JSON import with 3 or more Band fields. During a rolling upgrade, a server still on the old version answers `400` to a Show change on a board that already has 3 or more. A browser tab opened before the upgrade shows only two Band fields until it is reloaded.

### Swimlane fields in the lane band

A swimlane's header is a full-width [band](swimlanes.md#swimlanes) of one line (the one exception: a band showing [swimlane values](computed-values.md) grows when they wrap): the lane name, the Band fields (the first **two** by default, up to six on a wide board; see [how many fit](#band-fit)) as `Label value` pairs right after the name in the order set on the Swimlane fields tab, a **Details** toggle, and the overdue and stale counts and the rollup total. Apart from swimlane values, nothing on the band wraps; it stays pinned under the column headers, and long values are shortened and carry the full text in a tooltip.

- **Details** opens the panel under the band; the toggle reads **Details** whether open or closed, and its state is announced to screen readers. The panel lists the Band fields that did not fit first, then the Details fields; a Band field that fits on the band is not listed again. **Details** appears only when there is something behind it.
- **The details grid** opens in the panel under the band: one row per Details field in Swimlane fields order, labels in a fixed column, values beside them, and **—** for a field with no value, so a field sits in the same place on every lane. Then comes the **Hidden on band** group. The grid always shows field names.
- **Open,** a footer reads, for example, `4 in details · 2 hidden on band`. A zero count is left out (`4 in details` alone, or `2 hidden on band` alone), and with both at zero there is no count text.
- **Admins** also get a **Manage swimlane fields** link under the open details.
- **Screen readers** hear the button's expanded or collapsed state and "Not set" for an empty value.
- **Density and layout:** the lane shows the same fields at every card density, under the Classic preset too, and keeps its band, with its Band fields, when the lane is collapsed. The phone layout shows the Band fields on the lane header and the rest in one column.

*Changed in 1.3:* swimlane fields are not pinned. Each field's **Show** control chooses what is on the band. A field's `show_on_row` value is kept in the API but has no effect on the board.

#### Hiding field names on row chips

<span class="vb-version" title="Added in 1.2">1.2+</span>

By default each field in the band shows its name before the value, for example `AD Diane Foster`. A board admin can turn that off with the **Show field names on row chips** switch at the top of **Board Settings → Swimlane fields**. The setting applies to the whole board, for everyone, and other people with the board open see the change straight away.

With names hidden, a band field shows only its value (`Diane Foster`). The name is still available:

- **On hover, keyboard focus or tap:** the value's tooltip reads `Field name: value`. On the one-line band each such value is a tab stop, so you can tab to it, or tap it on a touch device.
- **For screen readers:** the name is still announced before the value.
- **In Board Settings:** the Swimlane fields tab lists every field by name, in the order the band uses.

**Checkbox fields always show their name,** because a bare **Yes** or **No** means nothing without it. Colored choice badges, multi-select chips, the admin-only padlock, and the dropdown color dot are unchanged. Chips on the card face always show the field name.

!!! tip
    Hidden names work best when each field's values are recognizable on their own, like a person's name or a region. If two fields can hold similar values (two dates, two numbers, or two fields with the same choices), leave names on: viewers on a touch screen or reading a screenshot can't hover to tell them apart.

### Editing values (Edit Swimlane modal)

Set swimlane field values in the **Fields** section of the **Edit Swimlane modal**, which lists every field on the board (the section is absent if the board has none).

- **Who:** editing a swimlane is admin-only, so **only board admins can set swimlane field values at all**. A field's Admin only toggle controls who can *read* a value, not who can *write* it.
- **Saving:** edits are held in the modal and saved with the rest of the swimlane when you click **Save**. They do not autosave field by field, as card fields do.

## Field sets

<a id="field-sets-13"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

A **field set** groups some of a board's **card** fields into a named block on the card detail, so a board with many fields (a qualification framework such as MEDDIC, say) shows which group is complete. Sets only change how fields are displayed: they hold no values, do not count toward the 30-field limit, and do not block a card from moving.

### Managing field sets (Board Settings → Field sets)

Board admins create, rename, reorder and delete sets; other roles see the list read-only. Admins can also open this section from a card with **Manage field sets**. A board can have up to **10** sets.

| Setting | What it is |
|---|---|
| **Name** | The set's name |
| **Description** | Optional text under the name on the card |
| **Default size** | Collapsed, Summary or All fields |
| **Shows on** | Every card, or only cards in chosen swimlanes |
| **Fields** | The card fields in the set |

**Yes, but:**

- **Description:** up to 120 characters; the editor says so under the box, and a longer one is refused.
- **Shows on:** with chosen swimlanes, a card in another lane that already has a value in one of the set's fields still shows the set, collapsed. The editor notes this.
- **Fields:** a field is in at most one set. Adding a field from another set moves it, and the editor says so under the field list ("Fields from another set move out of it.").

- **Picking:** choose fields in the **+ Add field** menu (listed as **Not in a set** or **In another set**) and click **Done**; choose swimlanes in the **Swimlanes** menu.
- **Ordering:** drag the handle to reorder sets, or the fields inside a set (on a phone, use the arrow buttons). Set order saves at once. Field order saves with **Save field set** and is the board's field order, so the **Card fields** tab shows the new order too.
- **Unsaved changes:** leaving the section or closing Board settings asks before discarding them.
- **Card fields tab:** it shows each field's set.

**Deleting a set** moves its fields to **Other fields**. No field and no value is deleted.

**Copy from another board** opens **Copy a field set**, which copies a set from any board you can read. Each field either reuses this board's field of the same name and type (when that field is in no set) or is created, named "{name} (copied)" if the name is taken. The copy has no link to the source: later changes on either board do not carry over. Values are never copied.

### Field sets on the card

When a board has at least one set, the card detail's Custom fields section becomes **Field sets**: one block per set in order, with fields in no set under **Other fields** last. A board with no sets shows the plain Custom fields section.

Each block shows its progress (filled of total; checkbox and dimension fields are not counted, so "missing" never means "No") and a size control:

- **Collapsed** shows the header only.
- **Summary** shows one line of chips, missing fields first, then "+N" for the rest.
- **All fields** shows every field.
- **Maximize** fills the card sheet with one set. Its header shows the progress and the set's place, for example "4 of 6 filled · 1 of 4 sets". Previous / Next step through the sets; **Restore** or Escape returns you to where you were.

Your sizes are saved per card in this browser and are yours alone. **Collapse all** and **Reset** (back to each set's default) act on the current card. A set limited to other swimlanes is hidden, unless one of its fields holds a value on this card: then it shows collapsed with "Not used in {swimlane}", so a stored value is never hidden.

Field sets travel with JSON export and import.

## API and real-time events

- **Swimlane field definitions:** [Swimlane custom fields API](../api/boards.md#swimlane-custom-fields-since-12)
- **Swimlane values** (`custom_field_values`): [Swimlanes API](../api/boards.md#swimlanes)
- **Swimlane field events:** [WebSockets](../api/websockets.md#swimlane-field-events-since-12)
- **Field sets:** [Field sets API](../api/boards.md#field-sets-since-13) and [field set events](../api/websockets.md#field-set-events-since-13)
- **Export and import:** [Export & Import API](../api/boards.md#export-import)

## Where lane fields show on the board

Fields set to **Band** sit on the one-line band beside the lane name, as many as fit the board's width. Open **Details** to see the Band fields that did not fit first, then the **Details** fields and the fields hidden on the band.
