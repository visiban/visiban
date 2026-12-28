import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// #3265: a `max-sm:` 44px size reaches only phones; the coarse-pointer twin gives a tablet or a
// landscape phone (640px and wider) the same target. jsdom evaluates no media query, so the
// pairing is pinned at the source; the real-browser proof is e2e/coarse-pointer-touch-targets-3265.spec.ts.
const FILES = [
  "src/components/Board/BoardSettingsFieldsTab.tsx",
  "src/components/Board/ComputedValueListSection.tsx",
  "src/components/Board/MovementHistoryView.tsx",
  "src/components/Card/RichTextEditor.tsx",
  "src/pages/GroupDetail.tsx",
];
const TOKEN = /(?<![\w:[-])max-sm:(!?(?:min-)?(?:h|w|size)-11)(?![\w-])/g;

describe("max-sm 44px sizes carry a coarse-pointer twin (#3265)", () => {
  for (const file of FILES) {
    it(file, () => {
      const lines = readFileSync(file, "utf8").split("\n");
      let seen = 0;
      lines.forEach((line, i) => {
        for (const m of line.matchAll(TOKEN)) {
          seen += 1;
          expect(line, `${file}:${i + 1} max-sm:${m[1]}`).toContain(`[@media(pointer:coarse)]:${m[1]}`);
        }
      });
      expect(seen).toBeGreaterThan(0);
    });
  }
});
