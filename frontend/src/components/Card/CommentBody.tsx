import { createContext, useContext, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import type { Components } from "react-markdown";
import type { CardAttachment, CardComment } from "../../types";
import ImageViewer from "./ImageViewer";
import { fileHref, isImage, isPlainLeftClick, viewerImages } from "./linksAndFilesItems";
import { isSafeHttpUrl } from "../../utils/safeUrl";
import { ATTACHMENT_SRC, NOT_INCLUDED_COPY, REMOVED_IMAGE_COPY, richUrlTransform } from "../../utils/richComment";

/**
 * A comment's body (#2896).
 *
 * `plain` (every comment from before 1.3, and any API client that names no format) renders exactly
 * as it always has: text with `@mention` spans, nothing else parsed, so `*`, `#` and `1.` stay as
 * typed. `markdown` renders through `ReactMarkdown` with no raw HTML and three allowlists that match
 * the server's `boards/rich_text.py`:
 *
 * - a link target is `http:`, `https:` or `mailto:` (`attachment:` is not a link, owner ruling
 *   2026-12-19); anything else loses its `href` and shows as text;
 * - an image source is exactly `attachment:<id>` or `attachment:missing`, and the id is resolved
 *   against THIS card's attachments only. Any other id, or a removed file, shows a placeholder;
 * - no raw HTML at all (no `rehype-raw`), so `<img>` or `<a>` typed into a comment is text.
 */

// Second line of defense behind `richUrlTransform`: the sanitizer keeps only the same protocols.
const COMMENT_SANITIZE_SCHEMA = {
  ...defaultSchema,
  protocols: { ...defaultSchema.protocols, href: ["http", "https", "mailto"], src: ["attachment"] },
};

/**
 * What an inline image needs from its comment. Passed by context, not closed over, so the
 * markdown `components` below are module constants: a component type rebuilt per render made
 * React remount every image on each re-render (a resize, a refetch), which closed an open viewer
 * and dropped the link focus returns to (#3279). The default resolves nothing: every image
 * shows the placeholder.
 */
const InlineImageContext = createContext<{ attachments: CardAttachment[]; onOpen: (id: number) => void }>({
  attachments: [],
  onOpen: () => {},
});

function InlineImage({ src, alt }: { src?: string; alt?: string }) {
  const { attachments, onOpen } = useContext(InlineImageContext);
  const match = src ? ATTACHMENT_SRC.exec(src) : null;
  const id = match && match[1] !== "missing" ? Number(match[1]) : null;
  const att = id === null ? undefined : attachments.find((a) => a.id === id);
  if (!att || !isImage(att)) {
    return (
      <span
        className="inline-flex items-center rounded border border-dashed border-line-strong px-2 py-1 text-xs text-fg-muted"
      >
        {match?.[1] === "missing" ? NOT_INCLUDED_COPY : REMOVED_IMAGE_COPY}
      </span>
    );
  }
  const name = att.title || att.filename;
  const open = (e: React.MouseEvent<HTMLAnchorElement>) => {
    // Keep the real href so Ctrl/Cmd-click and middle-click open a tab; only a plain click opens the viewer.
    if (!isPlainLeftClick(e)) return;
    e.preventDefault();
    // Safari and Firefox on macOS do not focus a clicked link; the viewer returns focus to it on close.
    e.currentTarget.focus();
    onOpen(att.id);
  };
  const img = <img src={att.url} alt={alt || name} className="block max-w-[360px] w-full h-auto rounded border border-line" loading="lazy" />;
  return (
    <span className="block my-1">
      {isSafeHttpUrl(fileHref(att)) ? (
        <a href={att.url} target="_blank" rel="noopener noreferrer" onClick={open} className="inline-block focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">
          {img}
        </a>
      ) : img}
      <span className="block text-xs text-fg-muted mt-0.5">{name} · also in Links and files</span>
    </span>
  );
}

function renderMentions(text: string) {
  return text.split(/(@[\w.+-]+)/g).map((part, i) => // nosemgrep: nodejs_scan.javascript-dos-rule-regex_dos
    /^@[\w.+-]+$/.test(part) // nosemgrep: nodejs_scan.javascript-dos-rule-regex_dos
      ? <span key={i} className="font-semibold text-info">{part}</span>
      : part,
  );
}

// Module constants (see InlineImageContext): a stable identity for every element type, every render.
const MARKDOWN_COMPONENTS: Components = {
  img: ({ src, alt }) => <InlineImage src={typeof src === "string" ? src : undefined} alt={alt} />,
  a: ({ href, children }) =>
    href ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="text-info underline underline-offset-2 rounded-sm focus:outline-none focus:ring-2 focus:ring-primary-emphasis">{children}</a>
    ) : (
      <span>{children}</span>
    ),
  p: ({ children }) => (
    <p className="my-1 first:mt-0 last:mb-0">
      {Array.isArray(children)
        ? children.map((c, i) => (typeof c === "string" ? <span key={i}>{renderMentions(c)}</span> : c))
        : typeof children === "string" ? renderMentions(children) : children}
    </p>
  ),
};

export default function CommentBody({ comment, attachments }: { comment: Pick<CardComment, "body" | "body_format">; attachments: CardAttachment[] }) {
  // Above the plain-body return so the hook order never changes. Held by attachment id, not index:
  // a refetch that reorders or drops images keeps the viewer on the same image (or closes it).
  const [viewerId, setViewerId] = useState<number | null>(null);
  const imageContext = useMemo(() => ({ attachments, onOpen: setViewerId }), [attachments]);
  if (comment.body_format !== "markdown") {
    return (
      <div className="bg-surface-hover rounded-lg px-3 py-2 text-sm text-fg-secondary leading-relaxed">
        {renderMentions(comment.body)}
      </div>
    );
  }
  // Prev/next steps through every image on the card, in Links and files order.
  const images = viewerImages(attachments);
  const viewerIndex = viewerId === null ? -1 : images.findIndex((a) => a.id === viewerId);
  return (
    <div className="bg-surface-hover rounded-lg px-3 py-2 text-sm text-fg-secondary leading-relaxed break-words [&_pre]:overflow-x-auto" data-body-format="markdown">
      <InlineImageContext.Provider value={imageContext}>
        <ReactMarkdown urlTransform={richUrlTransform} rehypePlugins={[[rehypeSanitize, COMMENT_SANITIZE_SCHEMA]]} components={MARKDOWN_COMPONENTS}>
          {comment.body}
        </ReactMarkdown>
      </InlineImageContext.Provider>
      {viewerIndex >= 0 && (
        <ImageViewer images={images} index={viewerIndex} onIndex={(i) => setViewerId(images[i].id)} onClose={() => setViewerId(null)} />
      )}
    </div>
  );
}
