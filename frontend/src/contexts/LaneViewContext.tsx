import type { ReactNode } from "react";
import { useParams } from "react-router-dom";
import { useLaneView } from "../hooks/useLaneView";
import { useBoardContext } from "./BoardContext";
import { useInstanceFlags } from "./InstanceFlagsContext";
import { LaneViewContext } from "./useLaneViewContext";

/**
 * Loads My view (#2705) beside the board's own read, not after it: a request that started when BoardView mounts
 * would answer after the first paint and move the lanes. Mounts inside `BoardProvider`.
 *
 * Everyone on a demo instance signs in as the same user, so one visitor's order would be every visitor's: it is off there.
 */
export function LaneViewProvider({ children }: { children: ReactNode }) {
  const boardId = Number(useParams<{ id: string }>().id);
  const { board } = useBoardContext();
  const { demo_mode: demo } = useInstanceFlags();
  const value = useLaneView(boardId, board?.id === boardId, !demo && Number.isInteger(boardId));
  return <LaneViewContext.Provider value={value}>{children}</LaneViewContext.Provider>;
}
