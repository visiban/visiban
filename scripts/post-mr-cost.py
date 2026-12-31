#!/usr/bin/env python3
"""scripts/post-mr-cost.py - the only code that measures and posts an MR's `## Cost of this MR` record.

Why this exists. The cost comment used to appear only when an agent followed the /wave prose, and
the records it posted overlapped: every MR of one session repeated the session's growing total
(macrodream/blueprint#387). This script owns the whole measure-and-post path so that the records of
one session add up to that session's spend, with no token counted in two of them.

Three entry points, one measuring path:
  hook      PostToolUse(Bash) in .claude/settings.json, reads the hook JSON on stdin. Only when the
            command was a `glab mr create` that printed an MR URL: posts record 1.
  --round   `post-mr-cost.py --round --mr <iid>`: posts record K (K >= 2) for work done after the MR
            opened (/fix-mr calls it after its push). A window with no orchestrator usage posts
            nothing, claims nothing and prints `cost record: none (<reason>)` (#2601).
  --measure `post-mr-cost.py --measure`: prints the `## Gates` ledger lines (`subagent-tokens:`,
            `orchestrator-tokens:`, `est-cost-usd:`) for the same window, posts nothing and advances
            nothing. /wave's go-ahead snapshot uses it.
`--agent <id>` (repeatable; --round and --measure) names exact agents instead of auto-attribution.
`--measure --agent <id> --pin` also records them for the current branch in a per-session pins file,
which the hook and --round read, and which leaves those agents out of every other branch's record.
`--retry --mr <iid>` is what the fail-soft messages print: record 1 if the MR has no cost comment,
else the next record.
  --sweep   `post-mr-cost.py --sweep [--since 14d] [--dry-run]` (#3152): the reconciler. Posts
            record 1 on this project's MRs with none, from the creating session's local transcript (found by
            its `glab mr create` result, Claude-Session commit trailers first), window ending at the MR's
            created_at, or a pointer record when that window is already claimed. `--background` (the
            SessionStart/SessionEnd hook) starts it detached, rate-limited, under a hard timeout.

The window of a record (non-overlap). Per-session state lives at
`${CLAUDE_CONFIG_DIR:-~/.claude}/mr-cost-state/<session-id>.json` (one file per session, next to the
transcripts, NOT per repo: a session spans repos):
    {"schema": 1, "orchestrator_until": "<UTC Z>", "agents": {"<agent-id>": "<UTC Z>"}}
written atomically (a temp file in the same directory, then os.replace) and advanced after EVERY
successful post to the record's `until`, for the orchestrator and for each agent the record
measured. A record then claims only what no earlier record of the session claimed:
  orchestrator   [orchestrator_until, now]; with no state, from the session transcript's first entry
  each agent     [that agent's watermark, now]; with none, from the agent's own first entry
A watermark is an exclusive lower bound (one microsecond past the stored second), so a response
stamped exactly at the previous record's end is counted once. The state is per session because a
session never shares a window with another one; the legacy shared `mr-cost-last-until` marker is
never read, not even as a fallback, since reading it brings the shared-marker overlap back. A state
file that exists but cannot be read posts nothing and says so: guessing a window would double count.
Every post is bracketed by a write-ahead `pending` claim in the state file (written before the post, committed
after it); a post that landed without its commit is settled against the MR's notes by the next run on any MR
(resolve_pending), and one that cannot be settled refuses to post. reconcile() remains for a record with no
pending entry (an older version, or a lost state file).
A POST that landed while the hook was killed (or while cost-table failed on the response) leaves the
record on the MR and the state behind it: the next run of the hook, or of `--retry`, finds that record,
takes the token user's own latest end that is not in the future, and advances the state to it
(reconcile()), so the tokens are not claimed twice. A failed post never advances the state.

Which top-level subagents belong to an MR (attribution). A subagent transcript records the session
root as its cwd and `main` as its branch, so neither can attribute it. Two things in the transcript can:
  1. WHERE IT ACTS (strongest): the worktree holding most of the agent's Edit/Write/NotebookEdit
     `file_path`s, else the worktree its Bash `cd <path>` / `git -C <path>` (not show, diff or log) calls
     target most (a read-only auditor `cd`s into what it audits). When that is known the agent counts for
     this MR if it is this MR's worktree, and not otherwise; the brief is ignored.
  2. ITS BRIEF (the text of its first `user` entry), when no home is known: the agent counts if the brief
     names this MR's source branch, branch leaf or worktree leaf; it is left for another record if it names
     another branch (feat|fix|docs|chore)/<digits>-... or another `.../<issue>-<slug>` worktree path;
     otherwise (an unnamed gate) it counts. A brief that names several worktrees (a port agent) is why
     the home outranks it.
`--agent` and pins override both. In every case the agent needs usage after its watermark. A descendant
is measured over its own watermark and goes with its top-level parent. Briefs, paths and commands are
untrusted text: they are classified and matched, never echoed.

Subagents of OTHER sessions (macrodream/blueprint#389). An MR opened (or a --round run) from another
session than its implementer's would leave the implementer in no record, so every measurement also scans
the other sessions' subagent transcripts modified since the branch's earliest commit or reflog entry, less a day (fork_time, discover). One counts
only by its HOME (rule 1; never by brief), over the watermark in ITS OWN session's state file, which the
post advances write-ahead (before the POST; `pending.foreign` records each `from`/`to`, and a claim
settled as not posted rolls them back). Every session lock a post needs is taken first, in sorted
session-id order (session_locks). The other session's orchestrator is never counted; the comment gives
its unclaimed token count in one fixed-text line (cost-table.py --other-sessions).

Any failure is fail-soft: the hook exits 0 and prints the command to re-run,
`python3 scripts/post-mr-cost.py --retry --mr <iid> --session <sid>`, so a broken transcript layout
can never block an MR. The hook posts only for the repo it runs in: the project in the printed MR URL
must equal this repo's `origin` project (the hook's cwd is the session's directory, which can be a
different repo from the one the MR was opened on), and every API call names its project explicitly. Opt out for yourself with `scripts/cost-ledger off --local`;
see docs/maintainers/cost-ledger.md. A `glab mr create` moved to the background before it printed the
MR URL posts nothing (no hook fires when it finishes) and prints the `--retry` command instead (#2638).

Usage: reads the hook JSON on stdin.            python3 scripts/post-mr-cost.py --self-test
       python3 scripts/post-mr-cost.py --round --mr <iid> [--session <sid>] [--agent <id> ...]
       python3 scripts/post-mr-cost.py --measure [--branch <name>] [--session <sid>] [--agent <id> ... [--pin]]
       python3 scripts/post-mr-cost.py --retry --mr <iid> [--session <sid>]
       python3 scripts/post-mr-cost.py --sweep [--since <N>d] [--dry-run] [--background]
Exit:  always 0 as a hook; --round and --measure 0 (posted, or said why not); --self-test 0 ok, 1 failed.
"""
import contextlib
import datetime
import glob
import io
import json
import os
import re
import subprocess
import stat
import sys
import tempfile
import types
import urllib.parse

try:
    import fcntl
except ImportError:  # not POSIX: no advisory locks, the state writes stay atomic but unserialized
    fcntl = None

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "lib"))
sys.path.insert(0, HERE)
from _paths import PathEscapeError, resolve_within  # noqa: E402  (#2152: confine state/session paths)
MR_CREATE_RE = re.compile(r"(?:^|[\s;&|(])glab\s+mr\s+create(?:\s|$)")
MR_URL_RE = re.compile(r"/-/merge_requests/(\d{1,9})(?![\d])")
# `https://<host>/<namespace/project>/-/merge_requests/<n>`: the project is everything between the host and `/-/`.
MR_PROJECT_RE = re.compile(r"https?://[^/\s\"']+/([0-9A-Za-z_.-]+(?:/[0-9A-Za-z_.-]+)+)/-/merge_requests/(\d{1,9})(?![\d])")
# The sentences of a Bash call that returned before its command finished (a fallback: see backgrounded_call).
BACKGROUNDED_RE = re.compile(r"moved to the background|running in background")
SESSION_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z_-]{0,127}\Z")
TS_RE = re.compile(r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\Z")
TS_FMT = "%Y-%m-%dT%H:%M:%SZ"
OFF_MARKER_RE = re.compile(r"^\s*(?:[-*]\s*)?cost-ledger:\s*off\s*$", re.I | re.M)
ISSUE_RE = re.compile(r"(?:^|/)(?:feat|fix|docs|chore)/(\d{1,9})-")
# A branch name as a brief writes it. The lookbehind lets a path or remote prefix precede it
# (`origin/feat/1-x`, `../wt/1-x`) but not a longer word; the lookahead stops `feat/1-x` matching
# inside `feat/1-x-v2`.
OTHER_BRANCH_RE = re.compile(r"(?<![\w.-])((?:feat|fix|docs|chore)/\d+-[\w.-]*\w)")
LEAF_RE = re.compile(r"^\d+-\S")
# A worktree path component in a brief (`.../blueprint-wt/387-cost-records/`): `<digits>-<slug>` after a
# slash. Briefs usually name the worktree, not the branch, so this is how another branch's agent is seen.
OTHER_LEAF_RE = re.compile(r"(?<=/)(\d+-[A-Za-z][\w-]*)(?![\w-]|\.\w)")  # not a file name: `3-tier.md`
BRIEF_CAP = 256 << 10
STATE_SCHEMA = 1
NOTE_PAGES = 20   # 2,000 notes, as cost-table reads; more reads as unreadable, never as absent
PROJECT_PATH_RE = re.compile(r"^[0-9A-Za-z_.-]+(?:/[0-9A-Za-z_.-]+)+\Z")


def retry_hint(iid, sid):
    """The fail-soft hint every message prints. `--retry` posts record 1 when the MR has no cost
    comment yet, else the next record, and advances the session state like any other post. It always
    names the session, so it works without $CLAUDE_CODE_SESSION_ID; `<iid>` and `<session-id>` are
    literal placeholders when the value is not known."""
    return ("Re-run in this repo's checkout: python3 scripts/post-mr-cost.py --retry --mr %s --session %s "
            "(docs/maintainers/cost-ledger.md)." % (iid if iid else "<iid>", sid if SESSION_RE.match(sid or "") else "<session-id>"))


def mr_ref(text):
    """(project path or None, iid or None) from ONE match in `text` (the hook's tool response): the first
    full `https://<host>/<namespace/project>/-/merge_requests/<n>` URL, else a bare `/-/merge_requests/<n>`
    (project None). The iid and the project always come from the same match, so a stray path printed
    before the real URL cannot pair one MR's number with another project."""
    text = text if isinstance(text, str) else json.dumps(text or "")
    m = MR_PROJECT_RE.search(text)
    if m:
        return m.group(1), int(m.group(2))
    m = MR_URL_RE.search(text)
    return (None, int(m.group(1))) if m else (None, None)


def mr_project(text):
    """The `namespace/project` path of the MR URL in `text`, or None (see mr_ref)."""
    return mr_ref(text)[0]


def parse_remote(url):
    """`namespace/project` from a git remote URL (https, scp-like ssh or ssh://), or None."""
    u = (url or "").strip()
    m = re.match(r"^[A-Za-z][A-Za-z0-9+.-]*://[^/]+/(.+?)/?$", u) or re.match(r"^[^@/\s]+@[^:/\s]+:(.+?)/?$", u)
    if not m:
        return None
    path = re.sub(r"\.git$", "", m.group(1))
    return path if re.match(r"^[0-9A-Za-z_.-]+(?:/[0-9A-Za-z_.-]+)+\Z", path) else None


def repo_project(runner, cwd):
    """The GitLab project of the repo the hook runs in: its `origin` remote, no network."""
    rc, out, _ = runner(["git", "remote", "get-url", "origin"], cwd)
    return parse_remote(out) if rc == 0 else None


def api_base(project):
    """`projects/<url-encoded path>` so no call ever resolves `:id` against the wrong repo."""
    return "projects/%s" % urllib.parse.quote(project, safe="")


def now_utc():
    return datetime.datetime.now(datetime.timezone.utc).strftime(TS_FMT)


def bound(ts):
    """The exclusive lower bound after a stored watermark: one microsecond past it. The measuring
    scripts treat --since as inclusive, so a response stamped exactly at the previous record's end
    would otherwise be counted in both records."""
    t = datetime.datetime.strptime(ts, TS_FMT).replace(tzinfo=datetime.timezone.utc)
    return (t + datetime.timedelta(microseconds=1)).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def mr_iid(command, response):
    """The new MR's iid when `command` ran `glab mr create` and `response` printed its URL."""
    if not MR_CREATE_RE.search(command or ""):
        return None
    return mr_ref(response)[1]


def backgrounded_call(tool_input, response):
    """Whether the Bash call returned before its command finished. The hook's `tool_response` is
    normally a dict that says so only by a non-empty `backgroundTaskId` (the sentence the model reads
    is not in it); `run_in_background` and, for a string response only, the sentence itself are fallbacks.
    A dict's stdout and stderr are the command's own output, so they are never matched against it."""
    if isinstance(response, dict):
        task = response.get("backgroundTaskId")
        if isinstance(task, str) and task:
            return True
    if tool_input.get("run_in_background") is True:
        return True
    return isinstance(response, str) and BACKGROUNDED_RE.search(response) is not None


def run(cmd, cwd, env=None, timeout=300):
    try:
        r = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, timeout=timeout)
    except (OSError, subprocess.SubprocessError) as e:
        return 127, "", type(e).__name__
    return r.returncode, r.stdout.decode("utf-8", "replace"), r.stderr.decode("utf-8", "replace")


def glab_json(path, cwd):
    rc, out, _ = run(["glab", "api", path], cwd, timeout=60)
    try:
        return json.loads(out) if rc == 0 else None
    except ValueError:
        return None


def already_commented(iid, cwd, project):
    """[(body, author id)] of the `## Cost of this MR` notes (empty: none), None when unreadable.

    Unreadable is not 'exists': treating it as such made a flaky `glab api` skip the comment with
    no trace. The caller reports it and posts nothing, so a flaky API still never duplicates.
    """
    found = []
    for page in range(1, NOTE_PAGES + 1):
        notes = glab_json("%s/merge_requests/%d/notes?per_page=100&page=%d" % (api_base(project), iid, page), cwd)
        if not isinstance(notes, list):
            return None
        for n in notes:
            if isinstance(n, dict) and "## Cost of this MR" in str(n.get("body", "")):
                a = n.get("author")
                found.append((str(n.get("body", "")), a.get("id") if isinstance(a, dict) else None))
        if len(notes) < 100:
            return found
    return None  # more than NOTE_PAGES pages: "definitely absent" cannot be said


_CT = []


def _cost_table():
    """cost-table.py loaded as a module (its record parser), once."""
    if not _CT:
        import importlib.util
        spec = importlib.util.spec_from_file_location("cost_table_mod", os.path.join(HERE, "cost-table.py"))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        _CT.append(mod)
    return _CT[0]


def window_end(notes, me, now, start):
    """The end of THIS session's landed record: the latest window end among the token user's cost
    records whose window STARTS at `start` (this session's current orchestrator watermark, or its first
    entry when it has none), or None.

    Only notes by the token's own user whose body starts with the heading count (as cost-table's
    read_records does); an end later than `now` is ignored (a hand-edited record dated 2099 must not
    push the session past every later window); and a record with no `Window: S to U` line (the older
    go-ahead form) has no start, so it is never adopted. The start is what ties a record to this
    session: a record another session posted on the same MR starts at that session's own watermark."""
    if me is None or not start:
        return None
    ct = _cost_table()
    ends = []
    for body, aid in notes:
        if aid != me or not body.lstrip().startswith("## Cost of this MR"):
            continue
        rec = ct.parse_record(body)
        if (rec and rec.get("start") == start and isinstance(rec.get("end"), str) and TS_RE.match(rec["end"])
                and rec["end"] <= now):
            ends.append(rec["end"])
    return max(ends) if ends else None


def find_session_dir(sid, projects_dir):
    hits = sorted(h for h in glob.glob(os.path.join(glob.escape(projects_dir), "*", sid)) if os.path.isdir(h))
    ok = []
    for h in hits:
        try:
            ok.append(str(resolve_within(projects_dir, h)))
        except (PathEscapeError, OSError, RuntimeError):
            # Fail closed (#2152): dropping it would measure the session with its subagents silently
            # missing and post `subagent-tokens: 0` as if measured.
            raise ValueError("a session directory resolves outside the projects dir")
    hits = ok
    return hits[0] if len(hits) == 1 else None


def first_timestamp(path):
    """The first parseable `timestamp` in a transcript as UTC `...Z`, or None."""
    import transcript_usage as tu
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            for _, line in zip(range(200), f):
                try:
                    ts = json.loads(line).get("timestamp")
                except (ValueError, AttributeError, RecursionError):
                    continue
                t = tu.parse_time(ts) if isinstance(ts, str) else None
                if t is not None:
                    return t.astimezone(datetime.timezone.utc).strftime(TS_FMT)
    except OSError:
        return None
    return None


def first_user_text(path):
    """The text of the first `user` entry of a transcript (the agent's brief), '' when none.

    Untrusted: the caller only matches against it and never prints it."""
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            for _, line in zip(range(200), f):
                try:
                    e = json.loads(line)
                except (ValueError, RecursionError):
                    continue
                if not isinstance(e, dict) or e.get("type") != "user":
                    continue
                c = (e.get("message") or {}).get("content") if isinstance(e.get("message"), dict) else None
                if isinstance(c, str):
                    return c[:BRIEF_CAP]
                if isinstance(c, list):
                    return "\n".join(b.get("text", "") for b in c
                                     if isinstance(b, dict) and isinstance(b.get("text"), str))[:BRIEF_CAP]
                return ""
    except OSError:
        return ""
    return ""


def top_level_agents(session_dir):
    """Ids of top-level subagents (a meta file without parentAgentId) that have a transcript."""
    import transcript_usage as tu
    ids = []
    for meta in sorted(glob.glob(os.path.join(glob.escape(session_dir), "subagents", "agent-*.meta.json"))):
        aid = os.path.basename(meta)[len("agent-"):-len(".meta.json")]
        if not tu.AGENT_ID_RE.match(aid):
            continue
        try:
            with open(meta, encoding="utf-8") as f:
                if json.load(f).get("parentAgentId"):
                    continue
        except (OSError, ValueError, AttributeError, RecursionError):
            continue
        if os.path.isfile(meta[:-len(".meta.json")] + ".jsonl"):
            ids.append(aid)
    return ids


def names(brief, token):
    """True when `token` (a branch or a worktree leaf) appears in the brief as a whole name."""
    return bool(token) and re.search(r"(?<![\w.-])" + re.escape(token) + r"(?![\w-])", brief) is not None


def attribution(brief, branch, leaf):
    """True: the brief names this MR (its branch, its branch's leaf, or its worktree leaf). False: it
    names another MR (another branch, or another worktree-path component `<issue>-<slug>`) and not
    this one. None: it names none, so usage alone decides.

    Naming this MR wins over naming another one: a brief that mentions both is this MR's. A leaf is
    `<issue>-<slug>` (scripts/wt); requiring the digits keeps a repo or checkout name such as
    `blueprint` from matching `org/blueprint` in a brief and claiming every agent."""
    own = {x for x in (leaf, (branch or "").rsplit("/", 1)[-1]) if LEAF_RE.match(x or "")}
    if names(brief, branch) or any(names(brief, x) for x in own):
        return True
    if any(m != branch for m in OTHER_BRANCH_RE.findall(brief)) or any(m not in own for m in OTHER_LEAF_RE.findall(brief)):
        return False
    return None


# --- per-session state ---------------------------------------------------------------------

class StateError(Exception):
    """The state file exists but is not a valid schema-1 state."""


def config_root():
    """`$CLAUDE_CONFIG_DIR` or `~/.claude`: where Claude Code keeps the transcripts, and so where one
    file per SESSION lives. The state is not per repo: a session spans repos, and a record in one repo
    must advance the window every other repo's record starts from."""
    return os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")


class LockPathError(Exception):
    """The lock file path resolves outside the config root (#2152), or its directory cannot be made."""


class LockFileEscapeError(LockPathError, OSError):
    """The state directory is inside the config root but this one lock file resolves outside it (a
    `<sid>.lock` symlinked out). Distinct from a state directory that itself escapes, where the state
    read and write refuse too and no lock is the documented degrade. An OSError as well, so for the posting
    session it is handled exactly like its sibling failure (a `<sid>.lock` symlinked inside the root)."""


def _lock_fd(sid, block=True):
    """An fd holding an exclusive advisory lock on `mr-cost-state/<sid>.lock`; None when `block` is False
    and another process holds it. The lock file is opened with O_NOFOLLOW where the platform has it, and
    only after its path is confirmed inside the config root (#2152: the same root as state_path, so a
    symlinked state dir is refused here too); LockPathError when it is not."""
    d = os.path.join(config_root(), "mr-cost-state")
    path = os.path.join(d, sid + ".lock")
    try:
        os.makedirs(d, exist_ok=True)
        resolve_within(config_root(), d)
    except (PathEscapeError, OSError, RuntimeError) as e:  # RuntimeError/OSError: a symlink loop
        raise LockPathError("the lock path escapes the config directory") from e
    try:
        resolve_within(config_root(), path)
    except (PathEscapeError, OSError, RuntimeError) as e:
        raise LockFileEscapeError("the lock file path escapes the config directory") from e
    fd = os.open(path, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | (0 if block else fcntl.LOCK_NB))
    except OSError:
        os.close(fd)
        if block:
            raise
        return None
    return fd


class Locks:
    """The sessions whose state files this process holds locked (session_locks)."""

    def __init__(self):
        self.fds = {}

    def holds(self, sid):
        return fcntl is None or sid in self.fds

    def try_add(self, sid):
        """Lock one more session WITHOUT waiting, outside the sorted order: True when it is held. Only a
        non-blocking attempt may break the order, so it can fail but never deadlock."""
        if self.holds(sid):
            return True
        if not SESSION_RE.match(sid or ""):
            return False
        try:
            fd = _lock_fd(sid, block=False)
        except (OSError, LockPathError):  # e.g. the lock file is a symlink (O_NOFOLLOW): not held, never followed
            return False
        if fd is None:
            return False
        self.fds[sid] = fd
        return True


@contextlib.contextmanager
def session_locks(sids, own=None):
    """Hold an exclusive advisory lock on `mr-cost-state/<sid>.lock` for every session in `sids`, for a
    read-modify-write of their state (and pins). Two posts in one session (two MRs opened at once, a
    --round while the hook runs) would otherwise both read the same watermark, claim the same window, and
    the later write would drop the other's agent watermarks. A post that claims another session's
    subagents (macrodream/blueprint#389) also writes that session's state, so it holds that session's lock
    too. The locks are taken in sorted session-id order, so two posts that want each other's sessions wait
    in line instead of deadlocking; each blocks until the other holder is done. Yields a Locks.

    A lock whose path escapes the config root (#2152) is not taken: no lock beats a crashed hook, and
    read_state/_write_doc refuse the same escaping path; a session left unlocked is never claimed from
    (Locks.holds, select_foreign). A lock file that cannot be opened (#2155 security review: a `<sid>.lock`
    symlinked inside the root fails O_NOFOLLOW) is skipped the same way for another session, so one bad
    file cannot block every post that discovers it; for `own`, the posting session, it is raised, since
    posting without its own lock could claim one window twice. That covers a `<own>.lock` symlinked outside
    the root as well as inside it (LockFileEscapeError); the hook stays fail-soft (main prints --retry)."""
    locks = Locks()
    try:
        if fcntl is not None:
            for sid in sorted({x for x in sids if SESSION_RE.match(x or "")}):
                try:
                    locks.fds[sid] = _lock_fd(sid)
                except OSError:  # includes LockFileEscapeError: an unopenable lock file
                    if sid == own:
                        raise
                    continue
                except LockPathError:
                    continue
        yield locks
    finally:
        for fd in locks.fds.values():
            os.close(fd)  # closing releases the lock


def state_lock(sid):
    """session_locks for this session alone."""
    return session_locks([sid], own=sid)


def pin_key(project, branch):
    """Pins are keyed `<project path>:<branch>` so one branch name in two repos cannot collide."""
    return "%s:%s" % (project or "?", branch)


def _confined(root, name):
    """root/mr-cost-state/<name>, refused (StateError) when it resolves outside root (#2152: a
    symlinked mr-cost-state dir or an odd sid must not redirect the state write)."""
    try:
        return str(resolve_within(root, os.path.join(root, "mr-cost-state", name)))
    except (PathEscapeError, RuntimeError) as e:  # RuntimeError: a symlink loop on Python < 3.13
        raise StateError("path escapes the config directory") from e


def _shown(root, sid, suffix):
    """The unconfined path, for MESSAGES only (never opened): safe to build while handling a StateError."""
    try:
        return _confined(root, sid + suffix)
    except StateError:
        return os.path.join(root, "mr-cost-state", sid + suffix)


def state_path(root, sid):
    return _confined(root, sid + ".json")


def read_state(root, sid):
    """{'orchestrator_until': str or None, 'agents': {id: str}}; empty when no state file exists.
    Raises StateError for one that exists but does not validate (never guessed around)."""
    import transcript_usage as tu
    try:
        with open(state_path(root, sid), encoding="utf-8") as f:
            raw = f.read(1 << 20)
    except FileNotFoundError:
        return {"orchestrator_until": None, "agents": {}}
    except OSError:
        raise StateError("unreadable")
    try:
        d = json.loads(raw)
    except (ValueError, RecursionError):
        raise StateError("not JSON")
    if not isinstance(d, dict) or d.get("schema") != STATE_SCHEMA:
        raise StateError("unknown schema")
    ou, ag = d.get("orchestrator_until"), d.get("agents")
    if not isinstance(ag, dict) or (ou is not None and not (isinstance(ou, str) and TS_RE.match(ou))):
        raise StateError("malformed")
    for k, v in ag.items():
        if not (isinstance(k, str) and tu.AGENT_ID_RE.match(k) and isinstance(v, str) and TS_RE.match(v)):
            raise StateError("malformed")
    out = {"orchestrator_until": ou, "agents": dict(ag)}
    pend = d.get("pending")
    if pend is not None:
        ok = (isinstance(pend, dict) and isinstance(pend.get("mr"), int) and not isinstance(pend.get("mr"), bool)
              and isinstance(pend.get("project"), str) and PROJECT_PATH_RE.match(pend["project"])
              and all(isinstance(pend.get(k), str) and TS_RE.match(pend[k]) for k in ("since", "until"))
              and isinstance(pend.get("agents"), dict)
              and all(isinstance(k, str) and tu.AGENT_ID_RE.match(k) and isinstance(v, str) and TS_RE.match(v)
                      for k, v in pend["agents"].items()))
        fo = pend.get("foreign", {}) if ok else None
        ok = ok and isinstance(fo, dict) and all(
            isinstance(fs, str) and SESSION_RE.match(fs) and fs != sid and isinstance(claims, dict)
            and all(isinstance(k, str) and tu.AGENT_ID_RE.match(k) and isinstance(c, dict) and set(c) == {"from", "to"}
                    and isinstance(c["to"], str) and TS_RE.match(c["to"])
                    and (c["from"] is None or (isinstance(c["from"], str) and TS_RE.match(c["from"])))
                    for k, c in claims.items())
            for fs, claims in fo.items())
        if not ok:
            raise StateError("malformed pending claim")
        out["pending"] = pend
    return out


def _write_doc(root, sid, doc):
    """Atomically replace the session's state file with `doc`; True on success."""
    try:
        d = os.path.dirname(state_path(root, sid))  # StateError when the state dir escapes the root: fail soft (#2152)
        os.makedirs(d, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".state-", suffix=".tmp", dir=d)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(doc, f, sort_keys=True)
                f.write("\n")
            os.replace(tmp, state_path(root, sid))
        except BaseException:
            try:
                os.remove(tmp)
            except OSError:
                pass
            raise
    except (OSError, StateError):
        return False
    return True


def write_state(root, sid, state, until, agent_ids):
    """Advance the session's state to `until` for the orchestrator and every agent in agent_ids,
    atomically, and drop any pending claim (this is the commit). Returns True on success. A watermark
    never moves backwards."""
    def later(old, new):
        return new if old is None or new > old else old
    agents = dict(state["agents"])
    for a in agent_ids:
        agents[a] = later(agents.get(a), until)
    return _write_doc(root, sid, {"schema": STATE_SCHEMA, "orchestrator_until": later(state["orchestrator_until"], until),
                                  "agents": agents})


def write_agents(root, sid, changes):
    """Set agent watermarks in ANOTHER session's state file (`changes` {agent id: watermark, or None to
    remove it}), keeping the rest of it as it is: its orchestrator watermark, its other agents and its
    own pending claim. The caller holds that session's lock. True on success; raises StateError for a
    state file that does not validate (it is never rewritten from a guess)."""
    st = read_state(root, sid)
    agents = dict(st["agents"])
    for a, v in changes.items():
        if v is None:
            agents.pop(a, None)
        else:
            agents[a] = v
    doc = {"schema": STATE_SCHEMA, "orchestrator_until": st["orchestrator_until"], "agents": agents}
    if "pending" in st:
        doc["pending"] = st["pending"]
    return _write_doc(root, sid, doc)


def pending_sessions(sid):
    """The other sessions a pending claim of this session names (read without the lock, to know which
    locks to take); [] when there is none or the state is unreadable (resolve_pending then reports it)."""
    try:
        pend = read_state(config_root(), sid).get("pending") or {}
    except StateError:
        return []
    return sorted(pend.get("foreign", {}))


def write_pending(root, sid, state, pending):
    """Write-ahead: record the claim a post is about to make, beside the unchanged watermarks. If the
    post lands but the commit (write_state) never happens, the next run finds this and resolves it
    against the MR's notes instead of claiming the same window again."""
    return _write_doc(root, sid, {"schema": STATE_SCHEMA, "orchestrator_until": state["orchestrator_until"],
                                  "agents": dict(state["agents"]), "pending": pending})


# --- agents pinned to a branch (--measure --pin) -------------------------------------------

def pins_path(root, sid):
    return _confined(root, sid + ".pins.json")


def read_pins(root, sid):
    """{pin key (`<project>:<branch>`): [agent id]} the orchestrator named for this session, {} when none. Raises StateError.

    Kept apart from the state file so the state schema stays {orchestrator_until, agents}."""
    import transcript_usage as tu
    try:
        with open(pins_path(root, sid), encoding="utf-8") as f:
            d = json.loads(f.read(1 << 20))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError, RecursionError):
        raise StateError("pins unreadable")
    b = d.get("branches") if isinstance(d, dict) and d.get("schema") == STATE_SCHEMA else None
    if not isinstance(b, dict) or not all(isinstance(k, str) and isinstance(v, list)
                                          and all(isinstance(a, str) and tu.AGENT_ID_RE.match(a) for a in v)
                                          for k, v in b.items()):
        raise StateError("pins malformed")
    return {k: list(v) for k, v in b.items()}


def write_pins(root, sid, key, ids):
    """Record that these agents belong to the branch `key` (a pin_key), atomically; True on success. An
    agent pinned to a branch is left out of every other branch's record, so name it once and the hook
    (record 1) and --round (record K) both attribute it the way --measure did."""
    pins = read_pins(root, sid)
    for k in list(pins):
        pins[k] = [a for a in pins[k] if a not in ids]
    pins[key] = sorted(set(pins.get(key, [])) | set(ids))
    try:
        d = os.path.dirname(pins_path(root, sid))  # StateError when the state dir escapes the root: fail soft (#2152)
        os.makedirs(d, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".pins-", suffix=".tmp", dir=d)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump({"schema": STATE_SCHEMA, "branches": pins}, f, sort_keys=True)
                f.write("\n")
            os.replace(tmp, pins_path(root, sid))
        except BaseException:
            try:
                os.remove(tmp)
            except OSError:
                pass
            raise
    except (OSError, StateError):
        return False
    return True


# --- measuring -----------------------------------------------------------------------------

class Opts:
    """Where the measuring scripts read from; overridden by the golden fixture so it is hermetic."""
    def __init__(self, projects_dir=None, prices=None, today=None):
        self.projects_dir = projects_dir or os.path.join(config_root(), "projects")
        self.prices = prices
        self.today = today


WT_LEAF_RE = re.compile(r"/[^/\s]*-wt/(\d+-[A-Za-z][\w-]*)(?=/|$)")
CD_RE = re.compile(r"(?:^|[;&|(\s])cd\s+[\"']?(/[^\s;&|\"')]+)")
GIT_C_RE = re.compile(r"\bgit\s+-C\s+[\"']?(/[^\s;&|\"')]+)[\"']?\s+([a-z-]+)")
READ_ONLY_GIT = ("show", "diff", "log")
WRITE_TOOLS = {"Edit": "file_path", "Write": "file_path", "NotebookEdit": "notebook_path"}
HOME_CAP = 64 << 20


def worktrees(runner, cwd):
    """[(real path, branch or None)] of every worktree of the hook's repo, from `git worktree list
    --porcelain`: the main checkout and each linked one (a /wave worker's `.claude/worktrees/agent-*`
    included). A detached worktree has no branch."""
    rc, out, _ = runner(["git", "worktree", "list", "--porcelain"], cwd)
    found, cur = [], None
    for line in (out if rc == 0 else "").splitlines():
        if line.startswith("worktree "):
            cur = [os.path.realpath(line[len("worktree "):].strip()), None]
            found.append(cur)
        elif line.startswith("branch ") and cur is not None:
            cur[1] = re.sub(r"^refs/heads/", "", line[len("branch "):].strip())
    return [(p_, b_) for p_, b_ in found]  # git lists the main checkout first


