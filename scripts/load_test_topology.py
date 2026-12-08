# gate-selftest-exempt: helper module, not a gate; its checks run in scripts/nightly_load_test.py --self-test
"""Server topology variants for the exit-run load test (temporary experiment).

Variables (all read by scripts/nightly_load_test.py, CI job `nightly-load-test`):

  LOAD_TEST_ARMS             comma list of arms to run in ONE job, seeding once and restarting the
                             server between arms. Unset or empty: today's exit run, unchanged.
                             Arms: A (baseline), B (interpreter switch interval), C (two processes),
                             C-pinned (C, both processes pinned to one core with taskset).
  LOAD_TEST_SWITCH_INTERVAL  arm B only: seconds passed to sys.setswitchinterval (default 0.001),
                             applied by a generated sitecustomize.py on PYTHONPATH (a temp dir,
                             never part of the backend package).
  LOAD_TEST_SECOND_MAX_CONCURRENT
                             arms C and C-pinned: ANALYTICS_MAX_CONCURRENT of the second process
                             (default: the main process's value).
  LOAD_TEST_EXIT_CONCURRENT_OPENS
                             with LOAD_TEST_ARMS set, a comma list such as 1,2,4,8 (each count is
                             measured, LOAD_TEST_EXIT_ROUNDS rounds each).

Pure helpers only (stdlib), so the self-test in nightly_load_test.py can drive them without a server.
"""

import os
import shutil
import statistics
import subprocess
import time

ARMS = ("A", "B", "C", "C-pinned")
DEFAULT_ARMS = ("A",)
DEFAULT_SWITCH_INTERVAL = 0.001
MAIN_PORT = 8000
SECOND_PORT = 8001
MICROBENCH_ITERATIONS = 3_000_000
MICROBENCH_RUNS = 3


def parse_arms(text):
    """The arms named by *text* ("A,B,C"), in order, without repeats. Empty or None: the default (A)."""
    if text is None or not str(text).strip():
        return list(DEFAULT_ARMS)
    arms = []
    for raw in str(text).split(","):
        arm = raw.strip()
        if arm not in ARMS:
            raise ValueError(f"unknown arm {arm!r}; choose from {', '.join(ARMS)}")
        if arm not in arms:
            arms.append(arm)
    return arms


def parse_opens(text):
    """Concurrent-open counts from "1,2,4,8" (or "8"), ascending as given, positive integers."""
    counts = []
    for raw in str(text).split(","):
        raw = raw.strip()
        if not raw.isdigit() or int(raw) < 1:
            raise ValueError(f"bad concurrent-opens value {raw!r} in {text!r}")
        counts.append(int(raw))
    if not counts:
        raise ValueError("no concurrent-opens counts")
    return counts


def parse_switch_interval(text):
    if text is None or not str(text).strip():
        return DEFAULT_SWITCH_INTERVAL
    value = float(text)
    if value <= 0:
        raise ValueError(f"switch interval must be positive, got {value}")
    return value


def sitecustomize_text(interval, marker_path):
    """Source of a sitecustomize.py that sets the interpreter switch interval.

    The effective value is written to *marker_path* so the run can record that the file was
    imported by the server process, not only that it was generated.
    """
    return (
        "import sys\n"
        f"sys.setswitchinterval({float(interval)!r})\n"
        f"with open({str(marker_path)!r}, 'a', encoding='utf-8') as _fh:\n"
        "    _fh.write(repr(sys.getswitchinterval()) + '\\n')\n"
    )


def write_sitecustomize(directory, interval):
    """Write sitecustomize.py into *directory*; returns (module path, marker path)."""
    marker = os.path.join(directory, "switch_interval_applied.txt")
    path = os.path.join(directory, "sitecustomize.py")
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(sitecustomize_text(interval, marker))
    return path, marker


def server_specs(arm, main_max, second_max, interval, sitecustomize_dir, have_taskset):
    """What to start for *arm*: a list of dicts {name, port, max_concurrent, pinned, pythonpath_dir}.

    The first spec is always the main process on 8000 (everything but the overview requests);
    arms C and C-pinned add the second process on 8001 (overview requests only). Raises when
    C-pinned is asked for without taskset, so the caller records a reason instead of measuring
    an unpinned run under that name.
    """
    if arm not in ARMS:
        raise ValueError(f"unknown arm {arm!r}")
    pinned = arm == "C-pinned"
    if pinned and not have_taskset:
        raise RuntimeError("taskset is not installed")
    main = {"name": "main", "port": MAIN_PORT, "max_concurrent": main_max, "pinned": pinned,
            "pythonpath_dir": sitecustomize_dir if arm == "B" else None}
    specs = [main]
    if arm in ("C", "C-pinned"):
        specs.append({"name": "analytics", "port": SECOND_PORT, "max_concurrent": second_max, "pinned": pinned,
                      "pythonpath_dir": None})
    return specs


def daphne_argv(spec):
    argv = ["daphne", "-b", "0.0.0.0", "-p", str(spec["port"]), "visiban.asgi:application"]
    return ["taskset", "-c", "0"] + argv if spec["pinned"] else argv


