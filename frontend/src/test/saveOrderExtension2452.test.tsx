import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { updateCardExtension } from "../api/cards";
import { ChangedElsewhereError } from "../utils/fieldSaveFailure";

/** Two quick saves of one extension field (#2452), through the real API layer and a stand-in server, as #3523. */
type Values = Record<string, string | number | null>;
let stored: Values;
let gone = false;
let reads = 0;
let requests: { url: string; values: Values; config?: unknown; land: () => void; refuse: () => void }[] = [];
/** A card of its own for each test: which fields last failed is remembered for the page. */
let cardId = 100;

const section = () => ({ id: "deal", title: "Deal", group: "about", fields: Object.entries(stored).map(([key, value]) => ({ key, label: key, type: "text", value })) });
vi.mock("../api/client", () => ({
  default: {
    get: () => { reads += 1; return Promise.resolve({ data: { sections: gone ? [] : [section()] } }); },
    patch: (url: string, body: { values: Values }, config?: unknown) => new Promise((resolve, reject) => {
      requests.push({
        url, values: body.values, config,
        land: () => { stored = { ...stored, ...body.values }; resolve({ data: { section: section() } }); },
        refuse: () => reject(new Error("offline")),
      });
    }),
  },
}));

const land = (i: number) => act(async () => { requests[i].land(); });
const setVisibility = (state: "hidden" | "visible") => {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
};
const save = (values: Values, ext = "deal") => {
  const saving = updateCardExtension(3, cardId, ext, { values });
  saving.catch(() => {});
  return saving;
};
const sent = () => requests.map((r) => r.values);

beforeEach(() => { stored = { stage: "Draft", owner: null }; gone = false; reads = 0; requests = []; cardId += 1; });
afterEach(async () => {
  setVisibility("visible");
  for (const r of requests) await act(async () => { r.refuse(); });
});

/** "A" then "B", which overtakes it as the page hides. */
const overtake = async () => {
  void save({ stage: "A" });
  const last = save({ stage: "B" });
  act(() => { setVisibility("hidden"); });
  await land(1);
  return { last };
};

describe("saves of one extension field (#2452)", () => {
  it("go out one at a time, with no reread", async () => {
    const both = [save({ stage: "A" }), save({ stage: "B" })];
    expect(requests[0].url).toBe(`/api/v1/boards/3/cards/${cardId}/extensions/deal/`);
    expect(sent()).toEqual([{ stage: "A" }]);
    await land(0);
    await land(1);
    await Promise.all(both);
    expect(sent()).toEqual([{ stage: "A" }, { stage: "B" }]);
    expect(reads).toBe(0);
  });

  it("do not hold back another field or another section", () => {
    void save({ stage: "A" });
    void save({ owner: "Ana" });
    void save({ stage: "A" }, "other");
    expect(requests).toHaveLength(3);
  });

  it("sends the last one again when the earlier one landed after it", async () => {
    const { last } = await overtake();
    await land(0);
    expect(sent()).toEqual([{ stage: "A" }, { stage: "B" }, { stage: "B" }]);
    await land(2);
    await last;
    expect(stored.stage).toBe("B");
    expect(reads).toBe(1);
  });

  it("does not repeat it over somebody else's change", async () => {
    const { last } = await overtake();
    requests[0].land();
    stored = { ...stored, stage: "theirs" };
    await act(async () => {});
    await expect(last).rejects.toBeInstanceOf(ChangedElsewhereError);
    expect(sent()).toHaveLength(2);
  });

  it("leaves it when the section is gone", async () => {
    const { last } = await overtake();
    gone = true;
    await land(0);
    await expect(last).resolves.toBeTruthy();
    expect(sent()).toHaveLength(2);
  });
});
