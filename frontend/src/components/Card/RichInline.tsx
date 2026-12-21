import { createContext, useContext, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { CardAttachment } from "../../types";
import ImageViewer from "./ImageViewer";
import { fileHref, isImage, isPlainLeftClick, viewerImages } from "./linksAndFilesItems";
import { isSafeHttpUrl } from "../../utils/safeUrl";
import { ATTACHMENT_SRC, NOT_INCLUDED_COPY, REMOVED_IMAGE_COPY } from "../../utils/richComment";

/**
 * Inline images and links shared by the two rich renderers (#2896, #3268): a comment's body
 * (`CommentBody.tsx`) and the card description's view mode (`RichTextEditor.tsx`). One component
 * for each so the two can never disagree on which image resolves or which link opens.
 */

/**
 * What an inline image needs from its card. Passed by context, not closed over, so the markdown
 * `components` are module constants: a component type rebuilt per render made React remount every
 * image on each re-render (a resize, a refetch), which closed an open viewer and dropped the link
 * focus returns to (#3279). The default resolves nothing: every image shows the placeholder.
 */
// eslint-disable-next-line react-refresh/only-export-components -- shared with both rich renderers on purpose; a dev-only fast-refresh cost
export const InlineImageContext = createContext<{ attachments: CardAttachment[]; onOpen: (id: number) => void; hidden?: ReadonlySet<string> }>({
  attachments: [],
  onOpen: () => {},
});

/**
 * An `attachment:<id>` image, resolved only against THIS card's attachments. Anything else, or a
 * removed file, shows "Removed image"; `attachment:missing` (an import without files) shows "File not
 * included". The image box has a fixed height so the text below does not jump as it loads (#3268).
 */
export function InlineImage({ src, alt }: { src?: string; alt?: string }) {
  const { attachments, onOpen, hidden } = useContext(InlineImageContext);
  const match = src ? ATTACHMENT_SRC.exec(src) : null;
  const id = match && match[1] !== "missing" ? Number(match[1]) : null;
  const att = id === null ? undefined : attachments.find((a) => a.id === id);
  // Only a file uploaded as an inline image resolves (#3268): those alone had their location and
  // camera metadata removed and their size capped. The server refuses the reference on write too.
  if (!att || !isImage(att) || !isInlineSource(att)) {
    return (
      <span
        className="inline-flex items-center rounded border border-dashed border-line-strong px-2 py-1 text-xs text-fg-muted"
        data-inline-image-placeholder=""
      >
        {match?.[1] === "missing" ? NOT_INCLUDED_COPY : REMOVED_IMAGE_COPY}
      </span>
    );
  }
  const name = att.title || att.filename;
  // A row pending removal is not in the viewer sequence: no zoom cursor, and the link falls through to a new tab.
  const viewable = !hidden?.has(`a${att.id}`);
  const open = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!viewable) return;
    // Keep the real href so Ctrl/Cmd-click and middle-click open a tab; only a plain click opens the viewer.
    if (!isPlainLeftClick(e)) return;
    e.preventDefault();
    // Safari and Firefox on macOS do not focus a clicked link; the viewer returns focus to it on close.
    e.currentTarget.focus();
    onOpen(att.id);
  };
  const img = (
    <img
      src={att.url}
      alt={alt || name}
      className="block h-full w-auto max-w-full object-contain object-left rounded border border-line"
      loading="lazy"
    />
  );
  return (
    <span className="block my-1 not-prose" data-inline-image={att.id}>
      {/* Reserved box: the height is known before the image loads, so nothing below shifts. */}
      <span className="block h-48 max-w-[360px]">
        {isSafeHttpUrl(fileHref(att)) ? (
          <a href={att.url} target="_blank" rel="noopener noreferrer" onClick={open} className={`inline-block h-full ${viewable ? "cursor-zoom-in " : ""}focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded`}>
            {img}
          </a>
        ) : img}
      </span>
      <span className="block text-xs text-fg-muted mt-0.5 break-words">{name} · also in Links and files</span>
    </span>
  );
}

/** True for a file uploaded into the description or a comment (`source`), not under Links and files. */
function isInlineSource(att: CardAttachment): boolean {
  return att.source === "description" || att.source === "comment";
}

/** A Markdown link: opens in a new tab and says so to a screen reader; no `href` shows as text. */
export function RichLink({ href, children }: { href?: string; children?: ReactNode }) {
  if (!href) return <span>{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="text-info underline underline-offset-2 rounded-sm focus:outline-none focus:ring-2 focus:ring-primary-emphasis">
      {children}
      <span className="sr-only"> (opens in new tab)</span>
    </a>
  );
}

/**
 * The inline-image context value plus the viewer it opens. Held by attachment id, not index: a
 * refetch that reorders or drops images keeps the viewer on the same image (or closes it). Prev/next
 * step through every image on the card, in Links and files order.
 */
// eslint-disable-next-line react-refresh/only-export-components -- shared with both rich renderers on purpose; a dev-only fast-refresh cost
export function useInlineImageViewer(attachments: CardAttachment[], hidden?: ReadonlySet<string>) {
  const [viewerId, setViewerId] = useState<number | null>(null);
  const context = useMemo(() => ({ attachments, onOpen: setViewerId, hidden }), [attachments, hidden]);
  const images = viewerImages(attachments, hidden);
  const viewerIndex = viewerId === null ? -1 : images.findIndex((a) => a.id === viewerId);
  const viewer = viewerIndex >= 0 ? (
    <ImageViewer images={images} index={viewerIndex} onIndex={(i) => setViewerId(images[i].id)} onClose={() => setViewerId(null)} />
  ) : null;
  return { context, viewer };
}
