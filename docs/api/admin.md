# Run the instance with the admin API

Close self-registration with one site-admin `PATCH`:

```bash
curl -X PATCH -H "Authorization: Token $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"registration_mode": "invite_only"}' http://localhost:8000/api/v1/admin/settings/
```

Changes take effect within about 60 seconds, with no restart.

**Why it matters:** every endpoint here changes the whole instance, so a non-admin call fails with `403 Forbidden`.

**Go deeper:** [Site settings](admin-settings.md#site-settings), [Action log](admin-action-log.md#action-log), [Email settings](admin-settings.md#email-settings), [Maintenance mode](admin-settings.md#maintenance-mode), [Users](admin-users.md#users), [Invite links](admin-invites.md#invite-links), [Board invites](admin-invites.md#board-invites), [Legacy tokens](admin-users.md#legacy-tokens).

**The big picture:** site-wide settings, the action log, email configuration, maintenance mode, users, invite
links, and board invites — administrative endpoints, restricted to site admins.

All admin endpoints require **site admin** authentication; non-admin users receive `403 Forbidden`.

See [Admin Panel](../administration/admin-panel.md) for the equivalent UI and [Site Admins](../administration/site-admins.md) for first-boot setup.

The Issue Board Lens has its own admin-only usage endpoint, documented separately: see
[Issue Board Lens API → Admin usage](git-lens.md#admin-usage).

---

## More tasks

<a id="site-settings"></a>
<a id="get-apiv1adminsettings"></a>
<a id="patch-apiv1adminsettings"></a>
<a id="email-settings"></a>
<a id="get-apiv1adminemail-settings"></a>
<a id="patch-apiv1adminemail-settings"></a>
<a id="post-apiv1adminemail-settingstest"></a>
<a id="maintenance-mode"></a>
<a id="scheduled-window"></a>

- [Settings](admin-settings.md): change site settings and email delivery, and turn on maintenance mode.

<a id="action-log"></a>
<a id="get-apiv1adminaction-log"></a>

- [Action log](admin-action-log.md): read the audit trail of instance-wide admin actions.

<a id="legacy-tokens"></a>
<a id="get-apiv1adminlegacy-tokens"></a>
<a id="delete-apiv1adminlegacy-tokensid"></a>
<a id="users"></a>
<a id="get-apiv1adminusers"></a>
<a id="post-apiv1adminusers"></a>
<a id="patch-apiv1adminusersid"></a>
<a id="post-apiv1adminusersiddeactivate"></a>
<a id="post-apiv1adminusersidclear-lockout"></a>

- [Users and legacy tokens](admin-users.md): create, edit, deactivate and unlock accounts, and revoke tokens created before 1.2.

<a id="invite-links"></a>
<a id="get-apiv1admininvite-links"></a>
<a id="post-apiv1admininvite-links"></a>
<a id="post-apiv1admininvite-linkssend"></a>
<a id="delete-apiv1admininvite-linksid"></a>
<a id="board-invites"></a>
<a id="get-apiv1adminboard-invite-links"></a>
<a id="delete-apiv1adminboard-invite-linksid"></a>

- [Invites](admin-invites.md): create, send and revoke site invite links, and audit every board's invites.
