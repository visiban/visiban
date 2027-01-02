# Track your own fields on cards and swimlanes

<a id="custom-fields"></a>

<span class="vb-version" title="Added in 1.2">1.2+</span>

Board admins define typed fields in **Board Settings → Card fields**, and everyone then fills them in on the card.

A label is an untyped tag; a custom field is a named key with a type, for what built-in fields don't cover: sprint, budget, region, array type, anything.

This page covers card fields. Two related pages cover the rest:

- [Swimlane fields and field sets](swimlane-fields.md): typed fields on rows, and named groups of card fields. Card and swimlane fields are separate per-board schemas: both may define the same name, and they are never merged or compared.
- [Checks (dimension fields)](dimension-fields.md): a dropdown whose choices count as open, done or not applicable.

**By the numbers:** up to **30 card fields**, **2 of them pinned** to the card face. [Checks](dimension-fields.md) pin from [their own pool of 3](dimension-fields.md#dimension-chips-on-the-card-face).

## Field types

| Type | Glyph | Stored as | Notes |
|---|---|---|---|
| Text | `Aa` | Free text | No length limit enforced client-side |
| Number | `#` | Numeric string | No range validation |
| Date | `📅` | ISO date | Rendered with a calendar picker |
| Dropdown | `▾` | One of a fixed list of choices | Requires at least one choice |
| Checkbox | `☑` | `true` / `false` | Displayed as **Yes** / **No** |
| URL | `↗` | A web address | At most 500 characters; see [URL fields](#url-fields) |
| Multi-select | `☰` | Any number of a fixed list of choices | Requires at least one choice; see [Multi-select fields](#multi-select-fields) |
| Person (1.3+) | person icon | One person on the board | See [Person fields](#person-fields) |

**Yes, but:**

- **Date:** shown in your **Date format** preference (Settings → Profile), except the browser's native date picker. The stored value and exports stay `YYYY-MM-DD`.
- **URL:** the address must start with `http://` or `https://`; a bare `example.com` gets `https://` added.

## Managing card fields (Board Settings → Card fields)

Open **Board Settings** and select **Card fields** in the sidebar's **Fields** group. Only board admins can create, edit, reorder, pin, or delete fields; everyone else sees a read-only list with a banner saying so.

**To reorder,** drag the `⋮⋮` handle, or with the keyboard: Tab to the handle, Space to pick up, arrows to move, Space to drop (Escape cancels). The order applies to the card detail panel and pinned fields on the card face.

### Adding or editing a field

Click **+ Add field**, or **✎** on a field's row, then **Save field**.

- **Field name:** required, unique on the board. **Help text** is an optional hint shown wherever the field is edited.
- **Format** (number only): see [Number formatting](#number-formatting).
- **Thresholds** (number and date only): see [Threshold marking](#threshold-marking).
- **Choices** (dropdown and multi-select): add with **+ Add choice**, reorder like fields, and set [colors](#choice-colors) with the round swatch. **Paste a list** adds one choice per line or spreadsheet cell, skipping existing ones; text left in the box is added on **Save field** or close.
- **Pin to card face:** see [Pinned fields on the card face](#pinned-fields-on-the-card-face).

!!! warning "A field's type locks once it holds a value"
    Once any card on the board, archived included, has a value for a field, the API blocks changing its type. Add a new field of the type you want, then delete the old one, which **permanently deletes all of its values**.

### Field limits

The tab header shows a count, for example `12 of 30 · 1 of 2 pinned`. At **28–29 fields** a warning shows how many are left; at **30 fields**, **+ Add field** is disabled.

### Pinned fields on the card face

Up to **2 fields per board** can be pinned, so their values show on the card face. Use **Pin to card face** in the editor, or **Pin** on the row.

- **A third pin** asks which of the 2 pinned fields to replace.
- **Unpinning** keeps the values: they stay in the card detail panel and [hover peek](#hover-peek).
- **Checks,** those a column shows included, [pin from a separate pool of 3](dimension-fields.md#dimension-chips-on-the-card-face).

### Deleting a field

Click **✕** on a field's row, or **Delete field** at the bottom left of its editor, and type the field's exact name to confirm. Any [computed value](computed-values.md) that reads the field is deleted with it. If a column requires the field, the dialog names that column: its [entry requirement](entry-requirements.md#changing-or-deleting-a-field-a-column-requires) is deleted too.

!!! danger "This cannot be undone"
    Deleting a field permanently deletes **every card's stored value for it**. To stop showing a field on the card face, unpin it instead.

<a id="viewing-fields-as-a-non-admin"></a>

## Custom fields on the card face

Pinned values render as `Field name: value` chips beside labels and checklist progress.

- **Dropdown:** a color dot, or a tinted badge for a [colored choice](#choice-colors). **Checkbox:** **Yes** or **No**.
- **URL:** the hostname as a link (for example `wiki.example.com`), with a leading `www.` dropped; hover for the full address. Clicking it opens the link in a new tab without opening the card.
- **Multi-select:** up to two picks, then `+N`.
- **Long values:** never cut on the card face: a value that does not fit moves into "+N". Hover for the full value.

**Unset pinned fields** can show a dashed "ghost" chip. **Checkbox and dropdown** ghosts show at every [card density](cards-display.md#card-density) when you can edit the card: click, or press Enter, to set the value (a cleared dropdown, **— No value —**, leaves the ghost). **Other types** show a ghost only at **Dense** density, not **Comfortable** or **Standard**.

### Quick edit from the card face

Click a checkbox chip to toggle it, or a dropdown chip to pick a value; a dotted underline marks an editable one. Members can do this only on cards they created; admins, the board owner and moderators on any card. Edit other types in the card detail panel. If a save fails, the card keeps its old value and a message says so and offers **Retry** (unless you may not change that card).

## Custom fields in the card detail panel

A collapsible **Custom fields** section (below Labels, above Weight) lists every field on the board, pinned or not, with an input matching its type. Each autosaves on change: URL and date fields on leaving the field or Enter (**Escape** in a text, number, URL or date field puts the saved value back), multi-selects on closing the list. A text, number, URL or date you typed is also saved if the card closes or you leave or hide the page first, unless it is not valid yet (a year still being typed, an incomplete address) or someone else changed the field meanwhile. If someone else changes a field while you are typing in it, your value is kept and a note says **Changed elsewhere to "…". Saving replaces it.**: leaving the field or pressing Enter saves yours, **Use theirs** takes theirs. If a change can't be saved after its field has left the screen, a message still names the field: under the card's header when you switched tab or collapsed the section first (it stays until that field's next save), and in a notification that also names the card when you closed the card first.

The section starts open if any field has a value. A board with no fields has no section; one with [field sets](swimlane-fields.md#field-sets) groups them into blocks.

### Number formatting

A number field can show a unit and fixed decimals (`$1,234.50`, `8 h`, `-$5.00`) while the value stays a plain number. Set it in the editor's **Format** block; [swimlane fields](swimlane-fields.md) have the same options.

<span class="vb-version" title="Added in 1.3">1.3+</span>

A **Preset** choice comes first:

| Preset | Options it shows | What it sets |
|---|---|---|
| **Number** | Prefix, Suffix, Decimals | Anything you type |
| **Percent** | Decimals | Suffix `%`; `25` (stored as `25`, not `0.25`) shows `25%` |
| **Currency (USD)** | *Whole dollars* or *Dollars and cents* | Prefix `$`, 0 or 2 decimals |

Switching presets never rescales stored values. A field set up before presets opens as **Number**. The API name is `number_style` (`plain`, `percent` or `currency`); see [Number format presets](../api/board-custom-fields.md#number-format-presets-since-13).

- **Prefix and Suffix:** up to 10 characters each, spaces kept.
- **Decimals:** 0–10. Set, the value is rounded to exactly that many places.
    - Empty, digits show as typed, and a value written like `+5` or `1e3` stays as entered.
    - Both add thousands separators (`33000` shows `$33,000`).
- **Typing:** a formatted number box adds separators as you type and accepts pasted `$1,234.50` or `25%`; other text is refused with a message.
    - Formats are US style, so pasting `1,5` is refused (a decimal-comma keyboard's `,` enters a decimal point).
    - Up and Down step by 1 (10 with Shift).
    - Filter boxes and the entry-requirement value box work the same.
    - Unformatted fields are never grouped while typing, so a year stays `2026`.
- **Card face:** pinned numbers of 1,000 or more are shortened to at most one decimal (`$33k`, `$1.2M`); hover for the full value. Elsewhere they show in full.
- **Negative numbers:** the minus sign precedes the prefix; a value that rounds to zero has none (`$0.00`).
- **Separators:** always US; the **Number format** profile preference does not apply, and there is no currency conversion.
- **Exports and filters stay raw:** CSV and JSON hold the stored number (JSON also lists `number_prefix`, `number_suffix`, `number_decimals` and `number_style`), and you filter on `1234.5`, not the formatted text.
- **Changing the type** away from Number clears the format.

### Exact number math

Numbers are computed with decimal arithmetic, so `0.1 + 0.2` is `0.3`, never `0.30000000000000004`. This covers the swimlane [rollup](swimlane-limits.md#swimlane-rollup), lane sort and [computed values](computed-values.md).

- **Rounding:** half away from zero at the field's Decimals (`1.005` shows `1.01`, `-2.5` at 0 places shows `-3`).
- **Averages:** up to 2 places with Decimals empty; otherwise one more than the field's, at most 2.
- **Plain forms only:** `1.50`, `+5` and `1e3` count; text such as `0x10` is left out of sums, and the rollup and lane sort also skip values such as `1e400`.
- **Lane sort value:** the number on the band during a sort shows at most 3 decimal places.
- **Very large numbers:** digits beyond 2^53 can round in computed values, though the stored value keeps every digit. Computed values also leave out magnitudes of 10^15 or more.

### Threshold marking

<span class="vb-version" title="Added in 1.3">1.3+</span>

A number or date field, on cards or on swimlanes, can mark values past a threshold, such as an over-budget spend or a close renewal. In the field editor's **Thresholds** (**Board settings → Card fields** or **Swimlane fields**), choose a direction and enter a **Warn at** value, an **Alert at** value, or both; **Off** clears them.

| Direction | Number field | Date field |
|---|---|---|
| **Above** | Marks large numbers | Reads **On or after**: marks dates far ahead |
| **Below** | Marks small numbers | Reads **On or before**: marks dates that are close or past |
| **Low or high** | Marks numbers that are too low or too high | Not available |

- **Both values:** the alert must lie beyond the warning in the chosen direction, or the editor refuses to save.
- **Boundaries count:** **Above** `5000` marks `5000`.
- **Low or high** is for number fields only. Set at least one low and one high value; a warning on either side is closer to the normal range than its alert. A stock field with low values `5` (alert) and `10` (warn) and high values `90` (warn) and `95` (alert) marks `8` and `92` as warnings and `3` as an alert, and leaves `50` alone.
- **Dates can use days from today or a fixed date,** one or the other per field: set **Compare with** to **Fixed date**. A fixed date is compared with the date in the field, not with today: **On or after** March 1, 2027 marks a card whose date is March 1, 2027 or later, and the mark stays the same as time passes.
- **Days from today** count in your profile timezone (UTC if unset): `0` is today, `3` three days ahead, `-2` two days ago. **On or before** with **Warn at** `14` and **Alert at** `0` warns two weeks ahead and alerts from the day itself.
- **Marking:** on the card face, bold text and one chevron (`›`) at warning, two (`»`) at alert, pointing left for **Below** and for the low side of **Low or high**; no red or amber, which already mean priority and urgency. The [hover peek](#hover-peek), detail panel and screen readers spell it out (`Alert: at or above $6,000`).
- **Swimlane fields:** the same mark shows on the [lane band](swimlane-fields.md#threshold-marks-on-swimlane-fields), in its details and on a phone.
- **Summary widgets:** a **lowest** or **highest** of a card field with thresholds is marked, per row and in the overall row. A total, an average or a count is never compared with a threshold.
- **Not marked:** [filter](#filtering-by-custom-fields) chips, because a chip shows what you filter for, not a value; and invalid values.
- **Changing the type** clears them.

### URL fields

A URL field holds one web address as a link. Unlike a card's single [pull / merge request link](card-links.md), a board can have several, and swimlanes can use them.

- **Entering:** leave the field or press Enter; Escape restores the saved value.
- **Rejected:** schemes other than `http://` and `https://` (such as `javascript:` or `ftp:`) show an error and are not saved. Addresses over **500 characters**, the cap for every custom field value, are rejected.
- **Opening:** use **Open link ↗** (read-only viewers see a link); it opens a new tab. A stored value that isn't a valid address shows as text.

### Multi-select fields

A multi-select holds several of a fixed list of choices, such as platforms or regions. Type to narrow the list and check choices.

The whole selection saves once, when the list closes (**Done**, Escape, Tab, a click outside, or closing the card with the list open), or when you leave or hide the page; a failed save restores the previous value. Where the field is edited behind a **Save** button (the [card summary](cards.md#card-summary), **Fill in**, a swimlane's settings), closing the list, or leaving or hiding the page, only keeps your picks in the form: nothing is saved until you press **Save**. If someone else changes the field while your list is open, both changes are kept. In the card detail panel, the open list shows their change right away, with your picks applied. Behind a **Save** button, the list keeps showing your picks, and their change is combined with yours when you press **Save**. Unchecking everything unsets the field.

With the keyboard, ↑ and ↓ move and Enter (or Space, with an empty search) toggles; the first Escape clears a search, the second closes. Picks are stored in the field's choice order, at most **500 characters** together; a longer selection is refused, not shortened.

#### Renaming or removing a choice

Renaming or removing a choice **never changes values already on cards or swimlanes**, except that [checks](dimension-fields.md#rename-a-choice) and the board's [class of service](board-column-limits.md#class-of-service-limits) field offer to update their cards when you rename a choice (1.3+). The old text still shows (without a [color](#choice-colors)) and exports, but the filter list offers only current choices. A multi-select lists such values under **No longer a choice**, checked; uncheck to drop them for good.

If a column's entry requirements use the field, removing a choice [asks before it saves](entry-requirements.md#changing-or-deleting-a-field-a-column-requires).

### Person fields

A person field names one person on the board, such as an account executive or a property manager (1.3+). Naming a person doesn't assign or notify them.

- **Who you can pick:** board admins, members, collaborators and viewers with an active account. You are listed first. Type to search by name, and use **Clear** to remove the value.
- **Where it shows:** as text, for example `AE: Priya Shah`, on the card face, the swimlane band and the hover peek. The card panel and the picker also show the person's avatar.
- **Former member:** if the person leaves the board or their account is deactivated, the field reads **Former member**. The value is kept, so the name comes back if their access does. It still counts as filled.
- **Export:** an export gives the username of a named person who has left the board or been deactivated, where the app shows **Former member**, so that an import can match them again. Only a deleted account exports as `Former member`.
- **History:** changes read like `AE: Priya Shah → Former member`.
- **Filtering and search:** see [Filtering by a person](#filtering-by-a-person). Card search and the Filter panel's field search match the shown name, never a user id. Lane [sorting](swimlane-sorting.md) is by name, A → Z or Z → A.

### Choice colors

Each dropdown or multi-select choice, on card or [swimlane fields](swimlane-fields.md), can have a color. In the field editor, click its round swatch and pick **Slate**, **Blue**, **Green**, **Amber**, **Red**, **Violet**, **Pink**, or **Teal**, or **Reset to automatic** (a small automatic dot); it saves with **Save field**.

- **Custom color <span class="vb-version" title="Added in 1.3">1.3+</span>:** **+ Custom** opens a color square, hue slider and **Hex** and **R/G/B** fields; **Apply** sets it.
- **Keyboard:** arrows move between swatches, Space or Enter picks, Escape closes the popover (from the custom panel, back to the swatches first).
- **Where it shows:** a tinted badge on the card face, swimlane band, detail panel and picker chips. Text is always shown and every color meets WCAG AA contrast in light and dark themes.
- **Color follows the text:** a renamed choice starts automatic again, and a removed one loses its color. Changing to a type other than Dropdown or Multi-select clears colors.
- **Older servers:** a server older than 1.3 refuses to import a board that uses a custom color.
- **Display only:** exports, filters and the API's `choices` list are unchanged.

A choice named **Blocked** is only a chip; cards have a built-in [blocked state](blocked-cards.md#blocked-cards-and-a-blocked-custom-field) with elapsed time and Analytics.

## Hover peek

Hovering a card for 600 ms opens the [card peek popover](cards.md#card-peek). It lists every custom field with a value: pinned ones under **Pinned fields**, the rest on their own line (prefixed **Other fields —** when the board pins any), up to 6 with `+N more`. [Checks](dimension-fields.md#dimensions-in-the-card-sheet) are not listed there: the preview counts them in a row of their own. Hover an entry for the full value and help text.

## Filtering by custom fields

The filter bar shows a control for each **pinned** field; **+ Custom fields** adds or removes others (1.3+: picking one opens it).

| Field type | Filter behavior |
|---|---|
| Text | Substring match; [operators](#filter-operators) in the Filter panel |
| Number | [Operators](#number-filter-operators) in the Filter panel |
| Date | Exact value match; [operators](#filter-operators) in the Filter panel |
| Dropdown | Multi-select of choices; [operators](#filter-operators) in the Filter panel |
| Checkbox | Multi-select of Yes / No |
| URL | Substring match on the full address; the text [operators](#filter-operators) |
| Multi-select | Multi-select list of choices; [operators](#filter-operators) in the Filter panel |
| Person | Multi-select of **Me** and people; [operators](#filter-operators) in the Filter panel |
| Check | [Filter by a check](dimension-fields.md#dimension-filters) |

- **Matching:** a never-checked checkbox counts as **No**. A multi-select matches **any** checked choice, whole values only (`web` never matches `webhooks`).
- **Operators** need 1.3 or later.
- **Combining:** choices within a field are **or**-ed (except a multi-select's **has all of**, which is **and**, and **has none of**, which excludes); different fields are **and**-ed unless [**Match filters with** is **Or**](filter-sharing.md#match-all-or-any) (1.3+).
- **Persistence:** added controls and values persist per board in your browser.

### Filter operators

<span class="vb-version" title="Added in 1.3">1.3+</span>

In the [Filter panel](filtering.md#filter-panel), each field row except checkbox and [check](dimension-fields.md#dimension-filters) has an **is** menu:

| Type | Operators | Chip reads |
|---|---|---|
| Date | **on**, **before**, **after**, **between**, **in a period**, **is empty**, **has a value** | `Launch: before 11/03/2026`, `Launch: 11/01/2026–11/30/2026`, `Launch: next 7 days` |
| Text, URL | **contains**, **is exactly**, **starts with**, **is empty**, **has a value** | `Owner: is "Bob"`, `Site: starts with "https://"` |
| Dropdown | **is any of**, **is none of**, **is empty**, **has a value** | `Tier: not Gold, Silver` |
| Multi-select | **has any of**, **has all of**, **has none of**, **is empty**, **has a value** | `Tags: all of web, api`, `Tags: none of web` |
| Person | **is any of**, **is none of**, **is empty**, **has a value** | `AE: Me, Ana Li`, `AE: not Former member` |

- **Date ranges:** **before** and **after** exclude the picked day; **between** includes both, and either may be blank. A start after the end warns and matches nothing.
- **In a period:** **overdue** (before today), **today**, **next 7 days** (today and six more, the same window as **Due this week**) or **last 30 days** (today and the 29 before), in the instance time zone. **overdue** includes cards in done columns, unlike the built-in Due date **Overdue**.
- **Text:** **is exactly** and **starts with** ignore case; **is exactly** also ignores surrounding spaces.
- **No value:** matches only **is empty**, **is none of** and **has none of**. For "empty or Gold", set **Match filters with** to **Or** across two fields, or use two saved filters.
- **Switching operators** keeps what you typed where it fits.
- **Filter bar:** its control sets the plain operator; with another in use it is read-only there (change it in the Filter panel, click it to open its editor, or remove its chip).
- **Saved filters** keep the operator. A release before 1.3 ignores it and filters nothing on that field.

### Filtering by a person

The list holds **Me**, then the board's people by name, then **Former member** when a loaded value names someone who is no longer on the board (1.3+).

- **Me** means whoever is looking. A saved filter or shared link that uses it shows each person their own cards.
- **Former member** matches every value that names no active board person.
- **Lanes:** [lane filters](lane-filters.md#lane-filters) offer the same list for swimlane person fields. **is Me** there shows only your lanes.

### Number filter operators

<span class="vb-version" title="Added in 1.3">1.3+</span>

A number row in the [Filter panel](filtering.md#filter-panel) offers **equals**, **between**, **at least**, **at most**, **is empty** and **has a value**.

- **between** is inclusive; a blank end leaves the range open, and two blanks are no filter. A minimum above the maximum warns and matches nothing; the filter is kept so you can fix it. Switching **equals** to **between** makes your number the minimum, and back.
- A card with no value matches only **is empty**. Values compare unrounded.
- Chips read `Estimate: 3–8`, `Estimate: ≥ 13`, `Estimate: ≤ 2`, `Estimate: empty` or `Estimate: has a value`.
- The filter bar's box sets **equals** only; with another operator it is read-only (change it in the Filter panel, click it to open its editor, or remove its chip).
- Saved filters keep the operator. A release before 1.3 ignores a range, **is empty** or **has a value**, but keeps the operator when it re-saves the preset, unless you edit that field's filter there, which replaces it with **equals**.

## API and real-time events

- **Field definitions:** [Custom fields API](../api/board-custom-fields.md#custom-fields-since-12)
- **Card values** (`custom_field_values`): [Cards API](../api/card-crud.md#custom-field-values-since-12)
- **Real-time updates:** [custom field events](../api/websocket-events-fields.md#custom-field-events-since-12)
- **Export and import:** [Export & Import API](../api/board-export.md#export-import), [JSON and ZIP export](../api/board-export-json.md#get-apiv1boardsidexportformatjson), [import](../api/board-import.md#post-apiv1boardsimport)
- **Swimlane fields and field sets:** [their API links](swimlane-fields.md#api-and-real-time-events)

## Limitations in this release

| Limitation | Detail |
|---|---|
| `is_required` deprecated, never enforced | Use [Entry requirements](entry-requirements.md) instead |
| No conditional coloring | A threshold never colors a value; only choices carry a [color](#choice-colors) |
| Number formatting ignores the Number format preference | Always US separators |
| Swimlane fields don't filter cards | They only [hide whole lanes](lane-filters.md#lane-filters) |
| One total in the lane band | The band shows one [rollup](swimlane-limits.md#swimlane-rollup) field |

**Yes, but:**

- **`is_required`:** not enforced anywhere in 1.x and no screen sets or shows it, though the API still accepts and returns it. An entry requirement with the *is filled* condition can warn or block per column; swimlane fields have no equivalent.
- **Totals:** define up to 8 [computed values](computed-values.md) per board (**Board settings → Swimlane values**) for totals, averages, minimums, maximums and counts per swimlane, and up to 8 [Summary widgets](computed-values.md#summary-widgets) for rollups per column, swimlane or choice.

**Extension points:** `CUSTOM_FIELD_VALIDATORS` and `SWIMLANE_CUSTOM_FIELD_VALIDATORS` let an extension add validators for card and swimlane values ([open-core boundary](../architecture/open-core-boundary-extension-points.md)).

<a id="moved-to-other-pages"></a><a id="swimlane-row-custom-fields"></a><a id="managing-swimlane-fields-board-settings-swimlane-fields"></a><a id="choosing-where-each-field-shows-band-details-hidden"></a><a id="field-visibility"></a><a id="band-fit"></a><a id="swimlane-fields-in-the-lane-band"></a><a id="hiding-field-names-on-row-chips"></a><a id="editing-values-edit-swimlane-modal"></a><a id="field-sets-13"></a><a id="field-sets"></a><a id="managing-field-sets-board-settings-field-sets"></a><a id="field-sets-on-the-card"></a><a id="dimension-fields-13"></a><a id="make-a-field-a-dimension"></a><a id="turn-a-dimension-off"></a><a id="dimension-filters"></a><a id="dimension-chips-on-the-card-face"></a><a id="dimension-plans-owner-next-action-target-date"></a><a id="dimensions-in-the-card-sheet"></a>
