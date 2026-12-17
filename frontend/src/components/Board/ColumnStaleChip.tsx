import { useEffect } from "react";

/**
 * The chip of a column's stale quick filter (#3174): "Stale in Review", with an x that clears it. Escape
 * clears it too, unless something else (a menu, a dialog, a field) took the key first.
 */
export default function ColumnStaleChip({ columnName, onClear }: { columnName: string; onClear: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && (active.closest('[role="dialog"], [role="menu"], [role="listbox"]') || active.matches("input, textarea, select, [contenteditable='true']"))) return;
      onClear();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClear]);
  return (
    <span data-testid="column-stale-chip" title={`Stale in ${columnName}`} className="shrink-0 max-w-[16rem] inline-flex items-center gap-1 h-7 pl-2 pr-0.5 rounded-full border border-warning-emphasis bg-warning/15 text-xs font-medium text-warning-on-tint">
      <span className="truncate">Stale in {columnName}</span>
      <button
        type="button"
        aria-label={`Clear filter: stale cards in ${columnName}`}
        onClick={onClear}
        className="inline-flex items-center justify-center w-6 h-6 rounded-full hover:bg-warning/25 focus:outline-none focus:ring-2 focus:ring-primary-emphasis [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:-my-2"
      >
        <span aria-hidden="true">×</span>
      </button>
    </span>
  );
}
