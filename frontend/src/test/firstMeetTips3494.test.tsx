import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import DimensionSettings from "../components/Board/DimensionSettings";
import { changedDimension, pickFirstMeetMessage, type FirstMeetInput } from "../hooks/useFirstMeetMessage";
import { childCardsTip, dimensionsTip } from "../utils/firstMeetCopy";
import { docsUrl } from "../help/docsUrl";
import type { BoardFull, Column, CustomFieldDefinition, User } from "../types";

const col = (id: number, name: string): Column => ({ id, name, position: id } as Column);
const base = (extra: Partial<FirstMeetInput> = {}): FirstMeetInput => ({
  board: { columns: [col(1, "To do"), col(2, "Review")], custom_field_definitions: [], custom_field_sets: [], always_show_column_rules: false } as unknown as BoardFull,
  user: { id: 7, show_column_rules: null, dismissed_notices: [] } as unknown as User,
  role: "member",
  tourRunning: false,
  visit: {},
  localDismissed: new Set(),
  showSubColumns: true,
  hiddenColumnIds: new Set(),
  collapsedColumnIds: new Set(),
  dimensionsByColumn: new Map([[2, ["Security review"]]]),
  childCardColumnIds: new Set([1]),
  ...extra,
});

describe("dimensions and child cards first-use tips (#3494)", () => {
  it("shows the dimensions tip under the column that draws a chip, then the child cards tip on a later visit", () => {
    expect(pickFirstMeetMessage(base())).toEqual({ kind: "tip", key: "tip_dimensions", columnId: 2, text: dimensionsTip(["Security review"]) });
    const seen = { id: 7, dismissed_notices: ["tip_dimensions"] } as unknown as User;
    expect(pickFirstMeetMessage(base({ user: seen }))).toEqual({ kind: "tip", key: "tip_child_cards_use", columnId: 1, text: childCardsTip("To do") });
    // One message per visit: after the dimensions tip claimed the visit, the child tip waits.
    expect(pickFirstMeetMessage(base({ user: seen, visit: { shown: "tip_dimensions" } }))).toBeNull();
  });

  it("shows neither when the concept is not drawn (input absent or empty)", () => {
    expect(pickFirstMeetMessage(base({ dimensionsByColumn: undefined, childCardColumnIds: undefined }))).toBeNull();
    expect(pickFirstMeetMessage(base({ dimensionsByColumn: new Map(), childCardColumnIds: new Set() }))).toBeNull();
  });

  it("is never shown to board admins or viewers", () => {
    expect(pickFirstMeetMessage(base({ role: "admin" }))).toBeNull();
    expect(pickFirstMeetMessage(base({ role: "viewer" }))).toBeNull();
  });

  it("counts a dimension value or plan change as using dimensions, and nothing else", () => {
    const defs = [{ id: 5, field_type: "dropdown", is_dimension: true }, { id: 6, field_type: "text" }] as unknown as CustomFieldDefinition[];
    const card = (value: string, other = "a") => ({ custom_field_values: [{ field_definition: 5, value }, { field_definition: 6, value: other }] }) as never;
    expect(changedDimension(card("Open"), card("Done"), defs)).toBe(true);
    expect(changedDimension(card("Open"), card("Open", "b"), defs)).toBe(false);
    expect(changedDimension({ custom_field_values: [], dimension_plans: [] }, { custom_field_values: [], dimension_plans: [{ field_id: 5 }] } as never, defs)).toBe(true);
    expect(changedDimension(undefined, card("Done"), defs)).toBe(false);
  });

  it("links the dimension fields page, from the field settings too", () => {
    render(<DimensionSettings checked={false} saved={false} lockReason={null} fieldName="Security review" onChange={vi.fn()} />);
    expect(screen.getByRole("link", { name: /about dimensions, opens docs/ })).toBeInTheDocument();
    expect(docsUrl("checks")).toContain("features/dimension-fields/#dimension-fields-13");
  });
});
