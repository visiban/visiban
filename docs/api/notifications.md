# Read and clear your notifications over REST

`GET /api/v1/notifications/` returns your 50 most recent unread notifications; `POST /api/v1/notifications/mark-read/` with `{ "all": true }` clears them.

```bash
curl -H "Authorization: Token $TOKEN" http://localhost:8000/api/v1/notifications/unread-count/
# {"count": 5}
```

**Why it matters:** each notification type except `webhook_disabled` has its own `notif_*` preference on `PATCH /api/v1/auth/me/`, so check the toggle for the type you expect.

**By the numbers:** the list returns at most 50 notifications, unread only. Three endpoints, all authenticated: `GET /api/v1/notifications/`, `POST /api/v1/notifications/mark-read/`, and `GET /api/v1/notifications/unread-count/`.

**How it works:** Visiban creates notifications for board members when:

- A card is assigned to them (`notif_card_assigned`), or, since 1.3, a checklist item (same preference and `action_type` `assigned`; the `verb` reads `You were assigned a checklist item on "<card>": "<item>"`)
- They are @mentioned in a comment or card description (`notif_mentioned`)
- A card they own is moved to a different column or swimlane (`notif_card_moved`)
- A card they own is due within 24 hours (`notif_due_soon`) — *added in 1.2*
- A card they own has been in its column longer than that column's stale threshold (`notif_stale`; a card waiting until a date is left out until then unless an active blocking relation blocks it) — *added in 1.2; previously gated on `notif_due_soon`*
- They are invited to a board (`notif_board_invite`)
- Someone else comments on a card they created or are assigned to (`notif_comment_added`) — *added in 1.2*; suppressed when the same comment @mentions them
- A [webhook](webhooks.md) on a board they administer was turned off automatically (`webhook_disabled`) — *added in 1.3*.
    - Sent to each active account that administers the board (its owner, an admin member, or an admin through a group), and to the webhook's owner (the account that last set it up) while that account still administers the board.
    - Other site admins who only have instance-wide access are not notified. There is no preference to turn it off.
    - The `verb` is `A webhook on "<board>" was turned off (webhook #<id>, <reason>)`, where the reason code is `failures`, `cursor_expired`, `creator_lost_access` or `secret_unavailable`; it never contains the webhook's URL. `card_id` is `null`.

