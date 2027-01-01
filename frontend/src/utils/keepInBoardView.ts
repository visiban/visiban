/** Least space kept between the box and the edges of the visible board. */
const EDGE = 8;

/**
 * Shift an `absolute left-0` box sideways so it stays inside the board scroller's visible area. Left alone, the
 * box of a column at the right edge is cut off and widens the scroller. It stays a child of its trigger (hover
 * crossing depends on that), so this moves it instead of portaling it like `Common/Tooltip`.
 */
export function keepInBoardView(box: HTMLElement): void {
  const scroller = box.closest<HTMLElement>("[data-board-scroll]");
  if (!scroller) return;
  box.style.left = "0px";
  box.style.maxWidth = "";
  const areaLeft = scroller.getBoundingClientRect().left + scroller.clientLeft + EDGE;
  const areaWidth = scroller.clientWidth - 2 * EDGE;
  if (box.offsetWidth > areaWidth) box.style.maxWidth = `${areaWidth}px`;
  const r = box.getBoundingClientRect();
  const shift = Math.max(areaLeft - r.left, Math.min(0, areaLeft + areaWidth - r.right));
  box.style.left = `${shift}px`;
}
