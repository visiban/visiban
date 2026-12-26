import { cloneElement, useCallback, useLayoutEffect, useState, type ReactElement, type Ref, type RefObject } from "react";
import { assignRef } from "../../utils/assignRef";
import Tooltip from "./Tooltip";

interface Props {
  /** The full name the element shows, and the text of the reveal. */
  name: string;
  /**
   * The child is already a tab stop (a link, a button), so it gets no `tabIndex`. Left out, a plain
   * name becomes a tab stop, but only while it is clipped.
   */
  interactive?: boolean;
  /** The element inside the child that clips, when it is not the child itself (the board switcher's label, which clamps to two lines on a phone). */
  textRef?: RefObject<HTMLElement | null>;
  /** Hold the reveal back while the child's own popover is open. */
  suspended?: boolean;
  /** One DOM element (or a router link) that carries `truncate` and renders `name`, with no `title`. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- accepts any cloned child element; only cloneElement's shape matters here
  children: ReactElement<any>;
}

/** A tap target and a ring for a plain name that has become a tab stop; the line box grows, the header does not. */
const PLAIN_STOP =
  "rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis [@media(pointer:coarse)]:leading-[2.75rem]";

/**
 * A one-line name in a fixed-height header, revealed in full on focus, tap or hover (#2747, owner ruling
 * 2026-12-26). The header has no room to wrap it, so the full text opens in the shared Tooltip and the header
 * keeps its height. The reveal exists only while the name is actually clipped (measured), so a name that fits
 * adds no tab stop. A CSS clip never shortens what a screen reader reads, so the tooltip is not a description
 * of the name: it would be read twice.
 */
export default function ClippedName({ name, interactive = false, textRef, suspended = false, children }: Props) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [clipped, setClipped] = useState(false);

  useLayoutEffect(() => {
    const text = textRef ? textRef.current : el;
    if (!text) return;
    // A clamped label hides whole lines. A one-line name is judged by width only: its descenders can overflow the line box.
    const measure = () => setClipped(text.scrollWidth > text.clientWidth || (!!textRef && text.scrollHeight > text.clientHeight + 4));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(text);
    return () => ro.disconnect();
  }, [el, name, textRef]);

  // cloneElement's `ref` replaces the child's own (the rename button's focus return), so forward to both.
  const childRef = (children.props as { ref?: Ref<HTMLElement> }).ref;
  const ref = useCallback((node: HTMLElement | null) => {
    setEl(node);
    assignRef(childRef, node);
  }, [childRef]);

  const plainStop = clipped && !interactive;
  return (
    <Tooltip content={name} wrap describe={false} disabled={!clipped || suspended} openOnClick={plainStop}>
      {cloneElement(children, {
        ref,
        ...(plainStop && { tabIndex: 0, className: `${children.props.className ?? ""} ${PLAIN_STOP}` }),
      })}
    </Tooltip>
  );
}
