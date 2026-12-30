/**
 * The card's "Links and files" list (#2890): general links (`CardReference`),
 * uploaded files (`CardAttachment`) and the card's pull/merge request
 * reference (`external_ref`, read-only here) in one list. Pinned items sort
 * first, by `pinned_at`. Provider recognition is from the URL only
 * (`recognizeLink`); nothing is fetched.
 *
 * Removal is final once the 12 s undo window closes: the DELETE is only sent
 * then, so Undo is a local restore (restore-later is #2900). The window is
 * owned by the sheet (`useLinkRemoval`), so it survives a tab switch.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CardAttachment, CardExternalRef, CardReference } from "../../types";
import {
  addCardReference, getCardReferences, updateCardAttachment, updateCardReference,
} from "../../api/cards";
import type { CardItemPatch } from "../../api/cards";
import { recognizeLink, suggestTitleFromUrl } from "../../utils/externalRef";
import {
  LINKS_FORM_ESCAPE_PRIORITY, fileHref, isPlainLeftClick, isImage, itemTitle, kindOf,
  metaSource, pinnedAt, sortItems,
} from "./linksAndFilesItems";
import type { Kind, LinkItem } from "./linksAndFilesItems";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { isSafeHttpUrl } from "../../utils/safeUrl";
import { formatShortcut } from "../../utils/platform";
import OverflowMenu from "../Layout/OverflowMenu";
import type { LinkRemoval } from "./useLinkRemoval";
import type { CardUploads } from "./useCardUploads";
import CardUploadRows from "./CardUploadRows";
import SectionLoadFailure from "./SectionLoadFailure";
import CardAddSheet from "./CardAddSheet";
import ImageViewer from "./ImageViewer";
import { shouldIgnoreShortcut } from "../../utils/keyboard";

import { namesSummary } from "./cardSectionSummary";
import { useLateFailure } from "../../hooks/useLateFailure";
import { useMountedRef } from "../../hooks/useMountedRef";
import type { ReportActionFailure } from "../../utils/fieldSaveFailure";

/** A request from the card sheet (#2895): paste of a link, Alt+L, Alt+U. `seq` makes a repeat a new request. */
export interface LinksCommand {
  type: "add-link" | "upload";
  url?: string;
  seq: number;
}

const GLYPHS: Record<Kind, string> = {
  doc: "M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6",
  sheet: "M5 4h14v16H5zM5 10h14M5 15h14M11 4v16",
  slides: "M4 5h16v11H4zM12 16v4M8 20h8",
  drive: "M8 4h8l5 9-4 7H7l-4-7z",
  dropbox: "M7 4l5 3-5 3-5-3zM17 4l5 3-5 3-5-3zM7 12l5 3-5 3-5-3zM17 12l5 3-5 3-5-3z",
  box: "M4 7l8-4 8 4v10l-8 4-8-4zM4 7l8 4 8-4M12 11v10",
  onedrive: "M6 18h12a4 4 0 000-8 6 6 0 00-11.5 1.5A3.5 3.5 0 006 18z",
  sharepoint: "M12 4a5 5 0 110 10 5 5 0 010-10zM5 12h8v8H5z",
  github: "M7 6a2 2 0 110 4 2 2 0 010-4zM7 10v8M17 14a2 2 0 110 4 2 2 0 010-4zM17 14V9a3 3 0 00-3-3h-3",
  gitlab: "M7 6a2 2 0 110 4 2 2 0 010-4zM7 10v8M17 14a2 2 0 110 4 2 2 0 010-4zM17 14V9a3 3 0 00-3-3h-3",
  pull_request: "M7 6a2 2 0 110 4 2 2 0 010-4zM7 10v8M17 14a2 2 0 110 4 2 2 0 010-4zM17 14V9a3 3 0 00-3-3h-3",
  link: "M10 14a4 4 0 005.7 0l3-3a4 4 0 00-5.7-5.7l-1 1M14 10a4 4 0 00-5.7 0l-3 3a4 4 0 005.7 5.7l1-1",
  file: "M7 3h7l5 5v13H7zM14 3v5h5",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15 9a1 1 0 100-.01",
};

function GlyphTile({ item }: { item: LinkItem }) {
  if (item.type === "attachment" && isImage(item.att)) {
    return (
      <img src={item.att.url} alt="" className="w-10 h-10 rounded-md object-cover shrink-0 bg-sunken" />
    );
  }
  return (
    <span className="w-10 h-10 rounded-md bg-sunken text-fg-secondary flex items-center justify-center shrink-0" aria-hidden="true">
      <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        <path d={GLYPHS[kindOf(item)]} />
      </svg>
    </span>
  );
}

