import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import ShowChips, { ToolbarShowChips } from "../components/Board/ShowChips";

const counts = { all: 3, overdue: 1, stale: 1, due_soon: 0 };
const TEXT = "Past the stale threshold of the card's column";

describe("Stale chip tooltip (#2918, #2913 AC-12)", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["toolbar", <ToolbarShowChips active="all" counts={counts} onChange={vi.fn()} />],
    ["phone row", <ShowChips phone active="all" counts={counts} onChange={vi.fn()} columnCount={1} laneCount={1} cardCount={3} />],
  ])("states its meaning on keyboard focus (%s)", (_, chips) => {
    vi.useFakeTimers();
    render(chips);
    const stale = screen.getByRole("button", { name: /Stale/ });
    expect(stale.hasAttribute("title")).toBe(false);
    fireEvent.focus(stale);
    act(() => { vi.advanceTimersByTime(300); });
    const tip = screen.getByRole("tooltip");
    expect(tip.textContent).toBe(TEXT);
    expect(stale.getAttribute("aria-describedby")).toBe(tip.id);
    fireEvent.blur(stale);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
