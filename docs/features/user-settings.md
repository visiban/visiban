# Set up your account

Open your avatar menu at the right of the header and choose **Settings**.

## Profile

**Settings → Profile** holds your name, email address, username, and how dates and numbers are shown to you.

| Setting | Options |
|---|---|
| Date format | MM/DD/YYYY · DD/MM/YYYY · YYYY-MM-DD |
| Time format | 12-hour · 24-hour |
| Number format | US (1,234.56) · European (1.234,56) · French (1 234,56) · Indian (1,23,456) |
| Timezone | Any IANA timezone, detected from your browser by default |

**Usernames** are unique regardless of case: if someone is already `alice`, you can't become `Alice`. You can re-case your own username. Renaming yourself is rate-limited the same way as the forced username change.

### Leaving with unsaved changes

Edits on this page are kept only once you choose **Save profile**. If you go somewhere else first, Settings asks before it drops them: **Cancel** keeps you on the page with your edits, **Discard** leaves without them. <span class="vb-version" title="Changed in 1.3">1.3+</span> It asks for another settings section, any link in the header or navigation drawer, the command palette, a notification, browser **Back** or <kbd>Esc</kbd>. It asks in the same way while a new [access token](personal-access-tokens.md) is still on screen, because the token can't be shown again. Closing or reloading the tab shows your browser's own warning. Signing out doesn't ask.

## Change your email address

<span class="vb-version" title="Added in 1.2">1.2+</span>

- **With a password:** a **Current password** field appears under the email field once you edit it. Enter it before you save the new address.
- **Identity provider only:** you aren't asked for a password. The change works only within five minutes of signing in to Visiban with one of your connected providers. After that, Settings asks you to sign out, sign in again with your provider, and change the address straight away.
- **Notice to the old address:** once your address changes, Visiban sends a short notice to your previous address, so you know if someone else made the change.
- **The old address is removed:** *(Changed in 1.3)* once your address changes, the previous one no longer belongs to your account and can't be used to reset your password.
- **Your other addresses are removed if the new one isn't confirmed:** *(Changed in 1.3)* when a change takes effect before the new address is confirmed, any other addresses on your account are removed, confirmed or not. Open the `/accounts/email/` page of your Visiban address, choose **Send confirmation email**, open the link, then add them again. **Make Primary** on an unconfirmed address, possible only when none of your addresses is confirmed, removes the others in the same way. They stay if you had already confirmed the new address on your account, or if the change waits for a confirmation link because the instance requires verified email.
- **Changing or resetting your password cancels a waiting email change:** *(Changed in 1.3)* if your new address isn't confirmed yet, request the change again. Other addresses you added but never confirmed are removed too. If your account's own address isn't confirmed, a reset link sent to it also removes your other confirmed addresses and disconnects your sign-in providers, and you normally get an email naming those providers.

If your account signs in only with an identity provider, Visiban also sends these notices:

- **An address is added or confirmed:** your current address gets an email.
- **A password is first set** (from a password reset link, or by you while signed in): your account's address and every confirmed address on the account get an email.

The first never shows the address that was added. The second lists your other addresses with most letters hidden.

### When the instance requires verified email

On an instance with [email confirmation required](../administration/authentication.md#require-email-confirmation), a new address doesn't take effect when you save it.

- Visiban sends a confirmation link to the new address and shows *Waiting for confirmation* under the field.
- Your current address stays in use for sign-in, password resets, and notification email until you open the link.
- If you save another new address first, the most recent request replaces the earlier one.
- **Resend** emails the link again, at most once every few minutes. The link you already have keeps working.
- **Cancel change** withdraws the change: your current address stays and the pending link stops working.
- If the link says the address is *already in use*, another account already uses it. Cancel the change and choose a different address.
- You can't remove your email address.

On instances with the default `optional` policy, the new address takes effect immediately.

## Other settings

| Section | What it holds |
|---|---|
| **Security** | Change your password and manage connected accounts |
| **Access tokens** | [Personal access tokens](personal-access-tokens.md) |
| **Notifications** | [Per-trigger toggles](notifications.md) |
| **Appearance** | [System, Dark, or Light theme](appearance.md) |
| **Behavior** | Card editor, keyboard shortcut and onboarding preferences |

**Close editor on Enter** (under **Behavior**, on by default) makes Enter in the quick card editor submit the card and close the editor. Turn it off to insert a newline instead, which helps when titles often span lines.

**Single-key shortcuts** (under **Behavior**, on by default) controls shortcuts that are one plain key, such as <kbd>F</kbd> or <kbd>/</kbd>. Turn it off if speech input or stray key presses set them off. It is saved in this browser. See [Turn off single-key shortcuts](keyboard-shortcuts.md#turn-off-single-key-shortcuts). <span class="vb-version" title="Added in 1.3">1.3+</span>
