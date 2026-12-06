import { useMemo } from "react";
import { computeDropForecast, EMPTY_DROP_FORECAST, type DropForecast, type ForecastBoard } from "../utils/dropForecast";
import type { Column, Swimlane } from "../types";

/**
 * The drop forecast for the card in hand (#2930), computed once per drag start
 * and again only when the board itself changes mid-drag (a socket event). It
 * derives from the active card id, so it clears on drop, cancel and Escape
 * with the drag state (`resetDragState` in BoardView) and needs no reset of
 * its own. Idle, it is the one module-level empty map.
 */
export function useDropForecast(board: ForecastBoard, activeCardId: number | null | undefined, columns: readonly Column[], lanes: readonly Swimlane[]): DropForecast {
  return useMemo(
    () => (activeCardId == null ? EMPTY_DROP_FORECAST : computeDropForecast(board, activeCardId, columns, lanes)),
    [board, activeCardId, columns, lanes],
  );
}
