import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { POPOVER_VIEWPORT_MARGIN, clampLeftToVisible, getVisibleViewport, subscribeVisualViewport } from "../../hooks/useAnchoredPlacement";
import type { EffectiveBoardMember } from "../../types";
import { userDisplayName } from "../../types";
import { isImeComposing } from "../../utils/imeComposition";

interface Props {
  value: string;
  onChange: (val: string) => void;
  onSubmit?: () => void;
  members: EffectiveBoardMember[];
  placeholder?: string;
  rows?: number;
  className?: string;
  /** Accessible name; falls back to the placeholder, which is not a reliable name on its own. */
  ariaLabel?: string;
  /** Id of text that explains the field, read after its name. */
  describedBy?: string;
  readOnly?: boolean;
}

interface MentionState {
  active: boolean;
  query: string;
  startIndex: number; // index of the '@' in value
}

/** Whether any part of `r` lies inside the viewport and the nearest scrollable ancestor's visible box. */
function isRectVisible(r: DOMRect, el: HTMLElement): boolean {
  const vv = getVisibleViewport();
  let top = vv.top;
  let bottom = vv.top + vv.height;
  for (let a = el.parentElement; a; a = a.parentElement) {
    const oy = getComputedStyle(a).overflowY;
    if (oy === "auto" || oy === "scroll" || oy === "overlay") {
      const ar = a.getBoundingClientRect();
      top = Math.max(top, ar.top);
      bottom = Math.min(bottom, ar.bottom);
      break;
    }
  }
  return r.bottom > top && r.top < bottom;
}

