# Make your first contribution

Pick a small issue, make the change on a branch with its test and docs, and open a merge request against `main`.

**Why it matters:** a small, complete change is the quickest to review.

## Pick an issue

Look for issues labeled [`good first issue`](https://gitlab.com/visiban/visiban/-/issues?label_name=good%20first%20issue). Comment on the issue before you start, so two people do not do the same work. Report security problems privately, not in a public issue.

## Make the change

1. Fork the repository on [GitLab](https://gitlab.com/visiban/visiban) and branch from `main`, for example `fix/card-title-wrap`.
2. Get the app running: [Run from source](run-from-source.md), or `docker compose up --build` after `cp .env.example .env`.
3. Change the code, and add a test and any docs in the same commit.
4. Run the checks for what you changed. They run on your machine, so the Docker route alone is not enough:

    - Set up [Run from source](run-from-source.md), including `backend/.env` and `npm install`.
    - Activate the backend virtual environment and run `pip install -r backend/requirements-test.txt`.
    - Install the linter that CI uses: `pip install ruff==0.15.22`, then run `ruff check backend`.
    - Keep it active for the guard script, which needs `python3` and skips some guards without Django.

    ```bash
    # Backend
    (cd backend && pytest boards accounts groups -q)

    # Frontend
    (cd frontend && npx tsc -p tsconfig.app.json --noEmit && npm test)

    # CI guard scripts that match your changed files, from the repository root
    bash scripts/pre-push-guards.sh
    ```

5. Add a changelog file, `changelog.d/<issue-or-slug>.<type>.md`, with type `added`, `changed`, `fixed` or `security`. The first part must not contain dots.
6. Open a merge request and write `Closes #123` with your issue number in the description.

The full rules, including code style and licensing, are in [CONTRIBUTING.md](../../CONTRIBUTING.md).

## My CI job failed

1. Open the pipeline on your merge request and click the red job.
2. Read the log upward from the end to the first real error.
3. Run the same check locally, fix the cause and push again.

| Failed job | Run locally or do |
|---|---|
| `backend-lint` | `ruff check backend` |
| `frontend-lint` | `cd frontend && npm run lint -- --max-warnings 15`, then `npx tsc -p tsconfig.app.json --noEmit` and `npx tsc -p tsconfig.e2e.json --noEmit` |
| `backend-test` | `cd backend && pytest <test file> -q` |
| `frontend-test` | `cd frontend && npx vitest run <test file>` |
| `playwright-e2e` | `cd frontend && npx playwright test e2e/<spec>.spec.ts` |
| Diff coverage jobs | Add tests that run your new lines ([diff coverage](testing.md#diff-coverage-1076)) |
| `migration-check` | Create the missing migration, or make it safe ([migrations](database-migrations.md)) |
| `changelog-check` | Add the changelog file |
| Guard jobs such as `rbac-coverage` or `api-compat-check` | `scripts/pre-push-guards.sh`, then read what the guard prints |
| `docs-build` | `cd docs-site && npm ci && npm run build && npm run check` |
| `docs-site-test` | `cd docs-site && npm ci && npm test` |

**A pipeline on your own fork fails to pull an image:** set the CI/CD variable `DOCKERHUB_MIRROR=docker.io` in your fork.

**You think the failure is not yours:** say so in a comment on the merge request, with a link to the job. Do not assume a red test is flaky.
