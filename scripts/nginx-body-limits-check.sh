#!/usr/bin/env bash
# scripts/nginx-body-limits-check.sh — behavioral check of the request-body
# limits (size, and how many per account), of the Host passed to WebSockets and
# of the chart's admin sign-in limit, for the three configs that proxy to the backend:
# the Helm ConfigMap, nginx/app.conf.template and nginx/app-http.conf.template.
#
# WHY: backend/boards/tests/test_proxy_body_limits.py reads the config text in
# CI. Only a running nginx shows that the credential check happens before the
# body is stored, and that real uploads still pass.
#
# Needs: docker, helm, yq (mikefarah v4), openssl, python3. Local only: CI uses
# kaniko and has no Docker daemon. Run:  bash scripts/nginx-body-limits-check.sh
#
# The stub backend is a second server in the same nginx. It knows four tokens:
# "good" (200, account 1), "second" (200, account 2), "scoped" (403, account 3:
# signed in, but not allowed to read) and "unnamed" (200 without an account).
set -u
cd "$(dirname "$0")/.." || exit 1
IMAGE="${NGINX_IMAGE:-nginx:1.30-alpine}"
PORT="${BODY_CHECK_PORT:-18081}"
HOST_UNDER_TEST="body-check.visiban.test"
for c in docker helm yq openssl python3; do
  command -v "$c" >/dev/null || { echo "ERROR: $c not on PATH" >&2; exit 1; }
done
work="$(mktemp -d)"
NAME="${BODY_CHECK_NAME:-visiban-body-check-$$}"; FAIL=0
names=()
cleanup() { [ "${#names[@]}" -gt 0 ] && docker rm -f "${names[@]}" >/dev/null 2>&1; rm -rf "$work"; }
trap cleanup EXIT

tmpfs_opts="${NGINX_TMPFS_OPTS:-/var/cache/nginx:size=25%}"
mkdir -p "$work/dist"; echo '<!doctype html>' > "$work/dist/index.html"
cat > "$work/stub.conf" <<'STUB'
map $http_authorization $stub_me { default 401; "Token good" 200; "Token second" 200; "Token unnamed" 200; "Token scoped" 403; }
map $http_authorization $stub_account { default ""; "Token good" 1; "Token second" 2; "Token scoped" 3; }
server {
    listen 8000; listen 8001;
    client_max_body_size 0;
    access_log off;
    location ^~ /api/v1/echo { return 200 "$request_uri"; }
    location = /ws/echo/ { return 200 "$http_host"; }
    location = /api/v1/auth/me/ {
        add_header X-Visiban-Account $stub_account always;
        if ($stub_me = 200) { return 200 "{}"; }
        if ($stub_me = 403) { return 403; }
        return 401;
    }
    # proxy_pass, not return: the whole body is read before the answer.
    location / { proxy_pass http://127.0.0.1:8002; }
}
server { listen 127.0.0.1:8002; client_max_body_size 0; access_log off; location / { return 200 "reached"; } }
STUB

cat > "$work/probe.py" <<'PY'
import fcntl, os, socket, ssl, subprocess, sys, time

scheme, port, host, container, mode = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4], sys.argv[5]
MB = 1024 * 1024
failed = False

def connect():
    s = socket.create_connection(("127.0.0.1", port), timeout=120)
    if scheme == "https":
        ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
        s = ctx.wrap_socket(s, server_hostname=host)
    return s

def send(path, size, token=None, chunked=False, sent=None, extra=()):
    """Send `sent` of a `size`-byte body (default: all); return the open socket."""
    s = connect()
    head = [f"POST {path} HTTP/1.1", f"Host: {host}", "Connection: close", "Content-Type: application/octet-stream"]
    head.append("Transfer-Encoding: chunked" if chunked else f"Content-Length: {size}")
    if token: head.append(f"Authorization: Token {token}")
    head.extend(extra)
    s.sendall(("\r\n".join(head) + "\r\n\r\n").encode())
    left = size if sent is None else sent
    block = b"\0" * 65536
    try:
        while left:
            part = block[:left]
            s.sendall((b"%x\r\n" % len(part) + part + b"\r\n") if chunked else part)
            left -= len(part)
        if chunked and sent is None: s.sendall(b"0\r\n\r\n")
    except OSError:
        pass  # refused before the body was sent; the answer says why
    return s

def status(s):
    try:
        return int(s.recv(64).split()[1])
    except (OSError, IndexError):
        return 0

def get(path, host_header=host):
    """The body of a GET."""
    s = connect()
    s.sendall(f"GET {path} HTTP/1.1\r\nHost: {host_header}\r\nConnection: close\r\n\r\n".encode())
    data = b""
    while part := s.recv(65536):
        data += part
    return data.partition(b"\r\n\r\n")[2].decode()

def hold(count, path, **kwargs):
    """`count` requests that each stop 1 MB short of their 3 MB body."""
    sockets = [send(path, 3 * MB, sent=2 * MB, **kwargs) for _ in range(count)]
    time.sleep(1)
    return sockets

def release(sockets):
    for s in sockets: s.close()
    time.sleep(1)

