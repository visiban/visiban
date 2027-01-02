import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { PeopleContext } from "../contexts/PeopleContext";
import FilterRowEditor from "../components/Board/FilterRowEditor";
import LaneFilterPopover from "../components/Board/LaneFilterPopover";
import FilterBar, { EMPTY_FILTER, type FilterState } from "../components/Board/FilterBar";
import { boardOrderFilterLabels, buildFilterChips, makeLaneValueFormatter } from "../components/Board/filterChips";
import { emptyCustomFieldFilterValue } from "../components/Board/filterOptions";
import { buildPeople, personFilterOptions, NO_PEOPLE } from "../utils/people";
import {
  customFieldFilterText, isCustomFieldFilterValueActive, isValidCustomFieldFilterValue, matchesChoiceOperator,
  normalizeFiltersForSave, personFilterValue,
} from "../utils/customFieldFilter";
import { cardMatchesCustomFieldSearch, filterCards } from "../utils/filterCards";
import {
  laneFilterFields, laneIdsHiddenByFilter, laneTextValueChoices, parseLaneFilterParam, pruneLaneFilter,
  serializeLaneFilterParam, summarizeLaneFilter, type LaneFilter,
} from "../utils/laneFilter";
import { laneSortOptions, laneSortBandValue, newLaneSort, sortLanes } from "../utils/laneSort";
import { applyValueHit, searchFields } from "../utils/filterFieldSearch";
import { opsForFieldType } from "../utils/fieldRules";
import type {
  BoardFull, Card, CustomFieldDefinition, EffectiveBoardMember, Swimlane, SwimlaneCustomFieldDefinition,
} from "../types";

const member = (id: number, name: string, extra: Partial<EffectiveBoardMember> = {}): EffectiveBoardMember => ({
  id, role: "member", joined_at: "2026-01-01T00:00:00Z",
  user: { id, username: `u${id}`, display_name: name, avatar_url: null } as unknown as EffectiveBoardMember["user"],
  ...extra,
});
const MEMBERS = [member(1, "Zed Me"), member(2, "Ana Li"), member(3, "Priya Shah"), member(4, "Gone Gary", { is_active: false })];
const AS_ZED = buildPeople(MEMBERS, 1);
const AS_ANA = buildPeople(MEMBERS, 2);

const DEF = {
  id: 5, name: "AE", field_type: "person", choices: [], position: 0, choice_colors: {},
} as unknown as CustomFieldDefinition;
const NOTE = { id: 6, name: "Tier", field_type: "dropdown", choices: ["me", "former"], position: 1, choice_colors: {} } as unknown as CustomFieldDefinition;
const LANE_DEF = {
  id: 7, name: "SA", field_type: "person", choices: [], position: 0, is_admin_only: false,
} as unknown as SwimlaneCustomFieldDefinition;

const card = (id: number, person?: string, tier?: string) => ({
  id, title: `Card ${id}`, description: "", labels: [], assignee: null, priority: 2, swimlane: 1, column: 1,
  custom_field_values: [
    ...(person ? [{ field_definition: 5, value: person }] : []),
    ...(tier ? [{ field_definition: 6, value: tier }] : []),
  ],
}) as unknown as Card;
const CARDS = [card(1, "1", "me"), card(2, "2", "former"), card(3, "4"), card(4)];

const lane = (id: number, person?: string) => ({
  id, name: `Lane ${id}`, custom_field_values: person ? [{ field_definition: 7, value: person }] : [],
}) as unknown as Swimlane;
const LANES = [lane(1, "1"), lane(2, "2"), lane(3, "4"), lane(4)];

const filters = (v: FilterState["customFields"][number], extra: Partial<FilterState> = {}): FilterState =>
  ({ ...EMPTY_FILTER, customFields: { 5: v }, ...extra });
const ids = (f: FilterState, people = AS_ZED) =>
  filterCards(CARDS, f, null, undefined, [DEF, NOTE], undefined, undefined, undefined, undefined, undefined, undefined, people);

