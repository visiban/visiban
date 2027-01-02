import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import RelationsView from "../components/Board/RelationsView";
import { relationCardStatus } from "../components/Board/relationsText";
import * as boardsApi from "../api/boards";
import type { BoardRelation, BoardRelations, Card, Column } from "../types";
import { filledAlert, filledAlerts } from "./findAlert";

// #1387: Relations view, the map and the list, its states, announcements and focus.

const COLUMNS = [{ id: 10, name: "To do" }, { id: 11, name: "Doing" }] as Column[];
const card = (id: number, title: string, extra: Partial<Card> = {}) =>
  ({ id, title, column: 10, blocker_count: 0, blocked_at: null, blocked_until: null, ...extra }) as Card;
const CARDS = [card(1, "SSO rollout", { column: 11 }), card(2, "Usage export", { blocker_count: 1 }), card(3, "Pricing page"), card(4, "Launch note")];
const blocks = (id: number, from_card: number, to_card: number): BoardRelation => ({ id, relation_type: "blocks", from_card, to_card });
const relates = (id: number, from_card: number, to_card: number): BoardRelation => ({ id, relation_type: "relates_to", from_card, to_card });
const page = (results: BoardRelation[], extra: Partial<BoardRelations> = {}): BoardRelations => ({ results, total: results.length, truncated: false, ...extra });
const BASIC = [blocks(1, 1, 2), relates(2, 1, 3)];
const LOOP = [blocks(1, 1, 2), blocks(2, 2, 3), blocks(3, 3, 1), relates(4, 3, 4)];

const read = vi.spyOn(boardsApi, "getBoardRelations");
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
// The read lands, then the announcer's own short delay passes.
const flush = async () => { await wait(1); await wait(60); };
const said = () => screen.getByTestId("relations-announcement").textContent;
const node = (name: RegExp) => screen.getByRole("button", { name });

type ViewProps = React.ComponentProps<typeof RelationsView>;
function setup(props: Partial<ViewProps> = {}) {
  const base: ViewProps = {
    board: { id: 5, cards: CARDS, columns: COLUMNS }, canAddRelations: true, matchIds: null, onClearFilters: vi.fn(), ignoredNote: null, refreshKey: 0, focusRequest: null, phone: false,
    onOpenCard: vi.fn(), onBackToCards: vi.fn(), ...props,
  };
  const ui = (p: ViewProps) => <div data-board-mode-region role="region" aria-label="Board" tabIndex={-1}><RelationsView {...p} /></div>;
  const view = render(ui(base));
  let key = 0;
  return {
    ...base,
    unmount: view.unmount,
    update: (next: Partial<ViewProps>) => view.rerender(ui(Object.assign(base, next))),
    refresh: async (next: BoardRelation[]) => {
      read.mockResolvedValue(page(next));
      view.rerender(ui(Object.assign(base, { refreshKey: ++key })));
      await flush();
    },
  };
}

beforeEach(() => { vi.useFakeTimers(); read.mockReset().mockResolvedValue(page(BASIC)); });
afterEach(() => { vi.useRealTimers(); });

