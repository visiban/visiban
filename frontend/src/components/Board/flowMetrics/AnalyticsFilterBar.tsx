import { useState } from "react";
import type { ReactNode } from "react";
import type { FlowFilters } from "../../../api/flowMetrics";
import type { FlowParents } from "../../../types";
import SingleSelectDropdown from "../../Common/SingleSelectDropdown";
import ActiveMark from "../../Common/ActiveMark";
import { segmentPadding } from "../../Common/segmentPadding";
import type { Breakdown } from "./breakdown";
import { DEFAULT_DAYS, RANGES } from "./useAnalyticsFilters";
import { ANALYTICS_MAX_RANGE_DAYS, periodKey, rangeDays } from "./analyticsUrlState";
import { formatDay } from "./flowFormat";
import { todayInTimezone } from "../../../utils/date";

/** The Date range entry that opens the two date fields (#3105); never sent anywhere. */
const CUSTOM = -1;
const DAY_MS = 86_400_000;
/** `day` moved by `offset` days, both `YYYY-MM-DD`. */
const shiftDay = (day: string, offset: number) => new Date(Date.parse(`${day}T00:00:00Z`) + offset * DAY_MS).toISOString().slice(0, 10);
const INPUT = "text-sm px-2 py-1 rounded border border-line-strong bg-surface text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11";

/**
 * #3105: From and To fields for an explicit window, applied together so a half-typed range never
 * fetches. The window is inclusive, at most ANALYTICS_MAX_RANGE_DAYS long, as the server allows.
 */
function CustomRange({ filters, timeZone, onApply, onCancel }: {
  filters: FlowFilters; timeZone: string; onApply: (fromDate: string, toDate: string) => void; onCancel: () => void;
}) {
  // A new window starts as the last two weeks, ending today in the board's zone: the server reads
  // the dates there, so a UTC "today" would be tomorrow or yesterday for part of the day.
  const today = todayInTimezone(timeZone);
  const [from, setFrom] = useState(filters.fromDate ?? shiftDay(today, -13));
  const [to, setTo] = useState(filters.toDate ?? today);
  const [error, setError] = useState<string | null>(null);
  // A window changed elsewhere (Back, a chip) re-seeds the fields. Done during render, not by
  // remounting with a key: a remount would drop focus from Apply or the field to <body>.
  const [seenPeriod, setSeenPeriod] = useState(periodKey(filters));
  if (seenPeriod !== periodKey(filters)) {
    setSeenPeriod(periodKey(filters));
    setFrom(filters.fromDate ?? shiftDay(today, -13));
    setTo(filters.toDate ?? today);
    setError(null);
  }
  const apply = () => {
    if (rangeDays(from, to) === null) {
      setError(!from || !to ? "Enter both dates."
        : to < from ? "The end date must not be before the start date."
          : `Pick at most ${ANALYTICS_MAX_RANGE_DAYS} days.`);
      return;
    }
    setError(null);
    onApply(from, to);
  };
  return (
    // A form so Enter in either field applies, like the Apply button. noValidate: min/max only
    // steer the pickers; the messages below explain a bad window, not the browser's tooltip.
    <form noValidate className="flex flex-wrap items-center gap-2" role="group" aria-label="Custom date range" data-testid="analytics-custom-range"
      onSubmit={(e) => { e.preventDefault(); apply(); }}>
      <label className="flex items-center gap-1 text-sm text-fg-secondary">
        From
        <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={INPUT}
          aria-invalid={error !== null || undefined} aria-describedby={error ? "analytics-range-error" : undefined} />
      </label>
      <label className="flex items-center gap-1 text-sm text-fg-secondary">
        To
        <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={INPUT}
          aria-invalid={error !== null || undefined} aria-describedby={error ? "analytics-range-error" : undefined} />
      </label>
      <button type="submit"
        className="text-sm px-3 py-1.5 rounded border border-line-strong bg-surface text-fg font-medium hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11">
        Apply
      </button>
      {!filters.fromDate && (
        <button type="button" onClick={onCancel}
          className="text-sm px-2 py-1.5 rounded text-fg-secondary hover:text-fg hover:bg-surface-hover max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
          Cancel
        </button>
      )}
      {error && <p id="analytics-range-error" role="alert" className="text-sm text-danger-on-tint">{error}</p>}
    </form>
  );
}

