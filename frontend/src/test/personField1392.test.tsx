import { describe, it, expect, vi } from "vitest";
import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { PeopleContext } from "../contexts/PeopleContext";
import PersonValueInput from "../components/Card/PersonValueInput";
import CustomFieldValueInput from "../components/Card/CustomFieldValueInput";
import CustomFieldValueDisplay from "../components/Card/CustomFieldValueDisplay";
import BoardSettingsFieldsTab from "../components/Board/BoardSettingsFieldsTab";
import BoardSettingsSwimlaneFieldsTab from "../components/Board/BoardSettingsSwimlaneFieldsTab";
import SingleSelectDropdown from "../components/Common/SingleSelectDropdown";
import CardItem from "../components/Card/CardItem";
import { ToastProvider } from "../contexts/ToastContext";
import { buildPeople, isBoardPerson, personName, FORMER_MEMBER, NO_PEOPLE } from "../utils/people";
import { formatCustomFieldValue, isValidForType } from "../utils/customFieldValue";
import { activityLabel, lastActivitySummary } from "../utils/cardTimelineLabels";
import { formatImportSkipped } from "../utils/importSummary";
import { operatorsFor } from "../utils/entryRequirementsEditor";
import type { BoardFull, Card, CardTimelineEntry, CustomFieldDefinition, EffectiveBoardMember } from "../types";

const member = (id: number, name: string, extra: Partial<EffectiveBoardMember> = {}): EffectiveBoardMember => ({
  id, role: "member", joined_at: "2026-01-01T00:00:00Z",
  user: { id, username: `u${id}`, display_name: name, avatar_url: null } as unknown as EffectiveBoardMember["user"],
  ...extra,
});

const MEMBERS = [
  member(2, "Ana Li"),
  member(3, "Priya Shah", { role: "viewer" }),
  member(4, "Gone Gary", { is_active: false }),
  member(5, "Root Ro", { role: "site_admin", id: null }),
  member(1, "Zed Me", { role: "admin" }),
];
const PEOPLE = buildPeople(MEMBERS, 1);
const NONE = { cards: 0, comments: 0, checklist_items: 0, label_refs: 0, movements: 0, activities: 0 };

const DEF = {
  id: 5, uid: "cf5", name: "AE", field_type: "person", choices: [], position: 0, show_on_card: true,
  is_required: false, help_text: "", number_prefix: "", number_suffix: "", number_decimals: null,
  number_style: "plain", choice_colors: {}, threshold_direction: "", threshold_warn: null,
  threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null,
  created_at: "2026-01-01T00:00:00Z",
} as CustomFieldDefinition;

const withPeople = (node: ReactNode, people = PEOPLE) => <PeopleContext.Provider value={people}>{node}</PeopleContext.Provider>;

