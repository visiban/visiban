---
name: pre-release
description: Run a pre-release audit of the full Visiban codebase before cutting a release tag.
argument-hint: "<full|security|performance|frontend|docs|contracts|deps|enterprise|tests>"
---

# Pre-Release Audit

You are running a pre-release audit of the full Visiban codebase. Unlike day-to-day agents (which are scoped to what changed in a branch), every agent here audits the **entire codebase** through a "public contract" lens — asking "what becomes a commitment we can't take back at the next release?" rather than "is this change correct?".

## Step 0 — Determine current working release

Before anything else, determine the **current working release** (the version we are about to cut next). This is used to label issues, frame agent prompts, and decide severity. Do not hardcode `1.0` or `1.1` — always resolve dynamically.

Resolution order:
1. Read `frontend/package.json` — the `version` field records the **last shipped** release (e.g. `1.0.0`).
2. The **current working release** is the next open GitLab milestone strictly greater than the shipped version. Query:
   ```bash
   glab api "projects/visiban%2Fvisiban/milestones?state=active&per_page=100" \
     | python3 -c "import json,re,sys; ms=[m for m in json.load(sys.stdin) if re.fullmatch(r'\d+(\.\d+)*', m['title'])]; print('\n'.join(m['title'] for m in sorted(ms, key=lambda m: [int(x) for x in m['title'].split('.')])))"
   ```
   Non-numeric milestones (e.g. "Engineering health") are skipped on purpose; they are not releases and would crash a numeric sort. Do not hide stderr: if this call fails, stop and report it rather than guessing a release.
   Pick the smallest milestone title greater than the shipped version. That is `$WORKING_RELEASE` (e.g. `1.1`).
3. Confirm with the user in one line: "Auditing against the **$WORKING_RELEASE** release (last shipped: $SHIPPED). Proceed?" — only if the audit type is `full`. For targeted audits, skip the confirmation and proceed silently.

Export `$WORKING_RELEASE` for use in every subsequent step. Every agent prompt, every GitLab issue, and the final gate check reference this variable — never a hardcoded version string.

---

## Step 0.1 — Determine audit type

Read `$ARGUMENTS`. Valid types: `full`, `security`, `performance`, `frontend`, `docs`, `contracts`, `deps`, `enterprise`, `tests`.

If `$ARGUMENTS` is empty or not one of the above, present this menu and ask the user to choose:

```
Which pre-release audit would you like to run?

  full         All 14 agents in 3 parallel waves
  security     security-review + rbac-check
  performance  perf-check + perf-bench
  frontend     ux-review + broadcast-check
  docs         api-docs + docs
  contracts    architect (full codebase) + migration-check
  deps         dependency
  enterprise   enterprise-check
  tests        test-scaffold (coverage gaps across all apps)
```

Wait for the user's choice before proceeding.

---

## Step 0.5 — Pre-flight: check for prior audit findings

Before launching any agents, check whether a recent pre-release audit has already been run and its findings already filed as GitLab issues for the current working release.

Use the issues API through `scripts/gl-issues.sh`, not `glab issue list`: `glab issue list` has no `--state` flag (open is the default; use `-A/--all` or `-c/--closed`), has no `--updated-after`, its `--milestone` is unreliable (the help says `<id>`; a title may work, but a non-matching one silently returns empty), and its text output omits state and milestone. The API accepts the milestone **title** and returns `state`, `milestone`, and `closed_at`.