interface Props {
  filters: FlowFilters;
  onFiltersChange: (filters: FlowFilters) => void;
  swimlanes: { id: number; name: string }[];
  labels: { id: number; name: string }[];
  /** The Swimlanes view (#2267) has no Swimlane filter: it shows every swimlane. */
  showSwimlane?: boolean;
  /** "Break down by" (#2268); the Swimlanes view passes none, so it has no such control. */
  breakdown?: Breakdown;
  onBreakdownChange?: (breakdown: Breakdown) => void;
  /** The card fields a breakdown may use (dropdown and checkbox), in board order. */
  breakdownFields?: { id: number; name: string }[];
  /**
   * The name of the Parent entry ("Initiative", or "Parent"), offered only when the board's
   * cards have a parent the viewer can open (#2754); undefined leaves the entry out.
   */
  parentTerm?: string;
  /**
   * The parents the viewer can open (#2754), for the Parent filter; omitted or empty, no filter.
   * More than five makes the menu searchable; archived parents go last, under "Archived".
   */
  parents?: FlowParents;
  /** Runs before Clear removes its own line, so the page can move focus to a stable target (#2754). */
  onBeforeParentClear?: () => void;
  /** Right-aligned page actions, such as Export CSV. */
  actions?: ReactNode;
  /** #3105: the board's zone, for a new custom window's "today"; UTC by default. */
  timeZone?: string;
}

/**
 * Region 3 (#2261): the one Period, Swimlane and Label selection that drives
 * every panel on the page. Dropdowns pass `portalMenu`: the page scrolls.
 */
export default function AnalyticsFilterBar({
  filters, onFiltersChange, swimlanes, labels, showSwimlane = true, actions,
  breakdown, onBreakdownChange, breakdownFields = [], parentTerm, parents, onBeforeParentClear, timeZone = "UTC",
}: Props) {
  const parentList = parents?.parents ?? [];
  const term = parents?.term ?? "Parent";
  const plural = (parents?.term_plural ?? "Parents").toLowerCase();
  const anyArchived = parentList.some((p) => p.archived);
  const shownParent = filters.parentId == null ? undefined : parentList.find((p) => p.id === filters.parentId);
  // #3105: an explicit window shows its fields; "Custom range…" opens them before one is applied.
  const custom = Boolean(filters.fromDate && filters.toDate);
  const [editingRange, setEditingRange] = useState(false);
  // "Clear all filters" (or Back to a default URL) closes fields opened for a window never applied.
  const cleared = !custom && filters.days === DEFAULT_DAYS && filters.swimlaneId === null && filters.labelId === null && filters.parentId == null;
  const filtersKey = `${periodKey(filters)}|${filters.swimlaneId}|${filters.labelId}|${filters.parentId ?? ""}`;
  const [seenKey, setSeenKey] = useState(filtersKey);
  if (seenKey !== filtersKey) {
    setSeenKey(filtersKey);
    // An applied window keeps the fields up by itself (`custom`), so the editing flag ends here
    // and not in onApply: the URL may update a render later, which would unmount the fields.
    if ((cleared || custom) && editingRange) setEditingRange(false);
  }
  const { fromDate: _from, toDate: _to, ...presetFilters } = filters;
  const rangeOptions = [
    ...RANGES,
    { value: CUSTOM, label: custom ? `${formatDay(filters.fromDate as string)} – ${formatDay(filters.toDate as string)}` : "Custom range…" },
  ];
  return (
    <div className="flex flex-wrap items-center gap-2 min-w-0" role="group" aria-label="Filters">
      {/* The default is not an active filter: it keeps the neutral trigger. */}
      <SingleSelectDropdown
        label="Last 90 days"
        ariaLabel="Date range"
        options={rangeOptions}
        selected={custom || editingRange ? CUSTOM : filters.days === DEFAULT_DAYS ? null : filters.days}
        onChange={(value) => {
          // Re-picking the selected entry sends null: with a window shown, that keeps it (ux-review).
          if (value === CUSTOM || (value === null && (custom || editingRange))) { setEditingRange(true); return; }
          setEditingRange(false);
          // A preset replaces an explicit window (#3105).
          onFiltersChange({ ...presetFilters, days: value ?? DEFAULT_DAYS });
        }}
        portalMenu
      />
      {(custom || editingRange) && (
        <CustomRange
          filters={filters}
          timeZone={timeZone}
          onApply={(fromDate, toDate) => {
            onFiltersChange({ ...filters, days: rangeDays(fromDate, toDate) as number, fromDate, toDate });
          }}
          onCancel={() => {
            setEditingRange(false);
            // The group unmounts: focus goes back to the Date range trigger, not <body>.
            requestAnimationFrame(() => document.querySelector<HTMLElement>('[role="group"][aria-label="Filters"] button')?.focus());
          }}
        />
      )}
      {showSwimlane && (
        <SingleSelectDropdown
          label="All swimlanes"
          ariaLabel="Swimlane"
          options={swimlanes.map((s) => ({ value: s.id, label: s.name }))}
          selected={filters.swimlaneId}
          onChange={(swimlaneId) => onFiltersChange({ ...filters, swimlaneId })}
          portalMenu
        />
      )}
      <SingleSelectDropdown
        label="All labels"
        ariaLabel="Label"
        options={labels.map((l) => ({ value: l.id, label: l.name }))}
        selected={filters.labelId}
        onChange={(labelId) => onFiltersChange({ ...filters, labelId })}
        portalMenu
      />
      {parentList.length > 0 && (
        <SingleSelectDropdown
          label={`All ${plural}`}
          ariaLabel={term}
          options={parentList.map((p) => ({
            value: p.id,
            label: p.archived ? `${p.title} (archived)` : p.title,
            // Headings show only with two groups, so a list with no archived parent has none.
            ...(anyArchived && { group: p.archived ? "Archived" : (parents?.term_plural ?? "Parents") }),
          }))}
          selected={shownParent ? shownParent.id : null}
          onChange={(parentId) => onFiltersChange({ ...filters, parentId })}
          searchLabel={parentList.length > 5 ? `Search ${plural}` : undefined}
          // Titles are free text: the trigger truncates and shows the full title on hover.
          className="max-w-[16rem]"
          labelClassName="truncate min-w-0"
          triggerTitle={shownParent?.title}
          portalMenu
        />
      )}
      {/* #3020: a native checkbox (accent-primary), off by default; only External blocks leave the numbers. */}
      <label className="inline-flex items-center gap-2 min-h-6 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-1 text-sm text-fg-secondary cursor-pointer">
        <input
          type="checkbox"
          checked={filters.excludeExternalBlocks === true}
          onChange={(e) => onFiltersChange({ ...filters, excludeExternalBlocks: e.target.checked })}
          className="accent-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
        />
        Exclude external blocks
      </label>
      {breakdown && onBreakdownChange && (
        <BreakdownControl breakdown={breakdown} onChange={onBreakdownChange} fields={breakdownFields} parentTerm={parentTerm} />
      )}
      {actions && <div className="ml-auto flex items-center gap-2">{actions}</div>}
      {shownParent && (
        // Its own line under the controls (design States 11): what the page is narrowed to.
        <p className="basis-full flex flex-wrap items-center gap-x-2 text-sm text-fg-secondary min-w-0" data-testid="analytics-parent-showing">
          <span className="min-w-0 break-words">
            {"Showing "}<span className="font-medium text-fg">{shownParent.archived ? `${shownParent.title} (archived)` : shownParent.title}</span>
            <span className="text-fg-faint select-none mx-1" aria-hidden="true">·</span>
            {`${shownParent.card_count} ${shownParent.card_count === 1 ? "card" : "cards"}`}
          </span>
          <button
            type="button"
            onClick={() => { onBeforeParentClear?.(); onFiltersChange({ ...filters, parentId: null }); }}
            aria-label={`Clear filter: ${shownParent.title}`}
            className="min-h-6 max-sm:min-h-11 px-1 text-sm text-info underline hover:no-underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Clear
          </button>
        </p>
      )}
    </div>
  );
}

