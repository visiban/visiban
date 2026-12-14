/**
 * #3122: a header menu attached to its trigger opens 8px below it, left-aligned, with a 10px notch pointing at the
 * trigger. The notch is its own `fixed` element, not a child of the panel, because the panels scroll
 * (`overflow-y-auto`) and would clip anything drawn outside their box.
 */
export const MENU_ATTACH_GAP = 8;
const NOTCH = 10;

/** The notch's left edge: over the trigger (its center, or 16px in on a wide trigger), kept inside the panel's corners. */
export function notchLeft(triggerLeft: number, triggerWidth: number, panelLeft: number, panelWidth: number): number {
  const x = triggerLeft + Math.min(triggerWidth / 2, 16) - NOTCH / 2;
  return Math.max(panelLeft + 8, Math.min(x, panelLeft + panelWidth - 8 - NOTCH));
}

/** `top` is the panel's top edge; the notch straddles it, its lower half over the panel. */
export default function MenuNotch({ top, left }: { top: number; left: number }) {
  return (
    <span
      aria-hidden="true"
      data-testid="menu-notch"
      style={{ position: "fixed", top: top - NOTCH / 2, left }}
      className="z-[51] w-2.5 h-2.5 rotate-45 bg-surface border-l border-t border-line-strong pointer-events-none"
    />
  );
}
