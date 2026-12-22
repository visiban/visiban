import { useEffect } from "react";
import ModalWrapper from "../shared/ModalWrapper";
import type { Card, Column } from "../../types";
import { staleWhyText } from "../../utils/staleClock";
import { isWaiting } from "../../utils/cardWaiting";
import { effectiveStaleDays } from "../../utils/staleness";

interface Props {
  card: Card;
  column: Column;
  boardStalenessDays: number;
  userDateFormat: string;
  /** Viewers who can configure columns see the admin text and a Change link (#3200). */
  canConfigureColumns: boolean;
  onClose: () => void;
  /** "Change": opens Board settings > Rules & limits at the stale threshold. */
  onChange?: () => void;
}

/**
 * "Why is this stale?" for one card (#3200), from the card menu: a centered dialog on a desktop and
 * a bottom sheet below 640px (`ModalWrapper placement="bottom"`: focus trap, Escape and backdrop
 * dismissal, focus restore). The text is built in `utils/staleness` so the tooltip, the opened
 * card and this agree; the source is "set on this column" or "board default", never a person.
 */
export default function StaleWhyDialog({ card, column, boardStalenessDays, userDateFormat, canConfigureColumns, onClose, onChange }: Props) {
  const text = staleWhyText(card, column, boardStalenessDays, userDateFormat, canConfigureColumns);
  // A live update can leave nothing to explain (the card reached a done column): tell the owner to
  // drop its id, so the dialog cannot reopen by itself if the card comes back.
  useEffect(() => { if (text === null) onClose(); }, [text, onClose]);
  if (text === null) return null;
  const limit = effectiveStaleDays(column, boardStalenessDays);
  return (
    <ModalWrapper open onClose={onClose} title="Why is this stale?" maxWidth="max-w-sm" placement="bottom">
      <div data-testid="stale-why-dialog" className="flex flex-col gap-3">
        <p className="text-sm text-fg">{text}</p>
        {/* The admin text already ends with the source ("set on this column"), so only the link is added here. */}
        {/* #1842: no Change while the card waits; the threshold is not what holds the alert back. */}
        {canConfigureColumns && limit !== null && onChange && !isWaiting(card) && (
          <p className="text-xs text-fg-secondary">
            {(
              <button
                type="button"
                className="inline-flex items-center rounded px-1 text-info underline underline-offset-2 focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
                onClick={() => { onClose(); onChange(); }}
              >
                Change
              </button>
            )}
          </p>
        )}
        <button
          type="button"
          className="self-end px-3 py-2 text-sm rounded border border-line-strong text-fg hover:bg-surface-hover max-sm:min-h-11 max-sm:w-full focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    </ModalWrapper>
  );
}
