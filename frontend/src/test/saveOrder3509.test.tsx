import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import CardDimensionsSection from "../components/Card/CardDimensionsSection";
import { NextActionPanel } from "../components/Card/NextActionPanel";
import { patchDimensionPlan, updateCard, type CardPatch } from "../api/cards";
import client from "../api/client";
import { fieldSaveFailureReason } from "../utils/fieldSaveFailure";
import type { BoardFull, Card, CustomFieldDefinition } from "../types";
import { filledAlert, filledAlerts } from "./findAlert";

/**
 * Two quick saves of the same part (#3509), through the real API layer and a small stand-in for the server: a
 * request changes the card when it lands, so a test chooses the order in which requests arrive.
 */
type Body = CardPatch & { owner_id?: number | null; target_date?: string | null };
const people = [{ id: 1, username: "ben", display_name: "Ben" }, { id: 2, username: "ana", display_name: "Ana" }];
const START = { card: { next_action: "Old", title: "Title" }, plan: { owner_id: null as number | null, next_action: "Old", target_date: "" as string | null }, value: "Pending" };
let server = structuredClone(START);
let version = 1;
let requests: { url: string; body: Body; config?: unknown; land: () => void; refuse: () => void }[] = [];
let reads = 0;
/** A card of its own for each test: which fields last failed is remembered for the page. */
let cardId = 10;

const read = () => ({
  id: cardId, column: 1, swimlane: 1, version, dimension_states: [], ...server.card,
  custom_field_values: [{ field_definition: 1, value: server.value }],
  dimension_plans: [{
    field_id: 1, owner: people.find((p) => p.id === server.plan.owner_id) ?? null, next_action: server.plan.next_action,
    target_date: server.plan.target_date || null, updated_at: `t${version}`,
  }],
}) as unknown as Card;
const apply = (url: string, body: Body) => {
  // A write that changes nothing keeps the version here. The harder case: the server bumps it for every card PATCH.
  const before = JSON.stringify(server);
  if (url.includes("dimension-plans")) Object.assign(server.plan, body);
  else if (body.custom_field_values) server.value = body.custom_field_values[0].value as string;
  else Object.assign(server.card, body);
  if (JSON.stringify(server) !== before) version += 1;
};
vi.mock("../api/client", () => ({
  default: {
    get: (url: string) => {
      if (url.includes("activities")) return Promise.resolve({ data: [] });
      reads += 1;
      return Promise.resolve({ data: read() });
    },
    patch: (url: string, body: Body, config?: unknown) => new Promise((resolve, reject) => {
      requests.push({ url, body, config, land: () => { apply(url, body); resolve({ data: read() }); }, refuse: () => reject(new Error("offline")) });
    }),
  },
}));

const KEEPALIVE = { adapter: "fetch", fetchOptions: { keepalive: true } };
const bodies = () => requests.map((r) => r.body);
const land = (i: number) => act(async () => { requests[i].land(); });
const refuse = (i: number) => act(async () => { requests[i].refuse(); });
const tick = () => act(() => new Promise<void>((done) => { setTimeout(done, 0); }));
const setVisibility = (state: "hidden" | "visible") => {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
};
const hide = () => act(() => { setVisibility("hidden"); });
/** What an unload does: `pagehide` comes first, while the page still reads as visible. */
const unload = () => act(() => { window.dispatchEvent(new Event("pagehide")); });

beforeEach(() => { server = structuredClone(START); version = 1; requests = []; reads = 0; cardId += 10; });
afterEach(async () => {
  vi.restoreAllMocks();
  setVisibility("visible");
  // Nothing may be left waiting for the next test's page hide to send, and the unload flag clears on a timer.
  for (let i = 0; i < requests.length; i += 1) await refuse(i);
  await tick();
});

