---
name: patch
description: Decide and prepare what goes into a patch release of an existing release line X.Y. Lists the security and bug fixes on main that the line lacks, the open security issues, the vulnerabilities in its images and lock files, and its outdated dependencies and base images, asks which to take, and builds a local branch from the line's last stable tag. Pushes nothing; the cut itself is `/release <X.Y> patch`. Use when the user asks for a patch, a backport release or a security release of a released version.
argument-hint: "<X.Y> [--security]"
---

# Patch

Prepare the contents of the next patch of the release line named in `$ARGUMENTS`, for example `1.3`.
If no line was given, ask. This skill ends with a local branch. `/release <X.Y> patch` cuts it, and
only the user can start that. That command also runs this skill when the branch is missing or
unfinished, and then carries on by itself. Never start a release from here.

It is not a `/wave` option, because `/wave` branches from `main` and a patch starts at a release tag.

**Rules for the whole run**

- Push nothing, open nothing and post nothing. A pushed branch is public, and mirrored to GitHub.
- Never drop a candidate silently. Every one ends as *included*, or *left out* with a reason.
- Name a confidential issue by number only, in chat too, and never write its title into a commit
  message, a changelog fragment, code or docs. Never add its number there either: what the fix does for
  the operator is enough. `release.sh` refuses such a number unless `main` already names it; those are
  public already, so they pass and are listed for you to read what the patch says about them.
- If a source cannot be read, say which one and stop. Never treat it as empty.

## Step 1 — See where the line stands

```bash
git fetch origin --tags
git rev-parse --is-shallow-repository
```

If that prints `true`, say that you are fetching the full history, and run
`git fetch --unshallow origin`. It only downloads history. If it fails, stop: a shallow clone cannot
show what the line is missing. Then:

```bash
scripts/release.sh --line <X.Y> --dry-run
```

This names the next patch number, says whether `:latest` moves, and prints the steps. It refuses when
`release/X.Y` is missing or not protected for Maintainers only. Creating or protecting that branch
changes the shared repository, so ask the user first; the rule is in the release skill.

Open `security::deferred` issues are listed with a warning, and the plan is still printed. Only this dry
run goes on: every other stage refuses a stable tag until each one has an accepted-risk note (Step 5).

If the user passed `--security`, add it to every `release.sh --line` command from here on.

## Step 2 — Collect the candidates

**Fixes.** The list comes from git and the tracker, so running it twice gives the same answer:

```bash
python3 scripts/patch-line.py candidates <X.Y>
```

It needs a full clone and refuses a shallow one. It lists what is **new** since the last patch and says how
many candidates it leaves out, and why:

- **Passed over by an earlier patch.** `scripts/patch-records.json` on `main` names the line's last patch and the
  commit of `main` that it was judged against. A candidate with nothing new since then is not listed. A commit
  that reached `main` later and names the issue brings it back, and so does a security issue that was closed or
  labeled since, or a security issue that no commit names. A record that is malformed or names a commit that is
  not on `main` stops the run.
- **On the line already**, by a cherry-pick trailer, an equal patch, the locked versions or **the line's own release
  notes**. The locked versions count when the commits change no shipped file but lock files and their manifests, and
  the last stable tag has every version they moved to, or a newer one of the same minor version or one that `main` has
  now. What cannot be read or compared is listed. For the notes, the dated sections of its patches count as evidence, by the issue number in
  parentheses at the end of an entry or after its bold title, advisory id, name of the changelog fragment or opening
  text. A number elsewhere in an entry is a mention, and an advisory in a sentence that says that it is unfixed or not
  relevant does not count. A commit that came to `main` after that release and names the issue brings it back. A
  trailer that says that only a part came, or a revert on the line, outweighs the notes, and so does a security
  fragment on `main` for an issue that the notes have only as an ordinary fix. The notes say that an issue was fixed,
  not that every commit under it came along: without a record, a commit that came to `main` before the release commit
  was made counts as part of it.

**The check line.** When the output has a line that starts with `Check these against the code on the line`, act on it. It
names the issues that count as on the line, but not beyond doubt, with the reason:

