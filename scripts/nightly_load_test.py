#!/usr/bin/env python3
"""Nightly load test — measures p50/p95/p99 latency for Visiban's most
volume-sensitive read endpoints and fails if any exceeds its committed budget.

Background (#1082): `perf-check` (static N+1 review) and `perf-bench` (query
counts on demand) both measure query *count*, which is correlated with but not
equivalent to latency — a regression from a missing index or a data-volume
change can leave the query count and query text identical while making the
same queries slower. This script measures wall-clock latency directly,
against a large seeded fixture, so that class of regression has somewhere to
show up before a customer notices it.

Covers the read endpoints most sensitive to data volume. card_timeline is the
one boards/migrations 0045 (activity/comment composite indexes) exists to keep
fast. card_search filters with ci_contains (ILIKE on PostgreSQL, #1809), which
migration 0030's trigram GIN indexes can serve for selective terms; its broad
'the' term walks card_board_updated_idx for a one-board viewer. It measures the
access filter and one cursor page, as a one-board user (#1805). Its budget was
re-derived after that change (#2063).
  - board_list              GET  /api/v1/boards/                    (#1723, budget: #1767)
  - board_full              GET  /api/v1/boards/{id}/full/
  - card_search             GET  /api/v1/cards/?search=...          (#1805)
  - card_search_multi_board GET  /api/v1/cards/?search=...          (#1810, as demo3, 200 boards)
  - card_timeline           GET  /api/v1/boards/{id}/cards/{id}/timeline/  (0045)
  - card_timeline_counts    GET  .../timeline/?include_counts=true   (#2195, what the card sheet requests)
  - board_movements         GET  /api/v1/boards/{id}/movements/      (#2237, first page, budget: #2237)
  - board_movements_deep    GET  .../movements/?offset=<3/4 deep>    (#2237, budget: #2237)
  - board_movements_dated   GET  .../movements/?moved_after=<30d ago> (#2237, budget: #2237)
  - card_list               GET  /api/v1/boards/{id}/cards/         (#2239, budget: #2237)
  - cards_archived          GET  /api/v1/boards/{id}/cards/archived/ (#2239, budget: #2237)
  - notifications_list      GET  /api/v1/notifications/
  - notifications_unread    GET  /api/v1/notifications/unread-count/
  - linked_board_full       GET  .../{linked board}/full/            (#2424, 500 cards each with a parent;
                                                                      also the child board preview's read, #2739)
  - linked_card_list        GET  .../{linked board}/cards/           (#2424)
  - children_view           GET  .../{parent board}/children-view/   (#2538, 500 parents x ~100 children)
  - flow_overview_*         GET  .../metrics/overview/ grouped, filtered, custom range, 365 days (#2785)
  - flow_cumulative_flow_day GET .../metrics/cumulative-flow/?date=<30d ago> (#2785)
  - board_movements_exclude_type, board_movements_swimlane  filtered first pages (#2785)
  - aged_*                  the summary, analytics and the metrics/* reads (single and overview) on the AGED board (#2430)
  - analytics_overview, aged_analytics_overview   the overview's two reads fired together by this script (#2430); opening the web Overview sends only the first
  - move_preview            GET  /api/v1/groups/{moved group}/move-preview/?parent={target}  (#3148, 10,000 cards under the group)
  - computed_values_results GET  .../{computed-values board}/computed-values/results/?placement=swimlane  (#2858, 5,000 cards, 8 definitions)
  - share_link_board        GET  /api/share/{token}/  with no credentials  (#3054, 500 cards, each in an open column with movement history)
  - computed_values_summary_results GET  .../{computed-values board}/computed-values/results/?placement=summary  (#2664, 3 Summary widgets)
  - my_cards                GET  /api/v1/cards/mine/  (#3192, as demo3: about 1,600 open assigned cards over 199 boards)
  - my_checks               GET  /api/v1/cards/dimension-plans/mine/  (#3503, as loadtest_checks: 12,000 owned checks over 4 boards)
  - home_attention_counts   GET  /api/v1/boards/attention-counts/?ids=<demo3's 200 boards>  (#3186, as demo3)
  - dimension_matrix        GET  .../{dimension matrix board}/dimension-matrix/?group=column&sort=<first field>:age  (#2745, 2,000 cards x 12 dimensions, page 1)
  - dimension_matrix_next_page  the same read with page 1's next_cursor ("Show 50 more", served from the page-1 snapshot)
  - dimension_matrix_500    the page-1 read on the 500-card board (the #2652 acceptance size)
  - board_list_multi_board  GET  /api/v1/boards/  (#3620, as demo3: 200 boards)
  - flow_forecast           GET  .../{load-test board}/metrics/forecast/?cards=20  (#3549, #3620)
  - group_list, group_detail, group_subgroups, group_members, group_boards  (#3620, on the move-preview groups)
  - board_flows             GET  /api/v1/boards/flows/  (#3620)
  - parent_metrics          GET  .../{children-view child board}/metrics/parents/  (#3620, 500 parents)
  - board_events, board_relations, needs_reassignment_board  GET  .../{reads board}/...  (#3620)
  - needs_reassignment_list GET  /api/v1/needs-reassignment/  (#3620, every board loadtest_analytics administers)
  - ws_access_recheck       PATCH a card until the last of 100 sockets on its board has the frame (#2008)

Peak memory (#2430): with --server-pid-file the script also records the server
process's peak RSS (VmHWM, reset before each scenario) per scenario. Linux only.

Re-measure on breach (#2726): after the whole first pass, each scenario whose p95
breached its budget is measured again, after waiting for a quiet host. A breach on a
contended host is retried (MAX_REMEASURE_ATTEMPTS, one HOST_QUIET_WAIT_BUDGET_SECONDS
for the run) and fails if the host never goes quiet. A breach that passes on
re-measure prints a loud WARNING and stays in the artifact (first-pass figures kept,
the last attempt under "remeasure", all under "remeasure_attempts"). Peak-RSS
violations are never re-measured. Every scenario records the host's load
("host_load": 1-minute load average before/after, CPU busy fraction) from
/proc, which inside the CI container is the whole host's; None where there is no /proc.

Usage (CI — nightly-load-test job in .gitlab-ci.yml):
    python scripts/nightly_load_test.py \\
        --base-url http://localhost:8000 \\
        --token-file /tmp/visiban_load_test_token \\
        --owner-token-file /tmp/visiban_load_test_owner_token \\
        --multi-board-token-file /tmp/visiban_load_test_multi_board_token \\
        --checks-token-file /tmp/visiban_load_test_checks_token \\
        --budget-file backend/nightly-load-test-baseline.json \\
        --output nightly-load-test-results.json

Usage (deriving/re-deriving the committed baseline — see
docs/development/nightly-load-test.md):
    python scripts/nightly_load_test.py --measure-only \\
        --base-url http://localhost:8000 \\
        --token-file /tmp/visiban_load_test_token \\
        --owner-token-file /tmp/visiban_load_test_owner_token \\
        --multi-board-token-file /tmp/visiban_load_test_multi_board_token \\
        --checks-token-file /tmp/visiban_load_test_checks_token \\
        --output nightly-load-test-results.json
    # Then recompute the WHOLE baseline from that artifact with the documented
    # formula budget_p95_ms = ceil(p95_ms * 1.4 / 5) * 5 (see the "Budget
    # derivation" section of docs/development/nightly-load-test.md) — never a
    # round number, and take the artifact from a NUC-runner job.

--owner-token-file (the board owner, demo1) is REQUIRED for a meaningful
board_list scenario: its 60ms budget was derived as the owner, whose access
query spans all 20 board memberships. Without it the scenario would run as the
plain member demo2 and silently measure a cheaper path. The same token sends the
ws_access_recheck card PATCH (#2008). Likewise
--multi-board-token-file (demo3, who owns the --extra-boards fixture) is
REQUIRED for card_search_multi_board: as demo2 it would measure the one-board
plan again (#1810).

Pending budgets (#1810): a scenario whose baseline entry has
"budget_p95_ms": null AND a "pending_budget" issue reference ("#NNNN") is
measured and recorded but not gated, and the run prints a loud PENDING BUDGET
line for it (and a summary at the end) every time. This exists because a
budget may only come from a NUC run (see the doc), so a new scenario can land
before its budget can. The self-test rejects a null budget with no issue
reference, so "pending" can never be a silent default.
"""

import argparse
import json
import math
import os
import re
import statistics
import sys
import base64
import selectors
import socket
import struct
import threading
import time
import urllib.parse
from collections import Counter
from datetime import datetime, timedelta, timezone

import requests

from _paths import PathEscapeError, cli_roots, resolve_within


def _wait_for_url(url: str, timeout: int = 60) -> None:
    """Poll *url* until it returns a non-5xx status or *timeout* seconds elapse."""
    deadline = time.monotonic() + timeout
    attempt = 0
    while time.monotonic() < deadline:
        try:
            r = requests.get(url, timeout=5)
            if r.status_code < 500:
                return
        except requests.exceptions.RequestException:
            pass
        attempt += 1
        print(f"  Waiting for {url} … ({attempt})", flush=True)
        time.sleep(2)
    raise RuntimeError(f"Service at {url} did not become ready within {timeout}s")


def _percentile(samples_ms, pct):
    """Nearest-rank percentile — no interpolation, so the reported number is
    always a value that was actually observed, never a synthetic average of two."""
    ordered = sorted(samples_ms)
    idx = max(0, min(len(ordered) - 1, int(round(pct / 100 * len(ordered))) - 1))
    return ordered[idx]


def _check_budget(p95_ms, budget_ms):
    """Return True if p95_ms is within budget_ms, False otherwise.

    Isolated from run() so --self-test can exercise the exact detection logic
    the nightly job's pass/fail verdict depends on, without needing a live
    server (#1093's house rule — see docs/development/ci-gates.md).
    """
    return p95_ms <= budget_ms


_PENDING_REF = re.compile(r"^#\d+$")


def _pending_budget(name, budgets):
    """Return the issue reference when *name* has an explicit pending budget.

    Pending means the baseline entry exists, has ``budget_p95_ms: null`` and a
    ``pending_budget`` of the form "#NNNN". Anything else returns None, which
    callers treat as a normal scenario (a missing/None budget with no valid
    reference is caught by the self-test, not tolerated here).
    """
    entry = budgets.get(name)
    if not isinstance(entry, dict) or entry.get("budget_p95_ms") is not None:
        return None
    ref = entry.get("pending_budget")
    return ref if isinstance(ref, str) and _PENDING_REF.match(ref) else None


# ── Peak memory (#2430) ────────────────────────────────────────────────────────
#
# The analytics endpoints break on memory before they break on latency: 186-691 MB
# for one request against a 512Mi pod. Python's RSS is a high-water mark of the
# heap, so the measure is the server process's VmHWM, reset immediately before a
# scenario (Linux: writing "5" to /proc/<pid>/clear_refs), read straight after.
# It is an absolute peak, so it includes the server's baseline and whatever the
# earlier scenarios left allocated; the scenario order is fixed, which keeps it
# comparable run to run. It needs the server's PID, so CI starts runserver with
# --noreload (no reloader parent) and writes `$!` to a file.

_STATUS_KB = re.compile(r"^(VmRSS|VmHWM):\s+(\d+)\s+kB\s*$", re.MULTILINE)


def _parse_proc_status(text):
    """Return {"rss_mb", "hwm_mb"} from the text of /proc/<pid>/status."""
    found = {key: int(kb) for key, kb in _STATUS_KB.findall(text)}
    if "VmRSS" not in found or "VmHWM" not in found:
        raise RuntimeError("no VmRSS/VmHWM in /proc status (not Linux, or not a live process)")
    return {"rss_mb": found["VmRSS"] / 1024.0, "hwm_mb": found["VmHWM"] / 1024.0}


class _ServerMemory:
    """Reads and resets the server process's peak RSS. ``pid=None`` disables it."""

    def __init__(self, pid, proc_root="/proc"):
        self.pid = pid
        self.proc_root = proc_root

    @classmethod
    def from_pid_file(cls, path, proc_root="/proc"):
        if not path:
            return cls(None)
        with open(resolve_within(cli_roots(), path), encoding="utf-8") as fh:
            pid = int(fh.read().strip())
        if not sys.platform.startswith("linux") and proc_root == "/proc":
            print("NOTE: --server-pid-file needs Linux /proc; peak memory is NOT measured.")
            return cls(None)
        mem = cls(pid, proc_root=proc_root)
        mem.read()  # fail now, not after twenty minutes, if the PID is wrong
        try:
            # Probe the write reset_peak will do, so an unprivileged or read-only /proc
            # is found now rather than on the first scenario after seeding.
            mem.reset_peak()
        except OSError as exc:
            print(f"NOTE: cannot write /proc/{pid}/clear_refs ({exc}); peak memory is NOT measured.")
            return cls(None)
        return mem

    @property
    def enabled(self):
        return self.pid is not None

    def read(self):
        with open(f"{self.proc_root}/{self.pid}/status", encoding="utf-8") as fh:
            return _parse_proc_status(fh.read())

    def reset_peak(self):
        """Make VmHWM start again from the current RSS."""
        with open(f"{self.proc_root}/{self.pid}/clear_refs", "w", encoding="utf-8") as fh:
            fh.write("5")

    def cpu_seconds(self):
        """User + system CPU seconds the server process (all its threads) has used (#2595)."""
        with open(f"{self.proc_root}/{self.pid}/stat", encoding="utf-8") as fh:
            return _parse_proc_stat_cpu_seconds(fh.read(), os.sysconf("SC_CLK_TCK"))


def _parse_proc_stat_cpu_seconds(text, ticks_per_second):
    """utime + stime from a /proc/<pid>/stat line, in seconds (fields 14 and 15, after the ``(comm)``)."""
    fields = text[text.rindex(")") + 2:].split()
    return (int(fields[11]) + int(fields[12])) / ticks_per_second


def _evaluate_memory_budget(name, peak_mb, budgets):
    """Return (budget_mb, within_budget, violation_msg) for one scenario's peak RSS.

    No ``budget_peak_rss_mb`` (or null) is measure-only, exactly as for latency.
    """
    budget_mb = budgets.get(name, {}).get("budget_peak_rss_mb")
    if budget_mb is None:
        return None, None, None
    within = peak_mb <= budget_mb
    msg = None if within else f"{name}: peak RSS {peak_mb:.0f}MB exceeds budget {budget_mb}MB"
    return budget_mb, within, msg


def _pending_memory_budget(name, budgets):
    """The issue reference when *name* has an explicit pending memory budget, else None."""
    entry = budgets.get(name)
    if not isinstance(entry, dict) or entry.get("budget_peak_rss_mb") is not None:
        return None
    ref = entry.get("pending_memory_budget")
    return ref if isinstance(ref, str) and _PENDING_REF.match(ref) else None


# --- Host load (#2726) ---------------------------------------------------------------
# The job's NUC runner runs other jobs at the same time (all three NUC runners carry
# `nuc`, accept untagged jobs and run jobs concurrently), so a p95 can breach because
# the host was busy, not because the code got slower. Each scenario therefore records
# the host's load over its measurement window. /proc/loadavg and /proc/stat are not
# namespaced: inside the CI docker executor they read the WHOLE HOST, every
# concurrent job included, which is the point. Where there is no /proc (macOS dev
# runs) every figure is None and nothing fails.

def _parse_loadavg_1m(text):
    """The 1-minute load average from the text of /proc/loadavg, or None if unreadable."""
    try:
        return float(text.split()[0])
    except (IndexError, ValueError, AttributeError):
        return None


def _parse_host_cpu_ticks(text):
    """(busy, total) jiffies from the aggregate ``cpu`` line of /proc/stat, or None.

    The first eight fields (user nice system idle iowait irq softirq steal) are the
    total; guest and guest_nice are already counted inside user and nice. Busy is
    total - idle - iowait: a CPU waiting on disk is not doing anyone's work.
    """
    try:
        for line in text.splitlines():
            fields = line.split()
            if fields and fields[0] == "cpu":
                ticks = [int(f) for f in fields[1:9]]
                if len(ticks) < 5:
                    return None
                total = sum(ticks)
                return total - ticks[3] - ticks[4], total
    except (ValueError, AttributeError):
        return None
    return None


def _read_proc_file(proc_root, name):
    try:
        with open(os.path.join(proc_root, name), encoding="utf-8") as fh:
            return fh.read()
    except OSError:
        return None


def _host_load_snapshot(proc_root="/proc"):
    """One reading of the host's 1-minute load average and CPU tick counters (None-safe)."""
    loadavg = _read_proc_file(proc_root, "loadavg")
    stat = _read_proc_file(proc_root, "stat")
    return {
        "loadavg_1m": _parse_loadavg_1m(loadavg) if loadavg is not None else None,
        "cpu_ticks": _parse_host_cpu_ticks(stat) if stat is not None else None,
    }


def _host_load_between(before, after):
    """The ``host_load`` record for one measurement window, from two snapshots.

    cpu_busy_fraction is the host-wide busy share of all CPUs over the window, 0..1;
    None when either reading is missing or no ticks elapsed.
    """
    busy_fraction = None
    if before.get("cpu_ticks") and after.get("cpu_ticks"):
        busy = after["cpu_ticks"][0] - before["cpu_ticks"][0]
        total = after["cpu_ticks"][1] - before["cpu_ticks"][1]
        if total > 0:
            busy_fraction = round(min(1.0, max(0.0, busy / total)), 3)
    return {
        "loadavg_1m_before": before.get("loadavg_1m"),
        "loadavg_1m_after": after.get("loadavg_1m"),
        "cpu_busy_fraction": busy_fraction,
    }


def _format_host_load(host_load):
    """A short human form of a ``host_load`` record for the job log."""
    def _num(v):
        return "n/a" if v is None else f"{v:.2f}"
    cpu = host_load.get("cpu_busy_fraction")
    return (f"host load1 {_num(host_load.get('loadavg_1m_before'))}->{_num(host_load.get('loadavg_1m_after'))}"
            f" cpu {'n/a' if cpu is None else f'{cpu:.0%}'}")


# --- Waiting for a quiet host before a re-measure -------------------------------------
# One immediate re-measure (#2726) often ran while the host was still busy: on 2026-12-28
# (job 19349452356) three scenarios breached twice at 32-98% host CPU and matched their
# budgets on quiet nights. The signal is the CPU busy fraction, not load1, which is a
# 1-minute average and lags: it read 2.27 over a window that was still 27% busy.
#
# While waiting, the load test sends nothing, so what is busy is somebody else.
QUIET_CPU_BUSY_FRACTION = 0.15
# During a measurement the fraction includes the load test's own server and client: 6-7%
# on the quiet nights of 2026-12-26 and 27. A breach above this is not conclusive; the
# 27% re-measure of flow_overview_365 (609.9ms against 590) has to count as contended.
CONTENDED_CPU_BUSY_FRACTION = 0.20
QUIET_SAMPLE_SECONDS = 15
# For the whole run, not per scenario. Nothing enforces that the run fits the job's
# 3-hour timeout: a normal run takes about 27 minutes, but if every scenario breaches and
# takes all 3 attempts (each costing about a first pass) the worst case is about
# 27 + 3x27 + 45 = ~153 minutes. That is under 180 only if contended attempts take about
# as long as the first pass; a job killed by the timeout uploads no artifact.
HOST_QUIET_WAIT_BUDGET_SECONDS = 45 * 60
MAX_REMEASURE_ATTEMPTS = 3


class _QuietHost:
    """Waits for the host to go quiet, within one wait budget for the whole run."""

    def __init__(self, budget_seconds=HOST_QUIET_WAIT_BUDGET_SECONDS, sleep=time.sleep,
                 snapshot=_host_load_snapshot):
        self.budget_seconds = budget_seconds
        self.waited = 0
        self._sleep = sleep
        self._snapshot = snapshot

    @property
    def spent(self):
        return self.waited >= self.budget_seconds

    def wait(self):
        """Sample idle windows until one is quiet or the budget is spent; returns seconds waited.

        With no /proc there is nothing to wait for. A caller judges its measurement by that
        measurement's own host load, never by how this wait ended.
        """
        waited = 0
        while not self.spent:
            before = self._snapshot()
            if before.get("cpu_ticks") is None:
                break
            seconds = min(QUIET_SAMPLE_SECONDS, self.budget_seconds - self.waited)
            self._sleep(seconds)
            waited += seconds
            self.waited += seconds
            busy = _host_load_between(before, self._snapshot())["cpu_busy_fraction"]
            if busy is None or busy < QUIET_CPU_BUSY_FRACTION:
                break
            print(f"  host busy (cpu {busy:.0%}), waiting; "
                  f"{self.waited}/{self.budget_seconds}s of the wait budget used")
        return waited


def _contended(host_load):
    """Whether a measurement ran on a busy host. Unknown load (no /proc) is not contended."""
    busy = host_load.get("cpu_busy_fraction")
    return busy is not None and busy > CONTENDED_CPU_BUSY_FRACTION


def _max_remeasure_attempts(name, iterations, warmup):
    """How many re-measures *name* may have.

    The public share-link read is throttled per IP, so its passes (the first one included,
    plus one fixture read) must stay under the hourly limit. No credit is taken for requests
    aging out of the window while the run waits.
    """
    if name not in _SHARE_LINK_SCENARIOS:
        return MAX_REMEASURE_ATTEMPTS
    passes = (SHARE_LINK_IP_LIMIT_PER_HOUR - 2) // (warmup + iterations)
    return min(MAX_REMEASURE_ATTEMPTS, passes - 1)


def _decide_breaches(p95_first, memory_violations, remeasure):
    """Final violations after the re-measure of each p95 breach (#2726).

    *p95_first* maps scenario name -> its first-pass p95 violation message, in
    measurement order. *memory_violations* are the first-pass peak-RSS violations.
    *remeasure(name)* measures that scenario again and returns its p95 violation
    message, or None when it is within budget (see _remeasure_one for its attempts).

    A p95 breach on a quiet host is final. A breach on a contended host (another job
    on the same NUC inflates a whole stretch of the run) is retried after waiting for a
    quiet host, up to MAX_REMEASURE_ATTEMPTS, and fails closed when the attempts or the
    wait budget run out (see _remeasure_one). Peak RSS is not
    re-measured and always fails: memory is what the code allocates, not how fast a
    contended CPU runs it, so a second pass could only hide a real regression.

    Returns (violations, recovered) — recovered names breached once and then passed.
    """
    violations = list(memory_violations)
    recovered = []
    for name, first in p95_first.items():
        second = remeasure(name)
        if second:
            violations.append(f"{first} (first pass); re-measure: {second}")
        else:
            recovered.append(name)
    return violations, recovered


def _timed(sample):
    """Run ``sample()`` (a list of ms) and return (stats entry with its host_load, raw p95)."""
    host_before = _host_load_snapshot()
    samples_ms = sample()
    host_load = _host_load_between(host_before, _host_load_snapshot())
    p95 = _percentile(samples_ms, 95)
    return {
        "n": len(samples_ms),
        "p50_ms": round(_percentile(samples_ms, 50), 1),
        "p95_ms": round(p95, 1),
        "p99_ms": round(_percentile(samples_ms, 99), 1),
        "mean_ms": round(statistics.mean(samples_ms), 1),
        "max_ms": round(max(samples_ms), 1),
        "host_load": host_load,
    }, p95


def _gate_scenario(name, sampler, entry, p95, budgets, p95_violations, memory_violations, samplers, pending):
    """Gate one first-pass measurement and record what the second pass needs (#2726).

    Records *sampler* (``(sample, iterations, warmup)``) for the re-measure, adds the
    budget fields to *entry* and appends to *p95_violations*, *memory_violations* and
    *pending*. Peak RSS is gated only when *entry* carries ``peak_rss_mb``. Module-level,
    not inside ``run()``, so the self-test can drive it without a server.
    Returns (budget_ms, pending_ref) for the job log.
    """
    samplers[name] = sampler
    budget_ms, within_budget, violation = _evaluate_budget(name, p95, budgets)
    pending_ref = _pending_budget(name, budgets)
    if pending_ref:
        entry["budget_pending"] = pending_ref
        pending.append((name, pending_ref, entry["p95_ms"]))
    if budget_ms is not None:
        entry["budget_p95_ms"] = budget_ms
        entry["within_budget"] = within_budget
        if violation:
            p95_violations[name] = violation
    if "peak_rss_mb" in entry:
        mem_budget, mem_within, mem_violation = _evaluate_memory_budget(name, entry["peak_rss_mb"], budgets)
        mem_pending = _pending_memory_budget(name, budgets)
        if mem_budget is not None:
            entry["budget_peak_rss_mb"] = mem_budget
            entry["within_memory_budget"] = mem_within
            if mem_violation:
                memory_violations.append(mem_violation)
        if mem_pending:
            entry["memory_budget_pending"] = mem_pending
            pending.append((f"{name} (peak RSS)", mem_pending, entry["peak_rss_mb"]))
    return budget_ms, pending_ref


def _remeasure_one(name, samplers, results, budgets, timed, gate):
    """Re-measure a first-pass p95 breach with the same sample(); p95 only (#2726).

    Each attempt first waits for a quiet host (*gate*). A pass is a pass at any load. A
    breach on a quiet host is final at once; a breach on a contended host is tried again,
    up to _max_remeasure_attempts and while the wait budget lasts. Running out of either
    fails the scenario: contention never turns a breach into a pass.

    The scenario's top-level figures stay the first pass; the last attempt goes under
    ``remeasure`` and every attempt under ``remeasure_attempts``, so nothing is silently
    overwritten. Returns the violation message, or None when an attempt was within budget.
    """
    sample, iterations, warmup = samplers[name]
    result = results[name]
    result["remeasured"] = True
    attempts = result["remeasure_attempts"] = []
    result["remeasure_wait_seconds"] = 0
    limit = _max_remeasure_attempts(name, iterations, warmup)
    while True:
        waited = gate.wait()
        result["remeasure_wait_seconds"] += waited
        print(f"Re-measuring {name}, attempt {len(attempts) + 1}/{limit} ({iterations} timed, "
              f"{warmup} warmup, waited {waited}s) — p95 breached on the first pass...")
        try:
            entry, p95 = timed(sample)
        except (RuntimeError, requests.exceptions.RequestException, OSError) as exc:
            # Fail closed, per scenario: a re-measure that cannot finish (a timeout on the
            # overloaded host this exists for, a refusal, a dead server) counts as a second
            # breach, and the remaining re-measures, the artifact and the summary still run.
            attempts.append({"error": str(exc), "waited_seconds": waited})
            result["remeasure"] = {"error": str(exc)}
            result["remeasure_outcome"] = "error"
            print(f"  re-measure failed: {exc}")
            return f"{name}: re-measure failed: {exc}"
        _budget, within, violation = _evaluate_budget(name, p95, budgets)
        entry["within_budget"] = within
        contended = _contended(entry["host_load"])
        attempts.append({**entry, "waited_seconds": waited, "contended": contended})
        result["remeasure"] = entry
        result["remeasure_outcome"] = "breached" if violation else "recovered"
        print(f"  p50={entry['p50_ms']}ms p95={entry['p95_ms']}ms p99={entry['p99_ms']}ms "
              f"(budget {_budget}ms) [{_format_host_load(entry['host_load'])}]")
        if not violation or not contended:
            return violation
        if len(attempts) >= limit or gate.spent:
            why = "attempt limit reached" if len(attempts) >= limit else "quiet-host wait budget spent"
            result["remeasure_host_never_quiet"] = True
            return (f"{violation} (host never went quiet: contended on all {len(attempts)} "
                    f"re-measure attempt(s), {why})")
        print("  breached on a contended host, not conclusive; trying again")


def _wait_figures(gate):
    """The run-wide wait figures of the artifact's top-level ``remeasure`` record."""
    return {"wait_seconds": gate.waited, "wait_budget_seconds": gate.budget_seconds}


def _second_pass(p95_first, memory_violations, samplers, results, budgets, write_output, gate):
    """Re-measure the p95 breaches, apply _decide_breaches and write the artifact (#2726).

    The first-pass artifact is written before the second pass ("complete": false), so a
    second pass that dies some other way still leaves every first-pass figure behind.
    Returns (violations, recovered).
    """
    if p95_first:
        write_output({**_remeasure_summary(p95_first, []), **_wait_figures(gate),
                      "breached_both": [], "complete": False})
    violations, recovered = _decide_breaches(
        p95_first, memory_violations,
        lambda name: _remeasure_one(name, samplers, results, budgets, _timed, gate),
    )
    write_output({**_remeasure_summary(p95_first, recovered), **_wait_figures(gate), "complete": True})
    return violations, recovered


def _ws_pass(measure, samples, iterations, warmup, budgets, p95_violations, samplers, results,
             record, write_output, gate):
    """Measure the WebSocket scenarios after the HTTP second pass (#2008). Returns violations.

    While a scenario's budget is pending a failure is a warning recorded in the artifact, so it
    cannot cost the job its HTTP verdict; once the budget is set it is a violation. A p95 breach
    is re-measured right after its scenario, since the second pass is already over.
    """
    violations = []
    for name, sample in samples.items():
        try:
            measure(name, sample, iterations, warmup)
        # Anything, not a list of types: a ticket response with no `ticket` (KeyError) or an
        # oversized server ping (ValueError) must not cost the HTTP verdict while pending.
        except Exception as exc:
            results[name] = {"error": str(exc)}
            pending_ref = _pending_budget(name, budgets)
            if pending_ref:
                results[name]["budget_pending"] = pending_ref
                print(f"\nWARNING: {name} FAILED and was not measured: {exc}. Not failing the job "
                      f"while {pending_ref} has not assigned its budget.", file=sys.stderr)
            else:
                violations.append(f"{name}: failed: {exc}")
            continue
        if name in p95_violations:
            violation = _remeasure_one(name, samplers, results, budgets, _timed, gate)
            record["remeasured"].append(name)
            record["breached_both" if violation else "recovered"].append(name)
            if violation:
                violations.append(violation)
    write_output({**record, **_wait_figures(gate), "complete": True})
    return violations


def _remeasure_summary(p95_first, recovered):
    """The artifact's top-level ``remeasure`` record: what was re-measured and how it ended."""
    return {
        "remeasured": list(p95_first),
        "recovered": list(recovered),
        "breached_both": [n for n in p95_first if n not in recovered],
    }


def _recovered_warning_lines(results, recovered):
    """The loud WARNING block for breaches that passed on re-measure; [] when there are none.

    A recovered breach does not fail the job, but it is never silent: both p95s and
    both host-load readings are printed so contention can be told from a regression.
    """
    if not recovered:
        return []
    lines = ["\nWARNING — breached on first pass, within budget on re-measure (host contention suspected):"]
    for name in recovered:
        first = results[name]
        second = first.get("remeasure", {})
        lines.append(
            f"  - {name}: budget {first.get('budget_p95_ms')}ms; "
            f"first p95={first.get('p95_ms')}ms [{_format_host_load(first.get('host_load', {}))}]; "
            f"re-measure p95={second.get('p95_ms')}ms [{_format_host_load(second.get('host_load', {}))}]"
        )
    return lines


# Scenarios whose peak memory is gated (or pending): every scenario that replays
# movement history, on the active-only board and on the aged one.
_FLOW_SCENARIOS = (
    "flow_cycle_time", "flow_throughput", "flow_cumulative_flow", "flow_wip_age",
    "flow_dwell", "flow_blocked", "flow_attention", "flow_swimlanes", "flow_overview",
)
_AGED_SCENARIOS = (
    "aged_board_summary", "aged_board_analytics", "aged_board_analytics_365",
    "aged_flow_cycle_time", "aged_flow_throughput", "aged_flow_cumulative_flow",
    "aged_flow_wip_age", "aged_flow_dwell", "aged_flow_blocked", "aged_flow_attention",
    "aged_flow_swimlanes", "aged_flow_overview", "aged_flow_cumulative_flow_day",
)
_LINKED_SCENARIOS = ("linked_board_full", "linked_card_list")
_CHILDREN_VIEW_SCENARIOS = ("children_view",)
# #2858: the computed-values results read, on its own 5,000-card board with the maximum 8 definitions.
# #2664: and the Summary tab's read of the same board's Summary widgets.
_COMPUTED_VALUES_SCENARIOS = ("computed_values_results", "computed_values_summary_results")
# #3054: the public share-link read of a 500-card board whose every card has movement history, so the
# per-card column-entry clock (#2917) is on the path. Needs SHARE_BOARD_CACHE_TTL_SECONDS=0 on the server.
_SHARE_LINK_SCENARIOS = ("share_link_board",)
SHARE_LINK_MIN_CARDS = 500
# ComputedValueDefinition.MAX_PER_BOARD; the fixture check refuses a board with fewer.
COMPUTED_VALUES_DEFINITIONS = 8
# The fixture's Summary widgets (#2664): one per grouping.
COMPUTED_VALUES_SUMMARY_WIDGETS = 3
# #3148: the group move preview, on its own group subtree. The group names and card floor mirror
# backend/boards/management/commands/_load_test_fixtures.py.
_MOVE_PREVIEW_SCENARIOS = ("move_preview",)
# #2745: the dimension matrix read, page 1 and a cursor page on 2,000 cards and page 1 on 500,
# each x 12 dimension fields (backend/boards/management/commands/_load_test_fixtures.py).
_DIMENSION_MATRIX_SCENARIOS = ("dimension_matrix", "dimension_matrix_next_page", "dimension_matrix_500")
DIMENSION_MATRIX_FIELDS = 12
DIMENSION_MATRIX_CARDS = 2000
DIMENSION_MATRIX_SMALL_CARDS = 500
MOVE_PREVIEW_GROUP_NAME = "Visiban Load Test Move Group"
MOVE_PREVIEW_TARGET_GROUP_NAME = "Visiban Load Test Move Target"
MOVE_PREVIEW_BOARDS = 4
# #3620: the group and flow reads added in 1.3. The group reads use the move-preview fixture's groups;
# events, relations and needs-reassignment use their own board (seed_reads_board).
_GROUP_READ_SCENARIOS = ("group_list", "group_detail", "group_subgroups", "group_members", "group_boards")
_BOARD_READ_SCENARIOS = (
    "board_flows", "parent_metrics", "board_events", "board_relations",
    "needs_reassignment_board", "needs_reassignment_list",
)
_MULTI_BOARD_LIST_SCENARIOS = ("board_list_multi_board",)
_FORECAST_SCENARIOS = ("flow_forecast",)
MOVE_SOURCE_GROUP_NAME = "Visiban Load Test Move Source"
READS_BOARD_NAME = "Visiban Load Test Reads Board"
CHILDREN_VIEW_CHILD_BOARD_NAME = "Visiban Load Test Children View Child Board"
_FANOUT_SCENARIOS = ("analytics_overview", "aged_analytics_overview")
# #3186: Home's live stale and blocked counts for every board the multi-board user (demo3) can see,
# the 2,400-card load-test board among them: one aggregate over every open card of 200 boards.
_HOME_COUNTS_SCENARIOS = ("home_attention_counts",)
# The server's cap on ids per request (ATTENTION_COUNTS_MAX_BOARDS) and the board list's largest page.
HOME_COUNTS_MAX_IDS = 200
# #3192: Home's "My cards" list, as demo3 (every open card on their 199 extra boards is assigned to
# them by --assign-extra-board-cards). Built in _run_measurements() beside the Home counts.
_MY_CARDS_SCENARIOS = ("my_cards",)
# The extra boards hold 8 open cards each (seed_demo_data LOAD_TEST_EXTRA_BOARD_CARDS); 1,000 leaves
# room for a smaller --extra-boards while still refusing an unassigned fixture.
MY_CARDS_MIN_COUNT = 1000
# #3503: Home's "My checks" list, as loadtest_checks (seeded by --owned-checks-boards, its own
# boards). Measured after every HTTP scenario but ws_access_recheck, so no earlier one's server
# heap changes.
_MY_CHECKS_SCENARIOS = ("my_checks",)
# The fixture leaves about 4,900 open checks of 12,000 owned; an unseeded or mostly-resolved one is refused.
MY_CHECKS_MIN_COUNT = 3000
# #2008: the cost of the per-socket access re-check (boards/consumers.py ACCESS_RECHECK_SECONDS,
# about 7 s with jitter). Every socket's re-check runs on one thread per server process, so
# frames queue behind them. The writes are paced so the timed ones span several windows.
_WS_SCENARIOS = ("ws_access_recheck",)
WS_SOCKETS = 100
WS_WRITE_INTERVAL_SECONDS = 0.5
WS_DELIVERY_TIMEOUT_SECONDS = 30
# #2785: parameter variants on the load-test board that no other scenario sends. The overview
# and drill-down ones replay history, so their peak memory is gated like the other flow reads;
# the movements pages are plain paged queries.
_FILTERED_FLOW_SCENARIOS = (
    "flow_overview_group_swimlane", "flow_overview_group_label", "flow_overview_swimlane_filter",
    "flow_overview_label_filter", "flow_overview_date_range", "flow_overview_365",
    "flow_cumulative_flow_day",
)
_FILTERED_MOVEMENT_SCENARIOS = ("board_movements_exclude_type", "board_movements_swimlane")
_FILTERED_SCENARIOS = _FILTERED_FLOW_SCENARIOS + _FILTERED_MOVEMENT_SCENARIOS
_MEMORY_GATED = (
    ("board_summary", "board_analytics") + _FLOW_SCENARIOS + _AGED_SCENARIOS + _FANOUT_SCENARIOS
    + _CHILDREN_VIEW_SCENARIOS + _FILTERED_FLOW_SCENARIOS + _FORECAST_SCENARIOS
)

# The overview's two reads, which this script fires together into one server process. This is a
# stricter shape than the web app's: since #2426 the seven flow charts come from one
# metrics/overview request (getFlowOverview in frontend/src/api/flowMetrics.ts), which is all that
# opening the Overview sends (useAnalyticsOverviewData.ts). The heatmap comes from analytics/
# (getBoardAnalytics in frontend/src/api/boards.ts), sent only when the Table view opens
# (useAnalyticsHeatmapData.ts) or Export is clicked (#2778).
_OVERVIEW_PATHS = ("metrics/overview/", "analytics/")