def path_home(path, wts):
    """('branch', name) for a path inside a listed worktree (the deepest one containing it, so a worker's
    `<main>/.claude/worktrees/agent-*` is never read as the main checkout), ('branch', '') for a detached
    one, ('leaf', '<n>-<slug>') for a path under a `*-wt/<n>-<slug>/` directory that is in no listed worktree
    (another repo's, or one already removed), else None. The text is only classified, never kept."""
    if not isinstance(path, str):
        return None
    real = os.path.realpath(path) if path.startswith("/") else path
    best = None
    for entry in wts:
        wpath = entry[0]
        if (real == wpath or real.startswith(wpath.rstrip("/") + "/")) and (best is None or len(wpath) > len(best[0])):
            best = entry
    if best and wts and best is wts[0] and real[len(best[0]):].lstrip("/").startswith(".claude/worktrees/"):
        return None  # a worker's worktree that git no longer lists: never the main checkout
    if best:
        return ("branch", best[1] or "")
    m = WT_LEAF_RE.search(path)
    return ("leaf", m.group(1)) if m else None


def agent_home(path, wts):
    """The worktree an agent ACTS in, read from its own transcript's tool calls, or None.

    A brief can name several worktrees (a port agent reads one and writes another; an auditor reads
    the one it audits), so attribution by brief text mis-attributes them. What an agent does is
    firmer: 1. the worktree holding the majority of its Edit/Write/NotebookEdit `file_path`s; else
    2. the worktree most often the target of a Bash `cd <path>` or `git -C <path> <not show/diff/log>`
    (a read-only auditor `cd`s into what it audits), when one leads strictly. Paths and commands are
    untrusted: they are classified into a (kind, name) pair and never echoed."""
    writes, cds, total_writes, seen = {}, {}, 0, set()
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            read = 0
            # readline(cap): a transcript that is one huge line is never read whole into memory.
            for line in iter(lambda: f.readline(HOME_CAP + 1), ""):
                read += len(line)
                if read > HOME_CAP:
                    break
                if '"tool_use"' not in line:
                    continue
                try:
                    e = json.loads(line)
                except (ValueError, RecursionError):
                    continue
                msg = e.get("message") if isinstance(e, dict) else None
                content = msg.get("content") if isinstance(msg, dict) else None
                for b in content if isinstance(content, list) else ():
                    if not (isinstance(b, dict) and b.get("type") == "tool_use") or b.get("id") in seen:
                        continue
                    seen.add(b.get("id"))
                    inp = b.get("input") if isinstance(b.get("input"), dict) else {}
                    if b.get("name") in WRITE_TOOLS:
                        total_writes += 1
                        h = path_home(inp.get(WRITE_TOOLS[b["name"]]), wts)
                        if h:
                            writes[h] = writes.get(h, 0) + 1
                    elif b.get("name") == "Bash" and isinstance(inp.get("command"), str):
                        cmd = inp["command"]
                        targets = [m.group(1) for m in CD_RE.finditer(cmd)]
                        targets += [m.group(1) for m in GIT_C_RE.finditer(cmd) if m.group(2) not in READ_ONLY_GIT]
                        for t in targets:
                            h = path_home(t, wts)
                            if h:
                                cds[h] = cds.get(h, 0) + 1
    except OSError:
        return None
    if writes:
        top = max(writes, key=writes.get)
        if writes[top] * 2 > total_writes:
            return top
    if cds:
        ranked = sorted(cds.values(), reverse=True)
        if len(ranked) == 1 or ranked[0] > ranked[1]:
            return max(cds, key=cds.get)
    return None


def own_leaves(branch, leaf):
    """The `<issue>-<slug>` names that stand for this MR: its worktree's leaf and its branch's leaf."""
    return {x for x in (leaf, (branch or "").rsplit("/", 1)[-1]) if LEAF_RE.match(x or "")}


def home_is(home, branch, own):
    """True when an agent's home (agent_home) is this MR: a listed worktree on its branch, or, for a
    worktree git does not list, one of its leaves."""
    return bool(home) and ((home[0] == "branch" and bool(home[1]) and home[1] == branch)
                           or (home[0] == "leaf" and home[1] in own))


def select_agents(sdir, branch, leaf, explicit, state_agents, until, pinned_elsewhere=frozenset(), wts=()):
    """(agent ids to measure, notes). A top-level agent counts for this MR by the worktree it acts in
    (agent_home: where it writes, else where it `cd`s) when that is known, and by its brief (attribution)
    otherwise; --agent and pins override both. `notes` are fixed strings: no brief or transcript text."""
    import transcript_usage as tu
    chosen, notes = [], []
    if not sdir:
        return chosen, notes
    until_dt = tu.parse_time(until)
    for aid in top_level_agents(sdir):
        path = os.path.join(sdir, "subagents", "agent-%s.jsonl" % aid)
        forced = aid in explicit
        if aid in pinned_elsewhere and not forced:
            continue
        if not forced:
            home = agent_home(path, wts)
            if home is not None:
                if not home_is(home, branch, own_leaves(branch, leaf)):
                    continue
            elif attribution(first_user_text(path), branch, leaf) is False:
                continue
        try:
            agents, files = tu.subagent_files(sdir, [aid])
        except ValueError:
            notes.append("an agent group could not be read and was left out")
            continue
        since = {m: tu.parse_time(bound(state_agents[m])) for m, _ in agents if m in state_agents}
        try:
            with_usage = tu.measure_rows_sources(tu.agent_sources(files, agents, since), until_dt, side="sidechain")[1]["messages"]
        except OSError:
            with_usage = 0
        if with_usage:
            chosen.append(aid)
        elif forced:
            notes.append("a named agent had no usage in the window and was left out")
    for missing in explicit - set(top_level_agents(sdir)):
        notes.append("a named agent id is not a top-level agent of this session and was ignored")
    return chosen, notes


# --- subagents of OTHER sessions (macrodream/blueprint#389) --------------------------------
#
# A record used to count only the subagents of the session that posts it, so an MR opened (or a --round
# run) from another session than the one where its implementer ran left that implementer in no record.
# Now every measurement also looks at the other sessions' subagents. One counts only when its HOME
# (agent_home: where its Edit/Write calls land, else its `cd`/`git -C` targets) is this MR's branch; the
# brief fallback is never applied to another session's agent. It is measured over the watermark in ITS
# OWN session's state file, which this post advances; the orchestrator of that session is never counted.

SHA_RE = re.compile(r"^[0-9a-f]{40,64}\Z")
BRANCH_NAME_RE = re.compile(r"^[0-9A-Za-z][0-9A-Za-z._/+-]{0,254}\Z")
FORK_MARGIN_S = 24 * 3600  # clock skew, and work begun shortly before the branch's first commit
FORK_BASES = ("refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master")


