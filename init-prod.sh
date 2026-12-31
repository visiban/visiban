#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# init-prod.sh — one-time production setup: configure TLS mode, obtain
# certificates if needed, and start the production stack.
#
# TLS_MODE (set in .env):
#   letsencrypt  — (default) obtain a Let's Encrypt certificate via ACME
#   selfsigned   — generate a self-signed certificate for staging / internal use
#   none         — serve over plain HTTP (no TLS); set UPSTREAM_TLS_PROXY=true
#                  when a proxy in front of this host terminates TLS
#
# Usage:
#   cp .env.example .env   # fill in DOMAIN, TLS_MODE, DJANGO_SECRET_KEY, etc.
#   chmod +x init-prod.sh
#   ./init-prod.sh
# ---------------------------------------------------------------------------
set -euo pipefail

# Load .env so DOMAIN, TLS_MODE, etc. are available
if [[ ! -f .env ]]; then
  echo "ERROR: .env file not found. Copy .env.example and fill in the required values."
  exit 1
fi
set -a
# shellcheck disable=SC1091
source .env
set +a

: "${DOMAIN:?Set DOMAIN=yourdomain.com in .env}"

# docker-compose.prod.yml itself now fails closed on a missing APP_VERSION too
# (${APP_VERSION:?...}, #1074) — no more silent fallback to the mutable
# `latest` tag. Checking it here as well gives a clear, early failure before
# any docker/certbot work starts, rather than compose's own (also clear, but
# later) error on the first `up`/`pull`.
: "${APP_VERSION:?Set APP_VERSION=vX.Y.Z in .env — see .env.example for the version this checkout was released with. It no longer defaults to the mutable 'latest' tag.}"

# docker-compose.prod.yml splices these passwords raw into postgres:// and
# redis:// URLs, and Compose cannot percent-encode. A "/", "?", "#" or "%" (or
# whitespace) moves the host into the path and the backend cannot start; "[" or
# "]" make the URL parser read the password as an IPv6 address.
# `openssl rand -base64` emits "/" in about half of its outputs, so refuse early
# with the fix rather than after the images are pulled. The pattern lives in a
# variable because a bracket expression containing "]" cannot be written inline
# in [[ =~ ]]; "]" must come first to be literal.
_unsafe_url_chars='[][/?#%[:space:]]'
for var in DB_PASSWORD REDIS_PASSWORD; do
  if [[ -z "${!var:-}" ]]; then
    echo "ERROR: Set ${var} in .env — generate one with: openssl rand -hex 32"
    exit 1
  fi
  if [[ "${!var}" =~ $_unsafe_url_chars ]]; then
    echo "ERROR: ${var} contains a character (/ ? # % [ ] or whitespace) that breaks the"
    echo "       connection URL it is placed into. Regenerate it with: openssl rand -hex 32"
    exit 1
  fi
  # The value .env.example ships is public. A first install is refused. An
  # existing one only gets a warning, because its database keeps the password it
  # was created with and refusing would block the upgrade. Existing means this
  # script has rendered nginx/active.conf.template before, or the database volume
  # is there (an upgrade from a fresh checkout has only the volume).
  if [[ "${!var}" == "change-me-in-production" ]]; then
    if [[ ! -f nginx/active.conf.template ]] \
      && ! docker volume inspect "${COMPOSE_PROJECT_NAME:-visiban}_pgdata" >/dev/null 2>&1; then
      echo "ERROR: ${var} in .env is still the placeholder from .env.example."
      echo "       Generate your own with: openssl rand -hex 32"
      exit 1
    fi
    echo "WARNING: ${var} in .env is still the public placeholder from .env.example."
    echo "         Change it: see ${var} in docs/administration/secret-rotation.md."
  fi
done

TLS_MODE="${TLS_MODE:-letsencrypt}"

# ---------------------------------------------------------------------------
# Validate TLS_MODE
# ---------------------------------------------------------------------------
case "${TLS_MODE}" in
  letsencrypt|selfsigned|none) ;;
  *)
    echo "ERROR: Invalid TLS_MODE='${TLS_MODE}'. Must be one of: letsencrypt, selfsigned, none."
    exit 1
    ;;
esac