describe("person card filter (#1392)", () => {
  it("means the reader by Me, so the same saved filter differs by viewer", () => {
    const f = filters(personFilterValue("in", ["me"]));
    expect(ids(f, AS_ZED)).toEqual([1]);
    expect(ids(f, AS_ANA)).toEqual([2]);
    expect(ids(filters(personFilterValue("not_in", ["me"])), AS_ANA)).toEqual([1, 3, 4]);
  });

  it("matches an id, Former member, empty and not empty; an unknown token matches nothing", () => {
    expect(ids(filters(personFilterValue("in", ["2", "former"])))).toEqual([2, 3]);
    expect(ids(filters(personFilterValue("not_in", ["former"])))).toEqual([1, 2, 4]);
    expect(ids(filters(personFilterValue("empty", [])))).toEqual([4]);
    expect(ids(filters(personFilterValue("not_empty", [])))).toEqual([1, 2, 3]);
    expect(ids(filters(personFilterValue("in", ["bogus"])))).toEqual([]);
  });

  it("matches neither Me nor Former member without a directory or a reader", () => {
    expect(ids(filters(personFilterValue("in", ["me", "former"])), NO_PEOPLE)).toEqual([]);
    expect(ids(filters(personFilterValue("in", ["me"])), buildPeople(MEMBERS))).toEqual([]);
  });

  it("joins with another field by And or Or, and leaves a dropdown choice called me alone", () => {
    const both = { 5: personFilterValue("in", ["me"]), 6: { kind: "choice" as const, values: ["former"] } };
    expect(ids({ ...EMPTY_FILTER, customFields: both })).toEqual([]);
    expect(ids({ ...EMPTY_FILTER, customFields: both, cardJoin: "or" })).toEqual([1, 2]);
    expect(ids({ ...EMPTY_FILTER, customFields: { 6: { kind: "choice", values: [], op: "not_in", operands: ["me"] } } })).toEqual([2, 3, 4]);
    expect(matchesChoiceOperator({ kind: "choice", values: [], op: "not_in", operands: ["me"] }, "me")).toBe(false);
  });

  it("saves in the shape the server takes, and an unfinished one as the inactive legacy entry", () => {
    const active = filters(personFilterValue("in", ["me", "2"]));
    const saved = normalizeFiltersForSave(active).customFields[5];
    expect(saved).toEqual({ kind: "choice", values: [], op: "in", operands: ["me", "2"] });
    expect(isValidCustomFieldFilterValue(JSON.parse(JSON.stringify(saved)))).toBe(true);
    const idle = emptyCustomFieldFilterValue(DEF);
    expect(isCustomFieldFilterValueActive(idle)).toBe(false);
    expect(normalizeFiltersForSave(filters(idle)).customFields[5]).toEqual({ kind: "choice", values: [] });
  });

  it("reads tokens as names on chips", () => {
    const board = { members: MEMBERS, custom_field_definitions: [DEF], labels: [], cards: CARDS, columns: [], swimlanes: [] } as unknown as BoardFull;
    const chips = buildFilterChips(board, filters(personFilterValue("not_in", ["me", "2", "former"])), () => {}, "MM/DD/YYYY");
    expect(chips.map((c) => c.label)).toContain("AE: not Me, Ana Li, Former member");
    expect(customFieldFilterText(DEF, personFilterValue("in", ["3"]), "")).toBe("Former member");
  });

  it("never records a name or Me in a saved board order", () => {
    const board = { members: MEMBERS, custom_field_definitions: [DEF], labels: [], cards: CARDS, columns: [], swimlanes: [] } as unknown as BoardFull;
    for (const [op, sent] of [["in", "AE: specific people"], ["not_in", "AE: not specific people"], ["empty", "AE: empty"]] as const) {
      const chips = buildFilterChips(board, filters(personFilterValue(op, ["me", "2"])), () => {}, "MM/DD/YYYY");
      expect(boardOrderFilterLabels(chips, undefined).sent).toEqual([sent]);
    }
  });

  it("offers Me, people by name, and Former member only when one is stored or picked", () => {
    expect(personFilterOptions(AS_ZED, ["1"], []).map((o) => o.label)).toEqual(["Me", "Ana Li", "Priya Shah", "Zed Me"]);
    expect(personFilterOptions(AS_ZED, ["4"], []).at(-1)).toEqual({ value: "former", label: "Former member" });
    expect(personFilterOptions(AS_ZED, [], ["99"]).at(-1)).toEqual({ value: "99", label: "Former member" });
  });

  it("text search matches the name only, never the id or the fallback", () => {
    const ctx = { definitions: [DEF], userDateFormat: "", people: AS_ZED };
    expect(cardMatchesCustomFieldSearch(CARDS[1], "ana", ctx)).toBe(true);
    expect(cardMatchesCustomFieldSearch(CARDS[1], "2", ctx)).toBe(false);
    expect(cardMatchesCustomFieldSearch(CARDS[2], "former", ctx)).toBe(false);
    expect(cardMatchesCustomFieldSearch(CARDS[1], "ana", { definitions: [DEF], userDateFormat: "" })).toBe(false);
  });
});

