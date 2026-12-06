import { describe, expect, it } from "vitest";
import { hasActiveWeightLimit, type LimitFlags } from "../utils/placementLimits";
import type { Swimlane } from "../types";

const flags = (weight: boolean): LimitFlags => ({
  enforce_wip_limits: false,
  enforce_wip_hard: false,
  enforce_weight_limits: weight,
});
const lane = (over: Partial<Swimlane> = {}): Swimlane => ({ id: 1, weight_limit: null, limit_enforcement: null, ...over }) as Swimlane;

describe("hasActiveWeightLimit (#2887)", () => {
  it("is true for a column weight limit while the board flag is on", () => {
    expect(hasActiveWeightLimit(flags(true), [{ weight_limit: 13 }], [])).toBe(true);
  });
  it("is false for a column weight limit while the board flag is off", () => {
    expect(hasActiveWeightLimit(flags(false), [{ weight_limit: 13 }], [])).toBe(false);
  });
  it("is true for a lane with its own mode even when the board flag is off", () => {
    expect(hasActiveWeightLimit(flags(false), [], [lane({ weight_limit: 20, limit_enforcement: "block" })])).toBe(true);
    expect(hasActiveWeightLimit(flags(false), [], [lane({ weight_limit: 20, limit_enforcement: "hard" })])).toBe(true);
  });
  it("is true for a lane that inherits the flag while it is on, false while off", () => {
    expect(hasActiveWeightLimit(flags(true), [], [lane({ weight_limit: 20 })])).toBe(true);
    expect(hasActiveWeightLimit(flags(false), [], [lane({ weight_limit: 20 })])).toBe(false);
  });
  it("is false with no limits at all, whatever the flag", () => {
    expect(hasActiveWeightLimit(flags(true), [{ weight_limit: null }], [lane()])).toBe(false);
    expect(hasActiveWeightLimit(flags(true), [], [])).toBe(false);
  });
});
