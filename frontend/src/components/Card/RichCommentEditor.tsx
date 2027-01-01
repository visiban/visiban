import { useEffect, useId, useRef, useState } from "react";
import { useEditor, EditorContent, Extension, Node, mergeAttributes, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "tiptap-markdown";
import type { CardAttachment, EffectiveBoardMember } from "../../types";
import { buildMentionExtension, mentionSuggestionKey } from "./RichTextEditor";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { ATTACHMENT_SRC } from "../../utils/richComment";
import { isImeComposing } from "../../utils/imeComposition";
import { filesToTake } from "./cardPaste";
import MarkdownSourceField, { type MarkdownSourceHandle } from "./MarkdownSourceField";
import { editorWouldLose, LiteralText, pasteAsMarkdown, pasteLeftOutNote, spellOutPastedHtml } from "./markdownFidelity";

/**
 * The rich comment editor (#2896, #3268): the composer and the edit form. Markdown out, with
 * mentions (the description editor's autocomplete), links typed through the Link button (no
 * autolinking, so text that looks like a URL stays text) and inline images that are card
 * attachments, stored as `![alt](attachment:<id>)`.
 *
 * The paste parser holds the renderer's rules (threat model on #2887, item 3): an image is only
 * kept when its source is `attachment:<id>`, so a pasted web page's `<img>` is dropped, and a link
 * keeps its mark only for http, https and mailto.
 */

const LINK_SCHEME = /^(https?:|mailto:)/i;

// eslint-disable-next-line react-refresh/only-export-components -- the link rule sits with the editor it governs; tests import it
export function isAllowedLink(url: string): boolean {
  return LINK_SCHEME.test(url.trim());
}

/** What the editor's image nodes show: the attachment's URL, or nothing until it is known. */
export type ResolveAttachment = (src: string) => CardAttachment | undefined;

/** `![alt](attachment:<id>)` as an inline node. Its node view shows the resolved file. */
export const AttachmentImage = Node.create<{ resolveRef: { current: ResolveAttachment } }>({
  name: "image",
  inline: true,
  group: "inline",
  // One unit: arrow keys select it whole (a visible ring), Backspace or Delete removes it (#3268).
  atom: true,
  selectable: true,
  draggable: true,
  addOptions() {
    return { resolveRef: { current: () => undefined } };
  },
  addAttributes() {
    return { src: { default: null }, alt: { default: null } };
  },
  parseHTML() {
    return [{
      tag: "img[src]",
      // The paste filter: anything but an attachment reference is not an image here.
      getAttrs: (el) => (/^attachment:[1-9]\d{0,18}$/.test((el as HTMLElement).getAttribute("src") ?? "") ? null : false),
    }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["img", mergeAttributes(HTMLAttributes)];
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("span");
      // ProseMirror adds `ProseMirror-selectednode` when the image is selected: a ring shows it.
      dom.className =
        "inline-block align-middle h-24 max-w-[200px] mx-0.5 rounded [&.ProseMirror-selectednode]:ring-2 [&.ProseMirror-selectednode]:ring-primary-emphasis";
      dom.dataset.inlineImageEditor = String(node.attrs.src);
      const att = this.options.resolveRef.current(String(node.attrs.src));
      // A name for screen readers, which read the selected node by it.
      dom.setAttribute("role", "img");
      dom.setAttribute("aria-label", `Image: ${att ? att.title || att.filename : node.attrs.alt || "not found"}`);
      if (att) {
        const img = document.createElement("img");
        img.src = att.url;
        img.alt = node.attrs.alt || att.title || att.filename;
        img.className = "h-full w-auto rounded border border-line object-contain";
        img.setAttribute("aria-hidden", "true");
        dom.appendChild(img);
      } else {
        dom.className += " rounded border border-dashed border-line-strong px-2 text-xs text-fg-muted break-words overflow-hidden";
        dom.textContent = node.attrs.alt || "Image";
      }
      return { dom };
    };
  },
});

/**
 * The inline-media plumbing shared by the comment editor and the description editor (#3268): one
 * code path for a pasted, dropped or chosen image, so the two can never disagree on what an upload
 * does. The editor is bound after `useEditor` returns it (`editorRef.current = editor`), because the
 * paste and drop handlers it needs are passed to `useEditor` first.
 */
// eslint-disable-next-line react-refresh/only-export-components -- shared hook, sits with the editor it serves
export function useInlineMedia(
  onUploadImage?: (file: File) => Promise<CardAttachment | null>,
  onUploadFiles?: (files: File[]) => void,
  onUploadingChange?: (count: number) => void,
) {
  const editorRef = useRef<Editor | null>(null);
  // Set while the plain Markdown field stands in for the editor (#3661): images go into its text.
  const sourceRef = useRef<MarkdownSourceHandle>(null);
  // Uploaded in this editor but maybe not in `attachments` yet (the list refetches after).
  const knownRef = useRef(new Map<number, CardAttachment>());
  const uploadRef = useRef({ onUploadImage, onUploadFiles });
  uploadRef.current = { onUploadImage, onUploadFiles };
  // #3297: each image still uploading, with where it goes: the drop point, or the cursor when it
  // started, mapped through every edit since. A draft replaced from outside (a post clears it)
  // empties the list, so a late upload never lands in the next draft; its file stays in Links and files.
  const pendingRef = useRef<Array<{ pos: number }>>([]);
  const mappedEditorRef = useRef<Editor | null>(null);
  const [uploadingCount, setUploadingCount] = useState(0);
  // The last upload's outcome, spoken once in the always-mounted status line (never silent on success).
  const [uploadedNote, setUploadedNote] = useState("");
  const uploadingChangeRef = useRef(onUploadingChange);
  uploadingChangeRef.current = onUploadingChange;
  useEffect(() => { uploadingChangeRef.current?.(uploadingCount); }, [uploadingCount]);
  // Keeps each pending image's place as the text around it changes; bound once per editor, on the
  // first upload, so the editor needs no extra wiring.
  const trackEdits = (editor: Editor) => {
    if (mappedEditorRef.current === editor) return;
    mappedEditorRef.current = editor;
    editor.on("transaction", ({ transaction }) => {
      // eslint-disable-next-line unicorn/no-array-callback-reference -- ProseMirror Mapping.map(pos), not Array.prototype.map
      for (const slot of pendingRef.current) slot.pos = transaction.mapping.map(slot.pos);
    });
  };
  const insertFiles = (files: File[], at?: number): boolean => {
    const { onUploadImage: upImage, onUploadFiles: upFiles } = uploadRef.current;
    if (!files.length || !upImage) return false;
    const images = files.filter((f) => f.type.startsWith("image/"));
    const others = files.filter((f) => !f.type.startsWith("image/"));
    if (others.length) upFiles?.(others);
    for (const file of images) {
      const ed = editorRef.current;
      if (ed && !ed.isDestroyed) trackEdits(ed);
      const slot = { pos: at ?? ed?.state.selection.from ?? 0 };
      pendingRef.current.push(slot);
      setUploadingCount((n) => n + 1);
      setUploadedNote("");
      void upImage(file).then((att) => {
        const live = pendingRef.current.includes(slot);
        pendingRef.current = pendingRef.current.filter((p) => p !== slot);
        const editor = editorRef.current;
        if (!att || !live || !editor || editor.isDestroyed) return;
        knownRef.current.set(att.id, att);
        setUploadedNote("Image added");
        if (sourceRef.current) {
          const alt = (att.title || att.filename).replace(/[\\[\]]/g, "\\$&");
          sourceRef.current.insert(`![${alt}](attachment:${att.id})`);
          return;
        }
        const pos = Math.min(slot.pos, editor.state.doc.content.size);
        editor.chain().insertContentAt(pos, { type: "image", attrs: { src: `attachment:${att.id}`, alt: att.title || att.filename } }).run();
      }).finally(() => setUploadingCount((n) => n - 1));
    }
    return true;
  };
  const insertFilesRef = useRef(insertFiles);
  insertFilesRef.current = insertFiles;
  return {
    editorRef,
    sourceRef,
    knownRef,
    pendingRef,
    uploadingCount,
    uploadedNote,
    insertFiles,
    // Returning true prevents the default, which tells the sheet's drop handler not to add them too.
    // `filesToTake`: a file beside text is not taken, so the text is pasted and not dropped for a picture of it (#3661).
    handlePaste: (event: ClipboardEvent) => insertFilesRef.current(filesToTake(event.clipboardData)),
    handleDrop: (event: DragEvent, at?: number) => insertFilesRef.current(filesToTake(event.dataTransfer), at),
  };
}

/**
 * Undo on an inline upload deletes the file (#3268): its image leaves the draft too, so the draft
 * never shows a broken image and Post is not refused for a file that no longer exists.
 */
// eslint-disable-next-line react-refresh/only-export-components -- shared hook, sits with the editor it serves
export function useRemovedImageSync(
  editor: Editor | null,
  removedIds: ReadonlySet<number> | undefined,
  knownRef: React.RefObject<Map<number, CardAttachment>>,
) {
  useEffect(() => {
    if (!editor || editor.isDestroyed || !removedIds?.size) return;
    for (const id of removedIds) knownRef.current.delete(id);
    const ranges: Array<[number, number]> = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name !== "image") return;
      const m = ATTACHMENT_SRC.exec(String(node.attrs.src));
      if (m && removedIds.has(Number(m[1]))) ranges.push([pos, pos + node.nodeSize]);
    });
    if (!ranges.length) return;
    const tr = editor.state.tr;
    for (const [from, to] of ranges.reverse()) tr.delete(from, to);
    editor.view.dispatch(tr);
  }, [editor, removedIds, knownRef]);
}