/** The segmented "Break down by" group: None, Swimlane, Label, then one entry per eligible card field. */
function BreakdownControl({ breakdown, onChange, fields, parentTerm }: {
  breakdown: Breakdown; onChange: (b: Breakdown) => void; fields: { id: number; name: string }[]; parentTerm?: string;
}) {
  const options: { label: string; value: Breakdown }[] = [
    { label: "None", value: { by: "none" } },
    { label: "Swimlane", value: { by: "swimlane" } },
    { label: "Label", value: { by: "label" } },
    ...(parentTerm !== undefined ? [{ label: parentTerm, value: { by: "parent" } as Breakdown }] : []),
    ...fields.map((f) => ({ label: f.name, value: { by: "custom_field", fieldId: f.id, fieldName: f.name } as Breakdown })),
  ];
  const isActive = (v: Breakdown) =>
    v.by === breakdown.by && (v.by !== "custom_field" || (breakdown.by === "custom_field" && breakdown.fieldId === v.fieldId));
  return (
    <div className="flex flex-wrap items-center gap-2 min-w-0">
      <span id="breakdown-label" className="text-xs text-fg-tertiary">Break down by</span>
      <div role="group" aria-labelledby="breakdown-label" data-testid="breakdown-control" className="inline-flex flex-wrap rounded overflow-hidden border border-line-strong bg-surface">
        {options.map((o, i) => (
          <button
            key={o.value.by === "custom_field" ? `f${o.value.fieldId}` : o.value.by}
            type="button"
            // Names the control, so the Swimlane and Label filter dropdowns stay the only buttons of that name; it contains the visible text (label-in-name).
            aria-label={`Break down by ${o.label.toLowerCase()}`}
            aria-pressed={isActive(o.value)}
            onClick={() => onChange(o.value)}
            className={`inline-flex items-center justify-center gap-1 ${segmentPadding(isActive(o.value), "px-3")} py-1.5 text-sm transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-inset ${
              i > 0 ? "border-l border-line-strong" : ""
            } ${isActive(o.value) ? "bg-primary text-on-primary font-semibold" : "text-fg-secondary hover:text-fg hover:bg-surface-hover"}`}
          >
            {isActive(o.value) && <ActiveMark active />}
            <span className="break-words max-w-[10rem]">{o.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
