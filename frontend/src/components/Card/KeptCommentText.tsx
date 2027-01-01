import { useEffect, useRef, useState } from "react";
import { InlineConfirm } from "../Page";
import { useConfirmAnnouncement } from "../../hooks/useConfirmAnnouncement";

const BUTTON = "max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-2.5 py-1 rounded text-xs transition focus:outline-none focus:ring-2";

/**
 * Comment text that can no longer be sent, after a role drop (#3700): read-only, with Copy text and
 * Discard text, and nothing that posts. The counterpart of the description editor's locked state (#3662).
 * `onDiscard` removes this block, so the caller moves focus somewhere stable.
 */
export default function KeptCommentText({ text, kind, onDiscard }: { text: string; kind: "comment" | "edit"; onDiscard: () => void }) {
  const [copied, setCopied] = useState<null | "done" | "failed">(null);
  const [confirming, setConfirming] = useState(false);
  const note = kind === "comment"
    ? "You can no longer comment on this card. Your unsent comment wasn't posted: copy it before you leave."
    : "You can no longer comment on this card. Your edit wasn't saved: copy it before you leave.";
  useConfirmAnnouncement(note);
  // Keep it (or Escape) returns focus to the button that opened the question.
  const discardRef = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (wasConfirming.current && !confirming) discardRef.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);
  const copy = async () => {
    setCopied(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied("done");
    } catch {
      setCopied("failed");
    }
  };
  return (
    <div
      className="flex flex-col gap-1.5"
      data-testid={`kept-comment-${kind}`}
      onKeyDown={(e) => {
        // Escape in the discard question means "Keep it": it never discards, and never closes the card.
        if (e.key !== "Escape" || !confirming) return;
        e.preventDefault();
        e.stopPropagation();
        setConfirming(false);
      }}
    >
      <p className="text-xs text-warning-on-tint">{note}</p>
      <div
        tabIndex={0}
        role="group"
        aria-label={kind === "comment" ? "Unsent comment" : "Unsaved comment edit"}
        className="relative max-h-24 overflow-y-auto whitespace-pre-wrap break-words rounded border border-line bg-surface-hover px-2 py-1 text-sm text-fg select-text focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
      >
        {text}
      </div>
      {confirming ? (
        <InlineConfirm message="Discard this text?" actionLabel="Discard" cancelLabel="Keep it" onConfirm={onDiscard} onCancel={() => setConfirming(false)} />
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2">
          <p role="status" aria-live="polite" aria-atomic="true" className={copied ? "mr-auto text-xs text-fg-secondary" : "sr-only"}>
            {copied === "done" ? "Copied" : copied === "failed" ? "Couldn't copy. Select the text instead." : ""}
          </p>
          <button ref={discardRef} type="button" onClick={() => setConfirming(true)} className={`${BUTTON} focus:ring-danger-emphasis text-fg-secondary hover:text-fg hover:bg-surface-hover`}>Discard text</button>
          <button type="button" onClick={() => void copy()} className={`${BUTTON} focus:ring-primary-emphasis bg-button-primary hover:bg-button-primary-hover text-on-primary font-medium`}>Copy text</button>
        </div>
      )}
    </div>
  );
}
