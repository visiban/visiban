import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { ToastProvider } from "../contexts/ToastContext";
import CardItem from "../components/Card/CardItem";
import Avatar from "../components/Common/Avatar";
import type { Card, CustomFieldDefinition } from "../types";
import * as cardsApi from "../api/cards";

vi.mock("@dnd-kit/core", () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}));

vi.mock("../components/Common/Avatar", () => ({
  default: vi.fn(() => null),
}));

vi.mock("../api/cards", () => ({
  updateCard: vi.fn(),
}));

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: "carduid00001", column: 10, swimlane: 20, title: "Card face test",
    description: "", priority: "low", assignee: null, labels: [],
    due_date: null, weight: 1, position: 0, created_by: null,
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, archived_at: null, version: 1,
    custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  };
}

function makeDefinition(overrides: Partial<CustomFieldDefinition> = {}): CustomFieldDefinition {
  return {
    id: 5, uid: "cfuid005", name: "Sprint", field_type: "text", choices: [],
    position: 0, show_on_card: true, is_required: false, help_text: "",
    number_prefix: "", number_suffix: "", number_decimals: null, number_style: "plain" as const, choice_colors: {},
    threshold_direction: "", threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.mocked(cardsApi.updateCard).mockReset();
});

describe("CardItem — pinned custom field chips (#371)", () => {
  it("renders a populated text chip with the field name and value", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "14" }] })}
        customFieldDefinitions={[makeDefinition()]}
      />
    );
    expect(screen.getByTitle("Sprint: 14")).toBeInTheDocument();
  });

  it("omits an unset pinned field at comfortable density", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [] })}
        customFieldDefinitions={[makeDefinition()]}
        density="comfortable"
      />
    );
    expect(screen.queryByTitle(/Sprint/)).not.toBeInTheDocument();
  });

  it("renders a ghost chip for an unset pinned field at dense density, on the one-row face (#2193, #2279)", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [] })}
        customFieldDefinitions={[makeDefinition()]}
        density="dense"
      />
    );
    expect(screen.getByTitle("Sprint: not set")).toBeInTheDocument();
    expect(screen.getByTestId("card-dense-row")).toContainElement(screen.getByTitle("Sprint: not set"));
  });

  it("at dense, an unset pinned dropdown is a quick-edit ghost that opens from the card face (#2193)", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [] })}
        customFieldDefinitions={[makeDefinition({ id: 6, name: "Stage", field_type: "dropdown", choices: ["Alpha", "Beta"] })]}
        density="dense"
        boardId={1}
        onCardUpdated={vi.fn()}
        canEdit
      />
    );
    const ghost = screen.getByRole("button", { name: "Stage: not set. Press Enter to edit." });
    fireEvent.click(ghost);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("at dense, an unset pinned checkbox ghost sets the value to Yes in one click (#2193)", async () => {
    const updated = makeCard({ custom_field_values: [{ field_definition: 7, value: "true" }] });
    vi.mocked(cardsApi.updateCard).mockResolvedValue(updated);
    const onCardUpdated = vi.fn();
    render(
      <CardItem
        card={makeCard({ custom_field_values: [] })}
        customFieldDefinitions={[makeDefinition({ id: 7, name: "Approved", field_type: "checkbox" })]}
        density="dense"
        boardId={1}
        onCardUpdated={onCardUpdated}
        canEdit
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Approved: not set. Press Enter to set it to Yes." }));
    await waitFor(() => expect(onCardUpdated).toHaveBeenCalledWith(updated));
  });

  it("dense keeps one pinned chip: the first set field wins over a ghost for an earlier unset one", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 6, value: "9" }] })}
        customFieldDefinitions={[makeDefinition({ id: 5, name: "Sprint", position: 0 }), makeDefinition({ id: 6, name: "Points", position: 1 })]}
        density="dense"
      />
    );
    expect(screen.getByTitle("Points: 9")).toBeInTheDocument();
    expect(screen.queryByTitle("Sprint: not set")).not.toBeInTheDocument();
  });

  it.each(["text", "number", "date"] as const)("keeps an empty pinned %s field hidden with quick edit on, at comfortable and standard", (field_type) => {
    for (const density of ["comfortable", "standard"] as const) {
      const { unmount } = render(
        <CardItem
          card={makeCard({ custom_field_values: [] })}
          customFieldDefinitions={[makeDefinition({ field_type })]}
          density={density}
          boardId={7}
          onCardUpdated={vi.fn()}
        />
      );
      expect(screen.queryByTitle(/Sprint/)).not.toBeInTheDocument();
      unmount();
    }
  });

  it("the drag overlay shows the same inert ghost as the in-cell card (#2193)", () => {
    const defs = [makeDefinition({ field_type: "dropdown", name: "Stage", choices: ["A"] })];
    render(<CardItem card={makeCard()} customFieldDefinitions={defs} density="comfortable" overlay canEdit />);
    const ghost = screen.getByTitle("Stage: not set");
    expect(ghost).not.toHaveAttribute("role");
    expect(ghost).not.toHaveAttribute("tabindex");
  });

  it("the drag overlay of a non-editable card shows no ghost", () => {
    const defs = [makeDefinition({ field_type: "dropdown", name: "Stage", choices: ["A"] })];
    render(<CardItem card={makeCard()} customFieldDefinitions={defs} density="comfortable" overlay />);
    expect(screen.queryByTitle(/Stage/)).not.toBeInTheDocument();
  });

  it("does not render a chip for a field that isn't pinned", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "14" }] })}
        customFieldDefinitions={[makeDefinition({ show_on_card: false })]}
      />
    );
    expect(screen.queryByTitle(/Sprint/)).not.toBeInTheDocument();
  });

  it("renders a checkbox value as Yes/No, not a raw boolean string", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "true" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "checkbox", name: "Blocked" })]}
      />
    );
    expect(screen.getByTitle("Blocked: Yes")).toBeInTheDocument();
  });

  it("renders a color dot for a populated dropdown chip", () => {
    const { container } = render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "dropdown", name: "Stage", choices: ["Beta", "GA"] })]}
      />
    );
    const chip = screen.getByTitle("Stage: Beta");
    expect(chip.querySelector('[aria-hidden="true"].rounded-full')).toBeInTheDocument();
    expect(container).toBeInTheDocument();
  });

  it("gives a dropdown chip an editable-badge dotted underline when quick-edit is enabled", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "dropdown", name: "Stage", choices: ["Beta", "GA"] })]}
        boardId={1}
        onCardUpdated={vi.fn()}
      />
    );
    expect(screen.getByRole("button", { name: /Stage: Beta/ })).toBeInTheDocument();
  });

  it("does not make a text chip interactive even when quick-edit is enabled — only checkbox/dropdown qualify", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "14" }] })}
        customFieldDefinitions={[makeDefinition()]}
        boardId={1}
        onCardUpdated={vi.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: /Sprint: 14/ })).not.toBeInTheDocument();
  });

  it("does not render an interactive chip when boardId/onCardUpdated are omitted (e.g. the share page)", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "dropdown", name: "Stage", choices: ["Beta"] })]}
      />
    );
    expect(screen.queryByRole("button", { name: /Stage: Beta/ })).not.toBeInTheDocument();
    expect(screen.getByTitle("Stage: Beta")).toBeInTheDocument();
  });

  it("sends only the edited field, so a second quick edit cannot write the first one's old value back (#3487)", async () => {
    vi.mocked(cardsApi.updateCard).mockReset();
    vi.mocked(cardsApi.updateCard).mockReturnValue(new Promise(() => {}));
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "false" }, { field_definition: 6, value: "false" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "checkbox", name: "Blocked" }), makeDefinition({ id: 6, field_type: "checkbox", name: "Signed" })]}
        boardId={7}
        onCardUpdated={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /Blocked: No/ }));
    fireEvent.click(screen.getByRole("button", { name: /Signed: No/ }));
    await waitFor(() => expect(cardsApi.updateCard).toHaveBeenCalledTimes(2));
    expect(vi.mocked(cardsApi.updateCard).mock.calls[1][2]).toEqual({ custom_field_values: [{ field_definition: 6, value: "true" }] });
  });

  it("toggling a checkbox chip issues an optimistic update via updateCard and calls onCardUpdated on success", async () => {
    const updatedCard = makeCard({ custom_field_values: [{ field_definition: 5, value: "true" }] });
    vi.mocked(cardsApi.updateCard).mockResolvedValue(updatedCard);
    const onCardUpdated = vi.fn();

    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "false" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "checkbox", name: "Blocked" })]}
        boardId={7}
        onCardUpdated={onCardUpdated}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Blocked: No/ }));

    await waitFor(() => {
      expect(cardsApi.updateCard).toHaveBeenCalledWith(
        7,
        1,
        { custom_field_values: [{ field_definition: 5, value: "true" }] },
      );
    });
    await waitFor(() => expect(onCardUpdated).toHaveBeenCalledWith(updatedCard));
  });

  it("keeps the value and says so when the quick-edit write fails (#3508)", async () => {
    vi.mocked(cardsApi.updateCard).mockRejectedValue(new Error("network error"));
    const onCardUpdated = vi.fn();

    render(
      <ToastProvider><CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "false" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "checkbox", name: "Blocked" })]}
        boardId={7}
        onCardUpdated={onCardUpdated}
      /></ToastProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: /Blocked: No/ }));

    await waitFor(() => expect(cardsApi.updateCard).toHaveBeenCalled());
    expect(await screen.findByText("Couldn't change Blocked to Yes.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(onCardUpdated).not.toHaveBeenCalled();
    // Card face still reflects the last-known-good server state — the click
    // never optimistically mutated the `card` prop itself.
    expect(screen.getByTitle("Blocked: No")).toBeInTheDocument();
  });

  it("clicking a quick-edit chip does not open the card (stopPropagation)", () => {
    const onClick = vi.fn();
    vi.mocked(cardsApi.updateCard).mockResolvedValue(makeCard());

    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "false" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "checkbox", name: "Blocked" })]}
        boardId={7}
        onCardUpdated={vi.fn()}
        onClick={onClick}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Blocked: No/ }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("selecting a different choice in the dropdown quick-edit popover issues an update via updateCard and calls onCardUpdated on success", async () => {
    const updatedCard = makeCard({ custom_field_values: [{ field_definition: 5, value: "GA" }] });
    vi.mocked(cardsApi.updateCard).mockResolvedValue(updatedCard);
    const onCardUpdated = vi.fn();

    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "dropdown", name: "Stage", choices: ["Beta", "GA"] })]}
        boardId={7}
        onCardUpdated={onCardUpdated}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Stage: Beta/ }));
    fireEvent.click(screen.getByRole("option", { name: "GA" }));

    await waitFor(() => {
      expect(cardsApi.updateCard).toHaveBeenCalledWith(
        7,
        1,
        { custom_field_values: [{ field_definition: 5, value: "GA" }] },
      );
    });
    await waitFor(() => expect(onCardUpdated).toHaveBeenCalledWith(updatedCard));
  });

  it('selecting "— No value —" in the dropdown quick-edit popover sends an empty value', async () => {
    const updatedCard = makeCard({ custom_field_values: [{ field_definition: 5, value: "" }] });
    vi.mocked(cardsApi.updateCard).mockResolvedValue(updatedCard);
    const onCardUpdated = vi.fn();

    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "dropdown", name: "Stage", choices: ["Beta", "GA"] })]}
        boardId={7}
        onCardUpdated={onCardUpdated}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: /Stage: Beta/ }));
    fireEvent.click(screen.getByRole("option", { name: "— No value —" }));

    await waitFor(() => {
      expect(cardsApi.updateCard).toHaveBeenCalledWith(
        7,
        1,
        { custom_field_values: [{ field_definition: 5, value: "" }] },
      );
    });
    await waitFor(() => expect(onCardUpdated).toHaveBeenCalledWith(updatedCard));
  });

  describe("an empty pinned field stays settable from the card face (#2193)", () => {
    const stage = makeDefinition({ field_type: "dropdown", name: "Stage", choices: ["Beta", "GA"] });

    for (const density of ["comfortable", "standard"] as const) {
      it(`clearing a pinned dropdown leaves a ghost chip at ${density} density that opens quick edit again`, async () => {
        const cleared = makeCard({ custom_field_values: [{ field_definition: 5, value: "" }] });
        vi.mocked(cardsApi.updateCard).mockResolvedValue(cleared);
        let current = makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] });
        const onCardUpdated = vi.fn((c: Card) => { current = c; });
        const { rerender } = render(
          <CardItem card={current} customFieldDefinitions={[stage]} density={density} boardId={7} onCardUpdated={onCardUpdated} />
        );

        fireEvent.click(screen.getByRole("button", { name: /Stage: Beta/ }));
        fireEvent.click(screen.getByRole("option", { name: "— No value —" }));
        await waitFor(() => expect(onCardUpdated).toHaveBeenCalledWith(cleared));
        rerender(
          <CardItem card={current} customFieldDefinitions={[stage]} density={density} boardId={7} onCardUpdated={onCardUpdated} />
        );

        const ghost = screen.getByRole("button", { name: "Stage: not set. Press Enter to edit." });
        expect(ghost).toHaveClass("border-dashed");
        expect(ghost).toHaveAttribute("tabindex", "0");
        fireEvent.keyDown(ghost, { key: "Enter" });
        expect(screen.getByTestId("custom-field-quick-edit-popover")).toBeInTheDocument();
        expect(screen.getByRole("option", { name: "GA" })).toBeInTheDocument();
      });
    }

    it("a checkbox ghost at comfortable density sets the value to Yes", async () => {
      vi.mocked(cardsApi.updateCard).mockResolvedValue(makeCard());
      render(
        <CardItem
          card={makeCard({ custom_field_values: [] })}
          customFieldDefinitions={[makeDefinition({ field_type: "checkbox", name: "Blocked" })]}
          density="comfortable"
          boardId={7}
          onCardUpdated={vi.fn()}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: "Blocked: not set. Press Enter to set it to Yes." }));
      await waitFor(() => expect(cardsApi.updateCard).toHaveBeenCalledWith(
        7, 1, { custom_field_values: [{ field_definition: 5, value: "true" }] },
      ));
    });

    it("keeps a read-only empty dropdown hidden at comfortable density (no card-face edit path)", () => {
      render(
        <CardItem card={makeCard({ custom_field_values: [] })} customFieldDefinitions={[stage]} density="comfortable" />
      );
      expect(screen.queryByTitle("Stage: not set")).not.toBeInTheDocument();
    });
  });

  it("says why when the column has no room for the picked class, with no next step (#1103)", async () => {
    vi.mocked(cardsApi.updateCard).mockRejectedValue(Object.assign(new Error("409"), {
      isAxiosError: true,
      response: { status: 409, data: { code: 'class_wip_limit_exceeded', column_name: 'Proposal', class_name: 'Expedite', current_count: 1, wip_limit: 1 } },
    }));
    render(
      <ToastProvider><CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Standard" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "dropdown", name: "Class", choices: ["Standard", "Expedite"] })]}
        boardId={7}
        onCardUpdated={vi.fn()}
      /></ToastProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: /Class: Standard/ }));
    fireEvent.click(screen.getByRole("option", { name: "Expedite" }));

    await screen.findByText("Couldn't change Class to Expedite.");
    const announced = screen.getByTestId("toast-announcer-assertive");
    expect(announced).toHaveTextContent('Class limit reached: "Proposal" is at its Expedite limit of 1 card (1 active). Retry available.');
    expect(announced).not.toHaveTextContent("ask a board admin");
  });

  it("keeps the value and says so when the dropdown quick-edit write fails, its list long closed (#3508)", async () => {
    vi.mocked(cardsApi.updateCard).mockRejectedValue(new Error("network error"));
    const onCardUpdated = vi.fn();

    render(
      <ToastProvider><CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] })}
        customFieldDefinitions={[makeDefinition({ field_type: "dropdown", name: "Stage", choices: ["Beta", "GA"] })]}
        boardId={7}
        onCardUpdated={onCardUpdated}
      /></ToastProvider>
    );

    fireEvent.click(screen.getByRole("button", { name: /Stage: Beta/ }));
    fireEvent.click(screen.getByRole("option", { name: "GA" }));

    await waitFor(() => expect(cardsApi.updateCard).toHaveBeenCalled());
    expect(await screen.findByText("Couldn't change Stage to GA.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(onCardUpdated).not.toHaveBeenCalled();
    // Card face still reflects the last-known-good server state — the click
    // never optimistically mutated the `card` prop itself.
    expect(screen.getByTitle("Stage: Beta")).toBeInTheDocument();
  });
});

