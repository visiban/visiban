"""mutmut hooks and target list for the weekly backend-mutation job (#1384). Not imported by Django.

One table, ``TARGETS``, says what the weekly job mutates: the source file, the
test files each mutant runs against, an optional class to restrict the run to,
and how many parallel CI jobs (shards) the target is split across. Everything
else is derived from it:

* ``python mutmut_config.py run`` is the CI driver. GitLab's ``parallel: N``
  gives each job ``CI_NODE_INDEX`` (1-based) of ``CI_NODE_TOTAL``; ``slot()``
  maps that to one (target, shard) pair, so the CI file never repeats a test
  list. ``CI_NODE_TOTAL`` must equal the sum of the shard counts, or the job
  stops before mutating anything.
* ``python mutmut_config.py expect-shards`` prints the ``name=N,...`` spec the
  report job hands to ``check_mutation_score.py --expect-shards``.
* ``python mutmut_config.py self-test --ci-file ../.gitlab-ci.yml`` (run on MRs
  by the ``mutation-score-selftest`` member of ``lint-selftests-python``) checks every path, test file and class exists
  and that the CI file's ``parallel:`` matches, so a renamed test file or a new
  shard fails on the MR rather than a week later.

``pre_mutation`` is mutmut 2.x's per-mutant hook. mutmut is single-process, so a
target is split across jobs by mutant: the target's mutants, in (line, index)
order, are dealt round-robin, so shard k of N mutates the mutants whose ordinal
is ``k`` modulo N and every shard gets the same count, give or take one. (An
earlier ``line_index % N`` split left some shards twice as full as others,
because mutants cluster on a few lines.) A target with a ``scope`` class only
deals the mutants inside that class and skips the rest; the range is computed
from the code with ``ast`` on every run, never hardcoded, because the class
moves whenever ``models.py`` changes. With ``MUTATION_TARGET`` set but no
``MUTATION_SHARD`` (a hand run), every mutant of the target runs; the CI driver
always sets ``MUTATION_SHARD``. Outside CI with no ``MUTATION_TARGET`` the
hook falls back to a bare ``MUTATION_SHARDS``/``MUTATION_SHARD`` split by line
(one shard and all lines when those are unset too), so a hand run with
``--paths-to-mutate`` behaves as before.
"""

from __future__ import annotations

import ast
import os
import shutil
import signal
import subprocess
from collections import Counter
from collections.abc import Callable
import sys
import time
from dataclasses import dataclass
from pathlib import Path

BACKEND = Path(__file__).resolve().parent
TESTS_DIR = "boards/tests/"


@dataclass(frozen=True)
class Target:
    name: str
    path: str  # relative to backend/
    tests: tuple[str, ...]  # file names under boards/tests/
    shards: int
    scope: str | None = None  # a top-level class in `path`; None means the whole module


