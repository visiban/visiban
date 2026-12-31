/**
 * Paste and drop onto an open card (#2895): read what the clipboard or a drop
 * carries, then decide what it does from where focus is. Pure, so the whole
 * routing table is unit-tested without a sheet.
 *
 * Nothing here fetches a pasted URL (no server fetch, #2887 threat model): a
 * URL only ever fills the Add link form, and only when its scheme is on the
 * allow-list below.
 */
import { DEMO_LINK_REASON, DEMO_UPLOAD_REASON } from "../../constants/demoCopy";

/** Where the paste lands. `description` and `comment` are the two inline targets #2896 adds images to. */
export type PasteTarget = "sheet" | "description" | "comment" | "field";

export interface TransferContent {
  files: File[];
  /** The pasted text when it is a single link with an allowed scheme, else null. */
  url: string | null;
  text: string;
  /** HTML that carries images (a copied web page or document), with no file of its own. */
  richWithImages: boolean;
}

/**
 * Schemes a pasted link may have. The threat model allows http, https and
 * mailto; the Add link form and the reference API accept http and https only,
 * so mailto is left out rather than filling a form that would refuse it.
 */
const PASTE_LINK_SCHEMES = new Set(["http:", "https:"]);

/** A single link with an allowed scheme, or null. Whitespace inside means it is text, not a link. */
export function safePastedUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text || /\s/.test(text)) return null;
  try {
    const url = new URL(text);
    return PASTE_LINK_SCHEMES.has(url.protocol) ? text : null;
  } catch {
    return null;
  }
}

/** The words of clipboard HTML: no markup, no style sheet, no image's alt text. */
export function textOfHtml(html: string): string {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  for (const el of body.querySelectorAll("style, script, template, title")) el.remove();
  return body.textContent ?? "";
}

const ADDRESS = /^(?:[a-z][a-z0-9+.-]*:\/\/|data:|blob:|file:)\S+$/i;

/** A line that only says which file it is: its name, a path ending in it, or the address it was copied from. */
function namesAFile(line: string, names: string[]): boolean {
  let text = line.trim();
  if (ADDRESS.test(text)) return true;
  try {
    text = decodeURIComponent(text);
  } catch {
    // Not an encoded path: compared as it is.
  }
  return names.some((name) => text === name || text.endsWith(`/${name}`) || text.endsWith(`\\${name}`));
}

/**
 * The files a paste or a drop is taken for (#3661). One rule for a paste anywhere on the sheet (a
 * plain field, both rich editors, the Markdown field) and for a drop on an editor: text wins. A drop
 * on the sheet itself is still taken for its files (`routeDrop`), since it has nowhere to put text.
 *
 * A clipboard holds one thing in several forms, so a file beside text is the source's picture of
 * that text (a spreadsheet copies its cells as tabs, as HTML and as an image) and taking the file
 * would drop the words. Files are taken only
 * when the clipboard says nothing of its own: no text, or only the files' names, paths or address
 * (a copied file, a copied image and its `<img>`). With HTML there, the HTML decides: its plain-text
 * twin may be an image's address.
 */
export function filesToTake(dt: DataTransfer | null): File[] {
  const files = Array.from(dt?.files ?? []);
  if (!dt || !files.length) return files;
  const html = dt.getData("text/html") || "";
  const text = html.trim() ? textOfHtml(html) : dt.getData("text/plain") || dt.getData("text") || "";
  const names = files.map((f) => f.name);
  return text.split(/[\r\n]+/).some((line) => line.trim() && !namesAFile(line, names)) ? [] : files;
}

export function readTransfer(dt: DataTransfer | null): TransferContent {
  if (!dt) return { files: [], url: null, text: "", richWithImages: false };
  const files = filesToTake(dt);
  const text = dt.getData("text/plain") || dt.getData("text") || "";
  const html = dt.getData("text/html") || "";
  return {
    files,
    url: files.length ? null : safePastedUrl(text),
    text,
    richWithImages: files.length === 0 && /<img\b/i.test(html),
  };
}

/** How many files a drag carries, while it is still over the sheet (the files themselves are not readable yet). */
export function dragFileCount(dt: DataTransfer | null): number {
  if (!dt) return 0;
  const items = Array.from(dt.items ?? []);
  if (items.length) return items.filter((i) => i.kind === "file").length;
  return Array.from(dt.types ?? []).includes("Files") ? 1 : 0;
}

export function isFileDrag(dt: DataTransfer | null): boolean {
  return !!dt && Array.from(dt.types ?? []).includes("Files");
}

function isTextField(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) {
    return !["button", "checkbox", "radio", "submit", "reset", "file", "range", "color", "image"].includes(el.type);
  }
  return el instanceof HTMLElement && el.isContentEditable;
}

/** Where focus is: the description editor, the comment composer, another field, or the sheet itself. */
export function pasteTarget(target: EventTarget | null): PasteTarget {
  if (!(target instanceof Element)) return "sheet";
  const marked = target.closest<HTMLElement>("[data-paste-target]")?.dataset.pasteTarget;
  if (marked === "description" || marked === "comment") return marked;
  return isTextField(target) ? "field" : "sheet";
}

/** The field's name for the "Images can't go in …" toast. */
export function fieldName(target: EventTarget | null): string {
  if (!(target instanceof HTMLElement)) return "this field";
  const aria = target.getAttribute("aria-label");
  if (aria) return aria;
  const label = (target as HTMLInputElement).labels?.[0]?.textContent?.trim();
  return label || "this field";
}

