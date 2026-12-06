import { useEffect, useRef, useState } from "react";
import type { CardChildrenRollup as Rollup, CardChildrenRollupVisible, CardDensity } from "../../types";
import { ROLLUP_SEGMENT_MAX, SEGMENT_CLASS, movementLine, neededNow, plannedPrefix, rollupSentence, rollupWarnings, type SegmentState, type Tone } from "./childrenRollup";
import { useSharedMinuteClock } from "../../hooks/useSharedMinuteClock";
import { todayInTimezone } from "../../utils/date";
import { instanceTimezone } from "../../utils/instanceTimezone";

/**
 * Same footprint as the real footer at each density so a card never jumps (#2210):
 * comfortable draws two rows, standard and dense one. Announced once.
 */
export function CardChildrenRollupSkeleton({ density = "comfortable" }: { density?: CardDensity }) {
  return (
    <div role="status" aria-busy="true" data-testid="card-children-rollup-loading" className="mt-1.5 pt-1.5 border-t border-line">
      <span className="sr-only">Loading children</span>
      <div aria-hidden="true" className="flex items-center gap-1.5 h-4">
        <span className="h-3 w-3 rounded-sm bg-surface-hover animate-pulse motion-reduce:animate-none" />
        <span className="h-2.5 w-14 rounded bg-surface-hover animate-pulse motion-reduce:animate-none" />
        <span className="h-1.5 flex-1 rounded-sm bg-surface-hover animate-pulse motion-reduce:animate-none" />
      </div>
      {density === "comfortable" && (
        <div aria-hidden="true" className="mt-0.5 flex items-center h-4">
          <span className="h-2.5 w-32 rounded bg-surface-hover animate-pulse motion-reduce:animate-none" />
        </div>
      )}
    </div>
  );
}

const StackGlyph = () => (
  <svg data-testid="rollup-stack-glyph" aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="shrink-0">
    <rect x="5" y="2" width="9" height="9" rx="1.5" />
    <path d="M2 5v7.5A1.5 1.5 0 0 0 3.5 14H11" />
  </svg>
);
const CheckGlyph = () => (
  <svg data-testid="rollup-check-glyph" aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" className="shrink-0">
    <path d="M3 8.5l3.2 3L13 4.5" />
  </svg>
);
const BlockedGlyph = () => (
  <svg data-testid="rollup-blocked-glyph" aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" className="shrink-0">
    <circle cx="8" cy="8" r="7" fill="currentColor" />
    <path d="M4.5 8h7" stroke="rgb(var(--surface))" strokeWidth="2" />
  </svg>
);
const ClockGlyph = () => (
  <svg data-testid="rollup-clock-glyph" aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" className="shrink-0">
    <circle cx="8" cy="8" r="6.5" />
    <path d="M8 4.5V8l2.5 1.5" />
  </svg>
);

// The live-change ring sits outside the segment, past a 1px surface-colored offset, so it is
// measured against the card and never against the segment's own fill: an inset ring on Doing was
// the fill's own color (1:1) and on Done 1.04:1 light (#2210). `relative z-10` keeps a later
// sibling from painting over it; the meter is not `overflow-hidden`, which would clip it.
const RING_CLASS = "relative z-10 ring-2 ring-info ring-offset-1 ring-offset-surface";

/** Segments in board order: planned and to do (first column), blocked, doing, done. */
function segments(r: CardChildrenRollupVisible): SegmentState[] {
  return [
    ...Array<SegmentState>(r.planned ?? 0).fill("planned"),
    ...Array<SegmentState>(r.todo).fill("todo"),
    ...Array<SegmentState>(r.blocked).fill("blocked"),
    ...Array<SegmentState>(r.doing).fill("doing"),
    ...Array<SegmentState>(r.done).fill("done"),
  ];
}

const TONE_CLASS: Record<Tone, string> = {
  neutral: "text-fg-tertiary",
  warning: "text-warning-on-tint",
  success: "text-success",
};

interface Props {
  rollup: Rollup;
  density: CardDensity;
  /** The board's stale threshold: no child move for this many days reads "Work idle" (#2210). */
  stalenessDays: number;
  /** Injected for tests; defaults to the clock. */
  now?: number;
  /** Today as YYYY-MM-DD, for the planned-date warning; injected for tests, else the instance timezone's today. */
  today?: string;
}

/**
 * The parent card's child-progress footer (#2210, canvas v24 artboards 1 and 8 § 4).
 *
 * Renders only when the card carries `children_rollup`, which the server sends
 * only on a parent-tier board's per-viewer reads, so a plain board and a share
 * link draw nothing. The footer is one `role="group"` with the whole sentence
 * as its name; the visible rows are `aria-hidden`.
 */