_RBAC_TESTS = (
    "test_rbac.py",
    "test_rbac_boundaries.py",
    "test_explicit_permissions.py",
    "test_permissions_unit_mutation_gaps.py",
    # #2517: card-detail extension registry, admin-only events, absent-subject denial.
    "test_permissions_mutation_gaps_2517.py",
    # #2772: sibling-frame predicate, audience gate, group-derived role.
    "test_permissions_mutation_gaps_2772.py",
    # #3276: group_derived_board_roles (the bulk lookup the member import uses).
    "test_mutation_gaps_3276.py",
    # #3276: who reads an admin-only swimlane field's thresholds (#2217).
    "test_swimlane_field_thresholds_2217.py",
)
# The movement-record suites: the six files the CardMovement re-measure used (2026-10-08).
_MOVEMENT_TESTS = (
    "test_card_services.py",
    "test_card_move.py",
    "test_card_archiving.py",
    "test_card_mutation_hooks.py",
    "test_card_edge_cases.py",
    "test_movement_record_mutation_gaps.py",
    # #2517: the null= of the three gate-position columns (NULL rows survive exclude()).
    "test_movement_mutation_gaps_2517.py",
    # #2771: the null= of CardMovement.entry_unmet.
    "test_card_entry_requirements_mutation_gaps_2771.py",
)
# The list of the 2026-10-09 whole-module re-measure of services/cards.py (96.7%).
_CARD_SERVICE_TESTS = _MOVEMENT_TESTS + (
    "test_views_cards.py",
    "test_notifications.py",
    "test_card_timeline.py",
    "test_views_extra.py",
    "test_board_events.py",
    "test_security_fixes.py",
    "test_card_service_mutation_gaps.py",
    "test_card_lock_mutation_gaps.py",
    # create_card_at_position / _lock_cell_for_placement (#1992).
    "test_create_card_at_position_1992.py",
    # #2516: the swimlane-limit, gated-stage and block/unblock suites that
    # landed after the list was written, plus the gap file for what they leave.
    "test_card_service_mutation_gaps_2516.py",
    "test_stages.py",  # gate transitions on move (#1921)
    "test_swimlane_limits.py",  # per-row limits (#1150)
    "test_wip_enforcement.py",
    "test_limit_enforcement_paths.py",
    "test_card_blocked_state.py",  # block / unblock (#1149)
    "test_card_error_bodies.py",
    # #2771: the 1.3 entry-requirement and force-override suites (#1923, #2571,
    # #2594, #2655, #2656, #2718), which exercise _evaluate_with_entry,
    # _require_force, record_overrides and the placement constraints but were
    # never listed, so mutmut did not run them.
    "test_entry_requirements_1923.py",
    "test_entry_requirements_lock_1923.py",
    "test_entry_requirements_lt_lte_2718.py",
    "test_entry_override_matrix_2571.py",
    "test_entry_override_on_card_2656.py",
    "test_entry_unmet_history_2655.py",
    "test_assignee_override_1923.py",
    "test_override_assigned_by_2594.py",
    # #2772: the 1.3 assigner stamp and notification, creation/restore slot and
    # override payloads, dimension-plan hooks and denial text.
    "test_card_service_mutation_gaps_2772.py",
    # #2772: feature suites for code that landed after the list was written
    # (dimension plans #1922, their history #2703, position collisions #2562/#2563).
    "test_dimension_plans_1922.py",
    "test_dimension_plans_hidden_3488.py",
    "test_choice_renames_3489.py",
    "test_dimension_plan_history_2703.py",
    "test_position_collisions_2562_2563.py",
    # #3276: the 1.3 block-category (#3020) and blocked-peer fan-out (#2234)
    # suites exercise set_block_category and _broadcast_blocked_peers but were
    # never listed, plus the gap file for what they leave.
    "test_block_category_3020.py",
    "test_waiting_until_1842.py",
    "test_blocked_peer_fanout_2234.py",
    "test_mutation_gaps_3276.py",
    # #3276: the partial plan write (#3479), and the gap file for what it and the
    # "Waiting until" suite above leave.
    "test_dimension_plan_patch_3479.py",
    "test_mutation_gaps_3276_r2.py",
)
# The union of the head (#1502) and remainder (#1484) re-measures, plus the
# custom-field CSV suite for the code #1449 added after them (#1546).
_IMPORT_EXPORT_TESTS = (
    "test_import_export_head_gaps.py",
    "test_import_export_mutation_gaps.py",
    "test_import.py",
    "test_import_naming.py",
    "test_import_options.py",
    "test_import_user_scope.py",
    "test_import_custom_fields.py",
    "test_import_csv_custom_fields.py",
    "test_trello_import.py",
    "test_import_json_value_validation.py",
    "test_export.py",
    "test_export_controls.py",
    "test_export_edge_cases.py",
    "test_moderator_export.py",
    # #2514: exact-message and boundary tests for the JSON-import validators.
    "test_import_validators_mutation_gaps_2514.py",
    # #2515: the export, deleted-card history, CSV and Trello gaps. The feature
    # suites (#1799, #2440, #2439, #1921) were measured and killed nothing more.
    "test_export_mutation_gaps_2515.py",
    # #2513: exact-value assertions for `_import_json` (date shift, validation
    # messages, gate transitions, deleted-card history). Fast, so it sits ahead of
    # the slow schema/attribution files below.
    "test_import_json_mutation_gaps_2513.py",
    # #2769: exact values for the dimension-plan, relation and deleted-card-block
    # helpers. Pure-function tests, so they run before the slow files below.
    "test_import_dimensions_relations_mutation_gaps_2769.py",
    # #2768: exact-value tests for the field-set and entry-requirement import
    # helpers (#2570, #1923).
    "test_import_entry_requirements_mutation_gaps_2768.py",
    # #2770: the skip counts, deleted-card history validation and export, the
    # chunked CSV stream and its ASGI wrapper, the relations / field set / entry
    # requirement round trip and cell positions. Pure helpers and API round
    # trips, so it stays ahead of the slow schema/attribution files below.
    "test_import_export_mutation_gaps_2770.py",
    # #2770: kills the ASGI export path mutant (`body = None`, 3034); fast.
    "test_export_csv_stream_2585.py",
    # #3277: the 1.3 import/export suites the list above predates (members #1441, card cap #3164,
    # size limit #3166, computed values #2856, parity registry #2973, board settings #2761,
    # CSV type inference #1527, ...). Their code was measured against none of them, so the
    # weekly run counted every mutant they kill as a survivor.
    "test_computed_values_export_import_2856.py",
    "test_dimension_plans_templates_csv_2715.py",
    "test_entry_requirements_export_import_1923.py",
    "test_export_deleted_history_2581.py",
    "test_export_filename_timestamp_2440.py",
    "test_export_import_parity_2973.py",
    "test_export_ordering_2774.py",
    "test_export_relations_history_2413.py",
    "test_import_board_counts.py",
    "test_import_card_cap_3164.py",
    "test_import_card_created_at.py",
    "test_import_card_positions_2577.py",
    "test_import_comment_attribution.py",
    "test_import_csv_field_type_inference_1527.py",
    "test_import_envelope_1903.py",
    "test_import_export_board_settings_2761.py",
    "test_import_export_parent_settings_2454.py",
    "test_import_export_stages_1921.py",
    "test_import_response_schemas_1870.py",
    "test_import_schema_1792.py",
    "test_import_shift_deleted_history_2580.py",
    "test_import_size_limit_3166.py",
    "test_import_skipped_assignees_2198.py",
    "test_member_export_import_1441.py",
    "test_setting_audit_import_and_column_2967.py",
    # #3277: suites outside the import/export names whose tests run lines of import_export.py
    # that no file above runs (a coverage run with per-test contexts over every test file
    # that names the import or export endpoints or the module; the table in
    # docs/development/mutation-testing-history.md lists what was left out and why).
    "test_import_input_limits.py",
    "test_comment_edit_history_3136.py",
    "test_computed_value_widgets_2664.py",
    "test_card_sections.py",
    "test_column_staleness_2916.py",
    "test_weight_off_conversion.py",
    "test_comment_body_format.py",
    # #3277: size-message and allowed-priorities survivors of the 1.3 import code; no database.
    "test_import_export_mutation_gaps_3277.py",
    # #3283: exact messages, boundaries and constants of the import code; no database.
    "test_import_export_mutation_gaps_3283.py",
    "test_import_export_mutation_gaps_3283_db.py",
    # #3283: each kills a survivor no file above does (prefetch reader #3443,
    # `last_sub_column_is_work` default #3493).
    "test_export_prefetch_clones_3443.py",
    "test_last_sub_column_is_work_3493.py",
    # #3283: the export estimate's link count and throttle (#3512), merged after the 2026-12-25 run.
    "test_export_links_left_out_3512.py",
    # #3277 round 2: export and import with files (#2897) and the description image
    # unmapping on import (#3268) merged after the list was chosen.
    "test_import_archive.py",
    "test_inline_image_work_and_tables.py",
    "test_inline_image_segments_import.py",
    "test_import_description_refs_3268.py",
    # Each kills survivors no file above does (block category and health history on import).
    "test_block_category_3020.py",
    "test_waiting_until_1842.py",
    "test_swimlane_health_history.py",
    # #3277 round 2: exact messages, boundaries and counts of the #2897 helpers; no database.
    "test_import_export_mutation_gaps_3277_files.py",
    # #2972: the group export and import, which drive the plan, write and finish steps
    # with a tally and a shared user map.
    "test_group_bundle_2972.py",
    # #3447: the checks that stop an export once the client has gone.
    "test_client_disconnect_3447.py",
    # The imported-movement attribution in the CSV export (#1675, #1702), and the
    # export's OpenAPI declaration (#1783). Last on purpose: generating the
    # schema is the slowest step, and only a mutant every file above let
    # through reaches them (#1930).
    "test_import_history_attribution.py",
    "test_import_export_schema_mutation_gaps.py",
)

