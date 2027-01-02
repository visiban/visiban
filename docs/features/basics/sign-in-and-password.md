# Sign in and manage your password

Sign in with your username or email and password, or with a provider button if your admin set one up.

**Why it matters:** if you are locked out, the reset link gets you back without an admin, as long as the instance can send email.

## Sign in

1. Open your Visiban address.
2. Enter **Username or email** and **Password**.
3. Click **Sign in**.

![The sign-in form with Username or email, Password, Forgot password and Sign in](../images/basics-sign-in.png)

**Create account** appears only when the instance allows registration.

## Reset a forgotten password

1. On the sign-in page, click **Forgot password?**.
2. Enter your **Email** and click **Send reset link**.
3. Open the link in the email and set a new password of at least 12 characters.

If you also sign in with a provider such as Google or GitHub, it stays connected. You get an email that lists your connected providers; disconnect any you don't recognize in **Settings → Security**. If your account has other email addresses, the email lists them too, with most letters hidden. To remove one, sign in and open the `/accounts/email/` page of your Visiban address.

If you never confirmed your account's email address, a reset link sent to it disconnects your providers and removes your other addresses. Sign in with the new password and add them again. To keep them next time, confirm your email address.

The link works once and expires after 3 days. No email? Ask your admin to check [email setup](../../administration/email.md), or to [set a password from the command line](../../administration/authentication.md).

## Change your password

1. Open the account menu (your avatar) and choose **Profile & settings**.
2. Choose **Security**.
3. Enter **Current password**, **New password** and **Confirm new password**.
4. Click **Change password**.

If you have only ever signed in with a provider, the card says **Set a password** instead. It works only within a few minutes of a provider sign-in. If it is refused, sign out, sign in with the provider and try again.

!!! note "Your access tokens stop working"
    Changing your password revokes all of your [personal access tokens](../personal-access-tokens.md). Create new ones for any script that used them.

## Too many attempts

Five failed sign-in, password-change or password-confirmation attempts within 5 minutes lock the account for the rest of that window. Wait, reset your password, or ask an admin to [clear the lockout](../../administration/admin-panel.md#clear-lockout).

Reference: [Account settings](../user-settings.md) and [sign-in options for admins](../../administration/authentication.md).
