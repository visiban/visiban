import { describe, it, expect } from "vitest";
import {
  addDays, customFieldFilterText, isCustomFieldFilterValueActive, isValidCustomFieldFilterValue, matchesChoiceOperator,
  matchesDateFilter, matchesMultiFilter, matchesTextFilter, normalizeFiltersForSave, switchChoiceFilterOp,
  switchDateFilterOp, switchMultiFilterOp, switchTextFilterOp, withListFilterChoices, listFilterChoices,
  type DateFilterValue, type MultiFilterValue, type TextFilterValue,
} from "../utils/customFieldFilter";
import { filterCards } from "../utils/filterCards";
import { EMPTY_FILTER, type CustomFieldFilterValue } from "../components/Board/FilterBar";
import { loadCustomFields } from "../hooks/usePersistedFilters";
import type { Card, CustomFieldDefinition } from "../types";

// #1847 — date / text / choice / multi-select custom-field filter operators.

const TODAY = "2026-11-10";
const d = (over: Partial<DateFilterValue>): DateFilterValue => ({ kind: "date", equals: "", ...over });
const t = (over: Partial<TextFilterValue>): TextFilterValue => ({ kind: "text", query: "", ...over });
const m = (over: Partial<MultiFilterValue>): MultiFilterValue => ({ kind: "multi_choice", values: [], ...over });

describe("date operators", () => {
  it.each([
    ["on", d({ equals: "2026-11-03" }), "2026-11-03", true],
    ["on, other day", d({ equals: "2026-11-03" }), "2026-11-04", false],
    ["before is exclusive", d({ op: "before", max: "2026-11-03" }), "2026-11-03", false],
    ["before", d({ op: "before", max: "2026-11-03" }), "2026-11-02", true],
    ["after is exclusive", d({ op: "after", min: "2026-11-03" }), "2026-11-03", false],
    ["after", d({ op: "after", min: "2026-11-03" }), "2026-11-04", true],
    ["between inclusive low", d({ op: "between", min: "2026-11-01", max: "2026-11-30" }), "2026-11-01", true],
    ["between inclusive high", d({ op: "between", min: "2026-11-01", max: "2026-11-30" }), "2026-11-30", true],
    ["between outside", d({ op: "between", min: "2026-11-01", max: "2026-11-30" }), "2026-12-01", false],
    ["between from only", d({ op: "between", min: "2026-11-01" }), "2027-01-01", true],
    ["between inverted matches nothing", d({ op: "between", min: "2026-11-30", max: "2026-11-01" }), "2026-11-15", false],
    ["invalid bound is absent", d({ op: "between", min: "2026-02-30", max: "2026-11-30" }), "2020-01-01", true],
    ["empty, no value", d({ op: "empty" }), undefined, true],
    ["empty, blank value", d({ op: "empty" }), "  ", true],
    ["empty, has value", d({ op: "empty" }), "2026-11-03", false],
    ["not_empty", d({ op: "not_empty" }), "2026-11-03", true],
    ["not_empty, no value", d({ op: "not_empty" }), undefined, false],
    ["overdue", d({ op: "relative", preset: "overdue" }), "2026-11-09", true],
    ["overdue, today is not", d({ op: "relative", preset: "overdue" }), TODAY, false],
    ["today", d({ op: "relative", preset: "today" }), TODAY, true],
    ["next 7 days, sixth day", d({ op: "relative", preset: "next_7" }), "2026-11-16", true],
    ["next 7 days, seventh day out", d({ op: "relative", preset: "next_7" }), "2026-11-17", false],
    ["last 30 days, 29 back", d({ op: "relative", preset: "last_30" }), "2026-10-12", true],
    ["last 30 days, 30 back", d({ op: "relative", preset: "last_30" }), "2026-10-11", false],
    ["relative, no value", d({ op: "relative", preset: "today" }), undefined, false],
    ["range op, non-ISO card value", d({ op: "after", min: "2026-01-01" }), "soon", false],
  ] as const)("%s", (_label, v, card, want) => {
    expect(matchesDateFilter(v, card, TODAY)).toBe(want);
  });

  it("adds days across month, year and leap boundaries in UTC", () => {
    expect(addDays("2026-12-28", 6)).toBe("2027-01-03");
    expect(addDays("2028-02-27", 2)).toBe("2028-02-29");
    expect(addDays("2026-03-30", -29)).toBe("2026-03-01");
    expect(addDays("2026-03-08", 1)).toBe("2026-03-09"); // a US DST change day
  });

  it("is active only with the operand its op needs", () => {
    expect(isCustomFieldFilterValueActive(d({}))).toBe(false);
    expect(isCustomFieldFilterValueActive(d({ op: "between" }))).toBe(false);
    expect(isCustomFieldFilterValueActive(d({ op: "before", min: "2026-01-01" }))).toBe(false);
    expect(isCustomFieldFilterValueActive(d({ op: "after", min: "2026-01-01" }))).toBe(true);
    expect(isCustomFieldFilterValueActive(d({ op: "relative" }))).toBe(false);
    expect(isCustomFieldFilterValueActive(d({ op: "relative", preset: "today" }))).toBe(true);
    expect(isCustomFieldFilterValueActive(d({ op: "empty" }))).toBe(true);
  });

  it("switching op carries the typed date", () => {
    expect(switchDateFilterOp(d({ equals: "2026-11-03" }), "before")).toEqual(d({ op: "before", max: "2026-11-03" }));
    expect(switchDateFilterOp(d({ op: "before", max: "2026-11-03" }), "between")).toEqual(d({ op: "between", min: "", max: "2026-11-03" }));
    expect(switchDateFilterOp(d({ op: "after", min: "2026-11-03" }), "eq")).toEqual(d({ equals: "2026-11-03" }));
    expect(switchDateFilterOp(d({ op: "between", min: "a", max: "b" }), "between")).toEqual(d({ op: "between", min: "a", max: "b" }));
    expect(switchDateFilterOp(d({}), "relative")).toEqual(d({ op: "relative", preset: "overdue" }));
    expect(switchDateFilterOp(d({ equals: "x" }), "empty")).toEqual(d({ op: "empty" }));
  });
});

