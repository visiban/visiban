import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, AxiosHeaders } from "axios";
import type { BoardPreviewDescriptor, BoardUser, EffectiveBoardMember } from "../types";
import { previewBannerText, previewableMembers, previewFirstName, previewName } from "../utils/boardPreview";
import { BoardPreviewBanner } from "../components/Board/BoardPreviewBanner";
import { PreviewAsDialog } from "../components/Board/PreviewAsDialog";
import * as boardsApi from "../api/boards";

vi.mock("../api/boards", () => ({ startBoardPreview: vi.fn() }));

const sam: BoardUser = { id: 7, username: "sam", display_name: "Sam Kim", avatar_url: "" };

function descriptor(over: Partial<BoardPreviewDescriptor> = {}): BoardPreviewDescriptor {
  return {
    subject: sam,
    subject_kind: "member",
    effective_role: "member",
    can_move_others: true,
    can_assign: true,
    show_column_rules: true,
    deciding_layer: "own_switch",
    advanced_open: null,
    ...over,
  };
}

function member(id: number, role: string, extra: Partial<EffectiveBoardMember> = {}): EffectiveBoardMember {
  return {
    id,
    user: { id, username: `u${id}`, display_name: `User ${id}`, avatar_url: "" },
    role,
    ...extra,
  } as EffectiveBoardMember;
}

describe("previewBannerText (#3202) names the deciding layer every time", () => {
  it("own switch, shown — the issue's wording", () => {
    expect(previewBannerText(descriptor())).toBe(
      "Previewing as Sam Kim. Column rules: shown, from Sam's own switch. Their own filters, links to other boards, stars and notifications are not shown. Nothing you change on this board is saved; your own view settings still are.",
    );
  });

  it("own switch, hidden", () => {
    expect(previewBannerText(descriptor({ show_column_rules: false }))).toContain("Column rules: hidden, from Sam's own switch.");
  });

  it("board lock", () => {
    expect(previewBannerText(descriptor({ deciding_layer: "board_lock" }))).toContain(
      "Column rules: shown, from the board's Always show setting.",
    );
  });

  it("site default", () => {
    expect(previewBannerText(descriptor({ deciding_layer: "site_default", show_column_rules: false }))).toContain(
      "Column rules: hidden, from the site default.",
    );
  });

  it("a member with default settings has no person-scoped sentence", () => {
    expect(
      previewBannerText(descriptor({ subject: null, subject_kind: "default", deciding_layer: "site_default", show_column_rules: false })),
    ).toBe("Previewing as a member with default settings. Column rules: hidden, from the site default. Nothing you change on this board is saved; your own view settings still are.");
  });

  it("own switch with no subject falls back to 'their'", () => {
    expect(previewBannerText(descriptor({ subject: null }))).toContain("from their own switch.");
  });

  it("names fall back to the username", () => {
    const bare = { ...sam, display_name: "" };
    expect(previewName(bare)).toBe("sam");
    expect(previewFirstName(bare)).toBe("sam");
  });
});

describe("previewableMembers", () => {
  it("keeps members, collaborators and viewers who are not the owner, caller or privileged", () => {
    const rows = previewableMembers(
      [
        member(1, "member"),
        member(2, "collaborator"),
        member(3, "viewer"),
        member(4, "admin"),
        member(5, "site_admin"),
        member(6, "member", { is_site_admin: true }),
        member(8, "member", { has_all_content_access: true }),
        member(9, "member"),
        member(10, "member"),
      ],
      { ownerId: 9, callerId: 10 },
    );
    expect(rows.map((m) => m.user.id)).toEqual([1, 2, 3]);
  });
});

describe("BoardPreviewBanner", () => {
  it("renders the wording with the layer and exits", async () => {
    const onExit = vi.fn();
    render(<BoardPreviewBanner preview={descriptor({ deciding_layer: "board_lock" })} onExit={onExit} />);
    const banner = screen.getByTestId("board-preview-banner");
    expect(banner).toHaveAttribute("role", "status");
    expect(banner).toHaveAttribute("data-layer", "board_lock");
    expect(banner.textContent).toBe(previewBannerText(descriptor({ deciding_layer: "board_lock" })) + "Exit preview");
    // Focus moves to Exit preview when the banner appears.
    expect(screen.getByRole("button", { name: "Exit preview" })).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Exit preview" }));
    expect(onExit).toHaveBeenCalledTimes(1);
  });

  it("the default sentinel banner", () => {
    const d = descriptor({ subject: null, subject_kind: "default", deciding_layer: "site_default", show_column_rules: false });
    render(<BoardPreviewBanner preview={d} onExit={() => {}} />);
    expect(screen.getByTestId("board-preview-banner").textContent).toBe(previewBannerText(d) + "Exit preview");
  });
});