Do **not** add `2>/dev/null` to any of these calls. A failed call must be visible: an empty result has to mean "no issues", never "the command broke" (#1901). `scripts/gl-issues.sh key=value ...` takes one issues-API query parameter per argument (it URL-encodes the values, so `"search=prior audit"` and `a&b` work), prints `iid state milestone closed_at title` rows plus `checked N issue(s)`, and on any failure (glab error, non-JSON or non-array body, unknown milestone title) prints a `🔴 ... could not run` line and exits nonzero. Report that line as a 🔴 blocker, never as "no prior audit".

Each Bash call is a fresh shell, so set `WORKING_RELEASE` in the same command (or substitute the literal title). An unset or empty value is rejected by the script, never treated as "all milestones":

```bash
export WORKING_RELEASE=<resolved in Step 0, e.g. 1.2>
SINCE=$(date -v-14d +%Y-%m-%dT00:00:00Z 2>/dev/null || date -d '14 days ago' +%Y-%m-%dT00:00:00Z)

# Q1: open issues on the working milestone (context: what is still unresolved)
scripts/gl-issues.sh milestone="$WORKING_RELEASE" state=opened
# Q2: issues closed on the working milestone in the window (context: what a prior run already resolved)
scripts/gl-issues.sh milestone="$WORKING_RELEASE" state=closed updated_after="$SINCE"
# Q3: the audit-origin detector. Audit issues say "pre-release audit" in their description
#     ("Found by the ... pre-release audit"), not their title, so this searches title and
#     description, any state, any milestone: a prior audit's findings may sit on other milestones.
scripts/gl-issues.sh "search=pre-release audit" state=all created_after="$SINCE" order_by=created_at
```

**What Q3 does and does not find.** Measured 2026-10-23 over a 14-day window: 92 rows, containing 16 of 16 of #1745-#1760 and 37 of 39 of #1864-#1902 (the two misses, #1889 and #1901, are not audit findings). It finds issues whose title or description contains the phrase; it will miss audit findings filed without it, and it matches any unrelated issue that mentions a pre-release audit. Treat a hit as "probably audit-origin" and say so. `per_page` is capped at 100: if Q3 prints `checked 100 issue(s)`, re-run with `page=2` before concluding anything.

Note for any issue write you do later: the API `milestone_id` field takes the **global** milestone id (from `projects/visiban%2Fvisiban/milestones`, field `id`, not `iid`), and `glab api --method POST --input <file>` needs `-H "Content-Type: application/json"` or it returns 415.

**Decision rule.** Call an issue *audit-origin* if its iid appears in Q3's output. Q1 and Q2 are context, not detectors: most open milestone issues are ordinary backlog.

- **Prompt** iff Q3 returned any audit-origin issue that is still open, or any Q1 issue is audit-origin (the same thing from the milestone side). Also mention audit-origin issues closed since (Q2 or Q3), as evidence of what the prior run already resolved.
- **Otherwise** (Q3 empty, or every Q3 hit already closed): print Q1 and Q2 as informational and proceed to Step 1 with no prompt.

When prompting:
1. List the audit-origin issues for the user with state and milestone, open ones grouped by severity (🔴 blocking vs 🟡 should-fix).
2. Say: "A prior audit filed N finding(s) in the last 14 days, M of them still open (see above). Re-running will re-discover the same issues. Options:
   - **resolve** — work through the open issues first, then re-run the audit
   - **continue** — re-run anyway (e.g. significant code has changed since the last run)
   - **targeted** — run only a specific sub-audit (e.g. `/pre-release security`) on the area you just fixed"
3. Wait for the user's choice before proceeding.
   - If "resolve" → run Step 1.5 and show its result, then stop here. Do not launch any agents.
   - If "targeted" → jump to Step 0.1 to let the user pick a specific audit type.
   - If "continue" → proceed to Step 1.

---

## Step 0.75 — State the expected cost before launching

Before spawning anything, tell the user the audit type, how many agents it will launch (4 for a targeted type, 14 across 3 waves for `full`), and a rough token estimate. Give them the chance to narrow scope to one phase instead. This matters more here than in a normal gate batch: `full` is the single largest fan-out in this project's harness, and a wandering agent inside it is expensive precisely because nothing scopes its read to a branch diff — it is reading the whole codebase.

Record the run's **actual** total (from each agent's usage report) in Step 2's consolidated report, under the summary line, so the next estimate has a real baseline instead of a guess.

---

## Step 1 — Run the audit

