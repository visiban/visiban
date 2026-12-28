import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AxiosError, type AxiosResponse } from "axios";
import CardExtensionSections, { CardExtensionSectionList } from "../components/Card/CardExtensionSections";
import { parseCardExtensionResult, parseCardExtensionSections } from "../components/Card/parseCardExtensionSections";
import { useCardExtensionSections } from "../components/Card/useCardExtensionSections";
import { fieldSaveFailureReason } from "../utils/fieldSaveFailure";
import * as cardsApi from "../api/cards";
import { filledAlerts, findFilledAlert } from "./findAlert";

vi.mock("../api/cards", () => ({ getCardExtensions: vi.fn(), updateCardExtension: vi.fn() }));
const get = vi.mocked(cardsApi.getCardExtensions);
const patch = vi.mocked(cardsApi.updateCardExtension);

type F = Record<string, unknown>;
const stage = (over: F = {}) => ({ key: "stage", label: "Stage", type: "choice", value: "Draft", choices: ["Draft", "Signed"], editable: true, ...over });
const amount = (over: F = {}) => ({ key: "amount", label: "Amount", type: "number", value: 12, display: "$12.00", editable: true, ...over });
const notes = (over: F = {}) => ({ key: "notes", label: "Notes", type: "text", value: "hi", editable: true, ...over });
const closes = (over: F = {}) => ({ key: "close", label: "Close", type: "date", value: "2026-12-01", editable: true, ...over });
const deal = (fields: F[], over: F = {}) => ({ id: "deal", title: "Deal", group: "about", fields, ...over });
const refused = (status: number, data: unknown) => new AxiosError("x", undefined, undefined, undefined, { status, data } as AxiosResponse);

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  get.mockReset();
  patch.mockReset();
});
afterEach(() => { vi.useRealTimers(); warn.mockRestore(); });

/** The hook as CardDetail uses it: a refresh signal, and failures handed over by rows that are gone. */
function Host({ signal = 0, onLate = () => {} }: { signal?: number; onLate?: (label: string, err: unknown) => void }) {
  const { sections, failed, save } = useCardExtensionSections(1, 2, signal);
  return (
    <div role="dialog" aria-label="Card" tabIndex={-1}>
      {failed && <p>failed</p>}
      <CardExtensionSectionList
        sections={sections}
        onSave={(s, f, v) => save(s.id, f.key, v)}
        onLateFailure={(_s, f, err) => onLate(f.label, err)}
      />
    </div>
  );
}
const type = (label: string, value: string) => fireEvent.change(screen.getByRole("textbox", { name: label }), { target: { value } });
const pick = async (choice: string) => {
  fireEvent.click(screen.getByRole("button", { name: /, Stage$/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: choice }));
};
const flush = () => act(async () => { await vi.advanceTimersByTimeAsync(700); });

describe("parsing `editable` and the PATCH answer (#2452)", () => {
  it.each([["true", true, true], ["false", false, undefined], ["a string", "true", undefined], ["1", 1, undefined], ["missing", undefined, undefined]])(
    "editable: %s", (_n, sent, kept) => {
      expect(parseCardExtensionSections({ sections: [deal([notes({ editable: sent })])] })[0].fields[0].editable).toBe(kept);
    },
  );

  it("reads a section, null for a section that is gone, and undefined for anything else", () => {
    expect(parseCardExtensionResult({ section: deal([notes()]) }, "deal")?.fields[0].value).toBe("hi");
    expect(parseCardExtensionResult({ section: null }, "deal")).toBeNull();
    expect(parseCardExtensionResult({ section: deal([notes()], { id: "other" }) }, "deal")).toBeUndefined();
    expect(parseCardExtensionResult({ section: deal([notes({ type: "url" })]) }, "deal")).toBeUndefined();
    expect(parseCardExtensionResult({}, "deal")).toBeUndefined();
    expect(parseCardExtensionResult(null, "deal")).toBeUndefined();
    for (const [text] of warn.mock.calls) expect(String(text)).not.toMatch(/Deal|Notes|hi\b/);
  });
});

