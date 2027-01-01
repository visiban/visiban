import { useState } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RichCommentEditor, { isAllowedLink } from "../components/Card/RichCommentEditor";
import CommentEditForm from "../components/Card/CommentEditForm";
import CardCommentComposer from "../components/Card/CardCommentComposer";
import { useEscapeStack } from "../hooks/useEscapeStack";
import { plainToMarkdown } from "../utils/richComment";
import {
  INLINE_IMAGE_REJECTED_COPY, STORAGE_FULL_COPY, inlineUploadErrorCopy, routePaste, UPLOADS_OFF_COPY,
} from "../components/Card/cardPaste";
import type { PasteContext } from "../components/Card/cardPaste";
import { DEMO_LINK_REASON } from "../constants/demoCopy";
import type { CardAttachment } from "../types";

// #3268: the rich comment composer and edit form, the inline paste routing and the upload errors.
const SHOT: CardAttachment = {
  id: 42, filename: "shot.png", size: 10, url: "/media/attachments/shot.png",
  uploaded_by: null, uploaded_at: "2026-12-01T00:00:00Z", source: "comment",
};

function Harness(props: Partial<React.ComponentProps<typeof RichCommentEditor>> & { initial?: string }) {
  const onChange = props.onChange ?? vi.fn();
  return <RichCommentEditor value={props.initial ?? ""} ariaLabel="Add a comment" {...props} onChange={onChange} />;
}