# Shard counts come from the per-mutant cost in docs/development/mutation-testing-ci-job.md
# (weekly CI job, "Shard arithmetic"): each shard is sized to finish well inside the job's
# `timeout:`. Changing a count means changing `parallel:` on backend-mutation too;
# `self-test --ci-file` fails the MR until both agree.
# GitLab lets one job `needs:` at most 50 jobs, and backend-mutation-report needs every shard.
# The cap is fully used (50/50): adding a target or shards means re-balancing existing counts.
# #3277 moved 5 shards to import_export (29 -> 34) from the targets that finished far inside
# the 125-minute run budget in pipeline 3224438932: permissions 3 -> 1 (jobs of 12-17 min),
# card_movement 2 -> 1 (9 min each), cards 16 -> 14 (jobs of 42-74 min, about 84 min at 14).
# The 2026-12-25 run then had 13 import_export shards out of run budget, so #3276 moved 3 more
# from cards (14 -> 11; 54-98 min for 70-71 mutants, about 125 min for the slowest at 90) to
# import_export (34 -> 37) and raised RUN_BUDGET_S from 140 to 155 min.
MAX_SHARDS = 50

TARGETS: tuple[Target, ...] = (
    Target("permissions", "boards/permissions.py", _RBAC_TESTS, shards=1),
    Target("cards", "boards/services/cards.py", _CARD_SERVICE_TESTS, shards=11),
    Target(
        "card_movement",
        "boards/models.py",
        _MOVEMENT_TESTS,
        shards=1,
        scope="CardMovement",
    ),
    Target(
        "import_export",
        "boards/views/import_export.py",
        _IMPORT_EXPORT_TESTS,
        shards=37,
    ),
)


def total_shards() -> int:
    return sum(t.shards for t in TARGETS)


def get_target(name: str) -> Target:
    for target in TARGETS:
        if target.name == name:
            return target
    raise KeyError(
        f"unknown MUTATION_TARGET {name!r}; known: {', '.join(t.name for t in TARGETS)}"
    )


def slot(node_index: int, node_total: int) -> tuple[Target, int]:
    """Map GitLab's 1-based ``CI_NODE_INDEX`` of ``CI_NODE_TOTAL`` to (target, 0-based shard)."""
    if node_total != total_shards():
        raise ValueError(
            f"CI_NODE_TOTAL is {node_total} but TARGETS in mutmut_config.py add up to "
            f"{total_shards()} shards; keep `parallel:` on backend-mutation in step."
        )
    if not 1 <= node_index <= node_total:
        raise ValueError(f"CI_NODE_INDEX {node_index} is outside 1..{node_total}")
    offset = node_index - 1
    for target in TARGETS:
        if offset < target.shards:
            return target, offset
        offset -= target.shards
    raise AssertionError(
        "unreachable: node_index was range-checked"
    )  # pragma: no cover


def line_range(target: Target) -> tuple[int, int] | None:
    """0-based inclusive line range of ``target.scope`` (decorators included), or None for the whole file."""
    if target.scope is None:
        return None
    tree = ast.parse((BACKEND / target.path).read_text("utf-8"))
    for node in tree.body:
        if isinstance(node, ast.ClassDef) and node.name == target.scope:
            first = min([node.lineno] + [d.lineno for d in node.decorator_list])
            return first - 1, node.end_lineno - 1
    raise LookupError(f"class {target.scope} not found in {target.path}")


def runner_command(target: Target) -> str:
    """The pytest command mutmut runs per mutant.

    ``-x`` stops at the first failure, which is what makes a kill cheap. The
    interpreter is named in full because mutmut 2.5.1 starts the runner without
    a shell. ``--reuse-db`` keeps pytest-django from recreating the PostgreSQL
    test database and replaying every migration for each mutant: the schema comes
    from the migration files, which no mutant touches, so reusing it changes no
    verdict. ``-p mutation_order`` runs the tests that need no database first: pytest-django
    otherwise runs them after every database test, so a mutant only a pure-helper gap test
    kills paid for the whole database part of the list (#3277, ``mutation_order.py``).
    """
    files = " ".join(TESTS_DIR + name for name in target.tests)
    return (
        f"{sys.executable} -m pytest -x -q -p no:cacheprovider -p mutation_order "
        f"--reuse-db {files}"
    )


# ── mutmut hook ──────────────────────────────────────────────────────────────

Mutant = tuple[int, int]  # (0-based line, index on that line): mutmut's own key


def assign(target: Target, mutants: list[Mutant]) -> dict[Mutant, int]:
    """Deal the target's mutants (inside its class range, if any) round-robin over its shards."""
    rng = line_range(target)
    inside = sorted(m for m in set(mutants) if rng is None or rng[0] <= m[0] <= rng[1])
    return {m: i % target.shards for i, m in enumerate(inside)}


def target_mutants(target: Target) -> list[Mutant]:
    """Every mutant mutmut 2.5.1 generates for the target's file (pragmas honored)."""
    from mutmut import ALL, Context, list_mutations  # only the mutation job has mutmut

    source = (BACKEND / target.path).read_text("utf-8")
    context = Context(source=source, filename=target.path, mutation_id=ALL)
    return [(m.line_number, m.index) for m in list_mutations(context)]


@dataclass(frozen=True)
class _Active:
    shard: (
        int | None
    )  # None: no MUTATION_SHARD, so a hand run of a target runs all its shards
    shards: int
    assignment: dict[Mutant, int] | None  # None: hand run, split by line only


_ACTIVE: _Active | None = None


