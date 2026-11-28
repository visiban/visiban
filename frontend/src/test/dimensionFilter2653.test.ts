import { describe, it, expect } from "vitest";
import { filterCards, hasActiveClientFilters } from "../utils/filterCards";
import { EMPTY_FILTER, countActiveFilters, type CustomFieldFilterValue, type FilterState } from "../components/Board/FilterBar";
import { dimensionFilterResolution, dimensionFilterSummary, isDimensionStale, matchesDimensionFilter } from "../utils/dimensionFilter";
import type { Card, CustomFieldDefinition } from "../types";
import type { StageFilterContext } from "../utils/stageFilter";

// #2653 — a dimension field's Resolution, Unassigned and Stale filters.
const FIELD = 5;
const NOW = Date.parse("2026-11-28T12:00:00Z");
const DAY = 86_400_000;
const iso = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString();
const owner = { id: 9, username: "pia", first_name: "", last_name: "", email: "", avatar_url: null } as unknown as NonNullable<Card["dimension_plans"]>[number]["owner"];

function makeCard(id: number, overrides: Partial<Card> = {}): Card {
  return {
    id, uid: `carduid${id}`, column: 10, swimlane: 20, title: "Card",
    description: "", priority: "medium", assignee: null, labels: [],
    due_date: null, weight: 1, position: 0, created_by: null,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, archived_at: null, version: 1,
    custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: "",
    ...overrides,
  };
}
const withValue = (id: number, value: string, extra: Partial<Card> = {}) =>
  makeCard(id, { custom_field_values: [{ field_definition: FIELD, value }], ...extra });

const def = {
  id: FIELD, name: "Security review", field_type: "dropdown", is_dimension: true,
  choices: ["Requested", "Approved", "Waived", "Legacy"],
  // "Legacy" has no mapped resolution: it counts as open.
  choice_resolutions: { Requested: "open", Approved: "satisfied", Waived: "not_applicable" },
} as unknown as CustomFieldDefinition;

const ctx: StageFilterContext = {
  columns: [{ id: 10, sub_columns: [], tracks: [] }],
  swimlanes: [{ id: 20, not_applicable_field_ids: [] }, { id: 21, not_applicable_field_ids: [FIELD] }],
  definitions: [def],
};
const clock = { stalenessThresholdDays: 14, now: NOW };

function run(cards: Card[], entry: CustomFieldFilterValue, opts: { ctx?: StageFilterContext; clock?: typeof clock } = { ctx, clock }) {
  const filters: FilterState = { ...EMPTY_FILTER, customFields: { [FIELD]: entry } };
  return filterCards(cards, filters, null, "2026-11-28", [def], undefined, opts.ctx, opts.clock);
}

const cards = [
  withValue(1, "Requested"),
  withValue(2, "Approved"),
  withValue(3, "Waived"),
  makeCard(4), // not set
  withValue(5, "Legacy"), // unmapped choice: open
  withValue(6, "Approved", { swimlane: 21 }), // lane exception: not applicable
  makeCard(7, { swimlane: 21 }), // not set, but the lane marks it not applicable
];

describe("dimension Resolution filter (#2653)", () => {
  it.each([
    ["open", [1, 5]],
    ["not_set", [4]],
    ["done", [2]],
    ["not_applicable", [3, 6, 7]],
  ] as const)("%s", (r, ids) => {
    expect(run(cards, { kind: "choice", values: [], resolutions: [r] })).toEqual(ids);
  });

  it("ORs resolutions within the field", () => {
    expect(run(cards, { kind: "choice", values: [], resolutions: ["open", "not_set"] })).toEqual([1, 4, 5]);
  });

  it("ORs resolutions with exact states", () => {
    expect(run(cards, { kind: "choice", values: ["Approved"], resolutions: ["not_set"] })).toEqual([2, 4, 6]);
  });

  it("counts a value whose choice has no resolution as open", () => {
    expect(dimensionFilterResolution(withValue(1, "Legacy"), FIELD, ctx)).toBe("open");
    expect(dimensionFilterResolution(withValue(1, "Gone from choices"), FIELD, ctx)).toBe("open");
  });

  it("puts the lane's not-applicable mark ahead of the card's value", () => {
    expect(dimensionFilterResolution(withValue(1, "Approved", { swimlane: 21 }), FIELD, ctx)).toBe("not_applicable");
  });

  it("keeps a plain exact-choice filter unchanged", () => {
    expect(run(cards, { kind: "choice", values: ["Approved"] })).toEqual([2, 6]);
  });

  it("an empty resolutions list filters nothing", () => {
    expect(run(cards, { kind: "choice", values: [], resolutions: [] })).toEqual(cards.map((c) => c.id));
  });
});

