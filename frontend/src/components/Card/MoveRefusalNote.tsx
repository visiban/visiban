import type { TrippedLimit } from "../../utils/placementLimits";
import { forecastFullLabel } from "../../utils/dropForecast";
import { LimitMark } from "../Common/StatusIcons";

/**
 * The forecast for the Move target currently chosen in a Move form or popover (#2956). It is the same rule
 * as the drag chip and the context menu's Move submenu (`moveRefusalsFor`), drawn as one line: the limit
 * mark and the verdict in warning text, never danger, because the server still decides and the target stays
 * selectable. The container is always mounted and is a polite live region, so choosing a refused target
 * announces the reason and choosing an open one stays silent. An actual refusal from the server is the
 * form's own `role="alert"` line, not this one. `emptyOffset` cancels the parent's flex or space gap while empty
 * (`empty:-mt-2` in a space-y-2 form, `empty:-mb-3` in a gap-3 column); never `empty:hidden`, which can drop announcements.
 */
export default function MoveRefusalNote({ refusal, canOverride, id, emptyOffset = "" }: { refusal: TrippedLimit | undefined; /** #3174: this viewer's override right; required so no form forgets it. */ canOverride: boolean; id: string; emptyOffset?: string }) {
  return (
    <div id={id} role="status" aria-live="polite" aria-atomic="true" className={`text-xs ${emptyOffset}`}>
      {refusal && (
        <p data-testid="move-refusal-note" className="flex items-start gap-1 font-medium text-warning-on-tint">
          <LimitMark hard={refusal.mode === "hard"} size={12} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{forecastFullLabel(refusal, canOverride)}</span>
        </p>
      )}
    </div>
  );
}