const PIN_PATH = "M9 3h6l-1 6 3 3v2H7v-2l3-3zM12 14v7";

function PinGlyph() {
  return (
    <svg viewBox="0 0 24 24" className="inline w-3.5 h-3.5 mr-1 -mt-0.5 text-fg-muted" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d={PIN_PATH} />
    </svg>
  );
}

const ROW_ACTION =
  "min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 [@media(hover:none)]:min-h-11 [@media(hover:none)]:min-w-11 px-2 text-xs font-medium text-fg-secondary hover:text-fg rounded " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const BUTTON_SECONDARY =
  "max-sm:min-h-11 px-2.5 py-1 text-xs font-medium rounded border border-line-strong text-fg hover:bg-surface-hover " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed";
const BUTTON_PRIMARY =
  "max-sm:min-h-11 px-3 py-1.5 text-xs font-medium rounded bg-button-primary text-on-primary hover:bg-button-primary-hover " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40 disabled:cursor-not-allowed";
const BUTTON_QUIET =
  "max-sm:min-h-11 px-2.5 py-1 text-xs font-medium rounded text-fg-secondary hover:text-fg hover:bg-surface-hover " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const INPUT =
  "w-full rounded border border-line bg-surface px-2.5 py-1.5 text-sm text-fg placeholder-fg-muted " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent";

interface Props {
  boardId: number;
  cardId: number;
  externalRef: CardExternalRef | null;
  attachments: CardAttachment[];
  attachmentsLoading?: boolean;
  /**
   * Failed reads of `attachments` in a row, 0 once one succeeds (#2905). The host owns that read; a failure here is a
   * failure of the list, like a failed links read: no count, no empty state, one failure line with Retry.
   */
  attachmentsFailures?: number;
  /** Retry was pressed: the host moves focus off the button and reads `attachments` again if they failed. */
  onRetryLoad?: () => void;
  onAttachmentsChange: (next: CardAttachment[] | ((prev: CardAttachment[]) => CardAttachment[])) => void;
  /** The undo window, owned by the sheet. */
  removal: LinkRemoval;
  /** Replace file: uploads `file` then deletes `old`; resolves with the message to show, or null. */
  onReplaceFile: (old: CardAttachment, file: File) => Promise<string | null>;
  onUploadClick: () => void;
  uploading?: boolean;
  uploadBlockedReason?: string | null;
  uploadError?: string | null;
  /** An annotation role, and not the demo. */
  canWrite: boolean;
  canModifyOthers: boolean;
  currentUserId: number | null;
  /** The demo's read-only line; the list shows no add or edit controls. */
  demoReason?: string;
  refreshSignal?: number;
  /** The item count once loaded, null while loading or after a failed read (#2905 section chip). */
  onCountChange?: (count: number | null) => void;
  /** #3210: the first item names, for the collapsed heading's summary (`namesSummary`); null while unknown or empty. */
  onSummaryChange?: (summary: string | null) => void;
  /**
   * #2905: the pinned items in list order once the list has loaded, null while loading or after a failed read, so the
   * sheet's first-screen Pinned strip reads this list and never fetches a second one.
   */
  onPinnedChange?: (pinned: LinkItem[] | null) => void;
  /** Whether a failed read or a failed removal is on screen, so CardDetail holds the section open (#3175 Rule A). */
  onErrorChange?: (hasError: boolean) => void;
  formatDate: (iso: string) => string;
  /**
   * The card sheet's section heading already says "Links and files" (#3175):
   * the label is kept for the region's name and the count, but visually
   * hidden and not a heading, so neither the eye nor the heading list gets it twice.
   */
  headingHidden?: boolean;
  /** Uploads from paste, drop and the phone Add sheet (#2895), held by the sheet. */
  uploads?: CardUploads;
  /** The paste/keyboard request to act on (#2895). */
  command?: LinksCommand | null;
  /** The command was acted on: the sheet clears it so a remount (tab switch) does not replay it. */
  onCommandHandled?: () => void;
  /** A link or file change refused after the list or its form unmounted (#3528). */
  onLateFailure?: ReportActionFailure;
}

