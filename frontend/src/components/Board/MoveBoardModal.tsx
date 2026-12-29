import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import axios from "axios";
import { listAllGroups } from "../../api/groups";
import { moveBoardToGroup } from "../../api/boards";
import { buildGroupTree } from "../../utils/groupTree";
import type { Board, Group } from "../../types";
import ModalWrapper from "../shared/ModalWrapper";
import SelectedCheck from "../Common/SelectedCheck";

interface TreeNode {
  group: Group;
  children: TreeNode[];
}

// Placing a board in a group needs group admin there or on an ancestor; the
// server reports that per group as `can_place_boards` (#1692). Groups the
// caller cannot place into stay in the tree (their subgroups may be
// placeable, and the tree is the navigation) but are blocked with a reason
// (frontend/CLAUDE.md, "Blocked rows in pickers"). The board's current group
// stays selectable even then: choosing it again is "leave the board where it
// is", which sends no request.
const NOT_PLACEABLE_REASON = "Group admins only";
const CURRENT_GROUP_NOTE = "Current group";
// Taking a board out of the group it is in (to Personal or to another group)
// needs admin standing on that group too. When the caller lacks it, every
// destination but the current group is blocked with this reason, so the
// picker does not offer moves the server will refuse.
const NOT_LEAVABLE_REASON = "Current group admins only";
const NOT_LEAVABLE_HINT = "Only an admin of this board's current group can move it out of that group.";
// Taking a board out from under the groups above its subgroup needs admin on
// one of those groups (#3605). A destination that is itself under all of them
// (a sibling subgroup, a group inside the current one) does not.
const NOT_LEAVABLE_ABOVE_REASON = "Parent group admins only";
const NOT_LEAVABLE_ABOVE_HINT = "Only an admin of a group above this board's current group can move it out from under that group.";

/** `id` and every group above it, from the loaded list. */
function groupChain(id: number | null, byId: ReadonlyMap<number, Group>): Set<number> {
  const chain = new Set<number>();
  for (let next = id; next !== null && !chain.has(next); next = byId.get(next)?.parent ?? null) chain.add(next);
  return chain;
}

/** Why the board may not go to `destination` (null is Personal) because of the group it leaves, or null. */
type LeaveReason = (destination: number | null) => string | null;

/**
 * The leave rule for this board. `can_place_boards` on a group is the admin
 * standing (on it or an ancestor) the server checks. A current or parent group
 * missing from the list blocks nothing: the server stays the authority and its
 * refusal copy covers that case.
 */
function leaveRule(board: Board, groups: Group[]): LeaveReason {
  const byId = new Map(groups.map((g) => [g.id, g] as const));
  const current = board.group === null ? undefined : byId.get(board.group);
  if (current === undefined) return () => null;
  if (!current.can_place_boards) return () => NOT_LEAVABLE_REASON;
  const parent = current.parent === null ? undefined : byId.get(current.parent);
  if (parent === undefined || parent.can_place_boards) return () => null;
  const above = [...groupChain(parent.id, byId)];
  return (destination) => {
    const over = groupChain(destination, byId);
    return above.every((id) => over.has(id)) ? null : NOT_LEAVABLE_ABOVE_REASON;
  };
}

/** The line under the tree for a leave restriction that applies to this board, if any. */
function leaveHint(personalReason: string | null): string | null {
  if (personalReason === NOT_LEAVABLE_REASON) return NOT_LEAVABLE_HINT;
  return personalReason === null ? null : NOT_LEAVABLE_ABOVE_HINT;
}

/** The note shown on a group row: why it is blocked, or that it is the current group. */
function groupRowNote(group: Group, isCurrent: boolean, leaveReason: string | null): string | undefined {
  if (isCurrent) return group.can_place_boards ? undefined : CURRENT_GROUP_NOTE;
  if (!group.can_place_boards) return NOT_PLACEABLE_REASON;
  return leaveReason ?? undefined;
}

