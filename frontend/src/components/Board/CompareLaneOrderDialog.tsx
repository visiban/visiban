import ModalWrapper from "../shared/ModalWrapper";
import { buttonClasses } from "../Page/buttonClasses";
import type { Swimlane } from "../../types";
import { compareLaneOrders } from "../../utils/laneView";

interface Props {
  /** Every lane in My view's order, lanes a filter hides included. */
  mine: readonly Swimlane[];
  /** Every lane in board order. */
  board: readonly Swimlane[];
  onReset: () => void;
  onClose: () => void;
  /** Used when the control that opened it is gone: a reset, or the notice it was opened from. */
  restoreFocusTo: () => HTMLElement | null;
}

function LaneName({ lane }: { lane: Swimlane }) {
  return (
    <span className="flex items-start gap-2">
      <span aria-hidden="true" className="color-dot mt-1 max-[599px]:hidden h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: lane.color }} />
      <span className="min-w-0 break-words">{lane.name}</span>
    </span>
  );
}

const shift = (higherBy: number) => (higherBy === 0 ? "Same place" : higherBy > 0 ? `${higherBy} higher` : `${-higherBy} lower`);

/** "Your view and the board order" (#2705, canvas 5b): a real table, so each lane is read with both places. Read-only. */
export default function CompareLaneOrderDialog({ mine, board, onReset, onClose, restoreFocusTo }: Props) {
  const head = "px-2 max-[599px]:px-1.5 py-1.5 text-left text-xs font-semibold text-fg-secondary";
  return (
    <ModalWrapper open onClose={onClose} title="Your view and the board order" maxWidth="max-w-xl" placement="bottom" restoreFocusTo={restoreFocusTo}>
      <div className="flex flex-col gap-3.5 text-sm" data-compare-lane-order>
        {/* A focusable scroll region, so a keyboard user can scroll a long board. */}
        <div role="group" aria-label="Lanes in both orders" tabIndex={0} className="relative max-h-[min(420px,55dvh)] overflow-y-auto rounded-lg border border-line focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
          <table className="w-full table-fixed border-collapse">
            <thead className="sticky top-0 bg-sunken">
              <tr>
                <th scope="col" className={`${head} w-9 max-[599px]:w-7`}>#</th>
                <th scope="col" className={head}>My view</th>
                <th scope="col" className={head}>Board order</th>
                <th scope="col" className={`${head} w-[5.5rem] max-[599px]:hidden`}>For you</th>
              </tr>
            </thead>
            <tbody>
              {compareLaneOrders(mine, board).map((r) => (
                <tr key={r.mine.id} className="border-t border-line align-top">
                  <td className="px-2 max-[599px]:px-1.5 py-1.5 tabular-nums text-fg-tertiary">{r.place}</td>
                  <th scope="row" className="px-2 max-[599px]:px-1.5 py-1.5 text-left font-semibold text-fg">
                    <LaneName lane={r.mine} />
                    {/* A phone has no room for a fourth column: names would break mid-word. */}
                    <span className="block text-xs font-normal text-fg-secondary min-[600px]:hidden">{shift(r.higherBy)}</span>
                  </th>
                  <td className="px-2 max-[599px]:px-1.5 py-1.5 text-fg-secondary"><LaneName lane={r.board} /></td>
                  <td className={`px-2 py-1.5 max-[599px]:hidden ${r.higherBy === 0 ? "text-fg-tertiary" : "text-fg"}`}>
                    {shift(r.higherBy)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" className={buttonClasses("quiet")} onClick={onClose}>Close</button>
          <button type="button" className={buttonClasses("secondary")} onClick={onReset}>Reset to board order</button>
        </div>
      </div>
    </ModalWrapper>
  );
}
