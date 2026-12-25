# Show whether a board or group is on track

<a id="health-status"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

A board or group admin can mark a board or a group **On track**, **At risk** or **Off track**. A group's status carries down to its subgroups and boards, so one status on a group covers a whole workstream, and any board or subgroup can set its own instead.

**Why it matters:** cards tell you how each piece of work is going, but not whether the workstream as a whole is in trouble. A health status gives a project manager that answer at a glance, on the dashboard, in the group tree and on every board.

**How it works:** a status is set by hand, or, on a board that turns on [automatic health status](#auto-health), calculated each night from its lanes' open cards.

- A status set by hand always wins over a calculated one.
- A group's status is never worked out from its boards.
- When a board or subgroup has no status of its own (set or calculated), it shows the status of the nearest group above it that has one. That inherited status is drawn with a dashed border and says where it comes from.

**Yes, but:** a status is a judgment someone keeps up to date. Visiban shows when it was last set or confirmed and by whom ("Set 3d ago by Priya"), so an old status is visible as old.

An admin can also ask for a review every so many days: past that, the status says **Not reviewed in 18 days** until someone confirms or changes it. Nothing is sent: there is no email or notification.

---

## The four states

| State | Shape | Meaning |
|---|---|---|
| **On track** | filled circle | Work is going as planned. |
| **At risk** | triangle | Something could slip without action. |
| **Off track** | diamond | The plan is not being met. |
| **No status** | hollow circle | Nothing is set here or in any group above. |

**Yes, but:**

- **No status:** admins can click it, on the board or group page, to set one; the board header shows the pill to every other viewer too, as a static label.

Every state has its own shape and word as well as its color, so it reads the same without color.

## Set a status

You need to be a board admin to set a board's status, and a group admin to set a group's.

1. On a board, find the status next to the star after the board's name, at the top of the page. On a group page, it is next to the member and board counts under the group's name.
2. Click it (or Tab to it and press Enter).
3. Choose **On track**, **At risk** or **Off track**. The arrow keys move between them.
4. Optionally add a **Note** (up to 280 characters), the reason for the status, such as "vendor slipped API delivery". It is shown in the tooltip and the history.
5. Press Enter or click **Save**.

**Confirm a status that is still right.** Open the editor without changing the choice, optionally add a note, and click **Confirm status**. That records that someone checked, refreshes "Set … ago", and adds a "confirmed" line to the history.

**Save** with an unchanged choice just closes the editor; only **Confirm status** records a check. A note is saved only with **Save** or **Confirm status**; Cancel, Escape or clicking elsewhere discards it.

To go back to the inherited status, choose **Inherit from** *group name* and save. On a top-level group or a personal board, which has nothing above it, that choice is **No status**, which clears the status.

Escape, **Cancel**, or clicking elsewhere closes the editor without saving. A status that is not saved shows an error in the editor, and your choice stays selected so you can try again.

Members, collaborators and viewers see the status but cannot change it. Clicking it opens a read-only view with who set it, the note and the history. When nothing applies, they see nothing.

In the hosted demo the status cannot be changed.

## Ask for a review every N days

<span class="vb-version" title="Added in 1.3">1.3+</span>

A status that nobody looks at goes stale silently. To catch that, set **Review status every** *N* **days** (1 to 365):

- **Board:** **Board Settings** → **Health status**, below **Card aging settings**. Board admins only.
- **Group:** the group page's **Group settings** → **Health status review**. Group admins only.

Leave it empty to turn it off, the default.

Once the status is older than *N* days since it was last set or confirmed, it shows **Not reviewed in 18 days** next to the status, with a clock icon. The status itself does not change.

Where the cue shows:

- on the board or group page, on board and subgroup rows and on the dashboard
- in **All boards** on Home, since every board you can open has a row there
- under **Needs attention** on Home, where boards and groups past their review date are also listed, worst first, with the text "Health status not reviewed in N days" *(1.3; top-level groups too)*. The list is hidden when nothing needs attention.
- in the group tree, which is narrow, as the clock and **18d**. Its tooltip has the full sentence, but a tooltip is not reachable on a touch screen. There, open the group and tap its status in the header to read the full sentence in the status popover (a tree row opens the group page; it has no popover of its own).

On an open page the cue appears or advances on the next refresh or update; it does not tick on a timer.

**To clear it,** open the editor and click **Confirm status** (the status is still right) or choose a new one and **Save**. The popover repeats the cue sentence, with a "Confirm or change the status to clear this" hint where you can act on it.

- **An inherited status** follows the group it comes from: it is due when that group's status is, on that group's setting. The board's or subgroup's own setting applies only to a status it sets itself.
- **A status set before 1.3's history existed** shows no cue until it is next set or confirmed: Visiban does not know how old it is.
- **Lanes** have no setting of their own: since 1.3 a lane status set by hand uses its **board's** review setting, and shows *Not reviewed in N days* beside the lane name once it is older than that.
    - A lane status that is [calculated](#auto-health) never shows it, but a lane pinned by hand on an automatic board does.
    - A lane status set before 1.3 shows no cue until it is next set or confirmed.

## How a status carries down

- A group's status applies to every subgroup and board below it, up to six levels down, unless one of them sets its own.
- A board or subgroup that sets its own status keeps it when a group above it changes. Setting the same value as the group still counts as its own: it stays when the group changes.
- The nearest group with a status wins. If **Engineering** is *At risk* and its subgroup **Platform** is *On track*, the boards in Platform show *On track*.
- An inherited status shows a dashed border, and its tooltip says where it comes from, for example *At risk (inherited from Engineering)*. On the group page, a caption reads **Inherited from Engineering**.

There is no roll-up in the other direction: a group is never marked *Off track* because one of its boards is.

## Where the status shows

- **Board page:** next to the star after the board's name. On a narrow screen only the shape shows; the word is still read out by screen readers.
- **Group page:** under the group's name, with its subgroup cards, its boards and, when **Show subgroup boards** is on, the boards in its subgroups.
- **Home:** next to each board's name in **All boards** (no pill when a board has no status), in Jump back in, and in the groups tree.

In the Groups tree, a hollow outline means the status is inherited from a group above, and **No status** draws no shape there.

Lists show a status only where one applies; they never show **No status**. A group you can see only because it is on the path to one of your groups (shown without its counts) shows no status either.

## Who set it, and the history

The status's tooltip says when it was set and by whom, with the note if there is one: *Health status: At risk. Set 3d ago by Priya. Note: vendor slipped API delivery.*

- Within a week the time is relative ("3d ago"); after that it is a date ("on Sep 14"). Hover a time for the exact date and time.
- On a group page the same line shows under the group's name.
- An inherited status shows when its group set it: *inherited from Eng, set 3d ago*.

**Who set an inherited status.** If you have full access to that group (you are a member of it or of a group above it, or your account can access all content), the editor also shows who set it and their note (1.3).

A board member who is not in that group, a member of a subgroup only, and a group owner who is not a member see only the group and when it was set. The note and setter appear when you open the board; a live update from someone else's change shows them again after a reload.

**History** in the editor lists the 20 most recent changes, newest first: from and to, who, when, and the note.

- A confirm shows as one status followed by "confirmed".
- **Automatic** marks a change made by [automatic health status](#auto-health), with its reason.
- **System** means the account that made a change was removed.

A status set before this history existed has no "Set …" line and no history until it is next set or confirmed. Older changes are kept but not listed.

## Lane status

<a id="lane-status"></a>

A board admin can also give a single swimlane its own status. On a board with one lane per customer, project or candidate, that marks the one lane in trouble (the **Acme** lane is **At risk**) while the rest of the board is fine.

- **Set it:** hover the lane's header band and choose the half-filled circle icon (on a touch screen it is always visible), or Tab to it. Pick **On track**, **At risk** or **Off track** and choose **Save**.

    To change or clear it, choose the lane's status pill; **No status** clears it. Only board admins can set or clear a lane's status.
- **Where it shows:** beside the lane's name in its header band. On a collapsed lane only the shape shows, next to the name; the word is still read out by screen readers. A lane with no status shows nothing to anyone who is not a board admin.
- **It is independent of the board's own status:** a lane's status never comes from the board's, and a status set by hand on the board never changes a lane.
    - A lane with no status means just that, *no status*: unlike a board, whose empty status means "inherit from the group above", a lane never inherits, so its pill is never dashed.
    - On a board with [automatic health status](#auto-health) on, the board's *calculated* status is the worst of its lanes' statuses.
- **Who sees it:** everyone who can see the board, and a change reaches everyone with the board open at once. A public share link does not show lane status.
- **Export and import:** a board's JSON export carries each lane's status, and importing the file restores it.
- **Note, confirm and history (1.3):** like a board, a lane's status editor has an optional **Note**, **Confirm status** (keep the same status and restart its review clock) and **History**, which answers "when did Acme go red, and who said so".
    - Everyone who can see the board can open a lane's history; only board admins can set or confirm.
    - On a board with [automatic health status](#auto-health), each change of a lane's *calculated* status is in its history too, marked as calculated and with the reason.
    - The history, the note's author and the time are never exported or imported: an imported lane starts with no history.
    - A lane imported with a status is credited to the person who imported it, as a board is, so it starts its review clock and shows the review cue.
    - The lane note is shown in the status editor and in the history (not in a tooltip).
    - In the Django admin, a lane's page lists its history read-only, newest first. The demo data gives its first lanes a short history.

!!! note "If you already track health with a lane field"
    A board that built its own **Health** dropdown as a [swimlane custom field](swimlane-fields.md#swimlane-row-custom-fields) now has two: that field and the lane status. Nothing moves the field's values into the lane status. Lane status is the one that shares the board and group pills' shapes and words, and that later lane features will build on; you can delete the custom field once you have set the statuses by hand.

The lane status is the lane's **manual** status: a value an admin pins. Like every 1.0+ field it follows the API stability rules, so it will not be renamed or removed.

## Calculate health status automatically

<a id="auto-health"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

A status set by hand drifts when nobody revisits it. A board admin can have Visiban calculate it instead: **Board Settings** → **Health status** → **Calculate health status automatically**. It is off by default, so existing boards behave exactly as before.

**The rule.** Each night, every lane is rated from its own open cards (cards in a done column and archived cards are left out). A card is **flagged** when it is:

- overdue,
- stale (in its current column longer than that column's stale threshold, or the board's in **Board Settings** → **Stale card threshold** when the column sets none), or
- blocked.

A card counts once even when it is overdue, stale and blocked at the same time. A card [waiting until a date](blocked-cards.md#waiting-until) is not counted as stale or blocked until that date, unless an active blocking relation blocks it.

- No flagged cards: **On track**.
- 1 or more flagged cards: **At risk**.
- **Off track at** *N* **flagged cards** or more: **Off track**. *N* is an absolute count of cards in the lane, not a share of its open cards. It is set per board, 1 to 1000, default 3.
- A lane with **no open cards** has no calculated status. Its pill reads *No open cards*.

The board's calculated status is the **worst** of its lanes' statuses (a status set by hand on a lane counts as that lane's status). Every card is in a lane, so the board's counts are its lanes' counts added up.

**A status set by hand always wins.** Setting a status on the board or a lane *pins* it: the pin is shown, and the calculated value is still visible next to it in the editor (*Calculated: At risk*, *Set by hand: Off track*). To go back to the calculated value, choose **Clear pin (use calculated)** or **Use calculated status** and save. On a board, the order is: the board's own pin, then the calculated value, then the nearest group above.

**Where it says which it is.** A calculated status has a small sparkle icon after its word, and a pinned one on an auto board has a pin icon; the tooltip and screen readers say *calculated automatically* or *set by hand*. Hover or focus the status for the time it was calculated (*Computed 3h ago*) and the counts behind it (*12 open · 3 overdue · 2 stale · 5 flagged*). A calculated status never shows the **Not reviewed** cue: it is re-rated every night.

On **Home**, a board row (under the status pill) and a *Jump back in* tile (after the counts) say *set by hand* or *inherited from* the group in words, wherever the status was not calculated; *Needs attention* adds the same words in parentheses.

**Recompute now.** Board admins can run the calculation at once with **Recompute now**, in **Board Settings** → **Health status** (next to *Last computed*) and at the bottom of the board's status editor. It is limited to 30 runs per hour per person.

**When the time updates.** A status that changes is pushed to everyone viewing the board at once. A run that changes nothing (the same status and counts as last time) is not pushed, so on another open tab or another person's screen *Computed 3h ago* updates on reload or on the next change; the person who clicked **Recompute now** sees the new time straight away.

**Never computed.** The nightly run is a [scheduled job](../administration/scheduled-jobs.md) (`compute_health_status`, 02:00 by default). Turning automatic health on calculates the board and its lanes at once, and so does creating a board with it turned on, so they show the time of that run (*Computed 3h ago*).

On an install that does not run the scheduler nothing updates them after that: the time keeps aging until someone uses **Recompute now**, so an old calculated value always says how old it is. **Never computed** is shown for a lane added since the last run, and for any board or lane that has no calculation time yet.

**"Overdue" follows the instance time zone.** A due date is a plain date, so "overdue" turns over at midnight in the `INSTANCE_TIMEZONE` setting, which is UTC unless your administrator sets it (see [Instance time zone](../administration/configuration-features.md#instance-time-zone)).

- With the default, a team far from UTC can see a card read as overdue a few hours early or late.
- The card face uses the same rule and zone (see [Overdue](cards-display.md#overdue)).
- The count changes as of the next auto run: the scheduled job runs at 02:00 UTC unless your administrator moves it, so a card that turns overdue at local midnight is not counted until then (or until a board admin uses **Recompute now**).

**History.** A calculated change of the board's status is listed in its **History** as **Automatic**, with the reason (for example *Auto: 1 lane off track (Acme)* or *Auto: every lane on track*). A change of a lane's calculated status is listed in that lane's own **History** (see [Lane status](#lane-status)).

Groups are not calculated: a group's status is still set by hand, and the group roll-up is a separate future change.

## When other people see a change

A change to a board's status reaches everyone who has that board open, at once.

A change to a group's status updates that group's page for everyone who has it open, including the subgroups and boards listed on it. The pages of its subgroups and boards that are already open do **not** update: they show the new inherited status after a reload (a board page also catches up after a lost connection). The dashboard shows the new status the next time it loads.

## For API clients

Boards and groups carry these fields:

| Field | Meaning |
|---|---|
| `health_review_days` | Writable; 1-365 or `null`. 1.3+. |
| `health_review_due_at` | Read-only: when the status shown is due for review, or `null`. 1.3+. |
| `health_status_changed_at`, `health_status_changed_by`, `health_status_note` | The last set or confirm. 1.3+. |
| `health_status` | The entity's own value, or `null` to inherit. |
| `effective_health_status` | The value that applies. |
| `health_status_source` | The `{id, name, changed_at, changed_by, note}` of the group the value comes from, or `null`. |

**Yes, but:**

- **`health_status_source`:** `changed_by` and `note` are filled only on a single-board read for a caller with full access to that group, and are `null` in lists, the dashboard, `board.updated` events, MCP and exports; 1.3+.

Boards and groups also have `POST .../health-status/` / `GET .../health-history/` endpoints for setting, confirming and reading the history. Values are `on_track`, `at_risk` and `off_track`. See the [Boards API](../api/board-health-events.md#post-apiv1boardsidhealth-status) and the [Groups API](../api/group-move-history.md#post-apiv1groupsidhealth-status).

Swimlanes carry `health_status` (the lane's pin: its manual status, or `null`). Board admins write it with `PATCH /api/v1/boards/{id}/swimlanes/{swimlane_id}/`; see the [Swimlanes API](../api/board-swimlanes.md#swimlanes).

From 1.3:

- Swimlanes also carry the read-only `effective_health_status` (the pin, else the calculated value), `health_status_origin` (`manual`, `computed` or `null`), `computed_health_status`, `health_computed_at` and `health_computed_counts`.
- Boards add `health_auto_enabled` and `health_off_track_cards` (writable), the same computed fields, and `health_status_origin` (`manual`, `computed`, `inherited` or `null`).

`POST /api/v1/boards/{id}/health-recompute/` runs the calculation now; see the [Boards API](../api/board-health-events.md#post-apiv1boardsidhealth-recompute).
