import { useLayoutEffect, useState } from "react";
import { boardEndSpace } from "../utils/boardEndSpace";

/**
 * #3554 — sizes the spacer that ends the desktop grid. Put the returned ref on an empty element that is the
 * grid's LAST child: its top is the content's height without it, so it is never part of its own measurement.
 * The height is written straight to the element, so scrolling and resizing never re-render React.
 */
export function useBoardEndSpace(scrollEl: HTMLElement | null): (el: HTMLDivElement | null) => void {
  const [spacer, setSpacer] = useState<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const grid = spacer?.parentElement;
    if (!scrollEl || !spacer || !grid) return;
    let space = 0;
    let previousContentHeight = 0;
    // True while the board fits and the space is only kept because it is scrolled: then reaching the top releases it.
    let holding = false;
    const update = () => {
      const lanes = grid.querySelectorAll<HTMLElement>(":scope > [data-lane-row]");
      const last = lanes[lanes.length - 1];
      // Content coordinates: the same wherever the board is scrolled.
      const origin = scrollEl.getBoundingClientRect().top + scrollEl.clientTop - scrollEl.scrollTop;
      const contentHeight = spacer.getBoundingClientRect().top - origin;
      const next = boardEndSpace({
        viewHeight: scrollEl.clientHeight,
        headerHeight: parseFloat(getComputedStyle(scrollEl).getPropertyValue("--board-header-h")) || 0,
        contentHeight,
        lastLaneTop: last ? last.getBoundingClientRect().top - origin : null,
        scrollTop: scrollEl.scrollTop,
        currentSpace: space,
        previousContentHeight,
      });
      previousContentHeight = contentHeight;
      holding = next > 0 && contentHeight <= scrollEl.clientHeight + 0.5;
      if (next === space) return;
      space = next;
      spacer.style.setProperty("height", `${next}px`);
    };
    const onScroll = () => { if (holding) update(); };

    // The spacer and its ancestors are never observed: writing its height must not re-notify this observer.
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    const observe = () => {
      sizes?.disconnect();
      sizes?.observe(scrollEl);
      for (const child of Array.from(grid.children)) if (child !== spacer) sizes?.observe(child);
    };
    // Lanes added, hidden or re-sorted change which lane is last without any of them changing size.
    const children = new MutationObserver(() => { observe(); update(); });
    children.observe(grid, { childList: true });
    scrollEl.addEventListener("scroll", onScroll, { passive: true });
    observe();
    update();
    return () => {
      sizes?.disconnect();
      children.disconnect();
      scrollEl.removeEventListener("scroll", onScroll);
    };
  }, [scrollEl, spacer]);

  return setSpacer;
}
