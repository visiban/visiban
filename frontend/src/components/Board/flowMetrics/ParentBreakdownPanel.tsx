import { memo } from "react";
import type { FlowCycleTimeGroup, FlowGrouping } from "../../../types";
import { ISOLATED_OPACITY } from "../../../utils/chartScale";
import { formatDays, pluralize } from "./flowFormat";
import { PARENT_MIN_FINISHED, parentBreakdownRows } from "./parentBreakdown";

interface Props {
  grouping: FlowGrouping<FlowCycleTimeGroup>;
  /** The parent boards' term ("Initiative"); "Parent" when they differ or have none. */
  term?: string;
  /** The heading's noun: a card field's name as written, else the lowercased parent term (the default). */
  noun?: string;
  /** Filter the Overview to one parent's children; only parent rows can use it. */
  onSelectParent?: (parentId: number) => void;
  /** The Parent filter the data on screen was fetched with: its row's name is plain text, not a button. */
  activeParentId?: number | null;
  /** The legend's isolated group index: other rows' marks dim, their text never does. */
  isolated?: number | null;
}

/**
 * "Cycle time by <term or field>" under Break down by Parent (#2754) or a card field (#1103):
 * one bar per group, its median cycle time, slowest first, "· N finished" after each name. A
 * parent's name links to the Overview filtered to that parent; a field's choice is plain text.
 * A group with fewer than 5 finished cards shows "Not enough cards (3 of 5)" and no bar.
 */
function ParentBreakdownPanel({ grouping, term, noun = (term ?? "Parent").toLowerCase(), onSelectParent, activeParentId = null, isolated = null }: Props) {
  const rows = parentBreakdownRows(grouping, term);
  if (rows.length === 0) return null;
  const longest = Math.max(0, ...rows.map((r) => r.p50 ?? 0));
  return (
    <section aria-labelledby="parent-breakdown-heading" data-testid="parent-breakdown" className="bg-surface border border-line rounded-lg p-4 flex flex-col gap-3 min-w-0">
      <div>
        <h2 id="parent-breakdown-heading" className="text-sm font-semibold text-fg break-words">Cycle time by {noun}</h2>
        <p className="text-xs text-fg-tertiary">Median days from start to finish, slowest first.{grouping.by === "parent" && activeParentId === null && " Select a name to see only its cards."}</p>
      </div>
      <ul className="flex flex-col gap-2 min-w-0">
        {rows.map((row) => {
          const dim = isolated !== null && row.groupIndex !== isolated ? { opacity: ISOLATED_OPACITY } : undefined;
          return (
          <li key={row.id} data-testid="parent-breakdown-row" className="grid grid-cols-1 sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)] gap-x-3 gap-y-1 items-center min-w-0">
            <span className="flex items-center gap-1.5 min-w-0 text-sm">
              <span
                aria-hidden="true"
                data-testid={row.color === null ? "parent-breakdown-hollow-dot" : undefined}
                className={`w-2 h-2 rounded-full shrink-0 ${row.color === null ? "border border-fg-tertiary" : ""}`}
                style={{ ...(row.color !== null && { backgroundColor: row.color }), ...dim }}
              />
              {row.parentId !== null && row.parentId !== activeParentId && onSelectParent ? (
                <button
                  type="button"
                  onClick={() => onSelectParent(row.parentId as number)}
                  className="min-h-6 min-w-0 break-words text-left text-info hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
                >
                  {row.label}
                </button>
              ) : (
                <span className="min-w-0 break-words text-fg">{row.label}</span>
              )}
              <span className="shrink-0 text-fg-tertiary">· {pluralize(row.finished, "finished", "finished")}</span>
            </span>
            {row.p50 !== null ? (
              <span className="flex items-center gap-2 min-w-0">
                <span className="flex-1 min-w-0 h-3 rounded bg-surface-hover" aria-hidden="true">
                  <span
                    className={`block h-3 rounded ${row.color === null ? "border border-fg-tertiary" : ""}`}
                    style={{ width: `${longest > 0 ? Math.max(2, (row.p50 / longest) * 100) : 0}%`, ...(row.color !== null && { backgroundColor: row.color }), ...dim }}
                  />
                </span>
                <span className="shrink-0 text-sm tabular-nums text-fg">{formatDays(row.p50)}</span>
              </span>
            ) : (
              <span className="text-sm text-fg-tertiary">Not enough cards ({Math.min(row.finished, PARENT_MIN_FINISHED)} of {PARENT_MIN_FINISHED})</span>
            )}
          </li>
          );
        })}
      </ul>
    </section>
  );
}

// Memoized (#2786): a board update re-renders the page around it.
export default memo(ParentBreakdownPanel);