For each agent below, the prompt must be written for **full codebase audit mode** — not "what changed in this branch". Frame every prompt as: "Audit the full Visiban codebase as if preparing the **$WORKING_RELEASE** public release. Identify any issues that would become public commitments we can't easily reverse once $WORKING_RELEASE ships."

The phrasing "public commitment" still applies even after 1.0 — every minor release freezes the API, WS event schema, settings names, and DB migration pattern for that release line.

**A full-codebase prompt must lift the agent's diff-sized budget.** Several agent definitions cap themselves at about 25 tool calls, and a codebase-wide pass stops there with most of its scope unread. State the budget in the prompt (about 80 tool calls or 250k tokens), and give a large area (a security registry, an app's endpoints) to its own agent instead of one agent for all of them. An agent that reports a partial pass is not a clean result: run a follow-up over its "not checked" list before the wave's gate check.

**Only this orchestrator launches agents.** Every prompt sent to `architect`, `security-review`, `ux-design`, or any other agent that itself carries the `Agent` tool must include this line verbatim: "Do not spawn subagents; do the audit directly with Read/Grep/Bash." A two-agent audit has escalated to sixteen because nothing told the agent not to delegate — full-codebase mode makes every scoping cue the agent would normally take from a branch diff absent, so the temptation to fan out further is higher here than in a day-to-day gate. Watch each agent's usage as results come back: one running past ~250k tokens, or about twice its peers in the same wave, is signaling a runaway. Investigate it before trusting its findings, rather than folding them into the report as-is.

### `security`
Run in parallel:
1. **security-review** — Full codebase OWASP Top 10 audit. Check all views, serializers, authentication paths, file upload handlers, invite flows, and user-controlled input across the entire backend. Flag any IDOR, serializer field exposure, or WebSocket broadcast safety issues.
2. **rbac-check** — Audit every API endpoint across the full codebase. Verify authentication gates, board membership checks, and minimum role enforcement per HTTP action. A missing permission check is a security vulnerability.

### `performance`
Run in parallel:
1. **perf-check** — Full codebase N+1 audit. Review every viewset and serializer for missing `select_related`/`prefetch_related`, unguarded `SerializerMethodField` database hits, and missing transaction boundaries.
2. **perf-bench** — Benchmark audit. Focus on `CardSerializer`, `BoardSerializer`, the `/full/` endpoint, and the analytics/summary endpoints. Identify any relation that will cause query count to scale with board size.

### `frontend`
Run in parallel:
1. **ux-review** — Full frontend codebase review against the Visiban design system in `frontend/CLAUDE.md` and the `frontend/ui-conventions/` topic files it indexes. Check all components, layouts, modals, and pages for design system compliance.
2. **broadcast-check** — Full audit of all write operations (create, update, delete, move) on board-scoped resources. Verify `broadcast_board_event()` is correctly wired, deferred with `transaction.on_commit()`, and that the frontend socket handler exists for every event type.

### `docs`
Run in parallel:
1. **api-docs** — Full API surface audit. Every endpoint, serializer field, permission rule, and query parameter must be reflected in `docs/api/`. Flag any missing, stale, or incomplete documentation.
2. **docs** — Full documentation audit. Check `docs/features/`, `docs/getting-started/`, and `docs/administration/` for completeness. Every user-visible feature must have a doc page with correct version callouts and enterprise callouts where applicable.

   **Scope of this phase: it is not a claims review.** It checks that a doc page exists, that changelog entries have a matching doc update, and that version/enterprise callouts are present. It does **not** check that a feature claimed in the docs actually exists as described, that an edition or licensing claim is true, or that a copy-paste command in the doc runs as written. Report which classes were checked and say plainly that those three were not — never summarize the result as "docs reviewed" or "docs verified."

