/**
 * One concept, one noun (#2974): tracks, dimensions and readiness are "checks"
 * in the interface. Scans non-test source, comments removed, for the old phrases.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "..");

const OLD = [
  "Track state", "Add track", "Any track", "Track name", "Tracks, any order", "Existing track field", "Exception track",
  "Set up dimensions", "no dimensions yet", "Dimension matrix", "Turn off dimension", "need a dimension", "tracks a dimension",
  "stage track", "Where tracks are set", "Readiness:", "Readiness unavailable", "Jump to Dimensions",
  "Loading dimensions", "Dimensions didn't", "is satisfied", "Must be satisfied", "No value yet", "Stage settings",
  "track states", "dimension plan",
];

/** On the card the group is "To finish": "Checks" beside the card's checklist is read as the checklist. */
const OLD_ON_CARD = [
  "Checks in this column", "`Checks in $", "Pinned checks", "Open checks past", "Checks section", "under Checks",
  "Jump to Checks", "Checks: $", "Checks: </", "Checks unavailable", "Loading checks", "Checks didn't", "checks show as chips",
  "this check not applicable",
  // The entry-requirement dialog: "To finish" never blocks a move, that rule can.
  "Finish these",
];

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "test" ? [] : sources(path);
    return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [path] : [];
  });

const stripComments = (code: string) => code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

describe("check vocabulary (#2974)", () => {
  const files = sources(SRC).map((f) => ({ file: relative(SRC, f), code: stripComments(readFileSync(f, "utf8")) }));

  it.each([...OLD, ...OLD_ON_CARD])("no source string says %j", (phrase) => {
    expect(files.filter((f) => f.code.includes(phrase)).map((f) => f.file)).toEqual([]);
  });
});
