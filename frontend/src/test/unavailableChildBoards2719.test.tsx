import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ChildCardsSettings from "../components/Board/ChildCardsSettings";
import { linkableCapLine, linkableChildBoards, unavailableCapLine, unavailableOption, unavailableReasonCopy } from "../components/Card/childBoardOptionsCap";
import { getDefaultChildBoardOptions } from "../api/boards";

vi.mock("../api/boards", () => ({
  getChildrenSettingBlockers: vi.fn().mockResolvedValue({ child_cards: 0, parent_cards: 0, default_of: [] }),
  getDefaultChildBoardOptions: vi.fn(),
}));

const OPTIONS = {
  boards: [{ id: 7, name: "Seven" }],
  boards_total: 1,
  unavailable: [{ id: 9, name: "Child Board test", reason: "no_swimlane" as const }],
};

const base = { id: 1, default_child_board: null, parent_name_singular: "", parent_name_plural: "" };

beforeEach(() => {
  vi.mocked(getDefaultChildBoardOptions).mockReset().mockResolvedValue(OPTIONS);
});

describe("unavailableReasonCopy / unavailableOption (#2719)", () => {
  it("says what to fix for each reason, and still reads for one it does not know", () => {
    expect(unavailableReasonCopy("no_swimlane")).toBe("add a swimlane first");
    expect(unavailableReasonCopy("first_column_closed")).toBe("its first column doesn't allow new cards");
    expect(unavailableReasonCopy("no_column")).toBe("add a column first");
    expect(unavailableReasonCopy("something_new")).toBe("it can't take children yet");
  });

  it("makes a disabled select option whose description starts with a capital", () => {
    expect(unavailableOption({ id: 9, name: "Child Board test", reason: "no_swimlane" })).toEqual({
      value: "9", label: "Child Board test", disabled: true, description: "Add a swimlane first",
    });
  });
});

describe("unavailableCapLine (#2720)", () => {
  it("says how many are shown when the server cut the list, and nothing otherwise", () => {
    expect(unavailableCapLine(100, 130)).toBe("Showing 100 of 130 boards that can't take children yet, by name.");
    expect(unavailableCapLine(3, 3)).toBeNull();
    expect(unavailableCapLine(0, 0)).toBeNull();
    // An older server sends no total: no line, never a guess.
    expect(unavailableCapLine(100, undefined)).toBeNull();
  });
});

describe("linkableChildBoards (#2721)", () => {
  it("adds the closed-first-column boards to the chooser boards, by name, and leaves out boards with no cards to link", () => {
    expect(linkableChildBoards({
      boards: [{ id: 7, name: "Delivery", can_set_default: false }, { id: 8, name: "ops", can_set_default: false }],
      unavailable: [
        { id: 9, name: "Archive", reason: "first_column_closed" },
        { id: 10, name: "Blank", reason: "no_column" },
        { id: 11, name: "No lane", reason: "no_swimlane" },
        { id: 12, name: "Next", reason: "first_column_closed" },
      ],
    })).toEqual([{ id: 9, name: "Archive" }, { id: 7, name: "Delivery" }, { id: 12, name: "Next" }, { id: 8, name: "ops" }]);
  });

  it("is the chooser boards alone from a server that sends no unavailable list", () => {
    expect(linkableChildBoards({ boards: [{ id: 7, name: "Delivery", can_set_default: false }] })).toEqual([{ id: 7, name: "Delivery" }]);
    expect(linkableChildBoards({ boards: [] })).toEqual([]);
  });
});