def fork_time(runner, cwd, branch):
    """Epoch seconds before which no work on `branch` can have happened, or None when it cannot be computed
    (no such ref, no default branch). It bounds the scan of other sessions: an agent transcript last
    changed before it cannot hold work on this branch. It is a PERFORMANCE filter only (the home rule is
    what makes a claim correct), so it is conservative: the earliest of the AUTHOR and committer times of
    every commit on the branch and not on the default branch (`git log <base>..<tip>`; the tip's own when
    there is none) and the branch's reflog creation time when there is one, minus FORK_MARGIN_S. An ordinary
    rebase keeps author time while rewriting committer time, and an origin-only branch (or another clone)
    has no reflog, so each term covers a case the other misses. Both miss an origin-only branch whose author
    dates were reset by a rewrite (`rebase --ignore-date`, `commit --amend --reset-author`, a `reset --soft`
    squash): its bound is then the rewrite time (docs/maintainers/cost-ledger-internals.md, known limits). It is never the merge base: a
    branch that merged the default branch to refresh a stale base has a merge base newer than its own
    implementer's work. The branch name is untrusted (the forge's): it becomes a
    `refs/...` argument, never an option."""
    if not isinstance(branch, str) or not BRANCH_NAME_RE.match(branch) or ".." in branch:
        return None
    tip = None
    for ref in ("refs/heads/" + branch, "refs/remotes/origin/" + branch):
        rc, out, _ = runner(["git", "rev-parse", "--verify", "--quiet", ref + "^{commit}"], cwd)
        if rc == 0 and SHA_RE.match(out.strip()):
            tip = out.strip()
            break
    if tip is None:
        return None
    bases = []
    rc, out, _ = runner(["git", "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], cwd)
    if rc == 0 and re.match(r"^refs/remotes/origin/[0-9A-Za-z][0-9A-Za-z._/+-]*\Z", out.strip()):
        bases.append(out.strip())
    for base in bases + [b for b in FORK_BASES if b not in bases]:
        rc, out, _ = runner(["git", "rev-parse", "--verify", "--quiet", base + "^{commit}"], cwd)
        if rc != 0 or not SHA_RE.match(out.strip()):
            continue
        rc, out, _ = runner(["git", "log", "--format=%at %ct", "%s..%s" % (out.strip(), tip)], cwd)
        if rc != 0:
            continue
        times = [int(x) for x in out.split() if x.isdigit()]
        if not times:  # nothing on the branch yet: its tip
            rc, ct, _ = runner(["git", "show", "-s", "--format=%at %ct", tip], cwd)
            times = [int(x) for x in ct.split() if x.isdigit()] if rc == 0 else []
        rc, gd, _ = runner(["git", "log", "-g", "--date=unix", "--format=%gd", "refs/heads/" + branch], cwd)
        if rc == 0:  # `refs/heads/<b>@{<unix>}` per reflog entry; the last one is the branch's creation
            times += [int(t) for t in re.findall(r"@\{(\d{1,12})\}", gd)]
        return min(times) - FORK_MARGIN_S if times else None
    return None


def other_session_dirs(projects_dir, sid):
    """{session id: its directory} for every OTHER session under `projects_dir/*/`: a real directory (not a
    symlink) inside the projects dir, named by a valid session id, with its own `<sid>.jsonl` beside it and
    present under exactly one project slug (two would be ambiguous, and an ambiguous session is skipped)."""
    try:
        slugs = sorted(os.listdir(projects_dir))
    except OSError:
        return {}
    where = {}
    for slug in slugs:
        sp = os.path.join(projects_dir, slug)
        if os.path.islink(sp) or not os.path.isdir(sp):
            continue
        try:
            entries = os.listdir(sp)
        except OSError:
            continue
        for name in entries:
            d = os.path.join(sp, name)
            if name != sid and SESSION_RE.match(name) and not os.path.islink(d) and os.path.isdir(d):
                where.setdefault(name, []).append(d)
    out = {}
    for name, dirs in where.items():
        d = dirs[0]
        if len(dirs) != 1 or not os.path.isfile(d + ".jsonl") or os.path.islink(d + ".jsonl"):
            continue
        try:  # the visiban containment convention (#2152, scripts/_paths.py): resolved, then checked
            resolve_within(projects_dir, d)
        except (PathEscapeError, OSError, RuntimeError):
            continue
        out[name] = d
    return out


def foreign_candidates(projects_dir, sid, sdir, branch, leaf, wts, since_epoch):
    """{other session id: [its top-level agent ids whose home is this MR's branch]}, read WITHOUT any
    lock: it only names the sessions whose locks the post must take (session_locks); whether an agent
    has usage to claim is decided under them (select_foreign).

    Bounded by `since_epoch` (fork_time): only agent transcripts modified at or after when the branch
    began are read, and with no bound nothing is scanned. An agent with no home is never a
    candidate (the brief fallback is for the posting session's own agents only), nor is a symlinked
    transcript, nor an id that is also in this session's own directory or in two other sessions (an id is
    unique; two copies are a layout this does not read, and counting either could count it twice)."""
    if since_epoch is None or not branch:
        return {}
    own = own_leaves(branch, leaf)
    dirs = other_session_dirs(projects_dir, sid)
    seen, found = {}, {}
    for fsid in sorted(dirs):
        sub = os.path.join(dirs[fsid], "subagents")
        if os.path.islink(sub) or not os.path.isdir(sub):
            continue
        for aid in top_level_agents(dirs[fsid]):
            seen[aid] = seen.get(aid, 0) + 1
            path = os.path.join(sub, "agent-%s.jsonl" % aid)
            try:
                st = os.lstat(path)
            except OSError:
                continue
            if not stat.S_ISREG(st.st_mode) or st.st_mtime < since_epoch:  # lstat: a symlink, FIFO or device is not read
                continue
            if sdir and os.path.lexists(os.path.join(sdir, "subagents", "agent-%s.jsonl" % aid)):
                continue
            if home_is(agent_home(path, wts), branch, own):
                found.setdefault(fsid, []).append(aid)
    return {fsid: [a for a in ids if seen[a] == 1] for fsid, ids in found.items() if any(seen[a] == 1 for a in ids)}


def discover(runner, cwd, sid, branch, opts):
    """(candidates, notes) for this MR's branch: foreign_candidates with the fork-point bound."""
    import transcript_usage as tu
    try:
        sdir = tu.session_paths(sid, opts.projects_dir)[1]
    except ValueError:
        sdir = None
    since_epoch = fork_time(runner, cwd, branch)
    if since_epoch is None:
        return {}, (["other sessions' subagents were not looked at: this branch's discovery bound (its earliest commit off the default branch, or its reflog) is unknown"]
                    if branch else [])
    return foreign_candidates(opts.projects_dir, sid, sdir, branch, worktree_leaf(runner, cwd), worktrees(runner, cwd),
                              since_epoch), []


def select_foreign(cands, locks, project, branch, until, opts):
    """The subagents of other sessions this record claims, decided with their sessions' locks held:
    {'claims': {session id: {'agents': [top-level ids], 'members': {id: its watermark or None}, 'sdir': dir}},
     'orchestrator': tokens of those sessions' orchestrators no record has claimed yet, 'notes': [fixed text]}.

    Per candidate: its session's state and pins must read (else the whole session is left out); an agent
    that session pinned to another branch is left out; an agent (or descendant) named in that session's
    OWN unsettled pending claim is left out, since that claim may have landed; and it needs usage after
    its watermark in its own session's state, like any agent."""
    import transcript_usage as tu
    root = config_root()
    out = {"claims": {}, "orchestrator": 0, "notes": []}
    until_dt = tu.parse_time(until)
    for fsid in sorted(cands or {}):
        if not locks.holds(fsid):
            out["notes"].append("another session's subagents were left out: its state could not be locked")
            continue
        try:
            fst = read_state(root, fsid)
            fpins = read_pins(root, fsid)
        except StateError:
            out["notes"].append("another session's cost state is unreadable, so its subagents were left out")
            continue
        # Re-resolved under the lock with discovery's own containment rules (no symlinked or ambiguous dir).
        fsdir = other_session_dirs(opts.projects_dir, "").get(fsid)
        if not fsdir:
            continue
        pend = fst.get("pending") or {}
        busy = set(pend.get("agents", {}))
        key = pin_key(project, branch)
        pinned_other = {a for k, v in fpins.items() if k != key for a in v}
        for aid in cands[fsid]:
            if aid in pinned_other:
                continue
            try:
                st_ = os.lstat(os.path.join(fsdir, "subagents", "agent-%s.jsonl" % aid))
            except OSError:
                continue
            if not stat.S_ISREG(st_.st_mode):
                continue
            try:
                agents, files = tu.subagent_files(fsdir, [aid])
            except ValueError:
                out["notes"].append("another session's agent group could not be read and was left out")
                continue
            members = [m for m, _ in agents]
            if busy & set(members):
                out["notes"].append("another session's subagent has an unsettled claim of its own and was left out")
                continue
            since = {m: tu.parse_time(bound(fst["agents"][m])) for m in members if m in fst["agents"]}
            try:
                used = tu.measure_rows_sources(tu.agent_sources(files, agents, since), until_dt, side="sidechain")[1]["messages"]
            except OSError:
                used = 0
            if used:
                c = out["claims"].setdefault(fsid, {"agents": [], "members": {}, "sdir": fsdir})
                c["agents"].append(aid)
                c["members"].update({m: fst["agents"].get(m) for m in members})
        if fsid in out["claims"]:
            # What this record leaves out: that session's orchestrator after what its own records claimed
            # (or after its pending claim, which may have landed). Counted only, never attributed.
            lows = [t for t in (fst["orchestrator_until"], pend.get("until")) if t]
            low = tu.parse_time(bound(max(lows))) if lows else None
            try:
                with open(fsdir + ".jsonl", encoding="utf-8", errors="replace") as f:
                    rows, _st = tu.measure_rows(f, low, until_dt, side="main")
                out["orchestrator"] += sum(sum(r[0]) for r in rows)
            except OSError:
                pass
    return out


def no_orchestrator_usage(rc, err):
    """True when orchestrator-tokens.py found the transcript but no orchestrator usage in the window.

    Exit 1 is that outcome alone (exit 2 is a usage error or an unreadable or missing transcript), and the
    FAIL text is checked too, so a future exit-code change cannot turn another failure into "empty"."""
    return rc == 1 and "no orchestrator usage in the window" in (err or "")


def measure(runner, cwd, sid, sdir, opts, since, until, agent_ids, state_agents, foreign=None):
    """Run the three measuring scripts. Returns (stdout lines, stderr chunks, every agent id of THIS
    session the window measured: the chosen ones and their descendants, whether the orchestrator window
    produced no `orchestrator-tokens:` line: "" when it did, else NO_ORCH_USAGE (exit 1, no usage) or
    NO_ORCH_UNMEASURED (any other failure)).

    `foreign` is select_foreign's result: those agents are measured too, each over the watermark in its
    own session's state (`--also-session` lets the scripts find it there). A window with no agent runs
    --no-agents, which is a measured 0 and not a forgotten --agent."""
    import transcript_usage as tu
    members = []
    sub_args = ["--no-agents"]
    claims = (foreign or {}).get("claims") or {}
    if agent_ids or claims:
        try:
            agents = tu.subagent_files(sdir, agent_ids)[0] if agent_ids else []
        except ValueError:
            agents = [(a, True) for a in agent_ids]
        members = [a for a, _ in agents]
        sub_args = []
        for a, named in agents:
            if named:
                sub_args += ["--agent", a + ("@" + bound(state_agents[a]) if a in state_agents else "")]
            elif a in state_agents:
                sub_args += ["--agent-since", a + "@" + bound(state_agents[a])]
        for fsid in sorted(claims):
            c = claims[fsid]
            sub_args += ["--also-session", fsid]
            for a in c["agents"]:
                sub_args += ["--agent", a + ("@" + bound(c["members"][a]) if c["members"].get(a) else "")]
            for m, wm in sorted(c["members"].items()):
                if m not in c["agents"] and wm:
                    sub_args += ["--agent-since", m + "@" + bound(wm)]
    est_extra = (["--prices", opts.prices] if opts.prices else []) + (["--today", opts.today] if opts.today else [])
    env = dict(os.environ, CLAUDE_CODE_SESSION_ID=sid)
    pd = ["--projects-dir", opts.projects_dir]
    lines, split, orch_gap = [], [], ""
    for script, extra in (("subagent-tokens.py", sub_args + ["--until", until, "--session", sid] + pd),
                          ("orchestrator-tokens.py", [sid, "--since", since, "--until", until] + pd),
                          ("est-cost.py", sub_args + ["--since", since, "--until", until, "--session", sid] + pd + est_extra)):
        rc, out, err = runner([sys.executable, os.path.join(HERE, script)] + extra, cwd, env=env)
        split.append(err)
        if script == "orchestrator-tokens.py":
            if no_orchestrator_usage(rc, err):
                orch_gap = NO_ORCH_USAGE
            elif rc != 0 or not out.strip():
                orch_gap = NO_ORCH_UNMEASURED
        if rc == 0 and out.strip():
            lines.append(out.strip().splitlines()[0])
    return lines, split, members, orch_gap


OUTCOME = {"why": ""}


def quiet(why):
    """Record why the hook stayed silent (for the log) and return None."""
    OUTCOME["why"] = why
    return None


def git_common_dir(runner, cwd):
    rc, out, _ = runner(["git", "rev-parse", "--git-common-dir"], cwd)
    return os.path.abspath(os.path.join(cwd, out.strip())) if rc == 0 and out.strip() else None


def worktree_leaf(runner, cwd):
    """The directory leaf of a LINKED worktree, else ''. In the main checkout the toplevel's name is
    the repo's, which says nothing about a branch (and appears in every brief that names the repo)."""
    rc, top, _ = runner(["git", "rev-parse", "--show-toplevel"], cwd)
    rc2, gd, _ = runner(["git", "rev-parse", "--absolute-git-dir"], cwd)
    cd = git_common_dir(runner, cwd)
    if rc or rc2 or not top.strip() or not gd.strip() or not cd:
        return ""
    if os.path.realpath(gd.strip()) == os.path.realpath(cd):
        return ""
    return os.path.basename(top.strip())


NO_FOREIGN = {"claims": {}, "orchestrator": 0, "notes": []}
# post_record's reason when record K's window has no orchestrator usage (#2601); fixed text, no transcript content.
NO_ORCH_USAGE = "no orchestrator usage in the window to measure; usage stays unclaimed for the next record"
# The same rule for any other orchestrator-tokens.py failure (unreadable transcript, a same-second window where
# the exclusive bound passes `until`, ledger turned off mid-run): record K never posts without its orchestrator row.
NO_ORCH_UNMEASURED = "the orchestrator window could not be measured; usage stays unclaimed for the next record"


def plan(runner, cwd, sid, gitdir, branch, explicit, opts, until, project=None, cands=None, locks=None):
    """(start, exclusive, sdir, agent ids, state, notes, error, foreign) for the next record of this session.

    `cands` are other sessions' candidate agents (discover, read before the locks); select_foreign
    decides them with `locks` held, and `foreign` is its result (NO_FOREIGN without candidates).

    `start` is where the orchestrator window begins: the session's stored watermark (exclusive, what the
    previous record already claimed), else the session transcript's first entry (inclusive). It is never
    clamped to another record on the same MR: records are non-overlapping in TOKENS, not in time, so a
    record another session posted must not hide this session's own spend between its watermark and that
    record's end. The caller holds session_locks (this session and every candidate's) from here through
    write_state."""
    import transcript_usage as tu
    try:
        state = read_state(config_root(), sid)
    except StateError as e:
        return (None,) * 6 + ("this session's cost state is %s (%s)" % (e, _shown(config_root(), sid, ".json")), None)
    try:
        sdir = find_session_dir(sid, opts.projects_dir)
    except ValueError:
        return (None,) * 6 + ("the session's subagent directory resolves outside the projects directory, so nothing was measured",
                              None)
    try:
        main_path, _ = tu.session_paths(sid, opts.projects_dir)
    except ValueError:
        return (None,) * 6 + ("the session transcript was not found", None)
    start, exclusive = state["orchestrator_until"], True
    if start is None:
        start, exclusive = first_timestamp(main_path) or "1970-01-01T00:00:00Z", False
    try:
        pins = read_pins(config_root(), sid)
    except StateError as e:
        return (None,) * 6 + ("this session's pinned agents are %s (%s)" % (e, _shown(config_root(), sid, ".pins.json")), None)
    key = pin_key(project, branch)
    here = set(pins.get(key, [])) | set(explicit)
    elsewhere = {a for k, v in pins.items() if k != key for a in v} - here
    ids, notes = select_agents(sdir, branch, worktree_leaf(runner, cwd), here, state["agents"], until, elsewhere,
                               worktrees(runner, cwd))
    foreign = select_foreign(cands, locks, project, branch, until, opts) if cands and locks is not None else NO_FOREIGN
    return start, exclusive, sdir, ids, state, notes + foreign["notes"], None, foreign


def rollback_foreign(root, claims):
    """Undo the advance of other sessions' watermarks a pending claim made (`claims` is its `foreign`
    entry: {session: {agent: {'from', 'to'}}}) once that claim is known NOT to have posted. A watermark
    goes back to `from` only while it still equals `to`; one that has moved on since (a later record
    claimed after it) stays, since rolling it back would count that record's tokens again: the cost is
    that the claim's own stretch is then in no record (an undercount, never a double count). An
    unreadable state is left alone. The caller holds each session's lock."""
    for fsid in sorted(claims):
        try:
            cur = read_state(root, fsid)["agents"]
            back = {m: c["from"] for m, c in claims[fsid].items() if cur.get(m) == c["to"]}
            if back:
                write_agents(root, fsid, back)
        except StateError:
            pass


def post_record(runner, cwd, iid, gitdir, sid, sdir, opts, since, exclusive, until, ids, state, branch, round_k, project,
                foreign=None, posted_by=None):
    """Measure, post through cost-table.py and advance the state. Returns (message, ok).

    Other sessions' subagents (`foreign`, select_foreign) are claimed write-ahead: the pending claim names
    each one with its watermark before (`from`) and after (`to`), and their sessions' watermarks are
    advanced BEFORE the post, so no other record (that session's own included) can claim the same usage
    while this post is in flight or unsettled. If the post is later found not to have landed,
    resolve_pending rolls them back (rollback_foreign)."""
    foreign = foreign or NO_FOREIGN
    claims = foreign["claims"]
    lines, split, members, orch_gap = measure(runner, cwd, sid, sdir, opts, bound(since) if exclusive else since, until,
                                                ids, state["agents"], foreign)
    # Record K with no orchestrator usage in its window (#2601): cost-table can price no orchestrator row, and
    # the record's own total reads as n/a, which breaks the running total of every later record. Post nothing
    # and claim nothing: this returns before the pending claim is written and before any other session's
    # watermark moves, so the window's subagent usage (this session's and other sessions') stays unclaimed for
    # the next record. Record 1 (round_k False) is the anchor every later record needs and is unchanged (#2286).
    # The rule is "record K never posts without an `orchestrator-tokens:` line", so any measuring failure of
    # that script (not only the no-usage exit) takes the same no-post path.
    # Record 1 posts either way (#2810). A window orchestrator-tokens.py READ and found empty (NO_ORCH_USAGE, e.g.
    # a second MR opened seconds after the first) is stated on its stderr (`none in the window`), est-cost.py
    # still prices the subagents, and cost-table renders the orchestrator as none in the window with a real
    # total. An unmeasured one (NO_ORCH_UNMEASURED) states nothing, so its row stays n/a, never 0.
    if round_k and orch_gap:
        return orch_gap, False
    # `subagent-tokens: 0` is what --no-agents prints (a measured zero, not usage), so on its own it
    # must not turn an empty window into a record of zeros.
    if not any(l.startswith("orchestrator-tokens:") or (l.startswith("subagent-tokens:") and l.split(":")[1].strip() != "0")
               for l in lines):
        return "nothing measurable in this session window", False
    # Write ahead: the post may land and the commit below may not happen (a non-zero exit after the POST, a
    # kill, a timeout); the next run settles this claim against the MR's notes (resolve_pending).
    pend = {"mr": iid, "project": project, "since": since, "until": until, "agents": {m: until for m in members}}
    fwrite = {fsid: {m: {"from": wm, "to": wm if wm and wm > until else until} for m, wm in c["members"].items()}
              for fsid, c in claims.items()}
    if fwrite:
        pend["foreign"] = fwrite
    if not write_pending(config_root(), sid, state, pend):
        return "the pending claim could not be written, so nothing was posted", False
    done = {}
    for fsid in sorted(fwrite):
        try:
            ok = write_agents(config_root(), fsid, {m: c["to"] for m, c in fwrite[fsid].items()})
        except StateError:
            ok = False
        if not ok:
            rollback_foreign(config_root(), done)
            _write_doc(config_root(), sid, {"schema": STATE_SCHEMA, "orchestrator_until": state["orchestrator_until"],
                                            "agents": state["agents"]})
            return "another session's cost state could not be written, so nothing was posted", False
        done[fsid] = fwrite[fsid]
    tmp = tempfile.mkdtemp(prefix="mr-cost-", dir=gitdir)
    ledger, splitf = os.path.join(tmp, "lines.txt"), os.path.join(tmp, "split.txt")
    with open(splitf, "w", encoding="utf-8") as f:
        f.write("".join(split))
    cmd = [sys.executable, os.path.join(HERE, "cost-table.py"), "--comment"]
    if not exclusive:
        cmd += ["--session-start"]  # no earlier record of this session: the window began at its first entry
    if round_k:
        with open(ledger, "w", encoding="utf-8") as f:
            f.write("\n".join(lines) + "\n")
        cmd += ["--ledger", ledger, "--since", since]
    else:
        with open(ledger, "w", encoding="utf-8") as f:
            f.write("## Gates\n" + "\n".join(lines) + "\n")
        cmd += ["--file", ledger, "--since", since]
    cmd += ["--post", "--mr", str(iid), "--until", until, "--split", splitf, "--project", project]
    if claims:
        cmd += ["--other-sessions", "%d:%d:%d" % (len(claims), sum(len(c["agents"]) for c in claims.values()),
                                                  foreign["orchestrator"])]
    m = ISSUE_RE.search(branch or "")
    if m:
        cmd += ["--issue", m.group(1)]
    if posted_by:
        cmd += ["--posted-by", posted_by]  # the sweep's footer line (#3152)
    rc, out, err = runner(cmd, cwd)
    for p in (ledger, splitf):
        try:
            os.remove(p)
        except OSError:
            pass
    try:
        os.rmdir(tmp)
    except OSError:
        pass
    if rc != 0:
        return "cost-table exit %d" % rc, False
    if not write_state(config_root(), sid, state, until, members):
        return "posted, but the commit of the session cost state failed: the pending claim stays in the state file and the next run settles it against the MR's notes", True
    note_record(config_root(), sid, iid, project, since, until)  # what a sweep's pointer record names
    return "", True


def mr_branch(iid, cwd, runner, project):
    """The MR's source branch from the forge, else the checked-out branch."""
    d = glab_json("%s/merge_requests/%d" % (api_base(project), iid), cwd)
    if isinstance(d, dict) and isinstance(d.get("source_branch"), str):
        return d, d["source_branch"]
    rc, out, _ = runner(["git", "branch", "--show-current"], cwd)
    return d, out.strip() if rc == 0 else ""


def resolve_pending(cwd, sid, locks=None):
    """(status, pending) after resolving the session's write-ahead claim; the caller holds session_locks
    for this session (`locks`, and for the other sessions the claim names, which it peeked first with
    pending_sessions).

    A post is preceded by `pending` in the state file and followed by its commit. A post that landed
    while its commit did not (cost-table exited non-zero after its POST, the process was killed, a
    timeout) leaves `pending` behind, and the next run, on ANY MR, must settle it before claiming
    anything: otherwise it would claim the same window again. Read that MR's notes: a record by the token
    user whose `Window: S to U` matches exactly was posted, so the claim is committed (status 'adopted');
    none matches and the notes were read, so it was not posted and the claim is dropped ('discarded', the
    window is claimed again exactly once); the notes cannot be read, or the state is unreadable, and
    nothing can be said ('unreadable'): the caller refuses to post. None: nothing was pending.

    Other sessions' subagents the claim names (`foreign`) were advanced before the post: adopting the claim
    leaves them advanced, and dropping it rolls them back (rollback_foreign), which needs their locks. A
    lock not already held is tried without waiting (never out of order with a wait, so no deadlock); one
    that is busy is 'unreadable' too, and the next run settles it."""
    root = config_root()
    try:
        state = read_state(root, sid)
    except StateError as e:
        return "badstate", "this session's cost state is %s (%s)" % (e, _shown(root, sid, ".json"))
    pend = state.get("pending")
    if not pend:
        return None, None
    user = glab_json("user", cwd)
    me = user.get("id") if isinstance(user, dict) else None
    notes = already_commented(pend["mr"], cwd, pend["project"])
    if me is None or notes is None:
        return "unreadable", pend
    ct = _cost_table()
    landed = False
    for body, aid in notes:
        if aid == me and body.lstrip().startswith("## Cost of this MR"):
            rec = ct.parse_record(body)
            if rec and rec.get("start") == pend["since"] and rec.get("end") == pend["until"]:
                landed = True
                break
    fo = pend.get("foreign") or {}
    if landed:
        ok = write_state(root, sid, state, pend["until"], list(pend["agents"]))
        if ok:
            # The landed record a killed post left behind, so a sweep's pointer record can name it (#3152).
            note_record(root, sid, pend["mr"], pend["project"], pend["since"], pend["until"])
    else:
        if fo and (locks is None or not all(locks.try_add(f) for f in sorted(fo))):
            return "unreadable", pend
        # Drop the claim first, then roll the other sessions back: a crash between the two leaves their
        # watermarks advanced (an undercount), never a claim that could be rolled back twice.
        ok = _write_doc(root, sid, {"schema": STATE_SCHEMA, "orchestrator_until": state["orchestrator_until"],
                                    "agents": state["agents"]})
        if ok and fo:
            rollback_foreign(root, fo)
    return (("adopted" if landed else "discarded") if ok else "unreadable"), pend


def pending_refusal(status, info, sid):
    """The message when a pending claim cannot be settled; never a guess. `info` is the pending claim
    ('unreadable') or the specific state error with its file path ('badstate')."""
    if status == "badstate":
        # A retry would refuse for the same reason: name the file and say what to do with it.
        return ("%s, so nothing was posted. Inspect that file; if it is damaged, remove it (the session's next record "
                "then starts from its first entry) and re-run." % info)
    return ("an earlier post for !%d (window %s to %s) cannot be confirmed (its notes could not be read, the state could not be written, "
            "or another session's state it names is busy), and posting "
            "now could count the same tokens twice, so nothing was posted. Re-run: python3 scripts/post-mr-cost.py "
            "--retry --mr %d --session %s" % (info["mr"], info["since"], info["until"], info["mr"],
                                              sid if SESSION_RE.match(sid or "") else "<session-id>"))


def reconcile(runner, cwd, sid, branch, seen, opts, project=None, iid=None):
    """Advance the session state to the end of a record THIS session posted whose state write never
    happened.

    A hook killed after its POST landed (or a cost-table that failed on the response) leaves the record
    on the MR and the state behind it, so the session's next record would claim the same tokens again.
    A record is adopted only if it is the token user's, its window START equals this session's current
    orchestrator watermark (or its first entry, when it has none), and its end is not in the future: a
    record another session posted, or a hand-edited one, starts somewhere else and moves nothing. The
    agents advanced are the ones that record's window would have attributed. The hook calls this when
    the MR already has a cost comment; --retry calls it too, since it is what the hook's fail-soft
    message prints. Returns the end the state moved to, else None. A watermark never moves backwards (the
    start rule makes a record's end later than the watermark it starts at; write_state keeps the later).
    Only the expected failures (an unreadable state, a missing transcript) read as "nothing to
    reconcile"; any other exception propagates to the caller, which reports it.

    Records this code posts are settled by the write-ahead `pending` claim (resolve_pending), which also
    covers a landed post on a DIFFERENT MR; reconcile stays for a record with no pending entry: one posted
    by an older version, or after the state file was lost, where only the window-start rule can tie a
    record to this session."""
    opts = opts or Opts()
    with state_lock(sid):
        return _reconcile_safe(runner, cwd, sid, branch, seen, opts, project, iid)


def _reconcile_safe(runner, cwd, sid, branch, seen, opts, project, iid=None):
    """reconcile() with the session lock held: the expected failures read as nothing to adopt."""
    import transcript_usage as tu
    try:
        return _reconcile_locked(runner, cwd, sid, branch, seen, opts, project, tu, iid)
    except (StateError, OSError, ValueError):
        return None


def _reconcile_locked(runner, cwd, sid, branch, seen, opts, project, tu, iid=None):
    """reconcile() with the session lock held. `iid` is the MR whose notes `seen` are: the adopted record's
    window is then noted (note_record) for a sweep's pointer record to name."""
    user = glab_json("user", cwd)
    me = user.get("id") if isinstance(user, dict) else None
    if me is None or not SESSION_RE.match(sid or ""):
        return None
    state = read_state(config_root(), sid)
    expected = state["orchestrator_until"]
    if expected is None:
        expected = first_timestamp(tu.session_paths(sid, opts.projects_dir)[0])
    end = window_end(seen, me, now_utc(), expected)
    if not end:
        return None
    _, _, sdir, ids, state, _, err, _f = plan(runner, cwd, sid, None, branch, [], opts, end, project=project)
    if err:
        return None
    try:
        members = [a for a, _ in tu.subagent_files(sdir, ids)[0]] if ids else []
    except ValueError:
        members = list(ids)  # the post path falls back the same way; descendants then keep no watermark
    if not write_state(config_root(), sid, state, end, members):
        return None
    if isinstance(iid, int) and project:
        note_record(config_root(), sid, iid, project, expected, end)
    return end


def process(payload, opts=None, runner=run, project=None, until=None, posted_by=None, trust=None):
    """(message or None). Record 1 for the MR a `glab mr create` just opened.

    The hook's cwd is the SESSION's directory, so a session that started in repo X and ran
    `glab mr create` for repo Y would read X's MR with Y's iid. The project in the printed MR URL
    must therefore equal the project of the repo the hook runs in, or nothing is posted (`project`
    is given only by --retry, which runs inside the right checkout)."""
    OUTCOME["why"] = ""
    opts = opts or Opts()
    if payload.get("tool_name") not in (None, "Bash"):
        return quiet("not a Bash call")
    ti = payload.get("tool_input") or {}
    response = payload.get("tool_response")
    iid = mr_iid(ti.get("command", ""), response)
    backgrounded = False
    if iid is None:
        if not MR_CREATE_RE.search(ti.get("command", "") or ""):
            return quiet("not an MR create")
        backgrounded = backgrounded_call(ti, response)
        if not backgrounded:
            # Usually a failed create. A `> file` redirect or a shell `&` can open the MR and still print
            # no URL, but the hook cannot tell those apart from a failure, so all stay quiet on purpose.
            return quiet("glab mr create ran but no MR URL was printed")
    cwd = payload.get("cwd") or os.getcwd()
    sid = payload.get("session_id") or ""
    rc, _, _ = runner([sys.executable, os.path.join(HERE, "cost-ledger"), "enabled"], cwd)
    if rc != 0:
        return quiet("cost-ledger off or unreadable (enabled exit %d)" % rc)  # the opt-out
    if backgrounded:
        # No hook fires when the background task finishes, so say so now. No polling or API lookup, and
        # the session state is neither read nor advanced: --retry does all of that later.
        OUTCOME["why"] = "backgrounded before the MR URL"
        # Not retry_hint: the repo-project check below has not run, so "this repo" could be the wrong one.
        # The command match is textual, hence the conditional wording.
        return ("Record 1 (## Cost of this MR) is not posted: this command mentions glab mr create and was moved "
                "to the background before an MR URL was printed. If it opens an MR, then when that background task "
                "finishes, run this in a checkout of that MR's own project (its worktree): "
                "python3 scripts/post-mr-cost.py --retry --mr <iid> --session %s (docs/maintainers/cost-ledger.md)."
                % (sid if SESSION_RE.match(sid) else "<session-id>"))
    manual = retry_hint(iid, sid)
    if project is None:
        url_project, here = mr_project(payload.get("tool_response")), repo_project(runner, cwd)
        if here is None or url_project != here:
            return ("MR cost comment skipped for !%d: it was opened on %s, not on this session's repo (%s), so this "
                    "hook cannot read it. Run it in that project's checkout: python3 scripts/post-mr-cost.py "
                    "--retry --mr %d --session %s" % (iid, url_project or "an unknown project", here or "unknown",
                                                      iid, sid if SESSION_RE.match(sid) else "<session-id>"))
        project = here
    if not SESSION_RE.match(sid):
        return "MR cost comment skipped for !%d: no usable session id. %s" % (iid, manual)
    d, branch = mr_branch(iid, cwd, runner, project)
    if isinstance(d, dict) and OFF_MARKER_RE.search(str(d.get("description", ""))):
        return quiet("MR description carries cost-ledger: off")
    gitdir = git_common_dir(runner, cwd)
    if not gitdir:
        return "MR cost comment skipped for !%d: not in a git checkout. %s" % (iid, manual)
    cands, _dn = discover(runner, cwd, sid, branch, opts)  # read-only, before any lock: names the locks to take
    # Settle, read the watermarks, post, write them back: one post per session at a time, and the other
    # sessions whose subagents it may claim locked too, in sorted order (session_locks).
    with session_locks([sid] + sorted(cands) + pending_sessions(sid), own=sid) as locks:
        status, pend = resolve_pending(cwd, sid, locks)
        if status in ("unreadable", "badstate"):
            return "MR cost comment skipped for !%d: %s" % (iid, pending_refusal(status, pend, sid))
        seen = already_commented(iid, cwd, project)  # read inside the lock: another post may be landing this record
        if seen is None:
            return "MR cost comment not posted for !%d: could not read its notes (glab api failed). %s" % (iid, manual)
        if trust is not None:
            # The sweep (#3152) counts only notes by the token user or the MR's author: a heading
            # anyone else posted must not suppress the record. The hook keeps its older, more cautious rule.
            seen = [n for n in seen if n[1] is not None and n[1] in trust]
        if seen:
            _reconcile_safe(runner, cwd, sid, branch, seen, opts, project, iid)
            return quiet("a cost comment already exists")
        # The sweep (#3152) passes the MR's created_at: record 1 ends there, never at now.
        swept, until = until is not None, until or now_utc()
        since, excl, sdir, ids, state, notes, err, foreign = plan(runner, cwd, sid, gitdir, branch, [], opts, until,
                                                                  project=project, cands=cands, locks=locks)
        if err:
            return "MR cost comment skipped for !%d: %s. %s" % (iid, err, manual)
        if swept and excl and since >= until:
            # An earlier record of this session already measured past this MR's creation: point to it.
            why, ok = post_pointer(cwd, iid, project, sid, until, state, posted_by)
            if ok:
                return "Posted a pointer record on !%d: this session's window to %s was already counted (%s)." % (
                    iid, until, state["orchestrator_until"])
            return "MR cost comment skipped for !%d: %s. %s" % (iid, why, manual)
        if swept and since > until:
            return "MR cost comment skipped for !%d: nothing measurable before it was opened (%s). %s" % (iid, until, manual)
        why, ok = post_record(runner, cwd, iid, gitdir, sid, sdir, opts, since, excl, until, ids, state, branch, False, project,
                              foreign, posted_by=posted_by)
    if not ok:
        return "MR cost comment skipped for !%d: %s. %s" % (iid, why, manual)
    if swept:
        return "Posted the `## Cost of this MR` comment on !%d from session %s (window to %s).%s" % (
            iid, sid, until, " " + why if why else "")
    return "Posted the `## Cost of this MR` comment on !%d (opt out: scripts/cost-ledger off --local).%s" % (iid, " " + why if why else "")


def process_round(iid, sid, cwd, opts=None, runner=run, explicit=(), project=None):
    """Post `## Cost of this MR (#N) - record K` for work on an MR that already has record 1.

    Why a separate entry point: the PostToolUse hook only sees `glab mr create`. A fix round has no
    such event. The window is the session's own state (what no earlier record of this session
    claimed), whatever other sessions posted on the MR; the MR must already carry a readable record
    (cost-table.py --next-since). The record, its running total and the "never edit an earlier record"
    rule are cost-table.py's. Returns a message (never raises)."""
    opts = opts or Opts()
    manual = retry_hint(iid, sid)
    rc, _, _ = runner([sys.executable, os.path.join(HERE, "cost-ledger"), "enabled"], cwd)
    if rc != 0:
        return "cost-ledger is off or unreadable: no record posted for !%d." % iid
    if not SESSION_RE.match(sid or ""):
        return "Record skipped for !%d: no usable session id. %s" % (iid, manual)
    project = project or repo_project(runner, cwd)
    if project is None:
        return "Record skipped for !%d: this checkout has no readable `origin` remote to name its project. %s" % (iid, manual)
    d, branch = mr_branch(iid, cwd, runner, project)
    if isinstance(d, dict) and OFF_MARKER_RE.search(str(d.get("description", ""))):
        return "MR !%d carries `cost-ledger: off`: no record posted." % iid
    rc, out, _ = runner([sys.executable, os.path.join(HERE, "cost-table.py"), "--next-since", "--mr", str(iid), "--project", project], cwd)
    if rc != 0 or not TS_RE.match(out.strip()):  # the guard: a round needs a readable record on this MR to follow
        return "Record skipped for !%d: it has no readable record 1 to continue from. %s" % (iid, manual)
    gitdir = git_common_dir(runner, cwd)
    if not gitdir:
        return "Record skipped for !%d: not in a git checkout. %s" % (iid, manual)
    cands, _dn = discover(runner, cwd, sid, branch, opts)
    with session_locks([sid] + sorted(cands) + pending_sessions(sid), own=sid) as locks:
        status, pend = resolve_pending(cwd, sid, locks)
        if status in ("unreadable", "badstate"):
            return "Record skipped for !%d: %s" % (iid, pending_refusal(status, pend, sid))
        until = now_utc()
        since, excl, sdir, ids, state, notes, err, foreign = plan(runner, cwd, sid, gitdir, branch, explicit, opts, until, project,
                                                                  cands=cands, locks=locks)
        if err:
            return "Record skipped for !%d: %s. %s" % (iid, err, manual)
        if since > until:
            return "Record skipped for !%d: nothing measurable between %s and now. %s" % (iid, since, manual)
        why, ok = post_record(runner, cwd, iid, gitdir, sid, sdir, opts, since, excl, until, ids, state, branch, True, project,
                              foreign)
    if why in (NO_ORCH_USAGE, NO_ORCH_UNMEASURED):
        # Not a failure, so no retry hint: a retry would find the same empty window. Nothing moved.
        quiet(why)
        return "cost record: none (%s)" % why
    if not ok:
        return "Record skipped for !%d: %s. %s" % (iid, why, manual)
    return "Posted the cost record for this fix round on !%d (window %s to %s).%s" % (iid, since, until, " " + why if why else "")


def process_retry(iid, sid, cwd, opts=None, runner=run):
    """The command the fail-soft messages print: record 1 when the MR has no cost comment yet (the
    hook's work), else the next record (--round's). Both advance the session state."""
    project = repo_project(runner, cwd)
    if project is None:
        return "Retry skipped for !%d: this checkout has no readable `origin` remote to name its project." % iid
    if SESSION_RE.match(sid or ""):
        with session_locks([sid] + pending_sessions(sid), own=sid) as locks:
            status, pend = resolve_pending(cwd, sid, locks)
        if status in ("unreadable", "badstate"):
            return "Retry skipped for !%d: %s" % (iid, pending_refusal(status, pend, sid))
        if status == "adopted" and pend["mr"] == iid:
            return ("Retry posted nothing for !%d: its cost record (window end %s) had already landed; this "
                    "session's state now starts after it. Run --round for later work." % (iid, pend["until"]))
    seen = already_commented(iid, cwd, project)
    if seen is None:
        return "Retry skipped for !%d: could not read its notes (glab api failed)." % iid
    opts = opts or Opts()
    if seen:
        d, branch = mr_branch(iid, cwd, runner, project)
        moved = reconcile(runner, cwd, sid, branch, seen, opts, project, iid)
        if moved:
            # A record landed without this session's state moving: the state now starts after it, so a
            # round here would only count the same tokens again.
            return ("Retry posted nothing for !%d: its cost record (window end %s) had already landed; this "
                    "session's state now starts after it. Run --round for later work." % (iid, moved))
        return process_round(iid, sid, cwd, opts, runner, project=project)
    payload = {"tool_name": "Bash", "tool_input": {"command": "glab mr create"},
               "tool_response": "/-/merge_requests/%d" % iid, "session_id": sid, "cwd": cwd}
    return process(payload, opts, runner, project) or "Retry posted nothing for !%d: %s." % (iid, OUTCOME["why"] or "see mr-cost-hook.log")


def default_branches(runner, cwd):
    """Branch names a pin must never use: `main` and whatever origin/HEAD names."""
    rc, out, _ = runner(["git", "symbolic-ref", "--short", "refs/remotes/origin/HEAD"], cwd)
    names_ = {"main"}
    if rc == 0 and out.strip():
        names_.add(re.sub(r"^origin/", "", out.strip()))
    return names_


def process_measure(sid, cwd, branch, opts=None, runner=run, explicit=(), pin=False):
    """(stdout lines, stderr text, exit code) for --measure: the ledger lines for the window the next
    record would cover. Never posts and never moves a watermark, so /wave can ask at the go-ahead and the
    hook still claims the same tokens at `glab mr create`. Its only state writes are the pins (--pin) and
    settling a pending claim from an earlier post (committing it if the record landed, dropping it if
    not). A pin is written even when the pending claim cannot be settled. Exit 2 is a refusal or failure
    of --pin."""
    opts = opts or Opts()
    rc, _, _ = runner([sys.executable, os.path.join(HERE, "cost-ledger"), "enabled"], cwd)
    if rc != 0:
        return [], "cost-ledger is off or unreadable: nothing measured.\n", 0
    if not SESSION_RE.match(sid or ""):
        return [], "no usable session id (pass --session or set $CLAUDE_CODE_SESSION_ID).\n", 0
    gitdir = git_common_dir(runner, cwd)
    if not gitdir:
        return [], "not in a git checkout.\n", 0
    if not branch:
        rc, out, _ = runner(["git", "branch", "--show-current"], cwd)
        branch = out.strip() if rc == 0 else ""
    warn = ""
    project = repo_project(runner, cwd)
    if pin:
        if not explicit or not branch:
            return [], "--pin needs --agent <id> and a branch (run it in the branch's worktree).\n", 2
        if branch in default_branches(runner, cwd):
            return [], ("refusing to pin to the default branch %s: no MR has that source branch, so the pinned agents "
                        "would be left out of every real branch's record and their tokens never claimed. Run --pin in "
                        "the branch's own worktree (or pass --branch <name>).\n" % branch), 2
        if project is None:
            return [], "--pin needs this checkout's `origin` remote to name its project (pins are keyed project:branch).\n", 2
    elif explicit:
        warn = ("post-mr-cost: --agent without --pin applies to this run only; record 1 (the hook) will not "
                "attribute %s unless they are pinned (add --pin).\n" % ", ".join(sorted(set(explicit))))
    cands, disc_notes = discover(runner, cwd, sid, branch, opts)
    # The pins file is a read-modify-write, and a pending claim is settled before measuring; the other
    # sessions are locked so their watermarks read consistently (nothing of theirs is written here).
    with session_locks([sid] + sorted(cands) + pending_sessions(sid), own=sid) as locks:
        # A pin never moves a watermark, so it is written whether or not the pending claim can be settled
        # (the settle failure is reported below); only a genuine failure to write it is an error (exit 2).
        if pin:
            try:
                ok = write_pins(config_root(), sid, pin_key(project, branch), set(explicit))
            except StateError as e:
                return [], "this session's pinned agents are %s (%s).\n" % (e, _shown(config_root(), sid, ".pins.json")), 2
            if not ok:
                return [], "the pinned agents could not be written.\n", 2
            warn += "post-mr-cost: pinned %s to %s.\n" % (", ".join(sorted(set(explicit))), branch)
        status, pend = resolve_pending(cwd, sid, locks)
        if status in ("unreadable", "badstate"):
            return [], warn + "post-mr-cost: %s\n" % pending_refusal(status, pend, sid), 0
        if status:
            warn += ("post-mr-cost: a pending claim for !%d (window %s to %s) was %s before measuring; --measure "
                     "never posts.\n" % (pend["mr"], pend["since"], pend["until"],
                                          "found posted and committed" if status == "adopted" else "found unposted and dropped"))
        until = now_utc()
        since, excl, sdir, ids, state, notes, err, foreign = plan(runner, cwd, sid, gitdir, branch, explicit, opts, until,
                                                                  project=project, cands=cands, locks=locks)
        if err:
            return [], warn + err + ".\n", 0
        lines, split, _members, _empty = measure(runner, cwd, sid, sdir, opts, bound(since) if excl else since, until, ids,
                                                 state["agents"], foreign)
    if foreign["claims"]:
        notes.append("includes %d subagent(s) from %d other session(s); their orchestrators' %d unclaimed tokens are not counted"
                     % (sum(len(c["agents"]) for c in foreign["claims"].values()), len(foreign["claims"]), foreign["orchestrator"]))
    return lines, warn + "".join(split) + "".join("post-mr-cost: %s\n" % n for n in disc_notes + notes), 0


# --- the sweep: the reconciler that guarantees record 1 (#3152) -----------------
# The PostToolUse hook is the fast path and fires at one moment only. --sweep is what retries: for the
# origin project of the checkout it runs in, it posts record 1 on the token user's MRs that have none,
# whenever the creating session's transcript is on this machine. It reuses every guarantee above: the
# session's state, its pending claim and its locks, already_commented() re-read inside the lock, and
# one record per window. Its record 1 window ENDS AT the MR's created_at, never at now, so a sweep hours
# later does not fold the session's later work into this MR.

SWEEP_SINCE_DAYS = 14
SWEEP_RATE_SECONDS = 15 * 60
SWEEP_TIMEOUT = 300           # the detached run's hard limit, seconds ($COST_SWEEP_TIMEOUT overrides)
SWEEP_LIST_PAGES = 10
SWEEP_TRANSCRIPT_CAP = 256 << 20
TRAILER_SESSION_RE = re.compile(r"^Claude-Session:[ \t]*([0-9A-Za-z][0-9A-Za-z_-]{0,127})[ \t]*$", re.M)
TRAILER_HOST_RE = re.compile(r"^Claude-Host:[ \t]*([0-9a-f]{8})[ \t]*$", re.M)
# The tools that read a background task's output, and the input key naming the task (task_id, or bash_id).
TASK_OUTPUT_TOOLS = ("TaskOutput", "BashOutput")
RETRY_CMD_RE = re.compile(r"post-mr-cost\.py\s+--retry\s+--mr\s+(\d{1,9})(?!\d)")
RETRY_SESSION_RE = re.compile(r"--session(?:=|\s+)[\"']?([^\s\"']+)")
# Every transcript the sweep reads, in order: the self-test counts it (one read per transcript per sweep).
TRANSCRIPT_READS = []
SINCE_RE = re.compile(r"^(\d{1,4})d\Z")


def gl_ts(v):
    """A GitLab timestamp (`2026-12-14T10:00:00.123Z`, or with an offset) as a UTC `TS_FMT` string, to the
    second (floored), or None."""
    if not isinstance(v, str) or not v:
        return None
    try:
        d = datetime.datetime.fromisoformat(v.replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is None:
        return None
    return d.astimezone(datetime.timezone.utc).strftime(TS_FMT)


def host_id():
    import cost_host
    return cost_host.host_id()


def _api_list(path, cwd):
    """Every item of a paged GitLab list (100 a page, SWEEP_LIST_PAGES pages at most), or None when a page
    is unreadable."""
    out = []
    sep = "&" if "?" in path else "?"
    for page in range(1, SWEEP_LIST_PAGES + 1):
        items = glab_json("%s%sper_page=100&page=%d" % (path, sep, page), cwd)
        if not isinstance(items, list):
            return None
        out += [i for i in items if isinstance(i, dict)]
        if len(items) < 100:
            return out
    return out


def sweep_mrs(project, cwd, me, since_ts):
    """The token user's MRs that may need record 1: open, plus merged or closed since `since_ts`, oldest
    created first (each record's window then ends before the next one's). None when a list is unreadable."""
    base = "%s/merge_requests" % api_base(project)
    opened = _api_list("%s?state=opened&author_id=%d" % (base, me), cwd)
    recent = _api_list("%s?state=all&author_id=%d&updated_after=%s" % (base, me, urllib.parse.quote(since_ts)), cwd)
    if opened is None or recent is None:
        return None
    seen = {}
    for mr in opened + recent:
        iid = mr.get("iid")
        if not isinstance(iid, int) or isinstance(iid, bool) or iid in seen or not gl_ts(mr.get("created_at")):
            continue
        state = mr.get("state")
        if state != "opened":
            ended = gl_ts(mr.get("merged_at")) or gl_ts(mr.get("closed_at")) or gl_ts(mr.get("updated_at"))
            if not ended or ended < since_ts:
                continue
        seen[iid] = mr
    return sorted(seen.values(), key=lambda m: (gl_ts(m["created_at"]), m["iid"]))


def mr_trailers(project, iid, cwd):
    """(session ids, host ids) from the `Claude-Session:` / `Claude-Host:` trailers of the MR's commits, in
    first-seen order; (None, None) when the commits cannot be read. The commits list survives a squash merge."""
    commits = _api_list("%s/merge_requests/%d/commits" % (api_base(project), iid), cwd)
    if commits is None:
        return None, None
    sids, hosts = [], []
    for c in commits:
        msg = str(c.get("message") or "")
        for s in TRAILER_SESSION_RE.findall(msg):
            if s not in sids:
                sids.append(s)
        for h in TRAILER_HOST_RE.findall(msg):
            if h not in hosts:
                hosts.append(h)
    return sids, hosts


def _entries(path):
    """The JSON objects of a transcript, one per line; unreadable lines are skipped."""
    try:
        if os.path.getsize(path) > SWEEP_TRANSCRIPT_CAP:
            return
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                try:
                    e = json.loads(line)
                except ValueError:
                    continue
                if isinstance(e, dict):
                    yield e
    except OSError:
        return


def _result_text(entry, block):
    """A tool result's output as text: the entry's `toolUseResult` when it has one, else the block's content."""
    r = entry.get("toolUseResult")
    if r is None:
        r = block.get("content")
    if isinstance(r, list):
        r = "\n".join(str(x.get("text", "")) if isinstance(x, dict) else str(x) for x in r)
    return r if isinstance(r, (str, dict)) else json.dumps(r)


def in_roots(path, roots):
    """True when `path` (a transcript entry's cwd) is one of `roots` or inside one."""
    if not isinstance(path, str) or not path.startswith("/"):
        return False
    real = os.path.realpath(path)
    return any(real == r or real.startswith(r.rstrip("/") + "/") for r in roots or ())


def transcript_creates(path, project, roots=()):
    """{iid: timestamp} of every MR on `project` this session transcript created, read in one pass.

    Exact, from tool_use/tool_result pairs: a Bash `glab mr create` whose result printed the MR's URL in
    THIS project (mr_iid, mr_ref), or a create that went to the background (backgrounded) followed by a
    `post-mr-cost.py --retry --mr <iid>` command, or by a result of the task-output tool whose input names
    that create's `backgroundTaskId` and prints the MR's URL. A URL in any other place (a `glab mr view`,
    a brief, an Agent result) is not a create. The `--retry` command prints no URL, so it counts only when
    it names no other session (`--session` absent or this transcript's id) and ran with its cwd inside this
    repo (`roots`: the main checkout, its worktrees); with no roots it never counts. The first match of an
    iid wins."""
    TRANSCRIPT_READS.append(path)
    sid = os.path.basename(path)[:-6] if path.endswith(".jsonl") else None
    out, uses, bg, tasks = {}, {}, False, set()
    for e in _entries(path):
        content = (e.get("message") or {}).get("content") if isinstance(e.get("message"), dict) else None
        if not isinstance(content, list):
            continue
        when = e.get("timestamp") if isinstance(e.get("timestamp"), str) else "?"
        for b in content:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "tool_use" and isinstance(b.get("id"), str):
                ti = b.get("input") if isinstance(b.get("input"), dict) else {}
                uses[b["id"]] = (b.get("name"), ti)
                cmd = str(ti.get("command", ""))
                m = RETRY_CMD_RE.search(cmd) if b.get("name") == "Bash" else None
                if bg and m:
                    named = RETRY_SESSION_RE.findall(cmd)
                    if all(x == sid for x in named) and in_roots(e.get("cwd"), roots):
                        out.setdefault(int(m.group(1)), when)
            elif b.get("type") == "tool_result" and b.get("tool_use_id") in uses:
                name, ti = uses[b["tool_use_id"]]
                resp = _result_text(e, b)
                if name == "Bash":
                    cmd = str(ti.get("command", ""))
                    got = mr_iid(cmd, resp)
                    if got is not None and mr_ref(resp)[0] == project:
                        out.setdefault(got, when)
                    if MR_CREATE_RE.search(cmd) and got is None and backgrounded_call(ti, resp):
                        bg = True
                        task = resp.get("backgroundTaskId") if isinstance(resp, dict) else None
                        if isinstance(task, str) and task:
                            tasks.add(task)
                elif name in TASK_OUTPUT_TOOLS and (ti.get("task_id") or ti.get("bash_id")) in tasks:
                    # Only the output of THAT background task: any other tool's result that names the MR
                    # (an Agent report, a brief) is not this session's create.
                    proj, got = mr_ref(resp)
                    if proj == project and got is not None:
                        out.setdefault(got, when)
    return out


def creating_match(path, project, iid, roots=()):
    """The timestamp of the step in this session transcript that created !iid on `project`, else None
    (transcript_creates)."""
    return transcript_creates(path, project, roots).get(iid)


def claude_slug(path):
    """How Claude Code names a project's transcript directory: the absolute path, every character that is
    not a letter or a digit replaced by `-`."""
    return re.sub(r"[^A-Za-z0-9]", "-", os.path.abspath(path))


def repo_roots(runner, cwd):
    """Real paths a `--retry` command's cwd may be in to count as this repo's: the main checkout, the
    `scripts/wt` base beside it (`<repo>-wt`, so a torn-down worktree still counts) and every listed
    worktree."""
    out = set()
    gitdir = git_common_dir(runner, cwd)
    if gitdir and os.path.basename(gitdir.rstrip(os.sep)) == ".git":
        main = os.path.realpath(os.path.dirname(gitdir.rstrip(os.sep)))
        out.update((main, main + "-wt"))
    for path, _b in worktrees(runner, cwd):
        out.add(os.path.realpath(path))
    rc, top, _ = runner(["git", "rev-parse", "--show-toplevel"], cwd)
    if rc == 0 and top.strip():
        out.add(os.path.realpath(top.strip()))
    return sorted(out)


def slug_in_repo(slug, prefixes):
    """True when a transcript directory `slug` is one of this repo's: exactly a prefix, a `scripts/wt`
    worktree beside it (`<repo>-wt/<name>`, slug `<prefix>-wt-<name>`) or a Claude Code worktree inside it
    (`.claude/worktrees/<name>`, slug `<prefix>--claude-worktrees-<name>`). A sibling repo that only shares
    the path prefix (`<repo>-www`) is not."""
    return any(slug == p or slug.startswith(p + "-wt-") or slug.startswith(p + "--claude-worktrees-")
               for p in prefixes)


def repo_slugs(runner, cwd):
    """Slug prefixes of this repo's transcript directories: the main checkout (which also prefixes every
    `scripts/wt` worktree, `<repo>-wt/...`, including ones already torn down) and every listed worktree."""
    out = set()
    gitdir = git_common_dir(runner, cwd)
    if gitdir and os.path.basename(gitdir.rstrip(os.sep)) == ".git":
        out.add(claude_slug(os.path.dirname(gitdir.rstrip(os.sep))))
    for path, _b in worktrees(runner, cwd):
        out.add(claude_slug(path))
    rc, top, _ = runner(["git", "rev-parse", "--show-toplevel"], cwd)
    if rc == 0 and top.strip():
        out.add(claude_slug(top.strip()))
    return sorted(out)


def session_transcripts(projects_dir, prefixes):
    """{session id: transcript path} for the top-level transcripts in this repo's project dirs
    (slug_in_repo); a session found under two slugs is ambiguous and left out."""
    where = {}
    try:
        slugs = sorted(os.listdir(projects_dir))
    except OSError:
        return {}
    for slug in slugs:
        if not slug_in_repo(slug, prefixes):
            continue
        for p in glob.glob(os.path.join(glob.escape(os.path.join(projects_dir, slug)), "*.jsonl")):
            sid = os.path.basename(p)[:-6]
            if SESSION_RE.match(sid) and not os.path.islink(p):
                where.setdefault(sid, []).append(p)
    return {s: ps[0] for s, ps in where.items() if len(ps) == 1}


def trailer_transcript(projects_dir, sid):
    hits = [h for h in glob.glob(os.path.join(glob.escape(projects_dir), "*", glob.escape(sid) + ".jsonl"))
            if not os.path.islink(h)]
    return hits[0] if len(hits) == 1 else None


class CreateIndex:
    """The creates in this machine's transcripts, read once per sweep (#3152): each
    transcript is parsed at most once (transcript_creates), and the fallback directory scan builds one map
    iid -> sessions reused for every MR, so N MRs with no local create cost one pass, not N."""

    def __init__(self, project, projects_dir, prefixes, roots=()):
        self.project, self.projects_dir, self.prefixes, self.roots = project, projects_dir, prefixes, roots
        self.memo, self.by_iid, self.path_of = {}, None, {}

    def creates(self, path):
        if path not in self.memo:
            self.memo[path] = transcript_creates(path, self.project, self.roots)
        return self.memo[path]

    def scan_hits(self, iid):
        if self.by_iid is None:
            self.by_iid = {}
            for sid, p in sorted(session_transcripts(self.projects_dir, self.prefixes).items()):
                self.path_of.setdefault(sid, p)
                for i in self.creates(p):
                    self.by_iid.setdefault(i, []).append(sid)
        return self.by_iid.get(iid, [])

    def created_by(self, sid):
        """The iids session `sid` created, when its transcript was read."""
        p = self.path_of.get(sid)
        return self.creates(p) if p else {}


def find_creator(project, iid, trailer_sids, projects_dir, prefixes, index=None):
    """(session id, how, note): the session whose local transcript created the MR. `how` is `trailer` when a
    commit trailer named it, `scan` when the fallback directory scan found it; (None, None, why) otherwise.
    The trailer-named sessions are read first; two sessions that both match (a resumed or forked transcript
    repeats its history) with no trailer to choose between them is ambiguous, and nothing is posted. When a
    trailer-named session's transcript is on this machine but shows no create (its output went to a file, a
    pipe or `$(...)`), that is not "no local transcript": (None, "local", that session id), so the message
    can say --retry is needed by hand. `index` (a CreateIndex) is shared across a sweep's MRs."""
    index = index or CreateIndex(project, projects_dir, prefixes)
    local = None
    for sid in trailer_sids:
        if SESSION_RE.match(sid):
            p = trailer_transcript(projects_dir, sid)
            if p and index.creates(p).get(iid):
                index.path_of.setdefault(sid, p)
                return sid, "trailer", ""
            if p and local is None:
                local = sid
    hits = [sid for sid in index.scan_hits(iid) if sid not in trailer_sids]
    if len(hits) == 1:
        return hits[0], "scan", ""
    if hits:
        return None, None, "%d local sessions match its create and no commit trailer chooses one" % len(hits)
    if local:
        return None, "local", local
    return None, None, "no local transcript"


def records_path(root, sid):
    return os.path.join(root, "mr-cost-state", sid + ".records.json")


def note_record(root, sid, iid, project, since, until):
    """Append the window a landed record of this session claimed (the caller holds the session lock). The
    sweep's pointer record names it. Kept apart from the state file, whose schema stays as it is; at most
    the last 200 windows; a failure is ignored (the pointer then says it cannot name the record)."""
    try:
        with open(records_path(root, sid), encoding="utf-8") as f:
            doc = json.load(f)
        recs = doc.get("records") if isinstance(doc, dict) else None
        recs = recs if isinstance(recs, list) else []
    except (OSError, ValueError, RecursionError):
        recs = []
    recs = (recs + [{"mr": iid, "project": project, "since": since, "until": until}])[-200:]
    d = os.path.dirname(records_path(root, sid))
    try:
        fd, tmp = tempfile.mkstemp(prefix=".records-", suffix=".tmp", dir=d)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump({"schema": 1, "records": recs}, f, sort_keys=True)
        os.replace(tmp, records_path(root, sid))
    except OSError:
        pass


def covering_record(root, sid, project, at):
    """The landed record of this session whose window holds `at` ({'mr', 'project', 'since', 'until'}), or None."""
    try:
        with open(records_path(root, sid), encoding="utf-8") as f:
            recs = json.load(f).get("records")
    except (OSError, ValueError, RecursionError, AttributeError):
        return None
    for r in reversed(recs if isinstance(recs, list) else []):
        if (isinstance(r, dict) and r.get("project") == project and isinstance(r.get("mr"), int)
                and all(isinstance(r.get(k), str) and TS_RE.match(r[k]) for k in ("since", "until"))
                and r["since"] <= at <= r["until"]):
            return r
    return None


def post_pointer(cwd, iid, project, sid, created, state, host, api=None):
    """Record 1 for an MR whose creating session's window up to `created` an earlier record already claimed:
    no figures, only which record holds the tokens (`counted in !N record K, window S to U`). Nothing is
    claimed, so the session state does not move. (message, ok)."""
    ct = _cost_table()
    ref = covering_record(config_root(), sid, project, created)
    k = None
    if ref:
        me = glab_json("user", cwd)
        me = me.get("id") if isinstance(me, dict) else None
        notes = already_commented(ref["mr"], cwd, ref["project"]) or []
        for body, aid in notes:
            if me is None or aid != me:  # only this token user's records; another user's note can be forged
                continue
            rec = ct.parse_record(body)
            if rec and rec.get("start") == ref["since"] and rec.get("end") == ref["until"]:
                k = rec["k"]
    body = "\n".join(ct.pointer_lines(ref and ref["mr"], k, ref and ref["since"], ref and ref["until"],
                                      created, state["orchestrator_until"], host))
    old = ct.PROJECT["path"]
    ct.PROJECT["path"] = project
    try:
        rc, _out = (api or ct.glab_api)("POST", "projects/:id/merge_requests/%d/notes" % iid, {"body": body})
    finally:
        ct.PROJECT["path"] = old
    if rc != 0:
        return "the pointer record could not be posted (glab api exit %d)" % rc, False
    return "", True


def sweep_cache_path(root):
    return os.path.join(root, "mr-cost-sweep-cache.json")


def read_sweep_cache(root, project):
    """{iid string: True} of this project's merged or closed MRs already known to carry a record."""
    try:
        with open(sweep_cache_path(root), encoding="utf-8") as f:
            d = json.load(f)
        v = d.get(project) if isinstance(d, dict) else None
        return {k: True for k in v} if isinstance(v, list) else {}
    except (OSError, ValueError, RecursionError):
        return {}


def write_sweep_cache(root, project, iids):
    """Add `iids` to the project's has-a-record set, atomically. A lost update only costs a re-read."""
    try:
        with open(sweep_cache_path(root), encoding="utf-8") as f:
            d = json.load(f)
        d = d if isinstance(d, dict) else {}
    except (OSError, ValueError, RecursionError):
        d = {}
    have = d.get(project) if isinstance(d.get(project), list) else []
    d[project] = sorted(set(str(x) for x in have) | set(str(x) for x in iids), key=lambda s: (len(s), s))[-5000:]
    try:
        os.makedirs(root, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".sweep-cache-", suffix=".tmp", dir=root)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(d, f, sort_keys=True)
        os.replace(tmp, sweep_cache_path(root))
    except OSError:
        pass


def process_sweep(cwd, opts=None, runner=run, since_days=SWEEP_SINCE_DAYS, dry_run=False):
    """(lines, exit code). One line per MR that needed a record, saying what was done. Never raises."""
    opts = opts or Opts()
    rc, _, _ = runner([sys.executable, os.path.join(HERE, "cost-ledger"), "enabled"], cwd)
    if rc != 0:
        return ["sweep: the cost ledger is off or unreadable here; nothing swept."], 0
    project = repo_project(runner, cwd)
    if project is None:
        return ["sweep: this checkout has no readable `origin` remote to name its project."], 2
    host = host_id()
    if not host:
        return ["sweep: the host id cannot be written in the config dir ($CLAUDE_CONFIG_DIR or ~/.claude)."], 2
    me = glab_json("user", cwd)
    me = me.get("id") if isinstance(me, dict) else None
    if not isinstance(me, int) or isinstance(me, bool):
        return ["sweep: could not read the token user (glab api user failed)."], 2
    since_ts = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=since_days)).strftime(TS_FMT)
    mrs = sweep_mrs(project, cwd, me, since_ts)
    if mrs is None:
        return ["sweep: could not list %s's merge requests (glab api failed)." % project], 2
    cache = read_sweep_cache(config_root(), project)
    prefixes = repo_slugs(runner, cwd)
    index = CreateIndex(project, opts.projects_dir, prefixes, repo_roots(runner, cwd))
    lines, has_record, code = [], [], 0
    # Newest created first (#3152): MRs whose transcripts are on another machine are
    # never cached and would otherwise spend the hard timeout before a recent local MR is reached.
    order = mrs[::-1]
    done = set()

    def handle(mr):
        nonlocal code
        iid, state = mr["iid"], mr.get("state")
        if iid in done:
            return
        done.add(iid)
        if str(iid) in cache:
            return
        if OFF_MARKER_RE.search(str(mr.get("description") or "")):
            return
        seen = already_commented(iid, cwd, project)
        if seen is None:
            lines.append("!%d: its notes could not be read (glab api failed); not swept." % iid)
            code = 2
            return
        # Only a note by the token user or the MR's author counts as its record: anyone who can comment could
        # otherwise post the heading and suppress the record (the hook posts as whoever ran glab mr create).
        author = mr.get("author") if isinstance(mr.get("author"), dict) else {}
        seen = [n for n in seen if n[1] is not None and n[1] in (me, author.get("id"))]
        if seen:
            if state in ("merged", "closed"):
                has_record.append(iid)
            return
        sids, hosts = mr_trailers(project, iid, cwd)
        sid, how, why = find_creator(project, iid, sids or [], opts.projects_dir, prefixes, index)
        if sid is None and how == "local":
            lines.append("!%d (%s): no record; session %s is local but shows no create for !%d (its output did not reach "
                         "the transcript); run --retry by hand: python3 scripts/post-mr-cost.py --retry --mr %d --session %s." % (
                             iid, state, why, iid, iid, why))
            return
        if sid is None:
            lines.append("!%d (%s): no record and %s on this machine (host %s); Claude-Host in its commits: %s." % (
                iid, state, why, host, ", ".join(hosts) if hosts else ("unreadable" if hosts is None else "none")))
            return
        # Newest first, but a session's older MRs still post before its newer one: record 1's window ends
        # at its MR's created_at, so the newer record would otherwise claim the older one's window.
        for older in [m for m in order if m["iid"] in index.created_by(sid) and m["iid"] not in done
                      and (gl_ts(m["created_at"]), m["iid"]) < (gl_ts(mr["created_at"]), iid)][::-1]:
            handle(older)
        created = gl_ts(mr.get("created_at"))
        if dry_run:
            lines.append("!%d (%s): would post record 1 from session %s (found by %s), window ending %s." % (
                iid, state, sid, how, created))
            return
        payload = {"tool_name": "Bash", "tool_input": {"command": "glab mr create"},
                   "tool_response": "/-/merge_requests/%d" % iid, "session_id": sid, "cwd": cwd}
        msg = process(payload, opts, runner, project, until=created, posted_by=host,
                      trust={x for x in (me, author.get("id")) if isinstance(x, int)})
        lines.append("!%d (%s): %s" % (iid, state, msg or OUTCOME["why"] or "nothing posted"))
    for mr in order:
        handle(mr)
    if has_record:
        write_sweep_cache(config_root(), project, has_record)
    if not lines:
        lines.append("sweep: every MR of %s in the last %d days that needs a record has one, or is not this machine's." % (
            project, since_days))
    return lines, code


def sweep_stamp(root, project):
    import hashlib
    return os.path.join(root, "mr-cost-sweep", hashlib.sha256(project.encode("utf-8")).hexdigest()[:16] + ".stamp")


def sweep_background(cwd, runner=run, popen=None, now=None):
    """The SessionStart/SessionEnd entry: start `--sweep` DETACHED and return at once. Skips when this
    project was swept in the last SWEEP_RATE_SECONDS (a stamp file in the config dir). The check-and-claim
    of that stamp is serialized by a non-blocking flock on `<stamp>.lock` held through the launch, so any
    number of sessions starting together launch at most one sweep; a session that cannot take the lock
    stands down. The lock file is never deleted (deleting it would reopen the race). The child runs in
    its own session with stdin and stdout closed and a hard timeout (--hard-timeout). Returns a word for
    the self-test: started, recent, off, noproject or failed."""
    import time
    rc, _, _ = runner([sys.executable, os.path.join(HERE, "cost-ledger"), "enabled"], cwd)
    if rc != 0:
        return "off"
    project = repo_project(runner, cwd)
    if project is None:
        return "noproject"
    stamp = sweep_stamp(config_root(), project)
    now = time.time() if now is None else now
    lock_fd = None
    try:
        os.makedirs(os.path.dirname(stamp), exist_ok=True)
        lock_fd = os.open(stamp + ".lock", os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
        try:
            fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return "recent"  # another session is claiming the stamp right now
        return _launch_sweep(cwd, runner, popen, now, stamp)
    except OSError:
        return "failed"
    finally:
        if lock_fd is not None:
            os.close(lock_fd)  # closing releases the flock; the lock file stays


def _launch_sweep(cwd, runner, popen, now, stamp):
    """The claim and launch of sweep_background, run with the stamp's lock held."""
    try:
        try:
            if now - os.path.getmtime(stamp) < SWEEP_RATE_SECONDS:
                return "recent"
            os.remove(stamp)  # stale
        except FileNotFoundError:
            pass  # no stamp
        os.close(os.open(stamp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600))
        os.utime(stamp, (now, now))
    except OSError:
        return "failed"
    gitdir = git_common_dir(runner, cwd)
    log = os.path.join(gitdir, "mr-cost-sweep.log") if gitdir else os.devnull
    try:
        if log != os.devnull and os.path.getsize(log) > (256 << 10):
            os.replace(log, log + ".1")  # bounded, like mr-cost-hook.log
    except OSError:
        pass
    try:
        out = open(log, "a", encoding="utf-8")
    except OSError:
        out = open(os.devnull, "w")
    try:
        (popen or subprocess.Popen)([sys.executable, os.path.abspath(__file__), "--sweep", "--hard-timeout"],
                                    cwd=cwd, stdin=subprocess.DEVNULL, stdout=out, stderr=out,
                                    start_new_session=True, close_fds=True)
    except OSError:
        try:
            os.remove(stamp)  # nothing ran: do not hold the next session off for 15 minutes (lock still held)
        except OSError:
            pass
        return "failed"
    finally:
        out.close()
    return "started"


def arm_hard_timeout():
    """Kill this process's whole group (it and any hanging `glab`) after $COST_SWEEP_TIMEOUT seconds. Only
    the detached child arms it, and it is its group's leader (start_new_session), so nothing else dies."""
    import signal
    try:
        secs = int(os.environ.get("COST_SWEEP_TIMEOUT", SWEEP_TIMEOUT))
    except ValueError:
        secs = SWEEP_TIMEOUT
    secs = max(1, min(secs, 3600))

    def boom(_sig, _frm):
        try:
            if os.getpgrp() == os.getpid():
                os.killpg(os.getpid(), signal.SIGKILL)
        finally:
            os._exit(124)
    signal.signal(signal.SIGALRM, boom)
    signal.alarm(secs)


def cli_main(argv):
    import argparse
    ap = argparse.ArgumentParser(prog="post-mr-cost.py")
    ap.add_argument("--round", action="store_true")
    ap.add_argument("--retry", action="store_true")
    ap.add_argument("--pin", action="store_true")
    ap.add_argument("--measure", action="store_true")
    ap.add_argument("--mr", type=int)
    ap.add_argument("--branch", default="")
    ap.add_argument("--agent", action="append", default=[])
    ap.add_argument("--session", default=os.environ.get("CLAUDE_CODE_SESSION_ID", ""))
    ap.add_argument("--sweep", action="store_true")
    ap.add_argument("--since", default="%dd" % SWEEP_SINCE_DAYS)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--background", action="store_true")
    ap.add_argument("--hard-timeout", action="store_true")
    a = ap.parse_args(argv)
    if a.sweep:
        m = SINCE_RE.match(a.since)
        if a.round or a.retry or a.measure or a.mr or a.agent or a.pin or not m or int(m.group(1)) < 1:
            ap.error("--sweep takes only [--since <N>d] [--dry-run] [--background]")
        if a.background:
            sweep_background(os.getcwd())
            return 0
        if a.hard_timeout:
            arm_hard_timeout()
        lines, rc = process_sweep(os.getcwd(), since_days=int(m.group(1)), dry_run=a.dry_run)
        for l in lines:
            print(l)
        sys.stdout.flush()
        return rc
    import transcript_usage as tu
    bad = [x for x in a.agent if not tu.AGENT_ID_RE.match(x)]
    if bad or a.since != "%dd" % SWEEP_SINCE_DAYS or a.dry_run or a.background or a.hard_timeout \
            or [a.round, a.measure, a.retry].count(True) != 1 or ((a.round or a.retry) and not a.mr) \
            or (a.pin and not a.measure):
        ap.error("exactly one of --round or --retry (each needs --mr) or --measure [--pin]; --agent takes an agentId")
    if a.retry:
        print(process_retry(a.mr, a.session, os.getcwd()))
        return 0
    if a.round:
        print(process_round(a.mr, a.session, os.getcwd(), explicit=a.agent))
        return 0
    lines, err, rc = process_measure(a.session, os.getcwd(), a.branch, explicit=a.agent, pin=a.pin)
    sys.stderr.write(err)
    for l in lines:
        print(l)
    return rc


def log_firing(cwd, payload, msg):
    """Append one line to <git common dir>/mr-cost-hook.log for a `glab mr create` the hook saw.

    Why: every skip used to be silent, so 'the hook never fired' and 'the hook fired and skipped'
    looked identical. No command text, token or transcript content is logged: only the time, the
    session id, the MR iid (when printed) and a fixed outcome string.
    """
    try:
        rc, out, _ = run(["git", "rev-parse", "--git-common-dir"], cwd, timeout=15)
        base = os.path.abspath(os.path.join(cwd, out.strip())) if rc == 0 and out.strip() else tempfile.gettempdir()
        path = os.path.join(base, "mr-cost-hook.log")
        try:
            if os.path.getsize(path) > (256 << 10):
                os.replace(path, path + ".1")
        except OSError:
            pass
        iid = mr_iid((payload.get("tool_input") or {}).get("command", ""), payload.get("tool_response"))
        outcome = (msg or OUTCOME["why"] or "silent").replace("\n", " ")[:300]
        sid = payload.get("session_id") or "-"
        sid = sid if SESSION_RE.match(str(sid)) else "-"
        with open(path, "a", encoding="utf-8") as f:
            f.write("%s session=%s mr=%s outcome=%s\n" % (now_utc(), sid, iid if iid else "-", outcome))
    except Exception:  # noqa: BLE001 - logging must never break the hook
        pass


def main():
    try:
        payload = json.load(sys.stdin)
        msg = process(payload) if isinstance(payload, dict) else None
        if isinstance(payload, dict) and MR_CREATE_RE.search((payload.get("tool_input") or {}).get("command", "") or ""):
            log_firing(payload.get("cwd") or os.getcwd(), payload, msg)
    except Exception as e:  # noqa: BLE001 - a hook must never break the tool call it follows
        try:
            iid = mr_iid((payload.get("tool_input") or {}).get("command", ""), payload.get("tool_response"))
            sid = payload.get("session_id") or ""
        except Exception:  # noqa: BLE001 - payload may be the thing that was malformed
            iid, sid = None, ""
        msg = "MR cost comment hook errored (%s). %s" % (type(e).__name__, retry_hint(iid, sid))
        OUTCOME["why"] = "errored: " + type(e).__name__
    if msg:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": msg}}))
    return 0


# --- self-test -----------------------------------------------------------------------------

GOLDEN = os.path.join(HERE, "tests", "cost-ledger-golden")


def golden_cases(check):
    """Replay scripts/tests/cost-ledger-golden/ through the real hook, --round, state and cost-table
    with a fake `glab` (no network) and a temp git dir, and compare with expected.json.

    The fixture is one synthetic session whose records must not overlap: see its scenario.json."""
    import shutil
    import importlib.util
    with open(os.path.join(GOLDEN, "scenario.json"), encoding="utf-8") as f:
        sc = json.load(f)
    with open(os.path.join(GOLDEN, "expected.json"), encoding="utf-8") as f:
        ex = json.load(f)
    tmp = tempfile.mkdtemp(prefix="cost-golden-")
    saved_path, saved_env, saved_now = os.environ.get("PATH", ""), dict(os.environ), globals()["now_utc"]
    try:
        bindir = os.path.join(tmp, "bin")
        os.makedirs(bindir)
        shim = os.path.join(bindir, "glab")
        with open(shim, "w", encoding="utf-8") as f:
            f.write('#!/bin/sh\nexec "%s" "%s" "$@"\n' % (sys.executable, os.path.join(GOLDEN, "fake-glab.py")))
        os.chmod(shim, 0o700)  # owner-only exec is enough for a test shim
        gstate = os.path.join(tmp, "glab-state.json")
        with open(gstate, "w", encoding="utf-8") as f:
            json.dump({"mrs": sc["mrs"], "notes": {}, "next_id": 1}, f)
        repo = os.path.join(tmp, "wt-fixture")
        subprocess.run(["git", "init", "-q", repo], check=True)
        subprocess.run(["git", "-C", repo, "remote", "add", "origin", "https://example.test/g/p.git"], check=True)
        empty = os.path.join(tmp, "gitconfig")
        open(empty, "w").close()
        os.environ.update({"PATH": bindir + os.pathsep + saved_path, "FAKE_GLAB_STATE": gstate, "FAKE_GLAB_PROJECT": urllib.parse.quote("g/p", safe=""),
                           "CLAUDE_CONFIG_DIR": os.path.join(tmp, "claude-config"),
                           "GIT_CONFIG_GLOBAL": empty, "GIT_CONFIG_NOSYSTEM": "1"})
        rc, _, _ = run([sys.executable, os.path.join(HERE, "cost-ledger"), "enabled"], repo)
        check("golden: needs the cost ledger on in this checkout (scripts/cost-ledger status)", rc == 0, "enabled exit %d" % rc)
        if rc != 0:
            return
        projects = os.path.join(tmp, "projects")
        shutil.copytree(os.path.join(GOLDEN, "projects"), projects)
        opts = Opts(projects, os.path.join(GOLDEN, "prices.json"), sc["today"])
        spec = importlib.util.spec_from_file_location("cost_table_golden", os.path.join(HERE, "cost-table.py"))
        ct = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ct)
        gitdir = git_common_dir(run, repo)
        cfg = config_root()
        sid = sc["session"]
        bodies, errs = [], []

        def crun(cmd, cwd, env=None, timeout=300):
            """run(), keeping the stderr of the three measuring scripts: the per-model split."""
            rc_, out_, err_ = run(cmd, cwd, env, timeout)
            if any(os.path.basename(c) in ("subagent-tokens.py", "orchestrator-tokens.py", "est-cost.py") for c in cmd[:2]):
                errs.append(err_)
            return rc_, out_, err_

        def hook_payload(mr):
            return {"tool_name": "Bash", "tool_input": {"command": "glab mr create --yes"},
                    "tool_response": {"stdout": "https://example.test/g/p/-/merge_requests/%d\n" % mr},
                    "session_id": sid, "cwd": repo}

        for step in sc["steps"]:
            globals()["now_utc"] = lambda t=step["at"]: t
            want = ex["steps"][step["name"]]
            if step["kind"] == "pin":
                lines, _err, _rc = process_measure(sid, repo, step["branch"], opts, crun, step["agents"], pin=True)
                check("golden %s: --measure --pin prints the window's ledger lines" % step["name"], lines == want["lines"], repr(lines))
                check("golden %s: --measure advances nothing" % step["name"],
                      json.loads(open(state_path(cfg, sid), encoding="utf-8").read()) == want["state"])
                check("golden %s: the pin is recorded for that branch" % step["name"],
                      read_pins(cfg, sid) == {pin_key("g/p", step["branch"]): step["agents"]}, repr(read_pins(cfg, sid)))
                continue
            if step["kind"] == "foreign":
                # A session in this repo ran `glab mr create` for ANOTHER project: nothing may be read or posted.
                before = open(gstate + ".log", encoding="utf-8").read() if os.path.exists(gstate + ".log") else ""
                payload = hook_payload(step["mr"])
                payload["tool_response"] = {"stdout": "https://example.test/%s/-/merge_requests/%d\n" % (step["project"], step["mr"])}
                msg = process(payload, opts, crun) or ""
                after = open(gstate + ".log", encoding="utf-8").read() if os.path.exists(gstate + ".log") else ""
                check("golden %s: skipped, naming the project and the --retry command to run there" % step["name"],
                      step["project"] in msg and "--retry --mr %d" % step["mr"] in msg and "--session %s" % sid in msg
                      and not msg.startswith("Posted"), msg)
                check("golden %s: no glab call at all" % step["name"], after == before)
                check("golden %s: the state is untouched" % step["name"],
                      json.loads(open(state_path(cfg, sid), encoding="utf-8").read()) == want["state"])
                continue
            if step["kind"] == "hook":
                msg = process(hook_payload(step["mr"]), opts, crun) or ""
            elif step["kind"] == "retry":
                # The first attempt cannot read the notes: it must print a command that works.
                real = globals()["already_commented"]
                globals()["already_commented"] = lambda iid, cwd, project: None
                try:
                    hint = process(hook_payload(step["mr"]), opts, crun) or ""
                finally:
                    globals()["already_commented"] = real
                m = re.search(r"python3 scripts/post-mr-cost\.py --retry --mr (\d+)", hint)
                check("golden %s: the fail-soft message prints a post-mr-cost.py --retry command, with the session" % step["name"],
                      m is not None and int(m.group(1)) == step["mr"] and "cost-table.py" not in hint
                      and "--session %s" % sid in hint, hint)
                msg = process_retry(int(m.group(1)), sid, repo, opts, crun) if m else ""
            else:
                msg = process_round(step["mr"], sid, repo, opts, crun)
            with open(gstate, encoding="utf-8") as f:
                notes = json.load(f)["notes"].get(str(step["mr"]), [])
            check("golden %s: posted" % step["name"], msg.startswith("Posted"), msg)
            body = notes[-1]["body"] if notes else ""
            bodies.append(body)
            rec = ct.parse_record(body) or {}
            tot = rec.get("total", {})
            check("golden %s: record number" % step["name"], rec.get("k") == want["record"], repr(rec.get("k")))
            check("golden %s: total tokens and cost" % step["name"],
                  tot.get(("tok", "all")) == want["total_tokens"] and str(tot.get(("usd", "all"))) == want["total_usd"], repr(tot))
            for line in want["rows"]:
                check("golden %s: row %s" % (step["name"], line[:30]), line in body.split("\n"), body)
            for text in want["contains"]:
                check("golden %s: contains %s" % (step["name"], text[:40]), text in body, body)
            for text in want.get("absent", []):
                check("golden %s: does not contain %s" % (step["name"], text[:40]), text not in body, body)
            for text in ex["forbidden_anywhere"]:
                check("golden %s: never %s" % (step["name"], text), text not in body, body)
            table = [l for l in body.split("\n") if l.startswith("|")]
            for text in ex["forbidden_in_table"]:
                check("golden %s: no %s in a table row" % (step["name"], text), not any(text in l for l in table), "\n".join(table))
            check("golden %s: state after" % step["name"], json.loads(open(state_path(cfg, sid), encoding="utf-8").read()) == want["state"],
                  open(state_path(cfg, sid), encoding="utf-8").read())
        split = "".join(errs)
        check("golden: the per-model split carries real model lines", "model claude-sonnet-5-5" in split and "model claude-opus-5-5" in split, split)
        check("golden: the per-model split has no `model unknown` line (an all-zero <synthetic> row is dropped at the parser)",
              "model unknown" not in split and "<synthetic>" not in split, split)
        # --retry on an MR that already has a cost comment is the next record's job (--round).
        globals()["now_utc"] = lambda: "2026-11-07T13:01:00Z"
        again = process_retry(11, sid, repo, opts, crun)
        check("golden: --retry on an MR with a cost comment goes the --round way, and says why nothing was posted "
              "(an empty orchestrator window is `cost record: none`, #2601)",
              again == "cost record: none (%s)" % NO_ORCH_USAGE, again)
        _l, warn_err, _rc = process_measure(sid, repo, "feat/101-a", opts, crun, ["c1000000000000001"])
        check("golden: --measure --agent without --pin warns that the hook will not attribute it",
              "will not attribute c1000000000000001 unless they are pinned" in warn_err and warn_err.count("record 1 (the hook)") == 1, warn_err)
        calls_log = open(gstate + ".log", encoding="utf-8").read()
        check("golden: every glab call names its project (no `:id` anywhere) and the fake accepted them all",
              calls_log.strip() != "" and ":id" not in calls_log and "projects/g%2Fp/" in calls_log, calls_log[:300])
        # No token is claimed twice: the records add up to the session's usage in [start, last until].
        import transcript_usage as tu
        last = tu.parse_time(sc["steps"][-1]["at"])
        every, seen = 0, set()
        for path in sorted(glob.glob(os.path.join(projects, "**", "*.jsonl"), recursive=True)):
            for line in open(path, encoding="utf-8"):
                e = json.loads(line)
                u = (e.get("message") or {}).get("usage") if e.get("type") == "assistant" else None
                if not u or e["message"]["id"] in seen or tu.parse_time(e["timestamp"]) > last:
                    continue
                seen.add(e["message"]["id"])
                every += sum(u.get(k, 0) for k in tu.FIELDS)
        got = sum(((ct.parse_record(b) or {}).get("total", {}).get(("tok", "all")) or 0) for b in bodies)
        check("golden: the records add up to the session's usage (nothing claimed twice, nothing dropped)",
              got == every == ex["session_total_tokens"], "records %d, transcripts %d, expected %d" % (got, every, ex["session_total_tokens"]))
        # The legacy shared marker is never read: a stale one must not move any window.
        marker = os.path.join(gitdir, "mr-cost-last-until")
        open(marker, "w").write("2999-01-01T00:00:00Z\n")
        st = read_state(cfg, sid)
        check("golden: the state is global, not in the repo: nothing under the git dir",
              not os.path.exists(os.path.join(gitdir, "mr-cost-state")) and os.path.exists(state_path(cfg, sid)))
        check("golden: a legacy mr-cost-last-until marker is not read", st["orchestrator_until"] == sc["steps"][-1]["at"], repr(st))
        # A POST that landed without the state moving (the hook was killed, cost-table failed on the
        # response): a later run adopts the record, but only a record THIS session posted, i.e. one whose
        # window starts at the session's current watermark.
        seen11 = already_commented(11, repo, "g/p")
        spath = state_path(cfg, sid)
        def plain(doc):
            return {"orchestrator_until": doc["orchestrator_until"], "agents": doc["agents"]}
        before_rec2 = plain(ex["steps"]["b-record-1"]["state"])   # the state just before a-record-2 was posted
        after_rec2 = plain(ex["steps"]["a-record-2"]["state"])    # ... and the one that post leaves
        want_end = after_rec2["orchestrator_until"]
        globals()["now_utc"] = lambda: "2026-11-07T13:30:00Z"

        def roll_back(doc):
            with open(spath, "w", encoding="utf-8") as f:
                json.dump(dict(doc, schema=1), f)

        def notes_n():
            return len(json.load(open(gstate, encoding="utf-8"))["notes"]["11"])

        def note_bodies_11():
            return [n["body"] for n in json.load(open(gstate, encoding="utf-8"))["notes"]["11"]]
        n_before = notes_n()
        roll_back(before_rec2)
        reconcile(run, repo, sid, "feat/101-a", [(b, 8) for b, _ in seen11], opts, "g/p")
        check("golden: reconcile ignores a record by another user", read_state(cfg, sid) == before_rec2)
        check("golden: reconcile ignores a record dated in the future (and one that starts elsewhere)",
              window_end(seen11, 7, "2026-11-07T11:30:00Z", "2026-11-07T11:00:00Z") is None
              and window_end(seen11, 7, "2026-11-07T13:30:00Z", "2026-11-07T11:00:00Z") == want_end
              and window_end(seen11, 7, "2026-11-07T13:30:00Z", "2026-11-07T10:30:00Z") is None)
        old_form = [(re.sub(r"- Window: \S+ to (\S+)\. .*", r"- Window end: \1. Both figures stop at the go-ahead to push.", b), a) for b, a in seen11]
        reconcile(run, repo, sid, "feat/101-a", old_form, opts, "g/p")
        check("golden: a record with no `Window: S to U` line (the older form) is never adopted", read_state(cfg, sid) == before_rec2)
        roll_back(dict(before_rec2, orchestrator_until="2026-11-07T10:30:00Z"))
        elsewhere = read_state(cfg, sid)
        hook_other = process(hook_payload(11), opts, crun)
        check("golden: a record another session posted (its window starts at a different watermark) moves nothing: "
              "the hook posts nothing and leaves the state alone",
              hook_other is None and notes_n() == n_before and read_state(cfg, sid) == elsewhere, repr(read_state(cfg, sid)))
        roll_back(before_rec2)
        rpath = records_path(cfg, sid)
        saved_recs = open(rpath, "rb").read() if os.path.exists(rpath) else None
        if saved_recs is not None:
            os.remove(rpath)  # so only reconcile can note the window
        moved = reconcile(run, repo, sid, "feat/101-a", seen11, opts, "g/p", 11)
        check("golden: reconcile adopts this session's landed record: the orchestrator and the record's agents move to its end",
              moved == want_end and read_state(cfg, sid) == after_rec2, repr(read_state(cfg, sid)))
        check("golden: reconcile notes the adopted record's window for a sweep's pointer (#3152)",
              covering_record(cfg, sid, "g/p", want_end) == {"mr": 11, "project": "g/p", "since": before_rec2["orchestrator_until"],
                                                            "until": want_end}, repr(covering_record(cfg, sid, "g/p", want_end)))
        if saved_recs is not None:
            with open(rpath, "wb") as f:
                f.write(saved_recs)
        reconcile(run, repo, sid, "feat/101-a", seen11[:1], opts, "g/p")
        check("golden: reconcile never moves the state backwards", read_state(cfg, sid) == after_rec2)
        # The hook: the MR already has the record, the state was rolled back to before it. Nothing is posted and the
        # state moves to what the post would have left.
        roll_back(before_rec2)
        hook_msg = process(hook_payload(11), opts, crun)
        check("golden: the hook on an MR whose record landed posts nothing and moves the state to its end",
              hook_msg is None and notes_n() == n_before and read_state(cfg, sid) == after_rec2, repr((hook_msg, read_state(cfg, sid))))
        # --retry after a landed POST runs the same reconcile: no further record (a round would re-count the agents
        # the landed record measured), and the state moves.
        roll_back(before_rec2)
        retried = process_retry(11, sid, repo, opts, crun)
        check("golden: --retry after a landed POST posts nothing, says the record had landed, and moves the state",
              notes_n() == n_before and "had already landed" in retried and read_state(cfg, sid) == after_rec2, repr((retried, read_state(cfg, sid))))
        # --retry from the CLI passes no opts: it must still reconcile (a missing default read as "nothing to adopt" and fell through to a round).
        seen_opts = []
        real_reconcile = globals()["reconcile"]
        globals()["reconcile"] = lambda runner_, cwd_, sid_, branch_, seen_, opts_, project_=None, iid_=None: seen_opts.append(opts_) or None
        try:
            process_retry(11, sid, repo, None, crun)
        finally:
            globals()["reconcile"] = real_reconcile
        check("golden: process_retry defaults its opts (the CLI passes none)", len(seen_opts) == 1 and isinstance(seen_opts[0], Opts), repr(seen_opts))
        roll_back(before_rec2)
        retried_cli = process_retry(11, sid, repo, None, crun)
        check("golden: --retry without opts still reconciles against the default projects dir or says nothing is measurable, never raises",
              isinstance(retried_cli, str))
        # An unexpected failure inside reconcile is reported, not swallowed as "nothing to reconcile".
        real_gj = globals()["glab_json"]

        def boom(path, cwd):
            raise RuntimeError("unexpected")
        globals()["glab_json"] = boom
        try:
            reconcile(run, repo, sid, "feat/101-a", seen11, opts, "g/p")
            raised = False
        except RuntimeError:
            raised = True
        finally:
            globals()["glab_json"] = real_gj
        check("golden: an unexpected exception in reconcile propagates (only expected failures read as nothing to adopt)", raised)
        # Another session's record must not hide THIS session's spend. Model a real foreign record: this MR's
        # record 2 covers 11:00 to 12:00, but THIS session's watermark is 11:30 (a different session posted it), so
        # the next record still starts at 11:30 (no clamp to the MR's latest record end), and the running total
        # sums the records whatever their windows (non-overlapping in tokens, not in time).
        roll_back(dict(before_rec2, orchestrator_until="2026-11-07T11:30:00Z"))
        # #2601: a round whose orchestrator window is empty while subagents have usage in it (agents at 11:40,
        # 11:45 and 11:50; the orchestrator's next entry is 12:00). It used to post a record with every cost cell
        # n/a, whose n/a total broke the running total of every later record. Now: no POST, the state file is
        # byte-identical (no watermark moves, no pending claim), one reason line, and the usage is left for the
        # round below, which posts as before.
        EMPTY_LINE = "cost record: none (%s)" % NO_ORCH_USAGE
        UNMEAS_LINE = "cost record: none (%s)" % NO_ORCH_UNMEASURED

        def failing_orch(cmd, cwd_, env=None, timeout=300):
            """crun, except orchestrator-tokens.py fails as an unreadable transcript does (exit 2)."""
            if any(os.path.basename(c) == "orchestrator-tokens.py" for c in cmd[:2]):
                return 2, "", "ERROR: could not read the transcript\n"
            return crun(cmd, cwd_, env, timeout)

        def empty_window(fn, label, want_line=EMPTY_LINE, want_why=NO_ORCH_USAGE):
            # Each case starts from the same saved state and glab notes, so "no POST" and "byte-identical" are
            # meaningful on their own and not a leftover of an earlier case (with the guard removed an earlier
            # case would post first and a later one would pass vacuously).
            globals()["now_utc"] = lambda: "2026-11-07T11:59:00Z"
            raw0, graw0 = open(spath, "rb").read(), open(gstate, "rb").read()
            log0 = open(gstate + ".log", encoding="utf-8").read()
            n0_ = notes_n()
            OUTCOME["why"] = ""
            out = fn()
            new_calls = open(gstate + ".log", encoding="utf-8").read()[len(log0):]
            check("golden #2601 %s: an empty orchestrator window posts nothing (no POST call, no new note)" % label,
                  notes_n() == n0_ and "POST" not in new_calls, repr(new_calls))
            check("golden #2601 %s: the state file is byte-identical (no watermark, agent watermark or pending claim moved)" % label,
                  open(spath, "rb").read() == raw0, open(spath, encoding="utf-8").read())
            check("golden #2601 %s: it prints the one reason line and logs the reason as a quiet outcome" % label,
                  out == want_line and OUTCOME["why"] == want_why, repr((out, OUTCOME["why"])))
            with open(spath, "wb") as f:
                f.write(raw0)
            with open(gstate, "wb") as f:
                f.write(graw0)
        empty_window(lambda: process_round(11, sid, repo, opts, crun), "--round")
        empty_window(lambda: process_retry(11, sid, repo, opts, crun), "--retry record K")
        # Any other orchestrator-tokens.py failure with subagent usage in the window takes the same no-post path
        # (record K never posts without an orchestrator row), with its own fixed reason.
        empty_window(lambda: process_round(11, sid, repo, opts, failing_orch), "--round, orchestrator-tokens exit 2",
                     UNMEAS_LINE, NO_ORCH_UNMEASURED)
        # Record 1 (round_k False) is unchanged: the same failure does not stop it.
        real_pm = globals()["post_record"]
        rec1_seen = []

        def as_record_1(*a, **k):
            r = real_pm(*(a[:13] + (False,) + a[14:]), **k)
            rec1_seen.append(r)
            return r
        globals()["post_record"] = as_record_1
        raw_r1, graw_r1 = open(spath, "rb").read(), open(gstate, "rb").read()
        try:
            process_round(11, sid, repo, opts, failing_orch)
        finally:
            globals()["post_record"] = real_pm
            with open(spath, "wb") as f:
                f.write(raw_r1)
            with open(gstate, "wb") as f:
                f.write(graw_r1)
        check("golden #2601 record 1: an orchestrator-tokens failure does not take the record-K no-post path",
              len(rec1_seen) == 1 and rec1_seen[0][0] not in (NO_ORCH_USAGE, NO_ORCH_UNMEASURED), repr(rec1_seen))
        # The same through the CLI: exit 0 and the line on stdout.
        globals()["now_utc"] = lambda: "2026-11-07T11:59:00Z"
        raw_cli, cli_out = open(spath, "rb").read(), io.StringIO()
        real_pr = globals()["process_round"]
        globals()["process_round"] = lambda iid_, sid_, cwd_, opts_=None, runner_=run, explicit=(), project=None: \
            real_pr(iid_, sid_, repo, opts, crun, explicit, project)
        try:
            with contextlib.redirect_stdout(cli_out):
                cli_rc = cli_main(["--round", "--mr", "11", "--session", sid])
        finally:
            globals()["process_round"] = real_pr
        check("golden #2601 CLI: `--round` on an empty orchestrator window exits 0 with the reason line and moves nothing",
              cli_rc == 0 and cli_out.getvalue() == "cost record: none (%s)\n" % NO_ORCH_USAGE and open(spath, "rb").read() == raw_cli,
              repr((cli_rc, cli_out.getvalue())))
        check("golden #2601: the empty-window detection is exit 1 WITH the no-usage text; a missing transcript (exit 2) is not it",
              no_orchestrator_usage(1, "FAIL: no orchestrator usage in the window; check the transcript and --since/--until\n")
              and not no_orchestrator_usage(2, "ERROR: session x: 0 transcripts under /p (need exactly 1)\n")
              and not no_orchestrator_usage(1, "") and not no_orchestrator_usage(0, ""))
        # #2810: the same empty orchestrator window (11:30 to 11:59, subagent usage at 11:40-11:50) as the RECORD 1
        # of a new MR on the same branch: one session opening a second MR seconds after the first (!2196, !2199).
        # It used to post every USD cell n/a, the Subagents row included. Now the Subagents row is priced, the
        # Orchestrator row reads `none in the window` and the Total is real, so the next record's running total works.
        # An orchestrator transcript that cannot be read still prices nothing for it: n/a, never 0, total partial.
        raw_2810, graw_2810 = open(spath, "rb").read(), open(gstate, "rb").read()
        gs = json.load(open(gstate, encoding="utf-8"))
        gs["mrs"]["16"] = {"iid": 16, "description": "", "source_branch": "feat/101-a"}
        with open(gstate, "w", encoding="utf-8") as f:
            json.dump(gs, f)
        graw16 = open(gstate, "rb").read()

        def notes16():
            return [n["body"] for n in json.load(open(gstate, encoding="utf-8"))["notes"].get("16", [])]

        def rows_of(body):
            return {r.split(" | ")[0]: r for r in body.split("\n") if r.startswith("| ")}
        import transcript_usage as tu_2810
        main_2810 = tu_2810.session_paths(sid, projects)[0]
        try:
            globals()["now_utc"] = lambda: "2026-11-07T11:59:00Z"
            m16 = process(hook_payload(16), opts, crun) or ""
            b16 = (notes16() or [""])[-1]
            r16, p16 = rows_of(b16), ct.parse_record(b16) or {}
            check("golden #2810 record 1, empty orchestrator window: posted, with a priced Subagents row",
                  m16.startswith("Posted") and re.search(r"\| [0-9]+\.[0-9]{2} USD \|$", r16.get("| Subagents", ""))
                  and "n/a" not in r16.get("| Subagents", ""), m16 + "\n" + b16)
            check("golden #2810 record 1: the Orchestrator row is `none in the window`, never a 0 or n/a",
                  r16.get("| Orchestrator", "").endswith("| none in the window | none in the window |")
                  and "n/a" not in r16.get("| Orchestrator", ""), b16)
            check("golden #2810 record 1: a real total (tokens and USD) that parses back",
                  "n/a" not in r16.get("| **Total**", "x n/a") and isinstance(p16.get("total", {}).get(("tok", "all")), int)
                  and p16.get("total", {}).get(("usd", "all")) is not None, b16)
            globals()["now_utc"] = lambda: "2026-11-07T13:05:00Z"
            k16 = process_round(16, sid, repo, opts, crun)
            b16k = (notes16() or [""])[-1]
            run16 = rows_of(b16k).get("| **Running total, records 1-2**", "")
            check("golden #2810: a record 2 after that record 1 has a numeric running total",
                  k16.startswith("Posted") and (ct.parse_record(b16k) or {}).get("k") == 2 and run16 and "n/a" not in run16
                  and "Running total: the last row, records 1-2" in b16k, k16 + "\n" + b16k)
            # Unmeasurable orchestrator: a directory where the session transcript should be (unreadable even as root).
            with open(spath, "wb") as f:
                f.write(raw_2810)
            with open(gstate, "wb") as f:
                f.write(graw16)
            globals()["now_utc"] = lambda: "2026-11-07T11:59:00Z"
            os.rename(main_2810, main_2810 + ".2810")
            os.makedirs(main_2810)
            try:
                mu = process(hook_payload(16), opts, crun) or ""
            finally:
                os.rmdir(main_2810)
                os.rename(main_2810 + ".2810", main_2810)
            bu = (notes16() or [""])[-1]
            ru = rows_of(bu)
            check("golden #2810 record 1, unmeasurable orchestrator: still posts, the Orchestrator row is n/a, never 0 or "
                  "`none in the window`",
                  mu.startswith("Posted") and "n/a" in ru.get("| Orchestrator", "") and "none in the window" not in bu
                  and not re.search(r"\| 0 \|", ru.get("| Orchestrator", "")), mu + "\n" + bu)
            check("golden #2810 record 1, unmeasurable orchestrator: the Subagents row is priced and the total is partial (`+`)",
                  re.search(r"\| [0-9]+\.[0-9]{2} USD \|$", ru.get("| Subagents", ""))
                  and re.search(r"\| \*\*[0-9]+\.[0-9]{2}\+ USD\*\* \|$", ru.get("| **Total**", "")), bu)
        finally:
            with open(spath, "wb") as f:
                f.write(raw_2810)
            with open(gstate, "wb") as f:
                f.write(graw_2810)
        globals()["now_utc"] = lambda: "2026-11-07T13:05:00Z"
        low = process_round(11, sid, repo, opts, crun)
        last11 = note_bodies_11()[-1]
        rec3 = ct.parse_record(last11) or {}
        check("golden: a round's window starts at the session's own watermark, not at the MR's latest record end; the total sums",
              low.startswith("Posted") and rec3.get("k") == 3 and rec3.get("start") == "2026-11-07T11:30:00Z"
              and "Running total: the last row, records 1-3" in last11 and "n/a" not in "\n".join(l for l in last11.split("\n") if l.startswith("|")),
              low + last11[:300])
        sub_row = next((row for row in last11.split("\n") if row.startswith("| Subagents")), "")
        check("golden #2601 guard: a non-empty orchestrator window still posts as before, and it carries the subagent usage the "
              "empty-window rounds above left unclaimed",
              low.startswith("Posted") and sub_row and "| 0 |" not in sub_row and "none used | none used | none used | none used" not in sub_row,
              sub_row)
        roll_back(after_rec2)

        # --- the write-ahead pending claim: a post that lands while its state commit does not ---------------
        pend_ex = ex["pending_phase"]
        roll_back(plain(ex["steps"]["c-retry"]["state"]))     # the state the sequential steps left: 13:00
        phase_tokens = []

        def at(hhmmss):
            globals()["now_utc"] = lambda: "2026-11-07T%sZ" % hhmmss

        def notes_of(mr):
            return [n["body"] for n in json.load(open(gstate, encoding="utf-8"))["notes"].get(str(mr), [])]

        def total_of(body):
            return (ct.parse_record(body) or {}).get("total", {}).get(("tok", "all"))

        def uncommitted(t, mr):
            """The post lands, the state commit fails (write_state returns False): `pending` is left behind."""
            at(t)
            real_ws = globals()["write_state"]
            globals()["write_state"] = lambda *a, **k: False
            try:
                return process_round(mr, sid, repo, opts, crun)
            finally:
                globals()["write_state"] = real_ws

        def unposted(t, mr, fn):
            """cost-table fails before anything is posted."""
            at(t)

            def failing_ct(cmd, cwd, env=None, timeout=300):
                if any(os.path.basename(c) == "cost-table.py" for c in cmd[:2]) and "--post" in cmd:
                    return 1, "", "glab api POST timed out\n"
                return crun(cmd, cwd, env, timeout)
            return fn(failing_ct)

        def st_now():
            return json.loads(open(spath, encoding="utf-8").read())

        def claim(mr, before):
            got = notes_of(mr)
            if len(got) == before + 1:
                phase_tokens.append(total_of(got[-1]))
                return total_of(got[-1])
            return None
        n0 = len(notes_of(11))
        m = uncommitted("13:15:00", 11)
        check("golden pending (a): the post lands and the commit fails: the record is on the MR, `pending` is in the state, the watermark has not moved",
              m.startswith("Posted") and claim(11, n0) == pend_ex["records"][0] and st_now().get("pending", {}).get("mr") == 11
              and st_now()["orchestrator_until"] == "2026-11-07T13:00:00Z", repr((m, st_now())))
        n0 = len(notes_of(11))
        at("13:35:00")
        m = process_round(11, sid, repo, opts, crun)
        check("golden pending (a): the next --round on the same MR adopts the landed record and claims only what is after it (no double count)",
              m.startswith("Posted") and claim(11, n0) == pend_ex["records"][1] and "pending" not in st_now()
              and st_now()["orchestrator_until"] == "2026-11-07T13:35:00Z", repr((m, st_now())))
        check("golden pending (a): adopting the landed record moved the AGENT watermarks too (the subagent usage it measured is not claimed again)",
              st_now()["agents"].get("a1000000000000001") == "2026-11-07T13:15:00Z", repr(st_now()["agents"]))
        # The settle notes the landed record's window, so a sweep's pointer record names it (#3152).
        cov = covering_record(config_root(), sid, "g/p", "2026-11-07T13:10:00Z")
        sent = []
        post_pointer(repo, 99, "g/p", sid, "2026-11-07T13:10:00Z", st_now(), "0a1b2c3d",
                     api=lambda *a: sent.append(a[2]["body"]) or (0, ""))
        check("golden pending (a): a settled pending claim is noted, and a pointer into its window names !11 and its record",
              cov == {"mr": 11, "project": "g/p", "since": "2026-11-07T13:00:00Z", "until": "2026-11-07T13:15:00Z"}
              and sent and re.search(r"!11 record \d", sent[0]) is not None, repr((cov, sent)))
        n0 = len(notes_of(11))
        m = uncommitted("13:45:00", 11)
        check("golden pending (b): the same failure again", m.startswith("Posted") and claim(11, n0) == pend_ex["records"][2] and "pending" in st_now(), repr((m, st_now())))
        at("13:50:00")
        m = process(hook_payload(15), opts, crun) or ""
        check("golden pending (b): the hook on a DIFFERENT MR settles it first, then finds nothing new to claim: no record, no double count",
              m.startswith("MR cost comment skipped for !15") and notes_of(15) == [] and "pending" not in st_now()
              and st_now()["orchestrator_until"] == "2026-11-07T13:45:00Z", repr((m, st_now())))
        n0 = len(notes_of(11))
        m = unposted("13:57:00", 11, lambda r: process_round(11, sid, repo, opts, r))
        check("golden pending (c): cost-table fails before the POST: no record, `pending` stays", m.startswith("Record skipped")
              and len(notes_of(11)) == n0 and "pending" in st_now(), repr((m, st_now())))
        at("14:00:00")
        m = process_round(11, sid, repo, opts, crun)
        check("golden pending (c): the record is definitely absent: the claim is discarded and the window is claimed again exactly once",
              m.startswith("Posted") and claim(11, n0) == pend_ex["records"][3] and "pending" not in st_now()
              and st_now()["orchestrator_until"] == "2026-11-07T14:00:00Z", repr((m, st_now())))
        n0 = len(notes_of(11))
        unposted("14:10:00", 11, lambda r: process_round(11, sid, repo, opts, r))
        real_ac = globals()["already_commented"]
        globals()["already_commented"] = lambda iid, cwd, project: None
        try:
            at("14:12:00")
            m = process_round(11, sid, repo, opts, crun)
        finally:
            globals()["already_commented"] = real_ac
        check("golden pending (d): the notes cannot be read: nothing is posted, nothing is guessed, the retry command is printed",
              "cannot be confirmed" in m and "--retry --mr 11 --session" in m and len(notes_of(11)) == n0 and "pending" in st_now(), repr((m, st_now())))
        at("14:15:00")
        m = process_round(11, sid, repo, opts, crun)
        check("golden pending (d): once the notes read, it is settled and the window is claimed exactly once",
              m.startswith("Posted") and claim(11, n0) == pend_ex["records"][4] and "pending" not in st_now()
              and st_now()["orchestrator_until"] == "2026-11-07T14:15:00Z", repr((m, st_now())))
        FIRST_RECORD_TEXT = ct.FIRST_RECORD
        want_phase, seen_phase = 0, set()
        for path in sorted(glob.glob(os.path.join(projects, "**", "*.jsonl"), recursive=True)):
            for line in open(path, encoding="utf-8"):
                e = json.loads(line)
                u = (e.get("message") or {}).get("usage") if e.get("type") == "assistant" else None
                if u and e["message"]["id"] not in seen_phase and "2026-11-07T13:00:00Z" < e["timestamp"] <= "2026-11-07T14:15:00Z":
                    seen_phase.add(e["message"]["id"])
                    want_phase += sum(u.get(k, 0) for k in tu.FIELDS)
        check("golden pending: the phase's records add up to the usage in that window (none claimed twice, none dropped)",
              phase_tokens == pend_ex["records"] and sum(phase_tokens) == want_phase == pend_ex["tokens"], repr((phase_tokens, want_phase)))

        # --- the guards of resolve_pending, each with a real record the fake glab holds -------------------------------------
        body_last = notes_of(11)[-1]
        rec_last = ct.parse_record(body_last)
        w_since, w_until = rec_last["start"], rec_last["end"]
        base_state = {"orchestrator_until": w_since, "agents": dict(st_now()["agents"])}

        def seed(pend_since=None, pend_until=None, mr=11, agents=None):
            doc = dict(base_state, schema=1, pending={"mr": mr, "project": "g/p", "since": pend_since or w_since,
                                                      "until": pend_until or w_until, "agents": agents or {}})
            with open(spath, "w", encoding="utf-8") as f:
                json.dump(doc, f)

        def settle_with(author, **kw):
            seed(**kw)
            real_ac2 = globals()["already_commented"]
            globals()["already_commented"] = lambda iid, cwd, project: [(body_last, author)]
            try:
                return resolve_pending(repo, sid)[0]
            finally:
                globals()["already_commented"] = real_ac2
        check("golden pending guard: the token user's record with BOTH the same start and end is adopted and moves the watermark",
              settle_with(7) == "adopted" and st_now()["orchestrator_until"] == w_until and "pending" not in st_now(), repr(st_now()))
        check("golden pending guard: another user's record with a matching window is not adopted (the claim is dropped, the watermark stays)",
              settle_with(8) == "discarded" and st_now()["orchestrator_until"] == w_since, repr(st_now()))
        check("golden pending guard: a record that matches only the START is not adopted",
              settle_with(7, pend_until="2026-11-07T14:16:00Z") == "discarded" and st_now()["orchestrator_until"] == w_since, repr(st_now()))
        check("golden pending guard: a record that matches only the END is not adopted",
              settle_with(7, pend_since="2026-11-07T13:59:00Z") == "discarded" and st_now()["orchestrator_until"] == w_since, repr(st_now()))
        # --retry: its own settle step and its early "already landed" return
        seed()
        n0 = len(notes_of(11))
        at("14:20:00")
        r1 = process_retry(11, sid, repo, opts, crun)
        check("golden pending retry: --retry on the pending MR settles it, says the record had already landed, and posts nothing",
              "had already landed" in r1 and len(notes_of(11)) == n0 and "pending" not in st_now()
              and st_now()["orchestrator_until"] == w_until, repr((r1, st_now())))
        seed()
        r2 = process_retry(12, sid, repo, opts, crun)
        check("golden pending retry: --retry for ANOTHER MR still settles the pending claim first, then carries on for its own MR",
              "pending" not in st_now() and st_now()["orchestrator_until"] == w_until and "had already landed" not in r2, repr((r2, st_now())))
        seed()
        globals()["already_commented"] = lambda iid, cwd, project: None
        try:
            r3 = process_retry(11, sid, repo, opts, crun)
        finally:
            globals()["already_commented"] = real_ac
        check("golden pending retry: unreadable notes refuse the retry too and keep the claim",
              "cannot be confirmed" in r3 and "--retry --mr 11 --session" in r3 and "pending" in st_now(), repr(r3))
        # --measure: settles, and --pin is written even when the claim cannot be settled
        seed()
        _l, merr, mrc = process_measure(sid, repo, "feat/101-a", opts, crun)
        check("golden pending measure: --measure settles a pending claim (commits it) and says so, without posting",
              "found posted and committed" in merr and "pending" not in st_now() and len(notes_of(11)) == n0 and mrc == 0, repr((merr, st_now())))
        seed()
        globals()["already_commented"] = lambda iid, cwd, project: None
        try:
            _l, perr, prc = process_measure(sid, repo, "feat/101-a", opts, crun, ["c1000000000000001"], pin=True)
        finally:
            globals()["already_commented"] = real_ac
        check("golden pending pin: a pin is written (exit 0) even when the pending claim cannot be settled, and the failure is reported",
              prc == 0 and "pinned c1000000000000001" in perr and "cannot be confirmed" in perr
              and "c1000000000000001" in read_pins(cfg, sid).get(pin_key("g/p", "feat/101-a"), []), repr((prc, perr)))
        real_wp = globals()["write_pins"]
        globals()["write_pins"] = lambda *a, **k: False
        try:
            _l, _e, frc = process_measure(sid, repo, "feat/101-a", opts, crun, ["c1000000000000001"], pin=True)
        finally:
            globals()["write_pins"] = real_wp
        check("golden pending pin: a genuine failure to write the pin exits 2", frc == 2, repr(frc))
        # a malformed state names its file and the reason on every entry path, and does not suggest a retry that would refuse too
        bad = dict(base_state, schema=1, pending={"mr": 11, "project": "not a project", "since": w_since, "until": w_until, "agents": {}})
        with open(spath, "w", encoding="utf-8") as f:
            json.dump(bad, f)
        hmsg = process(hook_payload(11), opts, crun) or ""
        rmsg = process_round(11, sid, repo, opts, crun)
        tmsg = process_retry(11, sid, repo, opts, crun)
        _l, bmerr, _rc = process_measure(sid, repo, "feat/101-a", opts, crun)
        check("golden state: a malformed pending claim is reported with the state file and the reason on every path (hook, round, retry, measure), "
              "and no retry is suggested",
              all(spath in m and "malformed pending claim" in m and "--retry" not in m for m in (hmsg, rmsg, tmsg, bmerr)),
              repr((hmsg, rmsg, tmsg, bmerr)))
        # a post whose commit never happens, in the session-start form (record 1, no earlier state): adopted, agents included
        os.remove(spath)
        at("14:30:00")
        real_ws = globals()["write_state"]
        globals()["write_state"] = lambda *a, **k: False
        try:
            first = process(hook_payload(15), opts, crun) or ""
        finally:
            globals()["write_state"] = real_ws
        first_body = notes_of(15)[-1] if notes_of(15) else ""
        pend15 = st_now().get("pending", {})
        check("golden pending session-start: record 1 in the session-start form lands, its commit fails, `pending` starts at the session's first entry",
              first.startswith("Posted") and FIRST_RECORD_TEXT in first_body and pend15.get("since") == "2026-11-07T08:55:00Z"
              and "orchestrator_until" in st_now() and st_now()["orchestrator_until"] is None, repr((first, pend15)))
        status15, _p = resolve_pending(repo, sid)
        check("golden pending session-start: it is adopted: the orchestrator AND the agents the record measured move to its end",
              status15 == "adopted" and st_now()["orchestrator_until"] == "2026-11-07T14:30:00Z"
              and st_now()["agents"].get("a9000000000000001") == "2026-11-07T14:30:00Z" and "pending" not in st_now(), repr(st_now()))
        # note pagination: the record is on page 2, and "definitely absent" needs every page
        gs = json.load(open(gstate, encoding="utf-8"))
        gs["notes"]["16"] = [{"id": 900 + i, "body": "filler", "system": False, "author": {"id": 7}} for i in range(130)] + \
            [{"id": 1100, "body": body_last, "system": False, "author": {"id": 7}}]
        gs["notes"]["17"] = [{"id": 1200 + i, "body": "filler", "system": False, "author": {"id": 7}} for i in range(100)]
        json.dump(gs, open(gstate, "w", encoding="utf-8"))
        found16 = already_commented(16, repo, "g/p")
        found17 = already_commented(17, repo, "g/p")
        check("golden notes: a cost record on page 2 of an MR with 131 notes is found; exactly 100 notes (no record) read as none",
              found16 is not None and len(found16) == 1 and found17 == [], repr((found16 and len(found16), found17)))

    finally:
        globals()["now_utc"] = saved_now
        os.environ.clear()
        os.environ.update(saved_env)
        shutil.rmtree(tmp, ignore_errors=True)


def golden_two_repos(check):
    """One session across TWO repos (different `origin` projects), agent briefs that name only worktree
    paths: scripts/tests/cost-ledger-golden/two-repos/. The state is one file per session, so a record in
    repo Y starts where repo X's ended and leaves X's agents to X; the three records add up to the
    transcripts' usage."""
    import shutil
    import importlib.util
    root = os.path.join(GOLDEN, "two-repos")
    with open(os.path.join(root, "scenario.json"), encoding="utf-8") as f:
        sc = json.load(f)
    with open(os.path.join(root, "expected.json"), encoding="utf-8") as f:
        ex = json.load(f)
    tmp = tempfile.mkdtemp(prefix="cost-golden2-")
    saved_env, saved_now = dict(os.environ), globals()["now_utc"]
    try:
        bindir = os.path.join(tmp, "bin")
        os.makedirs(bindir)
        shim = os.path.join(bindir, "glab")
        with open(shim, "w", encoding="utf-8") as f:
            f.write('#!/bin/sh\nexec "%s" "%s" "$@"\n' % (sys.executable, os.path.join(GOLDEN, "fake-glab.py")))
        os.chmod(shim, 0o700)  # owner-only exec is enough for a test shim
        empty = os.path.join(tmp, "gitconfig")
        open(empty, "w").close()
        os.environ.update({"PATH": bindir + os.pathsep + saved_env.get("PATH", ""), "GIT_CONFIG_GLOBAL": empty,
                           "GIT_CONFIG_NOSYSTEM": "1", "CLAUDE_CONFIG_DIR": os.path.join(tmp, "claude-config")})
        cfg = config_root()
        projects = os.path.join(tmp, "projects")
        shutil.copytree(os.path.join(root, "projects"), projects)
        opts = Opts(projects, os.path.join(GOLDEN, "prices.json"), sc["today"])
        spec = importlib.util.spec_from_file_location("cost_table_golden2", os.path.join(HERE, "cost-table.py"))
        ct = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ct)
        repos, forge = {}, {}
        for name, r in sc["repos"].items():
            path = os.path.join(tmp, "wt-" + name)
            subprocess.run(["git", "init", "-q", path], check=True)
            subprocess.run(["git", "-C", path, "remote", "add", "origin", "https://example.test/%s.git" % r["project"]], check=True)
            gstate = os.path.join(tmp, "glab-%s.json" % name)
            with open(gstate, "w", encoding="utf-8") as f:
                json.dump({"mrs": r["mrs"], "notes": {}, "next_id": 1}, f)
            repos[name], forge[name] = path, (gstate, urllib.parse.quote(r["project"], safe=""), r["project"])
        sid = sc["session"]
        bodies = []
        # A stale per-repo state (the old location) must be ignored: it would push every window to 2999.
        old = os.path.join(git_common_dir(run, repos["y"]), "mr-cost-state")
        os.makedirs(old)
        open(os.path.join(old, sid + ".json"), "w").write('{"schema": 1, "orchestrator_until": "2999-01-01T00:00:00Z", "agents": {}}')
        for step in sc["steps"]:
            globals()["now_utc"] = lambda t=step["at"]: t
            gstate, enc, project = forge[step["repo"]]
            os.environ.update({"FAKE_GLAB_STATE": gstate, "FAKE_GLAB_PROJECT": enc})
            repo, want = repos[step["repo"]], ex["steps"][step["name"]]
            if step["kind"] == "hook":
                msg = process({"tool_name": "Bash", "tool_input": {"command": "glab mr create --yes"},
                               "tool_response": {"stdout": "https://example.test/%s/-/merge_requests/%d\n" % (project, step["mr"])},
                               "session_id": sid, "cwd": repo}, opts) or ""
            else:
                msg = process_round(step["mr"], sid, repo, opts)
            n = step["name"]
            check("golden2 %s: posted" % n, msg.startswith("Posted"), msg)
            body = json.load(open(gstate, encoding="utf-8"))["notes"].get(str(step["mr"]), [{}])[-1].get("body", "")
            bodies.append(body)
            rec = ct.parse_record(body) or {}
            tot = rec.get("total", {})
            check("golden2 %s: record number and totals" % n, rec.get("k") == want["record"]
                  and tot.get(("tok", "all")) == want["total_tokens"] and str(tot.get(("usd", "all"))) == want["total_usd"], repr(rec))
            for line in want["rows"]:
                check("golden2 %s: row %s" % (n, line[:30]), line in body.split("\n"), body)
            for text in want["contains"]:
                check("golden2 %s: contains %s" % (n, text[:40]), text in body, body)
            for text in want["absent"]:
                check("golden2 %s: does not contain %s" % (n, text[:40]), text not in body, body)
            for text in ex["forbidden_anywhere"]:
                check("golden2 %s: never %s" % (n, text), text not in body, body)
            table = [l for l in body.split("\n") if l.startswith("|")]
            for text in ex["forbidden_in_table"]:
                check("golden2 %s: no %s in a table row" % (n, text), not any(text in l for l in table), "\n".join(table))
            now_state = json.loads(open(state_path(cfg, sid), encoding="utf-8").read())
            check("golden2 %s: the session's state after (one file for both repos)" % n, now_state == want["state"], repr(now_state))
        import transcript_usage as tu
        last = tu.parse_time(sc["steps"][-1]["at"])
        every, seen = 0, set()
        for path in sorted(glob.glob(os.path.join(projects, "**", "*.jsonl"), recursive=True)):
            for line in open(path, encoding="utf-8"):
                e = json.loads(line)
                u = (e.get("message") or {}).get("usage") if e.get("type") == "assistant" else None
                if not u or e["message"]["id"] in seen or tu.parse_time(e["timestamp"]) > last:
                    continue
                seen.add(e["message"]["id"])
                every += sum(u.get(k, 0) for k in tu.FIELDS)
        got = sum(((ct.parse_record(b) or {}).get("total", {}).get(("tok", "all")) or 0) for b in bodies)
        check("golden2: the records of both repos add up to the session's usage (nothing claimed twice, nothing dropped)",
              got == every == ex["session_total_tokens"], "records %d, transcripts %d, expected %d" % (got, every, ex["session_total_tokens"]))
        check("golden2: nothing is written under either repo's git dir",
              not any(os.path.exists(os.path.join(git_common_dir(run, r), "mr-cost-state", sid + ".json")) and
                      r != repos["y"] for r in repos.values()))
    finally:
        globals()["now_utc"] = saved_now
        os.environ.clear()
        os.environ.update(saved_env)
        shutil.rmtree(tmp, ignore_errors=True)


