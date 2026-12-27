import type { ReactNode } from "react";
import { waitingExcludedText } from "../../utils/attentionReasons";
import type { AttentionRow } from "./attentionRows";

/**
 * The full "Needs attention" list (#1358): the body and footer shared by the desktop panel and the
 * phone sheet. The surface, its heading, and closing it are AttentionStrip's.
 */
interface BodyProps {
  rows: AttentionRow[];
  phone?: boolean;
  /** Status text and its action, above the rows. */
  status?: ReactNode;
  onSelect: (row: AttentionRow) => void;
}

export const ATTENTION_TONE = { danger: "text-danger", warning: "text-warning" } as const;

export function AttentionPanelBody({ rows, phone = false, status, onSelect }: BodyProps) {
  return (
    // The sheet scrolls as a whole; only the floating panel has its own scroller, padded so it never cuts a row's focus ring.
    <div className={phone ? "space-y-2 pt-1" : "relative flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 pt-1 pb-3 space-y-2"} data-testid="attention-panel-body">
      {status}
      {rows.length > 0 && (
        <ul className="space-y-2" aria-label="Cards that need attention">
          {rows.map((row) => (
            <li key={row.uid}>
              <button
                type="button"
                aria-disabled={row.gone || undefined}
                onClick={() => onSelect(row)}
                data-testid="attention-row"
                className={`w-full min-h-11 flex flex-col items-start gap-0.5 rounded-md border border-line bg-sunken px-3 py-2 text-left transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                  row.departed ? "opacity-75" : ""
                } ${row.gone ? "cursor-default" : "hover:border-line-emphasis"}`}
              >
                <span className="max-w-full text-sm font-medium text-fg truncate" title={row.title}>{row.title}</span>
                <span className="max-w-full text-xs text-fg-secondary truncate" title={row.where}>{row.where}</span>
                {row.departed ? (
                  <span className="text-xs text-fg-secondary">{row.departed}</span>
                ) : row.reasons.map((reason) => (
                  <span key={reason.text} className="max-w-full text-xs">
                    <span className={`block break-words ${ATTENTION_TONE[reason.tone]}`}>{reason.text}</span>
                    {reason.detail && <span className="block text-fg-secondary">{reason.detail}</span>}
                  </span>
                ))}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

interface FooterProps {
  shown: number;
  total: number;
  waitingExcluded: number;
  periodDays: number;
  phone?: boolean;
  onOpenAnalytics: () => void;
}

export function AttentionPanelFooter({ shown, total, waitingExcluded, periodDays, phone = false, onOpenAnalytics }: FooterProps) {
  return (
    <div className={`${phone ? "mt-3 py-3" : "p-3"} border-t border-line text-xs text-fg-secondary space-y-1`} data-testid="attention-panel-footer">
      {total > shown && <p>Showing {shown} of {total}.</p>}
      {waitingExcluded > 0 && <p>{waitingExcludedText(waitingExcluded)}</p>}
      <p>Last {periodDays} days. Ignores board filters.</p>
      <button
        type="button"
        onClick={onOpenAnalytics}
        className={`text-info underline hover:no-underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${phone ? "min-h-11" : "max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"}`}
      >
        Open in Analytics
      </button>
    </div>
  );
}
