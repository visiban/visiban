/**
 * Paste and drop onto an open card (#2895): the routing table (cardPaste.ts),
 * the upload manager (useCardUploads) and its rows (CardUploadRows).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import type { CardAttachment } from "../types";
import { ToastContext } from "../contexts/useToast";
import type { ToastApi } from "../contexts/useToast";
import {
  STORAGE_FULL_COPY, TEXT_HINT_COPY, UPLOADS_OFF_COPY, VIEW_ONLY_COPY, dragFileCount, fieldName, formatMb, isFileDrag,
  filesToTake, limitFromRefusal, pasteTarget, readTransfer, routeDrop, routePaste, safePastedUrl, screenshotName, textOfHtml,
} from "../components/Card/cardPaste";
import type { PasteContext, TransferContent } from "../components/Card/cardPaste";
import { useCardUploads } from "../components/Card/useCardUploads";
import type { UploadHost } from "../components/Card/useCardUploads";
import CardUploadRows from "../components/Card/CardUploadRows";
import { DEMO_LINK_REASON, DEMO_UPLOAD_REASON } from "../constants/demoCopy";
import { REMOVE_UNDO_MS } from "../components/Card/linksAndFilesItems";

const png = (name = "image.png") => new File(["x"], name, { type: "image/png" });
const pdf = (name = "plan.pdf") => new File(["x"], name, { type: "application/pdf" });
const content = (over: Partial<TransferContent> = {}): TransferContent => ({ files: [], url: null, text: "", richWithImages: false, ...over });
const ctx = (over: Partial<PasteContext> = {}): PasteContext => ({ canAdd: true, demoMode: false, uploadsOff: false, ...over });

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe("safePastedUrl: http and https only, never fetched", () => {
  it.each([
    ["https://example.com/a", "https://example.com/a"],
    ["  http://example.com  ", "http://example.com"],
    ["javascript:alert(1)", null],
    ["data:text/html,hi", null],
    ["mailto:a@example.com", null],
    ["file:///etc/passwd", null],
    ["https://a.com and more", null],
    ["not a link", null],
    ["", null],
  ])("%s", (raw, expected) => expect(safePastedUrl(raw)).toBe(expected));
});

describe("readTransfer and drag helpers", () => {
  const dt = (over: Record<string, unknown>) => ({ files: [], items: [], types: [], getData: () => "", ...over }) as unknown as DataTransfer;
  it("reads files, a safe link, text and rich HTML with images", () => {
    expect(readTransfer(null)).toEqual(content());
    expect(readTransfer(dt({ files: [png()] })).files).toHaveLength(1);
    expect(readTransfer(dt({ getData: (t: string) => (t === "text/plain" ? "https://x.io" : "") })).url).toBe("https://x.io");
    expect(readTransfer(dt({ getData: (t: string) => (t === "text/html" ? '<p><img src="a"></p>' : "") })).richWithImages).toBe(true);
    // A file wins over its text: never both a link and an upload.
    expect(readTransfer(dt({ files: [png()], getData: (t: string) => (t === "text/plain" ? "https://x.io" : "") })).url).toBeNull();
  });
  it("counts the files of a drag and tells a file drag from a text drag", () => {
    expect(dragFileCount(null)).toBe(0);
    expect(dragFileCount(dt({ items: [{ kind: "file" }, { kind: "file" }, { kind: "string" }] }))).toBe(2);
    expect(dragFileCount(dt({ types: ["Files"] }))).toBe(1);
    expect(isFileDrag(dt({ types: ["Files"] }))).toBe(true);
    expect(isFileDrag(dt({ types: ["text/plain"] }))).toBe(false);
    expect(isFileDrag(null)).toBe(false);
  });
});

describe("pasteTarget and fieldName", () => {
  it("finds the inline targets, plain fields and the sheet", () => {
    document.body.innerHTML = `
      <div data-paste-target="description"><textarea id="d"></textarea></div>
      <div data-paste-target="comment"><textarea id="c"></textarea></div>
      <label for="t">Title</label><input id="t" />
      <input id="cb" type="checkbox" /><button id="b">b</button><div id="e" contenteditable="true"></div>
      <select id="s" aria-label="Priority"></select>`;
    const el = (id: string) => document.getElementById(id);
    expect(pasteTarget(el("d"))).toBe("description");
    expect(pasteTarget(el("c"))).toBe("comment");
    expect(pasteTarget(el("t"))).toBe("field");
    expect(pasteTarget(el("s"))).toBe("field");
    expect(pasteTarget(el("cb"))).toBe("sheet");
    expect(pasteTarget(el("b"))).toBe("sheet");
    expect(pasteTarget(null)).toBe("sheet");
    expect(fieldName(el("t"))).toBe("Title");
    expect(fieldName(el("s"))).toBe("Priority");
    expect(fieldName(el("b"))).toBe("this field");
    expect(fieldName(null)).toBe("this field");
    document.body.innerHTML = "";
  });
});

describe("routePaste: paste goes where the cursor is (#2895 table)", () => {
  it("image with nothing focused: upload with the name step; several files skip it", () => {
    expect(routePaste(content({ files: [png()] }), "sheet", ctx())).toEqual({ type: "upload", files: [expect.any(File)], nameStep: true });
    expect(routePaste(content({ files: [pdf()] }), "sheet", ctx())).toMatchObject({ type: "upload", nameStep: false });
    expect(routePaste(content({ files: [png(), pdf()] }), "sheet", ctx())).toMatchObject({ type: "upload", nameStep: false });
  });
  it("image in a plain field: offered, not inserted", () => {
    expect(routePaste(content({ files: [png()] }), "field", ctx(), "Title")).toMatchObject({ type: "offer", field: "Title" });
  });
  it("description and comment behave as today until #2896", () => {
    for (const t of ["description", "comment"] as const) {
      expect(routePaste(content({ files: [png()] }), t, ctx())).toEqual({ type: "default" });
      expect(routePaste(content({ url: "https://x.io", text: "https://x.io" }), t, ctx())).toEqual({ type: "default" });
      expect(routePaste(content({ text: "hi" }), t, ctx())).toEqual({ type: "default" });
    }
  });
  it("URL: Add link on the sheet, plain text in a field", () => {
    expect(routePaste(content({ url: "https://x.io", text: "https://x.io" }), "sheet", ctx())).toEqual({ type: "add-link", url: "https://x.io" });
    expect(routePaste(content({ url: "https://x.io", text: "https://x.io" }), "field", ctx())).toEqual({ type: "default" });
  });
  it("plain text on the sheet: the hint; rich text with images: nothing", () => {
    expect(routePaste(content({ text: "hello" }), "sheet", ctx())).toEqual({ type: "notice", variant: "info", message: TEXT_HINT_COPY });
    expect(routePaste(content({ text: "hi", richWithImages: true }), "sheet", ctx())).toEqual({ type: "none" });
    expect(routePaste(content(), "sheet", ctx())).toEqual({ type: "none" });
  });
  it("view only: nothing added; a file says why", () => {
    const viewer = ctx({ canAdd: false });
    expect(routePaste(content({ files: [png()] }), "sheet", viewer)).toEqual({ type: "notice", variant: "blocked", message: VIEW_ONLY_COPY });
    expect(routePaste(content({ url: "https://x.io" }), "sheet", viewer)).toEqual({ type: "none" });
    expect(routePaste(content({ text: "hi" }), "sheet", viewer)).toEqual({ type: "none" });
  });
  it("uploads off: a file says so; a link still opens Add link", () => {
    const off = ctx({ uploadsOff: true });
    expect(routePaste(content({ files: [png()] }), "sheet", off)).toEqual({ type: "notice", variant: "blocked", message: UPLOADS_OFF_COPY });
    expect(routePaste(content({ files: [png()] }), "field", off)).toMatchObject({ type: "notice", message: UPLOADS_OFF_COPY });
    expect(routePaste(content({ url: "https://x.io" }), "sheet", off)).toMatchObject({ type: "add-link" });
  });
  it("demo: no upload and no Add link, the demo reasons instead; text in a field as normal", () => {
    const demo = ctx({ demoMode: true, canAdd: false });
    expect(routePaste(content({ files: [png()] }), "sheet", demo)).toEqual({ type: "notice", variant: "blocked", message: DEMO_UPLOAD_REASON });
    expect(routePaste(content({ files: [png()] }), "comment", demo)).toMatchObject({ message: DEMO_UPLOAD_REASON });
    expect(routePaste(content({ url: "https://x.io" }), "sheet", demo)).toEqual({ type: "notice", variant: "blocked", message: DEMO_LINK_REASON });
    expect(routePaste(content({ text: "hi" }), "field", demo)).toEqual({ type: "default" });
    expect(routePaste(content({ text: "hi" }), "sheet", demo)).toEqual({ type: "none" });
  });
  it("routeDrop: uploads without the name step, or says why", () => {
    expect(routeDrop([], ctx())).toEqual({ type: "none" });
    expect(routeDrop([png()], ctx())).toMatchObject({ type: "upload", nameStep: false });
    expect(routeDrop([png()], ctx({ demoMode: true }))).toMatchObject({ message: DEMO_UPLOAD_REASON });
    expect(routeDrop([png()], ctx({ canAdd: false }))).toMatchObject({ message: VIEW_ONLY_COPY });
    expect(routeDrop([png()], ctx({ uploadsOff: true }))).toMatchObject({ message: UPLOADS_OFF_COPY });
  });
});

describe("formatting helpers", () => {
  it("formats MB like the server and reads its limit from the refusal", () => {
    expect(formatMb(4.2 * 1024 * 1024)).toBe("4.2");
    expect(formatMb(12 * 1024 * 1024)).toBe("12");
    expect(formatMb(480 * 1024 * 1024)).toBe("480");
    expect(limitFromRefusal("File too large. Maximum size is 10 MB.")).toBe("10 MB");
    expect(limitFromRefusal("File type not allowed.")).toBeNull();
    expect(limitFromRefusal(undefined)).toBeNull();
    expect(screenshotName("Dec 5, 10:42")).toBe("Screenshot Dec 5, 10:42");
  });
});

// ── Upload manager and rows ─────────────────────────────────────────────────

const stored = (id: number, over: Partial<CardAttachment> = {}) => ({ id, filename: "f", title: null, description: "", ...over }) as CardAttachment;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function Harness({ host, files, nameStep, onAddAsLink }: { host: UploadHost; files: File[]; nameStep?: boolean; onAddAsLink: () => void }) {
  const uploads = useCardUploads(host);
  return (
    <>
      <button type="button" onClick={() => uploads.start(files, { nameStep })}>go</button>
      <CardUploadRows uploads={uploads} onAddAsLink={onAddAsLink} />
      <p data-testid="announce" data-text={uploads.announcement} />
    </>
  );
}

function setup(upload: UploadHost["upload"], files: File[] = [pdf()], nameStep = false) {
  const toast: ToastApi = { notify: vi.fn().mockReturnValue(1), dismiss: vi.fn() };
  const host: UploadHost = {
    cardId: 3, upload, rename: vi.fn().mockResolvedValue(undefined), remove: vi.fn().mockResolvedValue(undefined),
    defaultName: () => "Screenshot Dec 5, 10:42",
  };
  const onAddAsLink = vi.fn();
  render(<ToastContext.Provider value={toast}><Harness host={host} files={files} nameStep={nameStep} onAddAsLink={onAddAsLink} /></ToastContext.Provider>);
  fireEvent.click(screen.getByText("go"));
  return { host, toast, onAddAsLink };
}

describe("useCardUploads + CardUploadRows (#2895 upload states)", () => {
  it("uploading: progress, MB line, Cancel aborts and removes the row", async () => {
    const upload = vi.fn((_f: File, _d: unknown, o: { onProgress?: (l: number, t: number) => void; signal?: AbortSignal }) => new Promise<CardAttachment>((_res, rej) => {
      o.onProgress?.(4.2 * 1024 * 1024, 12 * 1024 * 1024);
      o.signal?.addEventListener("abort", () => rej({ code: "ERR_CANCELED", name: "CanceledError" }));
    }));
    setup(upload as unknown as UploadHost["upload"]);
    expect(await screen.findByText("Uploading · 4.2 of 12 MB")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Uploading plan.pdf" })).toHaveAttribute("aria-valuenow", "35");
    expect(upload).toHaveBeenCalledWith(expect.any(File), { title: "plan.pdf" }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel upload of plan.pdf" }));
    await waitFor(() => expect(screen.queryByTestId("links-upload-row")).not.toBeInTheDocument());
    expect(screen.getByTestId("announce")).toHaveAttribute("data-text", "Upload of plan.pdf canceled.");
  });

  it("failed: connection lost at N% with Retry, which uploads again and offers Undo", async () => {
    const upload = vi.fn()
      .mockImplementationOnce((_f, _d, o) => { o.onProgress(80, 100); return Promise.reject(new Error("Network Error")); })
      .mockResolvedValueOnce(stored(11));
    const { toast } = setup(upload);
    expect(await screen.findByText("Upload failed: connection lost at 80%")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("links-add-undo-row")).toHaveTextContent("Added plan.pdf");
    expect(upload).toHaveBeenCalledTimes(2);
    expect(toast.notify).toHaveBeenCalledWith(expect.objectContaining({
      key: "links-add:3", title: "Added plan.pdf", announce: false, durationMs: REMOVE_UNDO_MS,
      action: expect.objectContaining({ label: "Undo", undo: true }),
    }));
  });

  it.each([
    [{ response: { status: 400, data: { detail: "File too large. Maximum size is 10 MB." } } }, "big.mov is 480 MB. The limit is 10 MB."],
    [{ response: { status: 413, data: "" } }, "big.mov is 480 MB. That is over this site's upload limit."],
  ])("too large: the size and the server's limit, with Add as link", async (err, text) => {
    const file = new File(["x"], "big.mov", { type: "video/quicktime" });
    Object.defineProperty(file, "size", { value: 480 * 1024 * 1024 });
    const { onAddAsLink } = setup(vi.fn().mockRejectedValue(err), [file]);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add as link" }));
    expect(onAddAsLink).toHaveBeenCalled();
    expect(screen.queryByTestId("links-upload-row")).not.toBeInTheDocument();
  });

  it.each([
    [{ response: { status: 400, data: { code: "board_storage_quota_exceeded", detail: "x" } } }, STORAGE_FULL_COPY, false],
    [{ response: { status: 400, data: { code: "instance_storage_quota_exceeded" } } }, STORAGE_FULL_COPY, false],
    [{ response: { status: 400, data: { detail: "File type not allowed." } } }, "File type not allowed.", false],
    [{ response: { status: 400, data: {} } }, "Could not upload attachment.", false],
    [{ response: { status: 429, data: {} } }, "Upload failed: too many uploads. Wait a while, then retry.", true],
    [{ response: { status: 502, data: {} } }, "Upload failed: the server had a problem.", true],
  ])("refusals say why: %#", async (err, text, retry) => {
    setup(vi.fn().mockRejectedValue(err));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(!!screen.queryByRole("button", { name: "Retry" })).toBe(retry);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss plan.pdf" }));
    expect(screen.queryByTestId("links-upload-row")).not.toBeInTheDocument();
  });

  it("several files go up one after another; one Undo all DELETEs every one at once", async () => {
    const first = deferred<CardAttachment>();
    const upload = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValueOnce(stored(22));
    const { host, toast } = setup(upload, [pdf("a.pdf"), pdf("b.pdf")]);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Waiting to upload")).toBeInTheDocument();
    await act(async () => { first.resolve(stored(21)); });
    expect(await screen.findByText("Added 2 files")).toBeInTheDocument();
    expect(toast.notify).toHaveBeenCalledTimes(1);
    expect(toast.notify).toHaveBeenLastCalledWith(expect.objectContaining({ title: "Added 2 files", action: expect.objectContaining({ label: "Undo all" }) }));
    fireEvent.click(screen.getByRole("button", { name: "Undo all" }));
    expect(host.remove).toHaveBeenCalledWith(21);
    expect(host.remove).toHaveBeenCalledWith(22);
    expect(toast.dismiss).toHaveBeenCalledWith("links-add:3");
    await waitFor(() => expect(screen.getByTestId("announce")).toHaveAttribute("data-text", "Removed 2 files."));
    expect(screen.queryByTestId("links-add-undo-row")).not.toBeInTheDocument();
  });

  it("a queued file can be canceled before it starts", async () => {
    const first = deferred<CardAttachment>();
    const upload = vi.fn().mockReturnValueOnce(first.promise);
    setup(upload, [pdf("a.pdf"), pdf("b.pdf")]);
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Cancel upload of b.pdf" }));
    await act(async () => { first.resolve(stored(21)); });
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("the Undo row closes when the 12 s window ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup(vi.fn().mockResolvedValue(stored(5)));
    expect(await screen.findByTestId("links-add-undo-row")).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(REMOVE_UNDO_MS + 10); });
    expect(screen.queryByTestId("links-add-undo-row")).not.toBeInTheDocument();
  });

  it("a failed Undo says to remove the file from the list", async () => {
    const { host, toast } = setup(vi.fn().mockResolvedValue(stored(5)));
    vi.mocked(host.remove).mockRejectedValueOnce(new Error("x"));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(toast.notify).toHaveBeenLastCalledWith(expect.objectContaining({ variant: "danger", title: "Could not remove plan.pdf. Remove it from the list." })));
  });
});

// ── Batch bookkeeping (#2895 fix round) ─────────────────────────────────────

function MultiHarness({ host, a, b }: { host: UploadHost; a: File[]; b: File[] }) {
  const uploads = useCardUploads(host);
  return (
    <>
      <button type="button" onClick={() => uploads.start(a)}>go A</button>
      <button type="button" onClick={() => uploads.start(b)}>go B</button>
      <CardUploadRows uploads={uploads} onAddAsLink={() => {}} />
      <p data-testid="announce" data-text={uploads.announcement} />
    </>
  );
}

function multi(upload: UploadHost["upload"], a: File[], b: File[] = []) {
  const toast: ToastApi = { notify: vi.fn().mockReturnValue(1), dismiss: vi.fn() };
  const host: UploadHost = {
    cardId: 3, upload, rename: vi.fn().mockResolvedValue(undefined), remove: vi.fn().mockResolvedValue(undefined),
    defaultName: () => "Screenshot Dec 5, 10:42",
  };
  const view = render(<ToastContext.Provider value={toast}><MultiHarness host={host} a={a} b={b} /></ToastContext.Provider>);
  return { host, toast, ...view };
}

/** Every title the Undo toast was offered with, in order. */
const toastTitles = (toast: ToastApi) => (toast.notify as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0].title);

