import { useRef } from "react";
import type { Card, CustomFieldDefinition } from "../../types";
import { colorForPriority, readableTextOn } from "../../constants/colors";
import { formatDueDate, formatRelativeTime } from "../../utils/date";
import { colorChipStyle } from "../../utils/colorContrast";
import { formatCustomFieldValue, isValidForType, thresholdCrossing, thresholdPhrase } from "../../utils/customFieldValue";
import { usePeople } from "../../contexts/PeopleContext";
import ThresholdMark from "./ThresholdMark";
import { PROVIDER_LABELS } from "../../utils/externalRef";
import { peekDimensions } from "../../utils/dimensionPanel";
import { isDimensionField } from "../../utils/stages";
import { todayInTimezone } from "../../utils/date";
import { instanceTimezone } from "../../utils/instanceTimezone";
import PeekDimensionsRow from "./PeekDimensionsRow";
import CardChildrenRollup from "./CardChildrenRollup";
import CardParentPath from "./CardParentPath";
import LockGlyph from "./LockGlyph";
import { LINKED_CARD_HIDDEN } from "./cardParent";
import { useCardSections } from "../Board/cardSections";
import { getVisibleViewport, useAnchoredPlacement } from "../../hooks/useAnchoredPlacement";

interface CardPeekPopoverProps {
  card: Card;           // from ../../types
  anchorRect: DOMRect;  // captured via getBoundingClientRect() on the card element
  /** The board region's top edge (#2508): the peek never slides above it, so it
   *  never covers the toolbar or the filter row. Unset: no bound. */
  minTop?: number | null;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  /** Every board custom field definition (#371) — not pre-filtered; the peek
   *  filters to non-pinned ones itself, since pinned fields are already
   *  visible on the card face and would be redundant here. It also needs the
   *  pinned ones to decide whether to label its line "Other fields" (#1308),
   *  and dimension fields for its Dimensions row (#3510). */
  customFieldDefinitions?: CustomFieldDefinition[];
  userDateFormat?: string;
  /** The viewer's timezone, for "today" in date thresholds (#1122); blank = the browser's. */
  userTimezone?: string;
  /** The card's swimlane marks these dimension fields not applicable (#2617); the lane rule wins in the Dimensions row. */
  laneNotApplicableIds?: number[];
  /** The board's stale threshold, for the child rollup's "Work idle" line (#2210). */
  stalenessDays?: number;
  /** Every attention signal in words, lead first (#2906): the face shows one lead and glyphs only for the rest. */
  signals?: string[];
  /** #1842: the block's reason while the card waits until a date; its own "Waiting on" row. */
  waitingOn?: string | null;
  /** #2920: switches to the editable summary. Unset (read-only boards, the share page): no Edit button. */
  onEdit?: () => void;
}

const POPOVER_WIDTH = 288; // w-72 = 288px
const POPOVER_GAP = 8;

