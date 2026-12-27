import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createColumn, createSwimlane } from "../../api/boards";
import type { Column, Swimlane } from "../../types";
import { COLUMN_COLORS, PALETTE_COLORS } from "../../constants/colors";
import { useInlineEditEscape } from "../../hooks/useInlineEditEscape";
import { isImeComposing } from "../../utils/imeComposition";
import { getVisibleViewport } from "../../hooks/useAnchoredPlacement";
import { focusInsertSeparator, type InsertSpot } from "./boardGrid";

interface Props {
  kind: "column" | "swimlane";
  boardId: number;
  /** Where the insert click landed. The field follows that separator as the board scrolls. */
  spot: InsertSpot;
  /** Where the new column or swimlane will go, read with the name field. */
  positionText: string | null;
  /** A consequence worth seeing before Enter (the intake role, #2298). */
  note?: string | null;
  onColumnAdded: (column: Column) => void;
  onSwimlaneAdded: (swimlane: Swimlane) => void;
  onClose: () => void;
  /** Enter or Space on the separator that took focus back. */
  onReopen: () => void;
  /** "More options…": hand the typed name to the full dialog. */
  onMoreOptions: (name: string) => void;
  /** Set while a name is typed, so another "+" does not replace the field and lose it. */
  draftRef?: React.MutableRefObject<HTMLInputElement | null>;
  /** Focus target when the separator is gone. */
  fallbackFocus?: () => HTMLElement | null;
}

const WIDTH = 256;
const MARGIN = 8;

const linkClass =
  "text-xs rounded px-1.5 py-1 [@media(pointer:coarse)]:min-h-11 text-fg-secondary hover:text-fg hover:bg-surface-hover transition motion-reduce:transition-none focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40";

/**
 * The name field a separator's "+" opens (#749): Enter creates at that position, Escape or
 * leaving it empty cancels. A name-only create, with the dialog's default color; limits and
 * the rest stay in the dialog behind "More options…". Portaled and `fixed`, so it adds no
 * layout and the board's scroll box cannot clip it.
 */