describe("batch bookkeeping: one toast and one announcement per action", () => {
  it("a 3-file drop gives one toast and one announcement, not one per file", async () => {
    const upload = vi.fn().mockResolvedValueOnce(stored(1)).mockResolvedValueOnce(stored(2)).mockResolvedValueOnce(stored(3));
    const { toast } = multi(upload, [pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf")]);
    fireEvent.click(screen.getByText("go A"));
    await waitFor(() => expect(screen.getByTestId("announce")).toHaveAttribute("data-text", "Added 3 files."));
    expect(toastTitles(toast)).toEqual(["Added 3 files"]);
    expect(screen.queryByText("Added 1 files")).not.toBeInTheDocument();
  });

  it("a single file uses its name (singular), and a partly failed batch counts what was stored", async () => {
    const upload = vi.fn().mockResolvedValueOnce(stored(1)).mockRejectedValueOnce({ response: { status: 502, data: {} } });
    const { toast } = multi(upload, [pdf("a.pdf"), pdf("b.pdf")]);
    fireEvent.click(screen.getByText("go A"));
    await waitFor(() => expect(toastTitles(toast)).toEqual(["Added a.pdf"]));
  });

  it("Undo all cancels files still queued or uploading and never DELETEs a resurrected id", async () => {
    const first = deferred<CardAttachment>();
    const second = deferred<CardAttachment>();
    const upload = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValue(stored(99));
    const { host, toast } = multi(upload, [pdf("a.pdf"), pdf("b.pdf")], [pdf("c.pdf")]);
    fireEvent.click(screen.getByText("go A"));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    await act(async () => { first.resolve(stored(21)); });
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    // Batch A is not settled (b.pdf in flight), so no Undo is offered yet.
    expect(toast.notify).not.toHaveBeenCalled();
    await act(async () => { second.resolve(stored(22)); });
    await screen.findByRole("button", { name: "Undo all" });
    expect(toastTitles(toast)).toEqual(["Added 2 files"]);
    fireEvent.click(screen.getByRole("button", { name: "Undo all" }));
    await waitFor(() => expect(host.remove).toHaveBeenCalledTimes(2));
    expect(host.remove).toHaveBeenCalledWith(21);
    expect(host.remove).toHaveBeenCalledWith(22);
    // A second Undo is a no-op: nothing is DELETEd twice.
    expect(screen.queryByRole("button", { name: "Undo all" })).not.toBeInTheDocument();
    expect(host.remove).toHaveBeenCalledTimes(2);
  });

  it("Undo of an earlier batch leaves a later batch's queue alone", async () => {
    // Batch A settles; batch B is queued behind a slow file. Undoing A removes A's ids only.
    const slow = deferred<CardAttachment>();
    const upload = vi.fn().mockResolvedValueOnce(stored(31)).mockReturnValueOnce(slow.promise);
    const { host } = multi(upload, [pdf("a.pdf")], [pdf("c.pdf"), pdf("d.pdf")]);
    fireEvent.click(screen.getByText("go A"));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(host.remove).toHaveBeenCalledWith(31);
    fireEvent.click(screen.getByText("go B"));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    expect(host.remove).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Waiting to upload")).toBeInTheDocument();
  });

  it("overlapping batches: a late file joins its own batch, not the newer one", async () => {
    const aFile = deferred<CardAttachment>();
    const upload = vi.fn().mockReturnValueOnce(aFile.promise).mockResolvedValueOnce(stored(42)).mockResolvedValueOnce(stored(43));
    const { host, toast } = multi(upload, [pdf("a.pdf")], [pdf("b.pdf"), pdf("c.pdf")]);
    fireEvent.click(screen.getByText("go A"));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByText("go B"));
    await act(async () => { aFile.resolve(stored(41)); });
    await waitFor(() => expect(toastTitles(toast)).toEqual(["Added a.pdf", "Added 2 files"]));
    fireEvent.click(await screen.findByRole("button", { name: "Undo all" }));
    await waitFor(() => expect(host.remove).toHaveBeenCalledTimes(2));
    expect(host.remove).toHaveBeenCalledWith(42);
    expect(host.remove).toHaveBeenCalledWith(43);
    expect(host.remove).not.toHaveBeenCalledWith(41);
  });
});

describe("leaving the card", () => {
  it("unmount mid-queue: no further upload starts and no toast is offered", async () => {
    const first = deferred<CardAttachment>();
    const upload = vi.fn((_f: File, _d: unknown, o: { signal?: AbortSignal }) => {
      o.signal?.addEventListener("abort", () => first.reject({ code: "ERR_CANCELED", name: "CanceledError" }));
      return first.promise;
    });
    const { toast, unmount } = multi(upload as unknown as UploadHost["upload"], [pdf("a.pdf"), pdf("b.pdf"), pdf("c.pdf")]);
    fireEvent.click(screen.getByText("go A"));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    unmount();
    await act(async () => { await Promise.resolve(); });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(toast.notify).not.toHaveBeenCalled();
  });
});

describe("name-step rename failure", () => {
  it("keeps the default name, shows an error toast and does not announce success", async () => {
    const toast: ToastApi = { notify: vi.fn().mockReturnValue(1), dismiss: vi.fn() };
    const host: UploadHost = {
      cardId: 3, upload: vi.fn().mockResolvedValue(stored(9)), rename: vi.fn().mockRejectedValue(new Error("boom")),
      remove: vi.fn().mockResolvedValue(undefined), defaultName: () => "Screenshot Dec 5, 10:42",
    };
    render(<ToastContext.Provider value={toast}><Harness host={host} files={[png()]} nameStep onAddAsLink={() => {}} /></ToastContext.Provider>);
    fireEvent.click(screen.getByText("go"));
    expect(await screen.findByText("Uploaded")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Login bug" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toast.notify).toHaveBeenCalledWith(expect.objectContaining({
      variant: "danger", title: "Could not rename Login bug. It keeps its default name.",
    })));
    expect(screen.getByTestId("announce")).not.toHaveAttribute("data-text", "Named Login bug.");
  });
});