def stored_kb():
    # df, not du: nginx unlinks a body file as soon as it has opened it.
    out = subprocess.run(["docker", "exec", container, "df", "-k", "/var/cache/nginx"], capture_output=True, text=True).stdout
    return int(out.splitlines()[-1].split()[2])

clock = time.monotonic()

def check(label, got, want):
    global failed, clock
    took, clock = time.monotonic() - clock, time.monotonic()
    good = got == want
    failed |= not good
    print(f"  {'ok  ' if good else 'FAIL'} {label}: {got} ({took:.1f}s)" + ("" if good else f", want {want}"))

if mode.startswith("admin"):
    def sign_in(forwarded):
        return status(send("/admin/login/", 100, extra=[f"X-Forwarded-For: {forwarded}"] if forwarded else []))
    # What the last proxy before this nginx adds to the right of the client.
    tail = ", 198.51.100.7" if mode == "admin3" else ""
    for n in range(3):
        check(f"admin sign-in {n + 1} from one address", sign_in(f"192.0.2.{n}, 203.0.113.5{tail}"), 200)
    check("admin sign-in 4 from that address", sign_in(f"192.0.2.9, 203.0.113.5{tail}"), 429)
    check("admin sign-in from another address", sign_in(f"203.0.113.6{tail}"), 200)
    check("admin pages are not limited", status(send("/admin/", 100, extra=[f"X-Forwarded-For: 203.0.113.5{tail}"])), 200)
    for n in range(3):
        sign_in(None)
    check("without the header the peer address is counted", sign_in(None), 429)
    sys.exit(failed)

IMPORT, UPLOAD = "/api/v1/boards/import/", "/api/v1/cards/1/attachments/"
METRICS = "/api/v1/boards/1/summary/"
check("signed out, small body", status(send("/api/v1/auth/login/", 2000)), 200)
check("signed out, 900 KB body", status(send("/api/v1/auth/login/", 900_000)), 200)
for path in (IMPORT, UPLOAD):
    check(f"signed out, 20 MB to {path}", status(send(path, 20 * MB)), 401)
    check(f"signed out, chunked 20 MB to {path}", status(send(path, 20 * MB, chunked=True)), 401)
check("unknown token, 20 MB", status(send(UPLOAD, 20 * MB, token="other")), 401)
for path in (METRICS, "/accounts/login/", "/media/x", "/mcp", "/static/x", "/ws/boards/1/"):
    check(f"20 MB to {path}", status(send(path, 20 * MB)), 413)
check("signed in, 34 MB upload", status(send(UPLOAD, 34 * MB, token="good")), 200)
check("signed in, chunked 34 MB upload", status(send(UPLOAD, 34 * MB, token="good", chunked=True)), 200)
check("signed in, 36 MB upload", status(send(UPLOAD, 36 * MB, token="good")), 413)
# One config at a time: each of these bodies is stored three times over (the proxy
# and both stub servers), which adds up in a small Docker VM.
big = open(os.path.join(os.path.dirname(__file__), "big.lock"), "w")
fcntl.flock(big, fcntl.LOCK_EX)
check("signed in, 265 MB import", status(send(IMPORT, 265 * MB, token="good")), 200)
check("signed in, 267 MB import", status(send(IMPORT, 267 * MB, token="good")), 413)
check("token without read scope, 34 MB upload", status(send(UPLOAD, 34 * MB, token="scoped")), 200)
check("token without read scope, 265 MB import", status(send(IMPORT, 265 * MB, token="scoped")), 200)
fcntl.flock(big, fcntl.LOCK_UN)

# What the proxy stores for requests that never finish.
open_sockets = [send(IMPORT, 20 * MB, sent=19 * MB) for _ in range(2)]
time.sleep(1)
held = stored_kb()
check(f"unfinished signed-out bodies stored ({held} KB) stay under 2 MB", held < 2048, True)
release(open_sockets)

# How many large bodies one account may have in transit. Every request here comes
# from one address.
held = hold(2, IMPORT, token="good")
check("a third import by one account", status(send(IMPORT, 3 * MB, token="good")), 200)
held += hold(1, IMPORT, token="good", chunked=True)
check("a fourth import", status(send(IMPORT, 3 * MB, token="good")), 429)
junk = ["Cookie: sessionid=anything", "X-Visiban-Account: 9"]
check("a fourth import with other cookies and headers", status(send(IMPORT, 3 * MB, token="good", extra=junk)), 429)
check("another account, same address", status(send(IMPORT, 3 * MB, token="second")), 200)
check("an upload by the first account", status(send(UPLOAD, 3 * MB, token="good")), 200)
release(held)
check("an import after the others ended", status(send(IMPORT, 3 * MB, token="good")), 200)
held = hold(9, UPLOAD, token="good")
check("a tenth upload by one account", status(send(UPLOAD, 3 * MB, token="good")), 200)
held += hold(1, UPLOAD, token="good")
check("an eleventh upload", status(send(UPLOAD, 3 * MB, token="good")), 429)
check("a small request by that account", status(send(UPLOAD, 2000, token="good")), 200)
check("an upload by another account", status(send(UPLOAD, 3 * MB, token="second")), 200)
release(held)
held = hold(3, IMPORT, token="scoped")
check("a fourth import, token without read scope", status(send(IMPORT, 3 * MB, token="scoped")), 429)
release(held)
held = hold(3, IMPORT, token="unnamed")
check("a fourth import when the backend names no account", status(send(IMPORT, 3 * MB, token="unnamed")), 429)
release(held)