export const LinkIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 20 20" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M8.5 11.5a3 3 0 004.2 0l2.6-2.6a3 3 0 00-4.2-4.2l-.9.9M11.5 8.5a3 3 0 00-4.2 0L4.7 11.1a3 3 0 004.2 4.2l.9-.9" /></svg>
);
export const ImageIcon = () => (
  <svg aria-hidden="true" viewBox="0 0 20 20" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="1.6"><rect x="3" y="4" width="14" height="12" rx="1.5" /><circle cx="7.5" cy="8.5" r="1.3" /><path d="M3.5 14l4-4 3 3 2-2 4 4" /></svg>
);

/** The hidden file input behind an Image button; chosen images go through `insertFiles`. */
export function ImageFileInput({ inputRef, insertFiles }: { inputRef: React.RefObject<HTMLInputElement | null>; insertFiles: (files: File[]) => boolean }) {
  return (
    <input
      ref={inputRef}
      type="file"
      accept="image/*"
      multiple
      hidden
      data-testid="rich-comment-image-input"
      onChange={(e) => {
        insertFiles(Array.from(e.target.files ?? []));
        e.target.value = "";
      }}
    />
  );
}

/**
 * The Link button's address field, shared by both editors: http, https and mailto only, the error
 * shown after Apply and never while typing (#3268 ux-review).
 */