export default function InlineAddField({ kind, boardId, spot, positionText, note, onColumnAdded, onSwimlaneAdded, onClose, onReopen, onMoreOptions, draftRef, fallbackFocus }: Props) {
  const noun = kind === "column" ? "column" : "swimlane";
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A ref, not `saving`: two Enter presses in one frame both read the stale state.
  const savingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // The click point relative to the separator, so the field stays beside it through a scroll.
  const offset = useRef<{ dx: number; dy: number } | null>(null);
  if (offset.current === null) {
    const r = spot.anchor.getBoundingClientRect();
    offset.current = { dx: spot.x - r.left, dy: spot.y - r.top };
  }
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    if (!draftRef) return;
    draftRef.current = name.trim() ? inputRef.current : null;
    return () => { draftRef.current = null; };
  }, [name, draftRef]);
  // The grid can go away under the field (a view switch): close, or it would come back with no anchor.
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => () => { if (!spot.anchor.isConnected) closeRef.current(); }, [spot]);
  const place = useCallback(() => {
    const { anchor } = spot;
    if (!anchor.isConnected) return;
    const r = anchor.getBoundingClientRect();
    const vv = getVisibleViewport();
    const height = panelRef.current?.offsetHeight ?? 0;
    const width = Math.min(WIDTH, vv.width - MARGIN * 2);
    const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));
    const next = {
      left: clamp(r.left + offset.current!.dx - width / 2, vv.left + MARGIN, vv.left + vv.width - width - MARGIN),
      top: clamp(r.top + offset.current!.dy + 4, vv.top + MARGIN, vv.top + vv.height - height - MARGIN),
    };
    setPos((p) => (p && p.left === next.left && p.top === next.top ? p : next));
  }, [spot]);
  // Every render: an error or the note changes the height.
  useLayoutEffect(place);
  // Another user's change removed the separator: an empty field has nothing left to point at.
  useEffect(() => { if (!spot.anchor.isConnected && !name.trim() && !savingRef.current) closeRef.current(); });
  useEffect(() => {
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    window.visualViewport?.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("resize", place);
    };
  }, [place]);

  const focusPlus = () => {
    if (spot.anchor.isConnected) focusInsertSeparator(spot.anchor, `Insert ${noun} here`, onReopen);
    else fallbackFocus?.()?.focus();
  };
  const cancel = () => {
    onClose();
    focusPlus();
  };

  useInlineEditEscape(
    () => !!panelRef.current?.contains(document.activeElement),
    // Held while a create is in flight: its result still has to land here.
    () => { if (!savingRef.current) cancel(); },
  );

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed || savingRef.current) return;
    savingRef.current = true;
    // Before the buttons disable, or focus on a pressed button drops to <body>.
    inputRef.current?.focus();
    setSaving(true);
    setError(null);
    try {
      if (kind === "column") onColumnAdded(await createColumn(boardId, { name: trimmed, color: COLUMN_COLORS[0] }));
      else onSwimlaneAdded(await createSwimlane(boardId, { name: trimmed, contact_email: "", color: PALETTE_COLORS[0] }));
      // Another "+" may have replaced this field while the request ran; leave that one alone.
      if (!mountedRef.current) return;
      const held = !!panelRef.current?.contains(document.activeElement);
      onClose();
      if (held) focusPlus();
    } catch (err: unknown) {
      const data = (err as { response?: { data?: { detail?: string; name?: string[] } } })?.response?.data;
      setError(data?.detail ?? data?.name?.[0] ?? `Failed to add ${noun}. Please try again.`);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const onBlur = (e: React.FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && panelRef.current?.contains(next)) return;
    // Switching windows blurs the field but leaves it the active element: not a cancel.
    if (e.target === document.activeElement) return;
    // Typed text is never thrown away by a click elsewhere.
    if (name.trim() || savingRef.current) return;
    onClose();
    // Focus went nowhere (a click on plain board): give it back to the "+", after the press settles.
    if (!next) requestAnimationFrame(() => { if (document.activeElement === document.body) focusPlus(); });
  };

  const describedBy = [positionText ? "inline-add-position" : null, error ? "inline-add-error" : null].filter(Boolean).join(" ");
  // A press on a button must not blur the empty field and cancel it first (Safari gives buttons no focus).
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();

  return createPortal(
    <div
      ref={panelRef}
      role="group"
      aria-label={`Add ${noun} here`}
      data-testid="inline-add-field"
      data-shortcut-scope="popover"
      onBlur={onBlur}
      className="fixed z-40 bg-surface border border-line-strong rounded-lg shadow-xl p-2 text-sm"
      style={{ width: WIDTH, maxWidth: `calc(100vw - ${MARGIN * 2}px)`, left: pos?.left ?? 0, top: pos?.top ?? 0 }}
    >
      <input
        ref={inputRef}
        autoFocus
        aria-label={`New ${noun} name`}
        aria-describedby={describedBy || undefined}
        aria-invalid={error ? true : undefined}
        // Read-only while saving: anything typed now would be lost.
        readOnly={saving}
        value={name}
        onChange={(e) => { setName(e.target.value); setError(null); }}
        onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) void submit(); }}
        placeholder={kind === "column" ? "Column name" : "Swimlane name"}
        className="w-full bg-surface border border-line rounded px-2 py-1.5 [@media(pointer:coarse)]:min-h-11 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted"
      />
      {positionText && <span id="inline-add-position" hidden>{positionText}</span>}
      {note && <p className="text-xs text-fg-secondary mt-1.5 break-words">{note}</p>}
      <p id="inline-add-error" role="alert" className="text-xs text-danger mt-1.5 empty:mt-0 break-words">{error}</p>
      <div className="flex items-center justify-between gap-1 mt-1">
        <button type="button" onMouseDown={keepFocus} disabled={saving} onClick={() => onMoreOptions(name)} className={linkClass}>More options…</button>
        <span className="flex gap-1">
          <button type="button" onMouseDown={keepFocus} disabled={saving} onClick={cancel} className={linkClass}>Cancel</button>
          <button type="button" onMouseDown={keepFocus} disabled={!name.trim() || saving} onClick={() => void submit()} className={`${linkClass} font-medium`}>
            {saving ? "Adding…" : "Add"}
          </button>
        </span>
      </div>
    </div>,
    document.body,
  );
}
