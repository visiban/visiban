# Hide swimlanes with lane filters

Lane filters hide whole swimlanes by name, contact email, health or swimlane field values.

## Lane filters

<span class="vb-version" title="Added in 1.3">1.3+</span>

On a board with many swimlanes (one per account, say), **Lane filters** in the filter bar hides the lanes whose name, contact email, health status, or own [swimlane field](custom-fields.md#swimlane-row-custom-fields) values don't match your rules. Card filters still apply inside the lanes that remain; the two are combined with And.

1. Click **Lane filters** to open the rule builder, then **+ Add filter**.
2. Pick a field, then a value or range. The field list starts with four **built-in** fields, **Lane name**, **Contact email**, **Health** and **Lane**, then the board's swimlane fields in board order; when both kinds are listed they sit under **Built-in** and **Custom fields** headings. If a swimlane field has the same name as a built-in, the built-in reads, for example, **Lane name (built-in)**.
    - **Lane name** and **Contact email**: the same five text operators as a text field, for example *Lane name is Acme Corp* or *Contact email contains @acme.com*. **Contact email** is offered to board admins only (see below). A lane with no contact email never matches **is**, **contains** or **matches wildcard**, and always matches **is not** and **does not contain**.
    - **Health**: **is** or **is not** one of **On track**, **At risk** and **Off track**, or **is set** / **is empty** (no value to pick).
        - The filter reads the [health status](health-status.md#lane-status) its header shows: the lane's own status if set, else the status computed by [auto health](health-status.md) on a board that uses it.
        - A lane with no status matches **is empty** and **is not**, and fails **is** and **is set**.
        - Every board role can use it.
    - **Lane**: **is** or **is not** one swimlane, picked from the board's swimlanes.
        - Unlike **Lane name is**, it matches that one swimlane even when another has the same name; such swimlanes are listed with a number, for example *Backend (2)*, in board order.
        - A rule on a swimlane that has since been deleted is ignored.
        - Every board role can use it.
    - **Dropdown** fields: **is** or **is not** a choice.
    - **Person** fields (1.3+): **is** or **is not** one or more of **Me**, the board's people and **Former member**. Choosing a person field starts at **is Me**, which shows your own lanes (your accounts, say). There is no **is set** or **is empty**. A rule reads *AE: Me, Ana Li* or *AE: not Me*. On an [admin-only field](#lane-filters), only board admins can use it.
    - **Checkbox** fields: **is Yes** or **is No**. A lane with no value counts as **No**, as it does for card filters.
    - **Multi-select** fields: **is** or **is not** one or more choices, picked from a checklist like the card multi-select filter.
        - **is** matches a lane holding any of the chosen values, and **is not** a lane holding none of them.
        - Values are matched against whole entries (*Pricing regions is EMEA* does not match a lane whose only entry is "EMEAx").
        - A lane with no value fails **is** and passes **is not**.
        - A choice that was removed from the field but is still in a saved rule stays in the checklist, so you can untick it.
    - **Number** and **Date** fields: **between** two values. Leave either end as **Any** for "or more" / "up to" (numbers) or "on or after" / "on or before" (dates). Both ends are inclusive.
    - **Text** and **URL** fields: **is** or **is not** one of the values your lanes already carry for that field (listed alphabetically), or one of three operators that take text you type (up to 500 characters): **contains**, **does not contain**, and **matches wildcard**.
        - Examples: *AE is Ethan Ross*, *AE contains ross*, or *AE matches wildcard Ethan\**.
        - Matching ignores case and leading or trailing spaces. See [Text operators and wildcards](#text-operators-and-wildcards).
        - A value no lane carries any more (from a saved filter or a shared link) stays in the list, marked "(no lane has this)", until you change it.
        - An empty text box is an incomplete filter.
3. Add more filters, or **+ Add group** to bracket several together. Between every two filters or groups, an **And / Or** toggle sets how they combine. **And** binds tighter than **Or**, the way it does in arithmetic, and groups go one level deep.
4. The **Reads as** line spells out the result in words, for example: *Reads as: (AE is Priya and Deal value 50,000 or more) or Client Director is Jo*.

Rules apply as soon as they are complete; **Done** only closes the builder. A filter with no value yet is ignored (the Reads as line counts it as an incomplete filter), so a half-built rule never hides anything.

- **Lanes with no value:** a lane with no value for the field, or a value that isn't a valid number or date, fails **is**, **contains**, **matches wildcard**, and **between**, and passes **is not** and **does not contain**.
- **Admin-only fields**, and the built-in **Contact email**, are offered only to board admins. Their values are never sent to other roles, so members and viewers can't filter on them. For them, a rule on one (from a saved filter or a shared link) is dropped as if it were not there. The remaining rules still apply, so the result can show more lanes or, when the dropped rule was one side of an **Or**, fewer.
- **Every swimlane field type** can be filtered on, whatever its [Show setting](custom-fields.md#choosing-where-each-field-shows-band-details-hidden): Band, Details or Hidden. **Lane filters** is shown when you can see a swimlane field it can filter on, when the board has two or more lanes, or when a lane filter is already set (so you can clear it).
- **Chips:** each complete filter or group shows as a chip tagged **Lane filters**, joined by "and" / "or".
    - A checkbox rule reads *PCI in scope: Yes*, and a multi-select rule *Pricing regions: EMEA, APAC*, listing its values like the card chips.
    - With **is not**, a multi-select rule reads *Pricing regions: not EMEA* for one value and *Pricing regions: none of EMEA, APAC* for several, because the rule keeps lanes holding none of them.
    - Dismissing a chip removes that filter or group.
    - The **Lane filters** button shows how many rules are active; the Filters badge and **Clear all** count all lane rules together as one filter.
- **Lanes with no matching cards** stay visible by default. To hide them, turn on **Hide lanes with no matching cards** at the bottom of the lane filter rules.
    - It takes effect only while a card filter or a Show chip is active (otherwise it is grayed out but keeps its setting), and hides every lane with no card that matches.
    - It is not a rule: it does not count toward the **Lane filters** badge, and **Clear lane filters** leaves it on.
    - The focused lane always shows.
    - It travels in the URL as `f_hide_unmatched=1` and in saved filters.
- **Rules you can't use:** a shared link or saved filter can carry rules on fields only board admins can use (an admin-only swimlane field or **Contact email**). For members and viewers those rules are ignored, and the lane filter rules say so, for example "2 filters ignored: you cannot use these fields", both above and in the **Reads as** line. The rules stay in the link, so an admin opening it still gets them.
- **In focus mode** the rules still apply: see [Swimlane focus mode](swimlanes.md#swimlane-focus-mode). The focused lane always shows, even if it doesn't match.
- **When every lane is hidden,** the board says "No lanes match your lane filters." with a **Clear lane filters** button.
- **When a lane stops matching** because its values changed while you were working in it (you edited it, your keyboard focus was in it, or its card is open in the detail panel), it hides at once and a notice says so, with **Edit lane filters** and a dismiss button. A lane a teammate changes elsewhere hides without a notice; the status count still updates.

Lane filters are saved with the rest of the filter state in your browser, in the URL (`f_lanes`), and in [saved filters](saved-filters.md).

### Text operators and wildcards

Text and URL swimlane fields, and the built-in **Lane name** and **Contact email**, offer five operators in a lane filter:

| Operator | Matches a lane when its value... |
|---|---|
| **is** / **is not** | equals the value you pick, exactly |
| **contains** | has your text anywhere inside it. `*` and `?` are ordinary characters here |
| **does not contain** | does not have your text inside it (the opposite of **contains**) |
| **matches wildcard** | has a part that matches your pattern, where `*` stands for any run of characters (including none) and `?` for exactly one character |

All of them ignore case and leading or trailing spaces. A **contains**, **does not contain**, or **matches wildcard** filter with a blank box is incomplete and is ignored.

With **matches wildcard** the pattern may match any part of the value, just as **contains** does, so a `*` at either end is unnecessary: `ethan` and `*ethan*` behave the same. A lone `*` matches any lane that has a value. There is no "starts with" or "ends with" yet.

| You type | Matches | Doesn't match |
|---|---|---|
| `e*ross` | Ethan Ross, Eve Gross | Ross Ethan |
| `j?n` | Jan, Jon, Jan Smith | Jean, Jn |
| `ethan` | Ethan Ross, Seth Ethan | Eth |
| `a*c` | abc, xxabbcxx | cba |

- **Email domains:** **Contact email** is matched on the whole stored address. Because a wildcard can match any part of it, `*@acme.com` also matches `pat@acme.com.example`; to narrow by domain, **contains** `@acme.com` is the simpler rule, with the same caveat.
- **A literal `*` or `?`:** use **contains**, where they are plain characters.
- **Lanes with no value** fail **matches wildcard** and **contains**, and pass **does not contain** (as they pass **is not**).
- Wildcard patterns are never treated as regular expressions, so no other character has a special meaning.
