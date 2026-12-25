# Get board changes pushed to your own URL

`/api/v1/boards/{board_pk}/webhooks/` lets a board admin register URLs that receive a signed `POST` for each board change-feed event.

```bash
curl -X POST -b cookies.txt -H "X-CSRFToken: $CSRF" -H "Content-Type: application/json" \
  -d '{"name": "Deploys", "url": "https://hooks.example.com/visiban", "event_types": ["card.moved"]}' \
  "https://visiban.example.com/api/v1/boards/3/webhooks/"
# 201 {"id": 12, ..., "url": "https://hooks.example.com/visiban", "secret": "whsec_…"}
```

**Why it matters:** your integration gets each change pushed to it, signed, in order, without polling.

**Yes, but:** delivery is at-least-once and best-effort with retry. Deduplicate on `X-Visiban-Event-Id`; read the [change feed](events.md) directly if you need every event with certainty.

**Go deeper:** setup, scheduling the dispatcher and the private-network setting are in [Features — Webhooks](../features/webhooks.md).

!!! info "Since 1.3"
    Webhooks are new in Visiban 1.3, and off unless the operator sets `WEBHOOKS_ENABLED=true`.

---

## Access

Checked in this order:

| Condition | Response |
|---|---|
| Not signed in | `401` (with `WWW-Authenticate: Token`) |
| No access to the board | `404` (the endpoint does not confirm the board exists) |
| Board role below admin | `403` |
| `WEBHOOKS_ENABLED` off (or `DEMO_MODE` on), any action but `status/` | `403 {"code": "webhooks_disabled"}` |
| A personal access token on a session-only action | `403 {"code": "session_required"}` |
| A subscription id that belongs to another board | `404` |

Board admins and site admins (`can_access_all_content`) may use every action.

**Watch out:** **Session-only** actions are the ones that choose where data goes or how it is signed: create, a `PATCH` that changes `url`, `reenable`, `rotate`, `end-overlap` and `test`. They refuse personal access tokens and any other non-session credential.

**How it works:** `reenable`, `rotate`, `end-overlap` and `test` refuse before the subscription is looked up, so a token gets `403`, not `404`, for an unknown id. A `PATCH` looks the subscription up first, because it has to read the body to see whether `url` is present, so a token gets `404` for an unknown id and `403` for a known one.

On the other actions a token needs the `read` scope for `GET` and `write` for `PATCH`, `DELETE` and `disable`.

## Endpoints

| Method and path | Session only | Notes |
|---|---|---|
| `GET status/` | | Always `200` for a board admin, whether webhooks are on or off. |
| `GET /` | | List the board's webhooks. Not paginated (at most 10 per board by default). |
| `POST /` | yes | Create. `201`. Throttle scope `webhook_config` (30/hour per user). |
| `GET {id}/` | | One webhook. |
| `PATCH {id}/` | only when `url` is present | Any of `name`, `event_types`, `url`. Throttle `webhook_config` when `url` is present. |
| `DELETE {id}/` | | `204`. |
| `POST {id}/disable/` | | Turn off; `disabled_reason` becomes `manual`. Idempotent. No notice is sent. |
| `POST {id}/reenable/` | yes | Body `{"resume_from": "cursor" \| "latest"}`, default `cursor`. |
| `POST {id}/rotate/` | yes | New signing secret, returned once. Throttle scope `webhook_config`. |
| `POST {id}/end-overlap/` | yes | Stop signing with the previous secret now, without a new one. *(since 1.3)* |
| `POST {id}/test/` | yes | Send a `webhook.test` event now. Throttle scope `webhook_test` (10/hour per user). |

**Yes, but:**

- **`POST {id}/end-overlap/`:** It is idempotent.

`PUT` is not supported.

**Watch out:** Throttled actions (`webhook_config`: create, a `PATCH` that includes `url`, rotate; `webhook_test`: test) answer `429` with a `Retry-After` header once the per-user limit is reached.

### `GET status/`

```json
{
  "enabled": true,
  "dispatcher_last_run_at": "2026-11-01T09:14:30.002000Z",
  "dispatcher_stale": false,
  "subscribable_event_types": ["board.created", "board.updated", "card.archived", "card.created", "..."],
  "disable_after_failures": 20,
  "test_timeout_seconds": 10.0
}
```

