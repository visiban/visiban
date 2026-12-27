import HelpLink from "./HelpLink";
import type { HelpTopicKey } from "../../help/topics";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, RefObject } from "react";
import { CHART_COLORS, CHART_HUE, spreadLabels } from "../../utils/chartScale";
import type { ChartColor } from "../../utils/chartScale";
import ActiveMark from "./ActiveMark";
import { segmentPadding } from "./segmentPadding";

/**
 * The shared chart primitive (#2028): one hand-rolled SVG frame, its direct
 * labels, hit targets and data-table fallback. The flow-metrics dashboard (#448)
 * supplies only its marks, and the `series` extension panel (#1774) renders
 * through this too, so nothing here may know about flow metrics.
 *
 * The drawing rules live in frontend/CLAUDE.md § Charts.
 */

const DEFAULT_CHART_WIDTH = 480;

/**
 * The frame's real width, so the viewBox is 1:1 with pixels and the 12px text
 * floor in frontend/CLAUDE.md § Typography holds at every panel width. A scaled
 * viewBox would shrink axis text below it in a narrow panel.
 */
function useChartWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(DEFAULT_CHART_WIDTH);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const measured = Math.round(entry.contentRect.width);
      if (measured > 0) setWidth(measured);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

export interface ChartMargin {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface ChartGeometry {
  width: number;
  height: number;
  margin: ChartMargin;
  /** Left and right edges of the plot area. */
  x0: number;
  x1: number;
  /** Top and bottom edges of the plot area. */
  y0: number;
  y1: number;
}

export interface ChartTick {
  at: number;
  label: string;
}

interface ChartFrameProps {
  /** Ids of the heading and summary that name this chart. */
  labelledBy?: string;
  /** Used only when no heading names it. */
  label?: string;
  height?: number;
  /** A function of the measured width, for a gutter that a narrow frame cannot spare. */
  margin?: Partial<ChartMargin> | ((width: number) => Partial<ChartMargin>);
  /** Draw from the measured geometry. Each returns pixels. */
  xTicks: (geometry: ChartGeometry) => ChartTick[];
  yTicks: (geometry: ChartGeometry) => ChartTick[];
  /** The image layer: read-only marks and labels. */
  marks: (geometry: ChartGeometry) => ReactNode;
  /**
   * The interactive layer. It is a sibling of the image, never inside it: `img`
   * has presentational children, so assistive technology may not reach a button
   * nested in it (#2028).
   */
  hits?: (geometry: ChartGeometry) => ReactNode;
  /** The interactive layer's name; say there how to move through it when it is one tab stop. */
  hitsLabel?: string;
}

/** Scales, axes and the two stacked layers. Marks come from the caller. */
export function ChartFrame({ labelledBy, label, height = 260, margin, xTicks, yTicks, marks, hits, hitsLabel = "Chart marks" }: ChartFrameProps) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useChartWidth(ref);
  const m: ChartMargin = { top: 16, right: 16, bottom: 28, left: 40, ...(typeof margin === "function" ? margin(width) : margin) };
  const geometry: ChartGeometry = {
    width, height, margin: m, x0: m.left, x1: Math.max(m.left + 1, width - m.right), y0: m.top, y1: height - m.bottom,
  };
  const viewBox = `0 0 ${width} ${height}`;
  return (
    <div ref={ref} className="relative w-full max-w-[760px]">
      <svg
        role="img"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : label}
        viewBox={viewBox}
        width={width}
        height={height}
        className="block"
      >
        {yTicks(geometry).map((tick, index) => (
          // Keyed by position: two ticks may share a label (two truncated column names, #2787).
          <g key={index}>
            <line
              x1={geometry.x0} x2={geometry.x1} y1={tick.at} y2={tick.at}
              className="stroke-line-subtle" strokeWidth={1}
            />
            <text x={geometry.x0 - 6} y={tick.at} dy="0.32em" textAnchor="end" className="fill-fg-tertiary text-xs">
              {tick.label}
            </text>
          </g>
        ))}
        {xTicks(geometry).map((tick, index) => (
          <text key={index} x={tick.at} y={geometry.y1 + 18} textAnchor="middle" className="fill-fg-tertiary text-xs">
            {tick.label}
          </text>
        ))}
        {marks(geometry)}
        <line
          x1={geometry.x0} x2={geometry.x1} y1={geometry.y1} y2={geometry.y1}
          className="stroke-line-strong" strokeWidth={1}
        />
      </svg>
      {hits && (
        <svg
          role="group"
          aria-label={hitsLabel}
          viewBox={viewBox}
          width={width}
          height={height}
          className="absolute inset-0"
        >
          {hits(geometry)}
        </svg>
      )}
    </div>
  );
}

export interface ReferenceLine {
  /** Pixel position on the y axis. */
  y: number;
  label: string;
  dash?: string;
  strokeWidth?: number;
  /** A named color exception; the chart hue when omitted. */
  color?: ChartColor;
}

