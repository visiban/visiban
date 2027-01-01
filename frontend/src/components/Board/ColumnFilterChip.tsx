import { useEscapeStack } from "../../hooks/useEscapeStack";

import type { ColumnFilterKind } from "../../utils/columnQuickFilter";
import { columnFilterClearLabel, columnFilterLabel } from "../../utils/columnQuickFilter";

/** Above focus mode (12) and card selection (10), below the view toggle (15): see useEscapeStack. */
const COLUMN_FILTER_ESCAPE_PRIORITY = 13;

/**
 * The chip of a column's quick filter: "Stale in Review" (#3174) or "Unmet entry in Commit" (#3652), with an
 * x that clears it. Escape clears it too, unless something else (a menu, a dialog, a field) took the key first.
 * The Escape handler is on the shared stack, so clearing the filter does not also navigate back off the board
 * (the page-level handler at 0).
 */
export default function ColumnFilterChip({ kind, columnName, onClear }: { kind: ColumnFilterKind; columnName: string; onClear: () => void }) {
  const label = columnFilterLabel(kind, columnName);
  useEscapeStack(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && (active.closest('[role="dialog"], [role="menu"], [role="listbox"]') || active.matches("input, textarea, select, [contenteditable='true']"))) return false;
    onClear();
  }, COLUMN_FILTER_ESCAPE_PRIORITY);
  return (
    <span data-testid={`column-${kind}-chip`} title={label} className="shrink-0 max-w-[16rem] inline-flex items-center gap-1 h-7 pl-2 pr-0.5 rounded-full border border-warning-emphasis bg-warning/15 text-xs font-medium text-warning-on-tint">
      <span className="truncate">{label}</span>
      <button
        type="button"
        aria-label={columnFilterClearLabel(kind, columnName)}
        onClick={onClear}
        className="inline-flex items-center justify-center w-6 h-6 rounded-full hover:bg-warning/25 focus:outline-none focus:ring-2 focus:ring-primary-emphasis [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:-my-2"
      >
        <span aria-hidden="true">×</span>
      </button>
    </span>
  );
}
