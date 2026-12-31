#!/usr/bin/env python3
"""Assert every board/group-scoped write broadcasts, after commit (#1143).

This is the deterministic half of the ``broadcast-check`` agent gate. Of the
conditions in ``.claude/agents/broadcast-check.md``, four are **mechanical** and
are what this script owns:

  1. **Every write broadcasts.** A write handler on a board- or group-scoped view
     must reach ``broadcast_board_event`` / ``broadcast_group_event`` /
     ``record_board_event`` — directly, or through something it calls. A write
     that does not is a silently stale UI for every other connected client.
  2. **Every broadcast is deferred.** A raw ``broadcast_*_event()`` call must sit
     inside a callable registered with ``transaction.on_commit()``. A broadcast
     inside an atomic block that later rolls back pushes state that never
     existed. (``record_board_event`` satisfies this by construction — it
     registers the ``on_commit`` itself — which is why it is the preferred form.)
  3. **No ORM instance in the deferred closure.** A closure that holds a
     ``Board``/``Card``/queryset row carries an object that may be stale or
     evicted by the time the commit hook fires. The payload is built inside the
     atomic block and handed to the closure through default arguments.
  4. **No broadcast storm.** One call per mutation, not one per row in a loop.

What stays with the agent, because it needs to know what the data *means*:
the per-recipient field-leak check (does this payload carry a field the REST
serializer strips for some roles?), payload completeness, and whether the
*right* channel was chosen for a given resource. Event **naming** and the
emitted ↔ documented ↔ handled three-way match are already owned by
``scripts/check-ws-event-reachability.py`` (#1078) and are deliberately not
re-checked here.

Shared primitives (view-class detection, write-handler enumeration, the local
-name analysis) are imported from ``check-rbac-coverage.py`` rather than
restated. #1107's lesson in this repository is explicit about the alternative:
``mcp_server/tools.py`` once carried a second copy of the role-precedence rules
under a "must be kept in step with it" comment, which was an admission that
nothing enforced it.

Usage:
    python scripts/check-broadcast-deferral.py [--root DIR] [--quiet]
    python scripts/check-broadcast-deferral.py --self-test

Exit codes:
    0  every in-scope write broadcasts, after commit, with a plain-data closure
    1  at least one finding
    2  the checker could not run (missing tree, parse error, usage error) —
       fails closed, never silently green
    3  at least one broadcast or write the checker cannot classify: run the
       ``broadcast-check`` agent on it, then either fix it or record the review
       in AGENT_REVIEWED. NOT a pass.
"""

from __future__ import annotations

import argparse
import ast
import importlib.util
import os
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path

EXIT_OK = 0
EXIT_FINDINGS = 1
EXIT_CANNOT_RUN = 2
EXIT_DEFER_TO_AGENT = 3


# ─── Shared primitives ───────────────────────────────────────────────────────
#
# check-rbac-coverage.py is the canonical home for the Django/DRF AST
# primitives; this gate is the second consumer. Loaded by path because the
# module name carries hyphens, which no import statement can spell.
def _load_shared():
    path = Path(__file__).resolve().parent / "check-rbac-coverage.py"
    if not path.is_file():
        raise SystemExit(
            f"check-broadcast-deferral: shared primitives not found at {path}"
        )
    name = "_visiban_rbac_gate"
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    # Registered before exec_module: @dataclass resolves annotations through
    # sys.modules[cls.__module__] on 3.12+, and a module that is not there yet
    # makes the decorator raise on the first dataclass in the file.
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


_shared = _load_shared()

_dotted = _shared._dotted
_parse = _shared._parse
_body_nodes = _shared._body_nodes
_calls = _shared._calls
_local_names = _shared._local_names
_is_view_class = _shared._is_view_class
_is_view_mixin = _shared._is_view_mixin
_write_handlers = _shared._write_handlers
_is_scoped = _shared._is_scoped
_load_module = _shared._load_module
CheckerError = _shared.CheckerError
_guard_findings = _shared._guard_findings


# ─── Scope ───────────────────────────────────────────────────────────────────

# Every backend app that may emit on a board or group channel. The call graph is
# built over all of these so a view handler that delegates to the services layer
# is resolved rather than guessed at.
SOURCE_ROOTS = ("backend/boards", "backend/groups", "backend/git_lens", "backend/webhooks")

# Directories under a source root that are never emit sites.
SKIP_DIR_PARTS = ("tests", "migrations", "__pycache__", "management")

# View modules whose write handlers must broadcast. Same set as the RBAC gate's
# scope, for the same reason: these are the board/group-scoped API surface.
VIEW_DIRS = ("backend/boards/views",)
VIEW_FILES = ("backend/groups/views.py", "backend/git_lens/views.py", "backend/webhooks/views.py")

# ─── The broadcast primitives ────────────────────────────────────────────────

# Functions that put a frame on the wire. A call to one of these is what
# "emitting" means.
# Matched on the *called* name, so an ``import … as _broadcast_group_event``
# alias counts without this checker having to resolve imports — the same
# convention check-ws-event-reachability.py's emit_funcs sets follow, and for the
# same reason: ``GroupViewSet.boards`` reaches the wire entirely through
# underscore-prefixed aliases.
RAW_EMIT_FUNCS = frozenset({
    "broadcast_board_event",
    "broadcast_group_event",
    "_broadcast_board_event",
    "_broadcast_group_event",
})

# Functions that emit but defer the publish themselves: record_* persists the
# feed row inside the caller's transaction and registers the on_commit publish.
# Calling one satisfies both "this write broadcasts" and "the broadcast is
# deferred" — no on_commit of the caller's own is needed or wanted.
DEFERRING_EMIT_FUNCS = frozenset({
    "record_board_event",
    "record_group_event",
    "_broadcast_after_commit",
    # boards/services/cards.py (#3489): up to 100 card.updated, or one reload,
    # each through _broadcast_after_commit.
    "record_cards_updated_or_reload",
    # boards/services/share_links.py wrappers around record_board_event. Listed
    # by name because the storm check matches call names and does not follow a
    # call into its callee, so a loop over one of these would otherwise go unseen.
    "record_share_state_board_updated",
    "record_share_link_updated",
    # webhooks/live.py (#2057): broadcast-only admin-only invalidation,
    # registered with transaction.on_commit inside the helper.
    "publish_changed",
})

ALL_EMIT_FUNCS = RAW_EMIT_FUNCS | DEFERRING_EMIT_FUNCS

# Where the deferral primitives are *defined*. A raw emit inside one of these is
# the mechanism, not a violation of it.
EMIT_DEFINITION_SITES = frozenset({
    "backend/boards/broadcast.py",
    "backend/groups/broadcast.py",
})

# ─── ORM-instance inference for on_commit closures ───────────────────────────

# An assignment whose right-hand side matches one of these produces a live ORM
# row, so capturing the target as a free variable in a commit hook holds that
# row past the transaction. Matched on the call's dotted name.
ORM_CALL_SUBSTRINGS = (".objects.",)
ORM_CALL_TAILS = frozenset({
    "get", "first", "last", "create", "get_or_create", "update_or_create",
    "select_for_update", "get_object", "get_object_or_404", "save",
})

# Handler parameters and common locals that are ORM instances by convention. A
# commit hook referencing one of these as a free variable is the exact defect
# the agent gate calls out.
ORM_NAMES = frozenset({
    "instance", "obj", "board", "card", "column", "swimlane", "label",
    "group", "membership", "comment", "attachment", "annotated", "conn",
    "serializer", "queryset", "qs", "definition", "link", "saved", "relation",
})


