import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { contrastRatio } from "../utils/colorContrast";

// #3264: the inline pencil and drag-grip buttons have a 44px coarse-pointer hit area, and the grip's dots meet the
// 3:1 non-text contrast in both themes. e2e/touch-targets-3043.spec.ts measures the board and settings rows; the
// page-level pencils (group name and description, the board-name editor, the card description) are pinned here.
const src = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");
const COARSE = "[@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11";

describe("pencil and grip buttons: 44px on a coarse pointer (#3264)", () => {
  it.each([
    ["components/Board/InlineBoardName.tsx", 'aria-label="Rename board"'],
    ["pages/GroupDetail.tsx", 'aria-label="Edit description"'],
    ["components/Card/RichTextEditor.tsx", 'aria-label="Edit description"'],
    ["components/Board/ComputedValueListSection.tsx", "aria-label={`Drag to reorder ${def.label}`}"],
    ["components/Board/SortableRow.tsx", "aria-label={`Drag to reorder ${name}`}"],
    ["components/Board/SortableChoiceList.tsx", "aria-label={`Drag to reorder choice ${name}`}"],
  ])("%s: the button labeled %s is 44px when coarse and centers its icon", (file, label) => {
    const text = src(file);
    const at = text.indexOf(label);
    expect(at).toBeGreaterThan(-1);
    // The button's className is within its own opening tag, a few hundred characters around the label.
    const tag = text.slice(text.lastIndexOf("<button", at), text.indexOf(">", at));
    expect(tag).toContain(COARSE);
    expect(tag).toContain("justify-center");
  });

  it("the group rename pencil is 44px square on a coarse pointer, with no leftover text size", () => {
    const text = src("pages/GroupDetail.tsx");
    const tag = text.slice(text.lastIndexOf("<button", text.indexOf('aria-label="Rename group"')), text.indexOf('aria-label="Rename group"'));
    expect(tag).toContain("[@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11");
    expect(tag).not.toMatch(/\btext-(xs|sm)\b/);
  });

  it.each(["components/Board/BoardSettingsFieldsTab.tsx", "components/Board/BoardSettingsSwimlaneFieldsTab.tsx"])(
    "%s: the Edit pencil carries no leftover text-xs",
    (file) => {
      const text = src(file);
      const at = text.indexOf("aria-label={`Edit ${def.name}`}");
      const tag = text.slice(text.lastIndexOf("<button", at), at);
      expect(tag).toContain(COARSE);
      expect(tag).not.toContain("text-xs");
    },
  );

  it("the lane band grip carries no leftover text size", () => {
    const text = src("components/Board/SwimlaneRow.tsx");
    const at = text.indexOf("data-lane-handle={swimlane.id}");
    const tag = text.slice(at, text.indexOf("<GripIcon", at));
    expect(tag).not.toMatch(/\btext-(xs|sm)\b/);
  });
});

describe("grip dots meet 3:1 non-text contrast in both themes (#3264)", () => {
  const css = src("index.css");
  const block = (selector: string) => css.slice(css.indexOf(selector), css.indexOf("}", css.indexOf(selector)));
  const tokens = (b: string) => (name: string) => {
    const at = b.indexOf(`--${name}:`);
    if (at < 0) throw new Error(`missing --${name}`);
    const rgb = b.slice(at + name.length + 3, b.indexOf(";", at)).trim().split(/\s+/).map(Number);
    return "#" + rgb.map((n) => n.toString(16).padStart(2, "0")).join("");
  };
  const themes = { dark: tokens(block(":root,")), light: tokens(block('[data-theme="light"] {')) };

  it.each(Object.entries(themes))("%s: lane band grip (fg-secondary on surface) and settings grips (fg-tertiary, fg-muted on surface-raised)", (_, t) => {
    expect(contrastRatio(t("fg-secondary"), t("surface"))).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(t("fg-tertiary"), t("surface-raised"))).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(t("fg-muted"), t("surface-raised"))).toBeGreaterThanOrEqual(3);
  });
});
