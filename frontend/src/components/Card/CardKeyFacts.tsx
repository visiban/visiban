import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { KeyFact, KeyFactTarget } from "../../utils/cardKeyFacts";
import Avatar from "../Common/Avatar";
import ThresholdMark from "./ThresholdMark";
import { CheckIcon, WarningIcon } from "../Common/StatusIcons";
import { ChevronDownIcon } from "../Layout/shellIcons";

interface Props {
  facts: KeyFact[];
  /** Jump to the fact's field. Never gated on edit rights: navigation is reading. */
  onJump: (target: KeyFactTarget, opener?: HTMLElement) => void;
  /** Facts that do nothing when activated (a viewer cannot open Move) render as plain text. */
  inertTargets?: readonly KeyFactTarget[];
  /** Lines the row may use before collapsing into +N. Default 2; 1 on a short window (design 1.2). */
  maxLines?: number;
  /** #3198: the Review ▾ button, first in the row and never collapsed into +N. */
  leading?: ReactNode;
  /** #2905: an editor's empty-fact button that does more than jump (Assign to me, Set weight). */
  onEmptyAction?: (action: NonNullable<KeyFact["empty"]>, opener: HTMLElement) => void;
  /** #2905: the Set weight hint is open, for `aria-expanded` on that button. */
  weightPromptOpen?: boolean;
  /**
   * #2905 phone: one 48px row per fact instead of a wrapping chip row. Nothing is collapsed into +N
   * (the list scrolls with the card in the sheet's body), so the measuring below is skipped.
   */
  rows?: boolean;
}

const LINE_GAP = 8;

/** Distinct line index (0-based) of each element, from its offsetTop. */
function lineIndexes(els: HTMLElement[]): number[] {
  // Chips differ in height (the assignee's avatar makes it 1px taller), and
  // items-center then offsets their tops by a pixel or two. Only a jump of at
  // least half a chip is a new line.
  const sorted = [...new Set(els.map((el) => el.offsetTop))].sort((a, b) => a - b);
  const starts: number[] = [];
  for (const top of sorted) if (starts.length === 0 || top - starts[starts.length - 1] >= LINE_GAP) starts.push(top);
  return els.map((el) => {
    let idx = 0;
    starts.forEach((s, i) => { if (el.offsetTop >= s) idx = i; });
    return idx;
  });
}

/**
 * The key-facts row (#1916): one `<ul aria-label="Key facts">` of buttons under
 * the title. It wraps to at most `maxLines` (two) lines; whatever does not fit collapses
 * into a trailing `+N` button that expands the row in place. The overflow is
 * measured, not guessed: all facts render once, the first two lines' worth stay
 * visible, and the +N button is checked to sit on line two or earlier.
 */