/** The error copy for a refused or failed move. */
function moveErrorMessage(currentGroupId: number | null, selected: number | null, code: number | undefined): string {
  // A 403 can come from the leave check (moving to Personal needs admin
  // standing in the current group) or from the target-group check (moving
  // between groups needs both), so only a Personal move gets the
  // leave-specific copy.
  if (currentGroupId !== null && code === 403) {
    if (selected === null) {
      return "Could not move this board out of its group. Only an admin of that group can move it. For a subgroup, that can mean an admin of a group above it.";
    }
    return "You must be an admin of this board's group and of the group you are moving it to. Moving a board out of a subgroup can also need an admin of a group above it.";
  }
  // Only a refusal (403/404) for a group target gets the group-specific copy;
  // anything else (network, server, personal move) is a generic failure.
  if (selected !== null && (code === 403 || code === 404)) {
    return "Could not move this board to that group. Choose another group, or ask a group admin.";
  }
  return "Could not move this board. Try again.";
}

/** True when a descendant of `node` (not `node` itself) is placeable or is `selected`. */
function hasTargetBelow(node: TreeNode, selected: number | null): boolean {
  return node.children.some(
    (child) => child.group.can_place_boards || child.group.id === selected || hasTargetBelow(child, selected),
  );
}

/** Every visible radio row in DOM order, blocked ones included (they stay focusable). */
function allRadios(group: HTMLElement): HTMLElement[] {
  return Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'));
}

/** True for a row the caller may not choose (`aria-disabled`): focusable, never selectable. */
function isBlocked(row: HTMLElement): boolean {
  return row.getAttribute("aria-disabled") === "true";
}

interface Props {
  board: Board;
  onMoved: (updated: Board) => void;
  onClose: () => void;
}

