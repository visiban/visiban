/**
 * The card's "Links and files" list (#2890): general links (`CardReference`),
 * uploaded files (`CardAttachment`) and the card's pull/merge request
 * reference (`external_ref`, read-only here) in one list. Pinned items sort
 * first, by `pinned_at`. Provider recognition is from the URL only
 * (`recognizeLink`); nothing is fetched.
 *
 * Removal is final once the 12 s undo window closes: the DELETE is only sent
 * then, so Undo is a local restore (restore-later is #2900).
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CardAttachment, CardExternalRef, CardReference } from "../../types";
import {
  addCardReference, deleteCardReference, getCardReferences, updateCardAttachment, updateCardReference,
  uploadCardAttachment,
} from "../../api/cards";
import type { CardItemPatch } from "../../api/cards";
import { PROVIDER_LABELS, recognizeLink, suggestTitleFromUrl } from "../../utils/externalRef";
import type { LinkKind } from "../../utils/externalRef";
import { isSafeHttpUrl } from "../../utils/safeUrl";
import { formatShortcut } from "../../utils/platform";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useToast } from "../../contexts/useToast";

/** Above the card sheet and its field editors (41-44), below toasts (61). */
export const LINKS_FORM_ESCAPE_PRIORITY = 45;
export const IMAGE_VIEWER_ESCAPE_PRIORITY = 50;
export const REMOVE_UNDO_MS = 12_000;

type Kind = LinkKind | "file" | "image" | "pull_request";

export type LinkItem =
  | { key: string; type: "reference"; ref: CardReference }
  | { key: string; type: "attachment"; att: CardAttachment }
  | { key: string; type: "pull_request"; ext: CardExternalRef };

