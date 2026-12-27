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
}

export function boardEndSpace({ viewHeight, headerHeight, contentHeight, lastLaneTop, scrollTop, currentSpace }: BoardEndSpaceInput): number {
  if (lastLaneTop === null || !(viewHeight > 0) || !(headerHeight > 0) || !(contentHeight > 0)) return 0;
  // A board that fits on screen must not start scrolling. One that is already scrolled keeps what holds it in
  // place (never more than it has): the collapsing tabs row makes the view taller, and taking the space away
  // then would move the board to the top, bring the row back, and loop.
  if (contentHeight <= viewHeight + 0.5) {
    if (!(scrollTop > 0)) return 0;
    return Math.max(0, Math.min(currentSpace, Math.ceil(scrollTop + viewHeight - contentHeight)));
  }
  return Math.max(0, Math.ceil(viewHeight - headerHeight - (contentHeight - lastLaneTop)));
}
