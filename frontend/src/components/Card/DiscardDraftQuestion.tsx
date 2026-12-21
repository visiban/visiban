import { useId } from "react";

interface Props {
  /** Images uploaded into the draft (in flight included) that Discard deletes. */
  count: number;
  onDiscard: () => void;
  onKeep: () => void;
}

/**
 * "Discard the draft and its N images?" (#3268, #3297): one question for the new-comment composer
 * and the comment edit form. Keep editing is the default (focused on open) in both, and Tab and
 * Shift+Tab stay on its two buttons while it is open, as an `alertdialog` must. Escape is the
 * host's (it means Keep editing there).
 */
export default function DiscardDraftQuestion({ count, onDiscard, onKeep }: Props) {
  const textId = useId();
  return (
    <div
      role="alertdialog"
      aria-label="Discard draft"
      aria-describedby={textId}
      className="flex flex-wrap items-center gap-2 text-xs"
      onKeyDown={(e) => {
        if (e.key !== "Tab") return;
        const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = buttons[(at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length];
        e.preventDefault();
        next?.focus();
      }}
    >
      <span id={textId} className="text-fg-secondary">{`Discard the draft and its ${count} ${count === 1 ? "image" : "images"}?`}</span>
      <button type="button" onClick={onDiscard} className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-2.5 py-1 rounded bg-danger-bg hover:bg-danger-bg-hover text-on-danger font-medium focus:outline-none focus:ring-2 focus:ring-danger-emphasis">Discard</button>
      <button type="button" autoFocus onClick={onKeep} className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-2 py-1 rounded text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Keep editing</button>
    </div>
  );
}
