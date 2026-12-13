import { useState } from "react";
import { ChartFrame, ChartNullValue, ChartSwitch, ChartTable } from "../Common/Chart";
import type { ChartTableColumn } from "../Common/Chart";
import { CHART_HUE, LINE_DASH, axisTicks, linearScale, niceCeil, spreadLabels } from "../../utils/chartScale";
import type { SeriesPanel } from "./parseExtensionPanels";

/**
 * The `series` extension panel (#1774), drawn on the shared chart primitive.
 * Series share one hue, so each is told apart by a dash pattern and a mark
 * shape, plus a direct label at its last point and a legend in the same shapes.
 * The payload supplies text and numbers only: no color, class or link.
 */

const DASHES: (string | undefined)[] = [undefined, LINE_DASH.dashed, LINE_DASH.dotted, LINE_DASH.dashDot];
const SHAPES = ["circle", "square", "diamond", "triangle"] as const;
const LABEL_MARGIN = 96;
const R = 4;
/** Past this many points a mark on every point hides the dash pattern, so only the last point carries one. */
const MARKS_ON_EVERY_POINT = 12;

/** A tick as short text: rounded to kill float noise (0.30000000000000004), grouped as 12k past 9999. The table keeps the exact number. */
function tickText(t: number): string {
  const a = Math.abs(t);
  if (a >= 1e9) return `${+(t / 1e9).toFixed(1)}B`;
  if (a >= 1e6) return `${+(t / 1e6).toFixed(1)}M`;
  if (a >= 1e4) return `${+(t / 1e3).toFixed(1)}k`;
  return String(+t.toFixed(6));
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function Mark({ shape, x, y }: { shape: (typeof SHAPES)[number]; x: number; y: number }) {
  const common = { fill: CHART_HUE, stroke: "rgb(var(--surface))", strokeWidth: 1 };
  switch (shape) {
    case "square":
      return <rect x={x - R} y={y - R} width={R * 2} height={R * 2} {...common} />;
    case "diamond":
      return <polygon points={`${x},${y - R - 1} ${x + R + 1},${y} ${x},${y + R + 1} ${x - R - 1},${y}`} {...common} />;
    case "triangle":
      return <polygon points={`${x},${y - R - 1} ${x + R + 1},${y + R} ${x - R - 1},${y + R}`} {...common} />;
    default:
      return <circle cx={x} cy={y} r={R} {...common} />;
  }
}

/** Runs of consecutive non-null values, so a null breaks the line instead of drawing as zero. */
function segments(values: (number | null)[]): number[][] {
  const out: number[][] = [];
  let run: number[] = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (run.length) out.push(run);
      run = [];
    } else run.push(i);
  });
  if (run.length) out.push(run);
  return out;
}

function lastIndex(values: (number | null)[]): number {
  return values.reduce<number>((acc, v, i) => (v === null ? acc : i), -1);
}

/**
 * Ticks across a domain that may dip below zero. Mixed-sign data takes ONE step
 * from the larger side and uses it on both, so ticks stay evenly spaced
 * (a step per side piled three labels within 2px at -1..100).
 */
export function domainTicks(lo: number, hi: number): number[] {
  if (lo >= 0) return hi > 0 ? axisTicks(niceCeil(hi)) : [0];
  const step = axisTicks(niceCeil(Math.max(-lo, hi)))[1];
  if (!(step > 0)) return [0];
  const below = Math.ceil(-lo / step - 1e-9);
  const above = hi > 0 ? Math.ceil(hi / step - 1e-9) : 0;
  return Array.from({ length: below + above + 1 }, (_, i) => +((i - below) * step).toFixed(10));
}

