import { describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BoardUser, CardChecklistItem, CardChildRow, CardChildrenRead } from "../types";
import {
  NEXT_ACTION_RULE,
  NEXT_ACTION_RULE_NO_CHILDREN,
  firstOpenChecklistItem,
  nextActionSourceLine,
  resolveNextAction,
} from "../components/Card/nextAction";
import { NextActionPanel } from "../components/Card/NextActionPanel";
import { LINKED_CARD_HIDDEN } from "../components/Card/cardParent";
import { filledAlert, filledAlerts } from "./findAlert";

const user = (id: number, name: string) => ({ id, username: name, display_name: name }) as unknown as BoardUser;

const item = (id: number, over: Partial<CardChecklistItem> = {}): CardChecklistItem => ({
  id,
  text: `Item ${id}`,
  is_checked: false,
  position: id,
  created_by: null,
  assignee: null,
  due_date: null,
  ...over,
});

const child = (id: number, over: Partial<CardChildRow> = {}): CardChildRow =>
  ({ id, title: `Child ${id}`, column_id: 1, column_name: "Doing", archived: false, position: id, due_date: null, ...over }) as CardChildRow;

const children = (rows: CardChildRow[], over: Partial<CardChildrenRead> = {}): CardChildrenRead =>
  ({
    count: rows.length,
    visible: true,
    offset: 0,
    limit: 50,
    results: rows,
    board: { columns: [{ id: 1, is_done: false }, { id: 9, is_done: true }] },
    ...over,
  }) as unknown as CardChildrenRead;

describe("resolveNextAction (#2893)", () => {
  it("prefers the typed value over everything", () => {
    const a = resolveNextAction({ typed: "  Call Jae ", checklist: [item(1)], ownerId: 1, children: children([child(1)]) });
    expect(a).toEqual({ kind: "typed", text: "Call Jae" });
    expect(nextActionSourceLine(a)).toBe("typed on this card");
  });

  it("falls back to the owner's open checklist item first, then by due date", () => {
    const items = [
      item(1, { is_checked: true, assignee: user(7, "Jae") }),
      item(2, { due_date: "2026-12-01" }),
      item(3, { assignee: user(7, "Jae"), due_date: "2026-12-09" }),
      item(4, { assignee: user(7, "Jae"), due_date: "2026-12-04" }),
    ];
    const a = resolveNextAction({ typed: "", checklist: items, ownerId: 7, children: null });
    expect(a.kind).toBe("checklist");
    if (a.kind !== "checklist") return;
    expect(a.item.id).toBe(4);
    expect(nextActionSourceLine(a)).toBe("checklist item 4 of 4 · Jae · due Dec 4");
  });

  it("orders by due date (no date last) when the owner has no items", () => {
    const items = [item(1), item(2, { due_date: "2026-12-05" })];
    expect(firstOpenChecklistItem(items, null)?.id).toBe(2);
    expect(firstOpenChecklistItem([item(1, { is_checked: true })], null)).toBeNull();
  });

  it("falls back to the first open child by due date, skipping done and archived", () => {
    const rows = [
      child(1, { column_id: 9, due_date: "2026-11-01" }),
      child(2, { archived: true, due_date: "2026-11-02" }),
      child(3, { due_date: "2026-12-10" }),
      child(4, { due_date: "2026-12-03" }),
    ];
    const a = resolveNextAction({ typed: "", checklist: [], ownerId: null, children: children(rows) });
    expect(a).toMatchObject({ kind: "child", text: "Child 4" });
    expect(nextActionSourceLine(a)).toBe("child card · Doing · due Dec 3");
  });

  it("names no child on a board the viewer cannot open", () => {
    const a = resolveNextAction({
      typed: "",
      checklist: [],
      ownerId: null,
      children: children([], { count: 2, visible: false }),
    });
    expect(a).toEqual({ kind: "hidden-child", text: LINKED_CARD_HIDDEN });
    expect(nextActionSourceLine(a)).toBeNull();
  });

  it("is none with no source, and with only closed children", () => {
    expect(resolveNextAction({ typed: undefined, checklist: [], ownerId: null, children: undefined })).toEqual({ kind: "none" });
    const closed = children([child(1, { column_id: 9 })]);
    expect(resolveNextAction({ typed: "", checklist: [], ownerId: null, children: closed })).toEqual({ kind: "none" });
    expect(nextActionSourceLine({ kind: "none" })).toBeNull();
  });
});

