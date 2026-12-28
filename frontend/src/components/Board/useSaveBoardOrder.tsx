import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isAxiosError } from "axios";
import { saveBoardOrder } from "../../api/boards";
import type { ToastApi } from "../../contexts/useToast";
import type { LaneSortState } from "../../hooks/useLaneSort";
import type { Swimlane } from "../../types";
import { boardOrderAudience, boardOrderConflict, boardOrderHeading, boardOrderPreview, recordedSortField, restoredBoardOrder, sortDependsOnCards, undoConflictTitle } from "../../utils/boardOrder";
import SaveBoardOrderDialog, { type SaveBoardOrderOutcome } from "./SaveBoardOrderDialog";

/** Undo lasts 10 seconds (#2699); the toast region pauses it on hover and focus. */
export const BOARD_ORDER_UNDO_MS = 10_000;
const TOAST_KEY = "board-order";

interface Args {
  boardId: number;
  /** Every lane, in board order. */
  swimlanes: readonly Swimlane[];
  laneSort: LaneSortState;
  memberCount: number;
  /** Lanes the lane filters (rules or "hide unmatched") hide. */
  hiddenLaneIds: ReadonlySet<number>;
  /** Active card filters as chip labels ("Label: Renewal"); empty when none. */
  cardFilterLabels: readonly string[];
  /**
   * The same filters as the saved record names them (boardOrderFilterLabels): generic text for
   * anything on another board, within the server limits. Defaults to `cardFilterLabels`.
   */
  cardFilterRecord?: readonly string[];
  /** Applies a server-ordered lane list to board state (the socket handler's updater). */
  applySwimlaneOrder: (lanes: Swimlane[]) => void;
  notify: ToastApi["notify"];
  /**
   * The order on screen when it differs from `laneSort.ordered`: a held or
   * frozen live order (#2700). What is saved is always the order shown.
   */
  shownOrder?: readonly Swimlane[];
}

/**
 * "Save as board order" (#2699): the admin commits the order shown as the
 * shared order. What is saved is exactly `laneSort.ordered`, the order on
 * screen (owner decision 2026-11-27), so lanes do not move when it lands.
 *
 * One request carries every lane and the board order the preview was built
 * from; a 409 means another admin changed it, so the board takes their order,
 * the preview rebuilds from it and the admin decides again.
 */