export function LinkAddressForm({ editor, onClose, className = "" }: { editor: Editor | null; onClose: () => void; className?: string }) {
  const [linkUrl, setLinkUrl] = useState("");
  const [linkError, setLinkError] = useState(false);
  const linkErrorId = useId();
  const applyLink = () => {
    const url = linkUrl.trim();
    if (!isAllowedLink(url)) {
      setLinkError(true);
      return;
    }
    if (editor) {
      const chain = editor.chain().focus();
      if (editor.state.selection.empty) {
        chain.insertContent({ type: "text", text: url, marks: [{ type: "link", attrs: { href: url } }] }).run();
      } else {
        chain.extendMarkRange("link").setLink({ href: url }).run();
      }
    }
    onClose();
  };
  return (
    <div className={`flex min-w-0 flex-1 flex-wrap items-center gap-1 ${className}`}>
      <input
        type="url"
        autoFocus
        aria-label="Link address"
        aria-invalid={linkError || undefined}
        aria-describedby={linkError ? linkErrorId : undefined}
        placeholder="https://"
        value={linkUrl}
        onChange={(e) => { setLinkUrl(e.target.value); setLinkError(false); }}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); applyLink(); }
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
        }}
        className="placeholder-fg-muted min-w-0 flex-1 bg-surface border border-line rounded px-2 py-1 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-xs text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
      />
      <button type="button" onClick={applyLink} disabled={linkUrl.trim() === ""} className="text-xs px-2 py-1 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 rounded text-fg-secondary hover:bg-surface-hover disabled:opacity-40 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Apply</button>
      <span id={linkErrorId} role="alert" className={linkError ? "text-xs text-danger" : "sr-only"}>{linkError ? <>Links must start with http://, https:// or mailto:</> : null}</span>
    </div>
  );
}

