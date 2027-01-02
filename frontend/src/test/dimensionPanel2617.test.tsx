import { beforeEach, describe, expect, it, vi } from "vitest";
import { act as reactAct, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { useEscapeStack } from "../hooks/useEscapeStack";
import CardDimensionsSection from "../components/Card/CardDimensionsSection";
import CardPeekPopover from "../components/Card/CardPeekPopover";
import { buildKeyFacts } from "../utils/cardKeyFacts";
import * as panel from "../utils/dimensionPanel";
import type { BoardFull, Card, CardActivity, CustomFieldDefinition } from "../types";
import { optionTexts, pickOption } from "./pickOption";
import { filledAlert, filledAlerts } from "./findAlert";

const getActivities = vi.fn();
const putPlan = vi.fn();
const fetchCard = vi.fn();
vi.mock("../api/cards", () => ({
  getCardActivities: (...a: unknown[]) => getActivities(...a),
  patchDimensionPlan: (...a: unknown[]) => putPlan(...a),
  getCard: (...a: unknown[]) => fetchCard(...a),
}));

const def = (id: number, name: string, extra: Partial<CustomFieldDefinition> = {}) => ({
  id, name, field_type: "dropdown", choices: ["Pending", "Approved", "Waived"], position: id, is_dimension: true,
  choice_resolutions: { Approved: "satisfied", Waived: "not_applicable" }, ...extra,
}) as unknown as CustomFieldDefinition;

const user = (id: number, name: string) => ({ id, username: name.toLowerCase().replace(" ", ""), display_name: name });
const plan = (field_id: number, extra: Record<string, unknown> = {}) => ({ field_id, owner: null, next_action: "", target_date: null, updated_at: "2026-11-21T10:00:00Z", ...extra });

function makeCard(values: Record<number, string>, plans: unknown[] = [], extra: Partial<Card> = {}) {
  return {
    id: 7, column: 1, swimlane: 1, version: 1, dimension_states: [],
    custom_field_values: Object.entries(values).map(([k, v]) => ({ field_definition: Number(k), value: v })),
    dimension_plans: plans, ...extra,
  } as unknown as Card;
}

const defs = [def(1, "Legal review"), def(2, "Security"), def(3, "Budget"), def(4, "Procurement")];
const board = {
  id: 3, custom_field_definitions: defs, columns: [{ id: 1, name: "Todo", position: 0 }],
  swimlanes: [{ id: 1, name: "APAC", not_applicable_field_ids: [] }],
  members: [
    { role: "member", user: user(1, "Marcus Hale") },
    { role: "member", user: user(2, "Priya Raman") },
    { role: "viewer", user: user(9, "Vera Viewer") },
  ],
} as unknown as BoardFull;

const act = (id: number, event_type: string, item_text: string, from_value: string, to_value: string, created_at: string) =>
  ({ id, event_type, item_text, from_value, to_value, created_at, actor: user(1, "Marcus Hale") }) as unknown as CardActivity;

const renderSection = (card: Card, extra: Partial<React.ComponentProps<typeof CardDimensionsSection>> = {}, b: BoardFull = board) =>
  render(<CardDimensionsSection board={b} card={card} canEdit userTimezone="UTC" onCardUpdated={vi.fn()} onSaveValue={vi.fn()} {...extra} />);

beforeEach(() => {
  getActivities.mockReset().mockResolvedValue([]);
  putPlan.mockReset();
  vi.useRealTimers();
});

describe("dimensionPanel derivations (#2617)", () => {
  const blocks = (card: Card, sw?: { not_applicable_field_ids: number[] }) => panel.buildDimensionBlocks(card, defs, sw, "2026-11-25");

  it("orders needs attention, open with target soonest first, open without, then done/not applicable", () => {
    const card = makeCard({ 3: "Approved", 4: "Waived" }, [plan(2, { target_date: "2026-12-30" }), plan(1, { target_date: "2026-11-20" })]);
    expect(panel.sortDimensionBlocks(blocks(card)).map((b) => b.def.name)).toEqual(["Legal review", "Security", "Budget", "Procurement"]);
  });

  it("counts readiness without not applicable and words the summary", () => {
    const card = makeCard({ 2: "Approved", 3: "Waived" }, [plan(1, { target_date: "2026-11-20" })]);
    const r = panel.readiness(blocks(card));
    expect(r).toEqual({ done: 1, total: 3, notApplicable: 1, attention: 1 });
    expect(panel.sectionSummary(r)).toBe("1 of 3 done · 1 needs attention · 1 not applicable");
    expect(panel.readinessLine({ ...r, attention: 2 })).toBe("1 of 3 done · 2 need attention");
  });

  it("lane not applicable wins: never needs attention, stored value kept", () => {
    const card = makeCard({ 1: "Pending" }, [plan(1, { target_date: "2026-11-20" })]);
    const b = blocks(card, { not_applicable_field_ids: [1] }).find((x) => x.def.id === 1)!;
    expect(b).toMatchObject({ state: "not_applicable", fromLane: true, needsAttention: false, value: "Pending" });
    expect(panel.collapsedSummary(b)).toBe("Plan kept: Unassigned · No next action · Target 11/20/2026");
  });

  it("opens needs-attention and open blocks by default; with many dimensions only the first needs-attention one", () => {
    const card = makeCard({ 3: "Approved" }, [plan(1, { target_date: "2026-11-20" })]);
    const sorted = panel.sortDimensionBlocks(blocks(card));
    expect([...panel.defaultOpenIds(sorted)].sort()).toEqual([1, 2, 4]);
    const many = Array.from({ length: 12 }, (_, i) => ({ ...sorted[i % 4], def: { ...sorted[i % 4].def, id: 100 + i } }));
    expect([...panel.defaultOpenIds(many)]).toEqual([100]);
  });

  it("collapsed summary always has three parts", () => {
    const b = blocks(makeCard({}, [plan(1, { owner: user(2, "Priya Raman"), next_action: "Send redline", target_date: "2026-12-04" })]))[0];
    expect(panel.collapsedSummary(b)).toBe("Owner Priya Raman · Send redline · Target 12/04/2026");
    expect(panel.collapsedSummary(blocks(makeCard({}))[1])).toBe("Unassigned · No next action · No target date");
  });

  it("counter shows from 160, reads limit reached at 200, announces at 160/190/200", () => {
    expect(panel.counterText(159)).toBeNull();
    expect(panel.counterText(172)).toEqual({ text: "172 / 200", atLimit: false });
    expect(panel.counterText(200)).toEqual({ text: "200 / 200, limit reached", atLimit: true });
    expect([159, 160, 175, 190, 200].filter((n) => panel.shouldAnnounceCounter(n))).toEqual([160, 190, 200]);
    // Announces on crossing a threshold, even when a paste jumps over the exact number.
    expect([0, 159, 160, 175, 189, 195, 200].map((n) => panel.counterAnnounceBand(n))).toEqual([0, 0, 160, 160, 160, 190, 200]);
  });

  it("readiness fact covers every case of the table", () => {
    expect(panel.readinessFact({ done: 2, total: 4, notApplicable: 0, attention: 1 })).toMatchObject({ text: "To finish: 2 of 4 done · 1 needs attention", tone: "warning" });
    expect(panel.readinessFact({ done: 2, total: 4, notApplicable: 0, attention: 0 })).toMatchObject({ text: "To finish: 2 of 4 done", tone: "neutral" });
    expect(panel.readinessFact({ done: 4, total: 4, notApplicable: 0, attention: 0 }).tone).toBe("success");
    expect(panel.readinessFact({ done: 0, total: 0, notApplicable: 2, attention: 0 })).toMatchObject({ text: "To finish: none applicable", tone: "quiet" });
    expect(panel.readinessFact(null, "loading")).toMatchObject({ text: "To finish", tone: "neutral" });
    expect(panel.readinessFact(null, "error").text).toBe("To finish: unavailable");
    expect(panel.readinessFact({ done: 2, total: 4, notApplicable: 0, attention: 1 }).label).toBe("To finish: 2 of 4 done, 1 needs attention. Jump to this section");
  });

  it("splits value history from plan edits", () => {
    const rows = [act(1, "custom_field_changed", "Security", "a", "b", "2026-11-01T00:00:00Z"), act(2, "dimension_owner_changed", "Security", "", "x", "2026-11-02T00:00:00Z"), act(3, "custom_field_changed", "Budget", "", "z", "2026-11-03T00:00:00Z")];
    expect(panel.valueChanges(rows, "Security").map((a) => a.id)).toEqual([1]);
    expect(panel.lastPlanEdit(rows, "Security")?.id).toBe(2);
    expect(panel.lastPlanEdit(rows, "Budget")).toBeNull();
    expect(panel.valueChangeText(rows[0])).toBe("a to b · Marcus Hale");
    expect(panel.valueChangeText({ ...rows[0], from_value: "", actor: null })).toBe("none to b · Someone");
    expect(panel.attentionLine(plan(1, { target_date: "2026-11-20" }) as never)).toBe("Needs attention: open and the target date, Nov 20, has passed");
  });
});

describe("readiness key fact (#2617)", () => {
  const input = (card: Card, b: BoardFull = board) => ({ card, board: b, userTimezone: "UTC", userDateFormat: "MM/DD/YYYY", now: new Date("2026-11-25T12:00:00Z") });
  it("is a warning fact with icon and words when something needs attention, and links to the section", () => {
    const f = buildKeyFacts(input(makeCard({ 2: "Approved" }, [plan(1, { target_date: "2026-11-20" })]))).find((x) => x.key === "readiness")!;
    expect(f).toMatchObject({ target: "dimensions", tone: "warning", icon: "warning", text: "To finish: 1 of 4 done · 1 needs attention" });
    expect(f.staticLabel).toBe("To finish: 1 of 4 done, 1 needs attention");
  });
  it("is success with a check when all are done, and absent on a board without dimensions", () => {
    const all = buildKeyFacts(input(makeCard({ 1: "Approved", 2: "Approved", 3: "Approved", 4: "Approved" }))).find((x) => x.key === "readiness")!;
    expect(all).toMatchObject({ tone: "success", icon: "check" });
    const none = { ...board, custom_field_definitions: [def(1, "Plain", { is_dimension: false })] } as BoardFull;
    expect(buildKeyFacts(input(makeCard({}), none)).some((x) => x.key === "readiness")).toBe(false);
  });
  it("is neutral with no glyph when nothing needs attention", () => {
    const f = buildKeyFacts(input(makeCard({ 1: "Approved" }))).find((x) => x.key === "readiness")!;
    expect(f.tone).toBeUndefined();
    expect(f.glyph).toBeUndefined();
  });
});

describe("CardDimensionsSection (#2617)", () => {
  it("renders nothing for a board without dimension fields", () => {
    const { container } = renderSection(makeCard({}), {}, { ...board, custom_field_definitions: [] } as BoardFull);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows summary, state chips, a Not set picker for no value, and the needs-attention line", async () => {
    renderSection(makeCard({ 2: "Approved" }, [plan(1, { target_date: "2020-01-01" })]));
    expect(screen.getByTestId("card-dimensions-summary")).toHaveTextContent("1 of 4 done · 1 needs attention");
    expect(screen.getByTestId("dimension-block-1")).toHaveAttribute("data-needs-attention", "true");
    expect(screen.getByText("Needs attention: open and the target date, Jan 1, has passed")).toBeInTheDocument();
    expect(screen.getByText("Needs attention: open and the target date, Jan 1, has passed").parentElement?.querySelector('[data-status-icon="warning"]')).not.toBeNull();
    expect(screen.getByText("Done")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Not set, Value of Legal review" })).toBeInTheDocument();
    expect(screen.getAllByText("Not set").length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.queryByText('Loading the "To finish" section')).not.toBeInTheDocument());
  });

  it("starts done blocks collapsed with a three-part summary and expands on click", () => {
    renderSection(makeCard({ 2: "Approved" }));
    const toggle = screen.getByRole("button", { name: "Security" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Unassigned · No next action · No target date")).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  it("saves only the next action on blur, then announces Saved", async () => {
    const updated = makeCard({}, [plan(1, { next_action: "Call counsel" })]);
    putPlan.mockResolvedValue(updated);
    const onCardUpdated = vi.fn();
    renderSection(makeCard({}, [plan(1, { owner: user(2, "Priya Raman"), target_date: "2026-12-04" })]), { onCardUpdated });
    const box = screen.getAllByLabelText("Next action")[0];
    fireEvent.change(box, { target: { value: "Call counsel" } });
    expect(putPlan).not.toHaveBeenCalled();
    fireEvent.blur(box);
    await waitFor(() => expect(putPlan).toHaveBeenCalledWith(3, 7, 1, { next_action: "Call counsel" }));
    await waitFor(() => expect(onCardUpdated).toHaveBeenCalledWith(updated));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
  });

  it("Escape in an unsaved Next action keeps the draft and the sheet; otherwise it closes the sheet (#2826)", () => {
    const closeSheet = vi.fn();
    renderHook(() => useEscapeStack(() => { closeSheet(); }, 30));
    renderSection(makeCard({}));
    const box = screen.getAllByLabelText("Next action")[0] as HTMLTextAreaElement;
    box.focus();
    fireEvent.change(box, { target: { value: "Draft text" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(closeSheet).not.toHaveBeenCalled();
    expect(box.value).toBe("Draft text");
    fireEvent.change(box, { target: { value: "" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(closeSheet).toHaveBeenCalledTimes(1);
    // Focus elsewhere: the draft no longer holds the key.
    fireEvent.change(box, { target: { value: "Draft text" } });
    putPlan.mockReturnValue(new Promise(() => {}));
    box.blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(closeSheet).toHaveBeenCalledTimes(2);
  });

  it("does not save an unchanged field on blur", () => {
    renderSection(makeCard({}));
    const box = screen.getAllByLabelText("Next action")[0];
    fireEvent.blur(box);
    expect(putPlan).not.toHaveBeenCalled();
  });

  it("keeps the draft and offers Retry when a text save fails", async () => {
    putPlan.mockRejectedValueOnce(new Error("boom"));
    renderSection(makeCard({}));
    const box = screen.getAllByLabelText("Next action")[0] as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Draft text" } });
    fireEvent.blur(box);
    await waitFor(() => expect(filledAlert()).toHaveTextContent("Couldn't save. Your text is kept here."));
    expect(box.value).toBe("Draft text");
    putPlan.mockResolvedValueOnce(makeCard({}, [plan(1, { next_action: "Draft text" })]));
    fetchCard.mockResolvedValueOnce(makeCard({}));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(putPlan).toHaveBeenCalledTimes(2));
    await waitFor(() => expect((filledAlerts()[0] ?? null)).not.toBeInTheDocument());
  });

  it("owner picker leaves out a deactivated member, unless they are the owner", () => {
    const withGone = {
      ...board,
      members: [{ role: "member", user: user(1, "Marcus Hale") }, { role: "member", is_active: false, user: user(2, "Priya Raman") }],
    } as unknown as BoardFull;
    const { unmount } = renderSection(makeCard({}, [plan(1)]), {}, withGone);
    expect(optionTexts(screen.getAllByLabelText(/, Owner$/)[0])).toEqual(["Unassigned", "Marcus Hale"]);
    unmount();
    renderSection(makeCard({}, [plan(1, { owner: user(2, "Priya Raman") })]), {}, withGone);
    expect(optionTexts(screen.getAllByLabelText(/, Owner$/)[0])).toEqual(["Unassigned", "Priya Raman", "Marcus Hale"]);
  });

  it("owner picker offers Unassigned and assignable members only, saves on change, and reverts with a message on failure", async () => {
    putPlan.mockRejectedValueOnce(new Error("boom"));
    renderSection(makeCard({}, [plan(1, { owner: user(1, "Marcus Hale") })]));
    const select = screen.getAllByLabelText(/, Owner$/)[0];
    expect(optionTexts(select)).toEqual(["Unassigned", "Marcus Hale", "Priya Raman"]);
    pickOption(select, "Priya Raman");
    await waitFor(() => expect(filledAlert()).toHaveTextContent("Couldn't change owner to Priya Raman, so it is back to Marcus Hale."));
    expect(select).toHaveTextContent("Marcus Hale");
  });

  it("saves a cleared target date as null", async () => {
    putPlan.mockResolvedValue(makeCard({}));
    renderSection(makeCard({}, [plan(1, { target_date: "2026-12-04" })]));
    const date = screen.getAllByLabelText("Target date (optional)")[0];
    fireEvent.change(date, { target: { value: "" } });
    fireEvent.blur(date);
    await waitFor(() => expect(putPlan).toHaveBeenCalledWith(3, 7, 1, { target_date: null }));
  });

  it("counter appears from 160 characters and states the limit", () => {
    renderSection(makeCard({}));
    const box = screen.getAllByLabelText("Next action")[0];
    fireEvent.change(box, { target: { value: "x".repeat(159) } });
    expect(screen.queryByTestId("dimension-counter-1")).not.toBeInTheDocument();
    fireEvent.change(box, { target: { value: "x".repeat(200) } });
    expect(screen.getByTestId("dimension-counter-1")).toHaveTextContent("200 / 200, limit reached");
    expect(box).toHaveAttribute("aria-describedby", screen.getByTestId("dimension-counter-1").id);
  });

  it("viewers get read-only text: no inputs, no value picker, no Saved", () => {
    renderSection(makeCard({ 1: "Pending" }, [plan(1, { owner: user(2, "Priya Raman"), next_action: "Chase", target_date: "2020-01-01" })]), { canEdit: false });
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.getByText("Priya Raman")).toBeInTheDocument();
    expect(screen.getByText("Jan 1, passed")).toBeInTheDocument();
    expect(screen.getByText("Chase")).toBeInTheDocument();
  });

  it("shows Plan updated by, Last value change, and Value history capped at 5 with the History link", async () => {
    const rows = [
      act(20, "dimension_owner_changed", "Legal review", "", "priya", "2026-11-21T09:00:00Z"),
      ...Array.from({ length: 7 }, (_, i) => act(i + 1, "custom_field_changed", "Legal review", `S${i}`, `S${i + 1}`, `2026-11-0${i + 1}T09:00:00Z`)),
    ];
    getActivities.mockResolvedValue(rows);
    const onOpenHistory = vi.fn();
    renderSection(makeCard({ 1: "Pending" }), { onOpenHistory });
    expect(await screen.findByText("Plan updated by Marcus Hale, 11/21/2026")).toBeInTheDocument();
    // The full entry, as the design words it ("Draft sent to Redlines with customer · Marcus Hale, Nov 14").
    expect(screen.getByText("Last value change S6 to S7 · Marcus Hale, 11/07/2026")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Value history (7)" }));
    expect(screen.getByText("S6 to S7 · Marcus Hale")).toBeInTheDocument();
    expect(screen.queryByText("S1 to S2 · Marcus Hale")).not.toBeInTheDocument();
    expect(screen.getByText(/Showing the 5 most recent of 7 value changes/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "See all in History" }));
    expect(onOpenHistory).toHaveBeenCalled();
  });

  it("reads 'none yet' with no history and no Value history disclosure", async () => {
    renderSection(makeCard({}));
    expect(await screen.findAllByText("Last value change: none yet")).not.toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Value history/ })).not.toBeInTheDocument();
  });

  it("shows a loading status then, on error, a Retry that refetches", async () => {
    getActivities.mockRejectedValueOnce(new Error("x"));
    renderSection(makeCard({}));
    expect(screen.getByText('Loading the "To finish" section')).toBeInTheDocument();
    expect(await screen.findByText('The "To finish" section didn\'t load.')).toBeInTheDocument();
    screen.getByRole("button", { name: "Retry" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    // The Retry line unmounts while the read runs: focus is on the section heading, not <body>.
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "To finish" }));
    await waitFor(() => expect(getActivities).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('The "To finish" section didn\'t load.')).not.toBeInTheDocument());
  });

  it("moves focus off the history Retry when a reconnect re-reads", async () => {
    getActivities.mockRejectedValueOnce(new Error("x"));
    renderSection(makeCard({}));
    (await screen.findByRole("button", { name: "Retry" })).focus();
    reactAct(() => { window.dispatchEvent(new Event("online")); });
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "To finish" }));
    await waitFor(() => expect(screen.queryByText('The "To finish" section didn\'t load.')).not.toBeInTheDocument());
  });

  it("shows the lane override note and the 'Not applicable in <lane>' chip", () => {
    const b = { ...board, swimlanes: [{ id: 1, name: "APAC", not_applicable_field_ids: [1] }] } as unknown as BoardFull;
    renderSection(makeCard({ 1: "Pending" }, [plan(1, { target_date: "2020-01-01" })]), {}, b);
    expect(screen.getByTestId("dimension-chip-1")).toHaveTextContent("Not applicable in APAC");
    expect(screen.getByTestId("dimension-block-1")).not.toHaveAttribute("data-needs-attention");
    fireEvent.click(screen.getByRole("button", { name: "Legal review" }));
    expect(screen.getByText(/The APAC swimlane marks this not applicable, so its value can't be changed here\. This card's own value, Pending, is kept/)).toBeInTheDocument();
  });

  it("folds done and not applicable blocks behind one button at 12 dimensions", () => {
    const many = Array.from({ length: 12 }, (_, i) => def(i + 1, `Dim ${i + 1}`));
    const b = { ...board, custom_field_definitions: many } as BoardFull;
    const values = Object.fromEntries(many.slice(0, 5).map((d) => [d.id, "Approved"]).concat([[6, "Waived"]]));
    renderSection(makeCard(values), {}, b);
    expect(screen.queryByTestId("dimension-block-1")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show 5 done and 1 not applicable" }));
    expect(screen.getByTestId("dimension-block-1")).toBeInTheDocument();
  });

  it("uses 'done' and never 'satisfied' in its copy", () => {
    const { container } = renderSection(makeCard({ 1: "Approved" }));
    expect(container.textContent?.toLowerCase()).not.toContain("satisfied");
  });
});