def golden_worktrees(check):
    """/wave workers: two linked worktrees under `<repo>/.claude/worktrees/agent-*`, both MRs opened from
    the MAIN checkout (scripts/tests/cost-ledger-golden/worktrees/). A worker's path is inside the main
    checkout's directory, so attribution must resolve it to the worktree git lists for it (its branch), not
    call it the main checkout's. Also two posts at once in one session: the session lock must serialize them."""
    import shutil
    import threading
    import time
    import importlib.util
    root = os.path.join(GOLDEN, "worktrees")
    with open(os.path.join(root, "scenario.json"), encoding="utf-8") as f:
        sc = json.load(f)
    with open(os.path.join(root, "expected.json"), encoding="utf-8") as f:
        ex = json.load(f)
    tmp = tempfile.mkdtemp(prefix="cost-golden3-")
    saved_env, saved_now = dict(os.environ), globals()["now_utc"]
    try:
        bindir = os.path.join(tmp, "bin")
        os.makedirs(bindir)
        shim = os.path.join(bindir, "glab")
        with open(shim, "w", encoding="utf-8") as f:
            f.write('#!/bin/sh\nexec "%s" "%s" "$@"\n' % (sys.executable, os.path.join(GOLDEN, "fake-glab.py")))
        os.chmod(shim, 0o700)  # owner-only exec is enough for a test shim
        empty = os.path.join(tmp, "gitconfig")
        open(empty, "w").close()
        gstate = os.path.join(tmp, "glab-state.json")
        with open(gstate, "w", encoding="utf-8") as f:
            json.dump({"mrs": sc["mrs"], "notes": {}, "next_id": 1}, f)
        os.environ.update({"PATH": bindir + os.pathsep + saved_env.get("PATH", ""), "GIT_CONFIG_GLOBAL": empty,
                           "GIT_CONFIG_NOSYSTEM": "1", "CLAUDE_CONFIG_DIR": os.path.join(tmp, "claude-config"),
                           "FAKE_GLAB_STATE": gstate, "FAKE_GLAB_PROJECT": urllib.parse.quote(sc["project"], safe="")})
        cfg = config_root()
        repo = os.path.join(tmp, "main-checkout")
        g = ["git", "-c", "user.name=t", "-c", "user.email=t@example.test", "-C", repo]
        subprocess.run(["git", "init", "-q", "-b", "main", repo], check=True)
        subprocess.run(g + ["commit", "-q", "--no-verify", "--allow-empty", "-m", "x"], check=True)
        subprocess.run(g + ["remote", "add", "origin", "https://example.test/%s.git" % sc["project"]], check=True)
        for wname, wbranch in sc["workers"].items():
            subprocess.run(g + ["worktree", "add", "-q", "-b", wbranch, os.path.join(repo, ".claude", "worktrees", wname)], check=True)
        projects = os.path.join(tmp, "projects")
        shutil.copytree(os.path.join(root, "projects"), projects)
        for dirpath, _d, files in os.walk(projects):  # the fixture names paths as {REPO}: point them at this checkout
            for fn in files:
                if fn.endswith(".jsonl"):
                    fp = os.path.join(dirpath, fn)
                    text = open(fp, encoding="utf-8").read().replace("{REPO}", repo)
                    open(fp, "w", encoding="utf-8").write(text)
        opts = Opts(projects, os.path.join(GOLDEN, "prices.json"), sc["today"])
        spec = importlib.util.spec_from_file_location("cost_table_golden3", os.path.join(HERE, "cost-table.py"))
        ct = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ct)
        sid = sc["session"]
        wts = worktrees(run, repo)
        check("golden3: git lists the main checkout and both workers' worktrees", len(wts) == 3 and wts[0][1] == "main", repr(wts))

        def hook(mr, runner):
            return process({"tool_name": "Bash", "tool_input": {"command": "glab mr create --yes"},
                            "tool_response": {"stdout": "https://example.test/%s/-/merge_requests/%d\n" % (sc["project"], mr)},
                            "session_id": sid, "cwd": repo}, opts, runner) or ""

        def note_bodies(mr):
            return [n["body"] for n in json.load(open(gstate, encoding="utf-8"))["notes"].get(str(mr), [])]
        bodies = []
        for step in sc["steps"]:
            globals()["now_utc"] = lambda t=step["at"]: t
            n, want = step["name"], ex["steps"][step["name"]]
            if step["kind"] == "concurrent":
                def slow(cmd, cwd, env=None, timeout=300):
                    if any(os.path.basename(c) == "cost-table.py" for c in cmd[:2]) and "--post" in cmd:
                        time.sleep(0.5)  # hold each post open so an unlocked pair would both read the old watermark
                    return run(cmd, cwd, env, timeout)
                threads = [threading.Thread(target=hook, args=(mr, slow)) for mr in step["mrs"]]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join()
                posted = [b for mr in step["mrs"] for b in note_bodies(mr)]
                bodies += posted
                got = [(ct.parse_record(b) or {}).get("total", {}) for b in posted]
                check("golden3 %s: two posts at once in one session: exactly one claims the window" % n, len(posted) == want["posted_notes"], repr(len(posted)))
                check("golden3 %s: it claims the window's tokens, once" % n, got and got[0].get(("tok", "all")) == want["total_tokens"]
                      and str(got[0].get(("usd", "all"))) == want["total_usd"], repr(got))
                now_state = json.loads(open(state_path(cfg, sid), encoding="utf-8").read())
                check("golden3 %s: no watermark is dropped" % n, now_state == want["state"], repr(now_state))
                continue
            msg = hook(step["mr"], run) if step["kind"] == "hook" else process_round(step["mr"], sid, repo, opts)
            check("golden3 %s: posted" % n, msg.startswith("Posted"), msg)
            body = note_bodies(step["mr"])[-1]
            bodies.append(body)
            rec = ct.parse_record(body) or {}
            tot = rec.get("total", {})
            check("golden3 %s: record number and totals" % n, rec.get("k") == want["record"]
                  and tot.get(("tok", "all")) == want["total_tokens"] and str(tot.get(("usd", "all"))) == want["total_usd"], repr(rec))
            for line in want["rows"]:
                check("golden3 %s: row %s" % (n, line[:30]), line in body.split("\n"), body)
            for text in want["contains"]:
                check("golden3 %s: contains %s" % (n, text[:40]), text in body, body)
            for text in want["absent"]:
                check("golden3 %s: does not contain %s" % (n, text[:40]), text not in body, body)
            for text in ex["forbidden_anywhere"]:
                check("golden3 %s: never %s" % (n, text), text not in body, body)
            table = [l for l in body.split("\n") if l.startswith("|")]
            for text in ex["forbidden_in_table"]:
                check("golden3 %s: no %s in a table row" % (n, text), not any(text in l for l in table), "\n".join(table))
            now_state = json.loads(open(state_path(cfg, sid), encoding="utf-8").read())
            check("golden3 %s: the session's state after" % n, now_state == want["state"], repr(now_state))
        import transcript_usage as tu
        last = tu.parse_time(sc["steps"][-1]["at"])
        every, seen_ids = 0, set()
        for path in sorted(glob.glob(os.path.join(projects, "**", "*.jsonl"), recursive=True)):
            for line in open(path, encoding="utf-8"):
                e = json.loads(line)
                u = (e.get("message") or {}).get("usage") if e.get("type") == "assistant" else None
                if not u or e["message"]["id"] in seen_ids or tu.parse_time(e["timestamp"]) > last:
                    continue
                seen_ids.add(e["message"]["id"])
                every += sum(u.get(k, 0) for k in tu.FIELDS)
        got = sum(((ct.parse_record(b) or {}).get("total", {}).get(("tok", "all")) or 0) for b in bodies)
        check("golden3: the records add up to the session's usage (each worker on its own MR, nothing claimed twice)",
              got == every == ex["session_total_tokens"], "records %d, transcripts %d, expected %d" % (got, every, ex["session_total_tokens"]))
    finally:
        globals()["now_utc"] = saved_now
        os.environ.clear()
        os.environ.update(saved_env)
        shutil.rmtree(tmp, ignore_errors=True)