interface Props {
  value: string;
  onChange: (markdown: string) => void;
  /** Enter (without Shift) calls this; Shift+Enter is a line break. */
  onSubmit?: () => void;
  onEscape?: () => void;
  members?: EffectiveBoardMember[];
  ariaLabel: string;
  placeholder?: string;
  attachments?: CardAttachment[];
  /** Uploads one pasted, dropped or chosen image as an inline file; null when it was refused. */
  onUploadImage?: (file: File) => Promise<CardAttachment | null>;
  /** Files that are not images: added to Links and files, not inline. */
  onUploadFiles?: (files: File[]) => void;
  /** The public demo: no Link or Image buttons (links and images are refused there). */
  demoMode?: boolean;
  /** Attachment ids deleted since (an upload's Undo): their images leave the draft. */
  removedIds?: ReadonlySet<number>;
  autoFocus?: boolean;
  className?: string;
  /**
   * The Card tab's pinned composer: Link and Image sit beside the editor instead of in a row under
   * it, so on a short coarse-pointer sheet (844x390) the pinned box stays one row tall and does not
   * cover the card body (a 44px toolbar row more than doubled it).
   */
  compact?: boolean;
  /** How many inline images are still uploading (#3297): the host holds Post or Save meanwhile. */
  onUploadingChange?: (count: number) => void;
}

const BUTTON =
  "inline-flex items-center justify-center w-7 h-7 max-sm:w-11 max-sm:h-11 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 rounded text-fg-tertiary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40";