/** The right margin a chart reserves for reference-line labels ("85th · 12.6d"). */
export const REFERENCE_LABEL_MARGIN = 84;

/**
 * Horizontal reference lines, directly labelled in the right margin: outside the
 * plot, so a label never overprints a mark. Labels of nearly equal lines spread.
 */
export function ChartReferenceLines({ lines, geometry }: { lines: ReferenceLine[]; geometry: ChartGeometry }) {
  const labelY = spreadLabels(lines.map((line) => line.y), 14);
  return (
    <g>
      {lines.map((line, index) => (
        <g key={line.label}>
          <line
            x1={geometry.x0} x2={geometry.x1} y1={line.y} y2={line.y}
            stroke={CHART_COLORS[line.color ?? "hue"]} strokeWidth={line.strokeWidth ?? 1.5} strokeDasharray={line.dash}
          />
          <text x={geometry.x1 + 6} y={labelY[index]} dy="0.32em" className="fill-fg-secondary text-xs">
            {line.label}
          </text>
        </g>
      ))}
    </g>
  );
}

function activateOnKey(event: KeyboardEvent, onSelect: () => void) {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    onSelect();
  }
}

interface ChartHitProps {
  /** The accessible name, also the hover tooltip. */
  label: string;
  onSelect: () => void;
  /**
   * In the tab order. Off by default: a chart can hold hundreds of marks, so the
   * complete keyboard path is its table, and only marks a design names as tab
   * stops take one.
   */
  tabbable?: boolean;
  /** The hover and focus ring's named color, or a breakdown group's color (#2268); the chart hue when omitted. */
  color?: ChartColor | (string & {});
}

/** A point's interactive target: 24px whatever the mark's size, ringed on hover and focus. */
export function ChartPointHit({ x, y, label, onSelect, tabbable = false, color = "hue", markId, onKeyDown, onFocus }: ChartHitProps & {
  x: number; y: number;
  /** For a roving tab stop (#2787): the mark's id, and the caller's arrow keys and focus tracking. */
  markId?: string;
  onKeyDown?: (event: KeyboardEvent<SVGGElement>) => void;
  onFocus?: () => void;
}) {
  return (
    <g
      data-mark={markId}
      onFocus={onFocus}
      role="button"
      aria-label={label}
      tabIndex={tabbable ? 0 : -1}
      onClick={onSelect}
      onKeyDown={(event) => { activateOnKey(event, onSelect); onKeyDown?.(event); }}
      className="group cursor-pointer outline-none"
    >
      <title>{label}</title>
      <circle cx={x} cy={y} r={12} fill="transparent" />
      <circle
        cx={x} cy={y} r={8} fill="none" stroke={CHART_COLORS[color as ChartColor] ?? color} strokeWidth={2}
        className="opacity-0 group-hover:opacity-100 group-focus:opacity-100 transition-opacity motion-reduce:transition-none"
      />
      {markId !== undefined && (
        // A roving stop's focus must show on a mark that already wears a ring this size (past P85, #2787).
        <circle
          data-focus-ring cx={x} cy={y} r={11} fill="none" stroke="rgb(var(--fg))" strokeWidth={2}
          className="opacity-0 group-focus:opacity-100"
        />
      )}
    </g>
  );
}

/** A vertical slice's interactive target (one day of an area chart). */
export function ChartBandHit({
  x, width, geometry, label, onSelect,
}: ChartHitProps & { x: number; width: number; geometry: ChartGeometry }) {
  return (
    <g
      role="button"
      aria-label={label}
      tabIndex={-1}
      onClick={onSelect}
      onKeyDown={(event) => activateOnKey(event, onSelect)}
      className="group cursor-pointer outline-none"
    >
      <title>{label}</title>
      <rect x={x} y={geometry.y0} width={width} height={geometry.y1 - geometry.y0} fill="transparent" />
      <line
        x1={x + width / 2} x2={x + width / 2} y1={geometry.y0} y2={geometry.y1}
        stroke={CHART_HUE} strokeWidth={1}
        className="opacity-0 group-hover:opacity-100 group-focus:opacity-100"
      />
    </g>
  );
}

/** A missing value in a chart table: never `0`, never blank (§ Summary and analytics table layout). */
export function ChartNullValue() {
  return <span className="text-fg-muted">—</span>;
}

export interface ChartTableColumn<Row> {
  key: string;
  header: string;
  numeric?: boolean;
  render: (row: Row) => ReactNode;
}

interface ChartTableProps<Row> {
  label: string;
  columns: ChartTableColumn<Row>[];
  rows: Row[];
  rowKey: (row: Row) => string;
  emptyText?: string;
}

/**
 * The data-table fallback, and the chart's complete keyboard path. It scrolls in
 * a focusable region, so a keyboard user can reach every row of a long table.
 */
