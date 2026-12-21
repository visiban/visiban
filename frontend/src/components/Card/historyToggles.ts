import type { TimelineEventGroup } from "../../api/cards";

/**
 * The three History toggles (#2905, spec #2893): each stands for one or more server event groups.
 * Moves = column moves and sub-column moves (#2365); Field changes also absorbs checklist,
 * attachment and system events (owner ruling), so seven server groups read as three choices.
 */
export type HistoryToggle = "comment" | "moves" | "fields";
export const HISTORY_TOGGLES: readonly { value: HistoryToggle; label: string; groups: readonly TimelineEventGroup[] }[] = [
  { value: "comment", label: "Comments",      groups: ["comment"] },
  { value: "moves",   label: "Moves",         groups: ["move", "gate"] },
  { value: "fields",  label: "Field changes", groups: ["field", "checklist", "attachment", "system"] },
];
export const ALL_TOGGLES: readonly HistoryToggle[] = HISTORY_TOGGLES.map((o) => o.value);