### `contracts`
Run in parallel:
1. **architect** — Full codebase architecture audit in "public contract" mode. Review the REST API shape, WebSocket event schema, TypeScript interfaces, settings/env vars, and OSS/enterprise extension boundary. Flag any API shape, field name, event type, or extension point that is inconsistent or fragile and would be painful to change in $WORKING_RELEASE or later. **Account for what already shipped** in prior releases — the architect must not flag already-shipped contracts as "fix now" if they can only be changed in a major bump; instead flag them as "track for next major".
2. **migration-check** — Full migration history audit. Check for destructive operations, missing migrations, NOT NULL columns without a database default (`db_default`), and any pattern that would break a zero-downtime deploy.

### `deps`
1. **dependency** — Full dependency audit across all pip and npm packages. Check licenses (block GPL, AGPL, SSPL, BUSL), known CVEs, and whether any dependency has been superseded by a safer or lighter alternative.

### `enterprise`
1. **enterprise-check** — Full OSS/enterprise boundary audit. Verify the OSS core is fully functional without the enterprise repo. Check that all extension points (settings includes, URL patterns, signal hooks) are stable and that no enterprise logic has leaked into OSS files.

### `tests`
1. **test-scaffold** — Full test coverage audit across all backend apps and frontend modules. For each app in `backend/` and each module in `frontend/src/`, identify: (a) public functions/methods/endpoints with no test, (b) edge cases (empty state, permission boundary, error path) that are exercised in code but not in tests, (c) any `SerializerMethodField`, custom model method, or `useCallback` hook that has only routing tests (asserting the right function is called) and lacks state/behaviour tests (asserting the result is correct). Do NOT generate scaffold files — return a structured findings report only, grouped by app/module, severity-rated as 🔴 (no coverage at all) or 🟡 (routing-only / missing edge cases).

### `full`
Run all agents above in 3 parallel waves **with gate checks between waves**. A gate check stops the audit early if blockers are found, so critical issues surface immediately rather than being buried in a 14-agent report.

**Wave 1** (security + performance):
- security-review, rbac-check, perf-check, perf-bench

**Wave 1 gate check** — after all 4 Wave 1 agents complete:
1. Collect all 🔴 blocking findings from the 4 agents.
2. If any 🔴 findings exist:
   - Present them to the user in the consolidated report format (summary + blocking section only).
   - Ask: "Wave 1 found N blocking issue(s) against $WORKING_RELEASE. Fix these first, or continue the audit? (fix first / continue)"
   - If "fix first" → stop here. Run Step 3 (GitLab issue check) for the Wave 1 findings only, then run Step 1.5 (if not yet run) and the Step 4 gate check. Do not launch Wave 2.
   - If "continue" → proceed to Wave 2.
3. If no 🔴 findings → proceed to Wave 2 immediately (no prompt needed).

**Wave 2** (frontend + contracts):
- ux-review, broadcast-check, architect (full codebase mode), migration-check

**Wave 2 gate check** — after all 4 Wave 2 agents complete:
1. Collect all 🔴 blocking findings from Wave 2.
2. If any 🔴 findings exist:
   - Present them (along with any Wave 1 blockers) in the consolidated format.
   - Ask: "Wave 2 found N additional blocking issue(s) against $WORKING_RELEASE. Fix these first, or continue the audit? (fix first / continue)"
   - If "fix first" → stop here. Run Step 3 for all findings so far, then Step 1.5 (if not yet run) and Step 4. Do not launch Wave 3.
   - If "continue" → proceed to Wave 3.
3. If no 🔴 findings → proceed to Wave 3 immediately.

**Wave 3** (docs + ecosystem):
- api-docs, docs, dependency, enterprise-check, regression-check, test-scaffold (coverage audit mode — report only, no scaffold generation)

---

## Step 1.5 — Deferred security follow-ups (every audit type)

