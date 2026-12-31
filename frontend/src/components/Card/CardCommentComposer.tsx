import { useEffect, useRef, useState } from "react";
import type { CardAttachment, EffectiveBoardMember } from "../../types";
import RichCommentEditor from "./RichCommentEditor";
import DiscardDraftQuestion from "./DiscardDraftQuestion";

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
  /**
   * The phone sheet's pinned form (#3530): while the box is empty and unfocused the demo note is screen-reader
   * only (Post still names it through aria-describedby), and the empty status line takes no gap, so the pinned
   * stack stays one row tall. The note shows once the box has focus or text, or Post is tapped.
   */
  phoneSheet?: boolean;
  tourStep?: string;
  /**
   * Set while the sheet asks "Discard the draft and its N images?" (#3268): N inline images were
   * uploaded into this draft and it is being closed or emptied. Keep editing is the default.
   */
  discardImageCount?: number;
  onDiscardDraft?: () => void;
  onKeepEditing?: () => void;
  /** An inline image is uploading (true) or none is: the sheet keeps the box on screen meanwhile (#3561). */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * The card's one comment draft as a text box and its button (#3198). It holds no state: the sheet
 * renders it on the Card tab (pinned) and on Comments and history, both over the same `value`, so
 * text typed in one shows in the other and a post clears both.
 */
export default function CardCommentComposer({ value, onChange, onSubmit, members, attachments, onUploadImage, onUploadFiles, removedImageIds, error, demoMode, demoReason, idSuffix, buttonLabel = "Comment", className = "", compact = false, phoneSheet = false, tourStep, discardImageCount, onDiscardDraft, onKeepEditing, onBusyChange }: Props) {
  const reasonId = `card-comment-demo-reason-${idSuffix}`;
  const rootRef = useRef<HTMLDivElement>(null);
  const confirming = discardImageCount !== undefined;
  const wasConfirming = useRef(false);
  // "Keep editing" (button or Escape) returns focus to the editor, as in CommentEditForm.
  useEffect(() => {
    if (wasConfirming.current && !confirming) {
      rootRef.current?.querySelector<HTMLElement>('[contenteditable="true"], textarea')?.focus();
    }
    wasConfirming.current = confirming;
  }, [confirming]);
  const discardPrompt = confirming && (
    <DiscardDraftQuestion count={discardImageCount} onDiscard={() => onDiscardDraft?.()} onKeep={() => onKeepEditing?.()} />
  );
  // #3297: a Post while an inline image is still uploading would post without it and drop the
  // image into the next draft, so it waits and says why.
  const [uploading, setUploading] = useState(0);
  const busy = uploading > 0;
  useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);
  const [waitNotice, setWaitNotice] = useState<null | "wait" | "ready">(null);
  // The phone sheet's quiet demo note (#3530), once a tap on Post has asked why it is off.
  const [demoRevealed, setDemoRevealed] = useState(false);
  // The wait line turns into "ready" when the upload lands, so it never clears without a word.
  useEffect(() => { if (uploading === 0) setWaitNotice((n) => (n === "wait" ? "ready" : n)); }, [uploading]);
  const submit = () => {
    if (uploading > 0) { setWaitNotice("wait"); return; }
    setWaitNotice(null);
    onSubmit();
  };
  const button = (
    <button
      type="button"
      // A tap on the refused Post shows the demo reason (#3530 ux-review): touch browsers such as iOS Safari do not
      // focus a button on tap, so focus-within alone would leave the refusal unexplained.
      onClick={() => { if (demoMode) setDemoRevealed(true); submit(); }}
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
      onSubmit={submit}
      onUploadingChange={setUploading}
      members={members}
      attachments={attachments}
      removedIds={removedImageIds}
      onUploadImage={demoMode ? undefined : onUploadImage}
      onUploadFiles={onUploadFiles}
      demoMode={demoMode}
      compact={compact}
      placeholder="Add a comment… (Enter to submit, @ to mention)"
      ariaLabel="Add a comment"
      className="w-full max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
    />
  );
  const quietDemo = phoneSheet && value.trim() === "" && !demoRevealed;
  const demo = demoMode && <p id={reasonId} className={`text-xs text-fg-muted ${quietDemo ? "sr-only group-focus-within/composer:not-sr-only" : ""}`}>{demoReason}</p>;
  // The live region stays mounted so a failure is announced; compact reserves no height for it until there is one.
  const status = (
    <p role="status" aria-live="polite" aria-atomic="true" className={compact ? `text-xs ${phoneSheet ? "empty:-mt-2 phone-land:empty:-mt-1" : ""}` : "text-xs min-h-4"}>
      {error ? <span className="text-danger">{error}</span> : waitNotice && <span className="text-fg-secondary">{waitNotice === "wait" ? "Wait for the image to finish uploading, then post." : "Image added. You can post now."}</span>}
    </p>
  );
  return (
    <div
      ref={rootRef}
      data-tour-step={tourStep}
      data-paste-target="comment"
      data-testid={`comment-composer-${idSuffix}`}
      className={`group/composer flex flex-col gap-2 ${compact ? "phone-land:gap-1" : ""} ${className}`}
      onKeyDown={(e) => {
        // Escape in the discard question means "Keep editing": it never discards or closes the sheet.
        if (confirming && e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onKeepEditing?.();
        }
      }}
    >
      {compact ? (
        <>
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1">{box}</div>
            {!confirming && button}
          </div>
          {discardPrompt}
          {demo}
          {status}
        </>
      ) : (
        <>
          {box}
          {demo}
          {status}
          {discardPrompt || <div className="flex justify-end">{button}</div>}
        </>
      )}
    </div>
  );
}
