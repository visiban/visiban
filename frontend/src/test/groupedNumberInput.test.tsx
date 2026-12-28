import { render, screen, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import GroupedNumberInput from "../components/Common/GroupedNumberInput";
import CustomFieldValueInput from "../components/Card/CustomFieldValueInput";
import { PASTE_NUMBER_ERROR, groupTypedNumber, sanitizeTypedNumber } from "../hooks/useGroupedNumberInput";
import { matchesNumberFilter } from "../utils/numberFilter";
import { isValidForType } from "../utils/customFieldValue";
import type { CustomFieldDefinition } from "../types";
import { filledAlert, filledAlerts } from "./findAlert";

const budget = {
  id: 1, name: "Budget", field_type: "number", choices: [], number_prefix: "$", number_suffix: "",
  number_decimals: null, number_style: "currency",
} as unknown as CustomFieldDefinition;

function Harness({ initial = "", grouped = true, onValue = () => {}, onPasteError }: {
  initial?: string; grouped?: boolean; onValue?: (v: string) => void; onPasteError?: (m: string | null) => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <GroupedNumberInput aria-label="n" grouped={grouped} value={value} onPasteError={onPasteError}
        onValueChange={(v) => { setValue(v); onValue(v); }} />
      <button type="button" onClick={() => setValue("7000")}>external</button>
    </>
  );
}

const box = () => screen.getByRole<HTMLInputElement>("textbox", { name: "n" });
const paste = (text: string) => fireEvent.paste(box(), { clipboardData: { getData: () => text } });

describe("typed number helpers", () => {
  it("keeps digits, one point and a leading minus", () => {
    expect(sanitizeTypedNumber("-1,2a3.4.5-")).toBe("-123.45");
    expect(sanitizeTypedNumber("$e+")).toBe("");
  });

  it("groups typed decimals and leaves legacy forms alone", () => {
    expect(groupTypedNumber("-1234567.50")).toBe("-1,234,567.50");
    expect(groupTypedNumber("1234.")).toBe("1,234.");
    expect(groupTypedNumber("1e3")).toBe("1e3");
    expect(groupTypedNumber("+5000")).toBe("+5000");
  });
});

describe("GroupedNumberInput (#3018)", () => {
  it("adds commas while typing and reports only the plain string", async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    await user.type(box(), "1234567");
    expect(box()).toHaveValue("1,234,567");
    expect(onValue).toHaveBeenLastCalledWith("1234567");
  });

  it("keeps the caret in place when a digit is inserted in the middle", async () => {
    const user = userEvent.setup();
    render(<Harness initial="123456" />);
    await user.type(box(), "9", { initialSelectionStart: 1, initialSelectionEnd: 1 });
    expect(box()).toHaveValue("1,923,456");
    expect(box().selectionStart).toBe(3);
  });

  it("keeps the caret in place when a letter is dropped", async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Harness initial="1234" onValue={onValue} />);
    await user.type(box(), "x", { initialSelectionStart: 3, initialSelectionEnd: 3 });
    expect(box()).toHaveValue("1,234");
    expect(box().selectionStart).toBe(3);
    expect(onValue).not.toHaveBeenCalled();
  });

  it("Backspace and Delete next to a comma remove the digit beyond it", async () => {
    const user = userEvent.setup();
    render(<Harness initial="12345" />);
    await user.type(box(), "{Backspace}", { initialSelectionStart: 3, initialSelectionEnd: 3 });
    expect(box()).toHaveValue("1,345");
    await user.type(box(), "{Delete}", { initialSelectionStart: 1, initialSelectionEnd: 1 });
    expect(box()).toHaveValue("145");
  });

  it("holds '-' and a trailing point back, and reverts them on blur", async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    await user.type(box(), "-");
    expect(box()).toHaveValue("-");
    expect(onValue).not.toHaveBeenCalled();
    await user.tab();
    expect(box()).toHaveValue("");
    await user.type(box(), "5.");
    expect(box()).toHaveValue("5.");
    expect(onValue.mock.calls).toEqual([["5"]]);
    await user.tab();
    expect(box()).toHaveValue("5");
  });

  it("drops its buffer when the value changes from outside", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.type(box(), "5.");
    fireEvent.click(screen.getByRole("button", { name: "external" }));
    expect(box()).toHaveValue("7,000");
  });

  it("leaves an unformatted field ungrouped", async () => {
    const user = userEvent.setup();
    render(<Harness grouped={false} />);
    await user.type(box(), "2026");
    expect(box()).toHaveValue("2026");
  });

  it.each([
    ["$1,234.50", "1234.50", "1,234.50"],
    ["25%", "25", "25"],
    [" -$1,000 ", "-1000", "-1,000"],
    ["+7", "7", "7"],
    ["+1,234", "1234", "1,234"],
  ])("normalizes a pasted %s", (text, stored, shown) => {
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    act(() => box().focus());
    paste(text);
    expect(onValue).toHaveBeenLastCalledWith(stored);
    expect(box()).toHaveValue(shown);
  });

  it.each(["abc", "1e3", "0x10", "", "1,5", "1.234,50"])("refuses a pasted %j and says why", (text) => {
    const onValue = vi.fn();
    const onPasteError = vi.fn();
    render(<Harness initial="5" onValue={onValue} onPasteError={onPasteError} />);
    paste(text);
    expect(onValue).not.toHaveBeenCalled();
    expect(box()).toHaveValue("5");
    expect(onPasteError).toHaveBeenLastCalledWith(PASTE_NUMBER_ERROR);
  });

  it("steps with the arrow keys exactly, keeping decimals", async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Harness initial="999.10" onValue={onValue} />);
    await user.type(box(), "{ArrowUp}");
    expect(onValue).toHaveBeenLastCalledWith("1000.10");
    expect(box()).toHaveValue("1,000.10");
    await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
    expect(onValue).toHaveBeenLastCalledWith("990.10");
  });

  it("reads a typed comma as the decimal point in a decimal-comma locale only", () => {
    const type = () => fireEvent.input(box(), { target: { value: "1," }, data: ",", inputType: "insertText" });
    const { unmount } = render(<Harness initial="1" />);
    type();
    expect(box()).toHaveValue("1");
    unmount();
    const format = vi.spyOn(Intl, "NumberFormat").mockImplementation(function () {
      return { format: () => "1,1" } as unknown as Intl.NumberFormat;
    });
    render(<Harness initial="1" />);
    type();
    expect(box()).toHaveValue("1.");
    format.mockRestore();
  });

  it("marks the box itself when a paste is refused and no host shows a line", () => {
    render(<Harness initial="5" />);
    paste("1,5");
    expect(box()).toHaveAttribute("aria-invalid", "true");
    expect(box()).toHaveAttribute("title", PASTE_NUMBER_ERROR);
    fireEvent.change(box(), { target: { value: "6" } });
    expect(box()).not.toHaveAttribute("aria-invalid");
  });

  it("steps from empty to -1", async () => {
    const user = userEvent.setup();
    const onValue = vi.fn();
    render(<Harness onValue={onValue} />);
    await user.type(box(), "{Shift>}{ArrowDown}{/Shift}");
    expect(onValue).toHaveBeenLastCalledWith("-1");
  });
});

