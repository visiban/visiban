/**
 * #1851 — swimlane values on the band: the band component (two visible plus +N / Less, words not
 * symbols, suffixes only while filtered, placeholders, changed underline, accessible sentences) and
 * the results hook (coalesced re-reads, an older response never overwrites a newer one, failure and
 * Retry, filter changes).
 */
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SwimlaneValues, { type BandComputedValues } from "../components/Board/SwimlaneValues";
import { computedValueSentence } from "../utils/computedValues";
import { COMPUTED_VALUE_REFRESH_MAX_WAIT_MS, COMPUTED_VALUE_REFRESH_MS, useComputedValueResults } from "../hooks/useComputedValueResults";
import type { ComputedValueDefinition, ComputedValueResult, CustomFieldDefinition } from "../types";

const { getResults } = vi.hoisted(() => ({ getResults: vi.fn() }));
vi.mock("../api/computedValues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/computedValues")>()),
  getComputedValueResults: getResults,
}));

const seats = { id: 5, name: "Seats", field_type: "number", number_prefix: "", number_suffix: "", number_decimals: 0 } as unknown as CustomFieldDefinition;
const deal = { id: 6, name: "Deal", field_type: "number", number_prefix: "$", number_suffix: "", number_decimals: 0 } as unknown as CustomFieldDefinition;

function def(id: number, overrides: Partial<ComputedValueDefinition> = {}): ComputedValueDefinition {
  return {
    id, uid: `cv${id}`, label: `Value ${id}`, aggregate: "sum", field: 5, card_scope: "all", scope_label: null,
    scope_column_ids: [], filter_mode: "follow", placement: "swimlane", group_by: "swimlane", group_field: null, show_on_share_link: false, version: "v1", position: id,
    ...overrides,
  } as ComputedValueDefinition;
}

function result(id: number, value: number | null, laneId = 20, withoutNumber = 0, version = "v1"): ComputedValueResult {
  return { id, uid: `cv${id}`, version, shown_only: false, group_by: "swimlane" as const, groups: [], lanes: [{ swimlane_id: laneId, value, cards: 3, without_number: withoutNumber }] };
}

function values(defs: ComputedValueDefinition[], results: ComputedValueResult[] | null, extra: Partial<BandComputedValues> = {}): BandComputedValues {
  return {
    definitions: defs,
    results: results && new Map(results.map((r) => [r.id, r])),
    filterActive: false,
    changed: new Set(),
    fields: [seats, deal],
    ...extra,
  };
}

const renderBand = (v: BandComputedValues, phone = false) =>
  render(<SwimlaneValues boardId={1} laneId={20} laneName="North America" values={v} phone={phone} />);

