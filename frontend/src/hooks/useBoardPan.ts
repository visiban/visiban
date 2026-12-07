import { useEffect, useRef } from "react";
import { isCardSheetKey } from "../utils/keyboard";

/** Elements whose own Space press must win over pan (#2966). Text fields are covered by isEditableFocused. */
const INTERACTIVE_CONTROL = [
  "button", "a[href]", "summary",
  '[role="button"]', '[role="link"]', '[role="menuitem"]', '[role="menuitemcheckbox"]', '[role="menuitemradio"]',
  '[role="checkbox"]', '[role="radio"]', '[role="switch"]', '[role="tab"]', '[role="option"]',
  '[role="combobox"]', '[role="slider"]', '[role="spinbutton"]',
].join(", ");

/**
 * Space+drag board panning — Figma/Miro convention.
 *
 * Accepts a raw element (or null) rather than a RefObject so that callers can
 * use a callback ref (`ref={setScrollEl}` + `useState`) and the effect
 * re-runs whenever the scroll container mounts or unmounts (e.g. when the user
 * switches between Board / Summary / Analytics views).
 *
 * Holding Space arms pan mode (cursor: grab). Pressing the primary mouse
 * button while pan mode is armed activates dragging (cursor: grabbing) and
 * translates subsequent mouse movement 1:1 into scrollLeft/scrollTop on the
 * scroll container. Releasing Space or the mouse button ends pan mode.
 *
 * Guards:
 *   - Space keydown is ignored when focus is inside an input, textarea, or
 *     contenteditable so users can type spaces normally in form fields.
 *   - It is also ignored when it comes from a card sheet/peek, any modal dialog
 *     or a `data-shortcut-scope` surface, so it presses the focused control.
 *   - It is ignored on a focused button or other control (INTERACTIVE_CONTROL),
 *     so Space presses it as Enter does (#2966), except on the onboarding
 *     tour's pan step, whose copy says to hold Space.
 *   - mousedown suppresses dnd-kit via preventDefault + stopPropagation only
 *     while pan mode is active, so normal card drag-and-drop is unaffected.
 *   - Hit-area guard: elements with [data-no-pan] (column headers, swimlane
 *     labels, card surfaces) prevent pan from starting when clicked directly,
 *     although Space+drag on the cell background always works.
 */
export function useBoardPan(el: HTMLElement | null) {
  const panArmed = useRef(false);   // Space is currently held
  const panActive = useRef(false);  // mouse button is down while Space held
  const origin = useRef({ x: 0, y: 0, scrollLeft: 0, scrollTop: 0 });

  useEffect(() => {
    if (!el) return;

    function isEditableFocused() {
      const tag = (document.activeElement as HTMLElement)?.tagName;
      const ce = (document.activeElement as HTMLElement)?.isContentEditable;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || ce;
    }

    function armPan() {
      if (isEditableFocused()) return;
      panArmed.current = true;
      el!.style.cursor = "grab";
    }

    function disarmPan() {
      panArmed.current = false;
      panActive.current = false;
      el!.style.cursor = "";
    }

    function onKeyDown(e: KeyboardEvent) {
      // Space on a focused card face opens the card (#2273, #2358); it must not also arm pan.
      if (e.defaultPrevented || (e.target instanceof Element && e.target.closest("[data-card-id]"))) return;
      // Space inside a dialog, card sheet/peek or popover presses the focused control. isCardSheetKey
      // also covers layers the sheet portals to <body>. The onboarding tour's pan step says to hold
      // Space, so it still arms pan there.
      if (isCardSheetKey(e) || (e.target instanceof Element && e.target.closest('[aria-modal="true"]:not([data-tour-pan]), [data-shortcut-scope]'))) return;
      // Space on a focused button or other control presses it (#2966): the column header's Policy, add (+),
      // collapse and commitment buttons, and any other control on the board. Cancelling it here would leave
      // only Enter working. The tour's pan step keeps its exception: its own buttons hold focus there.
      if (e.target instanceof Element && !e.target.closest("[data-tour-pan]") && e.target.closest(INTERACTIVE_CONTROL)) return;
      if (e.code === "Space" && !e.repeat && !isEditableFocused()) {
        e.preventDefault(); // prevent browser default Space-to-scroll
        if (!panArmed.current) armPan();
      }
    }

    function onKeyUp(e: KeyboardEvent) {
      if (e.code === "Space") disarmPan();
    }

    function onMouseDown(e: MouseEvent) {
      if (!panArmed.current || e.button !== 0) return;
      const target = e.target as HTMLElement;
      if (target.closest("[data-no-pan]")) return;
      e.preventDefault();
      e.stopPropagation();
      panActive.current = true;
      el!.style.cursor = "grabbing";
      origin.current = {
        x: e.clientX,
        y: e.clientY,
        scrollLeft: el!.scrollLeft,
        scrollTop: el!.scrollTop,
      };
    }

    function onMouseMove(e: MouseEvent) {
      if (!panActive.current) return;
      const dx = e.clientX - origin.current.x;
      const dy = e.clientY - origin.current.y;
      el!.scrollLeft = origin.current.scrollLeft - dx;
      el!.scrollTop = origin.current.scrollTop - dy;
    }

    function onMouseUp() {
      if (!panActive.current) return;
      panActive.current = false;
      if (panArmed.current) el!.style.cursor = "grab";
    }

    // Blur deactivates pan so Space held during window switch doesn't linger
    function onBlur() { disarmPan(); }

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    el.addEventListener("mousedown", onMouseDown);
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);

    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      el.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      el.style.cursor = "";
    };
  }, [el]);
}