# UPSTREAM_TLS_PROXY=true: TLS_MODE=none behind a proxy that terminates TLS and
# sets X-Forwarded-Proto. It has no effect with the other modes, where nginx
# terminates TLS itself.
UPSTREAM_TLS_PROXY="${UPSTREAM_TLS_PROXY:-false}"
case "${UPSTREAM_TLS_PROXY}" in
  true|false) ;;
  *)
    echo "ERROR: Invalid UPSTREAM_TLS_PROXY='${UPSTREAM_TLS_PROXY}'. Must be true or false."
    exit 1
    ;;
esac

# ---------------------------------------------------------------------------
# Select the nginx config template
# ---------------------------------------------------------------------------
if [[ "${TLS_MODE}" == "none" && "${UPSTREAM_TLS_PROXY}" == "true" ]]; then
  echo "==> TLS_MODE=none behind an upstream TLS proxy: trusting its X-Forwarded-Proto."
  echo "    Only that proxy may be able to reach port 80 of this host."
  sed 's/^    # __UPSTREAM_TLS_PROXY__$/    "~*^https *(,|$)"    https;/' \
    nginx/app-http.conf.template > nginx/active.conf.template
elif [[ "${TLS_MODE}" == "none" ]]; then
  echo ""
  echo "  ============================================================"
  echo "  WARNING: TLS_MODE=none — Visiban will serve over plain HTTP."
  echo "  Session cookies and API traffic will NOT be encrypted."
  echo "  Do NOT use this for deployments reachable from the public internet."
  echo "  ============================================================"
  echo ""
  cp nginx/app-http.conf.template nginx/active.conf.template
else
  cp nginx/app.conf.template nginx/active.conf.template

  # Render the Strict-Transport-Security header (#1201) — see
  # scripts/render-nginx-hsts.sh for the full rationale, the
  # SECURE_HSTS_SECONDS validation rules, and its --self-test. nginx's copy
  # of the header is the one that actually reaches the client
  # (app.conf.template hides Django's own copy on every proxied path with
  # proxy_hide_header), so this is the only place the value is computed.
  scripts/render-nginx-hsts.sh nginx/active.conf.template "${TLS_MODE}"
fi

# ---------------------------------------------------------------------------
# Certificate handling
# ---------------------------------------------------------------------------
CERT_DIR="certbot/conf/live/${DOMAIN}"

case "${TLS_MODE}" in
  letsencrypt)
    : "${CERTBOT_EMAIL:?Set CERTBOT_EMAIL=admin@yourdomain.com in .env (required for TLS_MODE=letsencrypt)}"
    if [[ -d "${CERT_DIR}" ]]; then
      echo "==> Certificate already exists — skipping issuance."
    else
      echo "==> Requesting Let's Encrypt certificate for ${DOMAIN}..."
      echo "    (certbot will briefly bind port 80 to complete the ACME challenge)"
      mkdir -p certbot/conf certbot/www
      # Standalone issuance binds :80 itself. When this script is re-run to
      # switch from TLS_MODE=none/selfsigned, the nginx container from the
      # earlier run still holds :80 and `docker run -p 80:80` fails with "port
      # is already allocated". Stop it first; the `up -d` and restart below
      # bring it back on the new config.
      docker compose -f docker-compose.prod.yml stop nginx >/dev/null 2>&1 || true
      docker run --rm \
        -p 80:80 \
        -v "$(pwd)/certbot/conf:/etc/letsencrypt" \
        certbot/certbot:v5.8.0 certonly --standalone \
        --email "${CERTBOT_EMAIL}" \
        --agree-tos \
        --no-eff-email \
        -d "${DOMAIN}"
      echo "==> Certificate obtained."
    fi
    ;;

  selfsigned)
    echo ""
    echo "  ============================================================"
    echo "  WARNING: TLS_MODE=selfsigned — using a self-signed certificate."
    echo "  Browsers will show a security warning. This is intended for"
    echo "  staging, internal, or development environments only."
    echo "  ============================================================"
    echo ""
    if [[ -f "${CERT_DIR}/fullchain.pem" && -f "${CERT_DIR}/privkey.pem" ]]; then
      echo "==> Self-signed certificate already exists — skipping generation."
    else
      echo "==> Generating self-signed certificate for ${DOMAIN}..."
      mkdir -p "${CERT_DIR}"
      openssl req -x509 -nodes -newkey rsa:2048 \
        -days 365 \
        -keyout "${CERT_DIR}/privkey.pem" \
        -out "${CERT_DIR}/fullchain.pem" \
        -subj "/CN=${DOMAIN}" \
        -addext "subjectAltName=DNS:${DOMAIN}" \
        2>/dev/null
      echo "==> Self-signed certificate generated (valid for 365 days)."
    fi
    ;;

  none)
    # No certificates needed — ensure the certbot dirs exist so the nginx
    # volume mount does not fail (the dirs are mounted read-only but the
    # mount point must exist).
    mkdir -p certbot/conf certbot/www
    ;;
