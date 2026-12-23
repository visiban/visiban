import { fireEvent, screen } from "@testing-library/react";

/** Open a `SelectDropdown` and click the option named `name` (#3463: the flat selects are no longer native). */
export function pickOption(trigger: HTMLElement, name: string | RegExp): void {
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("option", { name }));
}

/** The option labels a `SelectDropdown` offers; leaves it closed. */
export function optionTexts(trigger: HTMLElement): string[] {
  fireEvent.click(trigger);
  const texts = screen.getAllByRole("option").map((o) => o.textContent ?? "");
  fireEvent.click(trigger);
  return texts;
}
