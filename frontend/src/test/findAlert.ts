import { screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";

/**
 * Waits for an alert's text, never for the alert (#3161, #3162). Several components mount an empty
 * `role="alert"` slot and fill it later (#2232), so `findByRole("alert")` can resolve on the slot
 * before the message is rendered.
 */
export const findAlert = (text: string | RegExp) => screen.findByText(text, { selector: '[role="alert"]' });

/** The alerts that say something; an empty mounted slot is not one. */
export const filledAlerts = () => screen.queryAllByRole("alert").filter((el) => /\S/.test(el.textContent ?? ""));

/** The one alert on screen that says anything. */
export const filledAlert = () => {
  const filled = filledAlerts();
  expect(filled).toHaveLength(1);
  return filled[0];
};

/** The one alert on screen, once it says anything: for a test that reads the text afterwards. */
export const findFilledAlert = () => waitFor(filledAlert);