describe("SwimlaneValues band (#1851)", () => {
  beforeEach(() => localStorage.clear());

  it("shows the label and number as words, in a group named for the lane", () => {
    renderBand(values([def(1, { label: "Seats total" }), def(2, { label: "Average deal", aggregate: "average", field: 6 })], [result(1, 870), result(2, 45900)]));
    const group = screen.getByRole("group", { name: "Swimlane values for North America" });
    expect(group).toHaveTextContent("Seats total 870");
    expect(group).toHaveTextContent("Average deal $45,900");
    expect(group.textContent).not.toMatch(/Σ/);
    // Plain values are not tab stops.
    expect(group.querySelectorAll("button")).toHaveLength(0);
  });

  it("shows two values and puts the rest behind +N, which toggles to Less and is remembered per lane", async () => {
    const user = userEvent.setup();
    const defs = [def(1), def(2), def(3), def(4), def(5)];
    const v = values(defs, defs.map((d) => result(d.id, d.id * 10)));
    const { unmount } = renderBand(v);
    expect(screen.getAllByTestId("swimlane-value")).toHaveLength(2);
    const pill = screen.getByRole("button", { name: "Show 3 more values for North America" });
    expect(pill).toHaveTextContent("+3");
    expect(pill).toHaveAttribute("aria-expanded", "false");
    await user.click(pill);
    expect(screen.getAllByTestId("swimlane-value")).toHaveLength(5);
    const less = screen.getByRole("button", { name: "Show fewer values for North America" });
    expect(less).toHaveTextContent("Less");
    expect(less).toHaveFocus();
    unmount();
    renderBand(v);
    expect(screen.getAllByTestId("swimlane-value")).toHaveLength(5);
  });

  it("names a single hidden value in the singular and has no pill at two or fewer", () => {
    const { unmount } = renderBand(values([def(1), def(2), def(3)], [result(1, 1), result(2, 2), result(3, 3)]));
    expect(screen.getByRole("button", { name: "Show 1 more value for North America" })).toBeInTheDocument();
    unmount();
    renderBand(values([def(1), def(2)], [result(1, 1), result(2, 2)]));
    expect(screen.queryByTestId("swimlane-values-toggle")).toBeNull();
  });

  it("is 44px on a phone", () => {
    renderBand(values([def(1), def(2), def(3)], [result(1, 1), result(2, 2), result(3, 3)]), true);
    expect(screen.getByTestId("swimlane-values-toggle").className).toContain("min-h-11");
    expect(screen.getByTestId("phone-lane-values")).toBeInTheDocument();
  });

  it("shows an em dash for a sum with no numbers and 0 for a count, and says so in words", () => {
    renderBand(values([def(1, { label: "Seats total" }), def(2, { label: "Card count", aggregate: "count", field: null })], [result(1, null), result(2, 0)]));
    const [sum, count] = screen.getAllByTestId("swimlane-value");
    expect(sum).toHaveTextContent("Seats total —");
    expect(sum).toHaveTextContent("Seats total, no values");
    expect(count).toHaveTextContent("Card count 0");
  });

  it("adds no suffix without a filter, and of shown or whole lane while one is on", () => {
    const defs = [def(1, { label: "Seats total" }), def(2, { label: "Largest deal", aggregate: "max", field: 6, filter_mode: "whole_lane" })];
    const res = [result(1, 450, 20, 2), result(2, 95000)];
    const { unmount } = renderBand(values(defs, res));
    expect(screen.queryByText("of shown")).toBeNull();
    expect(screen.queryByText("whole lane")).toBeNull();
    unmount();
    renderBand(values(defs, res, { filterActive: true }));
    const [a, b] = screen.getAllByTestId("swimlane-value");
    expect(a).toHaveTextContent("Seats total 450 of shown");
    expect(a).toHaveTextContent("Seats total, 450, shown cards only, 2 cards have no number");
    expect(b).toHaveTextContent("Largest deal $95,000 whole lane");
    expect(b).toHaveTextContent("Largest deal, $95,000, whole swimlane");
  });

  it("shows a 40px placeholder for each number while loading, and for a lane the result does not carry yet", () => {
    const { unmount } = renderBand(values([def(1, { label: "Seats total" })], null));
    expect(screen.getByText("Seats total")).toBeInTheDocument();
    expect(screen.getByTestId("swimlane-value-placeholder").className).toContain("w-10");
    expect(screen.getByTestId("swimlane-value")).toHaveTextContent("Seats total, loading");
    unmount();
    renderBand(values([def(1)], [result(1, 5, 99)]));
    expect(screen.getByTestId("swimlane-value-placeholder")).toBeInTheDocument();
  });

  it("underlines a changed number, also under reduced motion (no motion-safe gate), with no live region", () => {
    renderBand(values([def(1)], [result(1, 5)], { changed: new Set(["1:20"]) }));
    const number = screen.getByTestId("swimlane-value-number");
    expect(number).toHaveAttribute("data-changed", "true");
    // A static underline is not motion: it shows under prefers-reduced-motion too.
    expect(number.className).toMatch(/(^|\s)underline(\s|$)/);
    expect(number.className).not.toMatch(/motion-safe:/);
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByTestId("swimlane-values").closest("[aria-live]")).toBeNull();
  });

  it("renders nothing with no definitions", () => {
    const { container } = renderBand(values([], []));
    expect(container).toBeEmptyDOMElement();
  });

  it("says one card has no number in the singular", () => {
    expect(computedValueSentence(def(1, { label: "Seats total" }), { swimlane_id: 20, value: 3, cards: 2, without_number: 1 }, seats, false))
      .toBe("Seats total, 3, 1 card has no number");
  });
});

