# Webhooks

<a id="webhooks"></a>

<span class="vb-version" title="Added in 1.3">1.3+</span>

A board admin can register a URL that receives a signed HTTP `POST` for every change on the board. It lets you connect a board to Zapier, n8n, a Slack incoming-webhook bridge, or your own script without writing a polling loop.

**Why it matters:** an integration hears about a card move within seconds, with the same payload the [change feed](../api/events.md) returns, and can check that each request really came from your Visiban server.

!!! note "Off by default"
    Webhooks are disabled until an operator sets `WEBHOOKS_ENABLED=true` **and** starts the webhook dispatcher. While they are off, the board's **Webhooks** settings tab says so, and the API refuses every webhook action except the status check.

**Go deeper:** the endpoint reference, the payload, the headers and signature-verification code are in [API Reference — Webhooks](../api/webhooks.md).

## How delivery works

Each webhook is a cursor into its board's [change feed](../api/events.md). The dispatcher, a small background process, reads the events after the cursor in order, sends each one, and moves the cursor forward when your receiver answers with a `2xx` status. There is no separate queue.

What follows from that design:

- **Order.** Events reach one webhook in `event_id` order.
- **At least once.** If the dispatcher stops between sending an event and recording it, the event is sent again. Use the `X-Visiban-Event-Id` header to discard duplicates.
- **A failing receiver holds its own webhook back.** After a failure the webhook waits (30 seconds, then 1, 2, 4 minutes and so on, up to an hour) and retries the same event. Later events wait behind it, so order holds.
- **A slow receiver delays others only for a bounded time.** The dispatcher sends one request at a time.
    - *(1.3+)* In each run, one webhook keeps it for about 15 seconds (`WEBHOOK_SUBSCRIPTION_BUDGET_SECONDS`) plus the request already in flight, then the next webhook gets its turn. It gets further turns once the others have had one, while the run has time left.
    - Several slow receivers still add up, so other webhooks can be delayed, but none is skipped: a run that reaches its time budget leaves the rest for the next run, which starts with those that have waited longest.
