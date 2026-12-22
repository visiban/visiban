# Get told when a card needs you

<a id="notifications"></a>

The bell in the navbar collects your in-app notifications. Choose which ones you get in **Settings → Notifications**.

**Why it matters:** You get in-app notifications for assignments, @mentions, due dates, moves, comments, and board invites.

**The big picture:** Visiban surfaces in-app notifications for card assignment, @mention in a comment or description, due date warning, card moved, comment added, and board invite. Staleness alerts are delivered separately via the `notify_stale_cards` management command.

**Go deeper:** five of these events can also be **delivered by email**; see [Email notifications](#email-notifications) below.

**Watch out:** the due-date and stale-card scans run from management commands, and **nothing is sent until an operator turns on the scheduler**. See [Due date notifications](#due-date-notifications) and [Running the stale check](#running-the-stale-check).

## Notification bell

The navbar shows a bell icon with an unread count badge. Clicking it opens a dropdown feed of **unread** notifications.

Each notification is a deep link: clicking it marks it read (removing it from the dropdown), navigates to the board, and opens the card detail panel. A mention in a comment opens the panel on the **Comments and history** tab; a mention in the description, and any mention notification from before 1.3, opens it on the tab you last used. The notification email links to the same place.

Click **Mark all read** to dismiss all notifications at once. Read notifications do not reappear after a page refresh or navigation.

The popover closes on **Escape**, on a click outside it, or when keyboard focus leaves it. If the list cannot be loaded it says so and offers **Retry**.

If you can no longer open a notification's board, the notification leaves the bell. This also covers a notification email whose link now opens a board you cannot reach.

- Notifications on a board you were removed from are marked read the next time you open the bell (since 1.3), so they stay read even if you are added back to the board; before 1.3 they reappeared.
- Notifications on a deleted board are removed with it.

!!! note "Notification limit"
    The dropdown shows at most **50 unread notifications**. Older unread notifications beyond the 50 most recent are not shown in the UI, though they are still marked read when you click **Mark all read**.

## Notification preferences

Each user can enable or disable individual notification triggers in **Settings → Notifications**. Preferences are saved immediately on toggle.

| Trigger | In-app default | Email available | Email default |
|---|---|---|---|
| Card assigned to me | On | Yes | Off |
| Someone @mentions me | On | Yes | Off |
| Due date approaching | Off | Yes | Off |
| Card I'm watching is moved | Off | Yes | Off |
| Comment on a watched card | Off | Yes | Off |
| Card has gone stale | Off | No | — |
| Board invites | On | No | — |

> **Changed in 1.2**
> Staleness notifications are user-configurable, and always were — they were
> gated on the **Due date approaching** preference, which is not what that
> preference says it does. 1.2 splits them apart: staleness now has its own
> **Card has gone stale** toggle, and **Due date approaching** finally controls
> the due-date warning it is named after. Your existing setting was copied
> across on upgrade, so nothing you receive today changes.

## Assignment notifications

When someone else assigns a card to you, you receive a notification:

> "You were assigned to "\{card title\}""

New in 1.3: assigning you a checklist item notifies you the same way, under the
same **Card assigned to me** preference (in-app, and email when you turned email on
for it):

> "You were assigned a checklist item on "\{card title\}": "\{item text\}""

New in 1.3: when a swimlane's [default team](swimlanes.md#swimlane-default-team)
pre-assigns you to a new card (Add card in that lane, or Add child from one of its
cards) and someone else creates it, you get the same "You were assigned to"
notification, once, under the same preference, and not also a "moved to" one for the
card's first column.

Other cards created already assigned to you (through the API without
`notify_assignee`, MCP or a board import) send no "assigned" notification; as before, they tell you the card
"moved to" its first column if you have **Card moved** on.

Assigning yourself sends nothing, and neither does unassigning, changing an item's
due date, or saving an item whose assignee did not change. Long card titles and
item text are shortened to fit.

## @mention notifications

Typing `@username` in a card comment **or description** notifies the mentioned user:

> "\{author\} mentioned you in "\{card title\}""

- Type `@` in the comment box or description field to open an inline autocomplete dropdown filtered by username and display name.
- Keyboard navigation: ↑↓ to move through suggestions, Enter or Tab to select, Escape to dismiss.
- Mentions are rendered as **bold blue** text in saved comments and descriptions.
- *1.3+:* A username is read whole: a `.`, `-` or `+` between letters or digits is part of it, so `@ana.lee` notifies `ana.lee` (before 1.3 it notified `ana`). A full stop or hyphen that ends the sentence, as in "thanks @ana.", is not part of the name.
- The author is never notified for their own mention.
- Only users who are members of the board (directly, via group inheritance, or site admins) can be mentioned.
- The autocomplete suggests the board's members. Users who can open every board without being a member (all-content access) are suggested only to site admins; anyone else can still mention them by typing their full `@username`.
- **Description re-save guard** — Visiban tracks which users have already been notified for mentions on a given card's description. If you edit and re-save a description that still contains an existing `@username`, that user is not notified again. Only newly added mentions trigger a notification.

## Due date notifications

When a card's due date is approaching (within 24 hours by default), the assignee is notified:

> ""\{card title\}" is due soon"

Recipients opt in with the **Due date approaching** preference. Cards that are archived or in a done column are not notified (*changed in 1.3*, #2313), matching the board's *Due soon* status.

**Scheduling:** the scan runs from the `notify_due_soon` management command rather than on a request, so it has to be scheduled. It runs daily at 07:00 UTC once you turn on the shipped scheduler (the Compose `scheduler` profile or the Helm `scheduledJobs.enabled` value), and **nothing is sent until you do**.

The due-soon window, and the rule that a card is notified once per due date, follow the [instance time zone](../administration/configuration.md#instance-time-zone) (`INSTANCE_TIMEZONE`, UTC by default). See [Scheduled Jobs](../administration/scheduled-jobs.md).

```bash
python manage.py notify_due_soon
```

Pass `--days N` to widen the window. `Card.due_date` is a date, not a timestamp, so the window is expressed in whole days; the default of `1` is the documented 24-hour warning and covers cards due today or tomorrow.

!!! warning "Keep `--days` below the notification retention window"
    The scan checks earlier due-date notifications, up to `--days` back, so it
    does not send the same one twice.

    If [`prune_notifications`](#notification-retention) is scheduled with a
    retention window that is not longer than `--days`, it can delete those
    records, and cards get notified again. The default `--days 1` against the
    90-day default retention is well clear. The command logs a warning when
    `--days` is greater than or equal to `NOTIFICATION_RETENTION_DAYS`.

**Idempotence:** the command is idempotent per due date. A card is visible to it on two consecutive runs (due tomorrow, then due today) and produces **one** notification in total.

- Changing a card's due date makes it eligible again, because a rescheduled card is a new commitment.
- An assignee who has since lost access to the board is skipped. The assignee field is not cleared when a member is removed, and card titles are board content.

!!! note "Added in 1.2"
    The due-date notification is new in 1.2. Earlier releases described it
    and shipped the preference toggle, but nothing ever created the notification.

## Card moved notifications

When another user moves a card to a different column, the card's assignee is notified.

## Board invite notifications

When a user is added to a board (directly or via group membership), they receive a notification:

> "You were added to "\{board name\}""

It appears in the bell dropdown with a **View board →** link, so it is clear that clicking navigates to the board. Disable these in **Settings → Notifications** with the **Board invites** preference.

*(1.3+)* A [Trello import](trello-import.md#member-matching-and-privacy) with **Add matched members to this board** on sends the same notification to each person it adds, worded "*importer* added you to "\{board name\}" while importing it from Trello". It is the only notification an import sends.

## Comment added notifications

> **Changed in 1.2**
> Before 1.2 the **Comment on a watched card** toggle was saved but never
> created a notification (#1277). It now works as described below, and can
> also be delivered by email (#1295).

When someone comments on a card you are **watching**, you get a notification in the bell:

> "\{username\} commented on "\{card title\}""

For now, you are watching a card when you **created it** or **are assigned to it**. There is no separate watch or unwatch control yet, and commenting on a card does not make you a watcher. Explicit watch/unwatch is planned (#229).

- **Off by default.** Turn on **Comment on a watched card** in **Settings → Notifications** to receive these.
- **Never for your own comment.** Commenting on a card you created or are assigned to does not notify you.
- **One notification per comment.** If the same comment @mentions you, you get only the @mention notification, not this one as well.
- **Only while you can see the board.** If you created a card but have since been removed from the board, or your account is deactivated, you are not notified.
- **Email is optional.** Turn on the **Email** switch in the *Comment on a watched card* row to get a copy by email as well. It is off by default and, like every email preference, inert while the in-app toggle is off. See [Email notifications](#email-notifications).

## Needs reassignment notices

*(1.3+)* Board admins get one bell notice per board while the board has cards whose assignee can no longer be assigned there, and an optional daily digest email. See [Needs reassignment](needs-reassignment.md).

The notice carries a count only (`action_type` `needs_reassignment`, no card), and is cleared when the queue is empty. Clicking it (**Review cards →**) opens the Needs reassignment queue filtered to that board.

## Staleness notifications

Cards that have been in their current column longer than that column's stale threshold are **stale** (before 1.3 it was any card with no movement for the board's number of days).

The `notify_stale_cards` management command scans all boards and notifies assignees and board admins of stale cards, for those who have the **Card has gone stale** preference on (it was **Due date approaching** before 1.2 — see the note in [Notification preferences](#notification-preferences)). A card [waiting until a date](blocked-cards.md#waiting-until) *(1.3+)* is left out until that date, unless an active blocking relation blocks it.

The notification text is `"<card title>" has been in <column> for N days (board: <board name>)` *(1.3+; before 1.3 it read "hasn't moved in N days")*.

- N counts from when the card entered its current column (or, for a card released from planned, from its release if that is later).
- Each column's own stale threshold decides when a card is stale; a never-stale column sends none.
- Column names longer than 60 characters are shortened. Very long card titles are shortened with an ellipsis so the text always fits, and board names longer than 100 characters are shortened to 100 characters in this text.

### Staleness threshold

Each board has a `staleness_threshold_days` setting (default: **7 days**), and a column can set its own threshold or be marked never stale.

A card is stale when its time in its current column is longer than that column's threshold (the board's when the column sets none); a [waiting](blocked-cards.md#waiting-until) card is left out until its date unless an active blocking relation blocks it.

That time counts from when the card entered the column (or, for a card released from planned, from its release if that is later), else from its last movement, else from its creation. Before 1.3 it counted from the last movement of any kind, so a swimlane move reset it.

### Stale card indicator

Stale cards are tinted on the board, and the tint deepens from orange to red to deep red at 1×, 2× and 3× the threshold.

- **Status line:** the card's status line shows the idle days (`Stale: 41 days in Review`; at Dense density just `41d`).
- **Meter:** where the status line is not stale, for example in the Compact card layout or on an overdue card, a one-to-three-bar meter at the start of the title marks the step.
- **Never-moved cards** are measured from their creation date, as in the threshold rule above.
- **Done columns:** cards there are never tinted or badged, and the `notify_stale_cards` digest skips them too, so you are never notified about finished work.
- **API:** the card API's `is_stale` field uses the same rule: the card's time in its current column against that column's threshold, and it is `false` for a card [waiting until a date](blocked-cards.md#waiting-until) *(1.3+)* unless an active blocking relation blocks it.

See [Card aging tint](card-history.md#card-aging-tint).

### Running the stale check

The command is idempotent: it won't create duplicate notifications if run multiple times in the same day.

```bash
python manage.py notify_stale_cards
```

It runs daily at 08:00 UTC once the shipped scheduler is turned on. See [Scheduled Jobs](../administration/scheduled-jobs.md) for Docker Compose, Kubernetes, and host-cron setup.

## Notification retention

<span class="vb-version" title="Added in 1.2">1.2+</span>

Notifications are kept until they are pruned. The `prune_notifications` management command deletes notifications, read or unread, older than `NOTIFICATION_RETENTION_DAYS` (default **90**, minimum **14**; on Helm, set the window with `scheduledJobs.pruneNotifications.args: ["--days", "N"]`). It only runs when you schedule it: the shipped scheduler has it **off** by default, so an existing install keeps every notification until you turn the prune on.

```bash
python manage.py prune_notifications --dry-run   # preview
python manage.py prune_notifications             # default window
python manage.py prune_notifications --days 180  # override
```

The 14-day minimum is deliberate. The scheduled scans use existing notifications as their record of what they have already sent, so pruning more aggressively would make them send the same notification again.

## Email notifications

<span class="vb-version" title="Added in 1.2">1.2+</span>

Team members who are not watching the board all day can have notifications delivered to their email address as well as the bell. Five events support it:

| Event | Email preference |
|---|---|
| Card assigned to me | **Email** switch in the *Card assigned to me* row |
| Someone @mentions me | **Email** switch in the *Someone @mentions me* row |
| Due date approaching | **Email** switch in the *Due date approaching* row |
| Card I'm watching is moved | **Email** switch in the *Card I'm watching is moved* row |
| Comment on a watched card | **Email** switch in the *Comment on a watched card* row |

### Turning it on

Two things have to be true before any email is sent:

1. **A superuser has configured outgoing email** — either the `EMAIL_*` environment variables or **Site admin → Email**. See [Email](../administration/email.md). Nothing is sent, and nothing is queued, if email is unconfigured.
2. **You turned the event's email toggle on** in **Settings → Notifications**.

One notice ignores the toggles *(1.3+)*: when a [webhook](webhooks.md) on a board you administer is turned off automatically, you get it in the bell and by email, as long as your address is verified. It names the board, the webhook's number and why it stopped.

!!! warning "Email is off by default, deliberately"
    Every email preference defaults to **off**, for every user, including on an
    instance that already has working SMTP. Upgrading to 1.2 does not start
    emailing anybody. This is the only safe default: the alternative is an
    upgrade that silently mails every member of every board.

### Email rides on the in-app notification

An email is a copy of the in-app notification, sent when that notification is created. So the in-app toggle for an event gates both: with the in-app notification off there is no notification to copy, and the email toggle is inert. The settings UI disables it and says so rather than letting you turn on something that would quietly do nothing.

### What an email contains

Plain text only: no HTML part, no tracking, no images.

- **Subject:** the board name followed by the same sentence the bell shows.
- **Body:** repeats it, names the board and card, and links straight to the card (the same deep link the bell uses, so both land in the same place).
- **Footer:** links to your notification settings, and the message carries a `List-Unsubscribe` header pointing there.
- **Sender:** the address configured as the sender (`DEFAULT_FROM_EMAIL`, or the sender set in the admin UI). There is no separate notification sender.

### Who does not receive email

- Users with no email address on their account
- Deactivated users — their notification history is kept, their mail is not
- Deactivated users also get no new notification row; none is created for them
- Users whose address is unconfirmed, **when** the instance sets `EMAIL_VERIFICATION=mandatory`. Under the default `optional` policy unverified addresses are normal — the same instance already sends password-reset mail to them — so they still receive notification mail.

    Two things follow from that default, and they are the reason to consider
    `mandatory` on a public instance:

    - Notification mail carries board content (board names, card titles) to whatever address the account holder last saved, proved or not.
    - Because a member can set their own address to anyone's, a member could point notifications at a third party who never asked for them, with card titles they chose.

    Neither gives anybody access to a board they are not on, but `EMAIL_VERIFICATION=mandatory` closes both, and `NOTIFICATION_EMAIL_ENABLED=false` closes them outright.
- Everybody, when `NOTIFICATION_EMAIL_ENABLED=false`

### When mail fails

A delivery failure never breaks the action that caused it. Notifications are created inside the request's transaction; once it commits, the messages are handed to a background thread that sends them over a single connection with a socket timeout (`NOTIFICATION_EMAIL_TIMEOUT`, default 10 seconds). If the SMTP server is unreachable, misconfigured or rejects the credentials:

- the card update still succeeds;
- the in-app notification is still created;
- the failure is logged with a sanitized error code. Logs never contain a recipient address.

The send runs on a thread rather than inline because the timeout is applied per socket operation, not as a wall-clock total. A tarpitting relay can spend it again at every step of the conversation, which inline would mean a card assignment or drag-and-drop appearing to hang.

The trade-off is that delivery is explicitly **best-effort**: restarting or recycling a worker mid-send drops that batch. Set `NOTIFICATION_EMAIL_ASYNC=false` to send inline instead. Scheduled commands such as `notify_due_soon` do not need that: they wait up to 30 seconds for mail still being sent before they exit.

There is no retry and no queue: a notification email is only useful promptly, and a durable queue is not a dependency the OSS core takes on. If mail is failing, fix the SMTP configuration — **Site admin → Email** has a **Send test email** button.

### Extending delivery

Notification creation fires a `post_notification_created` signal, which is a stable extension point: additional delivery backends attach to it without modifying any file in this repository. See [Open core boundary](../architecture/open-core-boundary.md#oss-extension-points-implementation-status).

---

## Notification data model

Each notification stores structured metadata alongside the human-readable `verb` string:

- **`actor`** — the user who triggered the notification (e.g. the person who assigned the card or posted the comment). Shown in the notification feed as the actor's display name. Null for system-generated notifications such as staleness alerts.
- **`action_type`** — a machine-readable classifier for the event. Possible values: `assigned`, `mentioned`, `card_moved`, `stale`, `board_invite`, `due_soon`, `comment_added` *(`due_soon` and `comment_added` added in 1.2)*.

    It is useful for filtering or grouping notifications programmatically. Values are added over time, so a client that switches on this field must fall through to a generic rendering for one it does not recognize.

## Notification API

| Endpoint | Description |
|---|---|
| `GET /api/v1/notifications/` | List unread notifications for the current user (max 50) |
| `GET /api/v1/notifications/unread-count/` | Returns `{ "count": N }` |
| `POST /api/v1/notifications/mark-read/` | Mark notifications as read — body: `{ "ids": [1, 2] }` or `{ "all": true }` to mark all |

The `GET /api/v1/notifications/` response returns an array of objects with the following shape:

```json
{
  "id": 42,
  "verb": "You were assigned to \"Deploy v2.3\"",
  "card_id": 7,
  "card_title": "Deploy v2.3",
  "board_id": 1,
  "board_name": "Engineering",
  "actor": {
    "id": 7,
    "username": "alice",
    "display_name": "Alice",
    "avatar_url": ""
  },
  "action_type": "assigned",
  "mention_source": null,
  "read": false,
  "created_at": "2026-03-27T14:00:00Z"
}
```

The `action_type` field is a machine-readable classifier for the event. Possible values: `assigned`, `mentioned`, `card_moved`, `stale`, `board_invite`, `due_soon`, `comment_added` *(`due_soon` and `comment_added` added in 1.2)*, or `""` (empty string for legacy notifications created before action types were introduced). New values are additive; treat an unrecognized one as generic rather than as an error.

!!! note "Added in 1.1"
    The `actor` field (the user who triggered the notification) is included in the API response as a slim user object (#1007). It is `null` for system-generated notifications such as staleness alerts.
