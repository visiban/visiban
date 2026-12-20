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