def _active() -> _Active:
    """This process's shard, resolved once from the environment."""
    global _ACTIVE
    if _ACTIVE is None:
        shards = int(os.environ.get("MUTATION_SHARDS", "1"))
        shard = int(os.environ.get("MUTATION_SHARD", "0"))
        name = os.environ.get("MUTATION_TARGET")
        if name:
            target = get_target(name)
            _ACTIVE = _Active(
                shard if "MUTATION_SHARD" in os.environ else None,
                target.shards,
                assign(target, target_mutants(target)),
            )
        else:
            _ACTIVE = _Active(shard, shards, None)
    return _ACTIVE


def _skip(active: _Active, line: int, index: int) -> bool:
    if active.assignment is not None and active.shard is None:
        return (line, index) not in active.assignment
    if active.assignment is not None:
        # Outside the class range, or a mutant the enumeration does not know: no shard runs
        # it. The export then counts it untested (fail closed) unless it is a cache phantom.
        return active.assignment.get((line, index)) != active.shard
    return active.shards > 1 and line % active.shards != active.shard


def pre_mutation(context):
    """Skip every mutant that is not this shard's (or is outside the target's class)."""
    if _skip(_active(), context.mutation_id.line_number, context.mutation_id.index):
        context.skip = True


# ── Supervision (#2925) ──────────────────────────────────────────────────────

# mutmut 2.5.1 runs mutants in a spawned `check_mutants` worker. When the worker dies
# (2026-12-06: pony's `sqlite3.OperationalError: database is locked` on `.mutmut-cache`,
# 72 min in), `check_mutants` still puts `end` in its `finally`, so the parent usually
# returns; the likely hang is at interpreter exit (the `mutants_queue` feeder thread blocks
# on a full pipe with its reader dead), and the job then waits until GitLab kills it at
# `timeout: 150m`, so the export never runs. With few mutants queued the parent instead
# exits 0 with mutants untested.
# The supervisor notices the worker is gone (and re-runs after a clean exit that left
# mutants untested), kills the process group, restores the `.bak` source mutmut had not
# yet moved back, and re-runs `mutmut run`: mutmut resumes from `.mutmut-cache`
# (cache.py: a killed mutant is kept, any other verdict is kept while
# `tested_against_hash` equals the current tests hash, everything else is `untested` and
# is run again), so checked mutants are not redone.
# Anything still untested after the last attempt is counted by the export, which exits
# 2 (fail closed); this never marks a mutant killed.
# The job's `timeout:` is this plus 25 min. 3 h is the limit on GitLab's shared runners, so
# neither goes higher; a shard that no longer fits needs fewer mutants or a cheaper list.
RUN_BUDGET_S = (
    155 * 60
)  # all attempts together; the job has 180 min for setup, results, export (#3276)
MAX_RETRIES = 2
WEDGE_GRACE_S = 180  # worker gone this long (it normally respawns within a second)
POLL_S = 10
WORKER_MARK = "spawn_main"  # cmdline of a multiprocessing `spawn` child (the worker)


def _process_table() -> list[tuple[int, int, str]] | None:
    """(pid, ppid, cmdline) of every process, or None when it cannot be read.

    /proc on Linux (the slim CI image has no ``ps``); ``ps`` elsewhere (macOS dev boxes).
    """
    proc = Path("/proc")
    if proc.is_dir():
        rows = []
        for entry in proc.iterdir():
            if not entry.name.isdigit():
                continue
            try:
                stat = (entry / "stat").read_text()
                # comm may hold spaces/parens: the fields start after the last ")".
                ppid = int(stat.rsplit(")", 1)[1].split()[1])
                raw = (entry / "cmdline").read_bytes()
            except (OSError, ValueError, IndexError):
                continue
            rows.append(
                (
                    int(entry.name),
                    ppid,
                    raw.replace(b"\0", b" ").decode("utf-8", "replace"),
                )
            )
        return rows
    try:
        out = subprocess.run(
            ["ps", "-A", "-o", "pid=,ppid=,command="],
            capture_output=True,
            text=True,
            check=True,
        ).stdout
    except (OSError, subprocess.CalledProcessError):
        return None
    rows = []
    for line in out.splitlines():
        parts = line.split(None, 2)
        if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
            rows.append(
                (int(parts[0]), int(parts[1]), parts[2] if len(parts) > 2 else "")
            )
    return rows


def _worker_alive(root: int, mark: str) -> bool | None:
    """Is a descendant of ``root`` carrying ``mark`` in its cmdline? None if unknowable."""
    table = _process_table()
    if table is None:
        return None
    frontier, found = {root}, []
    while frontier:
        kids = [(pid, cmd) for pid, ppid, cmd in table if ppid in frontier]
        found += [cmd for _, cmd in kids]
        frontier = {pid for pid, _ in kids}
    return any(mark in cmd for cmd in found)


def _kill_group(proc: subprocess.Popen) -> None:
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try:
            os.killpg(proc.pid, sig)
        except ProcessLookupError:
            return
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            continue
        if sig == signal.SIGTERM:
            # The leader is gone, but a child that ignores SIGTERM could still hold the cache.
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        return


def _supervise_once(
    cmd: list[str],
    deadline: float,
    mark: str = WORKER_MARK,
    grace: float = WEDGE_GRACE_S,
    poll: float = POLL_S,
) -> str:
    """Run ``cmd`` once. Returns ``done``, ``wedged`` (killed) or ``deadline`` (killed)."""
    proc = subprocess.Popen(
        cmd, start_new_session=True
    )  # own group: the kill takes the pytest children too
    seen_worker, gone_since = False, None
    while True:
        try:
            proc.wait(timeout=poll)
            return "done"
        except subprocess.TimeoutExpired:
            pass
        now = time.monotonic()
        if now >= deadline:
            print(
                f"SUPERVISOR: wall-clock budget spent, killing pid {proc.pid}",
                flush=True,
            )
            _kill_group(proc)
            return "deadline"
        alive = _worker_alive(
            proc.pid, mark
        )  # None: cannot tell, only the deadline applies
        if alive is not None:
            if alive:
                seen_worker, gone_since = True, None
            elif seen_worker:
                gone_since = gone_since or now
                if now - gone_since >= grace:
                    print(
                        f"SUPERVISOR: the mutant worker has been gone for {grace:.0f}s while mutmut "
                        f"(pid {proc.pid}) still waits on it, killing it",
                        flush=True,
                    )
                    _kill_group(proc)
                    return "wedged"