export default function CardPeekPopover({ card, anchorRect, minTop = null, onMouseEnter, onMouseLeave, customFieldDefinitions: allFieldDefinitions = [], userDateFormat = "MM/DD/YYYY", userTimezone = "", laneNotApplicableIds, stalenessDays = 14, signals = [], waitingOn = null, onEdit }: CardPeekPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const people = usePeople();
  // The Dimensions row counts dimension fields; the field and threshold rows never list them again (#3510).
  const customFieldDefinitions = allFieldDefinitions.filter((d) => !isDimensionField(d));
  // Top-aligned with the card, sliding up only as far as its measured height
  // needs to stay on screen (#1457): a card near the bottom of the board would
  // otherwise push the peek off the viewport. Hover or touch long-press only: CardItem's hover
  // guard (#2508) closes it on scroll, blur, a key or a pointer outside.
  const top = useAnchoredPlacement(popoverRef, {
    anchor: { top: anchorRect.top, bottom: anchorRect.bottom },
    mode: "side",
    deps: [card],
  });

  // Check prefers-reduced-motion — when true, skip the fade-in animation class.
  // Guard against jsdom and older environments where matchMedia may not exist.
  const prefersReducedMotion =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Determine horizontal placement: right of card or flip to left when near right edge
  // The visible (pinch-zoom aware) right edge decides the flip (#2161); the `right`
  // offset below stays in layout coordinates because that is what `fixed` uses.
  const vv = getVisibleViewport();
  const visibleRight = vv.left + vv.width;
  const wouldOverflowRight = anchorRect.right + POPOVER_GAP + POPOVER_WIDTH > visibleRight;

  const style: React.CSSProperties = {
    position: "fixed",
    top: top === null ? 0 : minTop === null ? top : Math.max(top, minTop),
    // Hidden only for the pre-paint measuring pass.
    visibility: top === null ? "hidden" : undefined,
    zIndex: 50,
    width: POPOVER_WIDTH,
    ...(wouldOverflowRight
      ? { right: window.innerWidth - anchorRect.left + POPOVER_GAP }
      : { left: anchorRect.right + POPOVER_GAP }),
  };

  const priorityColor = colorForPriority(card.priority);
  // #2891: the board's card section switches (display only; all on without a provider).
  const sections = useCardSections();
  // A summary payload from an older server or a partial socket update may omit
  // labels; the peek must still open (#2391).
  const labels = card.labels ?? [];

  // Build checklist items from checklist_total / checklist_done counts.
  // The card summary only carries counts, not the individual item list, so we
  // render a compact progress representation instead of individual item rows.
  const hasChecklist = sections.checklist && card.checklist_total > 0;

  // Last activity footer — use last_moved_at as the best available signal
  const lastActivityText = card.last_moved_at
    ? `Last activity ${formatRelativeTime(card.last_moved_at)}`
    : null;

  const lastActivityUser = card.created_by?.display_name ?? null;

  return (
    // #2920 (owner ruling 2026-12-06): a non-modal dialog, not role="tooltip", because it holds the Edit button and a
    // tooltip may not contain controls. Focus does not move in (it opens on hover or a touch long-press and must not
    // steal focus from the card); the keyboard path to the editable summary is Shift+Enter on the card. No focus trap.
    // Any other key, scroll, blur or outside press ends it (CardItem's hover guard, #2508); Escape goes through the
    // Escape stack (HoverEscape in CardItem, #3155) so it ends the summary only, which needs no focus inside.
    <div
      ref={popoverRef}
      role="dialog"
      aria-modal="false"
      aria-label={`Card summary: ${card.title}`}
      // CardItem's hover guard (#2508) treats a pointer over the peek as still hovering.
      data-card-peek=""
      style={style}
      className={`bg-surface border border-line-strong rounded-lg shadow-xl p-3 text-sm pointer-events-auto select-none
        ${prefersReducedMotion ? "" : "animate-fade-in"}
      `}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      {/* Title row with priority badge */}
      <div className="flex items-start gap-2">
        <p className="text-fg font-medium leading-snug flex-1 min-w-0 line-clamp-2">
          {card.title}
        </p>
        {sections.priority && card.priority !== "low" && (
          <span
            className="px-1.5 py-0.5 text-xs rounded font-semibold shrink-0 capitalize"
            style={{ backgroundColor: priorityColor, color: readableTextOn(priorityColor) }}
          >
            {card.priority}
          </span>
        )}
      </div>

      {/* #2906: every signal in words (Blocked with its reason, Overdue, Needed now, Planned, entry
          requirements), lead first; the face draws the rest as glyphs only. Names and reasons wrap. */}
      {signals.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs font-medium text-fg-secondary break-words" aria-label="Needs attention" data-testid="card-peek-signals">
          {signals.map((s) => <li key={s}>{s}</li>)}
        </ul>
      )}
      {waitingOn && (
        <p className="mt-1 text-xs text-fg-secondary break-words line-clamp-3" title={waitingOn} data-testid="card-peek-waiting-on">
          <span className="font-medium">Waiting on</span> {waitingOn}
        </p>
      )}

      {/* #3498: the parent with its board and column, at every density. */}
      {card.parent && (
        <p data-testid="card-peek-parent" className="mt-2 text-xs text-fg-secondary break-words">
          <span className="font-medium">Parent</span>{" "}
          {card.parent.hidden ? (
            <span className="text-fg-tertiary"><LockGlyph className="mr-1" />{LINKED_CARD_HIDDEN}</span>
          ) : <CardParentPath parent={card.parent} />}
        </p>
      )}

      {/* Description — truncated to ~3 lines */}
      {card.description && (
        <p className="text-xs text-fg-secondary mt-2 leading-relaxed line-clamp-3">
          {card.description}
        </p>
      )}

      {/* Due date and labels (#2391, #2399, owner decision): the calm face draws
          no on-track due date at Comfortable and no labels at Dense, so the
          peek is where a hover reader sees them. Words only, no urgency tone:
          the face's status line owns overdue and due soon. */}
      {sections.due_date && card.due_date && (
        <p className="mt-2 text-xs text-fg-secondary" data-testid="card-peek-due">
          {formatDueDate(card.due_date, userTimezone, userDateFormat).label}
        </p>
      )}
      {labels.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-1" aria-label="Labels" data-testid="card-peek-labels">
          {labels.map((label) => (
            <li
              key={label.id}
              className="cf-choice-badge border text-xs font-semibold px-1 py-0.5 rounded leading-none max-w-full truncate"
              style={colorChipStyle(label.color)}
              title={label.name}
            >
              {label.name}
            </li>
          ))}
        </ul>
      )}

      {/* Checklist progress */}
      {hasChecklist && (
        <div className="mt-3 space-y-1 text-xs">
          <div className="flex items-center gap-2">
            {/* Progress bar */}
            <div className="flex-1 h-1.5 bg-surface-hover rounded-full overflow-hidden">
              <div
                className="h-full bg-success-emphasis rounded-full transition-all"
                style={{
                  width: `${Math.round((card.checklist_done / card.checklist_total) * 100)}%`,
                }}
              />
            </div>
            <span
              className={
                card.checklist_done === card.checklist_total
                  ? "line-through text-fg-tertiary"
                  : "text-fg-secondary"
              }
            >
              {card.checklist_done}/{card.checklist_total}
            </span>
          </div>
        </div>
      )}

      {/* Custom fields (#371, #1308) — non-pinned only, on their own muted
          line above the metrics line.

          Why the line is labeled: the card face shows pinned fields as
          bordered chips (`SA: Glenda`) and this peek shows the *other*
          fields (`AE: Bob`). Unlabeled, two short abbreviations with two
          different values read as one field disagreeing with itself between
          two surfaces (#1308). "Other fields —" states the relationship
          outright whenever the board pins anything; with nothing pinned
          there is no card-face chip to confuse it with, so no label.
          The label keys off `show_on_card`, never a pin count, so board
          presets (#1146) can pin any number of fields without touching this.

          Why each entry carries its own `title`: field names are free text
          an admin may abbreviate, and the peek has no room to expand them.
          There is no separate full-name field, so the title shows the value
          in full plus the field's help text, if set — the only place an
          admin can spell out an abbreviation. Each entry is its own <span>, which
          also leaves room for per-field threshold coloring (#1122).

          Rejected: (a) listing every populated field with pinned ones
          marked "on card" (#371's original "Idea 3") — it repeats what is
          already on the card, spends the 6-slot cap on duplicates, and
          grows with every field #1146 pins; (b) a title tooltip alone —
          hover-only, so the ambiguity is still there at a glance.

          Line-count rule (one line for fields, one for metrics, revising
          #961): see "Non-pinned custom fields" in frontend/CLAUDE.md.

          Capped at 6 populated entries so up to 30 possible fields can
          never blow past readability. "+N more" replaces the 6th entry
          rather than being appended after it, keeping the hard cap at 6
          visible slots; its title names the hidden fields. */}
      {/* #1122: the pinned chips carry a threshold only as a chevron and
          bold weight, so the peek spells out what each crossed threshold
          means — the visible words a hover reader gets. One line, pinned
          order; absent when no pinned value is marked. */}
      {(() => {
        const marked = customFieldDefinitions
          .filter((d) => d.show_on_card)
          .sort((a, b) => a.position - b.position)
          .map((d) => {
            const v = card.custom_field_values.find((cv) => cv.field_definition === d.id);
            if (!v || v.value === "") return null;
            const crossing = thresholdCrossing(d, v.value, new Date(), userTimezone);
            return crossing.level === "none" ? null : { id: d.id, ...crossing, text: `${d.name}: ${thresholdPhrase(d, crossing, userDateFormat)}` };
          })
          .filter((m): m is NonNullable<typeof m> => m !== null);
        if (marked.length === 0) return null;
        return (
          <p className="mt-3 text-xs text-fg-secondary" data-testid="card-peek-thresholds">
            {marked.map((m, i) => (
              <span key={m.id} className="inline-flex max-w-full items-center gap-1">
                {i > 0 && <span aria-hidden="true">·</span>}
                <ThresholdMark level={m.level} side={m.side} />
                <span className="min-w-0">{m.text}</span>
              </span>
            ))}
          </p>
        );
      })()}
      {(() => {
        const dims = peekDimensions(card, allFieldDefinitions, laneNotApplicableIds, todayInTimezone(instanceTimezone()));
        return dims && sections.dimensions ? <PeekDimensionsRow data={dims} /> : null;
      })()}
      {/* #2906 (revises #1308's rejected idea (a) for the pinned half): the face may drop a pinned chip
          into `+N` (budget, or a value that cannot render whole, #2910), so the summary lists every
          populated pinned field in full, `Name: value`, wrapping, never cut. */}
      {(() => {
        const pinned = customFieldDefinitions
          .filter((d) => d.show_on_card)
          .sort((a, b) => a.position - b.position)
          .map((d) => {
            const v = card.custom_field_values.find((cv) => cv.field_definition === d.id);
            if (!v || v.value === "") return null;
            const raw = isValidForType(d, v.value) ? formatCustomFieldValue(d, v.value, userDateFormat, people) : v.value;
            return { id: d.id, text: `${d.name}: ${raw}` };
          })
          .filter((p): p is NonNullable<typeof p> => p !== null);
        if (pinned.length === 0) return null;
        return (
          <ul className="mt-3 text-xs text-fg-secondary break-words space-y-0.5" aria-label="Pinned fields" data-testid="card-peek-pinned">
            {pinned.map((p) => <li key={p.id}>{p.text}</li>)}
          </ul>
        );
      })()}
      {(() => {
        const hasPinned = customFieldDefinitions.some((d) => d.show_on_card);
        const populated = [...customFieldDefinitions]
          .filter((d) => !d.show_on_card)
          .sort((a, b) => a.position - b.position)
          .map((d) => {
            const v = card.custom_field_values.find((cv) => cv.field_definition === d.id);
            if (!v || v.value === "") return null;
            const raw = isValidForType(d, v.value) ? formatCustomFieldValue(d, v.value, userDateFormat, people) : v.value;
            // #1122: a crossed threshold is spelled out in words here.
            const phrase = thresholdPhrase(d, thresholdCrossing(d, v.value, new Date(), userTimezone), userDateFormat);
            const text = phrase ? `${raw} (${phrase})` : raw;
            const help = (d.help_text || "").trim();
            return {
              id: d.id,
              name: d.name,
              label: `${d.name}: ${text}`,
              title: help ? `${d.name}: ${text} — ${help}` : `${d.name}: ${text}`,
            };
          })
          .filter((p): p is NonNullable<typeof p> => p !== null);
        if (populated.length === 0) return null;
        const overflow = populated.length > 6;
        const shown = overflow ? populated.slice(0, 5) : populated;
        const hidden = overflow ? populated.slice(5) : [];
        return (
          <p className="mt-3 text-xs text-fg-tertiary" data-testid="card-peek-custom-fields">
            {hasPinned && (
              <span className="font-medium text-fg-tertiary">Other fields — </span>
            )}
            {shown.map((f, i) => (
              <span key={f.id}>
                {i > 0 && " · "}
                {/* inline-block + truncate: a long unbroken value (URL, ID,
                    token) would otherwise overflow the fixed 288px panel.
                    Same convention as the card-face chip — clip, and let the
                    title carry the full text. */}
                <span className="inline-block max-w-full truncate align-bottom" title={f.title}>{f.label}</span>
              </span>
            ))}
            {overflow && (
              <>
                {" · "}
                <span title={hidden.map((f) => f.name).join(", ")}>+{hidden.length} more</span>
              </>
            )}
          </p>
        );
      })()}

      {/* Activity & metrics — surfaces fields hidden from the card face at
          comfortable / standard density (#961). Single muted line by design;
          do not stack into multiple rows or the peek becomes the wall-of-icons
          we just removed. ``last_moved_at`` is intentionally omitted here —
          the footer below already shows "Last activity Xd ago", so listing
          it twice in a 288px panel is just noise. */}
      {(() => {
        const parts: string[] = [];
        if (sections.weight && card.weight > 1) parts.push(`Weight ${card.weight}`);
        // #2906: links and files together, as the face's paperclip count does (`reference_count`, #2890).
        const refs = card.reference_count ?? 0;
        if (refs > 0) parts.push(`${refs} link${refs === 1 ? "" : "s"}`);
        if (card.attachment_count > 0) parts.push(`${card.attachment_count} file${card.attachment_count === 1 ? "" : "s"}`);
        // MR/PR link (#352) — plain text, never a link: the peek is a hover
        // summary reached only by pointer or touch (any key closes it), so an anchor here would be unreachable by keyboard. At comfortable
        // density the card face shows the glyph only, so this is where the
        // ref itself becomes readable without opening the card.
        if (sections.pull_requests && card.external_ref) parts.push(`${PROVIDER_LABELS[card.external_ref.provider] ?? card.external_ref.provider} ${card.external_ref.ref}`);
        if (parts.length === 0) return null;
        return (
          <p className="mt-3 text-xs text-fg-tertiary">{parts.join(" · ")}</p>
        );
      })()}

      {/* #2906: the face shows the child rollup as a `1/3` count; the bar, the movement line and the
          warnings (#2210, #2551) are here in full. */}
      {card.children_rollup && <CardChildrenRollup rollup={card.children_rollup} density="comfortable" stalenessDays={stalenessDays} live={false} />}

      {/* Footer */}
      <div className="mt-3 pt-2 border-t border-line flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs text-fg-tertiary">
        <span className="min-w-0">
          {lastActivityText
            ? lastActivityUser
              ? `${lastActivityText} by @${lastActivityUser}`
              : lastActivityText
            : "No activity yet"}
        </span>
        {/* A keyboard hint: noise on a coarse pointer, where the summary came from a long-press (#2920). */}
        <span className="text-fg-tertiary shrink-0 [@media(pointer:coarse)]:hidden">Shift+Enter to edit · Enter to open</span>
        {onEdit && (
          <button
            type="button"
            data-testid="card-peek-edit"
            onClick={(e) => { e.stopPropagation(); onEdit(); }}
            className="shrink-0 rounded border border-line-strong bg-surface px-2.5 py-1 text-xs font-medium text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
          >
            Edit
          </button>
        )}
      </div>
    </div>
  );
}