const rule = (op: "is" | "is_not", operand: { value?: string; values?: string[] }): LaneFilter =>
  ({ items: [{ kind: "rule", id: 1, join: "and", field: 7, op, ...operand }] });

describe("person lane filter, sort and search (#1392)", () => {
  const fields = laneFilterFields([LANE_DEF], false);
  const hidden = (f: LaneFilter, people = AS_ZED) => [...laneIdsHiddenByFilter(LANES, f, fields, people)];

  it("offers is and is not only", () => {
    expect(opsForFieldType("person")).toEqual(["is", "is_not"]);
  });

  it("hides lanes by Me for each viewer, by several values and by is not", () => {
    expect(hidden(rule("is", { value: "me" }), AS_ZED)).toEqual([2, 3, 4]);
    expect(hidden(rule("is", { value: "me" }), AS_ANA)).toEqual([1, 3, 4]);
    expect(hidden(rule("is", { values: ["me", "former"] }))).toEqual([2, 4]);
    expect(hidden(rule("is_not", { value: "me" }))).toEqual([1]);
    expect(hidden(rule("is", { value: "bogus" }))).toEqual([1, 2, 3, 4]);
  });

  it("is not offered to a member when the field is admin-only, and its rule is dropped", () => {
    const admin = { ...LANE_DEF, is_admin_only: true };
    expect(laneFilterFields([admin], false).some((f) => f.id === 7)).toBe(false);
    expect(pruneLaneFilter(rule("is", { value: "me" }), laneFilterFields([admin], false))).toBeUndefined();
    expect(pruneLaneFilter(rule("is", { values: ["me", "2"] }), fields)?.items).toHaveLength(1);
  });

  it("round-trips a shared link and reads as names", () => {
    const f = rule("is", { values: ["me", "2"] });
    const back = parseLaneFilterParam(serializeLaneFilterParam(f));
    expect(back?.items[0]).toMatchObject({ field: 7, op: "is", values: ["me", "2"] });
    const fmt = makeLaneValueFormatter([LANE_DEF], "", AS_ZED);
    expect(summarizeLaneFilter(f, fields, fmt).readsAs).toContain("SA: Me, Ana Li");
    expect([...(laneTextValueChoices(LANES, fields).get(7) ?? [])]).toEqual(["1", "2", "4"]);
  });

  it("sorts lanes by the shown name, former members as Former member, empty last", () => {
    const options = laneSortOptions([LANE_DEF], [], true);
    const opt = options.find((o) => o.key === "f:7")!;
    expect(opt.directions).toEqual(["A → Z", "Z → A"]);
    const ctx = { cards: [], columns: [], shownCardIds: null, people: AS_ZED };
    expect(sortLanes(LANES, newLaneSort("f:7"), options, ctx).ordered.map((l) => l.id)).toEqual([2, 3, 1, 4]);
    const band = { fieldIds: new Set<number>(), wipShown: false, valueKeysShown: new Set<string>(), healthWordShown: false, fieldDefs: [LANE_DEF] };
    expect(laneSortBandValue(LANES[1], opt, ctx, band)).toBe("SA: Ana Li");
  });

  it("finds values by name, collapses former ids, and adds to the filter", () => {
    const ctx = { cardFields: [DEF], laneFields: fields, cards: CARDS, lanes: LANES, people: AS_ZED };
    const ana = searchFields("ana", "all", ctx).values;
    expect(ana.map((h) => [h.scope, h.raw])).toEqual([["card", "2"], ["lane", "2"]]);
    expect(searchFields("former mem", "card", ctx).values).toMatchObject([{ raw: "former", count: 1 }]);
    const added = applyValueHit(applyValueHit(EMPTY_FILTER, ana[0]), searchFields("zed", "card", ctx).values[0]);
    expect(added.customFields[5]).toEqual(personFilterValue("in", ["2", "1"]));
    const laneHit = applyValueHit(applyValueHit(EMPTY_FILTER, ana[1]), searchFields("zed", "lane", ctx).values[0]);
    expect(laneHit.laneFilter?.items).toMatchObject([{ field: 7, op: "is", values: ["2", "1"] }]);
  });
});

