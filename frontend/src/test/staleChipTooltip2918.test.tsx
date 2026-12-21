import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { ToolbarShowChips } from "../components/Board/ShowChips";

const counts = { all: 3, overdue: 1, stale: 1, due_soon: 0 };
const TEXT = "Past their own column's threshold. Columns that never go stale, and done columns, never count.";

describe("Stale chip tooltip (#2918, #2913 AC-12)", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["toolbar", <ToolbarShowChips active="all" counts={counts} onChange={vi.fn()} />],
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
