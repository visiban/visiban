import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import CardItem from "../components/Card/CardItem";
import CardDimensionsSection from "../components/Card/CardDimensionsSection";
import { ToastContext } from "../contexts/useToast";
import { checkOptions } from "../utils/dimensionChips";
import type { ToastInput } from "../utils/toastQueue";
import type { BoardFull, Card, CustomFieldDefinition } from "../types";
import { pickOption } from "./pickOption";

// #3491: a check's value is set from its chip on the card face and from its block in the card sheet.
const updateCard = vi.fn();
const getCard = vi.fn();
vi.mock("../api/cards", () => ({
  updateCard: (...a: unknown[]) => updateCard(...a),
  getCard: (...a: unknown[]) => getCard(...a),
  getCardActivities: () => Promise.resolve([]),
  putDimensionPlan: vi.fn(),
}));
vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({ attributes: { role: "group", tabIndex: 0 }, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}));

const def = (id: number, name: string, extra: Partial<CustomFieldDefinition> = {}) => ({
  id, uid: `cf${id}`, name, field_type: "dropdown", choices: ["Pending", "Approved", "Waived"], position: id, is_dimension: true,
  show_on_card: true, choice_resolutions: { Approved: "satisfied", Waived: "not_applicable" }, choice_colors: {}, ...extra,
}) as unknown as CustomFieldDefinition;
const legal = def(1, "Legal");
const security = def(2, "Security");

const makeCard = (values: Record<number, string> = {}, extra: Partial<Card> = {}) => ({
  id: 7, uid: "carduid00007", column: 10, swimlane: 20, title: "Acme renewal", description: "", priority: "none", assignee: null,
  labels: [], due_date: null, weight: 1, position: 0, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1,
  blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: "", dimension_plans: [], dimension_states: [],
  custom_field_values: Object.entries(values).map(([k, v]) => ({ field_definition: Number(k), value: v })), ...extra,
}) as unknown as Card;

const deferred = <T,>() => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

