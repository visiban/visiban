import { ChartFrame, ChartPointHit, ChartReferenceLines, REFERENCE_LABEL_MARGIN } from "../../Common/Chart";
import { CHART_HUE, axisTicks, chartTint, linearScale, niceCeil } from "../../../utils/chartScale";
import type { FlowCard, FlowCycleTime, FlowCycleTimeSample } from "../../../types";
import { cardGroupColor, markOpacityAttr } from "./breakdown";
import { formatDate, formatDays, nextDay, percentileLines, zonedMidnight } from "./flowFormat";

const DAY_MS = 86_400_000;

interface Props {
  data: FlowCycleTime;
  cards: Map<string, FlowCard>;
  days: number;
  /** When the data arrived: the right end of the date axis (#2786). Render time only when a caller has none. */
  fetchedAt?: number;
  labelledBy: string;
  onSelect: (sample: FlowCycleTimeSample) => void;
  /** The isolated group's index under a breakdown (#2268); the rest drop to 20%. */
  isolated?: number | null;
  /** The board zone the axis dates are read in (#2051): the ticks are instants. Defaults to UTC. */
  timeZone?: string;
  /** What `value_days` measures, for each point's label (#2756). */
  measure?: string;
  /** #3105: an explicit window's first and last day (`YYYY-MM-DD`, board zone); the axis spans it, not the last `days`. */
  fromDate?: string;
  toDate?: string;
}

/**
 * The x domain. A preset is the last `days` up to `end`. An explicit window (#3105) runs from
 * its first day's midnight to the midnight after its last day, in the board's zone, as the
 * server bounds it; a window that reaches today stops at `end`, like a preset.
 */
export function cycleDomain(end: number, days: number, timeZone: string, fromDate?: string, toDate?: string): [number, number] {
  if (!fromDate || !toDate) return [end - days * DAY_MS, end];
  const start = zonedMidnight(fromDate, timeZone);
  const stop = zonedMidnight(nextDay(toDate), timeZone);
  return [start, end > start ? Math.min(end, stop) : stop];
}

/** One point per completed card, x its completion, y its cycle time (or lead time, #2756). */
export default function CycleTimeChart({ data, cards, days, fetchedAt, labelledBy, onSelect, isolated = null, timeZone = "UTC", measure = "cycle time", fromDate, toDate }: Props) {
  const groups = data.grouping?.groups ?? [];
  // The window the server computed ends when it answered. `Date.now()` here would slide the
  // axis on every re-render of a long-open tab and push old dots left of the plot (#2786).
  const end = fetchedAt ?? Date.now();
  const domain = cycleDomain(end, days, timeZone, fromDate, toDate);
  const top = niceCeil(
    Math.max(1, ...data.samples.map((s) => s.value_days), data.percentiles.p95 ?? 0),
  );
  return (
    <ChartFrame
      labelledBy={labelledBy}
      margin={{ right: REFERENCE_LABEL_MARGIN }}
      xTicks={({ x0, x1 }) => {
        const x = linearScale(domain, [x0, x1]);
        return [0.1, 0.5, 0.9].map((share) => {
          const at = domain[0] + (domain[1] - domain[0]) * share;
          return { at: x(at), label: formatDate(at, timeZone) };
        });
      }}
      yTicks={({ y0, y1 }) => {
        const y = linearScale([0, top], [y1, y0]);
        return axisTicks(top).map((tick) => ({ at: y(tick), label: `${tick}d` }));
      }}
      marks={(geometry) => {
        const x = linearScale(domain, [geometry.x0, geometry.x1]);
        const y = linearScale([0, top], [geometry.y1, geometry.y0]);
        return (
          <>
            {data.samples.map((sample) => {
              // Under a breakdown the dot takes its group's color; a card in no group stays the chart hue.
              const group = groups.length > 0 ? cardGroupColor(groups, sample.group_keys, isolated) : null;
              return (
              <circle
                key={sample.card_uid}
                data-group-color={group ?? undefined}
                opacity={markOpacityAttr(groups, isolated, sample.group_keys)}
                cx={x(new Date(sample.end).getTime())}
                cy={y(sample.value_days)}
                r={4}
                // Hollow marks a card reopened later: rework stays visible
                // without changing its number (ADR "Reopened cards").
                fill={sample.reopened ? "none" : (group ?? chartTint(0.55))}
                fillOpacity={group && !sample.reopened ? 0.7 : undefined}
                stroke={group ?? CHART_HUE}
                strokeWidth={1.5}
              />
              );
            })}
            <ChartReferenceLines lines={percentileLines(data.percentiles, y)} geometry={geometry} />
          </>
        );
      }}
      hits={(geometry) => {
        const x = linearScale(domain, [geometry.x0, geometry.x1]);
        const y = linearScale([0, top], [geometry.y1, geometry.y0]);
        return data.samples.map((sample) => (
          <ChartPointHit
            key={sample.card_uid}
            x={x(new Date(sample.end).getTime())}
            y={y(sample.value_days)}
            color={(groups.length > 0 ? cardGroupColor(groups, sample.group_keys, isolated) : null) ?? undefined}
            label={`${cards.get(sample.card_uid)?.title ?? sample.card_uid}, ${formatDays(sample.value_days)} ${measure}`}
            onSelect={() => onSelect(sample)}
          />
        ));
      }}
    />
  );
}
