# Run the CI guard scripts locally before you push
<a id="pre-push-guards"></a>

Run `bash scripts/pre-push-guards.sh` before every push. It runs each repo guard script whose CI trigger paths match `git diff --name-only origin/main...HEAD`, using the same commands CI runs, and prints one line per guard (#2864).

**Why it matters:** Guards such as `rbac-coverage`, `broadcast-deferral`, and `serializer-ts-parity` run only in CI. A missed entry (a new broadcast helper absent from `NOT_A_GATE_NAMES`, a `record_board_event` in a loop) cost a full pipeline each, though the scripts take seconds.

**Yes, but:** It checks only the guards in its table, and the table mirrors each job's `rules:changes` by hand. Green locally does not replace the pipeline.

## Usage

```bash
git fetch origin
bash scripts/pre-push-guards.sh            # guards matching the diff vs origin/main
bash scripts/pre-push-guards.sh --all      # every guard, ignoring the diff
bash scripts/pre-push-guards.sh --list     # the guard table
bash scripts/pre-push-guards.sh --check-drift
```

Each guard prints `pass`, `FAIL` (with the CI job name and the last output lines), `skipped-not-matched` (the diff does not touch its trigger paths), or `skipped-no-django` (the guard imports the backend and Django is not installed; use `backend/.venv`). The exit status is non-zero when any guard fails. A skipped-no-django guard still runs in CI, so the summary counts those skips and prints a `WARNING`; pass `--strict` to exit non-zero on them too (use this before a backend-heavy push from a machine without Django). A docs-only diff runs no backend guards.

## Known macOS pitfall

With `TMPDIR` unset, macOS `mktemp` creates files under `/var/folders/...` while Python's `tempfile.gettempdir()` returns `/tmp`, so `scripts/_paths.py` rejects the test fixtures (`path escapes the allowed directories`; 8 of 15 `check-serializer-ts-parity.test.sh` cases) even on `main`. The root cause is the mismatch, not a `/var` vs `/private/var` realpath issue, and the containment check is deliberately unchanged. The script sets `TMPDIR` for itself when it is unset; if you run the test files by hand, export `TMPDIR` first.

## The guard table

The guard-to-paths-to-commands mapping lives in one array, `GUARDS`, in `scripts/pre-push-guards.sh`. Each row names the CI job it mirrors. The script, and `scripts/tests/pre-push-guards.test.sh` in CI, fail when a row's job is no longer a top-level job in `.gitlab-ci.yml`, so a renamed or removed job cannot drift silently. `--check-drift` also parses each non-bundle job's `rules:changes` globs (needs python3 with `yaml`) and fails when a row's regex does not match one, so the local trigger stays a superset of CI's. Rows for the `script-tests` bundle job are marked `:subset`: each is one test's read-set, and only the job's existence is checked. When you change a job's `rules:changes`, update its row.

When you add a guard job to CI, add a row. Wrap `scripts/tests/*.test.sh` commands in `sh scripts/ci-hermetic-run.sh`, as CI does.

## The optional pre-push hook

`scripts/setup-hooks.sh` installs a `pre-push` hook that runs only the issue-collision check. It deliberately does **not** call this script: `api-compat` and `serializer-ts-parity` load Django, so a full run takes about a minute, and a slow hook gets bypassed with `--no-verify`. Run the script by hand (or from `/wave` and `/fix-mr`, which do).