def _restore_backup(source: str | os.PathLike | None) -> None:
    """Put back the source file a killed mutmut left mutated.

    mutmut 2.5.1 rewrites the target in place and copies the original to ``<file>.bak``
    (``mutate_file``), moving it back only in a ``finally`` that SIGTERM/SIGKILL skips.
    ``source`` is the target's own path (never user input), as given to ``--paths-to-mutate``.

    With git available, an empty ``.bak`` is never restored (#2929), and a non-empty one is
    replaced by the file at git HEAD when it is a strict prefix of HEAD's blob (a truncation).
    That rule reads the ``.bak`` alone, so it has two known edge cases, both outside CI:

    * a source with an uncommitted edit that made it legitimately *shorter*, whose ``.bak`` is
      therefore a strict prefix of HEAD, is replaced by HEAD and the edit is lost;
    * a ``.bak`` cut short from a source with uncommitted edits is not a HEAD prefix, so it
      is restored, truncated.

    Both need uncommitted edits to the target, which a CI checkout never has.

    Without git (the ``python:3.12-slim`` image of the ``backend-mutation`` job has none) there
    is no HEAD to compare with, so a git-free rule runs first (#2948): a ``.bak`` that is a
    strict prefix of the file on disk is a truncation, because ``mutate_file`` writes the
    mutant to the source only after the ``.bak`` write completes, so a cut-short ``.bak`` means
    the source still holds the original. The source is kept and the ``.bak`` dropped. The one
    way that could drop a good ``.bak`` is a mutant that extends the original (original is a
    strict prefix of the mutant). mutmut replaces text inside existing nodes and never adds
    anything after the final newline, and every target ends with a newline (checked by
    ``self-test``), so an extension would need text after that newline, which no mutator
    produces; the last-line mutants of every target were also checked to yield no such
    mutant. A mutant that merely differs at the end (``9`` to ``10``) is not an extension.
    """
    if source is None:
        return
    bak = Path(f"{source}.bak")
    if not bak.exists():
        return
    data = bak.read_bytes()
    try:
        current = Path(source).read_bytes()
    except OSError:
        current = b""
    if data and data != current and current.startswith(data):
        bak.unlink()
        print(
            f"SUPERVISOR: {bak.name} is a truncated prefix of {source}; kept {source}, dropped the {bak.name}",
            flush=True,
        )
        return
    blob = _head_blob(source)
    # mutate_file opens the .bak with mode "w" before writing it, so a SIGKILL in that
    # window leaves it empty or cut short; replacing the source with it would destroy the
    # only good copy (#2929). A strict prefix of HEAD's blob is a truncation; a .bak that
    # merely differs (uncommitted local edits) is still the better copy, so it is kept.
    truncated = not data or (
        blob is not None and data != blob and blob.startswith(data)
    )
    if not truncated:
        os.replace(bak, source)
        print(
            f"SUPERVISOR: restored {source} from {bak.name} after the kill", flush=True
        )
    elif blob is not None:
        Path(source).write_bytes(blob)
        bak.unlink()
        print(
            f"SUPERVISOR: {bak.name} was empty or truncated; restored {source} from git HEAD",
            flush=True,
        )
    else:
        print(
            f"SUPERVISOR: {bak.name} is empty and git HEAD has no copy of {source}; "
            f"did not restore the empty {bak.name}, left {source} as it is",
            flush=True,
        )


def _head_blob(source: str | os.PathLike) -> bytes | None:
    """The file's content at git HEAD (path relative to the cwd), or None when git cannot give it."""
    try:
        res = subprocess.run(
            ["git", "show", f"HEAD:./{source}"], capture_output=True, check=False
        )
    except OSError:
        return None
    return res.stdout if res.returncode == 0 else None


def untested_left(target: Target, rng: tuple[int, int] | None) -> int | None:
    """Mutants of this shard's target the cache still lists as untested; None if it cannot be read.

    Same count the export makes (``export_cache``), so "untested here" and "exit 2 there" agree.
    """
    scripts = str(BACKEND.parent / "scripts")
    sys.path.insert(0, scripts)
    try:
        from check_mutation_score import export_cache

        stats = export_cache(
            Path(".mutmut-cache"),
            line_range=rng,
            target=target.name,
            source=target.path,
        )
    except Exception:  # noqa: BLE001 - no cache or an inconsistent one: the export reports it
        return None
    finally:
        sys.path.remove(scripts)
    return int(stats.get("untested", 0))


def run_supervised(
    cmd: list[str],
    budget: float = RUN_BUDGET_S,
    retries: int = MAX_RETRIES,
    source: str | os.PathLike | None = None,
    unfinished: Callable[[], int | None] | None = None,
    **kw,
) -> str:
    """Run ``cmd``; re-run it (mutmut resumes from its cache) when it wedges or exits unfinished.

    ``unfinished`` returns how many mutants are still untested after a clean exit (mutmut's
    ``check_mutants`` sends ``end`` even when the worker raised, so the parent can exit 0 with
    work left). Returns the last outcome.
    """
    deadline = time.monotonic() + budget
    outcome = "done"
    for attempt in range(retries + 1):
        outcome = _supervise_once(cmd, deadline, **kw)
        if outcome in ("wedged", "deadline"):
            _restore_backup(source)
        if outcome == "done" and unfinished is not None:
            left = unfinished()
            if left:
                print(
                    f"SUPERVISOR: mutmut exited with {left} mutants untested",
                    flush=True,
                )
                outcome = "unfinished"
        if outcome not in ("wedged", "unfinished"):
            return outcome
        if attempt < retries and time.monotonic() < deadline:
            print(
                f"SUPERVISOR: re-running mutmut, resuming from .mutmut-cache (retry {attempt + 1} of {retries})",
                flush=True,
            )
        else:
            break
    print(
        "SUPERVISOR: giving up; untested mutants make the export and the report exit 2",
        flush=True,
    )
    return outcome