def golden_sessions(check):
    """TWO sessions on one branch (macrodream/blueprint#389): scripts/tests/cost-ledger-golden/sessions/.
    The MR is opened from session `opener`; its implementer ran in session `worker`, editing the MR's
    worktree. The implementer is claimed by opener's record, over worker's own watermark, exactly once;
    worker's agents of another branch, or with no home, are not; a third session older than the branch's
    discovery bound is never read, and the worker is still claimed after the branch merges main. Then the two sessions post on the same MR at once, both wanting the same
    agent: no deadlock, one claim. Then the write-ahead claim with another session's agents in it."""
    import shutil
    import threading
    import time
    import importlib.util
    import transcript_usage as tu
    root = os.path.join(GOLDEN, "sessions")
    with open(os.path.join(root, "scenario.json"), encoding="utf-8") as f:
        sc = json.load(f)
    with open(os.path.join(root, "expected.json"), encoding="utf-8") as f:
        ex = json.load(f)
    tmp = tempfile.mkdtemp(prefix="cost-golden4-")
    saved_env, saved_now = dict(os.environ), globals()["now_utc"]
    try:
        bindir = os.path.join(tmp, "bin")
        os.makedirs(bindir)
        shim = os.path.join(bindir, "glab")
        with open(shim, "w", encoding="utf-8") as f:
            f.write('#!/bin/sh\nexec "%s" "%s" "$@"\n' % (sys.executable, os.path.join(GOLDEN, "fake-glab.py")))
        os.chmod(shim, 0o700)  # owner-only exec is enough for a test shim
        empty = os.path.join(tmp, "gitconfig")
        open(empty, "w").close()
        gstate = os.path.join(tmp, "glab-state.json")
        with open(gstate, "w", encoding="utf-8") as f:
            json.dump({"mrs": sc["mrs"], "notes": {}, "next_id": 1}, f)
        os.environ.update({"PATH": bindir + os.pathsep + saved_env.get("PATH", ""), "GIT_CONFIG_GLOBAL": empty,
                           "GIT_CONFIG_NOSYSTEM": "1", "CLAUDE_CONFIG_DIR": os.path.join(tmp, "claude-config"),
                           "FAKE_GLAB_STATE": gstate, "FAKE_GLAB_PROJECT": urllib.parse.quote(sc["project"], safe="")})
        cfg = config_root()
        repo, wtdir = os.path.join(tmp, "proj"), os.path.join(tmp, "proj-wt")
        g = ["git", "-c", "user.name=t", "-c", "user.email=t@example.test", "-C", repo]
        subprocess.run(["git", "init", "-q", "-b", "main", repo], check=True)
        subprocess.run(g + ["commit", "-q", "--no-verify", "--allow-empty", "-m", "x"], check=True,
                       env=dict(os.environ, GIT_COMMITTER_DATE=sc["fork_commit_date"], GIT_AUTHOR_DATE=sc["fork_commit_date"]))
        subprocess.run(g + ["remote", "add", "origin", "https://example.test/%s.git" % sc["project"]], check=True)
        for leaf, wbranch in sorted(sc["worktrees"].items()):
            subprocess.run(g + ["worktree", "add", "-q", "-b", wbranch, os.path.join(wtdir, leaf)], check=True)
        projects = os.path.join(tmp, "projects")
        shutil.copytree(os.path.join(root, "projects"), projects)
        stale_sid = sc["sessions"]["stale"]

        def epoch(ts):
            return datetime.datetime.strptime(ts, TS_FMT).replace(tzinfo=datetime.timezone.utc).timestamp()
        # {WT} -> this replay's worktree dir. mtimes: the worker's transcripts were last written at worker_mtime
        # (before the branch merges main), the stale session's long before the branch; the rest now.
        for dirpath, _d, files in os.walk(projects):
            for fn in files:
                fp = os.path.join(dirpath, fn)
                if fn.endswith(".jsonl"):
                    text = open(fp, encoding="utf-8").read().replace("{WT}", wtdir)
                    open(fp, "w", encoding="utf-8").write(text)
                for who, key in ((stale_sid, "stale_mtime"), (sc["sessions"]["worker"], "worker_mtime")):
                    if who in fp:
                        os.utime(fp, (epoch(sc[key]), epoch(sc[key])))
        opts = Opts(projects, os.path.join(GOLDEN, "prices.json"), sc["today"])
        spec = importlib.util.spec_from_file_location("cost_table_golden4", os.path.join(HERE, "cost-table.py"))
        ct = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(ct)
        sids = sc["sessions"]
        A, B = sids["opener"], sids["worker"]
        g1, g1d, g2, g3, f1 = "f5000000000000001", "f5d00000000000001", "f5000000000000002", "f5000000000000003", "f4000000000000001"

        def state_of(sid_):
            try:
                return json.loads(open(state_path(cfg, sid_), encoding="utf-8").read())
            except OSError:
                return None

        def note_bodies(mr):
            return [n["body"] for n in json.load(open(gstate, encoding="utf-8"))["notes"].get(str(mr), [])]

        def hook(mr, sid_, runner=run):
            return process({"tool_name": "Bash", "tool_input": {"command": "glab mr create --yes"},
                            "tool_response": {"stdout": "https://example.test/%s/-/merge_requests/%d\n" % (sc["project"], mr)},
                            "session_id": sid_, "cwd": repo}, opts, runner) or ""

        def at(ts):
            globals()["now_utc"] = lambda t=ts: t

        def total(body):
            return (ct.parse_record(body) or {}).get("total", {}).get(("tok", "all"))

        # The merge-main step: the branch's own commit, then main moves on and the branch merges it (the normal
        # stale-base refresh) AFTER the worker's last write. The merge base is now newer than the worker's work.
        mm = [st for st in sc["steps"] if st["kind"] == "merge-main"][0]
        wt_mm = os.path.join(wtdir, mm["worktree"])
        gw = ["git", "-c", "user.name=t", "-c", "user.email=t@example.test", "-C", wt_mm]

        def dated(ts):
            return dict(os.environ, GIT_COMMITTER_DATE=ts, GIT_AUTHOR_DATE=ts)
        subprocess.run(gw + ["commit", "-q", "--no-verify", "--allow-empty", "-m", "work"], check=True, env=dated(sc["branch_commit_date"]))
        subprocess.run(g + ["commit", "-q", "--no-verify", "--allow-empty", "-m", "main moves"], check=True, env=dated(sc["main_commit_date"]))
        subprocess.run(gw + ["merge", "-q", "--no-ff", "--no-edit", "main"], check=True, env=dated(sc["merge_date"]),
                       stdout=subprocess.DEVNULL)
        rc_, mb, _ = run(["git", "merge-base", "refs/heads/main", "refs/heads/" + mm["branch"]], repo)
        rc_, mbt, _ = run(["git", "show", "-s", "--format=%ct", mb.strip()], repo)
        check("golden4 merge-main: the branch's merge base is now NEWER than the worker's last write (the old bound would drop it)",
              int(mbt.strip()) > epoch(sc["worker_mtime"]), repr((mb, mbt)))
        # The reflog entries above carry the fake commit dates; expire them so the bound below must come from
        # the branch's own commits (`<base>..<tip>`), not from a reflog that happens to hold the same time.
        subprocess.run(g + ["reflog", "expire", "--expire=all", "refs/heads/" + mm["branch"]], check=True)
        # Discovery, before any record: the bound, the home rule, the stale session.
        fork = fork_time(run, repo, "feat/801-p")
        check("golden4: the bound is the branch's OLDEST own commit minus the margin, never the merge base (the reflog, made "
              "now, is later)", fork == int(epoch(sc["branch_commit_date"])) - FORK_MARGIN_S, repr(fork))
        sha = "a" * 40

        def stub_git(cmd, cwd, env=None, timeout=300):
            if cmd[:2] == ["git", "rev-parse"]:
                return 0, sha + "\n", ""
            if cmd[:3] == ["git", "log", "--format=%at %ct"]:
                return 0, "2000 2100\n1500 2050\n", ""
            if cmd[:3] == ["git", "log", "-g"]:
                return 0, "refs/heads/feat/1-a@{1900}\nrefs/heads/feat/1-a@{1200}\n", ""
            return 1, "", ""
        check("golden4: the bound is the earliest of the branch's own commits and its reflog creation, less the margin",
              fork_time(stub_git, repo, "feat/1-a") == 1200 - FORK_MARGIN_S, repr(fork_time(stub_git, repo, "feat/1-a")))
        # An origin-only branch (no local ref, so no reflog: after `wt remove`, or in another clone) that was
        # REBASED: its committer time is the rebase, after the worker's last write; its author time is not.
        ob = sc["origin_only"]
        rc_, tree, _ = run(["git", "rev-parse", "refs/heads/main^{tree}"], repo)
        env_r = dict(os.environ, GIT_AUTHOR_DATE=ob["author_date"], GIT_COMMITTER_DATE=ob["committer_date"],
                     GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.test", GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.test")
        rebased = subprocess.run(["git", "-C", repo, "commit-tree", tree.strip(), "-p", "refs/heads/main", "-m", "rebased work"],
                                 check=True, env=env_r, capture_output=True, text=True).stdout.strip()
        subprocess.run(g + ["update-ref", "refs/remotes/origin/" + ob["branch"], rebased], check=True)
        fork_r = fork_time(run, repo, ob["branch"])
        check("golden4 rebased: an origin-only rebased branch is bounded by its AUTHOR time, which predates the worker's last "
              "write; its committer time alone would not",
              fork_r == int(epoch(ob["author_date"])) - FORK_MARGIN_S
              and int(epoch(ob["committer_date"])) - FORK_MARGIN_S > epoch(sc["worker_mtime"]), repr(fork_r))
        rsid = ob["session"]
        rdir = os.path.join(projects, "-fixture", rsid)
        os.makedirs(os.path.join(rdir, "subagents"))
        open(rdir + ".jsonl", "w").close()
        with open(os.path.join(rdir, "subagents", "agent-%s.jsonl" % ob["agent"]), "w", encoding="utf-8") as f_:
            f_.write(json.dumps({"isSidechain": True, "type": "assistant", "timestamp": "2026-11-07T10:30:00Z", "message": {
                "id": "rb1", "model": "claude-sonnet-5-5", "role": "assistant", "usage": {"input_tokens": 1000},
                "content": [{"type": "tool_use", "id": "tu-rb1", "name": "Edit",
                             "input": {"file_path": os.path.join(wtdir, ob["leaf"], "src", "a.py")}}]}}) + "\n")
        with open(os.path.join(rdir, "subagents", "agent-%s.meta.json" % ob["agent"]), "w", encoding="utf-8") as f_:
            f_.write("{}\n")
        os.utime(os.path.join(rdir, "subagents", "agent-%s.jsonl" % ob["agent"]), (epoch(sc["worker_mtime"]),) * 2)
        got_r = foreign_candidates(projects, A, None, ob["branch"], "", worktrees(run, repo), fork_r)
        check("golden4 rebased: the worker of the origin-only rebased branch is claimed (its home is that branch's worktree leaf)",
              got_r == {rsid: [ob["agent"]]}, repr(got_r))
        shutil.rmtree(rdir)
        os.remove(rdir + ".jsonl")
        check("golden4: a branch with no commit of its own is bounded by its tip", fork_time(run, repo, "feat/802-q")
              == int(epoch(sc["fork_commit_date"])) - FORK_MARGIN_S, repr(fork_time(run, repo, "feat/802-q")))
        wts = worktrees(run, repo)
        cands = foreign_candidates(projects, A, None, "feat/801-p", "", wts, fork)
        check("golden4: the only candidate is worker's implementer: not its other branch's agent (home 802-q), not its agent "
              "with no home (the brief fallback is never applied to another session), not the session older than the discovery bound",
              cands == {B: [g1]}, repr(cands))
        dup = os.path.join(projects, "-fixture", "5eed0000-0000-4000-8000-0000000000dd")
        os.makedirs(os.path.join(dup, "subagents"))
        open(dup + ".jsonl", "w").close()
        for ext in (".jsonl", ".meta.json"):
            shutil.copy(os.path.join(projects, "-fixture", B, "subagents", "agent-%s%s" % (g1, ext)), os.path.join(dup, "subagents"))
        check("golden4: an agent id found in two other sessions is claimed by neither (counting either could count it twice)",
              foreign_candidates(projects, A, None, "feat/801-p", "", wts, fork) == {}, repr(foreign_candidates(projects, A, None, "feat/801-p", "", wts, fork)))
        shutil.rmtree(dup)
        os.remove(dup + ".jsonl")
        everything = foreign_candidates(projects, A, None, "feat/801-p", "", wts, 0)
        check("golden4: without the bound the stale session's agent WOULD be a candidate (so the bound is what leaves it out)",
              everything.get(stale_sid) == ["f6000000000000001"], repr(everything))
        check("golden4: no discovery bound (an unknown branch, an option-like or `..` name) scans nothing",
              fork_time(run, repo, "feat/999-none") is None and fork_time(run, repo, "-x") is None
              and fork_time(run, repo, "feat/1..2") is None
              and discover(run, repo, A, "feat/999-none", opts)[0] == {} and "discovery bound" in discover(run, repo, A, "feat/999-none", opts)[1][0])
        link = os.path.join(projects, "-linked")
        os.makedirs(link)
        os.symlink(os.path.join(projects, "-fixture", B), os.path.join(link, "5eed0000-0000-4000-8000-0000000000ff"))
        open(os.path.join(link, "5eed0000-0000-4000-8000-0000000000ff.jsonl"), "w").close()
        check("golden4: a symlinked session directory is never read", "5eed0000-0000-4000-8000-0000000000ff" not in other_session_dirs(projects, A)
              and B in other_session_dirs(projects, A))
        shutil.rmtree(link)
        sub_b = os.path.join(projects, "-fixture", B, "subagents")
        real_g1 = os.path.join(sub_b, "agent-%s.jsonl" % g1)
        os.rename(real_g1, real_g1 + ".389")
        os.symlink(real_g1 + ".389", real_g1)
        check("golden4: a symlinked agent transcript of another session is never read",
              foreign_candidates(projects, A, None, "feat/801-p", "", wts, fork) == {})
        os.remove(real_g1)
        if hasattr(os, "mkfifo"):
            os.mkfifo(real_g1)
            check("golden4: a FIFO named like an agent transcript is never opened (no hang)",
                  foreign_candidates(projects, A, None, "feat/801-p", "", wts, fork) == {})
            os.remove(real_g1)
        os.rename(real_g1 + ".389", real_g1)

        bodies = []
        for step in sc["steps"]:
            if step["kind"] == "merge-main":
                continue  # replayed above, before discovery
            at(step["at"])
            n, want = step["name"], ex["steps"][step["name"]]
            if step["kind"] == "measure":
                before = (state_of(A), state_of(B))
                lines, _e, rc = process_measure(sids[step["session"]], repo, step["branch"], opts, run)
                check("golden4 %s: --measure counts the other session's subagent in the window" % n, lines == want["lines"] and rc == 0, repr(lines))
                check("golden4 %s: --measure writes no state, of either session" % n, (state_of(A), state_of(B)) == before)
                continue
            if step["kind"] == "concurrent":
                def slow(cmd, cwd, env=None, timeout=300):
                    if any(os.path.basename(c) == "cost-table.py" for c in cmd[:2]) and "--post" in cmd:
                        time.sleep(0.5)  # hold each post open: unlocked, both would read the same watermark
                    return run(cmd, cwd, env, timeout)
                before = len(note_bodies(51))
                msgs = {}

                def go(who, mr):
                    msgs[who] = process_round(mr, sids[who], repo, opts, slow)
                threads = [threading.Thread(target=go, args=tuple(r), daemon=True) for r in step["rounds"]]
                for t in threads:
                    t.start()
                for t in threads:
                    t.join(120)
                check("golden4 %s: two sessions posting at once, each wanting the other's lock, finish (no deadlock)" % n,
                      not any(t.is_alive() for t in threads), repr(msgs))
                posted = note_bodies(51)[before:]
                bodies += posted
                recs = [ct.parse_record(b) or {} for b in posted]
                check("golden4 %s: both rounds posted, as records 2 and 3" % n, all(m.startswith("Posted") for m in msgs.values())
                      and sorted(r.get("k") for r in recs) == want["record_numbers"], repr((msgs, [r.get("k") for r in recs])))
                orch = want["orchestrator_tokens"]
                got = sorted(total(b) or 0 for b in posted)
                shared = want["shared_agent_tokens"]
                check("golden4 %s: the agent both sessions wanted is in exactly one of the two records" % n,
                      got in (sorted([orch["opener"] + shared, orch["worker"]]), sorted([orch["opener"], orch["worker"] + shared])), repr(got))
                for who in ("opener", "worker"):
                    check("golden4 %s: %s's state after" % (n, who), state_of(sids[who]) == want["states"][who], repr(state_of(sids[who])))
                continue
            msg = hook(step["mr"], sids[step["session"]])
            check("golden4 %s: posted" % n, msg.startswith("Posted"), msg)
            body = note_bodies(step["mr"])[-1] if note_bodies(step["mr"]) else ""
            bodies.append(body)
            rec = ct.parse_record(body) or {}
            tot = rec.get("total", {})
            check("golden4 %s: record number and totals" % n, rec.get("k") == want["record"]
                  and tot.get(("tok", "all")) == want["total_tokens"] and str(tot.get(("usd", "all"))) == want["total_usd"], repr(rec))
            for line in want["rows"]:
                check("golden4 %s: row %s" % (n, line[:30]), line in body.split("\n"), body)
            for text in want["contains"]:
                check("golden4 %s: contains %s" % (n, text[:40]), text in body, body)
            for text in want["absent"]:
                check("golden4 %s: does not contain %s" % (n, text[:40]), text not in body, body)
            for text in ex["forbidden_anywhere"]:
                check("golden4 %s: never %s" % (n, text), text not in body, body)
            table = [l for l in body.split("\n") if l.startswith("|")]
            for text in ex["forbidden_in_table"]:
                check("golden4 %s: no %s in a table row" % (n, text), not any(text in l for l in table), "\n".join(table))
            for who in ("opener", "worker"):
                check("golden4 %s: %s's state after" % (n, who), state_of(sids[who]) == want["states"][who], repr(state_of(sids[who])))
        check("golden4: the stale session gets no state file (nothing of it was read or claimed)", state_of(stale_sid) is None)
        last = tu.parse_time(sc["steps"][-1]["at"])
        every, seen_ids = 0, set()
        for path in sorted(glob.glob(os.path.join(projects, "**", "*.jsonl"), recursive=True)):
            if stale_sid in path:
                continue
            for line in open(path, encoding="utf-8"):
                e = json.loads(line)
                u = (e.get("message") or {}).get("usage") if e.get("type") == "assistant" else None
                if not u or e["message"]["id"] in seen_ids or tu.parse_time(e["timestamp"]) > last:
                    continue
                seen_ids.add(e["message"]["id"])
                every += sum(u.get(k, 0) for k in tu.FIELDS)
        got = sum(total(b) or 0 for b in bodies)
        check("golden4: both sessions' records add up to both sessions' usage (each agent claimed once, nothing dropped)",
              got == every == ex["session_total_tokens"], "records %d, transcripts %d, expected %d" % (got, every, ex["session_total_tokens"]))

        # --- the write-ahead claim with another session's agents in it ---------------------------------------
        pend_ex = ex["pending_phase"]
        phase = []

        def claim(before):
            got_ = note_bodies(51)
            if len(got_) == before + 1:
                phase.append(total(got_[-1]))
                return phase[-1]
            return None
        n0 = len(note_bodies(51))
        at("2026-11-07T13:30:00Z")
        real_ws = globals()["write_state"]
        globals()["write_state"] = lambda *a, **k: False
        try:
            m = process_round(51, A, repo, opts, run)
        finally:
            globals()["write_state"] = real_ws
        pa = (state_of(A) or {}).get("pending", {})
        check("golden4 pending (a): the post lands, its commit fails: the claim names the other session's agents with their "
              "watermarks before and after, and THAT session's watermarks are already advanced",
              m.startswith("Posted") and claim(n0) == pend_ex["records"][0]
              and pa.get("foreign") == {B: {g1: {"from": "2026-11-07T13:00:00Z", "to": "2026-11-07T13:30:00Z"},
                                            g1d: {"from": "2026-11-07T13:00:00Z", "to": "2026-11-07T13:30:00Z"}}}
              and state_of(B)["agents"][g1] == "2026-11-07T13:30:00Z", repr((m, pa, state_of(B))))
        check("golden4 pending (a): the other session's own fields are untouched by the advance",
              state_of(B)["orchestrator_until"] == "2026-11-07T13:00:00Z" and state_of(B)["agents"][g2] == "2026-11-07T12:10:00Z")
        n0 = len(note_bodies(51))
        at("2026-11-07T13:50:00Z")
        m = process_round(51, A, repo, opts, run)
        check("golden4 pending (a): the next round adopts it (the other session stays advanced) and claims only what is after it",
              m.startswith("Posted") and claim(n0) == pend_ex["records"][1] and "pending" not in state_of(A)
              and state_of(B)["agents"][g1] == "2026-11-07T13:30:00Z", repr((m, state_of(A), state_of(B))))
        n0 = len(note_bodies(51))
        at("2026-11-07T14:00:00Z")

        def failing_ct(cmd, cwd, env=None, timeout=300):
            if any(os.path.basename(c) == "cost-table.py" for c in cmd[:2]) and "--post" in cmd:
                return 1, "", "glab api POST timed out\n"
            return run(cmd, cwd, env, timeout)
        m = process_round(51, A, repo, opts, failing_ct)
        check("golden4 pending (b): cost-table fails before the POST: no record, the claim stays, the other session is advanced ahead",
              m.startswith("Record skipped") and len(note_bodies(51)) == n0 and (state_of(A).get("pending") or {}).get("foreign")
              and state_of(B)["agents"][g1] == "2026-11-07T14:00:00Z", repr((m, state_of(A), state_of(B))))
        at("2026-11-07T14:05:00Z")
        m = process_round(51, A, repo, opts, run)
        check("golden4 pending (b): the record is definitely absent: the other session's watermarks are rolled back first, so the "
              "next record claims that agent's stretch exactly once",
              m.startswith("Posted") and claim(n0) == pend_ex["records"][2] and "pending" not in state_of(A)
              and state_of(B)["agents"][g1] == "2026-11-07T14:05:00Z", repr((m, phase, state_of(B))))
        want_phase, seen_phase = 0, set()
        for path in sorted(glob.glob(os.path.join(projects, "**", "*.jsonl"), recursive=True)):
            for line in open(path, encoding="utf-8"):
                e = json.loads(line)
                u = (e.get("message") or {}).get("usage") if e.get("type") == "assistant" else None
                if u and e["message"]["id"] not in seen_phase and "2026-11-07T13:00:00Z" < e["timestamp"] <= "2026-11-07T14:05:00Z":
                    seen_phase.add(e["message"]["id"])
                    want_phase += sum(u.get(k, 0) for k in tu.FIELDS)
        check("golden4 pending: the phase's records add up to both sessions' usage in it (none twice, none dropped)",
              phase == pend_ex["records"] and sum(phase) == want_phase == pend_ex["tokens"], repr((phase, want_phase)))

        # --- the guards, each against the replayed state ---------------------------------------------------------
        spath_b = state_path(cfg, B)
        saved_b = open(spath_b, encoding="utf-8").read()
        doc_b = json.loads(saved_b)
        rewind = dict(doc_b, agents=dict(doc_b["agents"], **{g1: "2026-11-07T12:00:00Z"}))
        until = "2026-11-07T14:06:00Z"
        with session_locks([A, B]) as lk:
            open(spath_b, "w", encoding="utf-8").write(json.dumps(dict(rewind, pending={
                "mr": 52, "project": "g/p", "since": "2026-11-07T12:10:00Z", "until": "2026-11-07T13:00:00Z", "agents": {g1d: "2026-11-07T13:00:00Z"}})))
            busy = select_foreign({B: [g1]}, lk, "g/p", "feat/801-p", until, opts)
            open(spath_b, "w", encoding="utf-8").write(json.dumps(rewind))
            free = select_foreign({B: [g1]}, lk, "g/p", "feat/801-p", until, opts)
            open(spath_b, "w", encoding="utf-8").write(json.dumps(dict(rewind, orchestrator_until="2026-11-07T12:00:00Z")))
            orch_wm = select_foreign({B: [g1]}, lk, "g/p", "feat/801-p", until, opts)
            open(spath_b, "w", encoding="utf-8").write(json.dumps(dict(rewind, orchestrator_until="2026-11-07T12:00:00Z", pending={
                "mr": 52, "project": "g/p", "since": "2026-11-07T12:00:00Z", "until": "2026-11-07T12:45:00Z", "agents": {}})))
            orch_pend = select_foreign({B: [g1]}, lk, "g/p", "feat/801-p", until, opts)
            open(spath_b, "w", encoding="utf-8").write("{not json")
            broken = select_foreign({B: [g1]}, lk, "g/p", "feat/801-p", until, opts)
            open(spath_b, "w", encoding="utf-8").write(json.dumps(rewind))
            write_pins(cfg, B, pin_key("g/p", "feat/802-q"), {g1})
            pinned = select_foreign({B: [g1]}, lk, "g/p", "feat/801-p", until, opts)
            os.remove(pins_path(cfg, B))
        check("golden4 guard: an agent (or its descendant) in its own session's unsettled pending claim is left out, with a fixed note",
              busy["claims"] == {} and any("unsettled claim" in x for x in busy["notes"]), repr(busy))
        check("golden4 guard: ... and without that claim it would be claimed, measured over its own session's watermark",
              list(free["claims"]) == [B] and free["claims"][B]["agents"] == [g1]
              and free["claims"][B]["members"] == {g1: "2026-11-07T12:00:00Z", g1d: "2026-11-07T14:05:00Z"}, repr(free))
        check("golden4 guard: the unclaimed-orchestrator count starts after the other session's own orchestrator watermark "
              "(after 13:00: none; after 12:00: its 12:40 response) and after its pending claim's end when one may have landed",
              free["orchestrator"] == 0 and orch_wm["orchestrator"] == 8000 and orch_pend["orchestrator"] == 0
              and list(orch_pend["claims"]) == [B], repr((free["orchestrator"], orch_wm["orchestrator"], orch_pend["orchestrator"])))
        check("golden4 guard: an unreadable state of the other session leaves its agents out (never guessed around)",
              broken["claims"] == {} and any("unreadable" in x for x in broken["notes"]), repr(broken))
        check("golden4 guard: an agent its own session pinned to another branch is left out", pinned["claims"] == {}, repr(pinned))
        with session_locks([A]) as lk:
            unlocked = select_foreign({B: [g1]}, lk, "g/p", "feat/801-p", until, opts)
        check("golden4 guard: a session whose lock is not held is never read or claimed",
              unlocked["claims"] == {} or fcntl is None, repr(unlocked))
        # rollback: only a watermark still at the claim's `to` goes back.
        open(spath_b, "w", encoding="utf-8").write(json.dumps(dict(doc_b, agents=dict(doc_b["agents"], **{g1: "2026-11-07T14:30:00Z", g2: "2026-11-07T14:00:00Z"}))))
        rollback_foreign(cfg, {B: {g1: {"from": "2026-11-07T14:00:00Z", "to": "2026-11-07T14:20:00Z"},
                                   g2: {"from": None, "to": "2026-11-07T14:00:00Z"}}})
        rb = state_of(B)["agents"]
        check("golden4 rollback: a watermark that moved on stays; one still at `to` goes back (to none, when there was none)",
              rb[g1] == "2026-11-07T14:30:00Z" and g2 not in rb, repr(rb))
        open(spath_b, "w", encoding="utf-8").write(saved_b)
        # An id that is also in the posting session's own directory is the posting session's: never a foreign candidate.
        own_dir = os.path.join(projects, "-fixture", A)
        shutil.copy(os.path.join(projects, "-fixture", B, "subagents", "agent-%s.jsonl" % g1), os.path.join(own_dir, "subagents"))
        check("golden4 guard: an agent id that is also in this session's own directory is not another session's",
              foreign_candidates(projects, A, own_dir, "feat/801-p", "", wts, fork) == {}, repr(foreign_candidates(projects, A, own_dir, "feat/801-p", "", wts, fork)))
        os.remove(os.path.join(own_dir, "subagents", "agent-%s.jsonl" % g1))
        # The lock order: sorted, whatever order the caller names them in.
        order = []
        real_fd = globals()["_lock_fd"]
        globals()["_lock_fd"] = lambda sid_, block=True: order.append(sid_) or real_fd(sid_, block)
        try:
            with session_locks([B, A, B, "../bad"]):
                pass
        finally:
            globals()["_lock_fd"] = real_fd
        check("golden4 locks: taken in sorted session-id order, once each, never an invalid id",
              order == sorted([A, B]) or fcntl is None, repr(order))
        if fcntl is not None:
            with session_locks([B]):
                with session_locks([A]) as lk2:
                    got_b = lk2.try_add(B)
            check("golden4 locks: try_add never waits: another holder's lock is reported busy", got_b is False)
            lockdir = os.path.join(cfg, "mr-cost-state")
            os.symlink(os.path.join(tmp, "elsewhere-389"), os.path.join(lockdir, "5eed0000-0000-4000-8000-0000000000ee.lock"))
            check("golden4 locks: a symlinked lock file is never followed: try_add reports it not held",
                  Locks().try_add("5eed0000-0000-4000-8000-0000000000ee") is False
                  and not os.path.exists(os.path.join(tmp, "elsewhere-389")))
            # #2155: a lock file symlinked to a file INSIDE the config root passes containment, and is still
            # never followed (O_NOFOLLOW): not held.
            inside = os.path.join(cfg, "inside-2155")
            open(inside, "w").close()
            os.symlink(inside, os.path.join(lockdir, "5eed0000-0000-4000-8000-0000000021ee.lock"))
            check("golden4 locks: a lock file symlinked inside the config root is not followed either",
                  Locks().try_add("5eed0000-0000-4000-8000-0000000021ee") is False or not hasattr(os, "O_NOFOLLOW"))
            # #2155 security review: that file blocks only its own session. Another session's is skipped (left
            # unlocked, so never claimed from) and the post goes on; the posting session's own is raised.
            if hasattr(os, "O_NOFOLLOW"):
                with session_locks([A, "5eed0000-0000-4000-8000-0000000021ee"], own=A) as lk3:
                    skip_ok = lk3.holds(A) and not lk3.holds("5eed0000-0000-4000-8000-0000000021ee")
                try:
                    with session_locks([A, "5eed0000-0000-4000-8000-0000000021ee"], own="5eed0000-0000-4000-8000-0000000021ee"):
                        own_raised = False
                except OSError:
                    own_raised = True
                check("golden4 locks: an unopenable lock file of another session is skipped; the posting session's own is raised",
                      skip_ok and own_raised, repr((skip_ok, own_raised)))
            # #2155 completeness: the same rule when the lock file is symlinked OUTSIDE the config root.
            out_sid = "5eed0000-0000-4000-8000-0000000031ee"
            os.symlink(os.path.join(tmp, "elsewhere-2155-out"), os.path.join(lockdir, out_sid + ".lock"))
            with session_locks([A, out_sid], own=A) as lk4:
                out_skip_ok = lk4.holds(A) and not lk4.holds(out_sid)
            try:
                with session_locks([A, out_sid], own=out_sid):
                    out_own_raised = False
            except LockPathError:
                out_own_raised = True
            check("golden4 locks: a lock file symlinked outside the root: another session's is skipped, the posting session's own is raised",
                  out_skip_ok and out_own_raised and not os.path.exists(os.path.join(tmp, "elsewhere-2155-out")),
                  repr((out_skip_ok, out_own_raised)))
    finally:
        globals()["now_utc"] = saved_now
        os.environ.clear()
        os.environ.update(saved_env)
        shutil.rmtree(tmp, ignore_errors=True)


