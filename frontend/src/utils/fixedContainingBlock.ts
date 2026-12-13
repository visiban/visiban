/**
 * Whether `el` or an ancestor makes itself the containing block of `position: fixed` descendants (transform, filter,
 * containment and friends). A fixed popover portaled into such an element is positioned against it, not the
 * viewport, and may be clipped by it (#3073).
 */
export function hasFixedContainingBlock(el: HTMLElement): boolean {
  for (let node: HTMLElement | null = el; node && node !== document.documentElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    const set = ["transform", "translate", "scale", "rotate", "filter", "backdrop-filter", "perspective"]
      .some((name) => !["", "none"].includes(style.getPropertyValue(name)));
    if (set || /paint|layout|strict|content/.test(style.getPropertyValue("contain"))
      || /transform|translate|scale|rotate|filter|perspective/.test(style.getPropertyValue("will-change"))) {
      return true;
    }
  }
  return false;
}
