/** ⌘K board view commands (#3174): Show column rules (omitted for admins) and Open Advanced filters. */
import { act, render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { MemoryRouter } from "react-router-dom";
import GlobalCommandPalette from "../components/Common/GlobalCommandPalette";
import { BoardProvider } from "../contexts/BoardContext";
import type { BoardContextType } from "../contexts/BoardContext";
import type { BoardFull } from "../types";
import { publishPageActions } from "../utils/pageActions";
import { publishAdvancedFiltersBoard, publishColumnRulesSwitch, OPEN_ADVANCED_FILTERS_EVENT, TOGGLE_COLUMN_RULES_EVENT } from "../utils/columnRulesSwitchStore";

vi.mock("../api/boards", () => ({
  listAllBoards: vi.fn(() => Promise.resolve([])),
  getBoardFull: vi.fn(() => Promise.reject(new Error("not used"))),
}));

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

const board = {
  id: 5, uid: "bd-5", name: "Test Board", group: null, group_name: null, is_starred: false,
  current_user_role: "member", cards: [], columns: [], swimlanes: [], labels: [], default_preset: null,
} as unknown as BoardFull;

async function renderOnBoard(route = "/boards/5") {
  const { useBoard } = await import("../hooks/useBoard");
  vi.mocked(useBoard).mockReturnValue({ ...emptyBoardContext(), unavailable: false, board, getLastFullFetchAt: () => null });
  render(
    <MemoryRouter initialEntries={[route]}>
      <BoardProvider>
        <GlobalCommandPalette />
      </BoardProvider>
    </MemoryRouter>,
  );
  fireEvent.keyDown(document, { key: "k", metaKey: true });
}

describe("GlobalCommandPalette — board view commands (#3174)", () => {
  const toggle = vi.fn();
  const advanced = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    window.addEventListener(TOGGLE_COLUMN_RULES_EVENT, toggle);
    window.addEventListener(OPEN_ADVANCED_FILTERS_EVENT, advanced);
  });
  afterEach(() => {
    window.removeEventListener(TOGGLE_COLUMN_RULES_EVENT, toggle);
    window.removeEventListener(OPEN_ADVANCED_FILTERS_EVENT, advanced);
    act(() => { publishColumnRulesSwitch(null); publishAdvancedFiltersBoard(null); });
  });

  it("omits Show column rules when nothing is published (a board admin), but keeps Open Advanced filters", async () => {
    act(() => publishAdvancedFiltersBoard(5));
    await renderOnBoard();
    expect(screen.queryByText(/column rules$/)).not.toBeInTheDocument();
    expect(screen.getByText("Open Advanced filters")).toBeInTheDocument();
  });

  it("offers Show column rules to a reader and toggles the switch", async () => {
    act(() => publishColumnRulesSwitch({ boardId: 5, checked: false, locked: false }));
    await renderOnBoard();
    fireEvent.click(screen.getByText("Show column rules"));
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("says Hide column rules when the switch is on, and ignores another board's switch", async () => {
    act(() => publishColumnRulesSwitch({ boardId: 5, checked: true, locked: false }));
    await renderOnBoard();
    expect(screen.getByText("Hide column rules")).toBeInTheDocument();
    act(() => publishColumnRulesSwitch({ boardId: 99, checked: true, locked: false }));
    expect(screen.queryByText(/column rules$/)).not.toBeInTheDocument();
  });

  it("lists it disabled with the reason when the board's lock decides", async () => {
    act(() => publishColumnRulesSwitch({ boardId: 5, checked: false, locked: true }));
    await renderOnBoard();
    fireEvent.click(screen.getByText("Show column rules"));
    expect(toggle).not.toHaveBeenCalled();
    expect(screen.getAllByText(/This board always shows column rules/).length).toBeGreaterThan(0);
  });

  it("omits Open Advanced filters where no Filters panel is drawn, or another board's is (#3537)", async () => {
    await renderOnBoard();
    expect(screen.queryByText("Open Advanced filters")).not.toBeInTheDocument();
    act(() => publishAdvancedFiltersBoard(99));
    expect(screen.queryByText("Open Advanced filters")).not.toBeInTheDocument();
  });

  it("Open Advanced filters dispatches after the palette closes", async () => {
    act(() => publishAdvancedFiltersBoard(5));
    vi.useFakeTimers();
    try {
      await renderOnBoard();
      fireEvent.click(screen.getByText("Open Advanced filters"));
      expect(advanced).not.toHaveBeenCalled();
      act(() => { vi.runAllTimers(); });
      expect(advanced).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("GlobalCommandPalette — the board view's page commands (#3336)", () => {
  const run = vi.fn();
  let withdraw = () => {};
  beforeEach(() => { vi.clearAllMocks(); withdraw = publishPageActions([{ id: "add-column", label: "Add column…", onBoard: true, run }]); });
  afterEach(() => { act(() => withdraw()); });

  it("offers a published command on a board and runs it after the palette closes", async () => {
    vi.useFakeTimers();
    try {
      await renderOnBoard();
      fireEvent.click(screen.getByText("Add column…"));
      expect(run).not.toHaveBeenCalled();
      act(() => { vi.runAllTimers(); });
      expect(run).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers nothing when the board view publishes nothing", async () => {
    act(() => withdraw());
    await renderOnBoard();
    expect(screen.queryByText("Add column…")).not.toBeInTheDocument();
  });
});
