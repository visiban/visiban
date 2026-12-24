import { beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import CardDimensionsSection from "../components/Card/CardDimensionsSection";
import type { BoardFull, Card, CustomFieldDefinition } from "../types";

/**
 * Overlapping and failing dimension plan saves (#3479, #3483, #3484, #3505), against a small stand-in for the
 * server: a request changes the plan when it lands, so a test chooses the order in which requests arrive.
 */
type Write = { owner_id?: number | null; next_action?: string; target_date?: string | null };
const people = [{ id: 1, username: "ben", display_name: "Ben" }, { id: 2, username: "ana", display_name: "Ana" }];
const EMPTY = { owner_id: null as number | null, next_action: "Old", target_date: "2026-12-01" as string | null };
let server = { ...EMPTY };
let version = 1;
let requests: { body: Write; land: () => void; refuse: (e?: unknown) => void }[] = [];

const read = () => ({
  id: 7, column: 1, swimlane: 1, version, dimension_states: [], custom_field_values: [],
  dimension_plans: [{
    field_id: 1, owner: people.find((p) => p.id === server.owner_id) ?? null, next_action: server.next_action,
    target_date: server.target_date, updated_at: `t${version}`,
  }],
}) as unknown as Card;
vi.mock("../api/cards", () => ({
  getCardActivities: () => Promise.resolve([]),
  getCard: () => Promise.resolve(read()),
  patchDimensionPlan: (_b: number, _c: number, _f: number, body: Write) => new Promise<Card>((resolve, reject) => {
    requests.push({
      body,
      land: () => { server = { ...server, ...body }; version += 1; resolve(read()); },
      refuse: (e = new Error("offline")) => reject(e),
    });
  }),
}));

const board = {
  id: 3, columns: [{ id: 1, name: "Todo", position: 0 }], swimlanes: [{ id: 1, name: "EMEA", not_applicable_field_ids: [] }],
  members: people.map((user) => ({ user, role: "member" })),
  custom_field_definitions: [{
    id: 1, name: "Legal review", field_type: "dropdown", choices: ["Pending"], position: 1, is_dimension: true, choice_resolutions: {},
  }] as unknown as CustomFieldDefinition[],
} as unknown as BoardFull;
function Sheet({ members = board.members }: { members?: BoardFull["members"] }) {
  const [card, setCard] = useState(read);
  // An older reply never replaces a newer card, as in the card sheet.
  const adopt = (next: Card) => setCard((was) => (next.version >= was.version ? next : was));
  return <CardDimensionsSection board={{ ...board, members }} card={card} canEdit onCardUpdated={adopt} onChangeValue={vi.fn()} />;
}

const text = () => screen.getByLabelText("Next action") as HTMLTextAreaElement;
const date = () => screen.getByLabelText("Target date (optional)") as HTMLInputElement;
const owner = () => screen.getByRole("combobox", { name: /Owner$/ });
const type = (value: string) => fireEvent.change(text(), { target: { value } });
const saveText = (value: string) => { type(value); fireEvent.blur(text()); };
const pick = (value: string) => fireEvent.change(date(), { target: { value } });
const saveDate = (value: string) => { pick(value); fireEvent.blur(date()); };
const saveOwner = (name: string) => { fireEvent.click(owner()); fireEvent.click(screen.getByRole("option", { name })); };
const land = (i: number) => act(async () => { requests[i].land(); });
const refuse = (i: number, e?: unknown) => act(async () => { requests[i].refuse(e); });
const retry = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Retry" })); });
const bodies = () => requests.map((r) => r.body);

beforeEach(() => { server = { ...EMPTY }; version = 1; requests = []; });

describe("saves that land out of order (#3479)", () => {
  it.each([[[0, 1, 2]], [[2, 1, 0]], [[1, 2, 0]]])("all survive in the order %j", async (order) => {
    render(<Sheet />);
    saveDate("2026-12-10");
    saveText("Call Ana");
    saveOwner("Ana");
    for (const i of order) await land(i);
    expect(server).toEqual({ owner_id: 2, next_action: "Call Ana", target_date: "2026-12-10" });
    expect([text().value, date().value]).toEqual(["Call Ana", "2026-12-10"]);
    expect(owner()).toHaveTextContent("Ana");
    expect(screen.queryByText(/changed this|^Updated/)).toBeNull();
  });
});

describe("a refused owner (#3505)", () => {
  it("does not refuse the Next action saved beside it, and keeps its own error", async () => {
    render(<Sheet />);
    saveOwner("Ana");
    saveText("Call Ana");
    await refuse(0, { response: { status: 400, data: { owner_id: ["Invalid pk"] } } });
    await land(1);
    expect(server.next_action).toBe("Call Ana");
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't change owner to Ana, so it is back to Unassigned.");
  });

  it("still names the person when they leave the board before the retry", async () => {
    const view = render(<Sheet />);
    saveOwner("Ana");
    await refuse(0);
    view.rerender(<Sheet members={board.members.slice(0, 1)} />);
    await retry();
    await refuse(1);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't change owner to Ana, so it is back to Unassigned.");
  });

  it("is retried on its own, so refusing it again still saves the text", async () => {
    render(<Sheet />);
    saveOwner("Ana");
    saveText("Call Ana");
    await refuse(0);
    await refuse(1);
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't change owner to Ana, so it is back to Unassigned. Couldn't save. Your text is kept here.",
    );
    await retry();
    expect(bodies().slice(2)).toEqual([{ owner_id: 2 }, { next_action: "Call Ana" }]);
    await refuse(2);
    await land(3);
    expect(server.next_action).toBe("Call Ana");
    expect(screen.getByRole("alert")).toHaveTextContent(/^Couldn't change owner to Ana, so it is back to Unassigned\.Retry$/);
  });
});

describe("two separate failed saves (#3483)", () => {
  const steps = {
    date: () => saveDate("2026-12-10"),
    text: () => saveText("Call Ana"),
  };
  it.each([["date", "text"], ["text", "date"]] as const)("%s, then %s: one Retry sends both", async (first, second) => {
    render(<Sheet />);
    steps[first]();
    await refuse(0);
    steps[second]();
    await refuse(1);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't save. Your text and date are kept here.");
    await retry();
    expect(bodies()[2]).toEqual({ next_action: "Call Ana", target_date: "2026-12-10" });
    await land(2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(server).toMatchObject({ next_action: "Call Ana", target_date: "2026-12-10" });
  });

  it("text, then owner: the text keeps its Retry", async () => {
    render(<Sheet />);
    saveText("Call Ana");
    await refuse(0);
    saveOwner("Ana");
    await refuse(1);
    expect(screen.getByRole("alert")).toHaveTextContent("Your text is kept here.");
  });

  it("retries the other part when someone else changed one of them", async () => {
    render(<Sheet />);
    saveDate("2026-12-10");
    await refuse(0);
    saveText("Call Ana");
    await refuse(1);
    server = { ...server, next_action: "Theirs" };
    version += 1;
    await retry();
    expect(bodies().slice(2)).toEqual([{ target_date: "2026-12-10" }]);
    expect(screen.getByTestId("dimension-conflict-1")).toHaveTextContent('Theirs: "Theirs"');
  });

  it("drops the failure once the saved value is typed back", async () => {
    render(<Sheet />);
    saveText("Call Ana");
    await refuse(0);
    saveText("Old");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(requests).toHaveLength(1);
  });
});

describe("the saved value put back while another is on its way (#3484)", () => {
  const leave = {
    blur: (el: () => HTMLElement) => { fireEvent.blur(el()); },
    "page hide": () => { act(() => { window.dispatchEvent(new Event("pagehide")); }); },
  };
  it.each(["blur", "page hide"] as const)("is sent on %s", async (how) => {
    render(<Sheet />);
    saveText("New");
    saveDate("2026-12-10");
    type("Old");
    leave[how](text);
    pick("2026-12-01");
    leave[how](date);
    for (let i = 0; i < requests.length; i += 1) await land(i);
    expect(server).toMatchObject({ next_action: "Old", target_date: "2026-12-01" });
    expect([text().value, date().value]).toEqual(["Old", "2026-12-01"]);
    expect(screen.queryByText(/changed this/)).toBeNull();
  });

  it("is sent when the card closes", () => {
    const view = render(<Sheet />);
    saveText("New");
    type("Old");
    view.unmount();
    expect(bodies()).toEqual([{ next_action: "New" }, { next_action: "Old" }]);
  });

  it("shows no failure for the save it replaced", async () => {
    render(<Sheet />);
    saveText("New");
    saveText("Old");
    await land(1);
    await refuse(0);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("holds for an owner put back just before the card closes", async () => {
    vi.useFakeTimers();
    try {
      const view = render(<Sheet />);
      saveOwner("Ana");
      saveOwner("Unassigned");
      view.unmount();
      await land(0);
      await act(async () => { vi.runAllTimers(); });
      expect(bodies()).toEqual([{ owner_id: 2 }, { owner_id: null }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears the date's failure when the saved date is picked back", async () => {
    render(<Sheet />);
    saveDate("2026-12-10");
    await refuse(0);
    saveDate("2026-12-01");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it("does not send the same text again on blur while it is on its way", () => {
    render(<Sheet />);
    type("New");
    leave["page hide"]();
    fireEvent.blur(text());
    expect(requests).toHaveLength(1);
  });
});

describe("a refused save of the value the server still holds", () => {
  it("keeps its Retry when the save it was replacing lands afterwards", async () => {
    render(<Sheet />);
    saveText("New");
    saveText("Old");
    await refuse(1);
    await land(0);
    expect(text().value).toBe("Old");
    expect(screen.getByRole("alert")).toHaveTextContent("Your text is kept here.");
    await retry();
    await land(2);
    expect(server.next_action).toBe("Old");
  });
});
