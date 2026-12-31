# Read the admin action log

<a id="action-log"></a>

Read the audit trail of instance-wide admin actions.

> **Added in 1.2**

## `GET /api/v1/admin/action-log/`

Return the audit trail of instance-wide admin actions, newest first. Site-admin only — an
audit trail of privileged actions is itself sensitive, since it shows when the instance was
unattended and who holds admin rights.

Read-only: there is no write or delete endpoint. Rows are appended by the actions themselves,
and an audit log an admin can edit is not evidence of anything.

**Query parameters**

| Param | Description |
|---|---|
| `action` | Return only rows with this action. An unrecognized value is a `400`. |
| `offset` / `page_size` | Standard pagination (default 50, max 200). |

**Yes, but:** an unrecognized `action` is not an empty page.

**Response**
```json
{
  "count": 2,
  "offset": 0,
  "page_size": 50,
  "results": [
    {
      "id": 2,
      "action": "maintenance_mode.disabled",
      "actor_id": 4,
      "actor_username": "alice",
      "source": "admin_api",
      "metadata": { "message": "Upgrading to 1.2 — back by 14:00 UTC." },
      "created_at": "2026-09-18T14:02:11Z"
    }
  ]
}
```

| Field | Type | Description |
|---|---|---|
| `id` | integer | Unique row id |
| `action` | string | What happened, as `<subject>.<verb>` — see the table below |
| `actor_id` | integer / null | User who performed the action; `null` when the action has no recorded actor. |
| `actor_username` | string | Username captured at the time of the action; `""` when the action has no recorded actor |
| `source` | `"admin_api"` / `"django_admin"` / `"cli"` / `"email_link"` | Which path was used. `email_link` *(1.3+)*: a site admin opened the confirmation link they had asked for |
| `metadata` | object | Action-specific detail. Keys are additive-only |
| `created_at` | string | ISO 8601 timestamp |

Limits and exceptions:

- **`actor_id`:**
    - Most management commands record no actor; `purge_card_history` records the superuser named by its `--actor` option.
    - May reference an account that has since been deleted.

**Errors**

| Status | Body | When |
|---|---|---|
| `400 Bad Request` | `{"detail": "'<value>' is not a valid action.", "code": "invalid_query_param"}` | The `action` query param does not match one of the values in the table below |

**Actions**

| `action` | `metadata` |
|---|---|
| `maintenance_mode.enabled` | `{"message": "<the notice users will now see>"}` |
| `maintenance_mode.disabled` | `{"message": "<the notice users saw during the window>"}`, plus `"scheduled_start_at": "<ISO 8601>"` when it ends a scheduled window that had begun *(1.3+)* |
| `maintenance_message.changed` | `{"from": "...", "to": "..."}` |
| `maintenance_window.scheduled` | `{"scheduled_start_at": "<ISO 8601>", "expected_end_at": "<ISO 8601>"}` *(1.3+; `expected_end_at` is `null` when not given)* |
| `maintenance_window.changed` | `{"from": {…}, "to": {…}}`, each with the two dates above *(1.3+)* |
| `maintenance_window.canceled` | The two dates of the window that was canceled *(1.3+)* |
| `registration_mode.changed` | `{"from": "open", "to": "closed"}` |
| `uploads_enabled.enabled` | `{}` |
| `uploads_enabled.disabled` | `{}` |
| `pat_max_lifetime.changed` | `{"from": null, "to": 90}` *(1.3+)* |
| `pat_default_lifetime.changed` | `{"from": 30, "to": null}` *(1.3+)* |
| `docs_base_url.changed` | `{"from": null, "to": "https://docs.example.internal/visiban"}` *(1.3+)* |
| `require_email_confirmation.enabled` | `{"from": null, "to": true}` *(1.3+)* |
| `require_email_confirmation.disabled` | `{"from": true, "to": false}` *(1.3+)* |
| `email_settings.source_changed` | `{"from": "env", "to": "database"}` |
| `email_settings.server_changed` | `{"from": "old.example.org:587 (starttls)", "to": "smtp.example.org:465 (ssl)"}` |
| `email_settings.from_email_changed` | `{"from": "...", "to": "..."}` |
| `email_settings.username_changed` | `{}` |
| `email_settings.password_changed` | `{}` |
| `email_settings.test_sent` | `{"result": "success"}` or `{"result": "failure"}` |
| `user.password_set` | `{"target_id": 42, "target_username": "jordan"}` |
| `user.password_disabled` | `{"target_id": 42, "target_username": "jordan"}` |
| `card_history.purged` | `{"selector": {"card_uid": "3f9a0c1d2e4b5a69", "board_id": 42, "board_uid": "a1b2c3d4e5f60718", "since": null, "before": "2026-01-01T00:00:00+00:00", "include_live_cards": false}, "deleted_count": 12, "deleted_block_count": 2, "redacted_event_count": 30}` |
| `user.site_admin_granted` | `{"target_id": 42, "target_username": "jordan"}` *(1.3+)* |
| `user.site_admin_revoked` | `{"target_id": 42, "target_username": "jordan", "site_invite_links_revoked": 2}` *(1.3+)* |
| `user.all_content_granted` | `{"target_id": 42, "target_username": "jordan"}` *(1.3+)* |
| `user.all_content_revoked` | `{"target_id": 42, "target_username": "jordan"}` *(1.3+)* |
| `user.deactivated` | `{"target_id": 42, "target_username": "jordan", "site_invite_links_revoked": 2}` *(1.3+)* |
| `user.reactivated` | `{"target_id": 42, "target_username": "jordan"}` *(1.3+)* |
| `invite_link.created` | `{"invite_id": 7, "delivery": "link", "single_use": false, "expires_at": "2026-12-18T12:00:00+00:00"}` *(1.3+)* |
| `invite_link.revoked` | `{"invite_id": 7, "delivery": "link", "reason": "admin"}` *(1.3+)* |
| `legacy_token.revoked` | `{"token_id": 17, "prefix": "vbn_3f9a", "owner_id": 42, "owner_username": "jordan"}` *(1.3+)* |
| `user.email_confirmed` | `{"target_id": 42, "target_username": "jordan"}` *(1.3+)* |