describe("CardItem — pinned URL chip (#1390)", () => {
  const urlDef = () => makeDefinition({ field_type: "url", name: "Docs" });

  it("shows the hostname without www. as a safe link, with the full URL in the chip title", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "https://www.example.com/runbooks/raid" }] })}
        customFieldDefinitions={[urlDef()]}
      />
    );
    expect(screen.getByTitle("Docs: https://www.example.com/runbooks/raid")).toBeInTheDocument();
    const link = screen.getByRole("link", { name: "Open example.com in new tab" });
    expect(link).toHaveTextContent("example.com");
    expect(link).toHaveAttribute("href", "https://www.example.com/runbooks/raid");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("clicking the link does not open the card", () => {
    const onClick = vi.fn();
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "https://example.com" }] })}
        customFieldDefinitions={[urlDef()]}
        onClick={onClick}
      />
    );
    const link = screen.getByRole("link", { name: "Open example.com in new tab" });
    fireEvent.pointerDown(link);
    fireEvent.mouseDown(link);
    fireEvent.keyDown(link, { key: "Enter" });
    const notPrevented = fireEvent.click(link);
    expect(onClick).not.toHaveBeenCalled();
    // stopPropagation only — the link itself must still open.
    expect(notPrevented).toBe(true);
  });

  it("renders a legacy javascript: value as plain text with no link", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "javascript:alert(1)" }] })}
        customFieldDefinitions={[urlDef()]}
      />
    );
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByTitle("Docs: javascript:alert(1)")).toBeInTheDocument();
  });

  it("is not a quick-edit chip", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "https://example.com" }] })}
        customFieldDefinitions={[urlDef()]}
      />
    );
    expect(screen.queryByRole("button", { name: /Docs:/ })).not.toBeInTheDocument();
  });
});

