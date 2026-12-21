import { useRef } from "react";
import { useCoarsePointer } from "../../hooks/useCoarsePointer";
import { useRowDropPlan } from "../../hooks/useRowDropPlan";
import { MOUSE_ORDER, TOUCH_ORDER, type RowDropId } from "./rowDrop";

/**
 * #3317: the Compact card's one line. Slots, left to right: signal glyph · title · signal word · Reassign ·
 * value 1 · value 2 · `+N` · owner. The glyph, the title (to its floor), `⇄` and the owner never drop; the rest drop
 * whole in the order in `rowDrop.ts` (mouse and touch differ). Every visible item is `aria-hidden` and carries its
 * words as an sr-only twin in DOM order, title first, so a screen reader hears the same card at every width.
 *
 * A dropped item is moved after a full-width line break (`order`), onto the row's clipped second line: still in the
 * DOM, still measurable. The clip is only the safety net; the plan keeps everything on line one.
 */

export interface CompactSignal {
  glyph: React.ReactNode;
  /** The short word after the title ("Overdue", "Due soon", "3d", "41d"); empty for none. */
  word: string;
  toneClass: string;
  /** The signal in full, for the accessible name ("Overdue Dec 12", "Stale: 41 days in Proposal"). */
  sr: string;
}

export interface CompactValue {
  key: string;
  node: React.ReactNode;
  /** The text `node` draws ("$120k", "Commit", "Mar 4", a label's name): a change re-measures the row. */
  drawn: string;
  /** "Deal value: $120,000". */
  sr: string;
}

export interface CardCompactRowProps {
  title: string;
  untitled: boolean;
  archived: boolean;
  dense: boolean;
  /** Padding that reserves the selection box and the coarse ⋯ (`selectionPad` in CardItem). */
  selectionPad: string;
  signal: CompactSignal | null;
  /** Secondary signals in words ("Also overdue"). */
  alsoSr: string;
  reassign: { reason: string; title: string; sr: string; toneClass: string; word: string; short: string } | null;
  /** At most two drawn values (value 1, value 2). */
  values: CompactValue[];
  /** What `+N` always stands for (beyond value 2, or never drawn), in full. */
  extras: string[];
  extrasCount: number;
  /** Signals on the card (overdue, due soon, stale, blocked, needs reassignment): at most one keeps two values from 320 px (fine pointer). */
  signalCount: number;
  owner: React.ReactNode;
  /** The drag source (#3317 state matrix): a dashed slot that shows only the title; the overlay copy carries the rest. */
  dragSource?: boolean;
}

// The title's floor yields to what never drops (#3317, owner decision 6): the owner and its gap (1.5rem), the
// signal glyph and its gap (1.125rem), the short `⇄` (about 21 px with its border) and its gap (1.75rem). `cqw` is the row's own container.
// Literal strings so Tailwind generates each one.
const TITLE_FLOOR: Record<"std" | "dense", Record<"none" | "glyph" | "reassign" | "both", string>> = {
  std: {
    none: "min-w-[min(7.5rem,calc(100cqw-1.5rem))]",
    glyph: "min-w-[min(7.5rem,calc(100cqw-2.625rem))]",
    reassign: "min-w-[min(7.5rem,calc(100cqw-3.25rem))]",
    both: "min-w-[min(7.5rem,calc(100cqw-4.375rem))]",
  },
  dense: {
    none: "min-w-[min(6.5rem,calc(100cqw-1.5rem))]",
    glyph: "min-w-[min(6.5rem,calc(100cqw-2.625rem))]",
    reassign: "min-w-[min(6.5rem,calc(100cqw-3.25rem))]",
    both: "min-w-[min(6.5rem,calc(100cqw-4.375rem))]",
  },
};
const ITEM = "shrink-0 whitespace-nowrap";
// After the line break: dropped items sit on the clipped second line.
const DROPPED = "order-[10]";
const GAP_PX = 6;

