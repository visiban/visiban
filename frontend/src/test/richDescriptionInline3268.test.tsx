import { describe, it, expect, vi, afterEach } from "vitest";
import { EditorView } from "@tiptap/pm/view";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { useEffect } from "react";
import { ToastProvider, ToastRegionSlot } from "../contexts/ToastContext";
import { useLinkRemoval, hiddenAttachmentIds, type LinkRemoval } from "../components/Card/useLinkRemoval";
import type { LinkItem } from "../components/Card/linksAndFilesItems";
import userEvent from "@testing-library/user-event";
import RichTextEditor from "../components/Card/RichTextEditor";
import { InlineImage, InlineImageContext, InlineRenameContext, type InlineRename } from "../components/Card/RichInline";
import { DEFAULT_INSTANCE_FLAGS, InstanceFlagsContext } from "../contexts/InstanceFlagsContext";
import { routePaste, type PasteContext } from "../components/Card/cardPaste";
import type { CardAttachment } from "../types";

// #3268: the description editor's Link and Image buttons, inline paste, the delete question and the
// caption's Rename.
const SHOT: CardAttachment = {
  id: 42, filename: "shot.png", size: 10, url: "/media/attachments/shot.png",
  uploaded_by: null, uploaded_at: "2026-12-01T00:00:00Z", source: "description",
};
const NEW_SHOT: CardAttachment = { ...SHOT, id: 77, filename: "new.png", url: "/media/attachments/new.png" };

function renderEditor(props: Partial<React.ComponentProps<typeof RichTextEditor>> = {}, demo = false) {
  const onSave = (props.onSave ?? vi.fn()) as ReturnType<typeof vi.fn<(value: string) => void>>;
  const utils = render(
    <InstanceFlagsContext.Provider value={{ ...DEFAULT_INSTANCE_FLAGS, demo_mode: demo }}>
      <RichTextEditor value="" showActions attachments={[SHOT]} {...props} onSave={onSave} />
    </InstanceFlagsContext.Provider>,
  );
  return { onSave, ...utils };
}

async function edit(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTitle("Edit description"));
  // Entering edit mode focuses the editor on the next tick.
  await waitFor(() => expect(document.querySelector(".tiptap")).toHaveFocus());
}

