import { useEffect, useId, useRef, useState } from "react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { CARD_ADD_ACTION_LABELS, type CardAddActionKey } from "./cardSectionPresence";

/** Above the sheet's close (30), below its 34.5+ row controls and 35+ confirms; the registry is in useEscapeStack.ts. */
const PHONE_ADD_LIST_ESCAPE_PRIORITY = 34.3;

interface Props {
  /** Omitted when the viewer cannot move this card (or moves are paused): the button is not offered. */
  onMove?: () => void;
  /** `cardAddActions`: the same rules as the "Add to this card" row (#3305); cardDetailSections2905.test.tsx holds the two equal. */
  addActions: CardAddActionKey[];
  onAdd: (key: CardAddActionKey) => void;
  /** Omitted for someone who cannot comment. */
  onComment?: () => void;
}

/**
 * The phone card sheet's bottom bar (#2905, spec #2893 § Phone): Move, Add and Comment, 44px
 * each, always on screen below the scrolling body (the body is the only scroller, so the bar
 * stays reachable with the on-screen keyboard up). Add opens the empty sections' add actions (the
 * "Add to this card" row's, #3305) in a list above the bar; it is offered only while there is
 * something to add.
 */
export default function CardPhoneBar({ onMove, addActions, onAdd, onComment }: Props) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const addRef = useRef<HTMLButtonElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const canAdd = addActions.length > 0;

  // The list closes if its actions go away (a section gained content), and on Escape / outside tap.
  useEffect(() => { if (!canAdd) setOpen(false); }, [canAdd]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => { if (e.target instanceof Node && !rootRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);
  useEscapeStack(() => {
    if (!open || !canAdd) return false;
    setOpen(false);
    addRef.current?.focus();
  }, PHONE_ADD_LIST_ESCAPE_PRIORITY);

  if (!onMove && !canAdd && !onComment) return null;
  const btn = "flex-1 min-h-11 rounded border border-line-strong text-sm font-medium text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
  return (
    <div ref={rootRef} className="shrink-0 relative border-t border-line bg-surface px-3 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]" data-testid="card-phone-bar">
      <div className="flex gap-2" role="group" aria-label="Card actions">
        {onMove && <button type="button" onClick={onMove} className={btn}>Move</button>}
        {canAdd && (
          <button ref={addRef} type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls={open ? menuId : undefined} className={btn}>Add</button>
        )}
        {/* Right after Add in DOM order, so Tab and a screen-reader swipe go Add, then the list, then
            Comment (#2905 ux-review). Absolute against the bar (the row is not positioned), drawn above it. */}
        {open && canAdd && (
          <div id={menuId} role="group" aria-label="Add to this card" className="absolute bottom-full left-3 right-3 mb-1 flex flex-col rounded-lg border border-line bg-surface shadow-xl overflow-hidden">
            {addActions.map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => { setOpen(false); onAdd(key); }}
                className="min-h-12 px-4 text-left text-sm text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
              >
                {CARD_ADD_ACTION_LABELS[key]}
              </button>
            ))}
          </div>
        )}
        {onComment && <button type="button" onClick={onComment} className={btn}>Comment</button>}
      </div>
    </div>
  );
}
