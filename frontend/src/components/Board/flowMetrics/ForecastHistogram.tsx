import { ChartFrame, ChartNullValue, ChartTable } from "../../Common/Chart";
import { CHART_HUE, LINE_DASH, axisTicks, chartTint, linearScale, niceCeil, spreadLabels } from "../../../utils/chartScale";
import { groupDigits } from "../../../utils/exactNumber";
import type { FlowForecast, FlowForecastBin } from "../../../types";
import { daysApart, formatDay, shiftDay } from "./flowFormat";
import { SHARES, binLabel } from "./forecastText";

const LINE: Record<(typeof SHARES)[number], { dash?: string; width: number }> = {
  50: { dash: LINE_DASH.dashed, width: 1.5 },
  85: { width: 2.5 },
  95: { dash: LINE_DASH.dotted, width: 1.5 },
};
/** The least room one x-axis label needs (a date), the width of one 12px character, and the room of a percentile label. */
const TICK_ROOM = 56;
const CHARACTER = 7;
const LABEL_GAP = 32;
const EDGE = 16;

/** Each percentile in the histogram's unit: days after `as_of`, or cards. A null has no line. */
function percentileMarks(data: FlowForecast): { share: (typeof SHARES)[number]; value: number }[] {
  return SHARES.flatMap((share) => {
    const key = `p${share}` as const;
    const day = data.finish_dates?.[key];
    const value = day ? daysApart(data.as_of, day) : data.card_counts?.[key];
    return value === undefined ? [] : [{ share, value }];
  });
}

/** How the simulated runs spread (#1100): read-only, so it has no hit layer; the table is its keyboard path. */
export default function ForecastHistogram({ data, labelledBy }: { data: FlowForecast; labelledBy: string }) {
  const bins = data.histogram;
  const top = niceCeil(Math.max(1, ...bins.map((bin) => bin.runs)));
  // Whole units, so a bin is drawn from the start of its first to the end of its last.
  const xScale = (x0: number, x1: number) => linearScale([bins[0].start, bins[bins.length - 1].end + 1], [x0, x1]);
  return (
    <ChartFrame
      labelledBy={labelledBy}
      height={200}
      margin={{ top: 24 }}
      xTicks={({ x0, x1 }) => {
        const x = xScale(x0, x1);
        const labels = bins.map((bin) => (data.question === "when" ? formatDay(shiftDay(data.as_of, bin.start)) : binLabel(bin, data.as_of)));
        const room = Math.max(TICK_ROOM, Math.max(...labels.map((label) => label.length)) * CHARACTER + EDGE);
        const stride = Math.max(1, Math.ceil(bins.length / Math.max(1, Math.floor((x1 - x0) / room))));
        return bins.flatMap((bin, index) => (index % stride === 0 ? [{ at: x((bin.start + bin.end + 1) / 2), label: labels[index] }] : []));
      }}
      yTicks={({ y0, y1 }) => {
        const y = linearScale([0, top], [y1, y0]);
        return axisTicks(top).map((tick) => ({ at: y(tick), label: groupDigits(String(tick)) }));
      }}
      marks={({ x0, x1, y0, y1, width }) => {
        const x = xScale(x0, x1);
        const y = linearScale([0, top], [y1, y0]);
        const lines = percentileMarks(data);
        const at = lines.map(({ value }) => x(value + 0.5));
        const spread = spreadLabels(at, LABEL_GAP);
        const overflow = Math.max(0, Math.max(...spread) - (width - EDGE));
        return (
          <>
            {bins.map((bin) => bin.runs > 0 && (
              <rect
                key={bin.start}
                data-testid="forecast-bar"
                x={x(bin.start) + 1}
                y={y(bin.runs)}
                width={Math.max(1, x(bin.end + 1) - x(bin.start) - 2)}
                height={y1 - y(bin.runs)}
                fill={chartTint(0.35)}
                stroke={CHART_HUE}
                strokeWidth={1}
              />
            ))}
            {lines.map(({ share }, index) => (
              <g key={share} data-testid={`forecast-line-${share}`}>
                <line
                  x1={at[index]} x2={at[index]} y1={y0} y2={y1}
                  stroke="rgb(var(--fg))" strokeWidth={LINE[share].width} strokeDasharray={LINE[share].dash}
                />
                <text x={spread[index] - overflow} y={y0 - 8} textAnchor="middle" className="fill-fg text-xs">{share}%</text>
              </g>
            ))}
          </>
        );
      }}
    />
  );
}

/** The same runs as rows, with the ones past a year last. */
export function ForecastRunsTable({ data }: { data: FlowForecast }) {
  const when = data.question === "when";
  const label = (bin: FlowForecastBin) => binLabel(
    when ? { start: shiftDay(data.as_of, bin.start), end: shiftDay(data.as_of, bin.end) } : bin, data.as_of,
  );
  const rows = data.histogram.map((bin) => ({ key: String(bin.start), result: label(bin), runs: bin.runs }));
  if (data.runs_beyond_horizon > 0) rows.push({ key: "beyond", result: `More than ${data.horizon_days} days`, runs: data.runs_beyond_horizon });
  return (
    <ChartTable
      label="Runs per result"
      rows={rows}
      rowKey={(row) => row.key}
      columns={[
        { key: "result", header: when ? "Finished" : "Cards finished", render: (row) => row.result },
        { key: "runs", header: "Runs", numeric: true, render: (row) => (row.runs === 0 ? <ChartNullValue /> : groupDigits(String(row.runs))) },
      ]}
    />
  );
}