export default function CardChildrenRollup({ rollup, density, stalenessDays, now, today }: Props) {
  // One shared ticker re-renders the footer each minute so "moved N ago" and
  // "idle" never go stale; an injected `now` (tests) wins.
  const ticked = useSharedMinuteClock();
  const clock = now ?? ticked;
  const visible = rollup.visible ? rollup : null;
  // #2551: the movement line describes only work needed now; planned children are their own count.
  const planned = visible?.planned ?? 0;
  const current = visible ? neededNow(visible) : null;
  const movement = current && current.total > 0 ? movementLine(current, stalenessDays, clock) : null;
  const warnings = visible && visible.total > 0
    ? rollupWarnings(visible, today ?? todayInTimezone(instanceTimezone(), new Date(clock)))
    : [];
  const sentence = rollupSentence(rollup, movement, warnings);

  // Live update (#2210): ring only the segments that gained a child for 2s and
  // announce politely when the counts change after the first render. Under
  // reduced motion the ring has no transition, so it simply appears and drops.
  const counts: Record<SegmentState, number> = visible
    ? { planned, todo: visible.todo, blocked: visible.blocked, doing: visible.doing, done: visible.done }
    : { planned: 0, todo: 0, blocked: 0, doing: 0, done: 0 };
  const key = visible ? `${counts.done}/${counts.doing}/${counts.todo}/${counts.blocked}/${counts.planned}` : `h${rollup.total}`;
  const prevKey = useRef(key);
  const prevCounts = useRef(counts);
  // Per state, how many segments existed before the change: segments past that
  // index are the changed ones. null while nothing is ringed.
  const [ringFrom, setRingFrom] = useState<Record<SegmentState, number> | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // The announcement is read through a ref so the effect depends on the
  // counts alone: a refetch with the same counts (a new object) must not
  // cancel the 2s timer and leave the ring on (ux-review, #2210).
  const spokenRef = useRef("");
  spokenRef.current = visible ? `Children: ${visible.done} of ${visible.total} done` : sentence;
  const countsRef = useRef(counts);
  countsRef.current = counts;
  useEffect(() => {
    if (prevKey.current === key) return;
    prevKey.current = key;
    setRingFrom(prevCounts.current);
    prevCounts.current = countsRef.current;
    setAnnouncement(spokenRef.current);
    const t = window.setTimeout(() => setRingFrom(null), 2000);
    return () => window.clearTimeout(t);
  }, [key]);
  const isChanged = (s: SegmentState, indexInState: number) => ringFrom !== null && indexInState >= ringFrom[s] && counts[s] > ringFrom[s];

  const live = <span className="sr-only" aria-live="polite" data-testid="rollup-live">{announcement}</span>;

  if (!visible || visible.total === 0) {
    return (
      <div role="group" aria-label={sentence} data-testid="card-children-rollup" className="mt-1.5 pt-1.5 border-t border-line">
        <p aria-hidden="true" className="text-xs text-fg-tertiary truncate">
          {visible ? "No children" : `${rollup.total} ${rollup.total === 1 ? "child" : "children"} on a board you can't open`}
        </p>
        {live}
      </div>
    );
  }

  const allDone = visible.done === visible.total;
  const allBlocked = visible.blocked === visible.total;
  const bare = density !== "comfortable";
  const blockedNode = visible.blocked > 0 && (
    <span data-testid="rollup-blocked" className="inline-flex items-center gap-0.5 text-xs font-semibold text-danger-on-tint shrink-0">
      <BlockedGlyph />
      {allBlocked ? "All blocked" : bare ? visible.blocked : `${visible.blocked} blocked`}
    </span>
  );
  const segs = segments(visible);
  const seen: Record<SegmentState, number> = { planned: 0, todo: 0, blocked: 0, doing: 0, done: 0 };
  const indexInState = segs.map((s) => seen[s]++);
  const bar = density === "dense" ? null : segs.length > ROLLUP_SEGMENT_MAX ? (
    <span data-testid="rollup-meter" className={`flex h-1.5 flex-1 min-w-[2rem] rounded-sm border border-fg-tertiary`}>
      {(["planned", "todo", "blocked", "doing", "done"] as const).map((s) => {
        const n = counts[s];
        return n > 0 ? <span key={s} data-segment-group={s} data-ringed={isChanged(s, n - 1) ? "true" : undefined} className={`${SEGMENT_CLASS[s]}${isChanged(s, n - 1) ? ` ${RING_CLASS}` : ""}`} style={{ width: `${(n / visible.total) * 100}%` }} /> : null;
      })}
    </span>
  ) : (
    // Canvas shape (design ruling, #2551): each segment is flex:1, 6px tall, with 2px gaps, so the bar
    // fills the row. Trade-off recorded: the 2s live ring reaches 3px past a segment (1px offset + 2px
    // ring), so with a 2px gap it briefly overlaps a neighbor's outline by 1px; it sits above it (z-10).
    <span data-testid="rollup-segments" className={`flex flex-1 min-w-0 gap-0.5 rounded-sm`}>
      {segs.map((s, i) => {
        const ringed = isChanged(s, indexInState[i]);
        return <span key={i} data-segment={s} data-ringed={ringed ? "true" : undefined} className={`h-1.5 flex-1 min-w-0 rounded-[1px] ${SEGMENT_CLASS[s]}${ringed ? ` ${RING_CLASS}` : ""}`} />;
      })}
    </span>
  );
  // Standard keeps row 1 only; "Work idle" still shows there when nothing is blocked.
  const idleTrailing = density === "standard" && !blockedNode && movement?.idle;

  return (
    <div role="group" aria-label={sentence} data-testid="card-children-rollup" className="mt-1.5 pt-1.5 border-t border-line">
      <div aria-hidden="true" className="flex items-center gap-1.5 min-w-0">
        <span className={allDone ? "text-success" : "text-fg-secondary"}>{allDone ? <CheckGlyph /> : <StackGlyph />}</span>
        <span className="text-xs text-fg-secondary shrink-0 tabular-nums">
          {density === "dense" ? `${visible.done}/${visible.total}` : `${visible.done}/${visible.total} done`}
        </span>
        {bar}
        {blockedNode}
        {idleTrailing && movement && (
          <span className={`inline-flex items-center gap-0.5 text-xs shrink-0 ${TONE_CLASS.warning}`}><ClockGlyph />{movement.text}</span>
        )}
      </div>
      {density === "comfortable" && warnings.length > 0 ? (
        // #2551: a warning replaces the movement line; warning text with no glyph.
        <p aria-hidden="true" data-testid="rollup-warning" className={`mt-0.5 text-xs truncate ${TONE_CLASS.warning}`}>
          {warnings.map((w) => w.text).join(" · ")}
        </p>
      ) : density === "comfortable" && planned > 0 ? (
        <p aria-hidden="true" data-testid="rollup-movement" className={`mt-0.5 flex items-center gap-1 text-xs truncate ${movement?.idle ? TONE_CLASS.warning : TONE_CLASS.neutral}`}>
          {movement?.idle && <ClockGlyph />}
          {plannedPrefix(planned, movement)}
        </p>
      ) : density === "comfortable" && movement && (
        <p aria-hidden="true" data-testid="rollup-movement" className={`mt-0.5 flex items-center gap-1 text-xs truncate ${TONE_CLASS[movement.tone]}`}>
          {movement.idle && <ClockGlyph />}
          {movement.text}
        </p>
      )}
      {live}
    </div>
  );
}