def _supervisor_problems() -> list[str]:
    """Self-test the supervisor with fake commands, no mutmut: a wedged run, a clean one, a deadline."""
    import tempfile

    if _process_table() is None:
        return []  # no /proc and no ps: worker detection is off, only the deadline applies
    problems = []
    with tempfile.TemporaryDirectory(prefix="mutmut-2925-") as tmp:
        count = Path(tmp) / "count"
        src = Path(tmp) / "target.py"
        seen_src = Path(tmp) / "seen"
        src.write_text("original\n")
        # Run 1: leave a mutated source plus its .bak, spawn a worker that outlives the
        # wedge grace (5 s vs 1 s, so a late poll still sees it) and exits, while the parent
        # sleeps (the wedge). Run 2: record the source it sees, then finish.
        # The marker is in the child's cmdline only.
        script = Path(tmp) / "fake.py"
        script.write_text(
            "import pathlib, subprocess, sys, time\n"
            f"c = pathlib.Path({str(count)!r})\n"
            f"src = pathlib.Path({str(src)!r})\n"
            "n = int(c.read_text()) if c.exists() else 0\n"
            "c.write_text(str(n + 1))\n"
            f"pathlib.Path({str(seen_src)!r}).write_text(src.read_text())\n"
            "if n == 0:\n"
            "    pathlib.Path(str(src) + '.bak').write_text(src.read_text())\n"
            "    src.write_text('mutated\\n')\n"
            "    subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(5)  # FAKE_WORKER'])\n"
            "    time.sleep(120)\n"
        )
        kw = {"mark": "FAKE_WORKER", "grace": 1, "poll": 0.2}
        outcome = run_supervised(
            [sys.executable, str(script)], budget=90, source=src, **kw
        )
        runs = count.read_text() if count.exists() else "0"
        if outcome != "done" or runs != "2":
            problems.append(
                f"supervisor: wedged run was not killed and re-run ({outcome}, {runs} runs)"
            )
        if (
            seen_src.read_text() != "original\n"
            or src.read_text() != "original\n"
            or Path(f"{src}.bak").exists()
        ):
            problems.append("supervisor: the source was not restored after the kill")
        # #2929: an empty or truncated .bak (SIGKILL inside mutate_file's open("w")) must not
        # replace the source; a good .bak still does; no .bak leaves the source alone.
        bak = Path(f"{src}.bak")
        src.write_text("mutated\n")
        bak.write_text("")
        _restore_backup(src)
        if src.read_text() != "mutated\n":
            problems.append("supervisor: an empty .bak overwrote the source")
        bak.write_text("original\n")
        _restore_backup(src)
        if src.read_text() != "original\n" or bak.exists():
            problems.append("supervisor: a good .bak was not restored")
        _restore_backup(src)
        _restore_backup(None)
        if src.read_text() != "original\n":
            problems.append("supervisor: an absent .bak changed the source")
        # #2948: git-free. A .bak cut short of the source is dropped and the source kept; a .bak
        # whose mutant merely differs at the end of the file (an end-of-file mutation, 9 -> 10) is
        # not a prefix of it and is restored; an identical .bak is restored.
        src.write_text("a = 1\nb = 9\n")
        bak.write_text("a = 1\nb =")
        _restore_backup(src)
        if src.read_text() != "a = 1\nb = 9\n" or bak.exists():
            problems.append(
                "supervisor: a .bak that is a prefix of the source was not dropped"
            )
        src.write_text("a = 1\nb = 10\n")
        bak.write_text("a = 1\nb = 9\n")
        _restore_backup(src)
        if src.read_text() != "a = 1\nb = 9\n" or bak.exists():
            problems.append(
                "supervisor: an end-of-file mutant's .bak was treated as a truncation"
            )
        src.write_text("a = 1\n")
        bak.write_text("a = 1\n")
        _restore_backup(src)
        if src.read_text() != "a = 1\n" or bak.exists():
            problems.append("supervisor: an identical .bak was not restored")
        # With a git copy, a truncated non-empty .bak falls back to HEAD's blob.
        # The lint-selftests-python image (python:3.12-slim) has no git: skip this case there
        # with a note rather than crash, and keep the cases above running (#2929).
        if shutil.which("git") is None:
            print(
                "self-test: git not on PATH; skipped the truncated-.bak git HEAD fallback case",
                flush=True,
            )
        else:
            repo = Path(tmp) / "repo"
            repo.mkdir()
            git = ["git", "-C", str(repo)]
            tracked = repo / "t.py"
            tracked.write_text("original content\n")
            env = {
                **os.environ,
                "GIT_CONFIG_GLOBAL": os.devnull,
                "GIT_CONFIG_SYSTEM": os.devnull,
            }
            for args in (
                ["init", "-q"],
                ["add", "t.py"],
                ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"],
            ):
                subprocess.run(git + args, check=False, capture_output=True, env=env)
            here = os.getcwd()
            try:
                os.chdir(repo)
                tracked.write_text("mutated\n")
                Path("t.py.bak").write_text("orig")
                _restore_backup("t.py")
                if (
                    tracked.read_text() != "original content\n"
                    or Path("t.py.bak").exists()
                ):
                    problems.append(
                        "supervisor: a truncated .bak was not replaced by the git copy"
                    )
            finally:
                os.chdir(here)
        sleeper = [sys.executable, "-c", "import time; time.sleep(120)"]
        if _supervise_once(sleeper, time.monotonic() + 1, poll=0.2) != "deadline":
            problems.append("supervisor: a run past its budget was not killed")
        count.write_text("0")
        if (
            run_supervised([sys.executable, str(script)], budget=90, retries=0, **kw)
            != "wedged"
        ):
            problems.append(
                "supervisor: a wedge with no retries left was reported as done"
            )
        # Clean exit with work left (the worker raised, mutmut still sent `end`): re-run once.
        count.write_text("0")
        left = iter([3, 0])
        clean = [sys.executable, "-c", "pass"]
        outcome = run_supervised(clean, budget=60, unfinished=lambda: next(left), **kw)
        if outcome != "done" or next(left, None) is not None:
            problems.append(
                f"supervisor: a clean exit with untested mutants was not re-run ({outcome})"
            )
        left = iter([3, 3, 3])
        outcome = run_supervised(clean, budget=60, unfinished=lambda: next(left), **kw)
        if outcome != "unfinished" or next(left, None) is not None:
            problems.append(
                f"supervisor: untested mutants were not capped at {MAX_RETRIES} retries ({outcome})"
            )
    return problems


