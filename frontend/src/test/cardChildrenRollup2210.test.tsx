import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { act, render, screen } from "@testing-library/react";
import CardChildrenRollup, { CardChildrenCount, CardChildrenCountSkeleton } from "../components/Card/CardChildrenRollup";
import { movementLine, relativeAge, rollupSentence, shortAge } from "../components/Card/childrenRollup";
import { carryParent } from "../hooks/useBoard";
import type { Card, CardChildrenRollupVisible } from "../types";

const NOW = Date.parse("2026-11-20T12:00:00Z");
const ago = (days: number) => new Date(NOW - days * 86_400_000).toISOString();
const r = (over: Partial<CardChildrenRollupVisible> = {}): CardChildrenRollupVisible => ({
  visible: true, total: 5, done: 2, doing: 1, todo: 1, blocked: 1, last_moved_at: ago(1), ...over,
});

describe("children rollup helpers (#2210)", () => {
  it("shortAge is the visible short form; the spoken text keeps relativeAge", () => {
    expect(shortAge(new Date(NOW - 60_000).toISOString(), NOW)).toBe("just now");
    expect(shortAge(new Date(NOW - 3 * 3_600_000).toISOString(), NOW)).toBe("3h ago");
    expect(shortAge(ago(2), NOW)).toBe("2d ago");
    expect(movementLine(r({ last_moved_at: ago(2) }), 14, NOW)).toMatchObject({ text: "Work moved 2d ago", spoken: "work moved 2 days ago" });
    expect(movementLine(r({ last_moved_at: ago(9) }), 7, NOW)).toMatchObject({ text: "Work idle 9d", spoken: "work idle 9 days" });
  });

  it("relativeAge uses the canvas wording", () => {
    expect(relativeAge(new Date(NOW - 60_000).toISOString(), NOW)).toBe("just now");
    expect(relativeAge(new Date(NOW - 3_600_000).toISOString(), NOW)).toBe("1 hour ago");
    expect(relativeAge(new Date(NOW - 5 * 3_600_000).toISOString(), NOW)).toBe("5 hours ago");
    expect(relativeAge(ago(1), NOW)).toBe("1 day ago");
    expect(relativeAge(ago(9), NOW)).toBe("9 days ago");
  });

  it("picks the movement case", () => {
    expect(movementLine(r(), 14, NOW)).toMatchObject({ text: "Work moved 1d ago", tone: "neutral", idle: false });
    expect(movementLine(r({ last_moved_at: ago(9) }), 7, NOW)).toMatchObject({ text: "Work idle 9d", tone: "warning", idle: true });
    expect(movementLine(r({ done: 5, doing: 0, todo: 0, blocked: 0 }), 7, NOW)).toMatchObject({ text: "Last work done 1d ago", tone: "success" });
    expect(movementLine(r({ done: 5, doing: 0, todo: 0, blocked: 0, last_moved_at: null }), 7, NOW).text).toBe("All done");
    expect(movementLine(r({ done: 0, doing: 0, todo: 5, blocked: 0 }), 7, NOW).text).toBe("No work started");
    expect(movementLine(r({ last_moved_at: null }), 7, NOW).text).toBe("No work started");
  });

  it("builds the accessible sentence variants", () => {
    const m = movementLine(r(), 14, NOW);
    expect(rollupSentence(r(), m)).toBe("Children: 2 of 5 done, 1 doing, 1 blocked, 1 to do, work moved 1 day ago");
    expect(rollupSentence(r({ blocked: 0, todo: 2 }), null)).toBe("Children: 2 of 5 done, 1 doing, none blocked, 2 to do");
    expect(rollupSentence(r({ done: 0, doing: 0, todo: 0, blocked: 5 }), null)).toBe("Children: all 5 blocked");
    expect(rollupSentence(r({ done: 5, doing: 0, todo: 0, blocked: 0 }), { text: "", spoken: "last done 1 day ago", tone: "success", idle: false }))
      .toBe("Children: all 5 done, last done 1 day ago");
    expect(rollupSentence(r({ total: 0, done: 0, doing: 0, todo: 0, blocked: 0 }), null)).toBe("Children: none");
    expect(rollupSentence({ visible: false, total: 3 }, null)).toBe("Children: 3 on a board you can't open");
  });
});