describe("hover peek Dimensions row (#2617)", () => {
  const peek = (card: Card, laneIds?: number[], definitions: CustomFieldDefinition[] = defs) =>
    render(
      <CardPeekPopover
        card={{ ...card, title: "T", labels: [], assignee: null, due_date: null, priority: "medium", updated_at: "2026-11-01T00:00:00Z", created_at: "2026-11-01T00:00:00Z" } as unknown as Card}
        anchorRect={new DOMRect(10, 10, 100, 50)}
        onMouseEnter={vi.fn()}
        onMouseLeave={vi.fn()}
        customFieldDefinitions={definitions}
        userTimezone="UTC"
        laneNotApplicableIds={laneIds}
      />,
    );

  it("names the count, at most two attention lines with owner, and 'and N more open'", () => {
    const plans = [
      plan(1, { target_date: "2020-01-01", owner: user(1, "Marcus Hale") }),
      plan(2, { target_date: "2020-02-01" }),
      plan(3, { target_date: "2020-03-01" }),
    ];
    peek(makeCard({ 4: "Approved" }, plans));
    const row = screen.getByTestId("card-peek-dimensions");
    expect(row).toHaveTextContent("1 of 4 done · 3 need attention");
    expect(row).toHaveTextContent("Legal review: open, target Jan 1 passed, Marcus Hale");
    expect(row).toHaveTextContent("Security: open, target Feb 1 passed, Unassigned");
    expect(row).not.toHaveTextContent("Budget: open");
    expect(row).toHaveTextContent("and 1 more open");
  });

  it("is absent on a board with no dimensions, and the lane rule keeps a track off the attention lines", () => {
    peek(makeCard({}), undefined, [def(1, "Plain", { is_dimension: false })]);
    expect(screen.queryByTestId("card-peek-dimensions")).not.toBeInTheDocument();
  });

  it("applies the swimlane not-applicable rule", () => {
    peek(makeCard({}, [plan(1, { target_date: "2020-01-01" })]), [1]);
    expect(screen.getByTestId("card-peek-dimensions")).toHaveTextContent("0 of 3 done");
    expect(screen.getByTestId("card-peek-dimensions")).not.toHaveTextContent("Legal review");
  });

  it("peekDimensions is null without dimensions and 'not applicable' when all are", () => {
    expect(panel.peekDimensions(makeCard({}), [], undefined, "2026-11-25")).toBeNull();
    expect(panel.peekDimensions(makeCard({}), defs, [1, 2, 3, 4], "2026-11-25")?.summary).toBe("none applicable");
  });
});