- `the security text on main differs from the release notes`: the text is often only reworded for the line, but `main` may
  also have fixed more than the release did. Read both texts, then look for the difference in the code on the line.
- `closed after the release`: normal for a security issue, which is closed when its advisory is published. It can also
  mean that a later commit that names no issue finished the fix. Look for one.

If a part is missing on the line, treat it as a candidate. **Tell the user what you checked and what you found.**

Open security issues are always listed. `--all` lists the rest too, with the reason, and `--json` has it for
each row. **Tell the user the counts.** Without a record for the line, everything that is not on it is listed, and
the output says that there is no record. To add one for a patch that has none, open a normal merge request into
`main` that adds `"X.Y": {"patch": "X.Y.Z", "main": "<full SHA>"}` to that file. **That is the user's decision**: it says
that everything on `main` up to that commit was judged. Never add it yourself, and put nothing else in the file:
it is public, and what a supported release lacks is not to be published.

The list has four parts. **Every row needs a decision:**

1. **Security candidates.** Four signals find them, and each row shows which ones did: the `security` and
   `security::deferred` labels on issues and on merged merge requests, security changelog fragments,
   `### Security` entries in `CHANGELOG.md`, and advisory ids in commit messages.
2. **Open security issues** with no commit on `main` since the release. Do not skip them because they are
   open: the fix may already be on `main` under another number. Read the issue and the code. An open issue
   that a commit does name is in part 1.
3. **Bug fixes**, from the `fixed` changelog fragments. They are not security candidates, and the list can be
   long. Pick the ones worth proposing: data loss, a broken upgrade or install, a feature that does not work.
   The rest may be left out together, with one reason that you state.
4. **Base images**, line against `main`: Dockerfiles, compose files and chart values.

Each candidate has one of three states:

| State | Meaning |
|---|---|
| `not on the line` | No trace of it there |
| `cannot tell` | No commit names it, only some of its commits are there, a trailer says that only a part came, or a commit on the line names it without proof. **Look at the code on the line.** Never read this as "already there" |
| `on the line` | Every commit is there by cherry-pick trailer or equal patch, the locked versions are, or the line's release notes name the fix. The notes do not prove that every commit came along; the check line names the doubtful ones |

A row shows the commits that look like the fix, and those that brought it back, and counts the others that
mention the issue. That is a guess from the subject, the files and the fragments, so check which ones are the fix
(`--all` shows every commit). Candidates that
changed only CI, tests, docs or tooling, and Sonar fixes, are under headings of their own. Read each of those
groups once, take out what matters to the patch (Step 4 needs some CI changes), and leave out the rest as a
group with one reason. A security-labeled issue is never in the first of those groups: when no commit
that names it changes a shipped file, it is `cannot tell`, so find the fix in the code.

The list is built from what `main` has and the line lacks. A flaw that exists only in the line's own code
(already removed or rewritten on `main`, or brought in by an earlier backport) cannot appear in it. The
image and lock scans below, and the tracker, are what can show one.

**Images.** The scans need trivy 0.77.0 or newer; `patch-image-scan.py` refuses an older one.
Scan the released images before choosing, because their operating system packages are in no lock file:

```bash
for i in backend frontend; do
  python3 scripts/patch-image-scan.py ghcr.io/visiban/visiban/$i:v<X.Y.(Z-1)>
done
```

One after the other, never in parallel: scans collide on trivy's cache lock. Exit 3 means that there are
findings with a fixed version. Exit 1 means that the image was **not scanned**: say so, and never report it
as clean. If the report says `END OF LIFE`, or a runtime (Python, Node.js, nginx, PostgreSQL, Valkey) is past
its end of support, which trivy does not tell you, flag it and ask the user about a newer one.

**Lock files.** Scan the line's own, not `main`'s, in the worktree from Step 4 or a
temporary one at the last stable tag:

```bash
osv-scanner scan source --lockfile requirements.txt:backend/requirements.lock --lockfile frontend/package-lock.json
bash -c 'unset "${!TRIVY_@}"; trivy fs --config /dev/null --ignorefile /dev/null --scanners vuln --file-patterns "pip:requirements\.lock" .'
```

