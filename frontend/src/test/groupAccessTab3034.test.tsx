import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Group, GroupMembership } from "../types";

import GroupAccessTab from "../components/Group/Access/GroupAccessTab";
import { directRoleChange, effectiveGroupRole, roleChangeErrorText } from "../components/Group/Access/accessRoles";
import GroupPageTabs from "../components/Group/GroupPageTabs";
import { pickOption } from "./pickOption";
import { filledAlert, filledAlerts } from "./findAlert";

const user = (id: number, name: string) => ({ id, username: name.toLowerCase(), display_name: name } as GroupMembership["user"]);
const row = (over: Partial<GroupMembership> & { id: number | null; user: GroupMembership["user"] }): GroupMembership => ({
  role: "member", joined_at: "2026-01-01T00:00:00Z", is_inherited: false, inherited_from: null,
  inherited_from_group: null, inherited_role: null, ...over,
});

const members: GroupMembership[] = [
  row({ id: 1, user: user(1, "Maya Rivera"), role: "admin" }),
  row({ id: 2, user: user(2, "Jordan Tran"), role: "admin", inherited_role: "member" }),
  row({ id: 3, user: user(3, "Priya Desai"), role: "viewer", inherited_role: "member" }),
  row({ id: 4, user: user(4, "Site Person"), role: "member", is_site_admin: true }),
  row({ id: null, user: user(5, "Sam Alvarez"), is_inherited: true, inherited_from: "Engineering", inherited_from_group: { id: 10, name: "Engineering" } }),
  row({ id: null, user: user(6, "Lee Kim"), role: "viewer", is_inherited: true, inherited_from: "Acme Corp", inherited_from_group: { id: 9, name: "Acme Corp" } }),
];
const group = { id: 11, name: "Infrastructure", parent: 10, custom_direct_count: 2 } as Group;
const subgroups = [
  { id: 20, name: "Kubernetes clusters", custom_direct_count: 2 },
  { id: 21, name: "Observability", custom_direct_count: 0 },
  { id: 22, name: "Hidden", custom_direct_count: 0, navigation_only: true },
] as Group[];

let outcome: string | null = null;
const calls: [number, string][] = [];
function renderTab(over: Partial<Parameters<typeof GroupAccessTab>[0]> = {}) {
  const onChangeRole = async (userId: number, role: string) => { calls.push([userId, role]); return outcome; };
  render(
    <MemoryRouter>
      <GroupAccessTab
        group={group} members={members} total={members.length} descendantCount={3} subgroups={subgroups}
        canAdminister={(id) => id === 10} viewerIsSiteAdmin={false}
        onChangeRole={onChangeRole} {...over}
      />
    </MemoryRouter>,
  );
}

