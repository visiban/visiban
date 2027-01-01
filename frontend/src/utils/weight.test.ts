import { describe, expect, it } from "vitest";
import { countedWeight, sumWeight } from "./weight";

describe("counted weight (#3673)", () => {
  it.each([[-1, 0], [0, 0], [1, 1]])("counts %i as %i", (stored, counted) => {
    expect(countedWeight(stored)).toBe(counted);
  });

  it("never lets a stored negative lower a total", () => {
    expect(sumWeight([{ weight: 3 }, { weight: -4 }])).toBe(3);
    expect(sumWeight([{ weight: -4 }])).toBe(0);
  });
});