Each notification preference can be toggled individually via `PATCH /api/v1/auth/me/`. See [Authentication](auth-profile.md#patch-apiv1authme).

**How it works:** Assignment, @mention, due-soon, card-moved, and comment-on-a-watched-card notifications
can also be delivered by email, controlled by a parallel set of fields on the same
endpoint — `email_notif_card_assigned`, `email_notif_mentioned`, `email_notif_due_soon`,
`email_notif_card_moved`, `email_notif_comment_added` — all of which default to `false`.
An email is a copy of the in-app notification, so an `email_notif_*` field has no effect
while its `notif_*` counterpart is `false`. See
[Email notifications](../features/notifications.md#email-notifications).

**Yes, but:** `webhook_disabled` is the exception *(1.3+)*: it is always emailed, whatever these
fields say, but only to an active recipient with a **verified** address who still
administers the board. Its link opens the board's Webhooks settings
(`/boards/{id}?settings=webhooks`).

---

## Endpoints

### `GET /api/v1/notifications/`
List the 50 most recent **unread** notifications for the current user. Requires authentication.

Notifications referencing a board the requesting user no longer has access to are filtered from this list (and from `unread-count` below) — see #987.

**Watch out:** since 1.3, this request also marks those notifications **read**, so each one leaves your inbox for good instead of staying unread behind the filter.

- It only ever changes your own notifications.
- A notification stays read if your access to the board comes back later.
- A notification on a deleted board is deleted with the board, so the response is the same whether a board was deleted or your access was removed.
- `unread-count` does not mark anything; it already leaves those rows out.
- A [personal access token](auth-tokens.md#scopes) with only the `read` scope gets the same filtered list but marks nothing, because marking is a write.

**Response**
```json
[
  {
    "id": 1,
    "verb": "alice assigned you to \"Fix login bug\"",
    "actor": {
      "id": 7,
      "username": "alice",
      "display_name": "Alice",
      "avatar_url": ""
    },
    "action_type": "assigned",
    "card_id": 42,
    "card_title": "Fix login bug",
    "board_id": 3,
    "board_name": "Sales Pipeline",
    "mention_source": null,
    "read": false,
    "created_at": "2026-03-15T09:41:22Z",
    "target_available": true
  }
]
```

| Field | Type | Description |
|---|---|---|
| `id` | integer | Notification ID — used with `mark-read` |
| `verb` | string | Human-readable description of the event |
| `actor` | object / null | User who triggered the notification (slim shape: `id`, `username`, `display_name`, `avatar_url`). |
| `card_id` | integer / null | ID of the related card (null if the card has been deleted) |
| `card_title` | string / null | Card title at notification time (null if card deleted) |
| `board_id` | integer / null | ID of the related board |
| `board_name` | string / null | Board name (null if board deleted) |
| `action_type` | string | Machine-readable event type. |
| `needs_reassignment` rows | | One notification per board admin per board while that board has cards whose assignee can no longer be assigned. |
| `mention_source` | string / null | Since 1.3. Where a `mentioned` notification's @mention lives: `comment` or `description`. |
| `read` | boolean | Always `false` — this endpoint only returns unread notifications |
| `created_at` | string | ISO 8601 timestamp |
| `target_available` | boolean | Since 1.3. Whether you can still open the notification's link. |

**Yes, but:**

- **`actor`:** `null` for system-generated notifications (e.g. stale-card alerts). Added in 1.1.
- **`action_type`:**
    - One of `assigned`, `mentioned`, `card_moved`, `stale`, `board_invite`, `due_soon`, `comment_added`, `webhook_disabled`, `needs_reassignment` (`due_soon` and `comment_added` added in 1.2, `webhook_disabled` and `needs_reassignment` in 1.3).
    - Use this for programmatic filtering or i18n instead of parsing `verb`. The set may grow in future releases — clients must treat an unrecognized value as a generic notification (render `verb` as-is) rather than erroring.
- **`needs_reassignment` rows:**
    - Since 1.3. See [Needs reassignment queue](card-query.md#needs-reassignment-queue-since-13-3033). `card_id` and `card_title` are `null`; `board_id` and `board_name` name the board.
    - The `verb` carries a count only, never card titles (for example `3 cards need reassignment`, or `1 card needs reassignment`).
    - The row is updated in place as the count changes (and marked unread again when it does) and removed when the queue empties or you stop being a board admin.
- **`mention_source`:**
    - `null` for every other `action_type`, and for mentions recorded before 1.3. The set may grow, so treat an unrecognized value like `null`.
    - The web app and the notification email open a `comment` mention on the card's Comments and history tab (`?card=<id>&tab=comments`); a `description` mention or a `null` source opens the card on its default tab.
- **`target_available`:**
    - `true` for a notification with no board, and for one on a board you can access.
    - Because this endpoint marks unavailable notifications read before it lists, it normally returns `true` only; treat a row with `false` as gone and do not show it.
    - It never says why a target is unavailable: a deleted board and a board you lost access to look the same.

---

### `POST /api/v1/notifications/mark-read/`
Mark notifications as read. Requires authentication.

**Mark specific notifications**
```json
{ "ids": [1, 2, 3] }
```

**Mark all unread notifications**
```json
{ "all": true }
```

`all` is read as a boolean: `true`, `"true"` and `1` mark everything; `false`, `"false"`, `0`, `""`, `null` or no `all` use `ids`. *(1.3+)* Any other value returns `400 Bad Request` (before 1.3 any truthy value, `"false"` included, marked everything).

**Response** `{ "ok": true }`

**Watch out:** Since 1.2, a body that is not a JSON object, an `ids` value that is not a list, and an `ids` entry that is not an integer within the 64-bit range return `400 Bad Request` (they returned `500` before).

---

### `GET /api/v1/notifications/unread-count/`
Return the count of unread notifications for the current user. Used by the navbar bell badge. Requires authentication.

The count is uncapped and covers every unread notification on a board you can still access (plus notifications with no board). It can exceed the 50 the list endpoint returns. Since 1.3 (#1959), rows on boards you have lost access to no longer reduce the count when they fall inside the newest 50.

**Response** `{ "count": 5 }`
