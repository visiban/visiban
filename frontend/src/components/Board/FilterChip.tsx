import type { BoardUser } from "../../types";
import Tooltip from "../Common/Tooltip";
import Avatar from "../Common/Avatar";
import { avatarVisibleText } from "../Common/avatarText";

export interface FilterChipProps {
  label: string;
  colorDot?: string;
  avatarUser?: BoardUser;
  onDismiss: () => void;
  /**
   * #2205 — a small leading tag naming the filter family (e.g. "Lane filters").
   * A tagged chip is named `{tag}: {label}, remove`; untagged chips keep
   * their existing `Remove {label} filter` name.
   */
  tag?: string;
  /** #2205 — marks a lane chip so dismissal can move focus to its neighbor. */
  dataLaneChip?: boolean;
  /**
   * #2696 — the field the chip filters ("Assignee"). With `onEdit` the chip is named
   * "<Field>: <value>. Enter to edit, Delete to remove.".
   */
  field?: string;
  /** #2696 — click or Enter opens the field's editor; without it the chip keeps its remove-only behavior. */
  onEdit?: (chip: HTMLElement) => void;
  /** #2741 — the chip's editor popover is open. */
  /** `null` = the opener cannot tell when its panel is open (the "Matching any" chip), so aria-expanded is omitted rather than stuck on "false". */
  expanded?: boolean | null;
}

/** The chip's widest face (#2696): longer text ellipsizes and the full text is in a tooltip on hover and focus. */
export const CHIP_MAX_WIDTH_PX = 220;

export default function FilterChip({ label, colorDot, avatarUser, onDismiss, tag, dataLaneChip, field, onEdit, expanded = false }: FilterChipProps) {
  // An assignee chip paints avatar initials before its label; the name must contain them (WCAG 2.5.3, #2467).
  const initials = avatarUser ? avatarVisibleText(avatarUser) : "";
  const head = field && !label.toLowerCase().startsWith(field.toLowerCase()) ? `${field}: ` : "";
  const subject = `${head}${initials ? `${initials} ` : ""}${label}`;
  const removeName = onEdit ? `Remove ${subject}` : tag ? `${tag}: ${label}, remove` : `Remove ${initials ? `${initials} ` : ""}${label} filter`;
  const name = onEdit ? `${field ? subject : label}. Enter to edit, Delete to remove.` : removeName;
  const handleKeyDown = (e: React.KeyboardEvent<HTMLSpanElement>) => {
    if (e.target !== e.currentTarget) return;
    const activate = e.key === "Enter" || e.key === " ";
    // With an editor, Enter and Space edit and only Delete and Backspace remove; without one all four remove.
    if (onEdit && activate) {
      e.preventDefault();
      onEdit(e.currentTarget);
    } else if (activate || e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      onDismiss();
    }
  };

  const chip = (
    <span
      role="button"
      tabIndex={0}
      aria-label={name}
      // #2741 — a lane chip opens the Lanes popover; every other editable chip opens an editor dialog.
      aria-haspopup={onEdit ? "dialog" : undefined}
      aria-expanded={onEdit && !dataLaneChip && expanded !== null ? expanded : undefined}
      style={{ maxWidth: CHIP_MAX_WIDTH_PX }}
      className={`inline-flex items-center gap-1 bg-primary-emphasis/10 text-info-on-tint border border-info/40 rounded-full px-2 py-0.5 max-sm:min-h-11 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:ring-offset-1 focus:ring-offset-surface ${onEdit ? "cursor-pointer" : ""}`}
      onKeyDown={handleKeyDown}
      onClick={onEdit ? (e) => onEdit(e.currentTarget) : onDismiss}
      data-lane-chip={dataLaneChip ? "" : undefined}
      data-chip-field={field || undefined}
    >
      {/* A real space (not just the flex gap) after the tag and the avatar: axe joins adjacent
          elements' text with no separator, so "Lane filters" + "Tier is Gold" would read as one word
          "filtersTier" and miss the name (WCAG 2.5.3, #2467). */}
      {tag && (
        <>
          <span className="px-1.5 rounded-full bg-surface-hover text-fg-secondary text-xs shrink-0">{tag}</span>{" "}
        </>
      )}
      {colorDot && (
        <span className="color-dot w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: colorDot }} />
      )}
      {avatarUser && (
        <>
          <Avatar user={avatarUser} size="xs" />{" "}
        </>
      )}
      <span className="truncate min-w-0">{label}</span>
      {/* A mouse and touch affordance, not a control (#2839): the chip is role="button", so a
          focusable child would be a nested-interactive violation (axe, WCAG 4.1.2). Keyboard and
          screen-reader users remove the chip with Delete/Backspace on the chip itself (or Enter
          when it has no editor), which its name announces. */}
      <span
        aria-hidden="true"
        data-chip-remove
        onClick={(e) => { e.stopPropagation(); onDismiss(); }}
        className="ml-0.5 inline-flex items-center justify-center text-info-on-tint hover:opacity-80 transition shrink-0 leading-none cursor-pointer max-sm:min-w-11 max-sm:min-h-11"
      >
        ×
      </span>
    </span>
  );
  // The tooltip carries the full text: the face ellipsizes at CHIP_MAX_WIDTH_PX (#2696). Shown on hover and focus.
  return <Tooltip content={tag ? `${tag}: ${label}` : label} position="bottom" disabled={expanded === true}>{chip}</Tooltip>;
}
