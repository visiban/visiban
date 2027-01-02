import { describe, it, expect, vi, afterEach } from "vitest";
import { useState } from "react";
import type { Editor } from "@tiptap/react";
import { EditorView } from "@tiptap/pm/view";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RichTextEditor from "../components/Card/RichTextEditor";
import RichCommentEditor from "../components/Card/RichCommentEditor";
import { editorWouldLose } from "../components/Card/markdownFidelity";
import CommentEditForm from "../components/Card/CommentEditForm";
import type { CardAttachment, EffectiveBoardMember } from "../types";

// #3661: Markdown the rich editor cannot hold is edited as plain Markdown, never rewritten. These run
// the real editor: what it keeps and drops is the thing under test.
const TABLE = "| Env | Owner |\n| --- | :-: |\n| prod | ana |";
const NOTE = "markdown-source-note";
const SHOT: CardAttachment = {
  id: 77, filename: "a[1].png", size: 10, url: "/media/attachments/a.png", uploaded_by: null, uploaded_at: "2026-12-01T00:00:00Z", source: "description",
};

type EditorRoot = HTMLElement & { editor: Editor };
const richBox = () => document.querySelector<EditorRoot>(".tiptap");
const sourceBox = (name = "Description, as Markdown") => screen.getByRole<HTMLTextAreaElement>("combobox", { name });
const clipboard = (data: Record<string, string>, files: File[] = []) => ({
  clipboardData: { files, getData: (t: string) => data[t] ?? "", types: Object.keys(data) },
});

async function openDescription(value: string, props: Partial<React.ComponentProps<typeof RichTextEditor>> = {}) {
  const user = userEvent.setup();
  const onSave = vi.fn<(md: string) => void>();
  const view = render(<RichTextEditor value={value} onSave={onSave} showActions {...props} />);
  await user.click(screen.getByTitle("Edit description"));
  return { user, onSave, ...view };
}

