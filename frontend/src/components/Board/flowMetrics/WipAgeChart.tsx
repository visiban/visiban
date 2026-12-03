import { useState } from "react";
import type { KeyboardEvent } from "react";
import { ChartFrame, ChartPointHit, ChartReferenceLines, REFERENCE_LABEL_MARGIN } from "../../Common/Chart";
import type { ChartGeometry } from "../../Common/Chart";
import { CHART_COLORS, axisTicks, linearScale, neutralTint, niceCeil } from "../../../utils/chartScale";
import type { FlowAgeSample, FlowCard, FlowWipAge } from "../../../types";
import { cardGroupColor, markOpacityAttr } from "./breakdown";
import { WipAgeLegend } from "./FlowLegends";
import type { AgeTier } from "./FlowLegends";
import { ageMarkColor, ageMarkLabel, percentileLines } from "./flowFormat";

const COLUMN_LABEL_CHARS = 12;
const RING_LABEL_CHARS = 10;
const RING_LABEL_WIDTH = 80;
// Room one truncated column label needs; narrower bands label every nth column (#2787). The table names them all.
const COLUMN_LABEL_WIDTH = 88;
// Oldest first. A wall of ring labels would overprint; the table lists every card.
const MAX_RING_LABELS = 8;

const shorten = (text: string, limit: number) => (text.length > limit ? `${text.slice(0, limit - 1)}…` : text);

/** `compute`, run once for each geometry object it is asked about. */
function oncePerGeometry<T>(compute: (geometry: ChartGeometry) => T) {
  const seen = new WeakMap<ChartGeometry, T>();
  return (geometry: ChartGeometry) => {
    if (!seen.has(geometry)) seen.set(geometry, compute(geometry));
    return seen.get(geometry) as T;
  };
}

interface Placed {
  sample: FlowAgeSample;
  x: number;
  y: number;
  pastP85: boolean;
}

interface Props {
  data: FlowWipAge;
  cards: Map<string, FlowCard>;
  labelledBy: string;
  onSelect: (sample: FlowAgeSample) => void;
  /** The isolated group's index under a breakdown (#2268); the rest drop to 20%. */
  isolated?: number | null;
}

/**
 * Each in-progress card over its column, by age. The zones are cycle-time
 * percentiles: a dot in them is already older than most finished cards ever got.
 * Blocked cards are squares; cards past P85 are ringed and named. Marks are neutral
 * up to P50, `warning` past it and `danger` past P85 (#2264): the card aging tint.
 */
