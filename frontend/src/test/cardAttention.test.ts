import { describe, expect, it } from "vitest";
import { buildAttention, blockedFaceText, secondaryLabel, type AttentionInput } from "../utils/cardAttention";
import { buildCardStatusLine, type PlannedStatusLine } from "../utils/cardStatusLine";

const base: AttentionInput = {
  blocked: false, blockedAt: null, blockedReason: null, status: null, planned: null,
  entryUnmet: 0, entryText: "", entryShortText: "", now: Date.parse("2026-12-05T12:00:00Z"),
};
const overdue = buildCardStatusLine({ kind: "overdue", dueDate: "2026-12-02", dueLabel: null, idleDays: 0 });
const dueSoon = buildCardStatusLine({ kind: "due-soon", dueDate: "2026-12-06", dueLabel: "Due tomorrow", idleDays: 0 });
const stale = buildCardStatusLine({ kind: "stale", dueDate: null, dueLabel: null, idleDays: 14 });
const planned = (kind: PlannedStatusLine["kind"], text: string): PlannedStatusLine => ({ kind, tone: "warning", text, shortText: text });

describe("buildAttention (#2892 ladder)", () => {
  it("is empty when nothing needs attention", () => {
    expect(buildAttention(base)).toEqual({ lead: null, secondary: [] });
  });
  it("ranks blocked over overdue and keeps overdue as a secondary", () => {
    const a = buildAttention({ ...base, blocked: true, blockedReason: "Waiting on legal", status: overdue });
    expect(a.lead?.kind).toBe("blocked");
    expect(a.lead?.text).toBe("Blocked · Waiting on legal");
    expect(a.secondary.map((s) => s.kind)).toEqual(["overdue"]);
    expect(secondaryLabel(a.secondary[0])).toBe("Also overdue");
  });
  it("orders overdue, due soon, passed, needed now, stale, planned, entry", () => {
    const ladder = (over: Partial<AttentionInput>) => buildAttention({ ...base, ...over }).lead?.kind;
    expect(ladder({ status: overdue, entryUnmet: 1, entryText: "Needs: Owner" })).toBe("overdue");
    expect(ladder({ status: dueSoon, entryUnmet: 1, entryText: "Needs: Owner" })).toBe("due-soon");
    expect(ladder({ planned: planned("planned-passed", "Dec 1 passed while planned"), status: stale })).toBe("planned-passed");
    expect(ladder({ planned: planned("needed-now", "Needed now"), status: stale })).toBe("needed-now");
    expect(ladder({ status: stale, planned: planned("planned", "Planned for QA") })).toBe("stale");
    expect(ladder({ planned: planned("planned", "Planned for QA"), entryUnmet: 2, entryText: "Needs: A, B" })).toBe("planned");
    const entry = buildAttention({ ...base, entryUnmet: 1, entryText: "Needs: Owner", entryShortText: "Needs 1" });
    expect(entry.lead).toMatchObject({ kind: "entry", glyph: "lock", tone: "warning", text: "Needs: Owner" });
  });
  it("carries the stale glyph and Dense word with an sr-only prefix", () => {
    const a = buildAttention({ ...base, status: stale });
    expect(a.lead).toMatchObject({ glyph: "stale", text: "Stale 14d", shortText: "14d", srPrefix: "Stale " });
  });
});

describe("secondaryLabel keeps interpolated names intact", () => {
  it("lowercases only the first letter, never a column name", () => {
    const a = buildAttention({ ...base, status: overdue, planned: planned("planned", "Planned for QA Review") });
    const sec = a.secondary.find((s) => s.kind === "planned")!;
    expect(secondaryLabel(sec)).toBe("Also planned for QA Review");
  });
});

describe("blockedFaceText", () => {
  it("cuts the reason at the label max", () => {
    const text = blockedFaceText({ blockedAt: "2026-12-01T00:00:00Z", blockedReason: "x".repeat(300), now: base.now });
    expect(text.startsWith("Blocked · ")).toBe(true);
    expect(text.length).toBeLessThanOrEqual("Blocked · ".length + 120);
    expect(text.endsWith("…")).toBe(true);
  });
  it("uses the elapsed time for a manual block with no reason", () => {
    expect(blockedFaceText({ blockedAt: "2026-12-02T12:00:00Z", blockedReason: "  ", now: base.now })).toBe("Blocked 3d");
  });
  it("says only Blocked for a relation-only block", () => {
    expect(blockedFaceText({ blockedAt: null, blockedReason: null })).toBe("Blocked");
  });
});
