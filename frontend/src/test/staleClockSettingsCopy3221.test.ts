import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { staleClockBoardNote, staleClockColumnNote, staleClockNote } from "../utils/staleness";

// #3221: the settings strings come from one helper and name the release-from-planned start.
describe("stale clock settings copy (#3221)", () => {
  it("both notes name the release-from-planned start", () => {
    expect(staleClockColumnNote()).toContain("released from planned");
    expect(staleClockBoardNote()).toContain("released from planned");
    expect(staleClockNote("Dec 3")).toContain("released from planned");
  });

  it.each([
    ["ColumnSettingsDialog.tsx", "staleClockColumnNote()"],
    ["ColumnStalenessField.tsx", "staleClockColumnNote()"],
    ["BoardSettingsStalenessSection.tsx", "staleClockBoardNote()"],
  ])("%s renders its note from the helper, not a literal", (file, call) => {
    const src = readFileSync(resolve(process.cwd(), "src/components/Board", file), "utf8");
    expect(src).toContain(call);
    expect(src).not.toMatch(/Counts the days since a card entered/);
    expect(src).not.toMatch(/clock restarts when a card enters/);
  });
});
