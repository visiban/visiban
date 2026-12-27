import type { SetURLSearchParams } from "react-router-dom";
import type { BoardFull, User } from "../../types";
import ActiveMark from "../Common/ActiveMark";
import { segmentPadding } from "../Common/segmentPadding";
import BoardTimelineView from "./BoardTimelineView";
import MovementHistoryView from "./MovementHistoryView";
import { HISTORY_MODE_PARAM } from "./historyMode";

interface Props {
  board: BoardFull;
  /** The board page's URL state, handed down as Analytics gets it. */
  urlSource: { searchParams: URLSearchParams; setSearchParams: SetURLSearchParams };
  /** Current authenticated user, for date and time preferences. */
  currentUser?: User | null;
  /** Opens a card's detail sheet over the list. */
  onOpenCard: (cardId: number) => void;
  /** Whether that sheet is open, so focus can return to the entry it was opened from. */
  cardOpen: boolean;
}

/**
 * The board's History view: every card's moves (`MovementHistoryView`), or everything recorded on
 * its cards (`BoardTimelineView`, #446). The choice is in the URL as `?history=all`. Not `?show=`,
 * which holds the quick filters and Children view and must survive a visit to History (#3495).
 */
export default function HistoryView({ board, urlSource, currentUser, onOpenCard, cardOpen }: Props) {
  const { searchParams, setSearchParams } = urlSource;
  const all = searchParams.get(HISTORY_MODE_PARAM) === "all";

  const choose = (next: boolean) => {
    if (next === all) return;
    setSearchParams((prev) => {
      const out = new URLSearchParams(prev);
      if (next) out.set(HISTORY_MODE_PARAM, "all");
      else out.delete(HISTORY_MODE_PARAM);
      // Each list starts unfiltered: these two seed the Moves filters, so left here they would
      // bring a filter back on return.
      out.delete("column_id");
      out.delete("parent");
      return out;
    }, { replace: true });
  };

  const segment = (label: string, active: boolean, onClick: () => void, first: boolean) => (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex items-center justify-center gap-1 min-h-8 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm ${segmentPadding(active, "px-3")} transition ${first ? "" : "border-l border-line-strong"} ${
        active ? "bg-primary text-on-primary font-medium" : "text-fg-secondary hover:text-fg hover:bg-surface-hover"
      } focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis`}
    >
      {active && <ActiveMark active />}
      {label}
    </button>
  );

  return (
    <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
      <div className="px-4 pt-2 shrink-0">
        <div role="group" aria-label="History shows" className="inline-flex rounded overflow-hidden border border-line-strong">
          {segment("Moves", !all, () => choose(false), true)}
          {segment("All activity", all, () => choose(true), false)}
        </div>
      </div>
      {all
        ? <BoardTimelineView key={board.id} board={board} currentUser={currentUser} onOpenCard={onOpenCard} cardOpen={cardOpen} />
        : <MovementHistoryView board={board} currentUser={currentUser} />}
    </div>
  );
}
