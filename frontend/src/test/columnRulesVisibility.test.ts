import { describe, it, expect } from "vitest";
import table from "../utils/columnRulesCases.json";
import { boardHasColumnRules, resolveColumnRules } from "../utils/columnRulesVisibility";

// #3174 / #3202: the TS rule answers every row of the table the Python twin
// (boards.services.board_preview.resolve_column_rules) also iterates.
type Case = { name: string; board_lock?: boolean; own_switch?: boolean | null; show: boolean; deciding_layer: string };

describe("resolveColumnRules (shared case table)", () => {
  const cases = (table as { cases: Case[] }).cases;

  it("has the table", () => {
    expect(cases.length).toBeGreaterThanOrEqual(8);
  });

  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(resolveColumnRules({ boardLock: c.board_lock, ownSwitch: c.own_switch })).toEqual({
      show: c.show,
      decidingLayer: c.deciding_layer,
    });
  });
});

describe("boardHasColumnRules (#3289)", () => {
  it("is false for no columns and for columns with no rule of their own", () => {
    expect(boardHasColumnRules([])).toBe(false);
    expect(boardHasColumnRules([{}, { staleness_source: "board", entry_requirements: [], entry_enforcement: null }])).toBe(false);
  });
  it("is true for a stale threshold, never stale, or entry requirements that are on", () => {
    // A column that owns its threshold is a rule even when the days field is absent (the pills read staleness_source).
    expect(boardHasColumnRules([{ staleness_source: "column" }])).toBe(true);
    expect(boardHasColumnRules([{ staleness_source: "done" }])).toBe(false);
    expect(boardHasColumnRules([{ staleness_source: "never" }])).toBe(true);
    expect(boardHasColumnRules([{ entry_requirements: [{}], entry_enforcement: "warn" }])).toBe(true);
  });
  it("ignores entry requirement rows kept while enforcement is off or unset", () => {
    expect(boardHasColumnRules([{ entry_requirements: [{}] }])).toBe(false);
    expect(boardHasColumnRules([{ entry_requirements: [{}], entry_enforcement: null }])).toBe(false);
  });
});