describe("screenshot name step", () => {
  it("default name selected, announced; Save before the upload ends applies once it is stored", async () => {
    const pending = deferred<CardAttachment>();
    const { host } = setup(vi.fn().mockReturnValue(pending.promise), [png()], true);
    const name = await screen.findByLabelText("Name");
    expect(name).toHaveValue("Screenshot Dec 5, 10:42");
    expect(name).toHaveFocus();
    expect(screen.getByTestId("announce")).toHaveAttribute("data-text", "Image pasted. Name it, or press Escape to keep the default.");
    expect(screen.getByText("Uploading 0%")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("What should people notice?")).toBeInTheDocument();
    fireEvent.change(name, { target: { value: "Login bug" } });
    fireEvent.change(screen.getByLabelText(/Describe/), { target: { value: "The red banner" } });
    fireEvent.submit(name.closest("form")!);
    expect(screen.queryByTestId("paste-name-step")).not.toBeInTheDocument();
    await act(async () => { pending.resolve(stored(9)); });
    expect(host.rename).toHaveBeenCalledWith(9, { title: "Login bug", description: "The red banner" });
    expect(await screen.findByText("Added Login bug")).toBeInTheDocument();
  });

  it("Save after the upload ends renames the stored file", async () => {
    const { host } = setup(vi.fn().mockResolvedValue(stored(9)), [png()], true);
    expect(await screen.findByText("Uploaded")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Login bug" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(host.rename).toHaveBeenCalledWith(9, { title: "Login bug" });
    expect(screen.queryByTestId("paste-name-step")).not.toBeInTheDocument();
  });

  it("Escape and Skip keep the default name; Escape does not reach the sheet", async () => {
    const { host } = setup(vi.fn().mockResolvedValue(stored(9)), [png()], true);
    const sheetEscape = vi.fn();
    document.addEventListener("keydown", sheetEscape);
    fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "typed" } });
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("paste-name-step")).not.toBeInTheDocument());
    expect(host.rename).not.toHaveBeenCalled();
    document.removeEventListener("keydown", sheetEscape);
  });

  it("Skip and blur outside the group keep the default name", async () => {
    const { host } = setup(vi.fn().mockResolvedValue(stored(9)), [png()], true);
    fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
    expect(screen.queryByTestId("paste-name-step")).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("go"));
    const name = await screen.findByLabelText("Name");
    fireEvent.blur(name, { relatedTarget: screen.getByLabelText(/Describe/) });
    expect(screen.getByTestId("paste-name-step")).toBeInTheDocument();
    fireEvent.blur(name, { relatedTarget: screen.getByText("go") });
    expect(screen.queryByTestId("paste-name-step")).not.toBeInTheDocument();
    expect(host.rename).not.toHaveBeenCalled();
  });
});

