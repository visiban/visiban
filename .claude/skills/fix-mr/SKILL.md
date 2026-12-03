---
name: fix-mr
description: Get a blocked GitLab MR to green AND mergeable. Reads both axes of readiness (pipeline status and mergeability), resolves conflicts by rebasing onto `main`, diagnoses pipeline failures with parallel sub-agents, applies fixes, commits, pushes once per round, and re-checks (max 3 iterations, two strikes on the same job).
disable-model-invocation: true
argument-hint: "[MR number ...]"
---

# Fix MR

Get a blocked GitLab MR to green **and** mergeable.

**An MR is blocked on two independent axes.** The pipeline can be green while the
branch conflicts with `main`, and the branch can be mergeable while the
pipeline is red. GitLab tracks them separately — `head_pipeline.status` versus
`detailed_merge_status` / `has_conflicts` — and this skill covers both. Reading only
the pipeline is how a conflicted MR gets reported "ready to merge": MR !1235 was in
exactly that state: green pipeline, merge conflict.

Usage:
```
/fix-mr            # uses the current branch's MR
/fix-mr 42         # targets MR !42
/fix-mr 42 43 47   # several: read both axes for all of them, then work them one at a time
```

---

## Step 1 — Read BOTH axes: pipeline status and mergeability

If `$ARGUMENTS` holds MR numbers, use them. Otherwise find the MR for the current
branch. Bare `glab mr list` means open — there is no `--state` flag — and its text
table parenthesizes the branch, so read JSON rather than scraping the table:

```bash
glab mr list --source-branch "$(git branch --show-current)" -F json | jq -r '.[].iid'
```

If no open MR exists, stop and tell the user. Then, for **every** MR, one call returns
everything:

```bash
glab api "projects/:id/merge_requests/<MR>" | jq -r '
  "source:         \(.source_branch)",
  "state:          \(.state)",
  "pipeline:       \(.head_pipeline.status // "none") (\(.head_pipeline.id // "-"))",
  "merge_status:   \(.detailed_merge_status // .merge_status)",
  "has_conflicts:  \(.has_conflicts)",
  "pipeline_updated: \(.head_pipeline.updated_at // "none")"'
git fetch origin main <source-branch> --quiet
git rev-list --count origin/<source-branch>..origin/main   # commits behind main
```

With several MRs, report the two-axis state of each **before** working any of them — a
batch where one MR is conflicted and another is red needs different treatment per MR,
and this table is what tells them apart.
Include the **behind** count (the `rev-list` line above) for every MR in that table.

