import { describe, it, expect } from "vitest";
import { filterCards, hasActiveClientFilters } from "../utils/filterCards";
import { EMPTY_FILTER, type CustomFieldFilterValue, type FilterState } from "../components/Board/FilterBar";
import type { Card, Priority } from "../types";
import { oracleFilterCards } from "./filterCardsAndOracle1309";
import { normalizeFiltersForSave } from "../utils/customFieldFilter";

// #1309 — the card filter join. The "and" path must be exactly the
// pre-refactor filterCards (frozen oracle); "or" passes a card that matches
// any active dimension, while search always narrows.

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: "carduid00001", column: 10, swimlane: 20, title: "Card",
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

// Deterministic PRNG so a failure reproduces.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const TODAY = "2026-11-10";
const DATES = ["2026-11-03", "2026-11-10", "2026-11-12", "2026-12-25", null];
const PRIORITIES: Priority[] = ["low", "medium", "high", "urgent"];
const TEXTS = ["Bob", "Glenda", "bobby tables", ""];
const CHOICES = ["High", "Low"];
const MULTI = ['["web","api"]', '["web"]', "[]"];
const USERS = [{ id: 1, username: "a" }, { id: 2, username: "b" }];

function randomCard(r: () => number, id: number): Card {
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
  const cfv: Card["custom_field_values"] = [];
  if (r() < 0.7) cfv.push({ field_definition: 1, value: pick(TEXTS) });
  if (r() < 0.7) cfv.push({ field_definition: 2, value: pick(DATES.filter(Boolean)) as string });
  if (r() < 0.7) cfv.push({ field_definition: 3, value: String(Math.floor(r() * 10)) });
  if (r() < 0.7) cfv.push({ field_definition: 4, value: pick(CHOICES) });
  if (r() < 0.7) cfv.push({ field_definition: 5, value: pick(MULTI) });
  if (r() < 0.5) cfv.push({ field_definition: 6, value: "true" });
  return makeCard({
    id,
    title: pick(["Fix login", "Write docs", "Ship it"]),
    priority: pick(PRIORITIES),
    assignee: r() < 0.6 ? (pick(USERS) as Card["assignee"]) : null,
    labels: [{ id: 7, name: "bug", color: "#f00" }, { id: 8, name: "ux", color: "#0f0" }].filter(() => r() < 0.5) as Card["labels"],
    due_date: pick(DATES),
    is_blocked: r() < 0.3,
    custom_field_values: cfv,
  });
}

function randomLegacyFilter(r: () => number): FilterState {
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
  const customFields: Record<number, CustomFieldFilterValue> = {};
  if (r() < 0.4) customFields[1] = { kind: "text", query: pick(["bob", "", "glen"]) };
  if (r() < 0.4) customFields[2] = { kind: "date", equals: pick(["2026-11-03", "2026-11-10", ""]) };
  if (r() < 0.4) customFields[3] = r() < 0.5 ? { kind: "number", equals: String(Math.floor(r() * 10)) } : { kind: "number", equals: "", op: "between", min: "2", max: "6" };
  if (r() < 0.4) customFields[4] = { kind: "choice", values: CHOICES.filter(() => r() < 0.5) };
  if (r() < 0.4) customFields[5] = { kind: "multi_choice", values: ["web", "api"].filter(() => r() < 0.5) };
  if (r() < 0.4) customFields[6] = { kind: "choice", values: [pick(["true", "false"])] };
  return {
    ...EMPTY_FILTER,
    search: r() < 0.2 ? pick(["fix", "docs"]) : "",
    assigneeIds: r() < 0.4 ? [pick([1, 2, -1])] : [],
    labelIds: r() < 0.4 ? [7, 8].filter(() => r() < 0.6) : [],
    priorities: r() < 0.4 ? PRIORITIES.filter(() => r() < 0.4) : [],
    dueDate: r() < 0.4 ? pick(["overdue", "today", "this_week", "none"] as const) : null,
    ...(r() < 0.2 ? { dueRange: { from: "2026-11-05" } } : {}),
    ...(r() < 0.2 ? { blockedOnly: true } : {}),
    customFields,
  };
}

describe("filterCards — the AND path is unchanged (#1309 frozen oracle)", () => {
  it("matches the pre-refactor filterCards on 500 random boards and filters", () => {
    const r = rng(1309);
    const defs = [{ id: 6, field_type: "checkbox" }];
    for (let i = 0; i < 500; i++) {
      const cards = Array.from({ length: 12 }, (_, j) => randomCard(r, j + 1));
      const filters = randomLegacyFilter(r);
      const expected = oracleFilterCards(cards, filters, null, TODAY, defs);
      expect(filterCards(cards, filters, null, TODAY, defs)).toEqual(expected);
      expect(filterCards(cards, { ...filters, cardJoin: "and" }, null, TODAY, defs)).toEqual(expected);
    }
  });
});