describe("GroupAccessTab (#3034)", () => {
  beforeEach(() => { outcome = null; calls.length = 0; });

  it("classifies direct rows above and below the inherited role", () => {
    expect(directRoleChange(members[0])).toBeNull();
    expect(directRoleChange(members[1])).toBe("raised");
    expect(directRoleChange(members[2])).toBe("below");
    expect(directRoleChange(members[4])).toBeNull();
  });

  it("shows the higher of the direct and the inherited role as the effective one", () => {
    expect(members.map((r) => effectiveGroupRole(r))).toEqual(["admin", "admin", "member", "member", "member", "viewer"]);
    renderTab();
    const priya = screen.getByText("Priya Desai").closest("tr")!;
    expect(within(priya).getByText("Member")).toBeInTheDocument();
    // Change role still edits the stored direct role.
    fireEvent.click(within(priya).getByRole("button", { name: "Change role for Priya Desai" }));
    expect(screen.getByRole("combobox", { name: /, Role for Priya Desai$/ })).toHaveTextContent("Viewer");
  });

  it("shows source, notes and the custom chip", () => {
    renderTab();
    expect(screen.getByText("Custom access · 2 direct")).toBeInTheDocument();
    expect(screen.getByText("Raised here from Member")).toBeInTheDocument();
    expect(screen.getByText("Direct role here: Viewer")).toBeInTheDocument();
    expect(screen.getByText("Direct · raises inherited role")).toBeInTheDocument();
    expect(screen.getByText("Direct · below inherited role")).toBeInTheDocument();
    expect(screen.getByText("Inherited from Engineering")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Change on Engineering" })).toHaveAttribute("href", "/groups/10?tab=access");
    expect(screen.getByText("Ask an admin of Acme Corp")).toBeInTheDocument();
    expect(screen.getByText("Custom +2 direct")).toBeInTheDocument();
    expect(screen.getAllByText("Inherits")).toHaveLength(1);
    // Every descendant counted in the Flows down card, and the owner's Custom rule in the copy.
    expect(screen.getByText(/in all 3 subgroups below/)).toBeInTheDocument();
    // Both the Flows down card and the Subgroups footer.
    expect(screen.getAllByText(/higher than the role they inherit/)).toHaveLength(2);
    expect(screen.queryByText(/when someone adds a direct role/)).toBeNull();
  });

  it("offers Change role on direct rows only, and not on a site admin's row", () => {
    renderTab();
    expect(screen.getAllByRole("button", { name: /Change role for/ })).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Change role for Site Person" })).toBeNull();
  });

  it("filters by source and searches", () => {
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: /Inherited/ }));
    expect(screen.getByRole("status")).toHaveTextContent("Showing 2 of 6 people");
    fireEvent.click(screen.getByRole("button", { name: /Direct/ }));
    expect(screen.getByRole("status")).toHaveTextContent("Showing 4 of 6 people");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search people" }), { target: { value: "priya" } });
    expect(screen.getByRole("status")).toHaveTextContent("Showing 1 of 6 people");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search people" }), { target: { value: "zzz" } });
    expect(screen.getByText("No people match.")).toBeInTheDocument();
  });

  it("changes a role and re-reads the rows", async () => {
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Change role for Maya Rivera" }));
    pickOption(screen.getByRole("combobox", { name: /, Role for Maya Rivera$/ }), "Member");
    // Choosing sends nothing; Save does.
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Save role for Maya Rivera" }));
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(calls).toEqual([[1, "member"]]);
    expect(screen.getByRole("button", { name: "Change role for Maya Rivera" })).toHaveFocus();
    expect((filledAlerts()[0] ?? null)).toBeNull();
  });

  it("shows the server's refusal", async () => {
    outcome = "A direct role here cannot be lower than admin.";
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Change role for Maya Rivera" }));
    const select = screen.getByRole("combobox", { name: /, Role for Maya Rivera$/ });
    expect(select).toHaveFocus();
    pickOption(select, "Viewer");
    // With the list open, Escape closes only the list.
    fireEvent.click(select);
    fireEvent.keyDown(select, { key: "Escape" });
    expect(select).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "Save role for Maya Rivera" }));
    await waitFor(() => expect(filledAlert()).toHaveTextContent("cannot be lower than admin"));
    fireEvent.keyDown(select, { key: "Escape" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("button", { name: "Change role for Maya Rivera" })).toHaveFocus();
  });

  it("falls back to a generic error and to Inherits access", async () => {
    outcome = roleChangeErrorText(new TypeError("offline"));
    renderTab({ group: { ...group, custom_direct_count: 0 }, subgroups: [] });
    expect(screen.getByText("Inherits access")).toBeInTheDocument();
    expect(screen.getByText("No subgroups.")).toBeInTheDocument();
    expect(screen.getByText(/in all 3 subgroups below/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change role for Maya Rivera" }));
    pickOption(screen.getByRole("combobox"), "Viewer");
    fireEvent.click(screen.getByRole("button", { name: "Save role for Maya Rivera" }));
    await waitFor(() => expect(filledAlert()).toHaveTextContent("Failed to change member role"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel role change for Maya Rivera" }));
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("does not send a change when the chosen role is the current one, and Cancel sends nothing", () => {
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Change role for Maya Rivera" }));
    fireEvent.click(screen.getByRole("button", { name: "Save role for Maya Rivera" }));
    expect(calls).toEqual([]);
    expect(screen.getByRole("button", { name: "Change role for Maya Rivera" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Change role for Maya Rivera" }));
    pickOption(screen.getByRole("combobox"), "Viewer");
    fireEvent.click(screen.getByRole("button", { name: "Cancel role change for Maya Rivera" }));
    expect(calls).toEqual([]);
    expect(screen.getByRole("button", { name: "Change role for Maya Rivera" })).toHaveFocus();
  });

  it("shows the Custom chip on a root only when it has direct roles above inherited ones, and never Inherits", () => {
    const root = { ...group, parent: null, custom_direct_count: 0 } as Group;
    const { unmount } = render(
      <MemoryRouter>
        <GroupAccessTab group={root} members={members} total={6} descendantCount={1} subgroups={[]}
          canAdminister={() => false} viewerIsSiteAdmin={false} onChangeRole={async () => null} />
      </MemoryRouter>,
    );
    expect(screen.queryByText("Inherits access")).toBeNull();
    expect(screen.queryByText(/Custom access/)).toBeNull();
    unmount();
    renderTab({ group: { ...root, custom_direct_count: 2 } as Group });
    expect(screen.getByText("Custom access · 2 direct")).toBeInTheDocument();
  });

  it("shows skeleton rows while loading, never an empty-list message", () => {
    renderTab({ members: [], total: 0, loading: true });
    expect(screen.getAllByTestId("access-skeleton-row")).toHaveLength(3);
    expect(screen.queryByText("No people match.")).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Loading people");
    expect(screen.getByTestId("access-people-table")).toHaveAttribute("aria-busy", "true");
  });

  it("pages: Showing N of M uses the server total, and Load more asks for the next page", () => {
    const more = vi.fn();
    renderTab({ total: 120, onLoadMore: more });
    expect(screen.getByRole("status")).toHaveTextContent("Showing 6 of 120 people");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(more).toHaveBeenCalledOnce();
    // Source counts are unknown until every page is loaded, so the pills carry none.
    expect(screen.getByRole("button", { name: /^Direct$/ })).toBeInTheDocument();
  });
});

describe("roleChangeErrorText (#3034)", () => {
  it("prefers the server detail", () => {
    expect(roleChangeErrorText({ response: { data: { detail: "Refused." } } })).toBe("Refused.");
    expect(roleChangeErrorText(null)).toMatch(/Failed to change member role/);
  });
});

describe("GroupPageTabs (#3034)", () => {
  it("marks the active view and links each by ?tab=", () => {
    render(<MemoryRouter><GroupPageTabs active="access" /></MemoryRouter>);
    const nav = screen.getByRole("navigation", { name: "Group sections" });
    expect(within(nav).getByRole("link", { name: "Access" })).toHaveAttribute("aria-current", "page");
    expect(within(nav).getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/?tab=settings");
    expect(within(nav).getByRole("link", { name: "Overview" })).not.toHaveAttribute("aria-current");
  });

  it("says a failed first page failed, with Retry, never an empty list", () => {
    const retry = vi.fn();
    renderTab({ members: [], total: 0, failed: true, onRetry: retry });
    expect(filledAlert()).toHaveTextContent("Couldn't load people.");
    expect(screen.queryByText("No people match.")).toBeNull();
    expect(screen.queryByText("All 0")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("says the search only covers the loaded rows while more pages remain", () => {
    renderTab({ total: 80, onLoadMore: () => {} });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search people" }), { target: { value: "zzz" } });
    expect(screen.getByText("No match among the 6 loaded. Load more to search the rest.")).toBeInTheDocument();
    expect(screen.queryByText("No people match.")).toBeNull();
  });

  it("says No people match once every row is loaded", () => {
    renderTab();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search people" }), { target: { value: "zzz" } });
    expect(screen.getByText("No people match.")).toBeInTheDocument();
  });
});
