import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import LensIssueCard from "../components/Board/Lens/LensIssueCard";
import type { NormalizedIssue } from "../types";
import { chipColors } from "../utils/colorContrast";

function makeIssue(overrides: Partial<NormalizedIssue> = {}): NormalizedIssue {
  return {
    number: 42,
    title: "Fix the flux capacitor",
    url: "https://github.com/acme/widgets/issues/42",
    state: "open",
    labels: [],
    assignees: [],
    milestone: null,
    milestone_due: null,
    milestone_state: null,
    column_keys: ["open"],
    swimlane_keys: ["__none__"],
    has_branch: false,
    has_open_pr: false,
    pipeline_evidence: null,
    ...overrides,
  };
}

describe("LensIssueCard", () => {
  let openSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
  });
  afterEach(() => {
    openSpy.mockRestore();
  });

  it("renders an open issue with the Open state pill on bg-surface", () => {
    render(<LensIssueCard issue={makeIssue({ state: "open" })} />);
    expect(screen.getByText("Open")).toBeInTheDocument();
    expect(screen.getByText("#42")).toHaveClass("text-fg-tertiary");
    const card = screen.getByRole("button").parentElement as HTMLElement;
    expect(card).toHaveClass("bg-surface");
    expect(card.className).not.toMatch(/\bopacity-\d/);
    expect(screen.getByText("Fix the flux capacitor")).toHaveClass("text-fg");
  });

  // #2238: closed recedes by surface, pill and title tone, never whole-card opacity, so every
  // text tone keeps its measured ratio (pinned in onTintTokens.test.ts).
  it("renders a closed issue on bg-sunken with a bordered Closed pill and no opacity", () => {
    render(<LensIssueCard issue={makeIssue({ state: "closed" })} />);
    const pill = screen.getByText("Closed");
    expect(pill).toHaveClass("border", "border-line", "text-fg-tertiary");
    expect(pill.className).not.toContain("bg-surface-hover");
    const card = screen.getByRole("button").parentElement as HTMLElement;
    expect(card).toHaveClass("bg-sunken");
    expect(card).not.toHaveClass("bg-surface");
    expect(card.className).not.toMatch(/\bopacity-\d/);
    expect(screen.getByText("Fix the flux capacitor")).toHaveClass(
      "text-fg-secondary",
    );
  });

  it("hovers with a border step, never a fill", () => {
    render(<LensIssueCard issue={makeIssue({ state: "open" })} />);
    const card = screen.getByRole("button").parentElement as HTMLElement;
    expect(card).toHaveClass("hover:border-line-emphasis");
    expect(card.className).not.toMatch(/hover:bg-/);
  });

  it("shows the multi-lane indicator only when laneCount > 1", () => {
    const { rerender } = render(
      <LensIssueCard issue={makeIssue()} laneCount={1} />,
    );
    expect(screen.queryByText(/×/)).not.toBeInTheDocument();

    rerender(<LensIssueCard issue={makeIssue()} laneCount={3} />);
    expect(screen.getByText(/×3/)).toBeInTheDocument();
  });

  it("exposes the multi-lane indicator with an aria-label and hides the emoji from AT", () => {
    render(<LensIssueCard issue={makeIssue()} laneCount={3} />);
    const indicator = screen.getByLabelText("Appears in 3 lanes");
    expect(indicator).toBeInTheDocument();
    // The 🔗 glyph is decorative — it must not be part of the accessible name.
    const emoji = indicator.querySelector('[aria-hidden="true"]');
    expect(emoji).not.toBeNull();
    expect(emoji?.textContent).toBe("🔗");
  });

  it("gives the card button an accessible name describing the issue and new-tab behavior", () => {
    render(<LensIssueCard issue={makeIssue()} />);
    expect(
      screen.getByRole("button", {
        name: "Open issue #42: Fix the flux capacitor (opens in new tab)",
      }),
    ).toBeInTheDocument();
  });

  it("uses the neutral rounded button radius (not rounded-md)", () => {
    render(<LensIssueCard issue={makeIssue()} />);
    const card = screen.getByRole("button").parentElement as HTMLElement;
    expect(card.className).toContain("rounded");
    expect(card.className).not.toContain("rounded-md");
  });

  it("opens the issue url in a new tab with noopener,noreferrer on click", async () => {
    const user = userEvent.setup();
    render(<LensIssueCard issue={makeIssue()} />);
    await user.click(screen.getByRole("button"));
    expect(openSpy).toHaveBeenCalledWith(
      "https://github.com/acme/widgets/issues/42",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("lifts tooltip and text carriers above the stretched button (#2844)", () => {
    render(
      <LensIssueCard
        laneCount={2}
        issue={makeIssue({
          title: "Selectable title",
          milestone: "1.3",
          labels: [{ name: "bug", color: "ff0000" }] as never,
          assignees: [{ username: "zed", avatar_url: null }] as never,
        })}
      />,
    );
    expect(screen.getByText("Selectable title").className).toContain("z-[1]");
    expect(screen.getByTitle("Milestone: 1.3").className).toContain("z-[1]");
    expect(screen.getByTitle("bug").className).toContain("z-[1]");
    expect(screen.getByTitle("zed").closest('[class*="z-[1]"]')).not.toBeNull();
    expect(screen.getByText("#42").className).toContain("z-[1]");
    expect(
      screen.getByTitle("This issue appears in 2 swimlanes").className,
    ).toContain("z-[1]");
  });

  it("clicking lifted text opens the issue, but not while text is selected (#2844)", async () => {
    const user = userEvent.setup();
    render(<LensIssueCard issue={makeIssue({ title: "Selectable title" })} />);
    await user.click(screen.getByText("Selectable title"));
    expect(openSpy).toHaveBeenCalledTimes(1);
    const sel = vi
      .spyOn(window, "getSelection")
      .mockReturnValue({ toString: () => "Selectable" } as Selection);
    await user.click(screen.getByText("Selectable title"));
    expect(openSpy).toHaveBeenCalledTimes(1);
    sel.mockRestore();
  });

  it("a double-click (detail > 1) does not open the issue (#2844)", () => {
    render(<LensIssueCard issue={makeIssue({ title: "Selectable title" })} />);
    fireEvent.click(screen.getByText("Selectable title"), { detail: 2 });
    expect(openSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Selectable title"), { detail: 1 });
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it("does not open a non-http(s) issue url (fails closed)", async () => {
    const user = userEvent.setup();
    render(<LensIssueCard issue={makeIssue({ url: "javascript:alert(1)" })} />);
    await user.click(screen.getByRole("button"));
    await user.keyboard("{Enter}");
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("derives a legible chip from the hex color (prepending #) (#2094)", () => {
    render(
      <LensIssueCard
        issue={makeIssue({ labels: [{ name: "bug", color: "ffffff" }] })}
      />,
    );
    const chip = screen.getByText("bug");
    expect(chip.className).toContain("cf-choice-badge");
    // Exact derived value: a dropped `#` would fall to the neutral slate pair.
    expect(chip.style.getPropertyValue("--cf-fg-light")).toBe(
      chipColors("#ffffff").light.fg,
    );
    expect(chip.style.getPropertyValue("--cf-fg-light")).not.toBe(
      chipColors("nope").light.fg,
    );
    expect(chip.style.color).toBe("");
  });

  it("renders the milestone with a flag glyph", () => {
    render(<LensIssueCard issue={makeIssue({ milestone: "v2.0" })} />);
    expect(screen.getByText("v2.0")).toBeInTheDocument();
  });

  it("caps assignee avatars at 3 with a +N overflow", () => {
    const assignees = ["a", "b", "c", "d", "e"].map((u) => ({
      username: u,
      avatar_url: "",
    }));
    render(<LensIssueCard issue={makeIssue({ assignees })} />);
    expect(screen.getByText("+2")).toBeInTheDocument();
  });

  describe("pipeline evidence", () => {
    it("renders no branch/MR chips when pipeline_evidence is null", () => {
      render(<LensIssueCard issue={makeIssue()} />);
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      expect(screen.queryByText(/^!/)).not.toBeInTheDocument();
    });

    it("shows the linked branch name", () => {
      render(
        <LensIssueCard
          issue={makeIssue({
            has_branch: true,
            pipeline_evidence: {
              branch: "feat/482-token-refresh",
              mr_number: null,
              mr_url: null,
              mr_closes: false,
            },
          })}
        />,
      );
      expect(screen.getByText("feat/482-token-refresh")).toBeInTheDocument();
    });

    it("renders the MR chip as a new-tab link to mr_url", () => {
      render(
        <LensIssueCard
          issue={makeIssue({
            has_open_pr: true,
            pipeline_evidence: {
              branch: null,
              mr_number: 91,
              mr_url: "https://gitlab.com/acme/widgets/-/merge_requests/91",
              mr_closes: true,
            },
          })}
        />,
      );
      const link = screen.getByRole("link", {
        name: "Open closing merge request !91 in new tab",
      });
      expect(link).toHaveAttribute(
        "href",
        "https://gitlab.com/acme/widgets/-/merge_requests/91",
      );
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
      expect(screen.getByText("!91")).toBeInTheDocument();
    });

    it("renders the MR number as plain text, with no link, when mr_url is unsafe", () => {
      render(
        <LensIssueCard
          issue={makeIssue({
            has_open_pr: true,
            pipeline_evidence: {
              branch: null,
              mr_number: 91,
              mr_url: "javascript:alert(1)",
              mr_closes: true,
            },
          })}
        />,
      );
      expect(screen.queryByRole("link")).toBeNull();
      expect(document.querySelector('[href^="javascript"]')).toBeNull();
      expect(screen.getByText("!91")).toBeInTheDocument();
    });

    it("labels a referencing (non-closing) MR distinctly", () => {
      render(
        <LensIssueCard
          issue={makeIssue({
            has_open_pr: true,
            pipeline_evidence: {
              branch: null,
              mr_number: 7,
              mr_url: "https://x/7",
              mr_closes: false,
            },
          })}
        />,
      );
      expect(
        screen.getByRole("link", {
          name: "Open referencing merge request !7 in new tab",
        }),
      ).toBeInTheDocument();
    });

    it("compact density drops labels/milestone/evidence but keeps number, pill, title", () => {
      render(
        <LensIssueCard
          compact
          issue={makeIssue({
            labels: [{ name: "bug", color: "ff0000" }],
            milestone: "v2.0",
            assignees: [{ username: "alice", avatar_url: "" }],
            pipeline_evidence: {
              branch: "feat/1-x",
              mr_number: 9,
              mr_url: "https://x/9",
              mr_closes: true,
            },
          })}
        />,
      );
      // Kept
      expect(screen.getByText("#42")).toBeInTheDocument();
      expect(screen.getByText("Open")).toBeInTheDocument();
      expect(screen.getByText("Fix the flux capacitor")).toBeInTheDocument();
      // Dropped
      expect(screen.queryByText("bug")).not.toBeInTheDocument();
      expect(screen.queryByText("v2.0")).not.toBeInTheDocument();
      expect(screen.queryByText("feat/1-x")).not.toBeInTheDocument();
      expect(screen.queryByRole("link")).not.toBeInTheDocument();
      const card = screen.getByRole("button").parentElement as HTMLElement;
      expect(card.className).toContain("p-1.5");
    });

    it("clicking the MR chip opens the MR, not the issue (stopPropagation)", async () => {
      const user = userEvent.setup();
      render(
        <LensIssueCard
          issue={makeIssue({
            pipeline_evidence: {
              branch: null,
              mr_number: 91,
              mr_url: "https://x/91",
              mr_closes: true,
            },
          })}
        />,
      );
      await user.click(screen.getByRole("link", { name: /merge request !91/ }));
      // The card's window.open(issue.url) must NOT fire — the click was isolated
      // to the nested link, which navigates natively (no window.open spy hit).
      expect(openSpy).not.toHaveBeenCalled();
    });
  });
});

// #2839 — axe `nested-interactive`: no role="button" container may hold the MR link. The card's
// open control is a stretched <button>; the link is its sibling, above it.
describe("LensIssueCard — no nested interactive (#2839)", () => {
  /** axe `nested-interactive` over the rendered state (#2839): fails on a focusable control inside a role="button". */
  async function nestedInteractiveViolations(container: HTMLElement) {
    const r = await axe.run(container, { runOnly: ["nested-interactive"] });
    return r.violations.map((v) => v.id);
  }

  it("passes the axe nested-interactive rule with the MR link", async () => {
    const { container } = render(<LensIssueCard issue={withMr()} />);
    expect(await nestedInteractiveViolations(container)).toEqual([]);
  });

  const withMr = () =>
    makeIssue({
      pipeline_evidence: {
        branch: null,
        mr_number: 91,
        mr_url: "https://gitlab.com/acme/widgets/-/merge_requests/91",
        mr_closes: true,
      },
    });

  it("keeps the MR link and the open button as siblings, neither inside a role=button", () => {
    render(<LensIssueCard issue={withMr()} />);
    const open = screen.getByRole("button");
    const link = screen.getByRole("link", {
      name: "Open closing merge request !91 in new tab",
    });
    expect(open.tagName).toBe("BUTTON");
    expect(open.contains(link)).toBe(false);
    expect(link.closest('[role="button"], button')).toBeNull();
    expect(link.className).toContain("z-[1]");
    expect(open.parentElement).not.toHaveAttribute("role");
  });

  it("opens the issue on Enter and Space from the focused button, and the link stays tabbable", async () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const user = userEvent.setup();
    render(<LensIssueCard issue={withMr()} />);
    await user.tab();
    expect(screen.getByRole("button")).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(openSpy).toHaveBeenCalledTimes(2);
    await user.tab();
    expect(screen.getByRole("link")).toHaveFocus();
    openSpy.mockRestore();
  });

  it("scopes the focus ring to the stretched button, not the MR link (#2839)", () => {
    const { container } = render(<LensIssueCard issue={withMr()} />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain("has-[button:focus]:ring-2");
    expect(root.className).not.toContain("focus-within:ring");
  });
});
