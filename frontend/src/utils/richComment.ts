import { defaultUrlTransform } from "react-markdown";

/**
 * The URL rules for rich comment Markdown (#2896), shared by the renderer (`CommentBody.tsx`) and
 * its test. They match the server's `backend/boards/rich_text.py`.
 */
export const ATTACHMENT_SRC = /^attachment:([1-9]\d{0,18}|missing)$/;
const LINK_SCHEME = /^(https?:|mailto:)/i;

export const REMOVED_IMAGE_COPY = "Removed image";
export const NOT_INCLUDED_COPY = "File not included";

/** `ReactMarkdown`'s `urlTransform`: images only by attachment id, links only http/https/mailto. */
export function richUrlTransform(url: string, key: string): string {
  if (key === "src") return ATTACHMENT_SRC.test(url) ? url : "";
  if (key === "href") return LINK_SCHEME.test(url) ? defaultUrlTransform(url) : "";
  return "";
}

/**
 * A `plain` comment body as Markdown that shows the same text (#3268): every character Markdown
 * would read is escaped and each line is its own paragraph, so `*x*`, `# x` and `1.` stay literal
 * when a plain comment is opened in the rich editor. Mentions survive: the server undoes the
 * backslash escapes before matching `@name`.
 */
export function plainToMarkdown(body: string): string {
  return body
    .split(/\r\n?|\n/)
    .map((line) => line.replace(/[\\`*_{}[\]()#+\-.!<>|~]/g, "\\$&"))
    .join("\n\n");
}
