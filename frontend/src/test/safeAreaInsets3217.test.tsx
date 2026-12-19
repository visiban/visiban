import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ModalWrapper from "../components/shared/ModalWrapper";
import { MemoryRouter } from "react-router-dom";
import ShareBoardHeader from "../components/Board/ShareBoardHeader";
import { SaveBar } from "../components/Page/parts";
import ErrorBoundary from "../components/ErrorBoundary";
import { CenteredLayout } from "../components/Page/layouts";
import ColumnSettingsDialog from "../components/Board/ColumnSettingsDialog";
import EditSwimlaneModal from "../components/Board/EditSwimlaneModal";
import type { Column, Swimlane } from "../types";

vi.mock("../api/boards", () => ({
  updateColumn: vi.fn(), getStageCardCounts: vi.fn(), saveColumnStage: vi.fn(), saveColumnConfiguration: vi.fn(),
  createCustomFieldDefinition: vi.fn(), updateCustomFieldDefinition: vi.fn(), updateSwimlane: vi.fn(), deleteSwimlane: vi.fn(),
}));

// #3217: jsdom evaluates no env(), so these pin the class strings; e2e/safe-area-insets-3217.spec.ts measures them.
describe("viewport-fit=cover and full-bleed insets (#3217)", () => {
  it("index.html opts into viewport-fit=cover", () => {
    const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
    expect(html).toMatch(/<meta name="viewport"[^>]*viewport-fit=cover/);
  });

  it("a phoneBack ModalWrapper pads its header and body past the insets", () => {
    render(<ModalWrapper open onClose={() => {}} title="Full" phoneBack><p>body</p></ModalWrapper>);
    const header = screen.getByRole("heading", { name: "Full" }).closest("div")!.parentElement!;
    expect(header.className).toContain("max-sm:pt-[max(1.5rem,env(safe-area-inset-top))]");
    expect(screen.getByText("body").parentElement!.className).toContain("max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))]");
  });

  it("a panelClassName with max-sm:inset-0 is treated as full screen", () => {
    render(<ModalWrapper open onClose={() => {}} title="Fixed" panelClassName="max-sm:fixed max-sm:inset-0"><p>body</p></ModalWrapper>);
    expect(screen.getByText("body").parentElement!.className).toContain("env(safe-area-inset-bottom)");
  });

  it("a centered ModalWrapper keeps its plain padding", () => {
    render(<ModalWrapper open onClose={() => {}} title="Plain"><p>body</p></ModalWrapper>);
    expect(screen.getByText("body").parentElement!.className).not.toContain("safe-area");
  });

  // Regression: a `[&>*:last-child]:pb-[env(...)]` rule on the body overrode the last child's own padding, so with
  // inset 0 (every non-notched phone) a footer's py-3 became 0. The inset is now a trailing spacer instead.
  describe("noPadding full-screen panels keep their own bottom padding at inset 0", () => {
    const expectSpacerLast = (dialog: HTMLElement) => {
      const spacer = dialog.lastElementChild as HTMLElement;
      expect(spacer.dataset.testid).toBe("modal-safe-area-spacer");
      expect(spacer.className).toContain("h-[env(safe-area-inset-bottom)]");
      expect(spacer.className).toContain("max-sm:block");
      expect(dialog.innerHTML).not.toContain("last-child");
    };

    it("ColumnSettingsDialog: the footer keeps py-3 and the inset is a spacer below it", () => {
      const column = { id: 5, board: 1, name: "Review", position: 2, color: "#3b82f6", wip_limit: 4, weight_limit: null, allow_card_creation: true, is_done: false, policy: { entry: [], done: [], mode: "advisory" }, staleness_threshold_days: null, never_stale: false, sub_columns: [] } as unknown as Column;
      render(<ColumnSettingsDialog boardId={1} column={column} onUpdated={vi.fn()} onClose={vi.fn()} swimlanes={[]} customFieldDefinitions={[]} />);
      const footer = screen.getByTestId("column-settings-status").parentElement!;
      expect(footer.className).toContain("py-3");
      expect(footer.className).not.toContain("safe-area");
      expectSpacerLast(screen.getByRole("dialog"));
    });

    it("EditSwimlaneModal: the footer keeps its padding and the inset is a spacer below it", () => {
      const swimlane = { id: 1, uid: "u", name: "Lane", color: "#6B7280", position: 0, is_collapsed: false, created_at: "2026-01-01T00:00:00Z", wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null } as unknown as Swimlane;
      render(<EditSwimlaneModal boardId={1} swimlane={swimlane} cardCount={0} onUpdated={vi.fn()} onDeleted={vi.fn()} onClose={vi.fn()} />);
      const dialog = screen.getByRole("dialog");
      expectSpacerLast(dialog);
      const footer = dialog.lastElementChild!.previousElementSibling as HTMLElement;
      expect(footer.className).not.toContain("safe-area");
      expect(footer.className).toMatch(/\bpy-\d|\bpb-\d/);
    });

    it("a centered noPadding panel has no spacer", () => {
      render(<ModalWrapper open onClose={() => {}} title="C" noPadding><p>body</p></ModalWrapper>);
      expect(screen.queryByTestId("modal-safe-area-spacer")).toBeNull();
    });
  });

  describe("other edge surfaces own their insets (class pins; e2e measures the shell)", () => {
    it("the share-link header grows by the top inset", () => {
      render(<MemoryRouter><ShareBoardHeader boardName="B" /></MemoryRouter>);
      const cls = screen.getByRole("banner").className;
      expect(cls).toContain("h-[calc(3.5rem+env(safe-area-inset-top))]");
      expect(cls).toContain("pt-[env(safe-area-inset-top)]");
    });

    it("CenteredLayout floors its vertical padding at 2rem and clears both insets", () => {
      render(<CenteredLayout><p>x</p></CenteredLayout>);
      const cls = screen.getByRole("main").className;
      expect(cls).toContain("pt-[max(2rem,env(safe-area-inset-top))]");
      expect(cls).toContain("pb-[max(2rem,env(safe-area-inset-bottom))]");
    });

    it("ErrorBoundary's fallback clears both insets", () => {
      const spy = vi.spyOn(console, "error").mockImplementation(() => {});
      const Boom = () => { throw new Error("x"); };
      render(<ErrorBoundary><Boom /></ErrorBoundary>);
      const root = screen.getByText("Something went wrong").closest("div")!.parentElement!;
      expect(root.className).toContain("pt-[max(2rem,env(safe-area-inset-top))]");
      expect(root.className).toContain("pb-[max(2rem,env(safe-area-inset-bottom))]");
      spy.mockRestore();
    });

    it("the sticky SaveBar clears the home indicator", () => {
      render(<SaveBar dirty saving={false} thing="x" onSave={() => {}} onDiscard={() => {}} />);
      expect(screen.getByRole("status").parentElement!.className).toContain("pb-[max(0.75rem,env(safe-area-inset-bottom))]");
      // It owns the inset, so on a phone it cancels the SettingsLayout frame's max(1.5rem, inset) bottom padding below it.
      expect(screen.getByRole("status").parentElement!.className).toContain("max-sm:-mb-[max(1.5rem,env(safe-area-inset-bottom))]");
    });

    it("a centered ModalWrapper backdrop keeps 1rem and clears both insets", () => {
      render(<ModalWrapper open onClose={() => {}} title="Backdrop"><p>b</p></ModalWrapper>);
      const cls = screen.getByRole("presentation").className;
      expect(cls).toContain("pt-[max(1rem,env(safe-area-inset-top))]");
      expect(cls).toContain("pb-[max(1rem,env(safe-area-inset-bottom))]");
    });

    // Heavy to render, so these read the source: the class is the whole change.
    it.each([
      ["Board/BoardActivityDrawer.tsx", "max-sm:pb-[max(0.5rem,env(safe-area-inset-bottom))]"],
      ["Board/PhoneBoard.tsx", "pb-[max(1rem,env(safe-area-inset-bottom))]"],
      ["Card/LinksAndFiles.tsx", "pb-[max(1rem,env(safe-area-inset-bottom))]"],
      ["Card/ChildCardPicker.tsx", "max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]"],
      ["Card/ParentCardPicker.tsx", "max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]"],
      // The measured sheet height subtracts the top inset its backdrop pads, or the sheet runs past the screen bottom.
      ["Card/ParentCardPicker.tsx", "calc(${visibleHeight}px - env(safe-area-inset-top))"],
      // The phone New group bar owns the inset and cancels GroupsPage main's max(1.25rem, inset) padding below it.
      ["Group/Browser/GroupsPhoneDrillDown.tsx", "-mb-[max(1.25rem,env(safe-area-inset-bottom))]"],
      ["Group/Browser/GroupsPhoneDrillDown.tsx", "sticky bottom-[calc(-1*max(1.25rem,env(safe-area-inset-bottom)))]"],
      ["../pages/ShareBoardPage.tsx", "p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"],
      // The pinned footer owns the inset and cancels the one ModalWrapper pads below a max-sm:inset-0 body.
      ["../pages/AdminPage.tsx", "max-sm:-mb-[max(1.5rem,env(safe-area-inset-bottom))]"],
      ["Board/CreateBoardModal.tsx", "max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]"],
    ])("%s carries its inset class", (file, cls) => {
      expect(readFileSync(resolve(__dirname, "../components", file), "utf8")).toContain(cls);
    });

    // Fix-round surfaces (class pins; the e2e measures the card sheet body and a Settings page scroll end).
    const B = "max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]";
    it.each([
      ["Card/CardDetail.tsx", `${B}"`],
      ["Page/layouts.tsx", "pt-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]"],
      ["../pages/NeedsReassignmentPage.tsx", "pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]"],
      ["../pages/GroupsPage.tsx", "pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]"],
      ["Board/EditSwimlaneModal.tsx", "max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]"],
      ["Card/ChildCardPicker.tsx", "max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]"],
      ["Card/ParentCardPicker.tsx", "max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]"],
      ["Board/BulkActionToolbar.tsx", "bottom-[max(1rem,env(safe-area-inset-bottom))]"],
      ["Board/flowMetrics/FlowDrillDrawer.tsx", "max-sm:pt-[env(safe-area-inset-top)] max-sm:pb-[env(safe-area-inset-bottom)]"],
      ["Card/CardChildrenTab.tsx", "p-4 max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]"],
      ["Layout/NavDrawer.tsx", "pl-[env(safe-area-inset-left)]"],
      ["Board/ImportBoardModal.tsx", "max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]"],
      ["Board/KeyboardShortcutsOverlay.tsx", "max-h-[calc(100dvh-2rem-env(safe-area-inset-top)-env(safe-area-inset-bottom))]"],
      ["Card/ChildCardPicker.tsx", "max-sm:pt-[env(safe-area-inset-top)]"],
      ["Board/BoardActivityDrawer.tsx", "max-sm:pt-[max(0.75rem,env(safe-area-inset-top))]"],
      ["Card/LinksAndFiles.tsx", "pt-[max(1rem,env(safe-area-inset-top))]"],
      ["Card/CardSummary.tsx", 'fullscreen ? "pt-[max(1rem,env(safe-area-inset-top))]'],
      ["Card/CardSummary.tsx", 'fullscreen ? "pb-[max(1rem,env(safe-area-inset-bottom))]'],
      ["../App.tsx", "h-[calc(3.5rem+env(safe-area-inset-top))]"],
      ["../pages/ShareBoardPage.tsx", "safe-area-inset-top"],
    ])("%s carries %s", (file, cls) => {
      expect(readFileSync(resolve(__dirname, "../components", file), "utf8")).toContain(cls);
    });
  });
});

describe('readSafeAreaInsets cache (#3254)', () => {
  it('probes once for consecutive reads and again after an invalidating event', async () => {
    const { readSafeAreaInsets, invalidateSafeAreaInsets } = await import('../utils/safeAreaInsets')
    invalidateSafeAreaInsets()
    const create = vi.spyOn(document, 'createElement')
    readSafeAreaInsets()
    readSafeAreaInsets()
    expect(create.mock.calls.filter(([t]) => t === 'div')).toHaveLength(1)
    window.dispatchEvent(new Event('resize'))
    readSafeAreaInsets()
    expect(create.mock.calls.filter(([t]) => t === 'div')).toHaveLength(2)
    window.dispatchEvent(new Event('orientationchange'))
    readSafeAreaInsets()
    expect(create.mock.calls.filter(([t]) => t === 'div')).toHaveLength(3)
    create.mockRestore()
    expect(document.body.querySelector('[aria-hidden="true"][style*="env("]')).toBeNull()
  })
})
