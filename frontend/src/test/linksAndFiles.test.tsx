import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act, within } from "@testing-library/react";
import type { CardAttachment, CardReference } from "../types";
import { useState } from "react";
import type { LinksCommand } from "../components/Card/LinksAndFiles";

vi.mock("../api/cards", () => ({
  getCardReferences: vi.fn(),
  addCardReference: vi.fn(),
  updateCardReference: vi.fn(),
  deleteCardReference: vi.fn(),
  updateCardAttachment: vi.fn(),
  uploadCardAttachment: vi.fn(),
}));

import * as api from "../api/cards";
import LinksAndFiles from "../components/Card/LinksAndFiles";
import { useLinkRemoval } from "../components/Card/useLinkRemoval";
import { REMOVE_UNDO_MS, fileHref, formatSize, sortItems, metaSource } from "../components/Card/linksAndFilesItems";
import { recognizeLink, suggestTitleFromUrl } from "../utils/externalRef";
import { activityLabel } from "../utils/cardTimelineLabels";
import { DEMO_LINK_REASON } from "../constants/demoCopy";

const me = { id: 7, username: "maya", display_name: "Maya" } as unknown as CardReference["created_by"];
const other = { id: 8, username: "jordan", display_name: "Jordan" } as unknown as CardReference["created_by"];

function ref(over: Partial<CardReference> = {}): CardReference {
  return {
    id: 1, url: "https://docs.google.com/spreadsheets/d/x/edit", title: "Affected tenants",
    description: "Why it matters", pinned_at: null, position: 0, created_by: me,
    created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", ...over,
  };
}

function att(over: Partial<CardAttachment> = {}): CardAttachment {
  return {
    id: 5, filename: "report.pdf", size: 2048, url: "https://example.com/media/report.pdf",
    uploaded_by: me, uploaded_at: "2026-12-02T10:00:00Z", title: null, description: "", pinned_at: null,
    source: "upload", ...over,
  } as CardAttachment;
}

type HostProps = Omit<React.ComponentProps<typeof LinksAndFiles>, "removal"> & {
  onRemoveAttachment: (id: number) => Promise<void>;
  /** The sheet's report for a removal refused after it closed (#3528). */
  onRemovalLateFailure?: (failed: string, err: unknown) => void;
  /** Stands in for the sheet's tab switch, which unmounts the list only. */
  hideList?: boolean;
};

function Host({ onRemoveAttachment, onRemovalLateFailure = () => {}, hideList, ...props }: HostProps) {
  const removal = useLinkRemoval(props.boardId, props.cardId, onRemoveAttachment, onRemovalLateFailure);
  return hideList ? null : <LinksAndFiles {...props} removal={removal} />;
}

function setup(over: Partial<HostProps> = {}) {
  const props: HostProps = {
    boardId: 1, cardId: 2, externalRef: null, attachments: [], onAttachmentsChange: vi.fn(),
    onRemoveAttachment: vi.fn().mockResolvedValue(undefined), onReplaceFile: vi.fn().mockResolvedValue(null), onUploadClick: vi.fn(),
    canWrite: true, canModifyOthers: false, currentUserId: 7, formatDate: (iso) => iso.slice(0, 10), ...over,
  };
  return { props, ...render(<Host {...props} />) };
}