beforeEach(() => { updateCard.mockReset(); getCard.mockReset(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("checkOptions", () => {
  it("offers Not set first, says what a choice counts as unless its text does, and keeps an unknown stored value", () => {
    const options = checkOptions(def(1, "Legal", { choices: ["Pending", "Done"], choice_resolutions: { Done: "satisfied" } }), "Old");
    expect(options.map((o) => [o.value, o.label, o.state, o.description])).toEqual([
      ["", "Not set", "open", "Counts as open"],
      ["Pending", "Pending", "open", "Counts as open"],
      ["Done", "Done", "done", undefined],
      ["Old", "Old", "open", "No longer a choice. Counts as open."],
    ]);
  });
});

describe("the chip on the card face", () => {
  const notify = vi.fn<(i: ToastInput) => number>(() => 1);
  const dismiss = vi.fn();
  const onCardUpdated = vi.fn();
  const onClick = vi.fn();
  beforeEach(() => { notify.mockClear(); dismiss.mockClear(); onCardUpdated.mockClear(); onClick.mockClear(); });
  const ui = (card: Card, props: Partial<React.ComponentProps<typeof CardItem>> = {}) => (
    <ToastContext.Provider value={{ notify, dismiss }}>
      <CardItem card={card} customFieldDefinitions={[legal, security]} boardId={3} onCardUpdated={onCardUpdated} onClick={onClick} {...props} />
    </ToastContext.Provider>
  );
  const chip = (name: string | RegExp) => screen.getByRole("button", { name });
  const list = () => screen.queryByRole("listbox");

  it("is a button only for someone who can edit the card", () => {
    const { rerender } = render(ui(makeCard()));
    expect(chip("Legal: not set")).toHaveAttribute("title", "Legal: not set. Select to change.");
    expect(chip("Legal: not set")).toHaveAttribute("aria-haspopup", "listbox");
    rerender(ui(makeCard(), { onCardUpdated: undefined }));
    expect(screen.queryByRole("button", { name: /Legal/ })).not.toBeInTheDocument();
    expect(screen.getByText("Legal: not set").closest("li")).toHaveAttribute("title", "Legal: not set.");
  });

  it("is never a button when the swimlane marks it not applicable, and says why", () => {
    render(ui(makeCard(), { laneNotApplicableIds: [1], trackStates: [{ id: 2, name: "Security", state: "not_applicable", fromLane: true }] }));
    expect(screen.queryByRole("button", { name: /Legal|Security/ })).not.toBeInTheDocument();
    for (const name of ["Legal", "Security"]) {
      expect(screen.getByTitle(`${name}: not applicable for this swimlane. The swimlane sets this, so it can't be changed here.`)).toBeInTheDocument();
    }
  });

  it("leaves the card's accessible name the same with or without edit rights", () => {
    const { rerender } = render(ui(makeCard({ 2: "Approved" })));
    expect(screen.getByRole("group", { name: /Pinned items to finish\. Legal: not set Security: done/ })).toBeInTheDocument();
    rerender(ui(makeCard({ 2: "Approved" }), { onCardUpdated: undefined }));
    expect(screen.getByRole("group", { name: /Pinned items to finish\. Legal: not set Security: done/ })).toBeInTheDocument();
  });

  it("keeps the editable look, with no control, on the drag overlay", () => {
    const { container } = render(<CardItem card={makeCard()} customFieldDefinitions={[legal]} overlay canEdit />);
    expect(screen.queryByRole("button", { name: /Legal/ })).not.toBeInTheDocument();
    expect(container.querySelector("[data-dimension-state]")!.className).toContain("min-h-11");
  });

  it("opens by click, Enter and Space without opening the card, and closes on a second click", () => {
    render(ui(makeCard()));
    fireEvent.click(chip("Legal: not set"));
    expect(screen.getByRole("listbox", { name: "Value of Legal" })).toBeInTheDocument();
    expect(chip("Legal: not set")).toHaveAttribute("aria-expanded", "true");
    fireEvent.mouseDown(chip("Legal: not set"));
    fireEvent.click(chip("Legal: not set"));
    expect(list()).not.toBeInTheDocument();
    for (const key of ["Enter", " "]) {
      fireEvent.keyDown(chip("Legal: not set"), { key });
      expect(list()).toBeInTheDocument();
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
      expect(list()).not.toBeInTheDocument();
    }
    fireEvent.keyDown(chip("Legal: not set"), { key: "Enter", repeat: true });
    fireEvent.keyDown(chip("Legal: not set"), { key: "a" });
    expect(list()).not.toBeInTheDocument();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("does not open from the click that ends a long press", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      render(ui(makeCard()));
      const button = chip("Legal: not set");
      fireEvent.pointerDown(button, { pointerType: "touch", clientX: 5, clientY: 5 });
      vi.setSystemTime(Date.now() + 600);
      fireEvent.pointerUp(button, { pointerType: "touch", clientX: 5, clientY: 5 });
      fireEvent.click(button);
      expect(list()).not.toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it("sends only the picked field, draws the pick at once, and ignores the chip until the reply", async () => {
    const save = deferred<Card>();
    updateCard.mockReturnValue(save.promise);
    render(ui(makeCard({ 2: "Approved" })));
    fireEvent.click(chip("Legal: not set"));
    fireEvent.click(screen.getByRole("option", { name: "Approved" }));
    expect(updateCard).toHaveBeenCalledWith(3, 7, { custom_field_values: [{ field_definition: 1, value: "Approved" }] });
    const pending = chip("Legal: done");
    expect(pending).toHaveAttribute("aria-busy", "true");
    expect(pending).toHaveAttribute("aria-disabled", "true");
    expect(pending).toHaveAttribute("title", "Legal: done. Saving…");
    expect(pending).toHaveFocus();
    fireEvent.click(pending);
    expect(list()).not.toBeInTheDocument();
    const updated = makeCard({ 1: "Approved", 2: "Approved" });
    await act(async () => { save.resolve(updated); });
    expect(onCardUpdated).toHaveBeenCalledWith(updated);
    expect(notify).not.toHaveBeenCalled();
  });

  it("clears a check in its column with Not set, and sends nothing for the current value", async () => {
    updateCard.mockResolvedValue(makeCard());
    render(ui(makeCard({ 1: "Approved" }), { trackStates: [{ id: 1, name: "Legal", state: "done", fromLane: false }] }));
    fireEvent.click(chip("Legal: done"));
    fireEvent.click(screen.getByRole("option", { name: "Approved" }));
    expect(updateCard).not.toHaveBeenCalled();
    fireEvent.click(chip("Legal: done"));
    fireEvent.click(screen.getByRole("option", { name: "Not set" }));
    expect(updateCard).toHaveBeenCalledWith(3, 7, { custom_field_values: [{ field_definition: 1, value: "" }] });
    expect(chip("Legal: not set")).toBeInTheDocument();
    await act(async () => {});
  });

  const failPick = async (error: unknown, card = makeCard()) => {
    updateCard.mockRejectedValueOnce(error);
    const view = render(ui(card));
    fireEvent.click(chip("Legal: not set"));
    fireEvent.click(screen.getByRole("option", { name: "Approved" }));
    await waitFor(() => expect(notify).toHaveBeenCalled());
    return { ...view, toast: notify.mock.calls[0][0] };
  };

  it("goes back and offers Retry when the save fails; Retry resends and clears the toast", async () => {
    const { toast } = await failPick(new Error("net"));
    expect(chip("Legal: not set")).not.toHaveAttribute("aria-busy");
    expect(toast).toMatchObject({ key: "check-save-7-1", variant: "danger", title: "Couldn't change Legal to Approved.", action: { label: "Retry" } });
    updateCard.mockResolvedValueOnce(makeCard({ 1: "Approved" }));
    await act(async () => { await toast.action!.onAction(); });
    expect(updateCard).toHaveBeenCalledTimes(2);
    expect(dismiss).toHaveBeenCalledWith("check-save-7-1");
  });

  it("a new pick dismisses the old failure toast before its own save answers", async () => {
    await failPick(new Error("net"));
    dismiss.mockClear();
    const save = deferred<Card>();
    updateCard.mockReturnValueOnce(save.promise);
    fireEvent.click(chip("Legal: not set"));
    fireEvent.click(screen.getByRole("option", { name: "Waived" }));
    expect(dismiss).toHaveBeenCalledWith("check-save-7-1");
    await act(async () => { save.resolve(makeCard({ 1: "Waived" })); });
  });

  it("Retry sends nothing once someone else has changed the value", async () => {
    const { toast, rerender } = await failPick(new Error("net"));
    rerender(ui(makeCard({ 1: "Waived" }, { version: 2 })));
    await act(async () => { await toast.action!.onAction(); });
    expect(updateCard).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith("check-save-7-1");
  });

  it("Retry re-reads the card when its face is gone, and leaves the toast when that read fails", async () => {
    const { toast, unmount } = await failPick(new Error("net"));
    unmount();
    dismiss.mockClear();
    getCard.mockRejectedValueOnce(new Error("net"));
    await toast.action!.onAction();
    expect(dismiss).not.toHaveBeenCalled();
    getCard.mockResolvedValueOnce(makeCard({ 1: "Waived" }));
    await toast.action!.onAction();
    expect(updateCard).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith("check-save-7-1");
  });

  it("Retry does not replace a change that landed while the failed save was in flight", async () => {
    const save = deferred<Card>();
    updateCard.mockReturnValueOnce(save.promise);
    const { rerender } = render(ui(makeCard()));
    fireEvent.click(chip("Legal: not set"));
    fireEvent.click(screen.getByRole("option", { name: "Approved" }));
    rerender(ui(makeCard({ 1: "Waived" }, { version: 2 })));
    await act(async () => { save.reject(new Error("net")); });
    await act(async () => { await notify.mock.calls[0][0].action!.onAction(); });
    expect(updateCard).toHaveBeenCalledTimes(1);
  });

  it("a pinned dropdown on the same card also sends only its own field", async () => {
    updateCard.mockResolvedValue(makeCard());
    const stage = def(5, "Region", { is_dimension: false, choices: ["EU"] });
    render(ui(makeCard({ 1: "Pending" }), { customFieldDefinitions: [legal, stage] }));
    fireEvent.click(chip(/^Region/));
    fireEvent.click(screen.getByRole("option", { name: "EU" }));
    expect(updateCard).toHaveBeenCalledWith(3, 7, { custom_field_values: [{ field_definition: 5, value: "EU" }] });
    await act(async () => {});
  });

  it("names the ownership rule on a 403, with no Retry", async () => {
    const { toast } = await failPick({ response: { status: 403, data: {} } });
    expect(toast.title).toBe("Only the card's creator or an admin can change Legal.");
    expect(toast.action).toBeUndefined();
  });

  it("closes when the swimlane rule arrives while the list is open, and keeps focus on the card", () => {
    const { rerender } = render(ui(makeCard()));
    fireEvent.click(chip("Legal: not set"));
    rerender(ui(makeCard(), { laneNotApplicableIds: [1] }));
    expect(list()).not.toBeInTheDocument();
    expect(document.querySelector("[data-card-id='7']")).toHaveFocus();
  });
});

describe("the value picker in the card sheet", () => {
  const board = {
    id: 3, custom_field_definitions: [legal, security], columns: [], members: [],
    swimlanes: [{ id: 20, name: "APAC", not_applicable_field_ids: [] }],
  } as unknown as BoardFull;
  const onSaveValue = vi.fn();
  beforeEach(() => { onSaveValue.mockReset().mockResolvedValue(undefined); });
  const ui = (card: Card, props: Partial<React.ComponentProps<typeof CardDimensionsSection>> = {}) => (
    <CardDimensionsSection board={board} card={card} canEdit onCardUpdated={vi.fn()} onSaveValue={onSaveValue} {...props} />
  );
  const picker = (name = "Legal") => screen.getByRole("combobox", { name: (n) => n.endsWith(`Value of ${name}`) });

  it("saves the picked value and says so", async () => {
    render(ui(makeCard()));
    pickOption(picker(), "Approved");
    expect(onSaveValue).toHaveBeenCalledWith(1, "Approved");
    expect(picker()).toHaveTextContent("Approved");
    expect(await screen.findByText("Value saved")).toHaveAttribute("role", "status");
  });

  it("holds a second pick until the first lands and sends only the latest", async () => {
    const first = deferred<void>();
    onSaveValue.mockReturnValueOnce(first.promise);
    const { rerender } = render(ui(makeCard()));
    pickOption(picker(), "Pending");
    pickOption(picker(), "Waived");
    pickOption(picker(), "Approved");
    expect(onSaveValue).toHaveBeenCalledTimes(1);
    rerender(ui(makeCard({ 1: "Pending" })));
    await act(async () => { first.resolve(); });
    await waitFor(() => expect(onSaveValue).toHaveBeenCalledTimes(2));
    expect(onSaveValue).toHaveBeenLastCalledWith(1, "Approved");
  });

  it("still sends a queued pick back to the first value when the sheet closes meanwhile", async () => {
    const first = deferred<void>();
    onSaveValue.mockReturnValueOnce(first.promise);
    const { unmount } = render(ui(makeCard({ 1: "Pending" })));
    pickOption(picker(), "Approved");
    pickOption(picker(), "Pending");
    unmount();
    await act(async () => { first.resolve(); });
    await waitFor(() => expect(onSaveValue).toHaveBeenCalledTimes(2));
    expect(onSaveValue).toHaveBeenLastCalledWith(1, "Pending");
  });

  it("goes back on a failure and retries from the line, moving focus to the picker, or on reconnect", async () => {
    onSaveValue.mockRejectedValueOnce(new Error("net")).mockRejectedValueOnce(new Error("net"));
    render(ui(makeCard({ 2: "Approved" })));
    pickOption(picker("Security"), "Not set");
    const alert = await screen.findByText("Couldn't change the value to Not set, so it is back to Approved.");
    expect(picker("Security")).toHaveTextContent("Approved");
    // Security is done, so its block is collapsed: the line still shows.
    expect(screen.getByRole("button", { name: "Security" })).toHaveAttribute("aria-expanded", "false");
    const retry = within(alert.parentElement!).getByRole("button", { name: "Retry" });
    retry.focus();
    await act(async () => { fireEvent.click(retry); });
    expect(picker("Security")).toHaveFocus();
    expect(onSaveValue).toHaveBeenCalledTimes(2);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(onSaveValue).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(/Couldn't change the value/)).not.toBeInTheDocument();
  });

  it("drops the failure line when the value changes elsewhere", async () => {
    onSaveValue.mockRejectedValueOnce(new Error("net"));
    const { rerender } = render(ui(makeCard()));
    pickOption(picker(), "Approved");
    await screen.findByText(/Couldn't change the value to Approved/);
    rerender(ui(makeCard({ 1: "Waived" })));
    expect(screen.queryByText(/Couldn't change the value/)).not.toBeInTheDocument();
  });

  it("shows no Retry line when the value changes while the failing save is in flight", async () => {
    const save = deferred<void>();
    onSaveValue.mockReturnValueOnce(save.promise);
    const { rerender } = render(ui(makeCard()));
    pickOption(picker(), "Approved");
    rerender(ui(makeCard({ 1: "Waived" })));
    await act(async () => { save.reject(new Error("net")); });
    expect(screen.queryByText(/Couldn't change the value/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("a 403 disables the block and explains, without Retry", async () => {
    onSaveValue.mockRejectedValueOnce({ response: { status: 403, data: {} } });
    render(ui(makeCard({ 1: "Approved" })));
    pickOption(picker(), "Waived");
    expect(await screen.findByText("Only the card's creator or an admin can edit this. Your change was not saved.")).toBeInTheDocument();
    expect(picker()).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("does not move the block when its check becomes done, and puts a new check last", () => {
    const names = () => screen.getAllByTestId(/^dimension-block-/).map((b) => b.dataset.testid);
    const { rerender } = render(ui(makeCard()));
    expect(names()).toEqual(["dimension-block-1", "dimension-block-2"]);
    rerender(ui(makeCard({ 1: "Approved" })));
    expect(names()).toEqual(["dimension-block-1", "dimension-block-2"]);
    rerender(ui(makeCard({ 1: "Approved" }), { board: { ...board, custom_field_definitions: [def(3, "Budget", { position: 0 }), legal, security] } as BoardFull }));
    expect(names()).toEqual(["dimension-block-1", "dimension-block-2", "dimension-block-3"]);
    rerender(ui(makeCard({ 1: "Approved" }), { board: { ...board, custom_field_definitions: [security] } as BoardFull }));
    expect(names()).toEqual(["dimension-block-2"]);
  });

  it("with 12 checks, a check just done stays in place and a folded one that opens again shows", () => {
    const many = { ...board, custom_field_definitions: Array.from({ length: 12 }, (_, i) => def(i + 1, `Check ${i + 1}`)) } as BoardFull;
    const { rerender } = render(ui(makeCard({ 5: "Approved" }), { board: many }));
    expect(screen.queryByTestId("dimension-block-5")).not.toBeInTheDocument();
    rerender(ui(makeCard({ 1: "Approved", 5: "Approved" }), { board: many }));
    expect(screen.getByTestId("dimension-block-1")).toBeInTheDocument();
    rerender(ui(makeCard({ 1: "Approved" }), { board: many }));
    expect(screen.getByTestId("dimension-block-5")).toBeInTheDocument();
  });

  it("offers a stored value that is no longer a choice, last", () => {
    render(ui(makeCard({ 1: "Old" })));
    expect(picker()).toHaveTextContent("Old");
    fireEvent.click(picker());
    const options = screen.getAllByRole("option");
    expect(options.at(-1)).toHaveTextContent("OldNo longer a choice. Counts as open.");
  });

  it("read-only: the value shows only when it says more than the state", () => {
    render(ui(makeCard({ 1: "Approved" }), { canEdit: false }));
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("dimension-block-1")).getByText("Approved")).toBeInTheDocument();
    expect(within(screen.getByTestId("dimension-block-2")).getAllByText("Not set")).toHaveLength(1);
  });

  it("a swimlane rule leaves no picker and says why while the block is collapsed", () => {
    const lane = { ...board, swimlanes: [{ id: 20, name: "APAC", not_applicable_field_ids: [1] }] } as unknown as BoardFull;
    render(ui(makeCard({ 1: "Pending" }), { board: lane }));
    const block = within(screen.getByTestId("dimension-block-1"));
    expect(block.queryByRole("combobox")).not.toBeInTheDocument();
    expect(block.getByRole("button", { name: "Legal" })).toHaveAttribute("aria-expanded", "false");
    expect(block.getByText(/The APAC swimlane marks this not applicable, so its value can't be changed here\. This card's own value, Pending, is kept/)).toBeInTheDocument();
  });
});
