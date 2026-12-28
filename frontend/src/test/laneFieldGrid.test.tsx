import { describe, it, expect, vi } from "vitest";
import { render, screen, within, fireEvent } from "@testing-library/react";
import LaneFieldGrid, { LaneTierDetails } from "../components/Board/LaneFieldGrid";
import CustomFieldValueDisplay from "../components/Card/CustomFieldValueDisplay";
import { laneGridFields } from "../utils/laneBand";
import type { Swimlane, SwimlaneCustomFieldDefinition } from "../types";
import type { LaneBandField } from "../utils/laneBand";

const def = (id: number, name: string, extra: Record<string, unknown> = {}) =>
  ({ id, uid: `sf${id}`, name, field_type: "text", choices: [], position: id, show_on_row: false, is_admin_only: false, choice_colors: {}, ...extra }) as unknown as SwimlaneCustomFieldDefinition;
const lane = (values: [number, string][]) =>
  ({ id: 1, name: "North", custom_field_values: values.map(([field_definition, value]) => ({ field_definition, value })) }) as unknown as Swimlane;

describe("laneGridFields (#2354)", () => {
  it("returns every definition in position order with empty values for unset fields", () => {
    const out = laneGridFields(lane([[2, "b"]]), [def(3, "C"), def(1, "A"), def(2, "B")], true);
    expect(out.map((f) => [f.def.name, f.value])).toEqual([["A", ""], ["B", "b"], ["C", ""]]);
  });
  it("is empty without definitions", () => {
    expect(laneGridFields(lane([]), undefined, true)).toEqual([]);
  });
});

describe("LaneFieldGrid (#2354)", () => {
  it("renders a labeled dl with a fixed label column and a tinted divider", () => {
    render(<LaneFieldGrid id="g1" laneName="North" laneColor="#ff0000" fields={laneGridFields(lane([[1, "x"]]), [def(1, "Owner")], true)} />);
    const grid = screen.getByTestId("swimlane-field-grid");
    expect(grid).not.toHaveAttribute("aria-label");
    expect(grid.style.borderColor).toContain("color-mix");
    expect(grid.className).toContain("grid-cols-[repeat(auto-fill,minmax(min(18rem,100%),1fr))]");
  });

  it("does not let a double-click on the grid bubble to the band (it would open Edit swimlane)", () => {
    const onBand = vi.fn();
    render(<div onDoubleClick={onBand}><LaneFieldGrid id="g1" laneName="North" fields={laneGridFields(lane([[1, "x"]]), [def(1, "Owner")], true)} /></div>);
    fireEvent.doubleClick(screen.getByText("Owner"));
    expect(onBand).not.toHaveBeenCalled();
  });

  it("renders every value unclamped, so no text is left to a title alone (#2883)", () => {
    const choices = Array.from({ length: 12 }, (_, i) => `choice-${i}`);
    const fields = laneGridFields(
      lane([[1, JSON.stringify(choices)], [2, "https://example.com/a/very/long/path"], [3, "plain text value"]]),
      [def(1, "Tags", { field_type: "multi_select", choices }), def(2, "Link", { field_type: "url" }), def(3, "Note")],
      true,
    );
    render(<LaneFieldGrid id="g1" fields={fields} />);
    const dds = screen.getByTestId("swimlane-field-grid").querySelectorAll("dd");
    expect(dds[0]).not.toHaveClass("line-clamp-2");
    for (const c of choices) expect(within(dds[0] as HTMLElement).getByText(c)).toBeInTheDocument();
    for (const dd of dds) expect(dd.className).not.toMatch(/line-clamp|truncate/);
    expect(dds[2]).toHaveClass("break-words");
    expect(dds[1].querySelector("[title]")).toHaveAttribute("title", "https://example.com/a/very/long/path");
    expect(dds[2].querySelector("[title]")).toHaveAttribute("title", "plain text value");
  });

  it("uses a plain border-line without a lane color", () => {
    render(<LaneFieldGrid id="g1" laneName="North" fields={[]} />);
    const grid = screen.getByTestId("swimlane-field-grid");
    expect(grid).toHaveClass("border-line");
    expect(grid.getAttribute("style")).toBeNull();
    expect(grid.id).toBe("g1");
  });

  it("shows the tinted border when the lane has a color", () => {
    render(<LaneFieldGrid id="g1" laneName="North" laneColor="#ff0000" fields={[]} />);
    expect(screen.getByTestId("swimlane-field-grid")).not.toHaveClass("border-line");
  });

  it("renders label, value, dash and admin-only glyph per row", () => {
    const defs = [def(1, "Owner"), def(2, "ARR", { is_admin_only: true }), def(3, "Site", { field_type: "url" })];
    render(<LaneFieldGrid id="g" laneName="North" fields={laneGridFields(lane([[1, "Avery"], [3, "https://example.com/a"]]), defs, true)} />);
    const grid = screen.getByTestId("swimlane-field-grid");
    const terms = within(grid).getAllByRole("term");
    expect(terms.map((t) => t.textContent)).toEqual(["Owner", "ARR", "Site"]);
    expect(within(terms[1]).getByLabelText("Admin-only field")).toBeInTheDocument();
    expect(terms[0]).toHaveClass("w-36");
    expect(within(grid).getByText("Avery")).toBeInTheDocument();
    expect(within(grid).getByText("Not set")).toHaveClass("sr-only");
    expect(within(grid).getByRole("link")).toHaveAttribute("href", "https://example.com/a");
  });
});

