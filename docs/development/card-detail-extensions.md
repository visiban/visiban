# Card-detail extensions

!!! warning "Experimental in 1.3"
    `CARD_DETAIL_EXTENSIONS` is experimental in 1.3: the protocol and the wire
    shape may change before they are declared stable, which is planned once the
    first real extension ships. Pin your extension to the Visiban minor version
    you tested it against.

A card-detail extension attaches a typed record to a card (a
contract, a sales opportunity, an initiative's budget) and Visiban renders it in
the card's **Card** tab: last in About (after Weight) by default, or last in
Progress or Connected when the extension declares a `group`. It is the card-level counterpart of
`ANALYTICS_EXTENSIONS` panels. OSS stays domain-neutral: the extension owns its
own model, migrations and admin; OSS only calls it and renders what it returns
(#2212, epic #2206).

## Registering

An extension is an in-process Django app. Register an **object** (not a bare
function) in its `AppConfig.ready()`:

```python
from boards.hooks import CARD_DETAIL_EXTENSIONS


class ContractSection:
    id = "contracts"          # ^[a-z][a-z0-9_-]{0,63}$, unique
    min_role = "member"       # viewer | collaborator | member | admin | site_admin
    group = "progress"        # optional: about (default) | progress | connected

    def section(self, card, user, role):
        contract = Contract.objects.filter(card_id=card.pk).first()
        if contract is None:
            return None       # not for this card: nothing renders
        return {
            "title": "Contract",
            "fields": [
                {"key": "value", "label": "Value", "type": "number",
                 "value": float(contract.value), "display": f"${contract.value:,.0f}"},
                {"key": "stage", "label": "Stage", "type": "choice",
                 "value": contract.stage, "choices": ["Draft", "Signed"]},
                {"key": "renews", "label": "Renews", "type": "date",
                 "value": contract.renews.isoformat() if contract.renews else None},
            ],
        }


CARD_DETAIL_EXTENSIONS.append(ContractSection())
```

## Contract

- **`min_role`** decides who the section is computed for.
    - **Missing, `None` or invalid means `admin`** (fail closed). OSS filters on the caller's board role before calling `section()`, so an extension above the caller's role is never invoked (Security Invariants Rule 12).
    - You may narrow further by inspecting `user` or `role`.
- **`group`** (optional, since 1.3, #2905) chooses which Card-tab section the record renders in, last in that section: `about`, `progress` or `connected`.
    - Missing or `None` means `about`. Any other value (a typo, another case, a non-string) drops the section and `section()` is never called; the log names the reason `group`, never the value.
    - A `group` key inside the returned dict is ignored: the attribute decides. The name is reserved: an extension class that already had an unrelated `group` attribute (say `group = "Sales"`) had it ignored before 1.3 and now has its section dropped, so rename that attribute.
- **`section(card, user, role)`** returns one section or `None`. It is called on
  every card the viewer opens, on every board; return `None` quickly when the
  card is not yours (for example check `card.board.cards_can_have_children`).
- There is **no `request` argument**: headers and tokens stay out of extension code.
- Treat `card` and `user` as read-only. Do no blocking network I/O; the call runs
  inside a request. Your own outbound calls (and their SSRF risks) are your
  concern.
- Extension code runs in-process with **no timeout**. A slow or hung `section`
  call holds the request worker until it returns, and nothing cancels it, so
  it must never block or wait on anything it cannot bound itself.
- Numbers are sent as JSON and read by the browser as doubles, so integers
  above 2^53 (9007199254740992) lose precision. Send a large amount as
  `display` text instead of relying on the raw value.
- Read card links only through `boards.services.card_links.children_for_viewer`
  / `parents_for_viewer` with the same `user` (Security Invariants Rule 10).
- A section is read-only unless the extension opts in to [editing](#editing). Extra field keys are
  ignored and not sent to the client.

## Editing

*Since 1.3 (#2452).* Three optional additions let people edit a section from the card:

```python
class ContractSection:
    id = "contracts"
    min_role = "viewer"
    edit_min_role = "member"      # who may edit

    def section(self, card, user, role):
        ...
        {"key": "stage", "label": "Stage", "type": "choice", "value": contract.stage,
         "choices": ["Draft", "Signed"], "editable": True},   # which fields

    def update(self, card, user, role, values):               # how to save
        Contract.objects.filter(card_id=card.pk).update(**values)
```

- **`edit_min_role`:** missing, `None` or invalid means `admin` (fail closed). `viewer` and `collaborator` are raised to `member` and logged. It is never lower than `min_role`. If reading it raises, nobody can edit.
- **`"editable": True`** on a field: exactly `True`, not a truthy value. OSS sends `editable` to a viewer only when they may really edit that field, so you do not need to check the role again.
- **`update(card, user, role, values)`:** returns nothing. `values` holds only the editable fields whose value really changed, already checked against the field's type and choices; `None` clears a field.

What OSS does for you:

- **Who may edit.** The role above, plus the rule every card edit has: a member edits only on cards they created. An archived card is never editable.
- **What a control can hold.** A text value with a line break or a tab, or an integer beyond 2^53 - 1, is shown but not editable: saving it from the card would change it.
- **All or nothing.** `update()` and a second `section()` call, whose result is the response, run in one transaction. If either raises or returns an invalid section, your own database writes roll back too and the person reads "This section could not be saved. Please try again."
- **History and live update.** One history row, "Extension details edited", with who and when. It names no section, field or value, because everyone who can open the card reads it. If you need an audit trail, keep your own: `update()` receives `user`. Other people with the card open see the new values.

Rules for `update()`:

- **It holds the card's row lock, with no timeout.** While it runs, nobody can move, edit or comment on that card. Do database writes only: no network call, no file work, no waiting.
- Put outbound work in `transaction.on_commit(..., robust=True)`. It then runs only if the edit is saved, and if it raises, the error is logged and the person's save, which is already done, does not answer with a server error.
- Raise `ValidationError` (Django's or DRF's) to refuse a value. The person reads "This value was not accepted."; your message is not shown or logged.
- Two people can edit one section at once. Each save carries only the fields that person changed, and the last write wins per field, so save only the keys in `values`, never the whole record.
- Do not save the `card` you are given or bump its version.

## Validation and failure isolation

The wire shape and its limits are in the
[API reference](../api/card-relations.md#get-apiv1boardsboard_idcardsidextensions). OSS
validates every section on the server and again in the browser:

- Field types are closed: `text`, `number`, `date`, `choice`. HTML, Markdown,
  links and user references are not rendered; everything is plain text.
- A section that breaks any rule is **dropped whole**, never truncated.
- An extension that raises is logged with its class name and the exception
  class only (never values, labels or exception text) and left out; the other
  sections still render.
- If the whole read fails (a network or server error), the Card tab shows
  "Failed to load extension details. Please try again." with **Retry**, last in
  About, whatever the groups. The copy is fixed and never includes the error.
- At most 10 extensions are called per card. Ids must be unique across
  registered extensions; if two share an id, the one a given viewer is allowed
  to see first is shown (de-duplication runs after role filtering, so a viewer
  below the first entry's `min_role` can see the later entry under that id).

## Appearance

Field rows deliberately match the card's custom-field rows (same label
and value styling), so an extension section reads as part of the tab.

A field the person may edit shows the matching custom-field control instead of
text: a text box, a number box, a date picker, or a dropdown for `choice`. It holds
`value`, so its `display` text is not shown to them; put a unit or currency in the `label`.
Each control saves itself. There is no Save button.

## Where sections appear

Only `GET /api/v1/boards/{b}/cards/{c}/extensions/` (and the response to the
[`PATCH`](../api/card-relations.md#patch-apiv1boardsboard_idcardsidextensionsext_id) that edits one), fetched each time a
card is opened, whichever tab it opens on, so also when the reader never looks
at the Card tab. Never on the card payload, `/full/`, the card list, MCP, exports,
the public share link or WebSocket frames. The `card.extension_changed` frame
names the card only, and reaches only people at or above your `min_role`. An open
card reads its sections again on that frame, after the connection comes back, and when
the browser tab is shown again; what is on screen stays until the answer arrives.
