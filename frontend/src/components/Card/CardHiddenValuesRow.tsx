import type { Card, CardSections } from "../../types";
import { hiddenCardValues } from "./cardHiddenValues";

interface Props {
  card: Card;
  sections: CardSections;
  dimensionIds: Set<number>;
  userDateFormat?: string;
  /** Board admins only: opens Board settings → Cards, where the switch and its prompts live. */
  onTurnBackOn?: () => void;
}

/**
 * "Hidden on this board" (#2905, spec #2893): one read-only line listing the values this card keeps in
 * switched-off sections, so turning a section off never makes a saved value look lost. Board admins
 * get "Turn back on"; everyone else reads the line only. Nothing renders when nothing is hidden.
 */
export default function CardHiddenValuesRow({ card, sections, dimensionIds, userDateFormat, onTurnBackOn }: Props) {
  const hidden = hiddenCardValues(card, sections, dimensionIds, userDateFormat);
  if (hidden.length === 0) return null;
  return (
    <div data-testid="card-hidden-values" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
      <p className="min-w-0 break-words">Hidden on this board: {hidden.map((h) => h.text).join(" · ")}</p>
      {onTurnBackOn && (
        <button
          type="button"
          onClick={onTurnBackOn}
          className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-xs text-info hover:underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Turn back on
        </button>
      )}
    </div>
  );
}