const BOARD = {
  id: 1, name: "B", members: MEMBERS, custom_field_definitions: [DEF], swimlane_custom_field_definitions: [LANE_DEF],
  labels: [], cards: CARDS, columns: [], swimlanes: LANES, current_user_role: "member",
} as unknown as BoardFull;

function Editor({ onValue, initial }: { onValue: (f: FilterState) => void; initial?: FilterState }) {
  const [f, setF] = useState(initial ?? EMPTY_FILTER);
  return (
    <PeopleContext.Provider value={AS_ZED}>
      <FilterRowEditor board={BOARD} rowId="cf:5" filters={f} onChange={(next) => { setF(next); onValue(next); }} idPrefix="t" />
    </PeopleContext.Provider>
  );
}

describe("person filter controls (#1392)", () => {
  it("writes Me as a token from the checklist, with counts", () => {
    const onValue = vi.fn();
    render(<Editor onValue={onValue} />);
    const group = screen.getByRole("group", { name: "AE" });
    fireEvent.click(within(group).getByRole("checkbox", { name: "Me" }));
    expect(onValue.mock.lastCall![0].customFields[5]).toEqual(personFilterValue("in", ["me"]));
    expect(within(group).getByRole("checkbox", { name: "Former member" })).toHaveAccessibleDescription("1 card");
  });

  it("offers the people on the filter bar", () => {
    const onChange = vi.fn();
    const me = { id: 1, username: "u1", display_name: "Zed Me" } as never;
    render(
      <PeopleContext.Provider value={AS_ZED}>
        <FilterBar board={BOARD} currentUser={me} onChange={onChange}
          filters={filters(personFilterValue("in", ["me"]), { visibleCustomFieldFilterIds: [5] })} />
      </PeopleContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^AE/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Ana Li" }));
    expect(onChange.mock.lastCall![0].customFields[5]).toEqual(personFilterValue("in", ["me", "2"]));
  });

  it("preselects is Me when a lane rule is added for a person field", () => {
    const onChange = vi.fn();
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    render(
      <PeopleContext.Provider value={AS_ZED}>
        <LaneFilterPopover filter={undefined} fields={laneFilterFields([LANE_DEF], false)} onChange={onChange}
          anchorRect={anchor.getBoundingClientRect()} triggerRef={{ current: anchor }} onClose={() => {}}
          fmt={makeLaneValueFormatter([LANE_DEF], "", AS_ZED)} id="lf" preselectField={7} />
      </PeopleContext.Provider>,
    );
    expect(onChange.mock.lastCall![0].items).toMatchObject([{ field: 7, op: "is", value: "me" }]);
  });
});