describe("dimension Unassigned filter (#2653)", () => {
  const plans = (o: typeof owner) => ({ dimension_plans: [{ field_id: FIELD, owner: o, next_action: "", target_date: null, updated_at: "" }] }) as Partial<Card>;
  const set = [
    withValue(1, "Requested", plans(owner)), // open, owned
    withValue(2, "Requested", plans(null)), // open, plan with no owner
    withValue(3, "Requested"), // open, no plan
    makeCard(4), // not set, no plan
    withValue(5, "Approved"), // done: never unassigned
    withValue(6, "Requested", { swimlane: 21 }), // lane not applicable
    makeCard(7, { dimension_plans: [{ field_id: 99, owner, next_action: "", target_date: null, updated_at: "" }] } as Partial<Card>), // owner on another dimension
  ];
  it("matches open or not set dimensions with no plan owner", () => {
    expect(run(set, { kind: "choice", values: [], unassigned: true })).toEqual([2, 3, 4, 7]);
  });
  it("ANDs with the Resolution filter", () => {
    expect(run(set, { kind: "choice", values: [], resolutions: ["not_set"], unassigned: true })).toEqual([4, 7]);
  });
});

describe("dimension Stale filter (#2653)", () => {
  const state = (changed_at: string | null) => ({ dimension_states: [{ field_id: FIELD, changed_at }] });
  const set = [
    withValue(1, "Requested", state(iso(20))), // open, 20 days: stale
    withValue(2, "Requested", state(iso(3))), // open, 3 days
    withValue(3, "Requested", state(iso(14))), // exactly the threshold: stale
    makeCard(4, { column_entered_at: iso(30) }), // not set, aged from the column visit
    withValue(5, "Approved", state(iso(40))), // done: never stale
    withValue(6, "Requested", { ...state(null), column_entered_at: iso(15) }), // unknown change, older than the visit
    withValue(7, "Requested", state(null)), // no evidence of age
    withValue(8, "Requested", { ...state(iso(40)), swimlane: 21 }), // lane not applicable
  ];
  it("matches open or not set dimensions unchanged for the threshold or more", () => {
    expect(run(set, { kind: "choice", values: [], stale: true })).toEqual([1, 3, 4, 6]);
  });
  it("uses the board's threshold", () => {
    expect(run(set, { kind: "choice", values: [], stale: true }, { ctx, clock: { ...clock, stalenessThresholdDays: 25 } })).toEqual([4]);
  });
  it("ignores an unparseable time", () => {
    expect(isDimensionStale(makeCard(1, { column_entered_at: "not a date" }), FIELD, 1, NOW)).toBe(false);
  });
});

describe("dimension filter guards (#1075)", () => {
  it("an active dimension key matches nothing without the board context", () => {
    expect(run(cards, { kind: "choice", values: [], resolutions: ["open"] }, {})).toEqual([]);
    expect(run(cards, { kind: "choice", values: [], stale: true }, { ctx })).toEqual([]);
    expect(matchesDimensionFilter(cards[0], FIELD, { values: [], unassigned: true }, false, undefined)).toBe(false);
  });

  it("counts a dimension-only entry as an active filter", () => {
    const filters: FilterState = { ...EMPTY_FILTER, customFields: { [FIELD]: { kind: "choice", values: [], stale: true } } };
    expect(hasActiveClientFilters(filters)).toBe(true);
    expect(countActiveFilters(filters)).toBe(1);
    expect(hasActiveClientFilters({ ...EMPTY_FILTER, customFields: { [FIELD]: { kind: "choice", values: [], resolutions: [], unassigned: false } } })).toBe(false);
  });
});

describe("dimensionFilterSummary (#2653)", () => {
  it("lists resolutions in display order, then exact states, then unassigned and stale", () => {
    expect(dimensionFilterSummary({ values: ["Legacy"], resolutions: ["not_set", "open"], unassigned: true, stale: true })).toBe("open, not set, Legacy · unassigned · stale");
    expect(dimensionFilterSummary({ values: [], stale: true })).toBe("stale");
  });
});
