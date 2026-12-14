/**
 * #3122: a header menu attached to its trigger opens 8px below it, left-aligned, with a 10px notch pointing at the
 * trigger. The notch is its own `fixed` element, not a child of the panel, because the panels scroll
 * (`overflow-y-auto`) and would clip anything drawn outside their box.
 */
import { NOTCH } from "../../utils/menuNotch";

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