describe("RichCommentEditor", () => {
  it("emits Markdown and keeps escaped characters literal through an edit", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    // autoFocus puts the caret at the end deterministically. A jsdom click has no layout, so where
    // ProseMirror reads the caret from it varies run to run and "!" sometimes landed first.
    render(<Harness initial={"\\*x\\* @ana"} onChange={onChange} autoFocus />);
    const box = screen.getByRole("textbox", { name: "Add a comment" });
    expect(box.querySelector("em")).toBeNull();
    await waitFor(() => expect(box).toHaveFocus());
    await user.keyboard("!");
    expect(onChange).toHaveBeenLastCalledWith("\\*x\\* @ana!");
  });

  it("Enter submits, Shift+Enter does not", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<Harness onSubmit={onSubmit} />);
    const box = screen.getByRole("textbox", { name: "Add a comment" });
    await user.type(box, "a{Shift>}{Enter}{/Shift}b");
    expect(onSubmit).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("renders a stored attachment image and keeps it through the round trip", () => {
    const onChange = vi.fn();
    render(<Harness initial="See ![shot](attachment:42)" attachments={[SHOT]} onChange={onChange} />);
    // The node is named for screen readers and shows a ring when selected (#3268 ux-review).
    const node = screen.getByRole("img", { name: "Image: shot.png" });
    expect(node.querySelector("img")?.getAttribute("src")).toBe("/media/attachments/shot.png");
    expect(node.className).toContain("[&.ProseMirror-selectednode]:ring-2");
  });

  it("drops a remote image and an unsafe link from pasted content", () => {
    render(<Harness />);
    const html = '<p><img src="https://e.example/a.png"> <a href="javascript:alert(1)">x</a> <a href="https://x.example">ok</a></p>';
    fireEvent.paste(document.querySelector(".tiptap")!, { clipboardData: { files: [], getData: (t: string) => (t === "text/html" ? html : ""), types: ["text/html"] } });
    expect(document.querySelector("img[src]")).toBeNull();
    const links = document.querySelectorAll("a");
    expect(Array.from(links).map((a) => a.getAttribute("href"))).toEqual(["https://x.example"]);
  });

  it("shows a stored remote image as Markdown text, so it never loads (#3661)", () => {
    const stored = "![r](https://e.example/a.png) [x](javascript:alert(1)) [ok](https://x.example)";
    render(<Harness initial={stored} />);
    expect(document.querySelector("img, a")).toBeNull();
    expect(screen.getByRole("combobox")).toHaveValue(stored);
  });

  it("the Link button adds a link only for an allowed scheme", async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    render(<Harness onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "Insert link" }));
    const input = screen.getByRole("textbox", { name: "Link address" });
    await user.type(input, "javascript:alert(1)");
    // No error while typing; Apply shows it and ties it to the field.
    expect(screen.queryByText("Links must start with http://, https:// or mailto:")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Apply" }));
    const error = screen.getByText("Links must start with http://, https:// or mailto:");
    expect(input).toHaveAttribute("aria-describedby", error.id);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(onChange).not.toHaveBeenCalledWith(expect.stringContaining("javascript"));
    await user.clear(input);
    expect(screen.queryByText("Links must start with http://, https:// or mailto:")).toBeNull();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    await user.type(input, "https://x.example{Enter}");
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("<https://x.example>"));
  });

  it("the Image button uploads and inserts an attachment reference", async () => {
    const onChange = vi.fn();
    const onUploadImage = vi.fn().mockResolvedValue(SHOT);
    render(<Harness onChange={onChange} onUploadImage={onUploadImage} />);
    expect(screen.getByRole("button", { name: "Insert image" })).toBeInTheDocument();
    const file = new File(["x"], "shot.png", { type: "image/png" });
    await act(async () => {
      fireEvent.change(screen.getByTestId("rich-comment-image-input"), { target: { files: [file] } });
    });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("![shot.png](attachment:42)"));
    expect(onUploadImage).toHaveBeenCalledWith(file);
  });

  // #3297: an image goes where it was dropped, and keeps its place while the text around it changes.
  type PmBox = HTMLElement & { editor: { view: { posAtCoords: unknown }; commands: { insertContentAt: (pos: number, text: string) => boolean } } };
  const dropAt = (pos: number, file: File) => {
    const box = screen.getByRole("textbox", { name: "Add a comment" }) as PmBox;
    box.editor.view.posAtCoords = () => ({ pos, inside: -1 });
    fireEvent.drop(box, { clientX: 5, clientY: 5, dataTransfer: { files: [file], types: ["Files"], getData: () => "" } });
    return box;
  };

  it("a dropped image lands at the drop point, not at the cursor", async () => {
    const onChange = vi.fn();
    let finish: (a: CardAttachment) => void = () => {};
    const onUploadImage = vi.fn().mockImplementation(() => new Promise<CardAttachment>((r) => { finish = r; }));
    render(<Harness initial="abcdef" onChange={onChange} onUploadImage={onUploadImage} />);
    dropAt(3, new File(["x"], "shot.png", { type: "image/png" }));
    expect(onUploadImage).toHaveBeenCalledTimes(1);
    await act(async () => { finish(SHOT); });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("ab![shot.png](attachment:42)cdef"));
  });

  it("a pending image keeps its place as text is typed before it", async () => {
    const onChange = vi.fn();
    let finish: (a: CardAttachment) => void = () => {};
    const onUploadImage = vi.fn().mockImplementation(() => new Promise<CardAttachment>((r) => { finish = r; }));
    render(<Harness initial="abcdef" onChange={onChange} onUploadImage={onUploadImage} />);
    const box = dropAt(3, new File(["x"], "shot.png", { type: "image/png" }));
    act(() => { box.editor.commands.insertContentAt(1, "XX"); });
    await act(async () => { finish(SHOT); });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("XXab![shot.png](attachment:42)cdef"));
  });

  it("pasting an image uploads it inline and other files to the list", async () => {
    const onUploadImage = vi.fn().mockResolvedValue(null);
    const onUploadFiles = vi.fn();
    render(<Harness onUploadImage={onUploadImage} onUploadFiles={onUploadFiles} />);
    const img = new File(["x"], "a.png", { type: "image/png" });
    const pdf = new File(["x"], "b.pdf", { type: "application/pdf" });
    const box = screen.getByRole("textbox", { name: "Add a comment" });
    await act(async () => {
      fireEvent.paste(box, { clipboardData: { files: [img, pdf], getData: () => "", types: ["Files"] } });
    });
    expect(onUploadImage).toHaveBeenCalledWith(img);
    expect(onUploadFiles).toHaveBeenCalledWith([pdf]);
  });

  it("hides Link and Image in the demo and without an upload path", () => {
    const { unmount } = render(<Harness demoMode onUploadImage={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Insert link" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Insert image" })).toBeNull();
    unmount();
    render(<Harness />);
    expect(screen.getByRole("button", { name: "Insert link" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Insert image" })).toBeNull();
  });

  it("Escape that closes the @-mention list does not reach the sheet's Escape handler; a bare Escape does", async () => {
    const sheetEscape = vi.fn();
    function WithSheet() {
      useEscapeStack(() => { sheetEscape(); }, 40);
      return <Harness members={[{ id: 1, user: { id: 1, username: "ana", display_name: "Ana" } } as never]} />;
    }
    const user = userEvent.setup();
    render(<WithSheet />);
    const box = screen.getByRole("textbox", { name: "Add a comment" });
    await user.click(box);
    await user.keyboard("@");
    await waitFor(() => expect(document.querySelector('[data-testid="mention-popup"]')).not.toBeNull());
    await user.keyboard("{Escape}");
    expect(sheetEscape).not.toHaveBeenCalled();
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    await user.keyboard("{Escape}");
    expect(sheetEscape).toHaveBeenCalledTimes(1);
  });

  it("compact puts Link beside the editor, not in a row under it", () => {
    const { rerender } = render(<Harness compact onUploadImage={vi.fn()} />);
    const root = document.querySelector("[data-rich-comment-editor]")!;
    expect(root.className).toContain("flex-wrap");
    expect(screen.getByRole("button", { name: "Insert link" }).parentElement?.className).toBe("contents");
    rerender(<Harness onUploadImage={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Insert link" }).parentElement?.className).toContain("border-t");
  });

  it("isAllowedLink accepts http, https and mailto only", () => {
    expect(["https://a", "http://a", "mailto:a@b.c"].every((u) => isAllowedLink(u))).toBe(true);
    expect(["javascript:x", "attachment:4", "data:x", "ftp://a"].some((u) => isAllowedLink(u))).toBe(false);
  });
});

describe("CommentEditForm with images", () => {
  it("opens a plain comment as literal text", () => {
    render(<CommentEditForm initialBody={"*x* # h\n1. y"} initialFormat="plain" onSave={vi.fn()} onCancel={vi.fn()} />);
    const box = screen.getByRole("textbox", { name: "Edit comment" });
    expect(box.querySelector("em, h1, ol")).toBeNull();
    expect(box).toHaveTextContent("*x* # h1. y");
  });

  it("asks before discarding a draft that uploaded images, and removes them on Discard", async () => {
    const onCancel = vi.fn();
    const onDiscardImages = vi.fn();
    const onUploadImage = vi.fn().mockResolvedValueOnce(SHOT).mockResolvedValueOnce({ ...SHOT, id: 43 });
    const user = userEvent.setup();
    render(<CommentEditForm initialBody="Old" onSave={vi.fn()} onCancel={onCancel} onUploadImage={onUploadImage} onDiscardImages={onDiscardImages} attachments={[SHOT]} />);
    await act(async () => {
      fireEvent.change(screen.getByTestId("rich-comment-image-input"), {
        target: { files: [new File(["x"], "a.png", { type: "image/png" }), new File(["x"], "b.png", { type: "image/png" })] },
      });
    });
    await waitFor(() => expect(onUploadImage).toHaveBeenCalledTimes(2));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("Discard the draft and its 2 images?")).toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();
    // A destructive button keeps the danger focus ring; both targets grow on a coarse pointer.
    expect(screen.getByRole("button", { name: "Discard" }).className).toContain("focus:ring-danger-emphasis");
    expect(screen.getByRole("button", { name: "Keep editing" }).className).toContain("[@media(pointer:coarse)]:min-h-11");
    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    // Focus goes back to the editor.
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Edit comment" })).toHaveFocus());
    // Escape in the question means "Keep editing": it never discards.
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByText("Discard the draft and its 2 images?")).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    expect(onDiscardImages).not.toHaveBeenCalled();
    // An Escape a child already used (the mention list closing) neither cancels nor asks.
    const box = screen.getByRole("textbox", { name: "Edit comment" });
    const used = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    used.preventDefault();
    box.dispatchEvent(used);
    expect(screen.queryByText("Discard the draft and its 2 images?")).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(onDiscardImages).toHaveBeenCalledWith([42, 43]);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("Undo on an inline upload (#3268)", () => {
  // The card's state, as CardDetail holds it: the draft, the posted bodies and the undone ids.
  function Composer({ onPost }: { onPost: (body: string) => void }) {
    const [draft, setDraft] = useState("Hi");
    const [removed, setRemoved] = useState<ReadonlySet<number>>(() => new Set());
    return (
      <>
        <RichCommentEditor value={draft} onChange={setDraft} ariaLabel="Add a comment" attachments={[]} removedIds={removed}
          onUploadImage={vi.fn().mockResolvedValue(SHOT)} />
        <button type="button" onClick={() => setRemoved(new Set([42]))}>Undo</button>
        <button type="button" onClick={() => onPost(draft)}>Post</button>
      </>
    );
  }

  it("takes the image out of the draft, so Post sends no reference to the deleted file", async () => {
    const onPost = vi.fn();
    const user = userEvent.setup();
    render(<Composer onPost={onPost} />);
    await act(async () => {
      fireEvent.change(screen.getByTestId("rich-comment-image-input"), { target: { files: [new File(["x"], "a.png", { type: "image/png" })] } });
    });
    // Known from the upload before the card's list refetches: it shows the file.
    await waitFor(() => expect(screen.getByRole("img", { name: "Image: shot.png" })).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.queryByRole("img", { name: /^Image:/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Post" }));
    expect(onPost).toHaveBeenCalledWith("Hi");
  });

  it("the edit form drops the image too, and shows the server's reason for a refused body", async () => {
    const onSave = vi.fn().mockRejectedValue({ response: { status: 400, data: { body: ["Images can only show a file attached to this card."] } } });
    const user = userEvent.setup();
    const { rerender } = render(<CommentEditForm initialBody="Hi ![shot](attachment:42)" onSave={onSave} onCancel={vi.fn()} attachments={[SHOT]} />);
    expect(screen.getByRole("img", { name: "Image: shot.png" })).toBeInTheDocument();
    rerender(<CommentEditForm initialBody="Hi ![shot](attachment:42)" onSave={onSave} onCancel={vi.fn()} attachments={[SHOT]} removedImageIds={new Set([42])} />);
    expect(screen.queryByRole("img", { name: /^Image:/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith("Hi ");
    expect(await screen.findByText("Images can only show a file attached to this card.")).toBeInTheDocument();
    // Any other failure keeps the generic retry message.
    onSave.mockRejectedValueOnce(new Error("network"));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Couldn't save your edit. Please try again.")).toBeInTheDocument();
  });
});

describe("plainToMarkdown", () => {
  it("escapes Markdown and keeps each line", () => {
    expect(plainToMarkdown("*a* [b](c)\n# d")).toBe("\\*a\\* \\[b\\]\\(c\\)\n\n\\# d");
  });
});

describe("inline paste routing and errors", () => {
  const ctx: PasteContext = { canAdd: true, demoMode: false, uploadsOff: false, inlineTargets: new Set(["description", "comment"]) };
  const files = { files: [new File(["x"], "a.png", { type: "image/png" })], url: null, text: "", richWithImages: false };

  it("lets an inline target's editor take files, and says when uploads are off", () => {
    expect(routePaste(files, "comment", ctx)).toEqual({ type: "default" });
    expect(routePaste(files, "description", { ...ctx, uploadsOff: true })).toEqual({ type: "notice", variant: "blocked", message: UPLOADS_OFF_COPY });
    // Without the inline set, the old text-only behavior.
    expect(routePaste(files, "description", { ...ctx, uploadsOff: true, inlineTargets: undefined })).toEqual({ type: "default" });
  });

  it("explains a link pasted into the description on the demo", () => {
    const url = { files: [], url: "https://x.example", text: "https://x.example", richWithImages: false };
    expect(routePaste(url, "description", { ...ctx, demoMode: true, canAdd: false })).toEqual({ type: "notice", variant: "blocked", message: DEMO_LINK_REASON });
    expect(routePaste(url, "comment", ctx)).toEqual({ type: "default" });
  });

  it("maps inline upload refusals", () => {
    const err = (code: string, detail?: string) => ({ response: { status: 400, data: { code, detail } } });
    expect(inlineUploadErrorCopy(err("inline_image_rejected"), "a.png")).toBe(INLINE_IMAGE_REJECTED_COPY);
    expect(inlineUploadErrorCopy(err("inline_image_rejected", "Images over 40 megapixels can't go inline."), "a.png")).toBe("a.png: Images over 40 megapixels can't go inline.");
    expect(inlineUploadErrorCopy(err("instance_storage_quota_exceeded"), "a.png")).toBe(STORAGE_FULL_COPY);
    expect(inlineUploadErrorCopy(new Error("x"), "a.png")).toBe("Couldn't upload a.png: connection lost.");
    expect(inlineUploadErrorCopy(err("other", "Type not allowed."), "a.png")).toBe("Couldn't upload a.png: Type not allowed.");
    expect(inlineUploadErrorCopy({ response: { status: 500, data: {} } }, "a.png")).toBe("Couldn't upload a.png.");
  });
});

describe("CardCommentComposer discard question", () => {
  function Asking({ onDiscard }: { onDiscard: () => void }) {
    const [asking, setAsking] = useState(true);
    return (
      <CardCommentComposer value="Draft" onChange={vi.fn()} onSubmit={vi.fn()} members={[]} error={null} demoMode={false}
        demoReason="" idSuffix="t" discardImageCount={asking ? 2 : undefined} onDiscardDraft={onDiscard}
        onKeepEditing={() => setAsking(false)} />
    );
  }

  it("defaults to Keep editing, and Keep editing or Escape returns focus to the editor (#3268)", async () => {
    const onDiscard = vi.fn();
    const user = userEvent.setup();
    render(<Asking onDiscard={onDiscard} />);
    expect(screen.getByRole("alertdialog", { name: "Discard draft" })).toHaveTextContent("Discard the draft and its 2 images?");
    expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Comment" })).toBeNull();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Add a comment" })).toHaveFocus());
    expect(onDiscard).not.toHaveBeenCalled();
  });
});

describe("inline uploads in flight and the discard question (#3297)", () => {
  const pick = (files: File[]) => fireEvent.change(screen.getByTestId("rich-comment-image-input"), { target: { files } });
  const png = (n: string) => new File(["x"], n, { type: "image/png" });

  it("the edit form says an upload is in flight, holds Save, and counts it in the discard question", async () => {
    let finish: (a: CardAttachment) => void = () => {};
    const onUploadImage = vi.fn().mockReturnValue(new Promise<CardAttachment>((r) => { finish = r; }));
    const onDiscardImages = vi.fn();
    const onCancel = vi.fn();
    render(<CommentEditForm initialBody="Old" onSave={vi.fn()} onCancel={onCancel} onUploadImage={onUploadImage} onDiscardImages={onDiscardImages} attachments={[SHOT]} />);
    await act(async () => { pick([png("a.png")]); });
    expect(screen.getByTestId("rich-comment-uploading")).toHaveTextContent("Uploading image…");
    expect(screen.getByRole("button", { name: "Save" })).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("button", { name: "Save" })).toHaveAccessibleDescription("Wait for the image to finish uploading, then save.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("alertdialog", { name: "Discard draft" })).toHaveAccessibleDescription("Discard the draft and its 1 image?");
    // Keep editing is the default here too, as in the new-comment composer.
    expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onCancel).toHaveBeenCalled();
    // The upload that lands after Discard is deleted, not left behind.
    await act(async () => { finish(SHOT); });
    expect(onDiscardImages).toHaveBeenLastCalledWith([SHOT.id]);
  });

  it("the question keeps Tab and Shift+Tab on its two buttons", async () => {
    const onUploadImage = vi.fn().mockResolvedValue(SHOT);
    const user = userEvent.setup();
    render(<CommentEditForm initialBody="Old" onSave={vi.fn()} onCancel={vi.fn()} onUploadImage={onUploadImage} attachments={[SHOT]} />);
    await act(async () => { pick([png("a.png")]); });
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Edit comment" }).querySelector("img")).not.toBeNull(), { timeout: 5000 });
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Keep editing" })).toHaveFocus(), { timeout: 5000 });
    const keep = screen.getByRole("button", { name: "Keep editing" });
    const discard = screen.getByRole("button", { name: "Discard" });
    expect(keep).toHaveFocus();
    await user.tab();
    expect(discard).toHaveFocus();
    await user.tab();
    expect(keep).toHaveFocus();
    await user.tab({ shift: true });
    expect(discard).toHaveFocus();
  });

  it("the composer waits to post while an image uploads, and says why", async () => {
    let finish: (a: CardAttachment) => void = () => {};
    const onSubmit = vi.fn();
    render(<CardCommentComposer value="Hi" onChange={vi.fn()} onSubmit={onSubmit} members={[]} attachments={[SHOT]} onUploadImage={vi.fn().mockReturnValue(new Promise<CardAttachment>((r) => { finish = r; }))} error={null} demoMode={false} demoReason="" idSuffix="t" buttonLabel="Post" />);
    await act(async () => { pick([png("a.png")]); });
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Wait for the image to finish uploading, then post.")).toBeInTheDocument();
    await act(async () => { finish(SHOT); });
    expect(screen.queryByText("Wait for the image to finish uploading, then post.")).toBeNull();
    expect(screen.getByText("Image added. You can post now.")).toBeInTheDocument();
    expect(screen.getByTestId("rich-comment-uploading")).toHaveTextContent("Image added");
    fireEvent.click(screen.getByRole("button", { name: "Post" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("an image whose draft was replaced (posted) while it uploaded never lands in the next draft", async () => {
    let finish: (a: CardAttachment) => void = () => {};
    const onChange = vi.fn();
    const { rerender } = render(<RichCommentEditor value="Hi" onChange={onChange} ariaLabel="Add a comment" attachments={[SHOT]} onUploadImage={vi.fn().mockReturnValue(new Promise<CardAttachment>((r) => { finish = r; }))} />);
    await act(async () => { pick([png("a.png")]); });
    rerender(<RichCommentEditor value="" onChange={onChange} ariaLabel="Add a comment" attachments={[SHOT]} onUploadImage={vi.fn()} />);
    await act(async () => { finish(SHOT); });
    expect(screen.getByRole("textbox", { name: "Add a comment" }).querySelector("img")).toBeNull();
  });
});