export default function MoveBoardModal({ board, onMoved, onClose }: Props) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<number | null>(board.group);
  const [loadError, setLoadError] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const moveButtonRef = useRef<HTMLButtonElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);

  // WAI-ARIA radio group: one radio Tab stop, the checked row (the first
  // enabled row when none is checked or the checked one is hidden in a
  // collapsed subtree; a blocked row only if no enabled row exists). Blocked
  // rows are reachable by arrow keys, not Tab. Set on the DOM because a row's visibility depends on expand state that
  // lives in the tree nodes, not here.
  const syncTabStop = useCallback(() => {
    const group = groupRef.current;
    if (!group) return;
    const rows = allRadios(group);
    const enabled = rows.filter((row) => !isBlocked(row));
    const stop = enabled.find((row) => row.getAttribute("aria-checked") === "true") ?? enabled[0] ?? rows[0];
    rows.forEach((row) => {
      row.tabIndex = row === stop ? 0 : -1;
    });
  }, []);
  useLayoutEffect(syncTabStop);

  // Arrow keys move focus through every row, blocked ones included (a blocked
  // row stays focusable so the user sees why it is unavailable), and select the
  // row they land on unless it is blocked ("selection follows focus");
  // clicking the neighbor reuses each row's own select handler.
  const handleGroupKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const keys = ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"];
    if (!keys.includes(e.key) || e.altKey || e.ctrlKey || e.metaKey) return;
    const current = (e.target as HTMLElement).closest<HTMLElement>('[role="radio"]');
    if (!current) return;
    const rows = allRadios(e.currentTarget);
    if (rows.length === 0) return;
    e.preventDefault();
    const forward = e.key === "ArrowDown" || e.key === "ArrowRight";
    const index = rows.indexOf(current);
    let next: number;
    if (e.key === "Home") next = 0;
    else if (e.key === "End") next = rows.length - 1;
    else if (index >= 0) next = (index + (forward ? 1 : rows.length - 1)) % rows.length;
    else {
      // `current` is not among the rows: fall back to its DOM neighbor.
      const after = rows.findIndex((row) => current.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING);
      if (forward) next = after === -1 ? 0 : after;
      else next = (after === -1 ? rows.length : after) - 1;
      if (next < 0) next = rows.length - 1;
    }
    rows[next].focus();
    if (!isBlocked(rows[next])) rows[next].click();
  };

  useEffect(() => {
    setLoadError(false);
    listAllGroups()
      .then(setGroups)
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false));
  }, []);

  const handleMove = async () => {
    if (selected === board.group) { onClose(); return; }
    setSaving(true);
    setMoveError(null);
    try {
      const updated = await moveBoardToGroup(board.id, selected);
      onMoved(updated);
      onClose();
    } catch (err) {
      // Keep the modal open so the user can pick another group.
      const code = axios.isAxiosError(err) ? err.response?.status : undefined;
      setMoveError(moveErrorMessage(board.group, selected, code));
      // The button is disabled while saving, which drops focus to body;
      // restore it once re-enabled so the failure does not strand keyboard users.
      setTimeout(() => moveButtonRef.current?.focus(), 0);
    } finally {
      setSaving(false);
    }
  };

  const roots = buildGroupTree(groups);
  const hasChanged = selected !== board.group;
  const leaveReason = leaveRule(board, groups);
  const personalReason = leaveReason(null);
  const hint = leaveHint(personalReason);

  return (
    <ModalWrapper open={true} onClose={onClose} title="Move board" maxWidth="max-w-sm">
      <p className="text-sm text-fg-tertiary mb-4 break-words">
        Moving <span className="font-medium text-fg">"{board.name}"</span> to:
      </p>

      <p role="alert" className={!loading && loadError ? "text-sm text-danger py-4 text-center" : "sr-only"}>
        {!loading && loadError ? "Could not load groups. Please try again." : null}
      </p>
      {loading ? (
        <p className="text-sm text-fg-muted py-4 text-center">Loading groups…</p>
      ) : loadError ? null : (
        <div ref={groupRef} role="radiogroup" aria-label="Destination group" onKeyDown={handleGroupKeyDown} className="flex flex-col max-h-72 relative overflow-y-auto -mx-2 px-2">
          <PickerRow
            label="Personal (no group)"
            icon={"\u{1F3E0}"}
            selected={selected === null}
            onSelect={() => { setSelected(null); setMoveError(null); }}
            blocked={personalReason !== null}
            note={personalReason ?? undefined}
            noteId="move-board-personal-note"
          />

          {roots.length > 0 && <div className="my-1 h-px bg-surface-hover" />}

          {roots.map((node) => (
            <GroupPickerNode
              key={node.group.id}
              node={node}
              selected={selected}
              currentGroupId={board.group}
              leaveReason={leaveReason}
              onSelect={(id) => { setSelected(id); setMoveError(null); }}
              onTreeChange={syncTabStop}
            />
          ))}

          {groups.length === 0 && (
            <p className="text-sm text-fg-muted px-3 py-2">No groups available.</p>
          )}
          {hint ? (
            <p className="text-xs text-fg-tertiary px-3 py-2">{hint}</p>
          ) : groups.length > 0 && !groups.some((g) => g.can_place_boards) && (
            <p className="text-xs text-fg-tertiary px-3 py-2">
              You can only place boards in groups where you are an admin.
            </p>
          )}
        </div>
      )}

      <p role="alert" aria-live="assertive" aria-atomic="true" className="text-xs text-danger mt-3 min-h-4">
        {moveError}
      </p>

      <div className="flex justify-end gap-3 mt-5">
        <button
          onClick={onClose}
          className="text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Cancel
        </button>
        <button
          ref={moveButtonRef}
          onClick={handleMove}
          disabled={!hasChanged || saving}
          className="text-sm bg-button-primary text-on-primary px-4 py-1.5 rounded hover:bg-button-primary-hover disabled:opacity-40 transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis font-medium"
        >
          {saving ? "Moving…" : "Move"}
        </button>
      </div>
    </ModalWrapper>
  );
}