describe("focus never falls to the page (#2895 ux-review)", () => {
  it("Skip, Undo and Dismiss call home with the right preference", async () => {
    const home = vi.fn();
    function H({ upload, files, nameStep }: { upload: UploadHost["upload"]; files: File[]; nameStep?: boolean }) {
      const uploads = useCardUploads({ cardId: 3, upload, rename: vi.fn().mockResolvedValue(undefined), remove: vi.fn().mockResolvedValue(undefined), defaultName: () => "Shot" });
      return <><button type="button" onClick={() => uploads.start(files, { nameStep })}>go</button><CardUploadRows uploads={uploads} onAddAsLink={vi.fn()} home={home} /></>;
    }
    const { unmount } = render(<H upload={vi.fn().mockResolvedValue(stored(4))} files={[png()]} nameStep />);
    fireEvent.click(screen.getByText("go"));
    fireEvent.click(await screen.findByRole("button", { name: "Skip" }));
    expect(home).toHaveBeenLastCalledWith();
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(home).toHaveBeenLastCalledWith("add");
    unmount();
    render(<H upload={vi.fn().mockRejectedValue({ response: { status: 400, data: { detail: "No." } } })} files={[pdf()]} />);
    fireEvent.click(screen.getByText("go"));
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss plan.pdf" }));
    expect(home).toHaveBeenCalledTimes(3);
  });
});