describe("saves of one card field (#3509)", () => {
  /** Every caller in the app handles a refusal; a test that does not look at one must not leave it unhandled. */
  const quiet = (save: Promise<Card>) => { save.catch(() => {}); return save; };
  const next = (value: string) => quiet(updateCard(3, cardId, { next_action: value }));

  it("go out one at a time, so the last one wins", async () => {
    const results = [next("A"), next("B")];
    expect(bodies()).toEqual([{ next_action: "A" }]);
    await land(0);
    expect(bodies()).toEqual([{ next_action: "A" }, { next_action: "B" }]);
    await land(1);
    expect((await Promise.all(results)).map((c) => c.next_action)).toEqual(["A", "B"]);
  });

  it("goes out after a refused one too", async () => {
    const first = expect(next("A")).rejects.toThrow("offline");
    void next("B");
    await refuse(0);
    await first;
    await land(1);
    expect(server.card.next_action).toBe("B");
  });

  it("do not wait for another field, card or check", () => {
    void next("A");
    void updateCard(3, cardId, { title: "T" });
    void updateCard(3, cardId + 1, { next_action: "A" });
    void updateCard(3, cardId, { custom_field_values: [{ field_definition: 1, value: "x" }] });
    void updateCard(3, cardId, { custom_field_values: [{ field_definition: 2, value: "x" }] });
    void patchDimensionPlan(3, cardId, 1, { next_action: "A" });
    void patchDimensionPlan(3, cardId, 1, { owner_id: 1 });
    void patchDimensionPlan(3, cardId, 2, { next_action: "A" });
    expect(requests).toHaveLength(8);
  });

  it("wait when they share one of several parts", async () => {
    void patchDimensionPlan(3, cardId, 1, { next_action: "A", target_date: "2026-12-10" });
    void quiet(patchDimensionPlan(3, cardId, 1, { target_date: "2026-12-11" }));
    void updateCard(3, cardId, { custom_field_values: [{ field_definition: 1, value: "x" }] });
    void quiet(updateCard(3, cardId, { custom_field_values: [{ field_definition: 1, value: "y" }] }));
    expect(requests).toHaveLength(2);
    await land(0);
    expect(bodies()[2]).toEqual({ target_date: "2026-12-11" });
  });

  it("goes out as a request that outlives the page once it had to wait", async () => {
    // On a navigation Safari fails the first request before `pagehide`, while the page still reads as visible.
    void next("A").catch(() => {});
    void next("B");
    await refuse(0);
    expect(requests.map((r) => r.config)).toEqual([undefined, KEEPALIVE]);
  });

  it("goes out as a request that outlives the page after a failed one, until one lands", async () => {
    const send = (value: string) => { void next(value).catch(() => {}); return requests.at(-1)!.config; };
    expect(send("A")).toBeUndefined();
    await refuse(0);
    expect(send("B")).toEqual(KEEPALIVE);
    await land(1);
    expect(send("C")).toBeUndefined();
  });

  describe.each([["is hidden", hide], ["is unloaded", unload]] as const)("when the page %s", (_, leave) => {
    it("sends the waiting save at once", () => {
      void next("A");
      void next("B");
      leave();
      expect(bodies()).toEqual([{ next_action: "A" }, { next_action: "B" }]);
    });

    it("sends what outlives the page: a keepalive request, unless it is too large for one", () => {
      void next("A");
      void next("B");
      // A field that saves its draft from the same event, with nothing ahead of it.
      const flush = () => { void next("C"); void updateCard(3, cardId, { title: "T" }); void updateCard(3, cardId, { description: "x".repeat(30_000) }); };
      window.addEventListener("pagehide", flush);
      document.addEventListener("visibilitychange", flush);
      leave();
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", flush);
      expect(requests.map((r) => r.config)).toEqual([undefined, KEEPALIVE, KEEPALIVE, KEEPALIVE, undefined]);
    });

    it("sends the last one again if an earlier one landed after it", async () => {
      void next("A");
      const last = next("B");
      leave();
      await land(1);
      await land(0);
      expect(server.card.next_action).toBe("A");
      expect(bodies()[2]).toEqual({ next_action: "B" });
      await land(2);
      expect(server.card.next_action).toBe("B");
      expect((await last).next_action).toBe("B");
    });

    // The card sheet saves every open field from the same event.
    it("sends it again when another field of the card was saved since", async () => {
      void next("A");
      const last = next("B");
      leave();
      const title = updateCard(3, cardId, { title: "Typed" });
      await land(1);
      requests[0].land();
      requests[2].land();
      await act(async () => {});
      await title;
      expect(bodies()[3]).toEqual({ next_action: "B" });
      await land(3);
      expect([server.card, (await last).next_action]).toEqual([{ next_action: "B", title: "Typed" }, "B"]);
    });

    it("sends it again when it had changed nothing: the saved value put back", async () => {
      void next("New");
      void next("Old");
      leave();
      await land(1);
      await land(0);
      await land(2);
      expect(server.card.next_action).toBe("Old");
    });

    it("sends nothing more when they landed in order", async () => {
      void next("A");
      const last = next("B");
      leave();
      await land(0);
      await land(1);
      await last;
      expect([requests.length, reads]).toEqual([2, 0]);
    });
  });

  it("does not wait on a page that is already hidden", async () => {
    hide();
    await tick();
    void next("A");
    void next("B");
    expect(requests).toHaveLength(2);
  });

  describe("behind one that hangs", () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const values = () => bodies().map((b) => b.next_action);

    it("goes out after ten seconds", async () => {
      void next("A");
      void next("B");
      await wait(9_999);
      expect(values()).toEqual(["A"]);
      await wait(1);
      expect(values()).toEqual(["A", "B"]);
    });

    it("is reported saved only once the first one is over, and with the card its repeat left", async () => {
      void next("A");
      const saved = vi.fn();
      void next("B").then(saved);
      await wait(10_000);
      await land(1);
      await wait(60_000);
      expect(saved).not.toHaveBeenCalled();
      await land(0);
      expect(values()).toEqual(["A", "B", "B"]);
      await land(2);
      expect(saved).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ next_action: "B", version }));
    });

    it("holds the next one back once it landed, until the first one has been out for ten seconds", async () => {
      void next("A");
      void next("B");
      await wait(3_999);
      hide();
      await wait(1);
      await land(1);
      act(() => { setVisibility("visible"); });
      void next("C");
      await wait(5_999);
      expect(values()).toEqual(["A", "B"]);
      await wait(1);
      expect(values()).toEqual(["A", "B", "C"]);
    });

    it("is reported saved when the first one fails", async () => {
      void next("A");
      const saved = vi.fn();
      void next("B").then(saved);
      await wait(10_000);
      await land(1);
      await refuse(0);
      expect(saved).toHaveBeenCalledOnce();
      expect(requests).toHaveLength(2);
    });

    it("says so when its repeat fails, rather than leave the older value unnoticed", async () => {
      void next("A");
      const last = next("B").catch((err: Error) => err.message);
      await wait(10_000);
      await land(1);
      await land(0);
      await refuse(2);
      expect(await last).toBe("offline");
    });

    it("does not hold up a third one again, which wins when the first one lands last", async () => {
      void next("A");
      void next("B");
      await wait(10_000);
      await land(1);
      void next("C");
      await wait(0);
      expect(values()).toEqual(["A", "B", "C"]);
      await land(2);
      await land(0);
      for (let i = 3; i < requests.length; i += 1) await land(i);
      expect(server.card.next_action).toBe("C");
      expect(values().at(-1)).toBe("C");
    });

    it("is sent again after a change to another field too", async () => {
      void next("A");
      void next("B");
      await wait(10_000);
      await land(1);
      requests[0].land();
      server.card.title = "Theirs";
      version += 1;
      await wait(0);
      expect(values()).toEqual(["A", "B", "B"]);
    });

    it("leaves someone else's later change alone", async () => {
      void next("A");
      void next("B");
      await wait(10_000);
      await land(1);
      requests[0].land();
      server.card.next_action = "Theirs";
      version += 1;
      await wait(0);
      expect([server.card.next_action, requests.length]).toEqual(["Theirs", 2]);
    });
  });

  // Chromium refuses a keepalive request past 256 on their way, and every browser past 64 KiB of bodies in all.
  it("keeps the requests that outlive the page within what browsers accept at once", async () => {
    hide();
    await tick();
    for (let i = 0; i < 300; i += 1) void updateCard(3, cardId + 1000 + i, { title: "T" }).catch(() => {});
    expect(requests.filter((r) => r.config).length).toBeLessThan(256);
    expect(requests).toHaveLength(300);
    for (let i = 0; i < 300; i += 1) await refuse(i);
    const long = () => { void updateCard(3, cardId, { description: "x".repeat(15_000) }).catch(() => {}); return requests.at(-1)!.config; };
    expect([long(), long()]).toEqual([KEEPALIVE, undefined]);
    // The room comes back when one is done.
    await refuse(300);
    expect(long()).toEqual(KEEPALIVE);
  });

  it("does not write over someone else's change made since: the save fails instead", async () => {
    void next("A");
    const last = next("B").catch(fieldSaveFailureReason);
    hide();
    await land(1);
    requests[0].land();
    server.card.next_action = "Theirs";
    version += 1;
    await act(async () => {});
    expect(await last).toBe("Someone else changed it at the same time.");
    expect([server.card.next_action, requests.length]).toEqual(["Theirs", 2]);
  });

  // Each kind of part is compared by its own value: someone else's change to it stops the repeat, any other does not.
  const plan = (held: object) => ({ dimension_plans: [{ field_id: 2, owner: { id: 9 } }, { field_id: 1, owner: null, next_action: "", target_date: null, ...held }] });
  const fields = (seven: string, eight: string) => ({ custom_field_values: [{ field_definition: 8, value: eight }, { field_definition: 7, value: seven }] });
  describe.each([
    // What it is, the two saves, the card the first one left, a change to something else, and a change to the same thing.
    ["an assignee", { assignee_id: 1 }, { assignee_id: 2 }, { assignee: { id: 1, display_name: "Ben" } }, { assignee: { id: 1, display_name: "Benjamin" } }, { assignee: { id: 3 } }],
    ["labels", { label_ids: [1] }, { label_ids: [1, 2] }, { labels: [{ id: 1, name: "Bug" }] }, { labels: [{ id: 1, name: "Defect" }] }, { labels: [{ id: 3 }] }],
    ["a custom field", { custom_field_values: [{ field_definition: 7, value: "a" }] }, { custom_field_values: [{ field_definition: 7, value: "b" }] }, fields("a", "x"), fields("a", "y"), fields("c", "x")],
    ["a check's owner", { owner_id: 1 }, { owner_id: 2 }, plan({ owner: { id: 1 } }), plan({ owner: { id: 1 }, next_action: "Call" }), plan({ owner: { id: 3 } })],
    ["a check's date", { target_date: "2026-12-10" }, { target_date: "2026-12-11" }, plan({ target_date: "2026-12-10" }), plan({ target_date: "2026-12-10", next_action: "Call" }), plan({ target_date: "2026-12-12" })],
    // The server keeps no plan with nothing in it, so clearing the last part leaves none.
    ["a check's cleared Next action", { next_action: "" }, { next_action: "B" }, { dimension_plans: [] }, plan({ owner: { id: 1 } }), plan({ next_action: "Theirs" })],
  ])("of %s, overtaken on a hidden page", (what, first, second, left, other, theirs) => {
    it.each([["something else", other, 3], ["the same thing", theirs, 2]])("after a change to %s", async (_what, change, sent) => {
      const versions = [3, 2, 5];
      vi.spyOn(client, "get").mockResolvedValue({ data: { ...left, ...change, version: 4 } });
      const patch = vi.spyOn(client, "patch").mockImplementation(() => Promise.resolve({ data: { ...left, version: versions[patch.mock.calls.length - 1] } }));
      const save = (body: object) => quiet(what.startsWith("a check") ? patchDimensionPlan(3, cardId, 1, body) : updateCard(3, cardId, body));
      hide();
      void save(first);
      const last = save(second).then((card) => card.version, fieldSaveFailureReason);
      expect(await last).toBe(sent === 3 ? 5 : "Someone else changed it at the same time.");
      expect(patch).toHaveBeenCalledTimes(sent);
    });
  });
});

