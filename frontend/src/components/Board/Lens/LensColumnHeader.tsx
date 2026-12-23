import type { LensAxis } from "../../../types";
import LensResizeHandle from "./LensResizeHandle";
import { clampLensColWidth } from "./lensDims";

interface Props {
  column: LensAxis;
  count: number;
  width: number;
  /** Called when a drag of the trailing resize handle is released, and per keyboard nudge (#1065, #3378). */
  onResize: (width: number) => void;
}

/**
 * Read-only column header for the lens grid. A forked, non-interactive sibling
 * of ColumnHeader — no rename, no kebab, no drag handle, no nav arrows. Mirrors
 * the visual treatment (bg-surface, name + single calm stat row) plus a
 * resize handle on the trailing edge (#1065) — see LensResizeHandle for why
 * that handle lives here and not repeated in every swimlane row.
 */
export default function LensColumnHeader({ column, count, width, onResize }: Props) {
  return (
    <div
      className="relative shrink-0 bg-surface px-3 py-2 flex flex-col gap-0.5 border-r border-line-subtle"
      style={{ width }}
      data-lens-col={column.key}
    >
      <span className="text-sm font-medium text-fg break-words min-w-0" title={column.label}>
        {column.label}
      </span>
      <span className="text-xs text-fg-muted" title="Issues in column">
        {count === 1 ? "1 issue" : `${count} issues`}
      </span>
      <LensResizeHandle
        currentWidth={width}
        setWidth={onResize}
        ariaLabel={`Resize ${column.label} column`}
        previewCells={(grid) => lensColumnCells(grid, column.key)}
        clamp={clampLensColWidth}
      />
    </div>
  );
}

/** The header cell and every lane cell of one lens column, painted during its resize drag (#3378). */
function lensColumnCells(grid: HTMLElement, key: string): HTMLElement[] {
  return Array.from(grid.querySelectorAll<HTMLElement>("[data-lens-col]")).filter((cell) => cell.dataset.lensCol === key);
}
