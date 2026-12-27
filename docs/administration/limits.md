# Set upload, analytics and rate limits

Every limit on this page has a default that works out of the box; change one only when users hit it or your server needs tighter bounds.

**Why it matters:** These limits stop one user or one heavy request from filling the media volume, exhausting memory or flooding another server.

This page covers [import](limits-import.md#import-limits), [attachments](limits-attachments.md#attachment-limits), [analytics](limits-analytics.md#analytics-limits), [comments and checklists](#comment-and-checklist-limits), [card links](#card-link-write-limit), [requests whose client has gone](#requests-whose-client-has-gone), [webhooks](limits-webhooks.md#webhooks). Limits fixed in code and the scale tested are in [Application limits](application-limits.md). For pod and database capacity, see [Sizing](sizing.md).

## Limits on their own pages

- <a id="import-limits"></a><a id="import-with-files"></a>[Import limits](limits-import.md#import-limits)
- <a id="attachment-limits"></a><a id="storage-budgets"></a>[Attachment limits](limits-attachments.md#attachment-limits)
- <a id="analytics-limits"></a><a id="the-time-limit"></a><a id="sizing-analytics-for-your-pod"></a><a id="the-analytics-log-line"></a>[Analytics limits](limits-analytics.md#analytics-limits)
- <a id="webhooks"></a><a id="private-destinations"></a>[Webhooks](limits-webhooks.md#webhooks)

## Comment and checklist limits

<span class="vb-version" title="Added in 1.3">1.3+</span>

One card's comments and checklist items are capped, so a single member (or a leaked API token) cannot grow one card without bound, and with it the card detail response and every change-feed event that copies the card.

| Variable | Description | Default |
|---|---|---|
| `COMMENT_MAX_PER_CARD` | Most comments one card may hold | `1000` |
| `CHECKLIST_MAX_ITEMS_PER_CARD` | Most checklist items one card may hold | `500` |

**Yes, but:**

- **Both:** `0` = no limit. A negative value refuses to start.
- **Helm:** `backend.settings.commentMaxPerCard` and `backend.settings.checklistMaxItemsPerCard`.

In detail:

- A comment or checklist item past its cap gets `400` with `"code": "comment_quota_exceeded"` or `"code": "checklist_quota_exceeded"` and a readable `detail`, which the card detail panel shows; nothing is stored.
- The defaults are far above normal use, so an existing install keeps working.
- Lowering a cap never deletes anything. A card already over it keeps its rows and accepts new ones only once it is back under the cap.
- The count is checked while the card row is locked, so two creates racing for a card's last slot cannot both succeed.
- Board import (Visiban JSON and Trello) is not capped: it fills a board it is creating, bounded by the import size limit.
- Django admin adds of comments and checklist items are not capped (site admins only).
- There is no per-board or instance-wide byte budget for comments, checklist items or descriptions.

## Card link write limit

<span class="vb-version" title="Added in 1.3">1.3+</span>

Linking a card to a parent on another board, adding a child card to a parent (**Add child**), and removing a link from either end share a per-user rate limit.

Each link write records history on two cards and notifies two boards, which the general per-user API limit alone does not bound tightly enough.

| Variable | Description | Default |
|---|---|---|
| `CARD_LINK_THROTTLE_WRITE_RATE` | Card link writes per user | `300/hour` |

**Yes, but:**

- It counts link, Add child, child-side unlink and parent-side unlink together, written `<n>/<second|minute|hour|day>`; anything else refuses to start.
- It counts on top of the general per-user API limit; reading a card's children is not counted.
- Empty = the default. It applies in development (`DEBUG`) too, where the default is otherwise `9999/hour`.
- Helm: `backend.settings.cardLinkWriteRate`.

A write over the limit gets `429` with a `Retry-After` header and changes nothing. 300 an hour fills a parent to its 100-child cap three times over, so the default only refuses scripted churn.

## Requests whose client has gone

<span class="vb-version" title="Added in 1.3">1.3+</span>

When someone closes a tab or cancels a download, or a proxy gives up waiting, the server is told that the client has gone. Large reads then stop early; everything else finishes as usual. Nothing here needs configuring.

- **Analytics:** stops at its next check and frees its slot. See [Analytics limits](limits-analytics.md#the-time-limit).
- **Board and group exports:** stop at the next batch of 500 cards or history records. An export that stops while it is still being prepared is not added to the export history. One that stops after its download began stays there, and a CSV entry then shows the board's card count.
- **Changes** (an edit, a move, an import, a delete): are never stopped early for this, so a change is saved whole or not at all.

Your proxy must pass the disconnect on; nginx does by default (`proxy_ignore_client_abort off`). Without it, a request simply runs to its end.

A long request whose client has gone may log `took too long to shut down and was killed` at `WARNING`. The line refers to the closed connection, and no action is needed.