beforeEach(() => {
  vi.mocked(api.getCardReferences).mockResolvedValue([]);
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("recognizeLink (#2890)", () => {
  it.each([
    ["https://docs.google.com/document/d/1", "Google Docs", undefined],
    ["https://docs.google.com/spreadsheets/d/1", "Google Sheets", undefined],
    ["https://docs.google.com/presentation/d/1", "Google Slides", undefined],
    ["https://drive.google.com/file/d/1", "Google Drive", undefined],
    ["https://www.dropbox.com/s/abc/x.pdf", "Dropbox", undefined],
    ["https://app.box.com/file/1", "Box", undefined],
    ["https://acme.box.com/s/xyz", "Box", undefined],
    ["https://1drv.ms/x", "OneDrive", undefined],
    ["https://acme.sharepoint.com/sites/x", "SharePoint", undefined],
    ["https://github.com/o/r/pull/12", "GitHub", "#12"],
    ["https://github.com/o/r/issues/3", "GitHub", "#3"],
    ["https://gitlab.com/g/p/-/merge_requests/45", "GitLab", "!45"],
    ["https://git.acme.test/g/p/-/issues/9", "GitLab", "#9"],
    ["https://docs.google.com.evil.test/document/d/1", "docs.google.com.evil.test", undefined],
    ["https://www.example.com/a", "example.com", undefined],
  ])("%s", (url, name, number) => {
    const rec = recognizeLink(url);
    expect(rec.name).toBe(name);
    expect(rec.number).toBe(number);
  });

  it("falls back on a URL that does not parse", () => {
    expect(recognizeLink("not a url").kind).toBe("link");
  });

  it("suggests a title from the path only", () => {
    expect(suggestTitleFromUrl("https://example.com/files/affected-tenants.xlsx")).toBe("affected tenants");
    expect(suggestTitleFromUrl("https://example.com/12345")).toBe("");
    expect(suggestTitleFromUrl("nope")).toBe("");
  });
});

describe("helpers", () => {
  it("formats sizes and screenshot meta", () => {
    expect(formatSize(412 * 1024)).toBe("412 KB");
    expect(formatSize(3 * 1024 * 1024)).toBe("3.0 MB");
    expect(metaSource({ key: "a", type: "attachment", att: att({ filename: "s.png", source: "paste", size: 412 * 1024 }) }))
      .toBe("Screenshot · PNG 412 KB");
    expect(metaSource({ key: "a", type: "attachment", att: att() })).toBe("File · 2 KB");
    // Inline images say where they are shown (#3268).
    expect(metaSource({ key: "a", type: "attachment", att: att({ source: "description" }) })).toBe("In description · 2 KB");
    expect(metaSource({ key: "a", type: "attachment", att: att({ source: "comment" }) })).toBe("From a comment · 2 KB");
  });

  it("sorts pinned first by pin time, then the PR, links and files", () => {
    const sorted = sortItems([
      { key: "a5", type: "attachment", att: att() },
      { key: "r2", type: "reference", ref: ref({ id: 2, position: 1 }) },
      { key: "r1", type: "reference", ref: ref({ id: 1, position: 0 }) },
      { key: "a6", type: "attachment", att: att({ id: 6, pinned_at: "2026-12-03T00:00:00Z" }) },
      { key: "r3", type: "reference", ref: ref({ id: 3, pinned_at: "2026-12-02T00:00:00Z" }) },
      { key: "pr", type: "pull_request", ext: { provider: "github", ref: "o/r#1", url: "https://github.com/o/r/pull/1" } },
    ]);
    expect(sorted.map((i) => i.key)).toEqual(["r3", "a6", "pr", "r1", "r2", "a5"]);
  });

  it("labels the new timeline events", () => {
    const row = (event_type: string, from_value = "", to_value = "", item_text = "Doc") =>
      activityLabel(event_type, { event_type, from_value, to_value, item_text }, "MM/DD/YYYY");
    expect(row("reference_added", "", "Doc")).toBe("Link added: Doc");
    expect(row("reference_removed", "Doc", "")).toBe("Link removed: Doc");
    expect(row("reference_changed", "pinned: no", "pinned: yes")).toBe("Link pinned: Doc");
    expect(row("attachment_changed", "pinned: yes", "pinned: no")).toBe("File unpinned: Doc");
    expect(row("reference_changed", "title: Old", "title: Doc")).toBe("Link title changed: Doc (was: Old)");
    expect(row("attachment_changed", "description: ", "description: x")).toBe("File description changed: Doc");
  });
});

describe("LinksAndFiles", () => {
  it("shows the empty state with both buttons and the paste line", async () => {
    setup();
    const empty = await screen.findByTestId("links-empty");
    expect(within(empty).getByText("Paste a link, drop a file, or choose one")).toBeInTheDocument();
    expect(within(empty).getByRole("button", { name: "Add link" })).toBeInTheDocument();
    expect(within(empty).getByRole("button", { name: "Upload file" })).toBeInTheDocument();
    expect(within(empty).getByText(/anywhere on the open card adds what is on your clipboard/)).toBeInTheDocument();
  });

  it("lists links, files and the PR row with meta, wrapping titles", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref({ pinned_at: "2026-12-03T00:00:00Z" })]);
    setup({
      attachments: [att()],
      externalRef: { provider: "github", ref: "o/r#4", url: "https://github.com/o/r/pull/4" },
    });
    await waitFor(() => expect(screen.getAllByTestId("links-row")).toHaveLength(3));
    const rows = screen.getAllByTestId("links-row");
    expect(rows[0]).toHaveTextContent("Pinned: Affected tenants");
    expect(rows[0]).toHaveTextContent("Google Sheets · maya · 2026-12-01");
    expect(screen.getByRole("link", { name: "Affected tenants" })).toHaveClass("text-info");
    expect(screen.getByText("Affected tenants").closest("p")).toHaveClass("break-words");
    expect(rows[2]).toHaveTextContent("File · 2 KB");
    expect(screen.getByTestId("links-files-count")).toHaveTextContent("3");
    // The PR row is reference only: no actions.
    expect(within(rows[1]).queryByRole("button", { name: /Pin/ })).toBeNull();
  });

  it("view only shows the list with no actions or add buttons", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref()]);
    setup({ canWrite: false });
    await screen.findAllByTestId("links-row");
    expect(screen.queryByRole("button", { name: "Add link" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Pin / })).toBeNull();
  });

  it("demo mode shows the reason and no add or edit controls", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref()]);
    setup({ demoReason: DEMO_LINK_REASON });
    await screen.findAllByTestId("links-row");
    expect(screen.getByTestId("links-demo-reason")).toHaveTextContent("This is a shared demo — links and files can't be added here.");
    expect(screen.queryByRole("button", { name: "Add link" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
  });

  it("adds a link, sending the domain when the title is left empty", async () => {
    vi.mocked(api.addCardReference).mockResolvedValue(ref({ id: 9, title: "example.com", url: "https://example.com/a" }));
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Add link" }));
    const form = screen.getByTestId("add-link-form");
    fireEvent.change(within(form).getByLabelText("Link"), { target: { value: "https://docs.google.com/spreadsheets/d/affected-tenants" } });
    expect(screen.getByTestId("add-link-recognized")).toHaveTextContent("Recognized: Google Sheets · docs.google.com");
    fireEvent.click(within(form).getByRole("button", { name: "Suggestion: affected tenants" }));
    expect(within(form).getByLabelText("Title")).toHaveValue("affected tenants");
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "" } });
    fireEvent.submit(form);
    await waitFor(() => expect(api.addCardReference).toHaveBeenCalledWith(1, 2, {
      url: "https://docs.google.com/spreadsheets/d/affected-tenants", title: "docs.google.com", description: undefined,
    }));
    await waitFor(() => expect(screen.queryByTestId("add-link-form")).toBeNull());
  });

  it("refuses an unsafe link without calling the API, and Cancel closes", async () => {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Add link" }));
    const form = screen.getByTestId("add-link-form");
    fireEvent.change(within(form).getByLabelText("Link"), { target: { value: "javascript:alert(1)" } });
    fireEvent.submit(form);
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Enter a full link"));
    expect(api.addCardReference).not.toHaveBeenCalled();
    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("add-link-form")).toBeNull();
  });

  it("pins and edits a link", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref()]);
    vi.mocked(api.updateCardReference).mockResolvedValue(ref({ pinned_at: "2026-12-04T00:00:00Z" }));
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Pin Affected tenants" }));
    await waitFor(() => expect(api.updateCardReference).toHaveBeenCalledWith(1, 2, 1, { pinned: true }));
    expect(await screen.findByRole("button", { name: "Unpin Affected tenants" })).toBeInTheDocument();

    vi.mocked(api.updateCardReference).mockResolvedValue(ref({ title: "Tenants", url: "https://github.com/o/r/pull/2" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit Affected tenants" }));
    const form = screen.getByTestId("edit-item-form");
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Tenants" } });
    fireEvent.change(within(form).getByLabelText("Link"), { target: { value: "https://github.com/o/r/pull/2" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateCardReference).toHaveBeenLastCalledWith(1, 2, 1, {
      title: "Tenants", url: "https://github.com/o/r/pull/2",
    }));
    expect(await screen.findByText("GitHub #2 · maya · 2026-12-01")).toBeInTheDocument();
  });

  it("shows the pin help when two items are already pinned", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([
      ref({ id: 1, pinned_at: "2026-12-01T00:00:00Z" }), ref({ id: 2, pinned_at: "2026-12-02T00:00:00Z" }), ref({ id: 3, title: "Third" }),
    ]);
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Edit Third" }));
    fireEvent.click(screen.getByLabelText("Pinned"));
    // Pins stay oldest-first (owner ruling 2026-12-05), so the help must not
    // claim the new pin moves to the top of the list.
    expect(screen.getByText(
      'Two items already show on the first screen. This one will be listed under "+1 pinned" there.',
    )).toBeInTheDocument();
    expect(screen.queryByText(/first in the list/)).toBeNull();
  });

  it("someone else's link can be pinned but offers no Edit or Remove", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref({ created_by: other })]);
    setup();
    expect(await screen.findByRole("button", { name: "Pin Affected tenants" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit Affected tenants" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "More actions for Affected tenants" }));
    expect(screen.queryByRole("menuitem", { name: "Remove" })).toBeNull();
  });

  it("keeps the undo window across a tab switch, and commits when the sheet closes", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref()]);
    vi.mocked(api.deleteCardReference).mockResolvedValue(undefined as never);
    const { props, rerender, unmount } = setup();
    const removeRow = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "More actions for Affected tenants" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    };
    await removeRow();
    rerender(<Host {...props} hideList />);
    rerender(<Host {...props} />);
    expect(api.deleteCardReference).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByTestId("links-undo-row")).getByRole("button", { name: "Undo" }));
    expect(await screen.findAllByTestId("links-row")).toHaveLength(1);
    await removeRow();
    unmount();
    expect(api.deleteCardReference).toHaveBeenCalledWith(1, 2, 1);
  });

  it("keeps the first of two removed items hidden while its DELETE is in flight", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref(), ref({ id: 2, title: "Second" })]);
    vi.mocked(api.deleteCardReference).mockReturnValue(new Promise(() => {}) as never);
    setup();
    for (const title of ["Affected tenants", "Second"]) {
      fireEvent.click(await screen.findByRole("button", { name: `More actions for ${title}` }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    }
    expect(screen.queryAllByTestId("links-row")).toHaveLength(0);
  });

  it("a failed load shows neither a count nor the empty state", async () => {
    vi.mocked(api.getCardReferences).mockRejectedValue(new Error("boom"));
    setup();
    expect(await screen.findByText(/Failed to load links and files/)).toBeInTheDocument();
    expect(screen.queryByTestId("links-files-count")).toBeNull();
    expect(screen.queryByTestId("links-empty")).toBeNull();
  });

  it("a later action clears an old status, so an upload error shows", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref()]);
    vi.mocked(api.updateCardReference).mockRejectedValue(new Error("boom"));
    const { props, rerender } = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Pin Affected tenants" }));
    await screen.findByText("Failed to pin Affected tenants. Please try again.");
    fireEvent.click(screen.getByRole("button", { name: "Upload" }));
    rerender(<Host {...props} uploadError="Too big." />);
    expect(screen.getByText("Too big.")).toBeInTheDocument();
  });

  it("reports a DELETE sent on sheet close that fails (#3528)", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref()]);
    vi.mocked(api.deleteCardReference).mockRejectedValue(new Error("boom"));
    const report = vi.fn();
    const view = setup({ onRemovalLateFailure: report });
    fireEvent.click(await screen.findByRole("button", { name: "More actions for Affected tenants" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    view.unmount();
    await waitFor(() => expect(report).toHaveBeenCalledWith("“Affected tenants” not removed", expect.any(Error), undefined));
  });

  it("reports a DELETE refused while another tab is open, and keeps no line for the list (#3528)", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref()]);
    vi.mocked(api.deleteCardReference).mockRejectedValue(new Error("boom"));
    const report = vi.fn();
    const { props, rerender } = setup({ onRemovalLateFailure: report });
    fireEvent.click(await screen.findByRole("button", { name: "More actions for Affected tenants" }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    rerender(<Host {...props} hideList />);
    await act(async () => { vi.advanceTimersByTime(REMOVE_UNDO_MS); });
    expect(report).toHaveBeenCalledWith("“Affected tenants” not removed", expect.any(Error), undefined);
    rerender(<Host {...props} />);
    expect(await screen.findByText("Affected tenants")).toBeInTheDocument();
    expect(screen.queryByText(/Failed to remove/)).not.toBeInTheDocument();
  });

  it("the add form moves to Title only on a pasted link, never on blur", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Add link" }));
    const form = screen.getByTestId("add-link-form");
    const link = within(form).getByLabelText("Link");
    const title = within(form).getByLabelText("Title");
    fireEvent.change(link, { target: { value: "https://example.com/a" } });
    fireEvent.blur(link);
    fireEvent.paste(link, { clipboardData: { getData: () => "not a link" } });
    act(() => { vi.advanceTimersByTime(10); });
    expect(title).not.toHaveFocus();
    // An unrecognized address gets no "Recognized" line.
    expect(within(form).queryByTestId("add-link-recognized")).toBeNull();
    fireEvent.paste(link, { clipboardData: { getData: () => "https://example.com/a" } });
    act(() => { vi.advanceTimersByTime(10); });
    expect(title).toHaveFocus();
  });

  it("the pin help counts how many sit behind the first screen", async () => {
    const pinned = (id: number) => ref({ id, title: `P${id}`, pinned_at: `2026-12-0${id}T00:00:00Z` });
    vi.mocked(api.getCardReferences).mockResolvedValue([pinned(1), pinned(2), pinned(3), ref({ id: 4, title: "Loose" })]);
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Edit Loose" }));
    fireEvent.click(within(screen.getByTestId("edit-item-form")).getByLabelText("Pinned"));
    expect(screen.getByText(/listed under "\+2 pinned" there\./)).toBeInTheDocument();
  });

  it("downloads through an anchor, and offers no Replace file while uploads are blocked", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    setup({ attachments: [att()], uploadBlockedReason: "Uploads are off." });
    fireEvent.click(await screen.findByRole("button", { name: "More actions for report.pdf" }));
    expect(screen.queryByRole("menuitem", { name: "Replace file" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Download" }));
    expect(click).toHaveBeenCalled();
    click.mockRestore();
  });

  it("delays the DELETE for the undo window, and Undo restores", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.getCardReferences).mockResolvedValue([ref()]);
    vi.mocked(api.deleteCardReference).mockResolvedValue(undefined as never);
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "More actions for Affected tenants" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    expect(screen.getByTestId("links-undo-row")).toHaveTextContent("Removed Affected tenants");
    expect(screen.queryAllByTestId("links-row")).toHaveLength(0);
    fireEvent.click(within(screen.getByTestId("links-undo-row")).getByRole("button", { name: "Undo" }));
    expect(await screen.findAllByTestId("links-row")).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(REMOVE_UNDO_MS + 100); });
    expect(api.deleteCardReference).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "More actions for Affected tenants" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await act(async () => { vi.advanceTimersByTime(REMOVE_UNDO_MS - 1000); });
    expect(api.deleteCardReference).not.toHaveBeenCalled();
    await act(async () => { vi.advanceTimersByTime(1100); });
    expect(api.deleteCardReference).toHaveBeenCalledWith(1, 2, 1);
  });

  it("reports a failed removal with the item's title", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const onRemoveAttachment = vi.fn().mockRejectedValue(new Error("boom"));
    setup({ attachments: [att({ title: "Evidence" })], onRemoveAttachment });
    fireEvent.click(await screen.findByRole("button", { name: "More actions for Evidence" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    await act(async () => { vi.advanceTimersByTime(REMOVE_UNDO_MS + 100); });
    expect(onRemoveAttachment).toHaveBeenCalledWith(5);
    expect(await screen.findByText("Failed to remove Evidence. Please try again.")).toBeInTheDocument();
  });

  it("a plain click on an image title opens the viewer; a modifier click keeps the new-tab link (#3279)", async () => {
    setup({ attachments: [att({ id: 5, filename: "a.png", title: "First" }), att({ id: 7, filename: "doc.pdf", title: "Spec" })] });
    const title = await screen.findByRole("link", { name: "First" });
    expect(title).toHaveAttribute("target", "_blank");
    expect(fireEvent.click(title, { ctrlKey: true })).toBe(true);
    expect(screen.queryByTestId("image-viewer")).toBeNull();
    expect(fireEvent.click(title, { metaKey: true })).toBe(true);
    expect(screen.queryByTestId("image-viewer")).toBeNull();
    expect(fireEvent.click(title)).toBe(false); // default prevented
    const viewer = screen.getByTestId("image-viewer");
    expect(within(viewer).getByRole("link", { name: /Open in new tab: First/ })).toHaveAttribute("target", "_blank");
    expect(within(viewer).getByRole("link", { name: "Download" })).toBeInTheDocument();
    fireEvent.click(within(viewer).getByRole("button", { name: "Close" }));
    // A non-image file keeps opening in a new tab.
    expect(fireEvent.click(screen.getByRole("link", { name: "Spec" }))).toBe(true);
    expect(screen.queryByTestId("image-viewer")).toBeNull();
  });

  it("an avif attachment is an image with a View thumbnail (#3279)", async () => {
    setup({ attachments: [att({ id: 8, filename: "a.avif", title: "Modern" })] });
    expect(await screen.findByRole("button", { name: "View Modern" })).toBeInTheDocument();
  });

  it("opens the image viewer with n of N and closes on Close", async () => {
    setup({
      attachments: [
        att({ id: 5, filename: "a.png", title: "First", description: "Login error" }),
        att({ id: 6, filename: "b.png" }),
      ],
    });
    fireEvent.click(await screen.findByRole("button", { name: "View First" }));
    const viewer = screen.getByTestId("image-viewer");
    expect(viewer).toHaveTextContent("1 of 2");
    expect(viewer).toHaveTextContent("Login error");
    fireEvent.click(within(viewer).getByRole("button", { name: "Next image" }));
    expect(viewer).toHaveTextContent("2 of 2");
    fireEvent.keyDown(viewer, { key: "ArrowLeft" });
    expect(viewer).toHaveTextContent("1 of 2");
    fireEvent.click(within(viewer).getByRole("button", { name: "Close" }));
    expect(screen.queryByTestId("image-viewer")).toBeNull();
  });

  it("Rename inside the viewer closes it and opens that image's edit form (#3280)", async () => {
    setup({ canModifyOthers: true, attachments: [att({ id: 5, filename: "a.png", title: "First" }), att({ id: 6, filename: "b.png" })] });
    fireEvent.click(await screen.findByRole("button", { name: "View First" }));
    fireEvent.click(within(screen.getByTestId("image-viewer")).getByRole("button", { name: "Rename" }));
    expect(screen.queryByTestId("image-viewer")).toBeNull();
    expect(within(screen.getByTestId("edit-item-form")).getByLabelText("Title")).toHaveValue("First");
  });

  it("the image thumbnail shows a zoom-in cursor (#3280)", async () => {
    setup({ attachments: [att({ id: 5, filename: "a.png", title: "First" })] });
    expect(await screen.findByRole("button", { name: "View First" })).toHaveClass("cursor-zoom-in");
  });

  it("a dead image URL shows a message with Download and Open in new tab (#3280)", async () => {
    setup({ attachments: [att({ id: 5, filename: "a.png", title: "First" })] });
    fireEvent.click(await screen.findByRole("button", { name: "View First" }));
    const viewer = screen.getByTestId("image-viewer");
    fireEvent.error(within(viewer).getByRole("img"));
    const broken = within(viewer).getByTestId("image-viewer-broken");
    expect(broken).toHaveTextContent("This image can't be shown.");
    expect(within(broken).getByRole("link", { name: "Download" })).toBeInTheDocument();
    expect(within(broken).getByRole("link", { name: "Open in new tab" })).toHaveAttribute("target", "_blank");
    expect(within(viewer).queryByRole("img")).toBeNull();
    expect(within(viewer).getAllByRole("link", { name: "Download" })).toHaveLength(1);
  });

  it("the viewer skips an image pending removal (#3280)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setup({ canModifyOthers: true, attachments: [att({ id: 5, filename: "a.png", title: "First" }), att({ id: 6, filename: "b.png", title: "Second" }), att({ id: 7, filename: "c.png", title: "Third" })] });
    fireEvent.click(await screen.findByRole("button", { name: "More actions for Second" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    fireEvent.click(screen.getByRole("button", { name: "View First" }));
    expect(screen.getByTestId("image-viewer")).toHaveTextContent("1 of 2");
  });

  it("edits a file's details through PATCH", async () => {
    vi.mocked(api.updateCardAttachment).mockResolvedValue(att({ title: "Report" }));
    const { props } = setup({ attachments: [att()] });
    fireEvent.click(await screen.findByRole("button", { name: "Edit report.pdf" }));
    const form = screen.getByTestId("edit-item-form");
    fireEvent.change(within(form).getByLabelText("Title"), { target: { value: "Report" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateCardAttachment).toHaveBeenCalledWith(1, 2, 5, { title: "Report" }));
    expect(props.onAttachmentsChange).toHaveBeenCalled();
  });

  it("returns focus after the add and edit forms close", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref()]);
    setup();
    const add = await screen.findByRole("button", { name: "Add link" });
    fireEvent.click(add);
    fireEvent.click(within(screen.getByTestId("add-link-form")).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Add link" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Edit Affected tenants" }));
    expect(within(screen.getByTestId("edit-item-form")).getByLabelText("Title")).toHaveFocus();
    fireEvent.click(within(screen.getByTestId("edit-item-form")).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Edit Affected tenants" })).toHaveFocus();
  });

  it("focuses Undo after Remove, the row after Undo, and Add link once the removal commits", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.mocked(api.getCardReferences).mockResolvedValue([ref()]);
    vi.mocked(api.deleteCardReference).mockResolvedValue(undefined as never);
    setup();
    const removeRow = async () => {
      fireEvent.click(await screen.findByRole("button", { name: "More actions for Affected tenants" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "Remove" }));
    };
    await removeRow();
    const undo = within(screen.getByTestId("links-undo-row")).getByRole("button", { name: "Undo" });
    expect(undo).toHaveFocus();
    fireEvent.click(undo);
    expect(screen.getByRole("button", { name: "Edit Affected tenants" })).toHaveFocus();
    await removeRow();
    await act(async () => { vi.advanceTimersByTime(REMOVE_UNDO_MS + 100); });
    expect(screen.getByRole("button", { name: "Add link" })).toHaveFocus();
  });

  it("the row menu takes the keyboard, closes on Escape and keeps its trigger visible while open", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref()]);
    setup();
    const trigger = await screen.findByRole("button", { name: "More actions for Affected tenants" });
    fireEvent.click(trigger);
    expect(trigger.closest(".shrink-0.flex")).not.toHaveClass("opacity-0");
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Copy link" })).toHaveFocus());
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Copy link" }), { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "Edit link" })).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("the image viewer traps Tab and returns focus to the thumbnail", async () => {
    setup({ attachments: [att({ filename: "a.png", title: "First" })] });
    const thumb = await screen.findByRole("button", { name: "View First" });
    thumb.focus();
    fireEvent.click(thumb);
    const viewer = screen.getByTestId("image-viewer");
    const close = within(viewer).getByRole("button", { name: "Close" });
    expect(close).toHaveFocus();
    // An end stop stays focusable, so Tab from it wraps inside the dialog.
    const next = within(viewer).getByRole("button", { name: "Next image" });
    expect(next).toHaveAttribute("aria-disabled", "true");
    expect(next).toBeEnabled();
    next.focus();
    fireEvent.click(next);
    expect(next).toHaveFocus();
    fireEvent.keyDown(next, { key: "Tab" });
    expect(viewer.contains(document.activeElement)).toBe(true);
    expect(next).not.toHaveFocus();
    fireEvent.click(close);
    expect(thumb).toHaveFocus();
  });

  it("an older references read never overwrites a newer one", async () => {
    let resolveFirst: (v: CardReference[]) => void = () => {};
    vi.mocked(api.getCardReferences)
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockResolvedValue([ref({ title: "Newer" })]);
    const { props, rerender } = setup();
    rerender(<Host {...props} refreshSignal={1} />);
    await screen.findByText("Newer");
    await act(async () => { resolveFirst([ref({ title: "Older" })]); });
    expect(screen.queryByText("Older")).toBeNull();
    expect(screen.getByText("Newer")).toBeInTheDocument();
  });

  it("refetches links when the refresh signal changes", async () => {
    const { rerender, props } = setup();
    await waitFor(() => expect(api.getCardReferences).toHaveBeenCalledTimes(1));
    rerender(<Host {...props} refreshSignal={1} />);
    await waitFor(() => expect(api.getCardReferences).toHaveBeenCalledTimes(2));
  });
});