export default function CardKeyFacts({ facts, onJump, inertTargets = [], maxLines = 2, leading, onEmptyAction, weightPromptOpen = false, rows = false }: Props) {
  const listRef = useRef<HTMLUListElement>(null);
  const [expanded, setExpanded] = useState(false);
  // null = unconstrained (measuring); a number = how many facts stay visible.
  const [visibleCount, setVisibleCount] = useState<number | null>(null);
  const signature = facts.map((f) => `${f.key}:${f.text}`).join("|");

  // A changed fact list re-measures from scratch (and, being new content,
  // collapses again so a long row never stays expanded across card swaps).
  const lastSignature = useRef(signature);
  useLayoutEffect(() => {
    if (lastSignature.current === signature) return;
    lastSignature.current = signature;
    setExpanded(false);
    setVisibleCount(null);
  }, [signature]);

  // A changed line budget (the window got short or tall) re-measures too.
  const lastMaxLines = useRef(maxLines);
  useLayoutEffect(() => {
    if (lastMaxLines.current === maxLines) return;
    lastMaxLines.current = maxLines;
    setExpanded(false);
    setVisibleCount(null);
  }, [maxLines]);

  // Re-measure when the width changes (dock toggle, window resize).
  useLayoutEffect(() => {
    const ul = listRef.current;
    if (!ul || typeof ResizeObserver === "undefined") return;
    let width = ul.clientWidth;
    const observer = new ResizeObserver(() => {
      if (ul.clientWidth === width) return;
      width = ul.clientWidth;
      setExpanded(false);
      setVisibleCount(null);
    });
    observer.observe(ul);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const ul = listRef.current;
    if (!ul || expanded || rows) return;
    // The leading Review button is measured too (it shares the wrapping row), but is never collapsed.
    const leadEl = ul.querySelector<HTMLElement>("[data-fact-leading]");
    const items = [...ul.querySelectorAll<HTMLElement>("[data-fact-index]")];
    const lead = leadEl ? [leadEl] : [];
    if (visibleCount === null) {
      const lines = lineIndexes([...lead, ...items]).slice(lead.length);
      const fit = lines.filter((l) => l < maxLines).length;
      // Everything fits: no +N. Otherwise start from what fits and let the
      // decrement pass below make room for +N only when it does not fit.
      if (fit < items.length) setVisibleCount(Math.max(1, fit));
      return;
    }
    const more = ul.querySelector<HTMLElement>("[data-fact-more]");
    if (!more) return;
    const lines = lineIndexes([...lead, ...items.filter((el) => !el.hidden), more]);
    if (lines[lines.length - 1] >= maxLines && visibleCount > 1) setVisibleCount(visibleCount - 1);
  }, [visibleCount, expanded, signature, maxLines, rows]);

  if (facts.length === 0 && !leading) return null;

  const hiddenCount = !expanded && visibleCount !== null ? Math.max(0, facts.length - visibleCount) : 0;
  const canCollapse = expanded && visibleCount !== null && visibleCount < facts.length;

  return (
    <ul ref={listRef} aria-label="Key facts" data-testid="card-key-facts" className={rows ? "flex flex-col gap-1.5 px-3 pb-3 pt-2 border-b border-line" : "flex flex-wrap items-center gap-1.5 px-5 pb-3 pt-2 border-b border-line phone-land:border-b-0 phone-land:pl-2 phone-land:py-1"}>
      {leading && <li data-fact-leading="">{leading}</li>}
      {facts.map((fact, i) => {
        const hidden = !expanded && visibleCount !== null && i >= visibleCount;
        const inert = inertTargets.includes(fact.target);
        const toneClass = fact.tone === "danger" ? "text-danger-on-tint" : fact.tone === "warning" ? "text-warning-on-tint" : fact.tone === "success" ? "text-success-on-tint" : fact.tone === "quiet" ? "text-fg-muted" : "text-fg-secondary";
        const body = (
          <>
            {fact.avatarUser && <Avatar user={fact.avatarUser} size="xs" />}
            {fact.glyph && <span aria-hidden="true">{fact.glyph}</span>}
            {fact.icon === "warning" && <WarningIcon size={12} />}
            {fact.icon === "check" && <CheckIcon size={12} />}
            {fact.icon === "chevron-right" && <ChevronDownIcon className="w-3 h-3 -rotate-90" />}
            {fact.threshold && <ThresholdMark level={fact.threshold.level} direction={fact.threshold.direction} />}
            <span className={`truncate ${fact.threshold ? "font-semibold text-fg" : ""}`}>{fact.text}</span>
          </>
        );
        // Phone rows (#2905): full width, 48px, text-sm. Chips stay the dense 24px family everywhere else.
        const chip = `${rows ? "flex w-full min-h-12 gap-2 px-3 text-sm" : "inline-flex gap-1 max-w-[14rem] min-h-6 max-sm:min-h-11 max-sm:min-w-11 phone-land:min-h-11 phone-land:min-w-11 px-1.5 text-xs"} items-center border border-line rounded py-0.5 ${toneClass} ${fact.empty ? "border-dashed" : ""}`;
        return (
          <li key={fact.key} data-fact-index={i} data-fact-key={fact.key} hidden={hidden}>
            {inert ? (
              <span role="group" aria-label={fact.staticLabel} title={fact.title} className={chip}>{body}</span>
            ) : (
              <button
                type="button"
                onClick={(e) => {
                  if (fact.empty === "assign-me" || fact.empty === "set-weight") onEmptyAction?.(fact.empty, e.currentTarget);
                  else onJump(fact.target, e.currentTarget);
                }}
                aria-expanded={fact.empty === "set-weight" ? weightPromptOpen : undefined}
                aria-controls={fact.empty === "set-weight" && weightPromptOpen ? "card-weight-prompt" : undefined}
                aria-label={fact.label}
                title={fact.title}
                className={`${chip} hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
              >
                {body}
              </button>
            )}
          </li>
        );
      })}
      {(hiddenCount > 0 || canCollapse) && (
        <li data-fact-more="">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((e) => !e)}
            className="inline-flex items-center min-h-6 max-sm:min-h-11 max-sm:min-w-11 phone-land:min-h-11 phone-land:min-w-11 border border-line rounded px-1.5 py-0.5 text-xs text-fg-tertiary hover:text-fg hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            {expanded ? "Show fewer" : (
              <>
                +{hiddenCount}
                <span className="sr-only"> more {hiddenCount === 1 ? "fact" : "facts"}</span>
              </>
            )}
          </button>
        </li>
      )}
    </ul>
  );
}
