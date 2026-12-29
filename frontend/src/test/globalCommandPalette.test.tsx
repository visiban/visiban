import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import GlobalCommandPalette from "../components/Common/GlobalCommandPalette";
import { publishPageActions } from "../utils/pageActions";
import { BoardProvider } from "../contexts/BoardContext";
import type { BoardFull } from "../types";
import { publishAdvancedFiltersBoard } from "../utils/columnRulesSwitchStore";

// #869 — the command palette is hoisted to the authenticated-shell level
// so ⌘K fires on every route and sub-tab. These tests exercise the shell
// wrapper specifically; the inner CommandPalette is covered by
// commandPalette.test.tsx.

// Mock listAllBoards — the palette fetches boards on open regardless of mode.
// Both boards are starred so the empty-query default view lists them (starred
// boards are pinned to the top of the palette's default results).
vi.mock("../api/boards", () => ({
  listAllBoards: vi.fn(() =>
    Promise.resolve([
      { id: 1, name: "Q2 Roadmap", group_name: "Platform", uid: "b1", is_starred: true },
      { id: 2, name: "Login & Onboarding", group_name: "Auth", uid: "b2", is_starred: true },
    ])
  ),
  getBoardFull: vi.fn(() => Promise.reject(new Error("not used in these tests"))),
}));

// Shared return value for the useBoard mock — mutated per test so board-mode
// and off-board-mode cases can share a single vi.mock factory. In vi.mock's
// factory callback the module is captured eagerly, so using a vi.fn() lets
// us reassign the return value later via `useBoardMock.mockReturnValue(...)`.
import type { BoardContextType } from "../contexts/BoardContext";

function emptyBoardContext(): BoardContextType {
  return {
    board: null,
    loading: false,
    error: null,
    unavailable: false,
    reload: vi.fn(),
    silentReload: vi.fn(),
    moveCard: vi.fn(),
    forceMoveCard: vi.fn(), forceMoveCardTo: vi.fn(),
    moveError: null,
    clearMoveError: vi.fn(),
    addCard: vi.fn(),
    removeCard: vi.fn(),
    archiveCard: vi.fn(),
    archiveCardByUid: vi.fn(),
    unarchiveCard: vi.fn(),
    addColumn: vi.fn(),
    removeColumn: vi.fn(),
    addSwimlane: vi.fn(),
    updateCard: vi.fn(),
    updateColumn: vi.fn(),
    addLabel: vi.fn(),
    updateLabel: vi.fn(),
    removeLabel: vi.fn(),
    applyCustomFieldDefinitions: vi.fn(),
    applyFieldSets: vi.fn(),
    applySwimlaneFieldDefinitions: vi.fn(),
    addMember: vi.fn(),
    updateMember: vi.fn(),
    removeMember: vi.fn(),
    applyColumnOrder: vi.fn(),
    applySwimlaneOrder: vi.fn(),
    reorderColumns: vi.fn(),
    reorderSwimlanes: vi.fn(),
    updateSwimlane: vi.fn(),
    removeSwimlane: vi.fn(),
    updateBoardSettings: vi.fn(),
    evictColumn: vi.fn(),
    evictSwimlane: vi.fn(),
    evictCardByUid: vi.fn(),
    mergeBoardState: vi.fn(),
    applyCardParents: vi.fn(),
    applyCardChildrenRollups: vi.fn(),
  };
}

