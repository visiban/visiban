import { useRef } from "react";
import type { CardTabSectionKey } from "./cardTabSections";

export interface SectionChip {
  key: CardTabSectionKey;
  label: string;
  /** "2/5" or "3"; omitted while unknown, never shown as 0 for a count still loading. */
  count?: string;
}

interface Props {
  chips: SectionChip[];
  active: CardTabSectionKey;
  onJump: (key: CardTabSectionKey) => void;
  /** Focus left the row for somewhere outside it (the caller may now hide the row). */
  onFocusLeave?: () => void;
}

/**
 * The opened card's section chips (#2905, spec #2893): sticky under the tabs,
 * one per section of the Card tab, the section in view carries
 * `aria-current`. A toolbar with one tab stop: ← → (wrapping), Home and End
 * move between the chips and jump to that section, as the tablist above
 * selects as it moves. The chips are buttons, so no key fires while a text
 * field has focus. `-top-4` cancels the scroll body's `py-4`, so the bar
 * sits flush with the tabs instead of letting content show above it.
 */
export default function CardSectionChips({ chips, active, onJump, onFocusLeave }: Props) {
  const refs = useRef<Partial<Record<CardTabSectionKey, HTMLButtonElement | null>>>({});
  const current = chips.some((c) => c.key === active) ? active : chips[0]?.key;

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
    // A modified arrow (Alt+← is browser Back) is not ours.
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const last = chips.length - 1;
    const next =
      e.key === "ArrowRight" ? (i === last ? 0 : i + 1)
      : e.key === "ArrowLeft" ? (i === 0 ? last : i - 1)
      : e.key === "Home" ? 0
      : e.key === "End" ? last
      : null;
    if (next === null) return;
    e.preventDefault();
    const key = chips[next].key;
    onJump(key);
    refs.current[key]?.focus();
  };

  if (chips.length === 0) return null;
  return (
    <div
      role="toolbar"
      aria-label="Jump to section"
      aria-orientation="horizontal"
      data-testid="card-section-chips"
      onBlur={onFocusLeave ? (e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onFocusLeave(); } : undefined}
      className="sticky -top-4 z-10 -mx-5 -my-3 px-5 py-2 phone-land:py-0.5 flex gap-1.5 overflow-x-auto bg-surface border-b border-line"
    >
      {chips.map((c, i) => {
        const on = c.key === current;
        return (
          <button
            key={c.key}
            ref={(el) => { refs.current[c.key] = el; }}
            type="button"
            data-testid={`card-section-chip-${c.key}`}
            aria-current={on ? "true" : undefined}
            tabIndex={on ? 0 : -1}
            onClick={() => onJump(c.key)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={`max-sm:min-h-11 phone-land:min-h-11 shrink-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
              on ? "border-info bg-primary-emphasis/20 font-semibold text-info-on-tint" : "border-line font-medium text-fg-secondary hover:bg-surface-hover hover:text-fg"
            }`}
          >
            {c.label}
            {/* A real space, so the name reads "Progress 2/5". */}
            {c.count !== undefined && " "}
            {c.count !== undefined && <span className={`font-normal ${on ? "text-info-on-tint" : "text-fg-tertiary"}`}>{c.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
