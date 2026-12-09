#!/usr/bin/env bash
#
# gate-selftest-exempt: this IS a live kind-cluster boot drill — a synthetic
# --self-test would need to boot a second real cluster, which defeats the
# point of proving the chart actually starts. Its own step 4 (NEGATIVE: a
# placeholder-SECRET_KEY install must be REJECTED) already is the
# known-bad-input assertion #1093 asks for, run against the real chart
# instead of a fixture. See docs/development/ci-gates.md.
#
# Runtime deploy smoke test for the Visiban Helm chart on a kind cluster (#1116).
#
# The half scripts/helm-structure-check.sh cannot reach: actually BOOT the chart.
# A chart renders green and crash-loops; a hook is declared and never fires; an
# env var is wired and rejected by the app at import time. #1038 was all three at
# once, and it was found by a human upgrading production by hand because nothing
# in CI had ever started this chart.
#
# What it asserts, in order:
#   1. ONE `helm install` of the chart's own defaults completes on a cluster with
#      no pre-existing database — the documented quick-start path, end to end.
#      This step is #1117's acceptance criterion: it used to require a two-phase
#      `install --no-hooks` + `upgrade` workaround, because the migrate Job was a
#      pre-install hook and Helm runs those before it creates the PostgreSQL it
#      needs.
#   2. `helm test` passes — the same hook operators run, so CI and operators
#      verify one invariant rather than two drifting approximations of it.
#   3. The one-time admin password is retrievable from the shared emptyDir, which
#      is the documented way an operator gets their first login.
#   3b. Django admin static assets actually resolve (#1228): `/admin/login/`
#      returns 200 and a hashed `/static/admin/...` href pulled from that page
#      also returns 200 — proving the `collectstatic` init container's output
#      (CompressedManifestStaticFilesStorage's staticfiles.json included)
#      reached the `backend` container's filesystem via the shared `static`
#      volume, not just its own now-discarded init-container filesystem.
#   4. NEGATIVE: an install carrying the chart's placeholder SECRET_KEY is
#      REJECTED. A guard that stopped firing looks exactly like one that never
#      fires, so the fail-closed path is asserted, not assumed.
#   5. UPGRADE: rotating DJANGO_SECRET_KEY in a single `helm upgrade` succeeds —
#      #1038 blocker 2 at runtime, on the path that actually broke.
#   6. HA: scaling to three backend replicas rolls out, so the advisory lock in
#      `manage.py migrate_with_lock` serializes concurrent migrate init
#      containers instead of deadlocking them (#1117).
#   7. `helm uninstall` removes everything the chart created — the property a
#      hook-annotated PostgreSQL would have broken, and the reason #1117 was
#      fixed with an init container rather than by hook-annotating the database.
#   8. PUBLIC DEMO MODE (#1180): a fresh install from values-demo.yaml seeds
#      itself through the post-install hook, `helm test` proves the fence
#      (published sign-in 200, board create 403 `demo_read_only`, a card move
#      200, a countdown in site-config), a reset run from the CronJob succeeds
#      and leaves the published login working, and uninstall leaves nothing.
#   9. VALKEY AUTH (#1211), opt-in with DRILL_VALKEY_AUTH=1 (CI sets it): an install with valkey.auth.existingSecret, then an upgrade
#      to a chart-managed valkey.auth.password — both passwords holding "/" and
#      "@", the characters that split a URL spliced in raw (#1229). Each phase
#      proves Valkey refuses an unauthenticated client, the backend round-trips
#      the cache and the Channels layer through it, `helm test` passes, and
#      `helm get manifest` carries no plaintext password.
#  10. EXTERNAL REDIS existingSecret (#1426, the live half of #1361), opt-in with
#      DRILL_EXTERNAL_REDIS=1 (CI sets it): valkey.enabled=false against a
#      password-protected Valkey the drill deploys itself, with an ACL USER in
#      externalRedis.url/cacheUrl (`redis://visiban@host`, no password) and the
#      password only in externalRedis.existingSecret. Proves the instance refuses
#      anonymous and wrong-password clients, the backend (settings.py
#      _apply_redis_password splices the Secret's password into the URL) is
#      Ready and round-trips the cache and the Channels layer, `helm test`
#      passes, and the password is in the Secret only.
#
# Images are THIS COMMIT's backend/Dockerfile and frontend/Dockerfile builds,
# side-loaded into kind. In CI they are the per-commit kaniko images
# (backend-docker-build / frontend-docker-build push them to
# $CI_REGISTRY_IMAGE/ci/<name>), pulled by digest and checked against
# CI_COMMIT_SHA by scripts/drill-image.sh, never rebuilt in dind (#2492); run
# locally, or in a CI project with no container registry, they are built from
# the working tree. Never the last RELEASED image: drilling the HEAD chart
# against it would mean a red here is version skew rather than a deploy
# regression — which is the failure mode that makes a drill get ignored.
#
# Requires: docker, kind, kubectl, helm.
# Usage:   bash scripts/helm-install-drill.sh
# Env:     KIND_CLUSTER   cluster name (default visiban-install)
#          KEEP_CLUSTER=1 skip teardown, to poke at a failed run
#          EXTRA_HELM_ARGS  appended to every install/upgrade. Escape hatch for
#                           local-only obstacles, e.g. pointing the datastores
#                           at side-loaded images when Docker Hub rate-limits
#                           the kind node (429 on postgres / valkey), or at an
#                           out-of-band instance:
#                             EXTRA_HELM_ARGS="--set valkey.enabled=false \
#                               --set externalRedis.url=redis://my-valkey:6379/0 \
#                               --set externalRedis.cacheUrl=redis://my-valkey:6379/1"
#                           CI does not set it, so CI always drills the shipped
#                           defaults on amd64.
#          DRILL_VALKEY_AUTH=1  also run step 9 (bundled Valkey password auth,
#                           #1211). Off by default; CI's helm-install job sets it.
#          DRILL_EXTERNAL_REDIS=1  also run step 10 (external Redis with an ACL
#                           user + externalRedis.existingSecret, #1426). Off by
#                           default; CI's helm-install job sets it.
#
# Use a current kind (CI pins KIND_VERSION in .gitlab-ci.yml). Valkey dying with
# "Fatal: Can't initialize Background Jobs. Error message: Operation not
# permitted" (seen with the pre-#1200 bitnami/valkey:latest, Valkey 9.x) is an
# OUTDATED kind, not the host: kind v0.11's node image ships a seccomp profile
# that answers clone3 with EPERM, so pthread_create fails. The same Rancher
# Desktop arm64 host passes this whole drill on kind v0.24.0.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHART="$REPO_ROOT/helm/visiban"
CLUSTER="${KIND_CLUSTER:-visiban-install}"
RELEASE="drill"
NAMESPACE="visiban-drill"
TAG="drill-$(date +%s)"
BACKEND_IMAGE="visiban-drill/backend:${TAG}"
FRONTEND_IMAGE="visiban-drill/frontend:${TAG}"
SECRET_KEY_A="drill-secret-key-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
SECRET_KEY_B="drill-secret-key-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

step()  { echo; echo "▶ $*"; }
ok()    { echo "  ✓ $*"; }
die()   { echo "  ✗ FAIL: $*" >&2; dump_diagnostics; exit 1; }

dump_diagnostics() {
  echo >&2
  echo "─── diagnostics ──────────────────────────────────────────" >&2
  kubectl -n "$NAMESPACE" get pods,jobs -o wide 2>&1 | sed 's/^/  /' >&2 || true
  echo >&2
  kubectl -n "$NAMESPACE" get events --sort-by=.lastTimestamp 2>&1 | tail -30 | sed 's/^/  /' >&2 || true
  # Logs from anything not cleanly Succeeded — the crash-loop is almost always
  # the whole story, and hunting for it by hand costs a re-run.
  #
  # `.status.phase` alone is NOT enough: a pod reads "Running" as soon as its
  # containers have started, regardless of whether they are actually Ready.
  # A container stuck failing its readiness probe (the case that matters most
  # here) is phase=Running with containerStatuses[*].ready=false, and the old
  # phase-only check skipped it — silently discarding the one log that would
  # have explained the failure.
  for pod in $(kubectl -n "$NAMESPACE" get pods -o name 2>/dev/null); do
    local phase ready all_ready
    phase="$(kubectl -n "$NAMESPACE" get "$pod" -o jsonpath='{.status.phase}' 2>/dev/null || echo '')"
    ready="$(kubectl -n "$NAMESPACE" get "$pod" -o jsonpath='{range .status.containerStatuses[*]}{.ready}{" "}{end}' 2>/dev/null || echo '')"
    all_ready="true"
    [ -z "$ready" ] && all_ready="false"
    for r in $ready; do [ "$r" = "true" ] || all_ready="false"; done
    if [ "$phase" = "Succeeded" ]; then
      continue
    fi
    if [ "$phase" = "Running" ] && [ "$all_ready" = "true" ]; then
      continue
    fi
    echo >&2; echo "  ── logs: $pod (phase=$phase ready=$all_ready)" >&2
    kubectl -n "$NAMESPACE" logs "$pod" --all-containers --tail=60 2>&1 | sed 's/^/    /' >&2 || true
  done
}

