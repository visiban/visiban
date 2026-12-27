/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import StyleGuide from "../styleguide/StyleGuide";
import { ENTRIES } from "../styleguide/entries";
import { INLINE_MARKUP } from "../styleguide/inlineMarkup";
import { forceFocus } from "../styleguide/forceFocus";
import { buttonClasses } from "../components/Page/buttonClasses";
import { MENU_ITEM_FOCUS_RING, MENU_ITEM_FOCUS_RING_DANGER } from "../components/Common/menuItemFocusRing";

/** Heading texts of a markdown file, fenced code blocks skipped. */
function headings(markdown: string): string[] {
  const out: string[] = [];
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    const m = !fenced && /^#{1,6} (.+?)\s*$/.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

describe("style guide (#1220)", () => {
  it.each(ENTRIES.flatMap((e) => e.links.map((l) => [e.id, l.file, l.heading])))(
    "%s links to a heading that exists: %s § %s",
    (_id, file, heading) => {
      expect(headings(readFileSync(file, "utf8"))).toContain(heading);
    },
  );

  it.each(Object.values(INLINE_MARKUP))("inline markup still matches $source", ({ source, className }) => {
    expect(readFileSync(`src/${source}`, "utf8")).toContain(`"${className}"`);
  });

  it("forces focus utilities without touching the other variants", () => {
    expect(forceFocus("a focus:ring-2 hover:b disabled:c")).toBe("a ring-2 hover:b disabled:c");
  });

  it.each([
    ["primary button", buttonClasses("primary")],
    ["danger button", buttonClasses("danger")],
    ["warning button", buttonClasses("warning")],
    ["menu item", MENU_ITEM_FOCUS_RING],
    ["destructive menu item", MENU_ITEM_FOCUS_RING_DANGER],
  ])("safelists every forced focus class of the %s", (_name, classes) => {
    const safelist = /safelist: \[([^\]]*)\]/.exec(readFileSync("tailwind.styleguide.config.js", "utf8"))?.[1] ?? "";
    const forced = classes.split(" ").filter((c) => c.startsWith("focus:")).map((c) => forceFocus(c));
    expect(forced.length).toBeGreaterThan(0);
    for (const c of forced) expect(safelist).toContain(`"${c}"`);
  });

  it("renders every entry with its rule links", () => {
    render(<StyleGuide />);
    for (const entry of ENTRIES) {
      expect(screen.getByRole("heading", { level: 2, name: entry.title })).toBeInTheDocument();
      expect(screen.getByText(entry.rule)).toBeInTheDocument();
    }
    expect(screen.getByRole("link", { name: "frontend/CLAUDE.md § Focus ring consistency" })).toHaveAttribute(
      "href",
      "https://gitlab.com/visiban/visiban/-/blob/main/frontend/CLAUDE.md#focus-ring-consistency",
    );
    expect(screen.getByRole("button", { name: "primary, disabled" })).toBeDisabled();
    expect(screen.getByTestId("forced-danger").className).toContain(" ring-danger-emphasis");
  });

  it("switches between light and dark", () => {
    render(<StyleGuide />);
    fireEvent.click(screen.getByRole("button", { name: "Light" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Dark" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
  });

  it("opens the dropdown and selects a value", () => {
    render(<StyleGuide />);
    fireEvent.click(screen.getByRole("button", { name: "Sort" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Due date" }));
    expect(screen.getByRole("button", { name: "Due date" })).toBeInTheDocument();
  });

  it("stays out of the app build", () => {
    expect(readFileSync("index.html", "utf8")).not.toMatch(/style-?guide/i);
    expect(readFileSync("vite.config.ts", "utf8")).not.toMatch(/style-?guide/i);
    expect(readFileSync("tailwind.config.js", "utf8")).toContain('"!./src/styleguide/**"');
    const sources = readdirSync("src", { recursive: true, encoding: "utf8" }).filter(
      (f) => /\.tsx?$/.test(f) && !/^(styleguide|test)\//.test(f),
    );
    expect(sources).toContain("App.tsx");
    const offenders = sources.filter((f) =>
      /(?:\bfrom|\bimport)\s*\(?\s*["'][^"'\n]*\/styleguide(?:\/[^"'\n]*)?["']/.test(readFileSync(`src/${f}`, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
