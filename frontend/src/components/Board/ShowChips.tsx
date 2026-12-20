import CommitmentGlyph from "./CommitmentGlyph";
import Tooltip from "../Common/Tooltip";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { SHOW_CHIP_LABEL, TOOLBAR_SHOW_CHIP_ORDER, boardCountText, showChipAnnouncement, showChipList, toggleShowChip, type ShowChipActive, type ShowChipFilter, type ShowChipKey } from "../../utils/showChips";

/** #2913 AC-12: the label and count are unchanged; the meaning is per column. In a Tooltip, not `title`, so keyboard and touch focus reach it. */
const STALE_CHIP_TOOLTIP = "Past their own column's threshold. Columns that never go stale, and done columns, never count.";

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