# Per-run scratch directory (#1646, same class as #1427). The placeholder-install
# log used to be a fixed system temp path, so two concurrent drills (parallel
# worktrees) read each other's install output. Removed by teardown() on EXIT.
# Do not write a hardcoded system temp path in this file:
# `helm-structure-check.sh --lint-tmp` (run in CI) rejects it.
RUN_TMP="$(mktemp -d)"
export TMPDIR="$RUN_TMP"

teardown() {
  rm -rf "$RUN_TMP"
  if [ "${KEEP_CLUSTER:-0}" = "1" ]; then
    echo; echo "KEEP_CLUSTER=1 — leaving cluster '$CLUSTER' up. Remove with: kind delete cluster --name $CLUSTER"
    return
  fi
  echo; echo "▶ Tearing down"
  kind delete cluster --name "$CLUSTER" >/dev/null 2>&1 || true
}
trap teardown EXIT

# Shared install arguments. Everything that is not under test is pinned here so
# a failure is attributable to the chart rather than to drill configuration.
install_args() {
  # shellcheck disable=SC2086
  [ -n "${EXTRA_HELM_ARGS:-}" ] && printf '%s\n' ${EXTRA_HELM_ARGS}
  cat <<ARGS
--namespace $NAMESPACE
--create-namespace
--set backend.image.repository=visiban-drill/backend
--set backend.image.tag=$TAG
--set backend.image.pullPolicy=Never
--set frontend.image.repository=visiban-drill/frontend
--set frontend.image.tag=$TAG
--set frontend.image.pullPolicy=Never
--set backend.settings.allowedHosts=drill.visiban.local
--set backend.settings.corsAllowedOrigins=http://drill.visiban.local
--set backend.settings.frontendUrl=http://drill.visiban.local
--set backend.settings.siteDomain=drill.visiban.local
--set backend.settings.forceInsecureCookies=true
--set backend.email.backend=console
--set backend.mediaPersistence.enabled=false
--set postgresql.primary.persistence.enabled=false
--set-string postgresql.auth.password=drill-db-password-1
--set ingress.enabled=false
ARGS
}

# Public demo mode (#1180): the shipped values-demo.yaml, plus exactly what it
# deliberately leaves out (images, secrets). Nothing else is overridden, so the
# drill installs the reference deployment's own shape — NUM_PROXIES, the egress
# policy, the ResourceQuota and all. The drill's CNI (kindnetd) admits the
# NetworkPolicies and ignores them; enforcement is scripts/helm-netpol-drill.sh.
DEMO_RELEASE="demo"
DEMO_NAMESPACE="visiban-demo-drill"
demo_install_args() {
  # shellcheck disable=SC2086
  [ -n "${EXTRA_HELM_ARGS:-}" ] && printf '%s\n' ${EXTRA_HELM_ARGS}
  cat <<ARGS
--namespace $DEMO_NAMESPACE
--create-namespace
-f $CHART/values-demo.yaml
--set backend.image.repository=visiban-drill/backend
--set backend.image.tag=$TAG
--set backend.image.pullPolicy=Never
--set frontend.image.repository=visiban-drill/frontend
--set frontend.image.tag=$TAG
--set frontend.image.pullPolicy=Never
--set-string secret.djangoSecretKey=$SECRET_KEY_A
--set-string postgresql.auth.password=drill-db-password-1
--set-string demo.loginHint.password=drill-visitor-pw-1
--set-string demo.adminPassword=drill-admin-password-1
--set-string demo.memberPassword=drill-member-password-1
ARGS
}

# kind-in-dind kubeconfig fixup.
#
# kind writes a kubeconfig whose server is https://127.0.0.1:<port>. That is
# correct when the Docker daemon is local. In CI the daemon is the `docker:dind`
# SERVICE container and this script runs in a DIFFERENT container, so the API
# server is reachable at the service hostname, not at our own loopback — and
# without this every kubectl and helm call dies with "connection refused" AFTER
# the cluster has come up perfectly, which reads like a broken cluster and is
# not.
#
# The cluster is created with apiServerAddress 0.0.0.0 so it binds beyond the
# dind container's loopback; the serving cert therefore does not carry the
# service hostname as a SAN, so TLS verification is turned off for this
# connection. That is acceptable here and nowhere else: the "cluster" is a
# throwaway created seconds ago inside the job's own dind, on a private bridge
# network, and torn down at exit.
retarget_kubeconfig() {
  local cluster="$1" host="${APISERVER_HOST:-}"
  [ -z "$host" ] && return 0
  [ "$host" = "127.0.0.1" ] && return 0

  local port
  port="$(kubectl config view -o jsonpath="{.clusters[?(@.name=='kind-${cluster}')].cluster.server}" | sed 's|.*:||')"
  if [ -z "$port" ]; then
    echo "  ! could not read the API server port from the kubeconfig; leaving it untouched" >&2
    return 0
  fi

  kubectl config set-cluster "kind-${cluster}" \
    --server="https://${host}:${port}" \
    --insecure-skip-tls-verify=true >/dev/null
  kubectl config unset "clusters.kind-${cluster}.certificate-authority-data" >/dev/null
  echo "  ↳ kubeconfig retargeted to https://${host}:${port} (kind-in-dind)"
}


for bin in docker kind kubectl helm; do
  command -v "$bin" >/dev/null || { echo "ERROR: $bin not on PATH" >&2; exit 1; }
done

# ---------------------------------------------------------------------------
step "Product images for this commit (tag $TAG)"
# ---------------------------------------------------------------------------
# In CI: pull the per-commit kaniko image (DRILL_*_IMAGE, digest-pinned) and
# assert it was built from this commit. Locally: build from the working tree.
# See scripts/drill-image.sh (#2492).
# shellcheck source=scripts/drill-image.sh
. "$REPO_ROOT/scripts/drill-image.sh"
drill_image DRILL_BACKEND_IMAGE "$BACKEND_IMAGE" "$REPO_ROOT/backend/Dockerfile" "$REPO_ROOT/backend" \
  --build-arg "BASE_REGISTRY=${DOCKERHUB_MIRROR:-docker.io/library}" \
  || { echo "ERROR: backend image unavailable" >&2; exit 1; }
ok "backend image ready"
drill_image DRILL_FRONTEND_IMAGE "$FRONTEND_IMAGE" "$REPO_ROOT/frontend/Dockerfile" "$REPO_ROOT/frontend" \
  --build-arg "BASE_REGISTRY=${DOCKERHUB_MIRROR:-docker.io/library}" \
  || { echo "ERROR: frontend image unavailable" >&2; exit 1; }
ok "frontend image ready"