# ─── Recorded exceptions ─────────────────────────────────────────────────────
#
# Self-invalidating, same contract as the RBAC gate's tables and
# check-serializer-ts-parity.py's SUPPRESSIONS: when the condition that made an
# entry necessary is gone, the entry becomes a finding and asks to be deleted.

# Write actions on a board/group-scoped view that deliberately broadcast
# nothing. The reason must say why no other connected client needs to know.

NO_BROADCAST_BY_DESIGN: dict[str, str] = {
    "backend/groups/views.py::GroupViewSet::@action invite_links [post]": (
        "There is no invite_link.created event, deliberately. A group-channel "
        "frame fans out to every subscriber regardless of role, and a created "
        "invite link's payload carries admin-only fields — the raw token among "
        "them, which this response returns to its creator alone. "
        "invite_link.revoked can broadcast because its payload is the link id "
        "and nothing else (see docs/api/websocket-events-access.md). The asymmetry is the "
        "leak boundary, not an oversight."
    ),
    "backend/boards/views/boards.py::BoardViewSet::@action lane_view [delete,put]": (
        "My view (#2705) is private to request.user: no other member's screen "
        "depends on it, and the owner ruled it is neither broadcast nor in Activity. "
        "The owner's other open tabs read it on their next load."
    ),
    "backend/boards/views/boards.py::BoardViewSet::@action lane_view_seen [post]": (
        "Same private row as lane_view: what the caller has already looked at."
    ),
}

