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

Each guard prints `pass`, `FAIL` (with the CI job name and the last output lines), `skipped-not-matched` (the diff does not touch its trigger paths), or `skipped-no-django` (the guard imports the backend and Django is not installed; use `backend/.venv`). The exit status is non-zero when any guard fails. A docs-only diff runs no backend guards.

## The guard table

The guard-to-paths-to-commands mapping lives in one array, `GUARDS`, in `scripts/pre-push-guards.sh`. Each row names the CI job it mirrors. The script, and `scripts/tests/pre-push-guards.test.sh` in CI, fail when a row's job is no longer a top-level job in `.gitlab-ci.yml`, so a renamed or removed job cannot drift silently. Trigger path regexes are not machine-checked: when you change a job's `rules:changes`, update its row.

When you add a guard job to CI, add a row. Wrap `scripts/tests/*.test.sh` commands in `sh scripts/ci-hermetic-run.sh`, as CI does.

## The optional pre-push hook

`scripts/setup-hooks.sh` installs a `pre-push` hook that runs only the issue-collision check. It deliberately does **not** call this script: `api-compat` and `serializer-ts-parity` load Django, so a full run takes about a minute, and a slow hook gets bypassed with `--no-verify`. Run the script by hand (or from `/wave` and `/fix-mr`, which do).
