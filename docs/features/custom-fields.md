# Track your own fields on cards and swimlanes

<a id="custom-fields"></a>

<span class="vb-version" title="Added in 1.2">1.2+</span>

Board admins define typed fields in **Board Settings → Card fields**, and everyone then fills them in on the card.

**Why it matters:** A label is an untyped tag; a custom field is a named key with a type. Use fields for what the built-in card fields don't cover: sprint, budget, region, array type, anything.

**The big picture:** this page covers card fields. Two related pages cover the rest:

- [Swimlane fields and field sets](swimlane-fields.md): typed fields on rows, and named groups of card fields. Card fields and swimlane fields are separate per-board schemas: both may define a field with the same name, and they are never merged or compared.
- [Dimension fields](dimension-fields.md): a dropdown whose choices count as open, done or not applicable.

**By the numbers:** up to **30 card fields**, with up to **2 of them pinned** to the card face. Dimensions pin from [their own pool of 3](dimension-fields.md#dimension-chips-on-the-card-face).

**Yes, but:** `is_required` is deprecated and never enforced (use [Entry requirements](entry-requirements.md) to require a value), and a checkbox filter has no operator menu (1.3+: every other type has one). See [Limitations in this release](#limitations-in-this-release).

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

**Yes, but:**

- **Date:** cards, the editor, filter chips and swimlane row fields use your **Date format** preference (Settings → Profile). The browser's native date picker keeps its own locale, and the stored value and exports stay `YYYY-MM-DD`.
- **URL:** the address must start with `http://` or `https://`; a bare `example.com` gets `https://` added for you.

## Managing card fields (Board Settings → Card fields)

Open **Board Settings** and select **Card fields** in the sidebar's **Fields** group, next to **Swimlane fields**. The sidebar groups the sections under Board, Fields, Access, Integrations and Data (*since 1.3*). Only board admins can create, edit, reorder, pin, or delete fields.

The tab lists every field in display order with its type glyph, name, type label, and pin state. Hover a row for **✎ Edit** and **✕ Delete**.

**To reorder,** drag the `⋮⋮` handle. With the keyboard, Tab to the handle, press Space to pick the field up, press the arrow keys to move it past its neighbors, and press Space to drop it (Escape cancels). That order is the order in the card detail panel and, for pinned fields, on the card face.

### Adding or editing a field

Click **+ Add field**, or **✎** on a field, to open the inline editor. Click **Save field** to commit, or **Cancel** to discard.

- **Field name:** required, unique on the board.
- **Type:** one of the seven types, chosen from a row of buttons.
- **Help text:** optional hint shown next to the input wherever the field is edited.
- **Format** (number only): optional **Prefix**, **Suffix**, and **Decimals**; see [Number formatting](#number-formatting).
- **Thresholds** (number and date only): **Off**, **Above** or **Below** (**On or after** or **On or before** for dates), with a **Warn at** and an **Alert at** value; see [Threshold marking](#threshold-marking).
- **Choices** (dropdown and multi-select): add rows with **+ Add choice**. The round swatch in front of each choice sets its color; see [Choice colors](#choice-colors).
    - **Reorder** by dragging the `⋮⋮` handle, or with the keyboard: Tab to the handle, Space to pick the choice up, the arrow keys to move it, Space to drop it, Escape to cancel without closing Board Settings.
    - **Paste a list** bulk-adds from a block of text in one step. Each line becomes a choice, and so does each cell of a row copied from a spreadsheet. Choices already in the list are skipped, and **Add N choices** counts only the new ones.
    - **Leftover text:** text still in the paste box is added when you click **Save field**, and closing the box adds it to the choices too.
- **Pin to card face:** toggle to show this field's value on the card face; see [Pinned fields on the card face](#pinned-fields-on-the-card-face).

!!! warning "A field's type locks once it holds a value"
    Once any card on the board has a stored value for a field, archived cards included, the API blocks changing that field's type. The editor disables the other type buttons and explains why: add a new field of the type you want, then delete the old one. **Deleting a field permanently deletes all of its values.** They can't be recovered. A brand-new, unsaved field has no values yet, so its type can be changed freely.

    To delete a field from its editor, click **Delete field** at the bottom left. It opens the same type-the-name confirmation as the ✕ on the field's row. Only admins can edit or delete fields.

### Field limits

The tab header shows a running count, for example `12 of 30 · 1 of 2 pinned`.

- At **28–29 fields**, a warning line shows how many fields are left before **+ Add field** locks out.
- At **30 fields**, **+ Add field** is disabled with an inline explanation. Delete a field to make room.

### Pinned fields on the card face

Up to **2 fields per board** can be pinned, so their values show on the card face without opening the card. Toggle **Pin to card face** in the field editor, or click **Pin** on a field's row.

- **A third pin** opens a swap prompt naming the 2 pinned fields; pick which to replace.
- **Unpinning** doesn't delete data: unpinned values stay visible in the card detail panel and in the [hover peek](#hover-peek).
- **Dimension fields,** tracks included, pin from a separate pool of 3 and never take one of these 2 slots. The **Pin to card face** switch in the field editor stays off for an unpinned dimension; see [Dimension chips on the card face](dimension-fields.md#dimension-chips-on-the-card-face).

### Deleting a field

Click **✕** on a field's row, or open the field's editor and click **Delete field**. Deleting removes the field definition **and every card's stored value for it**. To confirm, type the field's exact name into the dialog. Any [computed value](computed-values.md) that reads the field is deleted with it.

!!! danger "This cannot be undone"
    There is no way to recover a deleted field's values. If you only want to stop showing a field on the card face, unpin it instead of deleting it.

### Viewing fields as a non-admin

Members, collaborators, and viewers see a read-only list of the board's fields (name, type, and pin status), with a banner explaining that only board admins can add or edit fields.

## Custom fields on the card face

Pinned values render as small bordered chips, as `Field name: value`, in the card's metadata row alongside labels and checklist progress.

- **Dropdown:** a small color dot before the value, or a tinted badge if an admin gave the choice a color (see [Choice colors](#choice-colors)).
- **Checkbox:** **Yes** or **No**.
- **URL:** just the site's hostname (for example `wiki.example.com`) as a link.
- **Multi-select:** up to two picks as small chips, with a `+N` marker for the rest (hover it to see them all).
- **Long values:** a pinned value is never cut on the card face: when it does not fit, the field moves into the "+N" after the chips (hover it for the full value). Elsewhere, long values are truncated with an ellipsis; hover the chip for the full value.

**Unset pinned fields:** a pinned field with no value can show as a dashed "ghost" chip (the field name and a dash):

- **Checkbox and dropdown** fields show the ghost at every [card density](cards.md#card-density) when you can edit the card. Click it, or focus it and press Enter, to set the value from the card. Clearing a pinned dropdown with **— No value —** leaves its ghost on the card, so you can pick a value again without opening the card.
- **Other types** (text, number, date, URL, multi-select) show the ghost only at **Dense** density. At **Comfortable** and **Standard** they stay hidden until they have a value, because they are set from the card detail, not the card face.

*Changed in 1.3:* an unset checkbox or dropdown keeps its ghost chip at Comfortable and Standard density.

### Quick edit from the card face

Checkbox and dropdown chips are editable without opening the card. Click a checkbox chip to toggle it; click a dropdown chip to pick a value from a popover. A dotted underline under the value marks it editable, always visible rather than only on hover.

Members can change values only on cards they created; admins, the board owner and moderators can change them on any card.

Edit text, number, date, URL, and multi-select fields in the card detail panel. Clicking a URL chip's hostname opens the link in a new tab without opening the card.

## Custom fields in the card detail panel

A collapsible **Custom fields** section (below Labels, above Weight) lists every field on the board, not just pinned ones, each with its own typed input:

- **Text:** plain text input.
- **Number:** numeric input.
- **Date:** calendar picker.
- **Dropdown:** select from the field's choices.
- **Checkbox:** toggle.
- **URL:** web address input; saves when you leave the field or press Enter (see [URL fields](#url-fields)).
- **Multi-select:** a multi-select list of choices; saves when you close it (see [Multi-select fields](#multi-select-fields)).

Each field autosaves on change. The section starts open if any field already has a value on the card, otherwise collapsed. A board with no custom fields has no section. A board with [field sets](swimlane-fields.md#field-sets) groups the fields into blocks instead.

### Number formatting

A number field can show a unit and fixed decimals (`$1,234.50`, `8 h`, `-$5.00`) while the value stays a plain number. Set it in the field editor's **Format** block, which appears only for the **Number** type. [Swimlane fields](swimlane-fields.md) have the same options.

<span class="vb-version" title="Added in 1.3">1.3+</span> The Format block starts with a **Preset** choice:

| Preset | Options it shows | What it sets |
|---|---|---|
| **Number** | Prefix, Suffix, Decimals | Anything you type, as below |
| **Percent** | Decimals | Suffix `%`, no prefix. Type the percent itself: `25` shows `25%` |
| **Currency (USD)** | **Amounts**: *Whole dollars* or *Dollars and cents* | Prefix `$`, no suffix, 0 or 2 decimals (`$1,235` or `$1,234.50`) |

- **Values are never rescaled.** A percent field stores `25` for 25%, not `0.25`, and switching a field between presets changes only how values look; every stored value stays exactly as typed.
- **Older fields:** a field set up before presets existed opens as **Number**, including one you gave a `%` suffix by hand. It keeps working exactly as before; choose **Percent** if you want the preset.
- **API:** the preset is the definition's `number_style` (`plain`, `percent` or `currency`). See [Number format presets](../api/boards.md#number-format-presets-since-13) for the rules a non-plain preset must follow.

The Number preset's options:

| Option | What it does | Default |
|---|---|---|
| **Prefix** | Text before the number, e.g. `$` | none |
| **Suffix** | Text after the number, e.g. ` h` or ` USD` | none |
| **Decimals** | Exactly this many decimal places, 0–10 | empty (as typed) |

**Yes, but:**

- **Prefix and Suffix:** up to 10 characters each; spaces are kept, so `$ ` shows `$ 5`.
- **Decimals set:** the value is rounded as needed and gets thousands separators (`1,234.50`).
- **Decimals empty:** the digits show as typed, with thousands separators added (`33000` shows `$33,000`, `1234.5` shows `$1,234.5`; *changed in 1.3*). A value written another way stays as entered (`+5` shows `$+5`, `1e3` shows `$1e3`).

A **Preview** line shows how `1234.5` will look. A decimals value outside 0–10 shows *Enter 0 to 10.* and blocks saving until fixed.

- **Display only:** formatting changes how a value **looks** on the card face, in the card detail panel, in the hover peek, on swimlane row chips, and in the filter bar's active-filter chip. The stored value never changes: it stays the plain number, and the prefix and suffix sit beside the box as non-editable labels.
- **Typing:** in a number field with a prefix, suffix, set decimals or a format preset, the box adds thousands separators as you type (`1,234,567`). Pasting `$1,234.50` or `25%` keeps the number; other text is refused with a short message (the compact filter boxes outline the box in red instead). Number formats are US style: `.` is the decimal point and `,` separates thousands, so pasting `1,5` is refused. If your keyboard types a decimal comma, typing `,` enters a decimal point. The Up and Down arrow keys step by 1 (10 with Shift). The number filter boxes and the entry-requirement value box work the same way. A field with no format option is never grouped while typing, so a year stays `2026`.
- **Short form on the card face:** a pinned number of 1,000 or more shows with at most one decimal (`$33k`, `$1.2M`). Hover the chip for the full value (`Deal value: $33,000`); every other place shows it in full. A number field with no format option set shows as typed everywhere except the sorted lane value on a band, which is always grouped.
- **Narrow chips:** only the field name shortens to make room. The number stays whole unless it alone is wider than the chip (a long prefix or suffix with many decimals), and then it ends in an ellipsis.
- **Negative numbers:** the minus sign goes before the prefix (`-$5.00`, not `$-5.00`). A negative value that rounds to zero shows without a sign (`$0.00`).
- **Separators:** grouping and the decimal point use US conventions (`1,234.50`) for every viewer. The **Number format** preference in your profile settings does not apply to custom field values. There is no currency model or conversion: `$` is just text.
- **Exports stay raw:** CSV and JSON exports contain the stored number (`1234.5`). The JSON export also lists each field's `number_prefix`, `number_suffix`, `number_decimals` and `number_style`, so a consumer can apply the format itself.
- **Filtering uses the raw number:** type `1234.5` in the filter bar, not the formatted text.
- **Changing the type:** switching a field away from Number clears its format options and resets the preset to Number.

### Exact number math

Every number the board shows is computed with decimal arithmetic, not floating point, so a total never shows noise such as `0.30000000000000004`. This covers the swimlane [rollup](swimlanes.md#swimlane-rollup), [computed values](computed-values.md), the settings preview and the sorted value on a swimlane band.

- **Sums:** `0.1 + 0.2` is `0.3`; with Decimals set to 2 it shows `0.30`. Values stored as `1.50`, `+5` or `1e3` add as the numbers they are.
- **Rounding:** half away from zero at the field's Decimals: `1.005` shows `1.01` and `-2.5` at 0 places shows `-3`. A value that rounds to zero has no sign (`-0.004` shows `0.00`).
- **Averages:** with Decimals empty, an average shows up to 2 places; with Decimals set, it shows one more place than the field, at most 2. The average is rounded once, at display, from the exact value.
- **Very large numbers:** digits beyond 2^53 (about 9 quadrillion) are no longer rounded in a single value shown with Decimals set, in the swimlane rollup, or in the lane sort and its sorted value. [Computed values](computed-values.md) are the exception: the server returns them as a JSON number and the settings preview adds them as a browser number, so a total beyond 2^53 can still show rounded digits there (ten values of `900719925474099.3` show `9007199254740992`). The stored value always keeps every digit.
- **Plain forms only:** a number counts when it is a plain decimal (`1.50`, `+5`, `1e3`). Text such as `0x10` is shown as typed and is left out of sums. The swimlane rollup and the lane sort add any size of number and leave out only a value beyond the browser's number range (such as `1e400`), as before. Computed values leave out values outside the server's range (magnitude 10^15 or more, or a nonzero value under 10^-30), as the server does.
- **Sorted lane value:** the value on a swimlane band while a lane sort is on is summed exactly and still shows at most 3 decimal places, but is now always grouped in US format (`1,234.5`) instead of the browser's locale.
- **No server change:** the API returns the same computed values as before; only how the client adds and rounds them changed.

### Threshold marking

<span class="vb-version" title="Added in 1.3">1.3+</span>

A number or date card field can mark values that cross a threshold, so a card whose spend is over budget or whose renewal is close stands out without opening it.

- **Set it up** in Board settings → Card fields → the field → **Thresholds**: choose a direction, then enter a **Warn at** value, an **Alert at** value, or both.

| Direction | Number field | Date field |
|---|---|---|
| **Above** | Marks large numbers | Reads **On or after**: marks dates far ahead |
| **Below** | Marks small numbers | Reads **On or before**: marks dates that are close or past |

- **Both values:** the alert must lie beyond the warning in the chosen direction. The editor refuses to save an invalid combination and says why. **Off** clears them.
- **Boundaries count.** A value exactly at a threshold is marked: **Above** `5000` marks `5000`.
- **Dates use days from today,** in your own timezone, the same "today" as due dates (your profile timezone, or UTC if you have not set one). `0` is today, `3` is three days from now and `-2` is two days ago. So **On or before** with **Warn at** `14` and **Alert at** `0` warns two weeks ahead and alerts on the day and after.
- **On the card face** a marked value gets bold text and a chevron: one chevron (`›`) at warning, two (`»`) at alert, pointing left for a **Below** threshold. There is no red or amber, because those colors already mean priority and urgency on a card.
- **In words:** the [hover peek](#hover-peek) and the card detail panel spell it out, for example `Alert: at or above $6,000` or `Warning: 3 days from today or earlier`. On a touch screen, tap the card to see them. Screen readers hear, for example, "Spend: $6,100, Alert: at or above $6,000". The settings block shows the same legend.
- **Card fields only.** Swimlane fields, filter chips and the Summary view do not show threshold marks in this release. A value that is not a valid number or date is never marked.
- **Changing the type clears them,** as it does the number format.

### URL fields

A URL field holds one web address (a runbook, a design file, a CRM record) as a clickable link. Unlike a card's single [pull / merge request link](card-links.md), a board can have several URL fields, and they work on swimlanes too.

- **Entering a value:** type or paste the address and leave the field (or press Enter). Without a scheme, `https://` is added, so `example.com` saves as `https://example.com`. Escape puts back the last saved value.
- **Rejected schemes:** only `http://` and `https://` are accepted. Anything else (for example `javascript:` or `ftp:`) shows an inline error under the input and is **not** saved, and your typed text stays in the box so you can fix it.
- **Length:** at most **500 characters**, the same cap as every other custom field value. Longer addresses are rejected rather than shortened.
- **Opening the link:** an editable URL field has an **Open link ↗** line. Read-only viewers see the full address as a link. Pinned chips on the card face and in the swimlane band show just the hostname (a leading `www.` dropped); hover for the full address.
- **Links always open in a new tab,** and only `http://`/`https://` values are ever rendered as links. A stored value that isn't a valid web address shows as plain text.

### Multi-select fields

A multi-select field holds **several** of a fixed list of choices at once (platforms, teams, affected regions), where a dropdown holds exactly one.

- **Picking values:** click the field to open a multi-select list. Type to narrow it, then check or uncheck as many choices as you like; the footer shows how many are selected.
- **Saving:** nothing saves while the list is open. Closing it (**Done**, Escape, Tab, or a click outside) saves the whole selection once.
- **Keyboard:** ↑ and ↓ move through the list, Enter (or Space, while the search box is empty) checks or unchecks the highlighted choice, and typing filters. With a search typed, the first Escape clears the search and the second closes the list.
- **Order:** selected values are always stored and shown in the order of the field's choices, whatever order you picked them in.
- **Clearing:** uncheck everything and close the list; the field becomes unset.
- **If the save fails,** the field returns to its previous value and a message names the field: *Couldn't save Platforms. Try again.*
- **Length:** all of a card's picks together can be at most **500 characters**, measured on the stored form. A selection over the cap is refused, not shortened.

#### Renaming or removing a choice

Renaming or removing a choice on a dropdown or multi-select field **never changes values already on cards or swimlanes**. A card that held the old choice keeps it as text:

- it still shows on the card, in the same neutral style as every other value, with no [choice color](#choice-colors);
- it still appears in exports;
- it matches nothing in the filter bar's choice list, which offers only current choices.

In a multi-select list these leftover values are listed under **No longer a choice**, checked. Keep them while you change other picks, or uncheck them to drop them. Once dropped, a value that is no longer a choice can't be picked again.

### Choice colors

<span class="vb-version" title="Added in 1.2">1.2+</span>

Each choice on a dropdown or multi-select field can have its own color, so a value like **High** stands out. Colors work the same on card fields and [swimlane fields](swimlane-fields.md).

A choice named **Blocked**, in any color, is only a chip. Cards have a built-in [blocked state](blocked-cards.md#blocked-cards-and-a-blocked-custom-field) with its own glyph, elapsed time and Analytics, and that page explains when to switch.

- **Setting a color:** in the field editor, click the round swatch in front of a choice and pick one of eight colors: **Slate**, **Blue**, **Green**, **Amber**, **Red**, **Violet**, **Pink**, or **Teal**. **Reset to automatic** removes it. The color saves when you click **Save field**.
- **Custom color** <span class="vb-version" title="Added in 1.3">1.3+</span>**:** **+ Custom**, under the eight colors, opens a color square and hue slider with **Hex** and **R/G/B** fields, to match a brand or team color exactly. **Apply** sets it; **Cancel** or Escape goes back without a change. The swatch shows the color, and **+ Custom** reads **Custom** with a small dot of it. Visiban picks a text and tint that stay readable in both light and dark themes.
- **Automatic:** a choice with no color keeps the small automatic color dot. In the editor its swatch is an empty dashed circle labelled *Automatic*.
- **Where it shows:** a colored choice renders as a tinted badge, inside the field's usual chip, on the card face, in the swimlane band, in the card detail panel and on the multi-select picker's selected chips. The list of options you pick from is unchanged.
- **Accessibility:** the choice's text is always shown, so color is never the only way to read it, and every color, custom ones included, meets WCAG AA contrast in both light and dark themes.
- **Renaming or removing a choice resets its color:** the color belongs to the choice's text, so a renamed choice starts *Automatic* again and a removed choice's color is deleted. Values still stored under the old text (see [Renaming or removing a choice](#renaming-or-removing-a-choice)) render neutral.
- **Changing the type:** switching a field away from Dropdown or Multi-select clears its colors. Switching between those two keeps them.
- **Keyboard:** in the color popover, the arrow keys move between swatches, Space or Enter picks one, and Escape closes just the popover (not Board Settings), as does tabbing out of it. **+ Custom** and **Reset to automatic** are the next Tab stops after the swatches. In the custom panel, Escape returns to the eight colors first; a second Escape closes the popover.
- **Moving boards between servers:** a board exported with a custom choice color cannot be imported into a Visiban server older than 1.3. That server refuses the whole import, so upgrade it first. Exports from older versions import normally.
- **Display only:** exports, filters and the API's `choices` list are unchanged.

## Hover peek

Hovering a card for 600 ms opens the [card peek popover](cards.md#card-peek). Beside weight, links and files, and last-moved information, it lists every **non-pinned** custom field value that has data, so a value is never hidden for want of a pin.

- **Own line:** non-pinned fields only. Pinned fields are listed in full as `Name: value` in the peek's **Pinned fields** list, since the card face may drop a pinned value that does not fit into +N.
- **"Other fields —" prefix:** when the board pins at least one field, the line starts with **Other fields —**. A card showing `SA: Glenda` on its face peeks as `Other fields — AE: Bob`.
- **Hover an entry** to see the full value plus the field's help text, if set. Help text on a short-named field (for example `SA` → "Solutions Architect") tells everyone what the abbreviation means.
- **Cap:** 6 entries; a `+N more` marker summarizes the rest, and hovering it lists the hidden fields' names.

## Filtering by custom fields

The filter bar shows one control per **pinned** custom field by default. Click **+ Custom fields** to add or remove controls for any other field on the board. (1.3+) Picking one field there closes the menu and puts you straight into its new control: a text, number or date box takes focus, a dropdown opens. Each text, number and date control shows the field's name in front of it, so several open controls can be told apart.

| Field type | Filter behavior |
|---|---|
| Text | Substring match; 1.3+ [operators](#filter-operators) in the Filter panel |
| Number | [Operators](#number-filter-operators) in the Filter panel |
| Date | Exact value match; 1.3+ [operators](#filter-operators) in the Filter panel |
| Dropdown | Multi-select of choices; 1.3+ [operators](#filter-operators) in the Filter panel |
| Checkbox | Multi-select of Yes / No |
| URL | Substring match on the full address; 1.3+ the text [operators](#filter-operators) |
| Multi-select | Multi-select list of choices; 1.3+ [operators](#filter-operators) in the Filter panel |
| Dimension | [Dimension filters](dimension-fields.md#dimension-filters) |

**Yes, but:**

- **Checkbox:** a card that was never checked counts as **No**.
- **Multi-select:** a card matches if it holds **any** of the checked choices. Only whole values match: checking `web` matches a card holding `web`, never one holding only `webhooks`.
- **Combining:** within one field the checked choices are **or**-ed (a multi-select's **has all of** and **has none of** change that, see below); different fields, and every other filter, are **and**-ed unless the Filter panel's **Match filters with** is set to **Or** (1.3+, see [Match all or any](filtering.md#match-all-or-any)).
- **Persistence:** the controls you added with **+ Custom fields**, and their values, persist per board in your browser with the rest of the filter bar state.

### Filter operators

<span class="vb-version" title="Added in 1.3">1.3+</span>

In the [Filter panel](filtering.md#filter-panel) (under **Advanced**, or the editor that opens at a chip), a date, text, URL, dropdown or multi-select field's row has an **is** menu above its inputs, like a [number field's](#number-filter-operators). A checkbox has none: a card that was never checked is **No**, so "empty" would mean nothing. [Dimension fields](dimension-fields.md#dimension-filters) keep their own Resolution, Unassigned and Stale filters instead.

| Type | Operators | Chip reads |
|---|---|---|
| Date | **on**, **before**, **after**, **between**, **in a period**, **is empty**, **has a value** | `Launch: before 11/03/2026`, `Launch: 11/01/2026–11/30/2026`, `Launch: next 7 days` |
| Text, URL | **contains**, **is exactly**, **starts with**, **is empty**, **has a value** | `Owner: is "Bob"`, `Site: starts with "https://"` |
| Dropdown | **is any of**, **is none of**, **is empty**, **has a value** | `Tier: not Gold, Silver` |
| Multi-select | **has any of**, **has all of**, **has none of**, **is empty**, **has a value** | `Tags: all of web, api`, `Tags: none of web` |

- **Date: before** and **after** leave out the day you pick; **between** includes both days, and either one can be left blank (`from 11/01/2026`, `until 11/30/2026`). Dates show in your own date format. A start date after the end date shows a warning and matches no cards.
- **Date: in a period** offers **overdue** (before today), **today**, **next 7 days** (today and the six days after it, the same window as the Due date filter's **Due this week**) and **last 30 days** (today and the 29 days before it). Today is the board's day in the instance time zone. A custom date field has no "done" notion, so **overdue** includes cards in done columns, unlike the built-in Due date **Overdue**.
- **Text: is exactly** and **starts with** ignore upper and lower case, like **contains**; **is exactly** also ignores spaces at either end.
- **Dropdown: is none of** matches a card with no value (it holds none of them), and so does a multi-select's **has none of**. **is empty** and the specific choices are separate operators: to see "empty or Gold", use **Match filters with: Or** across two fields, or two saved filters.
- A card with no value for the field matches only **is empty**, **is none of** and **has none of**.
- Switching operators keeps what you typed or checked where it fits (an **on** date becomes the **before** date, checked choices move to **is none of**).
- The filter bar's own control sets the plain operator (**on**, **contains**, **is any of**, **has any of**). While another operator is in use it shows that filter read-only, in the chip's words; change it in the Filter panel, click it to open that filter's editor, or remove its chip.
- Saved filters keep the operator.

**Yes, but:** a Visiban release before 1.3 ignores these operators (it shows no filter on that field), the same as for a number range.

### Number filter operators

<span class="vb-version" title="Added in 1.3">1.3+</span>

In the [Filter panel](filtering.md#filter-panel) (under **Advanced**), a number field's row has an **is** menu above its input: **equals**, **between**, **at least**, **at most**, **is empty** and **has a value**. Use it for filters like "Estimate 3–8" or "Estimate ≥ 13".

- **between** takes a minimum and a maximum, both inclusive. Leave either one blank for an open range; **at least** and **at most** are the same filter with one bound. With both blank it is not a filter and shows no chip.
- A card with no value for the field never matches **equals**, **between**, **at least** or **at most**; only **is empty** matches it.
- Values compare as numbers, unrounded: the field's decimal places only set the input's step. Type the raw number, not the formatted text.
- A minimum greater than the maximum shows a warning and matches no cards; the filter is kept so you can fix it.
- Chips show the operator: `Estimate: 3–8`, `Estimate: ≥ 13`, `Estimate: ≤ 2`, `Estimate: empty`, `Estimate: has a value`.
- Switching operators keeps what you typed where it fits: an **equals** value becomes the **between** minimum, and back.
- The filter bar's own number box sets **equals** only. While another operator is in use it shows that filter read-only (for example `3–8`); change it in the Filter panel, click it to open that filter's editor, or remove its chip.
- Saved filters keep the operator.

**Yes, but:** a Visiban release before 1.3 ignores a range, **is empty** or **has a value** filter (it shows no filter on that field). It keeps the operator when it re-saves the preset, unless you edit that field's filter there, which replaces it with a plain **equals** one.

## API and real-time events

This page covers the UI. For the wire format:

- **Field definitions** (create, edit, delete, reorder, number format, choice colors, thresholds): [Custom fields API](../api/boards.md#custom-fields-since-12)
- **Card values** (`custom_field_values`): [Cards API](../api/cards.md)
- **Real-time updates:** [custom field events](../api/websockets.md#custom-field-events-since-12)
- **Export and import:** [Export & Import API](../api/boards.md#export-import)
- **Swimlane fields and field sets:** [their API links](swimlane-fields.md#api-and-real-time-events)

## Limitations in this release

| Limitation | Detail |
|---|---|
| `is_required` deprecated, never enforced | A field marked required can still be left blank. Use [Entry requirements](entry-requirements.md) instead |
| No conditional coloring | A threshold never colors a value |
| No date range filtering | Date filters match an exact value only |
| Number formatting ignores the Number format preference | Formatted numbers always use US separators (`1,234.50`) |
| Swimlane fields don't filter cards | They only hide whole lanes |
| One total in the lane band | The band shows one [rollup](swimlanes.md#swimlane-rollup) field. More totals, averages and counts are [computed values](computed-values.md), defined in Board settings |

**Yes, but:**

- **`is_required`:** deprecated (#1433) and never enforced in 1.x, on card fields or swimlane fields; no screen sets or shows it. The API still accepts and returns it so existing scripts keep working. To require a card field before a card enters a column, add an [entry requirement](entry-requirements.md) with the *is filled* condition, which can warn or block per column. Swimlane fields have no equivalent.
- **Coloring:** only dropdown and multi-select choices carry a color, a fixed one per choice; see [Choice colors](#choice-colors).
- **Swimlane fields:** see [Lane filters](filtering.md#lane-filters).
- **Totals:** for totals, averages, minimums, maximums and counts of number fields per swimlane, up to 8 per board, define [computed values](computed-values.md) in **Board settings → Swimlane values**. Rollups per column, per swimlane or per dropdown choice are [Summary widgets](computed-values.md#summary-widgets) (up to 8 more per board), which the Summary tab shows above its swimlane table.

**Extension points:** `CUSTOM_FIELD_VALIDATORS` lets an extension register additional per-type validators for card values, and `SWIMLANE_CUSTOM_FIELD_VALIDATORS` does the same for swimlane values. See the [open-core boundary](../architecture/open-core-boundary.md).

## Moved to other pages

- <a id="swimlane-row-custom-fields"></a>[Swimlane (row) custom fields](swimlane-fields.md#swimlane-row-custom-fields)
- <a id="managing-swimlane-fields-board-settings-swimlane-fields"></a>[Managing swimlane fields](swimlane-fields.md#managing-swimlane-fields-board-settings-swimlane-fields)
- <a id="choosing-where-each-field-shows-band-details-hidden"></a><a id="field-visibility"></a>[Choosing where each field shows](swimlane-fields.md#field-visibility)
- <a id="band-fit"></a>[How many Band fields fit](swimlane-fields.md#band-fit)
- <a id="swimlane-fields-in-the-lane-band"></a>[Swimlane fields in the lane band](swimlane-fields.md#swimlane-fields-in-the-lane-band)
- <a id="hiding-field-names-on-row-chips"></a>[Hiding field names on row chips](swimlane-fields.md#hiding-field-names-on-row-chips)
- <a id="editing-values-edit-swimlane-modal"></a>[Editing values in the Edit Swimlane modal](swimlane-fields.md#editing-values-edit-swimlane-modal)
- <a id="field-sets-13"></a><a id="field-sets"></a>[Field sets](swimlane-fields.md#field-sets)
- <a id="managing-field-sets-board-settings-field-sets"></a>[Managing field sets](swimlane-fields.md#managing-field-sets-board-settings-field-sets)
- <a id="field-sets-on-the-card"></a>[Field sets on the card](swimlane-fields.md#field-sets-on-the-card)
- <a id="dimension-fields-13"></a>[Dimension fields](dimension-fields.md#dimension-fields-13)
- <a id="make-a-field-a-dimension"></a>[Make a field a dimension](dimension-fields.md#make-a-field-a-dimension)
- <a id="turn-a-dimension-off"></a>[Turn a dimension off](dimension-fields.md#turn-a-dimension-off)
- <a id="dimension-filters"></a>[Dimension filters](dimension-fields.md#dimension-filters)
- <a id="dimension-chips-on-the-card-face"></a>[Dimension chips on the card face](dimension-fields.md#dimension-chips-on-the-card-face)
- <a id="dimension-plans-owner-next-action-target-date"></a>[Dimension plans](dimension-fields.md#dimension-plans-owner-next-action-target-date)
- <a id="dimensions-in-the-card-sheet"></a>[Dimensions in the card sheet](dimension-fields.md#dimensions-in-the-card-sheet)
