import { useState, useRef } from "react";
import SeparatorPlus from "./SeparatorPlus";
import { EXPANDED_LANE_GRID, columnTrackLine, commitPreview, frameCoalesced, laneHeightPreview, separatorTrackLine, useGestureAbort, SEPARATOR_FOCUS_CLASS, type InsertSpot } from "./boardGrid";

const DRAG_THRESHOLD = 4; // px — movement beyond this is a resize, not a click

/**
 * The lane above a row separator: the nearest earlier sibling that holds a lane
 * grid row. Siblings without one are skipped, such as the lane sort's no-value
 * divider (#2714) that BoardView draws between a lane and the next separator
 * (#3378). Returns the lane and its grid row when that row is expanded; a
 * collapsed strip is never painted (React renders no min height on it).
 */
function laneAbove(separator: HTMLElement | null): { lane: HTMLElement | null; grid: HTMLElement | null } {
  let sib = separator?.previousElementSibling as HTMLElement | null;
  while (sib) {
    const grid = sib.matches("[data-swimlane-grid]") ? sib : sib.querySelector<HTMLElement>("[data-swimlane-grid]");
    if (grid) return { lane: sib, grid: grid.matches(EXPANDED_LANE_GRID) ? grid : null };
    // A lane with no grid row (every card filtered out) still ends the walk: it is the lane above.
    if (sib.hasAttribute("data-lane-row")) return { lane: sib, grid: null };
    sib = sib.previousElementSibling as HTMLElement | null;
  }
  // No marked lane (a bare row): fall back to the immediate sibling for measuring.
  return { lane: separator?.previousElementSibling as HTMLElement | null, grid: null };
}

interface Props {
  isAdmin: boolean;
  onInsert: (spot: InsertSpot) => void;
  /** Stored min-height of the swimlane immediately above this separator. Undefined on first use. */
  currentHeight?: number;
  /** Called once, on release after a drag, with the swimlane above's new height (the drag itself is painted without state, #3378). */
  setHeight?: (h: number) => void;
  /** The board's shared `grid-template-columns` (#2300). The "+" glyphs and the
   *  hovered column strip are laid out on it, so they line up with the columns
   *  without any pixel math. Omitted: neither renders. */
  gridTemplate?: string;
  /** Number of column tracks in `gridTemplate`: one "+" per column when hovered. */
  columnCount?: number;
  /** Index of the hovered column separator (0 = far left), continued through this row. */
  hoveredSepIndex?: number | null;
  /** Lane drag (#2885): the drop line for a lane dropped at this slot, with its label. Absent: no line. */
  dropLabel?: string | null;
  /** First slot: nothing but the sticky column header sits above it, which would clip the label's top. */
  dropLabelFirst?: boolean;
}