# Variables git itself sets (a hook runs with GIT_DIR and friends) that make EVERY git command, even
# `git -C <scratch repo>`, act on the outer repository. The self-test builds scratch repos and runs
# `checkout -B main`, `symbolic-ref` and commits in them, so they must not be inherited.
REPO_LOCATING_GIT_ENV = ("GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX",
                         "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE")


def golden_sweep(check):
    """#3152: --sweep posts record 1 for MRs the hook missed, from the creating session's local
    transcript, with a window ending at the MR's created_at. Fake glab, temp git dir and config dir, synthetic
    transcripts; no network. Covers: exact create match (fallback directory scan), a backgrounded create, a
    trailer-led lookup, the created_at window end, a pointer record for an already-claimed window, no local
    transcript, `cost-ledger: off` and an existing record skipped, the merged-MR cache, two concurrent sweeps."""
    import shutil
    import threading
    tmp = tempfile.mkdtemp(prefix="cost-sweep-")
    saved_env, saved_now = dict(os.environ), globals()["now_utc"]
    try:
        bindir = os.path.join(tmp, "bin")
        os.makedirs(bindir)
        shim = os.path.join(bindir, "glab")
        with open(shim, "w", encoding="utf-8") as f:
            f.write('#!/bin/sh\nexec "%s" "%s" "$@"\n' % (sys.executable, os.path.join(GOLDEN, "fake-glab.py")))
        os.chmod(shim, 0o700)  # owner-only exec is enough for a test shim
        repo = os.path.join(tmp, "wt-sweep")
        subprocess.run(["git", "init", "-q", repo], check=True)
        subprocess.run(["git", "-C", repo, "remote", "add", "origin", "https://example.test/g/p.git"], check=True)
        empty = os.path.join(tmp, "gitconfig")
        open(empty, "w").close()
        gstate = os.path.join(tmp, "glab-state.json")
        os.environ.update({"PATH": bindir + os.pathsep + saved_env.get("PATH", ""), "FAKE_GLAB_STATE": gstate,
                           "FAKE_GLAB_PROJECT": urllib.parse.quote("g/p", safe=""),
                           "CLAUDE_CONFIG_DIR": os.path.join(tmp, "claude-config"),
                           "GIT_CONFIG_GLOBAL": empty, "GIT_CONFIG_NOSYSTEM": "1"})
        # A fixed host id, so the swept and pointer records compare byte for byte with expected.json.
        import cost_host
        os.makedirs(os.path.dirname(cost_host.host_path()), exist_ok=True)
        with open(cost_host.host_path(), "w", encoding="ascii") as f:
            f.write("0a1b2c3d\n")
        projects = os.path.join(tmp, "projects")
        here_slug = claude_slug(os.path.realpath(repo))
        sids = {k: "5eed0500-0000-4000-8000-00000000000%d" % i for i, k in enumerate(("s1", "s2", "s3", "s4", "s5", "s6", "s7"), 1)}
        url = "https://example.test/g/p/-/merge_requests/%d\n"

        def use(ts, mid, n):
            return {"type": "assistant", "isSidechain": False, "timestamp": ts, "message": {
                "id": mid, "model": "claude-opus-5-5", "role": "assistant",
                "usage": {"input_tokens": n, "output_tokens": 0, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0}}}

        def bash(ts, mid, tid, cmd, n=1000):
            e = use(ts, mid, n)
            e["message"]["content"] = [{"type": "tool_use", "id": tid, "name": "Bash", "input": {"command": cmd}}]
            return e

        def result(ts, tid, out):
            text = out if isinstance(out, str) else ""
            return {"type": "user", "isSidechain": False, "timestamp": ts, "toolUseResult": out if isinstance(out, dict) else {"stdout": out, "stderr": ""},
                    "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": tid, "content": text}]}}

        def write(slug, sid, entries):
            d = os.path.join(projects, slug, sid)
            os.makedirs(d, exist_ok=True)
            with open(d + ".jsonl", "w", encoding="utf-8") as f:
                f.write("".join(json.dumps(e) + "\n" for e in [{"type": "user", "isSidechain": False, "timestamp": entries[0]["timestamp"],
                                                                "message": {"role": "user", "content": "start"}}] + entries))

        D = "2026-11-07T"
        write(here_slug, sids["s1"], [use(D + "09:00:00Z", "a1", 100000),
                                      bash(D + "09:20:00Z", "a2", "t1", "glab mr view 49"), result(D + "09:20:01Z", "t1", url % 49),
                                      bash(D + "09:30:00Z", "a3", "t2", "glab mr create --yes"), result(D + "09:31:00Z", "t2", url % 41),
                                      use(D + "10:30:00Z", "a4", 50000)])
        write("-somewhere-else", sids["s2"], [use(D + "09:00:00Z", "b1", 7000),
                                              bash(D + "09:10:00Z", "b2", "t3", "glab mr create --yes"), result(D + "09:11:00Z", "t3", url % 42)])
        write(here_slug + "-wt-43-gone", sids["s3"], [use(D + "09:00:00Z", "c1", 3000),
                                                      bash(D + "09:10:00Z", "c2", "t4", "glab mr create --yes"),
                                                      result(D + "09:10:30Z", "t4", {"stdout": "", "stderr": "", "backgroundTaskId": "bg1"}),
                                                      dict(bash(D + "09:20:00Z", "c3", "t5", "python3 scripts/post-mr-cost.py --retry --mr 43 --session %s" % sids["s3"]),
                                                           cwd=os.path.realpath(repo) + "-wt/43-gone")])
        # A sibling repo whose path only shares this one's prefix (`<repo>-www`): never scanned, so its create
        # of !41 does not make !41 ambiguous (#3152).
        write(here_slug + "-www", "5eed0500-0000-4000-8000-0000000000ee", [use(D + "09:00:00Z", "w1", 1000),
                                      bash(D + "09:30:00Z", "w2", "tw", "glab mr create --yes"), result(D + "09:31:00Z", "tw", url % 41)])
        # One session creating two MRs (!70, then !71): the sweep goes newest first, but !70 still posts first,
        # so it gets its own record and not a pointer into !71's window.
        write(here_slug, "5eed0500-0000-4000-8000-0000000000aa", [use(D + "12:00:00Z", "x1", 3000),
                                      bash(D + "12:09:00Z", "x2", "t70", "glab mr create --yes"), result(D + "12:10:00Z", "t70", url % 70),
                                      use(D + "12:15:00Z", "x3", 5000),
                                      bash(D + "12:19:00Z", "x4", "t71", "glab mr create --yes"), result(D + "12:20:00Z", "t71", url % 71)])
        write(here_slug, sids["s4"], [use(D + "09:00:00Z", "d1", 20000),
                                      bash(D + "09:59:00Z", "d2", "t6", "glab mr create --yes"), result(D + "10:00:00Z", "t6", url % 47),
                                      bash(D + "10:59:00Z", "d3", "t7", "glab mr create --yes"), result(D + "11:00:00Z", "t7", url % 48)])
        write(here_slug, sids["s5"], [use(D + "09:00:00Z", "e1", 1000),
                                      bash(D + "09:10:00Z", "e2", "t8", "glab mr create --yes"), result(D + "09:11:00Z", "t8", url % 50)])
        write(here_slug, sids["s6"], [use(D + "09:00:00Z", "f1", 4000),
                                      bash(D + "09:10:00Z", "f2", "t9", "glab mr create --yes"), result(D + "09:11:00Z", "t9", url % 51)])
        recent = (datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(days=1)).strftime(TS_FMT)

        def mr(iid, created, state="opened", desc="", **kw):
            d = {"iid": iid, "state": state, "created_at": created, "updated_at": recent, "source_branch": "feat/%d-x" % iid,
                 "description": desc}
            d.update(kw)
            return d
        # !41's branch names a 4-digit issue, so its pinned heading in expected.json is no bare issue reference.
        mrs = {"41": mr(41, D + "09:31:00.500Z", source_branch="feat/4101-x"), "42": mr(42, D + "09:11:00Z"), "43": mr(43, D + "09:15:00Z"),
               "47": mr(47, D + "10:00:00Z"), "48": mr(48, D + "11:00:00Z", "merged", merged_at=recent),
               "49": mr(49, D + "09:40:00Z"), "50": mr(50, D + "09:11:00Z", desc="## Gates\n- cost-ledger: off\n"),
               "70": mr(70, D + "12:10:00Z"), "71": mr(71, D + "12:20:00Z"),
               # No transcript on this machine for any of these: the index must not re-read every transcript per MR.
               "60": mr(60, D + "08:00:00Z"), "61": mr(61, D + "08:01:00Z"), "62": mr(62, D + "08:02:00Z")}
        commits = {"42": [{"message": "feat: x\n\nClaude-Session: %s\nClaude-Host: 1234abcd\n" % sids["s2"]}],
                   "49": [{"message": "feat: y\n\nClaude-Session: %s\nClaude-Host: abcdef12\n" % sids["s7"]}]}
        with open(gstate, "w", encoding="utf-8") as f:
            json.dump({"mrs": mrs, "notes": {}, "next_id": 1, "commits": commits}, f)
        opts = Opts(projects, os.path.join(GOLDEN, "prices.json"), "2026-11-08")
        ct = _cost_table()

        def notes(iid):
            with open(gstate, encoding="utf-8") as f:
                return json.load(f)["notes"].get(str(iid), [])

        # The hook posted !48's record 1 at 11:00:30, so session s4's window through then is claimed.
        globals()["now_utc"] = lambda: D + "11:00:30Z"
        hook = {"tool_name": "Bash", "tool_input": {"command": "glab mr create --yes"},
                "tool_response": {"stdout": url % 48}, "session_id": sids["s4"], "cwd": repo}
        m48 = process(hook, opts) or ""
        globals()["now_utc"] = saved_now
        check("#3152 sweep: setup, the hook posts !48", m48.startswith("Posted"), m48)
        prefixes = repo_slugs(run, repo)
        check("#3152 sweep: the fallback scan reads this repo's transcript dirs, torn-down worktrees included, and no other",
              set(session_transcripts(projects, prefixes)) == {sids[k] for k in ("s1", "s3", "s4", "s5", "s6")} | {"5eed0500-0000-4000-8000-0000000000aa"},
              repr(prefixes))
        check("#3152 sweep: slug_in_repo takes the repo, its wt and .claude worktrees, and no sibling sharing the prefix",
              [slug_in_repo(here_slug + x, [here_slug]) for x in ("", "-wt-9-x", "--claude-worktrees-agent-1", "-www", "x")]
              == [True, True, True, False, False])
        # #3152: the exact-project rule on Visiban's own names. `visiban/visiban-www` and `visiban/visiban-enterprise`
        # share the `visiban/visiban` prefix, in the MR URL, the transcript directory slug and the --retry cwd.
        vb, vw = "/Users/u/repos/visiban", "/Users/u/repos/visiban-www"
        check("#3152 sweep: slug_in_repo keeps visiban, its -wt worktrees and .claude worktrees, and no visiban-www or visiban-enterprise",
              [slug_in_repo(claude_slug(x), [claude_slug(vb)]) for x in
               (vb, vb + "-wt/3152-x", vb + "/.claude/worktrees/agent-1", vw, vb + "-enterprise", vw + "/sub")]
              == [True, True, True, False, False, False])
        check("#3152 sweep: in_roots (the --retry cwd) takes visiban and visiban-wt paths, never visiban-www",
              [in_roots(x, [vb, vb + "-wt"]) for x in (vb + "/backend", vb + "-wt/3152-x", vw, vw + "/scripts", vb + "-enterprise")]
              == [True, True, False, False, False])
        vprobe = os.path.join(projects, "-vb-probe", sids["s7"] + ".jsonl")
        for proj_url, want_vb, want_vw in (("visiban/visiban-www", None, D + "14:01:00Z"), ("visiban/visiban", D + "14:01:00Z", None)):
            write("-vb-probe", sids["s7"], [use(D + "14:00:00Z", "v1", 10), bash(D + "14:00:30Z", "v2", "tv1", "glab mr create --yes"),
                                            result(D + "14:01:00Z", "tv1", "https://gitlab.com/%s/-/merge_requests/41\n" % proj_url)])
            got = (creating_match(vprobe, "visiban/visiban", 41), creating_match(vprobe, "visiban/visiban-www", 41))
            check("#3152 sweep: a create printed for %s matches only that exact project, never a prefix of it" % proj_url,
                  got == (want_vb, want_vw), repr(got))
        shutil.rmtree(os.path.join(projects, "-vb-probe"))
        del TRANSCRIPT_READS[:]
        lines, rc = process_sweep(repo, opts)
        out = "\n".join(lines)
        reads = list(TRANSCRIPT_READS)
        check("#3152 sweep: one read per transcript for the whole sweep, with three MRs that have no local transcript",
              len(reads) == len(set(reads)) and set(session_transcripts(projects, prefixes).values()) <= set(reads)
              and all(any(l.startswith("!%d " % i) and "no local transcript" in l for l in lines) for i in (60, 61, 62)), repr(reads))
        check("#3152 sweep: newest created first (!71 before !49 before !41)",
              [i for i in (71, 49, 41) for n, l in enumerate(lines) if l.startswith("!%d " % i)]
              == sorted((71, 49, 41), key=lambda i: [n for n, l in enumerate(lines) if l.startswith("!%d " % i)][0]), out)
        r70 = ct.parse_record(notes(70)[-1]["body"]) if notes(70) else {}
        r71 = ct.parse_record(notes(71)[-1]["body"]) if notes(71) else {}
        check("#3152 sweep: a session's older MR still posts first: !70 and !71 each get record 1 with figures",
              (r70 or {}).get("k") == 1 and not (r70 or {}).get("pointer") and (r70 or {}).get("end") == D + "12:10:00Z"
              and (r71 or {}).get("k") == 1 and not (r71 or {}).get("pointer") and (r71 or {}).get("end") == D + "12:20:00Z",
              repr((r70, r71)))
        host = host_id()
        r41 = ct.parse_record(notes(41)[-1]["body"]) if notes(41) else {}
        check("#3152 sweep: exact create match (directory scan) posts record 1 on !41 with the sweep footer",
              len(notes(41)) == 1 and (r41 or {}).get("posted_by") == host and (r41 or {}).get("k") == 1, out)
        check("#3152 sweep: record 1's window ends at the MR's created_at, not now, and leaves later usage out",
              (r41 or {}).get("end") == D + "09:31:00Z" and ((r41 or {}).get("total") or {}).get(("tok", "all")) == 102000, repr(r41))
        r42 = ct.parse_record(notes(42)[-1]["body"]) if notes(42) else {}
        check("#3152 sweep: trailer-led lookup finds a session outside this repo's transcript dirs (!42)",
              len(notes(42)) == 1 and ((r42 or {}).get("total") or {}).get(("tok", "all")) == 8000 and "found by" not in out, out)
        r43 = ct.parse_record(notes(43)[-1]["body"]) if notes(43) else {}
        check("#3152 sweep: a backgrounded create followed by --retry --mr is matched (!43)",
              len(notes(43)) == 1 and (r43 or {}).get("end") == D + "09:15:00Z", out)
        # The retry command prints no URL, so it counts only for this session and this repo (#3152).
        roots = repo_roots(run, repo)
        inside, s_p, s_o = os.path.realpath(repo), "5eed0500-0000-4000-8000-0000000000cc", "5eed0500-0000-4000-8000-0000000000dd"
        for label, session, cwd_, want in (("names another session", s_o, inside, None), ("names this session", s_p, inside, D + "13:20:00Z"),
                                           ("has no --session", None, inside, D + "13:20:00Z"),
                                           ("runs outside this repo", s_p, "/somewhere/else", None)):
            cmd = "python3 scripts/post-mr-cost.py --retry --mr 43" + (" --session " + session if session else "")
            write("-retry-probe", s_p, [use(D + "13:00:00Z", "p1", 10), bash(D + "13:10:00Z", "p2", "tp1", "glab mr create --yes"),
                                        result(D + "13:10:30Z", "tp1", {"stdout": "", "stderr": "", "backgroundTaskId": "bgp"}),
                                        dict(bash(D + "13:20:00Z", "p3", "tp2", cmd), cwd=cwd_)])
            pp = os.path.join(projects, "-retry-probe", s_p + ".jsonl")
            got = [creating_match(pp, proj, 43, roots) for proj in ("g/p", "other/proj")]
            check("#3152 sweep: after a backgrounded create, a --retry --mr 43 that %s %s" % (label, "matches" if want else "is not a create"),
                  got[0] == want and (got[1] is None or want is not None) and creating_match(pp, "g/p", 43) is None, repr(got))
        shutil.rmtree(os.path.join(projects, "-retry-probe"))
        p47 = ct.parse_record(notes(47)[-1]["body"]) if notes(47) else {}
        check("#3152 sweep: a window already claimed gets a pointer record naming !48 record 1, with no figures (!47)",
              len(notes(47)) == 1 and (p47 or {}).get("pointer", {}).get("mr") == 48 and p47["pointer"]["k"] == 1
              and p47["pointer"]["end"] == D + "11:00:30Z" and p47.get("posted_by") == host and not p47.get("total"), repr(p47))
        with open(os.path.join(GOLDEN, "expected.json"), encoding="utf-8") as f:
            want_sweep = json.load(f)["sweep"]
        check("#3152 sweep: the swept record 1 on !41, with its `Posted by: sweep` line, matches expected.json byte for byte",
              host == "0a1b2c3d" and bool(notes(41)) and notes(41)[0]["body"] == want_sweep["41"], notes(41)[0]["body"] if notes(41) else "")
        check("#3152 sweep: the pointer record on !47 matches expected.json byte for byte",
              bool(notes(47)) and notes(47)[0]["body"] == want_sweep["47"], notes(47)[0]["body"] if notes(47) else "")
        check("#3152 sweep: no local transcript posts nothing and names the host ids from the trailers (!49)",
              not notes(49) and any(l.startswith("!49") and "abcdef12" in l and "no local transcript" in l for l in lines), out)
        check("#3152 sweep: a URL printed by a non-create command (glab mr view) is not a create",
              creating_match(os.path.join(projects, here_slug, sids["s1"] + ".jsonl"), "g/p", 49) is None)
        # A trailer-named session that is local but shows no create (its output went to a file): the message says
        # --retry is needed by hand, not "no local transcript" (#3152).
        s9 = "5eed0500-0000-4000-8000-000000000009"
        write(here_slug + "-wt-53", s9, [use(D + "09:00:00Z", "i1", 1000),
                                         bash(D + "09:10:00Z", "i2", "t30", "glab mr create --yes > /tmp/mr.txt"), result(D + "09:11:00Z", "t30", "")])
        loc = find_creator("g/p", 53, [s9], projects, prefixes)
        check("#3152 sweep: a local trailer session with no create names that session, not 'no local transcript'",
              loc == (None, "local", s9), repr(loc))
        with open(gstate, encoding="utf-8") as f:
            st = json.load(f)
        st["mrs"]["53"] = mr(53, D + "09:11:00Z")
        st["commits"]["53"] = [{"message": "feat: z\n\nClaude-Session: %s\nClaude-Host: 1234abcd\n" % s9}]
        with open(gstate, "w", encoding="utf-8") as f:
            json.dump(st, f)
        ll, _ = process_sweep(repo, opts)
        check("#3152 sweep: and the sweep line says the session is local but shows no create, and to run --retry by hand",
              not notes(53) and any(l.startswith("!53") and "session %s is local but shows no create for !53" % s9 in l
                                    and "--retry --mr 53 --session %s" % s9 in l and "no local transcript" not in l for l in ll), repr(ll))
        # A backgrounded create, then an Agent result that names !12: not a create. The task-output tool's
        # result for THAT task is (#3152).
        bgc = [use(D + "11:00:00Z", "h1", 1000), bash(D + "11:30:00Z", "h2", "t20", "glab mr create --yes"),
               result(D + "11:30:30Z", "t20", {"stdout": "", "stderr": "", "backgroundTaskId": "bgx"})]
        agent = use(D + "11:40:00Z", "h3", 10)
        agent["message"]["content"] = [{"type": "tool_use", "id": "t21", "name": "Agent", "input": {"prompt": "review"}}]
        write("-bg-agent", sids["s7"], bgc + [agent, result(D + "11:50:00Z", "t21", "see " + url % 12)])
        bga = os.path.join(projects, "-bg-agent", sids["s7"] + ".jsonl")
        check("#3152 sweep: after a backgrounded create, an Agent result naming the MR is not its create",
              creating_match(bga, "g/p", 12) is None, repr(creating_match(bga, "g/p", 12)))
        for tid, want in (("bgx", D + "11:50:00Z"), ("other", None)):
            out_ = use(D + "11:40:00Z", "h4", 10)
            out_["message"]["content"] = [{"type": "tool_use", "id": "t22", "name": "TaskOutput", "input": {"task_id": tid}}]
            write("-bg-task", sids["s7"], bgc + [out_, result(D + "11:50:00Z", "t22", url % 12)])
            got = creating_match(os.path.join(projects, "-bg-task", sids["s7"] + ".jsonl"), "g/p", 12)
            check("#3152 sweep: the task-output result for task %s %s the create" % (tid, "is" if want else "is not"), got == want, repr(got))
        shutil.rmtree(os.path.join(projects, "-bg-agent"))
        shutil.rmtree(os.path.join(projects, "-bg-task"))
        check("#3152 sweep: `cost-ledger: off` is skipped (!50)", not notes(50) and "!50" not in out, out)
        check("#3152 sweep: an MR with a record is skipped (!48 keeps one note)", len(notes(48)) == 1, out)
        check("#3152 sweep: exit 0", rc == 0, repr(rc))
        check("#3152 sweep: the merged MR with a record is cached", "48" in read_sweep_cache(config_root(), "g/p"))
        # Two concurrent sweeps (threads, so they share nothing but the locks and the forge): one record on !51.
        with open(gstate, encoding="utf-8") as f:
            st = json.load(f)
        st["mrs"]["51"] = mr(51, D + "09:11:00Z")
        st["notes"]["51"] = [{"id": 999, "body": "## Cost of this MR\nforged", "system": False, "author": {"id": 66}}]
        with open(gstate, "w", encoding="utf-8") as f:
            json.dump(st, f)
        open(gstate + ".log", "w").close()
        res = []
        ts = [threading.Thread(target=lambda: res.append(process_sweep(repo, opts))) for _ in range(2)]
        for t in ts:
            t.start()
        for t in ts:
            t.join()
        with open(gstate + ".log", encoding="utf-8") as f:
            log = f.read()
        check("#3152 sweep: another user's forged heading does not count as a record, and two concurrent sweeps post "
              "exactly one record on !51", len(notes(51)) == 2 and notes(51)[-1]["author"]["id"] == 7, repr(res))
        check("#3152 sweep: a cached merged MR's notes are not read again", "merge_requests/48/notes" not in log, log[-400:])
        check("#3152 sweep: and the records already posted are not posted again",
              [len(notes(i)) for i in (41, 42, 43, 47, 49, 50)] == [1, 1, 1, 1, 0, 0])
        # A pointer is a record with zero figures: a fix round on !47 after it posts record 2 (#3152).
        with open(os.path.join(projects, here_slug, sids["s4"] + ".jsonl"), "a", encoding="utf-8") as f:
            f.write(json.dumps(use(D + "11:30:00Z", "d4", 5000)) + "\n")
        globals()["now_utc"] = lambda: D + "12:00:00Z"
        r47 = process_round(47, sids["s4"], repo, opts) or ""
        globals()["now_utc"] = saved_now
        k47 = ct.parse_record(notes(47)[-1]["body"]) if len(notes(47)) == 2 else {}
        check("#3152 sweep: --round on !47 after its pointer record posts record 2, with a running total",
              r47.startswith("Posted") and (k47 or {}).get("k") == 2 and "Running total: n/a" not in notes(47)[-1]["body"],
              r47 + " | " + (notes(47)[-1]["body"] if notes(47) else ""))
        # --dry-run on a fresh MR with no record: it names the record it would post and posts nothing.
        s8 = "5eed0500-0000-4000-8000-000000000008"
        write(here_slug, s8, [use(D + "09:00:00Z", "g1", 2000),
                              bash(D + "09:10:00Z", "g2", "t10", "glab mr create --yes"), result(D + "09:11:00Z", "t10", url % 52)])
        with open(gstate, encoding="utf-8") as f:
            st = json.load(f)
        st["mrs"]["52"] = mr(52, D + "09:11:00Z")
        with open(gstate, "w", encoding="utf-8") as f:
            json.dump(st, f)
        dl, _ = process_sweep(repo, opts, dry_run=True)
        check("#3152 sweep: --dry-run on an MR with no record says it would post record 1 and posts nothing (!52)",
              not notes(52) and any(l.startswith("!52") and "would post record 1 from session %s" % s8 in l for l in dl), repr(dl))
        # The detached launcher: rate-limited by a stamp, never waits on the child.
        calls = []
        a = sweep_background(repo, popen=lambda cmd, **kw: calls.append((cmd, kw)), now=1000000.0)
        b = sweep_background(repo, popen=lambda cmd, **kw: calls.append((cmd, kw)), now=1000000.0 + 60)
        c = sweep_background(repo, popen=lambda cmd, **kw: calls.append((cmd, kw)), now=1000000.0 + SWEEP_RATE_SECONDS + 1)
        check("#3152 sweep: the launcher starts one detached child, then skips for 15 minutes",
              (a, b, c) == ("started", "recent", "started") and len(calls) == 2
              and calls[0][1].get("start_new_session") and calls[0][1].get("stdin") == subprocess.DEVNULL
              and "--hard-timeout" in calls[0][0], repr((a, b, c, calls[:1])))
        def boom(cmd, **kw):
            raise OSError("no exec")
        f1 = sweep_background(repo, popen=boom, now=1000000.0 + 2 * SWEEP_RATE_SECONDS + 5)
        f2 = sweep_background(repo, popen=lambda cmd, **kw: calls.append((cmd, kw)), now=1000000.0 + 2 * SWEEP_RATE_SECONDS + 6)
        # Race: B reads the stale stamp, and before B claims it other sessions run to completion. The
        # stamp claim is serialized by a lock file, so across A, B and C exactly one sweep launches.
        race_calls = []
        stamp_path = sweep_stamp(config_root(), repo_project(run, repo))
        race_now = 2000000.0 + 2 * SWEEP_RATE_SECONDS
        def race_launch(cmd, **kw):
            race_calls.append(cmd)
        real_getmtime, real_rename = os.path.getmtime, os.rename
        def run_hooked(hooks_getmtime=None, hooks_rename=None):
            os.path.getmtime = hooks_getmtime or real_getmtime
            os.rename = hooks_rename or real_rename
            try:
                return sweep_background(repo, popen=race_launch, now=race_now)
            finally:
                os.path.getmtime, os.rename = real_getmtime, real_rename
        # Two sessions: A runs to completion inside B's stale read.
        os.utime(stamp_path, (2000000.0, 2000000.0))
        seen = {"n": 0}
        def late_getmtime(p):
            m = real_getmtime(p)
            if p == stamp_path and seen["n"] == 0:
                seen["n"] = 1
                seen["a"] = sweep_background(repo, popen=race_launch, now=race_now)
            return m
        rb = run_hooked(late_getmtime)
        check("#3152 sweep: two sessions racing on one stale stamp launch exactly one sweep",
              seen.get("a") != rb and sorted([seen.get("a"), rb]) == ["recent", "started"] and len(race_calls) == 1
              and os.path.exists(stamp_path), repr((seen.get("a"), rb, len(race_calls))))
        # Three sessions: A runs inside B's stale read, C runs inside B's claim window (after any rename
        # B makes) and again after B returns. One launch in total, and the stamp is still there.
        del race_calls[:]
        race_now += 2 * SWEEP_RATE_SECONDS
        os.utime(stamp_path, (race_now - 2 * SWEEP_RATE_SECONDS, race_now - 2 * SWEEP_RATE_SECONDS))
        seen = {"n": 0, "r": []}
        def late_getmtime3(p):
            m = real_getmtime(p)
            if p == stamp_path and seen["n"] == 0:
                seen["n"] = 1
                seen["a"] = sweep_background(repo, popen=race_launch, now=race_now)
            return m
        def late_rename3(src, dst):
            real_rename(src, dst)
            if "a" in seen and not seen["r"]:  # B's own claim, not A's
                seen["r"].append(sweep_background(repo, popen=race_launch, now=race_now))
        rb3 = run_hooked(late_getmtime3, late_rename3)
        if not seen["r"]:
            seen["r"].append(sweep_background(repo, popen=race_launch, now=race_now))
        check("#3152 sweep: three sessions racing on one stale stamp launch exactly one sweep and keep the stamp",
              len(race_calls) == 1 and os.path.exists(stamp_path)
              and [seen.get("a"), rb3, seen["r"][0]].count("started") == 1,
              repr((seen.get("a"), rb3, seen["r"], len(race_calls))))
        # A held lock means another session is claiming right now: stand down without launching.
        del race_calls[:]
        os.utime(stamp_path, (0.0, 0.0))
        held = os.open(stamp_path + ".lock", os.O_CREAT | os.O_RDWR, 0o600)
        try:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
            rl = sweep_background(repo, popen=race_launch, now=race_now + 10 * SWEEP_RATE_SECONDS)
        finally:
            os.close(held)
        check("#3152 sweep: a held stamp lock stands the launcher down without launching",
              rl == "recent" and not race_calls and os.path.exists(stamp_path + ".lock"), repr((rl, len(race_calls))))
        check("#3152 sweep: a launch that fails frees the stamp, so the next session retries", (f1, f2) == ("failed", "started"),
              repr((f1, f2)))
        # The hard timeout kills a sweep whose glab hangs.
        hang = os.path.join(tmp, "hangbin")
        os.makedirs(hang)
        with open(os.path.join(hang, "glab"), "w", encoding="utf-8") as f:
            f.write("#!/bin/sh\nexec %s -c 'import time; time.sleep(600)'\n" % sys.executable)
        os.chmod(os.path.join(hang, "glab"), 0o700)
        import time
        t0 = time.time()
        p = subprocess.Popen([sys.executable, os.path.abspath(__file__), "--sweep", "--hard-timeout"], cwd=repo,
                             env=dict(os.environ, PATH=hang + os.pathsep + saved_env.get("PATH", ""), COST_SWEEP_TIMEOUT="1"),
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        try:
            prc = p.wait(timeout=30)
        except subprocess.TimeoutExpired:
            os.killpg(p.pid, 9)
            prc = None
        check("#3152 sweep: --hard-timeout ends a sweep whose glab hangs, within seconds",
              prc is not None and prc != 0 and time.time() - t0 < 20, repr((prc, time.time() - t0)))
    finally:
        globals()["now_utc"] = saved_now
        os.environ.clear()
        os.environ.update(saved_env)
        shutil.rmtree(tmp, ignore_errors=True)


def self_test():
    cfg_tmp = tempfile.mkdtemp(prefix="post-mr-cost-config-")
    saved = os.environ.get("CLAUDE_CONFIG_DIR")
    saved_git = {k: os.environ.pop(k) for k in REPO_LOCATING_GIT_ENV if k in os.environ}
    os.environ["CLAUDE_CONFIG_DIR"] = cfg_tmp  # never touch the real ~/.claude/mr-cost-state
    try:
        return _self_test()
    finally:
        os.environ.update(saved_git)
        if saved is None:
            os.environ.pop("CLAUDE_CONFIG_DIR", None)
        else:
            os.environ["CLAUDE_CONFIG_DIR"] = saved


def _self_test():
    fails, n = [], [0]

    def check(name, cond, detail=""):
        n[0] += 1
        if not cond:
            fails.append("%s %s" % (name, detail))

    check("no repo-locating GIT_* variable leaks into the self-test (a pre-push hook sets GIT_DIR, and "
          "every scratch repo would be the outer one)",
          not [k for k in REPO_LOCATING_GIT_ENV if k in os.environ],
          repr([k for k in REPO_LOCATING_GIT_ENV if k in os.environ]))

    url = "https://gitlab.com/g/p/-/merge_requests/1745\n"
    check("create + url -> iid", mr_iid("glab mr create --title x --yes", {"stdout": url}) == 1745)
    check("create in a chain", mr_iid("git push && glab mr create --yes", url) == 1745)
    check("no create -> none", mr_iid("glab mr view 5", url) is None)
    check("no url -> none", mr_iid("glab mr create --yes", "boom") is None)
    check("huge digit run is not an iid", mr_iid("glab mr create", "/-/merge_requests/" + "9" * 12) is None)

    calls = []

    def runner_for(enabled_rc):
        def r(cmd, cwd, env=None, timeout=300):
            calls.append(cmd)
            if cmd[-1:] == ["enabled"]:
                return enabled_rc, "", ""
            if cmd[:3] == ["git", "remote", "get-url"]:
                return 0, "https://gitlab.com/g/p.git\n", ""
            if cmd[:3] == ["git", "rev-parse", "--git-common-dir"]:
                return 0, os.path.join(tempfile.gettempdir(), "stub-git-dir") + "\n", ""
            return 0, "", ""
        return r

    payload = {"tool_name": "Bash", "tool_input": {"command": "glab mr create --yes"},
               "tool_response": {"stdout": url}, "session_id": "abc-123", "cwd": os.getcwd()}
    for rc, label in ((1, "off"), (2, "unreadable")):
        calls.clear()
        check("ledger %s -> silent no-op" % label, process(payload, runner=runner_for(rc)) is None and len(calls) == 1)
    # A create that went to the background before printing its URL (#2638).
    timed_out = ("Command did not complete within its 120s timeout and was moved to the background (ID: b1). "
                 "Output is being written to: /tmp/b1.output. You will be notified when it completes.")
    unfinished = {"stdout": "", "stderr": "", "interrupted": False}
    # The primary timeout case is the real dict a hook receives (!2120): no sentence anywhere in it.
    moved = dict(unfinished, isImage=False, noOutputExpected=False, backgroundTaskId="bd79heav1",
                 timedOutAfterMs=120000, backgroundCwdHint="Session cwd remains /x.")
    check("an empty or non-string backgroundTaskId is not a backgrounded call",
          not any(backgrounded_call({}, dict(unfinished, backgroundTaskId=v)) for v in ("", None, 1, True)))
    shapes = (("timed-out dict", {}, moved),
              ("timeout text", {}, timed_out),
              ("run_in_background text", {"run_in_background": True}, "Command running in background with ID: b1."),
              ("run_in_background input alone", {"run_in_background": True}, unfinished))
    sentinel = os.path.join(os.environ["CLAUDE_CONFIG_DIR"], "mr-cost-state", "abc-123.json")
    os.makedirs(os.path.dirname(sentinel), exist_ok=True)
    with open(sentinel, "w", encoding="utf-8") as f:
        f.write("not json: reading this would be refused, writing it would change it")
    with open(sentinel, "rb") as f:
        before = f.read()
    for label, extra, response in shapes:
        bg = dict(payload, tool_input=dict({"command": "glab mr create --yes"}, **extra), tool_response=response)
        calls.clear()
        msg = process(bg, runner=runner_for(0)) or ""
        check("backgrounded (%s) -> the retry hint with the session and a literal <iid>" % label,
              "Record 1 (## Cost of this MR) is not posted" in msg and "--retry --mr <iid> --session abc-123" in msg
              and "that MR's own project" in msg and "this repo's checkout" not in msg
              and OUTCOME["why"] == "backgrounded before the MR URL", repr(msg))
        check("backgrounded (%s) -> only the setting is read: nothing posted" % label,
              len(calls) == 1 and calls[0][-1:] == ["enabled"], repr(calls))
        calls.clear()
        check("backgrounded (%s), ledger off -> quiet" % label,
              process(bg, runner=runner_for(1)) is None and len(calls) == 1 and "off or unreadable" in OUTCOME["why"])
    msg = process(dict(payload, session_id="../x", tool_response=moved), runner=runner_for(0)) or ""
    check("backgrounded with no usable session says <session-id>", "--session <session-id> " in msg, repr(msg))
    with open(sentinel, "rb") as f:
        check("backgrounded: the session state is left untouched", f.read() == before)
    os.remove(sentinel)
    calls.clear()
    check("a create that failed with no URL (not backgrounded) stays quiet",
          process(dict(payload, tool_response={"stdout": "", "stderr": "boom"}), runner=runner_for(0)) is None
          and not calls and OUTCOME["why"] == "glab mr create ran but no MR URL was printed")
    calls.clear()
    check("a failed create whose own output says 'running in background' stays quiet",
          process(dict(payload, tool_response={"stdout": "", "stderr": "remote: pipeline running in background\nERROR: 409"}),
                  runner=runner_for(0)) is None and not calls)
    calls.clear()
    check("a backgrounded command that is not an MR create stays quiet",
          process(dict(payload, tool_input={"command": "pytest", "run_in_background": True}, tool_response=timed_out),
                  runner=runner_for(0)) is None and not calls)
    calls.clear()
    check("non-MR command never touches anything",
          process(dict(payload, tool_input={"command": "ls"}), runner=runner_for(0)) is None and not calls)
    check("bad session id is reported, not fatal",
          "no usable session id" in (process(dict(payload, session_id="../x"), runner=runner_for(0)) or ""))
    check("off marker regex", OFF_MARKER_RE.search("## Gates\ncost-ledger: off\n") is not None
          and OFF_MARKER_RE.search("cost-ledger: on") is None)
    real_glab = globals()["glab_json"]
    try:
        globals()["glab_json"] = lambda path, cwd: {} if path.endswith("%d" % 1745) else None
        msg = process(payload, runner=runner_for(0))
        check("unreadable notes are reported, not silent", msg is not None and "could not read its notes" in msg)
        globals()["glab_json"] = lambda path, cwd: [{"body": "## Cost of this MR (#1)"}] if "notes" in path else {}
        check("existing comment -> quiet", process(payload, runner=runner_for(0)) is None
              and OUTCOME["why"] == "a cost comment already exists")
    finally:
        globals()["glab_json"] = real_glab
    gd = tempfile.mkdtemp(prefix="post-mr-cost-log-")
    subprocess.run(["git", "init", "-q", gd], check=False)
    secret = "glab mr create --description SECRET-TOKEN-xyz"
    log_firing(gd, dict(payload, tool_input={"command": secret}), None)
    try:
        with open(os.path.join(gd, ".git", "mr-cost-hook.log"), encoding="utf-8") as f:
            logged = f.read()
    except OSError:
        logged = ""
    check("log line written with the outcome", "session=abc-123" in logged and "outcome=" in logged)
    check("log never carries command text", "SECRET-TOKEN" not in logged)

    def round_runner(enabled_rc):
        def r(cmd, cwd, env=None, timeout=300):
            calls.append(cmd)
            return (enabled_rc, "", "") if cmd[-1:] == ["enabled"] else (0, "", "")
        return r

    calls.clear()
    check("round: ledger off -> nothing else runs",
          "off or unreadable" in process_round(7, "abc-123", os.getcwd(), runner=round_runner(1)) and len(calls) == 1)
    check("round: bad session id is reported",
          "no usable session id" in process_round(7, "../x", os.getcwd(), runner=round_runner(0)))
    check("measure: ledger off -> no lines, nothing run",
          process_measure("abc-123", os.getcwd(), "", runner=round_runner(1))[0] == [])
    # Retry hints, the exception path and the project check (macrodream/blueprint#387).
    check("retry hint names the session and the iid", "--retry --mr 7 --session abc-123" in retry_hint(7, "abc-123"))
    check("retry hint with no usable session says <session-id>, never a bare command",
          "--retry --mr 7 --session <session-id>" in retry_hint(7, "../x"))
    check("retry hint with an unknown iid prints the literal <iid>", "--retry --mr <iid> --session" in retry_hint(None, "abc-123"))
    check("no usable session id: the message carries a --session to pass",
          "--session <session-id>" in (process(dict(payload, session_id="../x"), runner=lambda *a, **k: (0, "https://gitlab.test/g/p.git", "")) or ""))
    mixed = "ls /-/merge_requests/3 && https://x.test/g/p/-/merge_requests/9\n"
    check("the iid and the project come from ONE match: a bare /-/merge_requests/3 before the full URL is not the MR",
          mr_ref(mixed) == ("g/p", 9) and mr_iid("glab mr create", mixed) == 9 and mr_project(mixed) == "g/p"
          and mr_ref("see /-/merge_requests/3") == (None, 3) and mr_ref("nothing") == (None, None))
    deep = "/".join("sub%d" % i for i in range(1, 16)) + "/proj"     # 16 segments, past any fixed cap
    check("a deeply nested GitLab project is read from the MR URL, the origin remote and a pending claim",
          mr_ref("https://h.test/%s/-/merge_requests/4" % deep) == (deep, 4)
          and parse_remote("git@h.test:%s.git" % deep) == deep and PROJECT_PATH_RE.match(deep) is not None)
    check("the default transcript directory is $CLAUDE_CONFIG_DIR/projects", Opts().projects_dir == os.path.join(config_root(), "projects"))
    check("mr_project reads the namespace/project of the URL", mr_project("https://h.test/ns/sub/p/-/merge_requests/5") == "ns/sub/p"
          and mr_project({"stdout": "see https://h.test/g/p/-/merge_requests/9\n"}) == "g/p" and mr_project("nope") is None)
    for url, want in (("https://h.test/g/p.git", "g/p"), ("git@h.test:g/sub/p.git", "g/sub/p"), ("ssh://git@h.test:2222/g/p", "g/p"),
                      ("https://h.test/g/p/", "g/p"), ("/local/path", None), ("", None)):
        check("parse_remote %r" % url, parse_remote(url) == want, repr(parse_remote(url)))
    check("a project from another repo is never posted on (the hook's cwd is the session's repo)",
          "opened on h/other, not on this session's repo (g/p)" in (process(
              dict(payload, tool_response={"stdout": "https://x.test/h/other/-/merge_requests/9\n"}),
              runner=lambda cmd, cwd, env=None, timeout=300: (0, "https://x.test/g/p.git\n" if cmd[:3] == ["git", "remote", "get-url"] else "", "")) or ""))
    errored = io.StringIO()
    saved_stdin, saved_stdout = sys.stdin, sys.stdout
    sys.stdin, sys.stdout = io.StringIO(json.dumps(dict(payload, tool_response={"stdout": "x/-/merge_requests/9"}, cwd=7)) ), errored
    try:
        main()
    finally:
        sys.stdin, sys.stdout = saved_stdin, saved_stdout
    check("the hook's exception path names post-mr-cost.py --retry with the iid",
          "post-mr-cost.py --retry --mr 9 --session abc-123" in errored.getvalue() and "by hand" not in errored.getvalue(), errored.getvalue())
    errored = io.StringIO()
    sys.stdin, sys.stdout = io.StringIO("not json"), errored
    try:
        main()
    finally:
        sys.stdin, sys.stdout = saved_stdin, saved_stdout
    check("an unreadable hook payload still prints the literal <iid> command", "--retry --mr <iid>" in errored.getvalue(), errored.getvalue())
    check("ISSUE_RE reads the branch", ISSUE_RE.search("fix/1234-thing").group(1) == "1234"
          and ISSUE_RE.search("chore/mr-cost-comment-enforcement") is None)

    # Attribution by brief.
    br, lf = "feat/101-a", "101-a"
    check("brief naming the branch -> this MR", attribution("Implement feat/101-a now", br, lf) is True)
    check("brief naming the worktree leaf (a path) -> this MR", attribution("work in ../wt/101-a/ please", br, lf) is True)
    check("brief naming another branch only -> not this MR", attribution("Fix fix/202-b", br, lf) is False)
    check("brief naming both: this MR wins", attribution("feat/101-a, not fix/202-b", br, lf) is True)
    check("brief naming no branch -> usage decides (None)", attribution("Run the regression check", br, lf) is None)
    check("a longer branch is another branch (feat/101-a-v2 is not feat/101-a)", attribution("on feat/101-a-v2", br, lf) is False)
    check("sentence-final period still matches", attribution("Branch is feat/101-a.", br, lf) is True)
    check("a remote prefix still matches", attribution("origin/feat/101-a", br, lf) is True)
    check("an empty leaf matches nothing", attribution("anything", br, "") is None)

    # The exclusive lower bound.
    check("bound is one microsecond past the second", bound("2026-11-07T10:00:00Z") == "2026-11-07T10:00:00.000001Z")

    # State: atomic write, validation, never backwards, legacy marker not read.
    gd2 = tempfile.mkdtemp(prefix="post-mr-cost-state-")
    sid = "sess-1"
    check("no state file -> empty state", read_state(gd2, sid) == {"orchestrator_until": None, "agents": {}})
    st = read_state(gd2, sid)
    aid = "a1111111111111111"
    check("write_state succeeds", write_state(gd2, sid, st, "2026-11-07T10:00:00Z", [aid]))
    check("state round-trips", read_state(gd2, sid) == {"orchestrator_until": "2026-11-07T10:00:00Z", "agents": {aid: "2026-11-07T10:00:00Z"}})
    check("no temp file left behind", [f for f in os.listdir(os.path.join(gd2, "mr-cost-state")) if f.endswith(".tmp")] == [])
    write_state(gd2, sid, read_state(gd2, sid), "2026-11-07T09:00:00Z", [aid])
    check("a watermark never moves backwards", read_state(gd2, sid)["orchestrator_until"] == "2026-11-07T10:00:00Z")
    # #2152: a state dir symlinked outside the config root is refused (StateError / False), never followed or crashed on.
    gd_esc = tempfile.mkdtemp(prefix="post-mr-cost-esc-")
    gd_out = tempfile.mkdtemp(prefix="post-mr-cost-out-")
    os.symlink(gd_out, os.path.join(gd_esc, "mr-cost-state"))
    try:
        read_state(gd_esc, "sess-1")
        esc_read = False
    except StateError:
        esc_read = True
    check("a symlinked state dir is refused on read", esc_read)
    check("a symlinked state dir is refused on write (False, no raise)",
          write_state(gd_esc, "sess-1", {"orchestrator_until": None, "agents": {}}, "2026-11-07T10:00:00Z", []) is False
          and os.listdir(gd_out) == [])
    # #2152: state_lock degrades to NO lock (runs the body, creates no lock file) when the state dir escapes the config root.
    prev_cfg = os.environ.get("CLAUDE_CONFIG_DIR")
    os.environ["CLAUDE_CONFIG_DIR"] = gd_esc
    ran = []
    esc_sids = ["5eed0000-0000-4000-8000-0000000021a1", "5eed0000-0000-4000-8000-0000000021a2"]
    try:
        if fcntl is not None:
            with state_lock("sess-1"):
                ran.append(1)
            # #2155: the same for a real session id, and for several sessions at once (session_locks): the
            # body runs, no session is held (so select_foreign claims nothing), and try_add cannot take one.
            with session_locks(esc_sids) as lk_esc:
                ran.append(2 if not any(lk_esc.holds(x) for x in esc_sids) and not lk_esc.try_add(esc_sids[0]) else -2)
    finally:
        if prev_cfg is None:
            os.environ.pop("CLAUDE_CONFIG_DIR", None)
        else:
            os.environ["CLAUDE_CONFIG_DIR"] = prev_cfg
    check("an escaping state dir: state_lock runs the body without a lock file outside the root",
          (ran == [1, 2] or fcntl is None) and os.listdir(gd_out) == [], repr((ran, os.listdir(gd_out))))
    # #2152: find_session_dir skips a session dir that symlinks outside the projects dir, and keeps the others.
    pd = tempfile.mkdtemp(prefix="post-mr-cost-proj-")
    os.makedirs(os.path.join(pd, "slug-a", "sess-ok"))
    os.makedirs(os.path.join(pd, "slug-b-link-real"), exist_ok=True)
    os.symlink(gd_out, os.path.join(pd, "slug-b-link-real", "sess-esc"))
    try:
        find_session_dir("sess-esc", pd)
        esc_sd = False
    except ValueError:
        esc_sd = True
    check("find_session_dir: a symlinked session dir that escapes the projects dir fails closed (ValueError)", esc_sd)
    prev_cfg2 = os.environ.get("CLAUDE_CONFIG_DIR")
    os.environ["CLAUDE_CONFIG_DIR"] = tempfile.mkdtemp(prefix="post-mr-cost-cfg-")
    try:
        plan_res = plan(lambda *a, **k: (1, "", ""), pd, "sess-esc", None, "b", set(), types.SimpleNamespace(projects_dir=pd), "2026-11-07T10:00:00Z")
    finally:
        if prev_cfg2 is None:
            os.environ.pop("CLAUDE_CONFIG_DIR", None)
        else:
            os.environ["CLAUDE_CONFIG_DIR"] = prev_cfg2
    check("plan: a rejected session dir posts nothing and names the reason (no measured 0, a named agent is not dropped silently)",
          plan_res[:6] == (None,) * 6 and "outside the projects directory" in (plan_res[6] or ""), repr(plan_res))
    # symlink loop for the state dir (RuntimeError from Path.resolve on Python < 3.13) behaves like the escape case
    gd_loop = tempfile.mkdtemp(prefix="post-mr-cost-loop-")
    os.symlink(os.path.join(gd_loop, "mr-cost-state"), os.path.join(gd_loop, "mr-cost-state"))
    try:
        read_state(gd_loop, "sess-1")
        loop_read = False
    except StateError:
        loop_read = True
    check("a looping state dir is refused as a StateError, not an uncaught error", loop_read)
    check("a looping state dir: write_state returns False", write_state(gd_loop, "sess-1", {"orchestrator_until": None, "agents": {}}, "2026-11-07T10:00:00Z", []) is False)
    os.environ["CLAUDE_CONFIG_DIR"] = gd_loop
    try:
        loop_ran = []
        if fcntl is not None:
            with state_lock("sess-1"):
                loop_ran.append(1)
    finally:
        if prev_cfg2 is None:
            os.environ.pop("CLAUDE_CONFIG_DIR", None)
        else:
            os.environ["CLAUDE_CONFIG_DIR"] = prev_cfg2
    check("a looping state dir: state_lock runs with no lock", loop_ran == [1] or fcntl is None)
    # the write side and the read side accept the same project paths (a namespace may start with `_` or `.`)
    gd_us = tempfile.mkdtemp(prefix="post-mr-cost-us-")
    us_proj = parse_remote("https://gitlab.com/_alice/proj.git")
    check("a project path starting with `_` parses", us_proj == "_alice/proj", repr(us_proj))
    us_st = read_state(gd_us, "sess-1")
    check("a `_alice/proj` pending claim round-trips write_pending -> read_state",
          write_pending(gd_us, "sess-1", us_st, {"mr": 11, "project": us_proj, "since": "2026-11-07T09:00:00Z", "until": "2026-11-07T10:00:00Z", "agents": {}})
          and read_state(gd_us, "sess-1").get("pending", {}).get("project") == "_alice/proj")
    check("find_session_dir: an in-tree session dir is found (as its resolved path)",
          find_session_dir("sess-ok", pd) == os.path.realpath(os.path.join(pd, "slug-a", "sess-ok")))
    open(os.path.join(gd2, "mr-cost-last-until"), "w").write("2999-01-01T00:00:00Z\n")
    check("the legacy shared marker is never read", read_state(gd2, sid)["orchestrator_until"] == "2026-11-07T10:00:00Z"
          and read_state(gd2, "other-session")["orchestrator_until"] is None)
    for label, text in (("not JSON", "{nope"), ("wrong schema", '{"schema": 2, "agents": {}}'),
                        ("bad time", '{"schema": 1, "orchestrator_until": "yesterday", "agents": {}}'),
                        ("bad agent id", '{"schema": 1, "orchestrator_until": null, "agents": {"../x": "2026-11-07T10:00:00Z"}}')):
        open(state_path(gd2, "bad"), "w").write(text)
        try:
            read_state(gd2, "bad")
            ok = False
        except StateError:
            ok = True
        check("an invalid state file is an error, never a guess: " + label, ok)

    check("a repo-name leaf (main checkout) does not match `org/repo` in a brief and swallow the exclusion",
          attribution("macrodream/blueprint fix/202-b", br, "blueprint") is False)
    wd = tempfile.mkdtemp(prefix="post-mr-cost-wt-")
    main_co = os.path.join(wd, "main-co")
    git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.test", "-C", main_co]
    subprocess.run(["git", "init", "-q", main_co], check=True)
    subprocess.run(git + ["commit", "-q", "--no-verify", "--allow-empty", "-m", "x"], check=True)
    linked = os.path.join(wd, "101-a")
    subprocess.run(git + ["worktree", "add", "-q", "-b", "feat/101-a", linked], check=True)
    check("worktree_leaf: the main checkout has no leaf", worktree_leaf(run, main_co) == "")
    check("worktree_leaf: a linked worktree's directory is the leaf", worktree_leaf(run, linked) == "101-a")

    # --pin: refuses the default branch, exits non-zero, writes nothing; re-pinning moves an agent.
    subprocess.run(git + ["checkout", "-q", "-B", "main"], check=True)
    a_id = "a1111111111111111"
    lines, err, rc = process_measure("abc-123", main_co, "", runner=run, explicit=[a_id], pin=True)
    check("--pin on main is refused (exit 2) with a clear message and pins nothing",
          rc == 2 and lines == [] and "refusing to pin to the default branch main" in err
          and not os.path.exists(pins_path(config_root(), "abc-123")), repr((rc, err)))
    subprocess.run(git + ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"], check=True)
    check("the default branch is whatever origin/HEAD names", "trunk" in default_branches(run, main_co))
    lines, err, rc = process_measure("abc-123", main_co, "trunk", runner=run, explicit=[a_id], pin=True)
    check("--pin on origin/HEAD's branch is refused too", rc == 2 and "default branch trunk" in err, err)
    lines, err, rc = process_measure("abc-123", main_co, "feat/101-a", runner=run, explicit=[], pin=True)
    check("--pin without --agent is refused", rc == 2 and "--pin needs --agent" in err, err)
    gd3 = tempfile.mkdtemp(prefix="post-mr-cost-pins-")
    write_pins(gd3, "s1", "feat/1-a", {a_id})
    write_pins(gd3, "s1", "feat/2-b", {a_id})
    pins = read_pins(gd3, "s1")
    check("re-pinning an agent to another branch removes it from the first (it belongs to one branch)",
          pins.get("feat/2-b") == [a_id] and a_id not in pins.get("feat/1-a", []), repr(pins))

    check("a brief naming this MR AND another keeps this MR (the precedence is pinned)",
          attribution("branch feat/101-a; the other one is work-wt/202-b and fix/303-c", br, "") is True
          and attribution("the other one is /ws/work-wt/202-b/ and /ws/work-wt/101-a/ is mine", br, "") is True)
    check("a brief naming only another worktree path is another MR's (no branch token needed)",
          attribution("Implement in /ws/work-wt/202-other/ and report", br, "") is False
          and attribution("Implement in /ws/work-wt/202-other/ and report", br, "101-a") is False)
    check("this MR's own worktree path is this MR's, even in the main checkout (leaf '' falls back to the branch's leaf)",
          attribution("Implement in /ws/work-wt/101-a/", br, "") is True)
    check("a docs path or a file name is not a worktree leaf", attribution("see guides/3-tier-model.md and /x/2-columns.png", br, "") is None
          and attribution("dated /notes/2026-11-07/log", br, "") is None)
    check("pins are keyed project:branch", pin_key("g/p", "feat/1-a") == "g/p:feat/1-a" and pin_key("g/q", "feat/1-a") != pin_key("g/p", "feat/1-a"))
    check("the state root is $CLAUDE_CONFIG_DIR, else ~/.claude", config_root() == os.environ["CLAUDE_CONFIG_DIR"])

    # agent_home: a transcript shaped like the real ones (Bash input.command starting `cd /abs/...-wt/<n>-slug && `,
    # Edit with an absolute file_path), classified and never echoed.
    ht = tempfile.mkdtemp(prefix="post-mr-cost-home-")

    def transcript(*calls):
        path = os.path.join(ht, "t%d.jsonl" % len(os.listdir(ht)))
        with open(path, "w", encoding="utf-8") as f:
            f.write(json.dumps({"type": "user", "message": {"role": "user", "content": "SECRET-BRIEF"}}) + "\n")
            for k, (name, inp) in enumerate(calls):
                f.write(json.dumps({"type": "assistant", "message": {"id": "m%d" % k, "content": [
                    {"type": "tool_use", "id": "tu%d" % k, "name": name, "input": inp}]}}) + "\n")
        return path
    wa, wb = "/Users/x/repos/proj-wt/101-first", "/Users/x/repos/proj-wt/202-second"
    top = "/Users/x/repos/proj"
    wts0 = []   # no listed worktree: the `*-wt/<n>-<slug>` leaf rule
    check("home: the majority of Edit/Write paths wins over a cd",
          agent_home(transcript(("Edit", {"file_path": wb + "/a.py"}), ("Write", {"file_path": wb + "/b.py"}),
                                ("Bash", {"command": "cd %s && ls" % wa}), ("Bash", {"command": "cd %s && ls" % wa})), wts0) == ("leaf", "202-second"))
    check("home: no writes, the cd target leads (a read-only auditor)",
          agent_home(transcript(("Bash", {"command": "cd %s && git diff origin/main" % wa}), ("Bash", {"command": "cd %s && git log -1" % wa}),
                                ("Bash", {"command": "cd %s && ls" % wb})), wts0) == ("leaf", "101-first"))
    check("home: git -C counts unless the command is show, diff or log",
          agent_home(transcript(("Bash", {"command": "git -C %s status" % wa})), wts0) == ("leaf", "101-first")
          and agent_home(transcript(("Bash", {"command": "git -C %s show HEAD" % wa}), ("Bash", {"command": "git -C %s diff" % wa}),
                                    ("Bash", {"command": "git -C %s log" % wa})), wts0) is None)
    check("home: two worktrees written EQUALLY is no home (a strict majority is required), so the cd rule decides, then the brief",
          agent_home(transcript(("Edit", {"file_path": wa + "/a"}), ("Edit", {"file_path": wb + "/b"})), wts0) is None
          and agent_home(transcript(("Edit", {"file_path": wa + "/a"}), ("Edit", {"file_path": wb + "/b"}),
                                    ("Bash", {"command": "cd %s && ls" % wb})), wts0) == ("leaf", "202-second"))
    check("home: a tie between two worktrees is no home (the brief decides)",
          agent_home(transcript(("Bash", {"command": "cd %s" % wa}), ("Bash", {"command": "cd %s" % wb})), wts0) is None)
    check("home: writes that are not a majority fall through to the cd rule",
          agent_home(transcript(("Edit", {"file_path": wb + "/a.py"}), ("Write", {"file_path": "/scratch-2152/n.md"}),
                                ("Write", {"file_path": "/scratch-2152/m.md"}), ("Bash", {"command": "cd %s" % wa})), wts0) == ("leaf", "101-first"))
    wl = [(top, "main"), (top + "/.claude/worktrees/agent-p", "feat/1-p"), (top + "/.claude/worktrees/agent-q", "feat/2-q")]
    check("home: a path in a listed worktree is that worktree's BRANCH; the deepest wins, so a worker under .claude/worktrees is never the main checkout",
          agent_home(transcript(("Edit", {"file_path": top + "/.claude/worktrees/agent-p/x.py"})), wl) == ("branch", "feat/1-p")
          and agent_home(transcript(("Edit", {"file_path": top + "/src/x.py"})), wl) == ("branch", "main"))
    check("home: a path under <toplevel>/.claude/worktrees/ in no LISTED worktree is never the main checkout",
          path_home(top + "/.claude/worktrees/agent-gone/x.py", wl) is None
          and path_home(top + "/src/x.py", wl) == ("branch", "main"))
    dup = os.path.join(ht, "dup.jsonl")
    with open(dup, "w", encoding="utf-8") as f:
        for tid, w in (("t1", wb), ("t1", wb), ("t2", wa), ("t3", wa)):
            f.write(json.dumps({"type": "assistant", "message": {"id": "m", "content": [
                {"type": "tool_use", "id": tid, "name": "Edit", "input": {"file_path": w + "/a"}}]}}) + "\n")
    check("home: a tool_use repeated in the transcript (same id) is counted once", agent_home(dup, wts0) == ("leaf", "101-first"))
    check("home: no tool calls, or an unreadable file, is no home",
          agent_home(transcript(("Read", {"file_path": wa + "/a"})), wts0) is None and agent_home(os.path.join(ht, "absent"), wts0) is None)
    check("home: the result carries no path or command text",
          "/Users" not in repr(agent_home(transcript(("Edit", {"file_path": wa + "/a.py"})), wts0)))

    golden_cases(check)
    golden_two_repos(check)
    golden_worktrees(check)
    golden_sessions(check)
    golden_sweep(check)
    if fails:
        for f in fails:
            print("self-test FAIL: " + f, file=sys.stderr)
        return 1
    print("self-test OK (%d checks)" % n[0])
    return 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--self-test"]:
        sys.exit(self_test())
    sys.exit(cli_main(sys.argv[1:]) if sys.argv[1:] else main())
