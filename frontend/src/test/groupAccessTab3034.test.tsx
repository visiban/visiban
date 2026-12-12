import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { Group, GroupMembership } from "../types";

import GroupAccessTab from "../components/Group/Access/GroupAccessTab";
import { directRoleChange, roleChangeErrorText } from "../components/Group/Access/accessRoles";
import GroupPageTabs from "../components/Group/GroupPageTabs";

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
const group = { id: 11, name: "Infrastructure", custom_direct_count: 2 } as Group;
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
        group={group} members={members} subgroups={subgroups}
        canAdminister={(id) => id === 10} viewerIsSiteAdmin={false}
        onChangeRole={onChangeRole} {...over}
      />
    </MemoryRouter>,
  );
}

describe("GroupAccessTab (#3034)", () => {
  beforeEach(() => { outcome = null; calls.length = 0; });

  it("classifies raised and lowered direct rows", () => {
    expect(directRoleChange(members[0])).toBeNull();
    expect(directRoleChange(members[1])).toBe("raised");
    expect(directRoleChange(members[2])).toBe("lowered");
    expect(directRoleChange(members[4])).toBeNull();
  });

  it("shows source, notes and the custom chip", () => {
    renderTab();
    expect(screen.getByText("Custom access · 2 direct")).toBeInTheDocument();
    expect(screen.getByText("Raised here from Member")).toBeInTheDocument();
    expect(screen.getByText("Lowered here from Member")).toBeInTheDocument();
    expect(screen.getByText("Direct · raises inherited role")).toBeInTheDocument();
    expect(screen.getByText("Direct · lowers inherited role")).toBeInTheDocument();
    expect(screen.getByText("Inherited from Engineering")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Change on Engineering" })).toHaveAttribute("href", "/groups/10?tab=access");
    expect(screen.getByText("Ask an Acme Corp admin")).toBeInTheDocument();
    expect(screen.getByText("Custom +2 direct")).toBeInTheDocument();
    expect(screen.getAllByText("Inherits")).toHaveLength(1);
    // Every subgroup counted in the Flows down card.
    expect(screen.getByText(/in all 3 subgroups/)).toBeInTheDocument();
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
    fireEvent.change(screen.getByRole("combobox", { name: "Role for Maya Rivera" }), { target: { value: "member" } });
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
    expect(calls).toEqual([[1, "member"]]);
    expect(screen.getByRole("button", { name: "Change role for Maya Rivera" })).toHaveFocus();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the server's refusal", async () => {
    outcome = "A direct role here cannot be lower than admin.";
    renderTab();
    fireEvent.click(screen.getByRole("button", { name: "Change role for Maya Rivera" }));
    const select = screen.getByRole("combobox", { name: "Role for Maya Rivera" });
    fireEvent.change(select, { target: { value: "viewer" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("cannot be lower than admin");
    fireEvent.keyDown(select, { key: "Escape" });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByRole("button", { name: "Change role for Maya Rivera" })).toHaveFocus();
  });

  it("falls back to a generic error and to Inherits access", async () => {
    outcome = roleChangeErrorText(new TypeError("offline"));
    renderTab({ group: { ...group, custom_direct_count: 0 }, subgroups: [] });
    expect(screen.getByText("Inherits access")).toBeInTheDocument();
    expect(screen.getByText("No subgroups.")).toBeInTheDocument();
    expect(screen.getByText(/in all 0 subgroups/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change role for Maya Rivera" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "viewer" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to change member role");
    fireEvent.blur(screen.getByRole("combobox"));
    expect(screen.queryByRole("combobox")).toBeNull();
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
});
