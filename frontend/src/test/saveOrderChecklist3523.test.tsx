import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import ChecklistItemControls from "../components/Card/ChecklistItemControls";
import { updateChecklistItem } from "../api/cards";
import { ChangedElsewhereError } from "../utils/fieldSaveFailure";
import type { BoardUser, CardChecklistItem } from "../types";

/** Two quick saves of one checklist item field (#3523), through the real API layer and a stand-in server. */
type Body = { assignee_id?: number | null; due_date?: string | null; is_checked?: boolean };
const user = (id: number, name: string): BoardUser => ({ id, username: name.toLowerCase(), display_name: name, avatar_url: "" });
const BEN = user(1, "Ben");
const ANA = user(2, "Ana");
const members = [BEN, ANA];
let server: CardChecklistItem;
let gone = false;
let requests: { body: Body; config?: unknown; land: () => void; refuse: () => void }[] = [];
let reads = 0;
/** A card of its own for each test: which fields last failed is remembered for the page. */
let cardId = 10;

const apply = ({ assignee_id, ...rest }: Body) => {
  server = { ...server, ...rest, ...(assignee_id === undefined ? {} : { assignee: members.find((m) => m.id === assignee_id) ?? null }) } as CardChecklistItem;
};
vi.mock("../api/client", () => ({
  default: {
    get: () => { reads += 1; return Promise.resolve({ data: gone ? [] : [server] }); },
    patch: (_: string, body: Body, config?: unknown) => new Promise((resolve, reject) => {
      requests.push({ body, config, land: () => { apply(body); resolve({ data: server }); }, refuse: () => reject(new Error("offline")) });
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
const unload = () => act(() => { window.dispatchEvent(new Event("pagehide")); });
const quiet = <T,>(save: Promise<T>) => { save.catch(() => {}); return save; };
const save = (data: Body, itemId = 5) => quiet(updateChecklistItem(3, cardId, itemId, data as Partial<CardChecklistItem>));

beforeEach(() => {
  server = { id: 5, text: "Step", is_checked: false, position: 0, assignee: null, due_date: "2026-12-01" } as CardChecklistItem;
  gone = false; requests = []; reads = 0; cardId += 10;
});
afterEach(async () => {
  setVisibility("visible");
  for (let i = 0; i < requests.length; i += 1) await refuse(i);
  await tick();
});

describe("saves of one checklist item field (#3523)", () => {
  it.each([
    ["assignees", { assignee_id: 1 }, { assignee_id: 2 }],
    ["dates", { due_date: "2026-12-10" }, { due_date: "2026-12-11" }],
  ])("sends two quick %s one at a time, with no reread", async (_, first, second) => {
    const results = [save(first), save(second)];
    expect(bodies()).toEqual([first]);
    await land(0);
    expect(bodies()).toEqual([first, second]);
    await land(1);
    await Promise.all(results);
    expect(reads).toBe(0);
  });

  it("does not hold another field or item back", () => {
    void save({ assignee_id: 1 });
    void save({ due_date: "2026-12-10" });
    void save({ is_checked: true });
    void save({ assignee_id: 1 }, 6);
    expect(requests).toHaveLength(4);
  });

  it.each([["hidden", hide], ["unloaded", unload]] as const)("sends a waiting save at once, to outlive the page, when %s", (_, leave) => {
    void save({ assignee_id: 1 });
    void save({ assignee_id: 2 });
    leave();
    expect(requests.map((r) => r.config)).toEqual([undefined, KEEPALIVE]);
  });

  /** Ben, then Ana sent over him as the page hides; Ana lands first. */
  const overtake = async () => {
    void save({ assignee_id: 1 });
    const last = save({ assignee_id: 2 });
    await hide();
    await land(1);
    // Wrapped, or `await overtake()` would wait for the save itself.
    return { last };
  };

  it("sends the last one again when the earlier one landed after it", async () => {
    const { last } = await overtake();
    await land(0);
    expect(bodies()).toEqual([{ assignee_id: 1 }, { assignee_id: 2 }, { assignee_id: 2 }]);
    await land(2);
    expect((await last).assignee?.id).toBe(2);
    expect(reads).toBe(1);
  });

  it("leaves it when the stored value is already the last one", async () => {
    void save({ assignee_id: 1 });
    const last = save({ assignee_id: 2 });
    await hide();
    await land(0);
    await land(1);
    expect((await last).assignee?.id).toBe(2);
    expect(requests).toHaveLength(2);
  });

  it("fails when someone else changed it since", async () => {
    const { last } = await overtake();
    const refused = expect(last).rejects.toBeInstanceOf(ChangedElsewhereError);
    await act(async () => {
      requests[0].land();
      // Someone else's change, before the reread.
      apply({ assignee_id: null });
    });
    await refused;
    expect(requests).toHaveLength(2);
  });

  describe.each([
    ["each reply read before the next lands", async (order: number[]) => { for (const i of order) await land(i); }],
    ["all landed before any reread", (order: number[]) => act(async () => { for (const i of order) requests[i].land(); })],
  ])("three saves, %s", (_, arrive) => it.each([
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ])("end on the last, with no error, in the order %i %i %i", async (...order) => {
    const results = [save({ assignee_id: 1 }), save({ assignee_id: 2 }), save({ assignee_id: null })];
    const outcome = Promise.allSettled(results);
    await hide();
    expect(requests).toHaveLength(3);
    await arrive(order);
    // Repeats sent by the order checks, in the order they went out.
    for (let i = 3; i < requests.length; i += 1) await land(i);
    expect((await outcome).map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    expect(server.assignee).toBeNull();
    expect((await results[2]).assignee).toBeNull();
  }));

  it("does not resend to an item that is gone", async () => {
    const { last } = await overtake();
    gone = true;
    await land(0);
    await last;
    expect(requests).toHaveLength(2);
  });

  it("does not take a refused earlier save as evidence", async () => {
    const { last } = await overtake();
    await refuse(0);
    await last;
    expect(reads).toBe(0);
  });
});

function Row() {
  const [item, setItem] = useState(server);
  return (
    <ChecklistItemControls
      item={item} members={members} canEdit today="2026-11-13"
      onSave={async (patch) => {
        try { setItem(await updateChecklistItem(3, cardId, 5, patch as Partial<CardChecklistItem>)); return true; } catch { return false; }
      }}
    />
  );
}
const pick = (name: string) => {
  fireEvent.click(screen.getByRole("button", { name: /(Assign Step|Change assignee)/ }));
  fireEvent.click(screen.getByRole("button", { name }));
};
const openDate = () => {
  fireEvent.click(screen.getByRole("button", { name: /due date for Step/i }));
  return screen.getByLabelText(/due date for Step/i) as HTMLInputElement;
};
const pickDate = (...values: string[]) => {
  const input = openDate();
  for (const value of values) fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
};
/** Picking a new date and then the saved one, within one edit. */
const putDateBack = () => pickDate("2026-12-20", "2026-12-01");

describe("a value put back while another is being saved (#3523)", () => {
  it("sends the saved assignee again", async () => {
    render(<Row />);
    pick("Ben");
    pick("Unassigned");
    await land(0);
    expect(bodies()).toEqual([{ assignee_id: 1 }, { assignee_id: null }]);
    await land(1);
    expect(screen.getByRole("button", { name: "Assign Step" })).toBeTruthy();
  });

  it("sends a repeated pick once", async () => {
    render(<Row />);
    pick("Ben");
    pick("Ben");
    await land(0);
    expect(requests).toHaveLength(1);
  });

  it("after a refusal sends the refused person again, and not the saved one", async () => {
    render(<Row />);
    pick("Ben");
    await refuse(0);
    pick("Unassigned");
    expect(requests).toHaveLength(1);
    pick("Ben");
    expect(requests).toHaveLength(2);
  });

  it.each([
    ["on blur", () => putDateBack()],
    ["on page hide", () => {
      const input = openDate();
      fireEvent.change(input, { target: { value: "2026-12-20" } });
      fireEvent.change(input, { target: { value: "2026-12-01" } });
      void unload();
    }],
  ])("sends the saved date again %s", async (_, putBack) => {
    render(<Row />);
    pickDate("2026-12-10");
    putBack();
    await land(0);
    expect(bodies()).toEqual([{ due_date: "2026-12-10" }, { due_date: "2026-12-01" }]);
  });

  it("after a refusal sends the refused date again, and not the saved one", async () => {
    render(<Row />);
    pickDate("2026-12-10");
    await refuse(0);
    putDateBack();
    expect(requests).toHaveLength(1);
    pickDate("2026-12-10");
    expect(requests).toHaveLength(2);
  });

  it("sends the saved date again when it is picked straight back", async () => {
    render(<Row />);
    pickDate("2026-12-10");
    pickDate("2026-12-01");
    await land(0);
    expect(bodies()).toEqual([{ due_date: "2026-12-10" }, { due_date: "2026-12-01" }]);
    await land(1);
    expect(server.due_date).toBe("2026-12-01");
  });

  /** Both picks go out as the page hides, and the newer one is refused while the older is still on its way. */
  const refuseNewest = async () => {
    await hide();
    setVisibility("visible");
    await refuse(1);
  };

  it("assignee: after the newest pick is refused, the older one on its way is compared with", async () => {
    render(<Row />);
    pick("Ben");
    pick("Ana");
    await refuseNewest();
    pick("Unassigned");
    await land(0);
    expect(bodies()).toEqual([{ assignee_id: 1 }, { assignee_id: 2 }, { assignee_id: null }]);
    await land(2);
    expect(server.assignee).toBeNull();
  });

  it("date: after the newest pick is refused, the older one on its way is compared with", async () => {
    render(<Row />);
    pickDate("2026-12-10");
    pickDate("2026-12-11");
    await refuseNewest();
    pickDate("2026-12-01");
    await land(0);
    expect(bodies()).toEqual([{ due_date: "2026-12-10" }, { due_date: "2026-12-11" }, { due_date: "2026-12-01" }]);
    await land(2);
    expect(server.due_date).toBe("2026-12-01");
  });

  it("saves a date as a request that outlives the page as it closes", async () => {
    render(<Row />);
    const input = openDate();
    fireEvent.change(input, { target: { value: "2026-12-10" } });
    await unload();
    expect(requests.map((r) => r.config)).toEqual([KEEPALIVE]);
  });
});

describe("the newest save stays the one compared with (#3523)", () => {
  it("assignee: an earlier save landing does not forget the later pick", async () => {
    render(<Row />);
    pick("Ben");
    pick("Ana");
    await land(0);
    pick("Ben");
    await land(1);
    expect(bodies()).toEqual([{ assignee_id: 1 }, { assignee_id: 2 }, { assignee_id: 1 }]);
  });

  it("date: an earlier save landing does not forget the later pick", async () => {
    render(<Row />);
    pickDate("2026-12-10");
    pickDate("2026-12-11");
    await land(0);
    pickDate("2026-12-25", "2026-12-10");
    await land(1);
    expect(bodies()).toEqual([{ due_date: "2026-12-10" }, { due_date: "2026-12-11" }, { due_date: "2026-12-10" }]);
  });

  it("announces a later change elsewhere to a date that was put back and never moved", async () => {
    const answers: ((ok: boolean) => void)[] = [];
    const onSave = () => new Promise<boolean>((resolve) => { answers.push(resolve); });
    const controls = (due_date: string) => (
      <ChecklistItemControls item={{ ...server, due_date }} members={members} canEdit today="2026-11-13" onSave={onSave} />
    );
    const view = render(controls("2026-12-01"));
    pickDate("2026-12-10");
    putDateBack();
    await act(async () => { answers[0](false); });
    await act(async () => { answers[1](true); });
    view.rerender(controls("2026-12-05"));
    fireEvent.change(openDate(), { target: { value: "2026-12-07" } });
    view.rerender(controls("2026-12-01"));
    expect(screen.getByRole("status").textContent).toContain("Changed elsewhere");
  });
});