describe("fileHref (#2890)", () => {
  it("resolves a same-origin path, so a file from a request-less payload keeps its link", () => {
    expect(fileHref(att({ url: "/media/attachments/report.pdf" }))).toBe(`${window.location.origin}/media/attachments/report.pdf`);
  });
  it("leaves an absolute URL as it is", () => {
    expect(fileHref(att())).toBe("https://example.com/media/report.pdf");
  });
});

describe("LinksAndFiles — paste, keyboard and phone paths (#2895)", () => {
  const uploads = () => ({
    rows: [], added: null, announcement: "Added a.png.", start: vi.fn(), cancel: vi.fn(), retry: vi.fn(), dismiss: vi.fn(),
    saveName: vi.fn(), closeName: vi.fn(), undoAdd: vi.fn(),
  });

  it("a pasted link opens Add link with the URL filled and Title focused", async () => {
    setup({ command: { type: "add-link", url: "https://docs.google.com/document/d/1", seq: 1 } });
    const form = await screen.findByTestId("add-link-form");
    expect(within(form).getByLabelText("Link")).toHaveValue("https://docs.google.com/document/d/1");
    expect(within(form).getByLabelText("Title")).toHaveFocus();
  });

  it("Alt+U asks for a file; not while uploads are off", async () => {
    const { props, rerender } = setup({ command: { type: "upload", seq: 1 } });
    await waitFor(() => expect(props.onUploadClick).toHaveBeenCalledTimes(1));
    rerender(<Host {...props} uploadBlockedReason="off" command={{ type: "upload", seq: 2 }} />);
    expect(props.onUploadClick).toHaveBeenCalledTimes(1);
  });

  it("a command is one-shot: once handled it is not replayed when the list remounts (tab switch)", async () => {
    const onUploadClick = vi.fn();
    const base: HostProps = {
      boardId: 1, cardId: 2, externalRef: null, attachments: [], onAttachmentsChange: vi.fn(),
      onRemoveAttachment: vi.fn().mockResolvedValue(undefined), onReplaceFile: vi.fn().mockResolvedValue(null), onUploadClick,
      canWrite: true, canModifyOthers: false, currentUserId: 7, formatDate: (iso) => iso.slice(0, 10),
    };
    // Stands in for the sheet: it holds the command and clears it when the list reports it handled.
    function Sheet({ show }: { show: boolean }) {
      const [command, setCommand] = useState<LinksCommand | null>({ type: "add-link", url: "https://x.io/a", seq: 1 });
      return <Host {...base} hideList={!show} command={command} onCommandHandled={() => setCommand(null)} />;
    }
    const { rerender } = render(<Sheet show />);
    expect(await screen.findByTestId("add-link-form")).toBeInTheDocument();
    rerender(<Sheet show={false} />);
    expect(screen.queryByTestId("add-link-form")).not.toBeInTheDocument();
    rerender(<Sheet show />);
    await screen.findByRole("button", { name: "Upload file" });
    expect(screen.queryByTestId("add-link-form")).not.toBeInTheDocument();
    expect(onUploadClick).not.toHaveBeenCalled();
  });

  it("a command for a reader is consumed too, so it cannot replay later", async () => {
    const onCommandHandled = vi.fn();
    setup({ canWrite: false, command: { type: "add-link", url: "https://x.io", seq: 1 }, onCommandHandled });
    await waitFor(() => expect(onCommandHandled).toHaveBeenCalledTimes(1));
  });

  it("ignores commands for a reader", async () => {
    const { props } = setup({ canWrite: false, command: { type: "add-link", url: "https://x.io", seq: 1 } });
    // #3305: a reader gets no empty line; the card collapses the empty section.
    await waitFor(() => expect(screen.queryByTestId("links-skeleton")).not.toBeInTheDocument());
    expect(screen.queryByTestId("links-empty")).not.toBeInTheDocument();
    expect(screen.queryByText("No links or files yet.")).not.toBeInTheDocument();
    expect(screen.queryByTestId("add-link-form")).not.toBeInTheDocument();
    expect(props.onUploadClick).not.toHaveBeenCalled();
  });

  it("uploads off hides Upload; the reason line stays", async () => {
    setup({ uploadBlockedReason: "File uploads are disabled by the site administrator.", attachments: [att()] });
    expect(await screen.findByText("File uploads are disabled by the site administrator.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Upload" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add link" })).toBeInTheDocument();
  });

  it("F2 renames and Alt+P pins the focused item, never from a text field", async () => {
    vi.mocked(api.updateCardAttachment).mockResolvedValue(att({ pinned_at: "2026-12-03T00:00:00Z" }));
    setup({ attachments: [att()] });
    const row = (await screen.findAllByTestId("links-row"))[0];
    const link = within(row).getByRole("link");
    fireEvent.keyDown(link, { key: "p", code: "KeyP", altKey: true });
    await waitFor(() => expect(api.updateCardAttachment).toHaveBeenCalledWith(1, 2, 5, { pinned: true }));
    fireEvent.keyDown(link, { key: "F2", code: "F2" });
    const form = await screen.findByTestId("edit-item-form");
    fireEvent.keyDown(within(form).getByLabelText("Title"), { key: "p", code: "KeyP", altKey: true });
    expect(api.updateCardAttachment).toHaveBeenCalledTimes(1);
  });

  it("F2 does nothing on someone else's item", async () => {
    setup({ attachments: [att({ uploaded_by: other })] });
    const row = (await screen.findAllByTestId("links-row"))[0];
    fireEvent.keyDown(within(row).getByRole("link"), { key: "F2", code: "F2" });
    expect(screen.queryByTestId("edit-item-form")).not.toBeInTheDocument();
  });

  it("phone Add opens the sheet: four 56 px rows top to bottom, Escape closes, Files and Link work", async () => {
    const u = uploads();
    setup({ uploads: u });
    fireEvent.click(await screen.findByTestId("links-phone-add"));
    const sheet = screen.getByTestId("card-add-sheet");
    const rows = within(sheet).getAllByRole("button");
    expect(rows.map((b) => b.textContent)).toEqual(["Take photo", "Photo library", "Files", "Link"]);
    expect(rows[0]).toHaveFocus();
    rows.forEach((b) => expect(b.className).toContain("min-h-14"));
    expect(within(sheet).getByTestId("add-sheet-camera")).toHaveAttribute("accept", "image/jpeg,image/png,image/gif,image/webp");
    const file = new File(["x"], "a.png", { type: "image/png" });
    fireEvent.change(within(sheet).getByTestId("add-sheet-files"), { target: { files: [file] } });
    expect(u.start).toHaveBeenCalledWith([file]);
    expect(screen.queryByTestId("card-add-sheet")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("links-phone-add"));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("card-add-sheet")).not.toBeInTheDocument());
    fireEvent.click(screen.getByTestId("links-phone-add"));
    fireEvent.click(within(screen.getByTestId("card-add-sheet")).getByRole("button", { name: "Link" }));
    expect(await screen.findByTestId("add-link-form")).toBeInTheDocument();
    expect(screen.getByTestId("links-upload-status")).toHaveTextContent("Added a.png.");
  });

  it("phone Add with uploads off offers only Link", async () => {
    setup({ uploads: uploads(), uploadBlockedReason: "off" });
    fireEvent.click(await screen.findByTestId("links-phone-add"));
    expect(within(screen.getByTestId("card-add-sheet")).getAllByRole("button").map((b) => b.textContent)).toEqual(["Link"]);
  });
});