# ── CLI ──────────────────────────────────────────────────────────────────────


def _run(node_index: int, node_total: int) -> int:
    """Run one shard of one target, then export its stats file. Run from backend/."""
    try:
        target, shard = slot(node_index, node_total)
        rng = line_range(target)
    except (ValueError, LookupError) as exc:
        print(f"CONFIG ERROR: {exc}", file=sys.stderr)
        return 2
    os.environ.update(
        MUTATION_TARGET=target.name,
        MUTATION_SHARD=str(shard),
        MUTATION_SHARDS=str(target.shards),
    )
    scope = f", class {target.scope} (0-based lines {rng[0]}-{rng[1]})" if rng else ""
    print(
        f"backend-mutation job {node_index}/{node_total}: target {target.name} "
        f"({target.path}{scope}), shard {shard + 1} of {target.shards}, {len(target.tests)} test files",
        flush=True,  # before mutmut's own output, which goes straight to the job log
    )
    mutmut = [sys.executable, "-m", "mutmut"]
    # A non-zero exit only means survivors exist. A run that died is caught by the
    # export (missing cache) or the report (untested mutants, no scoreable ones).
    # Supervised (#2925): mutmut 2.5.1 hangs forever when its check_mutants worker dies.
    run_cmd = mutmut + [
        "run",
        "--paths-to-mutate",
        target.path,
        "--tests-dir",
        TESTS_DIR,
        "--runner",
        runner_command(target),
        "--no-progress",
    ]
    run_supervised(
        run_cmd,
        budget=float(os.environ.get("MUTATION_RUN_BUDGET_S", RUN_BUDGET_S)),
        source=target.path,
        unfinished=lambda: untested_left(target, rng),
    )
    subprocess.run(mutmut + ["results"], check=False)
    export = [
        sys.executable,
        str(BACKEND.parent / "scripts" / "check_mutation_score.py"),
        "--export-cache",
        ".mutmut-cache",
        "--target",
        target.name,
        # Exit 2 if mutmut never registered this file (its baseline test run died):
        # mutmut's own exit code cannot say so, since survivors also make it non-zero.
        "--source",
        target.path,
    ]
    if rng:
        export += ["--line-range", f"{rng[0]}:{rng[1]}"]
    export.append(f"mutmut-stats-{node_index}.json")
    return subprocess.run(export, check=False).returncode


def _confine_cli_path(path: Path) -> Path:
    """Resolve a CLI-supplied path inside the allowed roots, or raise PathEscapeError (#1549).

    ``scripts/_paths.py`` is imported lazily, only on the ``--ci-file`` path: mutmut
    imports this module as a hook, and that import must stay cheap and side-effect-free.
    """
    scripts = str(Path(__file__).resolve().parent.parent / "scripts")
    if scripts not in sys.path:
        sys.path.insert(0, scripts)
    from _paths import cli_roots, resolve_within

    return resolve_within(cli_roots(), path)


def _ci_file_problems(ci_file: Path) -> list[str]:
    """Check ``parallel:`` in the CI file; raises PathEscapeError if it is outside the roots.

    The real ``--ci-file`` flow and the self-test's escape check both go through here, so
    dropping the confinement call fails the self-test.
    """
    ci_file = _confine_cli_path(ci_file)
    parallel = _ci_parallel(ci_file)
    if parallel == total_shards():
        return []
    return [
        f"{ci_file}: backend-mutation has `parallel: {parallel}`, but TARGETS add up "
        f"to {total_shards()} shards ({expect_spec()})"
    ]


def _self_test(ci_file: Path | None) -> int:
    problems: list[str] = _supervisor_problems()
    try:
        _ci_file_problems(Path("/etc/passwd"))
        problems.append("--ci-file confinement accepted /etc/passwd")
    except Exception as exc:  # noqa: BLE001 - only PathEscapeError is the expected rejection
        if type(exc).__name__ != "PathEscapeError":
            problems.append(
                f"--ci-file confinement raised {type(exc).__name__}, not PathEscapeError"
            )
    names = [t.name for t in TARGETS]
    if len(set(names)) != len(names):
        problems.append(f"duplicate target names: {names}")
    for target in TARGETS:
        if target.shards < 1:
            problems.append(f"{target.name}: shards must be at least 1")
        if "=" in target.name or "," in target.name:
            problems.append(
                f"{target.name}: a target name cannot hold `=` or `,` (expect-shards spec)"
            )
        if not (BACKEND / target.path).is_file():
            problems.append(f"{target.name}: {target.path} does not exist")
            continue
        if not (BACKEND / target.path).read_bytes().endswith(b"\n"):
            # The truncated-.bak rule (#2948) relies on every target ending in a newline.
            problems.append(f"{target.name}: {target.path} must end with a newline")
        problems += [
            f"{target.name}: test file {TESTS_DIR}{t} does not exist"
            for t in target.tests
            if not (BACKEND / TESTS_DIR / t).is_file()
        ]
        try:
            rng = line_range(target)
        except LookupError as exc:
            problems.append(f"{target.name}: {exc}")
            continue
        if rng is not None and rng[1] <= rng[0]:
            problems.append(f"{target.name}: empty line range {rng}")
        if target.scope is not None and rng != _text_class_span(target):
            problems.append(
                f"{target.name}: line_range() gives {rng}, but class {target.scope} spans "
                f"{_text_class_span(target)} in the source text; the run would mutate part of it"
            )
        problems += _check_partition(target)
    if total_shards() > MAX_SHARDS:
        problems.append(
            f"TARGETS add up to {total_shards()} shards; backend-mutation-report `needs:` every "
            f"shard and GitLab caps `needs:` at {MAX_SHARDS} jobs. Use fewer, longer shards."
        )
    # Every job maps to exactly one (target, shard), and every (target, shard) to one job.
    seen = [
        (t.name, s)
        for t, s in (slot(i, total_shards()) for i in range(1, total_shards() + 1))
    ]
    if seen != [(t.name, s) for t in TARGETS for s in range(t.shards)]:
        problems.append(f"slot() does not enumerate every (target, shard) once: {seen}")
    for bad in (
        (0, total_shards()),
        (total_shards() + 1, total_shards()),
        (1, total_shards() + 1),
    ):
        try:
            slot(*bad)
            problems.append(f"slot{bad} was accepted")
        except ValueError:
            pass
    if ci_file is not None:
        try:
            problems += _ci_file_problems(ci_file)
        except ValueError as exc:  # PathEscapeError is a ValueError
            print(f"MUTMUT CONFIG: {exc}", file=sys.stderr)
            return 2
    for problem in problems:
        print(f"MUTMUT CONFIG: {problem}", file=sys.stderr)
    if problems:
        return 1
    print(
        f"OK: {len(TARGETS)} mutation targets, {total_shards()} shards ({expect_spec()})."
    )
    return 0