export default function CardCompactRow({ title, untitled, archived, dense, selectionPad, signal, alsoSr, reassign, values, extras, extrasCount, signalCount, owner, dragSource = false }: CardCompactRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const coarse = useCoarsePointer();
  const [v1, v2] = values;
  const hasMore = values.length + extrasCount > 0;
  const plan = useRowDropPlan(rowRef, {
    enabled: true,
    order: coarse ? TOUCH_ORDER : MOUSE_ORDER,
    titleFloorPx: dense ? 104 : 120,
    gapPx: GAP_PX,
    alwaysHidden: extrasCount,
    signalCount,
    // Everything that sets a width on the line, by its drawn text, not only its key: an edited value ("Commit" ->
    // "Best case"), a renamed label or a new Reassign reason re-renders the card, and must re-measure it, or a row
    // planned near its title floor pushes the owner onto the clipped line until the next resize (#3316 via an edit).
    // Text that is unchanged re-measures nothing, so a re-render that draws the same row commits nothing more.
    signature: [
      title, signal ? 1 : 0, signal?.glyph ? 1 : 0, signal?.word ?? "", reassign ? `${reassign.short} ${reassign.word}` : "",
      ...values.map((v) => `${v.key}=${v.drawn}`), extrasCount, signalCount, dense ? 1 : 0, selectionPad,
    ].join("|"),
  });
  // Before the first plan (and in jsdom, where nothing is laid out): draw everything, Reassign in its word form.
  const shown = (id: RowDropId) => (plan ? plan.shown.includes(id) : id !== "more" || extrasCount > 0);
  const short = plan?.short ?? false;
  const hiddenCount = plan?.hiddenValueCount ?? extrasCount;
  const hiddenText = [
    ...values.filter((_v, i) => !shown(i === 0 ? "v1" : "v2")).map((v) => v.sr),
    ...extras,
  ].join(", ");
  const floorKey = signal && reassign ? "both" : signal ? "glyph" : reassign ? "reassign" : "none";
  const valueNode = (v: CompactValue | undefined, id: "v1" | "v2") => v && (
    <span key={v.key} data-drop-id={id} data-testid={`card-compact-${id}`} aria-hidden="true" className={`${ITEM} inline-flex items-center${shown(id) ? "" : ` ${DROPPED}`}`}>{v.node}</span>
  );
  return (
    <div
      ref={rowRef}
      data-testid="card-compact-row"
      className={`flex flex-wrap items-center content-start gap-x-1.5 gap-y-10 overflow-hidden ${dense ? "h-[18px]" : "h-5"} [container-type:inline-size]${selectionPad}${dragSource ? " [&>:not(p)]:invisible" : ""}`}
      data-drag-source={dragSource ? "" : undefined}
    >
      {signal?.glyph && (
        <span data-drop-fixed="" data-testid="card-compact-signal-glyph" aria-hidden="true" className={`${ITEM} inline-flex items-center ${signal.toneClass}`}>{signal.glyph}</span>
      )}
      <p
        title={title}
        data-testid="card-compact-title"
        className={`flex-1 truncate ${TITLE_FLOOR[dense ? "dense" : "std"][floorKey]} ${dense ? "text-xs leading-4" : "text-sm leading-5"} ${untitled ? "font-normal text-fg-tertiary" : `font-semibold ${archived ? "text-fg-secondary" : "text-fg"}`}`}
      >
        {title}
      </p>
      {archived && <span className="sr-only">, Archived</span>}
      {signal?.word && (
        <span data-drop-id="signalWord" data-testid="card-compact-signal-word" aria-hidden="true" className={`${ITEM} text-xs font-semibold ${signal.toneClass}${shown("signalWord") ? "" : ` ${DROPPED}`}`}>{signal.word}</span>
      )}
      {signal && <span className="sr-only">{`, ${signal.sr}`}</span>}
      {alsoSr && <span className="sr-only">{`, ${alsoSr}`}</span>}
      {reassign && (
        <>
          <span
            data-drop-id="reassign"
            data-testid="card-needs-reassignment"
            data-reason={reassign.reason}
            aria-hidden="true"
            title={reassign.title}
            className={`${ITEM} rounded border border-current px-1 text-xs font-semibold leading-tight ${reassign.toneClass}${short ? ` ${DROPPED}` : ""}`}
          >
            {`${reassign.short} ${reassign.word}`}
          </span>
          <span
            data-drop-id="reassign-short"
            data-testid="card-reassign-short-form"
            aria-hidden="true"
            title={reassign.title}
            className={`${ITEM} rounded border border-current px-1 text-xs font-semibold leading-tight ${reassign.toneClass}${short ? "" : ` ${DROPPED}`}`}
          >
            {reassign.short}
          </span>
          <span className="sr-only">{`, ${reassign.sr}`}</span>
        </>
      )}
      {valueNode(v1, "v1")}
      {v1 && <span className="sr-only">{`, ${v1.sr}`}</span>}
      {valueNode(v2, "v2")}
      {v2 && <span className="sr-only">{`, ${v2.sr}`}</span>}
      {hasMore && (
        <span
          data-drop-id="more"
          data-testid="card-compact-more"
          aria-hidden="true"
          title={hiddenText || undefined}
          className={`${ITEM} text-xs font-medium text-fg-tertiary${shown("more") && hiddenCount > 0 ? "" : ` ${DROPPED}`}`}
        >
          {`+${Math.max(1, hiddenCount)}`}
        </span>
      )}
      {extras.length > 0 && <span className="sr-only">{`, ${extras.join(", ")}`}</span>}
      {owner}
      {/* The line break: everything ordered after it is on the clipped second line. */}
      <span aria-hidden="true" className="order-[9] basis-full h-0" />
    </div>
  );
}