export default function RowSeparator({ isAdmin, onInsert, currentHeight, setHeight, gridTemplate, columnCount = 0, hoveredSepIndex, dropLabel, dropLabelFirst }: Props) {
  const [hovered, setHovered] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragState = useRef<{ startY: number; startHeight: number; dragging: boolean } | null>(null);
  const setGestureAbort = useGestureAbort();

  const canResize = setHeight !== undefined;

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const pressX = e.clientX;
    const insert = () => {
      const anchor = containerRef.current;
      if (anchor) onInsert({ anchor, x: pressX, y: anchor.getBoundingClientRect().bottom });
    };
    if (canResize) {
      // Use stored height if available, otherwise measure the lane above from the DOM.
      const { lane: prevRow, grid: laneRow } = laneAbove(containerRef.current);
      const startHeight = currentHeight ?? (prevRow ? prevRow.getBoundingClientRect().height : 80);
      dragState.current = { startY: e.clientY, startHeight, dragging: false };

      // The lane's own grid row, painted once per frame; the prefs state is written once, on release (#3378).
      const preview = laneHeightPreview(laneRow);
      const paint = frameCoalesced<number>(preview.paint);
      let last: number | null = null;

      const onMove = (ev: MouseEvent) => {
        if (!dragState.current) return;
        const delta = ev.clientY - dragState.current.startY;
        if (!dragState.current.dragging && Math.abs(delta) > DRAG_THRESHOLD) {
          dragState.current.dragging = true;
        }
        if (dragState.current.dragging) {
          last = dragState.current.startHeight + delta;
          paint.push(last);
        }
      };

      const detach = () => {
        paint.cancel();
        dragState.current = null;
        setGestureAbort(null);
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      const onUp = () => {
        const clicked = dragState.current !== null && !dragState.current.dragging;
        detach();
        const height = last;
        if (height !== null) commitPreview(preview.end, () => setHeight!(height));
        if (clicked && isAdmin) insert();
      };
      setGestureAbort(() => {
        detach();
        preview.end();
      });

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    } else if (isAdmin) {
      insert();
    }
  };

  return (
    <div
      ref={containerRef}
      className={`relative flex flex-col select-none w-full ${canResize ? "cursor-row-resize" : isAdmin ? "cursor-pointer" : ""} ${SEPARATOR_FOCUS_CLASS}`}
      style={{ height: 16 }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onMouseDown={handleMouseDown}
    >
      {/* Top line */}
      <div className={`w-full h-px transition-colors ${hovered ? "bg-info/50" : "bg-surface-active/70"}`} />
      {/* Dark gap middle — mirrors ColumnSeparator */}
      <div className={`flex-1 w-full transition-colors ${hovered ? "bg-info/5" : "bg-sunken/70"}`} />
      {/* Bottom line */}
      <div className={`w-full h-px transition-colors ${hovered ? "bg-info/50" : "bg-surface-active/70"}`} />

      {dropLabel && (
        // Lane drop line (#2885): across the whole row (`1 / -1`, no new track), centered in the
        // 16px slot, above the band (z-[11]); it never takes the pointer.
        <div className="absolute inset-0 grid pointer-events-none z-[11]" aria-hidden="true" style={gridTemplate ? { gridTemplateColumns: gridTemplate } : undefined} data-testid="lane-drop-line">
          <div className="relative flex items-center" style={{ gridColumn: "1 / -1", gridRow: 1 }}>
            <span className="w-2 h-2 rounded-full bg-info shrink-0" />
            <span className="h-0.5 flex-1 bg-info" />
            <span className="w-2 h-2 rounded-full bg-info shrink-0" />
            <span className={`absolute left-6 ${dropLabelFirst ? "top-0" : "top-1/2 -translate-y-1/2"} bg-canvas border border-info rounded px-1.5 py-0.5 text-xs font-medium text-fg shadow whitespace-nowrap`} data-testid="lane-drop-label">{dropLabel}</span>
          </div>
        </div>
      )}
      {gridTemplate && ((isAdmin && hovered && columnCount > 0) || hoveredSepIndex != null) && (
        <div className="absolute inset-0 grid pointer-events-none" style={{ gridTemplateColumns: gridTemplate }}>
          {/* "+" at each column center — mirrors ColumnSeparator showing "+" at each swimlane row */}
          {isAdmin && hovered && Array.from({ length: columnCount }, (_, i) => (
            <div key={i} className="flex items-center justify-center" style={{ gridColumn: columnTrackLine(i), gridRow: 1 }}>
              <SeparatorPlus className="text-[10px]" />
            </div>
          ))}
          {/* Column separator continuation — keeps the highlighted column strip unbroken through this row */}
          {hoveredSepIndex != null && (
            <div className="flex" style={{ gridColumn: separatorTrackLine(hoveredSepIndex), gridRow: 1 }} data-testid="row-separator-column-strip">
              <div className="w-px self-stretch bg-info/50" />
              <div className="flex-1 bg-info/5" />
              <div className="w-px self-stretch bg-info/50" />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
