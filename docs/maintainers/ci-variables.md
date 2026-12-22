# Set the GitLab CI pipeline variables

Add these in **Settings → CI/CD → Variables**.

**Why it matters:** The pipeline fails or produces SAST warnings if any are missing.

## Required variables

| Variable | Used by | Masked | Notes |
|---|---|---|---|
| `CI_DJANGO_SECRET_KEY` | `backend-test`, `backend-test-migrations`, `backend-test-slow`, `migration-check`, `schema-validation` | Yes | Any non-empty string |
| `CI_POSTGRES_PASSWORD` | `backend-test`, `backend-test-migrations`, `backend-test-slow` | Yes | Any non-empty string |
| `CI_POSTGRES_USER` | `backend-test`, `backend-test-migrations`, `backend-test-slow` | No | e.g. `visiban` |
| `CI_POSTGRES_DB` | `backend-test`, `backend-test-migrations`, `backend-test-slow` | No | e.g. `visiban_test` |
| `GHCR_TOKEN` | `backend-docker-push`, `frontend-docker-push` | Yes | GitHub PAT, `write:packages` scope |
| `GHCR_USER` | Same | No | `visiban` |
| `GITHUB_TOKEN` | `github-release` | Yes | GitHub PAT, `repo` scope |
| `DOCS_DEPLOY_TOKEN` | `cleanup-merged-branches` | Yes | GitLab token, `write_repository` scope |
| `GITLAB_API_TOKEN` | `release-main-pipeline-guard`, `schedule-config-check`, `suppressions-check` | Yes | GitLab personal access token, `read_api` scope |
| `MINIO_ENDPOINT` | Cache warm jobs | No | MinIO S3-compatible cache endpoint |
| `MINIO_ACCESS_KEY` | Cache warm jobs | Yes | |
| `MINIO_SECRET_KEY` | Cache warm jobs | Yes | |
| `MINIO_BUCKET` | Cache warm jobs | No | |

**Yes, but:**

- **`CI_DJANGO_SECRET_KEY`** is not a production secret, and **`CI_POSTGRES_PASSWORD`** is for an ephemeral test database.
- **`DOCS_DEPLOY_TOKEN`:** the docs deploy itself needs no token.
- **`GITLAB_API_TOKEN`:** **required** for release tags, because every `v*` tag pipeline refuses to publish without it.

    - Its owner needs Reporter or higher (Maintainer for `schedule-config-check`).
    - Mark it **protected**. See [Tokens and Rotation](tokens-and-rotation.md#gitlab_api_token-and-the-release-guard).

## Schema-fuzz overrides

| Variable | Default | Notes |
|---|---|---|
| `VISIBAN_DISABLE_THROTTLING` | `false` | CI/test-only; not for production |
| `VISIBAN_GIT_LENS_STUB_PROVIDERS` | `false` | **CI/dev only; never set this in a deployed environment** |

**Yes, but:**

- **`VISIBAN_DISABLE_THROTTLING`:** set by the `backend-schema-fuzz` job so its ~20k requests are not answered with 429. It lifts every API throttle rate and allauth's failed-login lockout (which answers 400 on the API and would hide the login view from the fuzzer). Requires `DEBUG=True`; the app refuses to start if it is set otherwise.
- **`VISIBAN_GIT_LENS_STUB_PROVIDERS`:** set by the `backend-schema-fuzz-git-lens` job so the Issue Board Lens answers GitHub/GitLab requests from a fixed in-process fixture instead of the network. Requires `DEBUG=True` and `DEMO_MODE` off; the app refuses to start if it is set otherwise.
