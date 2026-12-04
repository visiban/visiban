/**
 * Horizontal padding for a content-sized segment (#2877). An idle segment renders no
 * ActiveMark, so it takes the check's room (`w-3` + `gap-1`, halved onto each side) as
 * padding: the label is centered, and toggling never changes the segment width. The
 * host must use `gap-1` between the mark and the label.
 */
export const segmentPadding = (active: boolean, base: "px-2" | "px-3"): string => {
  if (active) return base;
  return base === "px-2" ? "px-[1rem]" : "px-[1.25rem]";
};