describe('CustomFieldValueDisplay variant="grid-value" (#2354)', () => {
  const shape = (extra: Record<string, unknown> = {}) => def(1, "F", extra);
  const dd = (d: SwimlaneCustomFieldDefinition, value: string | undefined) =>
    render(<CustomFieldValueDisplay definition={d} value={value} variant="grid-value" />).container;

  it("renders the value only, with no label", () => {
    const c = dd(shape(), "hello");
    expect(c).toHaveTextContent("hello");
    expect(c).not.toHaveTextContent("F");
  });
  it.each([undefined, ""])("renders a dash plus sr-only Not set for %s", (v) => {
    const c = dd(shape(), v);
    expect(c.querySelector('[aria-hidden="true"]')).toHaveTextContent("—");
    expect(c.querySelector(".sr-only")).toHaveTextContent("Not set");
  });
  it("renders an empty multi-select as unset", () => {
    const c = dd(shape({ field_type: "multi_select", choices: ["a", "b"] }), "[]");
    expect(c.querySelector(".sr-only")).toHaveTextContent("Not set");
  });
  it("renders multi-select values as chips", () => {
    const c = dd(shape({ field_type: "multi_select", choices: ["a", "b"] }), '["a","b"]');
    expect(c).toHaveTextContent("a");
    expect(c).toHaveTextContent("b");
  });
  it("renders a colored dropdown choice as a badge", () => {
    const c = dd(shape({ field_type: "dropdown", choices: ["High"], choice_colors: { High: "red" } }), "High");
    expect(c).toHaveTextContent("High");
  });
  it("renders a plain dropdown choice with its dot", () => {
    const c = dd(shape({ field_type: "dropdown", choices: ["Low"] }), "Low");
    expect(c).toHaveTextContent("Low");
  });
  it("renders an invalid value as plain text", () => {
    const c = dd(shape({ field_type: "number" }), "abc");
    expect(c).toHaveTextContent("abc");
  });
  it("renders a url as a link", () => {
    render(<CustomFieldValueDisplay definition={shape({ field_type: "url" })} value="https://example.com" variant="grid-value" />);
    expect(screen.getByRole("link")).toBeInTheDocument();
  });

  it("drops admin-only definitions for a non-admin and keeps them for an admin", () => {
    const defs = [def(1, "Owner"), def(2, "ARR", { is_admin_only: true })];
    expect(laneGridFields(lane([[2, "9"]]), defs, false).map((f) => f.def.name)).toEqual(["Owner"]);
    expect(laneGridFields(lane([[2, "9"]]), defs, true).map((f) => f.def.name)).toEqual(["Owner", "ARR"]);
  });
});

describe("LaneTierDetails footer (#2662)", () => {
  const f = (id: number) => ({ def: { id, name: `F${id}`, field_type: "text", choices: [] }, value: "x" }) as unknown as LaneBandField;
  const footer = (details: LaneBandField[], hidden: LaneBandField[], onManage?: () => void) => {
    render(<LaneTierDetails id="x" laneColor="" tiers={{ band: [], details, hidden }} userDateFormat="MM/DD/YYYY" onManage={onManage} />);
    return screen.getByTestId("swimlane-lane-details-footer");
  };

  it("shows both counts, then the link with no separator before it", () => {
    const el = footer([f(1)], [f(2), f(3)], vi.fn());
    expect(el).toHaveTextContent("1 in details · 2 hidden on band");
    expect(el).toHaveTextContent(/hidden on bandManage swimlane fields$/);
    expect(el).not.toHaveTextContent("band ·Manage");
  });

  it("leaves out a zero count", () => {
    expect(footer([f(1), f(2)], []).textContent).toBe("2 in details");
  });

  it("leaves out Details when only Hidden has fields, and shows no count text when both are 0", () => {
    const { unmount } = render(<LaneTierDetails id="a" laneColor="" tiers={{ band: [], details: [], hidden: [f(1)] }} userDateFormat="MM/DD/YYYY" />);
    expect(screen.getByTestId("swimlane-lane-details-footer").textContent).toBe("1 hidden on band");
    unmount();
    const el = footer([], [], vi.fn());
    expect(el.textContent).toBe("Manage swimlane fields");
  });

  it("ends the counts with Own field order when the lane has one (#1456)", () => {
    render(<LaneTierDetails id="own" laneColor="" tiers={{ band: [], details: [f(1)], hidden: [f(2)] }} ownOrder />);
    expect(screen.getByTestId("swimlane-lane-details-footer").textContent).toBe("1 in details · 1 hidden on band · Own field order");
  });
});

describe("LaneTierDetails threshold legend (#2217)", () => {
  const mk = (id: number, value: string, over = {}) =>
    ({ def: { id, name: `F${id}`, field_type: "number", choices: [], threshold_direction: "above", threshold_warn: "10", threshold_alert: "20", ...over }, value }) as unknown as LaneBandField;
  const show = (details: LaneBandField[], hidden: LaneBandField[] = []) =>
    render(<LaneTierDetails id="x" laneColor="" tiers={{ band: [], details, hidden }} userDateFormat="MM/DD/YYYY" userTimezone="UTC" />);

  it("shows one legend line when a Details value is marked", () => {
    show([mk(1, "25"), mk(2, "30")]);
    expect(screen.getAllByText("Marked values are past a warn or alert threshold.")).toHaveLength(1);
  });

  it("shows it when only a Hidden value is marked", () => {
    show([mk(1, "1")], [mk(2, "25")]);
    expect(screen.getByTestId("swimlane-threshold-legend")).toBeInTheDocument();
  });

  it("shows no legend when nothing is marked", () => {
    show([mk(1, "1")], [mk(2, "")]);
    expect(screen.queryByTestId("swimlane-threshold-legend")).toBeNull();
  });
});
