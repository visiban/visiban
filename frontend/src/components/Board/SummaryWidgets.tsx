import { useEffect, useId, useState } from "react";
import type { BoardFull, ComputedValueDefinition, ComputedValueResult } from "../../types";
import { InfoIcon } from "../Common/StatusIcons";
import SummaryWidgetTable from "./SummaryWidgetTable";

/** Secondary button: Clear filter and Add a widget. */
const SECONDARY = "inline-flex items-center min-h-8 max-sm:min-h-11 px-3 text-sm rounded border border-line-strong bg-surface text-fg font-medium hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const NOTICE_BOX = "flex flex-wrap items-center gap-x-3 gap-y-1 rounded border px-3 py-2 mb-3 text-sm text-fg-secondary";

export interface SummaryWidgetsProps {
  board: BoardFull;
  /** Summary widgets only, in position order; null while the board's definitions load. */
  definitions: ComputedValueDefinition[] | null;
  definitionsFailed: boolean;
  results: ReadonlyMap<number, ComputedValueResult> | null;
  resultsFailed: boolean;
  retrying: boolean;
  onRetry: () => void;
  changed: ReadonlySet<string>;
  filterActive: boolean;
  filterUnavailable: boolean;
  /** The Filter result count's numbers; null with no filter. */
  resultCount: { shown: number; total: number } | null;
  onClearFilter: () => void;
  isAdmin: boolean;
  onOpenSettings: (opts?: { openAdd?: boolean; editId?: number }) => void;
  /** A widget a socket event just removed, named in the status line for 3 seconds. `seq` makes each removal a new one. */
  removed: { label: string; seq: number } | null;
}

/**
 * The Summary tab's widgets (#2664), above the swimlane table. Signed-in members only: the
 * share link's page never renders SummaryView, so nothing here reaches a public link.
 */
export default function SummaryWidgets({
  board, definitions, definitionsFailed, results, resultsFailed, retrying, onRetry, changed,
  filterActive, filterUnavailable, resultCount, onClearFilter, isAdmin, onOpenSettings, removed,
}: SummaryWidgetsProps) {
  const headingId = useId();
  // A status line clears after 3 seconds (ui-conventions/status-and-feedback.md).
  const [removedLabel, setRemovedLabel] = useState<string | null>(null);
  useEffect(() => {
    if (!removed) return;
    setRemovedLabel(removed.label);
    const t = setTimeout(() => setRemovedLabel(null), 3000);
    return () => clearTimeout(t);
  }, [removed]);
  const failed = definitionsFailed || resultsFailed || retrying;
  const list = definitions ?? [];

  const removedLine = removedLabel
    ? <p className="mb-3 text-sm text-fg-secondary">{removedLabel} was removed. An admin removed it, or deleted a field it used.</p>
    : null;

  if (!failed) {
    if (definitions === null) return null;
    if (list.length === 0) {
      // The last widget's removal is still said, in a status line with no box and no heading.
      const status = removedLine ? <div role="status" data-testid="summary-widgets-status">{removedLine}</div> : null;
      if (!isAdmin) return status;
      return (
        <>
          {status}
          <div role="note" className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-sunken px-3 py-3 text-sm text-fg-secondary">
            <InfoIcon className="w-4 h-4 shrink-0 text-fg-tertiary" aria-hidden />
            <span>No Summary widgets yet. Add a table of totals by column, swimlane or dropdown value.</span>
            <button type="button" data-summary-widgets-add onClick={() => onOpenSettings({ openAdd: true })} className={SECONDARY}>
              Add a widget
            </button>
          </div>
        </>
      );
    }
  }

  const anyFollow = list.some((d) => d.filter_mode === "follow");
  const showUnavailable = !failed && filterActive && filterUnavailable && anyFollow;
  const showFilter = !failed && !showUnavailable && filterActive && !filterUnavailable && list.length > 0 && resultCount !== null;
  const clear = (
    <button type="button" data-summary-clear-filter onClick={onClearFilter} className={SECONDARY}>Clear filter</button>
  );
  const shownText = resultCount
    ? `${resultCount.shown.toLocaleString("en-US")} of ${resultCount.total.toLocaleString("en-US")} ${resultCount.total === 1 ? "card" : "cards"} shown`
    : "";

  return (
    <section aria-labelledby={headingId} className="mb-6" data-testid="summary-widgets">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h2
          id={headingId}
          tabIndex={-1}
          data-summary-widgets-heading
          className="text-sm font-medium text-fg-tertiary uppercase tracking-wide focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
        >
          Summary widgets
        </h2>
        {isAdmin && list.length > 0 && (
          <button
            type="button"
            data-summary-widgets-edit
            onClick={() => onOpenSettings()}
            className="min-h-9 max-sm:min-h-11 px-3 text-sm rounded text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Edit widgets
          </button>
        )}
      </div>
      {/* Always mounted, so each notice is announced when it arrives. One notice at a time:
          failed > unavailable > filter on > removed. */}
      <div role="status" data-testid="summary-widgets-status">
        {failed ? (
          <div data-testid="summary-widgets-failed" className={`${NOTICE_BOX} border-line bg-surface`}>
            <span>Summary widgets didn&apos;t load. The swimlane table is up to date.</span>
            <button
              type="button"
              onClick={() => { if (!retrying) onRetry(); }}
              aria-disabled={retrying || undefined}
              aria-busy={retrying || undefined}
              className="inline-flex items-center min-h-8 [@media(pointer:coarse)]:min-h-11 px-2 rounded text-sm font-semibold text-info-on-tint hover:underline aria-disabled:cursor-wait aria-disabled:opacity-60 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              {retrying ? "Retrying…" : "Retry"}
            </button>
          </div>
        ) : showUnavailable ? (
          <div data-testid="summary-filter-unavailable" className={`${NOTICE_BOX} border-info/40 bg-info/10`}>
            <InfoIcon className="w-4 h-4 shrink-0 text-info-on-tint" aria-hidden />
            <span>Board filter on, but this board has too many cards to count only the shown ones. Widgets that follow the filter are not shown; whole-board widgets still are.</span>
            {clear}
          </div>
        ) : showFilter ? (
          <div data-testid="summary-filter-notice" className={`${NOTICE_BOX} border-info/40 bg-info/10`}>
            <InfoIcon className="w-4 h-4 shrink-0 text-info-on-tint" aria-hidden />
            <span>
              Board filter on: {shownText}.{" "}
              {anyFollow
                ? "Widgets marked “of shown” count only those cards; the swimlane table below counts every card."
                : "These widgets count the whole board; the swimlane table below counts every card."}
            </span>
            {clear}
          </div>
        ) : removedLine}
      </div>
      {!failed && (
        <ul role="list" className="grid gap-4 items-start grid-cols-[repeat(auto-fill,minmax(min(20rem,100%),1fr))]">
          {list.map((def) => (
            <li key={def.id}>
              <SummaryWidgetTable
                board={board}
                definition={def}
                result={results?.get(def.id) ?? null}
                filterActive={filterActive}
                filterUnavailable={filterUnavailable}
                changed={changed}
                isAdmin={isAdmin}
                onEdit={() => onOpenSettings({ editId: def.id })}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
