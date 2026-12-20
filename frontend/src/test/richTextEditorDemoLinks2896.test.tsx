import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import RichTextEditor from "../components/Card/RichTextEditor";
import { DEFAULT_INSTANCE_FLAGS, InstanceFlagsContext } from "../contexts/InstanceFlagsContext";

// #2896: on the public demo a description's stored links and images render as plain text (a
// typed `[text](url)` rendered as a clickable link before this); a normal install keeps links.
const VALUE = "See [the spec](https://example.com/spec) and ![shot](https://example.com/a.png)";

function renderView(demo: boolean) {
  return render(
    <InstanceFlagsContext.Provider value={{ ...DEFAULT_INSTANCE_FLAGS, demo_mode: demo }}>
      <RichTextEditor value={VALUE} onSave={vi.fn()} readOnly />
    </InstanceFlagsContext.Provider>,
  );
}

describe("RichTextEditor view in demo mode", () => {
  it("shows links as plain text and drops images", () => {
    renderView(true);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("the spec")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
  });

  it("keeps links on a normal install", () => {
    renderView(false);
    expect(screen.getByRole("link", { name: "the spec (opens in new tab)" }).getAttribute("href")).toBe("https://example.com/spec");
  });
});
