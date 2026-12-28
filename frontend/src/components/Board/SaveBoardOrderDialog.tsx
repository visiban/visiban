import { useState } from "react";
import ModalWrapper from "../shared/ModalWrapper";
import { buttonClasses } from "../Page/buttonClasses";
import type { BoardOrderPreviewRow } from "../../utils/boardOrder";
import { boardOrderAudience } from "../../utils/boardOrder";

/** What a save attempt came to. A conflict names who changed the order (null when unknown). */
export type SaveBoardOrderOutcome = { ok: true } | { ok: false; conflict?: { changedBy: string | null } };

interface Props {
  memberCount: number;
  heading: string;
  rows: BoardOrderPreviewRow[];
  /** Lanes the lane filters hide; they are saved too. */
  hiddenCount: number;
  /** Set when a card filter shapes a card-based sort key: the field and the filters, as chip labels. */
  cardFilters: { field: string; filters: string[] } | null;
  onSave: () => Promise<SaveBoardOrderOutcome>;
  onClose: () => void;
  /** The Lanes control: focus returns there on every close (the opener left with the popover). */
  restoreFocusTo: () => HTMLElement | null;
  /** "Pinned lanes are saved at the top." Off for a restore, which writes an earlier order with no pins (#2699). */
  pinnedNote?: boolean;
}

/**
 * "Save this as the board order?" (#2699, canvas screen 3). The preview is the
 * order on screen, so lanes never move when the save completes. While the
 * request is out both buttons are `aria-disabled` and Escape and the backdrop
 * are held. A failure or a conflict keeps the dialog open with the message in
 * an always-mounted alert slot beside the buttons.
 */
export default function SaveBoardOrderDialog({ memberCount, heading, rows, hiddenCount, cardFilters, onSave, onClose, restoreFocusTo, pinnedNote = true }: Props) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "danger" | "warn"; text: string } | null>(null);
  const close = () => { if (!saving) onClose(); };
  const save = async () => {
    if (saving) return;
    setSaving(true);
    setMessage(null);
    const outcome = await onSave();
    setSaving(false);
    if (outcome.ok) return;
    if (outcome.conflict) {
      const name = outcome.conflict.changedBy;
      setMessage({
        tone: "warn",
        text: name
          ? `${name} changed the board order a moment ago. The preview now starts from ${name}'s order.`
          : "Another admin changed the board order a moment ago. The preview now starts from their order.",
      });
    } else {
      setMessage({ tone: "danger", text: "Failed to save board order. Please try again." });
    }
  };
  const held = saving ? "opacity-40 cursor-not-allowed" : "";
  return (
    <ModalWrapper open onClose={close} title="Save this as the board order?" maxWidth="max-w-lg" dismissable={!saving} restoreFocusTo={restoreFocusTo}>
      <div className="flex flex-col gap-3.5 text-sm" data-save-board-order>
        <p className="m-0 text-fg-secondary">
          This changes the lane order for {boardOrderAudience(memberCount)}. People who sort their own view keep their sort.
        </p>
        {cardFilters && (
          <p className="m-0 flex items-start gap-2 rounded-md border border-line-strong px-2.5 py-2 text-fg" data-card-filter-line>
            <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" className="mt-0.5 shrink-0 text-fg-secondary"><path d="M2 4h12M4.5 8h7M6.5 12h3" /></svg>
            <span className="min-w-0">{cardFilters.field} is counting only cards that match your filters: <span className="font-semibold">{cardFilters.filters.join(", ")}</span>.</span>
          </p>
        )}
        <div className="flex flex-col gap-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary">{heading}</span>
          {/* A focusable scroll region, so a keyboard user can scroll a long preview. */}
          <ol aria-label="New board order" tabIndex={0} className="m-0 flex max-h-[min(300px,40dvh)] list-none flex-col gap-0.5 relative overflow-y-auto rounded-lg bg-canvas p-1.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
            {rows.map((r) => (
              <li key={r.lane.id} className="flex min-h-[30px] items-center gap-2.5 px-2 text-[13px]">
                <span className="w-4 shrink-0 tabular-nums text-fg-tertiary">{r.place}</span>
                <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ background: r.lane.color }} />
                <span className="min-w-[8ch] flex-1 break-words font-semibold text-fg">{r.lane.name}</span>
                {r.notes.length > 0 && <span className="min-w-0 break-words text-fg-tertiary">{r.notes.join(" · ")}</span>}
                <span className={`min-w-16 shrink-0 text-right ${r.stays ? "text-fg-tertiary" : "text-fg"}`}>{r.delta}</span>
              </li>
            ))}
          </ol>
        </div>
        {(hiddenCount > 0 || pinnedNote) && (
          <p className="m-0 text-[13px] text-fg-secondary">
            {hiddenCount > 0 && <>Includes {hiddenCount} {hiddenCount === 1 ? "lane" : "lanes"} your filters are hiding. </>}
            {pinnedNote && "Pinned lanes are saved at the top."}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {/* Always mounted, so the failure and conflict messages are announced when they appear. */}
          <p role="alert" className={`m-0 min-w-0 flex-1 basis-[220px] text-[13px] ${message?.tone === "warn" ? "text-warning" : "text-danger"}`}>
            {message?.text}
          </p>
          <button type="button" aria-disabled={saving || undefined} className={buttonClasses("quiet", { className: held })} onClick={close}>Cancel</button>
          {/* Focus starts here: the save can be undone (canvas 3a). */}
          <button type="button" autoFocus aria-disabled={saving || undefined} className={`${buttonClasses("primary")} ${held}`} onClick={() => { void save(); }}>
            {saving ? "Saving…" : "Save board order"}
          </button>
        </div>
      </div>
    </ModalWrapper>
  );
}