describe("the map", () => {
  it("draws every relation, and tells the two types apart by dash and arrowhead", async () => {
    setup();
    await flush();
    expect(screen.getByTestId("relations-count")).toHaveTextContent("2 relations between 3 cards");
    const edges = [...document.querySelectorAll("[data-relation-edge]")];
    expect(edges.map((e) => e.getAttribute("data-relation-type")).sort()).toEqual(["blocks", "relates_to"]);
    const [b, r] = ["blocks", "relates_to"].map((t) => document.querySelector(`[data-relation-type="${t}"]`)!);
    expect(b.querySelector("[data-relation-arrow]")).not.toBeNull();
    expect(b.querySelector("path")).not.toHaveAttribute("stroke-dasharray");
    expect(r.querySelector("[data-relation-arrow]")).toBeNull();
    expect(r.querySelector("path")).toHaveAttribute("stroke-dasharray", "6 4");
    const key = screen.getByRole("list", { name: "Key" });
    expect(within(key).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Blocks: points to the blocked card", "Relates to"]);
    expect(screen.queryByText("Loop")).toBeNull();
  });

  it("names a card by its visible text and describes its relations", async () => {
    setup();
    await flush();
    const blocked = screen.getByRole("button", { name: "Usage export To do Blocked" });
    expect(blocked).toHaveAccessibleDescription("Blocked by SSO rollout.");
    expect(node(/SSO/)).toHaveAccessibleDescription("Blocks Usage export. Relates to Pricing page.");
    expect(screen.getByRole("group", { name: "Relations map" })).toHaveAccessibleDescription("Use the arrow keys to move between cards. Press Enter to open one.");
  });

  it("shortens a long list of names", async () => {
    const many = Array.from({ length: 7 }, (_, i) => card(20 + i, `Task ${i + 1}`));
    read.mockResolvedValue(page(many.map((c, i) => blocks(i + 1, 1, c.id))));
    setup({ board: { id: 5, cards: [CARDS[0], ...many], columns: COLUMNS } });
    await flush();
    expect(node(/SSO/)).toHaveAccessibleDescription("Blocks Task 1, Task 2, Task 3, Task 4, Task 5 and 2 more.");
  });

  it("marks a loop on its cards, lines and key, and nowhere else", async () => {
    read.mockResolvedValue(page(LOOP));
    setup();
    await flush();
    expect(screen.getAllByText("Loop")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Pricing page To do Loop" })).toHaveAccessibleDescription(/Part of a loop\.$/);
    expect(node(/Launch note/)).toHaveAccessibleName("Launch note To do");
    expect(screen.getByTestId("relations-key")).toHaveTextContent("Loop: these cards block each other in a circle");
    expect(document.querySelector('[data-relation-edge="1"] path')).toHaveAttribute("stroke-width", "3");
    expect(document.querySelector('[data-relation-edge="4"] path')).toHaveAttribute("stroke-width", "1.5");
  });

  it("opens the clicked card", async () => {
    const { onOpenCard } = setup();
    await flush();
    fireEvent.click(node(/Usage export/));
    expect(onOpenCard).toHaveBeenCalledWith(2);
  });

  it("leaves out a relation whose card is not on the board", async () => {
    read.mockResolvedValue(page([...BASIC, blocks(9, 1, 999)]));
    setup();
    await flush();
    expect(screen.getByTestId("relations-count")).toHaveTextContent("2 relations between 3 cards");
    expect(document.querySelectorAll("[data-relation-edge]")).toHaveLength(2);
  });

  it("is one Tab stop, moved by the arrow keys, Home and End", async () => {
    setup();
    await flush();
    const stops = () => [...document.querySelectorAll('[data-relation-card][tabindex="0"]')];
    expect(stops()).toEqual([node(/SSO/)]);
    act(() => node(/SSO/).focus());
    const press = (key: string, init = {}) => fireEvent.keyDown(document.activeElement!, { key, ...init });
    press("ArrowRight");
    expect(node(/Usage export/)).toHaveFocus();
    expect(stops()).toEqual([node(/Usage export/)]);
    press("ArrowDown");
    expect(node(/Pricing/)).toHaveFocus();
    press("Home");
    expect(node(/SSO/)).toHaveFocus();
    press("End");
    expect(node(/Pricing/)).toHaveFocus();
    // Handled even at an edge, so the page does not scroll; browser combinations stay the browser's.
    expect(press("ArrowRight")).toBe(false);
    expect(press("ArrowLeft", { altKey: true })).toBe(true);
    expect(press("PageDown")).toBe(true);
    expect(node(/Pricing/)).toHaveFocus();
  });

  it("strengthens the active card's lines and neighbors, a mouse over focus, and dims nothing", async () => {
    read.mockResolvedValue(page(LOOP));
    setup();
    await flush();
    const line = (id: number) => document.querySelector(`[data-relation-edge="${id}"] path`)!;
    act(() => node(/Launch/).focus());
    expect(line(4)).toHaveClass("stroke-fg");
    expect(line(4)).toHaveAttribute("stroke-width", "2.5");
    expect(line(1)).toHaveClass("stroke-line-boundary");
    expect(node(/Pricing/)).toHaveClass("ring-fg-secondary");
    fireEvent.pointerOver(node(/SSO/), { pointerType: "touch" });
    expect(line(4)).toHaveClass("stroke-fg");
    fireEvent.pointerOver(node(/SSO/), { pointerType: "mouse" });
    expect(line(1)).toHaveClass("stroke-fg");
    expect(line(4)).toHaveClass("stroke-line-boundary");
    expect(node(/SSO/)).toHaveClass("ring-fg-secondary");
    fireEvent.pointerLeave(screen.getByRole("group", { name: "Relations map" }));
    expect(line(4)).toHaveClass("stroke-fg");
  });

  it("offers a clipped title in full on focus, and nothing for one that fits", async () => {
    const tall = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return this.textContent === "Usage export" ? 80 : 0; });
    setup();
    await flush();
    act(() => node(/SSO/).focus());
    await wait(400);
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => node(/Usage export/).focus());
    await wait(400);
    expect(screen.getByRole("tooltip")).toHaveTextContent(/^Usage export$/);
    tall.mockRestore();
  });
});

