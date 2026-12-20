import { useEffect, useRef, useState } from "react";
import type { CardAttachment, CardComment, EffectiveBoardMember } from "../../types";
import RichCommentEditor from "./RichCommentEditor";
import { plainToMarkdown } from "../../utils/richComment";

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
  removedImageIds,
}: CommentEditFormProps) {
  const [draft, setDraft] = useState(() => (initialFormat === "markdown" ? initialBody : plainToMarkdown(initialBody)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const uploaded = useRef<number[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  const wasConfirming = useRef(false);
  // "Keep editing" (button or Escape) returns focus to the editor, where the person was typing.
  useEffect(() => {
    if (wasConfirming.current && !confirmDiscard) {
      rootRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
    }
    wasConfirming.current = confirmDiscard;
  }, [confirmDiscard]);

  const blank = draft.trim() === "";

  const save = async () => {
    // Re-entry guard: a double Ctrl+Enter sends one PATCH.
    if (saving || blank) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
    } catch (err) {
      // A refused body says why (an image whose file was removed since): retrying would not help.
      setError(bodyRefusal(err) ?? "Couldn't save your edit. Please try again.");
      setSaving(false);
    }
  };
  const cancel = () => {
    if (uploaded.current.length && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onCancel();
  };
  const discard = () => {
    onDiscardImages?.(uploaded.current);
    uploaded.current = [];
    onCancel();
  };
  const count = uploaded.current.length;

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
      <RichCommentEditor
        value={draft}
        onChange={setDraft}
        members={members}
        attachments={attachments}
        removedIds={removedImageIds}
        onUploadImage={onUploadImage ? async (file) => {
          const att = await onUploadImage(file);
          if (att) uploaded.current.push(att.id);
          return att;
        } : undefined}
        onUploadFiles={onUploadFiles}
        ariaLabel="Edit comment"
        autoFocus
      />
      {confirmDiscard ? (
        <div role="alertdialog" aria-label="Discard draft" className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-fg-secondary">{`Discard the draft and its ${count} ${count === 1 ? "image" : "images"}?`}</span>
          <button type="button" autoFocus onClick={discard} className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-2.5 py-1 rounded bg-danger-bg hover:bg-danger-bg-hover text-on-danger font-medium focus:outline-none focus:ring-2 focus:ring-danger-emphasis">Discard</button>
          <button type="button" onClick={() => setConfirmDiscard(false)} className="max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-2 py-1 rounded text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Keep editing</button>
        </div>
      ) : (
        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || blank}
            className="max-sm:min-h-11 max-sm:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 px-2.5 py-1 rounded bg-button-primary hover:bg-button-primary-hover text-on-primary font-medium transition disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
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
        </div>
      )}
    </div>
  );
}