def _committed(name, budgets, key):
    """True when *name* has a real (non-null) value for budget *key* in the baseline."""
    entry = budgets.get(name)
    return isinstance(entry, dict) and entry.get(key) is not None


def _check_measured(names, budgets, key, why):
    """Refuse to run when a scenario that is not being measured has a COMMITTED budget.

    A skipped scenario (no --analytics-token-file) or an off memory measurement is a NOTE
    while its budget is pending, but once the budget is committed the gate would pass with
    nothing measured: the same fail-open the refuse-to-run precedent in run() closes (#1767),
    and the absent-input rule in CLAUDE.md. *budgets* is empty under --measure-only.
    """
    unmeasured = [n for n in names if _committed(n, budgets, key)]
    if unmeasured:
        raise RuntimeError(
            f"{why}, but these scenarios have a committed {key} and would pass unmeasured: "
            + ", ".join(unmeasured) + " (#2430)."
        )


_ANALYTICS_USER_SCENARIOS = (
    _LINKED_SCENARIOS + _CHILDREN_VIEW_SCENARIOS + _AGED_SCENARIOS + ("aged_analytics_overview",)
    + _COMPUTED_VALUES_SCENARIOS + _SHARE_LINK_SCENARIOS + _MOVE_PREVIEW_SCENARIOS + _DIMENSION_MATRIX_SCENARIOS
    + _GROUP_READ_SCENARIOS + _BOARD_READ_SCENARIOS
)


# Public share-link reads are throttled per IP (ShareLinkThrottle, "share_link": 120/hour in
# backend settings.py, no DEBUG bypass) and per token (240/hour). One run sends the fixture read,
# the warmup and the timed requests from one IP, and a first-pass breach re-runs the sampler at
# least once (#2726 second pass), so 1 + 2 * (warmup + iterations) must fit;
# _max_remeasure_attempts keeps any further attempts under the limit too.
SHARE_LINK_IP_LIMIT_PER_HOUR = 120


def _check_share_throttle_headroom(iterations, warmup, limit=SHARE_LINK_IP_LIMIT_PER_HOUR):
    """Refuse a request count that the per-IP share-link throttle would 429 (#3054)."""
    # The #2726 re-measure re-runs the same sampler from the same IP after a first-pass breach,
    # so there must be room for the fixture read plus two passes. More attempts are only made
    # when they fit (_max_remeasure_attempts).
    requests_sent = 1 + 2 * (warmup + iterations)
    if requests_sent >= limit:
        raise RuntimeError(
            f"share_link_board can send {requests_sent} requests (1 fixture read + two passes of "
            f"{warmup} warmup + {iterations} timed, the second being the #2726 re-measure), which "
            f"reaches ShareLinkThrottle's {limit}/hour per-IP limit and would 429. Lower "
            f"--iterations/--warmup (LOAD_TEST_ITERATIONS) so the total stays under {limit}."
        )


def _share_revoker(session, base_url, board_id):
    """A cleanup callback that revokes the board's share link; warns, never raises (#3054)."""
    def revoke():
        resp = session.delete(f"{base_url}/api/v1/boards/{board_id}/share/", timeout=30)
        if resp.status_code >= 400:
            print(f"WARNING: revoking the share link of board {board_id} returned {resp.status_code}; "
                  "the nightly database is throwaway, but check the endpoint.", file=sys.stderr)
    return revoke


def _run_cleanups(cleanups):
    """Run each cleanup callback in reverse order; a failing one is a warning, never an exception."""
    for callback in reversed(cleanups):
        try:
            callback()
        except Exception as exc:  # noqa: BLE001 - cleanup must never mask the run's own outcome
            print(f"WARNING: cleanup failed: {exc}", file=sys.stderr)


def _check_analytics_measured(analytics_session, budgets):
    """The loadtest_analytics scenarios must be measured once any has a committed budget."""
    if analytics_session is not None:
        return
    for key in ("budget_p95_ms", "budget_peak_rss_mb"):
        _check_measured(_ANALYTICS_USER_SCENARIOS, budgets, key,
                        "no --analytics-token-file, so the aged and linked scenarios are skipped")


def _check_memory_measured(server_mem, budgets):
    """Peak memory must be measured once any scenario has a committed memory budget."""
    if not server_mem.enabled:
        _check_measured(_MEMORY_GATED, budgets, "budget_peak_rss_mb",
                        "peak memory is not being measured (no usable --server-pid-file)")


# The overview's default range (useAnalyticsFilters.ts DEFAULT_DAYS), sent on every one of its
# two reads, as getFlowOverview (flowParams) and getBoardAnalytics do. analytics/ defaults to 30
# server side, so omitting it would measure a window the overview never asks for.
_OVERVIEW_DAYS = 90
# The overview's cap on each per-card list (#2429), mirroring OVERVIEW_LIST_LIMIT in
# frontend/src/api/analyticsLimits.ts, which getFlowOverview and getBoardAnalytics both send.
# The self-test fails if the two drift. Without it the scenario measures the uncapped response.
_OVERVIEW_LIST_LIMIT = 300
_OVERVIEW_QUERY = f"days={_OVERVIEW_DAYS}&limit={_OVERVIEW_LIST_LIMIT}"


def _history_midpoint_day(oldest_movement, today=None):
    """The UTC day halfway between *oldest_movement* (an ISO timestamp) and today, or None.

    The exit run's drill-down day (#2878): taken from the seeded history, so it lands
    inside it whatever LOAD_TEST_AGED_GENERATIONS is. A fixed offset fell before a
    one-year fixture's history began, and an empty drill-down was recorded as a pass.
    """
    try:
        first = datetime.fromisoformat(oldest_movement.replace("Z", "+00:00")).astimezone(timezone.utc).date()
    except (ValueError, TypeError, AttributeError):
        return None
    today = today or datetime.now(timezone.utc).date()
    return (first + (today - first) / 2).isoformat()


def _drill_down_cards(body):
    """How many cards a cumulative-flow ``?date=`` response lists across its bands, or None if unreadable."""
    try:
        return sum(len(band["card_uids"]) for band in body["columns"])
    except (KeyError, TypeError):
        return None


def _read_history_start(session, root, timeout=None):
    """The aged board's oldest movement time (the last row of the newest-first history), or None.

    The nightly's equivalent of ``_ExitOps._oldest_movement`` (#2884): the day the drill-down asks
    for comes from the seeded history, so it lands inside it at any LOAD_TEST_AGED_GENERATIONS.
    """
    timeout = EXIT_FIXTURE_TIMEOUT_SECONDS if timeout is None else timeout
    try:
        first = session.get(f"{root}/movements/", timeout=timeout)
        first.raise_for_status()
        count = first.json().get("count")
        if not isinstance(count, int) or count < 1:
            return None
        last = session.get(f"{root}/movements/?offset={count - 1}", timeout=timeout)
        last.raise_for_status()
        return last.json()["results"][-1]["moved_at"]
    except Exception:  # noqa: BLE001 -- None; the caller fails saying no day could be picked
        return None


# The one untimed read of the drill-down: a single aged request costs seconds.
_DRILL_DOWN_PROBE_TIMEOUT = 300


def _run_aged_scenarios(session, root, endpoints_for, measure_one, today=None):
    """Measure the aged scenarios, failing unless the day drill-down lists cards (#2884).

    *endpoints_for(day)* returns the aged scenarios for the day picked from the oldest movement;
    *measure_one(name, url)* times one. Returns (day, cards, urls). The two small movements pages are
    read first and fail the run before anything heavy is timed. The drill-down itself is read once,
    untimed, right before aged_flow_cumulative_flow_day is measured, so it runs after
    aged_flow_cumulative_flow and adds no heap ahead of the earlier aged scenarios, whose absolute
    peak-RSS budgets depend on that order. Pulled out of run() so --self-test can drive each path.
    """
    day = _history_midpoint_day(_read_history_start(session, root), today)
    if day is None:
        _check_drill_down_lists_cards(day, None)  # raises: no day could be picked
    urls = endpoints_for(day)
    cards = None
    for name, url in urls.items():
        if name == "aged_flow_cumulative_flow_day":
            probe = session.get(url, timeout=_DRILL_DOWN_PROBE_TIMEOUT)
            probe.raise_for_status()
            cards = _check_drill_down_lists_cards(day, probe.json())
        measure_one(name, url)
    return day, cards, urls


def _check_drill_down_lists_cards(day, body):
    """Raise unless the ``?date=<day>`` response lists at least one card (#2884).

    An empty drill-down measures an almost empty response, which a budget would then record as fast.
    """
    if day is None:
        raise RuntimeError("the aged board's oldest movement was not read, so no drill-down day could be picked (#2884)")
    cards = _drill_down_cards(body)
    if not cards:
        raise RuntimeError(
            f"aged_flow_cumulative_flow_day: ?date={day} lists {'no readable cards' if cards is None else 'no cards'}; "
            "it would time an empty response (#2884). Check the aged fixture's history.")
    return cards


# The server's one line per analytics request (analytics_admission, #2780). Its user id is
# matched but not recorded.
_REPLAY_LINE = re.compile(
    r"analytics\.replay user_id=\d+ board_id=(\d+) endpoint=(\S+) movements=(\d+) streamed=(\d+) "
    r"duration_ms=(\d+) outcome=(\S+)")


def _parse_replay_lines(text):
    """Per-request server times from the ``analytics.replay`` lines in *text* (pure; self-tested)."""
    return [{"board_id": int(b), "endpoint": e, "movements": int(m), "streamed": int(st),
             "duration_ms": int(d), "outcome": o}
            for b, e, m, st, d, o in _REPLAY_LINE.findall(text)]


def _server_log_mark(path):
    """The server log's size now, or None when there is no log to read."""
    if not path:
        return None
    try:
        return os.path.getsize(path)
    except OSError:
        return None


def _server_requests_since(path, mark):
    """The requests logged after *mark*; None (not []) when the log could not be read."""
    if mark is None:
        return None
    try:
        with open(path, "rb") as fh:
            fh.seek(mark)
            return _parse_replay_lines(fh.read().decode("utf-8", errors="replace"))
    except OSError:
        return None


def _aged_endpoints(base_url, board_id, drill_down_day=None):
    """The scenarios measured on the aged board (#2430), name -> URL.

    *drill_down_day* is the ``?date=`` day, taken from the seeded history (#2884). With no day the
    drill-down scenario is left out, never given a guessed one: the exit run sets its own.
    """
    root = f"{base_url}/api/v1/boards/{board_id}"
    # The day drill-down, mid-history (#2444, #2884): every filtered card, finished work from any
    # year included, each from at most four rows. Kept after aged_flow_cumulative_flow: scenario
    # order is part of the fixture, because the committed peak-RSS budgets are absolute peaks.
    day_scenarios = {} if not drill_down_day else {
        "aged_flow_cumulative_flow_day": f"{root}/metrics/cumulative-flow/?date={drill_down_day}",
    }
    return {
        "aged_board_summary": f"{root}/summary/",
        # ?days=90&limit=300: what the Analytics overview sends (DEFAULT_DAYS, #2430; the cap,
        # #2429); the server's own default range is 30.
        "aged_board_analytics": f"{root}/analytics/?{_OVERVIEW_QUERY}",
        # The widest range: 691 MB at 12k active cards in the stress run (#2427).
        "aged_board_analytics_365": f"{root}/analytics/?days=365",
        "aged_flow_cycle_time": f"{root}/metrics/cycle-time/",
        "aged_flow_throughput": f"{root}/metrics/throughput/",
        # #2444: a SETTLED card's placement (one can_affect_range skips) is read from its few deciding
        # rows; the live and recent cards are still a range load that holds their whole history,
        # counted against ANALYTICS_MAX_MOVEMENTS, so a large enough board is refused with 422 (#2595).
        "aged_flow_cumulative_flow": f"{root}/metrics/cumulative-flow/",
        **day_scenarios,
        "aged_flow_wip_age": f"{root}/metrics/wip-age/",
        "aged_flow_dwell": f"{root}/metrics/dwell/",
        "aged_flow_blocked": f"{root}/metrics/blocked/",
        "aged_flow_attention": f"{root}/metrics/attention/",
        "aged_flow_swimlanes": f"{root}/metrics/swimlanes/",
        # The single request the overview makes for its seven flow charts (#2426).
        "aged_flow_overview": f"{root}/metrics/overview/?{_OVERVIEW_QUERY}",
    }


def _linked_endpoints(base_url, board_id):
    """The scenarios measured on the linked child board (#2424), name -> URL."""
    root = f"{base_url}/api/v1/boards/{board_id}"
    return {"linked_board_full": f"{root}/full/", "linked_card_list": f"{root}/cards/"}


def _computed_values_endpoints(base_url, board_id):
    """The scenarios measured on the computed-values board (#2858, #2664), name -> URL.

    No ``cards`` or ``hidden`` filter: the reads the web app makes when no filter is on, which
    evaluate every definition of one placement over every card. The band reads the swimlane
    values and the Summary tab its widgets, each with its own ``placement``.
    """
    root = f"{base_url}/api/v1/boards/{board_id}/computed-values/results/"
    return {"computed_values_results": f"{root}?placement=swimlane",
            "computed_values_summary_results": f"{root}?placement=summary"}


def _check_computed_values_fixture(definitions):
    """Raise unless the computed-values board has the maximum swimlane values and its Summary widgets (#2858, #2664)."""
    def count(placement):
        return sum(1 for d in definitions if isinstance(d, dict) and d.get("placement", "swimlane") == placement)
    if (not isinstance(definitions, list) or count("swimlane") != COMPUTED_VALUES_DEFINITIONS
            or count("summary") != COMPUTED_VALUES_SUMMARY_WIDGETS):
        found = f"{count('swimlane')} swimlane values and {count('summary')} Summary widgets" if isinstance(definitions, list) else definitions
        raise RuntimeError(
            f"The computed-values board has {found}, not {COMPUTED_VALUES_DEFINITIONS} and "
            f"{COMPUTED_VALUES_SUMMARY_WIDGETS}. Seed with "
            "`manage.py seed_demo_data --force --scale N --computed-values-board` (#2858)."
        )


def _dimension_matrix_endpoints(base_url, board_id, small_board_id, sort_field_id, small_sort_field_id, cursor):
    """The scenarios measured on the dimension matrix boards (#2745), name -> URL.

    The issue's shape: grouped by column, sorted by the first field's age in state, the default
    page size. ``cursor`` is page 1's ``next_cursor``, read once untimed: each timed page-1 request
    stores a fresh snapshot, so the cursor page times what "Show 50 more" costs, a snapshot hit.
    """
    def url(board, field):
        return f"{base_url}/api/v1/boards/{board}/dimension-matrix/?group=column&sort={field}:age"
    return {"dimension_matrix": url(board_id, sort_field_id),
            "dimension_matrix_next_page": f"{url(board_id, sort_field_id)}&cursor={cursor}",
            "dimension_matrix_500": url(small_board_id, small_sort_field_id)}


def _check_dimension_matrix_fixture(body, min_cards):
    """Raise unless a page-1 matrix read covers the fixture: 12 dimensions, ``min_cards`` cards, a next page."""
    dims = body.get("dims") if isinstance(body, dict) else None
    total = body.get("total") if isinstance(body, dict) else None
    if (not isinstance(dims, list) or len(dims) < DIMENSION_MATRIX_FIELDS or not isinstance(total, int)
            or total < min_cards or not body.get("next_cursor")):
        raise RuntimeError(
            f"The dimension matrix board reads {len(dims) if isinstance(dims, list) else dims} dimension fields "
            f"and {total} cards, not {DIMENSION_MATRIX_FIELDS} and >= {min_cards} over several pages. Seed with "
            "`manage.py seed_demo_data --force --scale N --dimension-matrix-boards` (#2745)."
        )


def _move_preview_endpoints(base_url, group_id, target_id):
    """The scenario measured on the move-preview group (#3148), name -> URL."""
    return {"move_preview": f"{base_url}/api/v1/groups/{group_id}/move-preview/?parent={target_id}"}


def _check_move_preview_fixture(body):
    """Raise unless the preview moves the fixture's boards and counts cards to unassign (#3148).

    A preview that moves no boards, or finds nobody losing access, skips the card reads the
    scenario exists to time. An absent or unreadable field fails the same way (#1075).
    """
    moves = body.get("moves") if isinstance(body, dict) else None
    boards = moves.get("boards") if isinstance(moves, dict) else None
    cards = body.get("cards_assigned_to_losers") if isinstance(body, dict) else None
    cap = body.get("unassign_max") if isinstance(body, dict) else None
    if boards != MOVE_PREVIEW_BOARDS or not isinstance(cards, int) or not isinstance(cap, int) or cards <= cap:
        raise RuntimeError(
            f"move-preview moves {boards} boards and counts {cards} cards to unassign (cap {cap}); need "
            f"{MOVE_PREVIEW_BOARDS} boards and more cards than the cap. Seed with "
            "`manage.py seed_demo_data --force --scale N --move-preview-group` (#3148)."
        )


def _find_group(session, base_url, group_name):
    # One page: the analytics user administers only the fixture's handful of groups.
    r = session.get(f"{base_url}/api/v1/groups/?page_size=200", timeout=30)
    r.raise_for_status()
    body = r.json()
    groups = body["results"] if isinstance(body, dict) and "results" in body else body
    for group in groups:
        if group.get("name") == group_name:
            return group
    raise RuntimeError(
        f"No group named '{group_name}' is visible to this token. "
        "Run `manage.py seed_demo_data --force --scale N --move-preview-group` first (#3148)."
    )


def _group_read_endpoints(base_url, group_id, source_group_id):
    """The group reads (#3620): detail and boards on the moved group, subgroups and members on its parent."""
    root = f"{base_url}/api/v1/groups/"
    return {"group_list": root,
            "group_detail": f"{root}{group_id}/",
            "group_subgroups": f"{root}{source_group_id}/subgroups/",
            "group_members": f"{root}{source_group_id}/members/",
            "group_boards": f"{root}{group_id}/boards/"}


def _board_read_endpoints(base_url, reads_board_id, child_board_id):
    """The board reads (#3620) measured as loadtest_analytics."""
    reads = f"{base_url}/api/v1/boards/{reads_board_id}"
    return {"board_flows": f"{base_url}/api/v1/boards/flows/",
            "parent_metrics": f"{base_url}/api/v1/boards/{child_board_id}/metrics/parents/",
            "board_events": f"{reads}/events/",
            "board_relations": f"{reads}/relations/",
            "needs_reassignment_board": f"{reads}/needs-reassignment/",
            "needs_reassignment_list": f"{base_url}/api/v1/needs-reassignment/"}


# The part of each read's body that must be non-empty, so no scenario times an empty answer. None
# means the body itself is the list; group_detail is one object.
_READ_BODY_KEYS = {
    "group_list": "results", "group_detail": "id", "group_subgroups": None, "group_members": None,
    "group_boards": None, "board_flows": "links", "parent_metrics": "parents", "board_events": "results",
    "board_relations": "results", "needs_reassignment_board": "cards", "needs_reassignment_list": "results",
}


def _check_read_body(name, body):
    """Raise unless the read named *name* returned rows (#3620)."""
    key = _READ_BODY_KEYS[name]
    rows = body if key is None else (body.get(key) if isinstance(body, dict) else None)
    if not rows:
        raise RuntimeError(
            f"{name} returned no rows. Seed with `manage.py seed_demo_data --force --scale N "
            "--linked-boards --move-preview-group` (#3620)."
        )


def _share_link_endpoints(base_url, token):
    """The scenario measured on the share-link board (#3054), name -> URL.

    The real public endpoint: unversioned, no credentials, the token is the whole credential. The
    token is the random one the seed issued, read from the board at run time, never from this file.
    """
    return {"share_link_board": f"{base_url}/api/share/{token}/"}


def _check_share_link_fixture(body, minimum=SHARE_LINK_MIN_CARDS):
    """Raise unless the public share body carries at least *minimum* cards (#3054).

    A short board would time a cheaper read than the budget was set against, and an error body
    has no ``cards`` at all.
    """
    cards = body.get("cards") if isinstance(body, dict) else None
    if not isinstance(cards, list) or len(cards) < minimum:
        found = len(cards) if isinstance(cards, list) else "no cards list"
        raise RuntimeError(
            f"The share-link board's public body has {found}, fewer than {minimum} cards. Seed with "
            "`manage.py seed_demo_data --force --scale N --share-link-board` (#3054)."
        )


def _children_view_endpoints(base_url, board_id):
    """The scenario measured on the children-view parent board (#2538), name -> URL.

    The first page: the endpoint recomputes every live link on the board per page, so each page
    costs the same and scrolling a board is that cost times the page count.
    """
    return {"children_view": f"{base_url}/api/v1/boards/{board_id}/children-view/"}


def _filter_ids(cards, sample_card):
    """(swimlane_id, label_id) for the #2785 filtered scenarios.

    The swimlane is the gated sample card's, so it is known to have movement history; the
    label is the one most cards carry (lowest id on a tie). Raises rather than falling back:
    a filter that matches nothing would time an empty result under the filter's name.
    """
    swimlane_id = sample_card.get("swimlane")
    counts = Counter(label["id"] for card in cards for label in card.get("labels") or [])
    if swimlane_id is None or not counts:
        raise RuntimeError(
            "The load-test board has no swimlane or label to filter on, so the filtered scenarios "
            "would measure nothing. Re-seed with `manage.py seed_demo_data --force --scale N` (#2785)."
        )
    return swimlane_id, min(counts, key=lambda i: (-counts[i], i))


def _filtered_endpoints(base_url, board_id, swimlane_id, label_id, today):
    """The #2785 scenarios, name -> URL. *today* is the UTC date the ranges count back from."""
    root = f"{base_url}/api/v1/boards/{board_id}"
    overview = f"{root}/metrics/overview/?{_OVERVIEW_QUERY}"
    # A window that ended 30 days ago, inside the seeded history, so it is not the rolling one.
    from_date = (today - timedelta(days=60)).isoformat()
    past = (today - timedelta(days=30)).isoformat()
    return {
        "flow_overview_group_swimlane": f"{overview}&group_by=swimlane",
        "flow_overview_group_label": f"{overview}&group_by=label",
        "flow_overview_swimlane_filter": f"{overview}&swimlane_id={swimlane_id}",
        "flow_overview_label_filter": f"{overview}&label_id={label_id}",
        # days and from_date/to_date are mutually exclusive, so no days= here.
        "flow_overview_date_range": (
            f"{root}/metrics/overview/?from_date={from_date}&to_date={past}&limit={_OVERVIEW_LIST_LIMIT}"
        ),
        "flow_overview_365": f"{root}/metrics/overview/?days=365&limit={_OVERVIEW_LIST_LIMIT}",
        "flow_cumulative_flow_day": f"{root}/metrics/cumulative-flow/?date={past}",
        # Exactly what the child board preview sends (#2739).
        "board_movements_exclude_type": f"{root}/movements/?exclude_type=archived,unarchived",
        "board_movements_swimlane": f"{root}/movements/?swimlane_id={swimlane_id}",
    }


def _gated_sample_card(cards):
    """The card the timeline scenarios read: roughly mid-set among cards that passed 2+ gates.

    #2405: the gate query runs for every card, gated or not, but it returns only gate rows with
    no linked movement. A card that passed exactly one gate has only the row linked to its move
    into the stage, so its timeline has no gate entries; every card with ``gates_passed >= 2``
    has an unlinked second-gate row. Picking any gated card would time the no-gate path under
    a name that says otherwise. Raises when the fixture has none, rather than falling back to a card that measures nothing.
    """
    gated = [c for c in cards if (c.get("gates_passed") or 0) >= 2]
    if not gated:
        raise RuntimeError(
            "No card on the load-test board has passed a gate, so card_timeline would not "
            "measure gate work. Re-seed with `manage.py seed_demo_data --force --scale N` (#2405)."
        )
    return gated[len(gated) // 2]


def _overview_urls(base_url, board_id):
    return [f"{base_url}/api/v1/boards/{board_id}/{path}?{_OVERVIEW_QUERY}" for path in _OVERVIEW_PATHS]


# The analytics process (#2881). A default install's proxy sends the paths below to a second
# server process; the exit run reproduces that topology with --analytics-base-url, so its bars
# (unread-count p95 during concurrent Overview opens, the RSS peaks) are measured the way a
# default install serves them. A copy of ANALYTICS_PROCESS_PATH_REGEX in
# backend/boards/services/analytics_admission.py, not an import (this script runs outside the
# Django project); boards/tests/test_analytics_process_routing_2881.py pins the two equal.
_ANALYTICS_PROCESS_PATH_REGEX = (
    r"^/api/v1/boards/[0-9]+/(summary|analytics|dimension-matrix|metrics/(cycle-time|swimlanes|throughput"
    r"|cumulative-flow|wip-age|dwell|blocked|attention|overview|forecast))/$"
)
_ANALYTICS_PROCESS_PATH_RE = re.compile(_ANALYTICS_PROCESS_PATH_REGEX)


def _route_analytics(url, analytics_base_url):
    """*url* with its origin swapped for *analytics_base_url* when its path is an analytics route.

    Matches on the path alone (the query string is not part of an nginx location match), so
    ``metrics/overview/?days=90`` routes and ``metrics/parents/`` or ``full/`` do not. Without
    *analytics_base_url* the URL is returned unchanged: the single-process topology.
    """
    if not analytics_base_url:
        return url
    parts = urllib.parse.urlsplit(url)
    if not _ANALYTICS_PROCESS_PATH_RE.match(parts.path):
        return url
    target = urllib.parse.urlsplit(analytics_base_url.rstrip("/"))
    return urllib.parse.urlunsplit((target.scheme, target.netloc, parts.path, parts.query, parts.fragment))


class _RoutingSession(requests.Session):
    """A Session that sends analytics routes to the analytics process, as the shipped proxy does."""

    def __init__(self, analytics_base_url=None):
        super().__init__()
        self.analytics_base_url = analytics_base_url

    def request(self, method, url, *args, **kwargs):
        return super().request(method, _route_analytics(url, self.analytics_base_url), *args, **kwargs)


# The documented busy refusal of the analytics concurrency limit: 503 with this code.
ANALYTICS_BUSY_CODE = "analytics_busy"
# The documented refusal of the analytics request bound (#2644): 503 with this code, no Retry-After.
# An admitted request ran past ANALYTICS_MAX_SECONDS and the server stopped it and freed its slot.
ANALYTICS_TIMEOUT_CODE = "analytics_timeout"


class AnalyticsBusyRefusal(RuntimeError):
    """A measured analytics request was refused by the server's concurrency limit."""


def _raise_for_status(response):
    """``raise_for_status``, naming an ``analytics_busy`` refusal on its own.

    A refusal has no meaningful latency, so it fails the run either way, but
    as itself: the fix is the job's ``ANALYTICS_MAX_CONCURRENT`` (at least the
    fan-out width), not a performance regression to chase.
    """
    if response.status_code == 503:
        try:
            code = response.json().get("code")
        except (ValueError, AttributeError):
            code = None
        if code == ANALYTICS_BUSY_CODE:
            raise AnalyticsBusyRefusal(
                f"{response.url}: 503 {ANALYTICS_BUSY_CODE}. The server's analytics concurrency limit refused a "
                "measured request; set ANALYTICS_MAX_CONCURRENT for this job to at least the overview fan-out width "
                f"({len(_OVERVIEW_PATHS)})."
            )
    response.raise_for_status()


def _fan_out(fetch, urls):
    """Run ``fetch(url)`` for every URL at once; return wall time to the LAST one, in ms.

    Raises the first error: a failed request has no meaningful latency.
    """
    errors = []

    def worker(url):
        try:
            fetch(url)
        except Exception as exc:  # noqa: BLE001 -- re-raised on the calling thread below
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(u,)) for u in urls]
    start = time.perf_counter()
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    elapsed_ms = (time.perf_counter() - start) * 1000
    if errors:
        raise errors[0]
    return elapsed_ms


def _fan_out_samples(headers, urls, iterations, warmup):
    """Wall time of ``iterations`` overview-style fan-outs, after ``warmup`` discarded ones."""

    def fetch(url):
        # One Session per request: a Session is not documented as thread-safe.
        with requests.Session() as sess:
            sess.headers.update(headers)
            _raise_for_status(sess.get(url, timeout=120))

    for _ in range(warmup):
        _fan_out(fetch, urls)
    return [_fan_out(fetch, urls) for _ in range(iterations)]


def _count_of(body):
    """``count`` of a paginated body, the list length of a bare list, else None."""
    if isinstance(body, dict):
        return body.get("count") if "count" in body else len(body.get("results", []))
    return len(body) if isinstance(body, list) else None


def _quiet_remeasure_failures(contended=None, attempts_for=None, host=None):
    """Self-test the wait-and-retry rule with a fake clock, host and sampler; [] when it holds.

    The arguments swap in a mutant of _contended, _max_remeasure_attempts or _QuietHost.
    """
    import contextlib
    import io

    failures = []
    saved = {n: globals()[n] for n in ("_contended", "_max_remeasure_attempts", "_QuietHost")}
    for name, mutant in zip(saved, (contended, attempts_for, host)):
        if mutant is not None:
            globals()[name] = mutant

    def case(passes, idle=(), budget=None, name="s", proc=True, count=(5, 1)):
        """*passes* are (p95, busy) per attempt, *idle* the busy fraction of each wait window."""
        ticks = [0, 0]
        windows, slept, feed = list(idle), [], list(passes)

        def snapshot():
            return {"loadavg_1m": None, "cpu_ticks": tuple(ticks) if proc else None}

        def sleep(seconds):
            busy = windows.pop(0) if windows else 0.05
            slept.append(seconds)
            ticks[0] += round(busy * 1000)
            ticks[1] += 1000

        def timed(sample):
            p95, busy = feed.pop(0)
            if p95 is None:
                raise OSError("read timed out")
            return {"p50_ms": p95, "p95_ms": p95, "p99_ms": p95,
                    "host_load": {"cpu_busy_fraction": busy}}, p95

        kwargs = {"sleep": sleep, "snapshot": snapshot}
        if budget is not None:
            kwargs["budget_seconds"] = budget
        gate = _QuietHost(**kwargs)
        results = {name: {}}
        with contextlib.redirect_stdout(io.StringIO()):
            message = _remeasure_one(name, {name: (None, *count)}, results,
                                     {name: {"budget_p95_ms": 600}}, timed, gate)
        return message, results[name], slept, gate

    def check(label, ok, got):
        if not ok:
            failures.append(f"{label}: {got}")

    try:
        msg, res, slept, gate = case([(900.0, 0.98), (500.0, 0.06)], idle=[0.9, 0.9, 0.05])
        check("a contended breach then a quiet pass must recover, waiting for quiet first",
              msg is None and res["remeasure_outcome"] == "recovered" and math.isclose(res["remeasure"]["p95_ms"], 500.0)
              and len(res["remeasure_attempts"]) == 2 and slept == [QUIET_SAMPLE_SECONDS] * 4
              and res["remeasure_wait_seconds"] == gate.waited == 4 * QUIET_SAMPLE_SECONDS,
              (msg, res, slept))
        msg, res, _, _ = case([(900.0, 0.27)] * 5)
        check("contended on every attempt must fail closed after the cap",
              msg is not None and "host never went quiet" in msg and "attempt limit" in msg
              and res["remeasure_outcome"] == "breached" and res.get("remeasure_host_never_quiet") is True
              and len(res["remeasure_attempts"]) == MAX_REMEASURE_ATTEMPTS, (msg, res))
        msg, res, _, _ = case([(900.0, 0.07), (500.0, 0.07)])
        check("a quiet breach must be final with no retry",
              msg is not None and "never went quiet" not in msg and len(res["remeasure_attempts"]) == 1,
              (msg, res))
        msg, res, _, _ = case([(500.0, 0.99)])
        check("a pass must be a pass at any load", msg is None, (msg, res))
        msg, res, slept, gate = case([(900.0, 0.9), (500.0, 0.05)], idle=[0.9] * 9, budget=40)
        check("a spent wait budget must still measure once, then fail",
              msg is not None and "wait budget spent" in msg and len(res["remeasure_attempts"]) == 1
              and slept == [15, 15, 10] and gate.waited == 40, (msg, res, slept))
        msg, res, slept, _ = case([(900.0, 0.9)], budget=0)
        check("no wait budget left must measure without waiting and fail",
              msg is not None and slept == [] and len(res["remeasure_attempts"]) == 1, (msg, slept))
        msg, res, slept, _ = case([(900.0, None), (500.0, None)], proc=False)
        check("with no /proc: no wait and one re-measure",
              msg is not None and "never went quiet" not in msg and slept == []
              and len(res["remeasure_attempts"]) == 1, (msg, res, slept))
        msg, res, _, _ = case([(900.0, 0.9), (None, None)])
        check("an error after a contended breach must fail",
              msg is not None and "re-measure failed" in msg and res["remeasure_outcome"] == "error"
              and len(res["remeasure_attempts"]) == 2, (msg, res))
        for count, limit in (((40, 5), 1), ((25, 4), 3), ((30, 5), 2), ((54, 5), 1)):
            msg, res, _, _ = case([(900.0, 0.9)] * 5, name="share_link_board", count=count)
            sent = 1 + (1 + len(res["remeasure_attempts"])) * sum(count)
            check(f"share_link_board at {count} must stop at {limit} re-measure(s), under the throttle",
                  msg is not None and len(res["remeasure_attempts"]) == limit
                  and sent < SHARE_LINK_IP_LIMIT_PER_HOUR, (len(res["remeasure_attempts"]), sent))
    finally:
        globals().update(saved)
    return failures