- **Automatic turn-off.** After 20 failures in a row, or 24 hours of failing, the webhook is turned off and the board's admins are told (see [Notices](#notices)).
- **Starting point.** A new webhook starts with the next event. Nothing that happened before it was created is sent.
- **Latency.** Events are sent about 10 to 25 seconds after they happen. The dispatcher waits a few seconds so that events from slow transactions are not skipped.
- **Retention.** Events stay in the feed for `BOARD_EVENT_RETENTION_DAYS` (30 by default).
    - When history cleanup removes an event a webhook would have sent and has not sent yet, the webhook is turned off with the reason *fell too far behind*, rather than skipping what it missed.
    - This is exact: `prune_board_events` records the highest event it removed from each board per event type, so it applies even when every missed event was removed and nothing newer has happened. It also applies when the missed event is one whose delivery was failing.
    - A webhook that missed nothing keeps sending, however long it was idle or turned off. So does one when the only events removed were ones it would never have been sent (another person's stars or saved filters, admin-only events, or types it does not subscribe to).
    - The types are the ones it subscribes to now, so adding a type whose removed events are past the webhook's position turns it off the same way. A record with no type detail does not say what was removed, so it counts for every webhook.
    - If you schedule `prune_board_events` from host cron or a separately pinned image, keep it on the same version as the backend: an older pruner removes events without recording them, and a webhook then cannot report the loss.
- **Deleting the board** deletes its webhooks. A `board.deleted` event is never sent.

Delivery is best-effort with retry. If your integration needs every event with certainty, have it read the change feed itself; webhooks are the convenient path, not the guaranteed one.

## What is sent

Every request body is one change-feed event, exactly as [`GET /boards/{id}/events/`](../api/events.md) returns it to a **viewer**. Its `data` is the event's WebSocket payload; see the [event reference](../api/websockets.md#event-reference) for each event's shape. A `card.moved` body looks like this:

```json
{
  "id": 4182,
  "event": "card.moved",
  "data": {
    "card": { "id": 311, "column": 14, "swimlane": 3, "position": 0, "...": "..." },
    "movement": { "from_column": 12, "to_column": 14, "...": "..." },
    "sibling_positions": [{ "id": 305, "position": 1, "version": 4 }]
  },
  "actor_id": 7,
  "actor": { "id": 7, "username": "maya", "display_name": "Maya", "avatar_url": "" },
  "created_at": "2026-11-01T09:14:03.118000Z"
}
```

The receiver is outside the board, so it gets the narrowest view the board offers, whoever set the webhook up:

- Members' private activity (stars, saved filters) is never sent.
- Admin-only events (share-link changes) are never sent.
- Fields a viewer cannot see, such as moderator flags and admin-only swimlane values, are removed.

You can limit a webhook to some event types. **All events** also includes event types added in later versions; receivers should ignore an `event` they do not recognize.

An event's `data` can also gain fields in a later version, so receivers should ignore keys they do not recognize. For example, since 1.3 a `card.moved` body carries `sibling_positions`, the other cards whose position the move changed (see [Sibling positions on `card.moved`](../api/websocket-events-cards.md#sibling-positions-on-cardmoved-since-13)).

## Set up a webhook (board admins)

1. Open the board, then **Board settings → Webhooks**.
2. Choose **Add webhook**, paste the receiver's address, and choose **All events** or **Only these events**.
3. Choose **Create webhook**. Visiban shows the **signing secret once**, above the list.

    Copy it into your receiver, tick **I've stored this secret somewhere safe**, then choose **Done**. Until you tick it, Board settings will not close by accident: Escape and Close ask first. If you lose the secret, rotate it.
4. Open the webhook with **Manage** and choose **Send test event**. Visiban sends a `webhook.test` event straight away and shows what your receiver answered and how long it took.

After you save, Visiban shows the address only as `host/…/last4`, because webhook addresses often carry a token. To change it, enter the full new address.

### Rotate a signing secret

Open the webhook with **Manage**, choose **Rotate secret…**, then one of:

- **Keep old secret for 24 hours.** Visiban signs each delivery with both secrets for 24 hours, so your receiver keeps working while you give it the new one. The webhook shows **Old secret still signed until…** while this lasts.

    Your receiver's check must accept any signature the header lists ([how to verify](../api/webhooks.md#verifying-signatures)); one that compares the whole header rejects every delivery during those 24 hours. The API allows up to seven days.
- **Revoke old secret now.** Only the new secret signs from now on, and your receiver rejects deliveries until you update it.

Either way the new secret is shown once, so until it arrives you can't close Board settings, switch tabs or go back to the list. Rotating again during the 24 hours keeps only the secret you just replaced, so update your receiver right after. Changing the webhook's address ends the overlap too.

Once your receiver has the new secret you don't have to wait out the 24 hours: the API's [`end-overlap`](../api/webhooks.md#post-idend-overlap) action stops signing with the old secret straight away, without issuing another new one (since 1.3).

If the server takes more than 20 seconds to answer a create or a rotation, Visiban offers **Leave anyway**. Leaving then is safe for the board, but the change may still go through on the server, and its secret can't be shown to you.

The Webhooks tab says so when you come back, and reloads the webhooks from the server so what it shows (including **Old secret still signed until…**) is current. Rotate again to get a secret you can copy. Visiban never gives up on the request by itself, because a request it stopped waiting for could still land.

If a rotation reports that it couldn't be confirmed, it may have gone through with its response lost, and that secret can't be shown. If that happened with **Keep old secret for 24 hours**, the webhook shows **Old secret still signed until…**, as long as Visiban could re-read it after the error; reload the page if you are unsure. Rotate again to get a secret you can copy, then update your receiver right away, because a second rotation stops signing with the secret your receiver holds.

!!! warning "If the secret leaked, revoke it and replace it on your receiver"
    Visiban can't revoke a secret for you. Anyone holding it can forge requests that your receiver accepts until your receiver stops accepting it. **Revoke old secret now** only stops Visiban's own signatures with it, so replace the secret on your receiver as well.

Creating a webhook, changing its address, turning it back on and rotating its secret need a signed-in browser session; a personal access token cannot do them. Listing, changing the event types, turning off and deleting work with a token too.

### Who owns a webhook

A webhook keeps delivering only while the person who last set it up (created it, changed its address, rotated its secret, or turned it back on) is still an active admin of the board. If that person loses admin access, by demotion, removal from the board or a group, deactivation, account deletion or a forced password change, the webhook is turned off at its next run.

Another board admin can **take it over**: that turns it back on with them as the owner, and asks for their current password first (or, for an account that signs in through SSO, a fresh SSO sign-in).

- If your SSO sign-in is more than a few minutes old, the confirm offers **Continue with** your provider: it takes you through the provider and brings you back to the same webhook, where you confirm the take-over (1.3).
- Only providers your account is connected to and the instance still has configured are offered; with none, sign out and sign in again instead.
- If you cancel at the provider, or the sign-in fails, you come back to the same confirm with a message and can try again.

### Notices

When a webhook is turned off automatically, every admin of the board gets an in-app notification and an email. So does the person who last set the webhook up, if they still administer the board (a site admin who isn't a member, for example).

The email is sent whatever your email notification settings are, but only to a verified address.

The notice says exactly three things: the board, the webhook's number, and the reason code with its plain-language label. It never contains the address, the host, or anything the receiver sent back. **Open board settings** in the notification goes straight to the Webhooks tab.

The email has a plain-text part and, since 1.3, a simple HTML part with the same three facts in a table, one **Open Board settings** button, and a footer saying why it was sent despite your email settings. It has no images or remote content. This is the only notification email with an HTML part: the others stay plain text, because their text includes card titles and names that an HTML email would have to escape perfectly every time (#2066).

Turning a webhook off yourself sends no notice.

### Turn on again

Turning a webhook back on is always confirmed, and the confirmation says what will happen:

- After **repeated delivery failures** or a manual turn-off: sending resumes with the events it missed.
- After it **fell too far behind** (history cleanup removed events it had not sent): it starts with new events, and the gap is never sent.
- After **its creator lost access**: you take it over (see above).

A webhook turned off because its stored address or secret can no longer be read (usually after the server's secret key changed) cannot be turned back on. Delete it and create a new one.

### When another admin changes a webhook

Since 1.3, an open Webhooks tab follows changes made elsewhere, by another board admin or by the dispatcher (a webhook starting to fail, recovering, or being turned off), without a reload.

- A changed row is marked **Changed just now**.
- If the webhook you have open was deleted elsewhere, the tab says so and offers **Back to all webhooks**.
- An open create form, confirmation or secret you have not stored yet is never replaced by an update.
- Updates are not stored, so anything sent while the board's live connection was down would be missed: the tab reloads the list when that connection reconnects, and also when the browser window regains focus.
- A changed row is marked **Changed just now · by Maya** for 30 seconds; the name comes from the board's members, and a person who is not a member reads as "by another admin" (a change by the dispatcher names no one).
- While the board's live connection is down, a banner reads **Live updates paused · Updated N min ago** with a **Refresh** button, and it clears when the connection returns.
- After a reconnect, a dismissible banner says how many webhooks changed while you were away, for example "3 webhooks changed while you were away". A webhook that is still failing, with only its failure count higher, does not count as changed.
- If another admin changes the webhook you have open, a dismissible banner on its page says so: "This webhook was changed elsewhere by Maya. It is now turned off."

Each of these is announced to screen readers once. Only board admins receive these updates, and they never carry the address or a secret ([`webhook.changed`](../api/websocket-events-access.md#webhook-events-since-13)).

## For operators

### Turn webhooks on

Set `WEBHOOKS_ENABLED=true` on the backend and start the dispatcher. Webhooks cannot be enabled on a public demo (`DEMO_MODE`): the backend refuses to start with both.

=== "Docker Compose"

    Add to `.env`:

    ```bash
    WEBHOOKS_ENABLED=true
    COMPOSE_PROFILES=webhooks          # comma-separate with scheduler / letsencrypt
    ```

    Then `docker compose -f docker-compose.prod.yml up -d`. The `webhook-dispatcher` service runs `manage.py dispatch_webhooks --loop --interval 15`.

=== "Helm"

    ```yaml
    backend:
      settings:
        webhooksEnabled: true
    webhooks:
      dispatcher:
        enabled: true
    ```

    This renders a one-replica `webhook-dispatcher` Deployment. By default the chart adds no egress policy for it, so if you enforce egress NetworkPolicies, allow that pod to reach your webhook destinations. The chart also has an optional one: see [Dispatcher egress policy](#dispatcher-egress-policy-kubernetes).

=== "Host cron"

    Run one pass a minute; it exits after at most about a minute, plus up to 30 seconds if a notice email is still sending:

    ```cron
    * * * * * cd /app && python manage.py dispatch_webhooks
    ```

Running more than one dispatcher at once is safe: each webhook is claimed by one dispatcher at a time, so no event is sent twice because of an overlap.

The **Webhooks** tab warns board admins when the dispatcher has not run for five minutes (`WEBHOOK_DISPATCHER_STALE_SECONDS`), so a stopped dispatcher does not go unnoticed.

### Private and LAN destinations

By default a webhook may only target public internet addresses over `https`. Visiban checks every address the URL's host resolves to, when the webhook is saved and again on every delivery, and connects only to the address it checked. Redirects are not followed.

To let webhooks reach a service on your own network, such as a self-hosted n8n, list it in `WEBHOOK_ALLOWED_PRIVATE_TARGETS`:

```bash
WEBHOOK_ALLOWED_PRIVATE_TARGETS=n8n.lan,192.168.10.0/24
```

- A **hostname** entry admits that exact host on a private address (RFC 1918, carrier-grade NAT `100.64.0.0/10`, IPv6 unique-local, or IPv6 site-local).
- A **CIDR or IP** entry admits private addresses inside it.
- **Loopback, link-local and cloud metadata addresses** are admitted only by an exact single-address entry, such as `127.0.0.1` or `::1/128`. A range never admits them.
- `http://` and ports below 1024 other than 443 are allowed only for allowlisted destinations.
- `0.0.0.0/8`, multicast and reserved ranges are never admitted. A `/0` or a public range is a startup error (`webhooks.E002`).

A board admin who tries to save a destination that is not allowed sees one message, which says to ask the operator. It does not name this setting, and it is the same whatever the reason, so it reveals nothing about the network.

### Behind a TLS-inspecting proxy

If outbound HTTPS goes through a proxy that re-signs it with a corporate root CA (Zscaler, Netskope and similar), every delivery fails with `tls_error` until the server trusts that root. Set `OUTBOUND_TLS_EXTRA_CA_FILE` (Helm: `backend.outboundTls.extraCA`); the root is added to the public ones, and the address checks, pinning and hostname verification above are unchanged. See [Running behind a TLS-inspecting proxy](../administration/tls-inspecting-proxy.md).

### Through an egress proxy

Added in 1.3. If your network requires every outbound connection to go through an explicit proxy, set `WEBHOOK_EGRESS_PROXY` (Helm: `backend.settings.webhookEgressProxy`) on every service that runs the backend image, including the dispatcher:

```bash
WEBHOOK_EGRESS_PROXY=http://proxy.internal:3128
# with a proxy account (percent-encode special characters):
# WEBHOOK_EGRESS_PROXY=http://$PROXY_USER:$PROXY_PASSWORD@proxy.internal:3128
```

Unset, webhooks are delivered directly. `HTTPS_PROXY` and `HTTP_PROXY` are never read for webhooks, so a proxy exported for other tools does not change where webhooks go.

Only an `http://` proxy address with an explicit port is accepted; `https://` (TLS to the proxy) and SOCKS proxies are refused. A malformed value stops the server at startup with `ImproperlyConfigured: WEBHOOK_EGRESS_PROXY: <reason>`, which never repeats the value.

The Helm chart does not pattern-check the value either, because Helm prints a rejected value, password included, into CI and GitOps logs; the check happens at startup, where the error never repeats it.

**How a delivery goes through the proxy:**

1. Visiban checks the destination exactly as it does without a proxy: it resolves the name and refuses the delivery if any address is private, loopback, link-local, a cloud metadata endpoint or otherwise not allowed (see [Private and LAN destinations](#private-and-lan-destinations)). A refused destination never reaches the proxy.
2. It asks the proxy for a tunnel with `CONNECT <checked IP>:<port>`, the address it just checked, not the hostname. The proxy has nothing to look up, so a name that resolves somewhere else on a second lookup cannot redirect the delivery.
3. TLS to the receiver runs end to end inside the tunnel, with the same SNI and hostname verification as a direct connection. `http://` destinations (only ever allowlisted private ones) go through a tunnel too, so the proxy never receives the webhook URL on a request line.

Redirects are still not followed. A proxy that refuses the tunnel (`403`, `407`) or can't be reached shows as `connection_failed` on the webhook.

**The trade-offs:**

- **Your proxy sees an IP address, not a name.** Rules on the proxy that allow destinations by domain name (Squid's `dstdomain`, for example) don't match a `CONNECT` to an IP address. Allow the receivers by address, or use rules that read the TLS SNI name (Squid `ssl_bump peek` with `ssl::server_name`), which Visiban sends as the receiver's hostname.
- **The proxy itself is trusted.** Visiban checks the destination before it contacts the proxy, but it cannot see what the proxy does with the tunnel. A proxy can still log which address and port each webhook went to, refuse or delay deliveries, and, if it inspects TLS, read everything, including the URL path and token and the signed body. A TLS-inspecting proxy also needs its root in `OUTBOUND_TLS_EXTRA_CA_FILE` (see [Behind a TLS-inspecting proxy](#behind-a-tls-inspecting-proxy)).
- **The proxy's own address is not checked.** It is your setting, and it is usually on a private network, so the private-address rules don't apply to it.
- **Allowlisted private destinations go through the proxy too.** There is no bypass list: with the setting on, every delivery uses the proxy, so the proxy must be able to reach any destination in `WEBHOOK_ALLOWED_PRIVATE_TARGETS`. Many proxies only allow `CONNECT` to port 443 by default (Squid's `SSL_ports`); allow the other ports your receivers use.
- **The password is in an environment variable.** A user name and password in the URL are sent to the proxy only, as `Proxy-Authorization`. Visiban does not log them or send them to the receiver. On Helm the value renders into the pod spec in plain text, so prefer a proxy that admits the dispatcher by its source address.

The reasoning behind this design is in [Webhooks tunnel through a proxy to the checked address](../adr/0030-webhooks-proxy-checked-address.md#webhooks-tunnel-through-a-proxy-to-the-checked-address).

### Dispatcher egress policy (Kubernetes)

Added in 1.3. The dispatcher already checks every destination address itself, so this is a second layer: an optional Kubernetes NetworkPolicy that stops the dispatcher pod reaching cluster-internal ranges even if that check were bypassed.

It is off by default and needs a CNI that enforces NetworkPolicy (Calico, Cilium). It does nothing on kind's default networking.

```yaml
webhooks:
  dispatcher:
    enabled: true
    networkPolicy:
      enabled: true
```

With it on, the dispatcher pod may reach:

- DNS,
- the chart's own PostgreSQL and Valkey pods,
- public addresses, except the ranges in `webhooks.dispatcher.networkPolicy.denyCIDRs` (and `denyCIDRsIPv6`): `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, `169.254.0.0/16`, `127.0.0.0/8`, and the IPv6 unique-local, link-local and loopback ranges,
- anything inside `webhooks.dispatcher.networkPolicy.allowedCIDRs`.

Everything else is refused, including the Kubernetes API and other pods in the cluster.

The policy is never rendered in public demo mode (`demo.enabled`): there the demo egress policy already limits the dispatcher, like every other Visiban pod, to DNS and the chart's own datastores, and this policy's public egress rule would widen that.

!!! warning "Keep `WEBHOOK_ALLOWED_PRIVATE_TARGETS` and `allowedCIDRs` in step"
    A private destination in `WEBHOOK_ALLOWED_PRIVATE_TARGETS` (`backend.settings.webhookAllowedPrivateTargets`) is admitted by the application, but the network policy still blocks it. Add its address to `allowedCIDRs` too, for example `["192.168.10.0/24"]`.

    The same applies to an external PostgreSQL or Valkey on a private address (`externalDatabase`, `externalRedis`): without an `allowedCIDRs` entry the dispatcher loses its database. With `WEBHOOK_EGRESS_PROXY` set, add the proxy's address too, or every delivery fails with `connection_failed`.

If your pod, service or node ranges are not in the default deny list, replace `denyCIDRs` with the ranges your cluster uses. Some CNIs do not apply `ipBlock` rules to pod IPs, so the policy is defense in depth; the application-level check remains the primary control.

### Limits and tuning

All settings, with their defaults, are in [Limits: Webhooks](../administration/limits-webhooks.md#webhooks): timeouts, retry and turn-off thresholds, and caps of 10 webhooks per board, 25 per user and 1000 per server.

Since 1.3 the dispatcher also limits what one receiver gets, however many boards point webhooks at it: at most `WEBHOOK_HOST_MAX_PER_MINUTE` (120) deliveries a minute and `WEBHOOK_HOST_MAX_CONCURRENCY` (2) in flight at once, per destination host. A webhook whose host is at a limit waits for a later run; it is not a failure, so it neither backs off nor moves toward being turned off.

**How the limit counts:**

- The counters live in the shared cache (Valkey), so they add up across dispatcher replicas. Without a shared cache, or while Valkey is down, each dispatcher process enforces the limits on its own, and the per-minute count holds across runs of that process.
- Hosts are compared by name (ignoring case and a trailing dot), so two names for one address are counted separately.
- The budget belongs to the receiver and is shared by every board on the instance: if one board's webhooks use all of a host's deliveries for a minute, other boards' webhooks to that host wait too, until that host's minute has room again.

**How waiting webhooks take turns:**

- Each run starts with the webhooks that have waited longest, and a webhook that the limit stopped before it sent anything keeps its place in that order, so it goes ahead of the webhooks that did send.
- A turn is not an equal share: one webhook's turn can use a whole minute's budget (up to `WEBHOOK_MAX_EVENTS_PER_RUN` events), and the next waiting webhook goes next.

This matters most for a shared hosted receiver such as Slack or a SaaS automation service, where every board's webhooks to it share one budget. Raise `WEBHOOK_HOST_MAX_PER_MINUTE` for a receiver many boards share (see [Configuration](../administration/limits-webhooks.md#webhooks); on Helm, `backend.settings.webhookHostMaxPerMinute`).

The run log reports how many webhooks waited, never which host. Test events are not counted. Set either to `0` to turn that limit off.

### Secret key rotation

Webhook URLs and secrets are stored encrypted with a key derived from `DJANGO_SECRET_KEY`, unless `VISIBAN_SECRET_ENCRYPTION_KEY` is set. Rotating the key without that variable makes every stored webhook unreadable; each one turns off with *stored secret could not be decrypted* and must be recreated. See [Secret rotation](../administration/secret-rotation.md).