vi.mock("../hooks/useBoard", () => ({
  useBoard: vi.fn(() => emptyBoardContext()),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

// Helper: render the palette at a given route. No BoardProvider ⇒ off-board mode.
function renderOffBoard(initialRoute: string) {
  return render(
    <MemoryRouter initialEntries={[initialRoute]}>
      <GlobalCommandPalette />
    </MemoryRouter>
  );
}

describe("GlobalCommandPalette — shell wiring", () => {
  it("⌘K opens the palette on the Dashboard route", () => {
    renderOffBoard("/");
    expect(screen.queryByLabelText("Command palette search")).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.getByLabelText("Command palette search")).toBeInTheDocument();
  });

  it("Ctrl+K opens the palette on a Group route", () => {
    renderOffBoard("/groups/42");
    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    expect(screen.getByLabelText("Command palette search")).toBeInTheDocument();
  });

  it("⌘K opens the palette on the Settings route", () => {
    renderOffBoard("/settings");
    fireEvent.keyDown(document, { key: "K", metaKey: true });
    expect(screen.getByLabelText("Command palette search")).toBeInTheDocument();
  });

  it("⌘K opens the palette on the Admin route", () => {
    renderOffBoard("/admin");
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.getByLabelText("Command palette search")).toBeInTheDocument();
  });

  it("⌘K toggles: pressing twice opens then closes", () => {
    renderOffBoard("/");
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.getByLabelText("Command palette search")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.queryByLabelText("Command palette search")).not.toBeInTheDocument();
  });

  it("⌘K fires even when focus is inside a text input (palette is itself a typing surface)", () => {
    renderOffBoard("/");
    const synthInput = document.createElement("input");
    document.body.appendChild(synthInput);
    synthInput.focus();
    fireEvent.keyDown(synthInput, { key: "k", metaKey: true });
    expect(screen.getByLabelText("Command palette search")).toBeInTheDocument();
    document.body.removeChild(synthInput);
  });

  it("bare `k` (no modifier) does NOT open the palette", () => {
    renderOffBoard("/");
    fireEvent.keyDown(document, { key: "k" });
    expect(screen.queryByLabelText("Command palette search")).not.toBeInTheDocument();
  });

  it("visiban:open-palette window event opens the palette", () => {
    renderOffBoard("/");
    expect(screen.queryByLabelText("Command palette search")).not.toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new CustomEvent("visiban:open-palette"));
    });
    expect(screen.getByLabelText("Command palette search")).toBeInTheDocument();
  });
});

describe("GlobalCommandPalette — off-board mode (no BoardProvider)", () => {
  it("shows the boards-and-actions placeholder on the Dashboard", () => {
    renderOffBoard("/");
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.getByPlaceholderText('Search boards and groups')).toBeInTheDocument();
  });

  it("shows the same boards-and-actions placeholder on Settings/Admin", () => {
    renderOffBoard("/settings");
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.getByPlaceholderText('Search boards and groups')).toBeInTheDocument();
  });

  it("lists boards (fetched via listAllBoards) in the results", async () => {
    renderOffBoard("/");
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    await waitFor(() => {
      expect(screen.getByText("Q2 Roadmap")).toBeInTheDocument();
      expect(screen.getByText("Login & Onboarding")).toBeInTheDocument();
    });
  });

  it("does NOT surface board-scoped actions off-board (Filter: assigned to me, Open full history, Open board settings)", async () => {
    renderOffBoard("/");
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    await waitFor(() => {
      expect(screen.getByText("Q2 Roadmap")).toBeInTheDocument();
    });
    expect(screen.queryByText("Filter: assigned to me")).not.toBeInTheDocument();
    expect(screen.queryByText("Open full history")).not.toBeInTheDocument();
    expect(screen.queryByText("Open board settings")).not.toBeInTheDocument();
  });

  it("surfaces the route-agnostic Show keyboard shortcuts action off-board", async () => {
    renderOffBoard("/");
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    await waitFor(() => {
      expect(screen.getByText("Show keyboard shortcuts")).toBeInTheDocument();
    });
  });
});