describe("ChildCardsSettings default child board select (#2719)", () => {
  it("says more unavailable boards are not shown when the server cut that list, tied to the select (#2720)", async () => {
    vi.mocked(getDefaultChildBoardOptions).mockReset().mockResolvedValue({ ...OPTIONS, unavailable_total: 140 });
    render(<ChildCardsSettings board={{ ...base, cards_can_have_children: true }} onUpdate={vi.fn()} />);
    const cap = await screen.findByTestId("default-child-board-unavailable-cap");
    expect(cap).toHaveTextContent("Showing 1 of 140 boards that can't take children yet, by name.");
    const select = screen.getByRole("combobox", { name: /Default child board/ });
    expect(select.getAttribute("aria-describedby")?.split(" ")).toContain(cap.id);
  });

  it("shows no unavailable cap line when the list is complete (#2720)", async () => {
    vi.mocked(getDefaultChildBoardOptions).mockReset().mockResolvedValue({ ...OPTIONS, unavailable_total: 1 });
    render(<ChildCardsSettings board={{ ...base, cards_can_have_children: true }} onUpdate={vi.fn()} />);
    await waitFor(() => expect(getDefaultChildBoardOptions).toHaveBeenCalled());
    await screen.findByRole("combobox", { name: /Default child board/ });
    expect(screen.queryByTestId("default-child-board-unavailable-cap")).toBeNull();
  });

  it("offers the boards the admin could pick once they qualify as disabled options, after the selectable ones", async () => {
    const user = userEvent.setup();
    render(<ChildCardsSettings board={{ ...base, cards_can_have_children: true }} onUpdate={vi.fn()} />);
    const select = screen.getByRole("combobox", { name: /Default child board/ });
    await waitFor(() => expect(select.getAttribute("aria-describedby")?.split(" ")).toHaveLength(2));
    // No list beside the select any more: the reasons are in it and in its description.
    expect(screen.queryByTestId("unavailable-child-boards")).toBeNull();
    const summaryId = select.getAttribute("aria-describedby")!.split(" ")[1];
    expect(document.getElementById(summaryId)).toHaveTextContent("Unavailable: Child Board test (Add a swimlane first).");
    await user.click(select);
    expect(screen.getAllByRole("option").map((o) => o.getAttribute("aria-disabled"))).toEqual([null, null, "true"]);
    const child = screen.getByRole("option", { name: "Child Board test" });
    expect(child).toHaveAccessibleDescription("Add a swimlane first");
  });

  it("keeps a current default that no longer qualifies selectable, by name, as the current default", async () => {
    const user = userEvent.setup();
    render(<ChildCardsSettings board={{ ...base, default_child_board: 9, cards_can_have_children: true }} onUpdate={vi.fn()} />);
    const select = screen.getByRole("combobox", { name: /Default child board/ });
    await waitFor(() => expect(select).toHaveTextContent("Child Board test"));
    await user.click(select);
    const current = screen.getByRole("option", { name: "Child Board test" });
    expect(current).not.toHaveAttribute("aria-disabled");
    expect(current).toHaveAttribute("aria-selected", "true");
    expect(current).toHaveAccessibleDescription("Current default");
    expect(screen.getAllByRole("option", { name: "Child Board test" })).toHaveLength(1);
  });

  it("a failed options read shows no unavailable boards", async () => {
    vi.mocked(getDefaultChildBoardOptions).mockReset().mockRejectedValue(new Error("down"));
    const user = userEvent.setup();
    render(<ChildCardsSettings board={{ ...base, cards_can_have_children: true }} onUpdate={vi.fn()} />);
    await waitFor(() => expect(getDefaultChildBoardOptions).toHaveBeenCalled());
    const select = screen.getByRole("combobox", { name: /Default child board/ });
    await user.click(select);
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["None (ask each time)"]);
    expect(select.getAttribute("aria-describedby")?.split(" ")).toHaveLength(1);
  });
});

describe("linkableCapLine (#2724)", () => {
  const row = (id: number) => ({ id, name: `B${id}`, can_set_default: false });
  const un = (id: number) => ({ id, name: `U${id}`, reason: "first_column_closed" as const });
  it("says the list may be incomplete when boards was cut, without claiming a linkable count", () => {
    const line = linkableCapLine({ boards: [row(1), row(2)], boards_total: 150, unavailable: [] });
    expect(line).toBe("Showing 2 of 150 boards, by name. Boards you can link from may be missing.");
  });
  it("says it when only unavailable was cut", () => {
    const line = linkableCapLine({ boards: [row(1)], boards_total: 1, unavailable: [un(2)], unavailable_total: 130 });
    expect(line).toBe("Showing 1 of 130 boards that can't take children yet, by name. Boards you can link from may be missing.");
  });
  it("is null when neither list was cut or no totals are sent", () => {
    expect(linkableCapLine({ boards: [row(1)], boards_total: 1, unavailable: [un(2)], unavailable_total: 1 })).toBeNull();
    expect(linkableCapLine({ boards: [row(1)] })).toBeNull();
  });
});
