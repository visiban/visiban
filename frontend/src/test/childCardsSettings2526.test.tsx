import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ChildCardsSettings from "../components/Board/ChildCardsSettings";
import { getDefaultChildBoardOptions } from "../api/boards";

vi.mock("../api/boards", () => ({
  getChildrenSettingBlockers: vi.fn().mockResolvedValue({ child_cards: 0, parent_cards: 0, default_of: [] }),
  getDefaultChildBoardOptions: vi.fn().mockResolvedValue({ boards: [{ id: 7, name: "Seven" }], boards_total: 1 }),
}));

const base = { id: 1, default_child_board: null, parent_name_singular: "", parent_name_plural: "" };

// #2526: onUpdate may return a promise; a rejection must not escape as an unhandled rejection.
describe("ChildCardsSettings onUpdate handling (#2526)", () => {
  const unhandled = vi.fn();
  beforeEach(() => {
    unhandled.mockClear();
    process.on("unhandledRejection", unhandled);
  });
  // afterEach so the listener is removed even when an assertion throws.
  afterEach(() => {
    process.off("unhandledRejection", unhandled);
  });

  it("passes the toggle patch to onUpdate and swallows a rejection", async () => {
    const onUpdate = vi.fn().mockRejectedValue(new Error("boom"));
    render(<ChildCardsSettings board={{ ...base, cards_can_have_children: false }} onUpdate={onUpdate} />);
    const toggle = await screen.findByRole("switch");
    await userEvent.setup().click(toggle);
    expect(onUpdate).toHaveBeenCalledWith({ cards_can_have_children: true });
    await new Promise((r) => setTimeout(r, 20));
    expect(unhandled).not.toHaveBeenCalled();
  });

  it("saves the default child board through the same guarded path", async () => {
    const onUpdate = vi.fn().mockRejectedValue(new Error("boom"));
    const user = userEvent.setup();
    render(<ChildCardsSettings board={{ ...base, cards_can_have_children: true }} onUpdate={onUpdate} />);
    await user.click((await screen.findAllByRole("combobox"))[0]);
    await user.click(await screen.findByRole("option", { name: "Seven" }));
    expect(onUpdate).toHaveBeenCalledWith({ default_child_board: 7 });
    await new Promise((r) => setTimeout(r, 20));
    expect(unhandled).not.toHaveBeenCalled();
  });
});

// #2720: a failed refetch must not leave the last response's unavailable total behind.
describe("ChildCardsSettings unavailable cap after a failed refetch (#2720)", () => {
  it("drops the unavailable cap line when the options refetch fails", async () => {
    const opts = vi.mocked(getDefaultChildBoardOptions);
    opts.mockClear(); // earlier tests in this file share the mock
    opts.mockResolvedValueOnce({
      boards: [{ id: 7, name: "Seven" }],
      boards_total: 1,
      unavailable: [{ id: 9, name: "Nine", reason: "no_swimlane" }],
      unavailable_total: 140,
    } as never);
    opts.mockRejectedValueOnce(new Error("boom"));
    const onUpdate = vi.fn();
    const { rerender } = render(<ChildCardsSettings board={{ ...base, cards_can_have_children: true }} onUpdate={onUpdate} />);
    expect(await screen.findByTestId("default-child-board-unavailable-cap")).toHaveTextContent("Showing 1 of 140 boards that can't take children yet");
    rerender(<ChildCardsSettings board={{ ...base, cards_can_have_children: false }} onUpdate={onUpdate} />);
    rerender(<ChildCardsSettings board={{ ...base, cards_can_have_children: true }} onUpdate={onUpdate} />);
    await waitFor(() => expect(opts).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId("default-child-board-unavailable-cap")).toBeNull());
  });
});