export default function MentionTextarea({ value, onChange, onSubmit, members, placeholder, rows = 2, className, ariaLabel, describedBy, readOnly }: Props) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // Stable per-instance ids so several MentionTextareas on one page never collide (#2137).
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;
  const optionId = (userId: number | undefined) => `${baseId}-option-${userId}`;
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [mention, setMention] = useState<MentionState>({ active: false, query: "", startIndex: -1 });
  const [selectedIndex, setSelectedIndex] = useState(0);
  // Side chosen on first placement, kept while the list narrows so it never flips across the textarea.
  const sideRef = useRef<"below" | "above" | undefined>(undefined);
  // Textarea rect at the last placement; the follow loop below re-places when it moves.
  const lastRectRef = useRef<{ top: number; bottom: number; left: number } | null>(null);

  const suggestions = mention.active
    ? members
        .map((m) => m.user)
        .filter((u) => {
          const q = mention.query.toLowerCase();
          return u.username.toLowerCase().startsWith(q) || userDisplayName(u).toLowerCase().startsWith(q);
        })
        .slice(0, 6)
    : [];

  const open = mention.active && suggestions.length > 0;
  // selectedIndex is reset in an effect, so it can be stale for one render after the list narrows.
  const activeUser = suggestions[Math.min(selectedIndex, suggestions.length - 1)];

  // The list is `position: fixed` (not `absolute bottom-full`) so the card sheet's scroll region
  // cannot clip it (#2092). It stays in this component's DOM subtree rather than a body portal
  // because the sheet's focus trap and click-outside dismissal treat a portal as outside the
  // dialog. Focus never leaves the textarea: options preventDefault on mousedown.
  const place = () => {
    const ta = textareaRef.current;
    const el = dropdownRef.current;
    if (!ta || !el) return;
    const r = ta.getBoundingClientRect();
    lastRectRef.current = { top: r.top, bottom: r.bottom, left: r.left };
    // Measure the natural height with no inline cap from an earlier placement. Clearing the cap
    // clamps a capped list's scrollTop to 0, so keep it and restore it once the cap is back (#967).
    const scrollTop = el.scrollTop;
    el.style.maxHeight = "";
    const natural = el.offsetHeight;
    if (natural === 0) return; // not rendered yet / transient empty render: stay hidden or as-is
    const margin = POPOVER_VIEWPORT_MARGIN;
    const gap = 4;
    // Measure against the visible viewport so the on-screen keyboard is excluded (#2138).
    const vv = getVisibleViewport();
    const spaceBelow = vv.top + vv.height - margin - (r.bottom + gap);
    const spaceAbove = r.top - gap - (vv.top + margin);
    // Keep the side chosen earlier while the list still fits there (no flip as it narrows); else
    // below, else above, else the larger side with the list capped to it. The list NEVER overlaps
    // the textarea (the user is typing in it) and is never pinned: the side and cap are recomputed
    // on every re-measure, so a list that shrinks leaves the capped side as soon as it fits.
    let side: "below" | "above";
    if (sideRef.current === "below" && natural <= spaceBelow) side = "below";
    else if (sideRef.current === "above" && natural <= spaceAbove) side = "above";
    else if (natural <= spaceBelow) side = "below";
    else if (natural <= spaceAbove) side = "above";
    else side = spaceBelow >= spaceAbove ? "below" : "above";
    const space = Math.max(0, side === "below" ? spaceBelow : spaceAbove);
    const height = Math.min(natural, space);
    if (natural > space) el.style.maxHeight = `${space}px`;
    el.scrollTop = scrollTop;
    sideRef.current = side;
    el.style.top = `${side === "below" ? r.bottom + gap : r.top - gap - height}px`;
    el.style.left = `${clampLeftToVisible(r.left, el.offsetWidth, margin)}px`;
    // Re-anchoring (not dismissing) means the textarea can scroll out of view while the list is
    // open: out of the viewport, or under the card sheet's header/footer, which clip it inside the
    // nearest scrollable ancestor. Hide the list then rather than leave it attached to an invisible field.
    el.style.visibility = isRectVisible(r, ta) ? "" : "hidden";
  };

  // Re-measure when the visible options change height. Keyed on the ids, not the count: an option
  // is two lines only when its display name differs from its username, so a same-length list can
  // change height (frontend/CLAUDE.md: never estimate height from an item count).
  const suggestionKey = suggestions.map((u) => u.id).join(",");
  useLayoutEffect(() => {
    if (!open) {
      sideRef.current = undefined;
      return;
    }
    // A new query is a new list: start at its first option, not at the old scroll offset that
    // place() restores (the scroll-into-view effect does not run when the selection is already 0).
    if (dropdownRef.current) dropdownRef.current.scrollTop = 0;
    place();
  }, [open, suggestionKey]);

  // Follow the textarea while the list is open. The card sheet re-places itself about 150ms after a
  // resize or board scroll-end, with a slide, and no scroll/resize event fires for that; a per-frame
  // rect comparison (cheap, only while open) is the least invasive way to stay attached to it.
  useEffect(() => {
    if (!open) return;
    let id = requestAnimationFrame(function tick() {
      const r = textareaRef.current?.getBoundingClientRect();
      const l = lastRectRef.current;
      if (r && (!l || r.top !== l.top || r.bottom !== l.bottom || r.left !== l.left)) place();
      id = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(id);
  }, [open]);

  // Re-anchor (never dismiss) on scroll and resize: typing makes the browser scroll the caret into
  // view, so closing on scroll would end the list mid-word. Capture catches inner scroll regions.
  // The list's own scroll is ignored: it cannot move the textarea, and re-placing on it cleared the
  // cap mid-scroll, snapping a capped list back to its first option (#967).
  useEffect(() => {
    if (!open) return;
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && dropdownRef.current?.contains(e.target)) return;
      place();
    };
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", place);
    const unsubscribeViewport = subscribeVisualViewport(place);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", place);
      unsubscribeViewport();
    };
  }, [open]);

  // Keep the keyboard-selected option visible when the list is capped to a short viewport.
  useEffect(() => {
    if (!open) return;
    dropdownRef.current?.children[selectedIndex]?.scrollIntoView?.({ block: "nearest" });
  }, [open, selectedIndex]);

  // Reset selection when suggestions change
  useEffect(() => {
    setSelectedIndex(0);
  }, [mention.query]);

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newVal = e.target.value;
    const cursor = e.target.selectionStart ?? newVal.length;

    // Find the @-word before the cursor
    const textBeforeCursor = newVal.slice(0, cursor);
    const match = textBeforeCursor.match(/@([\w.]*)$/);

    if (match) {
      setMention({ active: true, query: match[1], startIndex: cursor - match[0].length });
    } else {
      setMention({ active: false, query: "", startIndex: -1 });
    }

    onChange(newVal);
  };

  const insertMention = (username: string) => {
    const before = value.slice(0, mention.startIndex);
    const after = value.slice(mention.startIndex + 1 + mention.query.length);
    const newVal = `${before}@${username} ${after}`;
    onChange(newVal);
    setMention({ active: false, query: "", startIndex: -1 });

    // Focus and the cursor move in a layout effect once the parent has committed the new value (focus
    // rule 3, #2608, #2632): setSelectionRange before then is reset by the value change.
    pendingCursorRef.current = { text: newVal, pos: before.length + username.length + 2 }; // '@' + username + ' '
    setCursorTick((n) => n + 1);
  };
  const pendingCursorRef = useRef<{ text: string; pos: number } | null>(null);
  const [cursorTick, setCursorTick] = useState(0);
  useLayoutEffect(() => {
    const pending = pendingCursorRef.current;
    const ta = textareaRef.current;
    if (!pending || !ta) return;
    // Always consume on the first run after the pick: a parent that normalizes the value would
    // otherwise leave this pending and steal focus on a later matching value. Mismatch is best-effort.
    pendingCursorRef.current = null;
    const pos = value === pending.text ? pending.pos : Math.min(pending.pos, value.length);
    ta.focus();
    ta.setSelectionRange(pos, pos);
  }, [value, cursorTick]);

  // Escape closes the open suggestion popup (priority 43, above the card panel's 30) rather than
  // also closing the panel; returns false with no popup so Escape still reaches the panel (#2036).
  useEscapeStack(() => {
    if (!mention.active || suggestions.length === 0) return false;
    setMention({ active: false, query: "", startIndex: -1 });
  }, 43);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter without Shift submits the comment (when mention dropdown is not active); with nothing to
    // submit, Enter is a new line (#3661).
    if (onSubmit && e.key === "Enter" && !isImeComposing(e) && !e.shiftKey && (!mention.active || suggestions.length === 0)) {
      e.preventDefault();
      onSubmit();
      return;
    }

    if (!mention.active || suggestions.length === 0) return;

    // The list's own Escape, closed by the useEscapeStack registration above (#2036). Marked used, so a form
    // around the field (a comment edit) does not cancel on it as well (#3661).
    if (e.key === "Escape" && !isImeComposing(e)) { e.preventDefault(); return; }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(i + 1, suggestions.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(i - 1, 0));
    } else if ((e.key === "Enter" && !isImeComposing(e)) || e.key === "Tab") {
      e.preventDefault();
      insertMention(suggestions[selectedIndex].username);
    }
  };

  return (
    <div className="relative">
      <textarea
        ref={textareaRef}
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        rows={rows}
        className={`max-sm:min-h-11 placeholder-fg-muted ${className ?? ""}`}
        // ARIA 1.2 combobox: focus stays here while arrow keys move the active option (#2137).
        role="combobox"
        aria-label={ariaLabel ?? placeholder}
        aria-describedby={describedBy}
        readOnly={readOnly}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open ? optionId(activeUser?.id) : undefined}
      />
      {open && (
        <div
          ref={dropdownRef}
          id={listboxId}
          role="listbox"
          aria-label="Mention suggestions"
          // Hidden until the layout effect measures and places it (no flash at 0,0).
          style={{ position: "fixed", visibility: "hidden", top: 0, left: 0 }}
          className="z-[60] w-56 max-w-[calc(100vw-16px)] max-h-[calc(100vh-16px)] bg-surface border border-line-strong rounded-lg shadow-lg overflow-y-auto"
        >
          {suggestions.map((u, i) => (
            <div
              key={u.id}
              id={optionId(u.id)}
              role="option"
              aria-selected={i === selectedIndex}
              onMouseDown={(e) => { e.preventDefault(); insertMention(u.username); }}
              className={`w-full max-sm:min-h-11 text-left px-3 py-2 text-sm group flex flex-col cursor-pointer hover:bg-surface-hover transition ${
                i === selectedIndex ? "bg-surface-hover ring-1 ring-inset ring-primary-emphasis" : ""
              }`}
            >
              <span className="font-medium text-fg break-all">@{u.username}</span>
              {userDisplayName(u) !== u.username && (
                <span className={`text-xs break-words ${i === selectedIndex ? "text-fg-secondary" : "text-fg-tertiary"} group-hover:text-fg-secondary`}>{userDisplayName(u)}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
