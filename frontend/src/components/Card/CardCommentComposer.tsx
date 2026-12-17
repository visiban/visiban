import type { ComponentProps } from "react";
import MentionTextarea from "./MentionTextarea";

interface Props {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  members: ComponentProps<typeof MentionTextarea>["members"];
  error: string | null;
  demoMode: boolean;
  demoReason: string;
  /** Distinguishes the two instances' ids (the Card tab's pinned one and Comments and history's). */
  idSuffix: string;
  /** The button label: Comment on Comments and history, Post on the Card tab. */
  buttonLabel?: string;
  className?: string;
  tourStep?: string;
}

/**
 * The card's one comment draft as a text box and its button (#3198). It holds no state: the sheet
 * renders it on the Card tab (pinned) and on Comments and history, both over the same `value`, so
 * text typed in one shows in the other and a post clears both.
 */
export default function CardCommentComposer({ value, onChange, onSubmit, members, error, demoMode, demoReason, idSuffix, buttonLabel = "Comment", className = "", tourStep }: Props) {
  const reasonId = `card-comment-demo-reason-${idSuffix}`;
  return (
    <div data-tour-step={tourStep} data-testid={`comment-composer-${idSuffix}`} className={`flex flex-col gap-2 ${className}`}>
      <MentionTextarea
        value={value}
        onChange={onChange}
        onSubmit={onSubmit}
        members={members}
        placeholder="Add a comment… (Enter to submit, @ to mention)"
        ariaLabel="Add a comment"
        rows={2}
        className="w-full text-sm bg-surface border border-line rounded px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent resize-none text-fg-secondary placeholder-fg-muted"
      />
      {demoMode && <p id={reasonId} className="text-xs text-fg-muted">{demoReason}</p>}
      <p role="status" aria-live="polite" aria-atomic="true" className="text-xs min-h-4">
        {error && <span className="text-danger">{error}</span>}
      </p>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={onSubmit}
          aria-disabled={demoMode ? true : undefined}
          aria-describedby={demoMode ? reasonId : undefined}
          className={`max-sm:min-h-11 text-sm bg-button-primary text-on-primary px-4 py-1.5 rounded transition font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${demoMode ? "opacity-40 cursor-not-allowed" : "hover:bg-button-primary-hover"}`}
        >
          {buttonLabel}
        </button>
      </div>
    </div>
  );
}
