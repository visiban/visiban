import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import CardItem from "../components/Card/CardItem";
import { DimensionChips } from "../components/Card/TrackChips";
import { attentionText, dimensionsNeedingAttention, pinnedDimensionStates, DIMENSION_PIN_CAP } from "../utils/dimensionChips";
import type { Card, CustomFieldDefinition } from "../types";
import { isPinnedValueField } from "../utils/stages";

vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}));

const def = (id: number, name: string, extra: Partial<CustomFieldDefinition> = {}) => ({
  id, name, field_type: "dropdown", choices: ["Pending", "Approved", "Waived"], position: id,
  is_dimension: true, show_on_card: true,
  choice_resolutions: { Approved: "satisfied", Waived: "not_applicable" }, ...extra,
}) as unknown as CustomFieldDefinition;

const card = (values: Record<number, string>, plans: Card["dimension_plans"] = []) => ({
  custom_field_values: Object.entries(values).map(([k, v]) => ({ field_definition: Number(k), value: v })),
  dimension_plans: plans,
}) as unknown as Card;

const plan = (field_id: number, target_date: string | null) => ({ field_id, owner: null, next_action: "", target_date, updated_at: "" });

describe("pinnedDimensionStates (#1922)", () => {
  it("maps values to states, skips unpinned, non-dimension and track fields, and caps at 3", () => {
    const defs = [
      def(1, "Security"), def(2, "Budget"), def(3, "Legal"), def(4, "Tech"), def(5, "Ops"),
      def(6, "Hidden", { show_on_card: false }), def(7, "Plain", { is_dimension: false }),
    ];
    const states = pinnedDimensionStates(card({ 1: "Approved", 3: "Waived", 4: "Unknown" }), defs, [{ id: 2 }]);
    expect(states.map((s) => [s.name, s.state])).toEqual([["Security", "done"], ["Legal", "not_applicable"], ["Tech", "open"]]);
    expect(states).toHaveLength(DIMENSION_PIN_CAP);
  });
});

describe("dimensionsNeedingAttention (#1922)", () => {
  const defs = [def(1, "Security"), def(2, "Budget", { show_on_card: false }), def(3, "Legal")];
  it("counts open dimensions past their target date, pinned or not", () => {
    const c = card({ 3: "Approved" }, [plan(1, "2026-11-01"), plan(2, "2026-11-20"), plan(3, "2026-11-01")]);
    expect(dimensionsNeedingAttention(c, defs, "2026-11-25")).toEqual(["Security", "Budget"]);
  });
  it("never counts a dimension with no target date, or one due today or later", () => {
    const c = card({}, [plan(1, null), plan(3, "2026-11-25")]);
    expect(dimensionsNeedingAttention(c, defs, "2026-11-25")).toEqual([]);
    expect(dimensionsNeedingAttention({ custom_field_values: [] } as unknown as Card, defs, "2026-11-25")).toEqual([]);
  });
  it("words the count", () => {
    expect(attentionText(0)).toBe("");
    expect(attentionText(1)).toBe("1 needs attention");
    expect(attentionText(2)).toBe("2 need attention");
  });
});

