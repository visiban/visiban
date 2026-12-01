import type { ReactNode } from "react";
import { useBarPresence } from "../../hooks/useBarPresence";

/**
 * #2744 — the filter bar's 150ms height animation. While it leaves, the content is `inert` and hidden from
 * assistive tech: the bar is already gone as far as the user is concerned.
 */
export default function FilterBarReveal({ shown, children }: { shown: boolean; children: ReactNode }) {
  const { mounted, expanded, animating, leaving } = useBarPresence(shown);
  if (!mounted) return null;
  return (
    <div
      data-testid="filter-bar-reveal"
      aria-hidden={leaving || undefined}
      inert={leaving}
      className={`grid grid-cols-[minmax(0,1fr)] shrink-0 transition-[grid-template-rows] duration-150 motion-reduce:transition-none ${expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}
    >
      {/* Clipped only while moving, so a focus ring or an in-flow menu is never cut off at rest. `clip`, not
          `hidden`: a hidden box still scrolls when something in it is focused, and that scroll closes menus. */}
      <div className={`flex flex-col min-w-0 ${animating ? "min-h-0 overflow-clip" : ""}`}>{children}</div>
    </div>
  );
}
