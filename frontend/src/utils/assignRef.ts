import type { Ref } from "react";

/** Hands `node` to a callback or object ref; module-level so a component never mutates a prop. */
export function assignRef(ref: Ref<HTMLElement> | undefined, node: HTMLElement | null) {
  if (typeof ref === "function") ref(node);
  else if (ref) (ref as { current: HTMLElement | null }).current = node;
}
