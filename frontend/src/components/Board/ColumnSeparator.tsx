import { useRef } from "react";
import SeparatorPlus from "./SeparatorPlus";
import CommitmentBar from "./CommitmentBar";
import { columnResizePreview, SEPARATOR_FOCUS_CLASS, measureTrackLeftOf, resizedColumnWidth, startInsertGesture, useGestureAbort, type InsertSpot } from "./boardGrid";

interface Props {
  isAdmin: boolean;
  /** Called on a click (no drag) by an admin. Opens the inline name field in the parent (#749). */
  onOpenAdd: (spot: InsertSpot) => void;
  /** #749 — an over-limit column is beside this separator: the admin's "+" shows without hover. */
  persistPlus?: boolean;
  /** Saved width of the column to the left of this separator. Omit (with setWidth) for a click-only separator. */
  currentWidth?: number;
  /** Called while dragging with that column's new saved width. Omit when nothing to the left resizes. */
  setWidth?: (w: number) => void;
  /** Position index (0 = far-left). Used to coordinate hover highlight across all rows. */
  sepIndex: number;
  /** Which separator index is currently highlighted — lifted from the parent. */
  hoveredSepIndex: number | null;
  onSepHoverChange: (idx: number | null) => void;
  /** #2931 — the column to the RIGHT of this separator is the board's commitment point: draw its edge bar. */
  commitment?: boolean;
}

/**
 * A header-row column separator: click to insert a column here, drag to resize the
 * column to its left (#1990). Columns are fr tracks of the shared grid template
 * (#2300), so a drag changes the column's weight (saved width / 220); see
 * `resizedColumnWidth` in boardGrid.ts for how the px drag becomes a saved width.
 */
export default function ColumnSeparator({ isAdmin, onOpenAdd, currentWidth, setWidth, sepIndex, hoveredSepIndex, onSepHoverChange, commitment = false, persistPlus = false }: Props) {
  const highlighted = hoveredSepIndex === sepIndex;
  const ref = useRef<HTMLDivElement>(null);
  const setGestureAbort = useGestureAbort();

  const handleMouseDown = (e: React.MouseEvent) => {
    e.stopPropagation();
    const y = e.clientY;
    const startWidth = currentWidth ?? 0;
    // Measured once at the press: the track's layout before the drag.
    const measure = setWidth ? measureTrackLeftOf(ref.current, sepIndex) : null;
    // Painted onto the grid's own templates during the drag; the prefs state is written once, on release (#3378).
    const preview = setWidth ? columnResizePreview(ref.current, sepIndex, startWidth) : null;
    setGestureAbort(startInsertGesture(
      e,
      () => {
        const anchor = ref.current;
        if (!isAdmin || !anchor) return;
        const rect = anchor.getBoundingClientRect();
        // The header's field opens under the header row, centered on the separator.
        onOpenAdd({ anchor, x: rect.left + rect.width / 2, y: Math.max(rect.bottom, y) });
      },
      setWidth
        ? {
            preview: (delta) => preview?.paint(resizedColumnWidth(startWidth, measure, delta)),
            commit: (delta) => setWidth(resizedColumnWidth(startWidth, measure, delta)),
            end: () => preview?.end(),
          }
        : undefined,
    ));
  };

  return (
    <div
      ref={ref}
      // No fixed width: the separator fills its track of the board's shared grid
      // template (#2300), 16px at the outer edges and 8px between columns.
      className={`relative flex items-stretch select-none ${setWidth ? "cursor-col-resize" : "cursor-pointer"} ${SEPARATOR_FOCUS_CLASS}`}
      data-testid="column-separator"
      title={isAdmin && persistPlus ? "Add a column here" : undefined}
      onMouseEnter={() => onSepHoverChange(sepIndex)}
      onMouseLeave={() => onSepHoverChange(null)}
      onMouseDown={handleMouseDown}
    >
      <div className={`w-px self-stretch transition-colors ${highlighted ? "bg-info/50" : "bg-surface-active/70"}`} />
      <div className={`flex-1 transition-colors ${highlighted ? "bg-info/5" : "bg-sunken/70"}`} />
      <div className={`w-px self-stretch transition-colors ${highlighted ? "bg-info/50" : "bg-surface-active/70"}`} />

      {commitment && <CommitmentBar />}

      {isAdmin && (highlighted || persistPlus) && (
        // z-[2]: above the commitment bar (z-[1]), which sits under the "+" at the track's center (#2931).
        <div className="absolute inset-0 top-[var(--board-header-fold,0px)] z-[2] flex items-center justify-center pointer-events-none">
          <SeparatorPlus className="text-[10px]" />
        </div>
      )}
    </div>
  );
}