/** The hook's definitions: one Sum of Seats, matching `result(1, ...)`. */
const DEFS = [def(1)];

describe("useComputedValueResults (#1851)", () => {
  beforeEach(() => {
    getResults.mockReset();
  });

  it("does not read with nothing to show", async () => {
    renderHook(() => useComputedValueResults(1, [], undefined, "", 0));
    await act(async () => { await new Promise((r) => setTimeout(r, COMPUTED_VALUE_REFRESH_MS + 50)); });
    expect(getResults).not.toHaveBeenCalled();
  });

  it("coalesces a burst of triggers into one read", async () => {
    getResults.mockResolvedValue([result(1, 5)]);
    const { result: hook, rerender } = renderHook(({ t }) => useComputedValueResults(1, DEFS, undefined, "", t), { initialProps: { t: 0 } });
    rerender({ t: 1 });
    rerender({ t: 2 });
    await waitFor(() => expect(hook.current.results?.get(1)?.lanes[0].value).toBe(5));
    expect(getResults).toHaveBeenCalledTimes(1);
    expect(getResults).toHaveBeenCalledWith(1, undefined, "swimlane");
  });

  it("never lets an older response overwrite a newer one", async () => {
    let resolveOld: (v: ComputedValueResult[]) => void = () => {};
    getResults
      .mockImplementationOnce(() => new Promise((r) => { resolveOld = r; }))
      .mockResolvedValueOnce([result(1, 20)]);
    const { result: hook, rerender } = renderHook(({ t }) => useComputedValueResults(1, DEFS, undefined, "", t), { initialProps: { t: 0 } });
    await waitFor(() => expect(getResults).toHaveBeenCalledTimes(1));
    rerender({ t: 1 });
    await waitFor(() => expect(hook.current.results?.get(1)?.lanes[0].value).toBe(20));
    await act(async () => { resolveOld([result(1, 10)]); });
    expect(hook.current.results?.get(1)?.lanes[0].value).toBe(20);
  });

  it("marks a number that changed on a re-read with the same filter, then clears it", async () => {
    getResults.mockResolvedValueOnce([result(1, 5)]).mockResolvedValueOnce([result(1, 6)]);
    const { result: hook, rerender } = renderHook(({ t }) => useComputedValueResults(1, DEFS, undefined, "", t), { initialProps: { t: 0 } });
    await waitFor(() => expect(hook.current.results).not.toBeNull());
    expect(hook.current.changed.size).toBe(0);
    rerender({ t: 1 });
    await waitFor(() => expect(hook.current.changed.has("1:20")).toBe(true));
    await waitFor(() => expect(hook.current.changed.size).toBe(0), { timeout: 3000 });
  });

  it("shows placeholders (null) after a filter change until the filtered read lands, and passes the filter", async () => {
    getResults.mockResolvedValueOnce([result(1, 5)]);
    const { result: hook, rerender } = renderHook(({ f }) => useComputedValueResults(1, DEFS, f, "x", 0), {
      initialProps: { f: undefined as { cards: number[] } | undefined },
    });
    await waitFor(() => expect(hook.current.results).not.toBeNull());
    let resolve: (v: ComputedValueResult[]) => void = () => {};
    getResults.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    rerender({ f: { cards: [7] } });
    expect(hook.current.results).toBeNull();
    await waitFor(() => expect(getResults).toHaveBeenLastCalledWith(1, { cards: [7] }, "swimlane"));
    await act(async () => { resolve([result(1, 2)]); });
    expect(hook.current.results?.get(1)?.lanes[0].value).toBe(2);
    // A filter change is not a live change: no underline.
    expect(hook.current.changed.size).toBe(0);
  });

  it("reads unfiltered numbers when the filtered read is impossible", async () => {
    getResults.mockResolvedValue([]);
    renderHook(() => useComputedValueResults(1, DEFS, null, "", 0));
    await waitFor(() => expect(getResults).toHaveBeenCalledWith(1, undefined, "swimlane"));
  });

  it("reports a failure and reads again on retry", async () => {
    getResults.mockRejectedValueOnce(new Error("500")).mockResolvedValueOnce([result(1, 5)]);
    const { result: hook } = renderHook(() => useComputedValueResults(1, DEFS, undefined, "", 0));
    await waitFor(() => expect(hook.current.failed).toBe(true));
    act(() => hook.current.retry());
    expect(hook.current.failed).toBe(false);
    await waitFor(() => expect(hook.current.results?.get(1)?.lanes[0].value).toBe(5));
  });

  it("keeps the numbers and underlines a change when the shown cards change under the same filter", async () => {
    getResults.mockResolvedValueOnce([result(1, 5)]);
    const { result: hook, rerender } = renderHook(({ f }) => useComputedValueResults(1, DEFS, f, "seats>3", 0), {
      initialProps: { f: { cards: [7] } as { cards: number[] } },
    });
    await waitFor(() => expect(hook.current.results?.get(1)?.lanes[0].value).toBe(5));
    let resolve: (v: ComputedValueResult[]) => void = () => {};
    getResults.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    // A card created under the same filter: a new id list, the same criteria.
    rerender({ f: { cards: [7, 8] } });
    expect(hook.current.results?.get(1)?.lanes[0].value).toBe(5);
    await waitFor(() => expect(getResults).toHaveBeenLastCalledWith(1, { cards: [7, 8] }, "swimlane"));
    expect(hook.current.results?.get(1)?.lanes[0].value).toBe(5);
    await act(async () => { resolve([result(1, 9)]); });
    expect(hook.current.results?.get(1)?.lanes[0].value).toBe(9);
    expect(hook.current.changed.has("1:20")).toBe(true);
  });

  it("reads within the maximum wait while changes keep arriving", async () => {
    vi.useFakeTimers();
    try {
      getResults.mockResolvedValue([result(1, 5)]);
      const { rerender } = renderHook(({ t }) => useComputedValueResults(1, DEFS, undefined, "", t), { initialProps: { t: 0 } });
      // A change every 200ms never leaves the 250ms debounce quiet; the maximum wait still reads.
      for (let t = 1; t * 200 < COMPUTED_VALUE_REFRESH_MAX_WAIT_MS; t++) {
        await act(async () => { vi.advanceTimersByTime(200); });
        rerender({ t });
        expect(getResults).not.toHaveBeenCalled();
      }
      await act(async () => { vi.advanceTimersByTime(200); });
      expect(getResults).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not report a failure for a request a filter change superseded", async () => {
    let rejectOld: (e: Error) => void = () => {};
    getResults.mockImplementationOnce(() => new Promise((_, rej) => { rejectOld = rej; }));
    const { result: hook, rerender } = renderHook(({ f }) => useComputedValueResults(1, DEFS, f, "x", 0), {
      initialProps: { f: undefined as { cards: number[] } | undefined },
    });
    await waitFor(() => expect(getResults).toHaveBeenCalledTimes(1));
    getResults.mockResolvedValueOnce([result(1, 2)]);
    // The filter changes while the first read is in flight; its read is still waiting on the debounce.
    rerender({ f: { cards: [7] } });
    await act(async () => { rejectOld(new Error("500")); });
    expect(hook.current.failed).toBe(false);
    await waitFor(() => expect(hook.current.results?.get(1)?.lanes[0].value).toBe(2));
    expect(hook.current.failed).toBe(false);
  });
});

describe("useComputedValueResults: a number is shown only under the definition it was read for (#1851)", () => {
  beforeEach(() => {
    getResults.mockReset();
  });

  it("after an edit shows a placeholder until the new read lands, then the new number without an underline", async () => {
    getResults.mockResolvedValueOnce([result(1, 5)]);
    const { result: hook, rerender } = renderHook(({ d, t }) => useComputedValueResults(1, d, undefined, "", t), {
      initialProps: { d: [def(1)], t: 0 },
    });
    await waitFor(() => expect(hook.current.results?.get(1)?.lanes[0].value).toBe(5));
    let resolve: (v: ComputedValueResult[]) => void = () => {};
    getResults.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    // Sum to Maximum: the 5 was a sum, so it must not sit beside the new label.
    rerender({ d: [def(1, { aggregate: "max", version: "v2" })], t: 1 });
    expect(hook.current.results?.get(1)).toBeUndefined();
    await waitFor(() => expect(getResults).toHaveBeenCalledTimes(2));
    await act(async () => { resolve([result(1, 3, 20, 0, "v2")]); });
    expect(hook.current.results?.get(1)?.lanes[0].value).toBe(3);
    expect(hook.current.changed.size).toBe(0);
  });

  it("drops a response read before a definition edit (follow to whole lane), and keeps the number across a rename", async () => {
    let resolve: (v: ComputedValueResult[]) => void = () => {};
    getResults.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    const { result: hook, rerender } = renderHook(({ d }) => useComputedValueResults(1, d, undefined, "", 0), {
      initialProps: { d: [def(1), def(2)] },
    });
    await waitFor(() => expect(getResults).toHaveBeenCalledTimes(1));
    rerender({ d: [def(1, { filter_mode: "whole_lane", version: "v2" }), def(2)] });
    await act(async () => { resolve([result(1, 5), result(2, 7)]); });
    expect(hook.current.results?.get(1)).toBeUndefined();
    // The other value was read under its current content and stays.
    expect(hook.current.results?.get(2)?.lanes[0].value).toBe(7);
    // A label is not content (the server keeps the version): renaming keeps the number on screen.
    rerender({ d: [def(1, { filter_mode: "whole_lane", version: "v2" }), def(2, { label: "Renamed" })] });
    expect(hook.current.results?.get(2)?.lanes[0].value).toBe(7);
  });

  it("does not carry an underline across a filter change", async () => {
    getResults.mockResolvedValueOnce([result(1, 5)]).mockResolvedValueOnce([result(1, 6)]).mockResolvedValueOnce([result(1, 2)]);
    const { result: hook, rerender } = renderHook(({ f, t }) => useComputedValueResults(1, DEFS, f, "x", t), {
      initialProps: { f: undefined as { cards: number[] } | undefined, t: 0 },
    });
    await waitFor(() => expect(hook.current.results?.get(1)?.lanes[0].value).toBe(5));
    rerender({ f: undefined, t: 1 });
    await waitFor(() => expect(hook.current.changed.has("1:20")).toBe(true));
    rerender({ f: { cards: [7] }, t: 1 });
    await waitFor(() => expect(hook.current.results?.get(1)?.lanes[0].value).toBe(2));
    expect(hook.current.changed.size).toBe(0);
  });

  it("reads nothing and shows nothing while the definitions are held (null)", async () => {
    getResults.mockResolvedValue([result(1, 5)]);
    const { result: hook } = renderHook(() => useComputedValueResults(1, null, undefined, "", 0));
    await act(async () => { await new Promise((r) => setTimeout(r, COMPUTED_VALUE_REFRESH_MS + 50)); });
    expect(getResults).not.toHaveBeenCalled();
    expect(hook.current.results).toBeNull();
  });
});