export default function LinksAndFiles(props: Props) {
  const {
    boardId, cardId, externalRef, attachments, attachmentsLoading, attachmentsFailures = 0, onRetryLoad, onAttachmentsChange, removal,
    onReplaceFile, onUploadClick, uploading, uploadBlockedReason, uploadError, canWrite, canModifyOthers, currentUserId,
    demoReason, refreshSignal = 0, formatDate, onCountChange, onSummaryChange, onPinnedChange, onErrorChange, headingHidden = false,
    uploads, command, onCommandHandled, onLateFailure,
  } = props;
  const mountedRef = useMountedRef();
  const [initialUrl, setInitialUrl] = useState("");
  const [addKey, setAddKey] = useState(0);
  const [addSheetOpen, setAddSheetOpen] = useState(false);
  const [references, setReferences] = useState<CardReference[]>([]);
  const [referencesFailures, setReferencesFailures] = useState(0);
  const loadFailures = referencesFailures + attachmentsFailures;
  const loadFailed = loadFailures > 0;
  const [referencesLoaded, setReferencesLoaded] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [menuKey, setMenuKey] = useState<string | null>(null);
  // Where focus goes once the control that had it has closed: a `data-focus`
  // value, applied after the commit that renders its target.
  const [focusTarget, setFocusTarget] = useState<string | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<CardAttachment | null>(null);
  const writable = canWrite && !demoReason;

  // Only the newest read may land: an older overlapping one is dropped.
  const loadSeq = useRef(0);
  const loadReferences = useCallback(() => {
    const seq = ++loadSeq.current;
    getCardReferences(boardId, cardId)
      .then((data) => { if (seq === loadSeq.current) { setReferences(data); setReferencesFailures(0); } })
      .catch(() => { if (seq === loadSeq.current) setReferencesFailures((n) => n + 1); })
      .finally(() => { if (seq === loadSeq.current) setReferencesLoaded(true); });
  }, [boardId, cardId]);
  // Mount load plus a refetch on a remote card.updated (refreshSignal, #1310).
  useEffect(() => { loadReferences(); }, [loadReferences, refreshSignal]);

  const items = useMemo(() => {
    const list: LinkItem[] = [
      ...references.map((ref) => ({ key: `r${ref.id}`, type: "reference" as const, ref })),
      ...attachments.map((att) => ({ key: `a${att.id}`, type: "attachment" as const, att })),
    ];
    if (externalRef) list.push({ key: "pr", type: "pull_request", ext: externalRef });
    return sortItems(list.filter((i) => !removal.hidden.has(i.key)));
  }, [references, attachments, externalRef, removal.hidden]);
  useEffect(() => {
    if (!focusTarget) return;
    // A `max-sm:hidden` control cannot take focus: fall through to one that is shown (#2895).
    const find = (name: string) => {
      const el = sectionRef.current?.querySelector<HTMLElement>(`[data-focus="${name}"]`);
      return el && getComputedStyle(el).display !== "none" ? el : null;
    };
    (find(focusTarget) ?? find("add") ?? find("phone-add"))?.focus();
    setFocusTarget(null);
  }, [focusTarget]);

  const closeAddForm = () => { setAdding(false); setFocusTarget("add"); };
  const closeEditForm = (key: string) => { setEditingKey(null); setFocusTarget(`edit:${key}`); };
  const pinnedCount = items.filter((i) => pinnedAt(i)).length;
  const images = items.filter((i): i is Extract<LinkItem, { type: "attachment" }> => i.type === "attachment" && isImage(i.att));

  const ownsItem = (item: LinkItem): boolean => {
    if (item.type === "pull_request") return false;
    const owner = item.type === "reference" ? item.ref.created_by?.id : item.att.uploaded_by?.id;
    return canModifyOthers || (owner != null && owner === currentUserId);
  };

  const patchItem = async (item: LinkItem, patch: CardItemPatch) => {
    if (item.type === "reference") {
      const next = await updateCardReference(boardId, cardId, item.ref.id, patch);
      setReferences((prev) => prev.map((r) => (r.id === next.id ? next : r)));
    } else if (item.type === "attachment") {
      const next = await updateCardAttachment(boardId, cardId, item.att.id, patch);
      onAttachmentsChange((prev) => prev.map((a) => (a.id === next.id ? next : a)));
    }
  };

  // One status line: each new action clears the last message, so an old one
  // never hides a later upload error.
  const clearStatus = () => { setStatus(null); removal.clearError(); };
  const upload = () => { clearStatus(); onUploadClick(); };

  const pin = useLateFailure(patchItem, onLateFailure && ((err) => onLateFailure("Pin not changed", err)), () => onLateFailure?.succeeded?.("Pin not changed"));
  const busyPins = useRef(new Set<string>());
  const togglePin = async (item: LinkItem) => {
    if (busyPins.current.has(item.key)) return;
    busyPins.current.add(item.key);
    clearStatus();
    try {
      await pin(item, { pinned: !pinnedAt(item) });
    } catch {
      setStatus(`Failed to ${pinnedAt(item) ? "unpin" : "pin"} ${itemTitle(item)}. Please try again.`);
    } finally {
      busyPins.current.delete(item.key);
    }
  };

  const remove = (item: LinkItem) => {
    setEditingKey(null);
    clearStatus();
    removal.remove(item);
    setFocusTarget("undo");
  };
  // Focus follows the undo window while the list is the one on screen.
  useEffect(() => {
    removal.listener.current = {
      undone: (key) => setFocusTarget(`edit:${key}`),
      settling: () => {
        // The Undo row is about to unmount; do not let it take focus with it.
        const row = sectionRef.current?.querySelector('[data-focus="undo"]');
        if (row && row === document.activeElement) setFocusTarget("add");
      },
    };
    return () => { removal.listener.current = null; };
  }, [removal.listener]);

  const onReplaceChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const old = replaceTarget.current;
    e.target.value = "";
    if (!file || !old) return;
    setEditingKey(null);
    clearStatus();
    // Upload-then-delete lives in the host (it owns the count and the upload
    // guard); it resolves with the message to show, or null on success.
    try {
      const message = await onReplaceFile(old, file);
      // #3528: the list, and with it the status line, may be gone by now.
      if (message && !mountedRef.current) onLateFailure?.(`“${old.title || old.filename}” not replaced`, null, message);
      if (!message) onLateFailure?.succeeded?.(`“${old.title || old.filename}” not replaced`);
      setStatus(message);
    } catch {
      setStatus(`Failed to replace ${old.title || old.filename}. Please try again.`);
    }
    // The replaced row is gone; give focus a home if it fell to the page.
    if (document.activeElement === document.body) setFocusTarget("add");
  };

  const copyLink = (url: string) => {
    clearStatus();
    void navigator.clipboard?.writeText(url).then(() => setStatus("Link copied."), () => setStatus("Could not copy the link."));
  };

  // A same-tab anchor with `download`, so a file is saved rather than opened.
  const download = (href: string, filename: string) => {
    const a = document.createElement("a");
    a.href = href;
    a.download = filename;
    a.rel = "noopener";
    a.click();
  };
  const startAdd = (url = "") => { clearStatus(); setInitialUrl(url); setAddKey((k) => k + 1); setAdding(true); };
  // One request per `seq` from the sheet: a pasted link, Alt+L or Alt+U.
  useEffect(() => {
    if (!command) return;
    if (writable) {
      if (command.type === "add-link") startAdd(command.url ?? "");
      else if (!uploadBlockedReason) upload();
    }
    // Consumed either way: a command is one-shot and must not replay when this list remounts.
    onCommandHandled?.();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- acts once per request; `seq` is its identity
  }, [command?.seq]);
  /** Alt+P pins and F2 renames the focused item, only when no text field has focus (#2895). */
  const onRowKeyDown = (e: React.KeyboardEvent, item: LinkItem) => {
    if (!writable || item.type === "pull_request" || e.ctrlKey || e.metaKey || shouldIgnoreShortcut(e.target)) return;
    if (e.altKey && !e.shiftKey && e.code === "KeyP") {
      e.preventDefault();
      void togglePin(item);
    } else if (e.key === "F2" && !e.altKey && ownsItem(item)) {
      e.preventDefault();
      clearStatus();
      setEditingKey(item.key);
    }
  };
  const phoneAdd = (
    <button type="button" data-focus="phone-add" className={`${BUTTON_SECONDARY} min-w-11 sm:hidden`} aria-haspopup="dialog" onClick={() => { clearStatus(); setAddSheetOpen(true); }}
      data-testid="links-phone-add">Add</button>
  );

  const pasteHint = `Paste (${formatShortcut({ mod: true, key: "V" })}) anywhere on the open card adds what is on your clipboard`;
  // Until both halves have loaded once, the count is unknown, not zero (#1916).
  const loading = !!attachmentsLoading || !referencesLoaded;
  const knownCount = loading || loadFailed ? null : items.length;
  useEffect(() => { onCountChange?.(knownCount); }, [onCountChange, knownCount]);
  // In list order (pinned first), so the summary names what the open section shows first.
  const summary = knownCount === null ? null : namesSummary(items.map((i) => itemTitle(i)));
  useEffect(() => { onSummaryChange?.(summary); }, [onSummaryChange, summary]);
  // #2905: reported only once both halves have loaded, like the count, so the strip never shows a partial list.
  useEffect(() => {
    onPinnedChange?.(!loading && !loadFailed ? items.filter((i) => pinnedAt(i)) : null);
  }, [items, loading, loadFailed, onPinnedChange]);
  const errorShown = loadFailed || !!removal.error;
  useEffect(() => { onErrorChange?.(errorShown); }, [onErrorChange, errorShown]);

  const message = status || removal.error || uploadError || null;
  const retryLoad = () => {
    onRetryLoad?.();
    if (referencesFailures > 0) loadReferences();
  };

  return (
    <section ref={sectionRef} aria-labelledby={`links-files-${cardId}`} data-testid="links-and-files">
      <div className={`flex items-center gap-2 ${headingHidden ? "justify-end" : "justify-between"} ${headingHidden && !(writable && items.length > 0) ? "" : "mb-2"}`}>
        {headingHidden ? (
          <span id={`links-files-${cardId}`} className="sr-only">
            Links and files
            {!loading && !loadFailed && <span data-testid="links-files-count"> {items.length}</span>}
          </span>
        ) : (
        <h3 id={`links-files-${cardId}`} className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
          Links and files
          {!loading && !loadFailed && <span className="ml-1.5 normal-case font-normal" data-testid="links-files-count">{items.length}</span>}
        </h3>
        )}
        {writable && items.length > 0 && (
          <div className="flex items-center gap-1.5">
            <button type="button" data-focus="add" className={`${BUTTON_SECONDARY} max-sm:hidden`} onClick={() => startAdd()}>Add link</button>
            {!uploadBlockedReason && <UploadButton onClick={upload} uploading={uploading} label="Upload" />}
            {phoneAdd}
          </div>
        )}
      </div>
      {demoReason && <p className="text-xs text-fg-muted mb-2" data-testid="links-demo-reason">{demoReason}</p>}
      {writable && uploadBlockedReason && (
        <p id={`upload-blocked-${cardId}`} className="text-xs text-fg-muted mb-2">{uploadBlockedReason}</p>
      )}
      {adding && writable && (
        <AddLinkForm
          key={addKey}
          initialUrl={initialUrl}
          onCancel={closeAddForm}
          onLateFailure={onLateFailure}
          onAdd={async (body) => {
            const ref = await addCardReference(boardId, cardId, body);
            // Our own card.updated echo can refetch first; never list the new link twice.
            setReferences((prev) => [...prev.filter((r) => r.id !== ref.id), ref]);
            closeAddForm();
          }}
        />
      )}
      {uploads && <CardUploadRows uploads={uploads} onAddAsLink={() => startAdd()} home={(prefer) => setFocusTarget(prefer ?? "undo-add")} />}
      {removal.pending && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-surface-hover px-3 py-2 mb-1.5 text-sm" data-testid="links-undo-row">
          <span className="text-fg-secondary break-words min-w-0">Removed {removal.pendingLabel}</span>
          <button type="button" data-focus="undo" className={BUTTON_SECONDARY} onClick={removal.undo}>Undo</button>
        </div>
      )}
      {loadFailed && <div className="mb-2"><SectionLoadFailure what="links and files" attempt={loadFailures} onRetry={retryLoad} /></div>}
      {loading ? (
        <div className="h-14 rounded-lg bg-surface-active animate-pulse motion-reduce:animate-none" data-testid="links-skeleton" />
      ) : items.length === 0 ? (
        // A failed load is not an empty list, and the open form replaces the zone. A reader gets no
        // empty line (#3305): the card collapses an empty section, so this shows only to a writer.
        loadFailed || adding || !writable ? null : (
        // Drops anywhere on the open card are handled by the sheet (#2895).
        <div className="rounded-lg border border-dashed border-line-strong px-4 py-5 text-center" data-testid="links-empty">
          <p className="text-sm text-fg-secondary">Paste a link, drop a file, or choose one</p>
          <div className="mt-3 flex justify-center gap-2">
            <button type="button" data-focus="add" className={`${BUTTON_SECONDARY} max-sm:hidden`} onClick={() => startAdd()}>Add link</button>
            {!uploadBlockedReason && <UploadButton onClick={upload} uploading={uploading} label="Upload file" />}
            {phoneAdd}
          </div>
          <p className="mt-3 text-xs text-fg-muted">{pasteHint}</p>
        </div>
        )
      ) : (
        <ul className="flex flex-col gap-1.5" data-testid="links-list">
          {items.map((item) => {
            const pinned = pinnedAt(item) != null;
            const href = item.type === "reference" ? item.ref.url : item.type === "attachment" ? fileHref(item.att) : item.ext.url;
            const safe = isSafeHttpUrl(href);
            const who = item.type === "reference" ? item.ref.created_by?.username : item.type === "attachment" ? item.att.uploaded_by?.username : null;
            const when = item.type === "reference" ? item.ref.created_at : item.type === "attachment" ? item.att.uploaded_at : null;
            const description = item.type === "reference" ? item.ref.description : item.type === "attachment" ? item.att.description : "";
            const meta = [metaSource(item), who, when ? formatDate(when) : null].filter(Boolean).join(" · ");
            const editable = writable && ownsItem(item);
            if (editingKey === item.key && editable && item.type !== "pull_request") {
              return (
                <li key={item.key}>
                  <EditForm
                    item={item}
                    pinnedElsewhere={pinned ? 0 : pinnedCount}
                    onCancel={() => closeEditForm(item.key)}
                    onRemove={() => remove(item)}
                    onReplaceFile={item.type === "attachment" && !uploadBlockedReason ? () => { replaceTarget.current = item.att; replaceInputRef.current?.click(); } : undefined}
                    onLateFailure={onLateFailure}
                    onSave={async (patch) => { await patchItem(item, patch); closeEditForm(item.key); }}
                  />
                </li>
              );
            }
            const openImage = item.type === "attachment" && isImage(item.att)
              ? () => setViewerIndex(images.findIndex((i) => i.key === item.key))
              : undefined;
            return (
              <li key={item.key} className="group relative flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-surface-hover focus-within:bg-surface-hover transition-colors motion-reduce:transition-none" data-testid="links-row"
                onKeyDown={(e) => onRowKeyDown(e, item)}>
                {openImage ? (
                  <button type="button" onClick={openImage} aria-label={`View ${itemTitle(item)}`} className="rounded-md cursor-zoom-in focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
                    <GlyphTile item={item} />
                  </button>
                ) : <GlyphTile item={item} />}
                <div className="flex-1 min-w-0">
                  <p className="text-sm text-fg break-words">
                    {pinned && <PinGlyph />}
                    {pinned && <span className="sr-only">Pinned: </span>}
                    {safe ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noreferrer noopener"
                        {...(item.type === "attachment" ? { download: item.att.filename } : {})}
                        onClick={openImage ? (e) => { if (isPlainLeftClick(e)) { e.preventDefault(); e.currentTarget.focus(); openImage(); } } : undefined}
                        className={`text-info hover:underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis${openImage ? " cursor-zoom-in" : ""}`}
                      >{itemTitle(item)}</a>
                    ) : itemTitle(item)}
                  </p>
                  {description && <p className="text-xs text-fg-secondary break-words">{description}</p>}
                  <p className="text-xs text-fg-muted group-hover:text-fg-secondary group-focus-within:text-fg-secondary break-words">{meta}</p>
                </div>
                {writable && item.type !== "pull_request" && (
                  <div className={`flex items-center gap-0.5 shrink-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100 ${
                    // The menu is portaled, so focus inside it is not "within" the row.
                    menuKey === item.key ? "opacity-100" : "opacity-0"}`}>
                    <button type="button" className={ROW_ACTION} aria-pressed={pinned} onClick={() => void togglePin(item)}
                      aria-label={`${pinned ? "Unpin" : "Pin"} ${itemTitle(item)}`}>{pinned ? "Unpin" : "Pin"}</button>
                    {editable && (
                      <button type="button" data-focus={`edit:${item.key}`} className={ROW_ACTION} onClick={() => { clearStatus(); setEditingKey(item.key); }}
                        aria-label={`Edit ${itemTitle(item)}`}>Edit</button>
                    )}
                    <OverflowMenu
                      ariaLabel={`More actions for ${itemTitle(item)}`}
                      escapePriority={LINKS_FORM_ESCAPE_PRIORITY}
                      externalOpen={menuKey === item.key}
                      onExternalOpenChange={(o) => setMenuKey((k) => (o ? item.key : k === item.key ? null : k))}
                      triggerClassName={ROW_ACTION}
                      triggerIcon={<span aria-hidden="true">⋯</span>}
                      items={[
                        ...(item.type === "reference" ? [{ id: "copy", label: "Copy link", onSelect: () => copyLink(item.ref.url) }] : []),
                        ...(item.type === "attachment" && safe ? [{ id: "download", label: "Download", onSelect: () => download(href, item.att.filename) }] : []),
                        ...(item.type === "attachment" && editable && !uploadBlockedReason ? [{ id: "replace", label: "Replace file", onSelect: () => { replaceTarget.current = item.att; replaceInputRef.current?.click(); } }] : []),
                        ...(item.type === "reference" && editable ? [{ id: "edit", label: "Edit link", onSelect: () => setEditingKey(item.key) }] : []),
                        ...(editable ? [{ id: "remove", label: "Remove", danger: true, onSelect: () => remove(item) }] : []),
                      ]}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {uploads && <p role="status" aria-live="polite" className="sr-only" data-testid="links-upload-status">{uploads.announcement}</p>}
      {addSheetOpen && (
        <CardAddSheet
          uploadsOff={!!uploadBlockedReason}
          onClose={() => { setAddSheetOpen(false); setFocusTarget("phone-add"); }}
          onFiles={(files) => uploads?.start(files)}
          // Link opens the form, which takes focus itself: close without the return to Add.
          onLink={() => { setAddSheetOpen(false); startAdd(); }}
        />
      )}
      <input ref={replaceInputRef} type="file" className="hidden" onChange={(e) => void onReplaceChosen(e)} data-testid="links-replace-input" />
      <p role="status" aria-live="polite" aria-atomic="true" className="text-xs min-h-4 mt-1">
        {message && <span className={message === "Link copied." ? "text-fg-muted" : "text-danger"}>{message}</span>}
      </p>
      {viewerIndex !== null && images[viewerIndex] && (
        <ImageViewer
          images={images.map((i) => i.att)}
          index={viewerIndex}
          onIndex={setViewerIndex}
          onClose={() => setViewerIndex(null)}
          onRename={writable && ownsItem(images[viewerIndex]) ? () => { setEditingKey(images[viewerIndex].key); setViewerIndex(null); } : undefined}
        />
      )}
    </section>
  );
}

/**
 * With uploads turned off on the site the button is not rendered at all
 * (#2895): the reason line above the list says why, and a pasted file says it again.
 */
function UploadButton({ onClick, uploading, label }: { onClick: () => void; uploading?: boolean; label: string }) {
  return (
    <button type="button" className={`${BUTTON_SECONDARY} max-sm:hidden`} onClick={onClick} disabled={uploading}>
      {uploading ? "Uploading…" : label}
    </button>
  );
}

function AddLinkForm({ onAdd, onCancel, initialUrl = "", onLateFailure }: { onAdd: (body: { url: string; title: string; description?: string }) => Promise<void>; onCancel: () => void; initialUrl?: string; onLateFailure?: ReportActionFailure }) {
  const add = useLateFailure(onAdd, onLateFailure && ((err) => onLateFailure("Link not added", err)), () => onLateFailure?.succeeded?.("Link not added"));
  const [url, setUrl] = useState(initialUrl);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const valid = isSafeHttpUrl(url.trim());
  const rec = valid ? recognizeLink(url.trim()) : null;
  const suggestion = valid ? suggestTitleFromUrl(url.trim()) : "";
  useEscapeStack(() => { onCancel(); return true; }, LINKS_FORM_ESCAPE_PRIORITY);

  const submit = async () => {
    const clean = url.trim();
    if (!isSafeHttpUrl(clean)) { setError("Enter a full link that starts with https:// or http://."); return; }
    setBusy(true);
    setError(null);
    try {
      // The domain stands in for an empty title (the API requires one).
      await add({ url: clean, title: title.trim() || recognizeLink(clean).domain, description: description.trim() || undefined });
    } catch {
      setError("Could not add the link. Please try again.");
      setBusy(false);
    }
  };
  return (
    <form className="mb-2 flex flex-col gap-2 rounded-lg border border-line-strong p-3" data-testid="add-link-form"
      onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="text-xs font-medium text-fg-secondary">Link
        <input type="url" autoFocus={!initialUrl} className={INPUT} value={url} placeholder="https://"
          onChange={(e) => setUrl(e.target.value)}
          // Focus moves only after pasting a usable link, never on blur (Shift+Tab must work).
          onPaste={(e) => {
            if (isSafeHttpUrl(e.clipboardData?.getData("text").trim() ?? "")) setTimeout(() => titleRef.current?.focus(), 0);
          }} />
      </label>
      {/* Always mounted, so the line is announced when it appears. */}
      <div role="status">
        {rec && rec.kind !== "link" && <p className="text-xs text-fg-muted" data-testid="add-link-recognized">Recognized: {rec.name}{rec.number ? ` ${rec.number}` : ""} · {rec.domain}</p>}
      </div>
      <label className="text-xs font-medium text-fg-secondary">Title
        {/* A pasted link arrives filled in, so Title takes focus (#2895). */}
        <input ref={titleRef} autoFocus={!!initialUrl} className={INPUT} value={title} maxLength={200} placeholder="Name it so others know what it is"
          onChange={(e) => setTitle(e.target.value)} />
      </label>
      {suggestion && !title && (
        <button type="button" className="self-start max-w-full text-left rounded border border-line-strong px-2.5 py-0.5 text-xs text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11"
          onClick={() => setTitle(suggestion)}>Suggestion: {suggestion}</button>
      )}
      <label className="text-xs font-medium text-fg-secondary">Description <span className="font-normal text-fg-muted">(optional, one line)</span>
        <input className={INPUT} value={description} maxLength={500} placeholder="Why it matters to this card"
          onChange={(e) => setDescription(e.target.value)} />
      </label>
      <p role="alert" className={error ? "text-xs text-danger" : "sr-only"}>{error}</p>
      <div className="flex gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy || !url.trim()}>Add link</button>
        <button type="button" className={BUTTON_QUIET} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function EditForm({ item, pinnedElsewhere, onSave, onCancel, onRemove, onReplaceFile, onLateFailure }: {
  onLateFailure?: ReportActionFailure;
  item: Exclude<LinkItem, { type: "pull_request" }>;
  /** How many other items are pinned; two or more shows the pin help. */
  pinnedElsewhere: number;
  onSave: (patch: CardItemPatch) => Promise<void>;
  onCancel: () => void;
  onRemove?: () => void;
  onReplaceFile?: () => void;
}) {
  const isRef = item.type === "reference";
  const send = useLateFailure(onSave, onLateFailure && ((err) => onLateFailure(`Changes to “${itemTitle(item)}” not saved`, err)), () => onLateFailure?.succeeded?.(`Changes to “${itemTitle(item)}” not saved`));
  const initialTitle = isRef ? item.ref.title : item.att.title ?? item.att.filename;
  const initialDescription = isRef ? item.ref.description : item.att.description ?? "";
  const initialPinned = pinnedAt(item) != null;
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription);
  const [url, setUrl] = useState(isRef ? item.ref.url : "");
  const [pinned, setPinned] = useState(initialPinned);
  const [error, setError] = useState<string | null>(null);
  const helpId = useId();
  const [busy, setBusy] = useState(false);
  const pinHelp = pinnedElsewhere >= 2;
  useEscapeStack(() => { onCancel(); return true; }, LINKS_FORM_ESCAPE_PRIORITY);

  const save = async () => {
    const patch: CardItemPatch = {};
    if (title.trim() !== initialTitle) patch.title = title.trim();
    if (description.trim() !== initialDescription) patch.description = description.trim();
    if (isRef && url.trim() !== item.ref.url) {
      if (!isSafeHttpUrl(url.trim())) { setError("Enter a full link that starts with https:// or http://."); return; }
      patch.url = url.trim(); // the type is re-detected from the URL; the title is kept
    }
    if (pinned !== initialPinned) patch.pinned = pinned;
    if (isRef && patch.title === "") { setError("A link needs a title."); return; }
    if (busy) return;
    setBusy(true);
    try {
      await send(patch);
    } catch {
      setBusy(false);
      setError("Could not save. Please try again.");
    }
  };
  return (
    <form className="flex flex-col gap-2 rounded-lg border border-line-strong p-3" data-testid="edit-item-form"
      onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="text-xs font-medium text-fg-secondary">Title
        <input autoFocus className={INPUT} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="text-xs font-medium text-fg-secondary">Description
        <input className={INPUT} value={description} maxLength={500} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {isRef ? (
        <label className="text-xs font-medium text-fg-secondary">Link
          <input type="url" className={INPUT} value={url} onChange={(e) => setUrl(e.target.value)} />
        </label>
      ) : onReplaceFile && (
        <button type="button" className={`${BUTTON_SECONDARY} self-start`} onClick={onReplaceFile}>Replace file</button>
      )}
      <label className="flex items-center gap-2 text-sm text-fg max-sm:min-h-11">
        <input type="checkbox" className="accent-primary rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis" checked={pinned} onChange={(e) => setPinned(e.target.checked)} aria-describedby={pinHelp ? helpId : undefined} />
        Pinned
      </label>
      {pinHelp && pinned && (
        <p id={helpId} className="text-xs text-fg-muted">
          Two items already show on the first screen. This one will be listed under &quot;+{pinnedElsewhere - 1} pinned&quot; there.
        </p>
      )}
      <p role="alert" className={error ? "text-xs text-danger" : "sr-only"}>{error}</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy}>Save</button>
        <button type="button" className={BUTTON_QUIET} onClick={onCancel}>Cancel</button>
        {onRemove && (
          <button type="button" onClick={onRemove}
            className="ml-auto max-sm:min-h-11 px-2.5 py-1 text-xs font-medium rounded text-danger hover:bg-danger/20 hover:text-danger-on-tint focus:outline-none focus:ring-2 focus:ring-danger-emphasis">Remove</button>
        )}
      </div>
    </form>
  );
}