describe("CardItem — pinned multi-select chips (#1391)", () => {
  const msDef = () => makeDefinition({ name: "Platforms", field_type: "multi_select", choices: ["web", "ios", "android"] });

  it("shows two entries and a +N overflow, read-only", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: '["web","ios","android"]' }] })}
        customFieldDefinitions={[msDef()]}
      />
    );
    expect(screen.getByTitle("Platforms: web, ios, android")).toBeInTheDocument();
    expect(screen.getByText("web")).toBeInTheDocument();
    expect(screen.getByText("ios")).toBeInTheDocument();
    expect(screen.queryByText("android")).not.toBeInTheDocument();
    expect(screen.getByText("+1")).toHaveAttribute("title", "web, ios, android");
    // No quick-edit chip and no dotted-underline affordance for this type.
    expect(screen.queryByRole("button", { name: /Platforms:/ })).not.toBeInTheDocument();
    expect(document.querySelector(".border-dotted")).toBeNull();
  });

  it("never cuts a sub-chip on the card face (#2910): no cap, no ellipsis; the reservation drops the chip instead", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: '["web","ios"]' }] })}
        customFieldDefinitions={[msDef()]}
      />
    );
    expect(screen.getByText("web")).toHaveClass("shrink-0", "whitespace-nowrap");
    expect(screen.getByText("web")).not.toHaveClass("truncate");
    expect(screen.getByText("ios")).toHaveClass("shrink-0", "whitespace-nowrap");
  });
});