describe("Blocked and Waiting", () => {
  it.each([
    ["a relation", { blocker_count: 1 }, "Blocked"],
    ["a relation and a wait date", { blocker_count: 1, blocked_at: "2026-01-01T00:00:00Z", blocked_until: "2999-01-01" }, "Blocked"],
    ["a wait date alone", { blocked_at: "2026-01-01T00:00:00Z", blocked_until: "2999-01-01" }, "Waiting"],
    ["a manual block", { blocked_at: "2026-01-01T00:00:00Z" }, "Blocked"],
    ["nothing", {}, null],
  ])("%s", (_name, extra, expected) => {
    expect(relationCardStatus(card(1, "A", extra))).toBe(expected);
  });

  it("writes Waiting on the card", async () => {
    setup({ board: { id: 5, cards: [CARDS[0], card(2, "Usage export", { blocked_at: "2026-01-01T00:00:00Z", blocked_until: "2999-01-01" }), CARDS[2]], columns: COLUMNS } });
    await flush();
    expect(node(/Usage export/)).toHaveAccessibleName("Usage export To do Waiting");
  });
});

describe("the list", () => {
  it("lists each relation under both cards, grouped, and opens the card pressed", async () => {
    const { onOpenCard } = setup();
    await flush();
    const group = screen.getByRole("group", { name: "Show relations as" });
    expect(within(group).getByRole("button", { name: "Map" })).toHaveAttribute("aria-pressed", "true");
    const toList = within(group).getByRole("button", { name: "List" });
    act(() => toList.focus());
    fireEvent.click(toList);
    expect(toList).toHaveFocus();
    expect(toList).toHaveAttribute("aria-pressed", "true");
    expect(within(group).getAllByTestId("active-mark")).toHaveLength(1);
    expect(screen.queryByTestId("relations-scroll")).toBeNull();
    expect(screen.queryByTestId("relations-key")).toBeNull();
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent!.trim())).toEqual(["SSO rollout Doing", "Usage export To do Blocked", "Pricing page To do"]);
    expect(within(screen.getByRole("list", { name: "Blocked by" })).getByRole("button")).toHaveAccessibleName("SSO rollout Doing");
    expect(within(screen.getByRole("list", { name: "Blocks" })).getByRole("button")).toHaveAccessibleName("Usage export To do");
    expect(screen.getAllByRole("list", { name: "Relates to" })).toHaveLength(2);
    fireEvent.click(within(screen.getByRole("list", { name: "Blocks" })).getByRole("button"));
    expect(onOpenCard).toHaveBeenLastCalledWith(2);
    fireEvent.click(within(screen.getByRole("heading", { name: /Pricing/ })).getByRole("button"));
    expect(onOpenCard).toHaveBeenLastCalledWith(3);
  });

  it("is the only form on a phone, and its key names only the loop", async () => {
    read.mockResolvedValue(page(LOOP));
    setup({ phone: true });
    await flush();
    expect(screen.getByTestId("relations-list")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Show relations as" })).toBeNull();
    expect(within(screen.getByTestId("relations-key")).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Loop: these cards block each other in a circle"]);
  });
});