# Fan-outs that legitimately call an emit function inside a loop, because the
# loop iterates over *channels* rather than over rows on one channel.
LOOP_FANOUT_BY_DESIGN: dict[str, str] = {
    "backend/boards/services/column_config.py::_record_track_field_events": (
        "One custom_field.created / custom_field.updated per track field the column "
        "configuration save created or renamed (#3116), at most 10 (TRACKS_FIELDS_MAX), "
        "each with that definition's own payload: the per-definition events every client "
        "already applies, as the custom-field endpoints send them. There is no list-valued "
        "field event, and adding one would be a new event type. record_board_event() defers "
        "each to on_commit."
    ),
    "backend/boards/services/example_cards.py::clear_example_cards": (
        "One card.deleted per archived example card cleared (#970), the event a normal "
        "card delete sends and every client already applies, each naming its own card. "
        "Bounded by the three example cards a board is created with, once in the "
        "board's life. There is no list-valued card.deleted. record_board_event() "
        "defers each to on_commit."
    ),
    "backend/boards/views/boards.py::BoardViewSet._broadcast_limit_rows": (
        "One column.updated / swimlane.updated per column or lane whose limit a "
        "weight-limits switch or removal changed (#2894), each with that row's own "
        "payload (the shape the column and swimlane PATCH views send, which the "
        "client merges by uid), to the one board channel. Bounded by the board's "
        "columns and lanes that carry a weight limit; one admin action, not a hot path."
    ),
    "backend/boards/views/field_sets.py::CustomFieldSetViewSet._broadcast_affected": (
        "One field_set.updated per other set a membership write took fields from "
        "(#2570). All frames go to the one board channel with that set's own "
        "payload. Bounded by SET_CAP (10)."
    ),
    "backend/boards/views/field_sets.py::CustomFieldSetViewSet.copy": (
        "One custom_field.created per definition a field set copy creates "
        "(#2570), each with its own payload, to the one board channel. Bounded "
        "by MAX_PER_BOARD (30)."
    ),
    "backend/boards/services/lane_field_tiers.py::materialize": (
        "One swimlane_custom_field.updated per definition whose NULL "
        "band_visibility was just given an explicit tier (#2439), at most "
        "MAX_PER_BOARD. All frames go to the one board channel, but each carries "
        "that definition's own SwimlaneCustomFieldDefinitionSerializer payload: "
        "one bulk_updated, then one updated per definition, kept for older "
        "clients (#2712). record_board_event() defers each "
        "publish with on_commit, so a request that fails afterward rolls the "
        "writes and the events back together."
    ),
    "backend/boards/services/computed_values.py::record_cascade_deleted": (
        "One computed_value.deleted per definition a custom field delete "
        "cascaded (#1851), each with its own id and uid, to the one board "
        "channel. Bounded by the per-board definition cap (8). "
        "record_board_event() defers each publish with on_commit."
    ),
    "backend/boards/services/computed_values.py::record_cascade_updated": (
        "One computed_value.updated per definition a label delete rewrote "
        "(#1851; scope_label is SET_NULL), each with its own serializer "
        "payload, to the one board channel. Bounded by the per-board "
        "definition cap (8). record_board_event() defers each publish with "
        "on_commit."
    ),
    "backend/boards/services/stages.py::record_lane_updates": (
        "One swimlane.updated per lane whose track exceptions changed: a stage "
        "save (#1921), or a column or field delete that removed a field's last "
        "stage track (#2832). Also one per lane whose own field order a board "
        "PATCH cleared (#1456). All frames go to the one board channel, but each "
        "carries that lane's own SwimlaneSerializer payload, so they cannot be "
        "collapsed into one. record_board_event() defers each publish with "
        "on_commit. Bounded by the lanes that write changed."
    ),
    "backend/boards/views/custom_fields.py::CustomFieldDefinitionViewSet._send": (
        "board.updated from CustomFieldDefinitionViewSet when a deleted number "
        "field was the board's swimlane_rollup_field (#2275), or a deleted "
        "dropdown its class_of_service_field (#1103). The loop runs over "
        "serialize_boards_for_broadcast([board_id]) — exactly one board — and "
        "sends that board's channel frame plus its group channel frame, so it is "
        "a one-iteration loop, not a per-row storm. Deferred with on_commit."
    ),
    "backend/boards/views/custom_fields.py::CustomFieldDefinitionViewSet._broadcast_tracks_removed": (
        "When a dimension field is deleted (#2361), one column.updated per "
        "column that lost a stage track, then one swimlane.updated per lane "
        "that lost a track exception. When a choice save rewrites class limits "
        "(#1103), one column.updated per column it changed. All frames go to the one board "
        "channel, but each carries that column's or lane's own serializer "
        "payload, so they cannot be collapsed into one (same shape as "
        "services/stages.py::record_lane_updates). record_board_event() defers "
        "each publish with on_commit. Bounded by the columns and lanes that "
        "referenced the one saved or deleted field."
    ),
    "backend/boards/views/field_sets.py::broadcast_requirement_columns": (
        "One column.updated per column whose set-complete entry requirement a "
        "field set delete cascaded away (#1923). All frames go to the one board "
        "channel, but each carries that column's own ColumnSerializer payload, "
        "so they cannot be collapsed into one (same shape as "
        "views/custom_fields.py::_broadcast_tracks_removed). "
        "record_board_event() defers each publish with on_commit. Bounded by "
        "the columns that required the one deleted set."
    ),
    "backend/groups/views.py::_announce": (
        "One invite_link.revoked per revoked link, fired from the commit hook in "
        "_revoke_lapsed_admin_invite_links. A lapsed creator's links span groups "
        "(distinct channels), and each frame carries that link's own id, so they "
        "cannot be collapsed into one payload. The bound is the number of unused "
        "links that one user created, capped by the per-creator link limit."
    ),
    "backend/groups/models.py::_announce": (
        "One invite_link.revoked per link revoked by the pre_delete receiver "
        "revoke_invite_links_of_deleted_creator (#1513). Same shape as "
        "views.py::_announce: a deleted creator's links span groups (distinct "
        "channels) and each frame carries that link's own id, so they cannot be "
        "collapsed into one payload. Bounded by the unused links one user "
        "created, capped by the per-creator link limit."
    ),
    "backend/boards/models.py::revoke_board_invite_links_of_deleted_creator": (
        "One invite_link.revoked per board invite link revoked by this pre_delete "
        "receiver (#1578) — the board-side twin of groups/models.py::_announce. "
        "A deleted creator's links span boards (distinct channels) and each frame "
        "carries that link's own id, so they cannot be collapsed into one "
        "payload. record_board_event() defers each publish with on_commit. "
        "Bounded by the unused links one user created; emailed links are also "
        "capped per board by BOARD_MAX_PENDING_EMAILED_INVITES."
    ),
    "backend/boards/models.py::clear_share_links_of_deleted_enabler": (
        "One board.updated and one admin-only share_link.updated (#1967) per "
        "board whose public share link is cleared by this pre_delete receiver "
        "(#1865). The loop iterates boards (distinct channels), and each frame "
        "carries that board's own state, so they cannot be collapsed into one "
        "payload. record_board_event() defers each publish with on_commit. "
        "Bounded by the boards one user enabled sharing on."
    ),
    "backend/boards/services/share_links.py::_clear_lapsed": (
        "One board.updated and one admin-only share_link.updated (#1967) per "
        "board whose share link lapsed with its enabler's access (#1865). "
        "Distinct boards mean distinct channels, and each frame carries that "
        "board's own state. record_board_event() defers each publish with "
        "on_commit. Bounded by the boards one user enabled sharing on."
    ),
    "backend/boards/services/health_compute.py::_send_lane_updates": (
        "One swimlane.updated per lane whose computed health changed (#2245). "
        "swimlane.updated is the per-lane public event ({event, data} contract), "
        "so the frames cannot be merged into one list payload, and each carries "
        "that lane's own serialized state. The lanes are serialized in one "
        "prefetched query inside the on_commit callback (never a held ORM "
        "instance), and record_board_event() defers each publish. Bounded by "
        "the lanes on one board whose status or counts changed in this run."
    ),
    "backend/groups/views.py::_record_eviction_chunk": (
        "One member.removed per board the user actually lost access to — the "
        "loop iterates boards (distinct channels), not rows on one channel. The "
        "caller, _evict_lost_board_access(), runs post-commit, resolves roles "
        "once with get_board_roles() and caps the fan-out at "
        "BOARD_EVICTION_FANOUT_MAX. record_board_event() defers each publish."
    ),
    "backend/groups/broadcast.py::_send_inherited_rows": (
        "One member.updated per descendant group that inherits an added or "
        "re-roled member (#2235). The loop iterates subgroups (distinct group "
        "channels), and each frame carries that subgroup's own inherited row "
        "(source group, role, joined_at), so they cannot be collapsed into one "
        "payload. Callers run post-commit (transaction.on_commit). Bounded by "
        "INHERITED_ROW_FANOUT_MAX, and the user is serialized once above the loop."
    ),
    "backend/groups/broadcast.py::broadcast_member_descendant_direct_rows": (
        "One member.updated per descendant group where the re-roled user holds a "
        "direct row (#3034): the row's inherited_role changed. The loop iterates "
        "subgroups (distinct group channels), and each frame carries that "
        "subgroup's own row, so they cannot be collapsed into one payload. The "
        "caller runs post-commit (transaction.on_commit). Bounded by "
        "INHERITED_ROW_FANOUT_MAX and the depth cap; frames are built before the loop."
    ),
    "backend/groups/broadcast.py::broadcast_move_parents_updated": (
        "One group.updated to each of a moved group's old and new parent (#3081). "
        "The loop iterates at most two distinct group channels, and each frame "
        "carries that parent's own payload (its subgroup_count changed), so they "
        "cannot be collapsed into one. reparent_group registers it with "
        "transaction.on_commit; frames are built in one read before the loop."
    ),
    "backend/boards/services/cards.py::record_card_updated_frames": (
        "One card.updated per card a bulk writer changed on one board (#3080, the "
        "group move's Unassign now and its undo), the frame update_card would "
        "have recorded per card, rendered in one pass before the loop. Each frame "
        "is that card's own CardSerializer payload, the per-card contract every "
        "client merges by id. record_board_event() defers each publish with "
        "on_commit. Bounded by UNASSIGN_MAX_CARDS, or by BLOCKED_PEER_FRAME_CAP "
        "for a choice rename (#3489, via record_cards_updated_or_reload)."
    ),
    "backend/boards/services/card_links.py::announce_parent_changed": (
        "One card.parent_changed per child board that holds children of the "
        "changed parent card (#1104). The loop iterates child boards (distinct "
        "channels), and each frame carries only that board's own child card ids, "
        "so they cannot be collapsed into one payload. record_board_event() "
        "defers each publish with on_commit. Bounded by CHILDREN_PER_PARENT_LIMIT: "
        "all of a parent's children share one board, so in practice it is a "
        "one-iteration loop."
    ),
    "backend/boards/services/planned_children.py::clear_for_deleted_columns": (
        "One card.parent_changed per CHILD BOARD that held a planned child "
        "needing a deleted (or, for a Django admin board edit, detached) column "
        "(#2371, #2637). The loop iterates child boards (distinct channels), "
        "grouped above the loop across every column in the call, so a child "
        "board gets one frame however many of the columns its children needed; "
        "each frame carries only that board's own child card ids (ids only, no "
        "titles or parent data), so they cannot be collapsed into one payload; "
        "the same shape as announce_parent_changed. record_board_event() defers "
        "each publish with on_commit. The call can span several columns (the "
        "admin bulk delete), but the loop is still bounded by the number of "
        "distinct child boards that planned children of those columns, in "
        "practice a handful."
    ),
    "backend/boards/services/planned_children.py::release_on_reorder": (
        "One card.parent_changed per CHILD BOARD that held a planned child "
        "released by a column reorder (#2553). The loop iterates child boards "
        "(distinct channels), grouped above the loop, and each frame carries "
        "only that board's own child card ids (ids only, no titles or parent "
        "data), so they cannot be collapsed into one payload; the same shape "
        "as clear_for_deleted_columns. record_board_event() defers each publish "
        "with on_commit. Bounded by the number of boards holding planned "
        "children of the reordered board's parents, in practice a handful."
    ),
    "backend/boards/admin.py::CardAdmin.delete_queryset": (
        "Admin bulk delete spans boards, so the loop iterates channels. Each "
        "frame is that board's own card.deleted; there is no single channel to "
        "collapse them onto."
    ),
    "backend/boards/admin.py::ColumnAdmin.delete_queryset": (
        "Same as CardAdmin.delete_queryset — an admin bulk delete of columns "
        "spanning boards iterates channels, not rows."
    ),
    "backend/boards/admin.py::_CardChildBroadcastAdminMixin.delete_queryset": (
        "One card.updated per affected card, already deduped by card_id above "
        "the loop — a bulk delete of comments/checklist items can span cards "
        "(and boards), and each frame carries that card's own refetched "
        "payload, so the frames cannot be collapsed onto a single channel."
    ),
    "backend/boards/services/cards.py::_broadcast_blocked_peers": (
        "One card.updated per peer whose blocker_count changed. Each frame "
        "carries a different card's full payload, so they cannot be collapsed "
        "into one card.updated — the bound is the number of cards this one "
        "blocked, and the payloads are already rendered in a single prefetch "
        "pass (see the function's docstring). Since #2234 the loop runs only "
        "up to BLOCKED_PEER_FRAME_CAP peers; above it one card.bulk_updated "
        "reload frame is sent instead, so the fan-out is bounded."
    ),
    "backend/boards/signals.py::prune_swimlane_limit_columns": (
        "One swimlane.updated per swimlane whose limit_column_ids named a "
        "deleted column (#1150). Same shape as _broadcast_blocked_peers: one "
        "board channel, but each frame carries a different swimlane's full "
        "public payload, so they cannot be collapsed into one swimlane.updated "
        "without a new event shape. The payloads are re-read in one prefetch "
        "query and record_board_event() defers each publish with on_commit. "
        "Bounded by the board's swimlanes that count the deleted column; none "
        "is sent when a board or user delete started the cascade. An admin bulk "
        "delete of several columns runs the receiver once per column, so a "
        "swimlane counting two of them gets two frames; the last carries the "
        "final list."
    ),
    "backend/boards/views/cards.py::CardViewSet._broadcast_relation_change": (
        "Exactly two frames — one card.updated for each end of the relation — "
        "and both feed rows are required for a resumable cursor (#1114). Both "
        "cards are re-fetched in a single _card_queryset pass."
    ),
    "backend/groups/broadcast.py::broadcast_member_removed": (
        "One member.removed per descendant subgroup whose roster stops listing "
        "the removed user (#2168). Each frame goes to a distinct channel "
        "(group_<id> of that subgroup), and a subscriber on a subgroup channel "
        "only hears its own channel, so they cannot be collapsed into one "
        "payload. The bound is the removed group's subtree, capped by "
        "_GROUP_TRAVERSAL_MAX_DEPTH, minus subgroups where the user is still "
        "listed through a direct row or another inherited ancestor."
    ),
    "backend/groups/views.py::GroupViewSet._broadcast_deleted": (
        "One group.deleted per ancestor and per cascaded subgroup, plus one "
        "board.updated per orphaned board, fired from the commit hook in "
        "GroupViewSet.destroy (#1742). Each frame goes to a distinct channel "
        "(that ancestor's, that subgroup's own, that board's) and the subgroup "
        "and board frames carry their own ids, so they cannot be collapsed into "
        "one payload. The bound is the deleted group's ancestor chain plus its "
        "subtree, and the boards in it; event rows are persisted before commit."
    ),
    "backend/boards/services/card_links.py::announce_cards_removal": (
        "One card.children_changed per surviving parent's board and one "
        "card.parent_changed per surviving child board, recorded when cards "
        "that carry cross-board parent/child links are deleted (#1104). Each "
        "frame goes to a distinct board channel (the peer's own board) and "
        "carries only that board's ids, so they cannot be collapsed into one "
        "payload. The child-board frames are already batched per board. Bounded "
        "by the distinct peer boards of the deleted cards' links (at most 100 "
        "children per parent); record_board_event() defers each publish with "
        "on_commit."
    ),
    "backend/boards/services/card_links.py::_record_children_pings": (
        "One ids-only card.children_changed {parent_id} per distinct parent "
        "passed in by announce_children_changed (the changed child cards, #2210; "
        "bounded by the input: one card, the blocked peers of one card, or of a "
        "whole container on a container or admin delete) and by "
        "_ping_parents_of_shown_children (children whose title, assignee, lane "
        "or position changed, #2654, #2850, or whose assignee is being deleted, "
        "#2851). Each frame names one parent and goes to that parent's board "
        "channel, so they cannot be collapsed. Above CONTAINER_RENAME_ID_CAP "
        "parents on one parent board that board gets ONE "
        "card.children_bulk_changed {parent_ids: [], reload: true} instead "
        "(#2234, the #2500 bound). Pairs are deduplicated before the loop. "
        "record_board_event() records in the caller's transaction and defers "
        "each publish with on_commit."
    ),
    "backend/boards/services/card_links.py::_send_child_board_counts_ping": (
        "One card.children_bulk_changed {parent_ids: [], recheck_after_s} per "
        "distinct PARENT board of one child board whose column card counts "
        "changed (#2849). Each frame goes to a distinct parent board's channel, "
        "so they cannot be collapsed. Runs from on_commit, and at most once per "
        "child board per CHILD_COUNTS_PING_WINDOW_S (a cache.add gate), so a "
        "burst of writes sends one frame per parent board per window."
    ),
    "backend/boards/services/card_links.py::announce_child_board_shown_changed": (
        "One card.children_bulk_changed {parent_ids: []} per distinct PARENT "
        "board when a child board's name, WIP settings or columns change "
        "(#2654). Each frame goes to a distinct parent board's channel, so they "
        "cannot be collapsed. Bounded by the parent boards of one child board, "
        "deduplicated before the loop; one read however many parents. "
        "record_board_event() records in the caller's transaction and defers "
        "each publish with on_commit."
    ),
    "backend/boards/services/card_links.py::_publish_sibling_frames": (
        "One ids-only card.parent_changed {card_ids, siblings: true} per "
        "(parent, child board) pair whose sibling counts changed (#2443). Each "
        "frame names one parent's children and is gated to THAT parent's board "
        "(audience_board_id), so frames for different parents cannot be "
        "merged. Bounded like announce_children_changed: the distinct parents "
        "of the cards one write touched, each with one child board, and above "
        "CONTAINER_RENAME_ID_CAP pairs for one (child board, parent board) "
        "one reload frame replaces them (#2234). Runs from "
        "the single transaction.on_commit callback _announce_siblings "
        "registers, with plain (board id, board id, ids) tuples."
    ),
    "backend/boards/services/card_links.py::announce_columns_children_changed": (
        "One ids-only card.children_bulk_changed per distinct PARENT board when a "
        "child-board column's is_done flips or the first column changes (#2500). "
        "Each frame goes to a distinct parent board's channel and carries only "
        "that board's parent ids (capped at CONTAINER_RENAME_ID_CAP, else "
        "{parent_ids: [], reload: true}), so they cannot be collapsed. Bounded by "
        "the distinct parent boards of the columns' live children; one ranked "
        "read however many parents. record_board_event() defers each publish "
        "with on_commit."
    ),
    "backend/boards/services/card_links.py::announce_parent_container_renamed": (
        "One card.parent_changed per distinct child board when a parent-tier "
        "board, column or lane is renamed (#2416). Each frame goes to a distinct "
        "board channel and carries only that board's child ids (capped at "
        "CONTAINER_RENAME_ID_CAP, else {card_ids: [], reload: true}), so they "
        "cannot be collapsed. Bounded by the distinct child boards of the "
        "container's parents; two link reads however many parents. "
        "record_board_event() defers each publish with on_commit."
    ),
}