afterEach(() => {
  sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("what the rich editor can keep", () => {
  const KEPT: Record<string, string> = {
    "plain text with characters it escapes": "a snake_case and 2 * 3 * 4 [draft] <3 & co",
    "a hard-wrapped paragraph": "line one\nline two\n\nnext",
    "other bullet markers": "* a\n* b\n  * c",
    "a loose list": "- a\n\n- b",
    "an ordered list with a start": "3. a\n4. b",
    "bold and italic, nested": "__a__ and *b* ***c*** **d *e* f**",
    "headings, setext included": "# A\n\nSetext\n===\n\n#### four",
    "a rule and a quote": "a\n\n***\n\n> b\n>\n> - c",
    "code": "`a|b`\n\n```python\nx = 1\n\n  y\n```\n\n~~~\nz\n~~~",
    "hard breaks, one as HTML": "a  \nb\\\nc<br>d",
    "links": "[a](https://x.example \"T\") <https://x.example/?a=1&b=2> ~~x~~",
    "a text color": '<span style="color:#ff0000">r **b**</span> z',
    "an attached image": "![s](attachment:42)",
    "HTML for a mark it has": "<b>x</b> <i>y</i>",
    "an HTML link, its title before its address": '<a title="T" href="https://x.example">a</a>',
    "nothing": "  \n",
  };
  const LOST: Record<string, string> = {
    "a table": TABLE,
    "a table after text": `x\n\n${TABLE}\n\ny`,
    "a task list": "- [ ] a\n- [x] b",
    "a footnote": "a[^1]\n\n[^1]: a longer note",
    "a footnote read as a link definition": "a[^1]\n\n[^1]: note",
    "a link definition nothing uses": "a\n\n[1]: https://x.example",
    "a callout": "> [!NOTE]\n> x",
    "HTML blocks": "<details><summary>s</summary>\n\nx\n\n</details>",
    "inline HTML": "press <kbd>x</kbd>",
    "text in angle brackets": "Use <name> here",
    "an HTML comment": "a\n\n<!-- hidden -->\n\nb",
    "a web image": "![s](https://x.example/a.png)",
    "a relative link": "[a](/boards/1)",
    "a linked code span": "[`b`](https://x.example)",
    "the words after a code language": "```js title=\"a\"\nx\n```",
    "a fence inside a fence": "````\n```\nx\n```\n````",
  };

  it("keeps harmless rewriting in the rich editor, and finds everything it would lose", async () => {
    await openDescription("start");
    const { editor } = richBox()!;
    expect(Object.keys(KEPT).filter((k) => editorWouldLose(editor, KEPT[k]))).toEqual([]);
    expect(Object.keys(LOST).filter((k) => !editorWouldLose(editor, LOST[k]))).toEqual([]);
  });
});

describe("a description the editor cannot keep (#3661)", () => {
  it("is edited as Markdown, says so, and saves the rest byte for byte", async () => {
    const stored = `* intro\n\n${TABLE}\n\n__end__`;
    const { user, onSave } = await openDescription(stored);
    const box = sourceBox();
    expect(richBox()).toBeNull();
    expect(screen.queryByRole("button", { name: "Bold (Ctrl+B)" })).toBeNull();
    expect(screen.getByTestId(NOTE)).toHaveTextContent("such as a table");
    expect(box).toHaveAccessibleDescription(/you're editing its Markdown/);
    expect(box).toHaveFocus();
    await user.keyboard("{Enter}edited");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith(`${stored}\nedited`);
  });

  it("asks before Escape drops a change, returns to the text, and Cancel restores it", async () => {
    const { user, onSave } = await openDescription(TABLE);
    await user.keyboard("x{Escape}");
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(sourceBox()).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("restores a kept draft that holds a table", async () => {
    sessionStorage.setItem("visiban:description-draft:k", JSON.stringify({ v: 2, draft: `${TABLE}\n\nmine`, base: "old" }));
    render(<RichTextEditor value="old" onSave={vi.fn()} showActions draftKey="k" />);
    expect(sourceBox()).toHaveValue(`${TABLE}\n\nmine`);
    expect(sourceBox()).not.toHaveFocus();
    expect(screen.getByTestId("description-draft-restored")).toBeInTheDocument();
  });

  it("follows a table saved elsewhere while the draft is untouched", async () => {
    const { rerender, onSave } = await openDescription("text");
    rerender(<RichTextEditor value={TABLE} onSave={onSave} showActions />);
    expect(sourceBox()).toHaveValue(TABLE);
    rerender(<RichTextEditor value="text again" onSave={onSave} showActions />);
    await waitFor(() => expect(richBox()).toHaveTextContent("text again"));
    // Focus was in the editor, so it follows the swap both ways.
    await waitFor(() => expect(richBox()).toHaveFocus());
  });

  it("does not take focus from another field when a table arrives from elsewhere", async () => {
    const { rerender, onSave, user } = await openDescription("text");
    const other = document.body.appendChild(document.createElement("input"));
    await waitFor(() => expect(richBox()).toHaveFocus());
    await user.click(other);
    rerender(<RichTextEditor value={TABLE} onSave={onSave} showActions />);
    expect(sourceBox()).toHaveValue(TABLE);
    expect(other).toHaveFocus();
    other.remove();
  });

  it("puts an uploaded image at the cursor, and its Undo takes the image out", async () => {
    const onUploadImage = vi.fn().mockResolvedValue(SHOT);
    const { rerender, onSave } = await openDescription(TABLE, { onUploadImage });
    fireEvent.paste(sourceBox(), clipboard({}, [new File(["x"], "a.png", { type: "image/png" })]));
    const withImage = `${TABLE}![a\\[1\\].png](attachment:77)`;
    await waitFor(() => expect(sourceBox()).toHaveValue(withImage));
    rerender(<RichTextEditor value={TABLE} onSave={onSave} showActions onUploadImage={onUploadImage} removedIds={new Set([77])} />);
    expect(sourceBox()).toHaveValue(TABLE);
  });
});

describe("pasting Markdown the editor cannot keep (#3661)", () => {
  it("keeps a table pasted into an empty description", async () => {
    const { user, onSave } = await openDescription("");
    fireEvent.paste(richBox()!, clipboard({ "text/plain": TABLE.replaceAll("\n", "\r\n") }));
    expect(sourceBox()).toHaveValue(TABLE);
    expect(sourceBox()).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith(TABLE);
  });

  it("puts it at the cursor, as its own block, between the text around it", async () => {
    await openDescription("**before** after");
    act(() => { richBox()!.editor.commands.setTextSelection(8); });
    fireEvent.paste(richBox()!, clipboard({ "text/plain": TABLE }));
    expect(sourceBox()).toHaveValue(`**before**\n\n${TABLE}\n\nafter`);
    expect(sourceBox().selectionStart).toBe(`**before**\n\n${TABLE}`.length);
  });

  it("keeps an inline paste inside its sentence", async () => {
    await openDescription("press ");
    fireEvent.paste(richBox()!, clipboard({ "text/plain": "<kbd>x</kbd>" }));
    expect(sourceBox().value).toMatch(/^press ?<kbd>x<\/kbd>$/);
  });

  it("keeps a table a code editor also copied as HTML", async () => {
    await openDescription("");
    fireEvent.paste(richBox()!, clipboard({ "text/plain": TABLE, "text/html": "<div><div>| Env | Owner |</div></div>" }));
    expect(sourceBox()).toHaveValue(TABLE);
  });

  const SHEET = "<table><tr><td>Env</td><td>Owner</td></tr><tr><td>prod</td><td>ana</td></tr></table>";
  const SHEET_MD = "| Env | Owner |\n| --- | --- |\n| prod | ana |";

  it("takes a Markdown table from the plain text even beside an HTML table", async () => {
    await openDescription("");
    fireEvent.paste(richBox()!, clipboard({ "text/plain": TABLE, "text/html": SHEET }));
    expect(sourceBox()).toHaveValue(TABLE);
  });

  it.each<[string, Record<string, string>, string]>([
    ["a spreadsheet's HTML and tabs", { "text/plain": "Env\tOwner\nprod\tana", "text/html": SHEET }, SHEET_MD],
    ["HTML alone", { "text/html": SHEET }, SHEET_MD],
    ["tabs alone, with an empty corner", { "text/plain": "\tQ1\r\nprod\ta|b\r\n" }, "|  | Q1 |\n| --- | --- |\n| prod | a\\|b |"],
    ["a web page with text around it, a caption, formatting, a link and lines in a cell", {
      "text/plain": "x",
      "text/html": '<p>Before</p><table><caption>Hosts</caption><thead><tr><th>A|B</th><th>C</th></tr></thead><tbody><tr><td><b>b</b><br>two</td><td><a href="https://x.example">l</a></td></tr></tbody></table><p>After</p>',
    }, "Before\n\nHosts\n\n| A\\|B | C |\n| --- | --- |\n| **b**<br>two | [l](https://x.example) |\n\nAfter"],
    ["merged cells", {
      "text/html": '<table><tr><td colspan="2">a</td><td>b</td></tr><tr><td rowspan="2">c</td><td>d</td><td>e</td></tr><tr><td>f</td><td>g</td></tr></table>',
    }, "| a |  | b |\n| --- | --- | --- |\n| c | d | e |\n|  | f | g |"],
    ["a table in a quote", { "text/html": `<blockquote>${SHEET}</blockquote>` }, SHEET_MD.replace(/^/gm, "> ")],
  ])("turns a copied table into a Markdown table: %s", async (_name, data, expected) => {
    await openDescription("");
    fireEvent.paste(richBox()!, clipboard(data));
    expect(sourceBox()).toHaveValue(expected);
    expect(screen.getByTestId(NOTE)).toBeInTheDocument();
  });

  it("takes the cells, not the picture of them a spreadsheet also copies", async () => {
    const onUploadImage = vi.fn().mockResolvedValue(SHOT);
    await openDescription("", { onUploadImage });
    fireEvent.paste(richBox()!, clipboard({ "text/html": SHEET }, [new File(["x"], "a.png", { type: "image/png" })]));
    expect(sourceBox()).toHaveValue(SHEET_MD);
    expect(onUploadImage).not.toHaveBeenCalled();
  });

  it.each([
    ["one copied cell", "<table><tr><td>only</td></tr></table>", "only"],
    ["a table that lays out a page", '<table role="presentation"><tr><td>one</td><td>two</td></tr></table>', "one\n\ntwo"],
    ["checkboxes", '<ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> open</li></ul>', "- \\[x\\] done\n- \\[ \\] open"],
    ["raised and lowered text", '<p>2<sup>10</sup>, x<sup>n + 1</sup>, H<sub>2</sub>O, 3<span style="vertical-align:super">4</span></p>', "2^10, x^(n + 1), H_2O, 3^4"],
    ["an ordinal and a reference mark", '<p>1<sup>st</sup> fact<sup><a href="https://x.example">[1]</a></sup></p>', "1st fact[\\[1\\]](https://x.example)"],
    ["links whose address the editor cannot keep", '<p><a href="ftp://x.example/f">file</a>, <a href="tel:+15550100">call</a>, <a href="/boards/1">board</a>, <a href="https://x.example">ok</a>, <a href="ftp://y.example">ftp://y.example</a>, <a href="#top">top</a>, <a href="sms:1"><img src="https://x.example/a.png"></a></p>', "file (ftp://x.example/f), call (tel:+15550100), board (/boards/1), [ok](https://x.example), ftp://y.example, top, sms:1"],
    ["a details block", "<details><summary>Title</summary>Body <b>text</b></details><dl><dt>Term</dt><dd>Meaning</dd></dl>", "Title\n\nBody **text**\n\nTerm\n\nMeaning"],
  ])("keeps the meaning of %s in the rich editor", async (_name, html, expected) => {
    const { user, onSave } = await openDescription("");
    fireEvent.paste(richBox()!, clipboard({ "text/plain": "x", "text/html": html }));
    expect(screen.queryByTestId(NOTE)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith(expected);
  });

  it("says when a paste's images were left out, until the next paste", async () => {
    await openDescription("");
    const note = screen.getByTestId("description-paste-note");
    expect(note).toBeEmptyDOMElement();
    fireEvent.paste(richBox()!, clipboard({ "text/plain": "a", "text/html": '<p>a <img src="https://x.example/a.png" alt="s"></p>' }));
    expect(note).toHaveTextContent("Images in the pasted text were left out.");
    fireEvent.paste(richBox()!, clipboard({ "text/plain": "b" }));
    expect(note).toBeEmptyDOMElement();
  });

  it("leaves everything else to the rich editor: plain Markdown, a web page's words, a code block", async () => {
    await openDescription("");
    fireEvent.paste(richBox()!, clipboard({ "text/plain": "- a **b**" }));
    fireEvent.paste(richBox()!, clipboard({ "text/plain": "Use <name>", "text/html": "<p>Use &lt;name&gt;</p>" }));
    expect(screen.queryByTestId(NOTE)).toBeNull();
    act(() => { richBox()!.editor.chain().clearContent().toggleCodeBlock().run(); });
    fireEvent.paste(richBox()!, clipboard({ "text/plain": TABLE }));
    expect(screen.queryByTestId(NOTE)).toBeNull();
    expect(richBox()!.querySelector("pre")).toHaveTextContent("| prod | ana |");
  });
});

describe("the comment editor shares the rule (#3661)", () => {
  function Host({ initial, onSubmit, autoFocus }: { initial: string; onSubmit?: () => void; autoFocus?: boolean }) {
    const [value, setValue] = useState(initial);
    return (
      <>
        <RichCommentEditor value={value} onChange={setValue} onSubmit={onSubmit} ariaLabel="Edit comment" autoFocus={autoFocus} />
        <output data-testid="draft">{value}</output>
        <button type="button" onClick={() => setValue("")}>post</button>
      </>
    );
  }

  it("edits a comment with a table as Markdown and never writes it back flattened", async () => {
    const user = userEvent.setup();
    render(<Host initial={TABLE} autoFocus />);
    const box = sourceBox("Edit comment");
    expect(box).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Insert link" })).toBeNull();
    await user.keyboard("!");
    expect(screen.getByTestId("draft").textContent).toBe(`${TABLE}!`);
  });

  it("Escape on the open mention list closes the list, not the comment edit around it", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    const member = { id: 1, role: "member", user: { id: 9, username: "joan", first_name: "", last_name: "" } } as unknown as EffectiveBoardMember;
    render(<CommentEditForm initialBody={TABLE} onSave={vi.fn()} onCancel={onCancel} members={[member]} />);
    await user.keyboard(" @jo");
    // jsdom has no layout, so the list never leaves its unplaced, hidden state.
    expect(screen.getByRole("listbox", { hidden: true })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox", { hidden: true })).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("turns a copied table into Markdown, and says when images were left out", () => {
    render(<Host initial="" />);
    fireEvent.paste(richBox()!, clipboard({ "text/html": '<p>2<sup>10</sup><img src="https://x.example/a.png"></p>' }));
    expect(screen.getByTestId("draft").textContent).toBe("2^10");
    expect(screen.getByTestId("rich-comment-paste-note")).toHaveTextContent("Images in the pasted text were left out.");
    fireEvent.paste(richBox()!, clipboard({ "text/plain": "a\tb\n1\t2", "text/html": "<table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table>" }));
    expect(screen.getByTestId("draft").textContent).toBe("2^10\n\n| a | b |\n| --- | --- |\n| 1 | 2 |");
  });

  it("keeps a pasted table, submits with Enter, and returns to the rich editor once posted", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Host initial="" onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: "Insert link" }));
    fireEvent.paste(richBox()!, clipboard({ "text/plain": TABLE }));
    expect(screen.getByTestId("draft").textContent).toBe(TABLE);
    await user.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(screen.getByTestId(NOTE)).toHaveTextContent("Shift+Enter adds a line.");
    // A click without a press leaves focus in the field, as posting with Enter does.
    fireEvent.click(screen.getByRole("button", { name: "post" }));
    await waitFor(() => expect(richBox()).toHaveFocus());
    expect(screen.queryByRole("textbox", { name: "Link address" })).toBeNull();
    expect(screen.queryByTestId(NOTE)).toBeNull();
  });
});

// #3661: any mix of plain text, HTML and files, in each of the three fields a paste can land in.
// One rule (`filesToTake` in cardPaste.ts): a file is uploaded only when the clipboard holds no text
// of its own. The text used to be dropped and only the picture uploaded.
describe("a clipboard that holds text and a file (#3661)", () => {
  const SHEET = "<table><tr><td>Env</td><td>Owner</td></tr><tr><td>prod</td><td>ana</td></tr></table>";
  const shot = () => [new File(["x"], "a.png", { type: "image/png" })];
  // [name, clipboard, the text that must land; null when the file is what was copied]
  const CASES: Array<[string, Record<string, string>, string | null]> = [
    ["a file alone", {}, null],
    ["a copied image and its <img>", { "text/html": '<img src="https://x.example/a.png" alt="s">' }, null],
    ["a copied image, its <img> and its address", { "text/html": '<img src="https://x.example/a.png">', "text/plain": "https://x.example/a.png" }, null],
    ["a copied file and its name", { "text/plain": "a.png" }, null],
    // "Copy image" in a browser: the file, HTML that holds only the image, and sometimes its address.
    ["a copied file address", { "text/plain": "https://x.example/a.png" }, null],
    ["a URL cell and its picture", { "text/plain": "https://x.example/page", "text/html": "<table><tr><td>https://x.example/page</td></tr></table>" }, "https://x.example/page"],
    ["a URL paragraph and a picture", { "text/plain": "https://x.example/page", "text/html": "<p>https://x.example/page</p>" }, "https://x.example/page"],
    ["spreadsheet cells and the picture of them", { "text/plain": "Env\tOwner\nprod\tana", "text/html": SHEET }, "prod"],
    ["one spreadsheet cell and its picture", { "text/plain": "only", "text/html": "<table><tr><td>only</td></tr></table>" }, "only"],
    ["a paragraph and a picture", { "text/plain": "Hello there", "text/html": "<p>Hello there</p>" }, "Hello there"],
    ["HTML text alone and a picture", { "text/html": "<p>Hello there</p>" }, "Hello there"],
    ["plain text alone and a picture", { "text/plain": "Hello there" }, "Hello there"],
  ];
  const upload = () => vi.fn<(file: File) => Promise<CardAttachment | null>>().mockResolvedValue(null);
  const settle = () => act(async () => { await Promise.resolve(); });

  it.each(CASES)("the toolbar editor: %s", async (_name, data, text) => {
    const onUploadImage = upload();
    await openDescription("", { onUploadImage });
    fireEvent.paste(richBox()!, clipboard(data, shot()));
    expect(onUploadImage).toHaveBeenCalledTimes(text === null ? 1 : 0);
    const draft = screen.queryByRole<HTMLTextAreaElement>("combobox", { name: "Description, as Markdown" })?.value ?? (richBox()!.editor.storage.markdown.getMarkdown() as string);
    if (text === null) expect(draft).toBe("");
    else expect(draft).toContain(text);
    await settle();
  });

  it.each(CASES)("the comment editor: %s", async (_name, data, text) => {
    const onUploadImage = upload();
    const onChange = vi.fn<(md: string) => void>();
    render(<RichCommentEditor value="" onChange={onChange} ariaLabel="Add a comment" onUploadImage={onUploadImage} />);
    fireEvent.paste(richBox()!, clipboard(data, shot()));
    expect(onUploadImage).toHaveBeenCalledTimes(text === null ? 1 : 0);
    if (text === null) expect(onChange).not.toHaveBeenCalled();
    else expect(onChange.mock.lastCall?.[0]).toContain(text);
    await settle();
  });

  it.each(CASES)("the Markdown field: %s", async (_name, data, text) => {
    const onUploadImage = upload();
    await openDescription(TABLE, { onUploadImage });
    // False when the field stopped the browser's own paste, which is what puts plain text in.
    const leftToBrowser = fireEvent.paste(sourceBox(), clipboard(data, shot()));
    expect(onUploadImage).toHaveBeenCalledTimes(text === null ? 1 : 0);
    if (text === null) expect(leftToBrowser).toBe(false);
    else if (data["text/plain"]) expect(leftToBrowser).toBe(true);
    else expect(sourceBox().value).toContain(text);
    await settle();
  });

  const drop = (data: Record<string, string>) => {
    // jsdom has no layout, and ProseMirror resolves a drop position before it asks the editor.
    vi.spyOn(EditorView.prototype, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 });
    return fireEvent.drop(richBox()!, { dataTransfer: clipboard(data, shot()).clipboardData });
  };

  it.each(CASES)("a drop on the toolbar editor: %s", async (_name, data, text) => {
    const onUploadImage = upload();
    await openDescription("", { onUploadImage });
    drop(data);
    expect(onUploadImage).toHaveBeenCalledTimes(text === null ? 1 : 0);
    const draft = screen.queryByRole<HTMLTextAreaElement>("combobox", { name: "Description, as Markdown" })?.value ?? (richBox()!.editor.storage.markdown.getMarkdown() as string);
    if (text === null) expect(draft).toBe("");
    else expect(draft).toContain(text);
    await settle();
  });

  it.each(CASES)("a drop on the comment editor: %s", async (_name, data, text) => {
    const onUploadImage = upload();
    const onChange = vi.fn<(md: string) => void>();
    render(<RichCommentEditor value="" onChange={onChange} ariaLabel="Add a comment" onUploadImage={onUploadImage} />);
    drop(data);
    expect(onUploadImage).toHaveBeenCalledTimes(text === null ? 1 : 0);
    if (text === null) expect(onChange).not.toHaveBeenCalled();
    else expect(onChange.mock.lastCall?.[0]).toContain(text);
    await settle();
  });

  it("keeps the lines and cells of HTML that has no plain text, in the Markdown field", async () => {
    await openDescription(TABLE, { onUploadImage: upload() });
    sourceBox().setSelectionRange(0, 0);
    fireEvent.paste(sourceBox(), clipboard({ "text/html": "<p>First line</p><p>Second line</p><table><tr><td>a</td><td>b</td></tr></table>" }, shot()));
    expect(sourceBox()).toHaveValue(`First line\nSecond line\na\tb${TABLE}`);
  });

  it("puts dropped text into the Markdown field at the cursor: the sheet would take the drop for its file", async () => {
    const onUploadImage = upload();
    await openDescription(TABLE, { onUploadImage });
    sourceBox().setSelectionRange(0, 0);
    const taken = fireEvent.drop(sourceBox(), { dataTransfer: clipboard({ "text/plain": "Hello there ", "text/html": "<p>Hello there</p>" }, shot()).clipboardData });
    expect(taken).toBe(false);
    expect(sourceBox()).toHaveValue(`Hello there ${TABLE}`);
    expect(onUploadImage).not.toHaveBeenCalled();
  });
});

describe("pasted text the editor reads differently (#3661)", () => {
  it("says when the indentation of pasted lines was not kept, and not when it was", async () => {
    await openDescription("");
    const note = screen.getByTestId("description-paste-note");
    fireEvent.paste(richBox()!, clipboard({ "text/plain": "def f():\r\n  return 1" }));
    expect(note).toHaveTextContent("Spaces at the start of the pasted lines were not kept. Paste into a code block to keep them.");
    // A list item's own continuation, indented code and HTML are kept as they are.
    const kept: Array<Record<string, string>> = [{ "text/plain": "- a\n  b" }, { "text/plain": "a\n\n    b\n      c" }, { "text/plain": "a\n  b", "text/html": "<p>a<br>&nbsp; b</p>" }];
    for (const data of kept) {
      fireEvent.paste(richBox()!, clipboard(data));
      expect(note).toBeEmptyDOMElement();
    }
    act(() => { richBox()!.editor.chain().clearContent().toggleCodeBlock().run(); });
    fireEvent.paste(richBox()!, clipboard({ "text/plain": "def f():\n  return 1" }));
    expect(note).toBeEmptyDOMElement();
    expect(richBox()!.editor.storage.markdown.getMarkdown()).toBe("```\ndef f():\n  return 1\n```");
  });

  it("says so in a comment too, beside the note about images", () => {
    render(<RichCommentEditor value="" onChange={vi.fn()} ariaLabel="Add a comment" />);
    fireEvent.paste(richBox()!, clipboard({ "text/plain": "if x:\n\treturn" }));
    expect(screen.getByTestId("rich-comment-paste-note")).toHaveTextContent("Spaces at the start of the pasted lines were not kept.");
  });

  it("stores typed text that looks like a character reference so it reads back as typed", async () => {
    const { user, onSave } = await openDescription("");
    await waitFor(() => expect(richBox()).toHaveFocus());
    await user.keyboard("&copy; &amp; &#169; &#xA9; AT&T a&b; <3");
    const editor = richBox()!.editor;
    await user.click(screen.getByRole("button", { name: "Save" }));
    const stored = "&amp;copy; &amp;amp; &amp;#169; &amp;#xA9; AT&T a&b; &lt;3";
    expect(onSave).toHaveBeenCalledWith(stored);
    // ...and that text opens in the toolbar editor, showing what was typed.
    expect(editorWouldLose(editor, stored)).toBe(false);
    act(() => { editor.commands.setContent(stored); });
    expect(editor.getText()).toBe("&copy; &amp; &#169; &#xA9; AT&T a&b; <3");
    expect(editor.storage.markdown.getMarkdown()).toBe(stored);
  });

  it("keeps a pasted reference as text in a comment, and a real sign as the sign", () => {
    const onChange = vi.fn<(md: string) => void>();
    render(<RichCommentEditor value="" onChange={onChange} ariaLabel="Add a comment" />);
    fireEvent.paste(richBox()!, clipboard({ "text/html": "<p>Write &amp;copy; for &copy;</p>" }));
    expect(onChange).toHaveBeenLastCalledWith("Write &amp;copy; for ©");
  });
});
