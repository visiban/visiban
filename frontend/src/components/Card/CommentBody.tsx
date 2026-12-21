import type { ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import type { Components } from "react-markdown";
import type { CardAttachment, CardComment } from "../../types";
import { InlineImage, InlineImageContext, RichLink, useInlineImageViewer } from "./RichInline";
import { richUrlTransform } from "../../utils/richComment";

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

function renderMentions(text: string) {
  return text.split(/(@[\w.+-]+)/g).map((part, i) => // nosemgrep: nodejs_scan.javascript-dos-rule-regex_dos
    /^@[\w.+-]+$/.test(part) // nosemgrep: nodejs_scan.javascript-dos-rule-regex_dos
      ? <span key={i} className="font-semibold text-info">{part}</span>
      : part,
  );
}

/** Mentions in every text run of a block, bold and italic included (#3268). */
function withMentions(children: ReactNode): ReactNode {
  return Array.isArray(children)
    ? children.map((c, i) => (typeof c === "string" ? <span key={i}>{renderMentions(c)}</span> : c))
    : typeof children === "string" ? renderMentions(children) : children;
}

// Module constants (see InlineImageContext): a stable identity for every element type, every render.
const MARKDOWN_COMPONENTS: Components = {
  img: ({ src, alt }) => <InlineImage src={typeof src === "string" ? src : undefined} alt={alt} />,
  a: ({ href, children }) => <RichLink href={href}>{children}</RichLink>,
  p: ({ children }) => <p className="my-1 first:mt-0 last:mb-0">{withMentions(children)}</p>,
  strong: ({ children }) => <strong>{withMentions(children)}</strong>,
  em: ({ children }) => <em>{withMentions(children)}</em>,
  li: ({ children }) => <li>{withMentions(children)}</li>,
};

export default function CommentBody({ comment, attachments, hidden }: { comment: Pick<CardComment, "body" | "body_format">; attachments: CardAttachment[]; hidden?: ReadonlySet<string> }) {
  // Above the plain-body return so the hook order never changes.
  const { context: imageContext, viewer } = useInlineImageViewer(attachments, hidden);
  if (comment.body_format !== "markdown") {
    return (
      <div className="bg-surface-hover rounded-lg px-3 py-2 text-sm text-fg-secondary leading-relaxed">
        {renderMentions(comment.body)}
      </div>
    );
  }
  return (
    <div className="bg-surface-hover rounded-lg px-3 py-2 text-sm text-fg-secondary leading-relaxed break-words [&_pre]:overflow-x-auto" data-body-format="markdown">
      <InlineImageContext.Provider value={imageContext}>
        <ReactMarkdown urlTransform={richUrlTransform} rehypePlugins={[[rehypeSanitize, COMMENT_SANITIZE_SCHEMA]]} components={MARKDOWN_COMPONENTS}>
          {comment.body}
        </ReactMarkdown>
      </InlineImageContext.Provider>
      {viewer}
    </div>
  );
}
