# Switch features on or off for the whole instance

<a id="feature-toggles"></a>

Site admins flip a toggle at **/admin → Settings → Features**. It takes effect within about 60 seconds, with no restart.

**Why it matters:** Toggling never deletes or alters existing data. It only gates access going forward. Use toggles to disable a feature during an incident, roll out new functionality gradually, or restrict capabilities for compliance.

## Available toggles

| Toggle | Default | Effect |
|---|---|---|
| **File uploads** | On | When off, all users receive `403 Forbidden` when attempting to upload an attachment |
| **Registration mode** (`registration_mode`) | Open (`open`) | Controls who can create an account |

**Yes, but:**

- **File uploads:** off blocks board admins too. Existing attachments are preserved and remain viewable and downloadable. An [import with files](export-import.md#export-with-files) still creates the board, but imports none of its files.
- **Registration mode:**
    - **Open** (`open`): anyone can sign up.
    - **Invite-only** (`invite_only`): only someone with a valid invite link can sign up, with a password or through a configured OAuth/OIDC provider.
    - **Closed** (`closed`): all self-registration is off, and site admins create accounts.
    - Only new sign-ups are gated: existing users keep logging in, by password or OAuth, in every mode.

**Registration mode** has three settings rather than on and off, so it sits under
**/admin → Settings → Registration mode** instead of **Features**, and a change to it
propagates the same way as the toggles above. See [Registration mode](../administration/admin-panel.md#registration-mode)
for which invite links qualify, and
[OAuth/OIDC with invite-only registration](../administration/authentication.md#oauthoidc-with-invite-only-registration)
for sign-up through an identity provider.

New gated features will be added to this table.

<a id="who-can-change-toggles"></a>

## Managing toggles

1. Go to `/admin` (the **Site admin** link in the navigation drawer footer).
2. Select **General** in the section list.
3. Find the feature under **Features** and flip the toggle.

Changes take effect within about 60 seconds due to server-side caching. No restart needed.

**Who can change them:** only users with site admin status (`is_site_admin`). Board admins and members can't see instance-level toggles.

## Effect on existing data

Disabling a feature never removes data created while it was active, and re-enabling restores full access to it. For example, disabling file uploads keeps existing card attachments and just blocks new uploads.

!!! tip
    Use feature toggles to roll out new functionality gradually, to disable a feature during an incident, or to restrict capabilities on instances with specific compliance requirements.