describe("PreviewAsDialog", () => {
  beforeEach(() => vi.clearAllMocks());

  const members = [member(1, "member"), member(2, "viewer"), member(4, "admin")];

  it("wraps a long member name instead of clipping it (#2883)", () => {
    const long = "Extraordinarily-long-unbroken-member-display-name-for-a-phone";
    const m = member(1, "member", { user: { id: 1, username: "u1", display_name: long, avatar_url: "" } } as Partial<EffectiveBoardMember>);
    render(<PreviewAsDialog boardId={3} members={[m]} ownerId={99} callerId={50} onClose={() => {}} onStarted={() => {}} />);
    const name = screen.getByText(long);
    expect(name).toHaveClass("break-words", "min-w-[8ch]");
    expect(name).not.toHaveClass("truncate");
  });

  it("lists the default first, then previewable members, and starts a preview", async () => {
    const d = descriptor();
    vi.mocked(boardsApi.startBoardPreview).mockResolvedValueOnce(d);
    const onStarted = vi.fn();
    render(<PreviewAsDialog boardId={3} members={members} ownerId={99} callerId={50} onClose={() => {}} onStarted={onStarted} />);
    const buttons = screen.getAllByRole("button").filter((b) => b.closest("ul"));
    expect(buttons.map((b) => b.textContent)).toEqual([
      "A member with default settingsMember",
      "User 1Member",
      "User 2Viewer",
    ]);
    await userEvent.click(buttons[1]);
    await waitFor(() => expect(onStarted).toHaveBeenCalledWith(d));
    expect(boardsApi.startBoardPreview).toHaveBeenCalledWith(3, 1);
  });

  it("keeps focus on the pressed row and ignores a second press while starting", async () => {
    let resolve: (d: BoardPreviewDescriptor) => void = () => {};
    vi.mocked(boardsApi.startBoardPreview).mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    render(<PreviewAsDialog boardId={3} members={members} ownerId={99} callerId={50} onClose={() => {}} onStarted={() => {}} />);
    const row = screen.getByRole("button", { name: /User 1/ });
    await userEvent.click(row);
    expect(row).toHaveFocus();
    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(row).toHaveTextContent("Starting…");
    await userEvent.click(screen.getByRole("button", { name: /User 2/ }));
    expect(boardsApi.startBoardPreview).toHaveBeenCalledTimes(1);
    resolve(descriptor());
    await waitFor(() => expect(row).toHaveAttribute("aria-disabled", "false"));
  });

  it("starts the default sentinel", async () => {
    vi.mocked(boardsApi.startBoardPreview).mockResolvedValueOnce(descriptor({ subject: null }));
    render(<PreviewAsDialog boardId={3} members={[]} ownerId={99} callerId={50} onClose={() => {}} onStarted={() => {}} />);
    expect(screen.getByText(/No one else on this board can be previewed/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /A member with default settings/ }));
    expect(boardsApi.startBoardPreview).toHaveBeenCalledWith(3, "default");
  });

  it("says when the person can't be previewed (404) and on other failures", async () => {
    const notFound = new AxiosError("nf", "ERR", undefined, undefined, {
      status: 404, statusText: "", headers: {}, config: { headers: new AxiosHeaders() }, data: {},
    });
    vi.mocked(boardsApi.startBoardPreview).mockRejectedValueOnce(notFound).mockRejectedValueOnce(new Error("boom"));
    render(<PreviewAsDialog boardId={3} members={members} ownerId={99} callerId={50} onClose={() => {}} onStarted={() => {}} />);
    await userEvent.click(screen.getByRole("button", { name: /User 1/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This person can't be previewed.");
    await userEvent.click(screen.getByRole("button", { name: /User 2/ }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The preview didn't start. Try again."));
  });
});

describe("BoardPreviewBanner phone scope (#3253)", () => {
  it("stacks and widens its Exit button below 600px, the board scope, never at Tailwind's sm", () => {
    const { container } = render(<BoardPreviewBanner preview={descriptor()} onExit={() => {}} />);
    const html = container.innerHTML;
    expect(html).toMatch(/min-\[600px\]:flex-row/);
    expect(html).toMatch(/max-\[599px\]:w-full/);
    // The banner's own layout; buttonClasses' shared 44px tap target (max-sm:h-11) is app-wide and only enlarges it.
    expect(html).not.toMatch(/(^|\s)sm:flex-row|max-sm:w-full|max-sm:min-h-11/);
  });
});
