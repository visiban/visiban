import { useCallback, useEffect, useRef, useState } from "react";
import { undoGroupMove } from "../../api/groups";
import { useToast } from "../../contexts/useToast";
import type { GroupHistoryEntry } from "../../types";
import { shouldIgnoreShortcut } from "../../utils/keyboard";
import { formatShortcut } from "../../utils/platform";

/** The undo window the server enforces (`groups.moves.UNDO_WINDOW_SECONDS`); the toast lasts exactly this long. */
export const UNDO_WINDOW_MS = 10_000;
export const UNDO_MOVE_TOAST_KEY = "group-move";

export interface MoveForUndo {
  groupId: number;
  groupName: string;
  /** The new parent's name; null when the group moved to the top level. */
  parentName: string | null;
  /** The move's History row id (`MoveResult.history_entry_id`). */
  entryId: number;
  /** False when the viewer has no standing to move it back: the toast then offers no Undo (#3605). */
  canUndo?: boolean;
}

const movedTitle = (move: MoveForUndo) => `Moved ${move.groupName} to ${move.parentName ?? "the top level"}`;

function refusalText(err: unknown): string {
  const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
  return typeof detail === "string" && detail ? detail : "Try again, or use Move back.";
}

/**
 * The toast and ⌘Z / Ctrl+Z undo for a group move (#3032).
 *
 * Owner decision: the shared toast region, placement and width, a 10-second
 * duration that matches the server window, and the action labeled
 * "Undo (⌘Z)"; no countdown on the toast. The shortcut listener is
 * registered only while an undo is live and ignores key presses in text
 * fields, so a field's own undo always wins. The move flow mounts this; the
 * History tab's "Undo · Ns" button calls the same endpoint.
 */
export function useUndoMoveToast(onUndone?: (entry: GroupHistoryEntry) => void) {
  const { notify } = useToast();
  const [live, setLive] = useState<MoveForUndo | null>(null);
  const onUndoneRef = useRef(onUndone);
  useEffect(() => {
    onUndoneRef.current = onUndone;
  }, [onUndone]);

  const runUndo = useCallback(async (move: MoveForUndo) => {
    setLive(null);
    try {
      const entry = await undoGroupMove(move.groupId, move.entryId);
      notify({ key: UNDO_MOVE_TOAST_KEY, variant: "success", title: `Moved ${move.groupName} back` });
      onUndoneRef.current?.(entry);
    } catch (err) {
      notify({ key: UNDO_MOVE_TOAST_KEY, variant: "warning", title: "Couldn't undo the move", message: refusalText(err) });
    }
  }, [notify]);

  const announceMove = useCallback((move: MoveForUndo) => {
    if (move.canUndo === false) {
      setLive(null);
      notify({ key: UNDO_MOVE_TOAST_KEY, variant: "success", title: movedTitle(move) });
      return;
    }
    setLive(move);
    notify({
      key: UNDO_MOVE_TOAST_KEY,
      variant: "success",
      title: movedTitle(move),
      durationMs: UNDO_WINDOW_MS,
      action: {
        label: `Undo (${formatShortcut({ mod: true, key: "Z" })})`,
        pendingLabel: "Undoing…",
        undo: true,
        onAction: () => runUndo(move),
      },
      onDismiss: () => setLive((current) => (current?.entryId === move.entryId ? null : current)),
    });
  }, [notify, runUndo]);

  useEffect(() => {
    if (!live) return;
    const timer = window.setTimeout(() => setLive(null), UNDO_WINDOW_MS);
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "z") return;
      if (shouldIgnoreShortcut(e.target)) return;
      e.preventDefault();
      void runUndo(live);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(timer);
    };
  }, [live, runUndo]);

  return { announceMove, undoLive: live !== null };
}
