import { useEffect, useId, useRef, useState } from "react";
import type { CardAttachment, CardComment, EffectiveBoardMember } from "../../types";
import RichCommentEditor from "./RichCommentEditor";
import DiscardDraftQuestion from "./DiscardDraftQuestion";
import { plainToMarkdown } from "../../utils/richComment";
import { mayHaveSaved, readEditDraft, unusedBy, writeEditDraft } from "./commentDraft";
import CommentBody from "./CommentBody";
import { useConfirmAnnouncement } from "../../hooks/useConfirmAnnouncement";
import { useLateFailure } from "../../hooks/useLateFailure";
import type { ReportActionFailure } from "../../utils/fieldSaveFailure";

interface CommentEditFormProps {
  initialBody: string;
  /** The stored format: a `plain` body is opened as literal text, never parsed as Markdown. */
  initialFormat?: CardComment["body_format"];
  /** Saves the new Markdown body; reject to keep the form open with an error. */
  onSave: (body: string) => Promise<void>;
  onCancel: () => void;
  members?: EffectiveBoardMember[];
  attachments?: CardAttachment[];
  onUploadImage?: (file: File) => Promise<CardAttachment | null>;
  onUploadFiles?: (files: File[]) => void;
  /** Removes images uploaded by this edit when the draft is discarded. */
  onDiscardImages?: (ids: number[]) => void;
  /** Attachment ids deleted since (an upload's Undo): their images leave the draft (#3268). */
  removedImageIds?: ReadonlySet<number>;
  /** A save refused after this form closed (#3528). */
  onLateFailure?: ReportActionFailure;
  /** Where the unsaved edit is kept for this tab (#3700); absent keeps nothing. */
  draftKey?: string;
  /** The comment as it is saved now, shown when it changed since the kept edit began. */
  comment?: CardComment;
}

/** The server's reason for refusing the body (a 400 on `body`), else null. */
function bodyRefusal(err: unknown): string | null {
  const res = (err as { response?: { status?: number; data?: { body?: unknown } } } | null)?.response;
  const reason = Array.isArray(res?.data?.body) ? res.data.body[0] : res?.data?.body;
  return res?.status === 400 && typeof reason === "string" && reason ? reason : null;
}

/**
 * Inline editor for your own comment (#3136), the rich editor since #3268. Enter with Ctrl or Cmd
 * saves (Enter alone is a new line here), Escape cancels. Cancelling an edit that uploaded images
 * asks "Discard the draft and its N images?" first.
 */