describe("CardItem — formatted number chips (#1391)", () => {
  it("keeps the whole formatted value, suffix included, instead of slicing at 16 characters", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "1234567.5" }] })}
        customFieldDefinitions={[makeDefinition({ name: "Budget", field_type: "number", number_prefix: "$", number_suffix: " USD", number_decimals: 2, number_style: "plain" as const })]}
      />
    );
    // The face shows the compact form (#2387), suffix whole; the title keeps the full value.
    expect(screen.getByText("$1.2M USD")).toHaveClass("shrink-0", "whitespace-nowrap");
    expect(screen.getByTitle("Budget: $1,234,567.50 USD")).toBeInTheDocument();
  });

  it("shows a pinned currency field in compact form, the value pinned so only the name shrinks (#2387)", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "33000" }, { field_definition: 6, value: "25" }] })}
        customFieldDefinitions={[
          makeDefinition({ id: 5, name: "Deal value", field_type: "number", number_prefix: "$" }),
          makeDefinition({ id: 6, name: "Probability", field_type: "number", number_suffix: "%", position: 1 }),
        ]}
      />
    );
    const values = screen.getAllByTestId("card-field-number").map((el) => el.textContent);
    expect(values).toEqual(["$33k", "25%"]);
    for (const el of screen.getAllByTestId("card-field-number")) {
      // Flexbox shrinks every shrinkable item at once, so a shrinkable value would lose
      // width alongside the name ("$3…"). shrink-0 leaves the name as the only item that
      // shrinks; the value never clips (#2910): a value too wide for the row drops the chip
      // into +N instead. jsdom has no layout: e2e/card-number-chip-compact.spec.ts measures it.
      expect(el).toHaveClass("shrink-0", "whitespace-nowrap");
      expect(el).not.toHaveClass("truncate");
      expect(el).not.toHaveClass("min-w-0");
    }
    // The name is the item that yields width; the full grouped value stays in the title.
    expect(screen.getByText("Deal value:")).toHaveClass("truncate", "min-w-0");
    expect(screen.getByTitle("Deal value: $33,000")).toBeInTheDocument();
    // The compact text is hidden from assistive tech, which hears the full value instead;
    // an uncompacted value ("25%") has no sr-only twin.
    expect(screen.getByText("$33k")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getAllByTestId("card-field-number-sr").map((el) => el.textContent)).toEqual(["$33,000"]);
    expect(screen.getAllByTestId("card-field-number-sr")[0]).toHaveClass("sr-only");
    expect(screen.getByText("25%")).not.toHaveAttribute("aria-hidden");
  });

  it("keeps a long uncompacted value whole, full text in the title (#2387, #2910)", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "999.123456789" }] })}
        customFieldDefinitions={[makeDefinition({ name: "Rate", field_type: "number", number_prefix: "USD ", number_suffix: " per month", number_decimals: 10, number_style: "plain" as const })]}
      />
    );
    const value = screen.getByTestId("card-field-number");
    // Not character-sliced and never clipped (#2910): the value is whole, or the chip is dropped into +N.
    expect(value).toHaveTextContent("USD 999.1234567890 per month");
    expect(value).toHaveClass("shrink-0", "whitespace-nowrap");
    expect(value).not.toHaveClass("truncate");
    expect(value).not.toHaveClass("min-w-0", "shrink-[3]");
    expect(screen.getByText("Rate:")).toHaveClass("truncate", "min-w-0", "shrink-[3]");
    expect(screen.getByTitle("Rate: USD 999.1234567890 per month")).toBeInTheDocument();
  });

  it("never slices a long value to a fragment (#2910): it renders whole when it fits", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "12345678901234567890" }] })}
        customFieldDefinitions={[makeDefinition({ name: "Big", field_type: "number" })]}
      />
    );
    expect(screen.getByText("12345678901234567890")).toBeInTheDocument();
    expect(screen.queryByText("1234567890123456…")).toBeNull();
  });
});

