/**
 * #3554 — the empty space under the desktop board's last lane, so that lane can be scrolled up to sit
 * just under the column headers like any other. All numbers are pixels.
 */
export interface BoardEndSpaceInput {
  /** The scroller's `clientHeight`. */
  viewHeight: number;
  /** The sticky column header row's height (`--board-header-h`). */
  headerHeight: number;
  /** The content's height without the space. */
  contentHeight: number;
  /** The last drawn lane row's top, from the content's top. Null when no lane is drawn. */
  lastLaneTop: number | null;
  scrollTop: number;
  /** The space as it is now. */
  currentSpace: number;
  /** `contentHeight` at the previous measurement. */
  previousContentHeight: number;
}

export function boardEndSpace({ viewHeight, headerHeight, contentHeight, lastLaneTop, scrollTop, currentSpace, previousContentHeight }: BoardEndSpaceInput): number {
  if (lastLaneTop === null || !(viewHeight > 0) || !(headerHeight > 0) || !(contentHeight > 0)) return 0;
  // A board that fits on screen gets none, so it does not start scrolling. The exception is a scrolled board whose
  // view alone grew: the tabs row folding does that, and taking the space away then would move the board to the
  // top, bring the row back, and loop. Content that got shorter (lanes collapsed or hidden) is not that case.
  const viewOnlyGrew = scrollTop > 0 && currentSpace > 0 && Math.abs(contentHeight - previousContentHeight) <= 1;
  if (contentHeight <= viewHeight + 0.5 && !viewOnlyGrew) return 0;
  return Math.max(0, Math.ceil(viewHeight - headerHeight - (contentHeight - lastLaneTop)));
}
