import { Node as EditorNode, type Editor } from "@tiptap/react";
import { DOMParser as SchemaParser, type Node as DocNode } from "@tiptap/pm/model";
import { filesToTake } from "./cardPaste";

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

// A canonical order only, so two outlines compare as strings. By code unit, not localeCompare, which
// varies by locale and ties some distinct strings.
function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function attributes(el: Element): string {
  return [...el.attributes]
    // `#ff0000` and `rgb(255, 0, 0)` are the same color: compare the browser's own spelling.
    .map((a) => `${a.name}=${a.name === "style" ? (el as HTMLElement).style.cssText : a.value}`)
    .sort(byCodeUnit)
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
    const key = [...new Set(marks)].sort(byCodeUnit).join(",");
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
  return facts.sort(byCodeUnit).join("\n");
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

/** Shown (and announced) when a paste held images: only a file attached to the card is ever loaded. */
export const PASTED_IMAGES_NOTE = "Images in the pasted text were left out. Only an image attached to this card can show here.";

/** Whether this paste holds images the editor leaves out, so the person is told (#3661). */
export function pasteDropsImages(data: DataTransfer | null): boolean {
  const html = data?.getData("text/html") ?? "";
  if (!/<img/i.test(html) || (data?.getData("text/plain") ?? "").includes("![")) return false;
  return [...bodyOf(html).querySelectorAll("img")].some((img) => !/^attachment:/.test(img.getAttribute("src") ?? "") && !img.closest("[role=checkbox]"));
}

/** Shown (and announced) when pasted plain text had indented lines: Markdown reads them as one paragraph. */
export const PASTED_INDENT_NOTE = "Spaces at the start of the pasted lines were not kept. Paste into a code block to keep them.";

/**
 * Whether the editor, reading this plain text as Markdown, drops the indentation of its lines (#3661):
 * `def f():` and an indented `return 1` under it are one paragraph to Markdown, which has no place for
 * the spaces. Both renderings agree, so `editorWouldLose` cannot see it. Whether such text is prose or
 * code is the person's call, so it is pasted as before and they are told.
 */
export function pasteDropsIndent(editor: Editor, data: DataTransfer | null, at?: number): boolean {
  const md = internals(editor).parser?.md;
  const plain = (data?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n");
  // With HTML the editor reads that, and a file that is taken means no text is pasted at all.
  if (!md || !plain.trim() || (data?.getData("text/html") ?? "").trim() || filesToTake(data).length) return false;
  const target = at === undefined ? editor.state.selection.$from : editor.state.doc.resolve(at);
  if (target.parent.type.spec.code) return false;
  return md.parse(plain, {}).some((token) => token.type === "inline" && /\n(?: {2,}|\t)[ \t]*\S/.test(token.content));
}

/** The line under the editor after a paste: what it left out, or null. `asMarkdown`: it went to the Markdown field as it is. */
export function pasteLeftOutNote(editor: Editor | null, data: DataTransfer | null, at: number | undefined, asMarkdown: boolean): string | null {
  const notes = [
    pasteDropsImages(data) ? PASTED_IMAGES_NOTE : null,
    editor && !asMarkdown && pasteDropsIndent(editor, data, at) ? PASTED_INDENT_NOTE : null,
  ].filter(Boolean);
  return notes.length ? notes.join(" ") : null;
}

/** `&` where Markdown reads a character reference: `&copy;`, `&#169;`, `&#xA9;`. */
const ENTITY_START = /&(?=(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});)/gi;

/**
 * The editors' text node, in place of StarterKit's (#3661). tiptap-markdown writes text with `<` and
 * `>` escaped and leaves `&`, so `&copy;` typed or pasted as text was stored as it is and read back
 * as the sign. An `&` that would start a character reference is written `&amp;`; any other stays.
 */
export const LiteralText = EditorNode.create({
  name: "text",
  group: "inline",
  addStorage() {
    return {
      markdown: {
        serialize(state: { text(text: string): void }, node: DocNode) {
          state.text((node.text ?? "").replace(ENTITY_START, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
        },
        parse: {},
      },
    };
  },
});

/** Whether this editor's link mark keeps an address. Null without a link mark (the demo), where every link is text already. */
function keptAddress(editor: Editor | null | undefined): ((href: string) => boolean) | null {
  const link = editor?.extensionManager.extensions.find((extension) => extension.name === "link");
  if (!link) return null;
  const allowed = (link.options as { isAllowedUri?: (url: string, ctx: object) => boolean }).isAllowedUri;
  return (href) => allowed?.(href, {}) ?? true;
}

/** Tags a browser shows as blocks and the editor's parser reads as part of the line. */
const UNKNOWN_BLOCKS = "details, summary, dt, legend, main, nav, center";

const cellCount = (table: HTMLTableElement) => [...table.rows].reduce((n, row) => n + row.cells.length, 0);
const ORDINAL_OR_SIGN = /^(st|nd|rd|th|[™®©])$/i;

/**
 * Pasted HTML whose meaning is not in its words, written out as words (#3661): the editor has no node
 * for a checkbox or a raised or lowered character, so `2<sup>10</sup>` came out as `210`. A table that
 * only lays out a page (or holds the one cell copied from a spreadsheet) becomes a block per cell.
 * True when something changed.
 */
function spellOut(body: HTMLElement, keeps: ((href: string) => boolean) | null): boolean {
  let changed = false;
  // "Title" and "Body" of a `<details>` ran together as one line.
  for (const el of body.querySelectorAll(UNKNOWN_BLOCKS)) {
    const block = document.createElement("div");
    block.append(...el.childNodes);
    el.replaceWith(block);
    changed = true;
  }
  for (const box of body.querySelectorAll("input[type=checkbox], [role=checkbox]")) {
    const checked = box.hasAttribute("checked") || box.getAttribute("aria-checked") === "true";
    const mark = checked ? "[x] " : "[ ] ";
    if (box.localName === "input") box.replaceWith(mark);
    else (box.querySelector("p") ?? box).prepend(mark);
    changed = true;
  }
  for (const el of body.querySelectorAll<HTMLElement>("sup, sub, [style*=vertical-align]")) {
    const align = el.localName === "sup" ? "super" : el.localName === "sub" ? "sub" : el.style.verticalAlign;
    const text = (el.textContent ?? "").trim();
    // A raised link is a reference mark ("[1]"), and "1st" reads the same on the line.
    if (!text || !/^(super|sub)$/.test(align) || el.querySelector("a, sup, sub") || el.closest("a") || ORDINAL_OR_SIGN.test(text)) continue;
    const sign = align === "super" ? "^" : "_";
    el.textContent = /^[\p{L}\p{N}+\-−]+$/u.test(text) ? sign + text : `${sign}(${text})`;
    // Now said by the sign; an empty style would be stored as a bare `<span>`.
    el.style.removeProperty("vertical-align");
    if (!el.getAttribute("style")) el.removeAttribute("style");
    changed = true;
  }
  for (const table of body.querySelectorAll("table")) {
    if (!table.querySelector("table") && !/^(presentation|none)$/.test(table.getAttribute("role") ?? "") && cellCount(table) > 1) continue;
    const blocks = [...(table.caption ? [table.caption] : []), ...[...table.rows].flatMap((row) => [...row.cells])].map((cell) => {
      const block = document.createElement("div");
      block.append(...cell.childNodes);
      return block;
    });
    table.replaceWith(...blocks);
    changed = true;
  }
  // A link the editor keeps no address for (`ftp:`, `tel:`, a relative one) had only its text pasted:
  // the address is written after it. One inside the copied page (`#top`) or a script leads nowhere here.
  for (const a of keeps ? body.querySelectorAll("a[href]") : []) {
    const href = (a.getAttribute("href") ?? "").trim();
    if (!href || /^(#|javascript:)/i.test(href) || keeps?.(href)) continue;
    const text = (a.textContent ?? "").trim();
    a.replaceWith(...a.childNodes, text === href ? "" : text ? ` (${href})` : href);
    changed = true;
  }
  return changed;
}

/** The editors' `transformPastedHTML`. What the editor itself copied is already in its own terms. */
export function spellOutPastedHtml(html: string, editor?: Editor | null): string {
  if (html.includes("data-pm-slice")) return html;
  const body = bodyOf(html);
  return spellOut(body, keptAddress(editor)) ? body.innerHTML : html;
}

/** A Markdown table; its first row is the header, which Markdown requires. */
function tableMarkdown(rows: string[][]): string {
  const width = Math.max(...rows.map((row) => row.length));
  const lines = rows.map((row) => `| ${Array.from({ length: width }, (_, x) => row[x] ?? "").join(" | ")} |`);
  lines.splice(1, 0, `|${" --- |".repeat(width)}`);
  return lines.join("\n");
}
/** Text for one cell: a pipe would end it and a new line would end the row. */
const inCell = (markdown: string) => markdown.trim().replace(/\|/g, "\\|").replace(/\\?[ \t]*\n\s*/g, "<br>");

const TABLE_POINT = "\uE001";

/** Pasted HTML that holds a table, as Markdown; null when it holds none. */
function htmlTablesAsMarkdown(editor: Editor, html: string): string | null {
  const { serializer } = internals(editor);
  if (!serializer || !/<table/i.test(html)) return null;
  const body = bodyOf(html);
  spellOut(body, keptAddress(editor));
  const parser = SchemaParser.fromSchema(editor.schema);
  const tables: string[] = [];
  for (const table of body.querySelectorAll("table")) {
    // A merged cell keeps its text once; the places it covers stay empty, so the columns line up.
    const grid: string[][] = [...table.rows].map(() => []);
    [...table.rows].forEach((row, y) => {
      let x = 0;
      for (const cell of row.cells) {
        while (grid[y][x] !== undefined) x++;
        const text = inCell(serializer.serialize(parser.parse(cell)));
        for (let dy = 0; dy < Math.max(1, cell.rowSpan) && y + dy < grid.length; dy++) {
          for (let dx = 0; dx < cell.colSpan; dx++) grid[y + dy][x + dx] = dx || dy ? "" : text;
        }
        x += cell.colSpan;
      }
    });
    const point = document.createElement("p");
    point.textContent = `${TABLE_POINT}${tables.push(tableMarkdown(grid.map((row) => Array.from(row, (text) => text ?? "")))) - 1}${TABLE_POINT}`;
    const caption = document.createElement("p");
    if (table.caption) caption.append(...table.caption.childNodes);
    table.replaceWith(...(table.caption ? [caption, point] : [point]));
  }
  if (!tables.length) return null;
  // Inside a quote or a list item, every row carries on that block's prefix.
  return serializer.serialize(parser.parse(body)).replace(new RegExp(`^(.*)${TABLE_POINT}(\\d+)${TABLE_POINT}`, "gm"), (_line, lead: string, i: string) =>
    tables[Number(i)].split("\n").map((row, n) => (n ? lead.replace(/[^>]/g, " ") : lead) + row).join("\n"));
}

/** Rows of tab-separated cells (a spreadsheet's plain text) as a Markdown table; null when `text` is not that. */
function tabbedAsMarkdown(text: string): string | null {
  const rows = text.split("\n").filter((line) => line.trim()).map((line) => line.split("\t"));
  // Every line starting with a tab is indented text, not cells.
  if (rows.length < 2 || rows.some((row) => row.length < 2) || rows.every((row) => !row[0].trim())) return null;
  return tableMarkdown(rows.map((row) => row.map((cell) => inCell(cell))));
}

/**
 * Pasted (or dropped) text the editor would lose part of, placed in the draft's Markdown (#3661): the
 * whole new draft and where the pasted text ends. Null when the editor can take the paste itself.
 *
 * With HTML on the clipboard too, the editor reads that, and the plain text may only be the page's
 * words (`<name>` shown as text). Then only a table counts: one written in Markdown is taken as it is,
 * and one from a web page or a spreadsheet is turned into Markdown.
 */
export function pasteAsMarkdown(editor: Editor, data: DataTransfer | null, at?: number): { markdown: string; caret: number } | null {
  const { parser, serializer } = internals(editor);
  const plain = (data?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n");
  const html = data?.getData("text/html") ?? "";
  if (!parser || !serializer || !(plain.trim() || html.trim())) return null;
  // Text pasted into a code block goes in as it is.
  const target = at === undefined ? editor.state.selection.$from : editor.state.doc.resolve(at);
  if (target.parent.type.spec.code) return null;
  let text: string | null = parser.md.parse(plain, {}).some((t) => t.type === "table_open") ? plain : null;
  text ??= htmlTablesAsMarkdown(editor, html);
  if (!/<table/i.test(html)) text ??= tabbedAsMarkdown(plain);
  // Files that are taken (`filesToTake`: a copied image and its name) are the upload's. A file beside
  // text of its own, such as a spreadsheet's picture of its cells, is not, and the text is the paste.
  if (text === null && !html && !filesToTake(data).length && editorWouldLose(editor, plain)) text = plain;
  if (text === null) return null;
  const tokens = parser.md.parse(text, {});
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