export default function WipAgeChart({ data, cards, labelledBy, onSelect, isolated = null }: Props) {
  const groups = data.grouping?.groups ?? [];
  // Under a breakdown a mark takes its group color; the ring and square still say past P85 and blocked.
  // A card in no group is neutral: orange and red stay reserved for the signals the page is not showing.
  const markColor = (sample: FlowAgeSample, age: string) =>
    groups.length > 0 ? (cardGroupColor(groups, sample.group_keys, isolated) ?? "neutral") : age;
  const zones = data.cycle_time_percentiles;
  // A sample whose column is not in `columns` has no band, so it must not set the axis or a legend tier (#2297).
  const known = new Set(data.columns.map((column) => column.column_uid));
  const plotted = data.samples.filter((sample) => known.has(sample.column_uid));
  const top = niceCeil(Math.max(1, ...plotted.map((s) => s.value_days), zones.p95 ?? zones.p85 ?? 0));
  const fill = (sample: FlowAgeSample, age: keyof typeof CHART_COLORS) => {
    const c = markColor(sample, age);
    return c in CHART_COLORS ? CHART_COLORS[c as keyof typeof CHART_COLORS] : c;
  };
  const columnIndex = new Map(data.columns.map((column, index) => [column.column_uid, index]));
  const bandwidth = (x0: number, x1: number) => (x1 - x0) / Math.max(1, data.columns.length);
  // The dots are one tab stop (a roving tabindex, #2787): up to 300 of them (170 on the Overview, whose server cap is #2848) would otherwise be that many tab stops.
  // Arrow keys walk them column by column, oldest first.
  const order = [...plotted]
    .sort((a, b) => (columnIndex.get(a.column_uid) as number) - (columnIndex.get(b.column_uid) as number) || b.value_days - a.value_days)
    .map((sample) => sample.card_uid);
  const [activeUid, setActiveUid] = useState<string | null>(null);
  // A refetch may drop the remembered card: the stop falls back to the first dot.
  const tabStop = activeUid !== null && order.includes(activeUid) ? activeUid : order[0];
  const move = (uid: string) => (event: KeyboardEvent<SVGGElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const at = order.indexOf(uid);
    const to = event.key === "ArrowRight" || event.key === "ArrowDown" ? at + 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? at - 1
        : event.key === "Home" ? 0 : event.key === "End" ? order.length - 1 : null;
    if (to === null) return;
    event.preventDefault(); // the page must not scroll under the chart
    const next = order[Math.min(order.length - 1, Math.max(0, to))];
    Array.from(event.currentTarget.parentElement?.querySelectorAll<SVGGElement>("[data-mark]") ?? [])
      .find((mark) => mark.getAttribute("data-mark") === next)
      ?.focus();
  };

  const place = ({ x0, x1, y0, y1 }: ChartGeometry): Placed[] => {
    const width = bandwidth(x0, x1);
    const y = linearScale([0, top], [y1, y0]);
    const seen = new Map<string, number>();
    // A sample whose column is not in `columns` has no band; drawing it in the
    // first one would misplace it (#2297).
    return data.samples.filter((sample) => columnIndex.has(sample.column_uid)).map((sample) => {
      const nth = seen.get(sample.column_uid) ?? 0;
      seen.set(sample.column_uid, nth + 1);
      // Deterministic spread, so a reload keeps every dot where it was.
      const step = Math.min(12, width / 6);
      const offset = ((nth % 5) - 2) * step;
      return {
        sample,
        x: x0 + width * ((columnIndex.get(sample.column_uid) as number) + 0.5) + offset,
        y: y(sample.value_days),
        pastP85: zones.p85 !== null && sample.value_days > zones.p85,
      };
    });
  };

  // `marks` and `hits` are drawn from the same geometry object: place the dots once for both (#2786).
  const placeOnce = oncePerGeometry(place);

  // Tier swatches only for tiers with a mark on screen, and none under a breakdown (marks then take group colors).
  const drawn = new Set(plotted.map((sample) => ageMarkColor(sample, zones)));
  const tiers = groups.length > 0 ? [] : (["neutral", "warning", "danger"] as AgeTier[]).filter((tier) => drawn.has(tier));
  return (
    <>
    <ChartFrame
      labelledBy={labelledBy}
      hitsLabel="Chart marks, use the arrow keys, Home and End to move between cards"
      margin={{ right: REFERENCE_LABEL_MARGIN }}
      xTicks={({ x0, x1 }) => {
        const width = bandwidth(x0, x1);
        const stride = Math.max(1, Math.ceil(COLUMN_LABEL_WIDTH / width));
        return data.columns.flatMap((column, index) => (index % stride === 0 ? [{
          at: x0 + width * (index + 0.5),
          label: shorten(column.column_name, COLUMN_LABEL_CHARS),
        }] : []));
      }}
      yTicks={({ y0, y1 }) => {
        const y = linearScale([0, top], [y1, y0]);
        return axisTicks(top).map((tick) => ({ at: y(tick), label: `${tick}d` }));
      }}
      marks={(geometry) => {
        const y = linearScale([0, top], [geometry.y1, geometry.y0]);
        const placed = placeOnce(geometry);
        const named = new Set(
          placed.filter((p) => p.pastP85).sort((a, b) => a.y - b.y).slice(0, MAX_RING_LABELS).map((p) => p.sample.card_uid),
        );
        const width = geometry.x1 - geometry.x0;
        return (
          <>
            {zones.p50 !== null && (
              <rect
                data-age-zone="p50"
                x={geometry.x0} width={width} y={zones.p85 !== null ? y(zones.p85) : geometry.y0}
                height={y(zones.p50) - (zones.p85 !== null ? y(zones.p85) : geometry.y0)}
                fill={neutralTint(0.05)}
              />
            )}
            {zones.p85 !== null && (
              <rect data-age-zone="p85" x={geometry.x0} width={width} y={geometry.y0} height={y(zones.p85) - geometry.y0} fill={neutralTint(0.1)} />
            )}
            <ChartReferenceLines lines={percentileLines(zones, y)} geometry={geometry} />
            {placed.map(({ sample, x, y: cy, pastP85 }) => {
              const color = ageMarkColor(sample, zones);
              return (
              <g key={sample.card_uid} data-blocked={sample.is_blocked || undefined} data-age-color={color} data-group-color={groups.length > 0 ? markColor(sample, color) : undefined}>
                <g opacity={markOpacityAttr(groups, isolated, sample.group_keys)}>
                {pastP85 && <circle cx={x} cy={cy} r={8} fill="none" stroke={fill(sample, color)} strokeWidth={1.5} />}
                {sample.is_blocked ? (
                  <rect x={x - 4} y={cy - 4} width={8} height={8} fill={fill(sample, color)} />
                ) : (
                  <circle cx={x} cy={cy} r={4} fill={fill(sample, color)} />
                )}
                </g>
                {named.has(sample.card_uid) && (
                  // On the side with room, so a name in the last column stays in the plot.
                  <text
                    x={x > geometry.x1 - RING_LABEL_WIDTH ? x - 11 : x + 11}
                    y={cy}
                    dy="0.32em"
                    textAnchor={x > geometry.x1 - RING_LABEL_WIDTH ? "end" : "start"}
                    className="fill-fg text-xs"
                  >
                    {shorten(cards.get(sample.card_uid)?.title ?? sample.card_uid, RING_LABEL_CHARS)}
                  </text>
                )}
              </g>
              );
            })}
          </>
        );
      }}
      hits={(geometry) =>
        placeOnce(geometry).map(({ sample, x, y }) => (
          <ChartPointHit
            key={sample.card_uid}
            x={x}
            y={y}
            tabbable={sample.card_uid === tabStop}
            markId={sample.card_uid}
            onFocus={() => setActiveUid(sample.card_uid)}
            onKeyDown={move(sample.card_uid)}
            color={markColor(sample, ageMarkColor(sample, zones))}
            label={ageMarkLabel(sample, cards.get(sample.card_uid)?.title ?? sample.card_uid, zones)}
            onSelect={() => onSelect(sample)}
          />
        ))
      }
    />
    <WipAgeLegend tiers={tiers} blocked={data.samples.some((sample) => sample.is_blocked)} />
    </>
  );
}