Limits and exceptions:

- New action types may be added in any minor release; treat an unrecognized `action` as an opaque string rather than failing on it.
- **`pat_max_lifetime.changed` and `pat_default_lifetime.changed`:** values are in days, and `null` means unset.
- **`docs_base_url.changed`:** `null` means unset.
- **`require_email_confirmation.*`:** `from` is `null` when nobody had decided. Turning it off in that state is recorded too, since it ends the [automatic turn-on](../administration/authentication.md#new-installs-turn-it-on-with-a-confirmation-link).
- **`user.password_set`:**
    - This covers a password set on an existing account, or a user added with a password, in the Django admin.
    - Also written with `source` `cli` and no actor by `createsuperuser`, `ensure_site_admin`, `provision_fuzz_token --set-random-password` and `changepassword`.
    - Written with `source` `admin_api` and the acting admin when an account is created through `POST /api/v1/admin/users/`.
- **`card_history.purged`:**
    - Written with `source` `cli` by the `purge_card_history` command, with the superuser named by its `--actor` option as the actor, unlike the commands above.
    - `deleted_count` counts movement records, `deleted_block_count` block records, and `redacted_event_count` the change-feed events redacted. The last two were added in 1.3 and are absent from entries written by 1.2.
    - Selector keys not given are `null`; purged titles and notes are never recorded.
- **`user.site_admin_revoked`:**
    - `site_invite_links_revoked` is the count of the account's pending site invite links revoked with the demotion.
    - That key is present when the change came from the admin API, the Django admin or `set_site_admin --revoke`. It is absent when the demotion came with a deactivation, whose `user.deactivated` entry carries it.
- **`user.deactivated`:** `site_invite_links_revoked` is the count of the account's pending site invite links revoked with it.
- **`invite_link.created`:** `delivery` is `link` or `email`; `expires_at` is `null` for a link that never expires.
- **`invite_link.revoked`:** `reason` is `admin`, or `email_failed` when an emailed invite could not be sent.
- **`legacy_token.revoked`:** a site admin revoked another user's legacy token; the entry never holds the token value or hash.
- **`user.email_confirmed`:** written with `source` `cli` and no actor by the [`confirm_account_email`](../administration/authentication.md#confirm-an-address-without-a-link) command. The entry never holds the address.

!!! note "Email credentials are recorded as markers, without values"
    `email_settings.password_changed` and `email_settings.username_changed` carry an empty
    `metadata` on purpose. The password is a credential, and an SMTP username is routinely
    an email address — neither belongs in a table whose rows are never rewritten. That a
    change happened, by whom, and when is the auditable part. `email_settings.test_sent`
    likewise records the outcome but never the recipient.

!!! note "Administrator-set passwords"
    `user.password_set` and `user.password_disabled` are recorded with `source` `django_admin`
    when an administrator saves another account's **Password** form in the
    [Django admin](../administration/django-admin.md). `user.password_set` is also recorded when an
    administrator adds a user with a password there; no entry is written for a user added with
    password sign-in disabled. `metadata` names the account concerned; the password and its hash
    are never stored. Changing your own password is not recorded.

    Creating an account with `POST /api/v1/admin/users/` records `user.password_set` with `source`
    `admin_api` and the acting admin.

    The `createsuperuser`, `ensure_site_admin`, `provision_fuzz_token --set-random-password` and
    `changepassword` management commands also record `user.password_set`, with `source` `cli` and
    no actor (`actor_id` is null).

    - The entry is written in the same transaction as the password, so the password is only changed when the entry is saved.
    - `createsuperuser` writes an entry only when a password is set; an account created without one (`--noinput` with no `DJANGO_SUPERUSER_PASSWORD`) has no usable password and writes none, as with a user added without a password in the Django admin.
    - The demo seed (`seed_demo_data --demo-site`) writes no entries: it runs only with `DEMO_MODE=true`, and the demo's hourly reset empties the log.

!!! note "Site admin and all-content access changes *(1.3+)*"
    The four `user.site_admin_*` and `user.all_content_*` actions record each actual change of
    `is_site_admin` or `can_access_all_content`, in the same transaction as the change. `metadata`
    names the account concerned. A request that sets a flag to the value it already holds writes
    no entry. Entries by route:

    | Route | `source` | Actor |
    |---|---|---|
    | [`PATCH /api/v1/admin/users/{id}/`](admin-users.md#patch-apiv1adminusersid) | `admin_api` | The acting admin |
    | Changing **Superuser status** in the [Django admin](../administration/django-admin.md), which sets or clears both flags | `django_admin` | The acting superuser |
    | `set_site_admin`, `ensure_site_admin`, `createsuperuser` | `cli` | None (`actor_id` is null) |

    The demo seed (`seed_demo_data --demo-site`) writes no entries, for the reason given for
    passwords above. Changes made before 1.3 were not recorded, and no entries are backfilled.
    Superuser status has no entry of its own: turning it on for an account that already holds
    both flags writes nothing.

!!! note "Account deactivation and site invite links *(1.3+)*"
    `user.deactivated` and `user.reactivated` record each actual change of an account's
    `is_active`, in the same transaction as the change; a request that sets the value it already
    holds writes no entry. Entries by route:

    | Route | `source` | Actor |
    |---|---|---|
    | [`POST /api/v1/admin/users/{id}/deactivate/`](admin-users.md#post-apiv1adminusersiddeactivate) | `admin_api` | The acting admin |
    | [`PATCH /api/v1/admin/users/{id}/`](admin-users.md#patch-apiv1adminusersid) with `is_active` | `admin_api` | The acting admin |
    | Changing **Active** in the [Django admin](../administration/django-admin.md) user form | `django_admin` | The acting admin |

    Deactivating an account revokes its pending site invite links. Those revocations are counted
    in the `user.deactivated` entry's `site_invite_links_revoked`, not recorded one entry each.

    `invite_link.created` records a site invite link created with
    [`POST /api/v1/admin/invite-links/`](admin-invites.md#post-apiv1admininvite-links) (`delivery` `link`) or sent with
    [`POST /api/v1/admin/invite-links/send/`](admin-invites.md#post-apiv1admininvite-linkssend) (`delivery` `email`).
    `invite_link.revoked` records a revoke with
    [`DELETE /api/v1/admin/invite-links/{id}/`](admin-invites.md#delete-apiv1admininvite-linksid) (`reason` `admin`) and
    the automatic revoke of an emailed invite whose email could not be sent (`reason`
    `email_failed`). `metadata` identifies the link by its `id` only: the token, its prefix and the
    recipient's email address are never recorded. Board and group invite links are not recorded
    here. Changes made before 1.3 were not recorded, and no entries are backfilled.

!!! warning "What this log does *not* record"
    The instance-wide settings, the password events, the card-history purges, the access-flag
    changes, account deactivation and reactivation, and site invite links listed above are
    covered. Deleting a user, board and group invite links, and anything outside this list are
    **not** recorded, so this is not a complete record of privileged activity.
    Do not read an absence of entries as evidence that no admin action took place.

!!! warning "The acting admin's username is retained indefinitely"
    `actor_username` is stored verbatim and is **not** cleared when the account is deleted —
    unlike, for example, group and invite-link creators, which report `null` once anonymized.
    This is deliberate: an audit record that cannot name the actor cannot answer the question
    it exists for. Operators with data-erasure obligations should account for this table.

!!! note "Direct database writes are not captured"
    Rows are written by the admin API, the `maintenance_mode` management command, the
    password management commands (`ensure_site_admin`, `createsuperuser`, `changepassword`,
    `provision_fuzz_token`), the `set_site_admin` and `purge_card_history` management commands, and the Django admin.

    A change made straight through the ORM (`manage.py shell`) has no actor to
    record and leaves no row, so an empty log means "no audited path made this change" — not
    "nothing happened".

    The same goes for an account's `is_active` and for site invite links:
    setting either from the shell, a data migration or any other raw ORM write is not recorded.

    That includes a superuser regaining a flag someone cleared in the database:
    the next save of the account restores it (for example at sign-in), and unless that save came through a route above it writes no entry. A flag restored this way during a `PATCH /api/v1/admin/users/{id}/` is logged under that request's actor.
