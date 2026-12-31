import { useEffect, useId, useImperativeHandle, useRef, type Ref } from "react";
import type { EffectiveBoardMember } from "../../types";
import { filesToTake, textOfHtml } from "./cardPaste";
import MentionTextarea from "./MentionTextarea";

export interface MarkdownSourceHandle {
  /** Puts Markdown at the cursor: an image that finished uploading. */
  insert: (markdown: string) => void;
}

const IMAGE = /!\[(?:\\.|[^\]\\])*\]\(attachment:([1-9]\d{0,18})\)/g;

/**
 * The plain Markdown field both rich editors fall back to when their text holds something the rich
 * editor cannot keep (#3661), such as a table: the stored text is edited as it is, so nothing else in
 * it changes. @mentions, pasted images and an upload's Undo work as in the rich editor.
 */
export default function MarkdownSourceField({
  value, onChange, onSubmit, members = [], ariaLabel, removedIds, insertFiles, readOnly = false, caret, compact = false, className = "", noteClassName = "", ref,
}: {
  value: string;
  onChange: (markdown: string) => void;
  onSubmit?: () => void;
  members?: EffectiveBoardMember[];
  ariaLabel: string;
  /** Attachment ids deleted since (an upload's Undo): their images leave the text. */
  removedIds?: ReadonlySet<number>;
  /** The host editor's inline upload; true when it took the files. */
  insertFiles: (files: File[]) => boolean;
  readOnly?: boolean;
  /** Takes focus on mount with the cursor here; null leaves focus where it is. */
  caret: number | null;
  /** The Card tab's pinned composer: a short note and a low box, so it does not cover the card. */
  compact?: boolean;
  className?: string;
  noteClassName?: string;
  ref?: Ref<MarkdownSourceHandle>;
}) {
  const noteId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const field = () => rootRef.current?.querySelector("textarea") ?? null;
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };

  useEffect(() => {
    const el = field();
    if (caret === null || !el) return;
    el.focus();
    el.setSelectionRange(caret, caret);
    if (caret >= el.value.length) el.scrollTop = el.scrollHeight;
    // Only the cursor it opened with; later edits own theirs.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- see above
  }, []);

  useImperativeHandle(ref, () => ({
    insert: (markdown) => {
      const text = latest.current.value;
      const at = field()?.selectionEnd ?? text.length;
      latest.current.onChange(text.slice(0, at) + markdown + text.slice(at));
    },
  }), []);

  useEffect(() => {
    if (!removedIds?.size) return;
    const next = latest.current.value.replace(IMAGE, (image, id: string) => (removedIds.has(Number(id)) ? "" : image));
    if (next !== latest.current.value) latest.current.onChange(next);
  }, [removedIds]);

  // The shared rule (`filesToTake`): a file beside text is not uploaded, and the text is what lands.
  const take = (e: React.ClipboardEvent | React.DragEvent, data: DataTransfer, dropped: boolean) => {
    if (readOnly) return;
    const files = filesToTake(data);
    if (files.length) {
      if (insertFiles(files)) e.preventDefault();
      return;
    }
    if (!data.files?.length) return;
    // Pasted plain text is the browser's own paste. A drop is put in here, because the sheet takes a
    // drop that carries files, and so is text that came only as HTML, which a text field ignores.
    const plain = data.getData("text/plain");
    if (plain && !dropped) return;
    const text = plain || textOfHtml(data.getData("text/html")).trim();
    const el = field();
    if (!text || !el) return;
    e.preventDefault();
    const { selectionStart: from, selectionEnd: to } = el;
    const before = latest.current.value.slice(0, from) + text;
    latest.current.onChange(before + latest.current.value.slice(to));
    setTimeout(() => el.setSelectionRange(before.length, before.length), 0);
  };
  return (
    <div ref={rootRef} role="presentation" onPaste={(e) => take(e, e.clipboardData, false)} onDrop={(e) => take(e, e.dataTransfer, true)}>
      {/* Read-only, the host says why; "you're editing" would contradict it. */}
      {!readOnly && (
        <p id={noteId} data-testid="markdown-source-note" className={`text-xs text-fg-secondary ${noteClassName}`}>
          {compact ? "Editing as Markdown, to keep a table or similar." : "The toolbar editor can't keep some of this text, such as a table, so you're editing its Markdown. Only what you type changes."}
          {onSubmit && " Shift+Enter adds a line."}
        </p>
      )}
      <MentionTextarea
        value={value}
        onChange={onChange}
        onSubmit={onSubmit}
        members={members}
        ariaLabel={ariaLabel}
        describedBy={readOnly ? undefined : noteId}
        readOnly={readOnly}
        rows={compact ? 2 : 8}
        className={`block w-full resize-y font-mono text-sm text-fg-secondary ${compact ? "max-h-[30vh]" : ""} ${className}`}
      />
    </div>
  );
}