describe("filterCards — match any (#1309)", () => {
  const bob = makeCard({ id: 1, custom_field_values: [{ field_definition: 1, value: "Bob" }] });
  const glenda = makeCard({ id: 2, custom_field_values: [{ field_definition: 2, value: "Glenda" }] });
  const both = makeCard({ id: 3, custom_field_values: [{ field_definition: 1, value: "Bob" }, { field_definition: 2, value: "Glenda" }] });
  const neither = makeCard({ id: 4 });
  const cards = [bob, glenda, both, neither];
  const twoFields: FilterState = {
    ...EMPTY_FILTER,
    customFields: { 1: { kind: "text", query: "bob" }, 2: { kind: "text", query: "glenda" } },
  };

  it("the reported case: AE: Bob or SA: Glenda", () => {
    expect(filterCards(cards, twoFields)).toEqual([3]);
    expect(filterCards(cards, { ...twoFields, cardJoin: "or" })).toEqual([1, 2, 3]);
  });

  it("joins built-in dimensions too (assignee or label)", () => {
    const a = makeCard({ id: 1, assignee: { id: 5, username: "x" } as Card["assignee"] });
    const l = makeCard({ id: 2, labels: [{ id: 9, name: "bug", color: "#f00" }] as Card["labels"] });
    const n = makeCard({ id: 3 });
    const f: FilterState = { ...EMPTY_FILTER, assigneeIds: [5], labelIds: [9], cardJoin: "or" };
    expect(filterCards([a, l, n], f)).toEqual([1, 2]);
  });

  it("with no active dimension every card passes, under either join", () => {
    expect(filterCards(cards, { ...EMPTY_FILTER, cardJoin: "or" })).toEqual([1, 2, 3, 4]);
  });

  it("an inactive (empty) control never makes a card match under or", () => {
    const f: FilterState = { ...twoFields, customFields: { ...twoFields.customFields, 3: { kind: "text", query: "" } }, cardJoin: "or" };
    expect(filterCards(cards, f)).toEqual([1, 2, 3]);
  });

  it("one active dimension behaves the same under and and or", () => {
    const f: FilterState = { ...EMPTY_FILTER, customFields: { 1: { kind: "text", query: "bob" } } };
    expect(filterCards(cards, { ...f, cardJoin: "or" })).toEqual(filterCards(cards, f));
  });

  it("search always narrows, whatever the join", () => {
    const titled = cards.map((c) => ({ ...c, title: c.id === 2 ? "Launch" : "Other" }));
    expect(filterCards(titled, { ...twoFields, search: "launch", cardJoin: "or" })).toEqual([2]);
    expect(filterCards(titled, { ...twoFields, cardJoin: "or" }, [1])).toEqual([1]);
  });

  it("the due-date preset and the custom range are one dimension", () => {
    const due = makeCard({ id: 1, due_date: "2026-11-10" });
    const late = makeCard({ id: 2, due_date: "2026-11-20" });
    const f: FilterState = { ...EMPTY_FILTER, dueDate: "today", dueRange: { from: "2026-11-15" }, cardJoin: "or" };
    // Preset AND range inside the dimension: no card is both today and from the 15th.
    expect(filterCards([due, late], f, null, "2026-11-10")).toEqual([]);
  });

  it("sub-column and track state are separate dimensions", () => {
    // Without a stage context neither can resolve a card, so each matches nothing.
    const f: FilterState = { ...EMPTY_FILTER, subColumnIds: [1], trackStates: ["open"], priorities: ["high"], cardJoin: "or" };
    expect(filterCards([makeCard({ id: 1, priority: "high" }), makeCard({ id: 2 })], f)).toEqual([1]);
  });

  it("is not itself an active filter, and \"and\" is dropped on save", () => {
    expect(hasActiveClientFilters({ ...EMPTY_FILTER, cardJoin: "or" })).toBe(false);
    expect(normalizeFiltersForSave({ ...EMPTY_FILTER, cardJoin: "and" })).not.toHaveProperty("cardJoin");
    expect(normalizeFiltersForSave({ ...EMPTY_FILTER, cardJoin: "or" }).cardJoin).toBe("or");
  });
});

describe('normalizeFiltersForSave and the label join (#3048)', () => {
  it('keeps Any only while a label is picked', () => {
    expect(normalizeFiltersForSave({ ...EMPTY_FILTER, labelJoin: "or" })).not.toHaveProperty("labelJoin");
    expect(normalizeFiltersForSave({ ...EMPTY_FILTER, labelIds: [1], labelJoin: "or" }).labelJoin).toBe("or");
  });
});
