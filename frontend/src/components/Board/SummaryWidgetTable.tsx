import { useId } from "react";
import type { BoardFull, ComputedValueDefinition, ComputedValueGroupResult, ComputedValueResult } from "../../types";
import {
  AGGREGATE_HEADERS, AGGREGATE_LABELS, SUMMARY_TOTAL_LABELS, SUMMARY_WIDGET_SCROLL_ROWS, computedValueGroupKey,
  computedValueGroupName, computedValueSuffix, formatComputedValue, summaryWidgetGroupingNoun, summaryWidgetMeta,
  summaryWidgetTotal,
} from "../../utils/computedValues";
import { thresholdCrossing, thresholdPhrase } from "../../utils/customFieldValue";
import ThresholdMark from "../Card/ThresholdMark";

interface Props {
  board: BoardFull;
  definition: ComputedValueDefinition;
  /** Null while its read is in flight (or its content changed since the last read). */
  result: ComputedValueResult | null;
  filterActive: boolean;
  /** The filtered read is impossible: a follow widget shows a sentence instead of numbers. */
  filterUnavailable: boolean;
  changed: ReadonlySet<string>;
  isAdmin: boolean;
  onEdit: () => void;
}

const NUM = "pl-4 text-right font-mono tabular-nums whitespace-nowrap";
const CHANGED = "underline decoration-2 underline-offset-4 decoration-primary-emphasis";

/** A missing number: a dash on screen, "no values" to a screen reader (never 0). */
function Dash() {
  return <span className="text-fg-muted"><span aria-hidden="true">—</span><span className="sr-only">no values</span></span>;
}

function Placeholder() {
  return <span aria-hidden="true" className="inline-block w-10 h-3 rounded bg-surface-active align-middle" />;
}

type Row = { key: string; name: string; group: Pick<ComputedValueGroupResult, "kind" | "id" | "choice">; result: ComputedValueGroupResult | null; color?: string };