const board = {
  id: 3, columns: [{ id: 1, name: "Todo", position: 0 }], swimlanes: [{ id: 1, name: "EMEA", not_applicable_field_ids: [] }],
  members: people.map((user) => ({ user, role: "member" })),
  custom_field_definitions: [{
    id: 1, name: "Legal review", field_type: "dropdown", choices: ["Pending", "Cleared", "Rejected"], position: 1, is_dimension: true, choice_resolutions: {},
  }] as unknown as CustomFieldDefinition[],
} as unknown as BoardFull;
function Sheet() {
  const [card, setCard] = useState(read);
  // An older reply never replaces a newer card, as in the card sheet.
  const adopt = (next: Card) => setCard((was) => (next.version >= was.version ? next : was));
  return (
    <>
      <NextActionPanel
        action={{ kind: "typed", text: card.next_action ?? "" }} typed={card.next_action ?? ""} canEdit
        onSave={(value) => updateCard(3, cardId, { next_action: value }).then(adopt)}
      />
      <CardDimensionsSection
        board={board} card={card} canEdit onCardUpdated={adopt}
        onSaveValue={(id, value) => updateCard(3, cardId, { custom_field_values: [{ field_definition: id, value }] }).then(adopt)}
      />
    </>
  );
}
const planText = () => screen.getByLabelText("Next action", { selector: "textarea" }) as HTMLTextAreaElement;
const date = () => screen.getByLabelText("Target date (optional)") as HTMLInputElement;
const owner = () => screen.getByRole("combobox", { name: /Owner$/ });
const value = () => screen.getByRole("combobox", { name: /Value of Legal review$/ });
const choose = (box: () => HTMLElement, name: string) => { fireEvent.click(box()); fireEvent.click(screen.getByRole("option", { name })); };
const commit = (el: HTMLElement, text: string) => { fireEvent.change(el, { target: { value: text } }); fireEvent.blur(el); };

