import { describe, expect, it } from "vitest";
import { effectiveStaleDays } from "./staleness";

describe("effectiveStaleDays (#2913)", () => {
  it("returns the server's resolved threshold", () => {
    expect(effectiveStaleDays({ is_done: false, effective_staleness_threshold_days: 14 }, 7)).toBe(14);
  });

  it("returns null when the server says never stale", () => {
    expect(effectiveStaleDays({ is_done: false, effective_staleness_threshold_days: null }, 7)).toBeNull();
  });

  it("does not re-derive the rule when the server sent a value for a done column", () => {
    // The server owns the rule; a done column with a value is taken as sent.
    expect(effectiveStaleDays({ is_done: true, effective_staleness_threshold_days: 3 }, 7)).toBe(3);
  });

  it("falls back to the board default for a payload without the field", () => {
    expect(effectiveStaleDays({ is_done: false }, 7)).toBe(7);
  });

  it("falls back to never stale in a done column for a payload without the field", () => {
    expect(effectiveStaleDays({ is_done: true }, 7)).toBeNull();
  });
});
