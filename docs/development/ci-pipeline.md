# CI/CD pipeline

How the GitLab pipeline checks, builds, and releases Visiban. This page is for contributors and maintainers; it moved out of the architecture overview.

**Go deeper:** [Schema validation and fuzzing in CI](schema-validation-ci.md), [CI variables](../maintainers/ci-variables.md), [Tokens and rotation](../maintainers/tokens-and-rotation.md), [Security Scanners](../maintainers/security-scanners.md), [Testing](testing.md).


GitLab CI runs on every push, MR, and version tag. It lints, tests, scans for vulnerabilities, and, on merges to `main` and version tags, deploys Docker images and the docs site.

```
┌─────────────────────────────────────────────────────────────┐
│                     GitLab CI Pipeline                      │
│                                                             │
│  lint                                                       │
│  │  backend-lint    (Ruff + CodeClimate report)             │
│  │  frontend-lint   (ESLint + tsc -p tsconfig.app.json)     │
│  │  frontend-lint-typeaware (type-aware ESLint rule)        │
│  │  changelog-check (changelog.d/ fragment required)        │
│                                                             │
│  test                                                       │
│  │  backend-test-coverage (Django tests, 90% floor)         │
│  │  frontend-test         (Vitest)                          │
│  │  migration-check       (makemigrations --check + zero-   │
│  │                         downtime schema checks)           │
│  │  backend-docker-build  (kaniko, per-commit drill image)  │
│  │  frontend-docker-build (kaniko, per-commit drill image)  │
│  │  helm-lint / helm-template / helm-install / helm-netpol  │
│                                                             │
│  security                                                    │
│  │  SAST + Secret Detection (pinned catalog components;     │
│  │    see Security Scanners runbook for what blocks)        │
│  │  backend-sast (Bandit) / frontend-sast (eslint-security) │
│  │  backend-dep-scan / frontend-dep-scan / dep-scan-osv     │
│  │  gitleaks-scan, trivy-scan, license-check jobs           │
│                                                             │
│  deploy                                                     │
│  │  backend-docker-push / frontend-docker-push (kaniko;     │
│  │    amd64 on any runner, arm64 on a dedicated runner —    │
│  │    tags only; see CI Runners)                            │
│  │  backend-manifest / frontend-manifest (multi-arch        │
│  │    manifests, tags only)                                 │
│  │  backend-image-attest / frontend-image-attest (cosign    │
│  │    sign + per-arch CycloneDX SBOM attestation, both      │
│  │    registries, tags only)                                │
│  │  pages                 (main + version tags — publishes │
│  │                         docs-build's Starlight site:    │
│  │                         newest GA at /, main at /next/) │
│  │  github-release, helm-publish (tags only)                │
└─────────────────────────────────────────────────────────────┘
```

Key design decisions:

