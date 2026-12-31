import { Fragment, useEffect, useId, useRef, useState } from "react";
import type { BoardViewDiff, BoardViewReason } from "../../utils/boardViewDiff";
import Tooltip from "../Common/Tooltip";
import { linkButton } from "./LaneOrderControl";

interface Props {
  view: BoardViewDiff;
  /** Clears the sort and filters in one step; gets the pressed button, which unmounts with this line. */
  onClear: (button: HTMLButtonElement) => void;
}

function Reason({ reason }: { reason: BoardViewReason }) {
  if (reason.kind === "saved") {
    return (
      <>
        <Tooltip content={reason.name ?? reason.text} describe={false}>
          <span data-testid="your-view-saved-filter" className="inline-block max-w-[10rem] lg:max-w-[16rem] truncate align-bottom">{reason.name}</span>
        </Tooltip>
        {reason.changed && " (changed)"}
      </>
    );
  }
  if (reason.kind === "stale" || reason.kind === "unmet") {
    return <>{reason.kind === "stale" ? "Stale" : "Unmet entry"} in <span className="inline-block max-w-[10rem] truncate align-bottom">{reason.name}</span></>;
  }
  return <>{reason.text}</>;
}

/**
 * #2711 — "Your view: sorted by Seats total, high to low · 2 filters", with one Clear. The one line that says
 * this viewer's board differs from the shared board, and why (`describeBoardView`). It announces nothing:
 * BoardView announces a view a link opened, and the Undo toast announces a clear.
 */
export default function YourViewIndicator({ view, onClear }: Props) {
  const id = `your-view-${useId().replace(/:/g, "")}`;
  const label = view.fromLink ? "Opened from a link" : "Your view";
  return (
    <div data-testid="your-view" role="group" aria-labelledby={id} className="flex items-center gap-x-2 min-w-0 text-xs text-fg-secondary">
      <span className="shrink-0 font-medium text-fg"><span id={id}>{label}</span><span aria-hidden="true">:</span></span>
      <span data-testid="your-view-reasons" title={`${label}: ${view.reasons.map((r) => r.text).join(" · ")}`} className="min-w-0 min-[600px]:truncate max-[599px]:line-clamp-2">
        {view.reasons.map((r, i) => <Fragment key={r.kind}>{i > 0 && " · "}<Reason reason={r} /></Fragment>)}
      </span>
      <Tooltip content="Lane collapse, hidden lanes and columns stay as they are." wrap>
        <button
          type="button"
          aria-label={view.clearLabel}
          onClick={(e) => onClear(e.currentTarget)}
          className={`${linkButton} ml-auto min-w-11 [@media(pointer:coarse)]:min-h-11`}
        >
          <span className="max-[599px]:hidden">{view.clearLabel}</span>
          <span aria-hidden="true" className="min-[600px]:hidden">Clear</span>
        </button>
      </Tooltip>
    </div>
  );
}

const LINK_ANNOUNCE_CLEAR_MS = 3000;

/**
 * Says once that a link opened a personal view (#2711). Mount it empty and always: a live region that mounts
 * already filled is not announced reliably. The text goes away again so nobody reads it later as current.
 */
export function LinkedViewAnnouncer({ text }: { text: string }) {
  const [said, setSaid] = useState("");
  const done = useRef(false);
  useEffect(() => {
    // A new link-opened view in the same mounted board is said again once the text has gone empty.
    if (!text) { done.current = false; return; }
    if (done.current) return;
    const t = setTimeout(() => { done.current = true; setSaid(text); }, 100);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => {
    if (!said) return;
    const t = setTimeout(() => setSaid(""), LINK_ANNOUNCE_CLEAR_MS);
    return () => clearTimeout(t);
  }, [said]);
  return <p role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="linked-view-announcement">{said}</p>;
}