/**
 * The child rollup as a footer count (#2892 slot 5, #2906): the stack glyph and `done/total`, plus
 * the blocked glyph and count when any child is blocked. The whole sentence is the group's name and
 * its tooltip; the bar, the movement line and the warnings are in the read-only summary, which
 * renders the full `CardChildrenRollup`. Hidden when the card has no children (a count that hides at
 * zero, like the checklist). Changes after the first render are announced politely.
 */
export function CardChildrenCount({ rollup, stalenessDays, now, today }: Omit<Props, "density">) {
  const ticked = useSharedMinuteClock();
  const clock = now ?? ticked;
  const visible = rollup.visible ? rollup : null;
  const current = visible ? neededNow(visible) : null;
  const movement = current && current.total > 0 ? movementLine(current, stalenessDays, clock) : null;
  const warnings = visible && visible.total > 0
    ? rollupWarnings(visible, today ?? todayInTimezone(instanceTimezone(), new Date(clock)))
    : [];
  const sentence = rollupSentence(rollup, movement, warnings);
  const key = visible ? `${visible.done}/${visible.total}/${visible.blocked}` : `h${rollup.total}`;
  const prevKey = useRef(key);
  const [announcement, setAnnouncement] = useState("");
  const spokenRef = useRef("");
  spokenRef.current = visible ? `Children: ${visible.done} of ${visible.total} done` : sentence;
  useEffect(() => {
    if (prevKey.current === key) return;
    prevKey.current = key;
    setAnnouncement(spokenRef.current);
  }, [key]);
  if (visible ? visible.total === 0 : rollup.total === 0) return null;
  const allDone = !!visible && visible.done === visible.total;
  return (
    <span role="group" aria-label={sentence} title={sentence} data-testid="card-children-count" className="inline-flex items-center gap-0.5 text-xs text-fg-tertiary shrink-0 tabular-nums">
      <span aria-hidden="true" className={`inline-flex items-center gap-0.5 ${allDone ? "text-success" : ""}`}>
        {allDone ? <CheckGlyph /> : <StackGlyph />}
        {visible ? `${visible.done}/${visible.total}` : rollup.total}
      </span>
      {visible && visible.blocked > 0 && (
        <span aria-hidden="true" data-testid="card-children-count-blocked" className="inline-flex items-center gap-0.5 font-semibold text-danger-on-tint">
          <BlockedGlyph />
          {visible.blocked}
        </span>
      )}
      <span className="sr-only" aria-live="polite" data-testid="card-children-count-live">{announcement}</span>
    </span>
  );
}

/** The footer count's loading placeholder: the same footprint, announced once. */
export function CardChildrenCountSkeleton() {
  return (
    <span role="status" aria-busy="true" data-testid="card-children-count-loading" className="inline-flex items-center gap-0.5 shrink-0">
      <span className="sr-only">Loading children</span>
      <span aria-hidden="true" className="h-3 w-3 rounded-sm bg-surface-hover animate-pulse motion-reduce:animate-none" />
      <span aria-hidden="true" className="h-2.5 w-6 rounded bg-surface-hover animate-pulse motion-reduce:animate-none" />
    </span>
  );
}