**Over 100 commits behind main (or a head pipeline older than 14 days) means rebase first.**
Compare `pipeline_updated` to today's date for the 14-day half. Go to Step 3b before Step 2 and do not diagnose code against that pipeline: it tested a
tree that no longer exists, and its red is the same stale-base red Step 2 describes
(`scripts/check-stale-mrs.sh` reports these project-wide, #2867). Re-read both axes after the push.

Route on the pair. The axes are independent, so check both even when one of them is
already an answer:

| pipeline | `detailed_merge_status` | Go to |
|---|---|---|
| any | `checking` / `unchecked` | **Wait, re-read.** GitLab has not computed mergeability yet; never route on this value |
| `failed` | `mergeable` / `ci_must_pass` | Step 2 (pipeline only) |
| `success` | `conflict` / `need_rebase` | **Step 3b** (conflict only) |
| `failed` | `conflict` / `need_rebase` | **Step 3b first** — rebasing onto `main` often clears the red too |
| `failed` | `not_approved`, `discussions_not_resolved`, `draft_status`, `blocked_status` | Step 2 (pipeline only) — and report the human-blocker status verbatim alongside it |
| `success` | `mergeable` | Step 6 — genuinely done |
| `running` / `pending` | any | Step 5, then re-read both |
| `success` | `not_approved`, `discussions_not_resolved`, `draft_status`, `blocked_status` | Step 6 — report verbatim; needs a human |
| `canceled` / `skipped` / `manual` / `created` / `none` | any | Report both values verbatim and stop — nothing ran to diagnose, and re-triggering is the user's call |
| anything else | anything else (e.g. `requested_changes`, `external_status_checks`, `jira_association_missing`, `merge_request_blocked`) | Report both values verbatim; needs a human — do not guess |

`checking` and `unchecked` are transient. Re-read after a few seconds (bounded: at most
a handful of re-reads) and route on the settled value. A routing decision made on a
stale `mergeable` is how a conflicted MR gets reported ready.

**Read the pipeline from the MR, never from the branch ref.** Once an MR exists, the
`workflow:` rules suppress branch pipelines, so a branch-scoped status can show a
*frozen pre-MR* result that ran almost no jobs. `head_pipeline` is the real one:

```bash
PIPELINE_ID=$(glab api "projects/:id/merge_requests/<MR>" | jq -r '.head_pipeline.id')
```

**A `success` can hide a failure.** A pipeline reports `success` while an
`allow_failure: true` job failed. If the MR is green but something still looks wrong,
query the jobs, not the pipeline summary.

---

## Step 2 — Diagnose failures (parallel sub-agents)

**First, rule out a zero-job pipeline — a `failed` with no jobs never tested anything.**
Before reading any trace, check whether the pipeline actually ran. A pipeline that
reports `failed` with `jobs: 0`, `started_at: null`, and `finished_at == created_at`
(instant) **failed at creation** — it is not a code failure:

```bash
glab api "projects/:id/pipelines/$PIPELINE_ID" \
  | python3 -c "import sys,json;d=json.load(sys.stdin);print('status',d['status'],'| started',d['started_at'],'| yaml_errors',d['yaml_errors'])"
glab api "projects/:id/pipelines/$PIPELINE_ID/jobs?per_page=100" \
  | python3 -c "import sys,json;print('jobs:',len(json.load(sys.stdin)))"
```

With `jobs: 0` and `yaml_errors: null`, the cause is capacity (job-quota exhaustion:
GitLab caps the number of jobs across a project's *active* pipelines on some plans) or
a stale merge base (Step 3b clears it) — not code. A zero-job failure is never evidence
about the diff: wait for active pipelines to drain, then re-trigger. Do not diagnose
code against it. See `.claude/skills/mass_merge/SKILL.md` for the same check.

**Then match the red's shape — do not debug code that is not broken:**

| Red shape | Action |
|---|---|
| 0 jobs, `yaml_errors: null` | Stale base or job-quota exhaustion — rebase (Step 3b) or wait; not a code fix |
| `suppressions-check` red because a cited `SUPPRESSED-UNTIL(#NNNN)` issue is now closed | Remove the suppression or re-point it at an open issue; the code under it is not the problem. An inconclusive API lookup fails open, so a red here is real |
| A job that failed closed on a GitLab API timeout or 429 (an API-lookup gate such as `suppressions-check`) | Retry the job; no code change |
| `dep-scan-osv` orange ("passed with warnings", exit 2) | Not a pipeline failure, but clear the warnings rather than leaving them |
| A path-discriminated gate (Helm, docs) | Check whether your diff touches the path before debugging |
| `success` hiding a failed `allow_failure: true` job | Query the jobs, not the pipeline summary |

Otherwise, launch **2 sub-agents in parallel** (default `model: "sonnet"`; use `"opus"`
for Sub-agent 1's diagnosis when an escalation criterion in *Escalation and the strike
rule* below already holds, and name the criterion in the report). Wait for both.

**Sub-agent 1 — Fetch failed job logs:**
> List the failed jobs of pipeline `$PIPELINE_ID` with
> `glab api "projects/:id/pipelines/$PIPELINE_ID/jobs?scope[]=failed"`. For each, fetch
> its log with `glab ci trace <job-id>`. Return the job name, stage, and the log tail
> that contains the failure — not the whole log. Read **every** failed job up front and
> cluster them by root cause: one bad import often reds several jobs.

**Sub-agent 2 — Gather context:**
> Run `git log --oneline -5` and `git diff origin/main...HEAD --stat` to understand the
> branch's changes. Read `.gitlab-ci.yml` and any `ci/*.yml` files defining the failed
> jobs.
>
> Return: recent commits, changed files, and the relevant CI job definitions.

---

## Step 3 — Fix the root cause

Using the sub-agent results:

1. Identify the root cause of each failure
2. **A gate that reds while naming your files is often a stale base, not your diff.**
   The `main` may already have deleted the marker, renamed the symbol, or
   shipped the cap the spec asserts. Fetch and diff against it before editing the file
   the gate names.
3. Apply the fix (edit files, run formatters, update tests, etc.)
4. Verify locally:
   ```bash
   cd backend && python -m pytest <test_file> -q   # backend test failures
   cd frontend && npx tsc -p tsconfig.app.json --noEmit   # frontend type errors
   ```
   (Run the linter named in the failing job for lint failures.) Reproduce the failing
   job's local equivalent before every push — each push is a full pipeline. Run
   `bash scripts/pre-push-guards.sh` as well: it runs the repo guard scripts (`rbac-coverage`,
   `broadcast-deferral`, `serializer-ts-parity`, ...) whose CI trigger paths match your diff,
   and a red there names the CI job to look at. The repo's
   only `pre-push` hook (optional, from `scripts/setup-hooks.sh`) just checks for issue
   collisions; it is not a lint, type, or test gate, so that local reproduction is the
   whole check.
5. **Fix each root-cause cluster as its own commit, then push once for all of them.**
   Diagnose a failure as soon as its job fails; do not wait for the rest of the pipeline.

### Step 3b — Merge conflict (`detailed_merge_status: conflict`)

Not a pipeline failure — the branch cannot merge into `main`. It has its own
procedure because two things reliably go wrong here.

This step also covers the stale-base case from Step 1 (no conflict markers expected; the rebase
alone is the fix).

**First: check the worktree before resolving anything.** The resolution is often already
on disk, unpushed, leaving no trace on the forge. In the issue's worktree
(`scripts/wt list`):

```bash
git status --porcelain                                    # must be clean
git rev-list --left-right --count HEAD...origin/<branch>  # LEFT=ahead RIGHT=behind
```

| ahead / behind | meaning | action |
|---|---|---|
| `N / 0` | local is strictly ahead | a plain **non-force** push clears it — done |
| `0 / N` | another session pushed | do not build on this HEAD; sync first |
| `N / M` | diverged — usually an unpushed **amend** | compare `git rev-parse HEAD^` with `git rev-parse origin/<branch>^`; identical parents mean the local commit *replaces* the remote one, and landing it needs a force-push — confirm with the user first |

**Then resolve, if there is genuinely something to resolve:**

```bash
git fetch origin
git rebase origin/main
```

**Rebase, never merge `main`.** Do not add a `merge main` commit to resolve a conflict.
This matches `/wave`'s rebase-onto-`origin/main` step. Rebasing the MR's own branch and
pushing with a bare `--force-with-lease` needs no confirmation. Still confirm with the
user first for plain `--force` (never use it), for rewriting another author's commits,
and for the diverged `N / M` row above.

**Rebase only when you are pushing anyway.** A rebase whose sole purpose is tidying
history cancels the running pipeline and starts another. The exception is a stale-base
red (0 jobs, `yaml_errors: null`), which is failing regardless.

If the branch already carries a merge commit from `main`, the rebase can conflict
spuriously. Abort (`git rebase --abort`) and report rather than hand-resolving.

```bash
git fetch origin
git rev-parse "origin/<branch>"     # assert BY HAND this is the sha you expect
git push --force-with-lease origin "<branch>"   # BARE form only
```

- **Never `--force-with-lease="<branch>:<sha>"`.** On some git versions (observed on
  git 2.50.1 / Apple Git-155) the explicit `<shortref>:<sha>` form silently fails to
  register the lease and the push degrades to a plain, *non-forced* push — which is
  then rejected as non-fast-forward, with no "stale info" message. It does not fail
  safe, it fails **closed**. Hand-verifying `origin/<branch>` before a **bare**
  `--force-with-lease` gives the same guarantee the explicit form was meant to provide.
- Never fall back to plain `--force`.

**Resolve in place, between the conflict markers.** Never rebuild a conflicted file from
`git show :2:<path>` or `:3:<path>`. Under rebase ours/theirs are swapped, so neither
stage is "your side", and either is a single-sided blob that silently discards every hunk
git already auto-settled elsewhere in that same file — and `git status` still reports the
file resolved. The tell is a test failing on a symbol your change never mentions, in a
block the *other* branch contributed.

**After the rebase, check what an integration commonly breaks:**
- `ls changelog.d/` — a rebase can leave a **duplicate** fragment
- Sequence-numbered files (migrations, ADRs, numbered rules in `frontend/CLAUDE.md` and `frontend/ui-conventions/*.md`) — these collide only on the
  *integrated* tree, so both sides were green alone

Then re-run the scoped tests for the files the rebase touched and push with the lease
above. Then go to Step 4b and record the cost before you read the pipeline again.

---

## Step 4 — Commit and push

Commit each root-cause cluster separately (one fix per commit), then push **once** for
all of them. Use a heredoc, and fill the trailer with the model running this session —
do not copy a name from an earlier commit:

```bash
git add <fixed files>
git commit -m "$(cat <<'EOF'
fix(ci): <what was fixed and why>

Co-Authored-By: Claude <model> <noreply@anthropic.com>
EOF
)"
git push origin "$(git branch --show-current)"   # after a rebase: git push --force-with-lease origin "<branch>"
```

Never use `--no-verify` to skip hooks; fix the underlying issue. A changelog-check
failure is fixed with a `changelog.d/<issue-or-slug>.<type>.md` fragment (types `added`,
`changed`, `fixed`, `security`) — never by editing `CHANGELOG.md`. The job auto-skips
only non-product diffs, or an MR carrying the `no-changelog` label.

---

## Step 4b — Record this pass's cost, right after the push

**Do this immediately after any push this pass makes, whether from Step 3b or Step 4, and
before reading the pipeline again.** This step used to sit at the end of Step 6, but Step 5
ends the pass when the pipeline is still running, so a pass that pushed and stopped on a
running pipeline never reached it and posted no record. That is the common case for a
conflict-only fix: rebasing onto `main` always starts a new pipeline. MR !1917 lost its record this
way on 2026-11-16. The record measures the session's work, not the pipeline's result, so it
never waits for CI.

Record this pass's cost as a new record (upstream provenance: `macrodream/blueprint#384`, `macrodream/blueprint#387`) when the MR already
carries a `## Cost of this MR` comment and `scripts/cost-ledger enabled` exits 0; off, unreadable,
or no record 1, post none. A `/fix-mr` pass is a later window, so it never edits an earlier record
or the `## Gates` lines. In the worktree, run
`python3 scripts/post-mr-cost.py --round --mr <N>` and relay its one line. It measures the window
this session has not yet claimed (the orchestrator since its previous cost record, and each
subagent only for usage after its own previous record), posts the record through
`scripts/cost-table.py`, and advances the per-session state; a pass that spawned no subagent needs
nothing extra, and a re-run with nothing new to claim posts nothing. A `--round` whose window has
no orchestrator usage posts nothing, claims nothing, and prints `cost record: none (<reason>)` (#2601). Do not run the three measuring
scripts, `cost-table.py --next-since` or `--ledger`, or save a window pair by hand. The steps and
the format are in `docs/development/cost-ledger.md` § *The cost records* and § *Non-overlap*, not here.
If it cannot post, say so in the report.

The final report always carries the outcome as its own line: the script's one line, or
`cost record: none (<ledger off | unreadable | no record 1 | no orchestrator usage | orchestrator window could not be measured>)`. A report with no cost line means
this step was skipped.

---

## Step 5 — Wait and re-check

After pushing, read both axes again (the Step 1 call) — the MR's `head_pipeline`, never
the branch ref. If the pipeline is still running, act on the first failed job instead of
waiting for the whole pipeline; otherwise tell the user and stop — do not poll in a foreground loop. If you must wait, run a
bounded poll in the background and make no other tool calls until it reports.

If the pipeline has completed:
- **Green**: go to Step 6
- **Red with new failures**: go back to Step 2, subject to the strike rule below and the
  3-iteration cap

---

## Escalation and the strike rule

**Strike rule.** If the same job fails twice with no new diagnosis, stop pushing and ask
the user — even if fewer than 3 iterations have run. A new diagnosis means a different
root cause, not a different guess at the same one. The 3-iteration cap is the hard outer
bound across *different* failures; the strike rule is the tighter bound on a *repeated*
one, so whichever trips first stops the loop.

**Escalate to Opus** (sub-agents default to Sonnet) when any of these holds, and name the
criterion in the report:
- a test failure where either the test or the code could be wrong — a design judgment
- a rebase conflict in a high-risk surface: `backend/*/migrations/`,
  `backend/git_lens/` (pipeline derivation), `backend/boards/broadcast.py` or
  `consumers.py` (WebSocket), or `backend/boards/template_sync.py`
- a red job whose root cause is not in the log tail

For the test-failure and unknown-root-cause criteria, escalating means running that
diagnosis (Step 2 Sub-agent 1) with `model: "opus"`, or recommending the user rerun
`/fix-mr` on Opus. For a rebase-conflict escalation (Step 3b), Sub-agent 1 does not
diagnose conflicts, so recommend the user rerun `/fix-mr` on Opus. There is no tier above Opus: a pipeline
Opus cannot diagnose after a strike-two stop goes to the user.

---

## Step 6 — Confirm green AND mergeable

Re-read both axes. A fix for one axis can change the other: merging `main`
re-runs the pipeline, and a new commit re-evaluates mergeability.

**Only report ready to merge when `head_pipeline.status == "success"` AND
`detailed_merge_status == "mergeable"`.** Both, every time:

```
Pipeline is green and the branch is mergeable. MR !<N> is ready to merge.
```

When they disagree, say so rather than reporting the good half:

```
MR !<N>: pipeline green, but the branch CONFLICTS with main — not mergeable.
```

`detailed_merge_status` also reports blockers this skill does not fix —
`not_approved`, `discussions_not_resolved`, `draft_status`, `blocked_status`. Report
those verbatim rather than calling the MR ready; they need a human.

---

## Rules

- **Check both axes before reporting anything** — a green pipeline is half the answer; `detailed_merge_status` is the other half
- **Rebase onto `origin/main`, never merge it** — resolve conflicts by rebase and push with a bare `--force-with-lease`; plain `--force`, another author's commits, and a diverged ahead/behind state still need user confirmation
- **Stop at two strikes, escalate by the list** — same job failing twice with no new diagnosis stops the loop; see *Escalation and the strike rule*
- **Max 3 fix iterations** — if the pipeline still fails after 3 rounds, report the remaining failures and stop. The user needs to investigate.
- **Reproduce locally, fix every cluster, push once** — each push is a full pipeline
- **Never merge the MR** — hand back the URL and stop. The user merges manually.
- **Post the cost record after the push, never after the pipeline** — Step 4b runs on every pass that pushes, including one that ends at Step 5 on a running pipeline
- **Do not retry without a code change** unless the failure is clearly infrastructure-related (runner timeout, network error, OOM, a zero-job pipeline)
- **Verify locally before pushing** — do not use CI as a debugger
- If `glab` is not authenticated, tell the user to run `glab auth login` and stop
