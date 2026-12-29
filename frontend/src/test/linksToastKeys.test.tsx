/**
 * The remove and add toasts of Links and files share a card but not a key (#2895): with the REAL
 * ToastProvider, one flow must never dismiss the other's toast. (cardPaste.test.tsx mocks the toast API,
 * which cannot see a key collision.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { act, render, screen } from "@testing-library/react";
import { ToastProvider, ToastRegionSlot } from "../contexts/ToastContext";
import { useCardUploads } from "../components/Card/useCardUploads";
import type { CardUploads, UploadHost } from "../components/Card/useCardUploads";
import { useLinkRemoval } from "../components/Card/useLinkRemoval";
import type { LinkRemoval } from "../components/Card/useLinkRemoval";
import { REMOVE_UNDO_MS } from "../components/Card/linksAndFilesItems";
import type { LinkItem } from "../components/Card/linksAndFilesItems";
import type { CardAttachment } from "../types";

const live: { uploads: CardUploads | null; removal: LinkRemoval | null } = { uploads: null, removal: null };
const item = { type: "attachment", key: "attachment:1", att: { id: 1, filename: "old.pdf", title: "old.pdf" } } as unknown as LinkItem;
const host: UploadHost = {
  cardId: 3,
  upload: vi.fn().mockResolvedValue({ id: 9, filename: "plan.pdf", title: "plan.pdf", description: "" } as CardAttachment),
  rename: vi.fn().mockResolvedValue(undefined),
  remove: vi.fn().mockResolvedValue(undefined),
  defaultName: () => "Pasted",
};

function Removal() {
  const removal = useLinkRemoval(1, 3, () => Promise.resolve(), () => {});
  useEffect(() => { live.removal = removal; });
  return null;
}
function Harness({ showRemoval }: { showRemoval: boolean }) {
  const uploads = useCardUploads(host);
  useEffect(() => { live.uploads = uploads; });
  return <>{showRemoval && <Removal />}<ToastRegionSlot /></>;
}
const mount = (showRemoval = true) => {
  const ui = (s: boolean) => <ToastProvider><Harness showRemoval={s} /></ToastProvider>;
  const view = render(ui(showRemoval));
  return { rerender: (s: boolean) => view.rerender(ui(s)) };
};
const addToast = () => screen.queryByTestId("links-add-toast");
const removeToast = () => screen.queryByTestId("links-remove-toast");
const startAdd = async () => {
  await act(async () => { live.uploads!.start([new File(["x"], "plan.pdf", { type: "application/pdf" })], {}); });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe("links remove and add toasts do not touch each other", () => {
  it("a removal's timer does not close a later add's toast", async () => {
    mount();
    act(() => live.removal!.remove(item));
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    await startAdd();
    expect(addToast()).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(REMOVE_UNDO_MS - 6000 + 10); });
    expect(removeToast()).not.toBeInTheDocument();
    expect(addToast()).toBeInTheDocument();
  });

  it("an add's Undo does not close a removal toast", async () => {
    mount();
    await startAdd();
    act(() => live.removal!.remove(item));
    expect(removeToast()).toBeInTheDocument();
    act(() => live.uploads!.undoAdd());
    expect(addToast()).not.toBeInTheDocument();
    expect(removeToast()).toBeInTheDocument();
  });

  it("closing the sheet with a removal pending keeps the add toast", async () => {
    const view = mount();
    await startAdd();
    act(() => live.removal!.remove(item));
    view.rerender(false);
    expect(removeToast()).not.toBeInTheDocument();
    expect(addToast()).toBeInTheDocument();
  });
});
