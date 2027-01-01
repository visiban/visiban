import type { CardTabSectionKey } from "./cardTabSections";

interface Props {
  sectionKey: CardTabSectionKey;
  /** The label's id: the section landmark is named by the label alone, never the count. */
  id: string;
  /** The id of the section body this heading shows and hides. */
  bodyId: string;
  label: string;
  /** "2/5" or "3", shown as "(3)" so a collapsed section reads as one line (#3198); omitted while unknown. */
  count?: string;
  /**
   * What the section holds, in a few words (#3210): shown after the count while collapsed only,
   * and read as the button's description, so its name stays "Progress (2/5)". Omitted when empty.
   */
  summary?: string | null;
  open: boolean;
  /**
   * Held open by Rule A (#3175): the section shows an error or a required
   * field, so the toggle stays focusable but is `aria-disabled` and says why,
   * like the History filter's last pressed button, and ignores activation.
   */
  held?: boolean;
  onToggle: () => void;
  /**
   * #3536: the chip row already shows this label, so the heading is for screen
   * readers only: a plain h3 with no disclosure button, so nothing invisible
   * takes focus. The caller never sets it on a collapsed section.
   */
  screenReaderOnly?: boolean;
  /** The disclosure took focus or was pressed. */
  onUse?: () => void;
}

/** Why a held-open heading does not collapse: its `title` and accessible description. */
const SECTION_HELD_REASON = "Stays open while something here needs attention";

/**
 * A Card-tab section heading that is also its disclosure (#3175): an h3
 * holding one button with `aria-expanded` and `aria-controls`, the WAI-ARIA
 * disclosure pattern, so the heading list and the Tab order both reach it and
 * a screen reader hears "About, expanded". The chevron is the visual state
 * cue (fg-tertiary, at least 3:1); the count, "Label (N)", stays visible while collapsed, which is when it matters most.
 * The count rises to fg-secondary while the row is hovered: fg-tertiary on bg-surface-hover is 4.04:1 in dark, under AA.
 */
export default function CardSectionHeading({ sectionKey, id, bodyId, label, count, summary, open, held = false, onToggle, screenReaderOnly = false, onUse }: Props) {
  const reasonId = `${id}-held`;
  const summaryId = `${id}-summary`;
  const showSummary = !open && !!summary;
  const describedBy = [held ? reasonId : "", showSummary ? summaryId : ""].filter(Boolean).join(" ") || undefined;
  if (screenReaderOnly) {
    return (
      <h3 className="sr-only" data-testid={`card-section-heading-hidden-${sectionKey}`}>
        <span id={id}>{label}</span>
      </h3>
    );
  }
  return (
    <h3 className="text-sm font-semibold text-fg">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        aria-disabled={held || undefined}
        aria-describedby={describedBy}
        title={held ? SECTION_HELD_REASON : undefined}
        onFocus={onUse}
        onClick={() => { onUse?.(); if (!held) onToggle(); }}
        data-testid={`card-section-toggle-${sectionKey}`}
        className="group/section max-sm:min-h-11 -mx-1 flex w-[calc(100%+0.5rem)] items-center gap-1.5 rounded px-1 py-0.5 text-left transition hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:cursor-default"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="currentColor"
          className={`h-3.5 w-3.5 shrink-0 text-fg-tertiary transition-transform group-hover/section:text-fg motion-reduce:transition-none ${open ? "" : "-rotate-90"}`}
        >
          <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
        </svg>
        <span className="min-w-0 break-words">
          <span id={id}>{label}</span>
          {/* A real space, so the name reads "Links and files (3)". */}
          {count !== undefined && " "}
          {count !== undefined && <span className="font-normal text-fg-tertiary group-hover/section:text-fg-secondary">({count})</span>}
          {/* #3210: inline after the count, so it wraps under the label at 320px rather than clipping.
              aria-hidden, read once as the button's description (aria-describedby may point at a hidden node). */}
          {showSummary && (
            <span aria-hidden="true" className="font-normal text-fg-tertiary group-hover/section:text-fg-secondary">
              {" · "}<span id={summaryId} data-testid={`card-section-summary-${sectionKey}`}>{summary}</span>
            </span>
          )}
        </span>
      </button>
      {/* `hidden`, so it is neither the heading's text nor the button's name; aria-describedby still reads it. */}
      {held && <span id={reasonId} hidden>{SECTION_HELD_REASON}</span>}
    </h3>
  );
}