describe("CardItem — colored choices on the card face (#1391)", () => {
  const stage = (overrides: Partial<CustomFieldDefinition> = {}) =>
    makeDefinition({ field_type: "dropdown", name: "Stage", choices: ["Beta", "GA"], choice_colors: { Beta: "amber" }, ...overrides });

  it("renders an explicitly colored dropdown value as a tinted badge inside the neutral chip, label shown", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] })}
        customFieldDefinitions={[stage()]}
      />
    );
    const chip = screen.getByTitle("Stage: Beta");
    expect(chip).toHaveClass("border", "border-line");
    const badge = chip.querySelector<HTMLElement>(".cf-choice-badge");
    expect(badge).not.toBeNull();
    expect(badge).toHaveTextContent("Beta");
    expect(badge).toHaveAttribute("data-choice-color", "amber");
    expect(badge!.style.getPropertyValue("--cf-bg-dark")).toBe("#4D4330");
    // The automatic dot is replaced, not doubled up.
    expect(chip.querySelector(".rounded-full")).toBeNull();
  });

  it("keeps the dotted quick-edit underline on a tinted badge", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] })}
        customFieldDefinitions={[stage()]}
        boardId={1}
        onCardUpdated={vi.fn()}
      />
    );
    const chip = screen.getByRole("button", { name: /Stage: Beta/ });
    const badge = chip.querySelector(".cf-choice-badge")!;
    // On an inner text span, in currentColor (the badge fg) — never a border
    // on the badge, which would change its height.
    expect(badge.className).not.toMatch(/border/);
    const hint = badge.querySelector("[data-quick-edit-hint]");
    expect(hint).toHaveClass("underline", "decoration-dotted", "underline-offset-2");
    expect(hint).toHaveTextContent("Beta");
  });

  it("a read-only tinted badge carries no quick-edit underline", () => {
    const { container } = render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] })}
        customFieldDefinitions={[stage()]}
      />
    );
    expect(container.querySelector("[data-quick-edit-hint]")).toBeNull();
  });

  it("an unset color keeps today's neutral chip and hash dot", () => {
    const { container } = render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "GA" }] })}
        customFieldDefinitions={[stage()]}
      />
    );
    expect(container.querySelector(".cf-choice-badge")).toBeNull();
    expect(container.querySelector(".rounded-full")).not.toBeNull();
    expect(screen.getByText("GA")).toHaveClass("text-fg-secondary");
  });

  it("an orphaned value (choice renamed away) renders neutral with its label", () => {
    const { container } = render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] })}
        customFieldDefinitions={[stage({ choices: ["Preview", "GA"] })]}
      />
    );
    expect(container.querySelector(".cf-choice-badge")).toBeNull();
    expect(screen.getByText("Beta")).toBeInTheDocument();
  });

  it("an unknown color key from a newer server renders neutral", () => {
    const { container } = render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Beta" }] })}
        customFieldDefinitions={[stage({ choice_colors: { Beta: "chartreuse" } })]}
      />
    );
    expect(container.querySelector(".cf-choice-badge")).toBeNull();
    expect(screen.getByText("Beta")).toBeInTheDocument();
  });

  it("tints multi-select chips per choice on the card face", () => {
    const { container } = render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: '["web","ios"]' }] })}
        customFieldDefinitions={[makeDefinition({
          field_type: "multi_select", name: "Platforms", choices: ["web", "ios"], choice_colors: { ios: "blue" },
        })]}
      />
    );
    const badges = container.querySelectorAll(".cf-choice-badge");
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveTextContent("ios");
    expect(screen.getByTitle("web")).toHaveClass("bg-surface-hover");
  });
});

