/**
 * The classes an element would have while focused, derived from its real class string, so a
 * ring can be shown without focus and without writing the ring classes a second time.
 * The unprefixed utilities are safelisted in `tailwind.styleguide.config.js`.
 */
export function forceFocus(className: string): string {
  return className
    .split(" ")
    .map((c) => (c.startsWith("focus:") ? c.slice("focus:".length) : c))
    .join(" ");
}
