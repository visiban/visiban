import { useCallback, useEffect, useId, useRef } from "react";
import type { BoardFull } from "../../types";
import AnchoredMenuPanel from "../Common/AnchoredMenuPanel";
import type { MenuAnchor } from "../../utils/menuAnchor";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import FilterRowEditor from "./FilterRowEditor";
import { firstEditorFocusable } from "./filterEditorFocus";
import { focusFiltersTrigger } from "./HideFilterBarButton";
import type { FilterState } from "./FilterBar";

/** The chip whose editor is open (#2741). */
export interface ChipEditorRequest {
  rowId: string;
  chipKey: string;
  /** The chip's field name ("Assignee"), also how a replacement chip is found after the value changes. */
  field: string;
  chip: HTMLElement;
  anchor: MenuAnchor;
}

interface Props {
  board: BoardFull;
  request: ChipEditorRequest;
  filters: FilterState;
  onChange: (next: FilterState) => void;
  onClose: () => void;
}

/** The chip to return to: the one that opened the editor, else the same field's, else any chip. */
function returnTarget(request: ChipEditorRequest): HTMLElement | null {
  if (request.chip.isConnected) return request.chip;
  const chips = Array.from(document.querySelectorAll<HTMLElement>('[role="group"][aria-label="Active filters"] [role="button"]'));
  return chips.find((c) => c.dataset.chipField === request.field) ?? chips[0] ?? null;
}

/**
 * #2741 — one field's editor in a popover anchored to its bar chip, so a value can be changed without opening
 * the Filters panel. It is the panel row's editor (`FilterRowEditor`); Escape closes it and returns focus to
 * the chip. Changing a value can remove the chip, so focus then goes to the nearest chip or the Filters button.
 */
export default function FilterChipEditor({ board, request, filters, onChange, onClose }: Props) {
  const id = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const returnRef = useRef<HTMLElement | null>(request.chip);
  useEffect(() => {
    returnRef.current = returnTarget(request);
  });

  const closeToChip = useCallback(() => {
    const target = returnTarget(request);
    onClose();
    if (target) target.focus();
    else focusFiltersTrigger();
  }, [request, onClose]);

  // Below a dropdown inside the editor (25), which takes the first Escape while it is open.
  useEscapeStack(() => {
    closeToChip();
  }, 24.5);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      // The chip toggles through its own click; a press elsewhere closes and leaves focus where it lands.
      // A dropdown inside the editor portals its menu to <body>; a press there is still inside the editor.
      if (panelRef.current?.contains(target) || request.chip.contains(target) || (target instanceof Element && target.closest('[role="menu"]'))) return;
      onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [request, onClose]);

  const focusFirst = useCallback(() => {
    // A radio group opens on its checked value: focusing the first one would let Space drop the filter.
    const panel = panelRef.current;
    (panel?.querySelector<HTMLElement>('input[type="radio"]:checked') ?? firstEditorFocusable(panel))?.focus();
  }, []);
  // A scroll or resize leaves the popover detached from its chip; focus inside it must not drop to <body>.
  const dismiss = useCallback(() => {
    if (panelRef.current?.contains(document.activeElement)) closeToChip();
    else onClose();
  }, [closeToChip, onClose]);

  // Only a scroller holding the chip can move it. Filtering shrinks the board, and the browser clamping its
  // scroll position fires a scroll that must not close the popover on the first change.
  const ignoreScrollFrom = useCallback((target: Element) => !target.contains(request.chip), [request]);

  return (
    <AnchoredMenuPanel
      anchor={request.anchor}
      panelRef={panelRef}
      onDismiss={dismiss}
      ignoreScrollFrom={ignoreScrollFrom}
      onPlaced={focusFirst}
      returnFocusRef={returnRef}
      minWidth={280}
      deps={[filters]}
      role="dialog"
      aria-label={`Edit ${request.field} filter`}
      id="filter-chip-editor"
      className="w-80"
    >
      <div data-shortcut-scope="popover" data-testid="filter-chip-editor" className="px-2 py-1">
        <h2 aria-hidden="true" className="px-2 pb-1 break-words text-xs font-semibold uppercase tracking-wide text-fg-secondary">{request.field}</h2>
        <FilterRowEditor board={board} rowId={request.rowId} filters={filters} onChange={onChange} idPrefix={id} portalMenus />
      </div>
    </AnchoredMenuPanel>
  );
}