describe("text operators", () => {
  it.each([
    ["contains (legacy)", t({ query: "leg" }), "Legal", true],
    ["contains, no value", t({ query: "leg" }), undefined, false],
    ["is exactly, ignores case and padding", t({ op: "exact", operand: " bob " }), "Bob", true],
    ["is exactly, longer value", t({ op: "exact", operand: "bob" }), "Bobby", false],
    ["starts with", t({ op: "starts", operand: "HTTPS://" }), "https://x.test", true],
    ["starts with, inside", t({ op: "starts", operand: "x" }), "https://x.test", false],
    ["empty", t({ op: "empty" }), "", true],
    ["empty, has value", t({ op: "empty" }), "a", false],
    ["not_empty", t({ op: "not_empty" }), "a", true],
    ["not_empty, no row", t({ op: "not_empty" }), undefined, false],
  ] as const)("%s", (_label, v, card, want) => {
    expect(matchesTextFilter(v, card)).toBe(want);
  });

  it("switching op carries the text, and an unfilled exact is inactive", () => {
    expect(switchTextFilterOp(t({ query: "bob" }), "exact")).toEqual(t({ op: "exact", operand: "bob" }));
    expect(switchTextFilterOp(t({ op: "starts", operand: "bo" }), "contains")).toEqual(t({ query: "bo" }));
    expect(switchTextFilterOp(t({ query: "bo" }), "not_empty")).toEqual(t({ op: "not_empty" }));
    expect(isCustomFieldFilterValueActive(t({ op: "exact", operand: "  " }))).toBe(false);
  });
});