export interface PasteContext {
  /** Can add links and files: an annotation role on a site that is not the demo. */
  canAdd: boolean;
  demoMode: boolean;
  uploadsOff: boolean;
  /**
   * Inline targets that take images and links themselves (#3268): the rich
   * editors upload pasted or dropped images inline and list other files. A
   * target not in the set gets text only, as before.
   */
  inlineTargets?: ReadonlySet<PasteTarget>;
}

export const UPLOADS_OFF_COPY = "Uploads are turned off on this site.";
export const VIEW_ONLY_COPY = "View only: you can't add files here";
export const TEXT_HINT_COPY = "Select a field to paste text.";

export type PasteAction =
  /** Let the browser paste as it would anyway. */
  | { type: "default" }
  /** Swallow the paste; nothing happens. */
  | { type: "none" }
  /** Swallow the paste and say why. */
  | { type: "notice"; variant: "info" | "blocked"; message: string }
  /** Upload the files at once; `nameStep` for one image pasted with nothing focused. */
  | { type: "upload"; files: File[]; nameStep: boolean }
  /** Not inserted in a plain field; offer to add the files to Links and files instead. */
  | { type: "offer"; files: File[]; field: string }
  /** Open Add link with the URL filled in and Title focused. */
  | { type: "add-link"; url: string };

export function routePaste(content: TransferContent, target: PasteTarget, ctx: PasteContext, field = "this field"): PasteAction {
  const { files, url, text, richWithImages } = content;
  if (files.length) {
    if (ctx.demoMode) return { type: "notice", variant: "blocked", message: DEMO_UPLOAD_REASON };
    if (!ctx.canAdd) return { type: "notice", variant: "blocked", message: VIEW_ONLY_COPY };
    // Description and comment are #2896's (inline images, `inlineTargets`);
    // until then they behave as today: the browser's own paste, text only.
    if (target === "description" || target === "comment") {
      // An inline target's editor uploads the files itself (images inline, others listed).
      if (ctx.inlineTargets?.has(target) && ctx.uploadsOff) return { type: "notice", variant: "blocked", message: UPLOADS_OFF_COPY };
      return { type: "default" };
    }
    if (ctx.uploadsOff) return { type: "notice", variant: "blocked", message: UPLOADS_OFF_COPY };
    if (target === "field") return { type: "offer", files, field };
    const single = files.length === 1 && files[0].type.startsWith("image/");
    return { type: "upload", files, nameStep: single };
  }
  // Demo (#2896): a link pasted into the description says why it stays text.
  if (url && ctx.demoMode && target === "description") return { type: "notice", variant: "blocked", message: DEMO_LINK_REASON };
  if (target !== "sheet") return { type: "default" };
  if (url) {
    if (ctx.demoMode) return { type: "notice", variant: "blocked", message: DEMO_LINK_REASON };
    return ctx.canAdd ? { type: "add-link", url } : { type: "none" };
  }
  if (richWithImages) return { type: "none" };
  if (text.trim()) return ctx.canAdd && !ctx.demoMode ? { type: "notice", variant: "info", message: TEXT_HINT_COPY } : { type: "none" };
  return { type: "none" };
}

/** Drop routing: like a paste on the sheet, but a drop is never text. */
export function routeDrop(files: File[], ctx: PasteContext): PasteAction {
  if (!files.length) return { type: "none" };
  if (ctx.demoMode) return { type: "notice", variant: "blocked", message: DEMO_UPLOAD_REASON };
  if (!ctx.canAdd) return { type: "notice", variant: "blocked", message: VIEW_ONLY_COPY };
  if (ctx.uploadsOff) return { type: "notice", variant: "blocked", message: UPLOADS_OFF_COPY };
  return { type: "upload", files, nameStep: false };
}

/** Megabytes as the server counts them (1024 × 1024), one decimal, no trailing ".0". */
export function formatMb(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  const rounded = mb >= 100 ? Math.round(mb) : Math.round(mb * 10) / 10;
  return String(rounded);
}

/** The server's size limit from its refusal ("File too large. Maximum size is 10 MB."), or null. */
export function limitFromRefusal(detail: string | null | undefined): string | null {
  const m = detail?.match(/Maximum size is (\d+(?:\.\d+)?\s*[KMGT]?B)/i);
  return m ? m[1] : null;
}

export const STORAGE_FULL_COPY =
  "This workspace has used its file storage. Links still work. An admin can free space or raise the limit.";
export const STORAGE_FULL_CODES = new Set(["board_storage_quota_exceeded", "instance_storage_quota_exceeded"]);
/** The server's refusal of an inline image (#3268): over 40 megapixels, or metadata it could not remove. */
export const INLINE_IMAGE_REJECTED_CODE = "inline_image_rejected";
export const INLINE_IMAGE_REJECTED_COPY = "This image can't go inline. Try a smaller image, or add it to Links and files.";

/** The toast line for an inline image upload (paste, drop or the Image button) that failed. */
export function inlineUploadErrorCopy(err: unknown, name: string): string {
  const resp = (err as { response?: { status?: number; data?: { detail?: unknown; code?: unknown } } } | null)?.response;
  const code = typeof resp?.data?.code === "string" ? resp.data.code : null;
  const detail = typeof resp?.data?.detail === "string" ? resp.data.detail : null;
  if (code && STORAGE_FULL_CODES.has(code)) return STORAGE_FULL_COPY;
  if (code === INLINE_IMAGE_REJECTED_CODE) return detail ? `${name}: ${detail}` : INLINE_IMAGE_REJECTED_COPY;
  if (!resp) return `Couldn't upload ${name}: connection lost.`;
  return detail ? `Couldn't upload ${name}: ${detail}` : `Couldn't upload ${name}.`;
}

/** The name step's default: "Screenshot Dec 5, 10:42" in the viewer's own date and time format. */
export function screenshotName(formatted: string): string {
  return `Screenshot ${formatted}`;
}
