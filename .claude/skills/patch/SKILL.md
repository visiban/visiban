---
name: patch
description: Decide and prepare what goes into a patch release of an existing release line X.Y. Lists the security fixes on main that the line lacks, its open CVE findings and its outdated dependencies, asks which to take, and builds a local branch from the line's last stable tag. Pushes nothing; the cut itself is `/release <X.Y> patch`. Use when the user asks for a patch, a backport release or a security release of a released version.
argument-hint: "<X.Y> [--security]"
---

# Patch

Prepare the contents of the next patch of the release line named in `$ARGUMENTS`, for example `1.3`.
If no line was given, ask. This skill ends with a local branch. `/release <X.Y> patch` cuts it, and
only the user can start that.

It is not a `/wave` option, because `/wave` branches from `main` and a patch starts at a release tag.

**Rules for the whole run**

- Push nothing, open nothing and post nothing. A pushed branch is public, and mirrored to GitHub.
- Never drop a candidate silently. Every one ends as *included*, or *left out* with a reason.
- Name a confidential issue by number only, in chat too, and never write its title or its number into
  a commit message, a changelog fragment, code or docs. What the fix does for the operator is enough.
- If a source cannot be read, say which one and stop. Never treat it as empty.

## Step 1 — See where the line stands

```bash
git fetch origin --tags
scripts/release.sh --line <X.Y> --dry-run
```

This names the next patch number, says whether `:latest` moves, and prints the steps. It refuses when
`release/X.Y` is missing or not protected for Maintainers only. Creating or protecting that branch
changes the shared repository, so ask the user first; the rule is in the release skill.

If the user passed `--security`, add it to every `release.sh --line` command from here on.

## Step 2 — Collect the candidates

**Fixes.** The list comes from git and the tracker, so running it twice gives the same answer:

```bash
python3 scripts/patch-line.py candidates <X.Y>
```

It needs a full clone and refuses a shallow one. It looks for four signals and shows which of them
found each candidate: the `security` and `security::deferred` labels on closed issues and merged merge
requests, security changelog fragments, `### Security` entries in `CHANGELOG.md`, and advisory ids in
commit messages. Each candidate has one of three states:

| State | Meaning |
|---|---|
| `not on the line` | No trace of it there |
| `cannot tell` | No commit names it, only some of its commits are there, or a commit on the line names it without proof. **Look at the code on the line.** Never read this as "already there" |
| `on the line` | Every commit is there, by cherry-pick trailer or equal patch |

The commits under an issue are all those that mention it, so check which ones are the fix.

**CVE findings.** Scan the line's own lock files, not `main`'s, in the worktree from Step 4 or a
temporary one at the last stable tag:

```bash
osv-scanner scan source --lockfile requirements.txt:backend/requirements.lock --lockfile frontend/package-lock.json
trivy fs --scanners vuln --file-patterns 'pip:requirements\.lock' .
```

The candidate list ends with the open security issues on the tracker. No scheduled scan files issues
for a release line, so say that those issues are not a CVE scan of it. If neither scanner is installed,
say plainly that this source is unavailable, and ask whether to go on without it.

**Outdated dependencies.** In the same worktree, compare with the newest version that the line's
declared constraints allow: `npm outdated` in `frontend/`, and the lock rebuild in Step 4 for the
backend. Include the base images in the Dockerfiles and the images in `helm/visiban/values.yaml`.

## Step 3 — Let the user choose

For each candidate, check the line before you recommend anything. The bug may have come in after the
release, in which case it is left out as "not affected", with the commit that introduced it.

Show one table: candidate, signals, state, severity, risk of backporting it, and your recommendation
with a reason. Ask which to include. A patch has no new features, no removed or renamed API fields,
and as few migrations as possible.

- **Compatible updates** (patch and minor, within the declared constraints): all of them go in.
- **A major version:** only when an advisory needs it, and only after asking the user about that one.

A dependency-only patch still changes behavior. It gets the same tests as a code fix.

## Step 4 — Build the branch

Work in a worktree of its own. The branch starts at the **last stable tag**, never at the tip of
`release/X.Y`, and its name is fixed, because `release.sh` looks for it:

```bash
git worktree add -b chore/release-<X.Y.Z> ../visiban-wt/patch-<X.Y.Z> v<X.Y.(Z-1)>
```

1. **Backport** each chosen fix with `git cherry-pick -x <sha>`, oldest first. The trailer is how the
   next run knows that it is on the line. No merge commits. If a fix has to be rewritten for the line,
   keep the trailer and say what differs.
2. **Read each commit message, comment and fragment that came along.** Reword anything that names a
   confidential issue. `release.sh` checks this and refuses.
3. **Every included change has a fragment** in `changelog.d/`, of type `security` or `fixed`, that says
   what it means to an operator.
4. **Update dependencies.** Frontend: `npm update` in `frontend/`. Backend: empty
   `backend/requirements.lock` and run `scripts/lock-backend-requirements.sh`, which resolves every
   dependency again within `requirements.txt`; with the old lock in place it keeps the old pins. A line
   that predates that script is updated the way its own docs say.
5. **Chart version.** Set `version:` in `helm/visiban/Chart.yaml` to an unpublished version. Which
   range depends on the line; a bare `helm install` takes the highest stable chart:
   - **X.Y is still the newest stable line:** above the last stable chart, and below the chart of any
     newer pre-release.
   - **A newer stable release exists:** below the newest stable chart.

   Check it with
   `CI_COMMIT_TAG=v<X.Y.Z> bash scripts/check-chart-registry.sh --candidate <chart version>`.
   On the newest line that checks neither bound, only that the version is unpublished;
   `release.sh --line` checks both.
6. **The line's CI must accept a patch release.** It needs `MR_REQUIRED` in
   `scripts/wait-for-main-pipeline.py` and `ls-remote` in `scripts/classify-release-tag.sh`, because the
   tag pipeline runs the tagged commit's own scripts. If either is missing, backport that change too.
7. **Run the tests**: each backported fix's own tests, then the backend and frontend suites. Scan again,
   and report which findings remain.

## Step 5 — Hand off

Report:

- the version, and the branch and worktree
- **included**: each fix and each dependency update, old version to new
- **left out**: each remaining candidate and its reason
- CVE findings that remain, and why
- what ran, and the result

Then tell the user to run `/release <X.Y> patch`, with `--security` for a security patch.