describe("person values (#1392)", () => {
  it("counts active admins, members, collaborators and viewers only; a missing is_active is not deactivated", () => {
    expect(MEMBERS.filter(isBoardPerson).map((m) => m.user.id)).toEqual([2, 3, 1]);
    expect(isBoardPerson({ role: "collaborator" })).toBe(true);
  });

  it("names a person, and reads Former member for anyone else or without a directory", () => {
    expect(personName(PEOPLE, "3")).toBe("Priya Shah");
    for (const id of ["4", "5", "99"]) expect(personName(PEOPLE, id)).toBe(FORMER_MEMBER);
    expect(personName(undefined, "3")).toBe(FORMER_MEMBER);
    expect(personName(NO_PEOPLE, "3")).toBe(FORMER_MEMBER);
    expect(buildPeople(undefined).byId.size).toBe(0);
    expect(formatCustomFieldValue(DEF, "3", "")).toBe(FORMER_MEMBER);
    expect(formatCustomFieldValue(DEF, "3", "", PEOPLE)).toBe("Priya Shah");
    expect(formatCustomFieldValue(DEF, "", "", PEOPLE)).toBe("");
  });

  it("accepts positive integer ids only", () => {
    expect(isValidForType(DEF, "42")).toBe(true);
    for (const bad of ["0", "-1", "1.5", "ana", "07"]) expect(isValidForType(DEF, bad)).toBe(false);
  });

  it("names history ids only on rows marked person", () => {
    const row = { item_text: "AE", from_value: "3", to_value: "99" };
    expect(activityLabel("custom_field_changed", { ...row, value_type: "person" }, "MM/DD/YYYY", PEOPLE)).toBe("AE: Priya Shah → Former member");
    expect(activityLabel("custom_field_changed", { ...row, value_type: null }, "MM/DD/YYYY", PEOPLE)).toBe("AE: 3 → 99");
    expect(activityLabel("custom_field_changed", { ...row, from_value: "", value_type: "person" })).toBe("AE: (none) → Former member");
    const entry = { kind: "activity", actor: null, event_type: "custom_field_changed", data: { ...row, value_type: "person" } } as unknown as CardTimelineEntry;
    expect(lastActivitySummary(entry, "MM/DD/YYYY", PEOPLE)).toBe("Someone: AE: Priya Shah → Former member");
  });

  it("caps a long name in history at 40 characters", () => {
    const people = buildPeople([member(9, "N".repeat(60))]);
    expect(activityLabel("custom_field_changed", { item_text: "AE", from_value: "", to_value: "9", value_type: "person" }, "", people))
      .toBe(`AE: (none) → ${"N".repeat(39)}…`);
  });

  it("reports skipped person values after an import, and offers only 'filled' as a requirement", () => {
    expect(formatImportSkipped({ skipped: { ...NONE, person_values: 2 } })).toBe("Board imported. Skipped: 2 person field values.");
    expect(formatImportSkipped({ skipped: { ...NONE, person_values: 1 } })).toBe("Board imported. Skipped: 1 person field value.");
    expect(operatorsFor({ field_type: "person", is_dimension: false })).toEqual(["filled"]);
  });
});

describe("PersonValueInput (#1392)", () => {
  const open = () => fireEvent.click(screen.getByRole("button", { name: /, AE$/ }));
  const names = () => screen.getAllByRole("menuitemradio").map((o) => o.textContent);

  it("lists the reader first, then by name, and saves the picked id", () => {
    const onCommit = vi.fn();
    render(withPeople(<CustomFieldValueInput definition={DEF} value="" onCommit={onCommit} />));
    expect(screen.getByRole("button", { name: "Choose a person, AE" })).toBeInTheDocument();
    open();
    expect(names()).toEqual([expect.stringContaining("Zed Me (you)"), expect.stringContaining("Ana Li"), expect.stringContaining("Priya Shah")]);
    expect(screen.queryByRole("menuitem", { name: "Clear" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Ana Li/ }));
    expect(onCommit).toHaveBeenCalledWith("2");
  });

  it("clears, and sends nothing when the chosen row is picked again", () => {
    const onCommit = vi.fn();
    render(withPeople(<PersonValueInput definition={DEF} value="3" onCommit={onCommit} />));
    open();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Priya Shah/ }));
    expect(onCommit).not.toHaveBeenCalled();
    open();
    fireEvent.click(screen.getByRole("menuitem", { name: "Clear" }));
    expect(onCommit).toHaveBeenCalledWith("");
  });

  it("keeps a former value selected and never shows the id", () => {
    render(withPeople(<PersonValueInput definition={DEF} value="4" onCommit={vi.fn()} />));
    open();
    const former = screen.getByRole("menuitemradio", { name: /Former member/ });
    expect(former).toHaveAttribute("aria-checked", "true");
    expect(former).toHaveTextContent("No longer on this board");
    expect(names().some((n) => n?.includes("Gone Gary"))).toBe(false);
  });

  it("hides Clear while searching, keeps Enter from submitting, and says when nothing matches", () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    render(withPeople(<form onSubmit={onSubmit}><PersonValueInput definition={DEF} value="3" onCommit={vi.fn()} /></form>));
    open();
    const search = screen.getByRole("searchbox", { name: "Search people for AE" });
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(screen.queryByRole("menuitem", { name: "Clear" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("No matching people");
    expect(fireEvent.keyDown(search, { key: "Enter" })).toBe(false);
  });

  it("does not focus the search box on a coarse pointer", () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: q === "(pointer: coarse)", media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    try {
      render(withPeople(<SingleSelectDropdown label="Pick" searchLabel="Search" options={[{ value: "a", label: "A" }]} selected={null} onChange={vi.fn()} />));
      fireEvent.click(screen.getByRole("button", { name: /Pick/ }));
      expect(screen.getByRole("searchbox")).not.toHaveFocus();
    } finally {
      window.matchMedia = original;
    }
  });

  it("disables the trigger when disabled, and swallows a refused save", async () => {
    const { rerender } = render(withPeople(<PersonValueInput definition={DEF} value="" onCommit={vi.fn()} disabled />));
    expect(screen.getByRole("button", { name: /, AE$/ })).toBeDisabled();
    const onCommit = vi.fn(() => Promise.reject(new Error("no")));
    rerender(withPeople(<PersonValueInput definition={DEF} value="" onCommit={onCommit} />));
    open();
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Ana Li/ }));
    await Promise.resolve();
    expect(onCommit).toHaveBeenCalledWith("2");
  });
});

