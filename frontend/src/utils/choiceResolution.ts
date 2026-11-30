import type { DimensionResolution } from "../types";

/**
 * The resolution a dimension's map gives one choice, or undefined. Own keys only: a choice is
 * user text, and "constructor" or "__proto__" must not read from Object.prototype (#2730).
 */
export function ownResolution(
  resolutions: Record<string, DimensionResolution> | null | undefined,
  choice: string,
): DimensionResolution | undefined {
  return resolutions && Object.hasOwn(resolutions, choice) ? resolutions[choice] : undefined;
}