function GroupPickerNode({
  node, selected, currentGroupId, leaveReason, onSelect, onTreeChange, depth = 0,
}: {
  node: TreeNode;
  selected: number | null;
  currentGroupId: number | null;
  /** Why the board may not leave its current group for a given row, if it may not. */
  leaveReason: LeaveReason;
  onSelect: (id: number | null) => void;
  /** Called after expanding or collapsing, so the radio group can re-pick its Tab stop. */
  onTreeChange: () => void;
  depth?: number;
}) {
  const hasChildren = node.children.length > 0;
  // Start open when something choosable (or the current choice) is below, so a
  // placeable subgroup is never hidden behind a collapsed blocked parent.
  const [expanded, setExpanded] = useState(() => hasTargetBelow(node, selected));
  const { group } = node;
  useLayoutEffect(onTreeChange, [expanded, onTreeChange]);
  const isCurrent = group.id === currentGroupId;
  const blockedByLeave = isCurrent ? null : leaveReason(group.id);
  const note = groupRowNote(group, isCurrent, blockedByLeave);

  return (
    <div>
      <div className="flex items-center gap-1">
        {hasChildren ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-label={`${expanded ? "Collapse" : "Expand"} ${group.name}`}
            aria-expanded={expanded}
            className={`shrink-0 w-5 h-5 flex items-center justify-center rounded text-fg-muted hover:text-fg-secondary transition-transform duration-150 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${expanded ? "rotate-90" : ""}`}
          >
            <svg className="w-2.5 h-2.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={3} aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
          </button>
        ) : (
          <span className="w-5 shrink-0" />
        )}

        <PickerRow
          label={group.name}
          icon={"\u{1F465}"}
          selected={selected === group.id}
          onSelect={() => onSelect(group.id)}
          blocked={!isCurrent && (!group.can_place_boards || blockedByLeave !== null)}
          note={note}
          noteId={`move-board-group-note-${group.id}`}
        />
      </div>

      {hasChildren && expanded && (
        // 34px a level, 14px on a phone: groups nest six deep, and 34px would leave the deepest names no room (#2883).
        <div className="relative ml-[22px] max-sm:ml-2.5">
          <div className="absolute left-0 top-0 bottom-0 w-px bg-surface-active" />
          {node.children.map((child, i) => {
            const isLast = i === node.children.length - 1;
            return (
              <div key={child.group.id} className="relative pl-3 max-sm:pl-1">
                <div className="absolute left-0 top-[50%] w-3 max-sm:w-1 h-px bg-surface-active -translate-y-px" />
                {isLast && (
                  <div className="absolute left-[-1px] w-px bg-surface" style={{ top: "50%", bottom: 0 }} />
                )}
                <GroupPickerNode
                  node={child}
                  selected={selected}
                  currentGroupId={currentGroupId}
                  leaveReason={leaveReason}
                  onSelect={onSelect}
                  onTreeChange={onTreeChange}
                  depth={depth + 1}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function PickerRow({
  label, icon, selected, onSelect, blocked = false, note, noteId,
}: {
  label: string;
  icon: string;
  selected: boolean;
  onSelect: () => void;
  /** The caller may not choose this row: aria-disabled (stays focusable and in the arrow-key order, never selected), no click. */
  blocked?: boolean;
  /** Inline note (the block reason, or "Current group"), tied to the row by aria-describedby. */
  note?: string;
  noteId?: string;
}) {
  return (
    <button
      type="button"
      onClick={blocked ? undefined : onSelect}
      role="radio"
      aria-checked={selected}
      aria-disabled={blocked || undefined}
      aria-describedby={note ? noteId : undefined}
      className={`flex items-center gap-2 flex-1 min-w-0 px-3 py-2 rounded text-left transition text-sm focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
        blocked
          ? "cursor-not-allowed text-fg-muted"
          : selected ? "bg-primary-emphasis/20 text-info-on-tint" : "hover:bg-surface-hover text-fg-secondary"
      }`}
    >
      {/* Non-color selection cue (#2171), the same check slot as SingleSelectDropdown. Reserves its width on every row. */}
      <SelectedCheck selected={selected} testId="move-board-selected-mark" slotClassName="shrink-0 w-3.5 h-3.5 flex items-center justify-center" />
      <span>{icon}</span>
      {/* #2883: the note wraps under the name instead of squeezing it to nothing. */}
      <span className="flex-1 min-w-0 flex flex-wrap items-center gap-x-2">
        <span className="flex-1 min-w-[8ch] break-words font-medium" title={label}>{label}</span>
        {note && (
          <span id={noteId} className="text-xs text-fg-tertiary">
            {note}
          </span>
        )}
      </span>
    </button>
  );
}
