import { describe, it, expect } from "vitest";
import table from "../utils/columnRulesCases.json";
import { resolveColumnRules } from "../utils/columnRulesVisibility";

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
