#!/usr/bin/env bash
# scripts/nginx-body-limits-check.sh — behavioral check of the request-body
# limits against a real nginx, for the three configs that proxy to the backend:
# the Helm ConfigMap, nginx/app.conf.template and nginx/app-http.conf.template.
#
# WHY: backend/boards/tests/test_proxy_body_limits.py reads the config text in
# CI. Only a running nginx shows that the credential check happens before the
# body is stored, and that real uploads still pass.
#
# Needs: docker, helm, yq (mikefarah v4), openssl, python3. Local only: CI uses
# kaniko and has no Docker daemon. Run:  bash scripts/nginx-body-limits-check.sh
#
# The stub backend is a second server in the same nginx. It knows two tokens:
# "good" (200) and "scoped" (403: signed in, but not allowed to read).
set -u
cd "$(dirname "$0")/.." || exit 1
IMAGE="${NGINX_IMAGE:-nginx:1.30-alpine}"
PORT="${BODY_CHECK_PORT:-18081}"
# BODY_CHECK_NAME: container name prefix. BODY_CHECK_WORKDIR: an existing empty
# directory for the rendered files, kept afterwards.
HOST_UNDER_TEST="body-check.visiban.test"
for c in docker helm yq openssl python3; do
  command -v "$c" >/dev/null || { echo "ERROR: $c not on PATH" >&2; exit 1; }
done
work="${BODY_CHECK_WORKDIR:-$(mktemp -d)}"
NAME="${BODY_CHECK_NAME:-visiban-body-check}-$$"; FAIL=0
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1; [ -n "${BODY_CHECK_WORKDIR:-}" ] || rm -rf "$work"; }
trap cleanup EXIT