describe("which fields get an editor (#2452)", () => {
  it("shows an editor for an editable field and text for the others, in one list", async () => {
    get.mockResolvedValue({ sections: [deal([notes(), stage({ editable: undefined }), amount({ editable: undefined })])] });
    render(<Host />);
    const region = await screen.findByRole("region", { name: "Deal" });
    expect(within(region).getByRole("textbox", { name: "Notes" })).toHaveValue("hi");
    expect(within(region).getByText("Draft").tagName).toBe("DD");
    expect(within(region).getByText("$12.00").tagName).toBe("DD");
    expect(within(region).queryByRole("button")).toBeNull();
  });

  it("edits `value`, not `display`, and shows an empty field as empty", async () => {
    get.mockResolvedValue({ sections: [deal([amount(), notes({ value: null })])] });
    render(<Host />);
    expect(await screen.findByRole("textbox", { name: "Amount" })).toHaveValue("12");
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveValue("");
    expect(screen.queryByText("$12.00")).toBeNull();
  });

  it("stays read-only for a caller that passes no save", () => {
    render(<CardExtensionSectionList sections={parseCardExtensionSections({ sections: [deal([notes()])] })} />);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("hi")).toBeInTheDocument();
  });
});

describe("saving a field (#2452)", () => {
  it("sends a number as a number, only that field, and says Saved", async () => {
    vi.useFakeTimers();
    get.mockResolvedValue({ sections: [deal([amount(), notes()])] });
    patch.mockResolvedValue({ section: deal([amount({ value: 15.5, display: "$15.50" }), notes()]) });
    render(<CardExtensionSections boardId={1} cardId={2} />);
    await flush();
    type("Amount", "15.5");
    await flush();
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledWith(1, 2, "deal", { values: { amount: 15.5 } });
    expect(screen.getByText("Saved")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("15.5");
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("clears with null, and sends a number too large to be one as typed, never as a clear", async () => {
    vi.useFakeTimers();
    get.mockResolvedValue({ sections: [deal([amount(), notes()])] });
    patch.mockImplementation(() => new Promise(() => {}));
    render(<Host />);
    await flush();
    type("Notes", "");
    await flush();
    expect(patch).toHaveBeenLastCalledWith(1, 2, "deal", { values: { notes: null } });
    // JSON has no Infinity: it would arrive as null and clear the field instead of being refused.
    type("Amount", "9".repeat(400));
    await flush();
    expect(patch).toHaveBeenLastCalledWith(1, 2, "deal", { values: { amount: "9".repeat(400) } });
  });

  it("saves a choice when it is picked and a date on leaving the field", async () => {
    get.mockResolvedValue({ sections: [deal([stage(), closes()])] });
    patch.mockResolvedValueOnce({ section: deal([stage({ value: "Signed" }), closes()]) });
    render(<Host />);
    await screen.findByRole("region", { name: "Deal" });
    await pick("Signed");
    await waitFor(() => expect(screen.getByRole("button", { name: "Signed, Stage" })).toBeInTheDocument());
    expect(patch).toHaveBeenCalledWith(1, 2, "deal", { values: { stage: "Signed" } });

    patch.mockResolvedValueOnce({ section: deal([stage({ value: "Signed" }), closes({ value: "2027-01-05" })]) });
    const date = screen.getByLabelText("Close");
    fireEvent.focus(date);
    fireEvent.change(date, { target: { value: "2027-01-05" } });
    expect(patch).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.blur(date); });
    expect(patch).toHaveBeenLastCalledWith(1, 2, "deal", { values: { close: "2027-01-05" } });
  });

  it.each([
    [400, { values: { stage: ["Choose one of the listed options."] } }, "Choose one of the listed options."],
    [400, { values: ["This value was not accepted."] }, "This value was not accepted."],
    [503, { detail: "This section could not be saved. Please try again.", code: "extension_failed" }, "This section could not be saved. Please try again."],
    [500, "<html>", "Something went wrong on the server. Please try again."],
  ])("a %i keeps the choice, says it was not saved and why, and does not read again", async (status, data, reason) => {
    get.mockResolvedValue({ sections: [deal([stage()])] });
    patch.mockRejectedValueOnce(refused(status, data));
    render(<Host />);
    await screen.findByRole("region", { name: "Deal" });
    await pick("Signed");
    const alert = await findFilledAlert();
    expect(alert).toHaveTextContent(reason);
    expect(screen.getByText("Couldn't save")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Signed, Stage" })).toHaveAttribute("aria-describedby", alert.id);
    expect(get).toHaveBeenCalledTimes(1);
    // The next save takes the reason away.
    patch.mockResolvedValueOnce({ section: deal([stage()]) });
    await pick("Draft");
    await waitFor(() => expect((filledAlerts()[0] ?? null)).toBeNull());
  });

  it("removes the section when the edit made it disappear, and keeps focus in the card", async () => {
    get.mockResolvedValue({ sections: [deal([stage()]), deal([notes()], { id: "other", title: "Other" })] });
    const answer = deferred<unknown>();
    patch.mockReturnValueOnce(answer.promise);
    render(<Host />);
    await screen.findByRole("region", { name: "Deal" });
    await pick("Signed");
    act(() => screen.getByRole("button", { name: /, Stage$/ }).focus());
    await act(async () => { answer.resolve({ section: null }); });
    expect(screen.queryByRole("region", { name: "Deal" })).toBeNull();
    expect(screen.getByRole("region", { name: "Other" })).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toHaveFocus();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it("keeps focus in the card when the section goes while its choice menu is open", async () => {
    get.mockResolvedValueOnce({ sections: [deal([stage()])] }).mockResolvedValueOnce({ sections: [] });
    const { rerender } = render(<Host />);
    await screen.findByRole("region", { name: "Deal" });
    fireEvent.click(screen.getByRole("button", { name: /, Stage$/ }));
    const option = await screen.findByRole("menuitem", { name: "Signed" });
    act(() => option.focus());
    expect(screen.getByRole("dialog")).not.toContainElement(option);
    rerender(<Host signal={1} />);
    await waitFor(() => expect(screen.queryByRole("region")).toBeNull());
    expect(screen.getByRole("dialog")).toHaveFocus();
  });

  it("shows no reason from a save a later one replaced, or once the field holds another value", async () => {
    get.mockResolvedValueOnce({ sections: [deal([stage()])] }).mockResolvedValueOnce({ sections: [deal([stage({ value: "Signed" })])] })
      .mockResolvedValue({ sections: [deal([stage()])] });
    const first = deferred<unknown>();
    patch.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ section: deal([stage({ value: "Signed" })]) });
    const { rerender } = render(<Host />);
    await screen.findByRole("region", { name: "Deal" });
    await pick("Draft");
    await pick("Signed");
    await act(async () => { first.reject(refused(400, { values: ["This value was not accepted."] })); });
    expect((filledAlerts()[0] ?? null)).toBeNull();

    patch.mockRejectedValueOnce(refused(400, { values: ["This value was not accepted."] }));
    await pick("Draft");
    expect(await findFilledAlert()).toHaveTextContent("This value was not accepted.");
    rerender(<Host signal={1} />);
    await waitFor(() => expect((filledAlerts()[0] ?? null)).toBeNull());
  });

  it("reads again after an answer it cannot use", async () => {
    get.mockResolvedValueOnce({ sections: [deal([stage()])] }).mockResolvedValueOnce({ sections: [deal([stage({ value: "Signed" })])] });
    patch.mockResolvedValueOnce({ section: "?" });
    render(<Host />);
    await screen.findByRole("region", { name: "Deal" });
    await pick("Signed");
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    expect((filledAlerts()[0] ?? null)).toBeNull();
  });

  // The right to edit, or the section, is gone: what is left is shown, and the failure is not lost with the row.
  it.each([
    [403, "a section that became read-only", { sections: [deal([stage({ editable: undefined })])] }, "You can't edit this section."],
    [404, "a section that is gone", { sections: [] }, "This section is no longer available on this card."],
  ])("a %i reads again and hands over the failure of %s", async (status, _n, after, reason) => {
    get.mockResolvedValueOnce({ sections: [deal([stage()])] }).mockResolvedValueOnce(after);
    patch.mockRejectedValueOnce(refused(status, { detail: status === 403 ? "You can't edit this section." : "No Card matches the given query." }));
    const onLate = vi.fn();
    render(<Host onLate={onLate} />);
    await screen.findByRole("region", { name: "Deal" });
    await pick("Signed");
    await waitFor(() => expect(onLate).toHaveBeenCalledTimes(1));
    expect(onLate.mock.calls[0][0]).toBe("Stage");
    expect(fieldSaveFailureReason(onLate.mock.calls[0][1])).toBe(reason);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("reading again (#2452)", () => {
  it("a new signal keeps what is shown until the answer, then shows it", async () => {
    get.mockResolvedValueOnce({ sections: [deal([notes({ editable: undefined })])] });
    const again = deferred<unknown>();
    get.mockReturnValueOnce(again.promise);
    const { rerender } = render(<Host />);
    await screen.findByText("hi");
    rerender(<Host signal={1} />);
    expect(get).toHaveBeenCalledTimes(2);
    expect(screen.getByText("hi")).toBeInTheDocument();
    await act(async () => { again.resolve({ sections: [deal([notes({ editable: undefined, value: "new" })])] }); });
    expect(screen.getByText("new")).toBeInTheDocument();
  });

  it("keeps the sections when that read fails, and recovers from a failed first read", async () => {
    get.mockResolvedValueOnce({ sections: [deal([notes({ editable: undefined })])] }).mockRejectedValueOnce(new Error("x"));
    const first = render(<Host />);
    await screen.findByText("hi");
    first.rerender(<Host signal={1} />);
    await act(async () => {});
    expect(screen.getByText("hi")).toBeInTheDocument();
    expect(screen.queryByText("failed")).toBeNull();
    first.unmount();

    get.mockRejectedValueOnce(new Error("x")).mockResolvedValueOnce({ sections: [deal([notes({ editable: undefined })])] });
    const second = render(<Host />);
    await screen.findByText("failed");
    second.rerender(<Host signal={1} />);
    await screen.findByText("hi");
    expect(screen.queryByText("failed")).toBeNull();
  });

  it.each(["answers", "fails"])("signals during a read become one more read after it %s", async (how) => {
    const first = deferred<unknown>();
    get.mockReturnValueOnce(first.promise).mockResolvedValueOnce({ sections: [deal([notes({ editable: undefined, value: "newest" })])] });
    const { rerender } = render(<Host />);
    for (const signal of [1, 2, 3]) rerender(<Host signal={signal} />);
    expect(get).toHaveBeenCalledTimes(1);
    await act(async () => { if (how === "fails") first.reject(new Error("x")); else first.resolve({ sections: [deal([notes({ value: "oldest" })])] }); });
    expect(await screen.findByText("newest")).toBeInTheDocument();
    expect(screen.queryByText("failed")).toBeNull();
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("drops a read that started before a save, and reads again once the save settled", async () => {
    get.mockResolvedValueOnce({ sections: [deal([stage()])] });
    const [stale, answer] = [deferred<unknown>(), deferred<unknown>()];
    get.mockReturnValueOnce(stale.promise).mockResolvedValueOnce({ sections: [deal([stage({ value: "Signed" })])] });
    patch.mockReturnValueOnce(answer.promise);
    const { rerender } = render(<Host />);
    await screen.findByRole("region", { name: "Deal" });
    rerender(<Host signal={1} />);
    await pick("Signed");
    await act(async () => { stale.resolve({ sections: [deal([stage()], { title: "Stale" })] }); });
    expect(screen.getByRole("region", { name: "Deal" })).toBeInTheDocument();
    // The echo of our own save, before its answer: it waits.
    rerender(<Host signal={2} />);
    expect(get).toHaveBeenCalledTimes(2);
    await act(async () => { answer.resolve({ section: deal([stage({ value: "Signed" })]) }); });
    expect(get).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("button", { name: "Signed, Stage" })).toBeInTheDocument();
  });

  // Each answer may lack the other save's value, so neither is shown; one read after both settles it.
  it("two overlapping saves never wind each other back", async () => {
    vi.useFakeTimers();
    // The last read is held open: once it lands it would hide a stale answer.
    const last = deferred<unknown>();
    get.mockResolvedValueOnce({ sections: [deal([notes(), amount()])] }).mockReturnValueOnce(last.promise);
    const [a, b] = [deferred<unknown>(), deferred<unknown>()];
    patch.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    render(<Host />);
    await flush();
    type("Notes", "new");
    await flush();
    type("Amount", "13");
    await flush();
    await act(async () => { b.resolve({ section: deal([notes({ value: "new" }), amount({ value: 13 })]) }); });
    await act(async () => { a.resolve({ section: deal([notes({ value: "new" }), amount({ value: 12 })]) }); });
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveValue("new");
    expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("13");
    expect(get).toHaveBeenCalledTimes(2);
    await act(async () => { last.resolve({ sections: [deal([notes({ value: "new" }), amount({ value: 13 })])] }); });
    expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("13");
  });

  it("keeps a draft when somebody else changes the field, and offers theirs", async () => {
    get.mockResolvedValueOnce({ sections: [deal([notes()])] }).mockResolvedValueOnce({ sections: [deal([notes({ value: "theirs" })])] });
    const { rerender } = render(<Host />);
    await screen.findByRole("region", { name: "Deal" });
    type("Notes", "mine");
    rerender(<Host signal={1} />);
    expect(await screen.findByText(/Changed elsewhere to "theirs"/)).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Notes" })).toHaveValue("mine");
  });

  it("sends what was still being typed when the card closes", async () => {
    get.mockResolvedValueOnce({ sections: [deal([notes()])] });
    patch.mockResolvedValueOnce({ section: deal([notes({ value: "last" })]) });
    const { unmount } = render(<Host />);
    await screen.findByRole("region", { name: "Deal" });
    type("Notes", "last");
    unmount();
    await act(async () => {});
    expect(patch).toHaveBeenCalledWith(1, 2, "deal", { values: { notes: "last" } });
    expect(get).toHaveBeenCalledTimes(1);
  });
});