Run the `trivy` line as written. A bare `trivy fs` obeys `TRIVY_*` variables, a `trivy.yaml` and a
`.trivyignore` in the tree, and any of them can hide findings without saying so.

No scheduled scan files issues for a release line, so the tracker is no replacement for these scans. If a
scanner is not installed or fails, say plainly that this source is unavailable, and ask whether to go on
without it.

**Outdated dependencies.** In the same worktree, compare with the newest version that the line's
declared constraints allow: `npm outdated` in `frontend/`, and the lock rebuild in Step 4 for the
backend. The update in Step 4 never moves an exact pin or an entry in `overrides` (`frontend/package.json`), and the
backend rebuild never moves an `==` in `requirements.txt`. Check each of those by hand for an advisory.

## Step 3 — Let the user choose

For each candidate, check the line before you recommend anything. The bug may have come in after the
release, in which case it is left out as "not affected", with the commit that introduced it.

Show one table: candidate, signals, state, severity, risk of backporting it, and your recommendation
with a reason. Ask which to include. A patch has no new features, no removed or renamed API fields,
and as few migrations as possible. A changed behavior is allowed when a security or bug fix needs it: it gets
a `changed` fragment and an upgrade note.

- **Compatible updates** (patch and minor, within the declared constraints): all of them go in, for what
  ships. A development-only package (`dev` or `devOptional` in `frontend/package-lock.json`) stays where it
  is, because it is not in the images: updating it can break the line's checks and fixes nothing an operator
  runs. Move one only when an advisory names it and the user agrees.
- **A major version:** only when an advisory needs it, and only after asking the user about that one.

A dependency-only patch still changes behavior. It gets the same tests as a code fix.

## Step 4 — Build the branch

Work in a worktree of its own. The branch starts at the **last stable tag**, never at the tip of
`release/X.Y`, and its name is fixed, because `release.sh` looks for it:

```bash
git worktree add -b chore/release-<X.Y.Z> ../visiban-wt/patch-<X.Y.Z> v<X.Y.(Z-1)>
```

If the branch is already there, an earlier run was interrupted or something was added since: go on in
its worktree, and check what it holds against the chosen list.

1. **Backport** each chosen fix with `git cherry-pick -x <sha>`, oldest first. The trailer is how the
   next run knows that it is on the line. **One trailer per commit on `main`**, each on its own line with
   the full SHA, also when you combine several into one commit. No merge commits. If a fix has to be
   rewritten for the line, keep the trailer and say in a sentence what differs. If only a part of the commit
   comes along, say so inside the parentheses, `(cherry picked from commit <sha>, the import part only)`:
   the next run then asks for a look instead of calling it done.
2. **Read each commit message, comment and fragment that came along.** Reword anything that names a
   confidential issue. `release.sh` checks this and refuses.
3. **Every included change has a fragment** in `changelog.d/` that says what it means to an operator, of type
   `security`, `fixed`, or `changed` when an upgrade note comes with it. With a `changed` fragment, classify
   the patch by Step 1c-i of the release skill: if it counts as a feature release, or you cannot tell, it
   needs a roll-up summary (`--summary-file` at stage 2).