# Broadcasts or writes whose shape the checker cannot classify and the
# broadcast-check AGENT has reviewed. Records what it found.
AGENT_REVIEWED: dict[str, str] = {
    "backend/boards/views/import_export.py::BoardImportExportMixin::@action import_board [post]": (
        "JSON and CSV board import (#2125). The handler dispatches to "
        "_import_json / _import_csv through a local variable, which this call "
        "graph cannot follow, so it reads as reaching no emit. Both importers "
        "do broadcast (JSON in _finish_json_board, #2972): each builds a plain-data _broadcast_created closure "
        "(board id and payload only, no ORM capture) and defers it with "
        "transaction.on_commit before returning, announcing the new board. "
        "Reviewed by hand, not by a broadcast-check agent run; "
        "AGENT_REVIEWED_GUARDS below re-checks that the handler still reaches "
        "both importers and that each still defers with on_commit. The other four mixin writes need no entry: invite_links, "
        "invite_link_send and revoke_invite_link reach record_board_event, and "
        "import_trello reaches _broadcast_imported_board (on_commit)."
    ),
    "backend/groups/views.py::GroupViewSet::@action import_group [post]": (
        "Group bundle import (#2972). The handler reaches import_group_bundle "
        "through a lazy import inside the method, which this call graph cannot "
        "follow, so it reads as reaching no emit. It does reach the same "
        "deferred sends as a single board import: each imported board is "
        "finished by _finish_json_board (a plain-data closure deferred with "
        "transaction.on_commit), and the group itself is announced by "
        "GroupViewSet.perform_create through _create_imported_group. Finishing "
        "each board comes after the links are written, so a rolled-back import "
        "sends nothing. Reviewed by the broadcast-check agent for #2972; "
        "AGENT_REVIEWED_GUARDS below re-checks both calls."
    ),
}

