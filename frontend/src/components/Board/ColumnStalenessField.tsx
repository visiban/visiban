// "Stale after [ ] days" on Edit column › Settings (#2913 AC-7), under WIP limit.
import { isImeComposing } from "../../utils/imeComposition";
import { MAX_STALE_DAYS, daysText, parseStaleDays, staleTag } from "../../utils/stalenessSettings";
import { boardStaleDays } from "../../utils/staleness";

interface Props {
  idPrefix: string;
  days: string;
  never: boolean;
  onDaysChange: (value: string) => void;
  onNeverChange: (value: boolean) => void;
  onBlur: () => void;
  onEnter: () => void;
  error: string | null;
  /** The board default, when known; shown as the placeholder and in the link. */
  boardDays: number | undefined;
  /** A done column: the setting is locked (cards there are never flagged). */
  isDone: boolean;
  inputRef: React.Ref<HTMLInputElement>;
}

export default function ColumnStalenessField({ idPrefix, days, never, onDaysChange, onNeverChange, onBlur, onEnter, error, boardDays: storedBoardDays, isDone, inputRef }: Props) {
  const boardDays = storedBoardDays === undefined ? undefined : boardStaleDays(storedBoardDays);
  const inputId = `${idPrefix}-stale-days`;
  const hintId = `${idPrefix}-stale-hint`;
  const errorId = `${idPrefix}-stale-error`;
  const tag = staleTag(days, never);
  const liveId = `${idPrefix}-stale-live-hint`;
  // #3056 (canvas artboard 6): a valid value says what it means; the cap nudges toward "Never goes stale".
  const parsed = parseStaleDays(days, true);
  let liveHint: string | null = null;
  if (!never && !isDone && !error && !parsed.error) {
    if (parsed.days === null) liveHint = boardDays === undefined ? null : `Uses board default (${daysText(boardDays)}).`;
    else if (parsed.days === MAX_STALE_DAYS) liveHint = `Stale after ${daysText(parsed.days)}. If you mean never, use Never goes stale.`;
    else liveHint = boardDays === undefined ? `Stale after ${daysText(parsed.days)}.` : `Stale after ${daysText(parsed.days)}. Board default is ${daysText(boardDays)}.`;
  }
  return (
    <div className="flex flex-col gap-1.5" data-testid="column-staleness-field">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={inputId} className="text-xs text-fg-tertiary">Stale after</label>
        <input
          ref={never ? undefined : inputRef}
          id={inputId}
          type="text"
          inputMode="numeric"
          value={days}
          disabled={never || isDone}
          placeholder={boardDays?.toString() ?? ""}
          onChange={(e) => onDaysChange(e.target.value)}
          onBlur={() => { if (days !== days.trim()) onDaysChange(days.trim()); onBlur(); }}
          onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) onEnter(); }}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${error ? `${errorId} ` : ""}${hintId}${liveHint ? ` ${liveId}` : ""}`}
          className={`w-20 bg-surface border rounded px-3 py-1.5 max-sm:min-h-11 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted disabled:opacity-40 disabled:cursor-not-allowed ${error ? "border-danger" : "border-line"}`}
        />
        <span className="text-sm text-fg-tertiary">days</span>
        {!isDone && <span data-testid="column-staleness-tag" className="text-xs px-1.5 py-0.5 rounded border border-line text-fg-tertiary">{tag}</span>}
      </div>
      {!isDone && (
        <label className="flex items-center gap-2 cursor-pointer select-none max-sm:min-h-11">
          {/* The days field is disabled while checked, so an invalid value focuses this instead. */}
          <input ref={never ? inputRef : undefined} aria-describedby={never && error ? errorId : undefined} type="checkbox" checked={never} onChange={(e) => onNeverChange(e.target.checked)} className="w-4 h-4 rounded accent-primary" />
          <span className="text-sm text-fg-secondary">Never goes stale</span>
        </label>
      )}
      <p id={hintId} className="text-xs text-fg-muted">
        {isDone
          ? "Cards in a done column are never flagged stale on the board. This setting applies if the column stops counting as completed."
          : "Counts the days since a card entered this column. Moving between swimlanes doesn't restart it. Empty uses the board default."}
      </p>
      {liveHint && <p id={liveId} data-testid="column-staleness-live-hint" className="text-xs text-fg-secondary">{liveHint}</p>}
      {/* Below the checkbox and hint: appearing on blur must not move the click target. */}
      {error && <p id={errorId} role="alert" className="text-xs text-danger">{error}</p>}
      {!isDone && tag === "Custom" && (
        <button
          type="button"
          onClick={() => {
            onDaysChange("");
            // This button unmounts: keep focus in the field it just cleared.
            document.getElementById(inputId)?.focus();
          }}
          className="self-start text-xs text-info underline rounded max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          {boardDays === undefined ? "Use board default" : `Use board default (${daysText(boardDays)})`}
        </button>
      )}
    </div>
  );
}
