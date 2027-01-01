import { describe, it, expect, vi, afterEach } from "vitest";
import { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";
import { render, screen, waitFor, act, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RichTextEditor from "../components/Card/RichTextEditor";
import { descriptionDraftBlocks, descriptionDraftUnsaved } from "../components/Card/descriptionDraftGuard";
import { fieldSaveFailureReason } from "../utils/fieldSaveFailure";
import type { CardAttachment } from "../types";

// #3662: the description editor closes only on a confirmed save; its text survives a failed save, a
// session that ended and a role change.
const KEY = "visiban:description-draft:user-1:card-7";
const kept = () => (sessionStorage.getItem(KEY) === null ? null : (JSON.parse(sessionStorage.getItem(KEY)!) as { draft: string }).draft);
const refused = (status: number) =>
  new AxiosError("no", "ERR", undefined, undefined, { status, data: {}, statusText: "", headers: {}, config: { headers: new AxiosHeaders() } } as AxiosResponse);
const box = () => document.querySelector<HTMLElement>(".tiptap");

type Props = React.ComponentProps<typeof RichTextEditor>;
const element = (props: Partial<Props> & Pick<Props, "onSave">) => (
  <RichTextEditor value="old" showActions draftKey="user-1:card-7" describeSaveError={(e) => `Couldn't save the description. ${fieldSaveFailureReason(e)}`} {...props} />
);
async function typed(props: Partial<Props> & Pick<Props, "onSave">, text = " new") {
  const user = userEvent.setup();
  const view = render(element(props));
  await user.click(screen.getByTitle("Edit description"));
  await waitFor(() => expect(box()).toHaveFocus());
  await user.keyboard(text);
  return { user, ...view };
}
const press = (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(screen.getByRole("button", { name }));
/** An `onSave` whose promises settle by hand. */
function pendingSaves() {
  const settle: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
  const onSave = vi.fn<(md: string) => Promise<void>>(() => new Promise((resolve, reject) => { settle.push({ resolve, reject }); }));
  return { onSave, settle };
}

afterEach(() => { cleanup(); sessionStorage.clear(); vi.restoreAllMocks(); });

describe("a description save that fails (#3662)", () => {
  it.each([
    ["a dropped connection", new AxiosError("Network Error", "ERR_NETWORK"), "Check your connection"],
    ["a 401", refused(401), "Please try again."],
    ["a 403", refused(403), "You don't have permission"],
    ["a 500", refused(500), "Something went wrong on the server"],
  ])("keeps the editor open with the text after %s, and Try again saves it", async (_name, error, reason) => {
    const onSave = vi.fn<(md: string) => Promise<void>>().mockRejectedValueOnce(error).mockResolvedValueOnce();
    const { user } = await typed({ onSave });
    const alert = screen.getByTestId("description-save-error");
    expect(alert).toBeEmptyDOMElement();
    await press(user, "Save");
    await waitFor(() => expect(alert).not.toBeEmptyDOMElement());
    expect(alert).toHaveTextContent(`Couldn't save the description. ${reason}`);
    expect(alert).toHaveTextContent("Your text is kept here.");
    expect(box()).toHaveTextContent("old new");
    expect(kept()).toBe("old new");
    await press(user, "Try again");
    await waitFor(() => expect(box()).toBeNull());
    expect(onSave.mock.calls).toEqual([["old new"], ["old new"]]);
    expect(kept()).toBeNull();
  });

  it("holds Save until the answer, sends one request, and keeps text typed meanwhile", async () => {
    const { onSave, settle } = pendingSaves();
    const { user, rerender } = await typed({ onSave });
    await press(user, "Save");
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Save" })).toHaveAttribute("aria-disabled", "true");
    await press(user, "Save");
    expect(onSave).toHaveBeenCalledOnce();
    await user.click(box()!);
    await user.keyboard("er");
    rerender(element({ onSave, value: "old new" }));
    await act(async () => settle[0].resolve());
    expect(box()).toHaveTextContent("old newer");
    expect(screen.queryByText(/changed elsewhere/)).toBeNull();
    expect(kept()).toBeNull();
    await press(user, "Save");
    expect(onSave).toHaveBeenLastCalledWith("old newer");
  });

  it("asks for the marked files again after a failed save (#3309)", async () => {
    const shot: CardAttachment = { id: 42, filename: "s.png", size: 1, url: "/s.png", uploaded_by: null, uploaded_at: "2026-12-01T00:00:00Z", source: "description" };
    const onSave = vi.fn<(md: string) => Promise<void>>().mockRejectedValueOnce(refused(500)).mockResolvedValueOnce();
    const onRemoveFiles = vi.fn();
    const { user } = await typed({ onSave, onRemoveFiles, value: "a ![s](attachment:42)", attachments: [shot] }, "{Backspace}");
    await press(user, "Remove file");
    await press(user, "Save");
    await screen.findByRole("button", { name: "Try again" });
    expect(onRemoveFiles).not.toHaveBeenCalled();
    await press(user, "Try again");
    await waitFor(() => expect(onRemoveFiles).toHaveBeenCalledWith([shot]));
  });

  it("keeps the Remove file answer with the draft when the card closes mid-save (#3309)", async () => {
    const shot: CardAttachment = { id: 42, filename: "s.png", size: 1, url: "/s.png", uploaded_by: null, uploaded_at: "2026-12-01T00:00:00Z", source: "description" };
    const { onSave } = pendingSaves();
    const { user, unmount } = await typed({ onSave, onRemoveFiles: vi.fn(), value: "a ![s](attachment:42)", attachments: [shot] }, "{Backspace}");
    await press(user, "Remove file");
    await press(user, "Save");
    const removal = () => (JSON.parse(sessionStorage.getItem(KEY)!) as { remove?: number[] }).remove;
    expect(removal()).toEqual([42]);
    unmount();
    expect(removal()).toEqual([42]);
  });

  it("a save that fails after its draft was discarded leaves the next edit alone", async () => {
    const { onSave, settle } = pendingSaves();
    const { user } = await typed({ onSave });
    await press(user, "Save");
    await user.click(box()!);
    await user.keyboard("er{Escape}");
    await press(user, "Discard");
    await user.click(screen.getByTitle("Edit description"));
    await act(async () => settle[0].reject(refused(500)));
    expect(screen.getByTestId("description-save-error")).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: "Save" })).not.toHaveAttribute("aria-disabled");
  });

  it("Cancel after a failure drops the draft and tells the card", async () => {
    const onDraftDropped = vi.fn();
    const { user } = await typed({ onSave: () => Promise.reject(refused(500)), onDraftDropped });
    await press(user, "Save");
    await screen.findByRole("button", { name: "Try again" });
    await press(user, "Cancel");
    expect(box()).toBeNull();
    expect(kept()).toBeNull();
    expect(onDraftDropped).toHaveBeenCalledOnce();
  });
});