interface Props {
  boardId: number;
  cardId: number;
  externalRef: CardExternalRef | null;
  attachments: CardAttachment[];
  attachmentsLoading?: boolean;
  onAttachmentsChange: (next: CardAttachment[] | ((prev: CardAttachment[]) => CardAttachment[])) => void;
  /** Sends the DELETE and updates the card's count; rejects on failure. */
  onRemoveAttachment: (id: number) => Promise<void>;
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
  formatDate: (iso: string) => string;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/i;

export function isImage(att: CardAttachment): boolean {
  return IMAGE_EXT.test(att.filename);
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function itemTitle(item: LinkItem): string {
  if (item.type === "reference") return item.ref.title;
  if (item.type === "attachment") return item.att.title || item.att.filename;
  return `${PROVIDER_LABELS[item.ext.provider] ?? "Pull request"} ${item.ext.ref}`;
}

function pinnedAt(item: LinkItem): string | null {
  if (item.type === "reference") return item.ref.pinned_at;
  if (item.type === "attachment") return item.att.pinned_at ?? null;
  return null;
}

/** Pinned first (oldest pin first), then the PR/MR reference, then links, then files newest first. */
export function sortItems(items: LinkItem[]): LinkItem[] {
  const rank = (i: LinkItem) => (i.type === "pull_request" ? 0 : i.type === "reference" ? 1 : 2);
  return [...items].sort((a, b) => {
    const pa = pinnedAt(a), pb = pinnedAt(b);
    if (pa && pb) return pa.localeCompare(pb);
    if (pa) return -1;
    if (pb) return 1;
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (a.type === "reference" && b.type === "reference") return a.ref.position - b.ref.position;
    return 0;
  });
}

function kindOf(item: LinkItem): Kind {
  if (item.type === "pull_request") return "pull_request";
  if (item.type === "attachment") return isImage(item.att) ? "image" : "file";
  return recognizeLink(item.ref.url).kind;
}

export function metaSource(item: LinkItem): string {
  if (item.type === "pull_request") return PROVIDER_LABELS[item.ext.provider] ?? "Pull request";
  if (item.type === "attachment") {
    const { att } = item;
    if (att.source === "paste" && isImage(att)) {
      const ext = att.filename.split(".").pop()?.toUpperCase() ?? "";
      return `Screenshot · ${ext} ${formatSize(att.size)}`;
    }
    return `File · ${formatSize(att.size)}`;
  }
  const rec = recognizeLink(item.ref.url);
  return rec.number ? `${rec.name} ${rec.number}` : rec.name;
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
      <img src={item.att.url} alt="" className="w-10 h-10 rounded-md object-cover shrink-0 bg-surface-sunken" />
    );
  }
  return (
    <span className="w-10 h-10 rounded-md bg-surface-sunken text-fg-secondary flex items-center justify-center shrink-0" aria-hidden="true">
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
  "min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 px-2 text-xs font-medium text-fg-secondary hover:text-fg rounded " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const BUTTON_SECONDARY =
  "max-sm:min-h-11 px-2.5 py-1 text-xs font-medium rounded-md border border-border text-fg hover:bg-surface-hover " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40";
const BUTTON_PRIMARY =
  "max-sm:min-h-11 px-3 py-1.5 text-xs font-medium rounded-md bg-primary text-fg-on-primary hover:bg-primary-hover " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40";
const INPUT =
  "w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-faint " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

export default function LinksAndFiles(props: Props) {
  const {
    boardId, cardId, externalRef, attachments, attachmentsLoading, onAttachmentsChange, onRemoveAttachment,
    onUploadClick, uploading, uploadBlockedReason, uploadError, canWrite, canModifyOthers, currentUserId,
    demoReason, refreshSignal = 0, formatDate,
  } = props;
  const toast = useToast();
  const [references, setReferences] = useState<CardReference[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [menuKey, setMenuKey] = useState<string | null>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<{ item: LinkItem; timer: ReturnType<typeof setTimeout> } | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<CardAttachment | null>(null);
  const writable = canWrite && !demoReason;

  const loadReferences = useCallback(() => {
    getCardReferences(boardId, cardId).then((data) => { setReferences(data); setLoadFailed(false); }).catch(() => setLoadFailed(true));
  }, [boardId, cardId]);
  // Mount load plus a refetch on a remote card.updated (refreshSignal, #1310).
  useEffect(() => { loadReferences(); }, [loadReferences, refreshSignal]);

  const items = useMemo(() => {
    const list: LinkItem[] = [
      ...references.map((ref) => ({ key: `r${ref.id}`, type: "reference" as const, ref })),
      ...attachments.map((att) => ({ key: `a${att.id}`, type: "attachment" as const, att })),
    ];
    if (externalRef) list.push({ key: "pr", type: "pull_request", ext: externalRef });
    return sortItems(list.filter((i) => i.key !== pendingRemoval?.item.key));
  }, [references, attachments, externalRef, pendingRemoval]);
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

  const togglePin = async (item: LinkItem) => {
    try {
      await patchItem(item, { pinned: !pinnedAt(item) });
    } catch {
      setStatus(`Failed to ${pinnedAt(item) ? "unpin" : "pin"} ${itemTitle(item)}. Please try again.`);
    }
  };

  const commitRemoval = async (item: LinkItem) => {
    try {
      if (item.type === "reference") {
        await deleteCardReference(boardId, cardId, item.ref.id);
        setReferences((prev) => prev.filter((r) => r.id !== item.ref.id));
      } else if (item.type === "attachment") {
        await onRemoveAttachment(item.att.id);
      }
    } catch {
      setStatus(`Failed to remove ${itemTitle(item)}. Please try again.`);
    } finally {
      setPendingRemoval((p) => (p?.item.key === item.key ? null : p));
    }
  };

  const undoRemoval = () => {
    setPendingRemoval((p) => {
      if (p) clearTimeout(p.timer);
      return null;
    });
    toast.dismiss(`links:${cardId}`);
  };

  const remove = (item: LinkItem) => {
    setMenuKey(null);
    setEditingKey(null);
    // One pending removal at a time: a second one commits the first now.
    if (pendingRemoval) {
      clearTimeout(pendingRemoval.timer);
      void commitRemoval(pendingRemoval.item);
    }
    const timer = setTimeout(() => {
      toast.dismiss(`links:${cardId}`);
      void commitRemoval(item);
    }, REMOVE_UNDO_MS);
    setPendingRemoval({ item, timer });
    toast.notify({
      key: `links:${cardId}`,
      variant: "info",
      title: `Removed ${itemTitle(item)}`,
      durationMs: REMOVE_UNDO_MS,
      announce: false,
      action: { label: "Undo", undo: true, onAction: undoRemoval },
      testId: "links-remove-toast",
    });
  };
  // A removal still pending when the sheet closes is committed, not dropped.
  const pendingRef = useRef(pendingRemoval);
  pendingRef.current = pendingRemoval;
  useEffect(() => () => {
    const p = pendingRef.current;
    if (p) {
      clearTimeout(p.timer);
      if (p.item.type === "reference") void deleteCardReference(boardId, cardId, p.item.ref.id).catch(() => {});
      else if (p.item.type === "attachment") void onRemoveAttachment(p.item.att.id).catch(() => {});
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- unmount only; ids are stable for this sheet's lifetime
  }, []);

  const onReplaceChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const old = replaceTarget.current;
    e.target.value = "";
    if (!file || !old) return;
    try {
      const fresh = await uploadCardAttachment(boardId, cardId, file, {
        title: old.title ?? undefined, description: old.description || undefined,
      });
      onAttachmentsChange((prev) => [fresh, ...prev]);
      await onRemoveAttachment(old.id);
    } catch {
      setStatus(`Failed to replace ${old.title || old.filename}. Please try again.`);
    }
  };

  const copyLink = (url: string) => {
    setMenuKey(null);
    void navigator.clipboard?.writeText(url).then(() => setStatus("Link copied."), () => setStatus("Could not copy the link."));
  };

  const pasteHint = `Paste (${formatShortcut({ mod: true, key: "V" })}) anywhere on the open card adds what is on your clipboard`;
  const loading = attachmentsLoading && references.length === 0;

  return (
    <section aria-labelledby={`links-files-${cardId}`} data-testid="links-and-files">
      <div className="flex items-center justify-between gap-2 mb-2">
        <h3 id={`links-files-${cardId}`} className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
          Links and files
          <span className="ml-1.5 normal-case font-normal" data-testid="links-files-count">{items.length}</span>
        </h3>
        {writable && items.length > 0 && (
          <div className="flex items-center gap-1.5">
            <button type="button" className={BUTTON_SECONDARY} onClick={() => setAdding(true)}>Add link</button>
            <UploadButton onClick={onUploadClick} uploading={uploading} blockedReason={uploadBlockedReason} label="Upload" />
          </div>
        )}
      </div>
      {demoReason && <p className="text-xs text-fg-muted mb-2" data-testid="links-demo-reason">{demoReason}</p>}
      {writable && uploadBlockedReason && (
        <p id={`upload-blocked-${cardId}`} className="text-xs text-fg-muted mb-2">{uploadBlockedReason}</p>
      )}
      {adding && writable && (
        <AddLinkForm
          onCancel={() => setAdding(false)}
          onAdd={async (body) => {
            const ref = await addCardReference(boardId, cardId, body);
            setReferences((prev) => [...prev, ref]);
            setAdding(false);
          }}
        />
      )}
      {pendingRemoval && (
        <div className="flex items-center justify-between gap-2 rounded-md bg-surface-hover px-3 py-2 mb-1.5 text-sm" data-testid="links-undo-row">
          <span className="text-fg-secondary break-words min-w-0">Removed {itemTitle(pendingRemoval.item)}</span>
          <button type="button" className={BUTTON_SECONDARY} onClick={undoRemoval}>Undo</button>
        </div>
      )}
      {loading ? (
        <div className="h-14 rounded-lg bg-surface-hover animate-pulse" data-testid="links-skeleton" />
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border px-4 py-5 text-center" data-testid="links-empty">
          {writable ? (
            <>
              <p className="text-sm text-fg-secondary">Paste a link, drop a file, or choose one</p>
              <div className="mt-3 flex justify-center gap-2">
                <button type="button" className={BUTTON_SECONDARY} onClick={() => setAdding(true)}>Add link</button>
                <UploadButton onClick={onUploadClick} uploading={uploading} blockedReason={uploadBlockedReason} label="Upload file" />
              </div>
              <p className="mt-3 text-xs text-fg-muted">{pasteHint}</p>
            </>
          ) : (
            <p className="text-sm text-fg-muted">No links or files yet.</p>
          )}
        </div>
      ) : (
        <ul className="flex flex-col gap-1.5" data-testid="links-list">
          {items.map((item) => {
            const pinned = pinnedAt(item) != null;
            const href = item.type === "reference" ? item.ref.url : item.type === "attachment" ? item.att.url : item.ext.url;
            const safe = isSafeHttpUrl(href);
            const who = item.type === "reference" ? item.ref.created_by?.username : item.type === "attachment" ? item.att.uploaded_by?.username : null;
            const when = item.type === "reference" ? item.ref.created_at : item.type === "attachment" ? item.att.uploaded_at : null;
            const description = item.type === "reference" ? item.ref.description : item.type === "attachment" ? item.att.description : "";
            const meta = [metaSource(item), who, when ? formatDate(when) : null].filter(Boolean).join(" · ");
            const editable = writable && ownsItem(item);
            if (editingKey === item.key && writable && item.type !== "pull_request") {
              return (
                <li key={item.key}>
                  <EditForm
                    item={item}
                    canEditText={editable}
                    pinHelp={!pinned && pinnedCount >= 2}
                    onCancel={() => setEditingKey(null)}
                    onRemove={editable ? () => remove(item) : undefined}
                    onReplaceFile={item.type === "attachment" && editable ? () => { replaceTarget.current = item.att; replaceInputRef.current?.click(); } : undefined}
                    onSave={async (patch) => { await patchItem(item, patch); setEditingKey(null); }}
                  />
                </li>
              );
            }
            const openImage = item.type === "attachment" && isImage(item.att)
              ? () => setViewerIndex(images.findIndex((i) => i.key === item.key))
              : undefined;
            return (
              <li key={item.key} className="group relative flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-surface-hover focus-within:bg-surface-hover" data-testid="links-row">
                {openImage ? (
                  <button type="button" onClick={openImage} aria-label={`View ${itemTitle(item)}`} className="rounded-md focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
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
                        className="text-info hover:underline"
                      >{itemTitle(item)}</a>
                    ) : itemTitle(item)}
                  </p>
                  {description && <p className="text-xs text-fg-secondary break-words">{description}</p>}
                  <p className="text-xs text-fg-muted break-words">{meta}</p>
                </div>
                {writable && item.type !== "pull_request" && (
                  <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
                    <button type="button" className={ROW_ACTION} aria-pressed={pinned} onClick={() => void togglePin(item)}
                      aria-label={`${pinned ? "Unpin" : "Pin"} ${itemTitle(item)}`}>{pinned ? "Unpin" : "Pin"}</button>
                    <button type="button" className={ROW_ACTION} onClick={() => setEditingKey(item.key)}
                      aria-label={`Edit ${itemTitle(item)}`}>Edit</button>
                    <RowMenu
                      open={menuKey === item.key}
                      onToggle={(o) => setMenuKey(o ? item.key : null)}
                      title={itemTitle(item)}
                      entries={[
                        ...(item.type === "reference" ? [{ label: "Copy link", run: () => copyLink(item.ref.url) }] : []),
                        ...(item.type === "attachment" && safe ? [{ label: "Download", run: () => { setMenuKey(null); window.open(item.att.url, "_blank", "noopener"); } }] : []),
                        ...(item.type === "attachment" && editable ? [{ label: "Replace file", run: () => { setMenuKey(null); replaceTarget.current = item.att; replaceInputRef.current?.click(); } }] : []),
                        ...(item.type === "reference" && editable ? [{ label: "Edit link", run: () => { setMenuKey(null); setEditingKey(item.key); } }] : []),
                        ...(editable ? [{ label: "Remove", danger: true, run: () => remove(item) }] : []),
                      ]}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <input ref={replaceInputRef} type="file" className="hidden" onChange={(e) => void onReplaceChosen(e)} data-testid="links-replace-input" />
      <p role="status" aria-live="polite" aria-atomic="true" className="text-xs min-h-4 mt-1">
        {(status || uploadError || (loadFailed ? "Could not load links. Reopen the card to try again." : null)) && (
          <span className={status === "Link copied." ? "text-fg-muted" : "text-danger"}>{status || uploadError || "Could not load links. Reopen the card to try again."}</span>
        )}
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

function UploadButton({ onClick, uploading, blockedReason, label }: { onClick: () => void; uploading?: boolean; blockedReason?: string | null; label: string }) {
  if (blockedReason) {
    return (
      <button type="button" aria-disabled="true" title={blockedReason} aria-label={`${label}. ${blockedReason}`}
        onClick={(e) => e.preventDefault()} className={`${BUTTON_SECONDARY} opacity-40 cursor-not-allowed`}>{label}</button>
    );
  }
  return (
    <button type="button" className={BUTTON_SECONDARY} onClick={onClick} disabled={uploading}>
      {uploading ? "Uploading…" : label}
    </button>
  );
}

function RowMenu({ open, onToggle, title, entries }: {
  open: boolean; onToggle: (open: boolean) => void; title: string;
  entries: { label: string; danger?: boolean; run: () => void }[];
}) {
  const menuId = useId();
  useEscapeStack(() => {
    if (!open) return false;
    onToggle(false);
    return true;
  }, LINKS_FORM_ESCAPE_PRIORITY);
  if (entries.length === 0) return null;
  return (
    <div className="relative">
      <button type="button" className={ROW_ACTION} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        aria-label={`More actions for ${title}`} onClick={() => onToggle(!open)}>⋯</button>
      {open && (
        <ul id={menuId} role="menu" className="absolute right-0 top-full z-20 mt-1 min-w-40 rounded-md border border-border bg-surface py-1 shadow-lg">
          {entries.map((e) => (
            <li key={e.label} role="none">
              <button type="button" role="menuitem" onClick={e.run}
                className={`w-full text-left px-3 py-2 text-sm hover:bg-surface-hover focus:bg-surface-hover focus:outline-none ${e.danger ? "text-danger" : "text-fg"}`}>
                {e.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AddLinkForm({ onAdd, onCancel }: { onAdd: (body: { url: string; title: string; description?: string }) => Promise<void>; onCancel: () => void }) {
  const [url, setUrl] = useState("");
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
      await onAdd({ url: clean, title: title.trim() || recognizeLink(clean).domain, description: description.trim() || undefined });
    } catch {
      setError("Could not add the link. Please try again.");
      setBusy(false);
    }
  };
  return (
    <form className="mb-2 flex flex-col gap-2 rounded-lg border border-border p-3" data-testid="add-link-form"
      onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <label className="text-xs font-medium text-fg-secondary">Link
        <input type="url" autoFocus className={INPUT} value={url} placeholder="https://"
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => { if (isSafeHttpUrl(url.trim()) && !title) titleRef.current?.focus(); }}
          onPaste={() => setTimeout(() => titleRef.current?.focus(), 0)} />
      </label>
      {rec && <p className="text-xs text-fg-muted" data-testid="add-link-recognized">Recognized: {rec.name}{rec.number ? ` ${rec.number}` : ""} · {rec.domain}</p>}
      <label className="text-xs font-medium text-fg-secondary">Title
        <input ref={titleRef} className={INPUT} value={title} maxLength={200} placeholder="Name it so others know what it is"
          onChange={(e) => setTitle(e.target.value)} />
      </label>
      {suggestion && !title && (
        <button type="button" className="self-start rounded-full border border-border px-2.5 py-0.5 text-xs text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11"
          onClick={() => setTitle(suggestion)}>Suggestion: {suggestion}</button>
      )}
      <label className="text-xs font-medium text-fg-secondary">Description <span className="font-normal text-fg-muted">(optional, one line)</span>
        <input className={INPUT} value={description} maxLength={500} placeholder="Why it matters to this card"
          onChange={(e) => setDescription(e.target.value)} />
      </label>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy || !url.trim()}>Add link</button>
        <button type="button" className={BUTTON_SECONDARY} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

function EditForm({ item, canEditText, pinHelp, onSave, onCancel, onRemove, onReplaceFile }: {
  item: Exclude<LinkItem, { type: "pull_request" }>;
  canEditText: boolean;
  pinHelp: boolean;
  onSave: (patch: CardItemPatch) => Promise<void>;
  onCancel: () => void;
  onRemove?: () => void;
  onReplaceFile?: () => void;
}) {
  const isRef = item.type === "reference";
  const initialTitle = isRef ? item.ref.title : item.att.title ?? item.att.filename;
  const initialDescription = isRef ? item.ref.description : item.att.description ?? "";
  const initialPinned = pinnedAt(item) != null;
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription);
  const [url, setUrl] = useState(isRef ? item.ref.url : "");
  const [pinned, setPinned] = useState(initialPinned);
  const [error, setError] = useState<string | null>(null);
  const helpId = useId();
  useEscapeStack(() => { onCancel(); return true; }, LINKS_FORM_ESCAPE_PRIORITY);

  const save = async () => {
    const patch: CardItemPatch = {};
    if (canEditText && title.trim() !== initialTitle) patch.title = title.trim();
    if (canEditText && description.trim() !== initialDescription) patch.description = description.trim();
    if (canEditText && isRef && url.trim() !== item.ref.url) {
      if (!isSafeHttpUrl(url.trim())) { setError("Enter a full link that starts with https:// or http://."); return; }
      patch.url = url.trim(); // the type is re-detected from the URL; the title is kept
    }
    if (pinned !== initialPinned) patch.pinned = pinned;
    if (isRef && patch.title === "") { setError("A link needs a title."); return; }
    try {
      await onSave(patch);
    } catch {
      setError("Could not save. Please try again.");
    }
  };
  return (
    <form className="flex flex-col gap-2 rounded-lg border border-border p-3" data-testid="edit-item-form"
      onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <label className="text-xs font-medium text-fg-secondary">Title
        <input className={INPUT} value={title} maxLength={200} disabled={!canEditText} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="text-xs font-medium text-fg-secondary">Description
        <input className={INPUT} value={description} maxLength={500} disabled={!canEditText} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {isRef ? (
        <label className="text-xs font-medium text-fg-secondary">Link
          <input type="url" className={INPUT} value={url} disabled={!canEditText} onChange={(e) => setUrl(e.target.value)} />
        </label>
      ) : onReplaceFile && (
        <button type="button" className={`${BUTTON_SECONDARY} self-start`} onClick={onReplaceFile}>Replace file</button>
      )}
      <label className="flex items-center gap-2 text-sm text-fg max-sm:min-h-11">
        <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} aria-describedby={pinHelp ? helpId : undefined} />
        Pinned
      </label>
      {pinHelp && pinned && (
        <p id={helpId} className="text-xs text-fg-muted">
          Two items already show on the first screen. Pinning this one puts it first in the list and under &quot;+1 pinned&quot; on the first screen.
        </p>
      )}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={BUTTON_PRIMARY}>Save</button>
        <button type="button" className={BUTTON_SECONDARY} onClick={onCancel}>Cancel</button>
        {onRemove && (
          <button type="button" onClick={onRemove}
            className="ml-auto max-sm:min-h-11 px-2.5 py-1 text-xs font-medium rounded-md text-danger hover:bg-danger-subtle focus:outline-none focus:ring-2 focus:ring-danger-emphasis">Remove</button>
        )}
      </div>
    </form>
  );
}

function ImageViewer({ images, index, onIndex, onClose, onRename }: {
  images: CardAttachment[]; index: number; onIndex: (i: number) => void; onClose: () => void; onRename?: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const img = images[index];
  useEscapeStack(() => { onClose(); return true; }, IMAGE_VIEWER_ESCAPE_PRIORITY);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => previous?.focus?.();
  }, []);
  // Focus trap: Tab and Shift+Tab cycle inside the dialog.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowRight" && index < images.length - 1) onIndex(index + 1);
    if (e.key === "ArrowLeft" && index > 0) onIndex(index - 1);
    if (e.key !== "Tab" || !dialogRef.current) return;
    const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>("button:not([disabled]), a[href]"));
    if (focusable.length === 0) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  const nav = "min-h-11 min-w-11 rounded-md text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40";
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-overlay p-4">
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={onKeyDown}
        className="flex max-h-full w-full max-w-3xl flex-col gap-2 rounded-lg bg-surface p-3 shadow-xl" data-testid="image-viewer">
        <div className="flex items-center gap-2">
          <h2 id={titleId} className="flex-1 min-w-0 text-sm font-medium text-fg break-words">
            {img.title || img.filename} <span className="font-normal text-fg-muted">{index + 1} of {images.length}</span>
          </h2>
          {onRename && <button type="button" className={BUTTON_SECONDARY} onClick={onRename}>Rename</button>}
          {isSafeHttpUrl(img.url) && <a href={img.url} download={img.filename} className={`${BUTTON_SECONDARY} inline-flex items-center`}>Download</a>}
          <button ref={closeRef} type="button" className={BUTTON_SECONDARY} onClick={onClose}>Close</button>
        </div>
        <div className="flex items-center gap-2 min-h-0">
          <button type="button" className={nav} aria-label="Previous image" disabled={index === 0} onClick={() => onIndex(index - 1)}>‹</button>
          <img src={img.url} alt={img.title || img.filename} className="min-w-0 flex-1 max-h-[70vh] object-contain" />
          <button type="button" className={nav} aria-label="Next image" disabled={index === images.length - 1} onClick={() => onIndex(index + 1)}>›</button>
        </div>
        {img.description && <p className="text-xs text-fg-secondary break-words">{img.description}</p>}
      </div>
    </div>
  );
}