export default function SeriesPanelChart({ panel, headingId }: { panel: SeriesPanel; headingId: string }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  const { labels, series } = panel;
  const all = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  const ticks = domainTicks(Math.min(0, ...all), Math.max(0, ...all));
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1] > lo ? ticks[ticks.length - 1] : lo + 1;
  const summary = `${series.length} series over ${labels.length} ${
    labels.length === 1 ? "point" : "points"
  }, ${labels[0]} to ${labels[labels.length - 1]}: ${series.map((s) => s.label).join(", ")}.`;
  const xScale = (x0: number, x1: number) => linearScale([0, Math.max(1, labels.length - 1)], [x0 + 8, x1 - 8]);

  const columns: ChartTableColumn<number>[] = [
    { key: "label", header: "Point", render: (i) => labels[i] },
    ...series.map((s, si) => ({
      key: `s${si}`,
      header: s.label,
      numeric: true,
      render: (i: number) => (s.values[i] === null ? <ChartNullValue /> : String(s.values[i])),
    })),
  ];

  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex justify-end">
        <ChartSwitch
          label={`${panel.title} view`}
          options={[["chart", "chart"], ["table", "table"]]}
          capitalize
          value={view}
          onChange={setView}
        />
      </div>
      <p id={`${headingId}-summary`} className="text-sm text-fg-secondary break-words">{summary}</p>
      {view === "chart" ? (
        <>
          <ChartFrame
            labelledBy={`${headingId} ${headingId}-summary`}
            margin={{ right: LABEL_MARGIN }}
            xTicks={({ x0, x1 }) => {
              const x = xScale(x0, x1);
              const stride = Math.max(1, Math.ceil(labels.length / Math.max(1, Math.floor((x1 - x0) / 72))));
              return labels.flatMap((l, i) => (i % stride === 0 ? [{ at: x(i), label: clip(l, 10) }] : []));
            }}
            yTicks={({ y0, y1 }) => {
              const y = linearScale([lo, hi], [y1, y0]);
              return ticks.map((t) => ({ at: y(t), label: tickText(t) }));
            }}
            marks={(g) => {
              const x = xScale(g.x0, g.x1);
              const y = linearScale([lo, hi], [g.y1, g.y0]);
              const ends = series.map((s) => {
                const last = s.values.reduce<number>((acc, v, i) => (v === null ? acc : i), -1);
                return last < 0 ? null : y(s.values[last] as number);
              });
              const present = ends.flatMap((e, i) => (e === null ? [] : [i]));
              const spread = spreadLabels(present.map((i) => ends[i] as number), 14);
              return (
                <>
                  {series.map((s, si) => (
                    <g key={si}>
                      {segments(s.values).map((run) =>
                        run.length > 1 ? (
                          <polyline
                            key={run[0]}
                            points={run.map((i) => `${x(i)},${y(s.values[i] as number)}`).join(" ")}
                            fill="none"
                            stroke={CHART_HUE}
                            strokeWidth={2}
                            strokeDasharray={DASHES[si]}
                          />
                        ) : null,
                      )}
                      {s.values.map((v, i) =>
                        v === null || (labels.length > MARKS_ON_EVERY_POINT && i !== lastIndex(s.values)) ? null : <Mark key={i} shape={SHAPES[si]} x={x(i)} y={y(v)} />,
                      )}
                    </g>
                  ))}
                  {present.map((si, k) => (
                    <text key={si} x={g.x1 + 8} y={spread[k]} dy="0.32em" className="fill-fg-secondary text-xs">
                      {clip(series[si].label, 12)}
                    </text>
                  ))}
                </>
              );
            }}
          />
          <ul role="list" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-secondary" aria-label={`${panel.title} legend`}>
            {series.map((s, si) => (
              <li key={si} className="flex items-center gap-1.5 break-words min-w-0">
                <svg width={28} height={12} aria-hidden="true" className="shrink-0">
                  <line x1={0} x2={28} y1={6} y2={6} stroke={CHART_HUE} strokeWidth={2} strokeDasharray={DASHES[si]} />
                  <Mark shape={SHAPES[si]} x={14} y={6} />
                </svg>
                {s.label}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <ChartTable
          label={`${panel.title} data`}
          columns={columns}
          rows={labels.map((_, i) => i)}
          rowKey={(i) => String(i)}
        />
      )}
    </div>
  );
}