A security finding deferred during review is filed as an issue labeled `security::deferred`
**and assigned the target milestone** (see `docs/maintainers/security-deferred-label.md`).
Open ones in **any** milestone (the target, a later one, an already-closed one, or none)
are 🔴 blockers — the unfixed gap is in `main` and ships whichever milestone the issue sits
on (#1520; this widened the earlier target-milestone-plus-`None` scope) — **unless** they carry a valid, unexpired accepted-risk note. This is deliberately narrow:
plain `security` issues (tracking, hardening) are not checked here.

Step 1.5 runs for every audit type (in Step 1; on the early exits it is run from Step 4 or the
"resolve" stop, so it is never skipped). Only a `full` audit gates `/release` on it (Step 4). Its blockers feed the Step 2 "Blocking" count and are tagged
`(tracked in #N)`, so Step 3 does not re-file them. For targeted audits it is report-only
and does not start the one-time-gate flow.

```bash
bash "$(git rev-parse --show-toplevel)/scripts/check-security-deferred.sh"   # exit 1 = blocker(s) or check did not run
```

The query, the fail-closed handling and the per-issue verdict all live in that one script
(self-tested; `bash scripts/check-security-deferred.sh --self-test`), which `scripts/release.sh`
also runs immediately before tagging (#1520). It scans **every open `security::deferred` issue
in any milestone** and prints one `#N confidential=… milestone=… <verdict>` line per issue.

**Accepted-risk note format** (enforced by `scripts/security-deferred-verdict.sh`, self-tested in CI by the `security-deferred-verdict-selftest` member of `lint-selftests-alpine`; run `sh scripts/security-deferred-verdict.sh --self-test` after touching it) — one line, in the issue description or any non-system comment:

```
Accepted risk: accepted-by: @<maintainer>; reason: <why shipping is acceptable>; expires: YYYY-MM-DD
```

Fields appear in exactly this order, separated by `; `:
- `accepted-by` is `@` plus `[A-Za-z0-9_.-]+`.
- `reason` is non-blank and contains no `;`.
- `expires` is a real calendar date (month 1-12, valid day) and the last field on the line,
  so two `expires` fields never match.
- An `expires` date before today does not count (the issue is a 🔴 blocker again), and one more than 1 year out is rejected too (`expiry too far out`).

Any ONE valid line in the description or comments accepts the issue. The note is
**honor-system**: nothing verifies that `accepted-by` is a maintainer or that the commenter
is not the issue's filer, so the release owner must read each accepted note before
tagging; the output prints the note author, the `accepted-by` handle and the expiry for that purpose. Do not treat `ACCEPTED` as an enforced approval.

**Fails closed:** if `glab`/`jq` is missing, or any `glab` call exits nonzero or returns something other than a JSON array (401, 404, malformed output), the block prints a `🔴 ... could not run` line; report that as a 🔴 blocker, never as "0 issues". The final `checked N issue(s)` line distinguishes a clean zero from a check that did not run.

Report each `BLOCKER` as a 🔴 finding ("open deferred security follow-up #N without a valid
accepted-risk note") and each `ACCEPTED` as 🟢 with its expiry
date. **Confidentiality:** the maintainer token sees confidential issues. For
`confidential=true` issues, report only the issue number in anything that leaves the
session (MR text, public issue, docs); never quote the title or body.

---

## Step 2 — Consolidate findings

After all agents complete, before writing the report, **cross-reference every finding against GitLab issues in both `opened` and `closed` states**. A finding that matches a closed issue is not automatically new — it may be a regression, an already-decided design trade-off, or a won't-fix. Re-reporting it without that context wastes the user's time and erases the prior reasoning.

For each finding, run:
```bash
scripts/gl-issues.sh "search=<keyword>" state=all   # shows open vs closed, milestone, closed date
```

Annotate every finding in the report with one of these tags:
- `(tracked in #N)` — open issue already exists; do not re-file
- `(closed #N — <date>, <one-line close reason>)` — closed issue matches; user will classify in Step 3
- `(untracked)` — no open or closed match

Then produce a consolidated report using this format:

```
## Pre-Release Audit Report — <type> — <date> — targeting <WORKING_RELEASE>

### Summary
🔴 Blocking: N   🟡 Should-fix: N   🟢 Clean: N
Tracking: N tracked · N matched closed · N untracked
Cost: ~N tokens across N agents (estimated ~N before launch)

### 🔴 Blocking findings
(issues that must be resolved before the $WORKING_RELEASE tag is cut — each annotated with its tracking tag)

### 🟡 Should-fix findings
(issues that should be tracked against $WORKING_RELEASE but may slip to a patch release — each annotated with its tracking tag)

### 🟢 Clean areas
(agents that found no issues)
```

Severity guide (scoped to $WORKING_RELEASE):
- 🔴 **Blocking** — security vulnerability, data loss risk, broken public API contract being introduced in $WORKING_RELEASE, missing migration, or anything that would be painful/impossible to reverse once $WORKING_RELEASE ships
- 🟡 **Should-fix** — quality issue, stale doc, performance concern, or UX violation that is not release-blocking but should be tracked against $WORKING_RELEASE
- 🟢 **Clean** — no issues found by this agent

**Already-shipped public contracts** (introduced in a prior release) that cannot be changed without a major bump are not $WORKING_RELEASE issues — they are next-major-release issues. File them against the next open major milestone instead.

---

## Step 3 — GitLab issue check

After the report:

1. Query GitLab for **both open and closed** issues related to each 🔴 and 🟡 finding. A closed match often represents a prior decision (fixed, won't-fix, or deferred) — re-filing without context turns the audit into a whack-a-mole loop and erases prior reasoning.
   ```bash
   # Open and closed, merged and ranked by recency — use per finding keyword
   scripts/gl-issues.sh "search=<keyword>" state=all   # plain `glab issue list` output omits state
   ```
   Extract 2–3 keywords per finding (file path stem, endpoint, error class, security term) and run the search for each. For multi-faceted findings, run more than one query.

2. Classify each finding against the search results:
   - **Already tracked (open)** — an open issue already exists. Annotate the finding with the issue ID (`tracked in #N`) and skip issue creation. Do **not** open a duplicate.
   - **Previously closed (possible regression or re-opened question)** — a closed issue matches. Read the closed issue's description, final comment, and close reason. Present to the user:
     > Finding X matches closed issue #N ("<title>", closed <date>, resolution: <one-line summary of the close reason>). Options:
     > - **regression** — the problem recurred; reopen #N with a note
     > - **new instance** — same class of bug, different location; open a new issue that references #N
     > - **already decided** — the closed issue resolved this class of issue (e.g. explicit design decision); drop from the report
     
     Wait for the user's choice before taking action. Never silently re-file a finding that matches a closed issue.
   - **Untracked** — no open or closed match. Offer to create an issue (see step 3).

3. For untracked findings, offer to create issues:
   - 🔴 findings introduced in $WORKING_RELEASE → milestone: **$WORKING_RELEASE**, label: **$WORKING_RELEASE**, priority::P0
   - 🟡 findings against $WORKING_RELEASE → milestone: **$WORKING_RELEASE**, label: **$WORKING_RELEASE**
   - Already-shipped contract issues needing a major bump → milestone: **next open major milestone** (e.g. `2.0`), label: that major milestone
   - All findings go under the current working milestone unless they genuinely require a major bump to fix — **do not use generic labels like `post-1.0`**; always name the specific target milestone

4. Ask the user: "Create GitLab issues for the N untracked findings above? (y/n)"
   - If yes, create them using `glab issue create` with heredoc descriptions and `--milestone "$WORKING_RELEASE"` (or the next-major milestone for already-shipped contracts; `glab issue create --milestone` accepts a title or a global id). Cross-link any "new instance" findings to the closed issue they relate to.
   - If no, list the findings as a checklist the user can act on manually

---

## Step 4 — Gate check (full audit only)

If the audit type was `full`. (Step 1.5 runs for every audit type; only here, on a `full` audit, do its blockers gate `/release`. They count as 🔴 blocking findings below.)

- If any 🔴 blocking findings remain unresolved against $WORKING_RELEASE → **do not proceed to `/release`**. Tell the user: "Pre-release audit found N blocking issue(s) against $WORKING_RELEASE. Resolve these before running `/release`."
- If only 🟡 findings remain → advise the user to triage them, then they may proceed to `/release`
- If all findings are 🟢 → "Pre-release audit passed. You may proceed to `/release` for $WORKING_RELEASE."

---

## Step 5 — Tighten early-detection agents (full audit only, when blockers found)

If the audit type was `full` and any 🔴 or 🟡 findings were found, update the day-to-day agent definitions in `.claude/agents/` so those classes of issue are caught earlier — during normal feature development, not just at release time.

**How to do this:**

For each finding, identify which day-to-day agent *should* have caught it (e.g. a missing `select_related` belongs in `perf-check.md`; an IDOR belongs in `security-review.md`; a missing broadcast belongs in `broadcast-check.md`).

Then update that agent's `SKILL.md` or agent definition using these principles:

1. **Abstract to the class of problem, not the specific instance.** Do not add "check for missing select_related on CardSerializer.labels". Instead, add: "For every relation traversed in a serializer (ForeignKey, ManyToMany, reverse FK, source= with a dotted path), verify the calling view has a corresponding select_related/prefetch_related. Flag any relation that lacks it as a potential N+1." This catches the whole class, not just the one example.

2. **Add the check to the agent's trigger condition if applicable.** If a blocker was found in a context the agent is already supposed to cover (e.g. new viewset), add an explicit check instruction so it won't be missed again.

3. **Do not hardcode filenames or field names.** The agent should check patterns structurally (e.g. "any SerializerMethodField that calls .filter() or .all()") not by name (e.g. "check `labels` on `CardSerializer`").

4. **Add a "what to look for" principle, not a "look for this" rule.** Good: "Check whether every write path that modifies a board-scoped resource calls broadcast_board_event() — look for views that call .save(), .create(), .delete(), or bulk operations without a subsequent broadcast call." Bad: "Check that the card move endpoint calls broadcast."

After updating each affected agent file, list the changes made and which finding they address.

If no 🔴/🟡 findings were found, skip this step.

## Step 6 — Write and commit the audit snapshot (every audit type, last)

The report above lives only in this session. Make it survive it (#1355): write a dated snapshot to `docs/audits/` and commit it on a branch.

1. **Name it** `docs/audits/YYYY-MM-DD-prerelease-<scope>.md`, where the date is the day the audit ran and `<scope>` is the target release (`1-3-0`) for a `full` run, or the audit type (`security`) for a targeted one. The convention and the contents are in `docs/audits/index.md`.
2. **Write the contents `docs/audits/index.md` lists**: header (type, date, commit or tag audited, model), the findings with severity, the triage decision for each (fix now, milestone issue with its number, or accepted with the reason and who accepted it; record a finding as `undecided` until the user rules on it, and never fill in a decision the user has not made), the issues and MRs filed, and what the audit did not check. Reference code by path and symbol; do not paste it.
3. **Leave out every confidential finding.** A snapshot is public. A finding from a confidential issue (check the issue's `confidential` flag through the API, not its body), a vulnerability, a secret, or any `confidential=true` issue that Step 1.5 lists stays in its confidential issue; the snapshot may say only how many confidential issues were filed, as a count: no issue numbers. Also leave out persona-panel scores.
4. **Commit it on a branch in its own worktree, never on `main`**: `git fetch origin && git worktree add -b docs/audit-prerelease-<scope> ../visiban-wt/audit-prerelease-<scope> origin/main`, then work in that worktree, add the file, its row in `docs/audits/index.md` and the three redirect rules for it in `docs-site/public/_redirects` (`/next/audits/<name>/`, `/audits/<name>/`, `/v1.2/audits/<name>/`; copy the `audits` rules there, pointing at the new file; the docs-site test fails without them), commit, push, and open an MR. A docs-only MR needs no changelog fragment. Do not merge it.
5. **Report the branch and MR URL** at the end of the audit.

Skip this step only when the user says to; say so in the report.