def _self_test():
    """Build known-bad and known-good latency samples and prove the detection
    logic (percentile calculation + budget comparison) still fires correctly.

    Touches no network and no database — pure function checks, same shape as
    check-migration-numbering.sh's synthetic-repo self-test. It reads exactly one
    file, the committed baseline, to prove every scenario has a budget (#1767).
    """
    failures = []

    # --- _percentile: nearest-rank, deterministic on a known distribution ---
    samples = list(range(1, 101))  # 1..100 ms, one sample per integer
    p50 = _percentile(samples, 50)
    p95 = _percentile(samples, 95)
    p99 = _percentile(samples, 99)
    if p50 != 50:
        failures.append(f"_percentile(1..100, 50) = {p50}, expected 50")
    if p95 != 95:
        failures.append(f"_percentile(1..100, 95) = {p95}, expected 95")
    if p99 != 99:
        failures.append(f"_percentile(1..100, 99) = {p99}, expected 99")

    # --- KNOWN-BAD: p95 clearly over budget must be flagged as a violation ---
    # 40 samples, top 5 (indices 35-39 once sorted) are 2000ms — nearest-rank
    # p95 (idx = round(0.95*40)-1 = 37) lands inside that top block.
    bad_p95 = _percentile([500] * 35 + [2000] * 5, 95)  # p95 lands on 2000
    if _check_budget(bad_p95, 1000):
        failures.append(
            f"KNOWN-BAD case not flagged: p95={bad_p95}ms passed a 1000ms budget"
        )

    # --- KNOWN-GOOD: p95 clearly under budget must NOT be flagged ---
    good_p95 = _percentile([50] * 40, 95)
    if not _check_budget(good_p95, 1000):
        failures.append(
            f"KNOWN-GOOD case incorrectly flagged: p95={good_p95}ms failed a 1000ms budget"
        )

    # --- Boundary: p95 exactly at budget must pass (<=, not <) ---
    if not _check_budget(1000, 1000):
        failures.append("boundary case failed: p95 == budget must be within budget (<=)")

    # --- board_list (#1723) is measured; a scenario with no baseline entry is
    # measure-only (budgets.get(name, {}).get("budget_p95_ms") is None) ---
    eps = _endpoints("https://x", 1, 2)
    if eps.get("board_list") != "https://x/api/v1/boards/":
        failures.append("board_list scenario missing from _endpoints()")
    if eps.get("card_search_multi_board") != eps.get("card_search") or not eps.get("card_search"):
        failures.append("card_search_multi_board must hit the same URL as card_search (#1810)")
    # #2195: the counts scenario must request include_counts on the same card as the
    # plain timeline, or it would not measure the extra queries.
    if eps.get("card_timeline_counts") != eps.get("card_timeline", "") + "?include_counts=true":
        failures.append("card_timeline_counts must be card_timeline plus ?include_counts=true (#2195)")
    # #2237: the deep offset is page-aligned, inside the history, and 0 when there is no depth.
    for total, want in ((30000, 22500), (1001, 750), (50, 0), (None, 0), ("x", 0)):
        if _movements_deep_offset(total) != want:
            failures.append(f"_movements_deep_offset({total!r}) = {_movements_deep_offset(total)}, expected {want}")
    deps = _endpoints("https://x", 1, 2, 22500, "2026-01-01")
    if not deps["board_movements_deep"].endswith("/movements/?offset=22500"):
        failures.append("board_movements_deep must carry the derived offset (#2237)")
    if not deps["board_movements_dated"].endswith("/movements/?moved_after=2026-01-01"):
        failures.append("board_movements_dated must carry the moved_after date (#2237)")
    # Guard (#1767): every measured scenario must have a committed budget, so a
    # new scenario cannot silently stay measure-only (it could never fail the job).
    # Resolved from this file, not the cwd, so it works wherever the self-test runs.
    baseline_path = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "backend", "nightly-load-test-baseline.json"
    )
    try:
        with open(baseline_path, encoding="utf-8") as fh:
            committed = json.load(fh).get("endpoints", {})
    except (OSError, ValueError, AttributeError) as exc:
        failures.append(f"could not read committed baseline {baseline_path}: {exc}")
        committed = {}
    if not isinstance(committed, dict) or not committed:
        failures.append("committed baseline has no (or an empty) 'endpoints' mapping")
        committed = {}
    # #3186: Home's counts scenario is built in run() from demo3's board ids.
    home = _home_counts_endpoints("https://x", [3, 1, 2])
    if home != {"home_attention_counts": "https://x/api/v1/boards/attention-counts/?ids=3,1,2"} \
            or set(home) != set(_HOME_COUNTS_SCENARIOS):
        failures.append("_home_counts_endpoints must name the given boards in order (#3186)")
    if not _home_counts_endpoints("https://x", range(1, 500))["home_attention_counts"].endswith(",200"):
        failures.append("_home_counts_endpoints must cap the ids at HOME_COUNTS_MAX_IDS (#3186)")
    try:
        _home_counts_endpoints("https://x", [])
        failures.append("_home_counts_endpoints accepted no ids, which the server answers 400 (#3186)")
    except RuntimeError:
        pass
    # #3192: the My cards scenario is built in run() beside the Home counts.
    if _my_cards_endpoints("https://x") != {"my_cards": "https://x/api/v1/cards/mine/"} \
            or set(_my_cards_endpoints("https://x")) != set(_MY_CARDS_SCENARIOS):
        failures.append("_my_cards_endpoints must name GET /api/v1/cards/mine/ (#3192)")
    for _body, _ok in (({"count": 1500}, True), ({"count": 3}, False), ({}, False), ([], False)):
        try:
            _check_my_cards_body(_body, MY_CARDS_MIN_COUNT)
            if not _ok:
                failures.append(f"_check_my_cards_body accepted {_body!r} (#3192)")
        except RuntimeError:
            if _ok:
                failures.append(f"_check_my_cards_body refused {_body!r} (#3192)")
    # #3503: the My checks scenario, and its refusal of a fixture that would measure nothing.
    if _my_checks_endpoints("https://x") != {"my_checks": "https://x/api/v1/cards/dimension-plans/mine/"} \
            or set(_my_checks_endpoints("https://x")) != set(_MY_CHECKS_SCENARIOS):
        failures.append("_my_checks_endpoints must name GET /api/v1/cards/dimension-plans/mine/ (#3503)")
    for _body, _ok in (({"count": 4900}, True), ({"count": 3}, False), ({}, False), ([], False)):
        try:
            _check_my_checks_body(_body, MY_CHECKS_MIN_COUNT)
            if not _ok:
                failures.append(f"_check_my_checks_body accepted {_body!r} (#3503)")
        except RuntimeError:
            if _ok:
                failures.append(f"_check_my_checks_body refused {_body!r} (#3503)")
    for name in (list(eps) + list(_HOME_COUNTS_SCENARIOS) + list(_MY_CARDS_SCENARIOS)
                 + list(_MY_CHECKS_SCENARIOS) + list(_WS_SCENARIOS)):
        if not isinstance(committed.get(name), dict):
            failures.append(f"scenario {name!r} has no entry in nightly-load-test-baseline.json")
        elif committed[name].get("budget_p95_ms") is None and _pending_budget(name, committed) is None:
            failures.append(
                f"scenario {name!r} has no budget_p95_ms in nightly-load-test-baseline.json "
                "and no explicit pending_budget issue reference (#1810)"
            )
    # #2008: the hand-written WebSocket client. Frames split across reads, both length forms.
    if _ws_url("https://x:8000", 3, "a b") != "wss://x:8000/ws/boards/3/?ticket=a%20b":
        failures.append("_ws_url must name the board socket with the quoted ticket (#2008)")
    _long = b"z" * 300
    _wire = b"\x81\x02hi" + b"\x81\x7e\x01\x2c" + _long
    if _ws_parse_frames(_wire) != ([(1, b"hi"), (1, _long)], b"") \
            or _ws_parse_frames(_wire[:-1]) != ([(1, b"hi")], _wire[4:-1]) \
            or _ws_parse_frames(_wire[:6]) != ([(1, b"hi")], _wire[4:6]):
        failures.append("_ws_parse_frames must split whole frames and keep a partial one (#2008)")
    if _ws_client_frame(0xA, b"ab", b"\x00\x00\x00\x00") != b"\x8a\x82\x00\x00\x00\x00ab":
        failures.append("_ws_client_frame must build a masked pong (#2008)")
    # run()'s budget branch: no baseline entry => measure-only, never a violation,
    # even at an absurd p95; an entry over budget is still flagged.
    if _evaluate_budget("board_list", 10**9, {"board_full": {"budget_p95_ms": 1}}) != (None, None, None):
        failures.append("a scenario without a baseline entry must be measure-only")
    # Pending budgets (#1810): explicit, never a violation, and only valid with an
    # issue reference. A bare null budget, a malformed reference and a budgeted
    # scenario must NOT count as pending.
    _pend = {"s": {"budget_p95_ms": None, "pending_budget": "#1808"}}
    if _pending_budget("s", _pend) != "#1808":
        failures.append("a null budget with a '#NNNN' pending_budget must be pending")
    if _evaluate_budget("s", 10**9, _pend) != (None, None, None):
        failures.append("a pending-budget scenario must never produce a violation")
    for bad in (
        {"s": {"budget_p95_ms": None}},
        {"s": {"budget_p95_ms": None, "pending_budget": "soon"}},
        {"s": {"budget_p95_ms": 50, "pending_budget": "#1808"}},
        {},
    ):
        if _pending_budget("s", bad) is not None:
            failures.append(f"{bad!r} must not count as a pending budget")
    # Multi-board guards (#1810): a missing token and a shrunken fixture must both raise.
    for label, fn, ok_args, bad_args in (
        ("missing multi-board token", _require_multi_board_session,
         ({"card_search_multi_board": object()},), ({"board_list": object()},)),
        ("too few multi-board boards", _check_multi_board_count, (200, 200), (199, 200)),
        ("missing checks token file", _require_checks_token, ("checks_token",), (None,)),
    ):
        try:
            fn(*ok_args)
        except RuntimeError:
            failures.append(f"{label}: guard raised on a valid input")
        try:
            fn(*bad_args)
            failures.append(f"{label}: guard did not raise on a bad input")
        except RuntimeError:
            pass
    # Board counting (#1810): the OffsetCountPagination envelope has no `next`, so the
    # first page's 50 results must not be mistaken for the user's total.
    for body, want in (
        ({"count": 200, "offset": 0, "page_size": 50, "results": [{}] * 50}, 200),
        ({"results": [{}] * 3}, 3),
        ([{}] * 4, 4),
    ):
        if _boards_in_page(body) != want:
            failures.append(f"_boards_in_page({str(body)[:40]}...) != {want}")
    _b, _w, _msg = _evaluate_budget("board_full", 2000, {"board_full": {"budget_p95_ms": 1000}})
    if _w is not False or not _msg:
        failures.append("_evaluate_budget did not flag an over-budget scenario")

    # #2430 / #2424: peak memory, the aged and linked boards and the overview fan-out.
    sample_status = "Name:\tpython\nVmHWM:\t  524288 kB\nVmRSS:\t  262144 kB\n"
    if _parse_proc_status(sample_status) != {"rss_mb": 256.0, "hwm_mb": 512.0}:
        failures.append("_parse_proc_status did not read VmRSS/VmHWM in MB")
    try:
        _parse_proc_status("Name:\tpython\n")
        failures.append("_parse_proc_status accepted a status with no VmRSS/VmHWM")
    except RuntimeError:
        pass
    _mem = {"m": {"budget_peak_rss_mb": 400}, "p": {"budget_peak_rss_mb": None, "pending_memory_budget": "#2430"}}
    if _evaluate_memory_budget("m", 401.0, _mem)[1] is not False or _evaluate_memory_budget("m", 400.0, _mem)[1] is not True:
        failures.append("_evaluate_memory_budget must flag > budget and pass == budget")
    if _evaluate_memory_budget("p", 10**6, _mem) != (None, None, None) or _evaluate_memory_budget("x", 1, _mem) != (None, None, None):
        failures.append("a pending or missing memory budget must be measure-only")
    if _pending_memory_budget("p", _mem) != "#2430" or _pending_memory_budget("m", _mem) is not None:
        failures.append("_pending_memory_budget must need a null budget and a '#NNNN' reference")
    for bad in ({"s": {"budget_peak_rss_mb": None}}, {"s": {"budget_peak_rss_mb": None, "pending_memory_budget": "x"}}):
        if _pending_memory_budget("s", bad) is not None:
            failures.append(f"{bad!r} must not count as a pending memory budget")
    # _ServerMemory against a fake /proc: reads the status, writes "5" to clear_refs.
    import tempfile
    with tempfile.TemporaryDirectory() as fake_proc:
        os.makedirs(os.path.join(fake_proc, "123"))
        with open(os.path.join(fake_proc, "123", "status"), "w", encoding="utf-8") as fh:
            fh.write(sample_status)
        _sm = _ServerMemory(123, proc_root=fake_proc)
        _sm.reset_peak()
        with open(os.path.join(fake_proc, "123", "clear_refs"), encoding="utf-8") as fh:
            if fh.read() != "5":
                failures.append("_ServerMemory.reset_peak must write 5 to clear_refs")
        if not math.isclose(_sm.read()["hwm_mb"], 512.0) or _ServerMemory(None).enabled:
            failures.append("_ServerMemory misreads the status, or a None pid is not disabled")
        # #2881: with two server processes the RSS bars and the idle CPU check read BOTH PIDs, so
        # a main-process regression can fail them. 7 is the main process, 8 the analytics one.
        def _fake_pid(pid, hwm_kb, ticks):
            os.makedirs(os.path.join(fake_proc, str(pid)), exist_ok=True)
            with open(os.path.join(fake_proc, str(pid), "status"), "w", encoding="utf-8") as fh:
                fh.write(f"Name:\tdaphne\nVmHWM:\t  {hwm_kb} kB\nVmRSS:\t  102400 kB\n")
            with open(os.path.join(fake_proc, str(pid), "stat"), "w", encoding="utf-8") as fh:
                fh.write(f"{pid} (daphne) S 1 2 3 4 5 6 7 8 9 10 {ticks} 0 0 0")
        _main, _an = _ServerMemory(7, proc_root=fake_proc), _ServerMemory(8, proc_root=fake_proc)
        _fake_pid(7, 409600, 0)
        _fake_pid(8, 204800, 0)
        _res, _hwm, _growth = _peak_over([_main, _an], lambda: "ran")
        if _res != "ran" or not math.isclose(_hwm, 400.0) or not math.isclose(_growth, 300.0):
            failures.append("_peak_over must report the main process's peak when it is the higher one (#2881)")
        for _pid in (7, 8):
            if not os.path.exists(os.path.join(fake_proc, str(_pid), "clear_refs")):
                failures.append(f"_peak_over must reset the peak of every process (pid {_pid} not reset)")
        _ticks = os.sysconf("SC_CLK_TCK")
        if not _all_quiet([_main, _an], wait=lambda _s: None):
            failures.append("_all_quiet must be quiet when no process used CPU over the window")
        _busy = EXIT_IDLE_CPU_WINDOW_SECONDS * _ticks  # one full CPU over the window
        for _pid, _who in ((7, "main"), (8, "analytics")):
            _fake_pid(_pid, 102400, 0)
            if _all_quiet([_main, _an], wait=lambda _s, _p=_pid: _fake_pid(_p, 102400, int(_busy))):
                failures.append(f"_all_quiet must not be quiet while the {_who} process is busy (#2881)")
    # from_pid_file (#2430): non-Linux and an unwritable clear_refs disable measurement with
    # a NOTE; a wrong PID on Linux still fails now, not after the seeding.
    import ast
    import contextlib
    import inspect
    import io
    with tempfile.TemporaryDirectory() as work:
        pid_file = os.path.join(work, "server.pid")
        with open(pid_file, "w", encoding="utf-8") as fh:
            fh.write("123")
        fake = os.path.join(work, "proc")
        os.makedirs(os.path.join(fake, "123"))
        with open(os.path.join(fake, "123", "status"), "w", encoding="utf-8") as fh:
            fh.write(sample_status)
        real_platform = sys.platform

        def _from_pid(platform, proc_root):
            sys.platform = platform
            out = io.StringIO()
            try:
                with contextlib.redirect_stdout(out):
                    return _ServerMemory.from_pid_file(pid_file, proc_root=proc_root), out.getvalue()
            finally:
                sys.platform = real_platform

        _m, _out = _from_pid("darwin", "/proc")
        if _m.enabled or "NOTE" not in _out:
            failures.append("from_pid_file on non-Linux must print a NOTE and disable measurement")
        _m, _out = _from_pid("linux", fake)
        if not _m.enabled or _out:
            failures.append("from_pid_file with a readable status and writable clear_refs must enable")
        os.remove(os.path.join(fake, "123", "clear_refs"))
        os.mkdir(os.path.join(fake, "123", "clear_refs"))  # opening a directory for write -> OSError
        _m, _out = _from_pid("linux", fake)
        if _m.enabled or "NOTE" not in _out:
            failures.append("from_pid_file with an unwritable clear_refs must print a NOTE and disable")
        try:
            _from_pid("linux", os.path.join(work, "no-such-proc"))
            failures.append("from_pid_file on Linux with an unreadable PID must fail at startup")
        except OSError:
            pass
    # _check_* (#2430): an unmeasured scenario with a committed budget refuses to run; a
    # pending one stays a NOTE. Skipped analytics scenarios, memory off.
    _b_pending = {n: {"budget_p95_ms": None, "pending_budget": "#2430", "budget_peak_rss_mb": None,
                      "pending_memory_budget": "#2430"} for n in _ANALYTICS_USER_SCENARIOS}
    _b_p95 = {**_b_pending, "aged_flow_dwell": {"budget_p95_ms": 900}}
    _b_rss = {**_b_pending, "linked_card_list": {"budget_peak_rss_mb": 400}}
    _mem_pending = {n: {"budget_peak_rss_mb": None, "pending_memory_budget": "#2430"} for n in _MEMORY_GATED}
    _mem_committed = {**_mem_pending, "flow_dwell": {"budget_peak_rss_mb": 400}}

    def _raises(fn, *a):
        try:
            fn(*a)
        except RuntimeError as exc:
            return str(exc)
        return None

    if _raises(_check_analytics_measured, None, _b_pending) or _raises(_check_analytics_measured, None, {}):
        failures.append("skipped analytics scenarios with only pending budgets must stay a NOTE")
    if "aged_flow_dwell" not in (_raises(_check_analytics_measured, None, _b_p95) or ""):
        failures.append("skipped analytics scenarios with a committed p95 budget must fail the run")
    if "linked_card_list" not in (_raises(_check_analytics_measured, None, _b_rss) or ""):
        failures.append("skipped analytics scenarios with a committed memory budget must fail the run")
    if _raises(_check_analytics_measured, object(), _b_p95):
        failures.append("a present analytics session must never trip the skip guard")
    _off, _on = _ServerMemory(None), _ServerMemory(1)
    if _raises(_check_memory_measured, _off, _mem_pending) or _raises(_check_memory_measured, _off, {}):
        failures.append("memory off with only pending memory budgets must stay a NOTE")
    if "flow_dwell" not in (_raises(_check_memory_measured, _off, _mem_committed) or ""):
        failures.append("memory off with a committed memory budget must fail the run")
    if _raises(_check_memory_measured, _on, _mem_committed):
        failures.append("memory on must never trip the memory guard")
    aged = _aged_endpoints("https://x", 7, "2025-06-01")
    if aged["aged_flow_cumulative_flow_day"] != "https://x/api/v1/boards/7/metrics/cumulative-flow/?date=2025-06-01" \
            or "aged_flow_cumulative_flow_day" in _aged_endpoints("https://x", 7):
        failures.append("_aged_endpoints must send the day it is given, and name no drill-down without one (#2884)")
    if _raises(_check_drill_down_lists_cards, "2025-06-01", {"columns": [{"card_uids": ["a"]}]}) \
            or _check_drill_down_lists_cards("2025-06-01", {"columns": [{"card_uids": ["a", "b"]}]}) != 2:
        failures.append("nightly drill-down: a response listing cards must pass and return its count (#2884)")
    for _label, _day, _body in (("no cards", "2025-06-01", {"columns": [{"card_uids": []}]}),
                                ("an unreadable body", "2025-06-01", {}),
                                ("no day", None, None)):
        if not isinstance(_raises(_check_drill_down_lists_cards, _day, _body), str):
            failures.append(f"nightly drill-down: {_label} did not fail the check (#2884)")
    class _HistSession:
        def __init__(self, count, last):
            self.count, self.last = count, last
        def get(self, url, timeout=None):
            outer = self
            class _R:
                def raise_for_status(self): pass
                def json(self):
                    return {"count": outer.count} if url.endswith("/movements/") \
                        else {"results": [{"moved_at": outer.last}]}
            return _R()
    if _read_history_start(_HistSession(5, "2025-01-01T10:00:00Z"), "https://x/b") != "2025-01-01T10:00:00Z" \
            or _read_history_start(_HistSession(0, "x"), "https://x/b") is not None \
            or _read_history_start(object(), "https://x/b") is not None:
        failures.append("nightly drill-down: _read_history_start misread the movement history (#2884)")
    # The day drill-down runs right after aged_flow_cumulative_flow, as it always has; the rest follow
    # _AGED_SCENARIOS. Order is part of the fixture: peak-RSS budgets are absolute (#2884).
    _expected_order = [n for n in _AGED_SCENARIOS if n != "aged_flow_cumulative_flow_day"]
    _expected_order.insert(_expected_order.index("aged_flow_cumulative_flow") + 1, "aged_flow_cumulative_flow_day")
    if list(aged) != _expected_order:
        failures.append(f"_aged_endpoints scenario order changed: {list(aged)} (#2884)")
    class _DayRows:
        """A fake aged board: *cards* uids listed on the drill-down day, *count* movements.

        It answers only ``movements/`` (the count) and ``movements/?offset=<count-1>`` (the oldest
        row); the newest row, any other offset and any other URL raise, so reading the wrong movement
        fails instead of passing quietly.
        """
        def __init__(self, count, cards):
            self.count, self.cards, self.urls = count, cards, []
        def get(self, url, timeout=None):
            outer = self
            outer.urls.append((url, timeout))
            class _R:
                def raise_for_status(self): pass
                def json(self):
                    if "cumulative-flow" in url:
                        return {"columns": [{"card_uids": ["c"] * outer.cards}]}
                    if url.endswith("/movements/"):
                        return {"count": outer.count}
                    if url.endswith(f"/movements/?offset={outer.count - 1}"):
                        return {"results": [{"moved_at": "2025-01-01T10:00:00Z"}]}
                    raise AssertionError(f"unexpected read {url}")
            return _R()
    _today = datetime(2025, 4, 1).date()
    def _pp(session, seen=None):
        seen = [] if seen is None else seen
        return _run_aged_scenarios(session, "https://x/api/v1/boards/7", lambda d: _aged_endpoints("https://x", 7, d),
                                   lambda name, url: (seen.append(name), session.get(url)), _today)
    _ok = _DayRows(5, 3)
    _seen = []
    _day, _n, _urls = _pp(_ok, _seen)
    _want = _history_midpoint_day("2025-01-01T10:00:00Z", today=_today)
    _probe = f"https://x/api/v1/boards/7/metrics/cumulative-flow/?date={_want}"
    _reads = [u for u, t in _ok.urls]
    _first_agg = _reads.index("https://x/api/v1/boards/7/metrics/cumulative-flow/")
    if _n != 3 or _day != _want or _urls["aged_flow_cumulative_flow_day"] != _probe \
            or _ok.urls[:2] != [("https://x/api/v1/boards/7/movements/", EXIT_FIXTURE_TIMEOUT_SECONDS),
                                ("https://x/api/v1/boards/7/movements/?offset=4", EXIT_FIXTURE_TIMEOUT_SECONDS)] \
            or _ok.urls[_reads.index(_probe)][1] != _DRILL_DOWN_PROBE_TIMEOUT \
            or not _first_agg < _reads.index(_probe) \
            or _seen != list(_urls):
        failures.append(f"nightly drill-down: a listed day did not pass with the probe timeouts: {_day, _n, _ok.urls}")
    # The untimed drill-down read comes after the aged_flow_cumulative_flow request and before the day is
    # measured, so it adds no heap ahead of the earlier aged scenarios (#2884).
    _log = _DayRows(5, 3)
    _run_aged_scenarios(_log, "https://x/api/v1/boards/7", lambda d: _aged_endpoints("https://x", 7, d),
                        lambda name, url: _log.get(url), _today)
    _log_urls = [u for u, t in _log.urls]
    if _log_urls.index(_probe) != _log_urls.index("https://x/api/v1/boards/7/metrics/cumulative-flow/") + 1 \
            or _log_urls.count(_probe) != 2:
        failures.append(f"nightly drill-down: the drill-down read is not right after aged_flow_cumulative_flow: {_log_urls}")
    for _label, _sess in (("an empty day", _DayRows(5, 0)), ("an unreadable history", _DayRows(0, 3))):
        if not isinstance(_raises(_pp, _sess), str):
            failures.append(f"nightly drill-down: {_label} did not fail the run (#2884)")
    _nd = _DayRows(0, 3)
    _raises(_pp, _nd)
    if any("cumulative-flow" in u for u, t in _nd.urls):
        failures.append("nightly drill-down: an unreadable history still probed a drill-down URL (#2884)")
    if set(aged) != set(_AGED_SCENARIOS) or not aged["aged_board_analytics_365"].endswith("/boards/7/analytics/?days=365"):
        failures.append("_aged_endpoints and _AGED_SCENARIOS disagree, or the 365-day scenario lost its range")
    if aged["aged_board_analytics"] != "https://x/api/v1/boards/7/analytics/?days=90&limit=300":
        failures.append("aged_board_analytics must send exactly ?days=90&limit=300, as the overview does")
    if _children_view_endpoints("https://x", 9) != {"children_view": "https://x/api/v1/boards/9/children-view/"}:
        failures.append("_children_view_endpoints must name the children-view first page")
    if set(_children_view_endpoints("https://x", 9)) != set(_CHILDREN_VIEW_SCENARIOS):
        failures.append("_children_view_endpoints and _CHILDREN_VIEW_SCENARIOS disagree")
    # #3148: the move preview names the group and the target it is given, is measured as the
    # analytics user, and refuses a fixture that would skip the card reads.
    if _move_preview_endpoints("https://x", 3, 5) != {
        "move_preview": "https://x/api/v1/groups/3/move-preview/?parent=5",
    } or set(_move_preview_endpoints("https://x", 3, 5)) != set(_MOVE_PREVIEW_SCENARIOS):
        failures.append("_move_preview_endpoints must name the preview of the given group and target (#3148)")
    if not set(_MOVE_PREVIEW_SCENARIOS) <= set(_ANALYTICS_USER_SCENARIOS):
        failures.append("the move-preview scenario must be measured as the analytics user (#3148)")
    _mp = {"moves": {"boards": MOVE_PREVIEW_BOARDS}, "cards_assigned_to_losers": 501, "unassign_max": 500}
    if _raises(_check_move_preview_fixture, _mp):
        failures.append("_check_move_preview_fixture refused the fixture's own shape (#3148)")
    for _bad in ({}, None, {**_mp, "moves": {"boards": 0}}, {**_mp, "cards_assigned_to_losers": 500},
                 {**_mp, "cards_assigned_to_losers": None}, {**_mp, "unassign_max": None}):
        if not _raises(_check_move_preview_fixture, _bad):
            failures.append(f"_check_move_preview_fixture passed {_bad} (#3148)")
    # #3620: the group and board reads.
    _gr = _group_read_endpoints("https://x", 3, 5)
    _br = _board_read_endpoints("https://x", 7, 8)
    if set(_gr) != set(_GROUP_READ_SCENARIOS) or set(_br) != set(_BOARD_READ_SCENARIOS) \
            or set({**_gr, **_br}) != set(_READ_BODY_KEYS):
        failures.append("the group and board read endpoints must match their scenario lists (#3620)")
    if _gr["group_members"] != "https://x/api/v1/groups/5/members/" \
            or _br["parent_metrics"] != "https://x/api/v1/boards/8/metrics/parents/":
        failures.append("the group and board reads must name the right group and board (#3620)")
    for _name, _key in _READ_BODY_KEYS.items():
        if _raises(_check_read_body, _name, [1] if _key is None else {_key: [1]}):
            failures.append(f"_check_read_body refused a populated {_name} body (#3620)")
        if not _raises(_check_read_body, _name, [] if _key is None else {_key: []}):
            failures.append(f"_check_read_body accepted an empty {_name} body (#3620)")
    # #2745: the dimension matrix reads, page 1 and the cursor page on the big board, page 1 on the small one.
    _dm = _dimension_matrix_endpoints("https://x", 4, 5, 11, 12, "abc")
    if _dm != {
        "dimension_matrix": "https://x/api/v1/boards/4/dimension-matrix/?group=column&sort=11:age",
        "dimension_matrix_next_page": "https://x/api/v1/boards/4/dimension-matrix/?group=column&sort=11:age&cursor=abc",
        "dimension_matrix_500": "https://x/api/v1/boards/5/dimension-matrix/?group=column&sort=12:age",
    } or set(_dm) != set(_DIMENSION_MATRIX_SCENARIOS):
        failures.append("_dimension_matrix_endpoints must name page 1, its cursor page and the 500-card page 1 (#2745)")
    if not set(_DIMENSION_MATRIX_SCENARIOS) <= set(_ANALYTICS_USER_SCENARIOS):
        failures.append("the dimension matrix scenarios must be measured as the analytics user (#2745)")
    _dm_ok = {"dims": list(range(DIMENSION_MATRIX_FIELDS)), "total": DIMENSION_MATRIX_CARDS, "next_cursor": "c"}
    if _raises(_check_dimension_matrix_fixture, _dm_ok, DIMENSION_MATRIX_CARDS):
        failures.append("_check_dimension_matrix_fixture refused the fixture's own shape (#2745)")
    for _bad in ({**_dm_ok, "dims": _dm_ok["dims"][1:]}, {**_dm_ok, "total": DIMENSION_MATRIX_CARDS - 1},
                 {**_dm_ok, "next_cursor": None}, {"detail": "x"}, []):
        if not _raises(_check_dimension_matrix_fixture, _bad, DIMENSION_MATRIX_CARDS):
            failures.append(f"_check_dimension_matrix_fixture passed {_bad} (#2745)")
    # #2858: the computed-values read, unfiltered, on the board it was given; the fixture check
    # refuses anything but the maximum number of definitions.
    if _computed_values_endpoints("https://x", 9) != {
        "computed_values_results": "https://x/api/v1/boards/9/computed-values/results/?placement=swimlane",
        "computed_values_summary_results": "https://x/api/v1/boards/9/computed-values/results/?placement=summary",
    }:
        failures.append("_computed_values_endpoints must name the unfiltered results read of each placement")
    if set(_computed_values_endpoints("https://x", 9)) != set(_COMPUTED_VALUES_SCENARIOS):
        failures.append("_computed_values_endpoints and _COMPUTED_VALUES_SCENARIOS disagree")
    if not set(_COMPUTED_VALUES_SCENARIOS) <= set(_ANALYTICS_USER_SCENARIOS):
        failures.append("the computed-values scenario must be measured as the analytics user")
    # #3054: the share-link scenario reads the real public endpoint, is measured as the analytics
    # user (who issues the token), and its fixture check refuses a short or error body.
    if _share_link_endpoints("https://x", "tok") != {"share_link_board": "https://x/api/share/tok/"}:
        failures.append("_share_link_endpoints must name the unversioned public /api/share/<token>/ read")
    if set(_share_link_endpoints("https://x", "tok")) != set(_SHARE_LINK_SCENARIOS):
        failures.append("_share_link_endpoints and _SHARE_LINK_SCENARIOS disagree")
    if not set(_SHARE_LINK_SCENARIOS) <= set(_ANALYTICS_USER_SCENARIOS):
        failures.append("the share-link scenario must be measured as the analytics user")
    # #3054 ordering: the re-measure re-runs the share sampler, so the token must outlive it.
    _share_state = {"revoked": False}

    def _share_sample():
        if _share_state["revoked"]:
            raise RuntimeError("404: share link revoked")
        return {"p50_ms": 1.0, "p95_ms": 1.0, "p99_ms": 1.0, "host_load": {}}, 1.0

    _cleanups = [lambda: _share_state.update(revoked=True)]
    _res = {"share_link_board": {}}
    _msg = _remeasure_one("share_link_board", {"share_link_board": (_share_sample, 5, 1)}, _res,
                          {"share_link_board": {"budget_p95_ms": 600}}, lambda sample: sample(),
                          _QuietHost(snapshot=lambda: {"loadavg_1m": None, "cpu_ticks": None}))
    if _msg is not None or _res["share_link_board"].get("remeasure_outcome") != "recovered":
        failures.append(f"the share sampler must survive until the second pass: {_msg}")
    _run_cleanups(_cleanups)
    if not _share_state["revoked"]:
        failures.append("_run_cleanups must run the registered callbacks")
    _run_cleanups([lambda: 1 / 0, lambda: _share_state.update(again=True)])
    if not _share_state.get("again"):
        failures.append("_run_cleanups must keep going and not raise when a callback fails")
    if ".delete(" in inspect.getsource(_run_measurements) or "_run_cleanups" in inspect.getsource(_run_measurements):
        failures.append("_run_measurements must not revoke the share link itself: run() does, after the second pass")
    _run_src = inspect.getsource(run)
    if "finally" not in _run_src or "_run_cleanups(cleanups)" not in _run_src or "_second_pass" in _run_src:
        failures.append("run() must call _run_cleanups in a finally around the whole run")
    for _it, _wu, _ok in ((40, 5, True), (54, 5, True), (55, 5, False), (200, 5, False)):
        if bool(_raises(_check_share_throttle_headroom, _it, _wu)) == _ok:
            failures.append(f"_check_share_throttle_headroom({_it}, {_wu}) must {'pass' if _ok else 'raise'}")
    for _body, _ok in (({"cards": [{}] * SHARE_LINK_MIN_CARDS}, True),
                       ({"cards": [{}] * (SHARE_LINK_MIN_CARDS - 1)}, False),
                       ({"detail": "Not found."}, False), ([], False)):
        if bool(_raises(_check_share_link_fixture, _body)) == _ok:
            failures.append(f"_check_share_link_fixture on {_body!r:.40} must {'pass' if _ok else 'raise'}")
    _summary = [{"placement": "summary"}] * COMPUTED_VALUES_SUMMARY_WIDGETS
    for _defs, _ok in (([{}] * COMPUTED_VALUES_DEFINITIONS + _summary, True),
                       ([{}] * (COMPUTED_VALUES_DEFINITIONS - 1) + _summary, False),
                       ([{}] * COMPUTED_VALUES_DEFINITIONS, False), ({"results": []}, False)):
        if bool(_raises(_check_computed_values_fixture, _defs)) == _ok:
            failures.append(f"_check_computed_values_fixture on {len(_defs)} definitions must {'pass' if _ok else 'raise'}")
    _cards = [{"id": i, "gates_passed": 0} for i in range(4)] + [{"id": 10 + i, "gates_passed": 2} for i in range(5)]
    _cards += [{"id": 20 + i, "gates_passed": 1} for i in range(9)]
    if _gated_sample_card(_cards)["id"] != 12:
        failures.append("_gated_sample_card must pick the middle of the cards that passed 2+ gates, never a 1-gate card")
    if "gate" not in (_raises(_gated_sample_card, [{"id": 1, "gates_passed": 1}, {"id": 2}]) or ""):
        failures.append("_gated_sample_card must refuse a fixture with no gated card")
    if set(_linked_endpoints("https://x", 8)) != set(_LINKED_SCENARIOS):
        failures.append("_linked_endpoints and _LINKED_SCENARIOS disagree")
    # #2739: linked_board_full is the load budget for the child board preview, which sends /full/ with no query.
    if _linked_endpoints("https://x", 8).get("linked_board_full") != "https://x/api/v1/boards/8/full/":
        failures.append("linked_board_full must stay the bare /full/ the child board preview requests (#2739)")
    # Exactly the two reads the web app can ask for: metrics/overview/ on open, and analytics/ when
    # the Table view opens or Export is clicked (#2778); never summary/ or the single-chart
    # endpoints. Drift here means the fan-out stops measuring what the page asks for. Query strings included: days=90&limit=300 on both (no swimlane or label
    # filter, no grouping, no period, by default).
    _want_overview = {
        "https://x/api/v1/boards/1/metrics/overview/?days=90&limit=300",
        "https://x/api/v1/boards/1/analytics/?days=90&limit=300",
    }
    _got_overview = _overview_urls("https://x", 1)
    if len(_got_overview) != 2 or set(_got_overview) != _want_overview:
        failures.append("the overview fan-out must be exactly metrics/overview/ and analytics/ as the web app requests them")
    if _aged_endpoints("https://x", 7)["aged_flow_overview"] != "https://x/api/v1/boards/7/metrics/overview/?days=90&limit=300":
        failures.append("aged_flow_overview must send exactly the overview's ?days=90&limit=300")
    # The cap must be the frontend's (#2429): a drift would time a response the page never asks for.
    limits_path = os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "..", "frontend", "src", "api", "analyticsLimits.ts"
    )
    try:
        with open(limits_path, encoding="utf-8") as fh:
            _limit_match = re.search(r"OVERVIEW_LIST_LIMIT\s*=\s*(\d+)", fh.read())
    except OSError as exc:
        _limit_match = None
        failures.append(f"could not read {limits_path}: {exc}")
    if _limit_match is None or int(_limit_match.group(1)) != _OVERVIEW_LIST_LIMIT:
        failures.append("_OVERVIEW_LIST_LIMIT must equal OVERVIEW_LIST_LIMIT in frontend/src/api/analyticsLimits.ts")
    # The fan-out measures the LAST response, not the sum: four 50ms requests at once
    # must take about 50ms, never 200.
    _wall = _fan_out(lambda _u: time.sleep(0.05), ["a", "b", "c", "d"])
    if not 40 <= _wall < 150:
        failures.append(f"_fan_out wall time {_wall:.0f}ms is not the longest request (expected ~50ms)")
    try:
        _fan_out(lambda _u: (_ for _ in ()).throw(RuntimeError("boom")), ["a"])
        failures.append("_fan_out swallowed a failed request")
    except RuntimeError:
        pass
    if (_count_of({"count": 7, "results": []}), _count_of([1, 2]), _count_of({"results": [1]}), _count_of("x")) != (7, 2, 1, None):
        failures.append("_count_of misreads a page body")
    # #2785: every variant sends the parameter it is named for, and a fixture with nothing
    # to filter on is refused.
    _f = _filtered_endpoints("https://x", 3, 11, 22, datetime(2026, 3, 31).date())
    _fo = "https://x/api/v1/boards/3/metrics/overview/?"
    _fm = "https://x/api/v1/boards/3/movements/?"
    _want_filtered = {
        "flow_overview_group_swimlane": f"{_fo}days=90&limit=300&group_by=swimlane",
        "flow_overview_group_label": f"{_fo}days=90&limit=300&group_by=label",
        "flow_overview_swimlane_filter": f"{_fo}days=90&limit=300&swimlane_id=11",
        "flow_overview_label_filter": f"{_fo}days=90&limit=300&label_id=22",
        "flow_overview_date_range": f"{_fo}from_date=2026-01-30&to_date=2026-03-01&limit=300",
        "flow_overview_365": f"{_fo}days=365&limit=300",
        "flow_cumulative_flow_day": "https://x/api/v1/boards/3/metrics/cumulative-flow/?date=2026-03-01",
        "board_movements_exclude_type": f"{_fm}exclude_type=archived,unarchived",
        "board_movements_swimlane": f"{_fm}swimlane_id=11",
    }
    if _f != _want_filtered or set(_f) != set(_FILTERED_SCENARIOS):
        failures.append(f"_filtered_endpoints sends the wrong URLs or disagrees with _FILTERED_SCENARIOS: {_f}")
    _fcards = [{"swimlane": 5, "labels": [{"id": 9}, {"id": 4}]}, {"swimlane": 6, "labels": [{"id": 9}]},
               {"swimlane": 6, "labels": [{"id": 4}]}, {"swimlane": 6}]
    if _filter_ids(_fcards, _fcards[0]) != (5, 4):
        failures.append("_filter_ids must take the sample card's swimlane and the commonest label, lowest id on a tie")
    if not _raises(_filter_ids, [{"swimlane": 5, "labels": []}], {"swimlane": 5}):
        failures.append("_filter_ids must refuse a board with no labels")
    if not _raises(_filter_ids, _fcards, {}):
        failures.append("_filter_ids must refuse a sample card with no swimlane")
    for name in (_AGED_SCENARIOS + _LINKED_SCENARIOS + _CHILDREN_VIEW_SCENARIOS + _FANOUT_SCENARIOS
                 + _FILTERED_SCENARIOS + _COMPUTED_VALUES_SCENARIOS + _SHARE_LINK_SCENARIOS
                 + _MOVE_PREVIEW_SCENARIOS + _DIMENSION_MATRIX_SCENARIOS + _GROUP_READ_SCENARIOS + _BOARD_READ_SCENARIOS
                 + _MULTI_BOARD_LIST_SCENARIOS + _FORECAST_SCENARIOS):
        if not isinstance(committed.get(name), dict):
            failures.append(f"scenario {name!r} has no entry in nightly-load-test-baseline.json (#2430)")
        elif committed[name].get("budget_p95_ms") is None and _pending_budget(name, committed) is None:
            failures.append(f"scenario {name!r} has no budget_p95_ms and no pending_budget issue reference (#2430)")
    for name in _MEMORY_GATED:
        entry = committed.get(name) if isinstance(committed.get(name), dict) else {}
        if entry.get("budget_peak_rss_mb") is None and _pending_memory_budget(name, committed) is None:
            failures.append(
                f"scenario {name!r} has no budget_peak_rss_mb and no pending_memory_budget issue reference (#2430)"
            )

    # A busy refusal is reported as itself, never as a generic HTTP error or a latency.
    class _Busy:
        status_code, url = 503, "https://x/metrics/overview/"

        def json(self):
            return {"code": ANALYTICS_BUSY_CODE, "detail": "x"}

        def raise_for_status(self):
            raise AssertionError("raise_for_status reached for a busy refusal")

    try:
        _raise_for_status(_Busy())
        failures.append("an analytics_busy 503 was not refused")
    except AnalyticsBusyRefusal:
        pass
    except AssertionError as exc:
        failures.append(str(exc))

    # Exit run (#2588): the absolute-bar logic fires on a known-bad and a known-good input.
    stress = {"active_cards": EXIT_MIN_ACTIVE_CARDS, "archived_cards": EXIT_MIN_ACTIVE_CARDS * EXIT_MIN_AGED_GENERATIONS}
    good = {"fixture": dict(stress),
            "cumulative_flow_p95_ms": 2999, "drill_down_peak_rss_mb": 400, "overview_peak_rss_mb": 400,
            "drill_down_day": "2026-01-01", "drill_down_cards": 40,
            "analytics_365_rss_growth_mb": 149, "analytics_365_ms": 2999, "overview_payload_bytes": 1000,
            "unread_count_p95_ms": 99, "unread_samples": EXIT_MIN_UNREAD_SAMPLES, "concurrent_peak_rss_mb": 400,
            "over_cap": (True, "ok")}
    if not all(r["passed"] for r in _evaluate_exit_run(good)):
        failures.append("exit run: an all-inside-the-bars input did not pass")
    if {r.get("status") for r in _evaluate_exit_run(good)} != {STATUS_MEASURED}:
        failures.append("exit run: a fully measured input has a record whose status is not 'measured'")
    _unmeasured = {r["check"]: r for r in _evaluate_exit_run({**good, "cumulative_flow_p95_ms": None})}
    if _unmeasured["cumulative_flow_p95_ms"].get("status") != STATUS_ERROR or _unmeasured["cumulative_flow_p95_ms"]["passed"]:
        failures.append("exit run: a missing value with no recorded reason is not a failed 'error' record")
    for key, bad in (("cumulative_flow_p95_ms", 3000), ("drill_down_peak_rss_mb", CONTAINER_MEMORY_LIMIT_MB),
                     ("overview_peak_rss_mb", 513), ("analytics_365_rss_growth_mb", 150), ("analytics_365_ms", 3000),
                     ("overview_payload_bytes", EXIT_OVERVIEW_PAYLOAD_BYTES), ("unread_count_p95_ms", 100),
                     ("concurrent_peak_rss_mb", 600), ("unread_count_p95_ms", None), ("fixture", None)):
        if all(r["passed"] for r in _evaluate_exit_run({**good, key: bad})):
            failures.append(f"exit run: {key}={bad} did not fail its bar")
    if all(r["passed"] for r in _evaluate_exit_run({**good, "over_cap": (False, "x")})):
        failures.append("exit run: a failed over-cap check did not fail the run")
    # #2854: the payload margin is recorded, and a body that ate the server's reserved margin fails
    # even though it is still under 1 MiB; at exactly half the margin it passes.
    _payload = {r["check"]: r for r in _evaluate_exit_run(good)}
    if _payload["overview_payload_bytes"].get("margin_bytes") != EXIT_OVERVIEW_PAYLOAD_BYTES - 1000:
        failures.append("exit run: the overview payload record does not carry its margin")
    for size, want in ((EXIT_OVERVIEW_PAYLOAD_BYTES - EXIT_OVERVIEW_PAYLOAD_MIN_MARGIN_BYTES, True),
                       (EXIT_OVERVIEW_PAYLOAD_BYTES - EXIT_OVERVIEW_PAYLOAD_MIN_MARGIN_BYTES + 1, False),
                       (None, False)):
        rec = {r["check"]: r for r in _evaluate_exit_run({**good, "overview_payload_bytes": size})}
        if rec["overview_payload_margin_bytes"]["passed"] != want:
            failures.append(f"exit run: overview_payload_bytes={size} gave margin passed != {want}")
    try:
        with open(_ANALYTICS_VIEW_SOURCE, encoding="utf-8") as fh:
            _view_src = fh.read()
        for name, mine in (("_OVERVIEW_BYTE_MARGIN", EXIT_SERVER_OVERVIEW_BYTE_MARGIN),
                           ("OVERVIEW_BYTE_BUDGET", EXIT_OVERVIEW_PAYLOAD_BYTES)):
            found = re.search(rf"^{name} = (\d+) \* (\d+)$", _view_src, re.M)
            if not found or int(found.group(1)) * int(found.group(2)) != mine:
                failures.append(f"exit run: analytics.py {name} is {found.group(0) if found else 'missing'}, "
                                f"the script mirrors {mine}")
    except OSError as exc:
        failures.append(f"exit run: could not read {_ANALYTICS_VIEW_SOURCE}: {exc}")
    if CONTAINER_MEMORY_LIMIT_MB != 512:
        failures.append("exit run: the container memory limit constant is not 512 MB")

    # The fixture guard: the default nightly fixture (scale 20, 4 generations) and anything below the
    # stress fixture fails; the stress fixture's floor passes.
    for label, fx, want in (
        ("at both floors", stress, True),
        ("the scheduled nightly's fixture", {"active_cards": 2400, "archived_cards": 2400 * 4}, False),
        ("one card short", {"active_cards": EXIT_MIN_ACTIVE_CARDS - 1,
                            "archived_cards": (EXIT_MIN_ACTIVE_CARDS - 1) * EXIT_MIN_AGED_GENERATIONS}, False),
        ("one generation short", {"active_cards": EXIT_MIN_ACTIVE_CARDS,
                                  "archived_cards": EXIT_MIN_ACTIVE_CARDS * EXIT_MIN_AGED_GENERATIONS - 1}, False),
        ("no active cards", {"active_cards": 0, "archived_cards": 0}, False),
        ("unreadable count", {"active_cards": EXIT_MIN_ACTIVE_CARDS, "archived_cards": None}, False),
    ):
        fx = dict(fx)
        if _evaluate_exit_fixture(fx)["passed"] != want:
            failures.append(f"exit run fixture check ({label}): expected passed={want}")
        if want and fx.get("observed_generations") != EXIT_MIN_AGED_GENERATIONS:
            failures.append(f"exit run fixture check ({label}): observed_generations = {fx.get('observed_generations')}")
        bad_run = {**good, "fixture": fx}
        if not want and all(r["passed"] for r in _evaluate_exit_run(bad_run)):
            failures.append(f"exit run: a run on a fixture {label} still said every bar was met")

    # The mirrored admission limits still match the server's.
    try:
        with open(_ADMISSION_SOURCE, encoding="utf-8") as fh:
            admission_src = fh.read()
        for const, mine in (("PER_USER_MAX_IN_FLIGHT", EXIT_SERVER_PER_USER_MAX_IN_FLIGHT),
                            ("MAX_WAITERS", EXIT_SERVER_MAX_WAITERS)):
            found = re.search(rf"^{const} = (\d+)\b", admission_src, re.MULTILINE)
            if not found or int(found.group(1)) != mine:
                failures.append(f"exit run: analytics_admission.{const} is "
                                f"{found.group(1) if found else 'missing'}, the script mirrors {mine}")
    except OSError as exc:
        failures.append(f"exit run: could not read {_ADMISSION_SOURCE}: {exc}")
    # The default cap mirrors the server's (#2622); a drift would excuse or fail the wrong refusals.
    try:
        with open(_ANALYTICS_LIMITS_SOURCE, encoding="utf-8") as fh:
            _limits_src = fh.read()
        _found = re.search(r"^DEFAULT_ANALYTICS_MAX_MOVEMENTS = ([\d_]+)\b", _limits_src, re.MULTILINE)
        if not _found or int(_found.group(1).replace("_", "")) != EXIT_DEFAULT_MAX_MOVEMENTS:
            failures.append(f"exit run: analytics_limits.DEFAULT_ANALYTICS_MAX_MOVEMENTS is "
                            f"{_found.group(1) if _found else 'missing'}, the script mirrors {EXIT_DEFAULT_MAX_MOVEMENTS}")
    except OSError as exc:
        failures.append(f"exit run: could not read {_ANALYTICS_LIMITS_SOURCE}: {exc}")
    if EXIT_DEFAULT_CONCURRENT_OPENS <= 1 + EXIT_SERVER_MAX_WAITERS:
        failures.append("exit run: the default burst does not exceed the shipped cap (1) plus the waiting room")

    for args_, want in (((200, None, None), "ok"), ((503, ANALYTICS_BUSY_CODE, "10"), "busy"),
                        ((503, ANALYTICS_BUSY_CODE, None), "unexpected"), ((503, None, "10"), "unexpected"),
                        ((422, TOO_LARGE_CODE, None), "too_large"), ((422, "other", None), "unexpected"),
                        ((503, ANALYTICS_TIMEOUT_CODE, None), "timeout"), ((503, "other_503", "10"), "unexpected"),
                        ((422, ANALYTICS_TIMEOUT_CODE, None), "unexpected"),
                        ((500, None, None), "unexpected")):
        if _classify_analytics_response(*args_) != want:
            failures.append(f"exit run: _classify_analytics_response{args_} != {want}")

    # The over-cap check. N = 8 opens, cap 1 + 4 waiters = 5 admissible: what the global cap
    # produces, one open per user, is at most 5 admitted per round and the rest refused.
    n_opens, cap1, room = 8, 1, 1 + EXIT_SERVER_MAX_WAITERS

    def burst(rounds=2, ok=room, refused="busy"):
        return [(("ok", 1.0, r) if i < ok else (refused, 0.1, r)) for r in range(rounds) for i in range(n_opens)]

    def mixed(*kinds):
        return [(k, 1.0, 0) for k in kinds]

    for label, got, want in (
        ("global cap refusing, one user per open", _evaluate_over_cap(burst(), n_opens, cap1, True, n_opens)[0], True),
        # #2595: the first NUC run. The slot was still held by a timed-out analytics/?days=365, so every
        # open of every round was refused busy and none reached the cap: that proves nothing.
        ("all refused, none admitted", _evaluate_over_cap(burst(ok=0), n_opens, cap1, True, n_opens)[0], False),
        ("one admitted, the rest refused", _evaluate_over_cap(burst(ok=1), n_opens, cap1, True, n_opens)[0], True),
        # On a board over the movement cap every admitted open is a 422: it took the slot (the size check
        # runs inside it), so it counts as admitted, and the busy ones are the refusals.
        ("admitted as too_large, refused busy",
         _evaluate_over_cap(mixed(*["too_large"] * room, *["busy"] * (n_opens - room)), n_opens, cap1, True, n_opens)[0],
         True),
        # too_large is not a refusal: with no busy at all, nothing was refused by the cap (a round within
        # the bound, so only the refusal rule can fail it).
        # #2644: a request the server's bound stopped (503 analytics_timeout) took the slot, so it is admitted.
        ("bound-stopped opens admitted, the rest busy",
         _evaluate_over_cap(mixed(*["timeout"] * room, *["busy"] * (n_opens - room)), n_opens, cap1, True, n_opens)[0], True),
        ("timeout is not a refusal", _evaluate_over_cap(mixed("ok", "timeout", "timeout"), n_opens, cap1, True, n_opens)[0], False),
        ("an unrelated 503 stays unexpected", _evaluate_over_cap(burst() + [(_classify_analytics_response(503, "other_503", "10"), 0.1, 0)], n_opens, cap1, True, n_opens)[0], False),
        ("too_large is not a refusal", _evaluate_over_cap(mixed("ok", "too_large", "too_large"), n_opens, cap1, True, n_opens)[0],
         False),
        ("too_large is not a refusal (wide round)",
         _evaluate_over_cap(burst(refused="too_large"), n_opens, cap1, True, n_opens)[0], False),
        ("too_large counted toward the round's admissions",
         _evaluate_over_cap(mixed(*["ok"] * 3, *["too_large"] * 3, "busy", "busy"), n_opens, cap1, True, n_opens)[0], False),
        ("stall", _evaluate_over_cap(burst() + [("stall", None, 0)], n_opens, cap1, True, n_opens)[0], False),
        ("unexpected status", _evaluate_over_cap(burst() + [("unexpected", 0.1, 0)], n_opens, cap1, True, n_opens)[0], False),
        ("server gone", _evaluate_over_cap(burst(), n_opens, cap1, False, n_opens)[0], False),
        ("slow request", _evaluate_over_cap(burst() + [("ok", EXIT_STALL_SECONDS + 1, 5)], n_opens, cap1, True, n_opens)[0], False),
        # Every open admitted: the cap was never exercised.
        ("nothing refused", _evaluate_over_cap(burst(ok=n_opens), n_opens, cap1, True, n_opens)[0], False),
        # More admitted in a round than the cap plus the waiting room can hold: the cap was ignored,
        # even though some opens were refused.
        ("cap ignored", _evaluate_over_cap(burst(ok=room + 1), n_opens, cap1, True, n_opens)[0], False),
        # The pre-fix run: every open as ONE user. The per-user limit refuses opens 3..N whatever the
        # global cap is, so these refusals are not accepted as proof of ANALYTICS_MAX_CONCURRENT.
        ("one user (per-user limit refusing)", _evaluate_over_cap(burst(ok=2), n_opens, cap1, True, 1)[0], False),
        ("fewer users than opens", _evaluate_over_cap(burst(), n_opens, cap1, True, n_opens - 1)[0], False),
        # A burst every open of which can be admitted (cap + waiters) forces no refusal: one it did
        # refuse (a waiter timing out) is left to timing, so it proves nothing about the cap.
        ("burst within cap + waiters",
         _evaluate_over_cap([("ok", 1.0, 0)] * (room - 1) + [("busy", 8.0, 0)], room, cap1, True, room)[0], False),
        ("burst within cap", _evaluate_over_cap(burst(), 1, cap1, True, 1)[0], False),
    ):
        if got != want:
            failures.append(f"exit run over-cap check ({label}): got {got}, expected {want}")

    # Exit run wiring (#2588): stubs stand in for the server, so no network is touched.
    class _Resp:
        status_code, reason, url = 422, "Unprocessable", "https://x/analytics/?days=365"

        def json(self):
            return {"code": TOO_LARGE_CODE}

    class _TooLarge(requests.exceptions.HTTPError):
        def __init__(self):
            super().__init__("422")
            self.response = _Resp()

    wired_burst = burst()

    class _StubOps:
        raises = ()
        timeouts = ()
        busy_server = False

        def __init__(self):
            self.calls = []

        def wait_idle(self):
            self.calls.append("idle")
            if self.busy_server:
                raise ExitServerNotIdle("stub: slot still busy")
            return 0.0

        def _go(self, name, value):
            self.calls.append(name)
            if name in self.raises:
                raise _TooLarge()
            if name in self.timeouts:
                raise requests.exceptions.ReadTimeout("stub: read timed out")
            return value

        def fixture(self):
            return self._go("fx", dict(stress))

        def cumulative_flow(self):
            return self._go("cf", [1000.0] * 10)

        def drill_down(self):
            return self._go("dd", (111.0, "2026-01-01", 40))

        def overview_open(self):
            return self._go("ov", (222.0, 5000))

        def analytics_365(self):
            return self._go("a365", ([2000.0] * 3, 77.0))

        def summary_probe(self):
            return self._go("sum", [40.0] * 10)

        def concurrent(self):
            return self._go("conc", (wired_burst, [10.0] * 30, [], 9000, 333.0))

        def alive(self):
            return True

    _order_ops = _StubOps()
    wired = _collect_exit_measurements(_order_ops, n_opens, cap1, n_opens)
    # #2595: every analytics measurement waits for the slot first; the fixture reads do not need to.
    _want_order = ["fx", "idle", "cf", "idle", "dd", "idle", "ov", "idle", "conc", "idle", "a365"]
    if _order_ops.calls != _want_order:
        failures.append(f"exit run: measurements ran as {_order_ops.calls}, not each after an idle wait, analytics_365 last {_want_order}")
    # #2595: the artifact is checkpointed after the fixture reads and after each measurement, each
    # time with that measurement's figure already in it, so a run stopped partway keeps it.
    _snaps = []
    _collect_exit_measurements(_StubOps(), n_opens, cap1, n_opens,
                               checkpoint=lambda part: _snaps.append(json.loads(json.dumps(part))))
    _snap_keys = [("fixture" in sn, "cumulative_flow_p95_ms" in sn, "drill_down_peak_rss_mb" in sn,
                   "overview_peak_rss_mb" in sn, "over_cap" in sn, "analytics_365_ms" in sn) for sn in _snaps]
    _want_snaps = [tuple(j <= i for j in range(6)) for i in range(6)]
    if _snap_keys != _want_snaps:
        failures.append(f"exit run: checkpoints after each measurement held {_snap_keys}, expected {_want_snaps}")
    _part = _exit_output(_snaps[1] if len(_snaps) > 1 else {}, [], n_opens, 2, cap1, n_opens, complete=False)
    if _part.get("complete") is not False or _part.get("passed") is not False \
            or not math.isclose(_part.get("measured_so_far", {}).get("cumulative_flow_p95_ms", math.nan), 1000.0):
        failures.append(f"exit run: a partial artifact is not marked incomplete and failed with its figures so far: {_part}")
    with tempfile.TemporaryDirectory() as _tmp:
        _art = os.path.join(_tmp, "exit.json")
        _write_json_atomic(_art, _part)
        with open(_art, encoding="utf-8") as fh:
            if json.load(fh).get("complete") is not False or os.listdir(_tmp) != ["exit.json"]:
                failures.append("exit run: the artifact write did not leave exactly the written JSON")
    for key, want in (("cumulative_flow_p95_ms", 1000.0), ("drill_down_peak_rss_mb", 111.0),
                      ("overview_peak_rss_mb", 222.0), ("analytics_365_ms", 2000.0),
                      ("analytics_365_rss_growth_mb", 77.0), ("overview_payload_bytes", 9000),
                      ("unread_count_p95_ms", 10.0), ("concurrent_peak_rss_mb", 333.0)):
        # math.isclose, not !=: these are floats (python:S1244, #2623); a missing key is nan, never close.
        if not math.isclose(wired.get(key, math.nan), want):
            failures.append(f"exit run wiring: {key} = {wired.get(key)}, expected {want}")
    wired_records = _evaluate_exit_run(wired)
    if not all(r["passed"] for r in wired_records):
        failures.append("exit run wiring: stub measurements inside every bar did not all pass")
    wired_out = _exit_output(wired, wired_records, n_opens, 2, cap1, n_opens)
    if not wired_out["passed"]:
        failures.append("exit run: a clean run's artifact did not say passed")
    if (wired_out.get("fixture") or {}).get("observed_generations") != EXIT_MIN_AGED_GENERATIONS \
            or wired_out.get("burst_users") != n_opens:
        failures.append("exit run: the artifact does not record the fixture and the burst's user count")
    # The same burst run as one user: the wiring passes the user count through and the run fails.
    if _evaluate_exit_run(_collect_exit_measurements(_StubOps(), n_opens, cap1, 1))[-1]["passed"]:
        failures.append("exit run wiring: a burst run as one user passed the over-cap check")
    # One measurement refused (analytics_too_large): recorded as that check's failure, the rest still run.
    broken = _StubOps()
    broken.raises = ("a365",)
    partial = _collect_exit_measurements(broken, n_opens, cap1, n_opens)
    partial_records = {r["check"]: r for r in _evaluate_exit_run(partial)}
    if partial_records["analytics_365_ms"]["passed"] or TOO_LARGE_CODE not in partial_records["analytics_365_ms"].get("detail", ""):
        failures.append("exit run: a refused analytics/?days=365 was not recorded as that check's failure with its reason")
    for _c in ("analytics_365_ms", "analytics_365_rss_growth_mb"):
        _r = partial_records[_c]
        if _r.get("status") != STATUS_REFUSED or _r["value"] is not None or "movement cap" not in _r.get("detail", ""):
            failures.append(f"exit run: a 422 analytics_too_large on {_c} is not a 'refused' record naming the movement cap")
    # A 422 on the whole-history cumulative flow: refused, value null. The stub's fixture carries no
    # movement count, so it is not shown to be the cap and the bar FAILS (over-cap passes: #2961, below).
    broken.raises = ("cf",)
    _cf = {r["check"]: r for r in _evaluate_exit_run(_collect_exit_measurements(broken, n_opens, cap1, n_opens))}
    if _cf["cumulative_flow_p95_ms"]["passed"] or _cf["cumulative_flow_p95_ms"].get("status") != STATUS_REFUSED \
            or _cf["cumulative_flow_p95_ms"]["value"] is not None:
        failures.append("exit run: a refused cumulative flow is not a failed 'refused' record with no value")
    if _cf["drill_down_peak_rss_mb"].get("status") != STATUS_MEASURED:
        failures.append("exit run: a refused cumulative flow stopped the drill-down being measured")
    # A timed-out request (#2595): recorded as a timeout, never a figure, and the next measurement still
    # runs, after an idle wait, and is measured.
    _slow = _StubOps()
    _slow.timeouts = ("a365",)
    _slow_records = {r["check"]: r for r in _evaluate_exit_run(_collect_exit_measurements(_slow, n_opens, cap1, n_opens))}
    for _c in ("analytics_365_ms", "analytics_365_rss_growth_mb"):
        if _slow_records[_c]["passed"] or _slow_records[_c].get("status") != STATUS_TIMEOUT or _slow_records[_c]["value"] is not None:
            failures.append(f"exit run: a timed-out {_c} is not a failed 'timeout' record with no value")
    # #2606: analytics_365 is last, so its timeout cannot stop the burst and over-cap checks; they ran.
    if _slow.calls[-1] != "a365" or _slow_records["over_cap_refused_cleanly"].get("status") != STATUS_MEASURED \
            or not _slow_records["over_cap_refused_cleanly"]["passed"] \
            or _slow_records["unread_count_p95_ms_under_load"].get("status") != STATUS_MEASURED:
        failures.append("exit run: a timed-out analytics_365 blocked the measurements before it, or did not run last")
    _slow_detail = _slow_records["analytics_365_ms"].get("detail", "")
    if f"{EXIT_ANALYTICS_365_READ_TIMEOUT_SECONDS}s read timeout" not in _slow_detail or EXIT_ANALYTICS_365_READ_TIMEOUT_SECONDS <= EXIT_READ_TIMEOUT_SECONDS:
        failures.append(f"exit run: analytics_365's timeout record does not name its own longer limit: {_slow_detail}")
    # A timeout elsewhere is still followed by an idle wait and a measurement.
    _slow_cf = _StubOps()
    _slow_cf.timeouts = ("cf",)
    _slow_cf_records = {r["check"]: r for r in _evaluate_exit_run(_collect_exit_measurements(_slow_cf, n_opens, cap1, n_opens))}
    if _slow_cf.calls[_slow_cf.calls.index("cf") + 1:][:2] != ["idle", "dd"] \
            or _slow_cf_records["drill_down_peak_rss_mb"].get("status") != STATUS_MEASURED:
        failures.append("exit run: the measurement after a timeout did not wait for the slot and get measured")
    # The server never goes idle: no analytics measurement runs, and each says it was not run.
    _stuck = _StubOps()
    _stuck.busy_server = True
    _stuck_records = {r["check"]: r for r in _evaluate_exit_run(_collect_exit_measurements(_stuck, n_opens, cap1, n_opens))}
    if [c for c in _stuck.calls if c not in ("idle", "fx")]:
        failures.append(f"exit run: a measurement ran although the slot never came free: {_stuck.calls}")
    for _c, _r in _stuck_records.items():
        if _c == "fixture_is_stress_fixture":
            continue
        if _r["passed"] or _r.get("status") != STATUS_ERROR or not _r.get("detail", "").startswith("not run"):
            failures.append(f"exit run: {_c} is not a failed 'error' record saying it was not run when the server stayed busy")
    if not partial_records["cumulative_flow_p95_ms"]["passed"] or not partial_records["over_cap_refused_cleanly"]["passed"]:
        failures.append("exit run: one failed measurement stopped the other checks")
    if _exit_output(partial, list(partial_records.values()), n_opens, 2, cap1, n_opens)["passed"]:
        failures.append("exit run: an artifact with a failed check said passed")
    broken.raises = ("conc",)
    if _evaluate_exit_run(_collect_exit_measurements(broken, n_opens, cap1, n_opens))[-1]["passed"]:
        failures.append("exit run: a failed concurrent scenario still passed the over-cap check")
    broken.raises = ("fx",)
    fx_failed = {r["check"]: r for r in _evaluate_exit_run(_collect_exit_measurements(broken, n_opens, cap1, n_opens))}
    if fx_failed["fixture_is_stress_fixture"]["passed"] or not fx_failed["cumulative_flow_p95_ms"]["passed"]:
        failures.append("exit run: an unreadable fixture did not fail its check alone")
    # Minimum sample guard on unread-count.
    few = {**good, "unread_samples": EXIT_MIN_UNREAD_SAMPLES - 1}
    few_unread = [r for r in _evaluate_exit_run(few) if r["check"] == "unread_count_p95_ms_under_load"][0]
    if few_unread["passed"]:
        failures.append("exit run: too few unread-count samples did not fail the bar")
    enough = {**good, "unread_samples": EXIT_MIN_UNREAD_SAMPLES}
    if not all(r["passed"] for r in _evaluate_exit_run(enough)):
        failures.append("exit run: the minimum number of unread-count samples did not pass")

    # The overview open's refusal (#2622): a 422 analytics_too_large on an over-cap board passes as an
    # expected refusal; every other way the open does not produce a figure still fails.
    _cap = EXIT_DEFAULT_MAX_MOVEMENTS
    _over_fx = {**stress, "movement_count": _cap + 1, "declared_max_movements": _cap}
    _under_fx = {**stress, "movement_count": _cap, "declared_max_movements": _cap}

    def _ov_records(exc, fx, **extra):
        run = {**good, "fixture": fx, **extra}
        if exc is not None:
            for _k in EXIT_OVERVIEW_CHECKS:
                run.pop(_k, None)  # a failed measurement stores no figure; the margin has no key of its own
            run["failures"] = {c: _failure(exc) for c in EXIT_OVERVIEW_CHECKS}
        return {r["check"]: r for r in _evaluate_exit_run(run)}

    class _OvResp:
        def __init__(self, status, code):
            self.status_code, self._code, self.url, self.reason = status, code, "https://x/metrics/overview/", "R"

        def json(self):
            return {"code": self._code}

    def _ov_exc(status, code):
        exc = requests.exceptions.HTTPError(str(status))
        exc.response = _OvResp(status, code)
        return exc

    for label, exc, fx, want_pass, want_status, want_flag in (
        ("422 analytics_too_large, board over the cap", _ov_exc(422, TOO_LARGE_CODE), _over_fx, True, STATUS_REFUSED, True),
        ("422 analytics_too_large, board at the cap", _ov_exc(422, TOO_LARGE_CODE), _under_fx, False, STATUS_REFUSED, False),
        ("422 analytics_too_large, movement count unread", _ov_exc(422, TOO_LARGE_CODE), dict(stress), False, STATUS_REFUSED, False),
        ("503 analytics_busy, board over the cap", _ov_exc(503, ANALYTICS_BUSY_CODE), _over_fx, False, STATUS_ERROR, None),
        # STATUS_REFUSED like the 422, but the request bound is not the movement cap (#2644).
        ("503 analytics_timeout, board over the cap", _ov_exc(503, ANALYTICS_TIMEOUT_CODE), _over_fx, False,
         STATUS_REFUSED, None),
        ("422 with another code, board over the cap", _ov_exc(422, "other"), _over_fx, False, STATUS_ERROR, None),
        ("500, board over the cap", _ov_exc(500, None), _over_fx, False, STATUS_ERROR, None),
        ("timeout, board over the cap", requests.exceptions.ReadTimeout("x"), _over_fx, False, STATUS_TIMEOUT, None),
        ("connection error, board over the cap", requests.exceptions.ConnectionError("x"), _over_fx, False, STATUS_ERROR, None),
    ):
        _recs = _ov_records(exc, fx)
        for _c in EXIT_OVERVIEW_CHECKS:
            _r = _recs[_c]
            if (_r["passed"], _r["status"], _r.get("expected_refusal"), _r["value"]) != (want_pass, want_status, want_flag, None):
                failures.append(f"overview refusal ({label}): {_c} gave {_r}")
        if want_pass and ("ANALYTICS_MAX_MOVEMENTS" not in _recs["overview_peak_rss_mb"]["detail"]
                          or not all(r["passed"] for r in _recs.values())):
            failures.append(f"overview refusal ({label}): the detail does not name the cap, or the run did not pass: {_recs}")
        if want_flag is None and any("refused by design" in _recs[c].get("detail", "") for c in EXIT_OVERVIEW_CHECKS):
            failures.append(f"overview refusal ({label}): the detail claims the cap refused it: {_recs}")
        # An unexpected 422's detail must not first claim over-cap and then deny it (or say it is unshown).
        if want_flag is False:
            _why = "was not read" if "unread" in label else "not over ANALYTICS_MAX_MOVEMENTS"
            for _c in EXIT_OVERVIEW_CHECKS:
                _d = _recs[_c]["detail"]
                if "is over the movement cap" in _d or "Unexpected refusal" not in _d or _why not in _d:
                    failures.append(f"overview refusal ({label}): {_c} detail contradicts itself or lacks the reason: {_d}")
        if not want_pass and all(r["passed"] for r in _recs.values()):
            failures.append(f"overview refusal ({label}): the run still said every bar was met")
    # The drill-down is never excused by a 422 (only the overview open and, since #2961, the cumulative flow).
    _dd_refused = {r["check"]: r for r in _evaluate_exit_run(
        {**good, "fixture": _over_fx, "failures": {"drill_down_peak_rss_mb": _failure(_ov_exc(422, TOO_LARGE_CODE))}})}
    if _dd_refused["drill_down_peak_rss_mb"]["passed"] or "expected_refusal" in _dd_refused["drill_down_peak_rss_mb"]:
        failures.append(f"overview refusal: a 422 on the drill-down on an over-cap board was excused: {_dd_refused}")
    # #2961: the whole-history cumulative flow reads the same over-cap load, so the same 422 passes as refused.
    for label, exc, fx, want_pass, want_flag in (
        ("422 analytics_too_large, over the cap", _ov_exc(422, TOO_LARGE_CODE), _over_fx, True, True),
        ("422 analytics_too_large, at the cap", _ov_exc(422, TOO_LARGE_CODE), _under_fx, False, False),
        ("422 analytics_too_large, count unread", _ov_exc(422, TOO_LARGE_CODE), dict(stress), False, False),
        ("422 with another code, over the cap", _ov_exc(422, "other"), _over_fx, False, None),
        ("503 analytics_busy, over the cap", _ov_exc(503, ANALYTICS_BUSY_CODE), _over_fx, False, None),
        ("503 analytics_timeout, over the cap", _ov_exc(503, ANALYTICS_TIMEOUT_CODE), _over_fx, False, None),
        ("500, over the cap", _ov_exc(500, None), _over_fx, False, None),
        ("timeout, over the cap", requests.exceptions.ReadTimeout("x"), _over_fx, False, None),
    ):
        _cf_run = {k: v for k, v in good.items() if k != "cumulative_flow_p95_ms"}  # a failed measurement stores no figure
        _cfr = {r["check"]: r for r in _evaluate_exit_run(
            {**_cf_run, "fixture": fx, "failures": {"cumulative_flow_p95_ms": _failure(exc)}})}
        _r = _cfr["cumulative_flow_p95_ms"]
        if (_r["passed"], _r.get("expected_refusal"), _r["value"]) != (want_pass, want_flag, None) \
                or (want_pass and "ANALYTICS_MAX_MOVEMENTS" not in _r["detail"]):
            failures.append(f"cumulative flow refusal ({label}): gave {_r}")
        if want_pass != all(r["passed"] for r in _cfr.values()):
            failures.append(f"cumulative flow refusal ({label}): the run's overall result is wrong")
    # A served cumulative flow on an over-cap board is still held to 3 s.
    for value, want_pass in ((EXIT_CUMULATIVE_FLOW_P95_MS - 1, True), (EXIT_CUMULATIVE_FLOW_P95_MS + 1, False)):
        _cfm = {r["check"]: r for r in _evaluate_exit_run({**good, "fixture": _over_fx, "cumulative_flow_p95_ms": value})}
        if _cfm["cumulative_flow_p95_ms"]["passed"] != want_pass or _cfm["cumulative_flow_p95_ms"]["status"] != STATUS_MEASURED:
            failures.append(f"cumulative flow measured: {value} ms gave {_cfm['cumulative_flow_p95_ms']}")
    # An overview open that was NOT refused is still held to 512 MB and 1 MB.
    for key, value, want_pass in (("overview_peak_rss_mb", 511, True), ("overview_peak_rss_mb", 513, False),
                                  ("overview_peak_rss_mb", CONTAINER_MEMORY_LIMIT_MB, False),
                                  ("overview_payload_bytes", EXIT_OVERVIEW_PAYLOAD_BYTES - 1, True),
                                  ("overview_payload_bytes", EXIT_OVERVIEW_PAYLOAD_BYTES, False)):
        _m_recs = _ov_records(None, _over_fx, **{key: value})
        if (_m_recs[key]["passed"], _m_recs[key]["status"], "expected_refusal" in _m_recs[key]) != (want_pass, STATUS_MEASURED, False):
            failures.append(f"overview measured on an over-cap board: {key}={value} gave {_m_recs[key]}")

    # Burst payload over 1 MB is not hidden by an expected refusal; an absent value passes (#2622).
    for label, extra, want in (("burst payload at the bar", {"overview_payload_bytes": EXIT_OVERVIEW_PAYLOAD_BYTES}, False),
                               ("burst payload under the bar", {"overview_payload_bytes": EXIT_OVERVIEW_PAYLOAD_BYTES - 1}, True),
                               ("no burst payload", {}, True)):
        _run = {**good, "fixture": _over_fx, **extra}
        if not extra:
            _run.pop("overview_payload_bytes")
        _run.pop("overview_peak_rss_mb")
        _run["failures"] = {c: _failure(_ov_exc(422, TOO_LARGE_CODE)) for c in EXIT_OVERVIEW_CHECKS}
        _pr = {r["check"]: r for r in _evaluate_exit_run(_run)}
        if _pr["overview_payload_bytes"]["passed"] is not want or not _pr["overview_peak_rss_mb"]["passed"]:
            failures.append(f"overview refusal ({label}): payload passed={_pr['overview_payload_bytes']['passed']}, want {want}")
        # A failing payload says why in its detail; a passing one does not claim an over-bar payload.
        _pd = _pr["overview_payload_bytes"]["detail"]
        _over_bar = f"at or over the {EXIT_OVERVIEW_PAYLOAD_BYTES}-byte bar"
        if (_over_bar in _pd) is want or "Expected refusal" not in _pd \
                or (not want and f"payload was {EXIT_OVERVIEW_PAYLOAD_BYTES} bytes" not in _pd):
            failures.append(f"overview refusal ({label}): the payload detail does not say why it passed or failed: {_pd}")

    # The margin bar (#2854) under an expected refusal: exactly half the server's margin passes, one
    # byte less fails and says why, though the same body is still under the 1 MiB bar.
    _edge = EXIT_OVERVIEW_PAYLOAD_BYTES - EXIT_OVERVIEW_PAYLOAD_MIN_MARGIN_BYTES
    for size, want in ((_edge, True), (_edge + 1, False)):
        _run = {**good, "fixture": _over_fx, "overview_payload_bytes": size,
                "failures": {c: _failure(_ov_exc(422, TOO_LARGE_CODE)) for c in EXIT_OVERVIEW_CHECKS}}
        _run.pop("overview_peak_rss_mb")
        _pr = {r["check"]: r for r in _evaluate_exit_run(_run)}
        _md = _pr["overview_payload_margin_bytes"]["detail"]
        if _pr["overview_payload_margin_bytes"]["passed"] is not want or not _pr["overview_payload_bytes"]["passed"] \
                or "Expected refusal" not in _md or (f"payload was {size} bytes" in _md) is want:
            failures.append(f"overview refusal (burst payload {size}): margin gave {_pr['overview_payload_margin_bytes']}")

    # The declared dict run_exit hands the ops carries the cap (#2622).
    _decl = _exit_declared(argparse.Namespace(fixture_scale=100, fixture_aged_generations=12, exit_max_movements=777))
    if _decl.get("declared_max_movements") != 777 or _decl.get("declared_scale") != 100:
        failures.append(f"exit run: _exit_declared gave {_decl}")

    # _failure (#2595): each way a measurement can fail names its own status.
    class _HttpResp:
        def __init__(self, status, code, url="https://x/m/"):
            self.status_code, self._code, self.url, self.reason = status, code, url, "R"

        def json(self):
            return {"code": self._code}

    def _http_exc(status, code):
        exc = requests.exceptions.HTTPError(str(status))
        exc.response = _HttpResp(status, code)
        return exc

    for label, exc, want in (
        ("422 analytics_too_large", _http_exc(422, TOO_LARGE_CODE), STATUS_REFUSED),
        ("503 analytics_busy on a single request", _http_exc(503, ANALYTICS_BUSY_CODE), STATUS_ERROR),
        ("503 analytics_timeout (the request bound, #2644)", _http_exc(503, ANALYTICS_TIMEOUT_CODE), STATUS_REFUSED),
        ("503 with no code", _http_exc(503, None), STATUS_ERROR),
        ("503 with another code", _http_exc(503, "other"), STATUS_ERROR),
        ("422 analytics_timeout (wrong status)", _http_exc(422, ANALYTICS_TIMEOUT_CODE), STATUS_ERROR),
        ("422 with another code", _http_exc(422, "other"), STATUS_ERROR),
        ("500", _http_exc(500, None), STATUS_ERROR),
        ("ReadTimeout", requests.exceptions.ReadTimeout("x"), STATUS_TIMEOUT),
        ("ConnectTimeout", requests.exceptions.ConnectTimeout("x"), STATUS_TIMEOUT),
        ("ConnectionError", requests.exceptions.ConnectionError("x"), STATUS_ERROR),
        ("server never idle", ExitServerNotIdle("x"), STATUS_ERROR),
    ):
        if _failure(exc)[0] != want:
            failures.append(f"exit run: _failure({label}) is {_failure(exc)[0]!r}, expected {want!r}")
    if "movement cap" not in _failure(_http_exc(422, TOO_LARGE_CODE))[1]:
        failures.append("exit run: a 422 analytics_too_large does not say it is the movement cap")
    if "ANALYTICS_MAX_SECONDS" not in _failure(_http_exc(503, ANALYTICS_TIMEOUT_CODE))[1]:
        failures.append("exit run: a 503 analytics_timeout does not say it is the request bound")
    # The timeout detail names the limit that applied (#2595): read vs connect, and a per-call value.
    _rt = _failure(requests.exceptions.ReadTimeout("x"))[1]
    _ct = _failure(requests.exceptions.ConnectTimeout("x"))[1]
    _ft = _failure(requests.exceptions.ReadTimeout("x"), EXIT_FIXTURE_TIMEOUT_SECONDS)[1]
    _bt = _failure(requests.exceptions.ReadTimeout("x"), EXIT_STALL_SECONDS)[1]
    if f"within the {EXIT_READ_TIMEOUT_SECONDS}s read timeout" not in _rt:
        failures.append(f"exit run: a ReadTimeout does not name the {EXIT_READ_TIMEOUT_SECONDS}s read timeout: {_rt}")
    if f"within the {EXIT_CONNECT_TIMEOUT_SECONDS}s connect timeout" not in _ct or "read timeout" in _ct:
        failures.append(f"exit run: a ConnectTimeout is not reported as a connect timeout: {_ct}")
    if f"within the {EXIT_FIXTURE_TIMEOUT_SECONDS}s read timeout" not in _ft \
            or f"{EXIT_READ_TIMEOUT_SECONDS}s" in _ft:
        failures.append(f"exit run: a fixture read timeout names the wrong limit: {_ft}")
    if f"within the {EXIT_STALL_SECONDS}s read timeout" not in _bt:
        failures.append(f"exit run: a burst timeout names the wrong limit: {_bt}")
    if "30s" not in _failure(requests.exceptions.ReadTimeout("x"), 30)[1]:
        failures.append("exit run: a bare-number timeout is not named as the read timeout")

    class _PResp:
        def __init__(self, status, body, retry_after=None):
            self.status_code, self._body, self.reason, self.url = status, body, "Reason", "https://h/probe"
            self.headers = {"Retry-After": retry_after} if retry_after else {}

        def json(self):
            if isinstance(self._body, Exception):
                raise self._body
            return self._body

    _pk, _pd = _probe_result(_PResp(200, ValueError("no body")))
    if _pk != "ok" or not isinstance(_pd, str) or "200" not in _pd or "https://h/probe" not in _pd:
        failures.append(f"exit run: probe of a 200 gave ({_pk!r}, {_pd!r}), not ('ok', a detail naming status and URL)")
    _pk, _pd = _probe_result(_PResp(503, {"code": ANALYTICS_BUSY_CODE, "detail": "x" * 500}, "2"))
    if _pk != "busy" or not isinstance(_pd, str) or ANALYTICS_BUSY_CODE not in _pd or "x" * EXIT_PROBE_DETAIL_CHARS not in _pd \
            or "x" * (EXIT_PROBE_DETAIL_CHARS + 1) in _pd:
        failures.append(f"exit run: probe of a 503 busy gave ({_pk!r}, {_pd!r})")
    _pk, _pd = _probe_result(_PResp(500, ValueError("not json")))
    if _pk != "unexpected" or not isinstance(_pd, str) or "500 Reason" not in _pd:
        failures.append(f"exit run: probe of a non-JSON 500 gave ({_pk!r}, {_pd!r}), not an unexpected answer with a detail")
    _pk, _pd = _probe_result(_PResp(422, {"code": TOO_LARGE_CODE}))
    if _pk != "too_large" or not isinstance(_pd, str):
        failures.append(f"exit run: probe of a 422 too large gave ({_pk!r}, {_pd!r})")
    _thr = EXIT_IDLE_CPU_QUIET_FRACTION * EXIT_IDLE_CPU_WINDOW_SECONDS
    for label, delta, want in (("no CPU used", 0.0, True), ("just under the threshold", _thr - 0.01, True),
                               ("exactly the threshold", _thr, False), ("just over", _thr + 0.01, False),
                               ("busy", EXIT_IDLE_CPU_WINDOW_SECONDS, False)):
        if _cpu_quiet(100.0, 100.0 + delta) is not want:
            failures.append(f"exit run: _cpu_quiet({label}) is not {want}")
    if not _failure(ExitServerNotIdle("x"))[1].startswith("not run"):
        failures.append("exit run: a measurement skipped for a busy server does not say it was not run")

    # _wait_for_analytics_slot (#2595), on a fake clock: no real sleeps. The fake probe is bounded,
    # so a wait that never ends (its budget check removed) turns the self-test red instead of hanging.
    class _ProbeRunaway(Exception):
        pass

    def _slot(answers, budget=10, poll=2, cap=1, quiet=None):
        now, slept, seq, calls = [0.0], [], list(answers), [0]

        def probe():
            calls[0] += 1
            if calls[0] > 1000:
                raise _ProbeRunaway(f"probed {calls[0] - 1} times without returning or raising")
            kind = seq.pop(0) if seq else "busy"
            if kind == "timeout":
                raise requests.exceptions.ReadTimeout("probe")
            return kind

        def sleep(sec):
            slept.append(sec)
            now[0] += sec

        try:
            return _wait_for_analytics_slot(probe, budget, poll, clock=lambda: now[0], sleep=sleep,
                                            cap=cap, quiet=quiet), slept
        except (ExitServerNotIdle, _ProbeRunaway) as exc:
            return exc, slept

    if _slot(["ok"]) != (0.0, []):
        failures.append(f"exit run idle wait: a free slot did not return at once: {_slot(['ok'])}")
    if _slot(["busy", "timeout", "busy", "ok"]) != (6.0, [2, 2, 2]):
        failures.append(f"exit run idle wait: busy, timeout, busy, ok gave {_slot(['busy', 'timeout', 'busy', 'ok'])}")
    if not math.isclose(_slot(["busy", "too_large"])[0], 2.0):
        failures.append("exit run idle wait: a too_large probe (admitted) did not count as a free slot")
    _never = _slot([], budget=10, poll=2)
    if not isinstance(_never[0], ExitServerNotIdle) or len(_never[1]) != 5 or "10s" not in str(_never[0]):
        failures.append(f"exit run idle wait: a slot busy past the budget did not fail after it: {_never}")
    if not isinstance(_slot(["unexpected"])[0], ExitServerNotIdle) or _slot(["unexpected"])[1]:
        failures.append("exit run idle wait: an unexpected probe answer did not fail at once")
    # An unexpected answer names what the probe got (status, code, URL, bounded detail), so a 404 or a
    # 500 from the probe board is diagnosable from the record alone.
    _probe_url = "https://x/api/v1/boards/7/metrics/wip-age/"
    _unexp = _slot([("unexpected", _probe_detail(404, "not_found", "Not Found", _probe_url, "No Board matches."))])[0]
    if not all(s in str(_unexp) for s in ("404", "not_found", _probe_url, "No Board matches.")):
        failures.append(f"exit run idle wait: an unexpected probe answer does not name its status, code and URL: {_unexp}")
    if _probe_detail(500, None, "Internal Server Error", _probe_url) != f"500 Internal Server Error from {_probe_url}":
        failures.append("exit run idle wait: a probe 500 with no JSON code is not described by its status and reason")
    if len(_probe_detail(400, "bad", "Bad Request", _probe_url, "x" * 5000)) > 300:
        failures.append("exit run idle wait: a probe's error detail is not bounded")
    # Above cap 1 an admitted probe proves only one free slot: the CPU check must also hold, and with
    # none wired the wait refuses (#1075).
    _quiet_seq = [False, False, True]
    _cap2 = _slot(["ok", "ok", "ok"], cap=2, quiet=lambda: _quiet_seq.pop(0))
    if _cap2 != (4.0, [2, 2]):
        failures.append(f"exit run idle wait: at cap 2 an admitted probe on a busy CPU counted as idle: {_cap2}")
    _cap2_never = _slot(["ok"] * 20, cap=2, quiet=lambda: False)
    if not isinstance(_cap2_never[0], ExitServerNotIdle) or "cap 2" not in str(_cap2_never[0]):
        failures.append(f"exit run idle wait: at cap 2 a CPU never quiet did not fail after the budget: {_cap2_never}")
    if not isinstance(_slot(["ok"], cap=2)[0], ExitServerNotIdle):
        failures.append("exit run idle wait: at cap 2 with no CPU check wired, an admitted probe passed")
    if _slot(["ok"], cap=1, quiet=lambda: False) != (0.0, []):
        failures.append("exit run idle wait: at cap 1 the admitted probe alone does not prove the slot free")
    if not math.isclose(_parse_proc_stat_cpu_seconds("1234 (python3 (x) y) S 1 2 3 4 5 6 7 8 9 10 250 150 0 0", 100),
                        4.0):
        failures.append("exit run: /proc/<pid>/stat utime + stime not read as CPU seconds")
    if EXIT_IDLE_PROBE_TIMEOUT[1] <= 8:
        failures.append("exit run: the idle probe's read timeout does not outlast the server's 8 s REST wait")
    if EXIT_READ_TIMEOUT_SECONDS <= 30:
        failures.append("exit run: the measured requests' read timeout is back at or under the first run's 30 s")

    # _ExitOps, the real ops: which endpoint each measurement requests, and which element of
    # peak_of's (result, peak RSS, RSS growth) it returns. Recording stubs, no network.
    requested = []

    class _RecResp:
        def __init__(self, url):
            self.url, self.content = url, b"x" * 4321

        def raise_for_status(self):
            pass

        def json(self):
            if self.url.endswith("/cards/archived/"):
                return {"count": 120, "results": []}
            if self.url.endswith("/movements/"):
                return {"count": 150001, "results": []}
            if "/movements/?offset=" in self.url:
                return {"count": 150001, "results": [{"moved_at": "2025-01-01T10:00:00Z"}]}
            if "/cumulative-flow/?date=" in self.url:
                return {"columns": [{"card_uids": ["a", "b"]}, {"card_uids": ["c"]}]}
            return {"cards": [{}] * 10, "swimlanes": [{}] * 3}

    timeouts_used = []

    class _RecSession:
        def get(self, url, timeout=None):
            requested.append(url)
            timeouts_used.append((url, timeout))
            return _RecResp(url)

    sample_calls = []

    def _rec_time(_session, url, iterations, warmup, timeout=None):
        requested.append(url)
        timeouts_used.append((url, timeout))
        sample_calls.append((url, iterations, warmup))
        return [float(iterations)]

    hwm_mb, growth_mb = 444.0, 7.0

    def _rec_peak(fn):
        return fn(), hwm_mb, growth_mb

    rec_ops = _ExitOps(_RecSession(), "https://x", 9, _rec_peak,
                       concurrent=lambda: (wired_burst, [1.0], [], 55),
                       alive=lambda: True, iterations=3, warmup=1,
                       declared={"declared_scale": 100}, time_requests=_rec_time, log=lambda _m: None)
    root9 = "https://x/api/v1/boards/9"

    def _one_call(label, fn, check_url):
        del requested[:]
        result = fn()
        if len(requested) != 1 or not check_url(requested[0]):
            failures.append(f"exit run ops: {label} requested {requested}")
        return result

    _one_call("cumulative_flow", rec_ops.cumulative_flow,
              lambda u: u == f"{root9}/metrics/cumulative-flow/")
    # Before fixture() read the history's start there is no day to ask for: refused, not guessed.
    try:
        rec_ops.drill_down()
        failures.append("exit run ops: drill_down ran with no history start read")
    except RuntimeError:
        pass
    rec_ops.history_start = "2025-01-01T10:00:00Z"
    del requested[:]
    dd = rec_ops.drill_down()
    day = _history_midpoint_day(rec_ops.history_start)
    if requested != [f"{root9}/metrics/cumulative-flow/?date={day}"] * 2 or dd != (hwm_mb, day, 3):
        failures.append(f"exit run ops: drill_down requested {requested} and returned {dd}")
    if rec_ops.memory.get("drill_down_peak_rss_mb") != {"start_rss_mb": 437.0, "rss_growth_mb": 7.0}:
        failures.append(f"exit run ops: drill_down did not record starting RSS and growth: {rec_ops.memory}")
    ov = _one_call("overview_open", rec_ops.overview_open,
                   lambda u: u.startswith(f"{root9}/metrics/overview/?"))
    ov_peak, ov_bytes = ov
    if not math.isclose(ov_peak, hwm_mb) or ov_bytes != 4321:
        failures.append(f"exit run ops: overview_open returned {ov}, not (peak RSS, payload bytes)")
    a365 = _one_call("analytics_365", rec_ops.analytics_365,
                     lambda u: u == f"{root9}/analytics/?days=365")
    a365_samples, a365_growth = a365
    if a365_samples != [float(EXIT_ANALYTICS_365_SAMPLES)] or not math.isclose(a365_growth, growth_mb):
        failures.append(f"exit run ops: analytics_365 returned {a365}, not (samples, RSS growth)")
    # One request, no warm-up: the stub above ignores its counts, so pin them from what it was handed.
    _365_calls = [(i, w) for u, i, w in sample_calls if u == f"{root9}/analytics/?days=365"]
    if _365_calls != [(1, 0)]:
        failures.append(f"exit run ops: analytics_365 sampled (iterations, warmup) {_365_calls}, not one request, no warm-up [(1, 0)]")
    _one_call("summary_probe", rec_ops.summary_probe, lambda u: u == f"{root9}/summary/")
    conc = rec_ops.concurrent()
    if not math.isclose(conc[4], hwm_mb) or conc[3] != 55:
        failures.append(f"exit run ops: concurrent returned peak {conc[4]}, payload {conc[3]}")
    _365_timeouts = {t for u, t in timeouts_used if u.endswith("/analytics/?days=365")}
    if _365_timeouts != {EXIT_ANALYTICS_365_TIMEOUT}:
        failures.append(f"exit run ops: analytics_365 used timeouts {_365_timeouts}, not {EXIT_ANALYTICS_365_TIMEOUT}")
    _measured_timeouts = {t for u, t in timeouts_used if not u.endswith("/analytics/?days=365")}
    if _measured_timeouts != {EXIT_REQUEST_TIMEOUT}:
        failures.append(f"exit run ops: measured requests used timeouts {_measured_timeouts}, not {EXIT_REQUEST_TIMEOUT}")
    if not isinstance(_raises(rec_ops.wait_idle), str):
        failures.append("exit run ops: wait_idle with no probe wired did not refuse")
    _wired_wait = _ExitOps(_RecSession(), "https://x", 9, _rec_peak, concurrent=None, alive=None, iterations=1,
                           warmup=0, wait_idle=lambda: 4.0).wait_idle()
    if not math.isclose(_wired_wait, 4.0):
        failures.append("exit run ops: wait_idle does not run the wired probe")
    del requested[:]
    fx = rec_ops.fixture()
    if sorted(requested) != sorted([f"{root9}/cards/archived/", f"{root9}/full/", f"{root9}/movements/",
                                    f"{root9}/movements/?offset=150000"]) \
            or (fx["active_cards"], fx["archived_cards"], fx.get("declared_scale"), fx.get("swimlane_count"),
                fx.get("movement_count"), fx.get("history_start")) != (10, 120, 100, 3, 150001, "2025-01-01T10:00:00Z"):
        failures.append(f"exit run ops: fixture() read {requested} -> {fx}")
    # Collected after fixture() ran: before it, no fixture read is in timeouts_used.
    _fixture_timeouts = {t for u, t in timeouts_used
                         if "/cards/archived/" in u or u.endswith("/full/") or u.endswith("/movements/")}
    if _fixture_timeouts != {EXIT_FIXTURE_TIMEOUT_SECONDS}:
        failures.append(f"exit run ops: fixture reads used timeouts {_fixture_timeouts}, not {EXIT_FIXTURE_TIMEOUT_SECONDS}")

    # A movements/ read that raises leaves movement_count None without failing the fixture read (#2622).
    class _NoMovesSession(_RecSession):
        def get(self, url, timeout=None):
            if url.endswith("/movements/"):
                raise requests.exceptions.ConnectionError("movements down")
            return super().get(url, timeout=timeout)

    _nm_fx = _ExitOps(_NoMovesSession(), "https://x", 9, _rec_peak, concurrent=None, alive=None, iterations=1,
                      warmup=0).fixture()
    if _nm_fx.get("movement_count", "absent") is not None or _nm_fx.get("active_cards") != 10:
        failures.append(f"exit run ops: a failing movements read gave {_nm_fx}")

    # #2878: the drill-down day comes from the history, and a drill-down listing nothing fails.
    _today = datetime(2026, 1, 11, tzinfo=timezone.utc).date()
    if _history_midpoint_day("2026-01-01T23:00:00Z", _today) != "2026-01-06" \
            or [_history_midpoint_day(v, _today) for v in (None, "", "soon")] != [None, None, None]:
        failures.append("exit run: the drill-down day is not the history's midpoint, or a bad input gave a day")
    if [_drill_down_cards(b) for b in ({"columns": [{"card_uids": []}]}, {}, None)] != [0, None, None]:
        failures.append("exit run: _drill_down_cards misread an empty or unreadable response")
    for _label, _cards in (("no cards", 0), ("an unread count", None), ("an absent count", "absent")):
        _in = {**good, "drill_down_cards": _cards}
        if _cards == "absent":
            del _in["drill_down_cards"]
        _rec = {r["check"]: r for r in _evaluate_exit_run(_in)}["drill_down_peak_rss_mb"]
        if _rec["passed"] or _rec["status"] != STATUS_ERROR or _rec["value"] != 400 or "listed" not in _rec["detail"]:
            failures.append(f"exit run: a drill-down with {_label} did not fail its check: {_rec}")
    _mem_recs = {r["check"]: r for r in _evaluate_exit_run(
        {**good, "memory": {"overview_peak_rss_mb": {"start_rss_mb": 300.0, "rss_growth_mb": 100.0}}})}
    if (_mem_recs["overview_peak_rss_mb"]["start_rss_mb"], _mem_recs["overview_peak_rss_mb"]["rss_growth_mb"],
            _mem_recs["concurrent_peak_rss_mb"]["start_rss_mb"]) != (300.0, 100.0, None):
        failures.append(f"exit run: starting RSS and growth are not beside the peak: {_mem_recs['overview_peak_rss_mb']}")
    _line = ("analytics.replay user_id=5 board_id=9 endpoint=metrics_overview movements=10 streamed=2 "
             "duration_ms=1234 outcome=ok")
    _want_req = [{"board_id": 9, "endpoint": "metrics_overview", "movements": 10, "streamed": 2,
                  "duration_ms": 1234, "outcome": "ok"}]
    import tempfile as _tempfile
    with _tempfile.TemporaryDirectory() as _tmp:
        _log_path = os.path.join(_tmp, "server.log")
        with open(_log_path, "w", encoding="utf-8") as fh:
            fh.write(_line.replace("1234", "9999") + "\n")  # before the burst: not counted

        def _burst_run():
            with open(_log_path, "a", encoding="utf-8") as fh:
                fh.write("noise\n" + _line + "\n")
            return wired_burst, [1.0], [], 55

        _loads = [{"loadavg_1m": 1.0, "cpu_ticks": (0, 0)}, {"loadavg_1m": 2.0, "cpu_ticks": (5, 10)}]
        _b_ops = _ExitOps(_RecSession(), "https://x", 9, _rec_peak, concurrent=_burst_run, alive=None,
                          iterations=1, warmup=0, server_log=_log_path, host_snapshot=lambda: _loads.pop(0))
        _b_ops.concurrent()
        _want_load = {"loadavg_1m_before": 1.0, "loadavg_1m_after": 2.0, "cpu_busy_fraction": 0.5}
        if _b_ops.burst != {"host_load": _want_load, "server_requests": _want_req}:
            failures.append(f"exit run ops: the burst recorded {_b_ops.burst}")
        _m_burst = _collect_exit_measurements(_StubOps(), n_opens, cap1, n_opens)
        _m_burst["burst"] = _b_ops.burst
        if _exit_output(_m_burst, [], n_opens, 2, cap1, n_opens)["burst"] != _b_ops.burst:
            failures.append("exit run: the artifact does not carry the burst's host load and server times")
    if _server_requests_since(None, _server_log_mark(None)) is not None \
            or _server_requests_since("/nonexistent", _server_log_mark("/nonexistent")) is not None:
        failures.append("exit run: a missing server log was not recorded as null")

    # The scale-100 summary probe (#2430): measured / refused / timeout / error / not-applicable,
    # and only measured passes; it never moves the run's own pass/fail and never runs on a small fixture.
    big = {**stress, "swimlane_count": EXIT_MIN_SWIMLANES}
    _sp_ops = _StubOps()
    _sp_ops.fixture = lambda: _sp_ops._go("fx", dict(big))
    _sp_m = _collect_exit_measurements(_sp_ops, n_opens, cap1, n_opens)
    if _sp_ops.calls[-2:] != ["idle", "sum"]:
        failures.append(f"summary probe: on the scale-100 fixture it did not run last, after an idle wait: {_sp_ops.calls}")
    _sp = _evaluate_summary_probe(_sp_m)
    if (_sp["status"], _sp["value"], _sp["passed"]) != (STATUS_MEASURED, 40.0, True):
        failures.append(f"summary probe: a measured run gave {_sp}")
    _small_ops = _StubOps()
    _small_m = _collect_exit_measurements(_small_ops, n_opens, cap1, n_opens)
    _small = _evaluate_summary_probe(_small_m)
    if "sum" in _small_ops.calls or (_small["status"], _small["value"], _small["passed"]) != (STATUS_NOT_APPLICABLE, None, False):
        failures.append(f"summary probe: the small fixture ran it or did not report not-applicable: {_small}, {_small_ops.calls}")
    for _label, _fx in (("one card short", {**big, "active_cards": EXIT_MIN_ACTIVE_CARDS - 1}),
                        ("one swimlane short", {**big, "swimlane_count": EXIT_MIN_SWIMLANES - 1}),
                        ("no swimlane count", dict(stress)), ("unreadable", {"active_cards": None}), ("absent", None)):
        if _summary_probe_applies(_fx)[0] or _evaluate_summary_probe({"fixture": _fx})["passed"]:
            failures.append(f"summary probe ({_label}): applied or passed on a fixture below the scale-100 shape")
    if _summary_probe_applies(big)[0] is not True:
        failures.append("summary probe: the scale-100 shape does not apply")
    for _raises_kw, _want_status in (("sum", STATUS_REFUSED), ):
        _r_ops = _StubOps()
        _r_ops.fixture = lambda: _r_ops._go("fx", dict(big))
        _r_ops.raises = (_raises_kw,)
        _r = _evaluate_summary_probe(_collect_exit_measurements(_r_ops, n_opens, cap1, n_opens))
        if (_r["status"], _r["value"], _r["passed"]) != (_want_status, None, False):
            failures.append(f"summary probe: a refused request gave {_r}")
    _t_ops = _StubOps()
    _t_ops.fixture = lambda: _t_ops._go("fx", dict(big))
    _t_ops.timeouts = ("sum",)
    _t = _evaluate_summary_probe(_collect_exit_measurements(_t_ops, n_opens, cap1, n_opens))
    if (_t["status"], _t["value"], _t["passed"]) != (STATUS_TIMEOUT, None, False):
        failures.append(f"summary probe: a timed-out request gave {_t}")
    if _evaluate_summary_probe({"fixture": big})["status"] != STATUS_ERROR:
        failures.append("summary probe: an applicable fixture with no figure and no reason is not an error")
    _sp_out = _exit_output(_sp_m, _evaluate_exit_run(_sp_m), n_opens, 2, cap1, n_opens)
    if [p["status"] for p in _sp_out["probes"]] != [STATUS_MEASURED] or _sp_out["passed"] != all(
            r["passed"] for r in _sp_out["checks"]):
        failures.append("summary probe: it is missing from the artifact's probes or it moved the run's pass/fail")
    if _exit_output(_small_m, _evaluate_exit_run(_small_m), n_opens, 2, cap1, n_opens)["probes"][0]["status"] \
            != STATUS_NOT_APPLICABLE:
        failures.append("summary probe: the artifact does not say not-applicable on a small fixture")

    # --- Re-measure on breach (#2726): a p95 breach fails only if it breaches twice;
    # peak RSS is never re-measured. Checked against the real rule AND two plausible
    # mutants, which must each turn these checks red.
    def _decider_failures(decide):
        out = []
        first = "flow_dwell: p95=900.0ms exceeds budget 600ms"
        second = "flow_dwell: p95=800.0ms exceeds budget 600ms"
        mem = "flow_dwell: peak RSS 600MB exceeds budget 500MB"

        def _stub(answers):
            calls = []

            def _rm(name):
                calls.append(name)
                return answers.get(name)
            return _rm, calls

        _rm, _calls = _stub({})  # (a) breach, then within budget on re-measure
        _v, _rec = decide({"flow_dwell": first}, [], _rm)
        if _v or _rec != ["flow_dwell"] or _calls != ["flow_dwell"]:
            out.append(f"breach then pass must re-measure once, not fail, and be recovered: {_v}, {_rec}, {_calls}")
        _rm, _calls = _stub({"flow_dwell": second})  # (b) breach on both passes
        _v, _rec = decide({"flow_dwell": first}, [], _rm)
        if len(_v) != 1 or "900.0" not in _v[0] or "800.0" not in _v[0] or _rec:
            out.append(f"breach on both passes must fail, naming both p95s: {_v}, {_rec}")
        _rm, _calls = _stub({})  # (c) nothing breached
        if decide({}, [], _rm) != ([], []) or _calls:
            out.append(f"nothing breached must re-measure nothing: calls={_calls}")
        _rm, _calls = _stub({})  # (d) a memory violation alone
        _v, _rec = decide({}, [mem], _rm)
        if _v != [mem] or _calls or _rec:
            out.append(f"a memory violation must never be re-measured and must still fail: {_v}, {_calls}")
        _rm, _calls = _stub({"b": "b: p95=9ms exceeds budget 5ms"})  # mixed: order and counts
        _v, _rec = decide({"a": "a: p95=9ms exceeds budget 5ms", "b": "b: p95=8ms exceeds budget 5ms"}, [mem], _rm)
        if _calls != ["a", "b"] or _rec != ["a"] or len(_v) != 2 or _v[0] != mem:
            out.append(f"mixed breaches: re-measure each p95 breach once, keep memory: {_v}, {_rec}, {_calls}")
        return out

    for _f in _decider_failures(_decide_breaches):
        failures.append(f"_decide_breaches: {_f}")

    def _mut_first_pass_fails(p95_first, memory_violations, remeasure):
        return list(memory_violations) + list(p95_first.values()), []

    def _mut_remeasures_memory(p95_first, memory_violations, remeasure):
        v, rec = _decide_breaches(p95_first, [], remeasure)
        return [m for m in memory_violations if remeasure(m.split(":")[0])] + v, rec

    for _label, _mut in (("failing on a first-pass breach alone", _mut_first_pass_fails),
                         ("re-measuring peak RSS", _mut_remeasures_memory)):
        if not _decider_failures(_mut):
            failures.append(f"re-measure self-test is blind to the mutant {_label!r} (#2726)")

    for _f in _quiet_remeasure_failures():
        failures.append(f"quiet-host re-measure: {_f}")
    class _NoWait(_QuietHost):
        def wait(self):
            return 0

    class _PerCallBudget(_QuietHost):
        def wait(self):
            self.waited = 0
            return super().wait()

    for _label, _kwargs in (
            ("never retrying a contended breach", {"contended": lambda host_load: False}),
            ("retrying a quiet breach", {"contended": lambda host_load: True}),
            ("ignoring the share-link throttle", {"attempts_for": lambda n, i, w: MAX_REMEASURE_ATTEMPTS}),
            ("not waiting", {"host": _NoWait}),
            ("a wait budget per scenario wait", {"host": _PerCallBudget})):
        if not _quiet_remeasure_failures(**_kwargs):
            failures.append(f"quiet-host re-measure self-test is blind to the mutant {_label!r}")
    # The real second pass with stub samplers: recovered, breached and error (#2726).
    def _no_proc():
        return _QuietHost(snapshot=lambda: {"loadavg_1m": None, "cpu_ticks": None})

    _budgets = {n: {"budget_p95_ms": 600} for n in ("ok", "over", "err")}

    def _raises():
        raise requests.RequestException("read timed out")

    _samplers = {n: (fn, 5, 1) for n, fn in
                 (("ok", lambda: [500.0] * 5), ("over", lambda: [800.0] * 5), ("err", _raises))}
    _results = {n: {"p95_ms": 900.0, "within_budget": False} for n in _budgets}
    _writes = []
    with contextlib.redirect_stdout(io.StringIO()):
        _v, _rec = _second_pass({n: f"{n}: p95=900.0ms exceeds budget 600ms" for n in _budgets},
                                [], _samplers, _results, _budgets, _writes.append, _no_proc())
    for _n, _outcome in (("ok", "recovered"), ("over", "breached"), ("err", "error")):
        _r = _results[_n]
        if (_r.get("p95_ms"), _r.get("within_budget")) != (900.0, False):
            failures.append(f"re-measure overwrote the first-pass figures of {_n!r}: {_r}")
        if _r.get("remeasure_outcome") != _outcome or _r.get("remeasured") is not True:
            failures.append(f"re-measure of {_n!r} must be {_outcome!r}: {_r}")
    if _rec != ["ok"] or len(_v) != 2 or not any("re-measure failed: read timed out" in x for x in _v):
        failures.append(f"a breached and a failed re-measure must both fail the job: {_v}, {_rec}")
    if [w.get("complete") for w in _writes] != [False, True] or _writes[-1].get("breached_both") != ["over", "err"]:
        failures.append(f"second pass must write a partial then a complete artifact: {_writes}")
    # The first-pass gate feeding the real second pass: a stub that breaches both
    # budgets every time must still fail the run, on latency and on memory.
    _gb = {"slow": {"budget_p95_ms": 600, "budget_peak_rss_mb": 500}}
    _p95v, _memv, _smp, _pend = {}, [], {}, []
    _sampler = (lambda: [900.0] * 5, 5, 1)
    _entry, _p95 = _timed(_sampler[0])
    _entry["peak_rss_mb"] = 600.0
    _gate_scenario("slow", _sampler, _entry, _p95, _gb, _p95v, _memv, _smp, _pend)
    if _smp != {"slow": _sampler} or list(_p95v) != ["slow"] or len(_memv) != 1 or _pend:
        failures.append(f"_gate_scenario must record sampler and both breaches: {_smp}, {_p95v}, {_memv}, {_pend}")
    else:
        with contextlib.redirect_stdout(io.StringIO()):
            _v, _rec = _second_pass(_p95v, _memv, _smp, {"slow": _entry}, _gb, lambda record: None,
                                    _no_proc())
        if len(_v) != 2 or "peak RSS" not in _v[0] or "re-measure" not in _v[1] or _rec:
            failures.append(f"a breach on both passes plus a memory breach must fail the run: {_v}, {_rec}")

    # #2008: a WebSocket failure warns while the budget is pending and fails once it is set;
    # a set budget's breach is re-measured (the second pass has already run by then).
    def _ws_case(entry, sample):
        _res, _viol, _smps, _recs, _err = {}, {}, {}, [], io.StringIO()

        def _measure(name, fn, iterations, warmup):
            ms, p95 = _timed(fn)
            _gate_scenario(name, (fn, iterations, warmup), ms, p95, {name: entry}, _viol, [], _smps, [])
            _res[name] = ms

        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(_err):
            _out = _ws_pass(_measure, {"ws": sample}, 5, 1, {"ws": entry}, _viol, _smps, _res,
                            _remeasure_summary({}, []), _recs.append, _no_proc())
        return _out, _res["ws"], _recs, _err.getvalue()

    def _ws_dies():
        raise OSError("socket closed")

    _out, _res, _recs, _err = _ws_case({"budget_p95_ms": None, "pending_budget": "#2008"}, _ws_dies)
    if _out or _res != {"error": "socket closed", "budget_pending": "#2008"} or "WARNING" not in _err \
            or len(_recs) != 1:
        failures.append(f"a pending WebSocket failure must warn and be recorded, not fail: {_out}, {_res}, {_err!r}")
    _out, _res, _recs, _err = _ws_case({"budget_p95_ms": 600}, _ws_dies)
    if _out != ["ws: failed: socket closed"] or _res != {"error": "socket closed"} or len(_recs) != 1:
        failures.append(f"a budgeted WebSocket failure must fail the job: {_out}, {_res}")
    _out, _res, _recs, _err = _ws_case({"budget_p95_ms": 600}, lambda: [900.0] * 5)
    if len(_out) != 1 or _recs[-1].get("breached_both") != ["ws"] or _recs[-1].get("remeasured") != ["ws"]:
        failures.append(f"a budgeted WebSocket breach must be re-measured and fail the job: {_out}, {_recs}")
    _passes = iter([[900.0] * 5, [100.0] * 5])
    _out, _res, _recs, _err = _ws_case({"budget_p95_ms": 600}, lambda: next(_passes))
    if _out or _recs[-1].get("recovered") != ["ws"] or _recs[-1].get("breached_both") != [] \
            or _recs[-1].get("remeasured") != ["ws"]:
        failures.append(f"a WebSocket breach then pass must be recovered only, not fail: {_out}, {_recs}")

    def _ws_no_ticket():
        raise KeyError("ticket")

    _out, _res, _recs, _err = _ws_case({"budget_p95_ms": None, "pending_budget": "#2008"}, _ws_no_ticket)
    if _out or _res != {"error": "'ticket'", "budget_pending": "#2008"} or "WARNING" not in _err:
        failures.append(f"a pending WebSocket KeyError must warn, not escape: {_out}, {_res}, {_err!r}")

    # run() itself needs a live server, so its wiring is checked on its syntax tree.
    _nodes = list(ast.walk(ast.parse(inspect.getsource(_run_measurements))))
    _state = ["p95_violations", "memory_violations", "samplers"]

    def _args_of(call):
        return [a.id for a in call.args if isinstance(a, ast.Name)]

    def _calls_to(func):
        return [n for n in _nodes if isinstance(n, ast.Call) and getattr(n.func, "id", None) == func]

    if not any(set(_state) <= set(_args_of(c)) for c in _calls_to("_gate_scenario")):
        failures.append(f"run() must gate each scenario into {_state} via _gate_scenario")
    _decisions = [n for n in _nodes if isinstance(n, ast.Assign) and n.value in _calls_to("_second_pass")]
    if (len(_decisions) != 1 or _args_of(_decisions[0].value)[:3] != _state
            or ast.unparse(_decisions[0].targets[0]).strip("()") != "violations, recovered"):
        failures.append(f"run() must assign violations, recovered = _second_pass({', '.join(_state)}, ...)")
    _ws_calls = [n for n in _nodes if isinstance(n, ast.Call) and ast.unparse(n.func) == "violations.extend"
                 and n.args and n.args[0] in _calls_to("_ws_pass")]
    if len(_ws_calls) != 1 or not _decisions or _ws_calls[0].lineno <= _decisions[0].lineno:
        failures.append("run() must extend violations with _ws_pass after _second_pass (#2008)")
    _gates = [ast.unparse(c.args[-1]) for f in ("_second_pass", "_ws_pass") for c in _calls_to(f)]
    if len(_calls_to("_QuietHost")) != 1 or _gates != ["quiet_host", "quiet_host"]:
        failures.append(f"run() must share one _QuietHost between _second_pass and _ws_pass: {_gates}")
    if [ast.unparse(c.args[1]) for c in _calls_to("_recovered_warning_lines")] != ["ws_record['recovered']"]:
        failures.append("run() must warn from ws_record['recovered'], which holds the WebSocket recoveries (#2008)")
    _stores = [n.id for n in _nodes if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store)]
    if any(_stores.count(name) != 1 for name in _state + ["violations"]):
        failures.append(f"run() must bind each of {_state} and violations exactly once")
    if not any(isinstance(n, ast.If) and ast.unparse(n.test) == "violations"
               and any(ast.unparse(b) == "return 1" for b in n.body) for n in _nodes):
        failures.append("run() must return 1 when the second pass leaves violations")

    _summary = _remeasure_summary({"a": "x", "b": "y"}, ["a"])
    if _summary != {"remeasured": ["a", "b"], "recovered": ["a"], "breached_both": ["b"]}:
        failures.append(f"_remeasure_summary gave {_summary}")
    if _remeasure_summary({}, []) != {"remeasured": [], "recovered": [], "breached_both": []}:
        failures.append("_remeasure_summary must be empty, not absent, when nothing breached")
    _hl1 = {"loadavg_1m_before": 6.5, "loadavg_1m_after": 7.25, "cpu_busy_fraction": 0.93}
    _hl2 = {"loadavg_1m_before": 1.0, "loadavg_1m_after": 1.5, "cpu_busy_fraction": 0.2}
    _warn = _recovered_warning_lines(
        {"flow_dwell": {"budget_p95_ms": 600, "p95_ms": 900.0, "host_load": _hl1,
                        "remeasure": {"p95_ms": 500.0, "host_load": _hl2}}}, ["flow_dwell"])
    _warn_text = "\n".join(_warn)
    if (len(_warn) != 2 or "WARNING" not in _warn[0] or "host contention suspected" not in _warn[0]
            or not all(s in _warn_text for s in ("900.0", "500.0", "6.50->7.25", "93%", "1.00->1.50", "20%"))):
        failures.append(f"recovered WARNING must show both p95s and both host loads: {_warn}")
    if _recovered_warning_lines({}, []):
        failures.append("no recovered scenario must print no WARNING block")

    # (e) host load: None-safe without /proc, exact against a fake one, iowait not busy.
    with tempfile.TemporaryDirectory() as _hp:
        _absent = _host_load_snapshot(os.path.join(_hp, "no-proc"))
        _none = _host_load_between(_absent, _absent)
        if _absent != {"loadavg_1m": None, "cpu_ticks": None} or set(_none.values()) != {None} \
                or "n/a" not in _format_host_load(_none):
            failures.append(f"host load with no /proc must be all None and print n/a: {_absent}, {_none}")

        def _write_proc(loadavg, cpu_line):
            for _n, _t in (("loadavg", loadavg), ("stat", f"{cpu_line}\ncpu0 1 2 3 4 5 6 7 8 0 0\nintr 1\n")):
                with open(os.path.join(_hp, _n), "w", encoding="utf-8") as fh:
                    fh.write(_t)
            return _host_load_snapshot(_hp)
        # before: busy 150 of 1000; after: busy 950 of 2000, with iowait 50 -> 150.
        _b = _write_proc("1.50 1.20 1.00 2/300 1234\n", "cpu  100 0 50 800 50 0 0 0 0 0")
        _a = _write_proc("3.25 1.60 1.10 9/310 1240\n", "cpu  700 0 250 900 150 0 0 0 0 0")
        _hl = _host_load_between(_b, _a)
        if _hl != {"loadavg_1m_before": 1.5, "loadavg_1m_after": 3.25, "cpu_busy_fraction": 0.8}:
            failures.append(f"host load from a fake /proc: {_hl}, expected load 1.5->3.25 and cpu 0.8 "
                            "(iowait is not busy)")
        if _host_load_between(_b, _b)["cpu_busy_fraction"] is not None:
            failures.append("host load with no elapsed CPU ticks must be None, not a division by zero")
    for _bad in ("", "x y z", None):
        if _parse_loadavg_1m(_bad) is not None:
            failures.append(f"_parse_loadavg_1m({_bad!r}) must be None")
    for _bad in ("", "intr 1 2 3", "cpu a b c d e", "cpu 1 2 3", None):
        if _parse_host_cpu_ticks(_bad) is not None:
            failures.append(f"_parse_host_cpu_ticks({_bad!r}) must be None")

    # #2881: the analytics process route. Only the gated analytics paths move, query kept; the
    # unread-count the bar times, full/, movements/ and metrics/parents/ stay on the main process.
    _routed = {
        "http://main/api/v1/boards/7/metrics/overview/?days=90&limit=300":
            "http://ana:8001/api/v1/boards/7/metrics/overview/?days=90&limit=300",
        "http://main/api/v1/boards/7/summary/": "http://ana:8001/api/v1/boards/7/summary/",
        "http://main/api/v1/boards/7/analytics/?days=365": "http://ana:8001/api/v1/boards/7/analytics/?days=365",
        "http://main/api/v1/boards/7/metrics/cumulative-flow/?date=2025-01-02":
            "http://ana:8001/api/v1/boards/7/metrics/cumulative-flow/?date=2025-01-02",
        "http://main/api/v1/boards/7/metrics/wip-age/": "http://ana:8001/api/v1/boards/7/metrics/wip-age/",
    }
    for _src, _want in _routed.items():
        if _route_analytics(_src, "http://ana:8001/") != _want:
            failures.append(f"_route_analytics must send {_src} to the analytics process: {_route_analytics(_src, 'http://ana:8001/')}")
        if _route_analytics(_src, None) != _src:
            failures.append(f"_route_analytics without an analytics URL must leave {_src} unchanged")
    for _stay in ("http://main/api/v1/notifications/unread-count/", "http://main/api/v1/boards/7/full/",
                  "http://main/api/v1/boards/7/movements/?offset=3", "http://main/api/v1/boards/7/metrics/parents/",
                  "http://main/api/v1/boards/7/metrics/overview", "http://main/api/v1/boards/x/summary/",
                  "http://main/api/v1/auth/user/", "http://main/api/health/liveness/"):
        if _route_analytics(_stay, "http://ana:8001") != _stay:
            failures.append(f"_route_analytics must keep {_stay} on the main process")
    _all_overview = [_route_analytics(u, "http://ana:8001") for u in _overview_urls("http://main", 7)]
    if not all(u.startswith("http://ana:8001/") for u in _all_overview):
        failures.append(f"every overview fan-out URL is an analytics route: {_all_overview}")
    _rs = _RoutingSession("http://ana:8001")
    _prepared = []
    _rs.send = lambda req, **kw: _prepared.append(req.url)
    _rs.get("http://main/api/v1/boards/7/summary/")
    _rs.get("http://main/api/v1/notifications/unread-count/")
    if _prepared != ["http://ana:8001/api/v1/boards/7/summary/", "http://main/api/v1/notifications/unread-count/"]:
        failures.append(f"_RoutingSession must route analytics paths only: {_prepared}")
    _rs.close()
    _decl_split = _exit_declared(argparse.Namespace(fixture_scale=1, fixture_aged_generations=1, exit_max_movements=1,
                                                    analytics_base_url="http://ana:8001"))
    if _decl_split.get("analytics_process") is not True or \
            _exit_declared(argparse.Namespace(fixture_scale=1, fixture_aged_generations=1,
                                              exit_max_movements=1)).get("analytics_process") is not False:
        failures.append("_exit_declared must record whether a second analytics process served the run")

    if failures:
        print("SELF-TEST FAILED:", file=sys.stderr)
        for f in failures:
            print(f"  - {f}", file=sys.stderr)
        return 1
    print("SELF-TEST OK: percentile calculation and budget comparison both fire correctly.")
    return 0


