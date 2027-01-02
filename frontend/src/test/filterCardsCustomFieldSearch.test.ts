import { describe, it, expect } from "vitest";
import { cardMatchesCustomFieldSearch, customFieldSearchIds, filterCards, unionSearchIds } from "../utils/filterCards";
import { EMPTY_FILTER } from "../components/Board/FilterBar";
import type { Card, CustomFieldDefinition, CustomFieldType } from "../types";

// #1849 — board search over custom-field values.
function makeCard(id: number, values: { field_definition: number; value: string }[], title = "Card"): Card {
  return {
    id, uid: `carduid${id}`, column: 10, swimlane: 20, title,
    description: "", priority: "medium", assignee: null, labels: [],
    due_date: null, weight: 1, position: 0, created_by: null,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, archived_at: null, version: 1,
    custom_field_values: values,
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: "",
  };
}

function def(id: number, field_type: CustomFieldType, extra: Partial<CustomFieldDefinition> = {}): CustomFieldDefinition {
  return {
    id, uid: `f${id}`, name: `F${id}`, field_type, choices: [], position: id,
    show_on_card: false, is_required: false, help_text: "",
    number_prefix: "", number_suffix: "", number_decimals: null, number_style: "custom",
    choice_colors: {}, threshold_direction: "off", threshold_warn: null, threshold_alert: null,
    threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: "2026-01-01T00:00:00Z",
    ...extra,
  } as CustomFieldDefinition;
}

const ctx = (definitions: CustomFieldDefinition[], userDateFormat = "MM/DD/YYYY") => ({ definitions, userDateFormat });

describe("cardMatchesCustomFieldSearch (#1849)", () => {
  it("matches text case-insensitively", () => {
    const c = ctx([def(1, "text")]);
    expect(cardMatchesCustomFieldSearch(makeCard(1, [{ field_definition: 1, value: "Acme Corp" }]), "acme", c)).toBe(true);
    expect(cardMatchesCustomFieldSearch(makeCard(1, [{ field_definition: 1, value: "Acme Corp" }]), "zzz", c)).toBe(false);
  });

  it("matches a URL fragment", () => {
    const c = ctx([def(1, "url")]);
    expect(cardMatchesCustomFieldSearch(makeCard(1, [{ field_definition: 1, value: "https://zendesk.com/t/4521" }]), "t/4521", c)).toBe(true);
  });

  it("matches a dropdown choice by its text", () => {
    const c = ctx([def(1, "dropdown", { choices: ["Gold", "Silver"] })]);
    expect(cardMatchesCustomFieldSearch(makeCard(1, [{ field_definition: 1, value: "Gold" }]), "gol", c)).toBe(true);
  });

  it("matches multi-select on entries, not JSON punctuation", () => {
    const c = ctx([def(1, "multi_select", { choices: ["web", "webhooks"] })]);
    const card = makeCard(1, [{ field_definition: 1, value: JSON.stringify(["web", "webhooks"]) }]);
    expect(cardMatchesCustomFieldSearch(card, "hooks", c)).toBe(true);
    expect(cardMatchesCustomFieldSearch(card, "[", c)).toBe(false);
    expect(cardMatchesCustomFieldSearch(card, '"', c)).toBe(false);
    expect(cardMatchesCustomFieldSearch(card, "web\",", c)).toBe(false);
  });

  it("matches a number as displayed and as stored", () => {
    const c = ctx([def(1, "number", { number_prefix: "$", number_decimals: 2 })]);
    const card = makeCard(1, [{ field_definition: 1, value: "33000" }]);
    expect(cardMatchesCustomFieldSearch(card, "$33,000.00", c)).toBe(true);
    expect(cardMatchesCustomFieldSearch(card, "33000", c)).toBe(true);
    expect(cardMatchesCustomFieldSearch(card, "34", c)).toBe(false);
  });

  it("matches a date as the viewer formats it and as stored", () => {
    const card = makeCard(1, [{ field_definition: 1, value: "2026-03-07" }]);
    const c = ctx([def(1, "date")], "DD/MM/YYYY");
    expect(cardMatchesCustomFieldSearch(card, "07/03/2026", c)).toBe(true);
    expect(cardMatchesCustomFieldSearch(card, "2026-03-07", c)).toBe(true);
    expect(cardMatchesCustomFieldSearch(card, "03/07/2026", c)).toBe(false);
  });

  it("skips checkbox fields", () => {
    const c = ctx([def(1, "checkbox")]);
    const card = makeCard(1, [{ field_definition: 1, value: "true" }]);
    expect(cardMatchesCustomFieldSearch(card, "yes", c)).toBe(false);
    expect(cardMatchesCustomFieldSearch(card, "true", c)).toBe(false);
  });

  it("never matches a value whose field the board no longer defines", () => {
    const c = ctx([def(1, "text")]);
    expect(cardMatchesCustomFieldSearch(makeCard(1, [{ field_definition: 99, value: "secret" }]), "secret", c)).toBe(false);
  });

  it("falls back to the raw text for a value invalid for its type", () => {
    const c = ctx([def(1, "number")]);
    expect(cardMatchesCustomFieldSearch(makeCard(1, [{ field_definition: 1, value: "n/a pending" }]), "pending", c)).toBe(true);
  });

  it("returns false for an empty or blank query and for empty values", () => {
    const c = ctx([def(1, "text")]);
    expect(cardMatchesCustomFieldSearch(makeCard(1, [{ field_definition: 1, value: "x" }]), "  ", c)).toBe(false);
    expect(cardMatchesCustomFieldSearch(makeCard(1, [{ field_definition: 1, value: "" }]), "a", c)).toBe(false);
  });
});