tmpfs_opts="${NGINX_TMPFS_OPTS:-/var/cache/nginx:size=25%}"
mkdir -p "$work/dist"; echo '<!doctype html>' > "$work/dist/index.html"
cat > "$work/stub.conf" <<'STUB'
map $http_authorization $stub_me { default 401; "Token good" 200; "Token scoped" 403; }
server {
    listen 8000;
    client_max_body_size 0;
    access_log off;
    location = /api/v1/auth/me/ {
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
import socket, ssl, subprocess, sys, time

scheme, port, host, container = sys.argv[1], int(sys.argv[2]), sys.argv[3], sys.argv[4]
has_static = sys.argv[5] == "yes"  # the chart does not proxy /static/
MB = 1024 * 1024
failed = False

def connect():
    s = socket.create_connection(("127.0.0.1", port), timeout=60)
    if scheme == "https":
        ctx = ssl.create_default_context(); ctx.check_hostname = False; ctx.verify_mode = ssl.CERT_NONE
        s = ctx.wrap_socket(s, server_hostname=host)
    return s

def send(path, size, token=None, chunked=False, sent=None):
    """Send `sent` of a `size`-byte body (default: all); return the open socket."""
    s = connect()
    head = [f"POST {path} HTTP/1.1", f"Host: {host}", "Connection: close", "Content-Type: application/octet-stream"]
    head.append("Transfer-Encoding: chunked" if chunked else f"Content-Length: {size}")
    if token: head.append(f"Authorization: Token {token}")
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

def stored_kb():
    # df, not du: nginx unlinks a body file as soon as it has opened it.
    out = subprocess.run(["docker", "exec", container, "df", "-k", "/var/cache/nginx"], capture_output=True, text=True).stdout
    return int(out.splitlines()[-1].split()[2])

def check(label, got, want):
    global failed
    good = got == want
    failed |= not good
    print(f"  {'ok  ' if good else 'FAIL'} {label}: {got}" + ("" if good else f", want {want}"))

IMPORT, UPLOAD = "/api/v1/boards/import/", "/api/v1/cards/1/attachments/"
check("signed out, small body", status(send("/api/v1/auth/login/", 2000)), 200)
check("signed out, 900 KB body", status(send("/api/v1/auth/login/", 900_000)), 200)
for path in (IMPORT, UPLOAD):
    check(f"signed out, 20 MB to {path}", status(send(path, 20 * MB)), 401)
    check(f"signed out, chunked 20 MB to {path}", status(send(path, 20 * MB, chunked=True)), 401)
check("unknown token, 20 MB", status(send(UPLOAD, 20 * MB, token="other")), 401)
for path in ("/accounts/login/", "/media/x", "/mcp", "/ws/boards/1/") + (("/static/x",) if has_static else ()):
    check(f"20 MB to {path}", status(send(path, 20 * MB)), 413)
check("signed in, 34 MB upload", status(send(UPLOAD, 34 * MB, token="good")), 200)
check("signed in, chunked 34 MB upload", status(send(UPLOAD, 34 * MB, token="good", chunked=True)), 200)
check("signed in, 36 MB upload", status(send(UPLOAD, 36 * MB, token="good")), 413)
check("signed in, 34 MB import", status(send(IMPORT, 34 * MB, token="good")), 200)
check("signed in, 36 MB import", status(send(IMPORT, 36 * MB, token="good")), 413)
check("token without read scope, 34 MB upload", status(send(UPLOAD, 34 * MB, token="scoped")), 200)

# What the proxy stores for requests that never finish.
open_sockets = [send(IMPORT, 20 * MB, sent=19 * MB) for _ in range(2)]
time.sleep(1)
held = stored_kb()
check(f"unfinished signed-out bodies stored ({held} KB) stay under 2 MB", held < 2048, True)
for s in open_sockets: s.close()
sys.exit(failed)
PY

# run_config <label> <conf> <scheme> <container-port> <proxies /static/: yes|no> [certdir]
run_config() {
  local label="$1" conf="$2" scheme="$3" cport="$4" h
  echo "── $label"
  local args=(-d --name "$NAME" -p "127.0.0.1:${PORT}:${cport}" --tmpfs "$tmpfs_opts"
    -v "$conf:/etc/nginx/conf.d/default.conf:ro" -v "$work/stub.conf:/etc/nginx/conf.d/stub.conf:ro"
    -v "$work/dist:/usr/share/nginx/html:ro")
  for h in $(grep -oE 'proxy_pass[[:space:]]+http://[^:;/]+' "$conf" | awk '{print $2}' | sed 's|http://||' | sort -u); do
    args+=(--add-host "$h:127.0.0.1")
  done
  [ -n "${6:-}" ] && args+=(-v "$6:/etc/letsencrypt:ro")
  if ! docker run "${args[@]}" "$IMAGE" >/dev/null; then echo "  FAIL docker run" >&2; FAIL=1; return; fi
  sleep 2
  docker exec "$NAME" nginx -t 2>&1 | grep -E 'emerg|warn'
  docker exec "$NAME" df -h /var/cache/nginx | tail -1 | sed 's/^/  temp directory: /'
  python3 "$work/probe.py" "$scheme" "$PORT" "$HOST_UNDER_TEST" "$NAME" "$5" || FAIL=1
  docker rm -f "$NAME" >/dev/null 2>&1
}

helm template t helm/visiban --set-string secret.djangoSecretKey=structure-check-not-a-real-secret \
  --set-string postgresql.auth.password=structure-check-not-a-real-password \
  --set backend.settings.allowedHosts="$HOST_UNDER_TEST" > "$work/helm.yaml" || exit 1
yq 'select(.kind == "ConfigMap" and (.metadata.name | test("nginx$"))) | .data."nginx.conf"' "$work/helm.yaml" > "$work/helm.conf"
run_config "helm ConfigMap" "$work/helm.conf" http 8080 no

render() { sed -e "s/\${DOMAIN}/$HOST_UNDER_TEST/g" "$1"; }
render nginx/app-http.conf.template > "$work/http.conf"
run_config "compose HTTP template" "$work/http.conf" http 80 yes

cp nginx/app.conf.template "$work/app.template"
bash scripts/render-nginx-hsts.sh "$work/app.template" letsencrypt >/dev/null || FAIL=1
render "$work/app.template" > "$work/https.conf"
certs="$work/le/live/$HOST_UNDER_TEST"; mkdir -p "$certs"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$HOST_UNDER_TEST" \
  -keyout "$certs/privkey.pem" -out "$certs/fullchain.pem" >/dev/null 2>&1
run_config "compose HTTPS template" "$work/https.conf" https 443 yes "$work/le"

echo
[ "$FAIL" -eq 0 ] && { echo "PASSED: request-body limits hold on all three nginx configs"; exit 0; }
echo "FAILED: request-body limits" >&2; exit 1