esac

# ---------------------------------------------------------------------------
# Manage FORCE_INSECURE_COOKIES based on TLS mode
# ---------------------------------------------------------------------------
if [[ "${TLS_MODE}" == "none" && "${UPSTREAM_TLS_PROXY}" != "true" ]]; then
  # Append FORCE_INSECURE_COOKIES to .env if not already present, so Django
  # disables secure cookie flags for this deployment.
  if ! grep -q '^FORCE_INSECURE_COOKIES=' .env; then
    echo "" >> .env
    echo "# Auto-set by init-prod.sh for TLS_MODE=none" >> .env
    echo "FORCE_INSECURE_COOKIES=true" >> .env
    echo "==> Set FORCE_INSECURE_COOKIES=true in .env (required for plain-HTTP mode)."
  fi
else
  # Browsers use HTTPS here: nginx or an upstream proxy terminates TLS.
  # Clean up FORCE_INSECURE_COOKIES if it was previously auto-set for TLS_MODE=none.
  # Leaving it enabled when TLS is active weakens security — Django will refuse to
  # start if it detects FORCE_INSECURE_COOKIES=true with HTTPS CORS origins.
  if grep -q '^FORCE_INSECURE_COOKIES=true' .env; then
    # Remove the setting and its auto-set comment
    sed -i.bak '/^# Auto-set by init-prod.sh for TLS_MODE=none$/d' .env
    sed -i.bak '/^FORCE_INSECURE_COOKIES=true$/d' .env
    rm -f .env.bak
    echo "==> Removed FORCE_INSECURE_COOKIES=true from .env (not needed for TLS_MODE=${TLS_MODE}, UPSTREAM_TLS_PROXY=${UPSTREAM_TLS_PROXY})."
  fi
  # Only the exact line above is removed. Say so when another spelling stays,
  # because cookies then go out without their Secure flag.
  if grep -qiE "^(export )?FORCE_INSECURE_COOKIES=[\"']?(true|on|ok|yes|y|1)([^a-z0-9]|\$)" .env; then
    echo "WARNING: FORCE_INSECURE_COOKIES is still on in .env. Browsers use HTTPS here:"
    echo "         remove that line and run this script again."
  fi
fi

# ---------------------------------------------------------------------------
# Start the stack
# ---------------------------------------------------------------------------
echo "==> Starting Visiban..."

COMPOSE_ARGS="-f docker-compose.prod.yml"

if [[ "${TLS_MODE}" == "letsencrypt" ]]; then
  # Start the certbot renewal service alongside the main stack
  docker compose ${COMPOSE_ARGS} --profile letsencrypt up -d
else
  docker compose ${COMPOSE_ARGS} up -d
fi

# nginx renders nginx/active.conf.template and loads the certificate only when
# it starts, and `up -d` leaves a running nginx alone because its own compose
# config never changes. Without this restart, re-running this script to switch
# TLS_MODE or to pick up a regenerated certificate silently kept serving the
# old config.
docker compose ${COMPOSE_ARGS} restart nginx >/dev/null

echo ""
case "${TLS_MODE}" in
  letsencrypt)
    echo "  Visiban is live at https://${DOMAIN}"
    ;;
  selfsigned)
    echo "  Visiban is live at https://${DOMAIN}"
    echo "  (browser will show a certificate warning — this is expected with self-signed certs)"
    ;;
  none)
    if [[ "${UPSTREAM_TLS_PROXY}" == "true" ]]; then
      echo "  Visiban is live on port 80 of this host, for your proxy to serve as https://${DOMAIN}"
    else
      echo "  Visiban is live at http://${DOMAIN}"
    fi
    ;;
esac
echo ""
echo "  Logs:    docker compose -f docker-compose.prod.yml logs -f"
echo "  Stop:    docker compose -f docker-compose.prod.yml down"
