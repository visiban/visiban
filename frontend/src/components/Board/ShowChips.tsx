import CommitmentGlyph from "./CommitmentGlyph";
import Tooltip from "../Common/Tooltip";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLiveAnnouncer, laneStateMessage } from "../../hooks/useLiveAnnouncer";
import { STATUS_SQUARE_CLASS, type CardBoardStatus } from "../../constants/laneStatus";
import { SHOW_CHIP_LABEL, SHOW_CHIP_ORDER, TOOLBAR_SHOW_CHIP_ORDER, boardCountText, showChipAnnouncement, showChipList, showChipWords, toggleShowChip, type ShowChipActive, type ShowChipFilter, type ShowChipKey } from "../../utils/showChips";

/** #2913 AC-12: the label and count are unchanged; the meaning is per column. In a Tooltip, not `title`, so keyboard and touch focus reach it. */
const STALE_CHIP_TOOLTIP = "Past the stale threshold of the card's column";

/**
 * Swatches reuse the collapsed-lane square colors (#2271): the chips are the
 * legend for those squares. "Due soon" has no square of its own, so it takes the
 * neutral swatch; "All cards" shows the on-track primary tint.
 */
const SWATCH_STATUS: Record<ShowChipKey, CardBoardStatus | "neutral"> = {
  all: "ok",
  overdue: "overdue",
  stale: "stale",
  due_soon: "neutral",
};

interface Props {
  /** The chips that are on (#2934); a single key is still accepted. */
  active: ShowChipActive;
  counts: Record<ShowChipKey, number>;
  /** The chips that are on after the click: All cards clears them, any other chip toggles itself. */
  onChange: (next: ShowChipFilter[]) => void;
  columnCount: number;
  laneCount: number;
  cardCount: number;
  /** Lane state for the Collapse all lanes button (#2308). Omit `onToggleLanes` to hide it. */
  allLanesCollapsed?: boolean;
  onToggleLanes?: () => void;
  /** Phone width (#2277): one row that scrolls sideways inside itself, 44px targets. */
  phone?: boolean;
}

/**
 * The phone "Show" row above the lanes (#2272); desktop uses the toolbar pieces below (#2926). Several chips can be
 * on at once (#2934); All cards is on when none is, and clicking it turns them all off. An active chip is marked by weight and a border as well as fill, so the state
 * never rests on color alone (`aria-pressed` carries it for assistive tech).
 * Counts are for the whole board; the board totals sit at the right, followed
 * by the Collapse all / Expand all lanes button (#2308). The button drives the
 * same state as the View menu items; its label, not a pressed state, carries
 * what a click will do, so it is never announced as a toggle with a stale name.
 */