describe("a description draft when the editor goes away (#3662)", () => {
  it("survives a session that ended on Save, and is restored on the next open", async () => {
    const { settle, onSave } = pendingSaves();
    const { user, unmount } = await typed({ onSave });
    await press(user, "Save");
    // The 401 signs the app out, which unmounts the board.
    unmount();
    await act(async () => settle[0].reject(refused(401)));
    expect(kept()).toBe("old new");
    render(element({ onSave }));
    expect(box()).toHaveTextContent("old new");
    expect(screen.getByTestId("description-draft-restored")).toBeInTheDocument();
  });

  it("closes without asking while its text is being saved, and is dropped once that lands", async () => {
    const { settle, onSave } = pendingSaves();
    const { user, unmount } = await typed({ onSave });
    expect(descriptionDraftUnsaved()).toBe(true);
    await press(user, "Save");
    expect(descriptionDraftBlocks(vi.fn())).toBe(false);
    unmount();
    expect(kept()).toBe("old new");
    await act(async () => settle[0].resolve());
    expect(kept()).toBeNull();
  });

  it("does not call the person's own late save a change made elsewhere", async () => {
    const { settle, onSave } = pendingSaves();
    const { user, unmount } = await typed({ onSave });
    await press(user, "Save");
    await user.click(box()!);
    await user.keyboard("er");
    unmount();
    await act(async () => settle[0].resolve());
    expect(kept()).toBe("old newer");
    const reopened = render(element({ onSave, value: "old new" }));
    expect(box()).toHaveTextContent("old newer");
    expect(screen.getByTestId("description-draft-restored")).toHaveTextContent(/^Unsaved changes restored$/);
    reopened.unmount();
    // Somebody else's later change is still reported.
    render(element({ onSave, value: "theirs" }));
    expect(screen.getByTestId("description-draft-restored")).toHaveTextContent("changed elsewhere");
  });

  it("nor its echo, when the reply to that save was lost", async () => {
    const { settle, onSave } = pendingSaves();
    const { user, unmount, rerender } = await typed({ onSave });
    await press(user, "Save");
    await act(async () => settle[0].reject(new AxiosError("Network Error", "ERR_NETWORK")));
    rerender(element({ onSave, value: "old new" }));
    await user.click(box()!);
    await user.keyboard("er");
    expect(box()).toHaveTextContent("old newer");
    unmount();
    render(element({ onSave, value: "old new" }));
    expect(box()).toHaveTextContent("old newer");
    expect(screen.getByTestId("description-draft-restored")).toHaveTextContent(/^Unsaved changes restored$/);
  });

  it("a card reopened before the answer has nothing unsaved once the text arrives", async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ v: 2, draft: "old new", base: "old" }));
    const { rerender } = render(element({ onSave: vi.fn() }));
    expect(descriptionDraftUnsaved()).toBe(true);
    rerender(element({ onSave: vi.fn(), value: "old new" }));
    expect(descriptionDraftUnsaved()).toBe(false);
    expect(screen.queryByTestId("description-draft-restored")).toBeNull();
  });
});

