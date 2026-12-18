/**
 * #3228 — a computed value result names the definition version it was computed for, and the
 * band shows a number only under that version. A remote viewer's definitions can lag another
 * admin's edit (a results read triggered by a card event lands before `computed_value.updated`):
 * the newer number must not sit under the older label, and is shown once the definitions catch up.
 */
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SwimlaneValues from "../components/Board/SwimlaneValues";
import { useComputedValueResults } from "../hooks/useComputedValueResults";
import type { ComputedValueDefinition, ComputedValueResult, CustomFieldDefinition } from "../types";

const { getResults } = vi.hoisted(() => ({ getResults: vi.fn() }));
vi.mock("../api/computedValues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/computedValues")>()),
  getComputedValueResults: getResults,
}));

const seats = { id: 5, name: "Seats", field_type: "number", number_prefix: "", number_suffix: "", number_decimals: 0 } as unknown as CustomFieldDefinition;

function def(version: string, overrides: Partial<ComputedValueDefinition> = {}): ComputedValueDefinition {
  return {
    id: 1, uid: "cv1", position: 0, label: "Seats total", aggregate: "sum", field: 5, card_scope: "all", scope_label: null,
    scope_column_ids: [], filter_mode: "follow", placement: "swimlane", group_by: "swimlane", group_field: null,
    show_on_share_link: false, version, created_at: "", updated_at: "", ...overrides,
  };
}

function result(version: string, value: number): ComputedValueResult {
  return { id: 1, uid: "cv1", version, shown_only: false, group_by: "swimlane", groups: [], lanes: [{ swimlane_id: 20, value, cards: 2, without_number: 0 }] };
}

/** The board's wiring in small: the results hook feeding one lane's band. */
function Band({ definitions, trigger }: { definitions: ComputedValueDefinition[]; trigger: number }) {
  const { results, changed } = useComputedValueResults(1, definitions, undefined, "", trigger);
  return (
    <SwimlaneValues
      boardId={1} laneId={20} laneName="North"
      values={{ definitions, results, filterActive: false, changed, fields: [seats] }}
    />
  );
}

const number = () => screen.queryByTestId("swimlane-value-number");

describe("computed value results carry the definition version (#3228)", () => {
  beforeEach(() => {
    getResults.mockReset();
  });

  it("does not show a newer version's number under the shown label, then shows it once the definitions catch up", async () => {
    getResults.mockResolvedValueOnce([result("v1", 9)]);
    const { rerender } = render(<Band definitions={[def("v1")]} trigger={0} />);
    await waitFor(() => expect(number()).toHaveTextContent("9"));
    // Another admin changed Sum to Maximum; a card event re-reads before this tab hears of the edit.
    getResults.mockResolvedValueOnce([result("v2", 4)]);
    rerender(<Band definitions={[def("v1")]} trigger={1} />);
    await waitFor(() => expect(getResults).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("swimlane-value-placeholder")).toBeInTheDocument());
    expect(screen.getByText("Seats total")).toBeInTheDocument();
    expect(number()).toBeNull();
    expect(screen.queryByText("4")).toBeNull();
    // computed_value.updated lands: the held number shows under the new label, with no new read.
    rerender(<Band definitions={[def("v2", { aggregate: "max", label: "Seats max" })]} trigger={1} />);
    expect(screen.getByText("Seats max")).toBeInTheDocument();
    expect(number()).toHaveTextContent("4");
    expect(getResults).toHaveBeenCalledTimes(2);
  });

  it("does not show an older version's number under a newer definition", async () => {
    let resolve: (v: ComputedValueResult[]) => void = () => {};
    getResults.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    render(<Band definitions={[def("v2", { label: "Seats max" })]} trigger={0} />);
    await waitFor(() => expect(getResults).toHaveBeenCalledTimes(1));
    await act(async () => { resolve([result("v1", 9)]); });
    expect(screen.getByText("Seats max")).toBeInTheDocument();
    expect(screen.getByTestId("swimlane-value-placeholder")).toBeInTheDocument();
    expect(number()).toBeNull();
  });

  it("does not underline a number whose version changed between reads", async () => {
    getResults.mockResolvedValueOnce([result("v1", 9)]).mockResolvedValueOnce([result("v2", 4)]);
    const { result: hook, rerender } = renderHook(({ d, t }) => useComputedValueResults(1, d, undefined, "", t), {
      initialProps: { d: [def("v1")], t: 0 },
    });
    await waitFor(() => expect(hook.current.results?.get(1)?.lanes[0].value).toBe(9));
    rerender({ d: [def("v2")], t: 1 });
    await waitFor(() => expect(hook.current.results?.get(1)?.lanes[0].value).toBe(4));
    // An edit is a new number, not a card change.
    expect(hook.current.changed.size).toBe(0);
  });

  it("matches a read without a version only to a definition without one (a server from before #3228)", async () => {
    const { version: _drop, ...unversionedResult } = result("v1", 9);
    const { version: _dropDef, ...unversionedDef } = def("v1");
    getResults.mockResolvedValue([unversionedResult, { ...result("v1", 5), id: 2, uid: "cv2" }]);
    const defs = [unversionedDef as ComputedValueDefinition, def("v1", { id: 2, uid: "cv2", label: "Other" })];
    const { result: hook, rerender } = renderHook(({ d }) => useComputedValueResults(1, d, undefined, "", 0), {
      initialProps: { d: defs },
    });
    await waitFor(() => expect(hook.current.results?.get(1)?.lanes[0].value).toBe(9));
    expect(hook.current.results?.get(2)?.lanes[0].value).toBe(5);
    // A versioned definition never takes a number read without one.
    rerender({ d: [def("v1"), defs[1]] });
    expect(hook.current.results?.get(1)).toBeUndefined();
    expect(hook.current.results?.get(2)?.lanes[0].value).toBe(5);
  });

  it("keeps the same map while every result matches its definition version", async () => {
    getResults.mockResolvedValueOnce([result("v1", 9)]);
    const { result: hook, rerender } = renderHook(({ d }) => useComputedValueResults(1, d, undefined, "", 0), {
      initialProps: { d: [def("v1")] },
    });
    await waitFor(() => expect(hook.current.results?.get(1)).toBeDefined());
    const first = hook.current.results;
    // A rename keeps the server version: same number, same map identity (no extra band render work).
    rerender({ d: [def("v1", { label: "Renamed" })] });
    expect(hook.current.results).toBe(first);
  });
});