# ---------------------------------------------------------------------------
step "Pre-pulling cluster images through DOCKERHUB_MIRROR (#1198)"
# ---------------------------------------------------------------------------
# DOCKERHUB_MIRROR defaults to the GitLab Dependency Proxy prefix
# (.gitlab-ci.yml's top-level `variables:`); the dind daemon this script talks
# to has no credentials of its own, and CI's .helm-drill-base before_script
# logs it in to CI_DEPENDENCY_PROXY_SERVER when that's non-empty. On a project
# with no working group Dependency Proxy (a personal-namespace fork, or a
# project variable override), DOCKERHUB_MIRROR may instead be `docker.io` or
# unset — pulls below just go straight to Docker Hub in that case. Locally
# DOCKERHUB_MIRROR is unset, so this whole step is a no-op and kind/kubelet
# fall back to pulling docker.io directly, exactly as before #1198 — no new
# pin on a contributor's local kind/kubectl version.
KIND_IMAGE_ARGS=()
EXTRA_LOAD_IMAGES=()
if [ -n "${DOCKERHUB_MIRROR:-}" ]; then
  # Matches KUBECTL_VERSION's minor (.gitlab-ci.yml .helm-drill-base). Pinned
  # explicitly via --image below rather than left to kind's own embedded
  # default, so the exact tag we pull through the proxy is the one used.
  KINDEST_NODE_TAG="${KINDEST_NODE_TAG:-v1.31.2}"
  docker pull -q "${DOCKERHUB_MIRROR}/kindest/node:${KINDEST_NODE_TAG}"
  docker tag "${DOCKERHUB_MIRROR}/kindest/node:${KINDEST_NODE_TAG}" "kindest/node:${KINDEST_NODE_TAG}"
  KIND_IMAGE_ARGS=(--image "kindest/node:${KINDEST_NODE_TAG}")

  # In-cluster datastore images the chart's own defaults pull: the built-in
  # PostgreSQL StatefulSet's `postgresql.image` (values.yaml, official image —
  # the only bundled mode since chart 0.8.0, #1911) and the built-in Valkey StatefulSet's
  # `valkey.image.{repository,tag}` (values.yaml, official image — #1200).
  # Both set pullPolicy: IfNotPresent, so kind-loading the exact reference here
  # means kubelet never attempts a live pull.
  #
  # The Valkey reference is READ from values.yaml rather than hardcoded a
  # second time: #1231 found this pre-pull step still pinned to the pre-#1200
  # `bitnami/valkey:latest` months after the chart itself moved off it, because
  # nothing tied the two together. templates/valkey.yaml renders the image as
  # a bare "{{ .Values.valkey.image.repository }}:{{ .Values.valkey.image.tag }}"
  # (no registry prefix — unlike the old bitnami subchart's rendered
  # reference), so the pulled/tagged/loaded string below must stay bare too,
  # the same way postgres:17 does, or kind-loading it won't match what the pod
  # spec actually requests and kubelet will attempt a live pull anyway.
  VALKEY_VALUES_BLOCK="$(sed -n '/^valkey:/,/^[a-zA-Z]/p' "$CHART/values.yaml")"
  VALKEY_REPO="$(printf '%s\n' "$VALKEY_VALUES_BLOCK" | grep -m1 '^[[:space:]]*repository:' | sed -E 's/^[[:space:]]*repository:[[:space:]]*"?([^"[:space:]]*)"?.*/\1/')"
  VALKEY_TAG="$(printf '%s\n' "$VALKEY_VALUES_BLOCK" | grep -m1 '^[[:space:]]*tag:' | sed -E 's/^[[:space:]]*tag:[[:space:]]*"?([^"[:space:]]*)"?.*/\1/')"
  [ -n "$VALKEY_REPO" ] && [ -n "$VALKEY_TAG" ] ||
    die "could not derive valkey.image.{repository,tag} from $CHART/values.yaml (helm/visiban chart layout changed?)"
  VALKEY_IMAGE="${VALKEY_REPO}:${VALKEY_TAG}"
  docker pull -q "${DOCKERHUB_MIRROR}/postgres:17"
  docker tag "${DOCKERHUB_MIRROR}/postgres:17" "postgres:17"
  docker pull -q "${DOCKERHUB_MIRROR}/${VALKEY_IMAGE}"
  docker tag "${DOCKERHUB_MIRROR}/${VALKEY_IMAGE}" "${VALKEY_IMAGE}"
  EXTRA_LOAD_IMAGES=("postgres:17" "$VALKEY_IMAGE")
  ok "kindest/node, postgres, valkey ($VALKEY_IMAGE) pulled via the Dependency Proxy"
fi

# ---------------------------------------------------------------------------
step "Creating kind cluster '$CLUSTER'"
# ---------------------------------------------------------------------------
kind delete cluster --name "$CLUSTER" >/dev/null 2>&1 || true
# apiServerAddress 0.0.0.0 so the API server is reachable from outside the
# Docker host — required under kind-in-dind, harmless locally.
cat <<EOF | kind create cluster --name "$CLUSTER" --config=- --wait 120s ${KIND_IMAGE_ARGS[@]+"${KIND_IMAGE_ARGS[@]}"}
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
networking:
  apiServerAddress: "0.0.0.0"
EOF
retarget_kubeconfig "$CLUSTER"
kubectl cluster-info >/dev/null || die "the cluster came up but is not reachable from this container"
kind load docker-image "$BACKEND_IMAGE" "$FRONTEND_IMAGE" ${EXTRA_LOAD_IMAGES[@]+"${EXTRA_LOAD_IMAGES[@]}"} --name "$CLUSTER"
ok "cluster up, reachable, images side-loaded"

# ---------------------------------------------------------------------------
step "1. Install the release in ONE helm install (#1117)"
# ---------------------------------------------------------------------------
# This is the whole point of #1117, so it is a single `helm install` of the
# chart's own defaults against a cluster with no database — exactly the command
# in docs/getting-started/kubernetes.md § 3, with no override that avoids the
# path an operator actually takes.
#
# It used to be a two-phase `install --no-hooks` + `upgrade` workaround: the
# migrate Job was a `pre-install` hook, Helm runs pre-install hooks BEFORE it
# creates any release resource, and so the hook resolved the bundled PostgreSQL
# Service before that Service existed and died on "could not translate host
# name". Migrations now run in the backend pod's `migrate` init container, which
# starts after Helm has applied the entire release and retries until the database
# answers. If this step ever needs a workaround again, that is the regression.
# shellcheck disable=SC2046  # install_args is deliberately word-split
helm install "$RELEASE" "$CHART" $(install_args) \
  --set-string secret.djangoSecretKey="$SECRET_KEY_A" \
  --wait --timeout 10m \
  || die "a single 'helm install' of the chart defaults did not complete — this is #1117's acceptance criterion; check the backend pod's migrate init container"
ok "one-shot fresh install completed"

kubectl -n "$NAMESPACE" rollout status "deployment/${RELEASE}-visiban-backend"  --timeout=180s >/dev/null \
  || die "backend Deployment never became available"
kubectl -n "$NAMESPACE" rollout status "deployment/${RELEASE}-visiban-frontend" --timeout=180s >/dev/null \
  || die "frontend Deployment never became available"
ok "both Deployments report available"

# ---------------------------------------------------------------------------
step "2. helm test"
# ---------------------------------------------------------------------------
helm test "$RELEASE" --namespace "$NAMESPACE" --timeout 5m \
  || die "helm test failed — the install is up but not serving (see probe output above)"
ok "helm test passed: backend ready and the nginx upstream resolves"

# ---------------------------------------------------------------------------
step "3. One-time admin password is retrievable"
# ---------------------------------------------------------------------------
# The bootstrap init container writes it to an emptyDir the backend container
# also mounts, so `kubectl exec ... cat` is the documented first-login path. If
# the shared volume is dropped in a refactor the deploy still looks perfectly
# healthy and the operator simply cannot log in.
BACKEND_POD="$(kubectl -n "$NAMESPACE" get pod \
  -l app.kubernetes.io/component=backend -o jsonpath='{.items[0].metadata.name}')"
ADMIN_PW="$(kubectl -n "$NAMESPACE" exec "$BACKEND_POD" -c backend -- \
  sh -c 'cat /run/visiban/admin_password 2>/dev/null || true' | tr -d '\r\n')"
[ -n "$ADMIN_PW" ] \
  || die "admin password file is empty or absent at /run/visiban/admin_password — the shared emptyDir between the bootstrap init container and the backend container is broken, and a fresh install has no reachable login"
ok "admin password retrievable (${#ADMIN_PW} chars)"

# ---------------------------------------------------------------------------
step "3b. Django admin static assets resolve (#1228)"
# ---------------------------------------------------------------------------
# The `collectstatic` init container's output only reaches the running
# `backend` process if they share a volume for STATIC_ROOT — Kubernetes
# containers never share a root filesystem without one. Hit the backend
# directly (same configured-host Host header the liveness/readiness probes
# send; ALLOWED_HOSTS no longer carries localhost, #1230) rather than going through
# nginx, so a broken static mount fails HERE and not somewhere the ingress
# path could mask it. Two assertions: /admin/login/ itself must not 500
# (whitenoise.storage.CompressedManifestStaticFilesStorage raises ValueError
# on a missing staticfiles.json manifest entry under DEBUG=false), and a
# hashed /static/admin/... href pulled out of that page must itself resolve —
# proving the actual file, not just the manifest, made it into the container.
STATIC_CHECK_OUT="$(kubectl -n "$NAMESPACE" exec "$BACKEND_POD" -c backend -- python3 -c '
import re, urllib.error, urllib.request

def fetch(path):
    req = urllib.request.Request("http://localhost:8000" + path, headers={"Host": "drill.visiban.local"})
    try:
        resp = urllib.request.urlopen(req, timeout=10)
        return resp.status, resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode("utf-8", "replace")
    except urllib.error.URLError:
        return 0, ""

status, body = fetch("/admin/login/")
print("ADMIN_STATUS=" + str(status))
m = re.search(r"href=\"(/static/admin/[^\"]+)\"", body)
href = m.group(1) if m else ""
print("STATIC_HREF=" + href)
if href:
    static_status, _ = fetch(href)
    print("STATIC_STATUS=" + str(static_status))
else:
    print("STATIC_STATUS=")
' || true)"
ADMIN_STATUS="$(printf '%s\n' "$STATIC_CHECK_OUT" | grep '^ADMIN_STATUS=' | cut -d= -f2 || true)"
STATIC_HREF="$(printf '%s\n' "$STATIC_CHECK_OUT" | grep '^STATIC_HREF=' | cut -d= -f2- || true)"
STATIC_STATUS="$(printf '%s\n' "$STATIC_CHECK_OUT" | grep '^STATIC_STATUS=' | cut -d= -f2 || true)"
[ "$ADMIN_STATUS" = "200" ] \
  || die "/admin/login/ returned $ADMIN_STATUS, not 200 — Django admin is not serving (#1228: likely 'Missing staticfiles manifest entry' if STATIC_ROOT is not shared with the backend container)"
[ -n "$STATIC_HREF" ] \
  || die "/admin/login/ returned 200 but no /static/admin/... href was found in the page — cannot verify the asset itself resolves"
[ "$STATIC_STATUS" = "200" ] \
  || die "admin static asset $STATIC_HREF returned $STATIC_STATUS, not 200 — the collectstatic init container's output is not reaching the backend container (#1228)"
ok "Django admin static assets resolve: /admin/login/ 200, $STATIC_HREF 200"

# ---------------------------------------------------------------------------
step "3c. Board analytics reach the analytics container; other API calls do not"
# ---------------------------------------------------------------------------
# The chart's nginx routes the gated analytics actions to the `analytics`
# container (port 8001) of the backend pod, so a CPU-heavy replay cannot slow
# the interactive requests port 8000 serves. Prove the route end to end: one
# unauthenticated analytics request and one ordinary API request through the
# frontend's nginx, each with a board id unique to this run, then find each in
# exactly the container that should have served it (the container's console log). The
# answer is a 401/403 either way; only where it was served matters. Detection
# relies on the unauthenticated 401/403: django.request logs
# "Unauthorized: <path>" to the console handler (stderr, flushed), whereas
# daphne's access log goes to block-buffered stdout (the image does not set
# PYTHONUNBUFFERED) and does not show up. Keep these probes UNAUTHENTICATED. Also prove the analytics container serves admin static assets, the
# same failure 3b guards for the backend container.
FRONTEND_POD="$(kubectl -n "$NAMESPACE" get pod \
  -l app.kubernetes.io/component=frontend -o jsonpath='{.items[0].metadata.name}')"
ANALYTICS_ID="$(( $(date +%s) % 100000 + 900000 ))"
PLAIN_ID="$(( ANALYTICS_ID + 1 ))"
for path in "/api/v1/boards/$ANALYTICS_ID/metrics/overview/" "/api/v1/boards/$PLAIN_ID/metrics/parents/"; do
  kubectl -n "$NAMESPACE" exec "$FRONTEND_POD" -- \
    wget -q -O /dev/null --header "Host: drill.visiban.local" "http://127.0.0.1:8080$path" 2>/dev/null || true
done
ANALYTICS_LOG="$(kubectl -n "$NAMESPACE" logs "$BACKEND_POD" -c analytics 2>&1 || true)"
BACKEND_LOG="$(kubectl -n "$NAMESPACE" logs "$BACKEND_POD" -c backend 2>&1 || true)"
grep -q "/api/v1/boards/$ANALYTICS_ID/metrics/overview/" <<< "$ANALYTICS_LOG" \
  || die "metrics/overview/ through nginx did not reach the analytics container — the nginx location, the Service port 8001 or the NetworkPolicy is not wired"
if grep -q "/api/v1/boards/$ANALYTICS_ID/" <<< "$BACKEND_LOG"; then
  die "metrics/overview/ was served by the backend container, not the analytics container"
fi
grep -q "/api/v1/boards/$PLAIN_ID/metrics/parents/" <<< "$BACKEND_LOG" \
  || die "metrics/parents/ (not an analytics route) did not reach the backend container"
if grep -q "/api/v1/boards/$PLAIN_ID/" <<< "$ANALYTICS_LOG"; then
  die "metrics/parents/ was routed to the analytics container; only the gated analytics actions belong there"
fi
ANALYTICS_ADMIN_STATUS="$(kubectl -n "$NAMESPACE" exec "$BACKEND_POD" -c analytics -- python3 -c '
import urllib.error, urllib.request
req = urllib.request.Request("http://localhost:8001/admin/login/", headers={"Host": "drill.visiban.local"})
try:
    print(urllib.request.urlopen(req, timeout=10).status)
except urllib.error.HTTPError as e:
    print(e.code)
except urllib.error.URLError:
    print(0)
' || true)"
[ "$ANALYTICS_ADMIN_STATUS" = "200" ] \
  || die "the analytics container answered /admin/login/ with $ANALYTICS_ADMIN_STATUS, not 200 — its static volume or settings differ from the backend container's"
ok "metrics/overview/ served by the analytics container, metrics/parents/ by the backend container; analytics container serves /admin/login/"

# ---------------------------------------------------------------------------
step "3d. Board analytics fall back to the backend container while no pod offers the analytics port, and survive an analytics container restart"
# ---------------------------------------------------------------------------
# Two separate facts, tested separately because they are easy to confuse.
#
# (1) The fallback. On a 1.2 -> 1.3 upgrade the frontend pods restart (the
# nginx checksum) before any backend pod has the analytics port, so the
# Service's port 8001 has no endpoints and refuses connections. nginx's
# visiban_analytics upstream keeps the main process as a backup for exactly
# that, so analytics is served instead of a 502. Reproduce that window without
# touching the pod: point the Service's 8001 at a port name no container has
# (what a 1.2 pod looks like to it), probe metrics/overview/, and expect the
# backend container to have served it with no 502/504. Then put the port back
# and expect the analytics container to take the route again. Same
# unauthenticated, console-log detection as 3c.
#
# (2) A restart of the analytics container is NOT that window, and the drill
# does not pretend it is. A pod is Ready only while all its containers run, so
# from the SIGTERM until the kubelet has the container running again this
# single-replica release has no Ready backend pod and the Service has no
# endpoints for EITHER port; no nginx setting can change that. A probe sent
# then races the endpoint update, so nothing is asserted during it. What must
# hold: the container has no readinessProbe (so only a real restart, never a
# slow answer, does this), the kubelet restarts it, the pod becomes Ready
# again, and afterwards both routes are served by their own container.
BACKEND_SVC="$(kubectl -n "$NAMESPACE" get svc \
  -l app.kubernetes.io/component=backend -o jsonpath='{.items[0].metadata.name}')"
ANALYTICS_PORT_INDEX="$(kubectl -n "$NAMESPACE" get svc "$BACKEND_SVC" \
  -o jsonpath='{range .spec.ports[*]}{.name}{"\n"}{end}' | grep -n -x analytics | cut -d: -f1 || true)"
[ -n "$ANALYTICS_PORT_INDEX" ] || die "the backend Service $BACKEND_SVC has no port named analytics"
ANALYTICS_PORT_INDEX="$(( ANALYTICS_PORT_INDEX - 1 ))"
set_analytics_target_port() {
  kubectl -n "$NAMESPACE" patch svc "$BACKEND_SVC" --type=json \
    -p "[{\"op\":\"replace\",\"path\":\"/spec/ports/$ANALYTICS_PORT_INDEX/targetPort\",\"value\":\"$1\"}]" >/dev/null \
    || die "could not set the backend Service's analytics targetPort to $1"
}
set_analytics_target_port analytics-off
FALLBACK_SERVED=""
FALLBACK_5XX=""
for attempt in $(seq 1 30); do
  probe_id="$(( ANALYTICS_ID + 10 + attempt ))"
  out="$(kubectl -n "$NAMESPACE" exec "$FRONTEND_POD" -- \
    wget -q -O /dev/null --header "Host: drill.visiban.local" \
    "http://127.0.0.1:8080/api/v1/boards/$probe_id/metrics/overview/" 2>&1 || true)"
  if grep -qE " 50[24] " <<< "$out"; then FALLBACK_5XX="$probe_id"; break; fi
  if grep -q "/api/v1/boards/$probe_id/metrics/overview/" \
      <<< "$(kubectl -n "$NAMESPACE" logs "$BACKEND_POD" -c backend 2>&1 || true)"; then
    FALLBACK_SERVED="$probe_id"
    break
  fi
  sleep 1
done
set_analytics_target_port analytics
[ -z "$FALLBACK_5XX" ] \
  || die "metrics/overview/ (board $FALLBACK_5XX) answered 502/504 while the Service had no analytics endpoints — the nginx visiban_analytics upstream does not fall back to the main process on a refused connection"
[ -n "$FALLBACK_SERVED" ] \
  || die "no metrics/overview/ probe reached the backend container while the Service had no analytics endpoints — the main-process fallback is not wired"
probe_analytics_route_returns() {
  # $1: first probe id. Succeeds once the analytics container serves the route.
  local attempt probe_id
  for attempt in $(seq 1 30); do
    probe_id="$(( $1 + attempt ))"
    kubectl -n "$NAMESPACE" exec "$FRONTEND_POD" -- \
      wget -q -O /dev/null --header "Host: drill.visiban.local" \
      "http://127.0.0.1:8080/api/v1/boards/$probe_id/metrics/overview/" >/dev/null 2>&1 || true
    if grep -q "/api/v1/boards/$probe_id/metrics/overview/" \
        <<< "$(kubectl -n "$NAMESPACE" logs "$BACKEND_POD" -c analytics 2>&1 || true)"; then
      return 0
    fi
    sleep 1
  done
  return 1
}
probe_analytics_route_returns "$(( ANALYTICS_ID + 100 ))" \
  || die "after the Service's analytics port came back, metrics/overview/ never reached the analytics container again — the backup took the route for good"
ok "with no analytics endpoints metrics/overview/ was served by the backend container (no 502/504); with them back the analytics container serves it again"

analytics_restarts() {
  kubectl -n "$NAMESPACE" get pod "$BACKEND_POD" \
    -o jsonpath='{.status.containerStatuses[?(@.name=="analytics")].restartCount}' 2>/dev/null || true
}
ANALYTICS_HAS_READINESS="$(kubectl -n "$NAMESPACE" get pod "$BACKEND_POD" \
  -o jsonpath='{.spec.containers[?(@.name=="analytics")].readinessProbe}')"
[ -z "$ANALYTICS_HAS_READINESS" ] \
  || die "the analytics container has a readinessProbe — a slow analytics process would take the whole pod, and port 8000 with it, out of the Service"
RESTARTS_BEFORE="$(analytics_restarts)"
kubectl -n "$NAMESPACE" exec "$BACKEND_POD" -c analytics -- \
  python3 -c 'import os, signal; os.kill(1, signal.SIGTERM)' >/dev/null 2>&1 || true
RESTARTED=""
for attempt in $(seq 1 90); do
  if [ "$(analytics_restarts)" != "$RESTARTS_BEFORE" ]; then RESTARTED=1; break; fi
  sleep 1
done
[ -n "$RESTARTED" ] \
  || die "the analytics container was not restarted within 90s of a SIGTERM (restartCount still $RESTARTS_BEFORE)"
kubectl -n "$NAMESPACE" wait --for=condition=Ready "pod/$BACKEND_POD" --timeout=180s >/dev/null \
  || die "the backend pod did not become Ready again after the analytics container restart"
probe_analytics_route_returns "$(( ANALYTICS_ID + 200 ))" \
  || die "after the analytics container restarted, metrics/overview/ never reached it again"
AFTER_PLAIN_ID="$(( ANALYTICS_ID + 300 ))"
PLAIN_SERVED=""
for attempt in $(seq 1 15); do
  kubectl -n "$NAMESPACE" exec "$FRONTEND_POD" -- \
    wget -q -O /dev/null --header "Host: drill.visiban.local" \
    "http://127.0.0.1:8080/api/v1/boards/$AFTER_PLAIN_ID/metrics/parents/" >/dev/null 2>&1 || true
  if grep -q "/api/v1/boards/$AFTER_PLAIN_ID/metrics/parents/" \
      <<< "$(kubectl -n "$NAMESPACE" logs "$BACKEND_POD" -c backend 2>&1 || true)"; then
    PLAIN_SERVED=1
    break
  fi
  sleep 1
done
[ -n "$PLAIN_SERVED" ] \
  || die "after the analytics container restarted, metrics/parents/ (not an analytics route) was not served by the backend container"
ok "the analytics container has no readinessProbe, was restarted after a SIGTERM, and afterwards each route is served by its own container"

# ---------------------------------------------------------------------------
step "4. NEGATIVE: the placeholder SECRET_KEY guard fails closed"
# ---------------------------------------------------------------------------
# Two guards claim to reject it: templates/_validate.tpl at render time and
# backend/visiban/settings.py at import time. Either one passing this install is
# a regression — #1038 began with a live install running on the literal
# placeholder key, which is session-forgery territory.
# shellcheck disable=SC2046
if helm install "${RELEASE}-insecure" "$CHART" $(install_args) \
     --set-string secret.djangoSecretKey="change-me-in-production" \
     --wait --timeout 3m >"$RUN_TMP/insecure-install.log" 2>&1; then
  helm uninstall "${RELEASE}-insecure" --namespace "$NAMESPACE" >/dev/null 2>&1 || true
  die "an install with the chart's placeholder SECRET_KEY SUCCEEDED — the fail-closed guard is not firing (#1038)"
fi
grep -qi "djangoSecretKey" "$RUN_TMP/insecure-install.log" \
  || die "the placeholder install failed, but not for the SECRET_KEY reason — the guard may be masked by an unrelated error. Log: $(head -5 "$RUN_TMP/insecure-install.log")"
ok "placeholder SECRET_KEY is rejected, and for the right reason"
helm uninstall "${RELEASE}-insecure" --namespace "$NAMESPACE" >/dev/null 2>&1 || true

# ---------------------------------------------------------------------------
step "5. UPGRADE: rotate DJANGO_SECRET_KEY in a single helm upgrade"
# ---------------------------------------------------------------------------
# #1038 blocker 2, at runtime — re-proved against the #1117 shape.
#
# It used to be carried by a hook-managed bootstrap Secret at a lower hook-weight
# than the migrate Job, because a pre-upgrade hook otherwise read the PREVIOUS
# revision's Secret. With migrations in the pod there is one Secret, and the
# guarantee comes from two places instead: Helm applies a Secret before a
# Deployment, and the pod template carries a checksum over the Secret's contents
# so a rotation actually forces a rollout. Without that checksum this upgrade
# would "succeed" while replacing no pod at all — which is why the assertion
# below checks the ROLLOUT, not just helm's exit code.
PODS_BEFORE="$(kubectl -n "$NAMESPACE" get pods -l app.kubernetes.io/component=backend \
  -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}' | sort | tr '\n' ' ')"

# shellcheck disable=SC2046  # install_args is deliberately word-split
helm upgrade "$RELEASE" "$CHART" $(install_args) \
  --set-string secret.djangoSecretKey="$SECRET_KEY_B" \
  --wait --timeout 10m \
  || die "helm upgrade with a rotated DJANGO_SECRET_KEY failed — the migrate init container could not start against the rotated Secret (#1038 blocker 2)"
ok "secret rotation applied in one upgrade"

PODS_AFTER="$(kubectl -n "$NAMESPACE" get pods -l app.kubernetes.io/component=backend \
  -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}' | sort | tr '\n' ' ')"
[ "$PODS_BEFORE" != "$PODS_AFTER" ] \
  || die "the backend pods were not replaced by the rotation ($PODS_AFTER) — the checksum/secret pod-template annotation is missing or constant, so the running app and the migrate init container both keep the OLD key (#1038 blocker 2)"
ok "the rotation replaced the backend pods, so the new key is actually in effect"

ROTATED="$(kubectl -n "$NAMESPACE" get secret "${RELEASE}-visiban" \
  -o jsonpath='{.data.django-secret-key}' | base64 -d)"
[ "$ROTATED" = "$SECRET_KEY_B" ] \
  || die "the runtime Secret still holds the old key after upgrade"
ok "runtime Secret holds the rotated key"

helm test "$RELEASE" --namespace "$NAMESPACE" --timeout 5m \
  || die "helm test failed after the upgrade — the rotated release does not serve"
ok "helm test passes after the upgrade"

# ---------------------------------------------------------------------------
step "6. HA: three backend replicas migrate without deadlocking"
# ---------------------------------------------------------------------------
# Migrations moved into the backend pod in #1117, so with backendReplicaCount > 1
# every replica runs `manage.py migrate_with_lock` at the same time. The advisory
# lock is what makes that safe; a lock taken on the wrong connection, or a
# transaction-scoped one, shows up here as a rollout that never completes.
#
# Stated plainly, because a drill that oversells itself stops being read: the
# schema is ALREADY migrated at this point, so what three concurrent replicas
# exercise is the lock's acquire / wait / release path and the fact that a
# waiting replica does eventually start — not concurrent DDL. Genuinely
# concurrent DDL is covered by the backend unit tests against a real PostgreSQL
# (backend/boards/tests/test_migrate_with_lock.py); running it here would need a
# second full install and doubles the job's cluster time for the same signal.
# shellcheck disable=SC2046
helm upgrade "$RELEASE" "$CHART" $(install_args) \
  --set-string secret.djangoSecretKey="$SECRET_KEY_B" \
  --set backendReplicaCount=3 \
  --wait --timeout 10m \
  || die "the release did not roll out at backendReplicaCount=3 — concurrent migrate init containers are not being serialized correctly (#1117)"

READY="$(kubectl -n "$NAMESPACE" get deployment "${RELEASE}-visiban-backend" -o jsonpath='{.status.readyReplicas}')"
[ "${READY:-0}" = "3" ] \
  || die "only ${READY:-0}/3 backend replicas became ready — a replica that lost the migration lock race never started"
ok "3/3 backend replicas migrated and became ready"

# ---------------------------------------------------------------------------
step "7. helm uninstall removes everything the chart created"
# ---------------------------------------------------------------------------
# #1117 acceptance criterion 4, and the reason the fix is an init container
# rather than a `pre-install` annotation on templates/postgresql.yaml. Helm does
# not record hook resources in the release, so hook-annotating the PostgreSQL
# StatefulSet, Service and Secret would have left all three running after an
# uninstall — a worse surprise than the bug being fixed. This asserts the
# property directly instead of trusting the reasoning.
#
# PVCs are deliberately excluded: the chart documents that it does NOT delete
# them (data survives an uninstall on purpose), and this drill runs with
# persistence disabled anyway.
helm uninstall "$RELEASE" --namespace "$NAMESPACE" --wait --timeout 5m \
  || die "helm uninstall failed"

LEFTOVERS="$(kubectl -n "$NAMESPACE" get deploy,statefulset,svc,secret,job,configmap,networkpolicy,pdb \
  -l "app.kubernetes.io/instance=${RELEASE}" \
  -o name 2>/dev/null | grep -v '^$' || true)"
if [ -n "$LEFTOVERS" ]; then
  echo "  leftover objects:" >&2
  echo "$LEFTOVERS" | sed 's/^/    /' >&2
  die "helm uninstall left release-owned objects behind — something in the chart is annotated as a Helm hook, which Helm does not track in the release (#1117 acceptance criterion 4)"
fi
ok "uninstall left nothing behind"

# ---------------------------------------------------------------------------
step "8. PUBLIC DEMO MODE: install values-demo.yaml, helm test, reset (#1180)"
# ---------------------------------------------------------------------------
# One `helm install --wait` of the reference demo values. --wait makes Helm wait
# for the post-install seed hook too, so a seed that cannot migrate, cannot reach
# the database, or refuses to run (wrong passwords, DEMO_MODE not reaching the
# pod) fails HERE, by name, rather than as a 401 in the test below.
# shellcheck disable=SC2046  # demo_install_args is deliberately word-split
helm install "$DEMO_RELEASE" "$CHART" $(demo_install_args) --wait --timeout 12m \
  || { NAMESPACE="$DEMO_NAMESPACE"; die "the demo install (values-demo.yaml) did not complete — check the demo-seed hook Job's logs above"; }
ok "demo install completed, seed hook succeeded"

# The acceptance criterion, run exactly as an operator would: sign-in 200,
# board create 403 demo_read_only, card move 200, a countdown in site-config.
#
# No --logs: both this hook and the pre-existing api-connection.yaml hook
# self-delete on success (hook-succeeded), and Helm's own --logs fetch races
# that deletion — it tries to stream a succeeded, already-gone pod's logs and
# fails the whole `helm test` invocation on a false negative even though every
# TEST SUITE reported Phase: Succeeded (seen in CI, #1180). dump_diagnostics
# (via die, below) already fetches logs for anything NOT cleanly Succeeded, so
# nothing is lost on an actual failure — that pod is kept, not self-deleted.
helm test "$DEMO_RELEASE" --namespace "$DEMO_NAMESPACE" --timeout 5m \
  || { NAMESPACE="$DEMO_NAMESPACE"; die "helm test failed on the demo install — the fence, the published login or the card-move allowlist is broken (see diagnostics below)"; }
ok "demo helm test passed: published login 200, board create 403 demo_read_only, card move 200"

# One reset, taken from the CronJob's own template so it is the real thing. The
# CronJob is suspended first so a scheduled run (top of the hour) cannot overlap
# the manual one: two concurrent whole-database resets delete each other's rows.
RESET_CRONJOB="$(kubectl -n "$DEMO_NAMESPACE" get cronjob -l app.kubernetes.io/component=demo-seed -o jsonpath='{.items[0].metadata.name}')"
[ -n "$RESET_CRONJOB" ] || { NAMESPACE="$DEMO_NAMESPACE"; die "no demo reset CronJob in the demo install"; }
kubectl -n "$DEMO_NAMESPACE" patch cronjob "$RESET_CRONJOB" -p '{"spec":{"suspend":true}}' >/dev/null
kubectl -n "$DEMO_NAMESPACE" create job --from="cronjob/$RESET_CRONJOB" drill-demo-reset >/dev/null
kubectl -n "$DEMO_NAMESPACE" wait --for=condition=complete job/drill-demo-reset --timeout=8m >/dev/null \
  || { NAMESPACE="$DEMO_NAMESPACE"; die "the demo reset Job did not complete — a reset run fails where the install-time seed succeeded"; }
ok "a reset run from the CronJob completed"

# After a reset the published login must still open (the reset re-applies the
# password) and the fence must still hold: the same helm test, again. No
# --logs here either, for the same self-delete race as above.
helm test "$DEMO_RELEASE" --namespace "$DEMO_NAMESPACE" --timeout 5m \
  || { NAMESPACE="$DEMO_NAMESPACE"; die "helm test failed AFTER a reset — the reset left the published login broken or the demo unseeded"; }
ok "helm test passes after the reset: the published login survived it"

kubectl -n "$DEMO_NAMESPACE" delete job drill-demo-reset --wait=true >/dev/null 2>&1 || true
helm uninstall "$DEMO_RELEASE" --namespace "$DEMO_NAMESPACE" --wait --timeout 5m \
  || { NAMESPACE="$DEMO_NAMESPACE"; die "helm uninstall of the demo release failed"; }
# The seed hook deletes itself on success (hook-succeeded) — Helm does not track
# hook resources, so a Job kept past success would be listed here.
LEFTOVERS="$(kubectl -n "$DEMO_NAMESPACE" get deploy,statefulset,svc,secret,job,cronjob,configmap,networkpolicy,pdb,resourcequota,limitrange \
  -l "app.kubernetes.io/instance=${DEMO_RELEASE}" -o name 2>/dev/null | grep -v '^$' || true)"
if [ -n "$LEFTOVERS" ]; then
  echo "  leftover objects:" >&2
  echo "$LEFTOVERS" | sed 's/^/    /' >&2
  NAMESPACE="$DEMO_NAMESPACE"; die "the demo uninstall left release-owned objects behind"
fi
ok "demo uninstall left nothing behind"

# ---------------------------------------------------------------------------
# 9. VALKEY AUTH (#1211) — opt-in, DRILL_VALKEY_AUTH=1
# ---------------------------------------------------------------------------
# valkey.auth.enabled is off by default, so the steps above never exercise it.
# Two password sources, one release: existingSecret first (the case Helm cannot
# encode, so the backend's own percent-encoding is what is under test), then a
# `helm upgrade` to the chart-managed password, which also proves switching
# source rolls both Valkey and the backend onto the new one.
valkey_auth_assertions() {
  local label="$1" pw="$2" out
  # Unauthenticated: valkey-cli reads REDISCLI_AUTH by itself, so drop it.
  out="$(kubectl -n "$NAMESPACE" exec "statefulset/${AUTH_RELEASE}-valkey" -c valkey -- \
    env -u REDISCLI_AUTH valkey-cli -h 127.0.0.1 ping 2>&1 || true)"
  case "$out" in
    *NOAUTH*) ok "$label: Valkey refuses an unauthenticated client (NOAUTH)" ;;
    *) die "$label: an unauthenticated PING to Valkey answered '$out', not NOAUTH — the server is running without a password" ;;
  esac
  out="$(kubectl -n "$NAMESPACE" exec "deployment/${AUTH_RELEASE}-visiban-backend" -c backend -- \
    python manage.py shell -c '
import asyncio
from channels.layers import get_channel_layer
from django.core.cache import cache
cache.set("drill-1211", "ok", 30)
assert cache.get("drill-1211") == "ok", "cache round-trip failed"
async def roundtrip():
    layer = get_channel_layer()
    channel = await layer.new_channel()
    await layer.send(channel, {"type": "drill.1211"})
    message = await asyncio.wait_for(layer.receive(channel), timeout=15)
    assert message["type"] == "drill.1211"
asyncio.run(roundtrip())
print("VALKEY_AUTH_ROUNDTRIP_OK")
' 2>&1 || true)"
  case "$out" in
    *VALKEY_AUTH_ROUNDTRIP_OK*) ok "$label: the backend round-trips the cache (db 1) and the Channels layer (db 0) through the authenticated Valkey" ;;
    *) die "$label: the backend could not use the authenticated Valkey: $(printf '%s' "$out" | tail -3)" ;;
  esac
  helm test "$AUTH_RELEASE" --namespace "$NAMESPACE" --timeout 5m \
    || die "$label: helm test failed with valkey.auth.enabled=true"
  ok "$label: helm test passed"
  # Plaintext must be absent from every object that is NOT a Secret. Read
  # from the live cluster, so what Helm actually applied is what is checked.
  # The Secret exclusion cannot make this pass trivially: the control below
  # first proves the password IS in the cluster, in the Secret the pods read.
  local secret_name secret_key live
  secret_name="$(kubectl -n "$NAMESPACE" get "statefulset/${AUTH_RELEASE}-valkey" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="REDISCLI_AUTH")].valueFrom.secretKeyRef.name}')"
  secret_key="$(kubectl -n "$NAMESPACE" get "statefulset/${AUTH_RELEASE}-valkey" \
    -o jsonpath='{.spec.template.spec.containers[0].env[?(@.name=="REDISCLI_AUTH")].valueFrom.secretKeyRef.key}')"
  live="$(kubectl -n "$NAMESPACE" get secret "$secret_name" -o go-template="{{index .data \"$secret_key\"}}" | base64 -d)"
  [ "$live" = "$pw" ] \
    || die "$label: control failed — Secret $secret_name/$secret_key does not hold the drill password, so the plaintext check below would prove nothing"
  if kubectl -n "$NAMESPACE" get configmap,statefulset,deployment,cronjob,job,pod,service,networkpolicy -o yaml | grep >/dev/null -F -- "$pw"; then
    die "$label: the Valkey password appears as plaintext in a non-Secret object (ConfigMap, workload or pod spec)"
  fi
  if helm get manifest "$AUTH_RELEASE" --namespace "$NAMESPACE" | grep >/dev/null -F -- "$pw"; then
    die "$label: the Valkey password appears as plaintext in 'helm get manifest'"
  fi
  ok "$label: the password is in Secret $secret_name only — no plaintext in any other object or in 'helm get manifest'"
}

if [ "${DRILL_VALKEY_AUTH:-0}" = "1" ]; then
  step "9. VALKEY AUTH: existingSecret, then a chart-managed password (#1211)"
  AUTH_RELEASE="vauth"
  NAMESPACE="visiban-vauth-drill"   # install_args and dump_diagnostics read it
  # "$" first: django-environ's env() reads a leading "$" as a reference to
  # another variable, which once dropped such a password silently (#1211).
  VALKEY_PW_SECRET='$drill/existing@pw:1211+a$x'
  VALKEY_PW_CHART='drill/chart@pw:1211+b'

  kubectl create namespace "$NAMESPACE" >/dev/null
  kubectl -n "$NAMESPACE" create secret generic drill-valkey \
    --from-literal=valkey-password="$VALKEY_PW_SECRET" >/dev/null
  # shellcheck disable=SC2046  # install_args is deliberately word-split
  helm install "$AUTH_RELEASE" "$CHART" $(install_args) \
    --set-string secret.djangoSecretKey="$SECRET_KEY_A" \
    --set valkey.auth.enabled=true \
    --set valkey.auth.existingSecret=drill-valkey \
    --wait --timeout 10m \
    || die "an install with valkey.auth.existingSecret did not complete"
  ok "install with valkey.auth.existingSecret completed"
  valkey_auth_assertions "existingSecret" "$VALKEY_PW_SECRET"

  # The backend pods that serve the existingSecret phase. They must be GONE
  # before the assertions below, or `kubectl exec deployment/...` can land on a
  # terminating pod that still holds the old password. Backend only: the Valkey
  # pod is recreated under the SAME name (vauth-valkey-0), so waiting for that
  # name to disappear would wait on the new pod; rollout status covers it.
  OLD_AUTH_PODS="$(kubectl -n "$NAMESPACE" get pods \
    -l "app.kubernetes.io/instance=${AUTH_RELEASE},app.kubernetes.io/component=backend" \
    -o jsonpath='{range .items[*]}pod/{.metadata.name}{" "}{end}')"
  # shellcheck disable=SC2046
  helm upgrade "$AUTH_RELEASE" "$CHART" $(install_args) \
    --set-string secret.djangoSecretKey="$SECRET_KEY_A" \
    --set valkey.auth.enabled=true \
    --set-string valkey.auth.password="$VALKEY_PW_CHART" \
    --wait --timeout 10m \
    || die "the upgrade from valkey.auth.existingSecret to a chart-managed valkey.auth.password did not complete"
  kubectl -n "$NAMESPACE" rollout status "statefulset/${AUTH_RELEASE}-valkey" --timeout=180s >/dev/null \
    || die "the Valkey StatefulSet did not roll onto the chart-managed password"
  kubectl -n "$NAMESPACE" rollout status "deployment/${AUTH_RELEASE}-visiban-backend" --timeout=180s >/dev/null \
    || die "the backend Deployment did not roll onto the chart-managed password"
  # shellcheck disable=SC2086  # a list of pod/<name> arguments
  kubectl -n "$NAMESPACE" wait --for=delete $OLD_AUTH_PODS --timeout=180s >/dev/null 2>&1 \
    || die "pods from the existingSecret phase were still present 180s after the upgrade: $OLD_AUTH_PODS"
  ok "upgrade to a chart-managed valkey.auth.password completed"
  valkey_auth_assertions "chart-managed" "$VALKEY_PW_CHART"

  helm uninstall "$AUTH_RELEASE" --namespace "$NAMESPACE" --wait --timeout 5m \
    || die "helm uninstall of the valkey-auth release failed"
  LEFTOVERS="$(kubectl -n "$NAMESPACE" get deploy,statefulset,svc,secret,job,configmap,networkpolicy,pdb \
    -l "app.kubernetes.io/instance=${AUTH_RELEASE}" -o name 2>/dev/null | grep -v '^$' || true)"
  [ -z "$LEFTOVERS" ] || die "the valkey-auth uninstall left release-owned objects behind: $LEFTOVERS"
  ok "valkey-auth uninstall left nothing behind"
fi

# ---------------------------------------------------------------------------
# 10. EXTERNAL REDIS existingSecret (#1426) — opt-in, DRILL_EXTERNAL_REDIS=1
# ---------------------------------------------------------------------------
# #1361's structure check (section 11c) proves the render statically and
# test_connection_url_guard.py unit-tests _apply_redis_password, but nothing
# booted the chart with valkey.enabled=false and a password-protected external
# instance. The runtime behavior only this step covers: a Redis ACL USERNAME in
# the URL plus the PASSWORD from the Secret, joined by the backend at startup.
# The "external" instance is a plain Deployment+Service of the SAME Valkey
# image the chart ships (already side-loaded by step "Pre-pulling"), so no new
# image or Helm repo dependency.
if [ "${DRILL_EXTERNAL_REDIS:-0}" = "1" ]; then
  step "10. EXTERNAL REDIS: ACL user in the URL, password from externalRedis.existingSecret (#1426)"
  EXT_RELEASE="extredis"
  NAMESPACE="visiban-extredis-drill"   # install_args and dump_diagnostics read it
  # Same awkward characters as step 9: "/" and "@" split a URL spliced in raw.
  EXT_PW='drill/ext@pw:1426+a$x'

  if [ -z "${VALKEY_IMAGE:-}" ]; then
    # Only set by the DOCKERHUB_MIRROR branch above; derive it the same way.
    EXT_VALUES_BLOCK="$(sed -n '/^valkey:/,/^[a-zA-Z]/p' "$CHART/values.yaml")"
    EXT_REPO="$(printf '%s\n' "$EXT_VALUES_BLOCK" | grep -m1 '^[[:space:]]*repository:' | sed -E 's/^[[:space:]]*repository:[[:space:]]*"?([^"[:space:]]*)"?.*/\1/')"
    EXT_TAG="$(printf '%s\n' "$EXT_VALUES_BLOCK" | grep -m1 '^[[:space:]]*tag:' | sed -E 's/^[[:space:]]*tag:[[:space:]]*"?([^"[:space:]]*)"?.*/\1/')"
    [ -n "$EXT_REPO" ] && [ -n "$EXT_TAG" ] || die "could not derive valkey.image.{repository,tag} from $CHART/values.yaml"
    VALKEY_IMAGE="${EXT_REPO}:${EXT_TAG}"
  fi

  kubectl create namespace "$NAMESPACE" >/dev/null
  # The password for the chart (key redis-password is the chart's default
  # existingSecretPasswordKey) and the server's own config, in one Secret each.
  # `user default off` is what makes an unauthenticated client get NOAUTH.
  kubectl -n "$NAMESPACE" create secret generic drill-extredis \
    --from-literal=redis-password="$EXT_PW" >/dev/null
  kubectl -n "$NAMESPACE" create secret generic drill-extredis-server \
    --from-literal=valkey.conf="$(printf 'save ""\nappendonly no\nuser default off\nuser visiban on >%s ~* &* +@all\n' "$EXT_PW")" >/dev/null
  kubectl -n "$NAMESPACE" apply -f - >/dev/null <<EXTREDIS
apiVersion: apps/v1
kind: Deployment
metadata:
  name: extredis
spec:
  replicas: 1
  selector:
    matchLabels: {app: extredis}
  template:
    metadata:
      labels: {app: extredis}
    spec:
      containers:
        - name: valkey
          image: ${VALKEY_IMAGE}
          imagePullPolicy: IfNotPresent
          args: ["valkey-server", "/etc/valkey-drill/valkey.conf"]
          ports: [{containerPort: 6379}]
          readinessProbe:
            tcpSocket: {port: 6379}
            periodSeconds: 2
          volumeMounts:
            - {name: conf, mountPath: /etc/valkey-drill, readOnly: true}
      volumes:
        - name: conf
          secret: {secretName: drill-extredis-server}
---
apiVersion: v1
kind: Service
metadata:
  name: extredis
spec:
  selector: {app: extredis}
  ports: [{port: 6379, targetPort: 6379}]
EXTREDIS
  kubectl -n "$NAMESPACE" rollout status deployment/extredis --timeout=180s >/dev/null \
    || die "the drill's external Valkey did not become ready"

  # Instance-level proof, before the chart is involved: it really is protected.
  out="$(kubectl -n "$NAMESPACE" exec deployment/extredis -- valkey-cli -h 127.0.0.1 ping 2>&1 || true)"
  case "$out" in *NOAUTH*) ok "external Valkey refuses an unauthenticated client (NOAUTH)" ;;
    *) die "an unauthenticated PING to the external Valkey answered '$out', not NOAUTH — the control is not password-protected" ;; esac
  out="$(kubectl -n "$NAMESPACE" exec deployment/extredis -- valkey-cli -h 127.0.0.1 --user visiban --pass wrong-password ping 2>&1 || true)"
  case "$out" in *WRONGPASS*) ok "external Valkey refuses the ACL user with a wrong password (WRONGPASS)" ;;
    *) die "a wrong-password AUTH to the external Valkey answered '$out', not WRONGPASS" ;; esac

  # shellcheck disable=SC2046  # install_args is deliberately word-split
  helm install "$EXT_RELEASE" "$CHART" $(install_args) \
    --set-string secret.djangoSecretKey="$SECRET_KEY_A" \
    --set valkey.enabled=false \
    --set externalRedis.url="redis://visiban@extredis:6379/0" \
    --set externalRedis.cacheUrl="redis://visiban@extredis:6379/1" \
    --set externalRedis.existingSecret=drill-extredis \
    --wait --timeout 10m \
    || die "an install with valkey.enabled=false and externalRedis.existingSecret did not complete"
  ok "install against the password-protected external Valkey completed (backend Ready)"

  out="$(kubectl -n "$NAMESPACE" exec "deployment/${EXT_RELEASE}-visiban-backend" -c backend -- \
    python manage.py shell -c '
import asyncio
from channels.layers import get_channel_layer
from django.core.cache import cache
cache.set("drill-1426", "ok", 30)
assert cache.get("drill-1426") == "ok", "cache round-trip failed"
async def roundtrip():
    layer = get_channel_layer()
    channel = await layer.new_channel()
    await layer.send(channel, {"type": "drill.1426"})
    message = await asyncio.wait_for(layer.receive(channel), timeout=15)
    assert message["type"] == "drill.1426"
asyncio.run(roundtrip())
print("EXTERNAL_REDIS_ROUNDTRIP_OK")
' 2>&1 || true)"
  case "$out" in
    *EXTERNAL_REDIS_ROUNDTRIP_OK*) ok "the backend round-trips the cache (db 1) and the Channels layer (db 0) through the external Valkey as the ACL user" ;;
    *) die "the backend could not use the external Valkey: $(printf '%s' "$out" | tail -3)" ;;
  esac
  helm test "$EXT_RELEASE" --namespace "$NAMESPACE" --timeout 5m \
    || die "helm test failed with externalRedis.existingSecret"
  ok "helm test passed"

  # The password must live in Secrets only: not in the Deployment's env (the
  # URLs there carry the username alone) nor in 'helm get manifest'. The
  # control first proves the Secret the backend reads really holds it.
  live="$(kubectl -n "$NAMESPACE" get secret drill-extredis -o go-template='{{index .data "redis-password"}}' | base64 -d)"
  [ "$live" = "$EXT_PW" ] || die "control failed — drill-extredis does not hold the drill password, so the plaintext check would prove nothing"
  if kubectl -n "$NAMESPACE" get configmap,statefulset,deployment,cronjob,job,pod,service -o yaml | grep >/dev/null -F -- "$EXT_PW"; then
    die "the external Redis password appears as plaintext in a non-Secret object"
  fi
  if helm get manifest "$EXT_RELEASE" --namespace "$NAMESPACE" | grep >/dev/null -F -- "$EXT_PW"; then
    die "the external Redis password appears as plaintext in 'helm get manifest'"
  fi
  ok "the password is in Secrets only — no plaintext in any other object or in 'helm get manifest'"

  helm uninstall "$EXT_RELEASE" --namespace "$NAMESPACE" --wait --timeout 5m \
    || die "helm uninstall of the external-redis release failed"
  LEFTOVERS="$(kubectl -n "$NAMESPACE" get deploy,statefulset,svc,secret,job,configmap,networkpolicy,pdb \
    -l "app.kubernetes.io/instance=${EXT_RELEASE}" -o name 2>/dev/null | grep -v '^$' || true)"
  [ -z "$LEFTOVERS" ] || die "the external-redis uninstall left release-owned objects behind: $LEFTOVERS"
  ok "external-redis uninstall left nothing behind"
fi

VALKEY_AUTH_SUMMARY=""
if [ "${DRILL_VALKEY_AUTH:-0}" = "1" ]; then
  VALKEY_AUTH_SUMMARY=", and the bundled Valkey runs authenticated with an existingSecret and a chart-managed password"
fi
if [ "${DRILL_EXTERNAL_REDIS:-0}" = "1" ]; then
  VALKEY_AUTH_SUMMARY="${VALKEY_AUTH_SUMMARY}, and the backend authenticates to a password-protected external Valkey with an ACL user and externalRedis.existingSecret"
fi
echo
echo "PASSED: one-shot fresh install, serves, fails closed on a placeholder key, rotates secrets in place, migrates safely at 3 replicas, uninstalls clean, and the public demo installs, proves its fence, resets and uninstalls clean${VALKEY_AUTH_SUMMARY}"