describe("a refused plan save (#3089)", () => {
  const refusal = (data: Record<string, string>) => ({ response: { status: 403, data } });
  const typeAndLeave = () => {
    const box = screen.getAllByLabelText("Next action")[0] as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "Draft text" } });
    fireEvent.blur(box);
    return box;
  };

  it("says it is not allowed, keeps the text, and never retries", async () => {
    fetchCard.mockReset();
    putPlan.mockRejectedValueOnce(refusal({ detail: "You can only edit cards you created." }));
    renderSection(makeCard({}, [plan(1, { owner: user(1, "Marcus Hale") })]));
    const box = typeAndLeave();
    await waitFor(() => expect(filledAlert()).toHaveTextContent("Only the card's creator or an admin can edit this."));
    expect(box.value).toBe("Draft text");
    expect(box.readOnly).toBe(true);
    expect(screen.getAllByLabelText(/, Owner$/)[0]).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    fireEvent(window, new Event("online"));
    fireEvent.blur(box);
    expect(putPlan).toHaveBeenCalledTimes(1);
    expect(fetchCard).not.toHaveBeenCalled();
  });

  it("keeps Retry for a 403 from another fence, which carries a code", async () => {
    putPlan.mockRejectedValueOnce(refusal({ code: "demo_read_only", detail: "Demo" }));
    renderSection(makeCard({}));
    typeAndLeave();
    expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
  });
});

describe('Not set in the "To finish" section (#2974)', () => {
  it("marks a check with no value and no swimlane rule, and keeps it open", () => {
    const defs = [
      { id: 1, name: "Legal", is_dimension: true, position: 0, choice_resolutions: {} },
      { id: 2, name: "Security", is_dimension: true, position: 1, choice_resolutions: {} },
    ] as never;
    const blocks = panel.buildDimensionBlocks({ custom_field_values: [], dimension_plans: [] } as never, defs, { not_applicable_field_ids: [2] }, "2026-12-23");
    expect(blocks.map((b) => [b.state, !!b.notSet])).toEqual([["open", true], ["not_applicable", false]]);
  });
});

it('the "To finish" heading links the checks help topic (#3494)', () => {
  renderSection(makeCard({}));
  expect(screen.getByRole("link", { name: "Learn more about how checks work, opens docs" })).toBeInTheDocument();
});
