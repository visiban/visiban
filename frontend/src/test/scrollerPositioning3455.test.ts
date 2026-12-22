/// <reference types="node" />
/**
 * #3455 — every vertical scroller is positioned.
 *
 * `sr-only` is `position: absolute`. With no positioned ancestor inside the scrolled content it is
 * laid out against the document at its full content offset, so the document grows taller than the
 * screen and scrolls past the app into blank space. jsdom has no layout, so this reads the source;
 * `e2e/page-scroll-containment-3455.spec.ts` measures the pages.
 *
 * Known blind spot: the check is per line, so keep the position class on the same line as the
 * overflow class.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const SRC = resolve(__dirname, "..");

/** Scrollers that need no position class, by file, with how many and why. */
const ALLOWED: Record<string, [count: number, why: string]> = {
  "components/ErrorBoundary.tsx": [1, "stack trace: text only"],
  "components/SectionErrorBoundary.tsx": [1, "stack trace: text only"],
  "components/Board/ImportSkippedToast.tsx": [1, "list of plain text"],
  "components/Card/MentionTextarea.tsx": [1, "position: fixed via style"],
  "components/Board/BoardSettingsModal.tsx": [1, "member suggestions: position: fixed via style"],
  "components/Board/LanesMenu.tsx": [1, "position: fixed via style"],
  "components/Board/BoardViewMenu.tsx": [1, "position: fixed via style"],
  "components/Layout/OverflowMenu.tsx": [1, "position: fixed via style"],
  "components/Layout/BoardSwitcher.tsx": [1, "removes the class from the phone sheet, adds no scroller"],
  "components/Board/ComputedValueListSection.tsx": [1, "phone-only modal panel, max-sm:fixed"],
  "pages/AdminPage.tsx": [1, "modal panel, max-sm:fixed where it scrolls"],
  "components/Group/CreateGroupModal.tsx": [2, "inside a modal panel; every sr-only or absolute child has its own positioned ancestor inside the scroller"],
};

const OVERFLOW = /(?<![\w-])((?:[\w[\]()-]+:)*)overflow-(?:y-)?(?:auto|scroll)(?![\w-])/g;
const POSITION = /(?<![\w:-])((?:[\w[\]()-]+:)*)(?:relative|absolute|fixed|sticky)(?![\w-])/g;

/** True when the line makes a vertical scroller that is not positioned at the widths it scrolls. */
export function isUnpositionedScroller(line: string): boolean {
  if (/^\s*(\/\/|\*|\{?\/\*)/.test(line)) return false;
  const positions = new Set([...line.matchAll(POSITION)].map((m) => m[1]));
  return [...line.matchAll(OVERFLOW)].some((m) => !positions.has("") && !positions.has(m[1]));
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "test" ? [] : sources(path);
    return /\.tsx?$/.test(e.name) ? [path] : [];
  });
}

describe("vertical scrollers are positioned (#3455)", () => {
  it("fails on an unpositioned page pane and passes a positioned one", () => {
    expect(isUnpositionedScroller('<main className="flex-1 overflow-y-auto">')).toBe(true);
    expect(isUnpositionedScroller('<div className="flex-1 overflow-auto">')).toBe(true);
    expect(isUnpositionedScroller('<div className="lg:overflow-y-scroll">')).toBe(true);
    expect(isUnpositionedScroller('<main className="flex-1 max-sm:relative overflow-y-auto">')).toBe(true);
    expect(isUnpositionedScroller('<main className="flex-1 relative overflow-y-auto">')).toBe(false);
    expect(isUnpositionedScroller('<div className="max-sm:relative max-sm:overflow-y-auto">')).toBe(false);
    expect(isUnpositionedScroller('<div className="overflow-x-auto">')).toBe(false);
    expect(isUnpositionedScroller("// overflow-y-auto")).toBe(false);
  });

  it("finds no unpositioned scroller beyond the listed exceptions", () => {
    const found: Record<string, number[]> = {};
    let scrollers = 0;
    for (const path of sources(SRC)) {
      readFileSync(path, "utf8").split("\n").forEach((line, i) => {
        if (line.match(OVERFLOW)) scrollers += 1;
        if (isUnpositionedScroller(line)) (found[relative(SRC, path)] ??= []).push(i + 1);
      });
    }
    expect(scrollers).toBeGreaterThan(50);
    const offenders = Object.entries(found)
      .filter(([file, lines]) => lines.length > (ALLOWED[file]?.[0] ?? 0))
      .map(([file, lines]) => `${file}: lines ${lines.join(", ")} — add \`relative\` (see ui-conventions/shell-and-navigation.md)`);
    expect(offenders).toEqual([]);
  });
});