# The chain each AGENT_REVIEWED entry relies on, in the same
# ``(module, function, callee)`` form as check-rbac-coverage.py (#2125): the
# function must still call or reference ``callee``. Without it, deleting
# ``transaction.on_commit(_broadcast_created)`` from an importer would still
# exit 0 because the handler is skipped.
_IMPORT = "backend/boards/views/import_export.py"
_MIXIN = "BoardImportExportMixin"
AGENT_REVIEWED_GUARDS: dict[str, tuple[tuple[str, str, str], ...]] = {
    f"{_IMPORT}::{_MIXIN}::@action import_board [post]": (
        (_IMPORT, f"{_MIXIN}.import_board", "_import_json"),
        (_IMPORT, f"{_MIXIN}.import_board", "_import_csv"),
        (_IMPORT, f"{_MIXIN}._import_json", "_finish_json_board"),
        (_IMPORT, "_finish_json_board", "on_commit"),
        (_IMPORT, f"{_MIXIN}._import_csv", "on_commit"),
    ),
    "backend/groups/views.py::GroupViewSet::@action import_group [post]": (
        ("backend/boards/views/group_bundle.py", "import_group_bundle", "_finish_json_board"),
        ("backend/groups/views.py", "GroupViewSet._create_imported_group", "perform_create"),
    ),
}


# ─── Call graph ──────────────────────────────────────────────────────────────


@dataclass
class FuncNode:
    key: str                   # "rel::Class.method" or "rel::func"
    name: str                  # bare name, for cross-module edges
    rel: str
    node: ast.AST
    calls: tuple[tuple[str, str], ...]  # (kind, tail) per call, body only
    emits_directly: bool


def _iter_py(root: Path) -> list[str]:
    rels: list[str] = []
    for src in SOURCE_ROOTS:
        base = root / src
        if not base.is_dir():
            raise CheckerError(f"source root not found: {src}")
        for p in sorted(base.rglob("*.py")):
            parts = set(p.relative_to(base).parts[:-1])
            if parts & set(SKIP_DIR_PARTS):
                continue
            rels.append(str(p.relative_to(root)))
    if not rels:
        raise CheckerError("no backend source files found")
    return rels


def _called_tails(fn: ast.AST) -> tuple[tuple[str, str], ...]:
    """Return ``((kind, tail), …)`` for every call in *fn*'s body.

    ``kind`` is ``"self"`` for ``self.x()``, ``"free"`` for a call through a
    module-level or imported name, and ``"local"`` for a method on something this
    function bound itself.

    The distinction is load-bearing. Resolving every call by bare name alone made
    ``instance.delete()`` in ``LabelViewSet.perform_destroy`` edge to
    ``LensConnectionView.delete`` — which does broadcast — so a handler that
    broadcast nothing was reported as clean. A method on a local object is never
    a call into the module-level call graph.
    """
    locals_ = _local_names(fn)
    out: list[tuple[str, str]] = []
    for call in _calls(fn):
        dotted = _dotted(call.func)
        if not dotted:
            continue
        tail = dotted.rsplit(".", 1)[-1]
        root = dotted.split(".", 1)[0]
        if dotted.startswith(("self.", "cls.")):
            out.append(("self", tail))
        elif root in locals_ and "." in dotted:
            out.append(("local", tail))
        else:
            out.append(("free", tail))
    return tuple(out)


def _walk_functions(tree: ast.Module, rel: str):
    """Yield ``(key, name, node)`` for every function, nested ones included."""

    def recurse(node, prefix):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.ClassDef):
                yield from recurse(child, f"{prefix}{child.name}.")
            elif isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef)):
                yield f"{rel}::{prefix}{child.name}", child.name, child
                yield from recurse(child, f"{prefix}{child.name}.")

    yield from recurse(tree, "")


def _build_graph(root: Path, rels: list[str]) -> tuple[dict[str, FuncNode], set[str]]:
    """Return ``({key: FuncNode}, emitting_keys)``.

    ``emitting_keys`` is closed under reachability: a function that calls a
    function that emits is itself an emitter. Cross-module edges are resolved by
    bare name, which over-approximates when two modules define the same name —
    deliberately the safe direction, since an over-approximated emitter set can
    only *suppress* a finding the agent would still catch, never invent one.
    """
    nodes: dict[str, FuncNode] = {}
    by_name: dict[str, list[str]] = {}

    for rel in rels:
        tree = _parse(root, root / rel, rel)
        for key, name, node in _walk_functions(tree, rel):
            tails = _called_tails(node)
            nodes[key] = FuncNode(
                key=key,
                name=name,
                rel=rel,
                node=node,
                calls=tails,
                emits_directly=any(
                    kind != "local" and tail in ALL_EMIT_FUNCS for kind, tail in tails
                ),
            )
            by_name.setdefault(name, []).append(key)

    def _targets(key: str, kind: str, tail: str) -> tuple[str, ...]:
        if kind == "local":
            return ()
        if kind == "self":
            # Same class only. The class prefix is the first path segment after
            # "::"; a nested helper inside a method resolves through it too.
            rel_part, _, qual = key.partition("::")
            owner = qual.split(".", 1)[0]
            candidate = f"{rel_part}::{owner}.{tail}"
            return (candidate,) if candidate in nodes else ()
        return tuple(by_name.get(tail, ()))

    emitting = {k for k, v in nodes.items() if v.emits_directly}
    changed = True
    while changed:
        changed = False
        for key, fn in nodes.items():
            if key in emitting:
                continue
            for kind, tail in fn.calls:
                if any(t in emitting for t in _targets(key, kind, tail)):
                    emitting.add(key)
                    changed = True
                    break
    return nodes, emitting


# ─── Deferral analysis ───────────────────────────────────────────────────────


def _parents(tree: ast.Module) -> dict[int, ast.AST]:
    out: dict[int, ast.AST] = {}
    for node in ast.walk(tree):
        for child in ast.iter_child_nodes(node):
            out[id(child)] = node
    return out


