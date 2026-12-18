import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ModalWrapper from "../components/shared/ModalWrapper";

// #3217: jsdom evaluates no env(), so these pin the class strings; e2e/safe-area-insets-3217.spec.ts measures them.
describe("viewport-fit=cover and full-bleed insets (#3217)", () => {
  it("index.html opts into viewport-fit=cover", () => {
    const html = readFileSync(resolve(__dirname, "../../index.html"), "utf8");
    expect(html).toMatch(/<meta name="viewport"[^>]*viewport-fit=cover/);
  });

  it("a phoneBack ModalWrapper pads its header and body past the insets", () => {
    render(<ModalWrapper open onClose={() => {}} title="Full" phoneBack><p>body</p></ModalWrapper>);
    const header = screen.getByRole("heading", { name: "Full" }).closest("div")!.parentElement!;
    expect(header.className).toContain("max-sm:pt-[max(1.5rem,env(safe-area-inset-top))]");
    expect(screen.getByText("body").parentElement!.className).toContain("max-sm:pb-[max(1.5rem,env(safe-area-inset-bottom))]");
  });

  it("a panelClassName with max-sm:inset-0 is treated as full screen", () => {
    render(<ModalWrapper open onClose={() => {}} title="Fixed" panelClassName="max-sm:fixed max-sm:inset-0"><p>body</p></ModalWrapper>);
    expect(screen.getByText("body").parentElement!.className).toContain("env(safe-area-inset-bottom)");
  });

  it("a centered ModalWrapper keeps its plain padding", () => {
    render(<ModalWrapper open onClose={() => {}} title="Plain"><p>body</p></ModalWrapper>);
    expect(screen.getByText("body").parentElement!.className).not.toContain("safe-area");
  });
});