export function useSaveBoardOrder({ boardId, swimlanes, laneSort, memberCount, hiddenLaneIds, cardFilterLabels, cardFilterRecord, applySwimlaneOrder, notify, shownOrder }: Args) {
  const lanesRef = useRef(swimlanes);
  lanesRef.current = swimlanes;
  // The board order the admin is deciding against, sent as `expected_order`. It is taken when the
  // dialog opens and again from a 409 body, never read off the board at click time: a teammate's
  // reorder frame landing while the dialog is open would otherwise be sent as "expected" and
  // silently overwritten, where it must be refused so the admin sees the new order first.
  const [expected, setExpected] = useState<number[] | null>(null);
  const [restoreFocus, setRestoreFocus] = useState<(() => HTMLElement | null) | null>(null);
  const open = useCallback((restoreFocusTo: () => HTMLElement | null) => {
    setExpected(lanesRef.current.map((l) => l.id));
    setRestoreFocus(() => restoreFocusTo);
  }, []);
  // "Restore previous board order" (#2699, canvas 3f): the order a board-order change replaced.
  const [restoreFrom, setRestoreFrom] = useState<{ previousOrder: number[]; focus: () => HTMLElement | null } | null>(null);
  const openRestore = useCallback((previousOrder: number[], restoreFocusTo: () => HTMLElement | null) => {
    setExpected(lanesRef.current.map((l) => l.id));
    setRestoreFrom({ previousOrder, focus: restoreFocusTo });
  }, []);
  const close = useCallback(() => { setRestoreFocus(null); setRestoreFrom(null); setExpected(null); }, []);
  /** A 409: the board takes the other admin's order, and the next try expects that order. */
  const onConflict = useCallback((body: { swimlanes?: Swimlane[] }) => {
    if (Array.isArray(body.swimlanes)) {
      applySwimlaneOrder(body.swimlanes);
      setExpected(body.swimlanes.map((l) => l.id));
    } else {
      setExpected(lanesRef.current.map((l) => l.id));
    }
  }, [applySwimlaneOrder]);
  // The save dialog is about the sort on screen: once the sort is dropped it closes, and it cannot
  // reopen by itself when a sort comes back.
  const sortOn = !!laneSort.sort;
  useEffect(() => { if (!sortOn) setRestoreFocus(null); }, [sortOn]);

  const { sort, options, noValueIds, setSort, mine } = laneSort;
  // Undo runs up to BOARD_ORDER_UNDO_MS after the save. `setSort` builds on the URL of the render it
  // came from (React Router), so a held one would drop whatever was added to the URL since.
  const setSortRef = useRef(setSort);
  setSortRef.current = setSort;
  const mineRef = useRef(mine);
  mineRef.current = mine;
  const ordered = shownOrder ?? laneSort.ordered;
  const main = sort ? options.find((o) => o.key === sort.key) : undefined;
  const cardFilters = useMemo(
    () => (main && sortDependsOnCards(main) && cardFilterLabels.length > 0 ? { field: main.label, filters: [...cardFilterLabels] } : null),
    [main, cardFilterLabels],
  );

  const save = useCallback(async (): Promise<SaveBoardOrderOutcome> => {
    if (!sort || !main) return { ok: false };
    const previous = expected ?? swimlanes.map((l) => l.id);
    const next = ordered.map((l) => l.id);
    const savedSort = sort;
    try {
      const lanes = await saveBoardOrder(boardId, next, previous, {
        reason: "sort", sort_field: recordedSortField(sort, options), card_filters: cardFilters ? [...(cardFilterRecord ?? cardFilterLabels)] : [],
      });
      applySwimlaneOrder(lanes);
      setExpected(null);
      // The board order now is the sorted order: turning the sort off moves nothing.
      setSort(null);
      setRestoreFocus(null);
      const undo = async () => {
        try {
          // Expects the order this save wrote: if anyone changed it since, the Undo is refused, never
          // a silent overwrite of their change.
          const restored = await saveBoardOrder(boardId, previous, next, { reason: "undo" });
          applySwimlaneOrder(restored);
          // Sort and pins back on, so the board looks as it did before the save. Not over My view (#2705), if that
          // was turned on since: setSort would save it there.
          if (!mineRef.current) setSortRef.current(savedSort);
          notify({ key: TOAST_KEY, variant: "success", title: "Board order restored." });
        } catch (undoErr) {
          const c = boardOrderConflict(undoErr);
          if (c) {
            if (c.swimlanes) applySwimlaneOrder(c.swimlanes);
            notify({ key: TOAST_KEY, variant: "danger", title: undoConflictTitle(c.changedBy) });
            return;
          }
          notify({ key: TOAST_KEY, variant: "danger", title: "Failed to undo. Please try again." });
        }
      };
      notify({
        key: TOAST_KEY,
        variant: "success",
        title: `Board order saved for ${boardOrderAudience(memberCount)}.`,
        durationMs: BOARD_ORDER_UNDO_MS,
        action: { label: "Undo", pendingLabel: "Undoing…", onAction: undo, undo: true },
      });
      return { ok: true };
    } catch (err) {
      if (isAxiosError(err) && err.response?.status === 409) {
        const body = err.response.data as { changed_by?: string | null; swimlanes?: Swimlane[] };
        onConflict(body);
        return { ok: false, conflict: { changedBy: body.changed_by ?? null } };
      }
      return { ok: false };
    }
  }, [sort, main, options, expected, swimlanes, ordered, boardId, cardFilters, cardFilterRecord, cardFilterLabels, applySwimlaneOrder, onConflict, setSort, notify, memberCount]);

  // Rebuilt from the board order on every render, so a 409 (which applies the
  // other admin's order) rebuilds the preview, and lanes added or deleted since
  // the change are placed by the rule in restoredBoardOrder.
  const restoreTarget = useMemo(
    () => (restoreFrom ? restoredBoardOrder(restoreFrom.previousOrder, swimlanes) : null),
    [restoreFrom, swimlanes],
  );
  const restore = useCallback(async (): Promise<SaveBoardOrderOutcome> => {
    if (!restoreTarget) return { ok: false };
    try {
      const lanes = await saveBoardOrder(boardId, restoreTarget.map((l) => l.id), expected ?? swimlanes.map((l) => l.id), { reason: "restore" });
      applySwimlaneOrder(lanes);
      setRestoreFrom(null);
      setExpected(null);
      // A personal sort is left alone: people who sort their own view keep it.
      notify({ key: TOAST_KEY, variant: "success", title: "Board order restored." });
      return { ok: true };
    } catch (err) {
      if (isAxiosError(err) && err.response?.status === 409) {
        const body = err.response.data as { changed_by?: string | null; swimlanes?: Swimlane[] };
        onConflict(body);
        return { ok: false, conflict: { changedBy: body.changed_by ?? null } };
      }
      return { ok: false };
    }
  }, [restoreTarget, expected, boardId, swimlanes, applySwimlaneOrder, onConflict, notify]);

  let dialog: ReactNode = null;
  if (restoreFrom && restoreTarget) {
    dialog = (
      <SaveBoardOrderDialog
        memberCount={memberCount}
        heading="New board order"
        rows={boardOrderPreview(swimlanes, restoreTarget, { pins: [], hiddenIds: hiddenLaneIds, noValueIds: new Set() })}
        hiddenCount={restoreTarget.filter((l) => hiddenLaneIds.has(l.id)).length}
        cardFilters={null}
        onSave={restore}
        onClose={close}
        restoreFocusTo={restoreFrom.focus}
        pinnedNote={false}
      />
    );
  } else if (restoreFocus && sort) {
    const rows = boardOrderPreview(swimlanes, ordered, {
      pins: sort.pins, hiddenIds: hiddenLaneIds, noValueIds, fieldLabel: main?.label,
    });
    dialog = (
      <SaveBoardOrderDialog
        memberCount={memberCount}
        heading={boardOrderHeading(sort, options)}
        rows={rows}
        hiddenCount={ordered.filter((l) => hiddenLaneIds.has(l.id)).length}
        cardFilters={cardFilters}
        onSave={save}
        onClose={close}
        restoreFocusTo={restoreFocus}
      />
    );
  }
  return { open, openRestore, dialog };
}