def _deferred_callables(tree: ast.Module) -> tuple[set[int], list[str]]:
    """Return ``(ids of callables registered with on_commit, unresolvable regs)``."""
    deferred: set[int] = set()
    unresolved: list[str] = []
    # name -> nested function node, collected once for the whole module
    defs: dict[str, list[ast.AST]] = {}
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            defs.setdefault(node.name, []).append(node)

    for call in (n for n in ast.walk(tree) if isinstance(n, ast.Call)):
        if _dotted(call.func).rsplit(".", 1)[-1] != "on_commit":
            continue
        if not call.args:
            unresolved.append(f"on_commit() with no callable (line {call.lineno})")
            continue
        arg = call.args[0]
        if isinstance(arg, ast.Lambda):
            deferred.add(id(arg))
        elif isinstance(arg, ast.Name) and arg.id in defs:
            for d in defs[arg.id]:
                deferred.add(id(d))
        elif isinstance(arg, (ast.Name, ast.Attribute)):
            # A module-level or imported callable: resolvable by name only, and
            # its body is checked wherever it is defined.
            tail = _dotted(arg).rsplit(".", 1)[-1]
            if tail in defs:
                for d in defs[tail]:
                    deferred.add(id(d))
            else:
                unresolved.append(
                    f"on_commit({_dotted(arg)}) — callable defined elsewhere "
                    f"(line {call.lineno})"
                )
        else:
            unresolved.append(
                f"on_commit(<{type(arg).__name__}>) at line {call.lineno}"
            )

    # Deferral is transitive: `on_commit(lambda: _broadcast_star(starred=True))`
    # defers everything `_broadcast_star` does, so the broadcast inside it is
    # deferred too. Closed to a fixpoint rather than one level, because a hook
    # may be two helpers deep.
    changed = True
    while changed:
        changed = False
        for node in list(ast.walk(tree)):
            if id(node) not in deferred:
                continue
            for call in _calls(node):
                tail = _dotted(call.func).rsplit(".", 1)[-1]
                for d in defs.get(tail, ()):
                    if id(d) not in deferred:
                        deferred.add(id(d))
                        changed = True
    return deferred, unresolved


def _enclosing_chain(node: ast.AST, parents: dict[int, ast.AST]) -> list[ast.AST]:
    chain = []
    cur = parents.get(id(node))
    while cur is not None:
        chain.append(cur)
        cur = parents.get(id(cur))
    return chain


def _orm_flavored(name: str, enclosing: ast.AST) -> bool:
    """True when *name*, bound in *enclosing*, is demonstrably a live ORM row."""
    if name in ORM_NAMES:
        return True
    for node in ast.walk(enclosing):
        if not isinstance(node, ast.Assign):
            continue
        if not any(isinstance(t, ast.Name) and t.id == name for t in node.targets):
            continue
        rhs = node.value
        if isinstance(rhs, ast.Call):
            dotted = _dotted(rhs.func)
            tail = dotted.rsplit(".", 1)[-1]
            if any(s in dotted for s in ORM_CALL_SUBSTRINGS) or tail in ORM_CALL_TAILS:
                return True
    return False


def _free_orm_captures(fn: ast.AST, parents: dict[int, ast.AST]) -> list[str]:
    """Return names *fn* reads from its enclosing function that are ORM rows.

    The accepted capture mechanism is a default argument
    (``def _send(bid=board_id, pl=payload):``), which snapshots the value at
    registration time. A name read straight out of the enclosing scope is only a
    finding when the checker can show it holds an ORM row — a plain int or dict
    read that way is untidy but not the defect this detector is about.
    """
    params = {a.arg for a in fn.args.args + fn.args.kwonlyargs + fn.args.posonlyargs}
    if fn.args.vararg:
        params.add(fn.args.vararg.arg)
    if fn.args.kwarg:
        params.add(fn.args.kwarg.arg)
    own = _local_names(fn)

    enclosing = None
    for anc in _enclosing_chain(fn, parents):
        if isinstance(anc, (ast.FunctionDef, ast.AsyncFunctionDef)):
            enclosing = anc
            break
    if enclosing is None:
        return []
    outer = _local_names(enclosing) - params

    body = fn.body if isinstance(fn, (ast.FunctionDef, ast.AsyncFunctionDef)) else [fn.body]
    read: set[str] = set()
    for stmt in body:
        for node in ast.walk(stmt):
            if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
                read.add(node.id)

    bad = []
    for name in sorted(read - params - own):
        if name not in outer:
            continue
        if _orm_flavored(name, enclosing):
            bad.append(name)
    return bad


# ─── The check ───────────────────────────────────────────────────────────────


@dataclass
class Report:
    findings: list[str] = field(default_factory=list)
    defers: list[str] = field(default_factory=list)
    modules: int = 0
    emit_sites: int = 0
    write_actions: int = 0
    no_broadcast: int = 0
    loop_fanouts: int = 0
    reviewed: int = 0


def run(root: Path, *, quiet: bool = False) -> Report:
    rep = Report()
    rels = _iter_py(root)
    # The node map is not needed here — reachability is the whole question.
    _, emitting = _build_graph(root, rels)

    used_no_broadcast: set[str] = set()
    used_loop: set[str] = set()
    used_reviewed: set[str] = set()

    # ── 2, 3, 4: every emit site ───────────────────────────────────────────
    for rel in rels:
        tree = _parse(root, root / rel, rel)
        rep.modules += 1
        parents = _parents(tree)
        deferred, unresolved_regs = _deferred_callables(tree)
        for note in unresolved_regs:
            rep.defers.append(f"{rel}: {note} — cannot prove the broadcast is deferred.")

        for call in (n for n in ast.walk(tree) if isinstance(n, ast.Call)):
            tail = _dotted(call.func).rsplit(".", 1)[-1]
            if tail not in ALL_EMIT_FUNCS:
                continue
            rep.emit_sites += 1
            chain = _enclosing_chain(call, parents)

            # ── 2. deferred? ────────────────────────────────────────────────
            if tail in RAW_EMIT_FUNCS and rel not in EMIT_DEFINITION_SITES:
                in_deferred = any(id(a) in deferred for a in chain)
                if not in_deferred:
                    rep.findings.append(
                        f"{rel}:{call.lineno}: {tail}() is not inside a "
                        f"transaction.on_commit() callable — a rollback after this "
                        f"point publishes state that never committed. Use "
                        f"record_board_event(), or register the publish with "
                        f"transaction.on_commit()."
                    )

            # ── 4. storm? ───────────────────────────────────────────────────
            loop = next(
                (a for a in chain if isinstance(a, (ast.For, ast.While, ast.AsyncFor))),
                None,
            )
            if loop is not None:
                # Qualified with the enclosing class where there is one, so
                # CardAdmin.delete_queryset and ColumnAdmin.delete_queryset are
                # two entries rather than one that silently covers both.
                owner = next(
                    (
                        a.name
                        for a in chain
                        if isinstance(a, (ast.FunctionDef, ast.AsyncFunctionDef))
                    ),
                    "<module>",
                )
                owner_cls = next(
                    (a.name for a in chain if isinstance(a, ast.ClassDef)), None
                )
                if owner_cls:
                    owner = f"{owner_cls}.{owner}"
                loop_key = f"{rel}::{owner}"
                if loop_key in LOOP_FANOUT_BY_DESIGN:
                    used_loop.add(loop_key)
                    rep.loop_fanouts += 1
                else:
                    rep.findings.append(
                        f"{rel}:{call.lineno}: {tail}() inside a loop in {owner}() "
                        f"— one frame per row is a broadcast storm. Broadcast once "
                        f"with the full updated list, or record the fan-out in "
                        f"LOOP_FANOUT_BY_DESIGN with the channels it iterates."
                    )

        # ── 3. ORM instance held in a commit hook ──────────────────────────
        for node in ast.walk(tree):
            if id(node) not in deferred:
                continue
            emits = any(
                _dotted(c.func).rsplit(".", 1)[-1] in ALL_EMIT_FUNCS
                for c in _calls(node)
            )
            if not emits:
                # Not a broadcast hook; payload-staleness is this gate's concern
                # only where a frame goes on the wire.
                continue
            for name in _free_orm_captures(node, parents):
                owner = getattr(node, "name", "<lambda>")
                rep.findings.append(
                    f"{rel}:{node.lineno}: commit hook {owner} reads ORM value "
                    f"'{name}' from the enclosing scope. Build the payload inside "
                    f"the atomic block and capture it through a default argument "
                    f"({owner}({name[:2]}={name}))."
                )

    # ── 1: every board/group-scoped write broadcasts ────────────────────────
    view_rels: list[str] = []
    for d in VIEW_DIRS:
        base = root / d
        if not base.is_dir():
            raise CheckerError(f"view directory not found: {d}")
        view_rels += [
            str(p.relative_to(root))
            for p in sorted(base.glob("*.py"))
            if p.name != "__init__.py"
        ]
    for f in VIEW_FILES:
        if not (root / f).is_file():
            raise CheckerError(f"view module not found: {f}")
        view_rels.append(f)

    for rel in view_rels:
        mod = _load_module(root, rel)
        for cls in mod.classes:
            # A mixin's writes run on a scoped viewset, so it is always scanned,
            # as check-rbac-coverage does (#2125); without this the five mixin
            # writes (invite_links, invite_link_send, revoke_invite_link,
            # import_board, import_trello) were never held to "every write
            # broadcasts".
            mixin = _is_view_mixin(cls)
            if not mixin and (not _is_view_class(cls) or not _is_scoped(cls, mod)):
                continue
            for label, handlers in _write_handlers(cls):
                rep.write_actions += 1
                key = f"{rel}::{cls.name}::{label}"
                emits = any(
                    f"{rel}::{cls.name}.{fn.name}" in emitting for fn in handlers
                )
                if key in AGENT_REVIEWED:
                    used_reviewed.add(key)
                    rep.reviewed += 1
                    continue
                if key in NO_BROADCAST_BY_DESIGN:
                    used_no_broadcast.add(key)
                    rep.no_broadcast += 1
                    if emits:
                        rep.findings.append(
                            f"{key}: recorded in NO_BROADCAST_BY_DESIGN but now "
                            f"broadcasts — delete the stale entry."
                        )
                    continue
                if not emits:
                    rep.findings.append(
                        f"{key}: writes board/group state but reaches no "
                        f"broadcast_*_event() / record_*_event() on any path — "
                        f"every other connected client's view goes stale with no "
                        f"error anywhere."
                    )

    for table, used, name in (
        (NO_BROADCAST_BY_DESIGN, used_no_broadcast, "NO_BROADCAST_BY_DESIGN"),
        (LOOP_FANOUT_BY_DESIGN, used_loop, "LOOP_FANOUT_BY_DESIGN"),
        (AGENT_REVIEWED, used_reviewed, "AGENT_REVIEWED"),
    ):
        for key, reason in table.items():
            if key not in used:
                rep.findings.append(
                    f"{name} entry {key} matches nothing any more — delete it. "
                    f"(recorded reason: {reason.splitlines()[0]})"
                )

    rep.findings.extend(
        _guard_findings(
            root, AGENT_REVIEWED_GUARDS, AGENT_REVIEWED, "AGENT_REVIEWED_GUARDS"
        )
    )

    if not quiet:
        _print_report(rep)
    return rep


