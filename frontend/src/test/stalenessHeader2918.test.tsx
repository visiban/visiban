import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, renderHook } from "@testing-library/react";
import { staleClockPopoverNote } from "../utils/staleness";
import StalenessPill from "../components/Board/StalenessPill";
import { useStaleThresholdRefetch } from "../hooks/useStaleThresholdRefetch";
import type { BoardFull, Column } from "../types";

const open = () => fireEvent.click(screen.getByTestId("column-stale-pill"));

describe("StalenessPill (#2918)", () => {
  it("names a custom number, and offers admins both actions", () => {
    const change = vi.fn();
    const all = vi.fn();
    render(<StalenessPill columnName="Review" days={14} boardDays={7} isAdmin onChangeColumn={change} onEditAll={all} />);
    expect(screen.getByRole("button", { name: "Stale 14d, Stale after 14 days, Review" })).toHaveTextContent("Stale after 14 days");
    open();
    expect(screen.getByRole("dialog", { name: "Cards go stale after 14 days without movement" })).toHaveTextContent("Set on this column. Board default is 7 days.");
    expect(screen.getByRole("dialog")).toHaveTextContent(staleClockPopoverNote("Review"));
    fireEvent.click(screen.getByRole("button", { name: "Change for Review" }));
    expect(change).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    open();
    fireEvent.click(screen.getByRole("button", { name: "Edit all columns" }));
    expect(all).toHaveBeenCalled();
  });

  it("offers every reader Show stale cards, and the phone pill is icon only with a 44px hit area", () => {
    const show = vi.fn();
    render(<StalenessPill phone columnName="Review" days={14} boardDays={7} isAdmin={false} onShowStale={show} />);
    const pill = screen.getByTestId("column-stale-pill");
    expect(pill).toHaveTextContent("");
    expect(pill.className).toContain("w-11");
    expect(pill.className).toContain("h-11");
    expect(screen.getByTestId("column-stale-pill-drawn").className).toContain("w-6");
    // #3060: only the horizontal margin is negative. -m-2.5 also pulled the 44px box 10px off its row's midline.
    expect(pill.className).toContain("-mx-1");
    expect(pill.className).not.toContain("-m-2.5");
    open();
    expect(screen.queryByRole("button", { name: /Change for/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show stale cards" }));
    expect(show).toHaveBeenCalled();
  });

  it("says an empty column has no cards right now", () => {
    render(<StalenessPill columnName="Proposal" days={14} boardDays={7} isAdmin={false} cardCount={0} />);
    open();
    expect(screen.getByTestId("column-stale-empty")).toHaveTextContent("No cards in Proposal right now.");
  });

  it("never-stale popover reads the canvas copy: no clock sentence, no count line, admin links", () => {
    render(<StalenessPill columnName="Backlog" days={null} boardDays={7} isAdmin cardCount={0} onChangeColumn={vi.fn()} onEditAll={vi.fn()} />);
    open();
    const dialog = screen.getByRole("dialog", { name: "Never goes stale" });
    expect(dialog).toHaveTextContent("Cards in Backlog show no stale label or aging color, however long they wait. Board default is 7 days.");
    expect(dialog).not.toHaveTextContent("Set on this column");
    expect(dialog).not.toHaveTextContent("The clock starts");
    expect(screen.queryByTestId("column-stale-empty")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change for Backlog" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit all columns" })).toBeInTheDocument();
  });

  it("adds the stale-now count line after the clock sentence: plural, singular, zero (#3056)", () => {
    const { rerender } = render(<StalenessPill columnName="Commit" days={14} boardDays={7} isAdmin={false} cardCount={5} staleCount={3} />);
    open();
    expect(screen.getByTestId("column-stale-count")).toHaveTextContent("3 cards in Commit are stale now.");
    expect(screen.getByRole("dialog").textContent).toMatch(/doesn't restart it\.3 cards in Commit/);
    rerender(<StalenessPill columnName="Commit" days={14} boardDays={7} isAdmin={false} cardCount={5} staleCount={1} />);
    expect(screen.getByTestId("column-stale-count")).toHaveTextContent(/^1 card in Commit is stale now\.$/);
    rerender(<StalenessPill columnName="Commit" days={14} boardDays={7} isAdmin={false} cardCount={5} staleCount={0} />);
    expect(screen.getByTestId("column-stale-count")).toHaveTextContent("0 cards in Commit are stale now.");
  });

  it("never popover has no count line and does not offer Show stale cards even when the handler is passed (#3056)", () => {
    render(<StalenessPill columnName="Backlog" days={null} boardDays={7} isAdmin cardCount={4} staleCount={2} onShowStale={vi.fn()} onChangeColumn={vi.fn()} onEditAll={vi.fn()} />);
    open();
    expect(screen.queryByTestId("column-stale-count")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show stale cards" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change for Backlog" })).toBeInTheDocument();
  });

  it("reads a pre-1.3 board default of 0 as 1 day (#3056)", () => {
    render(<StalenessPill columnName="Review" days={14} boardDays={0} isAdmin={false} />);
    open();
    expect(screen.getByRole("dialog")).toHaveTextContent("Board default is 1 day.");
    expect(screen.getByRole("dialog")).not.toHaveTextContent("0 days");
  });

  it("hover tooltip names the number or never, and that it is set on this column (#3056)", async () => {
    const { rerender } = render(<StalenessPill columnName="Review" days={14} boardDays={7} isAdmin={false} />);
    fireEvent.mouseEnter(screen.getByTestId("column-stale-pill"));
    expect(await screen.findByText("Cards go stale after 14 days without movement (set on this column)")).toBeInTheDocument();
    rerender(<StalenessPill columnName="Review" days={null} boardDays={7} isAdmin={false} />);
    fireEvent.mouseLeave(screen.getByTestId("column-stale-pill"));
    fireEvent.mouseEnter(screen.getByTestId("column-stale-pill"));
    expect(await screen.findByText("Never goes stale (set on this column)")).toBeInTheDocument();
  });

  it("uses the singular for a 1-day threshold and board default", () => {
    render(<StalenessPill columnName="Review" days={1} boardDays={1} isAdmin={false} />);
    expect(screen.getByRole("button", { name: "Stale 1d, Review: Cards go stale after 1 day without movement" })).toBeInTheDocument();
    open();
    expect(screen.getByRole("dialog", { name: "Cards go stale after 1 day without movement" })).toHaveTextContent("Set on this column. Board default is 1 day.");
  });

  it("lifts the popover actions to 44px below sm and on coarse pointers", () => {
    render(<StalenessPill columnName="Review" days={14} boardDays={7} isAdmin onChangeColumn={vi.fn()} onShowStale={vi.fn()} />);
    open();
    const cls = screen.getByRole("button", { name: "Show stale cards" }).className;
    expect(cls).toContain("max-sm:min-h-11");
    expect(cls).toContain("[@media(pointer:coarse)]:min-h-11");
  });

  it("tells a member only admins can change a never-stale column", () => {
    render(<StalenessPill columnName="Parked" days={null} boardDays={7} isAdmin={false} />);
    open();
    expect(screen.getByRole("dialog", { name: "Never goes stale" })).toHaveTextContent("Only board admins can change this.");
    expect(screen.queryByRole("button", { name: /Change for/ })).not.toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

const column = (over: Partial<Column>) => ({ id: 1, is_done: false, never_stale: false, staleness_threshold_days: null, ...over }) as Column;
const board = (columns: Column[], days = 7, id = 1) => ({ id, columns, staleness_threshold_days: days }) as BoardFull;

describe("useStaleThresholdRefetch (#2918)", () => {
  const run = (first: BoardFull | null, next: BoardFull | null) => {
    const reload = vi.fn();
    const hook = renderHook(({ b }) => useStaleThresholdRefetch(b, reload), { initialProps: { b: first } });
    hook.rerender({ b: next });
    return reload;
  };

  it.each([
    ["a column's days", board([column({})]), board([column({ staleness_threshold_days: 14 })])],
    ["never stale", board([column({})]), board([column({ never_stale: true })])],
    ["done", board([column({})]), board([column({ is_done: true })])],
    ["the board default", board([column({})]), board([column({})], 10)],
  ])("refetches when %s changes", (_name, a, b) => {
    expect(run(a, b)).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["nothing effective changed", board([column({ staleness_threshold_days: 14 })]), board([column({ staleness_threshold_days: 14 })], 10)],
    ["a column was added", board([column({})]), board([column({}), column({ id: 2 })])],
    ["the board switched", board([column({})]), board([column({ never_stale: true })], 7, 2)],
    ["there was no board", null, board([column({})])],
  ])("does not refetch when %s", (_name, a, b) => {
    expect(run(a, b)).not.toHaveBeenCalled();
  });
});