describe("dropdown operators", () => {
  const c = (over: object) => ({ kind: "choice" as const, values: [] as string[], ...over });
  it.each([
    ["is any of (legacy)", c({ values: ["High"] }), "High", true],
    ["is none of", c({ op: "not_in", operands: ["High"] }), "Low", true],
    ["is none of, excluded", c({ op: "not_in", operands: ["High"] }), "High", false],
    ["is none of, no value matches", c({ op: "not_in", operands: ["High"] }), undefined, true],
    ["is empty", c({ op: "empty" }), undefined, true],
    ["is empty, has value", c({ op: "empty" }), "High", false],
    ["has a value", c({ op: "not_empty" }), "High", true],
  ] as const)("%s", (_label, v, card, want) => {
    expect(matchesChoiceOperator(v, card)).toBe(want);
  });

  it("a checkbox with no row is \"false\" under is none of too (#1848)", () => {
    const card = { id: 1, custom_field_values: [] } as unknown as Card;
    const filters = { ...EMPTY_FILTER, customFields: { 6: { kind: "choice" as const, values: [], op: "not_in" as const, operands: ["false"] } } };
    expect(filterCards([card], filters, null, TODAY, [{ id: 6, field_type: "checkbox" }])).toEqual([]);
  });

  it("switching op moves the picked choices between values and operands", () => {
    expect(switchChoiceFilterOp(c({ values: ["A"] }), "not_in")).toEqual(c({ op: "not_in", operands: ["A"] }));
    expect(switchChoiceFilterOp(c({ op: "not_in", operands: ["A"] }), "in")).toEqual(c({ values: ["A"] }));
    expect(switchChoiceFilterOp(c({ values: ["A"] }), "empty")).toEqual(c({ op: "empty" }));
    expect(withListFilterChoices(c({ op: "not_in", operands: ["A"] }), ["B"])).toEqual(c({ op: "not_in", operands: ["B"] }));
    expect(withListFilterChoices(c({}), ["B"])).toEqual(c({ values: ["B"] }));
    expect(listFilterChoices(c({ op: "empty" }))).toEqual([]);
  });
});

describe("multi-select operators", () => {
  it.each([
    ["any (legacy)", m({ values: ["web", "ios"] }), '["web"]', true],
    ["any, substring is not membership", m({ values: ["web"] }), '["webhooks"]', false],
    ["all", m({ op: "all", operands: ["web", "api"] }), '["api","web","x"]', true],
    ["all, one missing", m({ op: "all", operands: ["web", "api"] }), '["web"]', false],
    ["none", m({ op: "none", operands: ["web"] }), '["api"]', true],
    ["none, empty field matches", m({ op: "none", operands: ["web"] }), undefined, true],
    ["none, holds one", m({ op: "none", operands: ["web"] }), '["web"]', false],
    ["empty, []", m({ op: "empty" }), "[]", true],
    ["empty, blank", m({ op: "empty" }), "", true],
    ["empty, no row", m({ op: "empty" }), undefined, true],
    ["not_empty", m({ op: "not_empty" }), '["web"]', true],
  ] as const)("%s", (_label, v, card, want) => {
    expect(matchesMultiFilter(v, card)).toBe(want);
  });

  it("switching op and activity", () => {
    expect(switchMultiFilterOp(m({ values: ["a"] }), "all")).toEqual(m({ op: "all", operands: ["a"] }));
    expect(switchMultiFilterOp(m({ op: "none", operands: ["a"] }), "any")).toEqual(m({ values: ["a"] }));
    expect(switchMultiFilterOp(m({ values: ["a"] }), "not_empty")).toEqual(m({ op: "not_empty" }));
    expect(isCustomFieldFilterValueActive(m({ op: "all" }))).toBe(false);
    expect(isCustomFieldFilterValueActive(m({ op: "empty" }))).toBe(true);
  });
});