check("the path and query reach the backend unchanged", get("/api/v1/echo/a%2Fb%20c?d=e%26f"), "/api/v1/echo/a%2Fb%20c?d=e%26f")
for sent, want in ((host, host), (f"{host}:8443", f"{host}:8443"), (f"{host}:443", host), (f"{host}:80", host)):
    check(f"WebSocket Host {sent}", get("/ws/echo/", sent), want)
sys.exit(failed)
PY

# run_config <key> <label> <conf> <scheme> <container-port> [certdir] [probe mode]
# Runs in the background, with its own container and port; `finish` collects it.
run_config() {
  local name="$NAME-$1" port="$PORT"
  names+=("$name"); keys+=("$1"); PORT=$((PORT + 1))
  probe_config "$name" "$port" "${@:2}" > "$work/$1.log" 2>&1 &
  pids+=("$!")
}
keys=(); pids=()
probe_config() {
  local name="$1" port="$2" label="$3" conf="$4" scheme="$5" cport="$6" h bad=0
  echo "── $label"
  local args=(-d --name "$name" -p "127.0.0.1:${port}:${cport}" --tmpfs "$tmpfs_opts"
    -v "$conf:/etc/nginx/conf.d/default.conf:ro" -v "$work/stub.conf:/etc/nginx/conf.d/stub.conf:ro"
    -v "$work/dist:/usr/share/nginx/html:ro")
  for h in $(grep -oE 'proxy_pass[[:space:]]+http://[^:;/]+' "$conf" | awk '{print $2}' | sed 's|http://||' | sort -u); do
    args+=(--add-host "$h:127.0.0.1")
  done
  [ -n "${7:-}" ] && args+=(-v "$7:/etc/letsencrypt:ro")
  if ! docker run "${args[@]}" "$IMAGE" >/dev/null; then echo "  FAIL docker run" >&2; return 1; fi
  sleep 2
  docker exec "$name" nginx -t 2>&1 | grep -E 'emerg|warn'
  docker exec "$name" df -h /var/cache/nginx | tail -1 | sed 's/^/  temp directory: /'
  python3 "$work/probe.py" "$scheme" "$port" "$HOST_UNDER_TEST" "$name" "${8:-body}" || bad=1
  docker rm -f "$name" >/dev/null 2>&1
  return "$bad"
}
finish() {
  local i
  for i in "${!pids[@]}"; do
    wait "${pids[$i]}" || FAIL=1
    cat "$work/${keys[$i]}.log"
  done
}

# helm_conf <output> [helm flags]
helm_conf() {
  local out="$1"; shift
  helm template t helm/visiban --set-string secret.djangoSecretKey=structure-check-not-a-real-secret \
    --set-string postgresql.auth.password=structure-check-not-a-real-password \
    --set backend.settings.allowedHosts="$HOST_UNDER_TEST" "$@" > "$out.yaml" || exit 1
  yq 'select(.kind == "ConfigMap" and (.metadata.name | test("nginx$"))) | .data."nginx.conf"' "$out.yaml" > "$out"
}
helm_conf "$work/helm.conf"
run_config helm "helm ConfigMap" "$work/helm.conf" http 8080
admin_flags=(--set frontend.adminSignInRate=5r/m --set backend.settings.adminAllowedIPs=0.0.0.0/0 --set ingress.enabled=true)
helm_conf "$work/admin2.conf" "${admin_flags[@]}"
run_config admin2 "helm admin sign-in limit, behind the ingress" "$work/admin2.conf" http 8080 "" admin2
helm_conf "$work/admin3.conf" "${admin_flags[@]}" --set backend.settings.numProxies=3
run_config admin3 "helm admin sign-in limit, one more proxy" "$work/admin3.conf" http 8080 "" admin3

render() { sed -e "s/\${DOMAIN}/$HOST_UNDER_TEST/g" -e 's/\${ANALYTICS_UPSTREAM}/backend/g' "$1"; }
render nginx/app-http.conf.template > "$work/http.conf"
run_config http "compose HTTP template" "$work/http.conf" http 80

cp nginx/app.conf.template "$work/app.template"
bash scripts/render-nginx-hsts.sh "$work/app.template" letsencrypt >/dev/null || FAIL=1
render "$work/app.template" > "$work/https.conf"
certs="$work/le/live/$HOST_UNDER_TEST"; mkdir -p "$certs"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$HOST_UNDER_TEST" \
  -keyout "$certs/privkey.pem" -out "$certs/fullchain.pem" >/dev/null 2>&1
run_config https "compose HTTPS template" "$work/https.conf" https 443 "$work/le"
finish

echo
[ "$FAIL" -eq 0 ] && { echo "PASSED: the limits hold on all three nginx configs"; exit 0; }
echo "FAILED: request-body limits" >&2; exit 1