describe("a role change while a description is edited (#3662)", () => {
  it("keeps the typed text read-only, copies it, and sends nothing", async () => {
    const onSave = vi.fn();
    const { user, rerender } = await typed({ onSave });
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
    rerender(element({ onSave, readOnly: true, showActions: false }));
    expect(box()).toHaveTextContent("old new");
    expect(box()).toHaveAttribute("contenteditable", "false");
    expect(screen.getByTestId("description-locked")).toHaveTextContent("You can no longer edit this description.");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Bold (Ctrl+B)" })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy text" })).toHaveFocus();
    await press(user, "Copy text");
    expect(writeText).toHaveBeenCalledWith("old new");
    expect(await screen.findByText("Copied")).toBeInTheDocument();
    await press(user, "Copy text");
    expect(await screen.findByText(/Couldn't copy/)).toBeInTheDocument();
    // Leaving still asks, and never saves.
    act(() => { expect(descriptionDraftBlocks(vi.fn())).toBe(true); });
    await press(user, "Keep text");
    await waitFor(() => expect(screen.getByRole("button", { name: "Copy text" })).toHaveFocus());
    await user.click(document.body);
    await press(user, "Discard text");
    expect(box()).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("closes an untouched editor, and lets a restored role edit again", async () => {
    const onSave = vi.fn();
    const { user, rerender } = await typed({ onSave }, "{ArrowLeft}");
    rerender(element({ onSave, readOnly: true, showActions: false }));
    expect(box()).toBeNull();
    rerender(element({ onSave }));
    await user.click(screen.getByTitle("Edit description"));
    await waitFor(() => expect(box()).toHaveFocus());
    await user.keyboard("!");
    rerender(element({ onSave, readOnly: true, showActions: false }));
    rerender(element({ onSave }));
    expect(box()).toHaveAttribute("contenteditable", "true");
    await press(user, "Save");
    expect(onSave).toHaveBeenCalledOnce();
  });

  it("shows a kept draft read-only to someone who reopens the card as a viewer", async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();
    const locked = element({ onSave, readOnly: true, showActions: false });
    sessionStorage.setItem(KEY, JSON.stringify({ v: 2, draft: "old new", base: "old" }));
    // Another account in this tab sees nothing of it.
    const other = render(element({ onSave, readOnly: true, showActions: false, draftKey: "user-2:card-7" }));
    expect(box()).toBeNull();
    other.unmount();
    const first = render(locked);
    expect(box()).toHaveTextContent("old new");
    expect(box()).toHaveAttribute("contenteditable", "false");
    expect(screen.getByTestId("description-locked")).toBeInTheDocument();
    // Opening the card does not move focus into it.
    expect(document.body).toHaveFocus();
    first.unmount();
    expect(kept()).toBe("old new");
    render(locked);
    expect(screen.getByRole("button", { name: "Copy text" })).toBeInTheDocument();
    await press(user, "Discard text");
    expect(box()).toBeNull();
    expect(kept()).toBeNull();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("shows Markdown source read-only too", async () => {
    const onSave = vi.fn();
    const table = "| a |\n| - |\n| 1 |";
    const user = userEvent.setup();
    const { rerender } = render(element({ onSave, value: table }));
    await user.click(screen.getByTitle("Edit description"));
    await user.keyboard("x");
    rerender(element({ onSave, value: table, readOnly: true, showActions: false }));
    const field = screen.getByRole("combobox", { name: "Description, as Markdown" });
    expect(field).toHaveAttribute("readonly");
    expect(field).toHaveValue(`${table}x`);
    expect(field).toHaveFocus();
    expect(screen.queryByTestId("markdown-source-note")).toBeNull();
  });
});

// #3662: closing the tab ends this tab's storage, so the kept copy cannot cover a save that then fails.
describe("leaving the page while the description is being saved (#3662)", () => {
  const leave = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };

  it("asks until the save has landed, then no longer", async () => {
    const { onSave, settle } = pendingSaves();
    const { user } = await typed({ onSave });
    expect(leave()).toBe(true);
    await press(user, "Save");
    expect(onSave).toHaveBeenCalledWith("old new");
    expect(leave()).toBe(true);
    await act(async () => { settle[0].resolve(); });
    await waitFor(() => expect(box()).toBeNull());
    expect(leave()).toBe(false);
  });

  it("asks again after the save was refused", async () => {
    const { onSave, settle } = pendingSaves();
    const { user } = await typed({ onSave });
    await press(user, "Save");
    await act(async () => { settle[0].reject(refused(500)); });
    expect(leave()).toBe(true);
  });
});