describe("CardItem — chip clipping, not overlap, when the card face is narrow (#1411)", () => {
  it("lets a populated non-multi chip's name truncate and keeps its value whole (#1411, #2910)", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "Reporter count" }] })}
        customFieldDefinitions={[makeDefinition()]}
      />
    );
    const chip = screen.getByTitle("Sprint: Reporter count");
    const nameSpan = chip.querySelector("span.text-fg-tertiary")!;
    const valueSpan = screen.getByText("Reporter count");
    expect(nameSpan).toHaveClass("truncate", "min-w-0");
    // #2910: the value never clips; a value too wide for the row drops the chip into +N.
    expect(valueSpan).toHaveClass("shrink-0", "whitespace-nowrap");
    expect(valueSpan).not.toHaveClass("truncate");
  });

  it("gives a populated non-multi chip's outer span overflow-hidden and never shrink-0 (regression guard)", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "14" }] })}
        customFieldDefinitions={[makeDefinition()]}
      />
    );
    const chip = screen.getByTitle("Sprint: 14");
    expect(chip).toHaveClass("overflow-hidden");
    expect(chip.className).not.toMatch(/\bshrink-0\b/);
  });

  it("gives the dense ghost chip the same overflow-hidden, no-shrink-0 outer treatment and a min-w-0 name span", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [] })}
        customFieldDefinitions={[makeDefinition()]}
        density="dense"
      />
    );
    const chip = screen.getByTitle("Sprint: not set");
    expect(chip).toHaveClass("overflow-hidden");
    expect(chip.className).not.toMatch(/\bshrink-0\b/);
    const nameSpan = screen.getByText("Sprint");
    expect(nameSpan).toHaveClass("truncate", "min-w-0");
  });
});

