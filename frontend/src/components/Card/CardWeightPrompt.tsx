interface Props {
  stageName: string | null;
  /** "17 of 20" when the card's stage has a weight limit, else null. */
  usage: string | null;
  /** The board's most common weight; never saved until accepted. */
  suggested: number | null;
  onAccept: (weight: number) => void;
  onChoose: () => void;
  onClose: () => void;
}

/**
 * The hint under "Set weight" (#2905): what weight means, how much of the stage's limit is used, and a
 * "Suggested n" chip that saves only when pressed. "Choose weight" opens the Weight field instead.
 */
export default function CardWeightPrompt({ stageName, usage, suggested, onAccept, onChoose, onClose }: Props) {
  const btn =
    "inline-flex items-center min-h-6 max-sm:min-h-11 max-sm:min-w-11 border border-line rounded px-2 py-0.5 text-xs text-fg-secondary " +
    "hover:bg-surface-hover transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
  return (
    <div id="card-weight-prompt" data-testid="card-weight-prompt" role="group" aria-label="Set weight" className="mx-5 mt-2 flex flex-wrap items-center gap-2 rounded border border-line bg-surface px-3 py-2 text-xs text-fg-secondary">
      <p className="basis-full">
        How big this is compared with other cards.
        {stageName && usage ? ` ${stageName} counts weight toward its limit (${usage} used).` : ""}
      </p>
      {suggested !== null && (
        <button type="button" className={btn} onClick={() => onAccept(suggested)} aria-label={`Suggested ${suggested}, use it`}>
          Suggested {suggested}
        </button>
      )}
      <button type="button" className={btn} onClick={onChoose}>Choose weight</button>
      <button type="button" className={btn} onClick={onClose}>Close</button>
    </div>
  );
}
