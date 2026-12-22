import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import CommandPalette from "../components/Common/CommandPalette";
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA, type ShellNavData } from "../contexts/ShellNavContext";
import { paletteGroupMatches } from "../utils/groupsBrowser";
import type { Group } from "../types";

vi.mock("../api/boards", () => ({
  listAllBoards: vi.fn(() => Promise.resolve([
    { id: 1, name: "Infra cluster upgrades", group_name: "Infrastructure", uid: "b1", is_starred: false },
  ])),
}));

function g(id: number, name: string, parent: number | null, extra: Partial<Group> = {}): Group {
  return {
    id, name, parent, parent_name: null, description: "", member_count: 3, member_preview: [], board_count: 1, subgroup_count: 0,
    is_starred: false, navigation_only: false, can_place_boards: false, health_status: null, effective_health_status: null,
    health_status_source: null, health_status_changed_at: null, current_user_role: "member", current_user_role_source: null,
    ...extra,
  } as unknown as Group;
}

const GROUPS: Group[] = [
  g(1, "Acme Corp", null),
  g(2, "Platform", 1),
  g(3, "Infrastructure", 2, { board_count: 8, health_status: "at_risk", effective_health_status: "at_risk" }),
  g(4, "IT operations", 1, { board_count: 5, description: "Runs the infra on-call" }),
  g(5, "Infra Partners", null, { navigation_only: true }),
  g(6, "Infra starred", 1, { is_starred: true, board_count: 1 }),
];

function renderPalette() {
  const value: ShellNavData = { ...EMPTY_SHELL_NAV_DATA, groups: GROUPS };
  return render(
    <MemoryRouter initialEntries={["/"]}>
      <ShellNavDataContext.Provider value={value}>
        <Routes>
          <Route path="/" element={<CommandPalette open placeholder="Search boards and groups" onClose={() => {}} onAction={() => {}} />} />
          <Route path="/groups/:id" element={<p>group page</p>} />
        </Routes>
      </ShellNavDataContext.Provider>
    </MemoryRouter>,
  );
}

describe("paletteGroupMatches (#3029)", () => {
  it("ranks name matches over description matches, starred first, and leaves out navigation-only groups", () => {
    const matches = paletteGroupMatches(GROUPS, "infra");
    expect(matches.map((m) => m.group.name)).toEqual(["Infra starred", "Infrastructure", "IT operations"]);
    expect(matches[1].path.map((p) => p.name)).toEqual(["Acme Corp", "Platform"]);
    expect(matches[2].inDescription).toBe(true);
    expect(paletteGroupMatches(GROUPS, "  ")).toEqual([]);
    expect(paletteGroupMatches(GROUPS, "infra", 1)).toHaveLength(1);
  });
});

describe("CommandPalette group results (#3029)", () => {
  it("lists groups above boards with path, health and board count; nothing for an empty query", async () => {
    renderPalette();
    const input = screen.getByRole("combobox", { name: "Command palette search" });
    expect(input).toHaveAttribute("placeholder", "Search boards and groups");
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.queryByText("Groups")).toBeNull();
    fireEvent.change(input, { target: { value: "infra" } });
    const options = await screen.findAllByRole("option");
    expect(screen.getByText("Groups appear above boards when they match")).toBeInTheDocument();
    const names = options.map((o) => o.textContent ?? "");
    expect(names[0]).toContain("Infra starred");
    expect(names[1]).toContain("Infrastructure");
    expect(names[1]).toContain("Acme Corp › Platform");
    expect(names[1]).toContain("8 boards");
    expect(within(options[1]).getByText(/At risk/)).toBeInTheDocument();
    expect(names[2]).toContain("matched “infra” in description");
    expect(names.join("|")).not.toContain("Infra Partners");
    const headers = screen.getAllByText(/^(Groups|Boards)$/).map((h) => h.textContent);
    expect(headers).toEqual(["Groups", "Boards"]);
    // The match is marked; only the active row shows the Open keycap.
    expect(options[0].querySelector("mark")?.textContent).toBe("Infra");
    expect(within(options[0]).getByText("↵ Open")).toBeInTheDocument();
    expect(within(options[1]).queryByText("↵ Open")).toBeNull();
  });

  it("Tab narrows to groups and back; Shift+Tab is left alone", async () => {
    renderPalette();
    const input = screen.getByRole("combobox", { name: "Command palette search" });
    fireEvent.change(input, { target: { value: "infra" } });
    await screen.findByText("Infra cluster upgrades");
    expect(screen.getByText("⇥ show only groups")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Tab" });
    expect(screen.queryByText("Infra cluster upgrades")).toBeNull();
    expect(screen.getByText("Showing only groups")).toBeInTheDocument();
    expect(screen.getByText("⇥ show all")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(screen.getByText("No groups match. Press Tab to show all results.")).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "infra" } });
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(screen.queryByText("Infra cluster upgrades")).toBeNull();
    fireEvent.keyDown(input, { key: "Tab" });
    expect(await screen.findByText("Infra cluster upgrades")).toBeInTheDocument();
  });

  it("Enter opens the group page", async () => {
    renderPalette();
    const input = screen.getByRole("combobox", { name: "Command palette search" });
    fireEvent.change(input, { target: { value: "infrastr" } });
    await screen.findAllByRole("option");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("group page")).toBeInTheDocument();
  });
});