- `dispatcher_last_run_at` is when the dispatcher last finished (or, failing that, started) a run, or `null` if it never has.
- `dispatcher_stale` is `true` when that is `null` or older than `WEBHOOK_DISPATCHER_STALE_SECONDS` (300 by default).
- `disable_after_failures` and `test_timeout_seconds` are the server's `WEBHOOK_DISABLE_AFTER_FAILURES` and `WEBHOOK_TIMEOUT_SECONDS`, so a client can state them without guessing.
- `subscribable_event_types` is the complete list `event_types` may contain, sorted. It is the board-channel event registry minus per-user events, admin-only events, `ping` and `board.deleted`. Build pickers from it; it grows when new event types are added.

### The subscription object

```json
{
  "id": 12,
  "board": 3,
  "name": "Deploys",
  "url_display": "hooks.example.com/…/k3f9",
  "url_host": "hooks.example.com",
  "event_types": ["card.moved"],
  "enabled": true,
  "disabled_reason": null,
  "disabled_at": null,
  "last_delivered_event_id": 4182,
  "consecutive_failures": 0,
  "failing_since": null,
  "next_attempt_at": null,
  "last_attempt_at": "2026-11-01T09:14:31.551000Z",
  "last_success_at": "2026-11-01T09:14:31.551000Z",
  "last_error_code": "",
  "last_status_code": 204,
  "created_by": { "id": 7, "username": "maya", "display_name": "Maya", "avatar_url": "", "is_site_admin": false },
  "configured_by": { "id": 7, "username": "maya", "display_name": "Maya", "avatar_url": "", "is_site_admin": false },
  "created_at": "2026-11-01T09:10:00.000000Z",
  "updated_at": "2026-11-01T09:14:31.552000Z",
  "configured_at": "2026-11-01T09:10:00.000000Z",
  "secret_rotated_at": null,
  "previous_secret_expires_at": null
}
```

| Field | Meaning |
|---|---|
| `url_display` | `host/…/last4`: the host and the URL's last four characters. |
| `event_types` | Empty list = every subscribable type, including types added in later versions. |
| `disabled_reason` | `null` while enabled; otherwise `manual`, `failures`, `cursor_expired`, `creator_lost_access` or `secret_unavailable`. |
| `last_delivered_event_id` | The change-feed id the webhook has delivered (or skipped by type) up to. |
| `last_error_code` | `""`, or `connection_failed`, `tls_error`, `timeout` or `http_error`. |
| `last_status_code` | The HTTP status of the last attempt, or `null` when no response was received. |
| `configured_by` | The owner: the account whose board-admin standing keeps the webhook delivering. |
| `created_by`, `configured_by` → `is_site_admin` | `true` when that account is a site admin. *(1.3+)* |

**Yes, but:**

- **`url_display`:** It is just the host when there is no path. The rest is never returned after creation: for many services the path or query is the credential.
- **`last_delivered_event_id`, position:** It is a position on the webhook's own feed: the events `GET /boards/{id}/events/` shows a viewer, excluding per-user events.
- **`last_delivered_event_id`, skipped events:** Events no webhook receives (per-user and admin-only events) never move it, although delivery passes over them.
- **`last_delivered_event_id`, pruning:** Where every event up to this point was later removed by retention pruning, it can be lower than the last delivered id, never higher.
- **`last_error_code`:** Never the receiver's response or an exception message.
- **`configured_by`:** Set on create, URL change, rotate and re-enable. `null` once that account is deleted, and the webhook then turns off.
- **`is_site_admin`:** It is only on these two objects in webhook responses; the user objects elsewhere in the API do not carry it.

### `POST /` — create

Body: `url` (required), `name` (optional, at most 200 characters), `event_types` (optional, default `[]`).

The `201` response is the subscription object plus `url` and `secret`, with `Cache-Control: no-store`.

**This is the only response that contains them.** The secret is `whsec_` followed by 43 URL-safe characters.

**How it works:** A new webhook starts at the board's newest event, so `last_delivered_event_id` starts at the id of the newest event a webhook can receive: nothing earlier is delivered. On a board whose events have all been removed by retention pruning it starts at the highest removed id of such an event instead, and at `0` on a board that never had one.

