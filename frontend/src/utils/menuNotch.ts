/**
 * #3122: a header menu attached to its trigger opens 8px below it, left-aligned, with a 10px notch (see
 * `components/Common/MenuNotch.tsx`). Kept apart from the component so that file exports components only.
 */
export const MENU_ATTACH_GAP = 8;
export const NOTCH = 10;

/** The notch's left edge: over the trigger (its center, or 16px in on a wide trigger), kept inside the panel's corners. */
export function notchLeft(triggerLeft: number, triggerWidth: number, panelLeft: number, panelWidth: number): number {
  const x = triggerLeft + Math.min(triggerWidth / 2, 16) - NOTCH / 2;
  return Math.max(panelLeft + 8, Math.min(x, panelLeft + panelWidth - 8 - NOTCH));
}
