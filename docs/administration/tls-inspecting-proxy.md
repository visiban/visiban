# Run Visiban behind a TLS-inspecting proxy

<span class="vb-version" title="Added in 1.3">1.3+</span>

Some networks send all outbound HTTPS through a proxy that decrypts and re-signs it with a corporate root CA: Zscaler Internet Access, Netskope, Palo Alto Networks decryption and similar. Visiban's server doesn't trust that root by default, so its outbound TLS fails certificate verification. This page covers the one setting that fixes it, and the inbound settings that matter when users reach Visiban through the same kind of service.

**Why it matters:** without the setting, webhooks fail with `tls_error`, OIDC and social sign-in fail at the token exchange, Git Lens can't reach GitHub or GitLab, and SMTP over TLS can't connect.

You name a PEM file holding the proxy's root CA. Visiban **adds** those roots to the public ones it already trusts, for every outbound TLS client the server runs. It never replaces them, so a destination the proxy doesn't inspect still verifies.

See [Configuration](configuration.md), [Operate a Helm install](helm-operations.md), [Webhooks](../features/webhooks.md), [Email](email.md).

---

## What the setting covers

| Outbound client | Trusted roots, setting unset | Trusted roots, setting set |
|---|---|---|
| Webhook delivery and test sends (backend and webhook dispatcher) | Public roots (certifi) | Public roots + your file |
| OIDC and social sign-in (token exchange, user info, signing keys) | Public roots (certifi), or `REQUESTS_CA_BUNDLE` | Public roots + your file |
| Git Lens (GitHub and GitLab APIs) | Public roots (certifi), or `REQUESTS_CA_BUNDLE` | Public roots + your file |
| SMTP (`EMAIL_USE_TLS` or `EMAIL_USE_SSL`) | The image's system store | The image's system store + your file |
| Object storage (`MEDIA_STORAGE=s3`) | Public roots (certifi); `AWS_CA_BUNDLE` and `REQUESTS_CA_BUNDLE` are not read | Public roots + your file |

SMTP builds on the system store, not on certifi, and that doesn't change: the setting only adds your roots to whatever each client already trusted.

Hostname verification is unchanged everywhere. For webhooks, so are the other protections in [Webhooks](../features/webhooks.md): the destination address check, the connection pinned to the checked address, and no redirects.

This setting is for **transparent** inspection: a GRE or IPsec tunnel, a cloud connector, or a transparent gateway that intercepts traffic without the client knowing.

To send webhooks through an **explicit** proxy, set `WEBHOOK_EGRESS_PROXY` as well (`HTTPS_PROXY` is not read for webhooks). If that proxy also inspects TLS, it needs this setting too. See [Webhooks: through an egress proxy](../features/webhooks.md#through-an-egress-proxy).

## Prepare the bundle

1. Export the proxy's root CA (and any intermediate CA it signs with) as PEM. Your proxy admin console has an export; for Zscaler it's the "Zscaler Root CA" certificate.
2. Put the certificates in one file, one `-----BEGIN CERTIFICATE-----` block after another. Text between blocks is ignored.
3. Keep only certificates in it. A file with a private key in it is refused.

At startup the server checks the file. A missing, unreadable or unparsable file, or one with a private key, stops the process with a message like:

```text
django.core.exceptions.ImproperlyConfigured: OUTBOUND_TLS_EXTRA_CA_FILE=/etc/visiban/outbound-ca/ca-bundle.pem: contains no PEM certificate
```

The message names the setting and the reason, never the file's contents. When the file is valid, each process logs one `INFO` line from the `visiban.tls_trust` logger with the number of extra certificates and their SHA-256 fingerprints, the first time it sends a webhook, a sign-in request or a Git Lens request. Compare those fingerprints with the ones your proxy console shows.

`manage.py check` also warns (`accounts.W003`) about a certificate in the file that has expired or isn't a CA certificate: either one can't anchor a chain.

## Docker Compose

Put the bundle next to `docker-compose.prod.yml`, for example at `./certs/outbound-ca.pem`. Then, in `.env`:

```bash
OUTBOUND_TLS_EXTRA_CA_FILE=/etc/visiban/outbound-ca/ca-bundle.pem
```

and mount the file **read-only** into every service that runs the backend image: `backend-init`, `backend`, `backend-analytics`, `scheduler` and `webhook-dispatcher`. `docker-compose.prod.yml` has the mount commented out under each one:

```yaml
    volumes:
      - ./certs/outbound-ca.pem:/etc/visiban/outbound-ca/ca-bundle.pem:ro
```

Because `.env` reaches every backend-image service, a service that has the variable but not the mount refuses to start. Mount it in all five, even the ones in profiles you don't run yet. `backend-analytics` matters most: nginx waits for it, so the site does not come up while it cannot start.

Run `docker compose -f docker-compose.prod.yml up -d` to apply it. When the proxy's root changes, replace the file and restart the services: each process reads the file once.

## Helm

Create a ConfigMap (or a Secret) holding the bundle:

```bash
kubectl create configmap corp-outbound-ca --from-file=ca-bundle.pem=./outbound-ca.pem
```

and point the chart at it:

```yaml
backend:
  outboundTls:
    extraCA:
      existingConfigMap: corp-outbound-ca   # or existingSecret: <name>
      key: ca-bundle.pem                     # the key that holds the PEM
```

| Key | Default | Description |
|---|---|---|
| `backend.outboundTls.extraCA.existingConfigMap` | `""` | ConfigMap holding the bundle |
| `backend.outboundTls.extraCA.existingSecret` | `""` | Secret holding the bundle (use one of the two) |
| `backend.outboundTls.extraCA.key` | `ca-bundle.pem` | Key in the ConfigMap or Secret |

The chart mounts the bundle read-only at `/etc/visiban/outbound-ca/ca-bundle.pem` and sets `OUTBOUND_TLS_EXTRA_CA_FILE` in every pod that runs the backend image: the backend and analytics Deployments and their `migrate`, `collectstatic` and `bootstrap` init containers, the webhook dispatcher, the scheduled-job CronJobs and the demo seed job.

It works with the chart's read-only root filesystem. The backup CronJob runs a different image and doesn't get it. Setting both `existingConfigMap` and `existingSecret`, or an empty `key`, fails the render.

Changing the ConfigMap or Secret doesn't restart anything. After you replace the bundle, run `kubectl rollout restart` on the backend and analytics Deployments and, if it's on, the webhook dispatcher's (`kubectl get deployments` lists them; they're `<fullname>-backend`, `<fullname>-analytics` and `<fullname>-webhook-dispatcher`, where `<fullname>` is the release name if it contains `visiban` and `<release>-visiban` otherwise). CronJobs pick it up on their next run.

