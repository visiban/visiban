import type { Editor } from "@tiptap/react";
import { DOMParser as SchemaParser, type Node as DocNode } from "@tiptap/pm/model";

/**
 * Whether the rich editor can hold a piece of Markdown without losing any of it (#3661).
 *
 * The editor keeps a document of the node types it knows and writes Markdown back from that, so
 * anything it has no node for (a table, a web image, `<details>`, an HTML comment) is dropped or
 * flattened on the next save. A list of known-bad syntax would go stale with the first editor
 * upgrade, so the check is by result: the text goes through the editor's own parser and serializer,
 * and both texts are rendered by the same Markdown parser and compared. Rewriting that keeps the
 * meaning (`*` to `-` bullets, `__a__` to `**a**`, a re-wrapped paragraph) compares equal.
 */

interface MdToken { type: string; info: string; content: string; children: MdToken[] | null }
interface Md {
  render(text: string, env: object): string;
  parse(text: string, env: object): MdToken[];
}
/** What tiptap-markdown keeps in `editor.storage.markdown`; its own types leave these two out. */
interface MarkdownInternals {
  parser?: { md: Md; parse(text: string): string };
  serializer?: { serialize(doc: DocNode): string };
}

const internals = (editor: Editor): MarkdownInternals => (editor.storage.markdown ?? {}) as unknown as MarkdownInternals;

const bodyOf = (html: string) => new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;

/** Inline formatting: compared as a set per run of text, since the nesting order may change. */
const MARKS: Record<string, string> = { strong: "strong", b: "strong", em: "em", i: "em", s: "s", del: "s", code: "code", a: "a", span: "span" };
const INLINE = /^(IMG|BR)$/;

function attributes(el: Element): string {
  return [...el.attributes]
    // `#ff0000` and `rgb(255, 0, 0)` are the same color: compare the browser's own spelling.
    .map((a) => `${a.name}=${a.name === "style" ? (el as HTMLElement).style.cssText : a.value}`)
    .sort()
    .join("|");
}

/** The rendered text as a flat list of blocks, runs of text with their formatting, and everything else. */
function outline(html: string): string {
  const out: string[] = [];
  let runMarks = "";
  let run = "";
  const flush = () => {
    if (run.trim()) out.push(`${runMarks}:${run.trim()}`);
    run = "";
  };
  const text = (value: string, marks: string[], pre: boolean) => {
    const key = [...new Set(marks)].sort().join(",");
    if (pre) {
      flush();
      out.push(`pre ${key}:${value.replace(/\n$/, "")}`);
      return;
    }
    const collapsed = value.replace(/[ \t\r\n]+/g, " ");
    // A space on its own carries no formatting: `**a** _b_` and `**a **_b_` read the same.
    if (key !== runMarks && collapsed.trim()) {
      flush();
      runMarks = key;
    }
    run += collapsed;
  };
  const walk = (node: Node, marks: string[], pre: boolean) => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        text(child.nodeValue ?? "", marks, pre);
      } else if (child.nodeType === Node.COMMENT_NODE) {
        flush();
        out.push(`<!--${child.nodeValue}-->`);
      } else if (child instanceof Element) {
        const mark = MARKS[child.localName];
        const attrs = attributes(child);
        if (mark && !pre) {
          walk(child, [...marks, `${mark}[${attrs}]`], pre);
          continue;
        }
        flush();
        // A paragraph is only a break in the text, so a loose list and a tight one compare equal.
        const name = child.localName === "p" && !attrs ? "" : `${child.localName}[${attrs}]`;
        out.push(`<${name}>`);
        walk(child, marks, pre || child.localName === "pre");
        flush();
        if (!INLINE.test(child.tagName)) out.push(`</${name}>`);
      }
    }
  };
  walk(bodyOf(html), [], false);
  flush();
  // Paragraph breaks beside another block's edge add nothing.
  return out.filter((part, i) => !/^<\/?>$/.test(part) || !(/^<\/?/.test(out[i - 1] ?? "<") || part === "</>")).join("\n");
}