4. **Upgrade notes.** Whatever an operator must do or will notice goes into the line's upgrade notes
   (`docs/administration/upgrade.md`, or the release's page under `docs/administration/upgrade/`): refused
   settings, ended sessions, changed defaults, a manual step.
5. **Migrations.** A backported migration depends only on migrations that the line has, never on `main`'s.
   It must also be idempotent: `main` has the same change under another name, and an install that upgrades
   later runs both. Test that path, from the patch to `main`, and check for a second leaf node.
6. **Update dependencies.** Frontend: from the worktree root, drop what ships from the lock and let npm resolve it
   again within `package.json`. Development-only entries stay and keep their versions. `npm update` is not
   this: it moves development tools, with `--omit=dev` too, and `npm update <names>` can leave two copies of
   a package that must be single.

   ```bash
   (
   cd frontend
   node -e 'const fs = require("fs"), file = "package-lock.json", lock = JSON.parse(fs.readFileSync(file));
   for (const [path, p] of Object.entries(lock.packages)) if (path && !p.dev && !p.devOptional) delete lock.packages[path];
   fs.writeFileSync(file, JSON.stringify(lock, null, 2) + "\n");'
   npm install --package-lock-only --ignore-scripts
   )
   ```

   For a development-only package that the user agreed to, `npm update <name> --package-lock-only`. Never
   move `@playwright/test` away from the version of the Playwright image in the line's `.gitlab-ci.yml`:
   the browsers in that image only work with their own version.

   A shipped package can cross a major version here too, because a newer version of a package that uses it
   asks for the new one. It shows as a `MAJOR` or `minor of a 0.x version` row under `frontend, shipped` in
   the report below. **Name the package that asks for it** (the lock entry whose `dependencies` or
   `peerDependencies` has the new range) **and ask the user.** A major goes in only for an advisory. To hold
   it back, give the old lock entries back to the package that asks, to the moved package, and to what either
   depends on that moved or went away with them, and let npm resolve again. For example, on the v1.2.1 lock
   a newer `hast-util-to-jsx-runtime` asks for `style-to-object` 2:

   ```bash
   (
   cd frontend
   node -e 'const fs = require("fs"), {execFileSync} = require("child_process"), [tag, ...names] = process.argv.slice(1);
   const old = JSON.parse(execFileSync("git", ["show", tag + ":frontend/package-lock.json"], {maxBuffer: 1 << 26}));
   const file = "package-lock.json", lock = JSON.parse(fs.readFileSync(file));
   const named = ([path]) => names.includes(path.split("node_modules/").pop());
   const kept = Object.entries(lock.packages).filter((e) => !named(e));
   lock.packages = Object.fromEntries([...kept, ...Object.entries(old.packages).filter(named)]);
   fs.writeFileSync(file, JSON.stringify(lock, null, 2) + "\n");' v<X.Y.(Z-1)> \
     hast-util-to-jsx-runtime style-to-object style-to-js inline-style-parser
   npm install --package-lock-only --ignore-scripts
   )
   ```

   Then run the report again. A `@types/*` row that goes down a major while a nested copy of the same name is
   listed under `removed` is that copy moving up, because nothing asks for the newer one anymore. It is types
   only: do not hold it back or ask about it. The type checks below cover it.

   Backend: empty `backend/requirements.lock` and run `scripts/lock-backend-requirements.sh`, which resolves
   every dependency again within `requirements.txt`; with the old lock in place it keeps the old pins. A line
   that predates that script is updated the way its own docs say. Then list what moved in both lock files:

   ```bash
   python3 <main checkout>/scripts/patch-line.py lock-changes v<X.Y.(Z-1)>
   ```

   It stops without a report when `@playwright/test` and the CI image differ. A development-only package in
   it is either one that a shipped package needs or one that the user agreed to.

   An emptied lock also lets packages that `requirements.txt` does not name jump a major version. **Hold
   those back** unless an advisory needs the new one: empty the lock again, put one `name==<old version>`
   line in it for each, and run the script again, which keeps a pin it finds there.

   Then run lint and the type checks, before any image is built. Take the commands from the line's own CI,
   `grep -nE 'npm run lint|tsc ' .gitlab-ci.yml`, after an `npm ci --ignore-scripts` in `frontend/`.
7. **Images.** Move a base image when the scan or an end of life asks for it. Change the Dockerfile that the
   release builds, `grep -nE 'dockerfile=|--file .*Dockerfile' .gitlab-ci.yml` (`backend/Dockerfile` and
   `frontend/Dockerfile`, not the `.prod` ones), and keep the `.prod` ones, the compose files and the chart
   in step. Then build and compare, one image after the other:

   ```bash
   docker build --pull --no-cache -t visiban-patch/frontend:<X.Y.Z> -f frontend/Dockerfile frontend
   python3 <main checkout>/scripts/patch-image-scan.py ghcr.io/visiban/visiban/frontend:v<X.Y.(Z-1)> visiban-patch/frontend:<X.Y.Z>
   ```

   and the same for `backend`. Report cleared, remaining and new. **A finding with a fixed version in the
   rebuilt image is work to do**, even on a base image pulled today: take a newer base image, or upgrade the
   packages in the **final** stage, before its `USER` line (`RUN apk upgrade --no-cache`, or
   `apt-get upgrade -y` between the `apt-get update` and the cleanup). For a package from a lock file, update
   the lock. If a fixed version cannot go in, say why. Findings without a fix are listed as remaining.
   `pip` in the backend's final stage is neither an OS package nor in `requirements.lock`: it is what
   the base image ships, so `apt-get upgrade` and a lock update leave it. Fix a finding in it with a
   newer base image, or with a `pip install` of the fixed version in that stage, before `USER`.

   To scan a rebuilt image on its own, give `--local <image>`; a single argument without it is read
   from a registry.
8. **Chart version.** Set `version:` in `helm/visiban/Chart.yaml` to an unpublished version. Which
   range depends on the line; a bare `helm install` takes the highest stable chart:
   - **X.Y is still the newest stable line:** above the last stable chart, and below the chart of any
     newer pre-release.
   - **A newer stable release exists:** below the newest stable chart.

   Check it with
   `CI_COMMIT_TAG=v<X.Y.Z> bash scripts/check-chart-registry.sh --candidate <chart version>`.
   On the newest line that checks neither bound, only that the version is unpublished;
   `release.sh --line` checks both.
9. **The line's CI must accept a patch release**, because the tag pipeline runs the tagged commit's own CI
   file and scripts. `release.sh --line` refuses a line without `MR_REQUIRED` in
   `scripts/wait-for-main-pipeline.py` or `ls-remote` in `scripts/classify-release-tag.sh`, and one that
   deploys docs on a version tag, which would replace the published site with this line's. Compare the rest:

   ```bash
   python3 <main checkout>/scripts/patch-line.py tag-jobs
   ```

   Read the difference of each job that publishes. Backport what the report calls a missing safeguard:
   `--verify-tag` and `--latest=false` in `github-release`, and the chart overwrite guard in `helm-publish`.
10. **Expiry dates.** Suppressions on the line may run out before the tag, and turn its pipeline red. Check
   `expires` in `.gitlab/secret-detection-suppressions.json` and `.gitlab/sast-suppressions.json`,
   `expired_at` in `.trivyignore.yaml`, and `ignoreUntil` in each `osv-scanner.toml`. Renew one only after
   looking at the finding again, and remove one that an update has made unnecessary.
11. **Run the tests**: each backported fix's own tests, then the backend and frontend suites. Scan the lock
   files again, and report which findings remain.

## Step 5 — Hand off

When the branch is complete and its tests have run, record that, so that `release.sh --line --status`
knows. A commit added later makes the record stale, on purpose. Record also the `main` that the choice
was made against (the full SHA that `candidates` named), so that `--status` can say when `main` has moved on.
After the release, `--docs` writes that commit to the record on `main`, and the next patch does not list again
what this one left out. So record it only when every candidate up to that commit was judged.

```bash
git config branch.chore/release-<X.Y.Z>.visibanPatchReady "$(git rev-parse chore/release-<X.Y.Z>)"
git config branch.chore/release-<X.Y.Z>.visibanPatchMain <the full main SHA that candidates named>
```

Report:

- the version, and the branch and worktree
- **included**: each fix and each dependency update, old version to new
- **left out**: each remaining candidate and its reason
- vulnerabilities per image and lock file: cleared, remaining with the reason, and new; and any scan that did
  not run
- anything past its end of life, and what the user decided
- open `security::deferred` issues. `release.sh` refuses a stable tag while one is open without an
  accepted-risk note, **also when this patch fixes it**, because the issue closes after the tag. Give the
  user the note to add to each of those (`docs/maintainers/security-deferred-label.md`, "An issue that a
  patch fixes"). Never add it yourself
- what ran, and the result

Then hand off, depending on who called:

- **The release skill invoked this one:** return to it and continue at its next stage. Do not ask the
  user to type anything.
- **The user ran `/patch`:** tell them to type `/release <X.Y> patch`, with `--security` for a security
  patch. Do not run any stage of the release.