def _print_report(rep: Report) -> None:
    for f in rep.findings:
        print(f"FINDING: {f}")
    for d in rep.defers:
        print(f"DEFER:   {d}")
    print()
    print(
        f"check-broadcast-deferral: {rep.modules} module(s), {rep.emit_sites} "
        f"emit site(s), {rep.write_actions} write action(s) — "
        f"{len(rep.findings)} finding(s), {len(rep.defers)} defer(s), "
        f"{rep.no_broadcast} no-broadcast-by-design, "
        f"{rep.loop_fanouts} loop-fanout-by-design, {rep.reviewed} agent-reviewed."
    )
    if rep.defers:
        print()
        print(
            "One or more broadcasts could not be classified. Run the "
            "`broadcast-check` agent on each DEFER above, then either fix the gap "
            "or record the review in AGENT_REVIEWED in this script. A defer is "
            "not a pass."
        )
    elif not rep.findings:
        print("Every in-scope write broadcasts, after commit, with a plain-data closure.")


# ─── Self-test (#1093) ───────────────────────────────────────────────────────

_FIX_MODELS = '''\
from django.db import models


class Board(models.Model):
    pass


class Card(models.Model):
    board = models.ForeignKey(Board, on_delete=models.CASCADE)
'''

_FIX_BROADCAST = '''\
from django.db import transaction

EVT_CARD_UPDATED = "card.updated"


def broadcast_board_event(board_id, event_type, payload):
    pass


def record_board_event(board_id, event_type, payload, *, actor_id=None):
    transaction.on_commit(
        lambda: broadcast_board_event(board_id, event_type, payload)
    )
'''

_FIX_GROUP_BROADCAST = '''\
EVT_GROUP_UPDATED = "group.updated"


def broadcast_group_event(group_id, event_type, payload):
    pass
'''

_FIX_CARD_VIEWS = '''\
from django.db import transaction
from rest_framework import viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated

from .. import broadcast as _broadcast
from ..permissions import get_board_for_user
from ..serializers import CardSerializer


class CardViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated]

    def _board_and_role(self):
        return get_board_for_user(self.kwargs["board_pk"], self.request.user)

    def perform_create(self, serializer):
        board, role = self._board_and_role()
        with transaction.atomic():
            card = serializer.save(board=board)
            card_data = CardSerializer(card).data
            board_id = board.id
            _broadcast.record_board_event(board_id, _broadcast.EVT_CARD_UPDATED, card_data)

    def perform_destroy(self, instance):
        board, role = self._board_and_role()
        board_id = board.id
        card_uid = instance.uid
        with transaction.atomic():
            instance.delete()
            payload = {"card_uid": card_uid}

            def _send(bid=board_id, pl=payload):
                _broadcast.broadcast_board_event(bid, _broadcast.EVT_CARD_UPDATED, pl)

            transaction.on_commit(_send)

    @action(detail=True, methods=["post"])
    def touch(self, request, board_pk=None, pk=None):
        board, role = self._board_and_role()
        with transaction.atomic():
            board.save()
            _broadcast.record_board_event(board.id, _broadcast.EVT_CARD_UPDATED, {})
'''

_FIX_GROUP_VIEWS = '''\
from django.db import transaction
from rest_framework import viewsets
from rest_framework.permissions import IsAuthenticated

from boards.permissions import get_board_role
from .broadcast import broadcast_group_event, EVT_GROUP_UPDATED


def _require_group_admin(user, group):
    raise NotImplementedError


class GroupViewSet(viewsets.ModelViewSet):
    permission_classes = [IsAuthenticated]

    def perform_update(self, serializer):
        group = serializer.instance
        _require_group_admin(self.request.user, group)
        role = get_board_role(self.request.user, group)
        with transaction.atomic():
            serializer.save()
            gid = group.pk
            payload = {"id": gid}

            def _send(g=gid, pl=payload):
                broadcast_group_event(g, EVT_GROUP_UPDATED, pl)

            transaction.on_commit(_send)
'''

_FIX_LENS_VIEWS = '''\
from django.db import transaction
from rest_framework.views import APIView
from rest_framework.permissions import IsAuthenticated

from boards.broadcast import record_board_event, EVT_CARD_UPDATED
from boards.permissions import get_board_for_user


def _require_board_admin(role):
    raise NotImplementedError


class LensConnectionView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, board_id):
        board, role = get_board_for_user(board_id, request.user)
        _require_board_admin(role)
        with transaction.atomic():
            record_board_event(board.id, EVT_CARD_UPDATED, {"board_id": board.id})
'''