describe("CardChildrenRollup (#2210)", () => {
  it("comfortable: group name, both rows, one segment per child, blocked in danger", () => {
    render(<CardChildrenRollup rollup={r()} density="comfortable" stalenessDays={14} now={NOW} />);
    const group = screen.getByRole("group", { name: /^Children: 2 of 5 done/ });
    expect(group).toHaveClass("border-t", "border-line");
    expect(group.querySelectorAll("[data-segment]")).toHaveLength(5);
    expect([...group.querySelectorAll("[data-segment]")].map((s) => s.getAttribute("data-segment")))
      .toEqual(["todo", "blocked", "doing", "done", "done"]);
    expect(screen.getByTestId("rollup-blocked")).toHaveTextContent("1 blocked");
    expect(screen.getByTestId("rollup-blocked")).toHaveClass("text-danger-on-tint");
    expect(screen.getByTestId("rollup-blocked").querySelector('[data-status-icon="blocked-filled"]')).not.toBeNull();
    expect(screen.getByTestId("rollup-movement")).toHaveTextContent("Work moved 1d ago");
    // A neutral line never uses the clock glyph.
    expect(screen.queryByTestId("rollup-clock-glyph")).toBeNull();
  });

  it("idle uses warning text plus the clock; all blocked and all done read as such", () => {
    const { rerender } = render(<CardChildrenRollup rollup={r({ last_moved_at: ago(9) })} density="comfortable" stalenessDays={7} now={NOW} />);
    expect(screen.getByTestId("rollup-movement")).toHaveClass("text-warning-on-tint");
    expect(screen.getByTestId("rollup-clock-glyph")).toBeInTheDocument();
    rerender(<CardChildrenRollup rollup={r({ done: 0, doing: 0, todo: 0, blocked: 5 })} density="comfortable" stalenessDays={7} now={NOW} />);
    expect(screen.getByTestId("rollup-blocked")).toHaveTextContent("All blocked");
    rerender(<CardChildrenRollup rollup={r({ done: 5, doing: 0, todo: 0, blocked: 0 })} density="comfortable" stalenessDays={7} now={NOW} />);
    expect(screen.getByTestId("rollup-check-glyph")).toBeInTheDocument();
    expect(screen.queryByTestId("rollup-stack-glyph")).toBeNull();
  });

  it("more than 8 children draws one meter", () => {
    render(<CardChildrenRollup rollup={r({ total: 9, done: 4, doing: 3, todo: 1, blocked: 1 })} density="comfortable" stalenessDays={14} now={NOW} />);
    expect(screen.getByTestId("rollup-meter")).toBeInTheDocument();
    expect(screen.queryByTestId("rollup-segments")).toBeNull();
  });

  it("standard keeps row 1 with a bare blocked count, or Work idle when nothing is blocked", () => {
    const { rerender } = render(<CardChildrenRollup rollup={r()} density="standard" stalenessDays={14} now={NOW} />);
    expect(screen.queryByTestId("rollup-movement")).toBeNull();
    expect(screen.getByTestId("rollup-blocked")).toHaveTextContent(/^1$/);
    rerender(<CardChildrenRollup rollup={r({ blocked: 0, todo: 2, last_moved_at: ago(9) })} density="standard" stalenessDays={7} now={NOW} />);
    expect(screen.getByText("Work idle 9d")).toBeInTheDocument();
  });

  it("dense draws glyph and N/M with no bar; the sentence stays whole", () => {
    render(<CardChildrenRollup rollup={r()} density="dense" stalenessDays={14} now={NOW} />);
    expect(screen.getByText("2/5")).toBeInTheDocument();
    expect(screen.queryByTestId("rollup-segments")).toBeNull();
    expect(screen.getByRole("group").getAttribute("aria-label")).toMatch(/work moved 1 day ago$/);
  });

  it("hidden and empty states are one quiet line, count only", () => {
    const { rerender } = render(<CardChildrenRollup rollup={{ visible: false, total: 5 }} density="comfortable" stalenessDays={14} now={NOW} />);
    expect(screen.getByText("5 children on a board you can't open")).toHaveClass("text-fg-tertiary");
    expect(screen.queryByTestId("rollup-segments")).toBeNull();
    rerender(<CardChildrenRollup rollup={{ visible: false, total: 1 }} density="comfortable" stalenessDays={14} now={NOW} />);
    expect(screen.getByText("1 child on a board you can't open")).toBeInTheDocument();
    rerender(<CardChildrenRollup rollup={r({ total: 0, done: 0, doing: 0, todo: 0, blocked: 0 })} density="comfortable" stalenessDays={14} now={NOW} />);
    expect(screen.getByRole("group", { name: "Children: none" })).toHaveTextContent("No children");
  });

  it("live={false} draws no live region (the hover peek is a tooltip, #2923)", () => {
    const { rerender } = render(<CardChildrenRollup rollup={r()} density="comfortable" stalenessDays={14} now={NOW} live={false} />);
    expect(screen.queryByTestId("rollup-live")).toBeNull();
    rerender(<CardChildrenRollup rollup={r({ done: 3, doing: 0 })} density="comfortable" stalenessDays={14} now={NOW} live={false} />);
    expect(screen.queryByTestId("rollup-live")).toBeNull();
    rerender(<CardChildrenRollup rollup={{ visible: false, total: 5 }} density="comfortable" stalenessDays={14} now={NOW} live={false} />);
    expect(screen.queryByTestId("rollup-live")).toBeNull();
  });

  it("a live change rings the bar for 2s and announces politely", () => {
    vi.useFakeTimers();
    try {
      const { rerender } = render(<CardChildrenRollup rollup={r()} density="comfortable" stalenessDays={14} now={NOW} />);
      expect(screen.getByTestId("rollup-live")).toHaveTextContent("");
      rerender(<CardChildrenRollup rollup={r({ done: 3, doing: 0 })} density="comfortable" stalenessDays={14} now={NOW} />);
      expect(screen.getByTestId("rollup-live")).toHaveTextContent("Children: 3 of 5 done");
      // Only the segment that gained a child rings (done 2 -> 3), not the whole bar.
      const ringed = [...document.querySelectorAll("[data-ringed]")];
      expect(ringed).toHaveLength(1);
      expect(ringed[0]).toHaveAttribute("data-segment", "done");
      expect(ringed[0]).toHaveClass("ring-2");
      expect(screen.getByTestId("rollup-segments")).not.toHaveClass("ring-2");
      // A refetch with the same counts inside the window must not keep the ring on.
      act(() => { vi.advanceTimersByTime(1000); });
      rerender(<CardChildrenRollup rollup={r({ done: 3, doing: 0 })} density="comfortable" stalenessDays={14} now={NOW + 1000} />);
      act(() => { vi.advanceTimersByTime(1000); });
      expect(document.querySelector("[data-ringed]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the meter rings only the changed state's span", () => {
    vi.useFakeTimers();
    try {
      const big = r({ total: 12, done: 4, doing: 4, todo: 3, blocked: 1 });
      const { rerender } = render(<CardChildrenRollup rollup={big} density="comfortable" stalenessDays={14} now={NOW} />);
      rerender(<CardChildrenRollup rollup={r({ total: 12, done: 5, doing: 3, todo: 3, blocked: 1 })} density="comfortable" stalenessDays={14} now={NOW} />);
      const ringed = [...document.querySelectorAll("[data-ringed]")];
      expect(ringed.map((e) => e.getAttribute("data-segment-group"))).toEqual(["done"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the shared clock ages the movement line and clears its timer on unmount", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW);
      const rollup = r({ last_moved_at: new Date(NOW - 50 * 60_000).toISOString() });
      const { unmount } = render(<CardChildrenRollup rollup={rollup} density="comfortable" stalenessDays={14} />);
      expect(screen.getByTestId("rollup-movement")).toHaveTextContent("Work moved just now");
      act(() => { vi.advanceTimersByTime(20 * 60_000); });
      expect(screen.getByTestId("rollup-movement")).toHaveTextContent("Work moved 1h ago");
      expect(vi.getTimerCount()).toBeGreaterThan(0);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("one ticker serves many footers", () => {
    vi.useFakeTimers();
    try {
      render(<><CardChildrenRollup rollup={r()} density="standard" stalenessDays={14} /><CardChildrenRollup rollup={r()} density="standard" stalenessDays={14} /></>);
      expect(vi.getTimerCount()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("carryParent keeps children_rollup across a wholesale replace (#2210)", () => {
  it("carries the last read and lets a newer read win", () => {
    const prev = { id: 1, children_rollup: r() } as unknown as Card;
    expect(carryParent({ id: 1 } as unknown as Card, prev).children_rollup).toBe(prev.children_rollup);
    const fresh = { visible: false as const, total: 2 };
    expect(carryParent({ id: 1, children_rollup: fresh } as unknown as Card, prev).children_rollup).toBe(fresh);
  });
});

describe("Doing segment token contrast (#2210)", () => {
  // --info on the card surface must clear 3:1 in both themes (it was --primary, 2.83:1 in dark).
  const css = readFileSync("src/index.css", "utf8");
  const dark = css.slice(css.indexOf(":root,"), css.indexOf('[data-theme="light"] {'));
  const light = css.slice(css.indexOf('[data-theme="light"] {'));
  const rgb = (block: string, name: string) => {
    const line = block.split("\n").find((l) => l.trimStart().startsWith(`--${name}:`))!;
    return line.trim().slice(name.length + 3).trim().split(/\s+/).slice(0, 3).map((n) => parseInt(n, 10));
  };
  const lum = (c: number[]) => {
    const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: number[], b: number[]) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

  // Every segment token (Done, Todo, Blocked, Doing) must clear 3:1 on --surface.
  const SEGMENT_TOKENS = ["info", "success", "fg-tertiary", "danger"];
  it.each(
    SEGMENT_TOKENS.flatMap((t) => [[t, "dark", dark], [t, "light", light]] as const),
  )("--%s clears 3:1 on --surface in %s", (token, _n, block) => {
    expect(ratio(rgb(block, token), rgb(block, "surface"))).toBeGreaterThanOrEqual(3);
  });

  it("the Doing segment uses the info token, not primary", () => {
    const { container } = render(<CardChildrenRollup rollup={r()} density="comfortable" stalenessDays={7} now={NOW} />);
    const doing = container.querySelector('[data-segment="doing"]')!;
    expect(doing.className).toContain("border-info");
    expect(doing.className).not.toContain("bg-primary");
  });
});

describe('CardChildrenCount — the footer count (#2906)', () => {
  it('draws done/total with the whole sentence as its name and tooltip', () => {
    render(<CardChildrenCount rollup={r()} stalenessDays={14} now={NOW} />)
    const c = screen.getByTestId('card-children-count')
    expect(c).toHaveTextContent('2/5')
    expect(c).toHaveAttribute('aria-label', expect.stringMatching(/^Children: 2 of 5 done/))
    expect(c).toHaveAttribute('title', c.getAttribute('aria-label'))
    expect(screen.getByTestId('card-children-count-blocked')).toHaveTextContent('1')
    expect(screen.getByTestId('card-children-count-blocked').querySelector('[data-status-icon="blocked-filled"]')).not.toBeNull()
  })

  it('shows the check glyph when every child is done, and no blocked count', () => {
    render(<CardChildrenCount rollup={r({ done: 5, doing: 0, todo: 0, blocked: 0 })} stalenessDays={14} now={NOW} />)
    expect(screen.getByTestId('rollup-check-glyph')).toBeInTheDocument()
    expect(screen.queryByTestId('card-children-count-blocked')).toBeNull()
  })

  it('hides at zero children and shows only the total for children on a board you cannot open', () => {
    const { container, unmount } = render(<CardChildrenCount rollup={r({ total: 0, done: 0, doing: 0, todo: 0, blocked: 0 })} stalenessDays={14} now={NOW} />)
    expect(container).toBeEmptyDOMElement()
    unmount()
    const { rerender } = render(<CardChildrenCount rollup={{ visible: false, total: 4 }} stalenessDays={14} now={NOW} />)
    expect(screen.getByTestId('card-children-count').firstElementChild).toHaveTextContent(/^4$/)
    rerender(<CardChildrenCount rollup={{ visible: false, total: 0 }} stalenessDays={14} now={NOW} />)
    expect(screen.queryByTestId('card-children-count')).toBeNull()
  })

  it('announces a change after the first render, not on mount', () => {
    const { rerender } = render(<CardChildrenCount rollup={r()} stalenessDays={14} now={NOW} />)
    expect(screen.getByTestId('card-children-count-live')).toHaveTextContent('')
    rerender(<CardChildrenCount rollup={r({ done: 3, doing: 0 })} stalenessDays={14} now={NOW} />)
    expect(screen.getByTestId('card-children-count-live')).toHaveTextContent('Children: 3 of 5 done')
  })

  it('has a loading placeholder that is announced', () => {
    render(<CardChildrenCountSkeleton />)
    expect(screen.getByRole('status')).toHaveTextContent('Loading children')
  })
})