describe("onPinnedChange (#2905 first-screen Pinned strip)", () => {
  beforeEach(() => { vi.mocked(api.getCardReferences).mockReset(); });

  it("reports null while loading, then the pinned items in list order from the one read", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([
      ref({ id: 1, title: "Later pin", pinned_at: "2026-12-04T00:00:00Z" }),
      ref({ id: 2, title: "Earlier pin", pinned_at: "2026-12-03T00:00:00Z" }),
      ref({ id: 3, title: "Loose", pinned_at: null }),
    ]);
    const onPinnedChange = vi.fn();
    setup({ onPinnedChange });
    expect(onPinnedChange.mock.calls[0][0]).toBeNull();
    await waitFor(() => expect(onPinnedChange.mock.calls.at(-1)![0]).toHaveLength(2));
    expect(onPinnedChange.mock.calls.at(-1)![0].map((i: { key: string }) => i.key)).toEqual(["r2", "r1"]);
    expect(api.getCardReferences).toHaveBeenCalledTimes(1);
  });

  it("reports null after a failed read, never an empty list", async () => {
    vi.mocked(api.getCardReferences).mockRejectedValue(new Error("boom"));
    const onPinnedChange = vi.fn();
    setup({ onPinnedChange });
    await screen.findByText(/Failed to load links and files/i);
    expect(onPinnedChange.mock.calls.every((c) => c[0] === null)).toBe(true);
  });

  it("reports null while attachments still load, even once the references have", async () => {
    vi.mocked(api.getCardReferences).mockResolvedValue([ref({ id: 1, title: "Pin", pinned_at: "2026-12-04T00:00:00Z" })]);
    const onPinnedChange = vi.fn();
    const { props, rerender } = setup({ onPinnedChange, attachmentsLoading: true });
    await waitFor(() => expect(api.getCardReferences).toHaveBeenCalled());
    await act(async () => {});
    expect(onPinnedChange.mock.calls.every((c) => c[0] === null)).toBe(true);
    // The references had loaded: the pinned list arrives as soon as the attachments do.
    rerender(<Host {...props} attachmentsLoading={false} />);
    await waitFor(() => expect(onPinnedChange.mock.calls.at(-1)![0]).toHaveLength(1));
  });
});

describe("Replace file refused after the list is gone (#3528)", () => {
  const replace = async (gone: boolean) => {
    vi.mocked(api.getCardReferences).mockResolvedValue([]);
    let answer!: (message: string) => void;
    const onLateFailure = vi.fn();
    const view = setup({
      attachments: [att()], onLateFailure,
      onReplaceFile: vi.fn(() => new Promise<string | null>((resolve) => { answer = resolve; })),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Edit report.pdf" }));
    fireEvent.click(screen.getByRole("button", { name: "Replace file" }));
    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
    fireEvent.change(input, { target: { files: [new File(["x"], "new.pdf")] } });
    if (gone) view.unmount();
    await act(async () => { answer("Too big."); });
    return onLateFailure;
  };

  it("reports the refusal once the list has unmounted", async () => {
    expect(await replace(true)).toHaveBeenCalledWith("“report.pdf” not replaced", null, "Too big.");
  });

  it("keeps the status line, and reports nothing, while the list is shown", async () => {
    const onLateFailure = await replace(false);
    expect(screen.getByText("Too big.")).toBeInTheDocument();
    expect(onLateFailure).not.toHaveBeenCalled();
  });
});
