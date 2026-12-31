# Let people sign in with the account they already have

Each login provider is two environment variables plus a callback URL registered with the provider. All of them are optional: username/email and password login always works.

OAuth and OIDC login are in the free, open-source core. Your team signs in with the identity provider you already run.

In context:

| Provider | Variables | Scopes |
|---|---|---|
| [Google](#google) | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | `profile`, `email` (requested) |
| [GitHub](#github) | `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | `read:user`, `user:email` (required) |
| [GitLab](#gitlab) | `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET` | `read_user`, `openid`, `email` (required) |
| [Any OIDC provider](#generic-oidc-openid-connect) | `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_SERVER_URL`, optional `OIDC_PROVIDER_NAME` | `openid`, `email`, `profile` (requested) |

**Watch out:** The callback URLs below use `http://localhost:8000` for local development. In production, replace it with your public domain in every callback URL.

**Changed in 1.3:** the first time someone signs in, a provider that doesn't confirm their email address sends them to a **Welcome** page to check their name, username and email. Google, GitHub and GitLab do so only when the address isn't confirmed. See [First sign-in with a provider](../administration/authentication.md#first-sign-in-with-a-provider).

## Google

1. Go to [Google Cloud Console](https://console.cloud.google.com/) → APIs & Services → Credentials.
2. Create an OAuth 2.0 client ID (Web application).
3. Add `http://localhost:8000/accounts/google/login/callback/` to the authorized redirect URIs.
4. Add to `.env`:

```
GOOGLE_CLIENT_ID=your-client-id
GOOGLE_CLIENT_SECRET=your-client-secret
```

## GitHub

1. GitHub → Settings → Developer settings → OAuth Apps → New OAuth App.
2. Set the callback URL to `http://localhost:8000/accounts/github/login/callback/`.
3. Add to `.env`:

```
GITHUB_CLIENT_ID=your-client-id
GITHUB_CLIENT_SECRET=your-client-secret
```

## GitLab

1. GitLab → User Settings → Applications → Add new application.
2. Set the redirect URI to `http://localhost:8000/accounts/gitlab/login/callback/`.
3. Add to `.env`:

```
GITLAB_CLIENT_ID=your-app-id
GITLAB_CLIENT_SECRET=your-app-secret
```

## Production URLs

Replace `http://localhost:8000` with your public domain in every callback URL.

!!! note "nginx must proxy `/accounts/`"
    OAuth callbacks are handled under `/accounts/...` (as shown above). Make sure your production nginx config proxies `/accounts/` to the backend. Both `nginx/app.conf.template` (HTTPS) and `nginx/app-http.conf.template` (HTTP) already include this block.

<a id="generic-oidc"></a>
<a id="generic-oidc-openid-connect"></a>

## Generic OIDC (OpenID Connect) <span style="background:#dbeafe;color:#1d4ed8;font-size:11px;font-weight:700;padding:2px 8px;border-radius:10px;vertical-align:middle;letter-spacing:0.3px;">BETA</span>

!!! info "Validated against Keycloak; community feedback welcome for other providers"
    The end-to-end login flow is validated automatically in CI against a real Keycloak instance via the `oidc-smoke` job (`docker-compose.oidc.yml`). Other providers — Okta, Authentik, Dex, and others — have not been tested end-to-end. You may encounter issues with token exchange, scope mapping, or callback handling specific to your IdP.

    If you test this against a non-Keycloak provider, report findings on [the OIDC support issue](https://gitlab.com/visiban/visiban/-/issues/349).

!!! note "Keycloak default port"
    Keycloak's default HTTP port is **8080** and Visiban's development backend uses **8000**, so there is no conflict. The local OIDC dev stack (`docker compose -f docker-compose.yml -f docker-compose.oidc.yml up`) serves Keycloak at `http://localhost:8080`, the frontend at `http://localhost:5173` and the API at `http://localhost:8000`.

Use generic OIDC when your identity provider supports standard OIDC but is not one of the pre-configured providers (Google, GitHub, GitLab). Common examples: Keycloak, Authentik, Dex, Azure AD, Okta, and any other OIDC-compliant IdP.

It is available in the OSS edition via `allauth.socialaccount.providers.openid_connect`, which is already included in the `django-allauth` dependency. No additional packages are required.

<a id="configuration-via-environment-variables-recommended"></a>

### Configure with environment variables

1. In your identity provider, create a confidential client with grant type **Authorization Code** and the callback URL below.
2. Set the environment variables.

Set all three required variables. The provider registers only when all three are present. Leaving any one blank disables OIDC entirely, which prevents startup errors from partial configuration.

| Variable | Required | Description |
|---|---|---|
| `OIDC_CLIENT_ID` | Yes | OAuth 2.0 client ID issued by your IdP |
| `OIDC_CLIENT_SECRET` | Yes | OAuth 2.0 client secret issued by your IdP |
| `OIDC_SERVER_URL` | Yes | Issuer URL of your IdP — see note below |
| `OIDC_PROVIDER_NAME` | No | Label shown on the login button (default: `SSO`) |

!!! warning "Alias removed in 1.1"
    `OIDC_SECRET` was a deprecated alias for `OIDC_CLIENT_SECRET` that was removed in 1.1. If you are upgrading from 1.0 and had `OIDC_SECRET` set, rename it to `OIDC_CLIENT_SECRET` — OIDC login will silently not activate if only the old name is present.

**Example** (`docker-compose.yml` or `.env`):

```env
OIDC_CLIENT_ID=visiban
OIDC_CLIENT_SECRET=my-client-secret
OIDC_SERVER_URL=https://sso.example.com/realms/my-realm
OIDC_PROVIDER_NAME=Keycloak
```

!!! note "`OIDC_SERVER_URL` format"
    Set `OIDC_SERVER_URL` to the **issuer URL** — the base URL of your realm or tenant, **without** the `/.well-known/openid-configuration` path. Visiban appends that path automatically to discover the token and userinfo endpoints.

    | IdP | Example `OIDC_SERVER_URL` |
    |---|---|
    | Keycloak | `https://sso.example.com/realms/my-realm` |
    | Authentik | `https://sso.example.com/application/o/my-app` |
    | Okta | `https://dev-12345.okta.com/oauth2/default` |
    | Dex | `https://dex.example.com` |
    | Google (OIDC) | `https://accounts.google.com` |

The callback URL to register with your IdP (use `http://localhost:8000` for local development):

```
https://<your-domain>/accounts/oidc/oidc/login/callback/
```

!!! note "Why does the URL contain `oidc` twice?"
    The path has two separate `oidc` segments with different meanings:

    ```
    /accounts / oidc / oidc / login/callback/
       │          │      │
       │          │      └─ provider_id — the slug assigned to this OIDC app.
       │          │         Visiban's env-var configuration defaults this to "oidc".
       │          │
       │          └─ allauth's OPENID_CONNECT_URL_PREFIX — a fixed namespace
       │             for all openid_connect providers (default value: "oidc").
       │
       └─ allauth's base URL prefix — all allauth routes live under /accounts/.
    ```

    The `oidc/oidc/` pattern is correct and expected for the default configuration.
    It is not a misconfiguration.

    Keycloak, Okta, Authentik, and Dex all accept
    this URL without issue. `OIDC_PROVIDER_NAME` changes only the button label, not this path.

    If you configure a custom `provider_id` (e.g. `keycloak`) via the Django admin,
    the callback URL becomes:
    `https://<your-domain>/accounts/oidc/keycloak/login/callback/`

### Multi-provider support

The env-var approach configures one OIDC provider. For several at once (for example, separate realms for staff and contractors), add the others in the Django admin at `/admin/socialaccount/socialapp/` with provider type `openid_connect`. Each needs a unique **Provider ID** slug, and its callback URL follows the pattern in the note above.

<a id="testing-oidc-locally"></a>

## Test OIDC locally

`docker-compose.oidc.yml` starts a pre-seeded Keycloak alongside the main stack. You can exercise the full OIDC login flow without a real identity provider:

```bash
docker compose -f docker-compose.yml -f docker-compose.oidc.yml up
```

**First, make `keycloak` resolve on your machine.** The backend reaches Keycloak as `http://keycloak:8080`, and Keycloak's sign-in address uses that same name, so your browser must resolve it too. Add this line to `/etc/hosts` (on Windows, `C:\Windows\System32\drivers\etc\hosts`), and keep `KEYCLOAK_PORT` at its default, `8080`:

```
127.0.0.1 keycloak
```

Log in at http://localhost:5173 with the **Keycloak** SSO button as `testuser` / `testpassword`. The Keycloak admin console is at http://localhost:8080 (`admin` / `admin`), on this machine only unless you set [`DEV_BIND_ADDRESS`](../administration/compose-operations.md#dev-bind-address).

**Go deeper:** Account linking, invite-only registration, and password behavior are in [Authentication](../administration/authentication.md). Invite links carry through OAuth sign-up; see [Inviting your team](first-boot.md#inviting-your-team).