def server_env(spec, base_env, malloc_arena_max):
    """The environment of one server process: the job's, plus the exit-run server settings."""
    env = dict(base_env)
    env.update({"DEBUG": "False", "ANALYTICS_MAX_CONCURRENT": str(spec["max_concurrent"]),
                "CORS_ALLOWED_ORIGINS": "https://loadtest.invalid"})
    if malloc_arena_max is not None:
        env["MALLOC_ARENA_MAX"] = str(malloc_arena_max)
    if spec["pythonpath_dir"]:
        existing = env.get("PYTHONPATH")
        env["PYTHONPATH"] = spec["pythonpath_dir"] + (os.pathsep + existing if existing else "")
    return env


def route_base_url(path, overview_paths, base_url, analytics_base_url):
    """The base URL a request for *path* goes to: only the overview paths use *analytics_base_url*."""
    if analytics_base_url and path in overview_paths:
        return analytics_base_url
    return base_url


def start_server(spec, cwd, env, log_path, pid_path):
    """Start one daphne (taskset execs, so the PID is daphne's); write its PID file; return the Popen."""
    with open(log_path, "ab") as log:
        proc = subprocess.Popen(daphne_argv(spec), cwd=cwd, env=env, stdout=log, stderr=subprocess.STDOUT)
    with open(pid_path, "w", encoding="utf-8") as fh:
        fh.write(str(proc.pid))
    return proc


def stop_pid(pid, timeout=30):
    """SIGTERM the process, wait for it to exit, SIGKILL after *timeout* seconds. Never raises on a gone PID."""
    import signal
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return
        try:
            os.waitpid(pid, os.WNOHANG)  # reaps it when it is our child; a ChildProcessError otherwise
        except ChildProcessError:
            pass
        time.sleep(0.5)
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def read_first_line(path):
    try:
        with open(path, encoding="utf-8") as fh:
            return fh.readline().strip() or None
    except OSError:
        return None


def microbench_ms():
    """Median of MICROBENCH_RUNS timings (ms) of a fixed pure-Python arithmetic loop."""
    timings = []
    for _ in range(MICROBENCH_RUNS):
        start = time.perf_counter()
        total = 0
        for i in range(MICROBENCH_ITERATIONS):
            total += (i * 7 + 3) % 11
        timings.append((time.perf_counter() - start) * 1000)
    return {"iterations": MICROBENCH_ITERATIONS, "runs_ms": [round(t, 1) for t in timings],
            "median_ms": round(statistics.median(timings), 1)}


def runner_facts(read_text=read_first_line, run=subprocess.run):
    """What explains the runner's speed: cores, cgroup CPU limit, CPU model, load and a fixed benchmark."""
    facts = {"nproc": os.cpu_count(), "cgroup_cpu_max": None, "lscpu_model": None, "loadavg": None}
    if hasattr(os, "sched_getaffinity"):
        facts["usable_cpus"] = len(os.sched_getaffinity(0))
    for path in ("/sys/fs/cgroup/cpu.max", "/sys/fs/cgroup/cpu/cpu.cfs_quota_us"):
        value = read_text(path)
        if value:
            facts["cgroup_cpu_max"] = value
            break
    try:
        out = run(["lscpu"], capture_output=True, text=True, timeout=10).stdout
        facts["lscpu_model"] = next((ln.split(":", 1)[1].strip() for ln in out.splitlines()
                                     if ln.startswith("Model name")), None)
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        facts["loadavg"] = [round(x, 2) for x in os.getloadavg()]
    except OSError:
        pass
    facts["microbench"] = microbench_ms()
    return facts


def have_taskset():
    return shutil.which("taskset") is not None


def summary_lines(arms_result, min_unread_samples, opens_key):
    """The decision table printed to the job log: one line per arm, plus a header. Pure; never enforces."""
    base = (arms_result.get("A") or {}).get("by_opens", {}).get(str(opens_key), {})
    base_ov = base.get("overview_p95_ms")
    lines = [f"TOPOLOGY ARMS at {opens_key} concurrent opens (informational, nothing enforced)",
             f"  {'arm':<9} {'unread p95 ms':>14} {'samples':>8} {'>= min':>7} {'overview p95 ms':>16} {'vs A':>7}"]
    for arm, res in arms_result.items():
        if res.get("skipped"):
            lines.append(f"  {arm:<9} skipped: {res['skipped']}")
            continue
        cell = res.get("by_opens", {}).get(str(opens_key), {})
        unread, samples, ov = cell.get("unread_p95_ms"), cell.get("unread_samples"), cell.get("overview_p95_ms")
        enough = "n/a" if samples is None else ("yes" if samples >= min_unread_samples else "NO")
        rel = f"{ov / base_ov:.2f}x" if ov is not None and base_ov else "n/a"
        fmt = lambda v: "n/a" if v is None else f"{v:.0f}"  # noqa: E731
        lines.append(f"  {arm:<9} {fmt(unread):>14} {'n/a' if samples is None else samples:>8} {enough:>7} "
                     f"{fmt(ov):>16} {rel:>7}")
    return lines