describe("CardItem — avatar positioned against the content wrapper, not the metadata row (#1411)", () => {
  beforeEach(() => {
    vi.mocked(Avatar).mockImplementation(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test stub mirrors the real component's narrow prop surface
      ((props: any) => <div data-testid="avatar-stub" className={props.className} />) as typeof Avatar
    );
  });

  afterEach(() => {
    vi.mocked(Avatar).mockImplementation((() => null) as unknown as typeof Avatar);
  });

  it("renders the chips in their row and the avatar last in the footer (#2892)", () => {
    const { container } = render(
      <CardItem
        card={makeCard({
          assignee: { id: 9, username: "jordan", display_name: "Jordan", avatar_url: "" },
          custom_field_values: [
            { field_definition: 5, value: "14" },
            { field_definition: 6, value: "Beta" },
          ],
        })}
        customFieldDefinitions={[
          makeDefinition({ id: 5, name: "Sprint" }),
          makeDefinition({ id: 6, name: "Stage", field_type: "dropdown", choices: ["Beta", "GA"] }),
        ]}
      />
    );
    const row = container.querySelector('[data-testid="card-metadata-row"]')!;
    expect(row).toContainElement(screen.getByTitle("Sprint: 14"));
    expect(row).toContainElement(screen.getByTitle("Stage: Beta"));
    const footer = container.querySelector('[data-testid="card-footer"]')!;
    expect(footer.lastElementChild?.lastElementChild).toBe(screen.getByTestId("avatar-stub"));
  });

  it("the compact layout ends its one row with the owner's 18 px avatar, never clipped (#1411, #2906, #3317)", () => {
    render(
      <CardItem
        card={makeCard({ assignee: { id: 9, username: "jordan", display_name: "Jordan", avatar_url: "" } })}
        customFieldDefinitions={[]}
        compact
      />
    );
    const owner = screen.getByTestId("card-owner");
    // #3317: the owner never drops and never shrinks, so a long title gives way first.
    expect(owner.className).toMatch(/\bshrink-0\b/);
    expect(owner).toHaveAttribute("data-drop-fixed");
  });

  it("an assignee-only card draws the avatar in the footer (#2892)", () => {
    const { container } = render(
      <CardItem
        card={makeCard({ assignee: { id: 9, username: "jordan", display_name: "Jordan", avatar_url: "" } })}
        customFieldDefinitions={[]}
      />
    );
    expect(container.querySelector('[data-testid="card-footer"]')).toContainElement(screen.getByTestId("avatar-stub"));
  });

  it("an unassigned card draws the unassigned marker in the footer and reserves no avatar space (#2892)", () => {
    const { container } = render(
      <CardItem card={makeCard({ assignee: null, checklist_total: 2, checklist_done: 1 })} customFieldDefinitions={[]} />
    );
    expect(container.querySelector('[data-testid="card-footer"] [data-testid="card-unassigned"]')).not.toBeNull();
  });
});


