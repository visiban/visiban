import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ModalWrapper from "../components/shared/ModalWrapper";

// #3254: jsdom evaluates no env(), so these pin the rule; e2e/safe-area-insets-3217.spec.ts measures it at 844x390.
const src = (path: string) => readFileSync(resolve(__dirname, "..", path), "utf8");

describe("landscape left and right safe-area insets (#3254)", () => {
  it("#root pads both side insets once, for every in-flow surface", () => {
    const rule = src("index.css").match(/#root\s*\{([^}]*)\}/);
    expect(rule).not.toBeNull();
    expect(rule![1]).toContain("padding-left: env(safe-area-inset-left)");
    expect(rule![1]).toContain("padding-right: env(safe-area-inset-right)");
  });

  it("the centered ModalWrapper backdrop pads both side insets with a 1rem floor", () => {
    render(<ModalWrapper open onClose={() => {}} title="Plain"><p>body</p></ModalWrapper>);
    const backdrop = screen.getByRole("dialog").parentElement!;
    expect(backdrop.getAttribute("role")).toBe("presentation");
    expect(backdrop.className).toContain("pl-[max(1rem,env(safe-area-inset-left))]");
    expect(backdrop.className).toContain("pr-[max(1rem,env(safe-area-inset-right))]");
    expect(backdrop.className).not.toMatch(/(^|\s)px-4(\s|$)/);
  });

  // position: fixed surfaces at the right edge escape #root's padding and pad their own edge.
  it.each([
    ["components/Card/CardDetail.tsx", "top-0 bottom-0 right-0 w-[540px] pr-[env(safe-area-inset-right)]"],
    ["components/Card/CardSummary.tsx", "top-0 bottom-0 right-0 w-[400px] pr-[env(safe-area-inset-right)]"],
    ["components/Board/BoardActivityDrawer.tsx", "fixed inset-y-0 right-0 z-40 border-l pr-[env(safe-area-inset-right)]"],
    ["components/Board/flowMetrics/FlowDrillDrawer.tsx", "outline-none pr-[env(safe-area-inset-right)]"],
    ["components/Common/ToastRegion.tsx", "max-[820px]:left-[max(1rem,env(safe-area-inset-left))] max-[820px]:right-[max(1rem,env(safe-area-inset-right))]"],
    ["components/Admin/UsersBulkBar.tsx", "sm:max-w-[calc(100%-2rem-env(safe-area-inset-left)-env(safe-area-inset-right))]"],
    ["components/Card/LinksAndFiles.tsx", "bg-backdrop/60 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]"],
  ])("%s pads its own side inset", (file, cls) => {
    expect(src(file)).toContain(cls);
  });
});