- **Test and build stages run in parallel** — Docker image builds (kaniko; they verify the Dockerfiles and push a per-commit image under the CI-only `ci/` registry path for the deploy and upgrade drills, see [Per-commit drill images](../maintainers/ci-runners.md#per-commit-drill-images-2492)) don't depend on test results, so they share the `test` stage to avoid sequential waiting.
- **Security scanners: most block, a few deliberately do not** — see [Which security jobs block a merge](#which-security-jobs-block-a-merge) below. A failing blocking job stops the merge because the GitLab project enforces `only_allow_merge_if_pipeline_succeeds`.
- **Kaniko for amd64 Docker builds** — no Docker-in-Docker or privileged mode needed, runs on any runner. arm64 release images build on a dedicated Apple Silicon runner instead, since kaniko cannot cross-build — see [CI Runners](../maintainers/ci-runners.md).
- **Auto-retry on infrastructure failures** — runner system failures and stuck pods are retried up to 2 times automatically.
- **Docs on Astro + Starlight** — `docs/` is converted and built by `docs-site/` (#2019): `/` serves the newest GA release from its committed snapshot, `/vX.Y/` each archived GA minor, `/next/` unreleased docs from main. Each GA minor's release cuts its snapshot; see [Docs Site](../maintainers/docs-site.md).

## Which security jobs block a merge

"Blocks" means the job fails the pipeline, and the project setting `only_allow_merge_if_pipeline_succeeds` then prevents the merge. A job with `allow_failure: true` shows a yellow warning instead. Policy, suppression format, and runbook: [Security Scanners](../maintainers/security-scanners.md).

| Job | Checks | Runs on | Blocks an MR? | Blocks the nightly schedule? |
|---|---|---|---|---|
| `gitleaks-scan` | Secrets in the whole working tree | MR, `main` | Yes, any finding | Yes (the `main` rule matches a schedule on `main`) |
| `gitleaks-commits` | Secrets in each of the MR's own commits (`merge-base..HEAD`), so a secret removed or annotated in a later commit is still caught | MR only | Yes, any finding | N/A (not run on schedules) |
| `gitleaks-history` | Secrets in history reachable from the pipeline commit | `main` only (post-merge tripwire) | No (not run on MRs) | Yes, on `main` pipelines, including a schedule on `main` |
| `secret_detection` + `secret-detection-gate` | GitLab secret-detection component | MR, `main` | Yes, via the gate | Yes (same rules on `main`) |
| `semgrep-sast` + `sast-severity-gate` | GitLab SAST component (Python, TypeScript/JavaScript) | MR, `main` | Yes, via the gate, at High/Critical only; Low/Medium/Info stay visible in the MR security widget | Yes (same rules on `main`) |
| `backend-sast` | bandit, medium+ | MR and `main`, when `backend/**/*.py` or `clients/**/*.py` changed | Yes | Yes (`changes:` matches on a schedule) |
| `frontend-sast` | eslint-plugin-security (`error` rules only; object-injection and timing rules are `warn`) | MR and `main`, when `frontend/src/**/*.{ts,tsx}` changed | Yes | Yes (`changes:` matches on a schedule) |
| `clients-typescript-sast` | eslint-plugin-security (same rule set) on `clients/typescript` | MR and `main`, when `clients/typescript/**` changed | Yes | Yes (`changes:` matches on a schedule) |
| `trivy-scan` | HIGH/CRITICAL vulnerabilities, Dockerfile/Helm misconfigurations, and secrets in the repo filesystem | MR on a matching change; nightly (`CVE_SCAN=true`) | Yes (`--exit-code 1`, no `allow_failure`) | Yes |
| `backend-dep-scan` (pip-audit) | CVEs in `backend/requirements.lock`, minus expiring accepted risks | MR when a backend requirements file, `backend/osv-scanner.toml`, or `scripts/pip-audit-gate.py` changed; nightly (`CVE_SCAN=true`) | No (`allow_failure: true` on MRs) | Yes (`allow_failure: false`) |
| `frontend-dep-scan` (npm audit) | HIGH/CRITICAL CVEs in `frontend/package-lock.json`, minus expiring accepted risks | MR when `package-lock.json` changed; nightly (`CVE_SCAN=true`) | No (`allow_failure: true` on MRs) | Yes (`allow_failure: false`) |
| `dep-scan-osv` | OSV advisories for `backend/requirements.txt`, `frontend/package-lock.json` and `clients/typescript/package-lock.json` | Every MR, `main`, and nightly (`OSV_SCAN=true`) | Yes for HIGH/CRITICAL | Same: blocks on HIGH/CRITICAL, warns on the rest |
| `backend-license-check` / `frontend-license-check` | A blocklist over `backend/requirements.lock` and the frontend dependency tree | MR and `main` | Yes | Yes (runs and blocks on every scheduled `main` pipeline except the Sonar one) |
| `sonar:scan` | SonarCloud analysis and coverage import | Nightly (`SONAR_SCHEDULED=true`) only | No | No (`allow_failure: true`, `qualitygate.wait=false`; dashboard refresh, not a gate) |

**Yes, but:**

- **`secret_detection` + `secret-detection-gate`:** the component job exits 0 on findings, so `allow_failure: false` on it alone only catches an analyzer crash; `secret-detection-gate` reads its report and fails on any unsuppressed finding.
- **`trivy-scan`:** on an MR it runs when a Dockerfile, a dependency manifest or lockfile (`requirements.txt`, `requirements.lock`, `requirements-build.lock`, `package-lock.json`), `helm/`, `.gitlab-ci.yml`, `.trivyignore.yaml`, or the expiry script changed. It does not run on every `main` push.
- **`dep-scan-osv`:**
    - Accepted risks are in each directory's `osv-scanner.toml`.
    - HIGH/CRITICAL means CVSS 7.0 or higher, or a HIGH/CRITICAL advisory label when unscored. A missing or unparseable report also blocks (exit 1).
    - MEDIUM, LOW, and unscored advisories exit 2, which `allow_failure: exit_codes: [2]` turns into a warning.
- **`backend-license-check` / `frontend-license-check`:** the blocklist is GPL, AGPL, SSPL, BUSL, any license containing the word "proprietary", and empty or unknown values. Other unrecognized strings pass (`scripts/license-gate.py`; LGPL and MPL are allowed).

Notes:

- Because dep-scan-osv warns (exit 2) on MEDIUM/LOW findings, a pipeline can be green while that job shows yellow. Check the job itself, not just the pipeline status.
- The pip-audit and npm audit jobs are nightly drift detectors on purpose: a new CVE against an unchanged dependency fails the nightly pipeline (and emails maintainers) rather than blocking unrelated MRs.

## Security headers

The nginx configs (the two Compose templates, the Helm frontend ConfigMap, and `frontend/nginx.default.conf`) send their security headers once, at server level. CI checks this:

- The `nginx-security-headers` job checks both templates statically (the full set at server level, no location that drops it, the two templates agreeing apart from HSTS). It then starts each template, and the image config, in the nginx image `frontend/Dockerfile` ships (the job fails if its image differs) against a stub upstream and asserts the headers on `/`, an SPA route, a static asset, a missing asset, `/api/`, `/accounts/`, `/admin/`, `/static/`, `/media/` and `/mcp` (#1073).
- The Helm ConfigMap doesn't have its own copy of the rules to check. `scripts/helm-structure-check.sh` compares it against `nginx/app.conf.template` (same Content-Security-Policy, `X-Frame-Options: DENY`, the Referrer-Policy map, no location-level `add_header`) in the `helm-template` job (#1952).

## CI variables and tokens

The pipeline's variables, including `GITLAB_API_TOKEN` and the schema-fuzz overrides, are in [CI variables](../maintainers/ci-variables.md) and [schema-fuzz overrides](../maintainers/ci-variables.md#schema-fuzz-overrides). Token scopes and rotation are in [Tokens and rotation](../maintainers/tokens-and-rotation.md). The `release-main-pipeline-guard` job is described in [Known CI failures](../maintainers/known-ci-failures.md).

## The Helm install hook

`helm-install` runs the chart's own `helm test` hook, the same end-to-end probe described in step 5 of the [Kubernetes quick start](../getting-started/kubernetes.md#5-verify). A green pipeline and a working install verify the same thing.