## How it interacts with other variables

- **`REQUESTS_CA_BUNDLE`**: with `OUTBOUND_TLS_EXTRA_CA_FILE` set, Visiban's own HTTPS clients (sign-in and Git Lens) ignore it, because the setting passes its own combined bundle on each request. Unset, `REQUESTS_CA_BUNDLE` keeps working as before, as a **replacement** for the public roots, not an addition. Prefer the new setting.
- **`SSL_CERT_FILE`**: untouched. It still sets OpenSSL's default store, which is the base the SMTP connection starts from.
- **`EMAIL_BACKEND`**: the extra roots apply to Visiban's default mail backend. If you set `EMAIL_BACKEND` explicitly (for example to a third-party relay's backend), that backend builds its own TLS context and doesn't see them. This is a known limit (tracked in [#3003](https://gitlab.com/visiban/visiban/-/issues/3003)).
- **`EMAIL_SSL_CERTFILE`** (a client certificate for SMTP): still applied. Django builds that context with no root CAs at all, so with a client certificate the SMTP connection trusts only the extra roots, not the system store plus them.
- **Database, Valkey and inbound TLS** aren't covered: the setting is for the server's outbound HTTPS and SMTP clients only.

## What you accept

Whoever holds the proxy's CA private key can read everything Visiban sends through it: webhook payloads and their signatures, the OIDC client secret and tokens, Git provider tokens, and SMTP credentials. That's what inspection means, and it's why the setting exists only as an environment variable naming a file you mount. No admin screen, API or database setting can change which roots the server trusts.

## Users behind the same proxy

When your users reach Visiban through Zscaler Private Access, an App Connector or another inspecting proxy, check these too:

- **Keep the proxy-to-Visiban hop on HTTPS.** With `TLS_MODE=letsencrypt` or `selfsigned`, the Compose nginx reports the scheme of its own connection to the backend and ignores the proxy's `X-Forwarded-Proto`. If the proxy must connect over plain HTTP, use `TLS_MODE=none` with [`UPSTREAM_TLS_PROXY=true`](configuration-env-vars.md#environment-variables); otherwise the backend sees `http` and builds `http://` links and OAuth callbacks. The Helm chart's nginx accepts `X-Forwarded-Proto: https` from the ingress.
- **Client IPs and rate limits.** Set `NUM_PROXIES` to the number of proxies that append to `X-Forwarded-For` in front of the backend, counting the connector, or every user shares the connector's IP and its rate limit. See [Reverse proxies and the client IP](configuration-network.md#reverse-proxies-and-the-client-ip).
- **WebSockets.** Real-time updates use `/ws/`. Some inspecting proxies break long-lived WebSocket connections; add an inspection bypass for that path if boards stop updating live.
- **Hostnames.** The name users type must be in `ALLOWED_HOSTS`, and its origin in `CSRF_TRUSTED_ORIGINS` (or `CORS_ALLOWED_ORIGINS`).
- **API clients and scripts** on inspected machines need the same root: `REQUESTS_CA_BUNDLE` for Python tools, `NODE_EXTRA_CA_CERTS` for Node.js.
