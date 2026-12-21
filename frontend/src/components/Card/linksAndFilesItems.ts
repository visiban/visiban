/**
 * Pure helpers for the card's Links and files list (#2890): item shapes,
 * ordering, labels and sizes. Kept out of LinksAndFiles.tsx so that file
 * exports only its component (react-refresh).
 */
import type { CardAttachment, CardExternalRef, CardReference } from "../../types";
import { PROVIDER_LABELS, recognizeLink } from "../../utils/externalRef";
import type { LinkKind } from "../../utils/externalRef";

/**
 * The add/edit forms and the row menu sit with the other card-detail overlays
 * (35-39, next to the MR/PR link editor at 38): above the sheet (30), below
 * the card title (43) and custom-field inputs (44), so a focused field with an
 * unsaved edit still gets Escape first. The image viewer is a modal over the
 * sheet, so it outranks every card-detail layer; only toasts (61) and the
 * palette (60) sit above it. Both are listed in useEscapeStack.ts.
 */
export const LINKS_FORM_ESCAPE_PRIORITY = 38.5;
export const IMAGE_VIEWER_ESCAPE_PRIORITY = 50;
export const REMOVE_UNDO_MS = 12_000;

export type Kind = LinkKind | "file" | "image" | "pull_request";

export type LinkItem =
  | { key: string; type: "reference"; ref: CardReference }
  | { key: string; type: "attachment"; att: CardAttachment }
  | { key: string; type: "pull_request"; ext: CardExternalRef };


/** A plain unmodified left click. Ctrl/Cmd/Shift/Alt-click and middle-click keep the browser's new-tab behavior. */
export function isPlainLeftClick(e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif)$/i;

export function isImage(att: CardAttachment): boolean {
  return IMAGE_EXT.test(att.filename);
}

/**
 * A file's URL is absolute from the REST list, but a serializer run without a
 * request (a broadcast payload) gives a same-origin path. Resolve it against
 * this page before the http(s) check, so such a file still gets its link and
 * Download.
 */
export function fileHref(att: CardAttachment): string {
  try {
    return new URL(att.url, window.location.origin).href;
  } catch {
    return att.url;
  }
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function itemTitle(item: LinkItem): string {
  if (item.type === "reference") return item.ref.title;
  if (item.type === "attachment") return item.att.title || item.att.filename;
  return `${PROVIDER_LABELS[item.ext.provider] ?? "Pull request"} ${item.ext.ref}`;
}

export function pinnedAt(item: LinkItem): string | null {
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

/**
 * The images the viewer steps through, in Links and files order (pinned first, then list order),
 * so a comment image and the Links and files row step through the same sequence (#3279).
 */
export function viewerImages(attachments: CardAttachment[], hidden?: ReadonlySet<string>): CardAttachment[] {
  // `hidden` is the rows pending removal (useLinkRemoval): both entry points skip them (#3280).
  const items = attachments.filter((a) => isImage(a) && !hidden?.has(`a${a.id}`)).map((att) => ({ key: `a${att.id}`, type: "attachment" as const, att }));
  return (sortItems(items) as typeof items).map((i) => i.att);
}

export function kindOf(item: LinkItem): Kind {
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
    // A file put inline says where it is shown (#2896, #3268).
    if (att.source === "description") return `In description · ${formatSize(att.size)}`;
    if (att.source === "comment") return `From a comment · ${formatSize(att.size)}`;
    return `File · ${formatSize(att.size)}`;
  }
  const rec = recognizeLink(item.ref.url);
  return rec.number ? `${rec.name} ${rec.number}` : rec.name;
}
