import { useEffect, useRef } from "react";
import type { Card, CustomFieldDefinition, Swimlane } from "../../types";
import { buildDimensionBlocks, collapsedSummary, readiness, sectionSummary, shortDate, type DimensionBlock } from "../../utils/dimensionPanel";
import { userDisplayName } from "../../types";
import { useEscapeStack } from "../../hooks/useEscapeStack";

const QUIET = "inline-flex items-center px-2 py-1 text-sm rounded text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed";
const SECONDARY = "inline-flex items-center gap-2 text-sm border border-line-strong bg-surface text-fg px-3 py-1.5 rounded font-medium transition hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

/** The peek's width in px (`w-96`); the matrix scroller reserves it with `scroll-padding-right`. */
export const PEEK_WIDTH_PX = 384;

/** Above the inline confirms (20), below inline fields (21) and dropdowns (25); see useEscapeStack. */
const PEEK_ESCAPE_PRIORITY = 20.5;

export interface DimensionMatrixPeekProps {
  /** Null when the row's card is missing from client state: the peek says so instead of showing empty defaults. */
  card: Pick<Card, "id" | "title" | "description" | "custom_field_values" | "dimension_plans"> | null;
  /** The matrix row's title, for the heading when `card` is null. */
  fallbackTitle: string;
  /** The dimension the cell drilled into: expanded, the others one line each. */
  fieldId: number | null;
  definitions: CustomFieldDefinition[];
  swimlane: Pick<Swimlane, "name" | "not_applicable_field_ids"> | undefined;
  columnName: string;
  /** Local `YYYY-MM-DD`, for "passed" target dates. */
  today: string;
  userDateFormat?: string;
  onPrev: (() => void) | null;
  onNext: (() => void) | null;
  onClose: () => void;
  onOpenCard: () => void;
}

/**
 * The matrix's drill-down (#1924 "Card peek"): a floating complementary region over the matrix, never a modal, so
 * scroll, sort and filters stay put underneath. Read-only; "Open card" goes to the card sheet (#2617) for edits.
 * The dimension blocks reuse the card sheet's rules (`buildDimensionBlocks`, `sectionSummary`), so the peek and the
 * sheet can never disagree on a count.
 */
export default function DimensionMatrixPeek({
  card, fallbackTitle, fieldId, definitions, swimlane, columnName, today, userDateFormat = "MM/DD/YYYY", onPrev, onNext, onClose, onOpenCard,
}: DimensionMatrixPeekProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const peekRef = useRef<HTMLElement>(null);
  // Only while focus is in the peek: from the grid or elsewhere, Escape falls through to the board's handlers.
  useEscapeStack(() => {
    if (!peekRef.current?.contains(document.activeElement)) return false;
    onClose();
  }, PEEK_ESCAPE_PRIORITY);
  const title = card?.title ?? fallbackTitle;
  const blocks = card ? buildDimensionBlocks(card, definitions, swimlane, today) : [];
  const summary = sectionSummary(readiness(blocks));
  const attention = blocks.filter((b) => b.needsAttention).length;
  const description = (card?.description ?? "").split("\n").find((l) => l.trim()) ?? "";

  // Moving to the previous or next card lands on its title, so a screen reader hears which card it is.
  useEffect(() => {
    headingRef.current?.focus();
  }, [card?.id]);

  return (
    <aside
      ref={peekRef}
      role="complementary"
      aria-label={`Card peek: ${title}`}
      data-testid="matrix-peek"
      className="absolute top-0 right-0 bottom-0 z-30 w-96 max-w-full bg-surface border-l border-line shadow-xl overflow-y-auto flex flex-col"
    >
      <div className="flex items-center gap-1 px-3 py-2 border-b border-line">
        <button type="button" className={QUIET} onClick={onClose}>Back to matrix</button>
        <span className="flex-1" />
        <button type="button" className={QUIET} onClick={onPrev ?? undefined} disabled={!onPrev} aria-label="Previous card">Previous</button>
        <button type="button" className={QUIET} onClick={onNext ?? undefined} disabled={!onNext} aria-label="Next card">Next</button>
      </div>
      <div className="px-4 py-3 space-y-1">
        <p className="text-xs text-fg-secondary">{swimlane?.name ?? ""}{swimlane ? " · " : ""}{columnName}</p>
        <h2 ref={headingRef} tabIndex={-1} className="text-base font-semibold text-fg focus:outline-none">{title}</h2>
        {description && <p className="text-sm text-fg-secondary truncate">{description}</p>}
        {attention > 0 && (
          <p className="text-sm font-semibold text-warning flex items-center gap-1">
            <WarningIcon />
            {attention === 1 ? "1 dimension needs attention" : `${attention} dimensions need attention`}
          </p>
        )}
      </div>
      {!card && <p role="alert" data-testid="peek-load-failed" className="px-4 pb-3 text-sm text-fg-secondary">Couldn&apos;t load this card&apos;s plan.</p>}
      {card && <div className="px-4 pb-3">
        <h3 className="text-sm font-semibold text-fg">Dimensions</h3>
        <p className="text-xs text-fg-secondary mb-2">{summary}</p>
        <ul className="space-y-2">
          {blocks.map((b) => (
            <li key={b.def.id} data-testid={`peek-dimension-${b.def.id}`} className="border border-line rounded px-3 py-2">
              {b.def.id === fieldId ? <ExpandedBlock block={b} laneName={swimlane?.name ?? ""} today={today} /> : (
                <p className="text-sm text-fg-secondary">
                  <span className="font-medium text-fg">{b.def.name}</span>: {stateText(b, swimlane?.name ?? "")} · {collapsedSummary(b, userDateFormat)}
                </p>
              )}
            </li>
          ))}
        </ul>
      </div>}
      <div className="mt-auto px-4 py-3 border-t border-line">
        <button type="button" className={SECONDARY} onClick={onOpenCard}>Open card</button>
      </div>
    </aside>
  );
}

function stateText(b: DimensionBlock, laneName: string): string {
  if (b.fromLane) return `Not applicable in ${laneName}`;
  if (!b.value) return "Not set";
  return b.state === "done" ? `${b.value} (done)` : b.state === "not_applicable" ? `${b.value} (not applicable)` : b.value;
}

function ExpandedBlock({ block: b, laneName, today }: { block: DimensionBlock; laneName: string; today: string }) {
  const target = b.plan?.target_date;
  const passed = !!target && target < today && b.state === "open";
  return (
    <div>
      <p className="text-sm font-semibold text-fg">{b.def.name}</p>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-sm">
        <dt className="text-fg-secondary">In this state</dt>
        <dd className="text-fg">{stateText(b, laneName)}</dd>
        <dt className="text-fg-secondary">Owner</dt>
        <dd className="text-fg">{b.plan?.owner ? userDisplayName(b.plan.owner) : "Unassigned"}</dd>
        <dt className="text-fg-secondary">Next action</dt>
        <dd className="text-fg">{b.plan?.next_action || "No next action"}</dd>
        <dt className="text-fg-secondary">Target date</dt>
        <dd className={passed ? "text-warning font-semibold" : "text-fg"}>
          {target ? `${shortDate(target)}${passed ? ", passed" : ""}` : "No target date"}
        </dd>
      </dl>
    </div>
  );
}

export function WarningIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="w-3.5 h-3.5 shrink-0" fill="currentColor">
      <path d="M8 1.5 15 14.5H1L8 1.5Zm-.75 5v4h1.5v-4h-1.5Zm0 5v1.5h1.5V11.5h-1.5Z" />
    </svg>
  );
}