export function ChartTable<Row>({ label, columns, rows, rowKey, emptyText = "No data in this range." }: ChartTableProps<Row>) {
  if (rows.length === 0) return <p className="text-sm text-fg-tertiary py-6 text-center">{emptyText}</p>;
  return (
    // tabIndex: a scrollable region must be keyboard-focusable (WCAG 2.1.1).
    <div role="region" aria-label={label} tabIndex={0} className="relative overflow-auto max-h-72 focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="text-left text-xs text-fg-tertiary uppercase tracking-wide">
            {columns.map((column, index) => (
              <th
                key={column.key}
                scope="col"
                className={`sticky top-0 bg-surface pb-2 pr-3 font-medium whitespace-nowrap ${
                  column.numeric ? "text-right" : ""
                } ${index === 0 ? "left-0 z-20" : "z-10"}`}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className="border-t border-line">
              {columns.map((column, index) => (
                <td
                  key={column.key}
                  className={`py-1.5 pr-3 ${column.numeric ? "text-right font-mono text-fg-secondary" : "text-fg-secondary"} ${
                    index === 0 ? "sticky left-0 z-10 bg-surface max-w-[14rem] [overflow-wrap:anywhere]" : "whitespace-nowrap"
                  }`}
                >
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type ChartPanelView = "chart" | "table";

interface ChartPanelProps {
  title: string;
  /** One sentence stating what the data says. */
  summary: string;
  /** Short facts below the chart: a sparse-data note, what a mark shape means. */
  notes?: string[];
  /** A definition quoted below the chart. */
  definition?: string;
  /** A line after the definition naming where the measure starts (#2931). */
  measuredFrom?: ReactNode;
  table: ReactNode;
  children: (labelledBy: string) => ReactNode;
  testId?: string;
  /**
   * The Chart | Table choice, for a parent that remounts panels and must keep it
   * (a refetch replaces them with skeletons). Uncontrolled when omitted.
   */
  view?: ChartPanelView;
  onViewChange?: (view: ChartPanelView) => void;
  /** Registry topic (#2593): one "?" help link beside the heading. */
  help?: HelpTopicKey;
  /** Extra header controls before Chart | Table, such as the Cycle time | Lead time switch (#2756). */
  controls?: ReactNode;
  /** False inside a panel that already draws the card (#1100), so a card never sits inside a card. */
  framed?: boolean;
}

/**
 * A two-way pressed-button switch in a chart header: Chart | Table, and the
 * Cycle time | Lead time measure (#2756), so both read and behave the same.
 */
export function ChartSwitch<T extends string>({ label, options, value, onChange, capitalize = false }: {
  label: string; options: [T, string][]; value: T; onChange: (value: T) => void; capitalize?: boolean;
}) {
  return (
    <div className="flex rounded overflow-hidden border border-line-strong shrink-0" role="group" aria-label={label}>
      {options.map(([option, text], index) => (
        <button
          key={option}
          type="button"
          onClick={() => onChange(option)}
          aria-pressed={value === option}
          className={`inline-flex items-center justify-center gap-1 ${segmentPadding(value === option, "px-3")} py-1 text-xs ${capitalize ? "capitalize " : ""}transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-inset ${
            index < options.length - 1 ? "border-r border-line-strong" : ""
          } ${
            value === option
              ? "bg-primary text-on-primary"
              : "text-fg-tertiary hover:text-fg-secondary hover:bg-surface-hover"
          }`}
        >
          {value === option && <ActiveMark active />}
          {text}
        </button>
      ))}
    </div>
  );
}

/** One chart with its heading, Chart | Table toggle and finding sentence. */
export function ChartPanel({
  title, summary, notes = [], definition, measuredFrom, table, children, testId, view: controlledView, onViewChange, help, controls,
  framed = true,
}: ChartPanelProps) {
  const [localView, setLocalView] = useState<ChartPanelView>("chart");
  const view = controlledView ?? localView;
  const setView = (next: ChartPanelView) => {
    setLocalView(next);
    onViewChange?.(next);
  };
  const id = useId();
  const headingId = `${id}-heading`;
  const summaryId = `${id}-summary`;
  return (
    <section
      aria-labelledby={headingId}
      data-testid={testId}
      className={`${framed ? "bg-surface border border-line rounded-lg p-4 " : ""}flex flex-col gap-2 min-w-0`}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <h2 id={headingId} className="text-sm font-semibold text-fg">{title}</h2>
          {help && <HelpLink topic={help} />}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {controls}
          <ChartSwitch
            label={`${title} view`}
            // Lower-case text shown capitalized: the accessible names stay "chart" and "table".
            options={[["chart", "chart"], ["table", "table"]] as [ChartPanelView, string][]}
            capitalize
            value={view}
            onChange={setView}
          />
        </div>
      </div>
      <p id={summaryId} className="text-sm text-fg-secondary">{summary}</p>
      {view === "chart" ? children(`${headingId} ${summaryId}`) : table}
      {notes.map((note) => (
        <p key={note} className="text-xs text-fg-tertiary">{note}</p>
      ))}
      {definition && <p className="text-xs text-fg-tertiary">{definition}</p>}
      {measuredFrom}
    </section>
  );
}