describe("NextActionPanel (#2893)", () => {
  it("shows the value as plain text, the source and the rule", () => {
    render(<NextActionPanel action={{ kind: "typed", text: "https://example.com" }} typed="https://example.com" canEdit={false} onSave={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Next action" })).toBeInTheDocument();
    expect(screen.getByText("https://example.com").closest("a")).toBeNull();
    expect(screen.getByText(NEXT_ACTION_RULE)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("drops the child-card clause when the card cannot have children (#3287)", () => {
    render(<NextActionPanel action={{ kind: "none" }} typed="" canEdit={false} withChildren={false} onSave={vi.fn()} />);
    expect(screen.getByText(NEXT_ACTION_RULE_NO_CHILDREN)).toBeInTheDocument();
    expect(screen.queryByText(/child card/)).toBeNull();
    expect(NEXT_ACTION_RULE).toMatch(/first open child card/);
  });

  it("viewers see Not set and no controls", () => {
    render(<NextActionPanel action={{ kind: "none" }} typed="" canEdit={false} onSave={vi.fn()} onCheckItem={vi.fn()} />);
    expect(screen.getByText("Not set")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("a failed children read shows the failure and Retry, never Not set (#2905)", () => {
    const onRetry = vi.fn();
    const { rerender } = render(<NextActionPanel action={{ kind: "none" }} typed="" canEdit={false} onSave={vi.fn()} failed onRetry={onRetry} />);
    expect(filledAlert()).toHaveTextContent("Failed to load the next action. Please try again.");
    expect(screen.queryByText("Not set")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
    // A value found before the children (typed or checklist) still shows: the failure does not matter then.
    rerender(<NextActionPanel action={{ kind: "typed", text: "Ship it" }} typed="Ship it" canEdit={false} onSave={vi.fn()} failed onRetry={onRetry} />);
    expect(screen.getByText("Ship it")).toBeInTheDocument();
    expect((filledAlerts()[0] ?? null)).toBeNull();
    // While loading, the loading text wins over a stale failure.
    rerender(<NextActionPanel action={{ kind: "none" }} typed="" canEdit={false} onSave={vi.fn()} failed loading />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("an editor types one and saves it on Enter", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<NextActionPanel action={{ kind: "none" }} typed="" canEdit onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "Add next action" }));
    const input = screen.getByRole("textbox", { name: "Next action" });
    expect(input).toHaveAttribute("maxLength", "200");
    fireEvent.change(input, { target: { value: " Draft the plan " } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("Draft the plan"));
  });

  it("Escape cancels without saving, and a failed save says so", async () => {
    const onSave = vi.fn().mockRejectedValue(new Error("boom"));
    render(<NextActionPanel action={{ kind: "typed", text: "Old" }} typed="Old" canEdit onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit next action" }));
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Edit next action" })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Edit next action" }));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "New" } });
    fireEvent.blur(input);
    await waitFor(() => expect(filledAlert()).toHaveTextContent("Couldn't save the next action. Please try again."));
    // The editor stays open with the draft, tied to the error, which clears on typing.
    expect(input).toHaveValue("New");
    expect(input).toHaveAttribute("aria-describedby");
    fireEvent.change(input, { target: { value: "Newer" } });
    expect((filledAlerts()[0] ?? null)).toBeNull();
  });

  it("ticks the checklist item it came from", () => {
    const onCheckItem = vi.fn();
    const it3 = item(3, { text: "Write tests" });
    render(
      <NextActionPanel action={{ kind: "checklist", text: "Write tests", item: it3, index: 3, total: 5 }} typed="" canEdit onSave={vi.fn()} onCheckItem={onCheckItem} />,
    );
    const box = screen.getByRole("checkbox", { name: "Mark done: Write tests" });
    fireEvent.click(box);
    expect(onCheckItem).toHaveBeenCalledWith(3);
    expect(box).not.toBeChecked();
    expect(screen.getByText("checklist item 3 of 5")).toBeInTheDocument();
  });

  it("shows Loading while sources settle", () => {
    render(<NextActionPanel action={{ kind: "none" }} typed="" canEdit={false} loading onSave={vi.fn()} />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it("gives a viewer no checklist checkbox even when onCheckItem is passed", () => {
    const it3 = item(3, { text: "Write tests" });
    render(
      <NextActionPanel action={{ kind: "checklist", text: "Write tests", item: it3, index: 3, total: 5 }} typed="" canEdit={false} onSave={vi.fn()} onCheckItem={vi.fn()} />,
    );
    expect(screen.getByText("Write tests")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("shows Loading, not the child's title, while the checklist is still loading", () => {
    const { rerender } = render(
      <NextActionPanel action={{ kind: "child", text: "Child 1", child: child(1) }} typed="" canEdit loading onSave={vi.fn()} />,
    );
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByText("Child 1")).toBeNull();
    rerender(<NextActionPanel action={{ kind: "typed", text: "Typed" }} typed="Typed" canEdit loading onSave={vi.fn()} />);
    expect(screen.getByText("Typed")).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).toBeNull();
  });
});

describe("ticking the source item follows its own rule (#3089)", () => {
  const action = { kind: "checklist" as const, text: "Item 1", item: item(1), index: 1, total: 1 };

  it.each([[true, 1], [false, 0]])("canCheck %s shows %i checkbox even with canEdit false", (allowed, count) => {
    render(<NextActionPanel action={action} typed="" canEdit={false} canCheck={() => allowed} onSave={vi.fn()} onCheckItem={vi.fn()} />);
    expect(screen.queryAllByRole("checkbox")).toHaveLength(count);
  });
});

describe("NextActionPanel, value changed elsewhere (#3361)", () => {
  const panel = (typed: string, onSave: (v: string) => Promise<void>) => (
    <NextActionPanel action={{ kind: "typed", text: typed }} typed={typed} canEdit onSave={onSave} />
  );
  const open = (onSave = vi.fn().mockResolvedValue(undefined)) => {
    const view = render(panel("Old", onSave));
    fireEvent.click(screen.getByRole("button", { name: "Edit next action" }));
    return { ...view, onSave, input: screen.getByRole("textbox") as HTMLInputElement };
  };

  it("follows their value into an untouched draft, and does not save over it", () => {
    const { rerender, onSave, input } = open();
    rerender(panel("Theirs", onSave));
    expect(input.value).toBe("Theirs");
    fireEvent.blur(input);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps a typed draft and offers theirs without saving it on the way", () => {
    const { rerender, onSave, input } = open();
    fireEvent.change(input, { target: { value: "Mine" } });
    rerender(panel("Theirs", onSave));
    expect(input.value).toBe("Mine");
    expect(screen.getByRole("status")).toHaveTextContent('Changed elsewhere to "Theirs". Saving replaces it.');
    const theirs = screen.getByRole("button", { name: "Use theirs" });
    // A pointer press is prevented, so the field never blurs.
    expect(fireEvent.mouseDown(theirs)).toBe(false);
    fireEvent.blur(input, { relatedTarget: theirs });
    fireEvent.click(theirs);
    expect(input.value).toBe("Theirs");
    expect(screen.queryByRole("button", { name: "Use theirs" })).not.toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
  });
});

/** #3472: a typed card Next action survives the card closing and the page being hidden. */
describe("NextActionPanel, leaving without a blur (#3472)", () => {
  const panel = (typed: string, onSave: (v: string) => Promise<void>, canEdit = true) => (
    <NextActionPanel action={{ kind: "typed", text: typed }} typed={typed} canEdit={canEdit} onSave={onSave} />
  );
  const pending = () => vi.fn<(v: string) => Promise<void>>(() => new Promise(() => {}));
  const open = (onSave = pending()) => {
    const view = render(panel("Old", onSave));
    fireEvent.click(screen.getByRole("button", { name: "Edit next action" }));
    const input = screen.getByRole("textbox") as HTMLInputElement;
    const type = (value: string) => fireEvent.change(input, { target: { value } });
    return { ...view, onSave, input, type };
  };
  const hidePage = () => act(() => { window.dispatchEvent(new Event("pagehide")); });

  it("saves typed text when the card closes", () => {
    const { type, unmount, onSave } = open();
    type(" Call Ana ");
    unmount();
    expect(onSave.mock.calls).toEqual([["Call Ana"]]);
  });

  it("saves once across visibilitychange, pagehide and close", () => {
    const { type, unmount, onSave } = open();
    type("Call Ana");
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("pagehide"));
    });
    hidden.mockRestore();
    unmount();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("does not resend what blur already sent", () => {
    const { type, input, unmount, onSave } = open();
    type("Call Ana");
    fireEvent.blur(input);
    unmount();
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("sends nothing when unchanged, canceled, not editable, or changed elsewhere", () => {
    const onSave = pending();
    let view = open(onSave);
    view.type("x");
    view.type("Old");
    view.unmount();
    view = open(onSave);
    view.type("Call Ana");
    fireEvent.keyDown(view.input, { key: "Escape" });
    view.unmount();
    view = open(onSave);
    view.type("Call Ana");
    view.rerender(panel("Old", onSave, false));
    view.unmount();
    view = open(onSave);
    view.type("Mine");
    view.rerender(panel("Theirs", onSave));
    hidePage();
    view.unmount();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("does not read its own page-hide save as a change elsewhere", async () => {
    const { type, rerender, onSave } = open(vi.fn<(v: string) => Promise<void>>().mockResolvedValue(undefined));
    type("Call Ana");
    hidePage();
    await act(async () => {});
    rerender(panel("Call Ana", onSave));
    type("Call Ana today");
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    expect(screen.queryByRole("button", { name: "Use theirs" })).toBeNull();
  });

  it("stays open when typed on while a blur's save is pending, and sends the rest on close", async () => {
    let saved = () => {};
    const { type, input, rerender, unmount, onSave } = open(vi.fn<(v: string) => Promise<void>>()
      .mockReturnValueOnce(new Promise((yes) => { saved = yes; })).mockResolvedValue(undefined));
    type("New");
    fireEvent.blur(input);
    type("New and more");
    rerender(panel("New", onSave));
    await act(async () => saved());
    expect(screen.getByRole("textbox")).toHaveValue("New and more");
    unmount();
    expect(onSave.mock.calls).toEqual([["New"], ["New and more"]]);
  });

  describe("typing the saved value back while another is on its way (#3484)", () => {
    const sendNew = () => {
      let saved = () => {};
      let failed = (_: Error) => {};
      const view = open(vi.fn<(v: string) => Promise<void>>()
        .mockReturnValueOnce(new Promise((yes, no) => { saved = yes; failed = no; })).mockResolvedValue(undefined));
      view.type("New");
      fireEvent.blur(view.input);
      return { ...view, saved: () => saved(), failed: (e: Error) => failed(e) };
    };

    it.each(["blur", "page hide", "close"])("sends it on %s", async (how) => {
      const { type, input, unmount, onSave } = sendNew();
      type("Old");
      if (how === "blur") fireEvent.blur(input);
      else if (how === "page hide") hidePage();
      else unmount();
      await act(async () => {});
      expect(onSave.mock.calls).toEqual([["New"], ["Old"]]);
    });

    it("keeps it when the first save lands before the field is left", async () => {
      const { type, input, rerender, saved, onSave } = sendNew();
      type("Old");
      rerender(panel("New", onSave));
      await act(async () => saved());
      expect(input).toHaveValue("Old");
      expect(screen.queryByRole("button", { name: "Use theirs" })).toBeNull();
      fireEvent.blur(input);
      await act(async () => {});
      expect(onSave.mock.calls).toEqual([["New"], ["Old"]]);
    });

    it("does not send the old value from an editor reopened and left untouched", async () => {
      const { input, unmount, onSave } = sendNew();
      fireEvent.keyDown(input, { key: "Escape" });
      fireEvent.click(screen.getByRole("button", { name: "Edit next action" }));
      fireEvent.blur(screen.getByRole("textbox"));
      fireEvent.click(screen.getByRole("button", { name: "Edit next action" }));
      unmount();
      await act(async () => {});
      expect(onSave.mock.calls).toEqual([["New"]]);
    });

    it("follows a change elsewhere that matches an earlier, finished save", async () => {
      const { type, rerender, saved, onSave } = sendNew();
      await act(async () => saved());
      rerender(panel("Theirs", onSave));
      fireEvent.click(screen.getByRole("button", { name: "Edit next action" }));
      type("x");
      fireEvent.change(screen.getByRole("textbox"), { target: { value: "Theirs" } });
      rerender(panel("New", onSave));
      expect(screen.getByRole("textbox")).toHaveValue("New");
    });

    it("shows no failure for the save it replaced", async () => {
      const { type, input, failed } = sendNew();
      type("Old");
      fireEvent.blur(input);
      await act(async () => failed(new Error("offline")));
      expect((filledAlerts()[0] ?? null)).toBeNull();
    });
  });

  describe("two saves from one edit landing in turn", () => {
    /** A parent that shows a saved value once its request lands, as the card does. */
    const openStateful = () => {
      const requests: { land: () => void; refuse: () => void }[] = [];
      const onSave = vi.fn<(v: string) => Promise<void>>();
      function Card() {
        const [typed, setTyped] = useState("Old");
        onSave.mockImplementation((value) => new Promise((yes, no) => {
          requests.push({ land: () => { setTyped(value); yes(); }, refuse: () => no(new Error("offline")) });
        }));
        return panel(typed, onSave);
      }
      const view = render(<Card />);
      fireEvent.click(screen.getByRole("button", { name: "Edit next action" }));
      const input = screen.getByRole("textbox") as HTMLInputElement;
      for (const value of ["New", "Old"]) {
        fireEvent.change(input, { target: { value } });
        fireEvent.blur(input);
      }
      return { ...view, input, onSave, requests };
    };

    it("does not read the first as a change elsewhere, nor send it again on close", async () => {
      const { input, unmount, onSave, requests } = openStateful();
      await act(async () => requests[0].land());
      expect(input).toHaveValue("Old");
      await act(async () => requests[1].land());
      unmount();
      expect(onSave.mock.calls).toEqual([["New"], ["Old"]]);
    });

    it("keeps the draft of a refused second save when the first lands after it", async () => {
      const { input, requests } = openStateful();
      await act(async () => requests[1].refuse());
      await act(async () => requests[0].land());
      expect(input).toHaveValue("Old");
      expect(screen.queryByRole("button", { name: "Use theirs" })).toBeNull();
    });
  });

  it("closes on blur once the page-hide save of the same text lands, without sending it again", async () => {
    let saved = () => {};
    const { type, input, onSave } = open(vi.fn<(v: string) => Promise<void>>(() => new Promise((yes) => { saved = yes; })));
    type("New");
    hidePage();
    fireEvent.blur(input);
    expect(screen.getByRole("textbox")).toBeInTheDocument();
    await act(async () => saved());
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(onSave).toHaveBeenCalledTimes(1);
  });
});

// A sent value counts as our own only until it is accounted for (#3484).
describe("NextActionPanel: a teammate saves a value this viewer sent earlier", () => {
  const panel = (onSave: (v: string) => Promise<void>) => (typed: string) => (
    <NextActionPanel action={{ kind: "typed", text: typed }} typed={typed} canEdit canCheck={() => false} loading={false} onSave={onSave} />
  );
  const startEdit = () => fireEvent.click(screen.getByRole("button", { name: "Edit next action" }));
  const type = (v: string) => fireEvent.change(screen.getByRole("textbox"), { target: { value: v } });

  it("is not overwritten on close after both of the viewer's saves landed", async () => {
    const onSave = vi.fn(async (_v: string) => {});
    const at = panel(onSave);
    const view = render(at("Old"));
    startEdit();
    for (const v of ["A", "B"]) {
      type(v);
      await act(async () => {
        window.dispatchEvent(new Event("pagehide"));
      });
      view.rerender(at(v));
    }
    view.rerender(at("A")); // the teammate
    view.unmount();
    expect(onSave.mock.calls).toEqual([["A"], ["B"]]);
  });

  it("is flagged as a change elsewhere after the viewer's saves were refused", async () => {
    const onSave = vi.fn(async (_v: string) => {
      throw new Error("refused");
    });
    const at = panel(onSave);
    const view = render(at("Old"));
    startEdit();
    for (const v of ["A", "B"]) {
      type(v);
      await act(async () => {
        fireEvent.blur(screen.getByRole("textbox"));
      });
    }
    view.rerender(at("A"));
    expect(screen.getByRole("button", { name: "Use theirs" })).toBeInTheDocument();
  });
});
