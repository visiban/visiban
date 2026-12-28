import { useEffect, useRef, useState } from "react";
import { patchSwimlane } from "../api/boards";
import type { BoardFull, Swimlane, SwimlaneCustomFieldDefinition } from "../types";
import { laneFieldOrder, laneHasOwnFieldOrder } from "../utils/laneBand";

interface Args {
  board: BoardFull;
  /** The tab's own copy of the definitions, in board order. */
  fields: SwimlaneCustomFieldDefinition[];
  /** The lane a "Change field order…" link was opened from; read once, on mount. */
  initialSwimlaneId?: number;
  /** Writes `Board.per_swimlane_field_order`; rejects when the server refuses. */
  onSetPerLaneOrder?: (perLane: boolean) => Promise<void>;
  onUpdateSwimlane?: (resolver: (board: BoardFull) => Swimlane) => void;
}

/**
 * State for ordering swimlane fields per lane in Board settings → Swimlane fields (#1456): which
 * lane the list shows, the order it shows, and the writes. `SwimlaneFieldOrderTarget` draws the
 * controls; the tab draws the list from `listFields`.
 *
 * One lane write runs at a time. A second drop computed from an order the server has not
 * confirmed could otherwise land first and be overwritten by the older one.
 */
export function useSwimlaneFieldOrder({ board, fields, initialSwimlaneId, onSetPerLaneOrder, onUpdateSwimlane }: Args) {
  const boardFlag = !!board.per_swimlane_field_order;
  // Shown in place of the board's value while a flag write runs, and after a refused one until the
  // board changes: `updateBoardSettings` writes the board optimistically and reloads it on failure,
  // so in between the board still holds the refused value.
  const [flagShown, setFlagShown] = useState<boolean | null>(null);
  const savingRef = useRef(false);
  useEffect(() => { if (!savingRef.current) setFlagShown(null); }, [boardFlag]);
  const enabled = flagShown ?? boardFlag;

  const [targetId, setTargetId] = useState<number | null>(initialSwimlaneId ?? null);
  const lanes = [...board.swimlanes].sort((a, b) => a.position - b.position || a.id - b.id);
  const lane = enabled ? lanes.find((l) => l.id === targetId) ?? null : null;
  // The lane was deleted, or the board went back to one order: forget it, so turning lane orders
  // on again starts at All swimlanes.
  const targetGone = targetId !== null && lane === null;
  useEffect(() => { if (targetGone) setTargetId(null); }, [targetGone]);

  const [pending, setPending] = useState<{ laneId: number; ids: number[] } | null>(null);
  const [saving, setSaving] = useState(false);
  const [flagError, setFlagError] = useState(false);
  const [orderError, setOrderError] = useState(false);
  const [status, setStatus] = useState("");

  /** Runs one write; resolves whether it succeeded. A call while another write runs does nothing. */
  const run = async (write: () => Promise<void>): Promise<boolean> => {
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    try {
      await write();
      return true;
    } catch {
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const writeLaneOrder = async (laneId: number, ids: number[] | null) => {
    const updated = await patchSwimlane(board.id, laneId, { custom_field_order: ids });
    // Only the order: the lane may have changed (a broadcast) while the request ran. And no order at
    // all once another admin's switch back to one order has arrived: the server has cleared this one.
    onUpdateSwimlane?.((b) => ({
      ...(b.swimlanes.find((s) => s.id === laneId) ?? updated),
      custom_field_order: b.per_swimlane_field_order ? updated.custom_field_order ?? null : null,
    }));
  };

  const shownLane = lane && pending?.laneId === lane.id ? { custom_field_order: pending.ids } : lane;
  return {
    canSet: !!onSetPerLaneOrder,
    enabled,
    lanes,
    lane,
    /** Lanes with an order of their own, in board order. */
    ownLanes: lanes.filter((l) => laneHasOwnFieldOrder(l, fields, enabled)),
    laneIsOwn: lane !== null && laneHasOwnFieldOrder(lane, fields, true),
    /** What the list, its sortable context and its announcements use. */
    listFields: shownLane ? laneFieldOrder(shownLane, fields, true) : fields,
    saving,
    isSaving: () => savingRef.current,
    flagError,
    orderError,
    status,
    setStatus,
    setTarget: (id: number | null) => {
      setTargetId(id);
      setStatus("");
      setOrderError(false);
    },
    /**
     * `optimistic` false (the reset dialog) keeps the lane view behind the dialog until the
     * server confirms; its own error line reports a failure.
     */
    setPerLane: async (perLane: boolean, optimistic = true): Promise<boolean> => {
      if (!onSetPerLaneOrder || savingRef.current) return false;
      const before = enabled;
      setStatus("");
      setFlagError(false);
      setFlagShown(optimistic ? perLane : before);
      const ok = await run(() => onSetPerLaneOrder(perLane));
      setFlagShown(ok ? null : before);
      if (!ok && optimistic) setFlagError(true);
      return ok;
    },
    saveOrder: async (ids: number[]): Promise<void> => {
      if (!lane || savingRef.current) return;
      setStatus("");
      setOrderError(false);
      setPending({ laneId: lane.id, ids });
      const ok = await run(() => writeLaneOrder(lane.id, ids));
      setPending(null);
      if (!ok) setOrderError(true);
    },
    resetLane: (laneId: number): Promise<boolean> => {
      setOrderError(false);
      return run(() => writeLaneOrder(laneId, null));
    },
  };
}

export type SwimlaneFieldOrder = ReturnType<typeof useSwimlaneFieldOrder>;
