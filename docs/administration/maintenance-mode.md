# Freeze writes during an upgrade without taking the instance down

<span class="vb-version" title="Added in 1.2">1.2+</span>

Turn on maintenance mode to put a Visiban instance into **read-only mode** for the duration of an upgrade or a migration. Reads, and the operator's own access, keep working throughout.

**Why it matters:** an operator can stop concurrent writes without stopping the instance.

**Go deeper:** for the API shape, see [Maintenance mode](../api/admin-settings.md#maintenance-mode) in the API reference.

## When to use it

Reach for maintenance mode when the thing you want to prevent is **concurrent writes**, not the upgrade itself. Examples: running a data-integrity script, or a migration that is technically zero-downtime-safe but you'd rather nobody move a card while it runs. It is the softer alternative to taking the instance fully offline.

**Yes, but:** if you're following the [Standard upgrade steps](upgrade.md#standard-upgrade-steps) or the [Zero-Downtime Upgrade Playbook](zero-downtime-upgrade.md), most 1.x releases don't need a maintenance window at all, because Visiban's migrations are additive-only by rule. Turn maintenance mode on only when you specifically want to freeze writes, and off again once you're done.

## Turning it on

From **Site admin → General → Maintenance**:

| Control | Effect |
|---|---|
| **Maintenance mode** toggle | When on, every write from a non-admin is rejected with `503 Service Unavailable` |
| **Message** | Plain-text notice (max 1000 characters) shown to everyone while maintenance mode is on |

**Yes, but:**

- **Maintenance mode toggle:** reads keep working.
- **Message:**
    - Leave it blank to use the built-in default.
    - The notice is public, so keep internal detail out of it (see below).

Turning the toggle **on** asks for inline confirmation ("Enable maintenance mode? All non-admin users will immediately lose write access."), since it is an instance-wide, immediate change. Turning it **off** does not prompt unless a window is scheduled (it then asks you to confirm, because turning it off cancels the window): only the transition that removes access is gated.

!!! tip "Put an end time in the message"
    A notice with no ETA frustrates people most: "changes are disabled" with no duration reads as trivial or alarming, depending on the reader. Say when you expect to finish, for example *"Upgrading to 1.2 — back by 14:00 UTC."*

The setting lives in the database, so it survives a restart and takes effect immediately for every worker. No service restart or cache wait is needed.

## Scheduling a window in advance

<span class="vb-version" title="Added in 1.3">1.3+</span>

Set a start time under **Site admin → General → Maintenance → Schedule**, and maintenance begins by itself at that time. Everyone signed in sees the start announced beforehand.

| Control | Effect |
|---|---|
| **Start** | When writes stop. It must be in the future and within 366 days. |
| **Expected end (optional)** | An estimate shown to people |
| **Schedule** (**Update schedule** once a window is set) | Saves the window. |
| **Cancel schedule** | Removes a window that is set. |

**Yes, but:**

- **Expected end:** it must be after the start and within 366 days.

Times are entered and shown in your [time zone preference](../features/user-settings.md), or your browser's when you have none, and stored as UTC.

- **Only the start is automatic.** Changes stay paused until an admin turns maintenance off. The expected end never ends anything, so a job that overruns is not cut short.
- **Turning maintenance mode off cancels the window**, whether it is active or still to come. The panel asks you to confirm when a window exists.
- **During a window the toggle reads On**, although nobody switched it. The effect is the same as turning it on by hand: the same notice, the same `503`, the same exemptions.
- **The Message stays hidden until the window starts.** The dates are public before then, on the same [`site-config` endpoint](../api/auth-registration.md#get-apiv1authsite-config) as the notice.

**How it works:** no scheduled job is involved. The start time is compared with the clock on every request, so there is nothing to set up and nothing that can fail to run. Keep the server clocks synchronized.

**Watch out:** schedule a window only once every backend pod runs 1.3. During a rolling upgrade from 1.2, a pod still on 1.2 does not know about the window and keeps accepting writes. Finish the rolling upgrade first: a change saved on a 1.2 pod can also take up to 60 seconds to reach 1.3 pods.

**Form rules:**

- Each date and time pair wraps on narrow screens.
- An expected end needs both a date and a time, or neither: a half-filled end is refused with "Enter an end date and time, or leave both blank."
- Once a window is scheduled the **Schedule** button reads **Update schedule**.
- If the window has already started, **Cancel schedule** asks first, because it also turns maintenance off ("Cancel the schedule? Maintenance is on now, so this also turns it off.").
- The time fields follow your browser's clock format, while the notice people see follows your time format preference.

### What people see before it starts

- A blue bar reads, for example, *"Maintenance starts Nov 3, 2:00 PM (your time). Changes will be paused until about 4:00 PM."* Without an expected end it says changes are paused until an admin ends maintenance.
- People can dismiss it. It comes back for the final hour before the start, when it cannot be dismissed.
- Once the window starts, the amber notice replaces it, with *"Expected back about 4:00 PM."* until that time passes.

## What everyone else sees

- **Reads keep working.** Boards, cards, comments and history stay visible. This is a read-only mode, not an outage, so nobody loses information they need mid-incident.
- **Writes are blocked** — creating, editing, moving, archiving and deleting all fail with a
  `503` and a `maintenance_mode` error. This covers the REST API and the MCP write tools alike.
- **Every signed-in user sees the notice** — a non-dismissible amber banner — until you turn
  maintenance mode back off.
- **The notice is public.** Anyone who can reach the instance can read it without signing in:
  it is returned by the public `GET /api/v1/auth/site-config/` endpoint and in the `503` body of
  any blocked write. Keep internal detail (hostnames, ticket links, names) out of it.
- **Site admins are exempt** and keep full read/write access, whether they're signed in
  through the browser or using a personal access token. Admins still see the notice, so they
  can tell at a glance that the instance is not in its normal state.

!!! warning "You cannot lock yourself out"
    Signing in, signing out, password reset, the forced password/username change flows, SSO
    login callbacks, the health probes and the whole admin API stay writable while maintenance
    mode is on. Turning it back off is always reachable, even from a signed-out browser.

    Self-registration, profile edits and token creation are **not** exempt — they are blocked
    like any other write. To stop new sign-ups specifically, use
    [Registration mode](admin-panel.md#registration-mode) instead.

## Known limitation: an already-open tab can lag behind

**Yes, but:** nothing pushes maintenance state to a browser tab that is already open. There is no WebSocket event for it. A tab learns the instance is in maintenance mode in one of these ways:

- **It tries to write.** The `503` response tells the client immediately, and the banner
  appears at that point.
- **It regains focus.** Coming back to a tab re-checks the instance settings (`/auth/site-config/`), throttled to at most
  once every 30 seconds, so a tab that was in the background picks up the change on refocus.
- **It is visible** *(1.3+)*. A visible tab re-checks the settings every 5 minutes, and once more
  within about 15 seconds of the start of a scheduled window it already knows about.

**Watch out:** a user who is idling on an open tab (not writing, not switching away) will not see the banner appear or disappear the instant you flip the toggle; it can take up to 5 minutes. Don't assume every open session updates the moment you act. If you need everyone to see the notice immediately, say so in another channel (chat, status page) rather than relying on the banner alone.

## Who turned it on? — the action log

<span class="vb-version" title="Added in 1.2">1.2+</span>

Every flip of the toggle is recorded, so an incident retrospective can answer "who put us into maintenance, and when did it end?" Each entry records the actor, the time, whether it went on or off, and the notice in force.

Read it from [`GET /api/v1/admin/action-log/`](../api/admin-action-log.md#action-log):

```bash
curl -s https://visiban.example.com/api/v1/admin/action-log/?action=maintenance_mode.enabled \
  -H "Authorization: Token vbn_…"
```

The same log also covers the other two instance-wide toggles — [registration
mode](admin-panel.md#registration-mode) and file uploads — so it is the single place to look
for "who changed an instance setting".

Changes made from the admin panel, the `maintenance_mode` management command below, and the
[Django admin](django-admin.md) are all recorded, each tagged with which route was used. A
command-line change has no signed-in user to attribute, so it is recorded with no actor and
`source: "cli"`.

!!! warning "An empty log does not prove nothing happened"
    A change written straight to the database — `manage.py shell`, or `psql` — has no actor to
    record and leaves no entry. Every route an operator would normally use is covered, but
    treat an empty log as "no audited path made this change", not as proof the setting was
    never touched.

Setting a value to the one it already holds is not recorded. The log holds real transitions only, so for maintenance turned on by hand, the gap between an `enabled` entry and the next `disabled` entry is the actual maintenance window.

*(1.3+)* **A scheduled window has no `enabled` entry**, because nobody acts when it starts. Its `disabled` entry carries `scheduled_start_at` instead: the freeze ran from that time to the time of the entry (or from an earlier `enabled` entry, when an admin had already turned maintenance on).

Setting, changing and canceling a window are recorded as `maintenance_window.scheduled`, `maintenance_window.changed` and `maintenance_window.canceled`, with the dates. Ending an active window writes both a `disabled` and a `canceled` entry.

The log covers the instance-wide settings on the Site admin → General section. It does **not** yet cover user management: granting site admin, deactivating an account, or issuing an invite link leaves no entry.

!!! warning "The audit write is part of the change"
    A setting change and its log entry commit together: if the entry cannot be written, the
    change is rejected rather than applied unrecorded. That is the right trade for an audit
    trail, but it means a database fault specific to the `admin_action_logs` table would block
    the admin panel, the management command *and* the Django admin from toggling maintenance
    mode — during exactly the incident when you need it. The last resort is then to write the
    setting directly, which bypasses the audit path (and so records nothing):

    ```sql
    UPDATE site_settings
    SET maintenance_mode = false,
        maintenance_scheduled_start_at = NULL,
        maintenance_expected_end_at = NULL
    WHERE id = 1;
    ```

    All three columns matter *(1.3+)*: clearing `maintenance_mode` alone leaves an active
    scheduled window blocking writes. On 1.2, set `maintenance_mode` only.

    Workers pick this up within 60 seconds, once the cached value expires — the usual instant
    invalidation does not run on this path. Use it only when every audited route is unavailable,
    and note what you did somewhere durable, because the log will not.

## Turning maintenance mode off from the shell

If the web UI is unreachable — a broken ingress, a bad deploy — maintenance mode can be
cleared from any container with database access:

```bash
# Show the current state, and any scheduled window (1.3+)
python manage.py maintenance_mode

# Turn it on, with a message
python manage.py maintenance_mode --on --message "Upgrading to 1.3 — back by 14:00 UTC."

# Turn it back off, and cancel any scheduled window (1.3+)
python manage.py maintenance_mode --off
```

The command cannot schedule a window; use the admin panel or the API for that.

Changes take effect immediately, as from the admin panel. This is the break-glass path for an operator with shell access but no working ingress.

The [Django admin](django-admin.md) is a second break-glass route: `Site settings` has exactly one row, and edits there use the same save path, so cache invalidation still fires. *(1.3+)* During a scheduled window the **Maintenance mode** box there is unticked, because nobody turned it on by hand: clear **Maintenance scheduled start at** to end the window.

## Related pages

- [Admin Panel](admin-panel.md#maintenance-mode) — the General section this control lives on, and the
  other instance-wide toggles alongside it
- [Maintenance mode](../api/admin-settings.md#maintenance-mode) — the API reference: request/response
  shapes, the `503` error body, and MCP behavior
- [Action log](../api/admin-action-log.md#action-log) — the audit trail of who changed which
  instance-wide setting, and when
- [Zero-Downtime Upgrade Playbook](zero-downtime-upgrade.md#3-when-this-playbook-doesnt-apply) — when maintenance mode is the right tool versus scaling to zero
- [Upgrading Visiban](upgrade.md#standard-upgrade-steps) — the Docker Compose upgrade sequence maintenance mode is designed to wrap