_FIXTURE = {
    "backend/boards/models.py": _FIX_MODELS,
    "backend/boards/broadcast.py": _FIX_BROADCAST,
    "backend/boards/permissions.py": "def get_board_for_user(b, u):\n    return None, None\n\n\ndef get_board_role(u, b):\n    return None\n",
    "backend/boards/serializers.py": "class CardSerializer:\n    pass\n",
    "backend/boards/views/__init__.py": "",
    "backend/boards/views/cards.py": _FIX_CARD_VIEWS,
    "backend/groups/broadcast.py": _FIX_GROUP_BROADCAST,
    "backend/groups/views.py": _FIX_GROUP_VIEWS,
    "backend/git_lens/views.py": _FIX_LENS_VIEWS,
    # A source root must exist; the webhooks views write nothing in the fixture.
    "backend/webhooks/views.py": "",
}

_FIXTURE_TABLES = {"no_broadcast": {}, "loop": {}, "reviewed": {}}


def _materialize(root: Path, overrides=None):
    for rel, body in {**_FIXTURE, **(overrides or {})}.items():
        p = root / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(body, encoding="utf-8")


def _mutate(rel, old, new):
    assert old in _FIXTURE[rel], f"self-test fixture drift: {old!r} not in {rel}"
    return {rel: _FIXTURE[rel].replace(old, new, 1)}


def self_test() -> int:
    """Prove each detector still fires against a deliberately broken fixture."""
    cases = [
        ("clean fixture passes", {}, None, None, {}),
        (
            "write action that broadcasts nothing",
            _mutate(
                "backend/boards/views/cards.py",
                "            _broadcast.record_board_event(board_id, _broadcast.EVT_CARD_UPDATED, card_data)",
                "            pass",
            ),
            "reaches no broadcast_*_event()",
            None,
            {},
        ),
        (
            "raw broadcast not deferred with on_commit",
            _mutate(
                "backend/boards/views/cards.py",
                "            def _send(bid=board_id, pl=payload):\n"
                "                _broadcast.broadcast_board_event(bid, _broadcast.EVT_CARD_UPDATED, pl)\n"
                "\n"
                "            transaction.on_commit(_send)",
                "            _broadcast.broadcast_board_event(board_id, _broadcast.EVT_CARD_UPDATED, payload)",
            ),
            "is not inside a transaction.on_commit()",
            None,
            {},
        ),
        (
            "commit hook holding an ORM instance",
            _mutate(
                "backend/boards/views/cards.py",
                "            def _send(bid=board_id, pl=payload):\n"
                "                _broadcast.broadcast_board_event(bid, _broadcast.EVT_CARD_UPDATED, pl)",
                "            def _send():\n"
                "                _broadcast.broadcast_board_event(board.id, _broadcast.EVT_CARD_UPDATED, payload)",
            ),
            "from the enclosing scope",
            None,
            {},
        ),
        (
            "broadcast storm — one frame per row in a loop",
            _mutate(
                "backend/boards/views/cards.py",
                "            _broadcast.record_board_event(board.id, _broadcast.EVT_CARD_UPDATED, {})",
                "            for c in board.cards.all():\n"
                "                _broadcast.record_board_event(board.id, _broadcast.EVT_CARD_UPDATED, {})",
            ),
            "inside a loop",
            None,
            {},
        ),
        (
            "group-channel write that broadcasts nothing",
            _mutate(
                "backend/groups/views.py",
                "            def _send(g=gid, pl=payload):\n"
                "                broadcast_group_event(g, EVT_GROUP_UPDATED, pl)\n"
                "\n"
                "            transaction.on_commit(_send)",
                "            pass",
            ),
            "reaches no broadcast_*_event()",
            None,
            {},
        ),
        (
            "on_commit handed something unreadable defers instead of passing",
            _mutate(
                "backend/boards/views/cards.py",
                "            transaction.on_commit(_send)",
                "            transaction.on_commit(HOOKS[0])",
            ),
            None,
            "cannot prove the broadcast is deferred",
            {},
        ),
        (
            "stale LOOP_FANOUT_BY_DESIGN entry",
            {},
            "matches nothing any more",
            None,
            {"loop": {"backend/boards/views/cards.py::gone": "fixture: stale."}},
        ),
        (
            "stale NO_BROADCAST_BY_DESIGN entry (action now broadcasts)",
            {},
            "recorded in NO_BROADCAST_BY_DESIGN but now broadcasts",
            None,
            {"no_broadcast": {
                "backend/boards/views/cards.py::CardViewSet::create": "fixture: stale."
            }},
        ),
    ]

    global NO_BROADCAST_BY_DESIGN, LOOP_FANOUT_BY_DESIGN, AGENT_REVIEWED
    global AGENT_REVIEWED_GUARDS
    real = (NO_BROADCAST_BY_DESIGN, LOOP_FANOUT_BY_DESIGN, AGENT_REVIEWED, AGENT_REVIEWED_GUARDS)

    print("=== check-broadcast-deferral.py --self-test ===")
    failures = 0
    for name, overrides, expect_finding, expect_defer, tables in cases:
        NO_BROADCAST_BY_DESIGN = dict(tables.get("no_broadcast", {}))
        LOOP_FANOUT_BY_DESIGN = dict(tables.get("loop", {}))
        AGENT_REVIEWED = dict(tables.get("reviewed", {}))
        AGENT_REVIEWED_GUARDS = {}  # fixture tree has no import_export.py
        try:
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                _materialize(root, overrides)
                rep = run(root, quiet=True)
        except CheckerError as exc:
            print(f"  x  {name}: checker aborted: {exc}")
            failures += 1
            continue
        finally:
            NO_BROADCAST_BY_DESIGN, LOOP_FANOUT_BY_DESIGN, AGENT_REVIEWED, AGENT_REVIEWED_GUARDS = real

        if expect_finding is None and expect_defer is None:
            ok = not rep.findings and not rep.defers
        else:
            ok = True
            if expect_finding is not None:
                ok &= any(expect_finding in f for f in rep.findings)
            if expect_defer is not None:
                ok &= any(expect_defer in d for d in rep.defers)
        if ok:
            print(f"  ok {name}")
        else:
            print(f"  x  {name}: expected finding={expect_finding!r} defer={expect_defer!r}")
            for f in rep.findings:
                print(f"       FINDING: {f}")
            for d in rep.defers:
                print(f"       DEFER:   {d}")
            failures += 1

    print()
    if failures:
        print(f"check-broadcast-deferral --self-test: {failures} of {len(cases)} cases FAILED")
        return EXIT_FINDINGS
    print(f"check-broadcast-deferral --self-test: all {len(cases)} cases passed")
    return EXIT_OK


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="Assert every board/group-scoped write broadcasts, after commit (#1143).",
    )
    parser.add_argument(
        "--root",
        default=os.environ.get("CI_PROJECT_DIR") or str(Path(__file__).resolve().parent.parent),
        help="repository root (default: the checkout this script lives in)",
    )
    parser.add_argument("--quiet", action="store_true", help="suppress the report body")
    parser.add_argument(
        "--self-test",
        action="store_true",
        help="prove the detection logic against known-bad fixtures and exit",
    )
    args = parser.parse_args(argv)

    if args.self_test:
        return self_test()

    try:
        rep = run(Path(args.root), quiet=args.quiet)
    except CheckerError as exc:
        print(f"check-broadcast-deferral: cannot run: {exc}", file=sys.stderr)
        return EXIT_CANNOT_RUN
    if rep.findings:
        return EXIT_FINDINGS
    if rep.defers:
        return EXIT_DEFER_TO_AGENT
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