describe("DimensionChips (#1922)", () => {
  it("spells out each state for screen readers and the tooltip, never color alone", () => {
    render(<DimensionChips dimensions={[{ id: 1, name: "Security", state: "open", fromLane: false }, { id: 2, name: "Budget", state: "done", fromLane: false }, { id: 3, name: "Legal", state: "not_applicable", fromLane: false }]} attention={[]} />);
    expect(screen.getByText("Security: open")).toHaveClass("sr-only");
    expect(screen.getByText("Budget: done").closest("li")).toHaveAttribute("title", "Budget: done. Set in the card's Custom fields.");
    expect(screen.getByText("Legal: not applicable").closest("li")).toHaveAttribute("data-dimension-state", "not_applicable");
    expect(screen.queryByTestId("card-dimension-attention")).not.toBeInTheDocument();
  });
  it("shows the attention count with words and names the dimensions in its tooltip", () => {
    render(<DimensionChips dimensions={[]} attention={["Security", "Budget"]} spelledOut />);
    const item = screen.getByTestId("card-dimension-attention");
    expect(item).toHaveTextContent("2 need attention: Security, Budget");
    expect(item).toHaveClass("text-warning-on-tint");
    expect(item.querySelector('[data-status-icon="warning"]')).not.toBeNull();
    const icon = item.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(item).toHaveAttribute("title", "Open checks past their target date: Security, Budget");
  });
  it("renders nothing with no pinned dimension and no attention", () => {
    const { container } = render(<DimensionChips dimensions={[]} attention={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
  it("prints the state at phone width", () => {
    render(<DimensionChips dimensions={[{ id: 1, name: "Security", state: "open", fromLane: false }]} attention={[]} spelledOut />);
    expect(screen.getAllByText("Security: open")).toHaveLength(2);
  });
});

describe("isPinnedValueField (#1922)", () => {
  it("is a pinned non-dimension field only", () => {
    expect(isPinnedValueField({ show_on_card: true, is_dimension: false })).toBe(true);
    expect(isPinnedValueField({ show_on_card: true, is_dimension: true })).toBe(false);
    expect(isPinnedValueField({ show_on_card: false, is_dimension: false })).toBe(false);
  });
});

describe("CardItem attention count honors the lane rule (#2617)", () => {
  const full = (values: Record<number, string>, plans: Card["dimension_plans"]) => ({
    id: 1, uid: "carduid00001", column: 10, swimlane: 20, title: "Lane rule", description: "", priority: "low", assignee: null, labels: [],
    due_date: null, weight: 1, position: 0, created_by: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1,
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: "",
    custom_field_values: card(values, plans).custom_field_values, dimension_plans: plans,
  }) as unknown as Card;

  it("a lane-N/A dimension with a passed target gives no attention text; without the lane rule it does", () => {
    const c = full({ 1: "Pending" }, [plan(1, "2000-01-01")]);
    const { unmount } = render(<CardItem card={c} customFieldDefinitions={[def(1, "Security")]} laneNotApplicableIds={[1]} />);
    expect(screen.queryByTestId("card-dimension-attention")).not.toBeInTheDocument();
    expect(screen.queryByText(/need.* attention/)).not.toBeInTheDocument();
    unmount();
    render(<CardItem card={c} customFieldDefinitions={[def(1, "Security")]} />);
    expect(screen.getByTestId("card-dimension-attention")).toHaveTextContent("1 needs attention");
  });
  it("draws a pinned chip as not applicable on the card face when the lane says so (#3092)", () => {
    const c = full({ 1: "Pending" }, []);
    const { container } = render(<CardItem card={c} customFieldDefinitions={[def(1, "Security")]} laneNotApplicableIds={[1]} />);
    expect(container.querySelector("li[data-dimension-state]")).toHaveAttribute("data-dimension-state", "not_applicable");
  });
  it("dimensionsNeedingAttention skips lane-N/A ids", () => {
    const c = card({ 1: "Pending" }, [plan(1, "2000-01-01")]);
    expect(dimensionsNeedingAttention(c, [def(1, "Security")], "2026-11-28", [1])).toEqual([]);
  });
});

describe("pinned chips and the lane's not-applicable mark (#3092)", () => {
  const defs = [def(1, "Security"), def(2, "Budget")];

  it("marks a lane-not-applicable chip over the card's own value", () => {
    const states = pinnedDimensionStates(card({ 1: "Pending", 2: "Approved" }), defs, [], [1]);
    expect(states.map((s) => [s.name, s.state, s.fromLane])).toEqual([["Security", "not_applicable", true], ["Budget", "done", false]]);
  });

  it("shows the card's own value when no lane ids are given", () => {
    const states = pinnedDimensionStates(card({ 1: "Pending" }), defs);
    expect(states.map((s) => [s.state, s.fromLane])).toEqual([["open", false], ["open", false]]);
  });
});

describe("Not set chip (#2974)", () => {
  const check = { id: 1, name: "Legal", state: "open" as const, fromLane: false };

  it("says not set in words and tooltip, keeps the name visible, and draws a dashed shape", () => {
    render(<DimensionChips dimensions={[{ ...check, notSet: true }]} attention={[]} />);
    const chip = screen.getByRole("listitem");
    expect(screen.getByText("Legal: not set")).toHaveClass("sr-only");
    expect(chip).toHaveAttribute("title", "Legal: not set. Set in the card's Custom fields.");
    expect(chip).toHaveAttribute("data-dimension-state", "open");
    expect(chip).toHaveClass("border-dashed");
    expect(chip.querySelectorAll("svg circle")).toHaveLength(2);
  });

  it("draws an open check with a value as before", () => {
    render(<DimensionChips dimensions={[check]} attention={[]} />);
    expect(screen.getByRole("listitem")).not.toHaveClass("border-dashed");
    expect(screen.getByRole("listitem").querySelectorAll("svg circle")).toHaveLength(1);
  });

  it("prints the words at phone width", () => {
    render(<DimensionChips dimensions={[{ ...check, notSet: true }]} attention={[]} spelledOut />);
    expect(screen.getAllByText("Legal: not set")).toHaveLength(2);
  });
});