**How it works:** *(1.3+, #2053)* The newest event is read once no write on the board is still in flight, waiting up to about 0.2 s, so every event that commits after the webhook is created is delivered. If a write is still open after the wait, the webhook starts after the newest committed event, and that write's event, written before the request, is not delivered. The same applies to `resume_from: latest`.

### `PATCH {id}/`

Send only the keys you change. Changing `url` validates it again, makes the caller the owner (`configured_by`), and leaves the secret unchanged.

*(1.3+)* A `PATCH` that includes `url`, even with the current value, also resets `consecutive_failures`, `failing_since`, the retry delay (`next_attempt_at`) and `last_error_code`, so the next run sends to the new URL without waiting. `last_status_code` and `last_attempt_at` still describe the last attempt made. A webhook that is turned off stays off (use `reenable`). A delivery already in flight to the old URL is not counted against the new one.

### `POST {id}/reenable/`

Resets the failure state and makes the caller the owner. On a webhook that is already on it does the same (and ignores `resume_from`).

| `resume_from` | Result |
|---|---|
| `cursor` (default) | Delivers what was missed since the webhook stopped. |
| `latest` | Skips to new events: delivery resumes after the board's newest event id or its highest pruned id, whichever is greater, and `last_delivered_event_id` becomes the newest such position a webhook can receive (as on create). |

**Yes, but:**

- **`cursor`, `409`:** `409 {"code": "cursor_expired"}` if an event after `last_delivered_event_id` that this webhook would have been sent was pruned from the feed, including when every missed event was pruned and nothing newer exists.
- **`cursor`, what does not count:** A pruned event of a type outside its current `event_types`, or one no webhook receives (per-user and admin-only events).

`409 {"code": "secret_unavailable"}` when the stored URL or secret can no longer be decrypted (the instance encryption key changed). Delete the webhook and create a new one.

**Taking over** *(a webhook turned off with `creator_lost_access`)* re-verifies the caller, who becomes its owner:

| Account | Needs | Refusals |
|---|---|---|
| Has a password | `"current_password"` in the body | `400 password_required`, `400 password_incorrect`; wrong passwords count against the same failed-attempt lockout as sign-in (`429`) |
| Signs in only through an identity provider | A sign-in with that provider in this session within allauth's reauthentication window | `403 recent_login_required`: run a [provider re-authentication](auth-connected-accounts.md#connected-accounts-reauth) (or sign in again with the provider), then retry the request |

The password is never echoed back or logged.

### `POST {id}/rotate/`

Returns the subscription object plus a new `secret`, with `Cache-Control: no-store`.

| Field | Type | Notes |
|---|---|---|
| `overlap_seconds` | integer, optional | How long the old secret keeps signing beside the new one: `0` to `604800` (seven days), default `0`. |

**With `overlap_seconds` above 0**, every delivery lists two signatures until `previous_secret_expires_at`, so a receiver holding either secret keeps working while you update it (see [Rotating without downtime](#rotating-without-downtime)). Once the time has passed the old secret never signs again and `previous_secret_expires_at` reads `null`. Its stored copy is then deleted by the next dispatcher run, by the next request a board admin makes to this board's webhook endpoints (`status` included), or by the daily `sweep_webhook_secrets` [scheduled job](../administration/scheduled-jobs.md) (since 1.3, #2119).

**Yes, but:** If you run none of the three (no dispatcher, no scheduler, and nobody opens the webhook API), the expired ciphertext stays stored, though it never signs again.

Only one previous secret is kept: rotating during an overlap replaces it with the secret being retired and starts a new window.

**With `0`, or an empty body**, the old secret stops signing immediately and any open overlap ends: a dispatcher run that started before the rotation stops before its next delivery. A delivery already in flight may still be signed with the old secret, and it is retried with the new one if your receiver rejects it. *(1.3+)* That rejection does not count as a failure or start a retry delay (the same holds for any delivery in flight across a `url` change or `reenable`).

If the current secret cannot be decrypted (or is empty), the rotation still succeeds, no overlap opens and `previous_secret_expires_at` is `null`.

!!! warning "If the secret leaked, use `overlap_seconds: 0` and replace it on your receiver"
    Visiban cannot revoke trust in a secret. Whoever holds a leaked secret can forge requests your receiver accepts until **your receiver** stops accepting that secret, whatever Visiban sends.

    `overlap_seconds: 0` only stops Visiban's own signatures with it. An overlap keeps those signatures going, so never use one to rotate away from a compromised secret.

A value out of range, or of the wrong type, is a `400` field error keyed `overlap_seconds`.

Changing a webhook's `url` also ends any open overlap: the new host never held the old secret, and requests signed with it could be replayed at the old receiver.

### `POST {id}/end-overlap/`

*Since 1.3.* Ends an open rotation overlap early, **without issuing a new secret**: once your receiver has the new secret, there is no need to wait for `previous_secret_expires_at`.

No body. Returns the subscription object (`200`), with `previous_secret_expires_at: null` and no `secret`.

**How it works:** After it, every delivery carries one signature, from the current secret, which is unchanged: your receiver keeps the secret it has.

**Watch out:** A dispatcher run already in progress keeps going and drops the second signature from its next delivery; one already in flight may still carry both. The stored previous secret is deleted at once. The owner (`configured_by`) does not change, because the destination and the current secret stay as they were.

With no overlap open it changes nothing and still answers `200`, so it is safe to retry. Like `rotate` it is session-only, so a personal access token gets `403 {"code": "session_required"}`.

Without it, a second rotation with `overlap_seconds: 0` also ends the overlap, but issues a new secret your receiver then has to install.

### `POST {id}/test/`

```json
{"ok": true, "code": null, "status_code": 204, "latency_ms": 340}
{"ok": false, "code": "http_error", "status_code": 500, "latency_ms": 85}
{"ok": false, "code": "timeout", "status_code": null, "latency_ms": null}
```

The request itself answers `200` whatever happened at the receiver. `code` is `null` on success, otherwise `connection_failed` (including a destination that is no longer allowed: it is re-checked at send time and reported the same way as a failed connection), `tls_error`, `timeout`, `http_error` or `secret_unavailable`. `latency_ms` is the time to the receiver's status line, or `null` when nothing answered.

Sends the event below, synchronously, with the same headers and signature as a real delivery. It does not move the cursor or count as a failure. A disabled webhook can be tested.

```json
{"id": 0, "event": "webhook.test", "data": {"subscription_id": 12, "board_id": 3}, "actor_id": null, "actor": null, "created_at": "2026-11-01T09:20:00.000000Z", "redacted_at": null}
```

### Validation errors

The refusals below carry the machine-error shape `{"detail": "...", "code": "..."}` with a string `code`. Other invalid input (a `name` over 200 characters, a `resume_from` other than `cursor` or `latest`, an `overlap_seconds` out of range) returns the standard DRF field-error object keyed by field name, with no `code`. A body that is not a JSON object is a plain `400`.

| `code` | When |
|---|---|
| `invalid_url` | The address text is unusable, with a `reason`. |
| `url_not_allowed` | The destination is not allowed. |
| `invalid_event_types` | Not a list of distinct strings from `subscribable_event_types`. |
| `limit_reached` | The per-board (10), per-user (25) or per-server (1000) cap. |

**Yes, but:**

- **`invalid_url`, `creds`:** The text contains a user name or password.
- **`invalid_url`, `http`:** `http://` while the operator allowlist is empty, so it can never be allowed.
- **`invalid_url`, `format`:** Anything else: not `https://`/`http://`, a bad port, whitespace, longer than 2048 characters.
- **`invalid_url`, no lookup:** Each is decided from the text alone, without a DNS lookup.
- **`url_not_allowed`, causes:** The host does not resolve (or not within the connect timeout), any of its addresses is private, local or reserved and not in `WEBHOOK_ALLOWED_PRIVATE_TARGETS`, or `http` or a port below 1024 other than 443 to a destination that is not allowlisted.
- **`url_not_allowed`, one answer:** All of these give one code, one message ("Visiban can't send to this address. If it should be allowed, ask your Visiban operator.") and one response time. It never names a resolved address.
- **`url_not_allowed`, timing:** Every such refusal is held until the DNS deadline (`WEBHOOK_REFUSAL_FLOOR_SECONDS`, default `WEBHOOK_CONNECT_TIMEOUT_SECONDS`), so neither the body nor the timing says which rule matched.

## Deliveries

### Request

```http
POST /visiban HTTP/1.1
Host: hooks.example.com
Content-Type: application/json
User-Agent: Visiban-Webhooks/1.3.0
X-Visiban-Event: card.moved
X-Visiban-Event-Id: 4182
X-Visiban-Board-Id: 3
X-Visiban-Subscription-Id: 12
X-Visiban-Timestamp: 1793524471
X-Visiban-Signature: v1=5e0c…

{"id":4182,"event":"card.moved","data":{...},"actor_id":7,"actor":{...},"created_at":"2026-11-01T09:14:03.118000Z","redacted_at":null}
```

The body is one row of the [change feed](events.md), exactly as `GET /boards/{id}/events/` returns it to a **viewer** with no per-user rows: member-private events, admin-only events and viewer-hidden fields are never included, whoever owns the webhook. See [Fields that depend on who is reading](events.md#fields-that-depend-on-who-is-reading).

| Header | Meaning |
|---|---|
| `X-Visiban-Event` | The event type. |
| `X-Visiban-Event-Id` | The change-feed id. **Your idempotency key**. |
| `X-Visiban-Board-Id`, `X-Visiban-Subscription-Id` | Which board and which webhook. |
| `X-Visiban-Timestamp` | Unix seconds when this request was signed. |
| `X-Visiban-Signature` | One or more comma-separated signatures, each `v1=` + hex HMAC-SHA256 of `"{timestamp}.{raw body}"`. |

**Yes, but:**

- **`X-Visiban-Event`:** Ignore types you do not recognize: new ones are added in minor releases.
- **`X-Visiban-Event-Id`:** Delivery is at-least-once, so the same id can arrive twice. `0` is the test event.
- **`X-Visiban-Signature`:** One value with the webhook's secret; during a [rotation overlap](#rotating-without-downtime), two: `v1=<new>,v1=<old>`.

### Response

Answer `2xx` within 10 seconds (`WEBHOOK_TIMEOUT_SECONDS`). Visiban reads only the status line; the response body is discarded and never stored.

A receiver also gets at most `WEBHOOK_HOST_MAX_PER_MINUTE` (120) deliveries a minute and `WEBHOOK_HOST_MAX_CONCURRENCY` (2) at once, counted per destination host across every board's webhooks on the server (since 1.3, #2055). A webhook whose host is at either limit waits for a later dispatcher run; that is not a failure, so it does not back off or count toward being turned off, and its events stay in order. See [Limits: Webhooks](../administration/limits-webhooks.md#webhooks).

**How it works:** Anything else is a failure, including `3xx`: redirects are not followed. After a failure the webhook retries the **same** event after 30 seconds, doubling up to an hour (each delay gets up to 10% added jitter), and later events wait behind it. After 20 consecutive failures or 24 hours of failing (the defaults of `WEBHOOK_DISABLE_AFTER_FAILURES` and `WEBHOOK_DISABLE_AFTER_HOURS`) it is turned off with `disabled_reason: "failures"`, and the board's admins get a `webhook_disabled` [notification](notifications.md) and an email.

### Ordering

Events for one webhook are delivered in increasing `X-Visiban-Event-Id` order, and none is skipped.

**How it works:** Ids are assigned when an event is written, not when it commits, so a lower id can commit after a higher one. The dispatcher never reads past an event that is still committing on the board, however long its transaction stays open, so the webhook's cursor never passes it (since 1.3, #2053; before that, a transaction held open longer than the settle window could land behind the cursor). It also waits `WEBHOOK_SETTLE_SECONDS` (10) before it sends an event, which only delays delivery.

## Verifying signatures

1. Read the raw request body as bytes, **before** any JSON parsing.
2. Compute HMAC-SHA256 of `timestamp + "." + body` with your secret, hex-encoded, and prefix `v1=`.
3. Split `X-Visiban-Signature` on commas and trim each value (a proxy may fold the header). Refuse more than 8 values.
4. Compare your signature with **each** value in constant time, and accept the request when **any** value matches. A scheme you do not recognize simply does not match; do not treat it as an error.
5. Refuse the request if `X-Visiban-Timestamp` is more than 5 minutes from your clock. That limits replay of a captured request.

=== "Python"

    ```python
    import hashlib
    import hmac
    import time

    TOLERANCE_SECONDS = 300
    MAX_SIGNATURE_VALUES = 8

    # headers: a case-insensitive mapping, such as Django's request.headers or Flask's request.headers.
    def verify(secret: str, headers, raw_body: bytes) -> bool:
        timestamp = headers.get("X-Visiban-Timestamp", "")
        signature = headers.get("X-Visiban-Signature", "")
        if not (timestamp.isascii() and timestamp.isdigit()):
            return False
        if abs(time.time() - int(timestamp)) > TOLERANCE_SECONDS:
            return False
        message = timestamp.encode() + b"." + raw_body
        expected = ("v1=" + hmac.new(secret.encode(), message, hashlib.sha256).hexdigest()).encode()
        values = signature.split(",")
        if len(values) > MAX_SIGNATURE_VALUES:
            return False
        matched = False
        for value in values:
            matched |= hmac.compare_digest(expected, value.strip().encode())
        return matched
    ```

=== "Node.js"

    ```javascript
    const crypto = require("node:crypto");

    const TOLERANCE_SECONDS = 300;
    const MAX_SIGNATURE_VALUES = 8;

    // rawBody must be the unparsed request body (a Buffer), e.g. express.raw({ type: "application/json" }).
    function verify(secret, headers, rawBody) {
      const timestamp = headers["x-visiban-timestamp"] || "";
      const signature = headers["x-visiban-signature"] || "";
      if (!/^\d+$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) {
        return false;
      }
      const expected =
        "v1=" +
        crypto.createHmac("sha256", secret).update(`${timestamp}.`).update(rawBody).digest("hex");
      const a = Buffer.from(expected);
      const values = signature.split(",");
      if (values.length > MAX_SIGNATURE_VALUES) {
        return false;
      }
      let matched = false;
      for (const value of values) {
        const b = Buffer.from(value.trim());
        if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
          matched = true;
        }
      }
      return matched;
    }
    ```

Test vector: secret `whsec_test`, timestamp `1700000000`, body `{"a":1}` gives
`v1=38877139021993b830af32feea6e18a8da83eb2f6e49ee50bd9e4cf4ca4d3789`.

The [Python and TypeScript clients](events.md#using-the-client) ship this check as `verify_signature` / `verifySignature` (experimental, and tested against the vector above), so a consumer that both polls and receives pushes can use one package.

### Rotating without downtime

Rotating with `overlap_seconds` lists both signatures, new first, with no spaces, over the same timestamp and body:

```http
X-Visiban-Signature: v1=<signature with the new secret>,v1=<signature with the old secret>
```

Your receiver holds **one** secret and needs no second setting: it accepts the request when any listed value matches. So the order of work is: rotate with an overlap, put the new secret in your receiver, and let the window end, or end it yourself with [`POST {id}/end-overlap/`](#post-idend-overlap) once the receiver has the new secret. Outside a window the header is a single value, byte-for-byte what it has always been.

!!! warning "A verifier that compares the whole header rejects every delivery during an overlap"
    Comparing `X-Visiban-Signature` as one string fails on `v1=a,v1=b`, **whichever secret the receiver holds**. Every snippet and client published before overlaps were added does that, and an un-upgraded receiver fails closed.

    No stable release carried those verifiers, which is why the format could change at all, but if you built a receiver against a development build or an earlier copy of these snippets, update it (or the client package) to the check above before you use an overlap. A rotation with `overlap_seconds: 0` never sends two values.

The header is not itself signed, so anything on the path could append a value. That is harmless: an appended value still has to match the HMAC of the timestamp and body under your secret.

## Stability

These endpoints are new in 1.3. The endpoints, the subscription object, the delivery headers, the body shape and the signature scheme may change in a 1.3 pre-release, and become part of the 1.x contract at 1.3.0 GA ([#2070](https://gitlab.com/visiban/visiban/-/issues/2070)). The delivery body is a change-feed row, so it follows the [change feed's stability rules](events.md#stability-and-versioning).
