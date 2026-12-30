# Run the CI guard scripts locally before you push
<a id="pre-push-guards"></a>

Run `bash scripts/pre-push-guards.sh` before every push. It runs each repo guard script whose CI trigger paths match your changed files, using the same commands CI runs, and prints one line per guard (#2864).

Guards such as `rbac-coverage`, `broadcast-deferral`, and `serializer-ts-parity` run only in CI. A missed entry (a new broadcast helper absent from `NOT_A_GATE_NAMES`, a `record_board_event` in a loop) cost a full pipeline each, though the scripts take seconds.

**Yes, but:** It checks only the guards in its table, and the table mirrors each job's `rules:changes` by hand. Green locally does not replace the pipeline. See [What it does not cover](#not-covered).

## Usage

```bash
git fetch origin
bash scripts/pre-push-guards.sh                      # guards matching your changed files
bash scripts/pre-push-guards.sh --all                # every guard, ignoring the changed files
bash scripts/pre-push-guards.sh --only rbac-coverage # one guard (repeatable)
bash scripts/pre-push-guards.sh --list               # the guard table
bash scripts/pre-push-guards.sh --check-drift
```

The changed files are the union of three sets, so the script checks a tree before its first commit too:

- committed: `git diff --name-only origin/main...HEAD` (`--base REF` changes the base)
- staged and unstaged: `git diff --name-only HEAD`
- untracked: `git ls-files --others --exclude-standard`

`--files-from FILE` replaces all three with a list of paths. The script prints the changed-file count first. When the set is empty it prints `WARNING: no changed files found — nothing was checked`; `--strict` turns that into a non-zero exit.

An option that takes a value (`--base`, `--files-from`, `--root`, `--only`) exits 2 when the value is empty or missing, so `--base ''` cannot pass silently.

Each guard prints `pass`, `FAIL` (with the CI job name and the last output lines), `skipped-not-matched` (no changed file touches its trigger paths), or `skipped-no-django` (the guard imports the backend and Django is not installed; use `backend/.venv`). The exit status is non-zero when any guard fails.

A skipped-no-django guard still runs in CI, so the summary counts those skips and prints a `WARNING`; `--strict` exits non-zero on them too (use it before a backend-heavy push from a machine without Django). `--only NAME` limits the run to that guard; it still needs a trigger match unless you also pass `--all`.

Which guards a docs change runs:

- any changed path, docs included: `docs-version-accuracy` (CI runs it on every MR)
- any `docs/`, docs-site snapshot, Helm, Compose, `README.md` or `.env.example` path: `db-pooling-mode` (no transaction-mode pooling setting; runs in CI's `docs-version-accuracy` job)
- any `docs/` path: `help-link-anchors`
- `docs/api/websocket*.md`: also `ws-event-reachability` and its test, as in CI
- `docs/development/new-resource-checklist.md`: also `new-resource-checklist`

No other guard reads `docs/`.

## Guard notes

- `migration-numbering` runs `scripts/check-migration-numbering.sh --no-fetch`. CI's call fetches `origin main --depth=100`, which would make a full local clone shallow, so run `git fetch origin` first; the comparison is the same. It compares **committed** migrations only, so commit a new migration before you rely on it.
- Rows that run a `scripts/tests/*.test.sh` through `scripts/ci-hermetic-run.sh` also trigger on the wrapper, `scripts/ci-poison-env.sh` and `scripts/ci-api-canary.py`. CI's `script-tests` runs on any `scripts/` change, so a wrapper change re-runs those tests there too.
- `gate-selftest-parity`, `pipefail-grep-q` and `skill-positionals` are members of the folded `lint-selftests-alpine` job; each row triggers on that member's read-set.
- `export-import-parity` is one test of `backend-test` (`boards/tests/test_export_import_parity_2973.py`, #2973), so its row is `:subset`. It triggers on the files that test reads: `backend/boards/models.py`, the importer/exporter, the parity registry and its fixtures, the product roadmap sample and `scripts/check-suppression-issues.sh`. It needs Django.
- `changelog-markup` is the markup step of `changelog-check`, which runs on every MR. Its row triggers only on `CHANGELOG.md`, `changelog.d/` and the script itself, the files it reads.
- macOS: with `TMPDIR` unset, `mktemp` creates files under `/var/folders/...` while Python's `tempfile.gettempdir()` returns `/tmp`, and `scripts/_paths.py` rejects paths outside both. The guard tests export `TMPDIR` to their own temp dir, so they pass whether or not it is set. Do the same in a new test that hands `mktemp` paths to a guard that uses `_paths.py`.

## The guard table

The guard-to-paths-to-commands mapping lives in one array, `GUARDS`, in `scripts/pre-push-guards.sh`. Each row names the CI job it mirrors. The script, and `scripts/tests/pre-push-guards.test.sh` in CI, fail when a row's job is no longer a top-level job in `.gitlab-ci.yml`, so a renamed or removed job cannot drift silently.

`--check-drift` also parses each non-bundle job's `rules:changes` globs (needs python3 with `yaml`) and fails when a row's regex does not match one, so the local trigger stays a superset of CI's. Rows for the bundle jobs `script-tests` and `lint-selftests-alpine` are marked `:subset`: each is one member's read-set, and only the job's existence is checked. When you change a job's `rules:changes`, update its row.

When you add a guard job to CI, add a row. Wrap `scripts/tests/*.test.sh` commands in `sh scripts/ci-hermetic-run.sh`, as CI does.

<a id="not-covered"></a>
## What it does not cover

These checks have no row, so a red there is still found only by the pipeline:

| Not mirrored | Reason |
|---|---|
| `script-tests`: `wt-prune.test.sh` | Takes over 100 seconds locally. |
| `lint-selftests-alpine`: `tests/release.test.sh` | Takes over 100 seconds locally. |
| `lint-selftests-alpine`: `tests/release-line.test.sh` | Takes over 100 seconds locally. |
| `lint-selftests-alpine`: `check-sonar-exclusions.sh` | Takes over 100 seconds locally. |
| `lint-selftests-alpine`: `check-release-attestations.sh --self-test` | Takes about a minute locally. |
| `nginx-security-headers`: the `--runtime` step | Needs an `nginx` binary; the two static steps have a row. |
| `lint-selftests-alpine`: the inline nginx template checks in `compose-hygiene` | Shell written in `.gitlab-ci.yml`, not a script a row can call. |

## Bundle-job rows

The fast members of `script-tests`, `script-tests-glibc`, `lint-selftests-alpine` and `lint-selftests-python` have grouped rows (#2869): `ci-harness-tests`, `tooling-tests`, `hook-tests`, `wt-tests`, `wt-forge-timeout`, `compose-scripts`, `cost-ledger`, `sonar-scripts`, `release-scripts`, `image-and-chart-selftests` and `python-selftests`. `scripts/tests/pre-push-guards.test.sh` fails when a command in these rows is no longer written that way in `.gitlab-ci.yml`. It does not notice a command **added** to a bundle job, so add it to a row, or to the table above, in the same change.

A change under `scripts/` runs several of these groups, as CI does, which adds about a minute. `cost-ledger` takes about 70 seconds. `python-selftests-deps` needs the backend virtualenv (PyYAML, requests). The rows run on your machine's tools, not CI's Alpine or Debian images, so a local pass or failure can differ from CI.

## The optional pre-push hook

`scripts/setup-hooks.sh` installs a `pre-push` hook that runs only the issue-collision check. It deliberately does **not** call this script: `api-compat` and `serializer-ts-parity` load Django, so a full run takes about a minute, and a slow hook gets bypassed with `--no-verify`. Run the script by hand (or from `/wave` and `/fix-mr`, which do).