export default function RichCommentEditor({
  value, onChange, onSubmit, onEscape, members, ariaLabel, placeholder = "", attachments = [],
  onUploadImage, onUploadFiles, demoMode = false, autoFocus = false, className = "", removedIds, compact = false, onUploadingChange,
}: Props) {
  const membersRef = useRef(members);
  membersRef.current = members;
  const mentionJustClosedRef = useRef(false);
  const { editorRef, sourceRef, knownRef, pendingRef, uploadingCount, uploadedNote, insertFiles, handlePaste, handleDrop } = useInlineMedia(onUploadImage, onUploadFiles, onUploadingChange);
  const resolveRef = useRef<ResolveAttachment>(() => undefined);
  resolveRef.current = (src) => {
    const m = ATTACHMENT_SRC.exec(src);
    if (!m || m[1] === "missing") return undefined;
    const id = Number(m[1]);
    if (removedIds?.has(id)) return undefined;
    return attachments.find((a) => a.id === id) ?? knownRef.current.get(id);
  };
  const submitRef = useRef(onSubmit);
  submitRef.current = onSubmit;
  // Escape that just closed the @-mention list is that list's alone: it must not also close the
  // sheet (priority 43, the mention popup's tier in useEscapeStack; the editor's own keymap runs
  // first, on the element, and sets the flag).
  useEscapeStack(() => {
    if (!mentionJustClosedRef.current) return false;
  }, 43);
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;
  // The last Markdown this editor emitted: an outside `value` that differs (the other composer
  // instance typed, or a post cleared the draft) replaces the content.
  const emittedRef = useRef(value);
  // #3661: the text holds something the editor would lose (a table), so its Markdown is edited as it
  // is. Set with the cursor to open at; it stays until the text is replaced from outside (a post).
  const [source, setSource] = useState<{ caret: number | null } | null>(null);
  const inSourceRef = useRef(false);
  const openSource = (next: { caret: number | null } | null) => { inSourceRef.current = next !== null; setSource(next); };
  const emit = (md: string) => { emittedRef.current = md; onChange(md); };
  const [pasteNote, setPasteNote] = useState<string | null>(null); // what the last paste left out
  const tookFiles = (took: boolean): boolean => {
    if (took) setPasteNote(null);
    return took;
  };
  const takePaste = (data: DataTransfer | null, at?: number): boolean => {
    const pasted = editorRef.current && pasteAsMarkdown(editorRef.current, data, at);
    setPasteNote(pasteLeftOutNote(editorRef.current, data, at, !!pasted));
    if (!pasted) return false;
    setLinkOpen(false);
    openSource({ caret: pasted.caret });
    emit(pasted.markdown);
    return true;
  };
  const [linkOpen, setLinkOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        underline: false,
        text: false, // LiteralText below
        // No autolink: a URL typed or pasted as text stays text; links come from the Link button.
        link: { autolink: false, linkOnPaste: false, openOnClick: false, isAllowedUri: (url) => isAllowedLink(url) },
      }),
      LiteralText,
      Placeholder.configure({ placeholder }),
      Markdown.configure({ html: false, transformPastedText: true, transformCopiedText: false }),
      buildMentionExtension(membersRef, placeholder, mentionJustClosedRef),
      AttachmentImage.configure({ resolveRef }),
      // Above the core keymap, so Enter posts instead of starting a paragraph; while the mention
      // list is open, Enter is left to it and picks a person.
      Extension.create({
        name: "commentKeys",
        priority: 1000,
        addKeyboardShortcuts() {
          return {
            Enter: ({ editor: ed }) => {
              if (!submitRef.current || mentionSuggestionKey.getState(ed.state)?.active) return false;
              submitRef.current();
              return true;
            },
            Escape: () => {
              if (mentionJustClosedRef.current || !escapeRef.current) return false;
              escapeRef.current();
              return true;
            },
          };
        },
      }),
    ],
    content: value,
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-label": ariaLabel,
        "aria-multiline": "true",
        class: "prose prose-sm max-w-none min-h-[2.25rem] px-3 py-1.5 text-sm text-fg-secondary focus:outline-none break-words",
      },
      // A table goes first (#3661): a spreadsheet's clipboard also holds a picture of the cells.
      handlePaste: (_view, event) => takePaste(event.clipboardData) || tookFiles(handlePaste(event)),
      transformPastedHTML: (html) => spellOutPastedHtml(html, editorRef.current),
      // #3297: the image goes where it was dropped, not at the cursor.
      handleDrop: (view, event) => {
        const drag = event as DragEvent;
        const at = view.posAtCoords?.({ left: drag.clientX, top: drag.clientY })?.pos;
        return (!view.dragging && takePaste(drag.dataTransfer, at)) || tookFiles(handleDrop(drag, at));
      },
      handleKeyDown: (_view, event) => isImeComposing(event),
    },
    onUpdate: ({ editor: ed }) => {
      // The editor behind the Markdown field holds a lossy copy: it never writes the draft (#3661).
      if (!inSourceRef.current) emit(ed.storage.markdown?.getMarkdown() ?? "");
    },
    autofocus: autoFocus ? "end" : false,
  });

  editorRef.current = editor;

  const checkedRef = useRef<Editor | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // A post empties the draft and brings the editor back: focus in the Markdown field goes to it.
  const refocusRef = useRef(false);
  useEffect(() => {
    if (source || !refocusRef.current) return;
    refocusRef.current = false;
    editor?.commands.focus("end");
  }, [source, editor]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const opening = checkedRef.current !== editor;
    checkedRef.current = editor;
    if (!opening && value === emittedRef.current) return;
    const lossy = editorWouldLose(editor, value);
    if (!lossy) refocusRef.current = document.activeElement instanceof HTMLTextAreaElement && !!rootRef.current?.contains(document.activeElement);
    openSource(lossy ? { caret: opening && autoFocus ? value.length : null } : null);
    if (value === emittedRef.current) return;
    setPasteNote(null);
    emittedRef.current = value;
    editor.commands.setContent(value, { emitUpdate: false });
    pendingRef.current = [];
  }, [editor, value, pendingRef, autoFocus]);

  useRemovedImageSync(editor, removedIds, knownRef);

  return (
    <div ref={rootRef} className={`rounded border border-line bg-surface focus-within:ring-2 focus-within:ring-primary-emphasis ${compact ? "flex flex-wrap items-center" : ""} ${className}`} data-rich-comment-editor="">
      <div className={compact ? "min-w-0 flex-1 basis-32" : undefined}>
        {source ? (
          <MarkdownSourceField
            ref={sourceRef}
            value={value}
            onChange={emit}
            onSubmit={onSubmit}
            members={members}
            ariaLabel={ariaLabel}
            removedIds={removedIds}
            insertFiles={insertFiles}
            caret={source.caret}
            compact={compact}
            noteClassName="px-3 pt-1.5"
            className="bg-surface px-3 py-1.5 focus:outline-none"
          />
        ) : (
          <EditorContent editor={editor} />
        )}
      </div>
      {!demoMode && (
        <div className={compact ? "contents" : "flex items-center gap-1 border-t border-line px-1 py-0.5"}>
          {/* The link form works on the editor; in the Markdown field a link is typed (#3661). */}
          {!source && (
            <button type="button" aria-label="Insert link" title="Insert link" className={BUTTON} onClick={() => setLinkOpen((o) => !o)} aria-expanded={linkOpen}>
              <LinkIcon />
            </button>
          )}
          {onUploadImage && (
            <button type="button" aria-label="Insert image" title="Insert image" className={BUTTON} onClick={() => fileInputRef.current?.click()}>
              <ImageIcon />
            </button>
          )}
          <ImageFileInput inputRef={fileInputRef} insertFiles={insertFiles} />
          {linkOpen && !source && (
            <LinkAddressForm
              editor={editor}
              onClose={() => { setLinkOpen(false); editor?.commands.focus(); }}
              className={compact ? "order-last basis-full border-t border-line px-1 py-0.5" : ""}
            />
          )}
        </div>
      )}
      <p role="status" data-testid="rich-comment-paste-note" className={pasteNote ? `text-xs text-fg-secondary px-3 py-0.5 ${compact ? "basis-full" : ""}` : "sr-only"}>
        {pasteNote}
      </p>
      {/* #3297: an inline upload in flight shows here, always mounted so it is announced. */}
      <p role="status" aria-live="polite" data-testid="rich-comment-uploading" className={uploadingCount > 0 ? `text-xs text-fg-tertiary px-3 py-0.5 ${compact ? "basis-full" : ""}` : "sr-only"}>
        {uploadingCount > 0 ? (uploadingCount === 1 ? "Uploading image…" : `Uploading ${uploadingCount} images…`) : uploadedNote}
      </p>
    </div>
  );
}
