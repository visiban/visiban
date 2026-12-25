# Combine, save and share filters

Choose whether cards match all or any filters, save the set, and share it in a link.

**Why it matters:** a view you built once can be reused or handed to a teammate.

## Saved filters

Go deeper: [Save a filter once, reuse it in one click](saved-filters.md).

Save the current filter combination under a name and restore it later in one click. Saved filters are stored server-side, so they persist across devices and browsers.

**Saving a filter:**

1. Set your desired filters in the filter bar.
2. Click the **Saved** dropdown (to the right of the filter controls).
3. Click **Save current filters**, enter a name, and confirm.

**Loading:** saved filters are one-click **tab pills** above the filter bar; the active one is highlighted. Manage them (save, rename, delete) in the **Saved** dropdown.

**Deleting:** hover over a saved filter in the dropdown and click the delete icon. Deletion is permanent.

Saved filters are private to each user; other board members cannot see or modify yours. Any board member, including viewers, can create, load, and delete their own saved filters.

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/api/v1/boards/{id}/saved-filters/` | List saved filters for the current user |
| `POST` | `/api/v1/boards/{id}/saved-filters/` | Save a new filter preset |
| `DELETE` | `/api/v1/boards/{id}/saved-filters/{filter_id}/` | Delete a saved filter |

## Match all or any

<span class="vb-version" title="Added in 1.3">1.3+</span>

By default a card must match **every** active filter. Once two or more are active, the Filter panel's **Advanced** section shows **Match filters with: And / Or**. Pick **Or** to show cards that match **any** of them: "AE: Bob" or "SA: Glenda", not only cards with both.

- Each filter counts once: one custom field, Assignee, Label, Priority, Due date (a preset and a Custom range are one filter), Blocked, Planned, Entry requirements, Sub-column, Column checks, Parent and Parent lane. Within one filter **Match** changes nothing: two checked labels need both unless the Label filter is set to **Any** (see [Labels: all or any](#labels-all-or-any)), and two checked assignees need either (a card has one assignee, so "all of" two people could never match).
- **Search and lane filters always narrow.** Search text keeps only cards that match it, and lane filter rules keep hiding lanes, whatever **Match** says.
- A custom-field filter set to an operator or a check's Resolution, Unassigned or Stale shows in the toolbar as a summary button. Click it to open that filter's editor (the Filters sheet on a phone).
- While **Or** applies, the filter bar shows a **Matching any** chip first, so the board never looks like an ordinary all-filters view. Remove the chip (its **×**) to go back to **And**, or click the chip itself to open the Filter panel on the **And / Or** switch (it opens **Advanced** for you). With fewer than two filters the setting has no effect, and neither the switch nor the chip shows.
- **Clear all** resets it to **And**. It is kept with the board's filters in your browser and in saved filters, and travels in the page address as `?f_join=or` (**And**, the default, adds nothing). A saved filter from before 1.3 is **And**.

### Labels: all or any

<span class="vb-version" title="Added in 1.3">1.3+</span>

On a board with two or more labels, the Label filter's editor in the Filter panel shows **Match labels: All / Any**, the same switch as **Match filters with**, within one filter. It applies once two or more labels are checked (until then it says "applies with 2+ labels").

- **All** (the default) shows cards carrying every checked label; **Any** shows cards carrying at least one.
- While **Any** applies, the Label row reads **Any of** before the label names, and the filter bar shows an **Any of these labels** chip ahead of the label chips: select it to open the Label editor, or remove it to go back to **All**.

- It combines with **Match filters with**: Label (any of Bug, UI) **And** Priority urgent shows urgent cards with Bug or UI.
- **Clear all**, or removing the Label filter, resets it to **All**. It is kept in your browser and in saved filters, and travels in the page address as `?f_label_join=or` (**All**, the default, adds nothing). A saved filter from before it existed is **All**, so it returns the same cards as before.

## URL-serialized filter state

<span class="vb-version" title="Added in 1.1">1.1+</span>

Active filters are serialized into the page URL as query parameters, so filter combinations can be bookmarked and shared:

| Parameter | Filter |
|---|---|
| `?f_search=` | Search term |
| `?f_assignees=` | Comma-separated user IDs |
| `?f_labels=` | Comma-separated label IDs |
| `?f_priorities=` | Comma-separated priority values (e.g. `high,urgent`) |
| `?f_due=` | Due-date filter value (`overdue`, `today`, `this_week`, `none`) |
| `?f_due_from=` / `?f_due_to=` | Due date **Custom range** (1.3+): inclusive `YYYY-MM-DD` bounds |
| `?f_lanes=` | [Lane filters](lane-filters.md#lane-filters) (1.3+): `1.` followed by compact JSON. A malformed value is ignored |
| `?f_sub=` | [Sub-column](sub-columns.md#filtering-by-sub-column-and-track-state) (1.3+): comma-separated sub-column IDs. Anything that is not a whole number is ignored |
| `?f_tracks=` | [Column checks](sub-columns.md#filtering-by-sub-column-and-track-state) (1.3+): comma-separated `done`, `open`, `not_applicable`. Other values are ignored |
| `?f_parent=` | [Parent card](children-tab.md#children-tab-parent-side) (1.3+): a parent card id, `any` or `none` |
| `?f_parent_lane=` | Parent lane (1.3+): a lane id on a parent board |
| `?f_join=or` | Match any (1.3+): the card filters join with **Or** |
| `?f_label_join=or` | [Labels: any](#labels-all-or-any) (1.3+): the checked labels match **Any** instead of **All** |
| `?f_hide_unmatched=1` | [Hide lanes with no matching cards](lane-filters.md#lane-filters) (1.3+); any other value reads as off |

**Yes, but:**

- **`?f_assignees=`:** `-1` is Unassigned; `-2` is Needs reassignment (board admins only, ignored for anyone else).
- **`?f_due_from=` / `?f_due_to=`:** either bound may be omitted. Picking a `f_due` preset clears them.
- **`?f_parent=`:** a malformed value is ignored.
- **`?f_parent_lane=`:** a malformed value is ignored.
- **`?f_join=or`:** alongside other `f_*` parameters it applies to the filters in the URL, and without `f_join` those join with **And**. On its own it applies **Or** to the filters kept in your browser and never replaces them.
- **`?f_label_join=or`:** written only while labels are checked.

Custom field, Planned and Entry requirement filters do not travel in the URL. A link that carries only `f_sub` or `f_tracks` (and possibly `f_join`) matching what your browser already holds, including the And or Or choice, is treated as a reload: your own custom field, Planned and Entry requirement filters can stay applied on it.

The filter state is restored from the URL on page load and persists across reloads. Share the URL with any board member to hand off a pre-filtered view.