def _text_class_span(target: Target) -> tuple[int, int] | None:
    """The class's 0-based line span read from the text, independently of ``ast``.

    From its first decorator (or ``class`` line) to the last line before the next
    top-level statement that is neither blank nor a comment.
    """
    lines = (BACKEND / target.path).read_text("utf-8").splitlines()
    start = next(
        (
            i
            for i, t in enumerate(lines)
            if t.startswith(f"class {target.scope}(")
            or t.startswith(f"class {target.scope}:")
        ),
        None,
    )
    if start is None:
        return None
    first = start
    while first > 0 and lines[first - 1].startswith("@"):
        first -= 1
    end = start
    for i in range(start + 1, len(lines)):
        text = lines[i]
        if text and not text[0].isspace() and not text.startswith("#"):
            break
        if text.strip() and not text.lstrip().startswith("#"):
            end = i
    return first, end


def _check_partition(target: Target) -> list[str]:
    """Run ``pre_mutation``'s decision for every shard over the target's mutants.

    Every mutant inside the class range must be run by exactly one shard, every
    mutant outside it by none, and the shards' counts may differ by at most one.
    With mutmut importable the real mutants are used; otherwise (the lint image)
    two stand-in mutants on every line of the file.
    """
    try:
        mutants = target_mutants(target)
    except ImportError:
        n_lines = len((BACKEND / target.path).read_text("utf-8").splitlines())
        mutants = [(line, i) for line in range(n_lines) for i in (0, 1)]
    assignment = assign(target, mutants)
    rng = line_range(target)
    runs: dict[Mutant, int] = {m: 0 for m in mutants}
    per_shard = [0] * target.shards
    for shard in range(target.shards):
        active = _Active(shard, target.shards, assignment)
        for m in mutants:
            if not _skip(active, *m):
                runs[m] += 1
                per_shard[shard] += 1
    problems = []
    inside = [m for m in mutants if rng is None or rng[0] <= m[0] <= rng[1]]
    if not inside:
        problems.append(f"{target.name}: no mutants to run")
    bad_inside = [m for m in inside if runs[m] != 1]
    bad_outside = [m for m in mutants if m not in set(inside) and runs[m] != 0]
    if bad_inside:
        problems.append(
            f"{target.name}: {len(bad_inside)} mutants are not run by exactly one shard "
            f"(first {bad_inside[0]}, run {runs[bad_inside[0]]} times)"
        )
    if bad_outside:
        problems.append(
            f"{target.name}: {len(bad_outside)} mutants outside class {target.scope} are run"
        )
    hand = _Active(None, target.shards, assignment)
    hand_runs = [m for m in mutants if not _skip(hand, *m)]
    if sorted(hand_runs) != sorted(inside):
        problems.append(
            f"{target.name}: a hand run without MUTATION_SHARD runs {len(hand_runs)} mutants, "
            f"not the {len(inside)} of the whole range"
        )
    if per_shard and max(per_shard) - min(per_shard) > 1:
        problems.append(f"{target.name}: uneven shards {per_shard}")
    return problems


def _ci_parallel(ci_file: Path) -> int | None:
    """The ``parallel:`` of the ``backend-mutation:`` job, read without a YAML parser.

    The lint image has no PyYAML. The job block runs from its top-level key to
    the next line that starts in column 0 with a non-space, non-comment character.
    """
    in_job = False
    for line in ci_file.read_text("utf-8").splitlines():
        if line.startswith("backend-mutation:"):
            in_job = True
            continue
        if in_job and line and not line[0].isspace() and not line.startswith("#"):
            break
        if in_job and line.strip().startswith("parallel:"):
            value = line.split(":", 1)[1].strip()
            return int(value) if value.isdigit() else None
    return None


def expect_spec() -> str:
    return ",".join(f"{t.name}={t.shards}" for t in TARGETS)


def main(argv: list[str]) -> int:
    command = argv[0] if argv else ""
    if command == "run":
        return _run(int(os.environ["CI_NODE_INDEX"]), int(os.environ["CI_NODE_TOTAL"]))
    if command == "expect-shards":
        print(expect_spec())
        return 0
    if command == "self-test":
        ci_file = Path(argv[2]) if len(argv) == 3 and argv[1] == "--ci-file" else None
        return _self_test(ci_file)
    if command == "targets":
        for target in TARGETS:
            rng = line_range(target)
            try:
                sizes = sorted(
                    set(
                        Counter(
                            assign(target, target_mutants(target)).values()
                        ).values()
                    )
                )
                count = f", {sum(1 for _ in assign(target, target_mutants(target)))} mutants, per shard {sizes}"
            except ImportError:
                count = ""
            print(
                f"{target.name:<14} {target.path}{' ' + target.scope if target.scope else ''}"
                f"{f' lines {rng[0]}-{rng[1]} (0-based)' if rng else ''}, {target.shards} shards{count}"
            )
            print(f"{'':<14} {runner_command(target)}")
        return 0
    print(
        "usage: python mutmut_config.py run | expect-shards | targets | self-test [--ci-file PATH]",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
