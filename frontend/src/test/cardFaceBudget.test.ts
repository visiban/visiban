import { describe, expect, it } from "vitest";
import { fitChips, FACE_BUDGET, type ChipKind } from "../utils/cardFaceBudget";

const c = (kind: ChipKind, id: string) => ({ kind, id });

describe("fitChips (#2892 budgets)", () => {
  it("keeps everything under the budget", () => {
    const chips = [c("priority", "p"), c("pinned", "f1"), c("label", "l1")];
    expect(fitChips(chips, FACE_BUDGET.comfortable.chips)).toEqual({ shown: chips, hidden: 0 });
  });
  it("cuts labels after the first, then pinned after the first, keeping priority", () => {
    const chips = [c("priority", "p"), c("pinned", "f1"), c("pinned", "f2"), c("label", "l1"), c("label", "l2"), c("label", "l3")];
    const r = fitChips(chips, 3);
    expect(r.shown.map((x) => x.id)).toEqual(["p", "f1", "l1"]);
    expect(r.hidden).toBe(3);
  });
  it("cuts pinned after the first when labels are down to one", () => {
    const chips = [c("pinned", "f1"), c("pinned", "f2"), c("pinned", "f3"), c("label", "l1")];
    expect(fitChips(chips, 2).shown.map((x) => x.id)).toEqual(["f1", "l1"]);
  });
  it("Standard allows two chips", () => {
    const chips = [c("priority", "p"), c("pinned", "f1"), c("label", "l1")];
    const r = fitChips(chips, FACE_BUDGET.standard.chips);
    expect(r.shown.map((x) => x.id)).toEqual(["p", "f1"]);
    expect(r.hidden).toBe(1);
  });
  it("never cuts priority, even over budget", () => {
    expect(fitChips([c("priority", "p")], 0)).toEqual({ shown: [c("priority", "p")], hidden: 0 });
  });
});