describe("person display (#1392)", () => {
  it("names the value on the detail, chip, band and grid surfaces", () => {
    for (const variant of ["detail", "row-chip", "band", "card-chip", "grid-value"] as const) {
      const { container, unmount } = render(withPeople(<CustomFieldValueDisplay definition={DEF} value="3" variant={variant as "detail"} />));
      expect(container).toHaveTextContent("Priya Shah");
      expect(container).not.toHaveTextContent("PS3");
      unmount();
    }
  });

  it("shows Former member, not the id, outside a provider", () => {
    const { container } = render(<CustomFieldValueDisplay definition={DEF} value="3" variant="detail" />);
    expect(container).toHaveTextContent("Former member");
    expect(container.textContent).not.toMatch(/3/);
  });

  it("draws a text-only chip on the card face, at every density", () => {
    const card = {
      id: 1, uid: "c1", column: 1, swimlane: 1, title: "T", description: "", priority: "low", assignee: null,
      labels: [], due_date: null, weight: 1, position: 0, created_by: null, created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z", last_moved_at: null, attachment_count: 0, checklist_total: 0,
      checklist_done: 0, is_stale: false, archived_at: null, version: 1,
      custom_field_values: [{ field_definition: 5, value: "3" }], blocker_count: 0, external_ref: null,
      is_blocked: false, blocked_at: null, blocked_reason: "",
    } as unknown as Card;
    for (const density of ["comfortable", "standard", "dense"] as const) {
      const { container, unmount } = render(<ToastProvider>{withPeople(<CardItem card={card} customFieldDefinitions={[DEF]} density={density as "dense"} />)}</ToastProvider>);
      expect(container).toHaveTextContent("Priya Shah");
      expect(container.querySelector("img")).toBeNull();
      unmount();
    }
  });
});

describe("person field settings (#1392)", () => {
  const board = {
    id: 1, custom_field_definitions: [], swimlane_custom_field_definitions: [], custom_field_sets: [],
    columns: [], swimlanes: [], cards: [], labels: [], members: [], current_user_role: "admin", lane_details_cap: 6,
  } as unknown as BoardFull;
  const NOTE = /Naming a person doesn't assign or notify them/;

  it("offers Person on card fields and explains it", () => {
    render(<BoardSettingsFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "+ Add field" }));
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Person" }));
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it("warns what an admin-only person field withholds on swimlane fields", () => {
    render(<BoardSettingsSwimlaneFieldsTab board={board} isAdmin onFieldsUpdated={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "+ Add field" }));
    fireEvent.click(screen.getByRole("button", { name: "Person" }));
    const toggle = screen.getByRole("switch", { name: "Admin only" });
    expect(toggle).toHaveAccessibleDescription(/can't use this field to find their lanes/);
    fireEvent.click(toggle);
    expect(screen.queryByText(/find their lanes/)).not.toBeInTheDocument();
  });
});