describe("GlobalCommandPalette — page actions (#3024)", () => {
  const withdraw: Array<() => void> = [];
  afterEach(() => { act(() => withdraw.splice(0).forEach((fn) => fn())); });
  const publish = (...actions: Parameters<typeof publishPageActions>[0]) => {
    act(() => { withdraw.push(publishPageActions(actions)); });
  };
  const openPalette = () => fireEvent.keyDown(document, { key: "k", metaKey: true });
  const optionNames = () => screen.getAllByRole("option").map((o) => o.textContent);

  it("lists them first under Actions on an empty query, and runs the chosen one after closing", async () => {
    const run = vi.fn();
    publish({ id: "new-board", label: "New board", run }, { id: "import-board", label: "Import board", run: vi.fn() });
    renderOffBoard("/");
    openPalette();
    await screen.findByText("Q2 Roadmap");
    expect(optionNames().slice(2)).toEqual(["New board", "Import board", "Show keyboard shortcuts?"]);
    fireEvent.click(screen.getByRole("option", { name: "New board" }));
    expect(screen.queryByLabelText("Command palette search")).not.toBeInTheDocument();
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  });

  it("keeps the palette open on a disabled action and announces why", async () => {
    const run = vi.fn();
    publish({ id: "new-group", label: "New group", disabledReason: "Not in the demo.", run });
    renderOffBoard("/");
    openPalette();
    const option = await screen.findByRole("option", { name: /New group/ });
    expect(option).toHaveAttribute("aria-disabled", "true");
    expect(option).toHaveAccessibleDescription("Not in the demo.");
    fireEvent.click(option);
    expect(screen.getByLabelText("Command palette search")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Not in the demo.");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(run).not.toHaveBeenCalled();
  });

  it("disables them when opened over a dialog the page does not own, and not once it is gone", async () => {
    const run = vi.fn();
    publish({ id: "new-board", label: "New board", run }, { id: "new-group", label: "New group", disabledReason: "Not in the demo.", run });
    renderOffBoard("/");
    const overlay = document.body.appendChild(document.createElement("div"));
    overlay.setAttribute("aria-modal", "true");
    openPalette();
    const option = await screen.findByRole("option", { name: /New board/ });
    expect(option).toHaveAttribute("aria-disabled", "true");
    expect(option).toHaveAccessibleDescription("Close the open dialog first");
    // The page's own reason wins.
    expect(screen.getByRole("option", { name: /New group/ })).toHaveAccessibleDescription("Not in the demo.");
    // A repeat open event must not re-read the DOM, which now holds the palette too.
    fireEvent(window, new Event("visiban:open-palette"));
    fireEvent.click(option);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(run).not.toHaveBeenCalled();
    overlay.remove();
    openPalette();
    openPalette();
    expect(await screen.findByRole("option", { name: "New board" })).not.toHaveAttribute("aria-disabled", "true");
  });

  it("drops them once the page withdraws them", async () => {
    publish({ id: "new-board", label: "New board", run: vi.fn() });
    renderOffBoard("/");
    openPalette();
    expect(await screen.findByRole("option", { name: "New board" })).toBeInTheDocument();
    act(() => withdraw.splice(0).forEach((fn) => fn()));
    expect(screen.queryByRole("option", { name: "New board" })).not.toBeInTheDocument();
  });

  it("never offers them on a board", async () => {
    const { useBoard } = await import("../hooks/useBoard");
    vi.mocked(useBoard).mockReturnValue({ ...emptyBoardContext(), unavailable: false, board: { id: 5, name: "Test Board", cards: [], columns: [], swimlanes: [], labels: [], memberships: [] } as unknown as BoardFull, getLastFullFetchAt: () => null });
    publish({ id: "new-board", label: "New board", run: vi.fn() });
    try {
      render(
        <MemoryRouter initialEntries={["/boards/5"]}>
          <BoardProvider>
            <GlobalCommandPalette />
          </BoardProvider>
        </MemoryRouter>
      );
      openPalette();
      expect(screen.getByRole("option", { name: /Open full history/ })).toBeInTheDocument();
      expect(screen.queryByRole("option", { name: "New board" })).not.toBeInTheDocument();
    } finally {
      vi.mocked(useBoard).mockImplementation(() => ({ ...emptyBoardContext(), unavailable: false, getLastFullFetchAt: () => null }));
    }
  });

  it("a page that publishes later keeps its actions when the earlier one unmounts", () => {
    publish({ id: "a", label: "Earlier", run: vi.fn() });
    publish({ id: "b", label: "Later", run: vi.fn() });
    act(() => { withdraw.shift()!(); });
    renderOffBoard("/");
    openPalette();
    expect(screen.getByRole("option", { name: "Later" })).toBeInTheDocument();
  });
});

describe("GlobalCommandPalette — board mode (inside BoardProvider)", () => {
  // A minimal BoardFull stub good enough for the palette to render card
  // results. We stub useBoard above; instead of the hook's default return,
  // this test re-stubs it per-case via the doMock pattern.
  const boardFixture: BoardFull = {
    id: 5,
    uid: "bd-5",
    name: "Test Board",
    group: null,
    group_name: null,
    is_starred: false,
    current_user_role: "admin",
    cards: [
      {
        id: 100,
        uid: "c-100",
        column: 10,
        swimlane: 1,
        title: "Fix login redirect loop",
        description: "",
        priority: "high",
        assignee: null,
        labels: [],
        due_date: null,
        weight: 0,
        position: 0,
        created_by: null,
        created_at: "2026-04-17T00:00:00Z",
        updated_at: "2026-04-17T00:00:00Z",
        last_moved_at: null,
        attachment_count: 0,
        checklist_total: 0,
        checklist_done: 0,
        is_stale: false,
        archived_at: null,
        version: 1,
        custom_field_values: [],
        blocker_count: 0,
      },
    ],
    columns: [{ id: 10, uid: "col-10", name: "In Progress" } as never],
    swimlanes: [],
    labels: [],
    memberships: [],
    is_wip_hard_enforced: false,
    // Minimum other fields — cast to any because BoardFull has many fields we
    // don't need to realistically populate for the palette to render.
  } as unknown as BoardFull;

  it("surfaces board-scoped actions and cards when the board context is populated", async () => {
    const { useBoard } = await import("../hooks/useBoard");
    vi.mocked(useBoard).mockReturnValue({ ...emptyBoardContext(), unavailable: false, board: boardFixture, getLastFullFetchAt: () => null });

    act(() => publishAdvancedFiltersBoard(5));
    render(
      <MemoryRouter initialEntries={["/boards/5"]}>
        <BoardProvider>
          <GlobalCommandPalette />
        </BoardProvider>
      </MemoryRouter>
    );
    fireEvent.keyDown(document, { key: "k", metaKey: true });

    // Placeholder reflects the board surface.
    expect(screen.getByPlaceholderText(/search cards/i)).toBeInTheDocument();

    // Board card is listed under Cards section.
    expect(screen.getByText("Fix login redirect loop")).toBeInTheDocument();

    // Board-scoped actions are visible.
    expect(screen.getByText("Filter: assigned to me")).toBeInTheDocument();
    expect(screen.getByText("Open board settings")).toBeInTheDocument();
  });

  // #3543: no filter bar (Summary, Analytics, History, Children, Lens) or another board's: not listed.
  it("omits Filter: assigned to me where no filter bar is drawn", async () => {
    const { useBoard } = await import("../hooks/useBoard");
    vi.mocked(useBoard).mockReturnValue({ ...emptyBoardContext(), unavailable: false, board: boardFixture, getLastFullFetchAt: () => null });
    act(() => publishAdvancedFiltersBoard(null));
    render(
      <MemoryRouter initialEntries={["/boards/5"]}>
        <BoardProvider>
          <GlobalCommandPalette />
        </BoardProvider>
      </MemoryRouter>
    );
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.getByText("Open board settings")).toBeInTheDocument();
    expect(screen.queryByText("Filter: assigned to me")).not.toBeInTheDocument();
    act(() => publishAdvancedFiltersBoard(99));
    expect(screen.queryByText("Filter: assigned to me")).not.toBeInTheDocument();
    act(() => publishAdvancedFiltersBoard(5));
    expect(screen.getByText("Filter: assigned to me")).toBeInTheDocument();
    act(() => publishAdvancedFiltersBoard(null));
  });

  it("hides Open board settings from an admin while previewing as a member (#3202)", async () => {
    const { useBoard } = await import("../hooks/useBoard");
    vi.mocked(useBoard).mockReturnValue({ ...emptyBoardContext(), unavailable: false, board: { ...boardFixture, current_user_role: "admin" } as BoardFull, getLastFullFetchAt: () => null });
    const renderPalette = (previewing: boolean) => render(
      <MemoryRouter initialEntries={["/boards/5"]}>
        <BoardProvider>
          <GlobalCommandPalette previewing={previewing} />
        </BoardProvider>
      </MemoryRouter>
    );
    const first = renderPalette(false);
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.getByText("Open board settings")).toBeInTheDocument();
    first.unmount();
    renderPalette(true);
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.getByText("Open full history")).toBeInTheDocument();
    expect(screen.queryByText("Open board settings")).not.toBeInTheDocument();
  });

  it("dispatches visiban:open-card when a card result is activated", async () => {
    const { useBoard } = await import("../hooks/useBoard");
    vi.mocked(useBoard).mockReturnValue({ ...emptyBoardContext(), unavailable: false, board: boardFixture, getLastFullFetchAt: () => null });

    const spy = vi.fn();
    window.addEventListener("visiban:open-card", spy as EventListener);

    render(
      <MemoryRouter initialEntries={["/boards/5"]}>
        <BoardProvider>
          <GlobalCommandPalette />
        </BoardProvider>
      </MemoryRouter>
    );
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    fireEvent.click(screen.getByText("Fix login redirect loop"));

    expect(spy).toHaveBeenCalledTimes(1);
    const event = spy.mock.calls[0][0] as CustomEvent<{ cardId: number }>;
    expect(event.detail.cardId).toBe(100);

    window.removeEventListener("visiban:open-card", spy as EventListener);
  });
  // #2059 — the palette resolves its card target by asking the board over a
  // window event as it opens, capturing the focused card first, and runs card
  // commands by dispatching visiban:card-action.
  it("shows each column's rules on the Move card to… choices (#3211)", async () => {
    const { useBoard } = await import("../hooks/useBoard");
    const board = { ...boardFixture, staleness_threshold_days: 14, custom_field_definitions: [], columns: [{ id: 10, uid: "col-10", name: "In Progress", wip_limit: 5, is_done: false, policy: null } as never] } as BoardFull;
    vi.mocked(useBoard).mockReturnValue({ ...emptyBoardContext(), unavailable: false, board, getLastFullFetchAt: () => null });
    const face = document.createElement("div");
    face.setAttribute("data-card-id", "100");
    face.tabIndex = 0;
    document.body.appendChild(face);
    face.focus();
    const onQuery = (ev: Event) => {
      (ev as CustomEvent).detail.response = {
        cardIds: [100], source: "focused", summary: "Fix login redirect loop",
        actions: [{ id: "move", label: "Move card to…", enabled: true }],
      };
    };
    window.addEventListener("visiban:card-target-query", onQuery);
    try {
      render(
        <MemoryRouter initialEntries={["/boards/5"]}>
          <BoardProvider>
            <GlobalCommandPalette />
          </BoardProvider>
        </MemoryRouter>
      );
      fireEvent.keyDown(face, { key: "k", metaKey: true });
      fireEvent.click(screen.getByRole("option", { name: /^Move card to…/ }));
      const option = screen.getByRole("option", { name: /^In Progress/ });
      expect(option).toHaveAccessibleDescription(/WIP limit 5/);
    } finally {
      window.removeEventListener("visiban:card-target-query", onQuery);
      face.remove();
    }
  });

  it("asks the board for the card target with the focused card, and dispatches card actions", async () => {
    const { useBoard } = await import("../hooks/useBoard");
    vi.mocked(useBoard).mockReturnValue({ ...emptyBoardContext(), unavailable: false, board: boardFixture, getLastFullFetchAt: () => null });

    const face = document.createElement("div");
    face.setAttribute("data-card-id", "100");
    face.tabIndex = 0;
    document.body.appendChild(face);
    face.focus();

    const queries: { focusedCardId?: number | null; cardIds?: number[] }[] = [];
    const onQuery = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      queries.push({ ...detail });
      detail.response = {
        cardIds: detail.cardIds ?? [100], source: detail.cardIds ? "result" : "focused", summary: "Fix login redirect loop",
        actions: [{ id: "archive", label: "Archive card", enabled: true }],
      };
    };
    const onAction = vi.fn();
    window.addEventListener("visiban:card-target-query", onQuery);
    window.addEventListener("visiban:card-action", onAction);
    try {
      render(
        <MemoryRouter initialEntries={["/boards/5"]}>
          <BoardProvider>
            <GlobalCommandPalette />
          </BoardProvider>
        </MemoryRouter>
      );
      fireEvent.keyDown(face, { key: "k", metaKey: true });
      expect(queries[0]).toEqual({ focusedCardId: 100 });
      expect(screen.getByTestId("palette-card-target")).toHaveTextContent("Acting on Fix login redirect loop");
      fireEvent.click(screen.getByRole("option", { name: /^Archive card/ }));
      expect(onAction).toHaveBeenCalledTimes(1);
      expect((onAction.mock.calls[0][0] as CustomEvent).detail).toEqual({ cardIds: [100], action: "archive" });

      // Drill-in on a card result asks for that card explicitly.
      fireEvent.keyDown(document, { key: "k", metaKey: true });
      const input = screen.getByLabelText("Command palette search");
      fireEvent.change(input, { target: { value: "Fix login" } });
      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "ArrowRight" });
      expect(queries[queries.length - 1]).toEqual({ cardIds: [100] });
    } finally {
      window.removeEventListener("visiban:card-target-query", onQuery);
      window.removeEventListener("visiban:card-action", onAction);
      face.remove();
    }
  });

  it("a focused control inside a card face (its selection checkbox) is not a focused-card target", async () => {
    const { useBoard } = await import("../hooks/useBoard");
    vi.mocked(useBoard).mockReturnValue({ ...emptyBoardContext(), unavailable: false, board: boardFixture, getLastFullFetchAt: () => null });
    const face = document.createElement("div");
    face.setAttribute("data-card-id", "100");
    const checkbox = document.createElement("div");
    checkbox.setAttribute("role", "checkbox");
    checkbox.tabIndex = 0;
    face.appendChild(checkbox);
    document.body.appendChild(face);
    checkbox.focus();
    const queries: unknown[] = [];
    const onQuery = (ev: Event) => { queries.push({ ...(ev as CustomEvent).detail }); };
    window.addEventListener("visiban:card-target-query", onQuery);
    try {
      render(
        <MemoryRouter initialEntries={["/boards/5"]}>
          <BoardProvider>
            <GlobalCommandPalette />
          </BoardProvider>
        </MemoryRouter>
      );
      fireEvent.keyDown(checkbox, { key: "k", metaKey: true });
      // The board then falls back to the selection.
      expect(queries[0]).toEqual({ focusedCardId: null });
    } finally {
      window.removeEventListener("visiban:card-target-query", onQuery);
      face.remove();
    }
  });

  it("does not ask for a card target off-board", () => {
    const onQuery = vi.fn();
    window.addEventListener("visiban:card-target-query", onQuery);
    try {
      renderOffBoard("/");
      act(() => { window.dispatchEvent(new CustomEvent("visiban:open-palette")); });
      expect(onQuery).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("visiban:card-target-query", onQuery);
    }
  });
});