describe("states", () => {
  it("loads, then announces the count and the filters it ignores", async () => {
    const note = "Filters not applied in Relations view: priority. They apply again in Cards view.";
    let land!: (v: BoardRelations) => void;
    read.mockReturnValue(new Promise((r) => { land = r; }));
    setup({ ignoredNote: note });
    expect(screen.getByText("Loading relations…")).toBeInTheDocument();
    await flush();
    expect(said()).toBe("Loading relations");
    land(page(BASIC));
    await flush();
    expect(screen.queryByText("Loading relations…")).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent(note);
    expect(said()).toBe(`2 relations between 3 cards. ${note}`);
    await wait(3100);
    expect(said()).toBe("");
  });

  it.each([
    [true, /^Open a card\. On its Card tab, press Related card/],
    [false, /^Members and admins can link cards/],
  ])("is empty, not an error, with no relations (can add: %s)", async (canAddRelations, text) => {
    read.mockResolvedValue(page([]));
    const { onBackToCards } = setup({ canAddRelations });
    await flush();
    const empty = screen.getByTestId("relations-empty");
    expect(within(empty).getByText("No relations on this board")).toBeInTheDocument();
    expect(within(empty).getByText(text)).toBeInTheDocument();
    expect((filledAlerts()[0] ?? null)).toBeNull();
    expect(said()).toBe("No relations on this board.");
    expect(screen.queryByTestId("relations-count")).toBeNull();
    fireEvent.click(within(empty).getByRole("button", { name: "Back to Cards view" }));
    expect(onBackToCards).toHaveBeenCalled();
  });

  it("offers Retry when the first read fails, and moves focus into the view when it works", async () => {
    read.mockRejectedValue(new Error("nope"));
    const { onBackToCards } = setup();
    await flush();
    expect(filledAlert()).toHaveTextContent("Couldn't load relations");
    fireEvent.click(screen.getByRole("button", { name: "Back to Cards view" }));
    expect(onBackToCards).toHaveBeenCalled();
    let land!: (v: BoardRelations) => void;
    read.mockReturnValue(new Promise((r) => { land = r; }));
    const retry = screen.getByRole("button", { name: "Retry" });
    act(() => retry.focus());
    fireEvent.click(retry);
    expect(retry).toHaveTextContent("Retrying…");
    expect(retry).toHaveAttribute("aria-disabled", "true");
    const calls = read.mock.calls.length;
    fireEvent.click(retry);
    await flush();
    expect(read).toHaveBeenCalledTimes(calls);
    land(page(BASIC));
    await flush();
    expect((filledAlerts()[0] ?? null)).toBeNull();
    expect(screen.getByRole("region", { name: "Board" })).toHaveFocus();
  });

  it("keeps the map when a refresh fails, until a later read works", async () => {
    const view = setup();
    await flush();
    read.mockRejectedValue(new Error("nope"));
    view.update({ refreshKey: 1 });
    await flush();
    expect(filledAlert()).toHaveTextContent("Couldn't refresh relations. This may be out of date.");
    expect(node(/Usage export/)).toBeInTheDocument();
    read.mockResolvedValue(page(BASIC));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect((filledAlerts()[0] ?? null)).toBeNull();
  });

  it("says so when some relations were left out, in each form", async () => {
    read.mockResolvedValue(page(BASIC, { total: 812, truncated: true }));
    setup();
    await flush();
    expect(screen.queryByTestId("relations-count")).toBeNull();
    expect(screen.getByTestId("relations-truncated")).toHaveTextContent("Showing 2 of 812 relations: Blocks first, then the newest. The left-to-right order and some loops may be incomplete.");
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    expect(screen.getByTestId("relations-truncated")).toHaveTextContent(/Some loops may not be marked\.$/);
  });

  it("lets a slow read land, then reads once more for the changes that came meanwhile", async () => {
    let land: (p: BoardRelations) => void = () => {};
    read.mockReturnValueOnce(new Promise((resolve) => { land = resolve; }));
    const view = setup();
    view.update({ refreshKey: 1 });
    view.update({ refreshKey: 2 });
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0][1]!.aborted).toBe(false);
    await act(async () => land(page(BASIC)));
    await flush();
    expect(node(/Usage export/)).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("stops the read in flight when the view closes", () => {
    read.mockReturnValue(new Promise(() => {}));
    const view = setup();
    view.unmount();
    expect(read.mock.calls[0][1]!.aborted).toBe(true);
  });

  it("keeps the map's Tab stop through List and back", async () => {
    setup();
    await flush();
    act(() => node(/Pricing/).focus());
    fireEvent.click(screen.getByRole("button", { name: "List" }));
    fireEvent.click(screen.getByRole("button", { name: "Map" }));
    expect(node(/Pricing/)).toHaveAttribute("tabindex", "0");
  });
});