export default function ShowChips({ active, counts, onChange, columnCount, laneCount, cardCount, allLanesCollapsed = false, onToggleLanes, phone = false }: Props) {
  // Live-region message for the lane toggle (#2321). Set on click from the state the
  // click is leaving, so the announcement names the action just taken; the region is
  // always mounted so screen readers register it before the text changes.
  const { message: laneAnnouncement, announce } = useLiveAnnouncer();
  const toggleLanes = () => {
    announce(laneStateMessage(!allLanesCollapsed, laneCount));
    onToggleLanes?.();
  };
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const on = showChipList(active);
  const onCount = on.reduce((sum, k) => sum + (counts[k] ?? 0), 0);
  return (
    <div
      role="group"
      aria-label="Show"
      data-testid="show-chips"
      className={`px-3 py-1 bg-sunken shrink-0 flex items-center gap-2 ${phone ? "flex-nowrap overflow-x-auto" : "flex-wrap"}`}
    >
      <span className="text-xs text-fg-secondary" aria-hidden="true">Show</span>
      {SHOW_CHIP_ORDER.map((key) => {
        const pressed = key === "all" ? on.length === 0 : on.includes(key);
        const swatch = SWATCH_STATUS[key];
        const chip = (
          <button
            key={key}
            type="button"
            aria-pressed={pressed}
            data-show-chip={key}
            onClick={() => onChange(key === "all" ? [] : toggleShowChip(on, key))}
            className={`inline-flex items-center gap-1.5 rounded-full border transition-colors px-2.5 py-1 text-xs ${phone ? "min-h-11 shrink-0" : ""} focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
              pressed
                ? "border-info bg-primary/20 text-fg font-semibold"
                : "border-line bg-surface-hover text-fg-secondary font-normal hover:text-fg hover:border-line-strong"
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block w-2.5 h-2.5 rounded-sm shrink-0 ${swatch === "neutral" ? "bg-fg-tertiary" : STATUS_SQUARE_CLASS[swatch]}`}
            />
            <span>{SHOW_CHIP_LABEL[key]}</span>
            <span className="tabular-nums">{counts[key]}</span>
            <span className="sr-only">{counts[key] === 1 ? "card" : "cards"}</span>
          </button>
        );
        return key === "stale" ? <Tooltip key={key} content={STALE_CHIP_TOOLTIP}>{chip}</Tooltip> : chip;
      })}
      <div className="flex-1" />
      <span className="sr-only" role="status" data-testid="show-chip-status">
        {on.length === 0 ? "" : `Showing ${onCount} ${showChipWords(on)} ${onCount === 1 ? "card" : "cards"}`}
      </span>
      <span className="sr-only" role="status" aria-live="polite" data-testid="show-chip-lanes-status">{laneAnnouncement}</span>
      <span className={`text-xs text-fg-secondary ${phone ? "hidden" : ""}`} data-testid="board-totals">
        {plural(laneCount, "swimlane", "swimlanes")} · {plural(columnCount, "column", "columns")} · {plural(cardCount, "card", "cards")}
      </span>
      {onToggleLanes && laneCount > 0 && (
        <button
          type="button"
          data-testid="show-chips-toggle-lanes"
          onClick={toggleLanes}
          className={`inline-flex items-center ${phone ? "min-h-11" : "h-8"} px-3 text-sm rounded border border-line-strong text-fg hover:bg-surface-hover transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
        >
          {allLanesCollapsed ? "Expand all lanes" : "Collapse all lanes"}
        </button>
      )}
    </div>
  );
}

const toolbarFocusRing = "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

/**
 * #3123: each toolbar chip's glyph (design version 1797184853-a613): alert-circle in danger, hourglass in warning,
 * calendar in fg-tertiary. Shape plus word, so the chips never rely on color (WCAG 1.4.1).
 */
const CHIP_GLYPH: Record<Exclude<ShowChipKey, "all">, { color: string; path: ReactNode }> = {
  overdue: { color: "text-danger", path: <><circle cx="8" cy="8" r="6" /><path d="M8 4.75v3.75M8 11.1v.15" /></> },
  stale: { color: "text-warning", path: <path d="M4 2.5h8M4 13.5h8M5 2.5c0 3.5 6 3.5 6 5.5s-6 2-6 5.5M11 2.5c0 3.5-6 3.5-6 5.5s6 2 6 5.5" /> },
  due_soon: { color: "text-fg-tertiary", path: <><rect x="2.5" y="3.5" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11M5.5 2v3M10.5 2v3" /></> },
};

/**
 * The desktop toolbar's quick-filter chips (#2926, #3123): Overdue, Stale, Due soon in a group named
 * "Quick filters", no "All cards" chip and no visible caption. Each chip is a glyph, its word and its count, named
 * "Overdue, 4 cards"; a pressed chip adds a check. Multi-select (#2934): each chip toggles
 * itself and leaves the others on, so Overdue and Stale can be on together; focus stays on the
 * clicked chip. Counts are for the whole board.
 */
export function ToolbarShowChips({ active, counts, onChange, compact = false }: {
  active: ShowChipActive;
  counts: Record<ShowChipKey, number>;
  onChange: (next: ShowChipFilter[]) => void;
  /** #3123 give-way step 3: swatch and count only; the word stays as the accessible name and the tooltip. */
  compact?: boolean;
}) {
  const list = showChipList(active);
  return (
    <div role="group" aria-label="Quick filters" data-testid="show-chips" data-tour-step="quick-filters" className="flex items-center gap-1.5 shrink-0">
      {TOOLBAR_SHOW_CHIP_ORDER.map((key) => {
        const on = list.includes(key);
        const glyph = CHIP_GLYPH[key];
        const n = counts[key] ?? 0;
        const chip = (
          <button
            key={key}
            type="button"
            aria-pressed={on}
            data-show-chip={key}
            onClick={() => onChange(toggleShowChip(list, key))}
            className={`inline-flex items-center gap-1.5 rounded-full border transition-colors motion-reduce:transition-none px-2.5 h-8 [@media(pointer:coarse)]:min-h-11 text-xs shrink-0 ${toolbarFocusRing} ${
              on
                ? "border-info bg-primary/20 text-fg font-semibold"
                : "border-line bg-surface-hover text-fg-secondary font-normal hover:text-fg hover:border-line-strong"
            }`}
          >
            <svg aria-hidden="true" data-chip-glyph={key} className={`w-3.5 h-3.5 shrink-0 ${glyph.color}`} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">{glyph.path}</svg>
            {/* The name is the content, one sr-only span reading "Overdue, 4 cards"; the visible label and count are
                aria-hidden. Never an aria-label (axe label-content-name-mismatch), and never split sr-only pieces:
                Chrome pads an absolutely positioned span with spaces, so the name read "Overdue , 4 cards". */}
            <span aria-hidden="true" className={compact ? "sr-only" : undefined}>{SHOW_CHIP_LABEL[key]}</span>
            <span aria-hidden="true" className="tabular-nums">{n}</span>
            <span className="sr-only">{`${SHOW_CHIP_LABEL[key]}, ${n} ${n === 1 ? "card" : "cards"}`}</span>
            {/* The pressed state's non-color cue (#3123); aria-pressed carries it for assistive tech. */}
            {on && (
              <svg aria-hidden="true" data-testid={`show-chip-check-${key}`} className="w-3 h-3 shrink-0" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 8.5l3.5 3.5L13 4.5" />
              </svg>
            )}
          </button>
        );
        if (key === "stale") return <Tooltip key={key} content={compact ? `${SHOW_CHIP_LABEL[key]}. ${STALE_CHIP_TOOLTIP}` : STALE_CHIP_TOOLTIP}>{chip}</Tooltip>;
        return compact ? <Tooltip key={key} content={SHOW_CHIP_LABEL[key]}>{chip}</Tooltip> : chip;
      })}
    </div>
  );
}

/**
 * The toolbar's count text and Clear (#2926), see `boardCountText`. Clear resets the quick
 * filter only, never the Filters panel, and puts focus back on the first chip that was on (Clear
 * itself unmounts). The live region is always mounted and speaks only when the set of chips that
 * are on changes, never when the data does.
 */
/** " · N in progress" with the start-gate glyph before it (#2952). The glyph is aria-hidden, so a screen reader hears "N in progress". Plain text, not a button. */
export function InProgressSegment({ n }: { n: number }) {
  return (
    <span data-testid="board-in-progress" className="whitespace-nowrap">
      <span aria-hidden="true">{" · "}</span>
      <CommitmentGlyph size={12} className="inline-block align-[-1px] mr-1 text-primary dark:text-primary-emphasis" />
      {n} in progress
    </span>
  );
}

export function BoardCountStatus({ active, drawn, total, laneCount, inProgress = null, onClear, short = false, hideText = false }: {
  active: ShowChipActive;
  drawn?: number | null;
  total?: number | null;
  laneCount?: number | null;
  /** #2952: BoardView's `commitmentInProgress`; shown after the count on the unfiltered line only. */
  inProgress?: number | null;
  onClear: () => void;
  /** #3123 give-way step 1: the unfiltered line shortens to "29 cards"; the full text is its tooltip and accessible name. */
  short?: boolean;
  /** #3123 give-way step 5: the count text hides. Clear (the active-filter control) never gives way. */
  hideText?: boolean;
}) {
  const { text, clearable } = boardCountText({ active, drawn, total, lanes: laneCount });
  const fullText = !clearable && inProgress !== null && text ? `${text} · ${inProgress} in progress` : text;
  const shortened = short && !clearable && total != null;
  const [announcement, setAnnouncement] = useState("");
  // Compare the set as a string: a list prop is a new array on every render (#2934).
  const activeKey = showChipList(active).join(",");
  const lastActive = useRef(activeKey);
  useEffect(() => {
    if (lastActive.current === activeKey) return;
    lastActive.current = activeKey;
    setAnnouncement(showChipAnnouncement(active, drawn, total));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- announce on a chip change only, never on a data change
  }, [activeKey]);
  const clear = () => {
    const was = showChipList(active)[0];
    onClear();
    setTimeout(() => document.querySelector<HTMLElement>(`[data-show-chip="${was}"]`)?.focus(), 0);
  };
  return (
    <>
      {text && !hideText && (shortened ? (
        <Tooltip content={fullText}>
          <span data-testid="board-count" data-short="true" className="text-xs text-fg-secondary tabular-nums whitespace-nowrap">
            <span aria-hidden="true">{total} {total === 1 ? "card" : "cards"}</span>
            <span className="sr-only">{fullText}</span>
          </span>
        </Tooltip>
      ) : (
        <span data-testid="board-count" title={text} className="text-xs text-fg-secondary tabular-nums truncate max-w-[11rem]">{text}</span>
      ))}
      {text && !hideText && !shortened && !clearable && inProgress !== null && (
        <span className="text-xs text-fg-secondary tabular-nums shrink-0" data-testid="board-count-in-progress"><InProgressSegment n={inProgress} /></span>
      )}
      {text && !hideText && clearable && <span aria-hidden="true" className="text-xs text-fg-tertiary">·</span>}
      {clearable && (
        <button
          type="button"
          data-testid="show-chips-clear"
          aria-label={total == null ? "Clear quick filters" : `Clear quick filters, show all ${total} ${total === 1 ? "card" : "cards"}`}
          onClick={clear}
          className={`text-xs font-medium text-info-on-tint hover:underline rounded px-1.5 min-h-6 [@media(pointer:coarse)]:min-h-11 shrink-0 ${toolbarFocusRing}`}
        >
          Clear
        </button>
      )}
      <span className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="show-chip-status">{announcement}</span>
    </>
  );
}

/**
 * The toolbar's Collapse all / Expand all lanes button (#2308, moved into the toolbar by
 * #2926). Borderless; the visible label says what a click does, " lanes" is for screen
 * readers. The live region is always mounted so the result is announced.
 */
export function CollapseAllLanesButton({ allLanesCollapsed, laneCount, onToggle }: { allLanesCollapsed: boolean; laneCount: number; onToggle: () => void }) {
  const { message, announce } = useLiveAnnouncer();
  return (
    <>
      {laneCount > 0 && (
        <button
          type="button"
          data-testid="show-chips-toggle-lanes"
          onClick={() => { announce(laneStateMessage(!allLanesCollapsed, laneCount)); onToggle(); }}
          className={`inline-flex items-center h-8 [@media(pointer:coarse)]:min-h-11 px-2.5 text-sm rounded text-fg-secondary hover:text-fg hover:bg-surface-hover transition motion-reduce:transition-none shrink-0 ${toolbarFocusRing}`}
        >
          {allLanesCollapsed ? "Expand all" : "Collapse all"}<span className="sr-only"> lanes</span>
        </button>
      )}
      <span className="sr-only" role="status" aria-live="polite" data-testid="show-chip-lanes-status">{message}</span>
    </>
  );
}
