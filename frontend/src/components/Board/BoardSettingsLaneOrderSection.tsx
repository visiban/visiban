import { useCallback, useEffect, useState } from "react";
import { getLaneOrderSummary } from "../../api/boards";
import type { LaneOrderSummary } from "../../types";
import { buttonClasses } from "../Page/buttonClasses";

/**
 * Who last changed the board order, and how many members use their own (#2705, canvas 5c). Board admins only, read-only,
 * and a count: the server never says which members, so nothing here can.
 */
export default function BoardSettingsLaneOrderSection({ boardId }: { boardId: number }) {
  const [state, setState] = useState<LaneOrderSummary | "loading" | "failed">("loading");
  const load = useCallback(() => {
    let left = false;
    setState("loading");
    getLaneOrderSummary(boardId)
      // An answer without the numbers is a failure, not "0 of 0 members".
      .then((s) => { if (!left) setState(typeof s?.member_count === "number" && typeof s.own_order_count === "number" ? s : "failed"); })
      .catch(() => { if (!left) setState("failed"); });
    return () => { left = true; };
  }, [boardId]);
  useEffect(load, [load]);
  const s = typeof state === "string" ? null : state;
  const date = s?.last_changed_at ? new Date(s.last_changed_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : null;
  return (
    <section data-lane-order-summary>
      <h3 className="text-xs font-semibold text-fg-tertiary uppercase tracking-wide mb-2">Lane order</h3>
      {state === "loading" && <p role="status" className="text-sm text-fg-secondary">Loading lane order…</p>}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        {/* Always mounted, so a failure is a text change a screen reader announces (#3453). */}
        <p role="alert" className={state === "failed" ? "text-danger" : "sr-only"}>{state === "failed" ? "Failed to load lane order. Please try again." : null}</p>
        {state === "failed" && <button type="button" className={buttonClasses("quiet")} onClick={load}>Try again</button>}
      </div>
      {s && (
        <dl className="flex flex-col gap-1 text-sm">
          {s.last_changed_by && date && (
            <div className="flex flex-wrap gap-x-2">
              <dt className="text-fg-secondary">Board order</dt>
              <dd className="min-w-0 break-words text-fg">Last changed by {s.last_changed_by}, {date}</dd>
            </div>
          )}
          <div>
            <dt className="sr-only">Members with their own order</dt>
            <dd className="text-fg">{s.own_order_count} of {s.member_count} {s.member_count === 1 ? "member uses" : "members use"} their own lane order</dd>
          </div>
        </dl>
      )}
      <p className="mt-1 text-xs text-fg-secondary">Everyone else sees the board order. A personal order never changes the board for anyone else, and each person can reset their own.</p>
    </section>
  );
}