describe("customFieldSearchIds and filterCards (#1849)", () => {
  const defs = [def(1, "text")];
  const cards = [
    makeCard(1, [{ field_definition: 1, value: "Initech" }]),
    makeCard(2, [], "Initech launch"),
    makeCard(3, []),
  ];

  it("returns matching ids, none for a blank query", () => {
    expect(customFieldSearchIds(cards, "initech", ctx(defs))).toEqual([1]);
    expect(customFieldSearchIds(cards, "", ctx(defs))).toEqual([]);
  });

  it("client search finds a field-value match alongside title matches when given the context", () => {
    const filters = { ...EMPTY_FILTER, search: "initech" };
    expect(filterCards(cards, filters, null, undefined, undefined, undefined, undefined, undefined, undefined, ctx(defs))).toEqual([1, 2]);
  });

  it("client search ignores custom fields without the context", () => {
    const filters = { ...EMPTY_FILTER, search: "initech" };
    expect(filterCards(cards, filters)).toEqual([2]);
  });
});

describe("unionSearchIds (#1849)", () => {
  const defs = [def(1, "text")];
  const cards = [
    makeCard(1, [{ field_definition: 1, value: "Initech" }]),
    makeCard(2, [], "Initech launch"),
    makeCard(3, []),
  ];

  it("adds a field-only match to the server ids", () => {
    const out = unionSearchIds(new Set([2]), cards, "initech", ctx(defs));
    expect([...(out ?? [])].sort()).toEqual([1, 2]);
  });

  it("does not add a card that matches nothing", () => {
    const out = unionSearchIds(new Set([2]), cards, "initech", ctx(defs));
    expect(out?.has(3)).toBe(false);
  });

  it("returns the server set itself when no field value matches", () => {
    const server = new Set([2]);
    expect(unionSearchIds(server, cards, "launch", ctx(defs))).toBe(server);
  });

  it("returns null when the server search is absent or errored, so filterCards matches fields itself", () => {
    expect(unionSearchIds(null, cards, "initech", ctx(defs))).toBeNull();
    const filters = { ...EMPTY_FILTER, search: "initech" };
    expect(filterCards(cards, filters, null, undefined, undefined, undefined, undefined, undefined, undefined, ctx(defs))).toEqual([1, 2]);
  });

  it("adds nothing for an empty search", () => {
    const server = new Set([2]);
    expect(unionSearchIds(server, cards, "", ctx(defs))).toBe(server);
  });
});
