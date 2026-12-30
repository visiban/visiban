"""scripts/lib/forge_http.py - send a GitLab token only to the forge this CI job runs on.

Ported from macrodream/blueprint (where it was first written for check-release-pipeline.py,
macrodream/blueprint#323, and shared in #426) for cost-record-gaps.py (#3152) and check-release-cves.py (#3639, the one that also writes), the shared HTTP
helper for any script under scripts/ that reads the GitLab API with urllib. urllib's
default opener is wrong for a token in three ways, and each is closed here:

  - it follows a redirect and resends every header, PRIVATE-TOKEN included, to the new
    host (a redirecting self-managed instance, or any 3xx an attacker can provoke);
  - it routes through HTTPS_PROXY / ALL_PROXY, so a pipeline variable picks who sees the
    token;
  - it trusts the CA that SSL_CERT_FILE / SSL_CERT_DIR name, so a pipeline variable can
    also pick whose certificate is accepted.

And CI_API_V4_URL itself is a pipeline variable a job can override, so before any token
is sent the URL must be https on CI_SERVER_HOST (api_url_problem).

What it cannot stop: CI_SERVER_HOST is a pipeline variable too, so whoever can set both
can still point the token at their own host. Callers rely on pipeline variables being
settable only by people who could read the token another way.

Only standard-library imports: the CI job images carry python3 and nothing else.
"""

import os
import re
import secrets
import ssl
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Never follow a redirect: urllib would resend the token header to the new host.
    A 3xx then surfaces as an HTTPError (or an unexpected status) and fails closed."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def ca_locations():
    """(cafile, capath) compiled into OpenSSL, ignoring SSL_CERT_FILE/SSL_CERT_DIR.

    `get_default_verify_paths().cafile` and the default context follow those
    variables, so a pipeline variable naming an attacker's CA (a file-type
    variable, or a PEM in the tagged commit) would let a proxy or a spoofed
    host present a certificate the caller accepts (macrodream/blueprint#323).
    """
    paths = ssl.get_default_verify_paths()
    cafile = paths.openssl_cafile if paths.openssl_cafile and os.path.isfile(paths.openssl_cafile) else None
    capath = paths.openssl_capath if paths.openssl_capath and os.path.isdir(paths.openssl_capath) else None
    return cafile, capath


def ca_store_problem(cafile, capath):
    """'' when ca_locations() found certificates to verify against, else why not.

    Without any, every request fails certificate verification and ends as a
    network error that does not name the cause (macrodream/blueprint#334).
    An existing but empty directory holds nothing to verify against.
    """
    if cafile:
        return ""
    try:
        if capath and os.listdir(capath):
            return ""
    except OSError:
        pass
    paths = ssl.get_default_verify_paths()
    return ("the image has no CA store where OpenSSL looks (%s, %s), so TLS to the forge cannot be verified. "
            "Install the image's CA certificates package" % (paths.openssl_cafile, paths.openssl_capath))


def make_opener():
    """An opener whose route and trust come from no environment variable.

    ProxyHandler({}) ignores HTTPS_PROXY / ALL_PROXY / NO_PROXY (and the macOS
    system proxy): a proxy would see PRIVATE-TOKEN in every request. The TLS
    context is built by hand, not by create_default_context(), so it neither
    reads SSL_CERT_* nor writes keys to SSLKEYLOGFILE, and PYTHONHTTPSVERIFY
    cannot switch verification off. PROTOCOL_TLS_CLIENT turns on hostname
    checking and CERT_REQUIRED. NoRedirect stops a 3xx from carrying the token on.
    """
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    cafile, capath = ca_locations()
    if cafile or capath:
        ctx.load_verify_locations(cafile=cafile, capath=capath)
    return urllib.request.build_opener(urllib.request.ProxyHandler({}),
                                       urllib.request.HTTPSHandler(context=ctx), NoRedirect)


def api_url_problem(api, server_host, server_port):
    """'' when CI_API_V4_URL may receive the token, else why not.

    The token goes wherever CI_API_V4_URL points, and a pipeline variable can
    override it (macrodream/blueprint#323). So before any request: https only
    (a token in cleartext is a token disclosed), the host must be the GitLab
    instance this job runs on, no userinfo (`https://gitlab.com@evil/` puts the
    real host in the userinfo), and the path must be the v4 API root.
    """
    if not server_host:
        return "CI_SERVER_HOST is not set, so CI_API_V4_URL's host cannot be checked"
    try:
        u = urllib.parse.urlsplit(api)
        port = u.port
    except ValueError:
        return "CI_API_V4_URL is not a parseable URL"
    if u.scheme != "https":
        return "CI_API_V4_URL is not https (scheme %r) — the token would cross the network in cleartext" % u.scheme
    if u.username is not None or u.password is not None or "@" in u.netloc:
        return "CI_API_V4_URL carries userinfo (`user@host`), which can disguise the real host"
    if not u.hostname or u.hostname != server_host.lower():
        return "CI_API_V4_URL's host %r is not CI_SERVER_HOST %r" % (u.hostname, server_host)
    want_port = server_port or "443"
    if str(port or 443) != want_port:
        return "CI_API_V4_URL's port %s is not CI_SERVER_PORT %s" % (port or 443, want_port)
    if u.query or u.fragment or not u.path.rstrip("/").endswith("/api/v4"):
        return "CI_API_V4_URL is not an API root ending in /api/v4"
    return ""


