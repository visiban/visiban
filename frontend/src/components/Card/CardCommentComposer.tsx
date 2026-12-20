import type { CardAttachment, EffectiveBoardMember } from "../../types";
import RichCommentEditor from "./RichCommentEditor";

interface Props {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  members: EffectiveBoardMember[] | undefined;
  /** The card's files, to show inline images in the draft (#3268). */
  attachments?: CardAttachment[];
  /** Uploads a pasted, dropped or chosen image inline; absent where uploads are off or not allowed. */
  onUploadImage?: (file: File) => Promise<CardAttachment | null>;
  onUploadFiles?: (files: File[]) => void;
  /** Attachment ids deleted since (an upload's Undo): their images leave the draft. */
  removedImageIds?: ReadonlySet<number>;
  error: string | null;
  demoMode: boolean;
  demoReason: string;
  /** Distinguishes the two instances' ids (the Card tab's pinned one and Comments and history's). */
  idSuffix: string;
  /** The button label: Comment on Comments and history, Post on the Card tab. */
  buttonLabel?: string;
  className?: string;
  /** The Card tab's pinned form: Post beside the box and no reserved error line, so it takes little of a short sheet. */
  compact?: boolean;
  tourStep?: string;
}

/**
 * The card's one comment draft as a text box and its button (#3198). It holds no state: the sheet
 * renders it on the Card tab (pinned) and on Comments and history, both over the same `value`, so
 * text typed in one shows in the other and a post clears both.
 */
export default function CardCommentComposer({ value, onChange, onSubmit, members, attachments, onUploadImage, onUploadFiles, removedImageIds, error, demoMode, demoReason, idSuffix, buttonLabel = "Comment", className = "", compact = false, tourStep }: Props) {
  const reasonId = `card-comment-demo-reason-${idSuffix}`;
  const button = (
    <button
      type="button"
      onClick={onSubmit}
      aria-disabled={demoMode ? true : undefined}
      aria-describedby={demoMode ? reasonId : undefined}
      className={`max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm bg-button-primary text-on-primary px-4 py-1.5 rounded transition font-medium focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${demoMode ? "opacity-40 cursor-not-allowed" : "hover:bg-button-primary-hover"}`}
    >
      {buttonLabel}
    </button>
  );
  const box = (
    // The rich editor (#2896, #3268): mentions, links and inline images; Markdown out.
    <RichCommentEditor
      value={value}
      onChange={onChange}
      onSubmit={onSubmit}
      members={members}
      attachments={attachments}
      removedIds={removedImageIds}
      onUploadImage={demoMode ? undefined : onUploadImage}
      onUploadFiles={onUploadFiles}
      demoMode={demoMode}
      placeholder="Add a comment… (Enter to submit, @ to mention)"
      ariaLabel="Add a comment"
      className="w-full max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
    />
  );
  const demo = demoMode && <p id={reasonId} className="text-xs text-fg-muted">{demoReason}</p>;
  // The live region stays mounted so a failure is announced; compact reserves no height for it until there is one.
  const status = (
    <p role="status" aria-live="polite" aria-atomic="true" className={compact ? "text-xs" : "text-xs min-h-4"}>
      {error && <span className="text-danger">{error}</span>}
    </p>
  );
  return (
    <div data-tour-step={tourStep} data-paste-target="comment" data-testid={`comment-composer-${idSuffix}`} className={`flex flex-col gap-2 ${className}`}>
      {compact ? (
        <>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">{box}</div>
            {button}
          </div>
          {demo}
          {status}
        </>
      ) : (
        <>
          {box}
          {demo}
          {status}
          <div className="flex justify-end">{button}</div>
        </>
      )}
    </div>
  );
}