// #3661: one rule for every paste and drop target. A file beside text of its own is the source's
// picture of that text, and taking it dropped the words.
describe("filesToTake: text wins over a file beside it (#3661)", () => {
  const shot = () => new File(["x"], "a b.png", { type: "image/png" });
  const transfer = (data: Record<string, string>, files: File[]) =>
    ({ files, items: [], types: Object.keys(data), getData: (t: string) => data[t] ?? "" }) as unknown as DataTransfer;
  const SHEET = "<style>td{color:red}</style><table><tr><td>Env</td><td>Owner</td></tr></table>";

  it.each<[string, Record<string, string>, boolean]>([
    ["a file alone", {}, true],
    ["a copied image: HTML that holds only the image", { "text/html": '<meta charset="utf-8"><img src="https://x.example/a.png" alt="Chart of sales">' }, true],
    ["a copied image with its address as the plain text", { "text/html": '<a href="https://x.example"><img src="https://x.example/a.png"></a>', "text/plain": "https://x.example/a.png" }, true],
    ["a copied image with only its address", { "text/plain": "https://x.example/a.png" }, true],
    ["a copied file and its name", { "text/plain": "a b.png" }, true],
    ["a copied file and its path", { "text/plain": "/home/ana/a b.png\r\n" }, true],
    ["a copied file and its encoded address", { "text/plain": "file:///home/ana/a%20b.png" }, true],
    ["a copied file on Windows", { "text/plain": "C:\\Users\\ana\\a b.png" }, true],
    ["HTML that only names the file", { "text/html": "<a href='file:///a%20b.png'>a b.png</a>" }, true],
    ["spreadsheet cells: tabs, a table and a picture of it", { "text/plain": "Env\tOwner", "text/html": SHEET }, false],
    ["one spreadsheet cell", { "text/plain": "only", "text/html": "<table><tr><td>only</td></tr></table>" }, false],
    ["a paragraph and a picture", { "text/plain": "Hello there", "text/html": "<p>Hello there</p>" }, false],
    ["HTML text with no plain twin", { "text/html": "<p>Hello there</p>" }, false],
    ["an image with a caption", { "text/html": '<figure><img src="https://x.example/a.png"><figcaption>Sales</figcaption></figure>' }, false],
    ["plain text that is not the file's name", { "text/plain": "Hello there" }, false],
    ["the file's name and a line of text", { "text/plain": "a b.png\nHello there" }, false],
    // #3752: a web address copied as a cell or a paragraph is text, not where the picture came from.
    ["one spreadsheet cell holding a web address", { "text/plain": "https://x.example/page", "text/html": "<table><tr><td>https://x.example/page</td></tr></table>" }, false],
    ["a cell holding an address that ends in the file's name", { "text/html": "<table><tr><td>https://x.example/a%20b.png</td></tr></table>" }, false],
    ["a paragraph that is a web address", { "text/plain": "https://x.example", "text/html": "<p>https://x.example</p>" }, false],
    ["a column of address cells", { "text/html": "<table><tr><td>https://a.example</td></tr><tr><td>https://b.example</td></tr></table>" }, false],
    ["a row of address cells", { "text/html": "<table><tr><td>https://a.example</td><td>https://b.example</td></tr></table>" }, false],
    ["a row ending in an address that ends in the file's name", { "text/html": "<table><tr><td>Logo</td><td>https://x.example/a%20b.png</td></tr></table>" }, false],
    ["a wrapped paragraph ending in such an address", { "text/html": "<p>The logo is at\r\nhttps://x.example/a%20b.png</p>" }, false],
    ["a sentence ending in such an address", { "text/html": "<p>see https://x.example/a%20b.png</p>" }, false],
    ["a cell holding a path that ends in the file's name", { "text/html": "<table><tr><td>assets/a b.png</td></tr></table>" }, false],
    ["a paragraph holding a www. address that ends in the file's name", { "text/html": "<p>www.x.example/a%20b.png</p>" }, false],
    ["HTML whose words are a data address", { "text/html": '<a href="x">data:image/png;base64,AAAA</a>' }, true],
    ["HTML whose words are a blob address", { "text/html": "<p>blob:https://x.example/1</p>" }, true],
  ])("%s", (_name, data, taken) => {
    expect(filesToTake(transfer(data, [shot()]))).toHaveLength(taken ? 1 : 0);
    expect(readTransfer(transfer(data, [shot()])).files).toHaveLength(taken ? 1 : 0);
  });

  // #3752: the two sides need not be composed the same way.
  it.each<[string, string, string]>([
    ["a decomposed file name", "Caf\u0065\u0301.png", "Caf\u00e9.png"],
    ["a decomposed clipboard", "Caf\u00e9.png", "/home/ana/Caf\u0065\u0301.png"],
  ])("takes a copied file with %s", (_name, fileName, text) => {
    expect(filesToTake(transfer({ "text/plain": text }, [new File(["x"], fileName)]))).toHaveLength(1);
  });

  // #3752: the words of HTML have their runs of spaces collapsed, so the name is compared the same way.
  it("takes a file with two spaces in its name when the HTML names it", () => {
    const data = { "text/html": "<a href='file:///a'>a  b.png</a>" };
    expect(filesToTake(transfer(data, [new File(["x"], "a  b.png")]))).toHaveLength(1);
  });

  // #3752: what the Markdown field is given when the clipboard has HTML and no plain text.
  it.each<[string, string, string]>([
    ["paragraphs", "<p>First line</p><p>Second line</p>", "First line\nSecond line"],
    ["indented source", "<div>\n  <p>First\n  line</p>\n  <ul>\n    <li>one</li>\n    <li>two</li>\n  </ul>\n</div>", "First line\none\ntwo"],
    ["line breaks, one blank line", "a <br> b<br><br>c", "a\nb\n\nc"],
    ["cells and rows", "<table>\n <tr>\n  <th>Env</th>\n  <th>Owner</th>\n </tr>\n <tr>\n  <td><p>prod</p></td>\n  <td><p>ana</p></td>\n </tr>\n</table>", "Env\tOwner\nprod\tana"],
    ["an empty first cell", "<table><tr><td>a</td></tr><tr><td></td><td>b</td></tr></table>", "a\n\tb"],
    ["preformatted text", "<pre>if x:\n    y</pre>", "if x:\n    y"],
    ["preformatted text beside a line break", "<pre>if x:<br>    y</pre>", "if x:\n    y"],
    ["an indented first preformatted line", "<pre>    x = 1\n    y = 2</pre>", "    x = 1\n    y = 2"],
    ["inline elements and a comment", "<!--StartFragment--><b>bold</b> and <i>not</i>", "bold and not"],
    ["only an image", '<p> <img src="a.png" alt="s"> </p>', ""],
  ])("reads the words of HTML: %s", (_name, html, text) => {
    expect(textOfHtml(html)).toBe(text);
  });

  it("takes nothing from nothing, and every file when none is beside text", () => {
    expect(filesToTake(null)).toEqual([]);
    expect(filesToTake(transfer({ "text/plain": "Hello" }, []))).toEqual([]);
    expect(filesToTake(transfer({ "text/plain": "a b.png\nnotes.pdf" }, [shot(), new File(["x"], "notes.pdf")]))).toHaveLength(2);
  });

  it("pastes spreadsheet cells into a plain field as text, where the picture used to block them", () => {
    const cells = readTransfer(transfer({ "text/plain": "Env\tOwner", "text/html": SHEET }, [shot()]));
    const ctx: PasteContext = { canAdd: true, demoMode: false, uploadsOff: false };
    expect(routePaste(cells, "field", ctx, "Title")).toEqual({ type: "default" });
    // The Markdown field with uploads off, and the demo: the text is no longer refused for the file.
    expect(routePaste(cells, "description", { ...ctx, uploadsOff: true, inlineTargets: new Set(["description"]) })).toEqual({ type: "default" });
    expect(routePaste(cells, "comment", { ...ctx, demoMode: true })).toEqual({ type: "default" });
  });
});
