import type { ReactNode } from "react";
import { useEscapeStack } from "../../hooks/useEscapeStack";

const WEIGHT_PROMPT_ESCAPE_PRIORITY = 41;

interface Props {
  stageName: string | null;
  /** "17 of 20" when the card's stage has a weight limit, else null. */
  usage: string | null;
  /** The board's most common weight; never saved until accepted. */
  suggested: number | null;
  onAccept: (weight: number) => void;
  /** Why the last Suggested save failed (the limit text, or a generic line); the hint stays open to show it. */
  error?: string | null;
  /** #3663: "Raise to n anyway" for a viewer who may go past the limit that refused it. */
  override?: ReactNode;
  /** Its reason box is open: the hint's own buttons step aside, since each would drop the typed text. */
  reasonOpen?: boolean;
  onChoose: () => void;
  onClose: () => void;
}

/**
 * The hint under "Set weight" (#2905): what weight means, how much of the stage's limit is used, and a
 * "Suggested n" chip that saves only when pressed. "Choose weight" opens the Weight field instead.
 */
export default function CardWeightPrompt({ stageName, usage, suggested, onAccept, error = null, override = null, reasonOpen = false, onChoose, onClose }: Props) {
  // Escape closes only the hint, never the whole sheet behind it.
  useEscapeStack(() => { onClose(); return true; }, WEIGHT_PROMPT_ESCAPE_PRIORITY);
  const btn =
    "inline-flex items-center min-h-6 max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 border border-line rounded px-2 py-0.5 text-xs text-fg-secondary " +
    "hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
  return (
    <div id="card-weight-prompt" data-testid="card-weight-prompt" role="group" aria-label="Set weight" className="flex flex-wrap items-center gap-2 rounded border border-line bg-surface px-3 py-2 text-xs text-fg-secondary">
      <p className="basis-full min-w-0">
        How big this is compared with other cards.
        {stageName && usage ? ` ${stageName} counts weight toward its limit (${usage} used).` : ""}
      </p>
      <p id="card-weight-prompt-error" role="alert" data-testid={error ? "card-weight-prompt-error" : undefined} className={error ? "basis-full text-danger" : "sr-only"}>{error}</p>
      {override}
      {!reasonOpen && suggested !== null && (
        <button type="button" className={btn} onClick={() => onAccept(suggested)} aria-label={`Suggested ${suggested}, use it`}>
          Suggested {suggested}
        </button>
      )}
      {!reasonOpen && <button type="button" className={btn} onClick={onChoose}>Choose weight</button>}
      {!reasonOpen && <button type="button" className={btn} onClick={onClose}>Close</button>}
    </div>
  );
}