describe("filters (#3550)", () => {
  // SSO rollout blocks Usage export, which blocks Pricing page; Launch note relates to Extra.
  const MORE = [...CARDS, card(5, "Extra")];
  const CHAIN = [blocks(1, 1, 2), blocks(2, 2, 3), relates(3, 4, 5)];
  const board = { id: 5, cards: MORE, columns: COLUMNS };
  beforeEach(() => { read.mockResolvedValue(page(CHAIN)); });

  it("keeps a chain whole through a card that does not match, and marks that card in words", async () => {
    setup({ board, matchIds: new Set([1, 3]) });
    await flush();
    expect([...document.querySelectorAll("[data-relation-edge]")].map((e) => e.getAttribute("data-relation-edge")).sort()).toEqual(["1", "2"]);
    const marked = screen.getByRole("button", { name: "Usage export To do Blocked Doesn't match filters" });
    expect(marked).toHaveAccessibleDescription("Blocked by SSO rollout. Blocks Pricing page. Doesn't match filters.");
    expect(marked).toHaveClass("bg-sunken");
    expect(marked.className).not.toMatch(/opacity/);
    expect(node(/SSO/)).toHaveAccessibleName("SSO rollout Doing");
    expect(node(/SSO/)).toHaveAccessibleDescription("Blocks Usage export.");
    expect(screen.queryByText("Launch note")).toBeNull();
  });

  it("says how many cards match, on screen and aloud", async () => {
    const view = setup({ board, matchIds: new Set([1, 3]) });
    await flush();
    expect(screen.getByTestId("relations-count")).toHaveTextContent("2 relations between 3 cards");
    expect(screen.getByTestId("relations-matched")).toHaveTextContent("2 of 5 related cards match filters");
    expect(said()).toBe("2 relations between 3 cards. 2 of 5 related cards match filters.");
    view.update({ matchIds: new Set([4]) });
    await flush();
    expect(said()).toBe("Now 1 relation between 2 cards. 1 of 5 related cards matches filters.");
    view.update({ matchIds: null });
    expect(screen.queryByTestId("relations-matched")).toBeNull();
    expect(screen.getByTestId("relations-count")).toHaveTextContent("3 relations between 5 cards");
    expect(screen.queryByText("Doesn't match filters")).toBeNull();
  });

  it("marks the card in the list, in its own block and under its neighbors", async () => {
    setup({ board, phone: true, matchIds: new Set([1, 3]) });
    await flush();
    expect(screen.getByRole("heading", { name: "Usage export To do Blocked Doesn't match filters" })).toBeInTheDocument();
    expect(within(screen.getAllByRole("list", { name: "Blocks" })[0]).getByRole("button")).toHaveAccessibleName("Usage export To do Doesn't match filters");
    expect(screen.getAllByText("Doesn't match filters")).toHaveLength(3);
    expect(screen.queryByText("Launch note")).toBeNull();
  });

  it("has its own empty state when nothing matches, with a way to clear", async () => {
    const view = setup({ board, matchIds: new Set([404]) });
    await flush();
    const none = screen.getByTestId("relations-no-match");
    expect(none).toHaveTextContent("No related cards match your filters");
    expect(screen.queryByTestId("relations-empty")).toBeNull();
    expect(screen.queryByTestId("relations-count")).toBeNull();
    expect(said()).toBe("No related cards match your filters.");
    fireEvent.click(within(none).getByRole("button", { name: "Clear filters" }));
    expect(view.onClearFilters).toHaveBeenCalledOnce();
  });

  it("keeps saying a board has no relations, whatever the filters", async () => {
    read.mockResolvedValue(page([]));
    setup({ board, matchIds: new Set([1]) });
    await flush();
    expect(screen.getByTestId("relations-empty")).toHaveTextContent("No relations on this board");
  });

  it("past the limit, says the filters cover only the relations it has", async () => {
    read.mockResolvedValue(page(CHAIN, { total: 812, truncated: true }));
    const view = setup({ board, matchIds: new Set([4]) });
    await flush();
    const covers = "Filters cover only 3 of 812 relations: Blocks first, then the newest.";
    const order = " The left-to-right order and some loops may be incomplete.";
    expect(screen.getByTestId("relations-truncated")).toHaveTextContent(covers);
    expect(screen.getByTestId("relations-count")).toHaveTextContent("1 relation between 2 cards");
    expect(said()).toBe(`1 relation between 2 cards. 1 of 5 related cards matches filters. ${covers}${order}`);
    // Nothing is drawn, so nothing is said about its order; and the sentence is not read out again.
    view.update({ matchIds: new Set() });
    await flush();
    expect(screen.getByTestId("relations-no-match")).toHaveTextContent(`match your filters${covers}Clear filters`);
    expect(said()).toBe("No related cards match your filters.");
  });

  it("past the limit, says so aloud when filters come on later", async () => {
    read.mockResolvedValue(page(CHAIN, { total: 812, truncated: true }));
    const view = setup({ board });
    await flush();
    view.update({ matchIds: new Set([4]) });
    await flush();
    expect(said()).toMatch(/^Now 1 relation between 2 cards\. 1 of 5 related cards matches filters\. Filters cover only 3 of 812 relations:/);
  });
});