def route_problem(env, job):
    """'' when no variable tries to reroute the token or swap the CA, else why.

    make_opener() already ignores the proxy and CA variables; refusing them too
    makes an override visible in the job log instead of a silent network error
    on a runner that needed the proxy (macrodream/blueprint#323). `job` names the
    CI job whose `variables:` should clear a proxy.
    """
    for k, v in sorted(env.items()):
        if k.lower() in ("https_proxy", "all_proxy") and v:
            return ("%s is set. The gate connects to the forge directly and refuses a proxy, which would "
                    "see the token. Set it to '' in the %s job's `variables:`" % (k, job))
    for k in ("SSL_CERT_FILE", "SSL_CERT_DIR"):
        if env.get(k):
            return ("%s is set. The gate verifies TLS against the image's system CA store only, and "
                    "refuses a CA a variable names; add a private CA to the image's store" % k)
    if env.get("PYTHONHTTPSVERIFY", "1") != "1":
        return "PYTHONHTTPSVERIFY=%r would switch off TLS verification on some Python builds" % env["PYTHONHTTPSVERIFY"]
    return ""


# A header value urllib will send unchanged: printable ASCII, no space. Anything else ends
# in an exception whose text quotes the value, and GitLab cannot mask a multi-line value.
TOKEN_RE = re.compile(r"[\x21-\x7e]+")


def token_problem(name, value):
    """'' when the token may go in a header, else why, never quoting the value."""
    if value and not TOKEN_RE.fullmatch(value):
        return ("%s contains whitespace, a line break or a non-ASCII character (value not shown); "
                "re-enter the CI/CD variable" % name)
    return ""


def checked_api(env, job):
    """(CI_API_V4_URL with no trailing slash, '') when the environment may receive a
    token, else ('', why). The one entry point for a caller that only needs the base."""
    api = env.get("CI_API_V4_URL", "")
    if not api:
        return "", "CI_API_V4_URL is not set"
    why = (api_url_problem(api, env.get("CI_SERVER_HOST", ""), env.get("CI_SERVER_PORT", ""))
           or route_problem(env, job) or ca_store_problem(*ca_locations()))
    return ("", why) if why else (api.rstrip("/"), "")


_OPENER = None


def open_url(req, timeout):
    """OPENER.open(req) with the hardened opener, built on first use."""
    global _OPENER
    if _OPENER is None:
        _OPENER = make_opener()
    return _OPENER.open(req, timeout=timeout)


def redirect_probe(send):
    """Self-test helper: does `send(url, token)` carry a token across a redirect?

    Starts two loopback HTTP servers: A answers every request with 302 to B, and B
    records every request it gets. Calls send(<A's url>, token), swallowing any
    exception it raises (a refused redirect usually raises HTTPError 302). Returns
    (followed, leaked): whether B was reached at all, and whether the token reached
    it. Plain http on 127.0.0.1 only, so no network and no certificate is involved.
    """
    import http.server
    import threading

    token = "probe-" + secrets.token_hex(8)  # runtime-generated: no literal secret (#3171)
    seen = []

    class B(http.server.BaseHTTPRequestHandler):
        def _any(self):
            seen.append(dict(self.headers.items()))
            n = int(self.headers.get("Content-Length") or 0)
            if n:
                self.rfile.read(n)
            body = b'{"valid": true, "description": ""}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        do_GET = do_POST = _any

        def log_message(self, *a):
            pass

    srv_b = http.server.HTTPServer(("127.0.0.1", 0), B)
    target = "http://127.0.0.1:%d/landed" % srv_b.server_address[1]

    class A(http.server.BaseHTTPRequestHandler):
        def _any(self):
            n = int(self.headers.get("Content-Length") or 0)
            if n:
                self.rfile.read(n)
            # 302 for POST too: urllib's default handler follows it (as a GET, keeping
            # PRIVATE-TOKEN), whereas it refuses a POST 307 on its own.
            self.send_response(302)
            self.send_header("Location", target)
            self.send_header("Content-Length", "0")
            self.end_headers()
        do_GET = do_POST = _any

        def log_message(self, *a):
            pass

    srv_a = http.server.HTTPServer(("127.0.0.1", 0), A)
    threads = [threading.Thread(target=s.serve_forever, daemon=True) for s in (srv_a, srv_b)]
    for t in threads:
        t.start()
    try:
        try:
            send("http://127.0.0.1:%d/api/v4" % srv_a.server_address[1], token)
        except Exception:  # noqa: BLE001 - a refused redirect is the expected outcome
            pass
    finally:
        for s in (srv_a, srv_b):
            s.shutdown()
            s.server_close()
    followed = bool(seen)
    leaked = any(token in v for h in seen for v in h.values())
    return followed, leaked
