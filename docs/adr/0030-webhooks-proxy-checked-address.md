# ADR 0030: Webhooks tunnel through a proxy to the checked address

<a id="webhooks-tunnel-through-a-proxy-to-the-checked-address"></a>

| | |
|---|---|
| **Status** | Accepted |
| **Date** | not recorded |

Migrated from the former single log, [Technology Decisions](../architecture/decisions.md), by #1354; the text is unchanged except for the links.

**Decision:** an operator who requires all egress to go through a proxy sets `WEBHOOK_EGRESS_PROXY=http://host:port`. Each delivery first runs the usual destination check, then opens a `CONNECT` tunnel to the checked IP address and port, never the hostname, and runs TLS to the receiver inside it. Unset is today's direct delivery, and `HTTPS_PROXY` is still ignored (#2056).

**Why:**

- The destination check is only as good as the pin that follows it. Sending the hostname would let the proxy resolve it again, and a name that answers differently the second time (DNS rebinding) would put the delivery on an address nobody checked. Sending the IP leaves the proxy nothing to resolve.
- A tunnel keeps TLS end to end, so SNI and hostname verification are the same as on a direct connection. Plain `http://` destinations are tunneled too rather than forwarded, so the proxy never receives the webhook URL, which often holds the receiver's credential, on a request line.
- A separate, opt-in variable keeps upgrades inert. Honoring `HTTPS_PROXY` would silently reroute webhooks on any install that exports it for other tools.
- Only `http://` proxies are accepted. TLS to the proxy itself would mean TLS inside TLS, which the pinned connection path does not support; the delivery's own TLS already runs end to end inside the tunnel.

**Yes, but:**

- Proxy rules that allow destinations by domain name don't match a `CONNECT` to an IP address. Operators allow receivers by address, or by the SNI name in the TLS handshake.
- The proxy is trusted: it can log, refuse or, if it inspects TLS, read every delivery. Visiban's check decides where a webhook may go, not what the proxy does with the tunnel.
- There is no bypass list, so allowlisted private destinations go through the proxy too. A bypass can be added later if operators need one; it is easier to add than to take back.

See [Webhooks: through an egress proxy](../features/webhooks.md#through-an-egress-proxy).