export default function CommentEditForm({
  initialBody, initialFormat = "markdown", onSave, onCancel, members, attachments, onUploadImage, onUploadFiles, onDiscardImages,
  removedImageIds, onLateFailure, draftKey, comment,
}: CommentEditFormProps) {
  const send = useLateFailure(onSave, onLateFailure && ((err) => onLateFailure("Comment edit not saved", err, bodyRefusal(err) ?? undefined)), () => onLateFailure?.succeeded?.("Comment edit not saved"));
  const asMarkdown = (body: string) => (initialFormat === "markdown" ? body : plainToMarkdown(body));
  const [kept] = useState(() => readEditDraft(draftKey));
  const [draft, setDraft] = useState(() => kept?.draft ?? asMarkdown(initialBody));
  const [base, setBase] = useState(() => kept?.base ?? initialBody);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const uploaded = useRef<number[]>(kept?.uploads ?? []);
  // #3297: uploads still in flight. They count in the discard question, Save waits for them, and
  // one that lands after Discard is deleted, never left orphaned in Links and files.
  const [inFlight, setInFlight] = useState(0);
  // The ones still only this draft's: never one the saved comment uses (#3700).
  const ownUploads = () => unusedBy(uploaded.current, initialBody);
  const discarded = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const wasConfirming = useRef(false);
  // "Keep editing" (button or Escape) returns focus to the editor, where the person was typing.
  useEffect(() => {
    if (wasConfirming.current && !confirmDiscard) {
      rootRef.current?.querySelector<HTMLElement>('[contenteditable="true"], textarea')?.focus();
    }
    wasConfirming.current = confirmDiscard;
  }, [confirmDiscard]);

  const dirty = draft.trim() !== asMarkdown(initialBody).trim();
  const movedOn = base.trim() !== initialBody.trim();
  const changedElsewhere = movedOn && dirty && !saving;
  // An untouched edit follows a comment saved elsewhere, so Save never puts the old text back.
  useEffect(() => {
    if (!movedOn || saving || draft !== asMarkdown(base)) return;
    setBase(initialBody);
    setDraft(asMarkdown(initialBody));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- asMarkdown only reads initialFormat, which changes with initialBody
  }, [initialBody, movedOn, saving, draft, base]);
  // Written as it is typed: a session that ends or a card that closes asks nothing.
  useEffect(() => {
    const uploads = unusedBy(uploaded.current, initialBody);
    writeEditDraft(draftKey, dirty || uploads.length ? { draft, base, uploads } : null);
  }, [draftKey, draft, base, dirty, initialBody]);
  const restored = kept !== null && kept.draft.trim() !== asMarkdown(initialBody).trim();
  const note = changedElsewhere
    ? "This comment changed elsewhere since you began editing. Save replaces it; Cancel keeps theirs."
    : restored ? "Unsaved changes restored" : null;
  useConfirmAnnouncement(note);

  const blank = draft.trim() === "";
  const uploading = inFlight > 0;
  const waitId = useId();

  const save = async () => {
    // Re-entry guard: a double Ctrl+Enter sends one PATCH.
    if (saving || blank || uploading) return;
    setSaving(true);
    setError(null);
    try {
      await send(draft);
    } catch (err) {
      // The answer was lost: the comment may hold the images now, so they are no longer discarded.
      if (mayHaveSaved(err)) uploaded.current = unusedBy(uploaded.current, draft);
      // A refused body says why (an image whose file was removed since): retrying would not help.
      setError(bodyRefusal(err) ?? "Couldn't save your edit. Please try again.");
      setSaving(false);
    }
  };
  const cancel = () => {
    if ((ownUploads().length || uploading) && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    writeEditDraft(draftKey, null);
    onCancel();
  };
  const discard = () => {
    discarded.current = true;
    onDiscardImages?.(ownUploads());
    uploaded.current = [];
    writeEditDraft(draftKey, null);
    onCancel();
  };
  const count = ownUploads().length + inFlight;

  return (
    <div
      ref={rootRef}
      className="flex flex-col gap-1.5"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          // A child already used this Escape (the mention list closing, the link field): not ours.
          // Nor while saving, when Cancel is disabled too.
          if (e.defaultPrevented || saving) return;
          e.preventDefault();
          e.stopPropagation();
          // Escape in the discard question means "Keep editing": it never discards.
          if (confirmDiscard) setConfirmDiscard(false);
          else cancel();
        } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          void save();
        }
      }}
    >
      {note && <p className={`text-xs ${changedElsewhere ? "text-warning-on-tint" : "text-fg-secondary"}`} data-testid="comment-edit-note">{note}</p>}
      {changedElsewhere && comment && (
        <div className="rounded border border-line px-2 py-1" data-testid="comment-edit-theirs">
          <CommentBody comment={comment} attachments={attachments ?? []} />
        </div>
      )}
      <RichCommentEditor
        value={draft}
        onChange={setDraft}
        members={members}
        attachments={attachments}
        removedIds={removedImageIds}
        onUploadImage={onUploadImage ? async (file) => {
          setInFlight((n) => n + 1);
          try {
            const att = await onUploadImage(file);
            if (att && discarded.current) {
              onDiscardImages?.([att.id]);
              return null;
            }
            if (att) uploaded.current.push(att.id);
            return att;
          } finally {
            setInFlight((n) => n - 1);
          }
        } : undefined}
        onUploadFiles={onUploadFiles}
        ariaLabel="Edit comment"
        autoFocus
      />
      {confirmDiscard ? (
        <DiscardDraftQuestion count={count} onDiscard={discard} onKeep={() => setConfirmDiscard(false)} />
      ) : (
        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || blank}
            // A wait, not a refusal: Save stays focusable and says why in the line below (#3297 ux-review).
            aria-disabled={uploading || undefined}
            aria-describedby={uploading ? waitId : undefined}
            className={`max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 px-2.5 py-1 rounded bg-button-primary hover:bg-button-primary-hover text-on-primary font-medium transition disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${uploading ? "opacity-40 cursor-not-allowed" : ""}`}
          >
            {saving ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            onClick={cancel}
            disabled={saving}
            className="max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 px-2 py-1 rounded text-fg-secondary hover:text-fg hover:bg-surface-hover transition disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            Cancel
          </button>
          <p role="status" aria-live="polite" aria-atomic="true" className={error ? "text-danger" : "sr-only"}>{error}</p>
          <p id={waitId} role="status" aria-live="polite" className={uploading ? "text-fg-secondary" : "sr-only"}>{uploading ? "Wait for the image to finish uploading, then save." : ""}</p>
        </div>
      )}
    </div>
  );
}
