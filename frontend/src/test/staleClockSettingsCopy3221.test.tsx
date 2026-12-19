import { useState } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import BoardSettingsStalenessSection from "../components/Board/BoardSettingsStalenessSection";
import ColumnStalenessField from "../components/Board/ColumnStalenessField";
import { EMPTY_STALENESS_DRAFT } from "../utils/stalenessSettings";
import type { BoardFull } from "../types";
import { staleClockBoardNote, staleClockColumnNote, staleClockNote, staleClockPopoverNote } from "../utils/staleness";

vi.mock("../api/boards", () => ({ getStalenessChanges: vi.fn().mockResolvedValue([]), updateColumn: vi.fn(), saveColumnConfiguration: vi.fn() }));

// #3221: the settings strings come from one helper and name the release-from-planned start.
const board = {
  id: 1, staleness_threshold_days: 7, columns: [{ id: 1, name: "Review", is_done: false, position: 0 }], cards: [],
} as unknown as BoardFull;

function Section() {
  const [draft, setDraft] = useState(EMPTY_STALENESS_DRAFT);
  return <BoardSettingsStalenessSection board={board} isAdmin draft={draft} onDraftChange={setDraft} onSaveBoardDays={async () => {}} onSaveColumn={async () => {}} />;
}

describe("stale clock settings copy (#3221)", () => {
  it("every helper names the release-from-planned start", () => {
    for (const text of [staleClockColumnNote(), staleClockBoardNote(), staleClockPopoverNote("Review"), staleClockNote("Dec 3")]) {
      expect(text).toContain("released from planned");
    }
  });

  it("ColumnStalenessField renders the column note", () => {
    const { container } = render(
      <ColumnStalenessField idPrefix="t" days="" never={false} onDaysChange={() => {}} onNeverChange={() => {}} onBlur={() => {}}
        onEnter={() => {}} error={null} boardDays={7} isDone={false} inputRef={null} />,
    );
    expect(container.textContent).toContain(staleClockColumnNote());
  });

  it("BoardSettingsStalenessSection renders the board note", () => {
    const { container } = render(<Section />);
    expect(container.textContent).toContain(staleClockBoardNote());
  });
});
