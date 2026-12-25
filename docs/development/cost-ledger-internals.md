# How cost comments are attributed and posted

Cost comments, per-session attribution, the reconciler and the checks that a comment exists.

**Why it matters:** read it when a comment is missing or a total looks wrong.

## The cost comments
<a id="the-cost-records"></a>

GitLab renders the bare ledger lines run together as one paragraph, so the readable table is an MR comment, `## Cost of this MR (#<issue>)`, with a per-family split (Haiku, Sonnet, Opus, Fable). The description carries no `## Cost` section. The same setting governs it: ledger on, an MR carries the lines and the comment; off, neither.

Work on an MR after its first comment is a further comment, never an edit:

- **Record 1** covers the session's work up to the moment `glab mr create` ran (the hook measures it then; macrodream/blueprint#387; when record 1 is posted by `--retry` instead, as after a [backgrounded create](cost-ledger.md#auto-post), the window ends when the retry runs), not the description's ledger lines, which are the go-ahead snapshot from `--measure`. Its heading has no record number.
- **Record K** (2, 3, ...) covers one later window: a fix round after the MR opened, or a re-measure. Its heading is `## Cost of this MR (#<issue>) — record K`, it states its window start and end, its figures come from the measuring scripts' own stdout for that window (not from the description), and it adds a running-total row across records 1..K.
- **The `## Gates` lines are the go-ahead snapshot.** `/kaizen` does not read them as an MR's cost (their orchestrator share overlaps other MRs of a wave); it sums the MR's windowed records instead ([What `/kaizen` reports](cost-ledger-reporting.md#kaizen)). `subagent-tokens:` from `## Gates` stays usable: it is per branch.
- **One record per window.** A re-run for the same window (same start and end) updates that window's record, which must be the latest; a different window posts a new one. An earlier record is never edited: record 1 is refused (exit 5) once a record 2 exists, and so is a window that matches any record but the latest.
- **A subagent that keeps working after a record is counted in the next one, once.** Each agent has its own watermark (the end of the last record that measured it), and the next record counts that agent only for usage after it (`--agent <id>@<since>`, below). This is the per-agent cut upstream's `macrodream/blueprint#385` asked for.
- **A window with no subagent** shows a **measured 0** for the Subagents row, only from the explicit `--no-agents`, given to both `subagent-tokens.py` (prints `subagent-tokens: 0`) and `est-cost.py` (prices the orchestrator alone). A forgotten `--agent` isn't a 0: without `--agent` and without `--no-agents` both exit 2, and the two together are a usage error. An orchestrator with no usage in the window still prints no line, so its cells stay `n/a`.

### Non-overlap: per-session state and attribution
<a id="non-overlap"></a>

macrodream/blueprint#387. An audit of 40 MRs found records that repeated the session's growing total, a window marker shared by every session and worktree, and subagents attached to whichever MR opened first.

The decision: **records do not overlap.** Each record claims only tokens no earlier record of the same session claimed, so summing every record a session posted gives that session's total. In a parallel wave the first MR to open carries the orchestrator spend interleaved up to that point, and the record's footnote says so.

- **State.** `${CLAUDE_CONFIG_DIR:-~/.claude}/mr-cost-state/<session-id>.json`, one file per session and not per repo.

    A session spans repos, so a record in one repo must advance the window every other repo's record starts from; the old per-repo files under `<git-common-dir>/mr-cost-state/` are never read.

    The content is `{"schema": 1, "orchestrator_until": "<UTC Z>", "agents": {"<agent-id>": "<UTC Z>"}}`, written atomically (a temp file in the same directory, then `os.replace`) after **every** successful post by `scripts/post-mr-cost.py`: `orchestrator_until` and the watermark of each agent that record measured (descendants too) move to the record's `until`. It is per session.

    - The legacy shared `mr-cost-last-until` marker is **never read**, not even as a fallback; delete it if you find one.
    - A state file that exists but doesn't validate posts nothing and says so, because guessing a window would double count.
    - A `mr-cost-state` directory that is a symlink resolving outside the config directory is refused the same way: nothing is posted and the message says "path escapes the config directory" (#2152); keep the real directory there, not a link.
- **A record with no `pending` entry that landed without the state moving (reconcile).** Records this version posts are settled by the write-ahead `pending` claim (below), which covers a landed post on any MR. Reconcile covers only a record with no pending entry: one posted by an older version of this code, or after the state file was lost.

    The next run of the hook (on an MR that already has a cost comment) or of `--retry` adopts such a record: it posts nothing and advances the state to the record's end, for the orchestrator and for the agents that record's window would have attributed.

    A record is adopted only if it is **this session's**, which is decided by its window **start**:

    - It is the token user's own record whose `Window: <since> to <until>` line starts exactly at the session's current `orchestrator_until` (a session with no state yet matches the session's first transcript entry), and whose end is not in the future.
    - A record another session posted on the same MR starts at that session's own watermark.
    - A record by another user is never read.
    - An older record with no `Window:` line has no start and is never adopted.

    In those cases the hook posts nothing and leaves the state alone, and `--retry` falls through to `--round`. It never moves a watermark backwards. Only expected failures (an unreadable state, a missing transcript) read as "nothing to adopt"; any other error is reported, not swallowed.
- **Windows.**
    - Orchestrator: from `orchestrator_until` to now (no state: from the session transcript's first entry).
    - Each agent: from its own watermark to now (none: from its first entry); a descendant is measured over its own watermark and goes with its top-level parent.
    - A watermark is an exclusive bound, so a response stamped exactly at the previous record's end is counted once.
    - The measuring scripts take this as `--agent <id>@<since>` (and `--agent-since <id>@<since>` for an agent that isn't named, such as a descendant) on `subagent-tokens.py` and `est-cost.py`.
- **Attribution of top-level agents to an MR.** A subagent transcript's `cwd` and `gitBranch` always show the session root and `main`, so they can't say which branch an agent worked on. Two things in the transcript can:
  1. **Where it acts** (strongest). The git worktree, and so the BRANCH, holding the majority of the agent's `Edit` / `Write` / `NotebookEdit` `file_path`s; else the one its Bash `cd <path>` and `git -C <path>` (not `show`, `diff` or `log`) calls target most, when one leads strictly (a read-only auditor `cd`s into what it audits).
      - When that home is known the agent counts for this MR if it is this MR's worktree and not otherwise, and its brief is ignored: a port agent's brief names the worktree it reads as well as the one it writes, so the brief can't tell them apart.
      - A path is resolved with `git worktree list --porcelain` for the hook's repo (the deepest listed worktree containing it): the agent counts for this MR only if that worktree's branch is the MR's source branch.
      - This is what keeps `/wave`'s workers, which run under `<main>/.claude/worktrees/agent-*` while the MR is opened from the main checkout, apart: a path there is a worker's branch, never the main checkout's, and one under `.claude/worktrees/` that git no longer lists is no home at all.
      - Only a path in no listed worktree (another repo's, or one already removed) falls back to the `*-wt/<issue>-<slug>` leaf.
      - Two worktrees written equally often are no home (a strict majority is required), so the `cd` rule decides, then the brief.
  2. **Its brief** (the text of its first `user` entry), when no home is known. It counts if it names this MR's source branch, branch leaf or worktree leaf (`<issue>-<slug>`); it is left for another record if it names another branch `(feat|fix|docs|chore)/<digits>-...` or another worktree path component `.../<issue>-<slug>`; a brief naming both this MR and another keeps this MR; an unnamed gate counts if it has usage after its watermark, so the first record to open claims it.

  `--agent` and pins override both. Briefs, paths and commands are untrusted text: they are classified and matched, never printed.
- **Subagents of other sessions (cross-session attribution, #2155, port of macrodream/blueprint#389).** An MR is often opened, or a `--round` run, from a different session than the one its implementer and gate agents ran in. Every measurement (the hook's record 1, `--round`'s record K, `--measure`) therefore also looks at the other sessions' subagents, under the same projects directory, and claims the ones that worked on this MR's branch:
  1. **Discovery is bounded by the branch's earliest commit or reflog entry.** The bound is a performance filter only (the home rule is what makes a claim correct), so it is conservative.

      It is the earliest of these, minus a 24-hour margin:

      - the author and committer times of every commit on the MR's source branch (`refs/heads/<branch>`, else `refs/remotes/origin/<branch>`) that is not on the default branch (`origin/HEAD`, else `main` or `master`, remote then local), the branch tip's when it has no commit of its own
      - the branch's reflog creation time, when there is one

      An ordinary rebase rewrites committer time but keeps author time, and a branch that is only on origin (after its worktree was removed, or in another clone) has no reflog, so each term covers a case the other misses; one rewrite they both miss is a known limit below.

      It is never the merge base: a branch that merged the default branch to refresh a stale base has a merge base newer than its implementer's work.

      Only another session's top-level agent transcripts modified at or after the bound are read. With no bound (no such ref, no default branch) nothing is scanned, and `--measure` says so.

      These are never read or claimed:

      - a session directory or transcript that is a symlink
      - a session directory that does not resolve inside the projects directory (the `scripts/_paths.py` `resolve_within` convention, #2152)
      - a session id found under two project slugs
      - an agent id that is also in the posting session's own directory or in two other sessions
  2. **Claimed by home only, never by brief.** Another session's agent counts only when its home (rule 1 above: where its `Edit`/`Write` calls land, else its `cd`/`git -C` targets) is this MR's source branch in this repo. An agent with no known home is left to its own session, where the brief rule still applies to it. An agent its own session pinned (`--pin`) to another branch is left out too.
  3. **Over its owner's watermarks.** It is measured only for usage after its watermark in its OWN session's state file (`mr-cost-state/<its session>.json`), and that watermark is what the post advances (descendants too); nothing about it goes in the posting session's state.

      Every lock a post needs is taken before it reads any state, in sorted session-id order, so two sessions that post at once and want each other's agents wait in line and never deadlock, and exactly one claims a shared agent's usage.

      The other sessions are found before the locks are taken; whether an agent has usage to claim is decided with them held. A session whose lock is not held (its lock path escapes the config directory, or its lock file is a symlink) is never claimed from.
  4. **Write-ahead, with the owner advanced first.** The posting session's `pending` claim gains `"foreign": {"<session>": {"<agent>": {"from": <watermark or null>, "to": <until>}}}`, and those watermarks are advanced in their owners' state files **before** the post, keeping the rest of those files (their own orchestrator watermark and their own `pending`). So while the post is in flight or unsettled, no other record, the owner's own included, can claim the same usage.

      | Claim is settled as | What happens |
      |---|---|
      | Posted | Nothing more |
      | Not posted | The claim is dropped first and then each owner's watermark goes back to `from`, but only if it still equals `to` |

      An agent named in its owner's own unsettled `pending` claim is left out (that claim may have landed), and an owner state that does not validate leaves all of that session's agents out. If an owner's state cannot be written, nothing is posted.
  5. **The orchestrator stays out.** Another session's orchestrator spend is session-wide, so it is never attributed to this MR. The record says how much of it is unclaimed, in one fixed-text line (see *What a record shows*).

  The session ids and the transcript text of other sessions are classified and counted, never printed: the comment shows only the numbers. One of them is the other session's unclaimed orchestrator total, which is session-wide: it can include that session's work in other repos, as one aggregate count.

  Discovery reads only regular files (never a symlink, FIFO or device), and re-resolves each session directory under the lock with the same rules.

  The measuring scripts take the other sessions as `--also-session <sid>` on `subagent-tokens.py` and `est-cost.py` (a session id, never a path; its directory must resolve inside the projects directory), and `cost-table.py` takes the counts as `--other-sessions S:A:T` (three integers).
- **Empty rows.** Claude Code writes `<synthetic>` assistant entries with all-zero usage on an interrupt or an error. The parser drops any response whose four usage values are all zero and counts it in the `empty` figure on stderr, so no `model unknown 0` split line exists and the **Haiku**, **Fable** and **Other** columns appear only when a model of that family (Other: outside Haiku, Sonnet, Opus and Fable) used tokens.
- **The golden fixture.** `scripts/tests/cost-ledger-golden/` is one synthetic session replayed through the real hook, `--round`, the state files and `cost-table.py` with a fake `glab` and a temp git dir.

    The session holds:

    - an orchestrator
    - an agent with a nested descendant
    - an agent for another branch that started before the first MR opened
    - an unnamed gate
    - a zero-usage row
    - an agent resumed after its record

    `expected.json` pins each record's totals and rows and that the three records add up to the session's usage with nothing claimed twice.

    Its `sessions/` sub-fixture is two sessions on one branch (macrodream/blueprint#389):

    - The MR is opened from the first, its implementer ran in the second and edits the MR's worktree.
    - The second also has an agent for another branch and one with no home.
    - A third session older than the branch edited the same path.
    - The branch merges main after the second session's last write, so its merge base is newer than that work.
    - An origin-only branch rebased after a worker's last write is still bounded by its author time.

    For it, `expected.json` pins these:

    - the implementer is claimed once, in the first session's record 1, over the second session's watermark
    - the two sessions' records add up to both sessions' usage
    - the two sessions posting on one MR at once finish and claim the shared agent once
    - the write-ahead claim's advance and rollback of the other session's watermarks

    `python3 scripts/post-mr-cost.py --self-test` runs it. The directory is copied byte for byte into the other repos that carry this harness (check with `diff -r`), so it names no repo-specific path or issue.

### Concurrency and known limits

- **One post at a time per session.** The state (and the pins) are a read, a post and a write.
    - An exclusive `flock` on `mr-cost-state/<session-id>.lock` is held from reading the watermark through writing it, by the hook, `--round`, `--retry`, reconcile and `--pin`, so two MRs opened at once in one session claim consecutive windows instead of the same one, and neither drops the other's agent watermarks.
    - A post that may claim other sessions' subagents also holds their locks, all taken up front in sorted session-id order (the posting session's included).
    - Settling a dropped claim that names a session whose lock is not held tries it without waiting; if it is busy, nothing is posted and the next run settles it.
    - No locking on a platform without `fcntl`, or when the state directory escapes the config directory, which the state read and write then refuse; the writes stay atomic.
- **A post that lands while its state write does not (the write-ahead `pending` claim).** Before a post, inside the lock, the state file gets `"pending": {"mr", "project", "since", "until", "agents"}` (plus `"foreign"` when it claims other sessions' subagents, above) beside the unchanged watermarks; after a confirmed post the watermarks move to those values and `pending` is removed.

    If the POST landed but the commit did not (cost-table exited non-zero after it, a kill, a timeout), the next run of the hook, `--round`, `--retry`, `--measure` or `--pin`, on ANY MR, settles it first by reading the pending MR's notes:

    | What the notes show | Result |
    |---|---|
    | A record by the token user with exactly that `Window: S to U` | It was posted, so the claim is committed |
    | None, with the notes read | It was not posted, so the claim is dropped and the window is claimed again exactly once |
    | Notes can't be read | The post is refused (and the `--retry` command printed), never a guess |

    A malformed state or pending entry is reported with the state file's path and the reason, and the fix is to inspect or remove that file, not to retry.

    `--measure` commits or drops a pending entry but never posts, and `--pin` is written even when the entry can't be settled.

    Reconcile stays for a record with no `pending` entry, one posted by an older version of this code or after the state file was lost, where only the window-start rule can tie it to this session.
- **Known limit: agents that write in a detached-HEAD worktree, or in the main checkout while it is on the default branch, belong to no MR.** Their home is a worktree with no branch, or a branch no MR has as its source, so they are excluded from every record. Run such work in a branch's own worktree.
- **Known limit: a record edited after it was posted can be claimed twice.** A pending claim is settled by matching the record's `Window: S to U` line. If someone edits the comment so it no longer parses, or changes its window, the claim is read as absent, dropped, and the window is claimed again.
- **Known limit: a `glab` child that outlives `cost-table.py`'s 300 s timeout.** If it lands its POST after the pending claim was settled as absent (dropped), that window is claimed again and the record exists twice.
- **Known limit: an agent attributed to a branch that never gets an MR is never claimed.** Attribution sends an agent's tokens to the MR of the branch it works on. If that branch is abandoned, no record ever includes the agent.

    Nothing double counts, but those tokens are in no record. `--agent <id>` on a `--round` for another MR of the same session counts them there by hand. (An MR opened from another session than the agent's is no longer a gap: that MR's record claims the agent by its home, #2155.)
- **Known limit: another session's orchestrator is in none of this MR's records.** Its spend is session-wide, so a record never attributes it; it is claimed only by that session's own records, on whatever MR that session posts next, and is in no record if it never posts one. The record's `Other sessions:` line gives how many of its tokens were unclaimed when it posted.
- **Known limit: another session's agent with no home, or an older one.** A cross-session claim needs the agent's home (an agent with no `Edit`/`Write` majority in one worktree and no `cd`/`git -C` target that leads strictly, such as one that only used `Read` and `Grep`, has none) and a transcript modified at or after the discovery bound (the branch's earliest commit or reflog time, less a day). An agent that misses either is left to its own session's records, where the brief rule can still attribute it.
- **Known limit: an origin-only branch whose author dates were reset.** A branch with no local ref (so no reflog) that was rewritten with its author dates reset (`rebase --ignore-date` or `--reset-author-date`, `commit --amend --reset-author`, a `reset --soft` squash) has every commit dated at the rewrite, so the discovery bound is the rewrite time less a day.

    Another session's worker whose transcript was last written more than a day before that rewrite is not read, and so not claimed. A local branch is safe: its reflog's creation entry survives the rewrite.
- **Known limit: another session's agent whose worktree is gone or moved on.** A home is resolved against the worktree list as it is when the record is posted (`git worktree list`), not as it was when the agent worked. An agent that edited in the main checkout while the main checkout was on the branch now reads as the main checkout's current branch (`main`), and one that worked in a `.claude/worktrees/agent-*` worktree that has since been removed has no home. Neither is claimed by another session's record.
- **Known limit: a cross-session claim dropped after its owner moved on.** If a post that claimed another session's agents is settled as not posted after that session's own record already claimed past it, the watermark is not rolled back (that would count the owner's record twice), so the claimed stretch is in no record. An undercount, never a double count.
- **Known limit: lost session state lets the next fresh-MR record re-count tokens, and the readers can't detect it.** If the per-session state file is lost, the next record on a new MR starts the window at the session's first entry and counts tokens an earlier record already claimed. Each record still parses, its window is valid and its numbering is consecutive, so neither `/kaizen` nor any other reader can tell. macrodream/blueprint#391 tracks it upstream.
- **Known limit: the MR author is trusted.** An MR author (including a fork contributor) can post a `## Cost of this MR` note on their own MR that `/kaizen` sums, or that excludes the MR. The impact is limited to the `/kaizen` cost means, and the author can already edit the description.
- **Known limit: partial time overlaps are summed.** A record edited or re-posted by hand with a different window (not an identical start and end, and not a duplicate K) is summed twice. The hook's pending claim and `--retry` re-post the same window, so only a manual edit or re-post does this.
- **Known limit: a session's first record includes the work done before its MR's issue.** Its orchestrator row starts at the session's first entry, and says so.

### One repo per hook, and explicit projects

The hook runs in the **session's** directory, which can be a different repo from the one an MR was opened on (a worktree of another project, or `glab mr create -R`). Reading the MR by iid in the wrong repo would post a cost record on an unrelated MR.

So the hook parses the project path from the printed MR URL (`https://<host>/<namespace/project>/-/merge_requests/<n>`) and posts only when it equals the project of the repo it runs in (its `origin` remote); otherwise it posts nothing and prints `python3 scripts/post-mr-cost.py --retry --mr <n> --session <sid>` to run in the right checkout.

Every `glab api` call also names its project explicitly (`projects/<url-encoded path>/...`, and `cost-table.py --project`), so nothing resolves `:id` against whichever repo the process happens to run in. The golden fixture's fake `glab` rejects `:id` and any other project, and one step replays a `glab mr create` printed for another project.

### The reconciler: `--sweep`
<a id="reconciler"></a>

Ported from macrodream/blueprint#500 (#3152). The transcript survives on its machine after the session ends, so a record the hook missed is not lost: the sweep is what retries, and it is the guarantee.

**Commits carry their session.** `scripts/setup-hooks.sh` installs a managed `prepare-commit-msg` git hook that runs `scripts/prepare-commit-msg.sh`. Being a git hook, it fires wherever git runs (the CLI, Desktop, Remote Control, subagents in worktrees), and it adds two trailers when `$CLAUDE_CODE_SESSION_ID` is set and `scripts/cost-ledger enabled` says on:

```
Claude-Session: <session id>
Claude-Host: <opaque host id>
```

It never adds a trailer that is already there (an amend, a rebase or a cherry-pick keeps the first session), never touches the merge and squash messages git generates, and never fails a commit.

`Claude-Host` is never the hostname: this repo is public, so a hostname in a trailer would publish machine names. It is the 8-hex id `scripts/cost-ledger host-id` prints, made once with `secrets` and kept in `${CLAUDE_CONFIG_DIR:-~/.claude}/mr-cost-host-id` (mode 0600). `scripts/wt new` installs any missing managed hook, and `scripts/setup-hooks.sh --check` names a clone without `prepare-commit-msg`.

**What `post-mr-cost.py --sweep [--since 14d] [--dry-run]` does,** for the `origin` project of the checkout it runs in:

1. Lists the token user's MRs that may need a record: open, plus merged or closed within `--since`, newest created first, so MRs whose transcripts are on another machine cannot spend the hard timeout before a recent local one is reached.
    - When the session that created an MR also created older MRs in the list, those are posted first: each record 1 ends at its own MR's `created_at`, so the newer record must not claim the older one's window.
    - It skips an MR that already has a `## Cost of this MR` note by the token user or the MR's author, or carries `cost-ledger: off`.
    - A merged or closed MR found with a record is remembered in `${CLAUDE_CONFIG_DIR:-~/.claude}/mr-cost-sweep-cache.json`, so its notes are not read again.
2. Finds the creating session **exactly**: the local transcript whose Bash `glab mr create` tool result printed this MR's URL on exactly this project (`visiban/visiban`, never `visiban/visiban-www`), or whose backgrounded create is followed by the `--retry` command or the task-output result described under [Backgrounded create](cost-ledger.md#auto-post).
    - A URL anywhere else (a `glab mr view`, a brief, an Agent result) is not a create.
    - The sessions named by the MR's `Claude-Session` trailers (from `merge_requests/:iid/commits`, which survives a squash merge) are read first; then this repo's local transcript directories: the main checkout's, `scripts/wt` worktrees beside it (`visiban-wt/*`, torn down or not) and Claude Code worktrees inside it, never a sibling repo that only shares the path prefix (`visiban-www`, `visiban-enterprise`).
    - Each transcript is read once per sweep.
    - Two matching sessions with no trailer to choose between them (a resumed transcript repeats its history) post nothing rather than guess.
3. **The window ends at the MR's `created_at`, never at now.** A sweep hours later must not fold the session's later work into this MR. The start is the session's unclaimed watermark, through the same per-session state, `pending` claim, locks and `already_commented()` re-read inside the lock as the hook (see *Non-overlap* and *Concurrency*), so the hook firing late, a `--round`, or another machine's sweep cannot claim the same window twice.
4. **Window already claimed:** when the session's state is already past `created_at` (an earlier record of the session, on another MR, measured through it), it posts a **pointer record**: record 1 with no figures, `Counted in !N record K, window S to U`, naming the record that holds the tokens (from the session's `mr-cost-state/<session-id>.records.json`, where every landed record notes its window, including one a killed post left behind that a later run settled or reconciled; when that file does not name it, it says so).
5. **No local transcript:** it posts nothing and prints one line naming the MR and the `Claude-Host` ids in its commits, so you know which machine to sweep from. When a `Claude-Session` trailer names a session whose transcript is here but shows no create (its output went to a file or a pipe), the line says `session <sid> is local but shows no create for !N` and prints the `--retry` command to run by hand.
6. Every record it posts carries `- Posted by: sweep (host <id>).` just above its footer. `/kaizen` counts these as hook misses (`scripts/kaizen_gate_ledger.py` `hook_miss_line`) and prints "Hook misses: N of M MRs with a record got it from the sweep" in the cost section.

It is safe to run concurrently from any number of sessions and machines: per-session locks, `already_commented()` re-checked inside the lock, and one record per window. The self-test runs two sweeps at once in threads and asserts exactly one record.

**When it runs.**

- **`SessionStart` and `SessionEnd`** run `.claude/hooks/cost-sweep.sh`, which starts `post-mr-cost.py --sweep --background` detached and returns at once (stdin and stdout closed, so the session is never delayed, even when `glab` hangs). The launcher skips when this project was swept in the last 15 minutes (a stamp in `${CLAUDE_CONFIG_DIR:-~/.claude}/mr-cost-sweep/`), then starts the sweep in its own session under a hard timeout (`$COST_SWEEP_TIMEOUT`, default 300 s) that kills it and any `glab` it started. Its output goes to `<git-common-dir>/mr-cost-sweep.log`, beside `mr-cost-hook.log`, rotated the same way.
- **By hand:** `scripts/cost-ledger sweep [--since 30d] [--dry-run]`. Run it once on each machine used for this repo to backfill records missed so far. `--retry --mr <iid> --session <sid>` stays the manual form for one MR when you know the session (its window ends at now, not at `created_at`).

**Gaps are reported, not discovered by asking.** The scheduled CI job `cost-record-gaps` (`scripts/cost-record-gaps.py`) lists each MR older than 2 hours with no record by its author: `!iid`, its state, and the `Claude-Host` ids from its commits. It is report-only (`allow_failure`, never blocking) because CI holds no transcripts and cannot post a record.

It reads this public project anonymously through `scripts/lib/forge_http.py`, the shared HTTP helper for API calls, and sends `COST_RECORD_GAPS_TOKEN` only when that variable is set. On an MR that touches the script it runs its fixture self-test only.

**Limits.**

- The sweep posts record 1 only; later sessions on an MR (fix rounds) are still `--round`'s.
- An MR built from sessions on two machines gets one record per machine.
- A create whose output went to a file or a pipe needs `--retry` by hand.
- A `--round` after a pointer record posts record 2 as usual: the pointer counts as a record with zero figures, so it keeps its number but is left out of the window checks, the gaps and the running-total sum, and `cost-table.py --next-since` prints the end it names.

### Running it

`scripts/post-mr-cost.py` is the only code that measures and posts a record; a person or a skill never runs the three measuring scripts by hand, and nothing writes a window marker.

- **Record 1: the hook.** `.claude/hooks/post-mr-cost.sh` runs it as a `PostToolUse(Bash)` hook after a `glab mr create` that printed an MR URL (timeout 300). It posts nothing when the ledger is off, the MR description carries `cost-ledger: off`, or a `## Cost of this MR` comment already exists; otherwise it measures the session's next window, posts record 1 through `scripts/cost-table.py`, and advances the state. Every outcome of a `glab mr create` is one line in `<git-common-dir>/mr-cost-hook.log`.
- **The go-ahead snapshot: `--measure`.** `python3 scripts/post-mr-cost.py --measure` prints the `subagent-tokens:`, `orchestrator-tokens:` and `est-cost-usd:` lines for the window the next record would cover, for the MR description's `## Gates` section. It never posts and never moves a watermark, so the hook still claims the same tokens at `glab mr create`; its only state writes are the pins (`--pin`) and settling a pending claim from an earlier post (committing it if the record landed, dropping it if not). It attributes by the current branch and worktree.
- **Record K: `--round`.** `python3 scripts/post-mr-cost.py --round --mr <iid>` after the push of a fix round (`/fix-mr` does this).

    It posts `## Cost of this MR (#N) — record K` with the window that session has not yet claimed, whatever other sessions posted on the MR (the MR must already carry a readable record, the `cost-table.py --next-since` value), a running total across records, and advances the state.

    A window with **no orchestrator usage** posts nothing, even when subagents have usage in it (#2601): such a record would have no orchestrator row to price, its own total would read `n/a`, and so would the running total of every later record. `--round` (and `--retry` when it would post record K) then:

    - prints one line, `cost record: none (no orchestrator usage in the window to measure; usage stays unclaimed for the next record)`
    - exits 0
    - moves nothing: no watermark, no agent watermark, no `pending` claim, and no other session's watermark (the check runs before the write-ahead claim)

    The window's subagent usage, this session's and other sessions', is counted by the next record that has orchestrator usage.

    The rule is that record K never posts without an `orchestrator-tokens:` line, so it holds for any failure of that measurement while subagents have usage (an unreadable transcript, a same-second re-run whose window is empty, the ledger turned off mid-run): the same no-post path, with its own fixed line, `cost record: none (the orchestrator window could not be measured; usage stays unclaimed for the next record)`.

    A missing transcript or a window with nothing measurable is caught earlier, while the window is planned, and keeps its own `Record skipped` message. An empty re-run (no new usage anywhere) also prints `cost record: none (...)`. Record 1 posts either way (#2286); see *An empty orchestrator window on record 1* below for what it shows.
- **An empty orchestrator window on record 1 (#2810).** One session that opens two MRs seconds apart gives the second MR's record 1 a window with subagent usage and no orchestrator usage (!2196: 3 s; !2199: 13 s). Record 1 still posts, and what it shows depends on whether the orchestrator window was measured.

    **Measured and empty:** `orchestrator-tokens.py` prints no `orchestrator-tokens:` line (it never writes a measured 0) but states `orchestrator-tokens: none in the window` on stderr, which reaches `cost-table.py` in the split; `est-cost.py` prices the subagents alone. The record then shows:

    - the Subagents row priced
    - the Orchestrator row reading `none in the window` in its total cells (`none used` per family)
    - a note that says why
    - the Total row as the subagents' figure, so a later record's running total adds it like any other

    **Not measured** (an unreadable, zero-byte or unparseable transcript with no usage in the window, a usage error, the ledger turned off mid-run): nothing states `none in the window`, so:

    - The Orchestrator row stays `n/a` and the Total tokens cell reads `n/a (needs both ...)`, never a 0.
    - When `est-cost.py` could still price the subagents, the Total est. cost cell is their figure marked partial (`N+ USD`).
    - Whenever there is a `+` and no `orchestrator-tokens:` line a note says the orchestrator was not measured (naming the excluded models as a second cause when the line has an `excludes` tail).

    The statement counts only with no `orchestrator-tokens:` ledger line and no orchestrator usage in the split: a measured orchestrator always wins. Splitting or flagging the orchestrator spend the two MRs share is #2286.
- **`--agent <id>`** (repeatable, `--round` and `--measure`): name exact agents (the `agentId:` of the Agent tool result) instead of auto-attribution; a named agent is always counted if it has usage in the window.
- **`--measure --agent <id>` without `--pin`** applies to that run only and prints a one-line stderr warning: record 1 (the hook) won't attribute those agents unless they are pinned.
- **`--measure --agent <id> --pin`:** run it in the branch's own worktree. It also records those agents as belonging to this branch, in `${CLAUDE_CONFIG_DIR:-~/.claude}/mr-cost-state/<session-id>.pins.json`.
    - The content is `{"schema": 1, "branches": {"<project>:<branch>": ["<agent-id>"]}}`, the project being the `origin` project as above, so one branch name in two repos can't collide; it is written atomically and kept apart from the state file.
    - The hook (record 1) and `--round` (record K) read it, so an agent whose brief names no branch is attributed to the same MR in the snapshot and in the records, and is left out of every other branch's record.
    - It refuses (exit 2) to pin to the default branch (`main`, or whatever `origin/HEAD` names): no MR has that source branch, so the agent would be left out of every real branch's record and its tokens never claimed.
- **Record 1 when the hook missed: `--sweep`** (see [The reconciler](#reconciler)): started detached by the `SessionStart` and `SessionEnd` hooks, or by hand as `scripts/cost-ledger sweep`.
- **`--retry --mr <iid> --session <sid>`:** the manual form of the sweep for one MR, and what a fail-soft message tells you to run (it prints the session id, or `<session-id>` when none was usable, and the literal `<iid>` when no MR number was known), in the checkout of the MR's project. It posts record 1 when the MR has no cost comment yet (the hook's work), otherwise the next record (`--round`'s), and advances the state like any other post.
- **`cost-table.py` is reference only.** It renders and reads records (`--comment`, `--next-since`) and is called by `post-mr-cost.py`; don't run it by hand to post a record, since a record posted that way doesn't advance the session state and the next record would count the same tokens again. `--self-test` covers each mode with a fake `glab api`.
- **File arguments** of `cost-table.py` (`--file`, `--ledger`, `--split`) must resolve under the checkout, the current directory, the system temp directory or the clone's git common dir. The measuring scripts' path arguments (`--projects-dir`, a transcript, `--prices`) must resolve under the same roots or `~/.claude` / `$CLAUDE_CONFIG_DIR` (#1377).

Exit codes of `cost-table.py`: **0** rendered (printed or posted); **1** no `## Gates` section; **2** usage, an unreadable file, or a file outside the allowed directories; **3** the ledger is off or unreadable, or the lines carry `cost-ledger: off`, so no record and no API call; **4** the notes or the token's user couldn't be read or written; **5** refused, the window belongs to an earlier record.

### What a record shows

- **One column pair per family.** A tokens and an estimated-cost column per model family, for subagents and for the orchestrator, plus the ledger lines' totals.
    - The family is read from the model ID (`haiku`, `sonnet`, `opus` or `fable` in it), so a new generation needs a price row but no new column.
    - The columns are in the fixed order, smallest tier first: Haiku, Sonnet, Opus, Fable, Other.
    - Sonnet and Opus are always shown; Haiku, Fable and Other appear only when a model of that family used tokens in this record or a prior one (a prior record without the column counts as 0 in the running total, and records posted with the older Sonnet / Opus, Sonnet / Opus / Other or Sonnet / Opus / Fable headers still parse).
    - `Other` is reserved for a model id with no family, and a note names the id.
    - A `- Models by column:` note names the exact id(s) that landed in each column (both `claude-fable-5-1` and `claude-fable-5-2` under Fable).
    - The per-model figures come only from the exact `model` lines the measuring scripts print on stderr (`subagent-tokens: model <id> <N>`, `orchestrator-tokens: model <id> <N>`, `est-cost: subagent|orchestrator model <id> <USD> USD`); `--split <file>` is those stderr streams concatenated, and no other line in it is read.
- **A model with no price row** blanks only its own dollar cells: its family shows `n/a`, or `X+ USD` when a priced model shares the family, the Total est. cost cell reads `N+ USD`, and a note names the model (`+` marks a lower bound; it carries into the running total). The split's `est-cost: model <id> has no row in the price table; excluded from the estimate` line is what adds that note.

    **Re-rendering a posted record in place from a corrected price table was considered and rejected** (trueppm#5059, ported in #2369): a record is an immutable claim on the session's watermarks, so an in-place rewrite would need its own audit trail and would let a later price edit change history. The repair is the price row for the next window, or `cost-table.py --comment --file ... --since --until --split` for a one-off hand-posted correction.
- **`/wave` checks the price row before it spawns.** It resolves the id each chosen model alias actually runs as and confirms that id has a row in `.claude/model-prices.json` on the default branch, because the cost hook prices from there. `wave/SKILL.md` names models by family, never by id, and `est-cost.py --self-test` fails if an id in it has no row.
- **n/a, never 0.** A model with no estimate, a missing, doubled or malformed ledger line, or no window end shows `n/a` with a fixed reason; it never echoes the line's text. A family a side didn't use shows `none used`.

    **No per-model split at all** (no split file, or neither side has a family) renders a compact two-column `Tokens | Est. cost` table, not a per-family table of `n/a` cells: the Subagents and Orchestrator rows show their tokens and a `-` for cost (a measured 0 shows `0.00 USD`), and the Total row is the record; it parses and numbers like any other.

    If a side's split doesn't sum to its ledger line, the record says so; the line is the record. The Total tokens cell is `n/a` unless both token lines are present, or the orchestrator was measured and empty (`none in the window`, #2810; see *An empty orchestrator window on record 1*).
- **States** the window, always its actual start and end (record 1 posted by the hook or `--retry` states `Window: S to U.`; the older `Window end: X.` form, which assumed the go-ahead, still parses). It also states:
    - On a session's first record only, that the orchestrator row starts at the session's start and includes work done before this MR's issue.
    - When the Subagents row includes other sessions' subagents (#2155), one line: "Other sessions: the Subagents row includes \<A\> subagent(s) from \<S\> other session(s), counted because they worked in this MR's worktree. Those sessions' orchestrator spend is not in this record: \<T\> tokens of it are in no record yet." (numbers only, no session id).

        The window sentence then says the record counts the session's work in the window "plus other sessions' subagents' work on this branch since their own previous record, which can be from before the window" instead of "counts only".
    - That the cost is a list-price estimate from `.claude/model-prices.json` with its price date.
    - The non-overlap sentence: "Records do not overlap: the orchestrator row is this session's spend since its previous cost record, across every branch it worked, and each subagent is counted only for usage after its previous record. Records add up across sessions; nothing is counted twice."

        (Comments posted before #2155 end it with "Records from one session add up to its total." and still parse.) (Comments posted before macrodream/blueprint#387 carry the older "must not be added" sentence and still parse.)
    - On a record K, each stretch this MR has no record for; the work in such a stretch is in another MR's record from the same session, or in none.

### Checks that the comment exists
<a id="checks-that-the-comment-exists"></a>

The check is `python3 scripts/cost-table.py --next-since --mr <iid>`: it reads only the token user's own records.

| Exit | Meaning |
|---|---|
| 0 | A record with a window end exists |
| 1 | No such record (none, one that doesn't parse, or one with no window end) |
| 2 | Usage |
| 3 | The ledger is off, so nothing is expected |
| 4 | The notes couldn't be read, which is unknown, never missing |

- **`/wave` Step 6** doesn't post record 1: the hook does. It checks that the comment exists and, if it doesn't, says so in the Step 7 report (`mr-cost-hook.log` says why); it never posts one by hand.
- **`/mr` Step 4** runs it only for a hand-run `/mr` (a person typing it), when `scripts/cost-ledger enabled` exits 0 and the description carries measured cost lines (`subagent-tokens:`, `orchestrator-tokens:` or `est-cost-usd:`). It checks and reports; it doesn't post, because the hook posts record 1 when `glab mr create` runs. When an agent opens the MR under `/wave`, the implementer skips this check and Step 6 owns it.
- **`/fix-mr`** posts a record K for its pass when the MR already has record 1 and the ledger is on; it runs no existence check, because there is nothing to create without a record 1.
- **Exempt:** ledger off, a description with `cost-ledger: off`, or a plain `/mr` with no cost lines. No comment is expected, and its absence isn't a gap.

A CI lint of descriptions is out of scope here (#2131).

### Reading earlier records back

Earlier records are MR notes, which anyone who can comment can write, so the running total is built only from notes that pass every check:

- **Authored by the token's own user** (`glab api user`). A note with the heading by anyone else is counted ("N note(s) with this heading by another user were not read") and never read, numbered from or edited.
- **The generated heading** as the first line and **the generated footer** as the last.
- **At most 32 KB,** ASCII apart from the heading's dash, exactly one header row, one **Total** row and one window line, every Total cell a bold figure of a fixed shape (`1,234`, `0.40 USD`) or `n/a (...)`, and valid UTC times.

A failed check never becomes 0 or a guess: the running-total row reads `n/a` and the record states why, from a fixed list:

- an earlier record didn't parse
- this user's earlier records aren't exactly records 1 to K-1
- an earlier record states no window end

Windows that overlap in time aren't on the list: records are non-overlapping in tokens, not in time (each claims what no earlier record of its own session claimed), so two sessions' records on one MR may cover the same hours and the running total simply sums them. A time gap between windows isn't on the list either: the total still adds up and the record states the uncovered stretch.

No note text is echoed in any message or record, so a hostile note can't put text into the comment this script posts with your token.

- **It never overwrites a note it can't identify.** Record 1 is updated only when this user has exactly one, and it parses (otherwise exit 5). Two notes with the latest record number are both left alone.
- **It reads at most 2,000 notes** and exits 4 on an MR with more, so a flood of comments stops the records rather than skewing them.
- **Run one cost post per MR at a time.** Two sessions posting at once can both take the same number; the next record then reads `n/a`.
- **`glab api` paths** are built only from constants and integers (the iid, a note id, a page number), and the JSON body goes through stdin.

### An example

A record 2 for an MR whose window used 1,500 Sonnet tokens (the self-test's case; the per-side rows are elided):

```markdown
## Cost of this MR (#383) — record 2

| | Sonnet tokens | Sonnet est. cost | Opus tokens | Opus est. cost | Total tokens | Est. cost |
|---|---|---|---|---|---|---|
| ... | ... |
| **Total** | **1,500** | **0.40 USD** | **0** | **0.00 USD** | **1,500** | **0.40 USD** |
| **Running total, records 1-2** | **11,560,862** | **3.50 USD** | **0** | **0.00 USD** | **11,560,862** | **3.50 USD** |

- Window: 2026-11-04T15:38:24Z to 2026-11-04T17:00:00Z. This record counts only the work in this window; the running-total row adds the earlier records.
- Running total: the last row, records 1-2.
```

The amount is written `1.57 USD`, not with a dollar sign, so GitLab never reads a pair of `$` as inline math.