const ESCAPED = /\\./g;
const CODE_SPAN = /(`+)[^`].*?\1/gs;

/**
 * Meaning that Visiban does not render but other Markdown readers (and exports) do: link definitions
 * nothing uses, the words after a code block's language, task list boxes, footnotes and `[!NOTE]`.
 * The editor would write these as escaped plain text or drop them.
 */
function sideFacts(md: Md, text: string): string {
  const env: { references?: Record<string, { href: string; title?: string }> } = {};
  const facts: string[] = [];
  const tokens = md.parse(text, env);
  tokens.forEach((token, i) => {
    if (token.type === "fence" && token.info.trim()) facts.push(`info ${token.info.trim()}`);
    if (token.type !== "inline") return;
    const raw = token.content.replace(CODE_SPAN, "").replace(ESCAPED, "");
    if (tokens[i - 2]?.type === "list_item_open") facts.push(...(raw.match(/^\[[ xX]\](?=\s)/) ?? []));
    facts.push(...(raw.match(/\[\^[^\]\s]+\]|^\[!\w+\]/g) ?? []));
  });
  for (const [label, ref] of Object.entries(env.references ?? {})) facts.push(`ref ${label} ${ref.href} ${ref.title ?? ""}`);
  return facts.sort().join("\n");
}

/** The Markdown the editor would write after opening `markdown` and changing nothing. */
export function rewrittenByEditor(editor: Editor, markdown: string): string {
  const { parser, serializer } = internals(editor);
  if (!parser || !serializer) return markdown;
  const doc = SchemaParser.fromSchema(editor.schema).parse(bodyOf(parser.parse(markdown)));
  return serializer.serialize(doc);
}

/** True when opening and saving `markdown` in this editor would lose or change some of it. */
export function editorWouldLose(editor: Editor, markdown: string): boolean {
  const md = internals(editor).parser?.md;
  if (!md || !markdown.trim()) return false;
  const rewritten = rewrittenByEditor(editor, markdown);
  if (rewritten === markdown) return false;
  return outline(md.render(markdown, {})) !== outline(md.render(rewritten, {})) || sideFacts(md, markdown) !== sideFacts(md, rewritten);
}

const PASTE_POINT = "\uE000";

/**
 * Pasted (or dropped) text the editor would lose part of, placed in the draft's Markdown (#3661): the
 * whole new draft and where the pasted text ends. Null when the editor can take the paste itself.
 *
 * With HTML on the clipboard too, the editor reads that, and the plain text may only be the page's
 * words (`<name>` shown as text). Then only a Markdown table counts: code editors put one on the
 * clipboard as HTML that is no table, which would come out as one paragraph per row.
 */
export function pasteAsMarkdown(editor: Editor, data: DataTransfer | null, at?: number): { markdown: string; caret: number } | null {
  const { parser, serializer } = internals(editor);
  const text = (data?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n");
  if (!parser || !serializer || !text.trim()) return null;
  // Text pasted into a code block goes in as it is.
  const target = at === undefined ? editor.state.selection.$from : editor.state.doc.resolve(at);
  if (target.parent.type.spec.code) return null;
  const tokens = parser.md.parse(text, {});
  const html = data?.getData("text/html") ?? "";
  const lost = html ? tokens.some((t) => t.type === "table_open") && !/<table/i.test(html) : editorWouldLose(editor, text);
  if (!lost) return null;
  const point = editor.schema.text(PASTE_POINT);
  const tr = editor.state.tr;
  if (at === undefined) tr.replaceSelectionWith(point, false);
  else tr.insert(at, point);
  const [before, after = ""] = serializer.serialize(tr.doc).split(PASTE_POINT);
  const inline = tokens.length === 3 && tokens[0].type === "paragraph_open";
  const head = inline ? before + text : `${before.trim() ? `${before.trimEnd()}\n\n` : ""}${text.replace(/^\n+|\s+$/g, "")}`;
  const tail = inline ? after : after.trim() ? `\n\n${after.trimStart()}` : "";
  return { markdown: head + tail, caret: head.length };
}
