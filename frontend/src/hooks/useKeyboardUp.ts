import { useEffect, useState } from "react";

/** Height the on-screen keyboard must take from the layout viewport to count as "up" (#3198). */
export const KEYBOARD_MIN_PX = 120;

/**
 * Whether `visualViewport` is shorter than the layout viewport by at least `KEYBOARD_MIN_PX`,
 * which on a phone is the on-screen keyboard. Only on a coarse pointer: a desktop browser zoom or
 * a docked devtools panel also shrinks the visual viewport and must not hide the chip row.
 * Absent `visualViewport` (old browsers, jsdom) is never "up".
 *
 * The visible height is taken at its on-screen size (`height * scale`): a pinch zoom shrinks
 * `visualViewport.height` in CSS pixels without covering any of the screen, so it is not a
 * keyboard (#3256). Phone sheets that sit on the keyboard read this to drop the home-indicator
 * inset, which a zoomed sheet still sits on.
 */
export function useKeyboardUp(): boolean {
  const [up, setUp] = useState(false);
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;
    const coarse = () => typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    const update = () => setUp(coarse() && window.innerHeight - vv.height * (vv.scale || 1) >= KEYBOARD_MIN_PX);
    update();
    vv.addEventListener("resize", update);
    return () => vv.removeEventListener("resize", update);
  }, []);
  return up;
}
