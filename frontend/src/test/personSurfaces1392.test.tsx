import type { ReactNode } from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PeopleContext } from "../contexts/PeopleContext";
import CardPeekPopover from "../components/Card/CardPeekPopover";
import FieldSetBlocks from "../components/Card/FieldSetBlocks";
import ActivityTabPanel from "../components/Card/ActivityTabPanel";
import BoardTimelineView from "../components/Board/BoardTimelineView";
import CustomFieldEditRow from "../components/Card/CustomFieldEditRow";
import FilterPanel from "../components/Board/FilterPanel";
import { EMPTY_FILTER } from "../components/Board/FilterBar";
import { buildKeyFacts } from "../utils/cardKeyFacts";
import { buildPeople } from "../utils/people";
import type { BoardFull, Card, CustomFieldDefinition, EffectiveBoardMember } from "../types";

// #1392: every surface that words a person value must hand the directory to the formatter. A caller that
// drops it still compiles, and reads "Former member" for everyone.

const activity = { item_text: "AE", from_value: "", to_value: "3", value_type: "person" };
const entry = { id: 1, kind: "activity", ts: "2026-01-02T00:00:00Z", actor: null, event_type: "custom_field_changed", data: activity, imported_from_username: null };

vi.mock("../api/cards", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getCardTimeline: vi.fn(async () => ({ count: 1, next: null, previous: null, results: [entry] })),
}));
vi.mock("../api/boards", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getBoardTimeline: vi.fn(async () => ({ results: [{ ...entry, card: { id: 9, title: "Sakura", uid: "c9" } }], next_cursor: null })),
}));

const member = (id: number, name: string): EffectiveBoardMember => ({
  id, role: "member", joined_at: "2026-01-01T00:00:00Z",
  user: { id, username: `u${id}`, display_name: name, avatar_url: null } as unknown as EffectiveBoardMember["user"],
});
const MEMBERS = [member(2, "Ana Li"), member(3, "Priya Shah")];
const PEOPLE = buildPeople(MEMBERS, 1);

const def = (show_on_card: boolean) => ({
  id: 5, uid: "cf5", name: "AE", field_type: "person", choices: [], position: 0, show_on_card, is_required: false,
  help_text: "", number_prefix: "", number_suffix: "", number_decimals: null, number_style: "plain", choice_colors: {},
  threshold_direction: "", threshold_warn: null, threshold_alert: null, threshold_warn_days: null,
  threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null,
  threshold_warn_date: null, threshold_alert_date: null, created_at: "2026-01-01T00:00:00Z",
}) as CustomFieldDefinition;

const VALUES = [{ field_definition: 5, value: "3" }];
const card = {
  id: 9, uid: "c9", column: 2, swimlane: 5, title: "Sakura", description: "", priority: "medium", assignee: null,
  labels: [], due_date: null, weight: 1, position: 0, version: 1, created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z", last_moved_at: null, attachment_count: 0, checklist_total: 0,
  checklist_done: 0, comment_count: 0, is_stale: false, custom_field_values: VALUES,
} as unknown as Card;

const board = {
  id: 1, current_user_role: "admin", members: MEMBERS, columns: [{ id: 2, name: "Qualified", position: 0 }],
  swimlanes: [{ id: 5, name: "NA", custom_field_values: [] }], cards: [card], labels: [],
  custom_field_definitions: [def(true)], swimlane_custom_field_definitions: [], lane_details_cap: 6,
} as unknown as BoardFull;

const withPeople = (node: ReactNode) => <PeopleContext.Provider value={PEOPLE}>{node}</PeopleContext.Provider>;
const peek = (pinned: boolean) => (
  <CardPeekPopover card={card} anchorRect={new DOMRect(0, 0, 100, 40)} onMouseEnter={() => {}} onMouseLeave={() => {}} customFieldDefinitions={[def(pinned)]} />
);

describe("surfaces that name a person (#1392)", () => {
  it.each<[string, ReactNode]>([
    ["the peek's pinned fields", peek(true)],
    ["the peek's other fields", peek(false)],
    ["a field set's summary row", (
      <FieldSetBlocks boardId={1} cardId={9} cardTitle="Sakura" swimlaneId={5} definitions={[def(false)]}
        sets={[{ id: 1, uid: "s1", name: "Team", description: null, position: 0, default_size: "summary", scope: "all", swimlanes: [], field_ids: [5], created_at: "" }]}
        values={VALUES} canEdit isAdmin userId={1} userDateFormat="MM/DD/YYYY" userTimezone="UTC" onSave={async () => {}} />
    )],
    ["the card's history", <ActivityTabPanel boardId={1} cardId={9} />],
    ["the board timeline", <BoardTimelineView board={board} onOpenCard={() => {}} cardOpen={false} />],
  ])("%s", async (_surface, node) => {
    const { container } = render(withPeople(node));
    await waitFor(() => expect(container.ownerDocument.body).toHaveTextContent("Priya Shah"));
    expect(container.ownerDocument.body).not.toHaveTextContent("Former member");
  });

  it("the card sheet's key facts, from the board's members", () => {
    const facts = buildKeyFacts({ card, board, userTimezone: "UTC", userDateFormat: "MM/DD/YYYY" });
    expect(facts.find((f) => f.key === "field-5")?.staticLabel).toBe("AE: Priya Shah");
  });

  it("keeps the stored person on a row whose save fails", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockRejectedValue(new Error("no"));
    render(withPeople(<CustomFieldEditRow definition={def(true)} value="3" disabled={false} onSave={onSave} />));
    await user.click(screen.getByRole("button", { name: /Priya Shah, AE|AE/ }));
    await user.click(screen.getByRole("menuitemradio", { name: /Ana Li/ }));
    expect(onSave).toHaveBeenCalledWith("2");
    expect(screen.getByRole("button", { name: "Priya Shah, AE" })).toBeInTheDocument();
  });

  it("counts the cards when Former member is added from the filter search", async () => {
    const user = userEvent.setup();
    // 99 names nobody, so only the directory can match it.
    const other = { ...card, id: 10, custom_field_values: [{ field_definition: 5, value: "99" }] } as Card;
    render(withPeople(
      <FilterPanel board={{ ...board, cards: [card, other] } as BoardFull} filters={EMPTY_FILTER} onChange={() => {}} activeCount={0} icon={null}
        savedFilters={[]} activeFilterId={null} onLoadSaved={() => {}} filterBarShown={false} onToggleFilterBar={() => {}}
        onOpenLaneFilters={() => {}} currentUserId={1} />,
    ));
    await user.click(screen.getByRole("button", { name: /^Filters/ }));
    await user.type(screen.getByRole("textbox", { name: "Search fields and values to filter" }), "Former");
    const hits = within(screen.getByRole("list", { name: "Matching values" }));
    await user.click(hits.getByRole("button", { name: /AE.*Former member|Former member.*AE/ }));
    expect(screen.getByText("AE: Former member added. 1 of 2 cards.")).toBeInTheDocument();
  });
});