describe("the card a link asks for (#3551)", () => {
  const region = () => screen.getByRole("region", { name: "Board" });

  it.each([false, true])("takes focus once the relations are in, and only once (phone: %s)", async (phone) => {
    let land!: (v: BoardRelations) => void;
    read.mockReturnValue(new Promise((r) => { land = r; }));
    const view = setup({ phone, focusRequest: { cardId: 3, nonce: 1 } });
    await flush();
    expect(document.body).toHaveFocus();
    land(page(BASIC));
    await flush();
    expect(document.activeElement).toHaveAttribute("data-relation-card", "3");
    act(() => (document.activeElement as HTMLElement).blur());
    await view.refresh([...BASIC, relates(7, 3, 4)]);
    expect(document.body).toHaveFocus();
    view.update({ focusRequest: { cardId: 3, nonce: 2 } });
    expect(document.activeElement).toHaveAttribute("data-relation-card", "3");
  });

  it("does not pull focus back from where the person went meanwhile", async () => {
    let land!: (v: BoardRelations) => void;
    read.mockReturnValue(new Promise((r) => { land = r; }));
    setup({ focusRequest: { cardId: 3, nonce: 1 } });
    const other = document.body.appendChild(document.createElement("button"));
    fireEvent.keyDown(document.body, { key: "Tab" });
    other.focus();
    land(page(BASIC));
    await flush();
    expect(other).toHaveFocus();
    other.remove();
  });

  it("takes focus from the card the closing sheet gave it back to", async () => {
    const view = setup();
    await flush();
    act(() => node(/SSO/).focus());
    view.update({ focusRequest: { cardId: 3, nonce: 1 } });
    expect(node(/Pricing/)).toHaveFocus();
  });

  it.each([
    [4, "Launch note is not among the relations shown."],
    [404, "That card is no longer on this board."],
  ])("lands on the view and says why when card %s is not drawn", async (cardId, why) => {
    const view = setup({ focusRequest: { cardId, nonce: 1 } });
    await flush();
    expect(region()).toHaveFocus();
    expect(said()).toBe(`${why} 2 relations between 3 cards.`);
    expect(screen.getByRole("note")).toHaveTextContent(why);
    await wait(3100);
    view.update({ focusRequest: { cardId, nonce: 2 } });
    await flush();
    expect(said()).toBe(why);
    view.update({ focusRequest: null });
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("draws its group even when no filter matches it, until the request goes", async () => {
    read.mockResolvedValue(page([blocks(1, 1, 2), relates(2, 3, 4)]));
    const view = setup({ matchIds: new Set([1]), focusRequest: { cardId: 3, nonce: 1 } });
    await flush();
    expect(node(/Pricing/)).toHaveFocus();
    expect(node(/Pricing/)).toHaveAccessibleName("Pricing page To do Doesn't match filters");
    view.update({ focusRequest: null });
    expect(screen.queryByText("Pricing page")).toBeNull();
  });
});

describe("live refresh", () => {
  it("keeps focus on the card when the map is reordered", async () => {
    const view = setup();
    await flush();
    act(() => node(/Pricing/).focus());
    await view.refresh([blocks(5, 4, 3), blocks(6, 3, 2), blocks(7, 1, 2)]);
    expect(node(/Pricing/)).toHaveFocus();
  });

  it("moves focus to a former neighbor and says who left when the focused card goes", async () => {
    const view = setup();
    await flush();
    act(() => node(/Usage export/).focus());
    await view.refresh([relates(2, 1, 3)]);
    expect(node(/SSO/)).toHaveFocus();
    expect(said()).toMatch(/^Usage export left this view\. Now 1 relation between 2 cards\.$/);
  });

  it("falls back to the view when no neighbor is left, and when the last relation goes", async () => {
    const view = setup();
    await flush();
    act(() => node(/Usage export/).focus());
    await view.refresh([relates(8, 3, 4)]);
    expect(screen.getByRole("region", { name: "Board" })).toHaveFocus();
    act(() => node(/Pricing/).focus());
    await view.refresh([]);
    expect(screen.getByRole("region", { name: "Board" })).toHaveFocus();
    expect(said()).toBe("Pricing page left this view. No relations on this board.");
    expect(screen.getByTestId("relations-empty")).toBeInTheDocument();
  });

  it("does not take focus the person gave away", async () => {
    const view = setup();
    await flush();
    act(() => node(/Usage export/).focus());
    act(() => node(/Usage export/).blur());
    await view.refresh([relates(2, 1, 3)]);
    expect(document.body).toHaveFocus();
  });

  it("keeps focus in the list: the row, else its card", async () => {
    const view = setup({ phone: true });
    await flush();
    const row = () => within(screen.getByRole("list", { name: "Blocks" })).getByRole("button");
    act(() => row().focus());
    await view.refresh([blocks(1, 1, 2), blocks(9, 4, 1)]);
    expect(document.activeElement).toHaveAttribute("data-relation-row", "1:1");
    await view.refresh([blocks(9, 4, 1)]);
    expect(document.activeElement).toHaveAttribute("data-relation-card", "1");
  });

  it("is silent for an unchanged count, and says two quick changes once", async () => {
    const view = setup();
    await flush();
    await wait(3100);
    await view.refresh([blocks(1, 2, 1), relates(2, 1, 3)]);
    expect(said()).toBe("");
    await view.refresh([blocks(1, 1, 2)]);
    expect(said()).toBe("Now 1 relation between 2 cards.");
    await wait(3100);
    await view.refresh([blocks(1, 1, 2), blocks(2, 1, 3)]);
    await view.refresh([blocks(1, 1, 2), blocks(2, 1, 3), blocks(3, 1, 4)]);
    const heard: string[] = [];
    for (let i = 0; i < 120; i++) {
      await wait(100);
      if (said() && heard[heard.length - 1] !== said()) heard.push(said()!);
    }
    expect(heard).toEqual(["Now 3 relations between 4 cards."]);
  });

  it("does not move the map when a card is renamed or moved", async () => {
    const view = setup();
    await flush();
    const at = () => node(/Usage/).getAttribute("style");
    const before = at();
    view.update({ board: { id: 5, columns: COLUMNS, cards: CARDS.map((c) => (c.id === 2 ? { ...c, title: "Usage report", column: 11 } : c)) } });
    expect(node(/Usage/)).toHaveAccessibleName("Usage report Doing Blocked");
    expect(at()).toBe(before);
  });
});