describe("the card sheet (#3509)", () => {
  it.each([
    ["the plan's Next action", () => planText(), ["First", "Second"], () => server.plan.next_action],
    ["the target date", () => date(), ["2026-12-10", "2026-12-11"], () => server.plan.target_date],
  ] as const)("keeps the second of two quick saves of %s", async (_, field, [first, second], stored) => {
    render(<Sheet />);
    commit(field(), first);
    commit(field(), second);
    expect(requests).toHaveLength(1);
    await land(0);
    expect(field()).toHaveValue(second);
    await land(1);
    expect(stored()).toBe(second);
    expect(field()).toHaveValue(second);
    expect(screen.queryByText(/changed this|^Updated/)).toBeNull();
  });

  describe("behind a first save that hangs and lands last", () => {
    beforeEach(async () => {
      vi.useFakeTimers();
      render(<Sheet />);
      commit(planText(), "First");
      commit(planText(), "Second");
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await land(1);
      await land(0);
      expect(server.plan.next_action).toBe("First");
    });
    afterEach(() => { vi.useRealTimers(); });

    it("shows the second one again once it is back", async () => {
      await land(2);
      expect(server.plan.next_action).toBe("Second");
      expect(planText()).toHaveValue("Second");
      expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    });

    it("offers Retry if it cannot be put back", async () => {
      await refuse(2);
      expect(planText()).toHaveValue("Second");
      expect(screen.getByRole("button", { name: /Retry/ })).toBeVisible();
    });
  });

  it("keeps the second of two quick saves of the card's own Next action", async () => {
    render(<Sheet />);
    fireEvent.click(screen.getByRole("button", { name: "Edit next action" }));
    const input = screen.getAllByRole("textbox", { name: "Next action" }).find((el) => el.tagName === "INPUT")!;
    commit(input, "First");
    commit(input, "Second");
    expect(requests).toHaveLength(1);
    await land(0);
    await land(1);
    expect(server.card.next_action).toBe("Second");
    expect(screen.getByText("Second")).toBeInTheDocument();
  });

  it.each([["hidden", hide], ["unloaded", unload]] as const)("restores the last text when the page is %s and the first lands last", async (_, leave) => {
    render(<Sheet />);
    commit(planText(), "First");
    fireEvent.change(planText(), { target: { value: "Second" } });
    leave();
    expect(requests).toHaveLength(2);
    await land(1);
    await land(0);
    await land(2);
    expect(server.plan.next_action).toBe("Second");
    expect(planText()).toHaveValue("Second");
    expect(screen.queryByText(/changed this|Couldn't save/)).toBeNull();
  });

  describe.each([["hidden", hide], ["unloaded", unload]] as const)("a choice waiting when the page is %s", (_, leave) => {
    it("sends the owner, once", async () => {
      render(<Sheet />);
      choose(owner, "Ana");
      choose(owner, "Ben");
      leave();
      leave();
      expect(bodies()).toEqual([{ owner_id: 2 }, { owner_id: 1 }]);
      await land(0);
      await land(1);
      expect(requests).toHaveLength(2);
      expect(server.plan.owner_id).toBe(1);
      expect(owner()).toHaveTextContent("Ben");
    });

    it("sends the value, once", async () => {
      render(<Sheet />);
      choose(value, "Cleared");
      choose(value, "Rejected");
      leave();
      leave();
      expect(requests.map((r) => r.body.custom_field_values?.[0].value)).toEqual(["Cleared", "Rejected"]);
      await land(0);
      // Not back to the first choice, nor "saved", while the second is on its way.
      expect(value()).toHaveTextContent("Rejected");
      expect(screen.queryByText("Value saved")).toBeNull();
      await land(1);
      expect(screen.getByText("Value saved")).toBeInTheDocument();
      expect(requests).toHaveLength(2);
      expect(server.value).toBe("Rejected");
      expect(value()).toHaveTextContent("Rejected");
    });
  });

  // Safari's order on a navigation: the first request fails, then `pagehide`. A timer may or may not run between.
  it.each([["owner", owner, ["Ana", "Ben"]], ["value", value, ["Cleared", "Rejected"]], ["owner put back", owner, ["Ana", "Unassigned"]], ["value put back", value, ["Cleared", "Pending"]]] as const)(
    "sends a waiting %s when the first save fails as the page unloads", async (_, box, [first, second]) => {
      vi.useFakeTimers();
      try {
        for (const timerRuns of [false, true]) {
          requests = [];
          const view = render(<Sheet />);
          choose(box, first);
          choose(box, second);
          await refuse(0);
          if (timerRuns) await act(async () => { vi.runAllTimers(); });
          unload();
          expect(requests).toHaveLength(2);
          expect(requests[1].config).toEqual(KEEPALIVE);
          await act(async () => { vi.runAllTimers(); });
          expect(requests).toHaveLength(2);
          await land(1);
          expect((filledAlerts()[0] ?? null)).toBeNull();
          view.unmount();
          server = structuredClone(START);
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each([["owner", owner, ["Ana", "Ben", "Ana"]], ["value", value, ["Cleared", "Rejected", "Cleared"]]] as const)(
    "sends only the newest %s when one is picked just as the first save fails", async (_, box, [first, second, third]) => {
      vi.useFakeTimers();
      try {
        render(<Sheet />);
        choose(box, first);
        choose(box, second);
        await refuse(0);
        choose(box, third);
        await act(async () => { vi.runAllTimers(); });
        expect(requests).toHaveLength(2);
        expect(bodies()[1]).toEqual(bodies()[0]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("sends nothing on hide for a choice already on its way", () => {
    render(<Sheet />);
    choose(owner, "Ana");
    choose(owner, "Ben");
    choose(owner, "Ana");
    choose(value, "Cleared");
    choose(value, "Rejected");
    choose(value, "Cleared");
    hide();
    expect(requests).toHaveLength(2);
  });

  it("sends an owner picked back while the choice sent on hide is on its way", async () => {
    render(<Sheet />);
    choose(owner, "Ana");
    choose(owner, "Ben");
    hide();
    await land(0);
    act(() => { setVisibility("visible"); });
    choose(owner, "Ana");
    await land(1);
    await land(2);
    expect(server.plan.owner_id).toBe(2);
  });

  it("sends a value picked back while the choice sent on hide is on its way", async () => {
    render(<Sheet />);
    choose(value, "Cleared");
    choose(value, "Rejected");
    hide();
    await land(0);
    act(() => { setVisibility("visible"); });
    choose(value, "Cleared");
    await land(1);
    await tick();
    await land(2);
    expect(server.value).toBe("Cleared");
    expect(value()).toHaveTextContent("Cleared");
  });

  it("offers Retry for the value sent on hide when only it fails", async () => {
    render(<Sheet />);
    choose(value, "Cleared");
    choose(value, "Rejected");
    hide();
    await refuse(1);
    await land(0);
    expect(filledAlert()).toHaveTextContent("Couldn't change the value to Rejected, so it is back to Cleared.");
  });

  it.each([["owner", owner, "Ana", "Unassigned"], ["value", value, "Cleared", "Pending"]] as const)(
    "says nothing failed when the %s was put back and neither save got through", async (_, box, first, back) => {
      render(<Sheet />);
      choose(box, first);
      choose(box, back);
      hide();
      await refuse(0);
      await refuse(1);
      expect((filledAlerts()[0] ?? null)).toBeNull();
      expect(box()).toHaveTextContent(back);
    },
  );

  it("shows no failure for the value it replaced on hide", async () => {
    render(<Sheet />);
    choose(value, "Cleared");
    choose(value, "Rejected");
    hide();
    await refuse(0);
    await land(1);
    expect((filledAlerts()[0] ?? null)).toBeNull();
    expect(value()).toHaveTextContent("Rejected");
  });

  it("asks which text to keep when someone changed it after an earlier save overtook the last one", async () => {
    render(<Sheet />);
    commit(planText(), "First");
    fireEvent.change(planText(), { target: { value: "Second" } });
    hide();
    await land(1);
    requests[0].land();
    server.plan.next_action = "Theirs";
    version += 1;
    await act(async () => {});
    expect(planText()).toHaveValue("Second");
    expect(server.plan.next_action).toBe("Theirs");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await act(async () => {});
    expect(screen.getByTestId("dimension-conflict-1")).toHaveTextContent('Theirs: "Theirs"');
    expect(requests).toHaveLength(2);
  });

  it("does not replace an owner sent on hide with the older one a retry was reading for", async () => {
    render(<Sheet />);
    choose(owner, "Ana");
    await refuse(0);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    choose(owner, "Ben");
    hide();
    await act(async () => {});
    expect(bodies().slice(1)).toEqual([{ owner_id: 1 }]);
    await land(1);
    expect(server.plan.owner_id).toBe(1);
    expect((filledAlerts()[0] ?? null)).toBeNull();
  });
});
