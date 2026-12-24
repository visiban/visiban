import { fireEvent, within } from "@testing-library/react";

/** The open listbox of this trigger, so native `<option>`s elsewhere on the screen are never matched. */
const listbox = (trigger: HTMLElement) => document.getElementById(trigger.getAttribute("aria-controls")!)!;

/** Open a `SelectDropdown` and click the option named `name` (#3463: the flat selects are no longer native). */
export function pickOption(trigger: HTMLElement, name: string | RegExp): void {
  fireEvent.click(trigger);
  fireEvent.click(within(listbox(trigger)).getByRole("option", { name }));
}

/** The option labels a `SelectDropdown` offers; leaves it closed. */
export function optionTexts(trigger: HTMLElement): string[] {
  fireEvent.click(trigger);
  const texts = within(listbox(trigger)).getAllByRole("option").map((o) => o.textContent ?? "");
  fireEvent.click(trigger);
  return texts;
}
