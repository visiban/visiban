import type { PeekDimensions } from "../../utils/dimensionPanel";

/**
 * The Dimensions row of the card peek (#2617), used by the hover popover and
 * the phone sheet. Each attention line carries the warning icon and its words;
 * the row is text only, so it is never a control.
 */
export default function PeekDimensionsRow({ data, className = "mt-3" }: { data: PeekDimensions; className?: string }) {
  return (
    <div className={`${className} text-xs text-fg-secondary`} data-testid="card-peek-dimensions">
      <p>
        <span className="font-medium text-fg-tertiary">Dimensions — </span>
        {data.summary}
      </p>
      {data.attention.length > 0 && (
        <ul className="mt-1 space-y-0.5">
          {data.attention.map((line) => (
            <li key={line} className="flex items-start gap-1 text-warning-on-tint">
              <svg aria-hidden="true" viewBox="0 0 16 16" className="mt-px h-3 w-3 shrink-0" fill="currentColor">
                <path d="M8 1.5l7 12.5H1L8 1.5zm-.75 4.75v3.5h1.5v-3.5h-1.5zm0 4.75v1.5h1.5V11h-1.5z" />
              </svg>
              <span>{line}</span>
            </li>
          ))}
        </ul>
      )}
      {data.moreOpen > 0 && <p className="mt-0.5">and {data.moreOpen} more open</p>}
    </div>
  );
}
