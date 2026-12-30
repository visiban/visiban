import { memo } from "react";
import type { LensAxis, NormalizedIssue } from "../../../types";
import LensIssueCard from "./LensIssueCard";
import { DEFAULT_LENS_COL_WIDTH } from "./lensDims";
import ActiveUnderline from "../../Common/ActiveUnderline";

interface Props {
  swimlane: LensAxis;
  columns: LensAxis[];
  sidebarWidth: number;
  /**
   * Per-column-key widths (#1065), resolved by the parent grid (LensGrid) so
   * every row reads the exact same values as the header. Keyed by column
   * key, not a numeric ID — see LensGrid's `colWidths` memo.
   */
  colWidths: Map<string, number>;
  /** Issues already filtered to this swimlane. */
  issues: NormalizedIssue[];
  /** Controlled collapse — hides this lane's cells, showing a count stub. */
  collapsed: boolean;
  /** Called with this lane's key, so the parent can pass one stable callback to every row (#1088). */
  onToggleCollapse: (key: string) => void;
  /** True when this lane is the active focus target. */
  isFocused: boolean;
  onFocus: (key: string) => void;
  onExitFocus: () => void;
  compact: boolean;
}

/**
 * Read-only swimlane row for the lens grid. A forked, non-DnD sibling of
 * SwimlaneRow — no drag handle, no edit pencil, no add-card cells. Mirrors the
 * label-panel visual treatment plus the read-only collapse + focus affordances.
 * Column and sidebar widths are read from shared state owned by LensGrid (via
 * LensView's useLensViewPrefs) — this row has no resize handles of its own;
 * see LensResizeHandle for why the handles live only in the header.
 */
function LensSwimlaneRow({
  swimlane,
  columns,
  sidebarWidth,
  colWidths,
  issues,
  collapsed,
  onToggleCollapse,
  isFocused,
  onFocus,
  onExitFocus,
  compact,
}: Props) {
  return (
    <div className="flex border-b border-line-subtle">
      {/* Swimlane label panel — sticky to the left edge of the scroll container */}
      <div
        className={`group shrink-0 bg-surface px-2 sticky left-0 z-10 border-r border-line-subtle flex items-center gap-1.5 ${
          collapsed ? "py-1" : "py-2"
        }`}
        style={{ width: sidebarWidth }}
        data-lens-sidebar=""
      >
        {/* #2883: "Current" wraps under the label instead of squeezing it. The panel can be 120px wide, where the
            label takes the whole line, so its floor never exceeds the space there is. */}
        <span className="flex-1 min-w-0 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <span className="flex-1 min-w-[min(8ch,100%)] text-sm text-fg-secondary break-words" title={swimlane.label}>
            {swimlane.label}
          </span>
          {swimlane.is_current && (
            <span
              className="shrink-0 bg-primary-emphasis/20 text-info-on-tint text-xs px-1.5 py-0.5 rounded-full font-medium"
              title="The milestone currently being worked on"
            >
              Current
            </span>
          )}
        </span>
        {/* Focus toggle — hover-reveal (less common action) */}
        <button
          type="button"
          onClick={() => (isFocused ? onExitFocus() : onFocus(swimlane.key))}
          aria-pressed={isFocused}
          aria-label={isFocused ? "Exit focus" : `Focus on ${swimlane.label}`}
          title={isFocused ? "Exit focus" : `Focus on ${swimlane.label}`}
          className={`relative opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 transition focus:ring-2 focus:ring-primary-emphasis rounded shrink-0 focus:outline-none ${
            isFocused ? "!opacity-100 text-info" : "text-fg-tertiary hover:text-fg"
          }`}
        >
          <svg className="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="8" cy="8" r="3" />
            <line x1="8" y1="1" x2="8" y2="4" />
            <line x1="8" y1="12" x2="8" y2="15" />
            <line x1="1" y1="8" x2="4" y2="8" />
            <line x1="12" y1="8" x2="15" y2="8" />
          </svg>
          <ActiveUnderline active={isFocused} placement="below" />
        </button>
        {/* Collapse chevron — always visible (must communicate interactivity) */}
        <button
          type="button"
          onClick={() => onToggleCollapse(swimlane.key)}
          aria-pressed={collapsed}
          aria-label={collapsed ? `Expand ${swimlane.label}` : `Collapse ${swimlane.label}`}
          title={collapsed ? `Expand ${swimlane.label}` : `Collapse ${swimlane.label}`}
          className="relative text-fg-tertiary hover:text-fg transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
        >
          <svg className={`w-4 h-4 transition-transform ${collapsed ? "-rotate-90" : ""}`} viewBox="0 0 20 20" fill="currentColor">
            <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
          </svg>
          <ActiveUnderline active={collapsed} placement="below" />
        </button>
      </div>

      {collapsed ? (
        <div className="flex-1 bg-canvas px-3 py-1.5 flex items-center text-xs text-fg-muted">
          <span className="tabular-nums">
            {issues.length} issue{issues.length !== 1 ? "s" : ""}
          </span>
        </div>
      ) : (
        columns.map((col) => {
          const cellIssues = issues.filter((i) => i.column_keys.includes(col.key));
          const width = colWidths.get(col.key) ?? DEFAULT_LENS_COL_WIDTH;
          return (
            <div
              key={col.key}
              className="shrink-0 bg-canvas border-r border-line-subtle p-2"
              style={{ width }}
              data-lens-col={col.key}
            >
              {/* Cards grid is a CONTENT-HEIGHT child of the (lane-height-stretched)
                  cell — same structure as the board's BoardCell — so compact cards
                  hug their content at the top instead of stretching to fill the cell.
                  Compact uses auto-fill/minmax rather than a fixed 2-column grid
                  (#1065) — now that columns resize, a fixed track count would either
                  waste space at MAX_LENS_COL_WIDTH or crowd cards at MIN_LENS_COL_WIDTH. */}
              <div className={compact ? "grid grid-cols-[repeat(auto-fill,minmax(120px,1fr))] gap-1.5" : "flex flex-col gap-2"}>
                {cellIssues.length === 0 ? (
                  // Canonical "no value" marker — pipeline always renders all five
                  // columns, so empty Doing/Review cells are common and must read as
                  // empty, not broken. The count lives in the column header stat.
                  <div
                    className="col-span-full flex items-center justify-center py-2 text-xs text-fg-faint select-none"
                    aria-hidden="true"
                  >
                    —
                  </div>
                ) : (
                  cellIssues.map((issue) => (
                    <LensIssueCard
                      key={issue.number}
                      issue={issue}
                      laneCount={issue.swimlane_keys.length}
                      compact={compact}
                    />
                  ))
                )}
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

// Memoized (#1088): with stable callbacks and per-lane issue buckets from LensGrid, a
// toggle on one lane no longer re-runs every other lane's per-cell filter.
export default memo(LensSwimlaneRow);
