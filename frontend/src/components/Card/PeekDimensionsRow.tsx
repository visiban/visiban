import type { PeekDimensions } from "../../utils/dimensionPanel";
import { WarningIcon } from "../Common/StatusIcons";

/**
 * The "To finish" row of the card peek (#2617), used by the hover popover and
 * the phone sheet. Each attention line carries the warning icon and its words;
 * the row is text only, so it is never a control.
 */
export default function PeekDimensionsRow({ data, className = "mt-3" }: { data: PeekDimensions; className?: string }) {
  return (
    <div className={`${className} text-xs text-fg-secondary`} data-testid="card-peek-dimensions">
      <p>
        <span className="font-medium text-fg-tertiary">To finish: </span>
        {data.summary}
      </p>
      {data.attention.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {data.attention.map((line) => (
            <li key={line} className="flex items-start gap-1 text-warning-on-tint">
              <WarningIcon size={12} className="mt-px" />
              <span className="min-w-0">{line}</span>
            </li>
          ))}
        </ul>
      )}
      {data.moreOpen > 0 && <p className="mt-0.5">and {data.moreOpen} more open</p>}
    </div>
  );
}