/** One Summary widget (#2664): a card with a table of the widget's groups. */
export default function SummaryWidgetTable({ board, definition: def, result, filterActive, filterUnavailable, changed, isAdmin, onEdit }: Props) {
  const titleId = useId();
  const fields = board.custom_field_definitions ?? [];
  const field = fields.find((f) => f.id === def.field) ?? null;
  const groupField = fields.find((f) => f.id === def.group_field) ?? null;
  const noun = summaryWidgetGroupingNoun(def.group_by, def.group_field, fields);
  const suffix = computedValueSuffix(def, filterActive);
  const isCount = def.aggregate === "count";
  const loading = result === null;
  const notShown = filterUnavailable && def.filter_mode === "follow";

  // A field grouping whose field is no longer a dropdown has nothing to group by: the server sends no groups.
  // A dropdown with no choices and no cards can also send no groups: only a field that is no longer
  // a dropdown (or is gone) counts as a lost grouping.
  const groupingGone = def.group_by === "field" && groupField?.field_type !== "dropdown"
    && (result === null || result.groups.length === 0);

  let rows: Row[];
  if (result) {
    rows = [];
    for (const g of result.groups) {
      const name = computedValueGroupName(g, board);
      if (name === null) continue;
      const color = g.kind === "swimlane" ? board.swimlanes.find((l) => l.id === g.id)?.color : undefined;
      rows.push({ key: computedValueGroupKey(def.id, g), name, group: g, result: g, color });
    }
  } else {
    // Loading: every group the board already knows, so the table keeps its shape when the numbers land.
    // "Not a current choice" and "No value" appear only with the results.
    const known: Row["group"][] =
      def.group_by === "swimlane" ? board.swimlanes.map((l) => ({ kind: "swimlane", id: l.id, choice: null }))
      : def.group_by === "column" ? board.columns.map((c) => ({ kind: "column", id: c.id, choice: null }))
      : (groupField?.choices ?? []).map((choice) => ({ kind: "choice", id: null, choice }));
    rows = known.map((g) => ({
      key: computedValueGroupKey(def.id, g),
      name: computedValueGroupName(g, board) ?? "",
      group: g,
      result: null,
      color: g.kind === "swimlane" ? board.swimlanes.find((l) => l.id === g.id)?.color : undefined,
    }));
  }
  const total = result ? summaryWidgetTotal(def.aggregate, rows.map((r) => r.result as ComputedValueGroupResult)) : null;
  const totalLabel = SUMMARY_TOTAL_LABELS[def.aggregate];
  const scrolls = rows.length > SUMMARY_WIDGET_SCROLL_ROWS;
  const withoutNumber = isCount || !result ? 0 : rows.reduce((n, r) => n + (r.result?.without_number ?? 0), 0);
  const fieldName = field?.name ?? "number";
  const groupHeader = def.group_by === "column" ? "Column" : def.group_by === "swimlane" ? "Swimlane" : (groupField?.name ?? "Value");
  const calc = def.field === null || isCount ? "cards" : `${AGGREGATE_LABELS[def.aggregate].toLowerCase()} of ${field?.name ?? "a deleted field"}`;
  const caption = `${def.label}, ${calc} by ${noun}${filterActive ? (def.filter_mode === "follow" ? ", shown cards only" : ", whole board") : ""}`;
  // #2221: only a lowest or a highest is a card's own value, which is what a threshold is set for. A sum, an
  // average or a count is another quantity, so it is never compared. Number fields only (widgets aggregate no
  // dates), so the clock, the timezone and the date format don't matter.
  const marks = def.aggregate === "min" || def.aggregate === "max";
  const number = (v: number, className = "") => {
    const text = formatComputedValue(v, def.aggregate, field);
    const crossing = marks && field ? thresholdCrossing(field, String(v), new Date(), "") : null;
    if (!field || !crossing || crossing.level === "none") return className ? <span className={className}>{text}</span> : text;
    const phrase = thresholdPhrase(field, crossing, "");
    return (
      <span className="inline-flex items-center justify-end gap-1 font-semibold text-fg" title={`${text} (${phrase})`} data-threshold-level={crossing.level}>
        <ThresholdMark level={crossing.level} side={crossing.side} />
        <span className={className || undefined}>{text}</span>
        <span className="sr-only">, {phrase}</span>
      </span>
    );
  };
  const value = (r: ComputedValueGroupResult | null, k: string) => {
    if (!r) return <Placeholder />;
    if (r.value === null) return <Dash />;
    return number(r.value, changed.has(k) ? CHANGED : "");
  };

  return (
    <div role="group" aria-labelledby={titleId} data-summary-widget={def.id} className="bg-surface border border-line rounded-lg p-4 min-w-0">
      <h3 id={titleId} className="text-sm font-semibold text-fg break-words">
        {def.label}{suffix && <span className="ml-1.5 font-normal text-fg-tertiary">{suffix}</span>}
      </h3>
      <p className="text-xs text-fg-muted mt-1 break-words">
        {summaryWidgetMeta(def, fields)}
        {marks && field && field.threshold_direction && " Marked cells are past a warn or alert threshold."}
      </p>
      {notShown ? (
        <p className="mt-3 text-sm text-fg-muted">Not shown while the board filter is on: this board has too many cards to count only the shown ones.</p>
      ) : groupingGone ? (
        <>
          <p className="mt-3 text-sm text-fg-muted">{groupField?.name ?? "The grouping field"} is no longer a dropdown field, so this widget has nothing to group by.</p>
          {isAdmin && (
            <button type="button" onClick={onEdit} className="mt-1 inline-flex max-w-full items-center text-left min-h-9 max-sm:min-h-11 px-1 -mx-1 text-sm font-medium text-fg-secondary hover:text-fg underline-offset-2 hover:underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
              <span className="min-w-0 break-words">Edit {def.label}</span>
            </button>
          )}
        </>
      ) : (
        <>
          <div
            className={scrolls ? "mt-3 relative overflow-auto max-h-[28rem] focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis rounded" : "mt-3 relative overflow-x-auto"}
            {...(scrolls ? { tabIndex: 0, role: "region", "aria-label": `${def.label}, by ${noun}` } : {})}
          >
            <table className="w-full text-sm border-collapse" aria-busy={loading || undefined}>
              <caption className="sr-only">{caption}</caption>
              <thead className={scrolls ? "sticky top-0 bg-surface" : undefined}>
                <tr className="border-b border-line text-xs text-fg-muted uppercase tracking-wider">
                  <th scope="col" className="pb-2 pr-4 font-medium text-left">{groupHeader}</th>
                  <th scope="col" className="pb-2 pl-4 font-medium text-right">{AGGREGATE_HEADERS[def.aggregate]}</th>
                  {!isCount && <th scope="col" className="pb-2 pl-4 font-medium text-right">Cards</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const muted = r.group.kind === "other" || r.group.kind === "none";
                  const otherHint = r.group.kind === "other" ? `Cards whose ${groupField?.name ?? "field"} value is no longer one of its choices` : undefined;
                  return (
                    <tr key={r.key} className="border-b border-line-subtle last:border-b-0">
                      <th scope="row" title={otherHint} className={`py-1.5 pr-4 text-left font-normal break-words min-w-[8ch] ${muted ? "text-fg-tertiary" : "text-fg"}`}>
                        {r.color !== undefined && <span aria-hidden="true" className="inline-block w-2.5 h-2.5 rounded-full mr-2 align-middle" style={{ background: r.color }} />}
                        {r.name}
                        {otherHint && <span className="sr-only">, {otherHint}</span>}
                      </th>
                      <td className={`py-1.5 ${NUM} text-fg-secondary`}>{value(r.result, r.key)}</td>
                      {!isCount && <td className={`py-1.5 ${NUM} text-fg-secondary`}>{r.result ? r.result.cards.toLocaleString("en-US") : <Placeholder />}</td>}
                    </tr>
                  );
                })}
              </tbody>
              {total && totalLabel && (
                <tfoot className={scrolls ? "sticky bottom-0 bg-surface" : undefined}>
                  <tr className="border-t-2 border-line">
                    <th scope="row" className="pt-2 pr-4 text-left font-medium text-fg">{totalLabel}</th>
                    <td className={`pt-2 ${NUM} font-medium text-fg`}>{total.value === null ? <Dash /> : number(total.value)}</td>
                    {!isCount && <td className={`pt-2 ${NUM} text-fg-secondary`}>{total.cards.toLocaleString("en-US")}</td>}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          {withoutNumber > 0 && (
            <p className="mt-2 text-xs text-fg-muted">
              {withoutNumber === 1
                ? `1 card has no ${fieldName} number and is left out.`
                : `${withoutNumber.toLocaleString("en-US")} cards have no ${fieldName} number and are left out.`}
            </p>
          )}
        </>
      )}
    </div>
  );
}