describe("description editor, Link and Image buttons", () => {
  it("shows icon-only Insert link and Insert image buttons while editing", async () => {
    const user = userEvent.setup();
    renderEditor({ onUploadImage: vi.fn() });
    await edit(user);
    const link = screen.getByRole("button", { name: "Insert link" });
    const image = screen.getByRole("button", { name: "Insert image" });
    expect(link.className).toContain("max-sm:min-h-11");
    expect(image.className).toContain("max-sm:min-w-11");
    expect(link.textContent).toBe("");
  });

  it("activates from the keyboard, and Insert image is not a toggle", async () => {
    const user = userEvent.setup();
    renderEditor({ onUploadImage: vi.fn() });
    await edit(user);
    const link = screen.getByRole("button", { name: "Insert link" });
    expect(screen.getByRole("button", { name: "Insert image" })).not.toHaveAttribute("aria-pressed");
    link.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "Link address" })).toBeInTheDocument();
  });

  it("hides both on the demo and omits Image when uploads are off", async () => {
    const user = userEvent.setup();
    const { unmount } = renderEditor({ onUploadImage: vi.fn() }, true);
    await edit(user);
    expect(screen.queryByRole("button", { name: "Insert link" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Insert image" })).toBeNull();
    unmount();
    renderEditor({});
    await edit(user);
    expect(screen.getByRole("button", { name: "Insert link" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Insert image" })).toBeNull();
  });

  it("inserts a link through the Link field and refuses an unsafe scheme", async () => {
    const user = userEvent.setup();
    const { onSave } = renderEditor();
    await edit(user);
    await user.click(screen.getByRole("button", { name: "Insert link" }));
    const field = screen.getByRole("textbox", { name: "Link address" });
    await user.type(field, "javascript:alert(1)");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(screen.getByText("Links must start with http://, https:// or mailto:")).toHaveAttribute("role", "alert");
    await user.clear(field);
    await user.type(field, "https://x.example{Enter}");
    expect(screen.queryByRole("textbox", { name: "Link address" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith("<https://x.example>");
  });

  it("Escape in the Link field closes it without leaving the editor", async () => {
    const user = userEvent.setup();
    renderEditor();
    await edit(user);
    await user.click(screen.getByRole("button", { name: "Insert link" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: "Link address" })).toBeNull();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("uploads a chosen image and stores only attachment:<id>", async () => {
    const user = userEvent.setup();
    const onUploadImage = vi.fn().mockResolvedValue(NEW_SHOT);
    const { onSave } = renderEditor({ onUploadImage, attachments: [SHOT, NEW_SHOT] });
    await edit(user);
    const file = new File(["x"], "new.png", { type: "image/png" });
    fireEvent.change(screen.getByTestId("rich-comment-image-input"), { target: { files: [file] } });
    await waitFor(() => expect(onUploadImage).toHaveBeenCalledWith(file));
    await screen.findByRole("img", { name: "Image: new.png" });
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith("![new.png](attachment:77)");
  });
});

describe("description editor, paste filter", () => {
  it("drops a pasted web image, javascript link and attachment:missing; keeps an attachment image", async () => {
    const user = userEvent.setup();
    const { onSave } = renderEditor({ attachments: [SHOT] });
    await edit(user);
    const box = document.querySelector<HTMLElement>(".tiptap")!;
    const html = '<p>a <img src="https://e.example/x.png"> <img src="attachment:missing"> <a href="javascript:alert(1)">bad</a> <img src="attachment:42" alt="ok"></p>';
    fireEvent.paste(box, { clipboardData: { files: [], getData: (t: string) => (t === "text/html" ? html : ""), types: ["text/html"] } });
    await user.click(screen.getByRole("button", { name: "Save" }));
    const saved = String(onSave.mock.calls[0][0]);
    expect(saved).toContain("attachment:42");
    expect(saved).not.toContain("e.example");
    expect(saved).not.toContain("missing");
    expect(saved).not.toContain("javascript:");
  });

  it("does not preview a Links and files upload in the editor", async () => {
    const user = userEvent.setup();
    renderEditor({ value: "![s](attachment:42)", attachments: [{ ...SHOT, source: "upload" }] });
    await edit(user);
    expect(screen.queryByRole("img", { name: "Image: shot.png" })).toBeNull();
  });
});

describe("description editor, paste in edit mode", () => {
  it("puts a pasted image inline and lists other files", async () => {
    const user = userEvent.setup();
    const onUploadImage = vi.fn().mockResolvedValue(NEW_SHOT);
    const onUploadFiles = vi.fn();
    renderEditor({ onUploadImage, onUploadFiles, attachments: [NEW_SHOT] });
    await edit(user);
    const box = document.querySelector<HTMLElement>(".tiptap")!;
    const img = new File(["x"], "p.png", { type: "image/png" });
    const pdf = new File(["x"], "a.pdf", { type: "application/pdf" });
    fireEvent.paste(box, { clipboardData: { files: [img, pdf], getData: () => "", types: ["Files"] } });
    expect(onUploadFiles).toHaveBeenCalledWith([pdf]);
    await waitFor(() => expect(onUploadImage).toHaveBeenCalledWith(img));
    await screen.findByRole("img", { name: "Image: new.png" });
  });

  it("leaves the paste to the browser when uploads are off or on the demo", async () => {
    const user = userEvent.setup();
    const onUploadImage = vi.fn();
    renderEditor({ onUploadImage }, true);
    await edit(user);
    const box = document.querySelector<HTMLElement>(".tiptap")!;
    const img = new File(["x"], "p.png", { type: "image/png" });
    fireEvent.paste(box, { clipboardData: { files: [img], getData: () => "", types: ["Files"] } });
    expect(onUploadImage).not.toHaveBeenCalled();
  });

  it("removes an image whose upload Undo deleted", async () => {
    const user = userEvent.setup();
    const onUploadImage = vi.fn().mockResolvedValue(NEW_SHOT);
    const { rerender, onSave } = renderEditor({ onUploadImage, attachments: [NEW_SHOT] });
    await edit(user);
    fireEvent.change(screen.getByTestId("rich-comment-image-input"), { target: { files: [new File(["x"], "new.png", { type: "image/png" })] } });
    await screen.findByRole("img", { name: "Image: new.png" });
    rerender(
      <InstanceFlagsContext.Provider value={{ ...DEFAULT_INSTANCE_FLAGS, demo_mode: false }}>
        <RichTextEditor value="" onSave={onSave} showActions attachments={[]} onUploadImage={onUploadImage} removedIds={new Set([77])} />
      </InstanceFlagsContext.Provider>,
    );
    await waitFor(() => expect(screen.queryByRole("img", { name: "Image: new.png" })).toBeNull());
  });
});

describe("description editor, deleting an inline image asks about the file", () => {
  async function deleteImage(props: Partial<React.ComponentProps<typeof RichTextEditor>> = {}) {
    const user = userEvent.setup();
    const onRemoveFiles = vi.fn();
    const utils = renderEditor({ value: "![shot](attachment:42)", onRemoveFiles, ...props });
    await edit(user);
    await user.keyboard("{Control>}a{/Control}{Backspace}");
    return { user, onRemoveFiles, ...utils };
  }

  it("keeps the file by default: focus is on Keep file and the question names the file", async () => {
    const { user, onRemoveFiles } = await deleteImage();
    expect(await screen.findByText("Also remove the file from Links and files?")).toBeInTheDocument();
    expect(screen.getByText("shot.png")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Keep file" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Keep file" }));
    expect(onRemoveFiles).not.toHaveBeenCalled();
    expect(screen.queryByText("Also remove the file from Links and files?")).toBeNull();
  });

  it("Escape answers keep", async () => {
    const { user, onRemoveFiles } = await deleteImage();
    await screen.findByText("Also remove the file from Links and files?");
    await user.keyboard("{Escape}");
    expect(onRemoveFiles).not.toHaveBeenCalled();
    expect(screen.queryByText("Also remove the file from Links and files?")).toBeNull();
    // The draft is still open: Escape answered the question, nothing else.
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  // #3309: the answer only marks the file; the save without it is what removes it.
  async function answerRemove(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByText("Also remove the file from Links and files?");
    await user.click(screen.getByRole("button", { name: "Remove file" }));
    expect(screen.queryByText("Also remove the file from Links and files?")).toBeNull();
  }
  const settle = () => act(async () => { await Promise.resolve(); });

  it("Remove file waits for Save, then removes the file", async () => {
    const { user, onRemoveFiles, onSave } = await deleteImage();
    await answerRemove(user);
    expect(onRemoveFiles).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith("");
    await waitFor(() => expect(onRemoveFiles).toHaveBeenCalledWith([SHOT]));
  });

  it("removes only after the save's promise resolves", async () => {
    let done: () => void = () => {};
    const { user, onRemoveFiles } = await deleteImage({ onSave: () => new Promise<void>((r) => { done = r; }) });
    await answerRemove(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(onRemoveFiles).not.toHaveBeenCalled();
    await act(async () => { done(); });
    expect(onRemoveFiles).toHaveBeenCalledWith([SHOT]);
  });

  it("a failed save keeps the file", async () => {
    const onSave = vi.fn(() => Promise.reject(new Error("no")));
    const { user, onRemoveFiles } = await deleteImage({ onSave });
    await answerRemove(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(onSave).toHaveBeenCalled();
    expect(onRemoveFiles).not.toHaveBeenCalled();
  });

  it("Cancel keeps both the saved text and the file, also on a later Save", async () => {
    const { user, onRemoveFiles, onSave } = await deleteImage();
    await answerRemove(user);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onSave).not.toHaveBeenCalled();
    expect(onRemoveFiles).not.toHaveBeenCalled();
    await edit(user);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(onRemoveFiles).not.toHaveBeenCalled();
  });

  it("Ctrl+Z before Save brings the image back and keeps the file", async () => {
    const { user, onRemoveFiles, onSave } = await deleteImage();
    await answerRemove(user);
    await waitFor(() => expect(document.querySelector(".tiptap")).toHaveFocus());
    await user.keyboard("{Control>}z{/Control}");
    expect(screen.getByRole("img", { name: "Image: shot.png" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(onSave).toHaveBeenCalledWith("![shot](attachment:42)");
    expect(onRemoveFiles).not.toHaveBeenCalled();
  });

  it("restored, deleted again and answered Keep: the file stays", async () => {
    const { user, onRemoveFiles } = await deleteImage();
    await answerRemove(user);
    await waitFor(() => expect(document.querySelector(".tiptap")).toHaveFocus());
    await user.keyboard("{Control>}z{/Control}");
    expect(screen.getByRole("img", { name: "Image: shot.png" })).toBeInTheDocument();
    await user.keyboard("{Control>}a{/Control}{Backspace}");
    await user.click(await screen.findByRole("button", { name: "Keep file" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(onRemoveFiles).not.toHaveBeenCalled();
  });

  it("two images answered Remove are one removal; a file gone meanwhile is left out", async () => {
    const other = { ...SHOT, id: 43, filename: "other.png" };
    const { user, onRemoveFiles } = await deleteImage({ value: "![a](attachment:42)\n\n![b](attachment:43)", attachments: [SHOT, other] });
    await user.click(await screen.findByRole("button", { name: "Remove file" }));
    await user.click(screen.getByRole("button", { name: "Remove file" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onRemoveFiles).toHaveBeenCalledTimes(1));
    expect(onRemoveFiles).toHaveBeenCalledWith([SHOT, other]);
  });

  it("leaves out a file already pending removal from the Links and files list", async () => {
    const { user, onRemoveFiles, rerender, onSave } = await deleteImage();
    await answerRemove(user);
    rerender(
      <InstanceFlagsContext.Provider value={{ ...DEFAULT_INSTANCE_FLAGS, demo_mode: false }}>
        <RichTextEditor value="![shot](attachment:42)" onSave={onSave} showActions attachments={[SHOT]} onRemoveFiles={onRemoveFiles} hiddenKeys={new Set(["a42"])} />
      </InstanceFlagsContext.Provider>,
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(onRemoveFiles).not.toHaveBeenCalled();
  });

  it("a draft kept on unmount remembers the answer until it is saved", async () => {
    sessionStorage.clear();
    const first = await deleteImage({ draftKey: "k3309" });
    await answerRemove(first.user);
    first.unmount();
    expect(first.onRemoveFiles).not.toHaveBeenCalled();
    const onRemoveFiles = vi.fn();
    renderEditor({ value: "![shot](attachment:42)", onRemoveFiles, draftKey: "k3309" });
    await first.user.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(onRemoveFiles).toHaveBeenCalledWith([SHOT]));
  });


  it("Save with the question still open keeps the file", async () => {
    const { user, onRemoveFiles, onSave } = await deleteImage();
    await screen.findByText("Also remove the file from Links and files?");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalled();
    expect(onRemoveFiles).not.toHaveBeenCalled();
  });

  it("does not ask for a file that is not an inline upload, or without a remove handler", async () => {
    const user = userEvent.setup();
    const onRemoveFiles = vi.fn();
    const { unmount } = renderEditor({ value: "![shot](attachment:42)", onRemoveFiles, attachments: [{ ...SHOT, source: "upload" }] });
    await edit(user);
    await user.keyboard("{Control>}a{/Control}{Backspace}");
    expect(screen.queryByText("Also remove the file from Links and files?")).toBeNull();
    unmount();
    renderEditor({ value: "![shot](attachment:42)" });
    await edit(user);
    await user.keyboard("{Control>}a{/Control}{Backspace}");
    expect(screen.queryByText("Also remove the file from Links and files?")).toBeNull();
  });
});

describe("description editor, drop", () => {
  // jsdom has no layout, so posAtCoords is stubbed: ProseMirror resolves a drop position before it
  // asks the editor's own handleDrop, which is the code under test.
  const drop = (files: File[]) => {
    const box = document.querySelector<HTMLElement>(".tiptap")!;
    return fireEvent.drop(box, { dataTransfer: { files, getData: () => "", types: files.length ? ["Files"] : [] } });
  };
  async function openEditor() {
    vi.spyOn(EditorView.prototype, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 });
    const user = userEvent.setup();
    const onUploadImage = vi.fn().mockResolvedValue(NEW_SHOT);
    renderEditor({ onUploadImage, onUploadFiles: vi.fn(), attachments: [NEW_SHOT] });
    await edit(user);
    return { onUploadImage };
  }
  afterEach(() => vi.restoreAllMocks());

  it("uploads a dropped image and takes the drop over (default prevented)", async () => {
    const { onUploadImage } = await openEditor();
    const img = new File(["x"], "d.png", { type: "image/png" });
    expect(drop([img])).toBe(false); // false = preventDefault was called, the editor handled it
    await waitFor(() => expect(onUploadImage).toHaveBeenCalledWith(img));
  });

  it("an in-editor move (no files) neither uploads nor takes the drop", async () => {
    const { onUploadImage } = await openEditor();
    drop([]);
    expect(onUploadImage).not.toHaveBeenCalled();
  });
});

describe("description editor, Remove file feeds the removed-id sync", () => {
  const att = { type: "attachment", key: "a42", att: SHOT } as unknown as LinkItem;
  const live: { removal: LinkRemoval | null } = { removal: null };
  function Probe() {
    const removal = useLinkRemoval(1, 3, () => Promise.resolve(), () => {});
    useEffect(() => { live.removal = removal; });
    return <span data-testid="ids">{hiddenAttachmentIds(removal.hidden).join(",")}</span>;
  }

  it("takes only attachment keys", () => {
    expect(hiddenAttachmentIds(new Set(["a42", "r5", "a7"]))).toEqual([42, 7]);
  });

  it("removes a batch as one, and one Undo restores all of it (#3309)", () => {
    render(<ToastProvider><Probe /><ToastRegionSlot /></ToastProvider>);
    act(() => live.removal!.remove(att, { ...att, key: "a43", att: { ...SHOT, id: 43 } } as LinkItem));
    expect(screen.getByTestId("ids")).toHaveTextContent("42,43");
    expect(live.removal!.pendingLabel).toBe("2 files");
    act(() => live.removal!.undo());
    expect(screen.getByTestId("ids")).toHaveTextContent("");
  });

  it("a removal asked for after the sheet closed is sent at once (#3309)", () => {
    const send = vi.fn(() => Promise.resolve());
    function Sheet() {
      const removal = useLinkRemoval(1, 3, send, () => {});
      useEffect(() => { live.removal = removal; });
      return null;
    }
    const { unmount } = render(<ToastProvider><Sheet /></ToastProvider>);
    unmount();
    act(() => live.removal!.remove(att));
    expect(send).toHaveBeenCalledWith(42);
  });

  it("holds the id while the removal is pending and drops it when its Undo restores the file", () => {
    render(<ToastProvider><Probe /><ToastRegionSlot /></ToastProvider>);
    expect(screen.getByTestId("ids")).toHaveTextContent("");
    act(() => live.removal!.remove(att));
    expect(screen.getByTestId("ids")).toHaveTextContent("42");
    act(() => live.removal!.undo());
    expect(screen.getByTestId("ids")).toHaveTextContent("");
  });

  it("the draft drops the image of a file pending removal", async () => {
    const user = userEvent.setup();
    const { rerender, onSave } = renderEditor({ value: "![shot](attachment:42)" });
    await edit(user);
    expect(screen.getByRole("img", { name: "Image: shot.png" })).toBeInTheDocument();
    rerender(
      <InstanceFlagsContext.Provider value={{ ...DEFAULT_INSTANCE_FLAGS, demo_mode: false }}>
        <RichTextEditor value="![shot](attachment:42)" onSave={onSave} showActions attachments={[SHOT]} removedIds={new Set([42])} />
      </InstanceFlagsContext.Provider>,
    );
    await waitFor(() => expect(screen.queryByRole("img", { name: "Image: shot.png" })).toBeNull());
  });
});

describe("description view, click-to-edit and inline images (#3268)", () => {
  const md = "plain words [site](https://example.com) ![shot](attachment:42)";

  it("a click on an inline image link leaves the description in view mode", () => {
    renderEditor({ value: md });
    fireEvent.click(screen.getByRole("link", { name: "shot" }));
    expect(document.querySelector(".tiptap")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("a click on plain text or a non-image link still enters edit mode", async () => {
    renderEditor({ value: md });
    fireEvent.click(screen.getByText(/plain words/));
    await waitFor(() => expect(document.querySelector(".tiptap")).not.toBeNull());
  });

  it("a click on a non-image link enters edit mode", async () => {
    renderEditor({ value: md });
    fireEvent.click(screen.getByRole("link", { name: /^site/ }));
    await waitFor(() => expect(document.querySelector(".tiptap")).not.toBeNull());
  });
});

describe("description view, pending removal parity with a comment (#3280)", () => {
  const md = "![shot](attachment:42)";
  it("a file pending removal has no zoom cursor and opens no viewer", () => {
    renderEditor({ value: md, hiddenKeys: new Set(["a42"]) });
    const link = screen.getByRole("link", { name: "shot" });
    expect(link).not.toHaveClass("cursor-zoom-in");
    expect(fireEvent.click(link)).toBe(true);
    expect(screen.queryByTestId("image-viewer")).toBeNull();
  });

  it("the viewer skips a file pending removal", () => {
    const other = { ...SHOT, id: 43, filename: "other.png", url: "/media/attachments/other.png" };
    renderEditor({ value: md, attachments: [SHOT, other], hiddenKeys: new Set(["a43"]) });
    const link = screen.getByRole("link", { name: "shot" });
    expect(link).toHaveClass("cursor-zoom-in");
    fireEvent.click(link);
    expect(screen.getByTestId("image-viewer")).toHaveTextContent("1 of 1");
  });
});

describe("inline image caption, Rename", () => {
  it("carries 44 px target and wrap classes on the edit row (class check only; the 320 px render proof is the e2e)", async () => {
    const user = userEvent.setup();
    render(
      <InlineRenameContext.Provider value={{ canRename: () => true, rename: vi.fn() }}>
        <InlineImageContext.Provider value={{ attachments: [SHOT], onOpen: vi.fn() }}>
          <InlineImage src="attachment:42" alt="" />
        </InlineImageContext.Provider>
      </InlineRenameContext.Provider>,
    );
    await user.click(screen.getByRole("button", { name: "Rename shot.png" }));
    const input = screen.getByRole("textbox", { name: "Name of shot.png" });
    expect(input.className).toContain("min-w-0");
    expect(input.className).toContain("max-sm:min-h-11");
    expect(input.parentElement!.className).toContain("flex-wrap");
    for (const name of ["Save", "Cancel"]) expect(screen.getByRole("button", { name }).className).toContain("max-sm:min-h-11");
  });

  function renderImage(rename: InlineRename | null) {
    return render(
      <InlineRenameContext.Provider value={rename}>
        <InlineImageContext.Provider value={{ attachments: [SHOT], onOpen: vi.fn() }}>
          <InlineImage src="attachment:42" alt="" />
        </InlineImageContext.Provider>
      </InlineRenameContext.Provider>,
    );
  }

  it("shows '<name> · also in Links and files · Rename' only when the user may rename", () => {
    renderImage({ canRename: () => true, rename: vi.fn() });
    expect(screen.getByRole("button", { name: "Rename shot.png" })).toBeInTheDocument();
    expect(document.querySelector("[data-inline-image]")?.textContent).toContain("shot.png · also in Links and files · Rename");
  });

  it("hides Rename when the user may not edit the file, and with no rename context", () => {
    const { unmount } = renderImage({ canRename: () => false, rename: vi.fn() });
    expect(screen.queryByRole("button", { name: /Rename/ })).toBeNull();
    expect(screen.getByText("shot.png · also in Links and files")).toBeInTheDocument();
    unmount();
    renderImage(null);
    expect(screen.queryByRole("button", { name: /Rename/ })).toBeNull();
  });

  it("renames the attachment title and returns focus to Rename", async () => {
    const user = userEvent.setup();
    const rename = vi.fn().mockResolvedValue(undefined);
    renderImage({ canRename: () => true, rename });
    await user.click(screen.getByRole("button", { name: "Rename shot.png" }));
    const field = screen.getByRole("textbox", { name: "Name of shot.png" });
    expect(field).toHaveValue("shot.png");
    await user.clear(field);
    await user.type(field, "Login error{Enter}");
    expect(rename).toHaveBeenCalledWith(SHOT, "Login error");
    await waitFor(() => expect(screen.queryByRole("textbox", { name: /Name of/ })).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Rename shot.png" })).toHaveFocus());
  });

  it("Escape and Cancel leave the title alone; an unchanged name sends nothing", async () => {
    const user = userEvent.setup();
    const rename = vi.fn().mockResolvedValue(undefined);
    renderImage({ canRename: () => true, rename });
    await user.click(screen.getByRole("button", { name: "Rename shot.png" }));
    await user.type(screen.getByRole("textbox", { name: "Name of shot.png" }), "x");
    await user.keyboard("{Escape}");
    expect(rename).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Rename shot.png" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(rename).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Rename shot.png" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("textbox", { name: /Name of/ })).toBeNull();
  });

  it("reports a failed rename and keeps the field", async () => {
    const user = userEvent.setup();
    renderImage({ canRename: () => true, rename: vi.fn().mockRejectedValue(new Error("no")) });
    await user.click(screen.getByRole("button", { name: "Rename shot.png" }));
    await user.type(screen.getByRole("textbox", { name: "Name of shot.png" }), "2{Enter}");
    expect(await screen.findByText("Could not rename shot.png. Try again.", { selector: "[role='alert']" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Name of shot.png" })).toBeInTheDocument();
  });

  it("wraps a 60-character name", () => {
    const long = "a".repeat(60) + ".png";
    render(
      <InlineRenameContext.Provider value={{ canRename: () => true, rename: vi.fn() }}>
        <InlineImageContext.Provider value={{ attachments: [{ ...SHOT, title: long }], onOpen: vi.fn() }}>
          <InlineImage src="attachment:42" alt="" />
        </InlineImageContext.Provider>
      </InlineRenameContext.Provider>,
    );
    expect(screen.getByText(/also in Links and files/).className).toContain("break-words");
  });
});

describe("paste routing for the description", () => {
  const ctx: PasteContext = { canAdd: true, demoMode: false, uploadsOff: false, inlineTargets: new Set(["description", "comment"]) };
  const content = { files: [new File(["x"], "a.png", { type: "image/png" })], url: null, text: "", richWithImages: false };
  it("leaves an image to the description editor, says why on the demo and when uploads are off", () => {
    expect(routePaste(content, "description", ctx)).toEqual({ type: "default" });
    expect(routePaste(content, "description", { ...ctx, demoMode: true }).type).toBe("notice");
    expect(routePaste(content, "description", { ...ctx, uploadsOff: true }).type).toBe("notice");
  });
});
