import { describe, expect, it } from "vitest";
import { resolveColumnRules } from "../utils/columnRulesVisibility";

// #3174 — the one rule every "show column rules" surface goes through (#3202 imports it).
describe("resolveColumnRules", () => {
  it.each([
    [true, true, true, "board_lock"],
    [true, false, true, "board_lock"],
    [true, null, true, "board_lock"],
    [true, undefined, true, "board_lock"],
    [false, true, true, "own_switch"],
    [false, false, false, "own_switch"],
    [undefined, true, true, "own_switch"],
    [undefined, false, false, "own_switch"],
    [false, null, false, "site_default"],
    [false, undefined, false, "site_default"],
    [undefined, null, false, "site_default"],
    [undefined, undefined, false, "site_default"],
  ] as const)("lock %s, own switch %s → show %s by %s", (boardLock, ownSwitch, show, decidingLayer) => {
    expect(resolveColumnRules({ boardLock, ownSwitch })).toEqual({ show, decidingLayer });
  });
});