def _evaluate_budget(name, p95, budgets):
    """Return (budget_ms, within_budget, violation_msg) for one scenario.

    A scenario with no baseline entry, or a null budget (see _pending_budget), is
    measure-only: budget_ms is None and it can never produce a violation. The
    self-test requires every scenario to have a budget or an explicit pending
    reference, so measure-only is never silent.
    """
    budget_ms = budgets.get(name, {}).get("budget_p95_ms")
    if budget_ms is None:
        return None, None, None
    within = _check_budget(p95, budget_ms)
    msg = None if within else f"{name}: p95={p95:.1f}ms exceeds budget {budget_ms}ms"
    return budget_ms, within, msg


def _movements_deep_offset(total_count, page_size=50):
    """A page-aligned offset about three quarters into the board's history (#2237).

    A fixed offset would drift from "deep" as the fixture changes, or run past the
    end and measure an empty page, so it is derived from the count the first page
    reports.
    """
    if not isinstance(total_count, int) or total_count <= page_size:
        return 0
    return (total_count * 3 // 4) // page_size * page_size


def _endpoints(base_url, board_id, sample_card_id, movements_deep_offset=0, moved_after=None):
    """The measured scenarios, name -> URL.

    ``board_list`` (#1723) is budgeted in the baseline file (#1767). run() treats
    a scenario with no budget as measure-only (recorded, never a violation); the
    self-test requires every scenario here to have a budget or an explicit
    pending_budget issue reference (#1810).
    """
    return {
        "board_list": f"{base_url}/api/v1/boards/",
        "board_full": f"{base_url}/api/v1/boards/{board_id}/full/",
        "card_search": f"{base_url}/api/v1/cards/?search=the",
        # Same URL, different viewer: run as demo3 (see run()), who can access
        # ~200 boards, so the card SELECT gets the scan-and-sort plan (#1810).
        "card_search_multi_board": f"{base_url}/api/v1/cards/?search=the",
        "card_timeline": f"{base_url}/api/v1/boards/{board_id}/cards/{sample_card_id}/timeline/",
        # The card sheet requests the timeline with counts on every open and on every
        # card.version change (#967), so the extra COUNT queries need their own budget.
        "card_timeline_counts": (
            f"{base_url}/api/v1/boards/{board_id}/cards/{sample_card_id}/timeline/?include_counts=true"
        ),
        # Board History: first page, a deep offset, and a date-filtered page. #1961
        # removed the window count and turned the date filter into a datetime range;
        # query counts stay at 2 either way, so only latency can see a regression.
        "board_movements": f"{base_url}/api/v1/boards/{board_id}/movements/",
        "board_movements_deep": (
            f"{base_url}/api/v1/boards/{board_id}/movements/?offset={movements_deep_offset}"
        ),
        "board_movements_dated": (
            f"{base_url}/api/v1/boards/{board_id}/movements/?moved_after={moved_after or '1970-01-01'}"
        ),
        # Page queries that dropped their Window(Count) total for a plain page
        # plus a bare COUNT when the page is full (#2239).
        "card_list": f"{base_url}/api/v1/boards/{board_id}/cards/",
        "cards_archived": f"{base_url}/api/v1/boards/{board_id}/cards/archived/",
        "notifications_list": f"{base_url}/api/v1/notifications/",
        "notifications_unread": f"{base_url}/api/v1/notifications/unread-count/",
        # Both replay movement history since #448: summary for the cards completed
        # in 30 days, analytics for the cards relevant to its window.
        "board_summary": f"{base_url}/api/v1/boards/{board_id}/summary/",
        "board_analytics": f"{base_url}/api/v1/boards/{board_id}/analytics/",
        # The flow metrics replay the whole board's movement history (#448).
        "flow_cycle_time": f"{base_url}/api/v1/boards/{board_id}/metrics/cycle-time/",
        "flow_throughput": f"{base_url}/api/v1/boards/{board_id}/metrics/throughput/",
        "flow_cumulative_flow": f"{base_url}/api/v1/boards/{board_id}/metrics/cumulative-flow/",
        "flow_wip_age": f"{base_url}/api/v1/boards/{board_id}/metrics/wip-age/",
        "flow_dwell": f"{base_url}/api/v1/boards/{board_id}/metrics/dwell/",
        "flow_blocked": f"{base_url}/api/v1/boards/{board_id}/metrics/blocked/",
        "flow_attention": f"{base_url}/api/v1/boards/{board_id}/metrics/attention/",
        "flow_swimlanes": f"{base_url}/api/v1/boards/{board_id}/metrics/swimlanes/",
        # The one request the overview makes for its seven flow charts (#2426), as it sends it.
        "flow_overview": f"{base_url}/api/v1/boards/{board_id}/metrics/overview/?{_OVERVIEW_QUERY}",
    }


def _find_board(session, base_url, board_name):
    r = session.get(f"{base_url}/api/v1/boards/", timeout=15)
    r.raise_for_status()
    body = r.json()
    boards = body["results"] if isinstance(body, dict) and "results" in body else body
    for board in boards:
        if board.get("name") == board_name:
            return board
    raise RuntimeError(
        f"No board named '{board_name}' is visible to this token. "
        "Run `manage.py seed_demo_data --force --scale N` first."
    )


def _require_checks_token(path):
    """Required, so a run cannot pass by silently not measuring my_checks (#3503)."""
    if not path:
        raise RuntimeError(
            "--checks-token-file is required: my_checks is measured as loadtest_checks (#3503)."
        )


def _require_multi_board_session(sessions):
    """Raise unless the multi-board viewer's session is configured (#1810).

    Pure so --self-test can prove the guard fires without a server.
    """
    if "card_search_multi_board" not in sessions:
        raise RuntimeError(
            "--multi-board-token-file is required: card_search_multi_board must be "
            "measured as the multi-board user demo3 (#1810)"
        )


def _check_multi_board_count(count, minimum):
    """Raise if the multi-board user can access fewer than *minimum* boards.

    A seed that silently shrinks (or omits --extra-boards) would otherwise
    produce a valid-looking one-board number for the many-board scenario.
    """
    if count < minimum:
        raise RuntimeError(
            f"The multi-board user can access {count} boards, fewer than "
            f"--min-multi-boards={minimum}. Seed with "
            "`manage.py seed_demo_data --force --scale N --extra-boards M` (#1810)."
        )


def _boards_in_page(body):
    """Total boards a /boards/ response says exist for the user.

    The list uses OffsetCountPagination: {count, offset, page_size, results}, with
    no ``next`` link, so walking ``next`` stops after page 1 (50 boards) however
    many the user can access. ``count`` is the whole-queryset total. A bare list
    (unpaginated) is its own total.
    """
    if isinstance(body, dict) and "count" in body:
        return body["count"]
    if isinstance(body, dict):
        return len(body["results"])
    return len(body)


def _home_board_ids(session, base_url):
    """Ids of the first HOME_COUNTS_MAX_IDS boards *session*'s user can see (#3186)."""
    r = session.get(f"{base_url}/api/v1/boards/?page_size={HOME_COUNTS_MAX_IDS}", timeout=30)
    r.raise_for_status()
    body = r.json()
    rows = body["results"] if isinstance(body, dict) else body
    return [row["id"] for row in rows][:HOME_COUNTS_MAX_IDS]


def _home_counts_endpoints(base_url, board_ids):
    """The Home counts scenario for *board_ids* (#3186); raises on an empty list (it would be a 400)."""
    ids = list(board_ids)[:HOME_COUNTS_MAX_IDS]
    if not ids:
        raise RuntimeError("home_attention_counts needs at least one board id (#3186)")
    return {"home_attention_counts": f"{base_url}/api/v1/boards/attention-counts/?ids={','.join(map(str, ids))}"}


def _my_cards_endpoints(base_url):
    """The Home "My cards" scenario (#3192)."""
    return {"my_cards": f"{base_url}/api/v1/cards/mine/"}


def _check_my_cards_body(body, minimum):
    """Raise unless a ``cards/mine/`` page counts at least *minimum* cards (#3192).

    A seed without --assign-extra-board-cards answers an almost empty list, and its p95 would say
    nothing about the sort over thousands of assigned cards.
    """
    count = body.get("count") if isinstance(body, dict) else None
    if not isinstance(count, int) or count < minimum:
        raise RuntimeError(
            f"cards/mine/ counts {count!r} cards for the multi-board user, fewer than {minimum}. "
            "Seed with --assign-extra-board-cards (#3192)."
        )


def _my_checks_endpoints(base_url):
    """The Home "My checks" scenario (#3503)."""
    return {"my_checks": f"{base_url}/api/v1/cards/dimension-plans/mine/"}


def _check_my_checks_body(body, minimum):
    """Raise unless a ``cards/dimension-plans/mine/`` page counts at least *minimum* checks (#3503).

    The read's cost is linear in the checks the caller owns, so an account that owns few, or only
    resolved ones, would give a p95 that says nothing about it.
    """
    count = body.get("count") if isinstance(body, dict) else None
    if not isinstance(count, int) or count < minimum:
        raise RuntimeError(
            f"cards/dimension-plans/mine/ counts {count!r} open checks for loadtest_checks, fewer than "
            f"{minimum}. Seed with --owned-checks-boards (#3503)."
        )


def _count_accessible_boards(session, base_url):
    """Number of boards visible to *session*'s user."""
    r = session.get(f"{base_url}/api/v1/boards/", timeout=30)
    r.raise_for_status()
    return _boards_in_page(r.json())


def _time_requests(session, url, iterations, warmup, timeout=30):
    """GET *url* `warmup` times (discarded) then `iterations` times, timed.

    Returns a list of elapsed times in milliseconds. Raises on any non-2xx
    response — a failed request has no meaningful latency and must not be
    silently averaged in with the successful ones. ``timeout`` is the budget
    run's 30 s unless a caller passes its own (the exit run passes
    ``EXIT_REQUEST_TIMEOUT``).
    """
    for _ in range(warmup):
        r = session.get(url, timeout=timeout)
        r.raise_for_status()

    samples_ms = []
    for _ in range(iterations):
        start = time.perf_counter()
        r = session.get(url, timeout=timeout)
        elapsed_ms = (time.perf_counter() - start) * 1000
        r.raise_for_status()
        samples_ms.append(elapsed_ms)
    return samples_ms


def _ws_url(base_url, board_id, ticket):
    parts = urllib.parse.urlsplit(base_url)
    scheme = "wss" if parts.scheme == "https" else "ws"
    return f"{scheme}://{parts.netloc}/ws/boards/{board_id}/?ticket={urllib.parse.quote(ticket)}"


def _ws_client_frame(opcode, payload, mask):
    """One masked client frame (RFC 6455) with a payload under 126 bytes (control frames only)."""
    if len(payload) > 125:
        raise ValueError("control frame payload too long")
    return bytes([0x80 | opcode, 0x80 | len(payload)]) + mask + bytes(
        b ^ mask[i % 4] for i, b in enumerate(payload))


def _ws_parse_frames(buffer):
    """Split *buffer* (bytes from the server) into ``([(opcode, payload)], rest)``.

    Server frames are unmasked. Daphne sends each event in one unfragmented frame and no
    compression is offered in the handshake, so neither continuation nor deflate is handled.
    """
    frames = []
    while len(buffer) >= 2:
        opcode, length, offset = buffer[0] & 0x0F, buffer[1] & 0x7F, 2
        if length == 126:
            offset, fmt = 4, ">H"
        elif length == 127:
            offset, fmt = 10, ">Q"
        if offset > 2:
            if len(buffer) < offset:
                break
            length = struct.unpack(fmt, buffer[2:offset])[0]
        if len(buffer) < offset + length:
            break
        frames.append((opcode, bytes(buffer[offset:offset + length])))
        buffer = buffer[offset + length:]
    return frames, buffer


def _ws_connect(url):
    """Open one WebSocket with the standard library; no client package is a backend dependency."""
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "ws":
        raise RuntimeError("ws_access_recheck speaks plain ws only (the job's server is local).")
    sock = socket.create_connection((parts.hostname, parts.port or 80), timeout=WS_DELIVERY_TIMEOUT_SECONDS)
    key = base64.b64encode(os.urandom(16)).decode()
    sock.sendall((
        f"GET {parts.path}?{parts.query} HTTP/1.1\r\nHost: {parts.netloc}\r\nUpgrade: websocket\r\n"
        f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
    ).encode())
    response = b""
    while b"\r\n\r\n" not in response:
        chunk = sock.recv(4096)
        if not chunk:
            break
        response += chunk
    head, _, rest = response.partition(b"\r\n\r\n")
    if not head.startswith(b"HTTP/1.1 101"):
        sock.close()
        raise RuntimeError(f"WebSocket handshake refused: {head[:80]!r}")
    return sock, rest


def _ws_wait_for(selector, marker):
    """Read every socket until each has received a frame containing *marker*."""
    waiting = {key.fileobj for key in selector.get_map().values()}
    deadline = time.perf_counter() + WS_DELIVERY_TIMEOUT_SECONDS
    while waiting:
        ready = selector.select(timeout=max(0, deadline - time.perf_counter()))
        if not ready:
            raise RuntimeError(f"{len(waiting)} sockets did not receive the card.updated frame (#2008).")
        for key, _ in ready:
            chunk = key.fileobj.recv(65536)
            if not chunk:
                raise RuntimeError("The server closed a WebSocket during ws_access_recheck (#2008).")
            frames, key.data["buffer"] = _ws_parse_frames(key.data["buffer"] + chunk)
            for opcode, payload in frames:
                if opcode == 0x8:
                    raise RuntimeError(f"WebSocket closed by the server: {payload!r} (#2008).")
                if opcode == 0x9:
                    key.fileobj.sendall(_ws_client_frame(0xA, payload, os.urandom(4)))
                elif marker in payload:
                    waiting.discard(key.fileobj)


def _time_ws_fanout(session, writer, base_url, board_id, card_id, iterations, warmup):
    """Time each card PATCH until the last of WS_SOCKETS sockets has its frame (ms).

    The sockets are *session*'s (a plain member); *writer* sends the PATCH.

    The sockets are opened fresh on every call, so the #2726 re-measure starts the same way
    as the first pass.
    """
    selector = selectors.DefaultSelector()
    sockets = []
    try:
        for _ in range(WS_SOCKETS):
            r = session.post(f"{base_url}/api/v1/auth/ws-ticket/", timeout=30)
            r.raise_for_status()
            sock, rest = _ws_connect(_ws_url(base_url, board_id, r.json()["ticket"]))
            sockets.append(sock)
            selector.register(sock, selectors.EVENT_READ, {"buffer": rest})
        run = os.urandom(4).hex()
        samples_ms = []
        for i in range(warmup + iterations):
            marker = f"ws-recheck-{run}-{i}"
            start = time.perf_counter()
            r = writer.patch(f"{base_url}/api/v1/boards/{board_id}/cards/{card_id}/", json={"title": marker}, timeout=30)
            r.raise_for_status()
            _ws_wait_for(selector, marker.encode())
            elapsed = time.perf_counter() - start
            if i >= warmup:
                samples_ms.append(elapsed * 1000)
            time.sleep(max(0, WS_WRITE_INTERVAL_SECONDS - elapsed))
        return samples_ms
    finally:
        selector.close()
        for sock in sockets:
            sock.close()

# ─── Exit run (#2588) ─────────────────────────────────────────────────────────
# A one-off, manual stress run for the Analytics beta exit. It checks ABSOLUTE bars, not the
# ratio-to-baseline budgets above (decision on #2559: no stored placements; the 1.5x ratio is
# replaced by absolute bars). The bars live here, never in the baseline JSON, and use no
# pending_budget. Run it against daphne with DEBUG=False (see the "Exit run" section of
# docs/development/nightly-load-test-exit-run.md): DEBUG=True keeps a query log in memory and inflates RSS.

# The container memory limit the exit run measures against (MB): the memory limit of the
# production backend container. One named constant, so the bar is changed in one place.
CONTAINER_MEMORY_LIMIT_MB = 512
EXIT_CUMULATIVE_FLOW_CHECK = "cumulative_flow_p95_ms"  # a cap-refused 422 on it is expected too (#2961)
EXIT_CUMULATIVE_FLOW_P95_MS = 3000          # metrics/cumulative-flow on the aged board (#2425, #2444)
EXIT_OVERVIEW_PEAK_RSS_MB = CONTAINER_MEMORY_LIMIT_MB   # one metrics/overview/ open (#2426)
EXIT_ANALYTICS_365_GROWTH_MB = 150          # analytics/?days=365 RSS growth (#2451)
EXIT_ANALYTICS_365_MS = 3000                # analytics/?days=365 latency (#2451)
EXIT_OVERVIEW_PAYLOAD_BYTES = 1024 * 1024   # one overview response body
# #2854: the server cuts the Overview's card lists to a byte budget that leaves this much of the
# 1 MiB unused (_OVERVIEW_BYTE_MARGIN in backend/boards/views/analytics.py, mirrored; --self-test
# fails on drift). The record keeps the measured margin (bar minus body), and a second bar fails when
# the margin falls under half of it: the server's budget no longer held, even if the body is still
# under 1 MiB. Half, because the section keys and braces of the outer object use a little of it.
EXIT_SERVER_OVERVIEW_BYTE_MARGIN = 16 * 1024
EXIT_OVERVIEW_PAYLOAD_MIN_MARGIN_BYTES = EXIT_SERVER_OVERVIEW_BYTE_MARGIN // 2
_ANALYTICS_VIEW_SOURCE = os.path.join(os.path.dirname(os.path.abspath(__file__)), os.pardir,
                                      "backend", "boards", "views", "analytics.py")
EXIT_UNREAD_COUNT_P95_MS = 100              # notifications/unread-count/ under concurrent opens (#2428)
EXIT_STALL_SECONDS = 60                     # an over-cap request slower than this is a stall
EXIT_MIN_UNREAD_SAMPLES = 20                # fewer unread-count samples than this say nothing about p95
# The server's two other admission limits (backend/boards/services/analytics_admission.py), mirrored
# because this script imports no Django; --self-test reads that file and fails if either drifts.
# Each user may have PER_USER_MAX_IN_FLIGHT analytics requests running or waiting, and it is checked
# BEFORE the global cap, so a burst from one user is refused by the per-user limit whatever
# ANALYTICS_MAX_CONCURRENT is. The burst therefore runs one open per distinct user, and must be wider
# than the cap plus the waiting room, or every open can legitimately be admitted and nothing is refused.
EXIT_SERVER_PER_USER_MAX_IN_FLIGHT = 2      # analytics_admission.PER_USER_MAX_IN_FLIGHT
EXIT_SERVER_MAX_WAITERS = 4                 # analytics_admission.MAX_WAITERS
EXIT_DEFAULT_CONCURRENT_OPENS = 8           # > ANALYTICS_MAX_CONCURRENT (1) + EXIT_SERVER_MAX_WAITERS (4)
_ADMISSION_SOURCE = os.path.join(os.path.dirname(os.path.abspath(__file__)), os.pardir,
                                 "backend", "boards", "services", "analytics_admission.py")
# The fixture the bars are about: #2588 names the 3-year board (LOAD_TEST_AGED_GENERATIONS=12) and
# #2451's 12k-card fixture (LOAD_TEST_SCALE=100). The generation count is read off the board as
# archived // active (each generation copies every active card once). The card floor is NOT 12,000:
# seed_demo_data gives each of scale x 10 swimlanes random.randint(11, 13) cards, so scale 100 is
# 11,000-13,000 active cards, about 12,000 on average, and a 12,000 floor could fail the very
# fixture #2451 names. 11,000 is what scale 100 guarantees; the scheduled nightly's ~2,400 fails it.
EXIT_MIN_AGED_GENERATIONS = 12
EXIT_MIN_ACTIVE_CARDS = 11_000
TOO_LARGE_CODE = "analytics_too_large"
_EXIT_UNREAD_URL = "/api/v1/notifications/unread-count/"
_EXIT_CURRENT_USER_URL = "/api/v1/auth/user/"
# The read timeout of every measured exit-run request (#2595). 90 s is the longest proxy read timeout
# Visiban ships: the Compose stack's bundled nginx sets proxy_read_timeout 90s for /api/
# (nginx/app.conf.template), while the Helm chart's frontend nginx sets none for /api/, so nginx's own
# 60 s default applies there (docs/administration/limits-analytics.md). Measuring up to the longest of
# them means a request a 60 s proxy would cut off is still measured, and shows up over its bar, rather
# than being lost. The first run's 30 s cut analytics/?days=365 off while the server was still running
# it. A request slower than this is recorded as a timeout, never as a latency. It applies to the
# requests the bars are measured on (EXIT_REQUEST_TIMEOUT); the others have their own: the unread-count
# poller (EXIT_UNREAD_TIMEOUT_SECONDS), each burst open (EXIT_STALL_SECONDS), the four fixture reads
# (EXIT_FIXTURE_TIMEOUT_SECONDS) and the idle probe (EXIT_IDLE_PROBE_TIMEOUT).
EXIT_READ_TIMEOUT_SECONDS = 90
EXIT_CONNECT_TIMEOUT_SECONDS = 10
EXIT_REQUEST_TIMEOUT = (EXIT_CONNECT_TIMEOUT_SECONDS, EXIT_READ_TIMEOUT_SECONDS)
EXIT_UNREAD_TIMEOUT_SECONDS = 30
# analytics/?days=365 on the 3-year board (#2606). In the second exit run it did not answer within 90 s
# and kept the single analytics slot for 5+ minutes, so every measurement after it was recorded "not
# run" and its own real duration was never recorded. So it runs LAST (after the burst, unread-count and
# over-cap checks, which it can then no longer block) with its own, longer limit and ONE request, no
# warm-up and no repeats: its p95 is that one sample. Worst case inside the job's 3 h (10800 s)
# timeout, less the 600 s the `timeout` wrapper in .gitlab-ci.yml leaves: seed and server start about
# 2460 s (41 min, first run) + cumulative flow (2 warm-up + 10) x 90 s = 1080 + drill-down 10 x 90 =
# 900 + overview 90 + burst (rounds x 60 s, 3 rounds = 180) + five idle waits x 300 = 1500 + the four
# fixture reads 4 x 120 = 480 (always first) + the drill-down's card-count read 90 + this request 900 = about 7680 s, under the 10200 s the
# wrapper allows (about 2520 s headroom). One 900 s request replaces the ten 90 s requests it used to
# be, so its worst case is the same 900 s. The 900 s is a per-socket-read limit, not an overall cap, so
# a body that trickles could run longer; if it did, the `timeout` wrapper ends the script with exit 124
# and the artifact holds the last checkpoint (`complete: false`, no analytics_365 entry).
EXIT_ANALYTICS_365_READ_TIMEOUT_SECONDS = 900
EXIT_ANALYTICS_365_TIMEOUT = (EXIT_CONNECT_TIMEOUT_SECONDS, EXIT_ANALYTICS_365_READ_TIMEOUT_SECONDS)
EXIT_ANALYTICS_365_SAMPLES = 1
EXIT_FIXTURE_TIMEOUT_SECONDS = 120   # each fixture read: /cards/archived/, /full/ and /movements/ on the 12k-card board
# The idle wait before each analytics measurement (#2595), independent of the read timeout above. A
# client timeout does not stop the server at that instant: the request ends at its next check after the
# disconnect (#2846), or at ANALYTICS_MAX_SECONDS, and holds the analytics slot
# (ANALYTICS_MAX_CONCURRENT=1) until then, so every later request would be refused busy or share the CPU. Before
# each measurement the script therefore probes the slot with a cheap analytics request on the small
# linked board (_EXIT_IDLE_PROBE_PATH) and waits until one is admitted, for at most
# EXIT_IDLE_WAIT_SECONDS; past that the measurement is not run and is recorded as an error that says so.
# 300 s is kept although it is up to 5 x 300 s of the job's time: a request the client gave up on can
# still be inside one long statement or section, so a shorter wait would turn a request that is slow but still
# finishing into a "not run" measurement. The job's explicit timeout (.gitlab-ci.yml, nightly-load-test) is
# sized for the worst case with this wait, and the artifact is written after every measurement.
EXIT_IDLE_WAIT_SECONDS = 300
EXIT_IDLE_POLL_SECONDS = 2
# At ANALYTICS_MAX_CONCURRENT > 1 an admitted probe proves only that ONE slot is free: a request the
# client gave up on can still hold another slot and share the CPU. Several probes at once prove no
# more, because a probe that finds the slots full waits up to 8 s on the server and is admitted as
# soon as a sibling probe (milliseconds) releases its slot. So above cap 1 the wait also requires the
# server process to be quiet: under EXIT_IDLE_CPU_QUIET_FRACTION of one CPU over
# EXIT_IDLE_CPU_WINDOW_SECONDS, read from /proc/<pid>/stat. A request still running but blocked in the
# database uses no server CPU and is not seen, so above cap 1 this proves the server is not
# computing, not that every slot is free. At cap 1 the admitted probe alone proves the slot is free.
EXIT_IDLE_CPU_WINDOW_SECONDS = 2
EXIT_IDLE_CPU_QUIET_FRACTION = 0.1
# A probe's error detail is cut to this many characters, and taken only from a JSON body's "detail"
# (never an HTML page, which under DEBUG could carry a traceback), so the record stays short.
EXIT_PROBE_DETAIL_CHARS = 200
# A busy probe waits up to analytics_admission.REST_WAIT_SECONDS (8) on the server before its 503, so
# the probe's own read timeout must be longer than that; a probe that times out counts as busy.
EXIT_IDLE_PROBE_TIMEOUT = (EXIT_CONNECT_TIMEOUT_SECONDS, 30)
_EXIT_IDLE_PROBE_PATH = "metrics/wip-age/"
# What each exit-run record's ``status`` says (#2595), so a refusal is never read as an error or a
# timeout, nor any of them as a measurement. Only ``measured`` can pass a bar, except the expected refusal of
# the overview open and the whole-history cumulative flow (#2622, #2961).
#   measured: the figure was measured (it may still be over its bar).
#   refused:  a documented refusal: 422 analytics_too_large (the board is over the movement cap,
#             ANALYTICS_MAX_MOVEMENTS), or 503 analytics_timeout (the request ran past the server's
#             ANALYTICS_MAX_SECONDS bound, #2644). Recorded with value null and still FAILS the bar: the bar is
#             about this board, and the server did not answer for it. The one exception is the
#             expected refusal of the overview open and the cumulative flow (#2622, #2961), a 422
#             analytics_too_large only, which passes.
#   timeout:  no response within EXIT_READ_TIMEOUT_SECONDS.
#   error:    anything else, including a 503 analytics_busy on a single-request check (it runs alone,
#             after the idle wait, so a busy there is a defect, not the cap working), a measurement
#             not run because the server never went idle, and too few samples.
# In the over-cap burst, 503 analytics_busy, 422 analytics_too_large and 503 analytics_timeout are the MEASUREMENT (see
# _evaluate_over_cap), not failures.
STATUS_MEASURED, STATUS_REFUSED, STATUS_TIMEOUT, STATUS_ERROR = "measured", "refused", "timeout", "error"
# The scale-100 summary probe (#2430, deferred from #2432) adds one more status, used by that probe
# alone: the fixture is too small for the probe to say anything (the scheduled nightly's, say), so
# it was not run. Never a pass, never silent: the record says so.
STATUS_NOT_APPLICABLE = "not-applicable"
# The probe's fixture floor: --scale 100 seeds 10 swimlanes per scale step, so 1,000 swimlanes and
# 11,000-13,000 active cards (EXIT_MIN_ACTIVE_CARDS). It is a probe, not a bar: no limit is set
# until a run shows what the shape costs, so it is reported beside the checks and never changes
# the run's pass/fail.
EXIT_MIN_SWIMLANES = 1000
# The server's ANALYTICS_MAX_MOVEMENTS default (150,000), used only to decide whether a 422
# analytics_too_large on the overview open is the cap working as designed (#2622). Pass
# --exit-max-movements if the exit run's server sets another value. --self-test reads
# backend/visiban/analytics_limits.py and fails if this default drifts from DEFAULT_ANALYTICS_MAX_MOVEMENTS.
EXIT_DEFAULT_MAX_MOVEMENTS = 150000
_ANALYTICS_LIMITS_SOURCE = os.path.join(os.path.dirname(os.path.abspath(__file__)), os.pardir,
                                        "backend", "visiban", "analytics_limits.py")
# The records fed by the one overview open (#2622, #2854).
EXIT_OVERVIEW_CHECKS = ("overview_peak_rss_mb", "overview_payload_bytes", "overview_payload_margin_bytes")
EXIT_SUMMARY_PROBE = "summary_scale100_p95_ms"
# The checks measured from the server's RSS, which also record where it started (#2878).
EXIT_MEMORY_CHECKS = ("drill_down_peak_rss_mb", "overview_peak_rss_mb", "analytics_365_rss_growth_mb",
                      "concurrent_peak_rss_mb")


def _bar(name, value, limit, unit, lower_is_better=True):
    """One pass/fail record against an absolute bar. ``value`` None (not measured) fails."""
    passed = value is not None and (value < limit if lower_is_better else value >= limit)
    return {"check": name, "value": None if value is None else round(value, 1), "bar": limit,
            "unit": unit, "passed": bool(passed)}


def _payload_margin(payload_bytes):
    """Bytes left under the 1 MiB Overview bar (#2854); None when the body was not measured."""
    return None if payload_bytes is None else EXIT_OVERVIEW_PAYLOAD_BYTES - payload_bytes


def _payload_bar(payload_bytes):
    """The 1 MiB Overview bar, with the measured margin recorded beside it (#2854)."""
    record = _bar("overview_payload_bytes", payload_bytes, EXIT_OVERVIEW_PAYLOAD_BYTES, "bytes")
    record["margin_bytes"] = _payload_margin(payload_bytes)
    return record


def _classify_analytics_response(status, code, retry_after):
    """Name an analytics response: ok, busy, too_large, timeout or unexpected.

    ``busy`` is the documented 503 ``analytics_busy`` with its ``Retry-After`` (#2428);
    ``too_large`` is the documented 422 ``analytics_too_large``; ``timeout`` is the documented 503
    ``analytics_timeout`` (the server's request bound stopped an admitted open, #2644), which took a slot
    like ``too_large`` and counts as ADMITTED. A 503 without the code or the
    header, or any other status, is ``unexpected``.
    """
    if status == 200:
        return "ok"
    if status == 503 and code == ANALYTICS_BUSY_CODE and retry_after:
        return "busy"
    if status == 422 and code == TOO_LARGE_CODE:
        return "too_large"
    if status == 503 and code == ANALYTICS_TIMEOUT_CODE:
        return "timeout"
    return "unexpected"


def _evaluate_over_cap(outcomes, concurrency, cap, server_alive, users):
    """The over-cap bar: returns (passed, detail).

    ``outcomes`` is a list of (classification, elapsed_s, round) per request, elapsed_s None for
    a stall. ``users`` is how many distinct users the burst's opens ran as.

    The bar is about the GLOBAL cap, ANALYTICS_MAX_CONCURRENT, so it accepts a refusal as proof
    only when nothing else could have refused: each open is a different user (so the per-user
    limit, checked first on the server, never trips), and the burst is wider than the cap plus
    the waiting room (so a refusal is forced, not left to timing).

    WHY ``too_large`` counts as ADMITTED, not refused (#2595): the server checks the movement cap
    inside the slot (analytics_admission.analytics_slot), so a 422 analytics_too_large took a slot
    and ran until the first row past ANALYTICS_MAX_MOVEMENTS. Only a 503 analytics_busy is a
    refusal by admission. On a board over the movement cap every admitted open is a 422, and that
    still tests the cap.

    It then passes only when every request was ok, busy, too_large or timeout (no stall, no unexpected
    status), AT LEAST ONE open was admitted AND at least one was refused (an all-refused burst
    proves nothing: the first exit run's 24 busy, 0 admitted came from a slot still held by an
    earlier timed-out request, and no open ever reached the cap), no round admitted more opens
    than the cap plus the waiting room can hold (else the cap was not applied), and the server
    still answers (no OOM).
    """
    kinds = [o[0] for o in outcomes]
    room = cap + EXIT_SERVER_MAX_WAITERS
    if concurrency <= room:
        return False, (f"{concurrency} concurrent opens do not exceed ANALYTICS_MAX_CONCURRENT={cap} plus "
                       f"{EXIT_SERVER_MAX_WAITERS} waiters: every open can be admitted, so no refusal is forced")
    if users < concurrency:
        return False, (f"the {concurrency} opens ran as {users} distinct user(s): with more than one open per "
                       f"user the per-user limit ({EXIT_SERVER_PER_USER_MAX_IN_FLIGHT}) can do the refusing, so a "
                       "refusal does not prove the global cap")
    if "stall" in kinds or any(o[1] is not None and o[1] > EXIT_STALL_SECONDS for o in outcomes):
        return False, "a request stalled"
    if "unexpected" in kinds:
        return False, f"{kinds.count('unexpected')} request(s) had an unexpected status"
    admitted_total = kinds.count("ok") + kinds.count("too_large") + kinds.count("timeout")
    refused_total = kinds.count("busy")
    counts = (f"{kinds.count('ok')} ok, {kinds.count('too_large')} too_large (admitted), "
              f"{kinds.count('timeout')} timeout (admitted), "
              f"{refused_total} busy (refused) over {users} distinct users")
    if not admitted_total:
        return False, (f"{counts}: no open was admitted, so nothing tested the cap (was the analytics slot "
                       "already held when the burst started?)")
    if not refused_total:
        return False, f"{counts}: no open was refused, so the cap was never exercised"
    admitted = {}
    for kind, _, rnd in outcomes:
        admitted[rnd] = admitted.get(rnd, 0) + (kind in ("ok", "too_large", "timeout"))
    most = max(admitted.values(), default=0)
    if most > room:
        return False, (f"{counts}; one round admitted {most} opens, more than ANALYTICS_MAX_CONCURRENT={cap} plus "
                       f"{EXIT_SERVER_MAX_WAITERS} waiters can hold: the cap was not applied")
    if not server_alive:
        return False, "the server stopped answering after the burst (OOM?)"
    return True, f"{counts}; at most {most} admitted in one round (bound {room})"


def _evaluate_exit_fixture(fixture):
    """The fixture record: passes only on the 3-year, 12k-card stress board (pure; self-tested).

    ``fixture`` has ``active_cards`` and ``archived_cards`` as read off the aged board (plus the
    declared seed values, recorded only). Sets ``observed_generations`` on it.
    """
    active, archived = fixture.get("active_cards"), fixture.get("archived_cards")
    ok_counts = isinstance(active, int) and isinstance(archived, int) and active > 0
    gens = archived // active if ok_counts else None
    fixture["observed_generations"] = gens
    passed = ok_counts and active >= EXIT_MIN_ACTIVE_CARDS and gens >= EXIT_MIN_AGED_GENERATIONS
    detail = (f"{active} active and {archived} archived cards ({gens} generations); declared scale "
              f"{fixture.get('declared_scale')}, aged generations {fixture.get('declared_aged_generations')}")
    if not passed:
        detail += (". Not the stress fixture: seed with LOAD_TEST_SCALE=100 and LOAD_TEST_AGED_GENERATIONS=12, "
                   "or no bar below says anything about it")
    return {"check": "fixture_is_stress_fixture", "value": active,
            "bar": f">= {EXIT_MIN_ACTIVE_CARDS} active cards and >= {EXIT_MIN_AGED_GENERATIONS} generations",
            "unit": "cards", "passed": bool(passed), "detail": detail}


class ExitServerNotIdle(RuntimeError):
    """The analytics slot did not come free in time (or its state is unknown): the measurement was not run."""


def _timeout_part(timeout, index):
    """The *index* (0 connect, 1 read) element of a requests timeout: a number applies to both."""
    return timeout[index] if isinstance(timeout, tuple) else timeout


def _is_cap_refusal(status, detail):
    """Whether a ``_failure`` result is the movement cap's 422 ``analytics_too_large``.

    ``STATUS_REFUSED`` alone does not say so: it also covers the request bound's 503
    ``analytics_timeout`` (#2644), which is never the overview's expected refusal (#2622).
    Reads the prefix ``_failure`` writes; anything else, an empty detail included, is not it.
    """
    return status == STATUS_REFUSED and str(detail).startswith(f"422 {TOO_LARGE_CODE} ")


def _failure(exc, timeout=EXIT_REQUEST_TIMEOUT):
    """``(status, detail)`` for a measurement that raised *exc* (#2595): a refusal, a timeout or an error.

    Names a documented refusal as itself, and never as a figure. See the STATUS_* constants for
    what each status means and why a refusal still fails its bar (except the expected refusal of the
    overview open and the cumulative flow, #2622, #2961). *timeout* is the requests
    timeout the failed call used (a number, or a (connect, read) tuple), so a timeout's detail names
    the limit that actually applied, and a ConnectTimeout is not reported as a read timeout.
    """
    if isinstance(exc, ExitServerNotIdle):
        return STATUS_ERROR, f"not run: {exc}"
    if isinstance(exc, requests.exceptions.Timeout):
        if isinstance(exc, requests.exceptions.ConnectTimeout):
            what = f"no connection within the {_timeout_part(timeout, 0)}s connect timeout"
        else:
            what = f"no response within the {_timeout_part(timeout, 1)}s read timeout"
        return STATUS_TIMEOUT, (f"{what} ({type(exc).__name__}); not measured. The server may still be "
                                "running it, so the next measurement waits for the analytics slot first")
    resp = getattr(exc, "response", None)
    if resp is not None:
        try:
            code = resp.json().get("code")
        except (ValueError, AttributeError):
            code = None
        if resp.status_code == 422 and code == TOO_LARGE_CODE:
            return STATUS_REFUSED, (f"422 {TOO_LARGE_CODE} from {resp.url}: refused, not measured. This is the "
                                    "movement cap's code (ANALYTICS_MAX_MOVEMENTS), a documented limit; the bar "
                                    "fails because the server did not answer for this board")
        if resp.status_code == 503 and code == ANALYTICS_TIMEOUT_CODE:
            return STATUS_REFUSED, (f"503 {ANALYTICS_TIMEOUT_CODE} from {resp.url}: refused, not measured. The server "
                                    "stopped the request at its bound (ANALYTICS_MAX_SECONDS), a documented limit "
                                    "that frees the slot; the bar fails because the server did not answer for this board")
        if resp.status_code == 503 and code == ANALYTICS_BUSY_CODE:
            return STATUS_ERROR, (f"503 {ANALYTICS_BUSY_CODE} from {resp.url} although the analytics slot was "
                                  "free just before: the measurement did not run alone; not measured")
        return STATUS_ERROR, f"{resp.status_code} {code or resp.reason} from {resp.url}; not measured"
    return STATUS_ERROR, f"{type(exc).__name__}: {exc}"


def _probe_detail(status, code, reason, url, body_detail=None):
    """What an analytics-slot probe got, for a failure message: status, code or reason, URL, and a
    bounded snippet of a JSON ``detail`` (#2595). No headers and no non-JSON body, so no secrets."""
    text = f"{status} {code or reason} from {url}"
    if isinstance(body_detail, str) and body_detail:
        text += f": {body_detail[:EXIT_PROBE_DETAIL_CHARS]}"
    return text


def _probe_result(r):
    """``(kind, detail)`` for the idle probe's response *r* (#2595): its classification and a
    description naming status, code or reason, and URL. A non-JSON error body is tolerated. Pure
    on a response-like object (``status_code``, ``reason``, ``url``, ``headers``, ``json()``)."""
    code = body_detail = None
    if r.status_code != 200:
        try:
            body = r.json()
            code, body_detail = body.get("code"), body.get("detail")
        except (ValueError, AttributeError):
            pass
    return (_classify_analytics_response(r.status_code, code, r.headers.get("Retry-After")),
            _probe_detail(r.status_code, code, r.reason, r.url, body_detail))


def _cpu_quiet(cpu_before, cpu_after):
    """Whether the server used under EXIT_IDLE_CPU_QUIET_FRACTION of one CPU over the window (#2595).
    Strictly under: exactly at the threshold is not quiet."""
    return cpu_after - cpu_before < EXIT_IDLE_CPU_QUIET_FRACTION * EXIT_IDLE_CPU_WINDOW_SECONDS


def _peak_over(mems, fn):
    """Run fn(); return (its result, peak RSS MB, RSS growth MB) of the process that peaked highest.

    With two server processes (#2881) the exit run reads both: the analytics process runs the
    replays, the main process everything else, and each runs under its own container limit, so a
    regression in either must be able to fail an RSS bar.
    """
    for m in mems:
        m.reset_peak()
    before = [m.read()["rss_mb"] for m in mems]
    result = fn()
    hwms = [m.read()["hwm_mb"] for m in mems]
    top = max(range(len(mems)), key=hwms.__getitem__)
    return result, hwms[top], hwms[top] - before[top]


def _all_quiet(mems, wait=time.sleep):
    """_cpu_quiet over one window for every server process: a busy main process is not idle (#2881)."""
    before = [m.cpu_seconds() for m in mems]
    wait(EXIT_IDLE_CPU_WINDOW_SECONDS)
    return all(_cpu_quiet(b, m.cpu_seconds()) for b, m in zip(before, mems))


def _wait_for_analytics_slot(probe, budget_s=EXIT_IDLE_WAIT_SECONDS, poll_s=EXIT_IDLE_POLL_SECONDS,
                             clock=time.monotonic, sleep=time.sleep, cap=1, quiet=None):
    """Block until the server admits an analytics request; return the seconds waited (#2595).

    ``probe()`` sends one cheap analytics request and returns ``(kind, detail)``: its
    classification (``_classify_analytics_response``) and ``_probe_detail``'s description (a bare
    kind is accepted too). ``ok`` or ``too_large`` means it was admitted, so a slot was free (a
    too_large ran inside the slot). ``busy``, or a probe timeout, means a request is still running:
    wait ``poll_s`` and probe again, for at most ``budget_s``, then raise ``ExitServerNotIdle``. Any
    other answer leaves the slot's state unknown and raises at once, naming what the probe got.
    The budget is the idle wait's own, never the measured requests' read timeout.

    At ``cap`` > 1 an admitted probe proves only that one slot is free, so ``quiet()`` (the server
    process used almost no CPU over a short window) must also hold, or the wait goes on; with no
    ``quiet`` wired it raises rather than pass (#1075). See EXIT_IDLE_CPU_WINDOW_SECONDS.
    """
    if cap > 1 and quiet is None:
        raise ExitServerNotIdle(f"at ANALYTICS_MAX_CONCURRENT={cap} an admitted probe shows only that one slot is free, "
                                "and no CPU check is wired to show the server is otherwise idle")
    start = clock()
    while True:
        try:
            answer = probe()
        except requests.exceptions.Timeout:
            answer = "probe timeout"
        kind, detail = answer if isinstance(answer, tuple) else (answer, None)
        if kind in ("ok", "too_large"):
            if cap <= 1 or quiet():
                return clock() - start
            kind = f"admitted, but the server used CPU over {EXIT_IDLE_CPU_WINDOW_SECONDS}s at cap {cap}"
        elif kind not in ("busy", "probe timeout"):
            raise ExitServerNotIdle(f"the analytics-slot probe answered {kind!r} ({detail or 'no detail'}), "
                                    "so whether the slot is free is unknown")
        if clock() - start >= budget_s:
            raise ExitServerNotIdle(f"the server's analytics slot was still busy after {budget_s}s (last probe: "
                                    f"{kind}); an earlier request is still running")
        sleep(poll_s)


def _exit_declared(args):
    """The fixture facts the operator declared on the command line, recorded beside what was read."""
    return {"declared_scale": args.fixture_scale, "declared_aged_generations": args.fixture_aged_generations,
            "declared_max_movements": args.exit_max_movements,
            # #2881: whether the analytics routes went to a second process (a default install's topology).
            "analytics_process": bool(getattr(args, "analytics_base_url", None))}


def _overview_refusal_expected(fixture, what="an overview open"):
    """(expected, reason): is a 422 analytics_too_large on the overview open or the cumulative flow the cap working (#2622, #2961)?

    Asked of the overview open (#2622) and the whole-history cumulative flow (#2961), which read the same over-cap load;
    ``what`` names the request in the reason.

    The 422 body carries no counts, so the evidence is the fixture's own: the board's movement
    count (read off ``movements/``) against the configured cap. Over the cap, the refusal is the
    designed outcome for 1.3 and passes. Either number unread, or the board at or under the cap,
    is NOT expected: a refusal there is a defect and fails (#1075: absent input never passes).
    """
    fixture = fixture or {}
    count, cap = fixture.get("movement_count"), fixture.get("declared_max_movements")
    if not isinstance(count, int) or isinstance(count, bool) or not isinstance(cap, int) or isinstance(cap, bool):
        return False, "the board's movement count or the configured cap was not read, so the refusal cannot be shown to be the cap"
    if count > cap:
        return True, (f"the board holds {count} movements, over ANALYTICS_MAX_MOVEMENTS={cap}: the server refuses "
                      f"{what} on a board this size by design, so it is not measured")
    return False, f"the board holds {count} movements, not over ANALYTICS_MAX_MOVEMENTS={cap}, so this refusal is not the cap"


def _evaluate_exit_run(m):
    """Turn the measured figures *m* into the list of absolute-bar records (pure; self-tested).

    ``m["failures"]`` maps a check name to ``(status, detail)`` from ``_failure``: why its
    measurement could not run (refused, timed out, errored, not run). Such a check is recorded
    as failed with that status and reason; the others are still evaluated, so one failure never
    hides the rest. Every record carries a ``status`` (the STATUS_* constants); only a
    ``measured`` record can pass, except the expected refusal of the overview open and the cumulative flow
    (#2622, #2961).
    """
    failures = m.get("failures", {})
    over_ok, over_detail = m.get("over_cap", (False, "not measured"))
    unread = m.get("unread_count_p95_ms")
    unread_detail = None
    if unread is not None and m.get("unread_samples", 0) < EXIT_MIN_UNREAD_SAMPLES:
        unread_detail = (f"only {m.get('unread_samples', 0)} unread-count samples, fewer than "
                         f"{EXIT_MIN_UNREAD_SAMPLES}: p95 not trustworthy")
        unread = None
    fixture = m.get("fixture")
    records = [
        _evaluate_exit_fixture(fixture) if fixture else
        {"check": "fixture_is_stress_fixture", "value": None, "unit": "cards", "passed": False,
         "bar": f">= {EXIT_MIN_ACTIVE_CARDS} active cards and >= {EXIT_MIN_AGED_GENERATIONS} generations",
         "detail": "the fixture was not read"},
        _bar("cumulative_flow_p95_ms", m.get("cumulative_flow_p95_ms"), EXIT_CUMULATIVE_FLOW_P95_MS, "ms"),
        _bar("drill_down_peak_rss_mb", m.get("drill_down_peak_rss_mb"), CONTAINER_MEMORY_LIMIT_MB, "MB"),
        _bar("overview_peak_rss_mb", m.get("overview_peak_rss_mb"), EXIT_OVERVIEW_PEAK_RSS_MB, "MB"),
        _bar("analytics_365_rss_growth_mb", m.get("analytics_365_rss_growth_mb"), EXIT_ANALYTICS_365_GROWTH_MB, "MB"),
        _bar("analytics_365_ms", m.get("analytics_365_ms"), EXIT_ANALYTICS_365_MS, "ms"),
        _payload_bar(m.get("overview_payload_bytes")),
        _bar("overview_payload_margin_bytes", _payload_margin(m.get("overview_payload_bytes")),
             EXIT_OVERVIEW_PAYLOAD_MIN_MARGIN_BYTES, "bytes", lower_is_better=False),
        _bar("unread_count_p95_ms_under_load", unread, EXIT_UNREAD_COUNT_P95_MS, "ms"),
        _bar("concurrent_peak_rss_mb", m.get("concurrent_peak_rss_mb"), CONTAINER_MEMORY_LIMIT_MB, "MB"),
    ]
    over = {"check": "over_cap_refused_cleanly", "value": None,
            "bar": ("at least one open admitted (200, 422 analytics_too_large, or 503 analytics_timeout, each after taking the slot) and at least "
                    "one refused 503 analytics_busy; no stall, no OOM"),
            "unit": "", "passed": bool(over_ok), "detail": over_detail}
    records.append(over)
    # #2878: the starting RSS and the growth beside each memory figure, so memory an earlier
    # step left behind is told apart from the measured request's own. None when not read.
    memory = m.get("memory", {})
    for r in records:
        if r["check"] in EXIT_MEMORY_CHECKS:
            at = memory.get(r["check"], {})
            r["start_rss_mb"], r["rss_growth_mb"] = at.get("start_rss_mb"), at.get("rss_growth_mb")
        if r["check"] == "drill_down_peak_rss_mb":
            r["drill_down_day"], r["cards_listed"] = m.get("drill_down_day"), m.get("drill_down_cards")
        if r["check"] in failures:
            r["status"], r["detail"] = failures[r["check"]]
            r["passed"] = False
            if (r["check"] in EXIT_OVERVIEW_CHECKS or r["check"] == EXIT_CUMULATIVE_FLOW_CHECK) \
                    and _is_cap_refusal(r["status"], r["detail"]):
                # #2622: a 422 analytics_too_large on an over-cap fixture is the designed outcome, not a
                # defect. A 503 (analytics_timeout is also STATUS_REFUSED), another code, a timeout or an
                # error stays a failure, as does a refusal on an under-cap board.
                what = "a whole-history cumulative flow" if r["check"] == EXIT_CUMULATIVE_FLOW_CHECK else "an overview open"
                expected, why = _overview_refusal_expected(m.get("fixture"), what)
                r["expected_refusal"] = expected
                r["passed"] = expected
                # The burst can still measure a payload (m[...] is max(open, burst)): one at or over
                # the 1 MiB bar, or inside the margin (#2854), must not hide behind the refused open.
                # An absent value passes.
                burst = m.get("overview_payload_bytes") or 0
                if expected and r["check"] == "overview_payload_bytes":
                    r["passed"] = burst < EXIT_OVERVIEW_PAYLOAD_BYTES
                elif expected and r["check"] == "overview_payload_margin_bytes":
                    r["passed"] = _payload_margin(burst) >= EXIT_OVERVIEW_PAYLOAD_MIN_MARGIN_BYTES
                if expected:
                    # The generic refusal text says the bar fails; here it does not, so say what happened.
                    r["detail"] = f"422 {TOO_LARGE_CODE}: refused by design, not measured. Expected refusal: {why}"
                    if not r["passed"]:
                        over = (f"leaving under the {EXIT_OVERVIEW_PAYLOAD_MIN_MARGIN_BYTES}-byte margin"
                                if r["check"] == "overview_payload_margin_bytes"
                                else f"at or over the {EXIT_OVERVIEW_PAYLOAD_BYTES}-byte bar")
                        r["detail"] += f"; but the burst's overview payload was {burst} bytes, {over}"
                else:
                    r["detail"] += f". Unexpected refusal: {why}"
        elif r["check"] == "over_cap_refused_cleanly":
            r["status"] = STATUS_MEASURED if "over_cap" in m else STATUS_ERROR
        elif r["value"] is None:
            r["status"], r["passed"] = STATUS_ERROR, False
            if r["check"] == "unread_count_p95_ms_under_load" and unread_detail:
                r["detail"] = unread_detail
            r.setdefault("detail", "not measured")
        else:
            r["status"] = STATUS_MEASURED
        # #2878: a drill-down that lists no cards measured almost nothing, so its peak is no pass.
        # An absent or unreadable count fails the same way (#1075).
        if (r["check"] == "drill_down_peak_rss_mb" and r["check"] not in failures
                and r["value"] is not None and not r.get("cards_listed")):
            r["status"], r["passed"] = STATUS_ERROR, False
            listed = "no cards" if r.get("cards_listed") == 0 else "an unread number of cards"
            r["detail"] = f"the drill-down for {r.get('drill_down_day')} listed {listed}, so its memory figure proves nothing"
    return records


def _summary_probe_applies(fixture):
    """(applies, why not): the summary probe needs the scale-100 shape (pure; self-tested).

    Absent or unreadable counts do not apply: a probe that cannot see its fixture is never run
    and never reported as measured (#1075).
    """
    active, swimlanes = (fixture or {}).get("active_cards"), (fixture or {}).get("swimlane_count")
    if not isinstance(active, int) or not isinstance(swimlanes, int):
        return False, "the fixture's card and swimlane counts were not read"
    if active < EXIT_MIN_ACTIVE_CARDS or swimlanes < EXIT_MIN_SWIMLANES:
        return False, (f"{active} active cards and {swimlanes} swimlanes, below the scale-100 shape "
                       f"({EXIT_MIN_ACTIVE_CARDS} cards, {EXIT_MIN_SWIMLANES} swimlanes): seed with LOAD_TEST_SCALE=100")
    return True, ""


def _evaluate_summary_probe(m):
    """The scale-100 board_summary probe's record (pure; self-tested). Informational, not a bar.

    ``status`` is measured, refused, timeout, error or not-applicable. Only ``measured`` carries a
    value, and ``passed`` means exactly that: it was measured. The run's own ``passed`` ignores it
    (a probe has no limit yet), so it is reported in ``probes``, beside ``checks``.
    """
    applies, why = _summary_probe_applies(m.get("fixture"))
    rec = {"check": EXIT_SUMMARY_PROBE, "value": None, "bar": None, "unit": "ms", "informational": True}
    failure = m.get("failures", {}).get(EXIT_SUMMARY_PROBE)
    if failure:
        rec["status"], rec["detail"] = failure
    elif not applies:
        rec["status"], rec["detail"] = STATUS_NOT_APPLICABLE, "not run: " + why
    elif m.get(EXIT_SUMMARY_PROBE) is None:
        rec["status"], rec["detail"] = STATUS_ERROR, "not measured"
    else:
        rec["status"], rec["value"] = STATUS_MEASURED, round(m[EXIT_SUMMARY_PROBE], 1)
    rec["passed"] = rec["status"] == STATUS_MEASURED
    return rec


def _collect_exit_measurements(ops, concurrency, cap, users, checkpoint=None):
    """Run every exit-run measurement through *ops*, never letting one abort the rest.

    *ops* has: fixture() -> {active_cards, archived_cards, ...}, cumulative_flow() -> [ms],
    drill_down() -> (peak_mb, day, cards_listed), overview_open() -> (peak_mb, payload_bytes), analytics_365() ->
    ([ms], growth_mb), concurrent() -> (outcomes, unread_ms, unread_errors, largest_payload,
    peak_mb), alive() -> bool, wait_idle() -> seconds waited. A measurement that raises (a
    refused request, ``analytics_too_large``, a timeout) is recorded under ``m["failures"]`` as
    ``_failure``'s (status, detail) for the checks it feeds. Kept apart from ``run_exit`` so
    --self-test can feed it stubs; ``_ExitOps`` is the real *ops*. ``users`` is how many distinct
    users the burst ran as.

    Every analytics measurement first calls ``ops.wait_idle()`` (#2595), outside the measurement
    (so outside its RSS window), because an earlier request that timed out on the client may
    still hold the server's analytics slot. If the slot never comes free the measurement is not
    run, and its checks say so, rather than measuring a refusal or a shared CPU.

    ``checkpoint(m)``, when given, is called after the fixture reads and after each measurement,
    so ``run_exit`` can write the artifact as it goes and a run stopped partway keeps what it
    measured (#2595).
    """
    m = {"failures": {}, "idle_waits_s": {}}

    def attempt(checks, fn, idle=True, timeout=EXIT_REQUEST_TIMEOUT):
        try:
            if idle:
                m["idle_waits_s"][checks[0]] = round(ops.wait_idle(), 1)
            return fn()
        except Exception as exc:  # noqa: BLE001 -- recorded as the checks' failure status and reason
            for c in checks:
                m["failures"][c] = _failure(exc, timeout)
            return None

    def saved():
        # After each measurement's figures are stored in m, not before.
        m["memory"] = dict(getattr(ops, "memory", {}))
        m["burst"] = getattr(ops, "burst", None)
        if checkpoint is not None:
            checkpoint(m)

    # The fixture reads are not analytics requests and run first, so they need no idle wait.
    fx = attempt(("fixture_is_stress_fixture",), ops.fixture, idle=False,
                  timeout=EXIT_FIXTURE_TIMEOUT_SECONDS)
    if fx:
        m["fixture"] = dict(fx)
    saved()
    cf = attempt(("cumulative_flow_p95_ms",), ops.cumulative_flow)
    if cf:
        m["cumulative_flow_p95_ms"] = _percentile(cf, 95)
    saved()
    dd = attempt(("drill_down_peak_rss_mb",), ops.drill_down)
    if dd is not None:
        m["drill_down_peak_rss_mb"], m["drill_down_day"], m["drill_down_cards"] = dd
    saved()
    ov = attempt(("overview_peak_rss_mb", "overview_payload_bytes", "overview_payload_margin_bytes"),
                 ops.overview_open)
    payload = 0
    if ov:
        m["overview_peak_rss_mb"], payload = ov
        m["overview_payload_bytes"] = payload
    saved()
    conc = attempt(("unread_count_p95_ms_under_load", "concurrent_peak_rss_mb", "over_cap_refused_cleanly"),
                   ops.concurrent, timeout=EXIT_STALL_SECONDS)
    if conc:
        outcomes, unread, unread_errors, big, peak = conc
        m["concurrent_peak_rss_mb"] = peak
        m["overview_payload_bytes"] = max(payload, big)
        m["unread_samples"] = len(unread)
        if unread_errors:
            m["failures"]["unread_count_p95_ms_under_load"] = (
                STATUS_ERROR, f"unread-count failed during the concurrent opens: {unread_errors[0]}")
        elif unread:
            m["unread_count_p95_ms"] = _percentile(unread, 95)
        m["over_cap"] = _evaluate_over_cap(outcomes, concurrency, cap, ops.alive(), users)
        m["responses"] = {k: [o[0] for o in outcomes].count(k) for k in ("ok", "busy", "too_large", "timeout", "unexpected", "stall")}
    saved()
    # Last (#2606): the slowest, least predictable request, with its own long timeout, so a slow or
    # stuck answer cannot make the burst, unread-count and over-cap checks "not run". Nothing follows
    # it, so no idle wait after it; the one before it is kept.
    a365 = attempt(("analytics_365_ms", "analytics_365_rss_growth_mb"), ops.analytics_365,
                   timeout=EXIT_ANALYTICS_365_TIMEOUT)
    if a365:
        m["analytics_365_ms"], m["analytics_365_rss_growth_mb"] = _percentile(a365[0], 95), a365[1]
    saved()
    # The scale-100 summary probe (#2430): after everything else, so it can never delay or hide a
    # bar, and only when the fixture is the scale-100 shape; otherwise _evaluate_summary_probe
    # reports it not-applicable. It is a plain request, but it still waits for an idle server so
    # an earlier timed-out request's CPU does not land in its latency.
    if _summary_probe_applies(m.get("fixture"))[0]:
        sp = attempt((EXIT_SUMMARY_PROBE,), ops.summary_probe)
        if sp:
            m[EXIT_SUMMARY_PROBE] = _percentile(sp, 95)
        saved()
    return m


def _unread_poller(base_url, headers, stop, samples, errors):
    """Time notifications/unread-count/ (as demo2, who has notifications) about every 250 ms until *stop* is set.

    Slower than the 50 ms first tried: under DEBUG=False the `user` throttle is 5000/hour, not
    9999. A non-200 (a 429 included) is appended to *errors*, which fails the unread-count check
    with that reason; the other checks still run and the artifact is still written."""
    with requests.Session() as sess:
        sess.headers.update(headers)
        while not stop.is_set():
            start = time.perf_counter()
            try:
                r = sess.get(base_url + _EXIT_UNREAD_URL, timeout=EXIT_UNREAD_TIMEOUT_SECONDS)
                elapsed = (time.perf_counter() - start) * 1000
                if r.status_code == 200:
                    samples.append(elapsed)
                else:
                    errors.append(f"unread-count returned {r.status_code}")
            except requests.exceptions.RequestException as exc:
                errors.append(f"unread-count: {exc}")
            stop.wait(0.25)


def _concurrent_overview(base_url, burst_headers, poll_headers, board_id, rounds, analytics_base_url=None):
    """Open the overview once per entry of *burst_headers*, all at once, *rounds* times, timing unread-count meanwhile.

    Each open runs with its own headers, one distinct user each, so the server's per-user limit
    never refuses and any refusal is the global cap's (see ``_evaluate_over_cap``). A 503
    ``analytics_busy`` or 422 ``analytics_too_large`` is an EXPECTED response here (admission
    refusing the opens beyond ANALYTICS_MAX_CONCURRENT and its waiting room), recorded, never an
    error. Returns (outcomes, unread_samples, unread_errors, payload_bytes_of_largest_ok); each
    outcome is (classification, elapsed_s or None for a stall, round).

    With *analytics_base_url* the opens go to the analytics process and unread-count stays on
    *base_url*, as a default install's proxy splits them (#2881).
    """
    url = _route_analytics(_overview_urls(base_url, board_id)[0], analytics_base_url)  # metrics/overview/
    outcomes, lock = [], threading.Lock()
    largest = [0]

    def open_overview(headers, rnd):
        start = time.perf_counter()
        try:
            with requests.Session() as sess:
                sess.headers.update(headers)
                r = sess.get(url, timeout=EXIT_STALL_SECONDS)
            try:
                code = r.json().get("code") if r.status_code != 200 else None
            except (ValueError, AttributeError):
                code = None
            kind = _classify_analytics_response(r.status_code, code, r.headers.get("Retry-After"))
            with lock:
                outcomes.append((kind, time.perf_counter() - start, rnd))
                if kind == "ok":
                    largest[0] = max(largest[0], len(r.content))
        except requests.exceptions.RequestException:
            with lock:
                outcomes.append(("stall", None, rnd))

    samples, errors, stop = [], [], threading.Event()
    poller = threading.Thread(target=_unread_poller, args=(base_url, poll_headers, stop, samples, errors))
    poller.start()
    try:
        for rnd in range(rounds):
            threads = [threading.Thread(target=open_overview, args=(h, rnd)) for h in burst_headers]
            for t in threads:
                t.start()
            for t in threads:
                t.join()
    finally:
        stop.set()
        poller.join()
    return outcomes, samples, errors, largest[0]


def _server_alive(base_url):
    try:
        return requests.get(f"{base_url}/api/health/liveness/", timeout=10).status_code == 200
    except requests.exceptions.RequestException:
        return False


def _burst_users(base_url, burst_headers):
    """How many distinct users the burst's tokens belong to, read from auth/user/ (raises on a failure)."""
    ids = set()
    for headers in burst_headers:
        r = requests.get(base_url + _EXIT_CURRENT_USER_URL, headers=headers, timeout=30)
        r.raise_for_status()
        body = r.json()
        ids.add(body.get("pk", body.get("id", body.get("username"))))
    return len(ids - {None})


def _exit_output(m, records, concurrency, rounds, cap, users, complete=True):
    """The artifact body. Always built, whatever failed: a check that could not run is a failed record.

    ``complete=False`` is the partial body written after each measurement (#2595): no checks
    yet, ``passed`` false, and the figures and failures measured so far, so a run stopped partway
    (a crash, or the job's timeout) still says how far it got.
    """
    if not complete:
        return {
            "measured_at": datetime.now(timezone.utc).isoformat(),
            "mode": "exit-run",
            "complete": False,
            "container_memory_limit_mb": CONTAINER_MEMORY_LIMIT_MB,
            "fixture": m.get("fixture"),
            "concurrent_opens": concurrency, "rounds": rounds, "burst_users": users,
            "analytics_max_concurrent": cap,
            "read_timeout_seconds": EXIT_READ_TIMEOUT_SECONDS,
            "idle_wait_budget_seconds": EXIT_IDLE_WAIT_SECONDS,
            "idle_waits_s": dict(m.get("idle_waits_s", {})),
            "burst": m.get("burst"),
            "measured_so_far": {k: v for k, v in m.items() if k not in ("failures", "idle_waits_s", "fixture", "burst")},
            "failures_so_far": {k: list(v) for k, v in m.get("failures", {}).items()},
            "checks": [],
            "passed": False,
        }
    return {
        "measured_at": datetime.now(timezone.utc).isoformat(),
        "mode": "exit-run",
        "complete": True,
        "container_memory_limit_mb": CONTAINER_MEMORY_LIMIT_MB,
        "fixture": m.get("fixture"),
        "concurrent_opens": concurrency, "rounds": rounds, "burst_users": users,
        "analytics_max_concurrent": cap,
        "responses": m.get("responses", {}),
        "read_timeout_seconds": EXIT_READ_TIMEOUT_SECONDS,
        "idle_wait_budget_seconds": EXIT_IDLE_WAIT_SECONDS,
        "idle_waits_s": m.get("idle_waits_s", {}),
        # Host load and per-request server time over the concurrent burst (#2878).
        "burst": m.get("burst"),
        "checks": records,
        # Informational measurements with no bar yet (#2430); never part of "passed".
        "probes": [_evaluate_summary_probe(m)],
        "passed": all(r["passed"] for r in records),
    }


class _ExitOps:
    """The exit run's real measurements: the *ops* ``_collect_exit_measurements`` runs.

    Everything that touches the server is injected (the session, the timing function, the RSS
    sampler ``peak_of``, the concurrent burst and the liveness probe), so --self-test runs it
    against recording stubs and proves which endpoint each measurement requests and which
    element of ``peak_of``'s (result, peak RSS MB, RSS growth MB) each one returns.
    """

    def __init__(self, session, base_url, board_id, peak_of, concurrent, alive, iterations, warmup,
                 declared=None, time_requests=_time_requests, wait_idle=None, log=print,
                 server_log=None, host_snapshot=_host_load_snapshot):
        self.session, self.peak_of, self._concurrent, self._alive = session, peak_of, concurrent, alive
        self.iterations, self.warmup, self.time_requests = iterations, warmup, time_requests
        self._wait_idle, self._log = wait_idle, log
        self.declared = dict(declared or {})
        self.root = f"{base_url}/api/v1/boards/{board_id}"
        self.endpoints = _aged_endpoints(base_url, board_id)
        self.server_log, self.host_snapshot = server_log, host_snapshot
        # Filled as the measurements run; _collect_exit_measurements copies them into the artifact.
        self.memory, self.burst, self.history_start = {}, None, None

    def _peak(self, check, fn):
        """peak_of(fn), recording the starting RSS and growth under *check* (#2878)."""
        result, hwm, growth = self.peak_of(fn)
        self.memory[check] = {"start_rss_mb": round(hwm - growth, 1), "rss_growth_mb": round(growth, 1)}
        return result, hwm, growth

    def _oldest_movement(self, movement_count):
        """The board's first movement time: the last row of the newest-first history, or None."""
        if not isinstance(movement_count, int) or movement_count < 1:
            return None
        try:
            r = self.session.get(f"{self.root}/movements/?offset={movement_count - 1}",
                                 timeout=EXIT_FIXTURE_TIMEOUT_SECONDS)
            r.raise_for_status()
            return r.json()["results"][-1]["moved_at"]
        except Exception:  # noqa: BLE001 -- recorded as None; the drill-down then fails saying so
            return None

    def fixture(self):
        # The same reads the budget run's aged-board guard uses: the archived page's count, and
        # the active cards /full/ returns.
        archived = self.session.get(f"{self.root}/cards/archived/", timeout=EXIT_FIXTURE_TIMEOUT_SECONDS)
        archived.raise_for_status()
        full = self.session.get(f"{self.root}/full/", timeout=EXIT_FIXTURE_TIMEOUT_SECONDS)
        full.raise_for_status()
        body = full.json()
        # The board's movement count, to tell an over-cap refusal from a defect (#2622). Best effort:
        # unread means None, and an unread count never makes a refusal "expected".
        try:
            moves = self.session.get(f"{self.root}/movements/", timeout=EXIT_FIXTURE_TIMEOUT_SECONDS)
            moves.raise_for_status()
            movement_count = moves.json().get("count")
        except Exception:  # noqa: BLE001 -- recorded as None, never fails the fixture read
            movement_count = None
        self.history_start = self._oldest_movement(movement_count)
        return {**self.declared, "active_cards": len(body.get("cards", [])),
                "swimlane_count": len(body.get("swimlanes", [])),
                "archived_cards": _count_of(archived.json()),
                "movement_count": movement_count,
                "history_start": self.history_start}

    def wait_idle(self):
        # Absent input never passes (#1075): with no probe wired there is no idle wait to skip to.
        if self._wait_idle is None:
            raise ExitServerNotIdle("no analytics-slot probe is wired, so the server was never confirmed idle")
        return self._wait_idle()

    def _time(self, key, warmup):
        url = self.endpoints[key]
        self._log(f"  measuring {key}: {url}")
        return self.time_requests(self.session, url, self.iterations, warmup, timeout=EXIT_REQUEST_TIMEOUT)

    def _time_365(self):
        # One request, no warm-up, its own long timeout (#2606); see EXIT_ANALYTICS_365_TIMEOUT.
        url = self.endpoints["aged_board_analytics_365"]
        self._log(f"  measuring aged_board_analytics_365: {url}")
        return self.time_requests(self.session, url, EXIT_ANALYTICS_365_SAMPLES, 0,
                                  timeout=EXIT_ANALYTICS_365_TIMEOUT)

    def cumulative_flow(self):
        # The whole-history chart, no ``date``: what the Analytics page draws. It is NOT the request
        # the ?date= drill-down below sends (#2595: the first run's ten streamed=... ok lines in the
        # server log were the drill-down's). On a board whose live and recent cards hold more than
        # ANALYTICS_MAX_MOVEMENTS rows the server refuses it with 422, by design; see STATUS_REFUSED.
        return self._time("aged_flow_cumulative_flow", self.warmup)

    def drill_down(self):
        # Peak RSS (the high-water mark) during the ?date= drill-down, on a day inside the seeded
        # history (#2878); then one more read, outside the RSS window, to count the cards it lists.
        day = _history_midpoint_day(self.history_start)
        if day is None:
            raise RuntimeError("the board's oldest movement was not read, so no drill-down day could be picked")
        url = f"{self.root}/metrics/cumulative-flow/?date={day}"
        self.endpoints["aged_flow_cumulative_flow_day"] = url
        peak = self._peak("drill_down_peak_rss_mb", lambda: self._time("aged_flow_cumulative_flow_day", 0))[1]
        listed = self.session.get(url, timeout=EXIT_REQUEST_TIMEOUT)
        listed.raise_for_status()
        return peak, day, _drill_down_cards(listed.json())

    def overview_open(self):
        url = self.endpoints["aged_flow_overview"]
        self._log(f"  measuring aged_flow_overview: {url}")
        one, peak, _ = self._peak("overview_peak_rss_mb", lambda: self.session.get(url, timeout=EXIT_REQUEST_TIMEOUT))
        one.raise_for_status()
        return peak, len(one.content)

    def analytics_365(self):
        # RSS GROWTH, not the peak: #2451's bar is how much one request adds.
        t365, _, growth = self._peak("analytics_365_rss_growth_mb", self._time_365)
        return t365, growth

    def summary_probe(self):
        # board_summary on the scale-100 shape (#2430, from #2432): per-swimlane counts over about
        # 1,000 swimlanes and 12k cards. Latency samples only; see _evaluate_summary_probe.
        return self._time("aged_board_summary", self.warmup)

    def concurrent(self):
        # Host load and the server's own per-request times over the burst (#2878), recorded even
        # when the burst raises.
        before, mark = self.host_snapshot(), _server_log_mark(self.server_log)
        try:
            (outcomes, unread, errors, big), peak, _ = self._peak("concurrent_peak_rss_mb", self._concurrent)
        finally:
            self.burst = {"host_load": _host_load_between(before, self.host_snapshot()),
                          "server_requests": _server_requests_since(self.server_log, mark)}
        return outcomes, unread, errors, big, peak

    def alive(self):
        return self._alive()


def _write_json_atomic(path, obj):
    """Write *obj* as JSON to *path* via a temporary file and a rename, so a kill mid-write never
    leaves a truncated artifact (#2595)."""
    tmp = f"{path}.tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, indent=2)
    os.replace(tmp, path)


def _read_token(path):
    with open(resolve_within(cli_roots(), path), encoding="utf-8") as fh:
        return fh.read().strip()


def run_exit(args):
    """The exit run: absolute bars on the aged board. Returns the process exit code."""
    if not args.analytics_token_file:
        raise RuntimeError("--exit-run needs --analytics-token-file (loadtest_analytics, the aged board's owner).")
    if not args.server_pid_file:
        raise RuntimeError("--exit-run needs --server-pid-file: its RSS bars are measured on the server process.")
    if not args.token_file:
        raise RuntimeError("--exit-run needs --token-file (demo2, who has the seeded notifications): "
                           "unread-count is timed as that user, as loadtest_analytics has none.")
    if not args.exit_burst_token_dir:
        raise RuntimeError("--exit-run needs --exit-burst-token-dir: one token file per distinct member of "
                           "the aged board, one per concurrent overview open.")
    if args.analytics_base_url and not args.analytics_server_pid_file:
        raise RuntimeError("--analytics-base-url needs --analytics-server-pid-file: the RSS bars are measured on "
                           "the process that serves the analytics requests (#2881).")
    if args.analytics_server_pid_file and not args.analytics_base_url:
        raise RuntimeError("--analytics-server-pid-file needs --analytics-base-url: without it every request "
                           "goes to --base-url, so that process's RSS would measure nothing.")
    # Analytics routes go to the analytics process when one is given, as the shipped proxy sends them;
    # everything else (unread-count, full/, movements/, auth) stays on --base-url (#2881).
    session = _RoutingSession(args.analytics_base_url)
    session.headers["Authorization"] = f"Token {_read_token(args.analytics_token_file)}"
    poll_headers = {"Authorization": f"Token {_read_token(args.token_file)}"}
    burst_dir = resolve_within(cli_roots(), args.exit_burst_token_dir)
    burst_tokens = [_read_token(os.path.join(burst_dir, name)) for name in sorted(os.listdir(burst_dir))]
    concurrency = args.exit_concurrent_opens
    if not burst_tokens:
        raise RuntimeError(f"--exit-burst-token-dir {args.exit_burst_token_dir} holds no token files.")
    # Fewer tokens than opens: reuse them, so the run still happens and the over-cap check fails
    # on the user count, recorded, rather than the run stopping here.
    burst_headers = [{"Authorization": f"Token {burst_tokens[i % len(burst_tokens)]}"} for i in range(concurrency)]
    base_url = args.base_url.rstrip("/")
    analytics_base_url = args.analytics_base_url.rstrip("/") if args.analytics_base_url else None
    server_urls = [base_url] + ([analytics_base_url] if analytics_base_url else [])
    for url in server_urls:
        _wait_for_url(f"{url}/api/health/liveness/", timeout=args.startup_timeout)
    # The RSS bars and the idle CPU check read every server process: the single server, or with a
    # second process both the analytics process (it runs the replays) and the main one, so a
    # regression in either can fail them (#2881).
    mems = [_ServerMemory.from_pid_file(args.server_pid_file)]
    if args.analytics_server_pid_file:
        mems.append(_ServerMemory.from_pid_file(args.analytics_server_pid_file))
    if not all(m.enabled for m in mems):
        raise RuntimeError("--exit-run cannot read the server's RSS (needs Linux /proc, same host).")
    board = _find_board(session, base_url, args.aged_board_name)
    # The idle probe's board: the small linked child board (500 cards), also loadtest_analytics's, so
    # one probe costs milliseconds and holds the slot only that long (#2595).
    probe_board = _find_board(session, base_url, args.linked_board_name)
    probe_url = f"{base_url}/api/v1/boards/{probe_board['id']}/{_EXIT_IDLE_PROBE_PATH}"
    users_error = None
    try:
        users = _burst_users(base_url, burst_headers)
    except (requests.exceptions.RequestException, ValueError) as exc:
        users, users_error = 0, (STATUS_ERROR, "could not confirm the burst tokens' users from auth/user/: "
                                 + _failure(exc)[1])
    print(f"Exit run on board {board['id']} ({args.aged_board_name}); container limit {CONTAINER_MEMORY_LIMIT_MB} MB; "
          f"burst of {concurrency} opens as {users} distinct users; "
          + (f"analytics served by a second process at {analytics_base_url}." if analytics_base_url
             else "one server process."))

    def peak_of(fn):
        """Run fn(); return (its result, peak RSS MB during it, RSS growth MB), over every process."""
        return _peak_over(mems, fn)

    def probe():
        return _probe_result(session.get(probe_url, timeout=EXIT_IDLE_PROBE_TIMEOUT))

    def quiet():
        # Above cap 1 only (see EXIT_IDLE_CPU_WINDOW_SECONDS): every server process's CPU over a short window.
        return _all_quiet(mems)

    def wait_idle():
        waited = _wait_for_analytics_slot(probe, cap=args.exit_max_concurrent, quiet=quiet)
        if waited >= EXIT_IDLE_POLL_SECONDS:
            print(f"  waited {waited:.0f}s for the analytics slot to come free", flush=True)
        return waited

    ops = _ExitOps(
        session, base_url, board["id"], peak_of,
        concurrent=lambda: _concurrent_overview(base_url, burst_headers, poll_headers, board["id"], args.exit_rounds,
                                                analytics_base_url),
        alive=lambda: all(_server_alive(url) for url in server_urls),
        iterations=args.aged_iterations, warmup=args.aged_warmup,
        declared=_exit_declared(args),
        wait_idle=wait_idle, log=lambda msg: print(msg, flush=True),
        server_log=resolve_within(cli_roots(), args.exit_server_log) if args.exit_server_log else None,
    )
    out_path = resolve_within(cli_roots(), args.exit_output)

    def checkpoint(partial):
        # #2595: written after every measurement, so a run stopped partway keeps what it measured.
        _write_json_atomic(out_path, _exit_output(partial, [], concurrency, args.exit_rounds,
                                                  args.exit_max_concurrent, users, complete=False))

    m = _collect_exit_measurements(ops, concurrency, args.exit_max_concurrent, users, checkpoint=checkpoint)
    if users_error:
        m["failures"]["over_cap_refused_cleanly"] = users_error
    records = _evaluate_exit_run(m)
    print("\nEXIT RUN RESULTS (absolute bars, #2588)")
    for r in records:
        print(f"  {'PASS' if r['passed'] else 'FAIL'}  [{r.get('status')}] {r['check']}: {r['value']} {r['unit']} (bar {r['bar']})"
              + (f" - {r['detail']}" if r.get("detail") else ""))
        if "start_rss_mb" in r:
            print(f"        start RSS {r['start_rss_mb']} MB, growth {r['rss_growth_mb']} MB")
    if m.get("burst"):
        print(f"  BURST {_format_host_load(m['burst']['host_load'])}")
        for req in m["burst"]["server_requests"] or []:
            print(f"        server {req['endpoint']}: {req['duration_ms']} ms ({req['outcome']})")
    output = _exit_output(m, records, concurrency, args.exit_rounds, args.exit_max_concurrent, users)
    _write_json_atomic(out_path, output)
    for p in output["probes"]:
        print(f"  PROBE [{p['status']}] {p['check']}: {p['value']} {p['unit']} (no bar)"
              + (f" - {p['detail']}" if p.get("detail") else ""))
    print(f"Wrote exit-run results to {out_path}")
    if not output["passed"]:
        print("\nFAIL - exit-run bar(s) not met: " + ", ".join(r["check"] for r in records if not r["passed"]), file=sys.stderr)
        return 1
    print("\nAll exit-run bars met.")
    return 0


def run(args):
    """Run the measurements, then the cleanups, whatever happened in between (#3054)."""
    cleanups = []
    try:
        return _run_measurements(args, cleanups)
    finally:
        _run_cleanups(cleanups)


def _run_measurements(args, cleanups):
    with open(resolve_within(cli_roots(), args.token_file), encoding="utf-8") as fh:
        token = fh.read().strip()

    session = requests.Session()
    session.headers["Authorization"] = f"Token {token}"
    # board_list measures the member-heavy path, which needs a viewer whose
    # access query spans the board's many memberships. The default user is a
    # plain member (only their own membership row is visible to the access
    # filter), so an owner token is used for that scenario and for the card PATCH
    # of ws_access_recheck (#2008).
    sessions = {}
    if args.owner_token_file:
        with open(resolve_within(cli_roots(), args.owner_token_file), encoding="utf-8") as fh:
            owner_session = requests.Session()
            owner_session.headers["Authorization"] = f"Token {fh.read().strip()}"
        sessions["board_list"] = owner_session
    if args.multi_board_token_file:
        with open(resolve_within(cli_roots(), args.multi_board_token_file), encoding="utf-8") as fh:
            multi_session = requests.Session()
            multi_session.headers["Authorization"] = f"Token {fh.read().strip()}"
        sessions["card_search_multi_board"] = multi_session

    _require_checks_token(args.checks_token_file)
    with open(resolve_within(cli_roots(), args.checks_token_file), encoding="utf-8") as fh:
        checks_session = requests.Session()
        checks_session.headers["Authorization"] = f"Token {fh.read().strip()}"

    analytics_session = None
    if args.analytics_token_file:
        with open(resolve_within(cli_roots(), args.analytics_token_file), encoding="utf-8") as fh:
            analytics_session = requests.Session()
            analytics_session.headers["Authorization"] = f"Token {fh.read().strip()}"

    # Fail loudly rather than silently measure board_list as demo2: the committed
    # board_list budget was derived as the owner, so a plain-member run would
    # compare a cheaper path against it and hide a regression (#1767). Measure-only
    # runs (re-deriving) are exempt only in that they never gate; they still need
    # the owner path to produce a valid number, so the requirement is unconditional.
    if "board_list" not in sessions:
        raise RuntimeError(
            "--owner-token-file is required: board_list must be measured as the board owner (#1767)"
        )

    # Same reason for card_search_multi_board (#1810): as demo2 it would time the
    # one-board index walk and report a number that says nothing about the
    # many-board plan.
    _require_multi_board_session(sessions)

    base_url = args.base_url.rstrip("/")
    _wait_for_url(f"{base_url}/api/health/liveness/", timeout=args.startup_timeout)

    board = _find_board(session, base_url, args.board_name)
    board_id = board["id"]

    full = session.get(f"{base_url}/api/v1/boards/{board_id}/full/", timeout=30)
    full.raise_for_status()
    full_data = full.json()
    cards = full_data.get("cards", [])
    if not cards:
        raise RuntimeError(
            f"Board '{args.board_name}' (id={board_id}) has no cards — "
            "cannot exercise the card-timeline endpoint. Re-seed with a "
            "non-trivial --scale."
        )
    # A card roughly in the middle of the cards that passed a gate, not the first or last —
    # avoids accidentally always hitting whichever card the seed command happens to create
    # first (which may have unusually little history), and makes the timeline read gate rows (#2405).
    sample_card = _gated_sample_card(cards)
    sample_card_id = sample_card["id"]
    swimlane_id, label_id = _filter_ids(cards, sample_card)
    fixture = {
        "board_name": args.board_name,
        "board_id": board_id,
        "card_count": len(cards),
        "swimlane_count": len(full_data.get("swimlanes", [])),
    }
    # Prove the multi-board user really is multi-board before timing anything;
    # a seed without --extra-boards would otherwise produce a valid-looking
    # one-board number (#1810).
    multi_board_count = _count_accessible_boards(sessions["card_search_multi_board"], base_url)
    _check_multi_board_count(multi_board_count, args.min_multi_boards)
    fixture["multi_board_accessible_boards"] = multi_board_count
    print(f"Fixture: {fixture}")

    # The movements scenarios need the board's history size (deep offset) and a
    # date inside it; both are read from the live fixture, not hard-coded (#2237).
    first_page = session.get(f"{base_url}/api/v1/boards/{board_id}/movements/", timeout=30)
    first_page.raise_for_status()
    movements_count = first_page.json().get("count")
    deep_offset = _movements_deep_offset(movements_count)
    if deep_offset == 0:
        raise RuntimeError(
            f"Board '{args.board_name}' has {movements_count} movements — too few for the "
            "deep-offset scenario. Re-seed with --scale > 1 (deep movement history)."
        )
    fixture["movement_count"] = movements_count
    moved_after = (datetime.now(timezone.utc) - timedelta(days=30)).date().isoformat()
    endpoints = _endpoints(base_url, board_id, sample_card_id, deep_offset, moved_after)
    # Home's live counts (#3186), as demo3 over every board they can see (200 with --extra-boards).
    home_session = sessions["card_search_multi_board"]
    home_ids = _home_board_ids(home_session, base_url)
    endpoints.update(_home_counts_endpoints(base_url, home_ids))
    sessions["home_attention_counts"] = home_session
    fixture["home_attention_count_boards"] = len(home_ids)
    # Home's My cards (#3192), as demo3, refused when the seed left them nothing assigned.
    endpoints.update(_my_cards_endpoints(base_url))
    sessions["my_cards"] = home_session
    my_cards_probe = home_session.get(endpoints["my_cards"], timeout=30)
    my_cards_probe.raise_for_status()
    my_cards_body = my_cards_probe.json()
    _check_my_cards_body(my_cards_body, MY_CARDS_MIN_COUNT)
    fixture["my_cards_count"] = my_cards_body["count"]

    budgets = {}
    if args.budget_file and not args.measure_only:
        with open(resolve_within(cli_roots(), args.budget_file), encoding="utf-8") as fh:
            budgets = json.load(fh).get("endpoints", {})

    results = {}
    p95_violations = {}     # name -> first-pass p95 violation; re-measured (#2726)
    memory_violations = []  # peak-RSS violations; never re-measured (see _decide_breaches)
    samplers = {}           # name -> the exact sample() the first pass ran, for the re-measure
    pending = []
    server_mem = _ServerMemory.from_pid_file(args.server_pid_file)
    if not server_mem.enabled:
        if not args.server_pid_file:  # from_pid_file already said why when one was given
            print("NOTE: no --server-pid-file; peak memory is NOT measured or gated (#2430).")
        _check_memory_measured(server_mem, budgets)
    _check_analytics_measured(analytics_session, budgets)

    def measure(name, sample, iterations, warmup, extra=None):
        """Run ``sample()`` (a list of ms), then record, print and gate its p95 and peak RSS."""
        print(f"Measuring {name} ({iterations} timed, {warmup} warmup)...")
        if server_mem.enabled:
            server_mem.reset_peak()
            rss_before = server_mem.read()["rss_mb"]
        entry, p95 = _timed(sample)
        entry.update(extra or {})
        mem_line = ""
        if server_mem.enabled:
            after = server_mem.read()
            entry["peak_rss_mb"] = round(after["hwm_mb"], 1)
            entry["rss_growth_mb"] = round(after["hwm_mb"] - rss_before, 1)
            mem_line = f" peak_rss={entry['peak_rss_mb']}MB (+{entry['rss_growth_mb']}MB)"
        budget_ms, pending_ref = _gate_scenario(
            name, (sample, iterations, warmup), entry, p95, budgets,
            p95_violations, memory_violations, samplers, pending)
        results[name] = entry
        print(f"  p50={entry['p50_ms']}ms p95={entry['p95_ms']}ms p99={entry['p99_ms']}ms{mem_line}"
              + (f" (budget {budget_ms}ms)" if budget_ms is not None else " (no budget — measure-only)")
              + f" [{_format_host_load(entry['host_load'])}]")
        if pending_ref:
            print(f"  PENDING BUDGET: {name} is measured but NOT gated until {pending_ref} "
                  "assigns its budget.")
        if server_mem.enabled and entry.get("memory_budget_pending"):
            print(f"  PENDING MEMORY BUDGET: {name} peak RSS is measured but NOT gated until "
                  f"{entry['memory_budget_pending']} assigns its budget.")

    for name, url in endpoints.items():
        sess = sessions.get(name, session)
        measure(name, lambda sess=sess, url=url: _time_requests(sess, url, args.iterations, args.warmup),
                args.iterations, args.warmup)

    # The overview, as a plain member: its two reads fired together on the active-only board (opening the web Overview sends only the first).
    measure(
        "analytics_overview",
        lambda: _fan_out_samples(dict(session.headers), _overview_urls(base_url, board_id),
                                 args.fanout_iterations, args.fanout_warmup),
        args.fanout_iterations, args.fanout_warmup, {"requests_per_sample": len(_OVERVIEW_PATHS)},
    )

    # Aged and linked boards (#2430, #2424): owned by their own user so no existing
    # scenario's data changes; skipped, loudly, when that user has no token.
    if analytics_session is None:
        print("NOTE: no --analytics-token-file; the aged-board and linked-board scenarios "
              "(#2430, #2424) are NOT measured.")
    else:
        aged_board = _find_board(analytics_session, base_url, args.aged_board_name)
        linked_board = _find_board(analytics_session, base_url, args.linked_board_name)
        archived_page = analytics_session.get(
            f"{base_url}/api/v1/boards/{aged_board['id']}/cards/archived/", timeout=60)
        archived_page.raise_for_status()
        archived_count = _count_of(archived_page.json())
        if not isinstance(archived_count, int) or archived_count < args.min_aged_archived:
            raise RuntimeError(
                f"The aged board has {archived_count} archived cards, fewer than "
                f"--min-aged-archived={args.min_aged_archived}. Seed with "
                "`manage.py seed_demo_data --force --scale N --aged-generations G` (#2430)."
            )
        linked_full = analytics_session.get(f"{base_url}/api/v1/boards/{linked_board['id']}/full/", timeout=60)
        linked_full.raise_for_status()
        linked_cards = linked_full.json().get("cards", [])
        if len(linked_cards) < args.min_linked_cards or not all(c.get("parent") for c in linked_cards):
            raise RuntimeError(
                f"The linked board has {len(linked_cards)} cards (need >= {args.min_linked_cards}, "
                "all with a parent). Seed with `manage.py seed_demo_data --force --scale N "
                "--linked-boards` (#2424)."
            )
        cv_board = _find_board(analytics_session, base_url, args.children_view_board_name)
        cv_page = analytics_session.get(_children_view_endpoints(base_url, cv_board["id"])["children_view"], timeout=120)
        cv_page.raise_for_status()
        cv_body = cv_page.json()
        cv_rows = cv_body.get("rows", cv_body.get("results"))
        if not isinstance(cv_rows, list) or len(cv_rows) == 0:
            raise RuntimeError(
                "children-view on the children-view board returned no parent rows. Seed with "
                "`manage.py seed_demo_data --force --scale N --linked-boards` (#2538)."
            )
        fixture["children_view_board_id"] = cv_board["id"]
        values_board = _find_board(analytics_session, base_url, args.computed_values_board_name)
        values_defs = analytics_session.get(
            f"{base_url}/api/v1/boards/{values_board['id']}/computed-values/", timeout=60)
        values_defs.raise_for_status()
        _check_computed_values_fixture(values_defs.json())
        fixture["computed_values_board_id"] = values_board["id"]
        fixture["aged_board_id"] = aged_board["id"]
        fixture["aged_archived_cards"] = archived_count
        fixture["linked_board_id"] = linked_board["id"]
        fixture["linked_cards"] = len(linked_cards)
        print(f"Fixture (aged/linked): {{'aged_archived_cards': {archived_count}, "
              f"'linked_cards': {len(linked_cards)}}}")

        for name, url in _linked_endpoints(base_url, linked_board["id"]).items():
            measure(name, lambda url=url: _time_requests(analytics_session, url, args.iterations, args.warmup),
                    args.iterations, args.warmup)
        for name, url in _computed_values_endpoints(base_url, values_board["id"]).items():
            measure(name, lambda url=url: _time_requests(analytics_session, url, args.iterations, args.warmup),
                    args.iterations, args.warmup)
        # #2745: one untimed page-1 read per board checks the fixture and gives the sort field
        # (the first dimension in field order) and page 1's cursor.
        matrix_reads = {}
        for key, board_name, min_cards in (
            ("big", args.dimension_matrix_board_name, DIMENSION_MATRIX_CARDS),
            ("small", args.dimension_matrix_small_board_name, DIMENSION_MATRIX_SMALL_CARDS),
        ):
            matrix_board = _find_board(analytics_session, base_url, board_name)
            probe = analytics_session.get(
                f"{base_url}/api/v1/boards/{matrix_board['id']}/dimension-matrix/", timeout=60)
            probe.raise_for_status()
            _check_dimension_matrix_fixture(probe.json(), min_cards)
            sort_field = probe.json()["dims"][0]
            page1 = analytics_session.get(
                f"{base_url}/api/v1/boards/{matrix_board['id']}/dimension-matrix/?group=column&sort={sort_field}:age",
                timeout=60)
            page1.raise_for_status()
            matrix_reads[key] = (matrix_board["id"], sort_field, page1.json()["next_cursor"])
            fixture[f"dimension_matrix_{key}_board_id"] = matrix_board["id"]
            fixture[f"dimension_matrix_{key}_cards"] = probe.json()["total"]
        (big_id, big_field, big_cursor), (small_id, small_field, _c) = matrix_reads["big"], matrix_reads["small"]
        for name, url in _dimension_matrix_endpoints(base_url, big_id, small_id, big_field, small_field,
                                                     big_cursor).items():
            measure(name, lambda url=url: _time_requests(analytics_session, url, args.iterations, args.warmup),
                    args.iterations, args.warmup)
        # Each request is a full recompute of 500 parents x ~100 children: the aged iteration
        # count, not the default 40.
        for name, url in _children_view_endpoints(base_url, cv_board["id"]).items():
            measure(name, lambda url=url: _time_requests(analytics_session, url, args.aged_iterations, args.aged_warmup),
                    args.aged_iterations, args.aged_warmup)
        # Few iterations: each aged request costs seconds, and p95 over ten samples is
        # the slowest one, which is what a "does it still fit" gate wants anyway.
        # The drill-down day comes from the seeded history and is read once, untimed, just before
        # aged_flow_cumulative_flow_day is measured; an empty one fails the run there, not a fast read (#2884).
        drill_day, drill_cards, _aged_urls = _run_aged_scenarios(
            analytics_session, f"{base_url}/api/v1/boards/{aged_board['id']}",
            lambda day: _aged_endpoints(base_url, aged_board["id"], day),
            lambda name, url: measure(
                name, lambda: _time_requests(analytics_session, url, args.aged_iterations, args.aged_warmup),
                args.aged_iterations, args.aged_warmup))
        fixture["aged_drill_down_day"] = drill_day
        fixture["aged_drill_down_cards"] = drill_cards
        measure(
            "aged_analytics_overview",
            lambda: _fan_out_samples(dict(analytics_session.headers), _overview_urls(base_url, aged_board["id"]),
                                     args.fanout_iterations, args.fanout_warmup),
            args.fanout_iterations, args.fanout_warmup, {"requests_per_sample": len(_OVERVIEW_PATHS)},
        )
        # #3054: take the share link the seed issued (a token cannot create one, #3606) and read it
        # with no credentials. SHARE_BOARD_CACHE_TTL_SECONDS=0 is set on the CI job, so each request
        # builds the body. After the aged scenarios so their committed peak-RSS budgets see no extra
        # server heap (the #2785 rule). The revoke is a cleanup callback run by run() after the
        # second pass: the #2726 re-measure re-runs this sampler with the same token, so revoking
        # here would turn every re-measure into a 404 (a guaranteed second breach).
        _check_share_throttle_headroom(args.iterations, args.warmup)
        share_board = _find_board(analytics_session, base_url, args.share_link_board_name)
        full = analytics_session.get(f"{base_url}/api/v1/boards/{share_board['id']}/full/", timeout=60)
        full.raise_for_status()
        share_token = full.json().get("share_token")
        if not share_token:
            raise RuntimeError("The share-link board has no share link; seed it with --share-link-board (#3054).")
        cleanups.append(_share_revoker(analytics_session, base_url, share_board["id"]))
        public_session = requests.Session()
        _share_urls = _share_link_endpoints(base_url, share_token)
        first = public_session.get(next(iter(_share_urls.values())), timeout=60)
        first.raise_for_status()
        _check_share_link_fixture(first.json())
        fixture["share_link_board_id"] = share_board["id"]
        for name, url in _share_urls.items():
            measure(name, lambda url=url: _time_requests(public_session, url, args.iterations, args.warmup),
                    args.iterations, args.warmup)

    # #2785: parameter variants on the load-test board, as the plain member. LAST, so no
    # earlier scenario's server heap (and so peak RSS) changes. The analytics ones take the
    # aged iteration count to keep the job's runtime down; the movements pages are cheap and
    # take the same count as the other movements scenarios.
    filtered = _filtered_endpoints(base_url, board_id, swimlane_id, label_id, datetime.now(timezone.utc).date())
    swimlane_page = session.get(filtered["board_movements_swimlane"], timeout=30)
    swimlane_page.raise_for_status()
    if not swimlane_page.json().get("count"):
        raise RuntimeError(
            f"Swimlane {swimlane_id} has no movements, so board_movements_swimlane would time an empty page (#2785)."
        )
    fixture["filter_swimlane_id"] = swimlane_id
    fixture["filter_label_id"] = label_id
    for name, url in filtered.items():
        cheap = name in _FILTERED_MOVEMENT_SCENARIOS
        iterations = args.iterations if cheap else args.aged_iterations
        warmup = args.warmup if cheap else args.aged_warmup
        measure(name, lambda url=url, iterations=iterations, warmup=warmup:
                _time_requests(session, url, iterations, warmup), iterations, warmup)

    # #3148: the group move preview, on its own group subtree. After everything else, so no
    # earlier scenario's server heap changes.
    if analytics_session is not None:
        move_group = _find_group(analytics_session, base_url, MOVE_PREVIEW_GROUP_NAME)
        move_target = _find_group(analytics_session, base_url, MOVE_PREVIEW_TARGET_GROUP_NAME)
        move_urls = _move_preview_endpoints(base_url, move_group["id"], move_target["id"])
        preview = analytics_session.get(move_urls["move_preview"], timeout=60)
        preview.raise_for_status()
        _check_move_preview_fixture(preview.json())
        fixture["move_preview_group_id"] = move_group["id"]
        fixture["move_preview_cards_to_unassign"] = preview.json()["cards_assigned_to_losers"]
        for name, url in move_urls.items():
            measure(name, lambda url=url: _time_requests(analytics_session, url, args.iterations, args.warmup),
                    args.iterations, args.warmup)

    # #3503: Home's My checks, as its own account. After the other HTTP reads (the #2884 rule).
    checks_urls = _my_checks_endpoints(base_url)
    checks_probe = checks_session.get(checks_urls["my_checks"], timeout=60)
    checks_probe.raise_for_status()
    _check_my_checks_body(checks_probe.json(), MY_CHECKS_MIN_COUNT)
    fixture["my_checks_count"] = checks_probe.json()["count"]
    for name, url in checks_urls.items():
        measure(name, lambda url=url: _time_requests(checks_session, url, args.iterations, args.warmup),
                args.iterations, args.warmup)

    # #3620: the 1.3 group and flow reads. After every earlier read, so no committed peak-RSS
    # budget sees a different server heap.
    extra = {
        "board_list_multi_board": (sessions["card_search_multi_board"], f"{base_url}/api/v1/boards/"),
        "flow_forecast": (session, f"{base_url}/api/v1/boards/{board_id}/metrics/forecast/?cards=20"),
    }
    if analytics_session is not None:
        group_urls = _group_read_endpoints(
            base_url, _find_group(analytics_session, base_url, MOVE_PREVIEW_GROUP_NAME)["id"],
            _find_group(analytics_session, base_url, MOVE_SOURCE_GROUP_NAME)["id"])
        board_urls = _board_read_endpoints(
            base_url, _find_board(analytics_session, base_url, READS_BOARD_NAME)["id"],
            _find_board(analytics_session, base_url, CHILDREN_VIEW_CHILD_BOARD_NAME)["id"])
        for name, url in {**group_urls, **board_urls}.items():
            probe = analytics_session.get(url, timeout=60)
            probe.raise_for_status()
            _check_read_body(name, probe.json())
            extra[name] = (analytics_session, url)
    for name, (sess, url) in extra.items():
        measure(name, lambda sess=sess, url=url: _time_requests(sess, url, args.iterations, args.warmup),
                args.iterations, args.warmup)

    def write_output(remeasure_record):
        output = {
            "measured_at": datetime.now(timezone.utc).isoformat(),
            "fixture": fixture,
            "iterations": args.iterations,
            "warmup": args.warmup,
            "results": results,
            "remeasure": remeasure_record,
        }
        if args.output:
            out_path = resolve_within(cli_roots(), args.output)
            with open(out_path, "w", encoding="utf-8") as fh:
                json.dump(output, fh, indent=2)
            print(f"Wrote results to {out_path}")

    # Second pass (#2726): only after the whole first pass, so the re-measure is minutes
    # away from whatever contended the first; only p95 breaches, never memory. One
    # quiet-host wait budget covers it and the WebSocket pass below.
    quiet_host = _QuietHost()
    violations, recovered = _second_pass(
        p95_violations, memory_violations, samplers, results, budgets, write_output, quiet_host)

    # #2008: WebSocket fan-out under the access re-check, sockets as the plain member and the
    # write as the owner. Last of all, after the second pass wrote the artifact: its sockets grow
    # the server heap, and a socket failure must not cost the HTTP verdict. It rewrites a card
    # title, so not the timeline scenarios' card, whose history a re-measure reads.
    ws_record = _remeasure_summary(p95_violations, recovered)
    ws_card_id = next(c["id"] for c in cards if c["id"] != sample_card_id)
    fixture["ws_sockets"] = WS_SOCKETS
    ws_samples = {
        name: lambda: _time_ws_fanout(session, sessions["board_list"], base_url, board_id, ws_card_id,
                                      args.iterations, args.warmup)
        for name in _WS_SCENARIOS
    }
    violations.extend(_ws_pass(measure, ws_samples, args.iterations, args.warmup, budgets,
                               p95_violations, samplers, results, ws_record, write_output,
                               quiet_host))

    if args.measure_only:
        print("\n--measure-only: not evaluating budgets. Use these p95 numbers "
              "(x1.3-1.5) to (re-)derive backend/nightly-load-test-baseline.json.")
        return 0

    for name, ref, value in pending:
        what = f"{value}MB" if name.endswith("(peak RSS)") else f"p95={value}ms"
        print(f"\nWARNING: PENDING BUDGET — {name} {what} is not gated; "
              f"{ref} assigns the budget.", file=sys.stderr)

    # ws_record's list, not `recovered`: it holds the HTTP recoveries plus the WebSocket ones.
    for line in _recovered_warning_lines(results, ws_record["recovered"]):
        print(line, file=sys.stderr)

    if violations:
        print("\nFAIL — budget exceeded:", file=sys.stderr)
        for v in violations:
            print(f"  - {v}", file=sys.stderr)
        return 1

    if pending:
        print(f"\nAll budgeted endpoints within budget ({len(pending)} pending, NOT gated: "
              + ", ".join(n for n, _, _ in pending) + ").")
    else:
        print("\nAll endpoints within budget.")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base-url", default="http://localhost:8000")
    # Not required=True at the argparse level so --self-test (#1093's house
    # rule — see docs/development/ci-gates.md) can run standalone, with no
    # live server or token file. Presence is validated in run() instead.
    parser.add_argument("--token-file", default=None, help="Path to a raw PAT (see manage.py provision_fuzz_token).")
    parser.add_argument(
        "--owner-token-file", default=None,
        help="PAT for the board OWNER: the board_list scenario (#1723) and the card PATCH of "
             "ws_access_recheck (#2008). Required.",
    )
    parser.add_argument(
        "--multi-board-token-file", default=None,
        help="PAT for demo3 (owner of the --extra-boards fixture), used only for the "
             "card_search_multi_board scenario (#1810). Required.",
    )
    parser.add_argument(
        "--min-multi-boards", type=int, default=50,
        help="Fail if the multi-board user can access fewer boards than this (default: 50).",
    )
    parser.add_argument(
        "--checks-token-file", default=None,
        help="PAT for loadtest_checks (seed_demo_data --owned-checks-boards), used only for the "
             "my_checks scenario (#3503). Required.",
    )
    parser.add_argument(
        "--analytics-token-file", default=None,
        help="PAT for loadtest_analytics, the sole member of the aged and linked boards "
             "(#2430, #2424). Without it those scenarios are skipped, loudly.",
    )
    parser.add_argument("--aged-board-name", default="Visiban Load Test Aged Board")
    parser.add_argument("--linked-board-name", default="Visiban Load Test Linked Board")
    parser.add_argument("--children-view-board-name", default="Visiban Load Test Children View Board")
    parser.add_argument("--share-link-board-name", default="Visiban Load Test Share Link Board")
    parser.add_argument("--computed-values-board-name", default="Visiban Load Test Computed Values Board")
    parser.add_argument("--dimension-matrix-board-name", default="Visiban Load Test Dimension Matrix Board")
    parser.add_argument("--dimension-matrix-small-board-name", default="Visiban Load Test Dimension Matrix 500 Board")
    parser.add_argument(
        "--min-aged-archived", type=int, default=1000,
        help="Fail if the aged board has fewer archived cards than this (default: 1000).",
    )
    parser.add_argument(
        "--min-linked-cards", type=int, default=500,
        help="Fail if the linked board has fewer cards than this, or any lacks a parent (default: 500).",
    )
    parser.add_argument("--aged-iterations", type=int, default=10,
                        help="Timed requests per aged-board scenario (default: 10; each costs seconds).")
    parser.add_argument("--aged-warmup", type=int, default=2)
    parser.add_argument("--fanout-iterations", type=int, default=10,
                        help="Timed overview fan-outs per board (default: 10).")
    parser.add_argument("--fanout-warmup", type=int, default=2)
    parser.add_argument(
        "--server-pid-file", default=None,
        help="File holding the server's PID. Enables peak-RSS measurement (Linux, same host) (#2430).",
    )
    parser.add_argument("--analytics-base-url", default=None,
                        help="Exit run: send the analytics routes (_ANALYTICS_PROCESS_PATH_REGEX) here, as a default "
                             "install's proxy sends them to its analytics process; everything else uses --base-url "
                             "(#2881). Needs --analytics-server-pid-file.")
    parser.add_argument("--analytics-server-pid-file", default=None,
                        help="Exit run, with --analytics-base-url: the analytics process's PID file. The RSS bars "
                             "and the idle CPU check read it as well as --server-pid-file's process, so "
                             "either can fail them.")
    parser.add_argument("--board-name", default="Visiban Load Test Board")
    parser.add_argument("--budget-file", default="backend/nightly-load-test-baseline.json")
    parser.add_argument("--output", default="nightly-load-test-results.json")
    parser.add_argument("--iterations", type=int, default=40, help="Timed requests per endpoint (default: 40).")
    parser.add_argument("--warmup", type=int, default=5, help="Untimed requests per endpoint before measuring (default: 5).")
    parser.add_argument("--startup-timeout", type=int, default=60)
    parser.add_argument(
        "--exit-run", action="store_true",
        help="The Analytics beta-exit stress run (#2588): absolute pass/fail bars on the aged board, "
             "not the baseline budgets. Needs --analytics-token-file and --server-pid-file.",
    )
    parser.add_argument("--exit-output", default="nightly-load-test-exit-run.json")
    parser.add_argument("--exit-server-log", default=None,
                        help="The exit-run server's log file; its analytics.replay lines give per-request server "
                             "time over the burst. Without it that field is null (#2878).")
    parser.add_argument("--exit-concurrent-opens", type=int, default=EXIT_DEFAULT_CONCURRENT_OPENS,
                        help="Overview opens fired together for the concurrent scenario, one per distinct user "
                             f"(default: {EXIT_DEFAULT_CONCURRENT_OPENS}); must exceed the cap plus "
                             f"{EXIT_SERVER_MAX_WAITERS} waiters.")
    parser.add_argument("--exit-burst-token-dir", default=None,
                        help="Directory of token files, one per distinct member of the aged board; the "
                             "concurrent opens run one per token, so the per-user limit never refuses.")
    parser.add_argument("--fixture-scale", type=int, default=None,
                        help="The seed's --scale, recorded in the exit-run artifact (the check reads the board).")
    parser.add_argument("--fixture-aged-generations", type=int, default=None,
                        help="The seed's --aged-generations, recorded in the exit-run artifact.")
    parser.add_argument("--exit-rounds", type=int, default=3,
                        help="How many times that burst is repeated (default: 3).")
    parser.add_argument("--exit-max-concurrent", type=int, default=1,
                        help="The server's ANALYTICS_MAX_CONCURRENT (default 1, the shipped value); the burst must exceed it.")
    parser.add_argument("--exit-max-movements", type=int, default=EXIT_DEFAULT_MAX_MOVEMENTS,
                        help="The exit-run server's ANALYTICS_MAX_MOVEMENTS (default 150000, the shipped value): "
                             "a 422 analytics_too_large on the overview open or the whole-history cumulative flow "
                             "passes as an expected refusal only "
                             "when the board's movement count is over it (#2622).")
    parser.add_argument(
        "--measure-only",
        action="store_true",
        help="Print/record p50/p95/p99 without loading or evaluating a budget file. "
             "Used to (re-)derive the committed baseline, never in the gating nightly job.",
    )
    parser.add_argument(
        "--self-test",
        action="store_true",
        help="Prove the percentile/budget-comparison detection logic still fires on a "
             "known-bad and known-good input, then exit. Touches no network or database; reads only the committed "
             "baseline and the two admission limits in backend/boards/services/analytics_admission.py.",
    )
    args = parser.parse_args()

    if args.self_test:
        sys.exit(_self_test())

    if not args.token_file and not args.exit_run:
        print("FAIL: --token-file is required (unless --self-test or --exit-run).", file=sys.stderr)
        sys.exit(1)

    try:
        sys.exit(run_exit(args) if args.exit_run else run(args))
    except (RuntimeError, requests.exceptions.RequestException, OSError, PathEscapeError) as exc:
        print(f"\nFAIL: {exc}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