describe("the one formatter (#1850)", () => {
  const def = (field_type: string) => ({ id: 1, name: "F", field_type, choices: [], number_decimals: null } as unknown as CustomFieldDefinition);
  it.each([
    ["date", { kind: "date", equals: "2026-11-03" }, "11/03/2026"],
    ["date", { kind: "date", equals: "", op: "before", max: "2026-11-03" }, "before 11/03/2026"],
    ["date", { kind: "date", equals: "", op: "after", min: "2026-11-03" }, "after 11/03/2026"],
    ["date", { kind: "date", equals: "", op: "between", min: "2026-11-01", max: "2026-11-30" }, "11/01/2026–11/30/2026"],
    ["date", { kind: "date", equals: "", op: "between", min: "2026-11-01" }, "from 11/01/2026"],
    ["date", { kind: "date", equals: "", op: "between", max: "2026-11-30" }, "until 11/30/2026"],
    ["date", { kind: "date", equals: "", op: "relative", preset: "next_7" }, "next 7 days"],
    ["date", { kind: "date", equals: "", op: "empty" }, "empty"],
    ["text", { kind: "text", query: "legal" }, "legal"],
    ["text", { kind: "text", query: "", op: "exact", operand: "Bob" }, 'is "Bob"'],
    ["url", { kind: "text", query: "", op: "starts", operand: "https://" }, 'starts with "https://"'],
    ["text", { kind: "text", query: "", op: "not_empty" }, "has a value"],
    ["dropdown", { kind: "choice", values: ["A", "B"] }, "A, B"],
    ["dropdown", { kind: "choice", values: [], op: "not_in", operands: ["A", "B"] }, "not A, B"],
    ["checkbox", { kind: "choice", values: ["true"] }, "Yes"],
    ["multi_select", { kind: "multi_choice", values: [], op: "all", operands: ["web", "api"] }, "all of web, api"],
    ["multi_select", { kind: "multi_choice", values: [], op: "none", operands: ["web"] }, "none of web"],
    ["number", { kind: "number", equals: "", op: "between", min: "3", max: "8" }, "3–8"],
  ] as const)("%s %j", (type, v, want) => {
    expect(customFieldFilterText(def(type), v as CustomFieldFilterValue, "MM/DD/YYYY")).toBe(want);
  });
});

describe("load and save", () => {
  it("loads legacy and new shapes, and drops only an entry with an unknown op", () => {
    const raw = {
      1: { kind: "date", equals: "2026-11-03" },
      2: { kind: "text", query: "x" },
      3: { kind: "date", equals: "", op: "relative", preset: "today" },
      4: { kind: "multi_choice", values: [], op: "all", operands: ["a"] },
      5: { kind: "date", equals: "", op: "on" },
      6: { kind: "text", query: "", op: "exact", operand: 5 },
      7: { kind: "choice", values: [], op: "any" },
      8: { kind: "date", equals: "", op: "relative", preset: "tomorrow" },
      9: { kind: "multi_choice", values: [], operands: "a" },
    };
    expect(Object.keys(loadCustomFields(raw))).toEqual(["1", "2", "3", "4"]);
    expect(isValidCustomFieldFilterValue(null)).toBe(false);
    expect(isValidCustomFieldFilterValue({ kind: "bogus" })).toBe(false);
  });

  it("collapses an inactive operator entry to its legacy empty shape and leaves legacy entries alone", () => {
    const out = normalizeFiltersForSave({
      ...EMPTY_FILTER,
      customFields: {
        1: { kind: "date", equals: "", op: "before" },
        2: { kind: "text", query: "", op: "exact", operand: "" },
        3: { kind: "choice", values: [], op: "not_in", operands: [] },
        4: { kind: "multi_choice", values: [], op: "none" },
        5: { kind: "text", query: "" },
        6: { kind: "date", equals: "", op: "after", min: "2026-01-01" },
      },
    });
    expect(out.customFields).toEqual({
      1: { kind: "date", equals: "" },
      2: { kind: "text", query: "" },
      3: { kind: "choice", values: [] },
      4: { kind: "multi_choice", values: [] },
      5: { kind: "text", query: "" },
      6: { kind: "date", equals: "", op: "after", min: "2026-01-01" },
    });
  });
});

describe("filterCards routes every kind through the operators", () => {
  it("date before, text exact, multi none together (AND)", () => {
    const mk = (id: number, vals: [number, string][]) => ({ id, custom_field_values: vals.map(([f, value]) => ({ field_definition: f, value })), labels: [], assignee: null } as unknown as Card);
    const cards = [mk(1, [[1, "2026-11-01"], [2, "Bob"]]), mk(2, [[1, "2026-11-05"], [2, "Bob"]]), mk(3, [[1, "2026-11-01"], [2, "Bob"], [3, '["web"]']])];
    const filters = {
      ...EMPTY_FILTER,
      customFields: {
        1: d({ op: "before", max: "2026-11-03" }),
        2: t({ op: "exact", operand: "bob" }),
        3: m({ op: "none", operands: ["web"] }),
      },
    };
    expect(filterCards(cards, filters, null, TODAY)).toEqual([1]);
  });
});