describe("CardItem — threshold marks (#1122)", () => {
  afterEach(() => vi.useRealTimers());

  it("marks a crossed number threshold with a chevron, bold weight and words, never a hue", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "6100" }] })}
        customFieldDefinitions={[makeDefinition({
          name: "Spend", field_type: "number", number_prefix: "$", number_decimals: 0, number_style: "plain" as const,
          threshold_direction: "above", threshold_warn: 5000, threshold_alert: 6000,
        })]}
      />
    );
    const chip = screen.getByTitle("Spend: $6,100 (Alert: at or above $6,000)");
    expect(chip).toHaveAttribute("data-threshold-level", "alert");
    const mark = chip.querySelector("svg[data-threshold-mark]");
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark).toHaveAttribute("data-threshold-mark", "alert");
    // Compact on the face (#2387); the title above keeps the full value.
    expect(screen.getByText("$6.1k")).toHaveClass("font-semibold", "text-fg");
    expect(screen.getByText(", Alert: at or above $6,000")).toHaveClass("sr-only");
    expect(chip.className).not.toMatch(/text-(danger|warning)|bg-(danger|warning)|cursor-pointer/);
  });

  it("marks a date at warning level relative to the viewer's today", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-10T12:00:00Z"));
    render(
      <CardItem
        userTimezone="UTC"
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "2026-03-12" }] })}
        customFieldDefinitions={[makeDefinition({
          name: "Renewal", field_type: "date",
          threshold_direction: "below", threshold_warn_days: 3, threshold_alert_days: 0,
        })]}
      />
    );
    const chip = document.querySelector("[data-threshold-level]");
    expect(chip).toHaveAttribute("data-threshold-level", "warn");
    expect(screen.getByText(", Warning: 3 days from today or earlier")).toHaveClass("sr-only");
  });

  it("keeps the threshold words in the accessible text when quick edit is enabled", () => {
    // Quick edit puts an aria-label on editable chips, which would hide the
    // sr-only phrase. A number chip is not quick-editable, so it must carry no
    // aria-label and keep the phrase as part of its readable text.
    render(
      <CardItem
        boardId={7}
        onCardUpdated={vi.fn()}
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "6100" }] })}
        customFieldDefinitions={[makeDefinition({
          name: "Spend", field_type: "number",
          threshold_direction: "above", threshold_warn: 5000, threshold_alert: 6000,
        })]}
      />
    );
    const chip = document.querySelector("[data-threshold-level]") as HTMLElement;
    expect(chip).not.toHaveAttribute("aria-label");
    expect(screen.queryByRole("button", { name: /Spend/ })).toBeNull();
    expect(chip).toHaveTextContent("Alert: at or above 6000");
  });

  it("leaves a value below its threshold, or a field without thresholds, exactly as before", () => {
    render(
      <CardItem
        card={makeCard({ custom_field_values: [{ field_definition: 5, value: "10" }] })}
        customFieldDefinitions={[makeDefinition({
          name: "Spend", field_type: "number", threshold_direction: "above", threshold_warn: 50,
        })]}
      />
    );
    expect(screen.getByTitle("Spend: 10")).not.toHaveAttribute("data-threshold-level");
    expect(document.querySelector("svg[data-threshold-mark]")).toBeNull();
    expect(screen.getByText("10")).toHaveClass("text-fg-secondary");
  });
});

describe("CardItem — pinned dimension chips (#1922)", () => {
  const dim = makeDefinition({
    id: 9, name: "Security", field_type: "dropdown", choices: ["Pending", "Approved"],
    is_dimension: true, show_on_card: true, choice_resolutions: { Approved: "satisfied" },
  });
  const planned = makeCard({
    custom_field_values: [{ field_definition: 9, value: "Pending" }],
    dimension_plans: [{ field_id: 9, owner: null, next_action: "", target_date: "2000-01-01", updated_at: "" }],
  });

  it("draws the chip and the attention count at Comfortable, not as a pinned value chip", () => {
    render(<CardItem card={planned} customFieldDefinitions={[dim]} />);
    expect(screen.getByTestId("card-dimension-chips")).toBeInTheDocument();
    expect(screen.getByText("Security: open")).toHaveClass("sr-only");
    expect(screen.getByTestId("card-dimension-attention")).toHaveTextContent("1 needs attention");
    expect(screen.queryByTitle("Security: Pending")).not.toBeInTheDocument();
  });

  it("keeps the words in sr-only text at Dense", () => {
    render(<CardItem card={planned} customFieldDefinitions={[dim]} density="dense" />);
    expect(screen.queryByTestId("card-dimension-chips")).not.toBeInTheDocument();
    expect(screen.getByTestId("card-dimension-sr")).toHaveTextContent("Security: open. 1 needs attention: Security.");
  });

  it("does not draw a dimension twice when it is a track of the card's column", () => {
    render(<CardItem card={planned} customFieldDefinitions={[dim]} trackStates={[{ id: 9, name: "Security", state: "open", fromLane: false }]} />);
    expect(screen.queryAllByText("Security: open")).toHaveLength(1);
  });
});
