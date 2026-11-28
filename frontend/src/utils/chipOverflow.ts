/**
 * #2696 — how many filter chips fit on the bar's single line.
 *
 * `widths` are the chips' natural widths in order. When they all fit, every chip shows. Otherwise the
 * "+N more" button takes `moreWidth` of the line and the chips that still fit beside it show. The result
 * is a prefix of the list, so the order a user reads in the bar is the order of the Active section.
 */
export function fitCount(widths: number[], available: number, gap: number, moreWidth: number): number {
  if (widths.length === 0) return 0;
  // An unmeasured line (not laid out yet, or no layout engine) cannot say what overflows: show everything.
  if (available <= 0) return widths.length;
  const total = widths.reduce((sum, w) => sum + w, 0) + gap * (widths.length - 1);
  if (total <= available) return widths.length;
  let used = moreWidth;
  let count = 0;
  for (const w of widths) {
    used += gap + w;
    if (used > available) break;
    count += 1;
  }
  return count;
}