describe("number field value editor (#3018)", () => {
  it("shows grouped text, commits the plain string and announces a refused paste", () => {
    const onCommit = vi.fn();
    render(<CustomFieldValueInput definition={budget} value="1234" onCommit={onCommit} debounceMs={0} />);
    const input = screen.getByRole("textbox", { name: "Budget ($)" });
    expect(input).toHaveValue("1,234");
    fireEvent.paste(input, { clipboardData: { getData: () => "lots" } });
    expect(filledAlert()).toHaveTextContent(PASTE_NUMBER_ERROR);
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.parentElement!.className).toContain("border-danger");
    fireEvent.change(input, { target: { value: "1,2345" } });
    expect((filledAlerts()[0] ?? null)).toBeNull();
    expect(onCommit).toHaveBeenCalledWith("12345");
  });

  it("marks the plain box (no affix) invalid after a refused paste", () => {
    render(<CustomFieldValueInput definition={{ ...budget, number_prefix: "", number_style: "plain", number_decimals: 2 }} value="" onCommit={vi.fn()} />);
    const input = screen.getByRole("textbox", { name: "Budget" });
    fireEvent.paste(input, { clipboardData: { getData: () => "lots" } });
    expect(input.className).toContain("border-danger");
  });
});

describe("strict parsing on the filter and validity paths (#3018)", () => {
  it("does not read 0x10 as a number", () => {
    expect(matchesNumberFilter({ kind: "number", equals: "16" }, "0x10")).toBe(false);
    expect(isValidForType(budget, "0x10")).toBe(false);
    expect(isValidForType(budget, "1e3")).toBe(true);
  });

  it("compares exactly past 2^53", () => {
    expect(matchesNumberFilter({ kind: "number", equals: "9007199254740993" }, "9007199254740992")).toBe(false);
  });
});
