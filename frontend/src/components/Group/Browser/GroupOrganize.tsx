import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DndContext, DragOverlay, MeasuringStrategy, pointerWithin, useDraggable, useDroppable, useSensor, useSensors, type DragOverEvent } from "@dnd-kit/core";
import type { Group } from "../../../types";
import { GatedTouchSensor, PrimaryButtonMouseSensor } from "../../../hooks/useDragSensors";
import { moveTargetReason, subtreeHeight, topLevelReason } from "../../../utils/groupParents";
import { DROP_HERE, HOLD_TO_DRAG_MS, HOVER_EXPAND_MS, ORGANIZE_BANNER, TOP_LEVEL_ZONE, ghostSubgroupsCaption, movingCaption, resolveDrop, TOP_LEVEL_DROP_ID } from "../../../utils/groupOrganize";
import Tooltip from "../../Common/Tooltip";
import type { VisibleRow } from "../../../utils/groupsBrowser";

interface OrganizeState {
  active: Group | null;
  overId: string | null;
  reasonFor: (g: Group) => string | null;
}
const OrganizeContext = createContext<OrganizeState | null>(null);

/**
 * Organize mode's drag and drop (#3031, artboard 3). Dropping never moves
 * anything by itself: it opens the same confirmation as Move to…, preset to
 * the drop target. Esc cancels a drag (dnd-kit's pointer sensors listen for
 * it while a drag is live). Invalid targets are marked from drag start with
 * the reasons Move to… uses.
 */
export function OrganizeDnd({ enabled = true, groups, rows, onToggle, onDrop, children }: {
  /** Off: the children render alone, without DndContext and its live region (a second role="status" on the page). */
  enabled?: boolean;
  groups: Group[];
  rows: VisibleRow[];
  onToggle: (id: number, collapse: boolean) => void;
  onDrop: (group: Group, parent: number | null) => void;
  children: ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PrimaryButtonMouseSensor, { activationConstraint: { delay: HOLD_TO_DRAG_MS, tolerance: 5 } }),
    useSensor(GatedTouchSensor, { activationConstraint: { delay: HOLD_TO_DRAG_MS, tolerance: 5 } }),
  );
  const byId = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const [active, setActive] = useState<Group | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const height = useMemo(() => (active ? subtreeHeight(active, groups) : 0), [active, groups]);
  const reasonFor = useCallback((g: Group) => (active ? moveTargetReason(g, active, byId, height) : null), [active, byId, height]);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onDragOver = ({ over }: DragOverEvent) => {
    window.clearTimeout(timer.current);
    const id = over ? String(over.id) : null;
    setOverId(id);
    const row = id && id !== TOP_LEVEL_DROP_ID ? rows.find((r) => String(r.node.group.id) === id) : undefined;
    if (row?.hasChildren && !row.expanded) {
      timer.current = window.setTimeout(() => onToggle(row.node.group.id, false), HOVER_EXPAND_MS);
    }
  };
  const reset = () => {
    window.clearTimeout(timer.current);
    setActive(null);
    setOverId(null);
  };
  const value = useMemo(() => ({ active, overId, reasonFor }), [active, overId, reasonFor]);
  if (!enabled) return <>{children}</>;

  return (
    <DndContext
      sensors={sensors}
      // The row under the pointer is the target, and rows are re-measured
      // while dragging: the Top level zone appears at drag start and pushes
      // the tree down, and a hover-expand inserts rows.
      collisionDetection={pointerWithin}
      measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
      onDragStart={(e) => setActive(byId.get(Number(e.active.id)) ?? null)}
      onDragOver={onDragOver}
      onDragCancel={reset}
      onDragEnd={(e) => {
        const moving = active;
        const drop = moving ? resolveDrop(moving, e.over ? String(e.over.id) : null, byId, height) : null;
        reset();
        if (moving && drop) onDrop(moving, drop.parent);
      }}
    >
      <OrganizeContext.Provider value={value}>
        <div data-testid="organize-banner" className="mx-3 mt-2 px-3 py-1.5 rounded-lg border border-primary-emphasis bg-primary-emphasis/10 text-xs text-fg">
          {active ? movingCaption(active.name, height) : ORGANIZE_BANNER}
        </div>
        {active && <TopLevelZone reason={topLevelReason(active, byId)} />}
        {children}
      </OrganizeContext.Provider>
      <DragOverlay dropAnimation={null}>
        {active && (
          <div className="inline-flex max-w-[min(24rem,calc(100vw-2rem))] items-center gap-2 px-3 min-h-9 py-1 rounded-lg bg-surface text-sm font-semibold text-fg shadow-lg border border-primary-emphasis -rotate-1">
            <span className="min-w-0 flex flex-col leading-tight">
              {active.name}
              {ghostSubgroupsCaption(height) && <span className="text-xs font-normal text-fg-secondary">{ghostSubgroupsCaption(height)}</span>}
            </span>
          </div>
        )}
      </DragOverlay>
    </DndContext>
  );
}

function TopLevelZone({ reason }: { reason: string | null }) {
  const { setNodeRef, isOver } = useDroppable({ id: TOP_LEVEL_DROP_ID, disabled: reason !== null });
  return (
    <div ref={setNodeRef} data-testid="top-level-drop" className={`sticky top-0 z-10 mx-3 my-2 min-h-10 py-1 flex flex-wrap items-center gap-x-2 px-3 border border-dashed rounded-lg text-sm text-fg-secondary ${isOver && !reason ? "border-primary-emphasis bg-primary-emphasis/10" : "border-line-boundary bg-surface"}`}>
      {TOP_LEVEL_ZONE}
      {reason ? <span className="min-w-0 break-words text-xs text-fg-tertiary">{reason}</span> : isOver && <span className="text-xs font-semibold text-info-on-tint">{DROP_HERE}</span>}
    </div>
  );
}

/** The grip (Organize mode only). Pointer only: the keyboard path is `M`, so it is out of the tab order and the accessibility tree. */
export function OrganizeGrip({ group, enabled }: { group: Group; enabled: boolean }) {
  const ctx = useContext(OrganizeContext);
  const { listeners, setNodeRef, setActivatorNodeRef } = useDraggable({ id: String(group.id), disabled: !enabled });
  const ref = useCallback((el: HTMLElement | null) => { setNodeRef(el); setActivatorNodeRef(el); }, [setNodeRef, setActivatorNodeRef]);
  if (!enabled) return <span aria-hidden="true" className="w-5 shrink-0" />;
  return (
    <Tooltip content="Hold to move" position="top" disabled={!!ctx?.active}>
      <button
        ref={ref}
        type="button"
        tabIndex={-1}
        // Hidden from the tree's accessible names like the row chevron: the
        // keyboard and screen-reader path is M (Move to…), not the grip.
        aria-hidden="true"
        aria-label={`Move ${group.name} (hold to drag)`}
        onClick={(e) => e.stopPropagation()}
        {...listeners}
        className="w-5 h-5 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 shrink-0 inline-flex items-center justify-center rounded text-fg-tertiary hover:text-fg cursor-grab active:cursor-grabbing touch-none focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
      >
        <svg viewBox="0 0 12 12" className="w-3 h-3" aria-hidden="true" focusable="false">
          {[3, 6, 9].flatMap((y) => [4, 8].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1" fill="currentColor" />))}
        </svg>
      </button>
    </Tooltip>
  );
}

/**
 * Makes the row it sits in a drop target and, while a drag is live, says why
 * the row refuses or that it accepts ("Drop to move here"). It registers the
 * enclosing treeitem as the droppable node, so the whole row is the target.
 */
export function OrganizeDropSlot({ group }: { group: Group }) {
  const ctx = useContext(OrganizeContext);
  const reason = ctx?.active ? ctx.reasonFor(group) : null;
  // A refusing row stays a droppable so hovering it still opens it after
  // 600 ms (a non-admin ancestor can hold groups you administer); the drop
  // itself is refused by resolveDrop.
  const { setNodeRef } = useDroppable({ id: String(group.id), disabled: !ctx?.active });
  const ref = useCallback((el: HTMLElement | null) => setNodeRef(el?.closest<HTMLElement>('[role="treeitem"]') ?? null), [setNodeRef]);
  if (!ctx) return null;
  return (
    <span ref={ref} className="contents">
      {ctx.active && reason && <span className="ml-2 min-w-0 break-words text-xs text-fg-secondary">{reason}</span>}
      {ctx.active && !reason && ctx.overId === String(group.id) && (
        <span className="ml-2 text-xs font-semibold text-info-on-tint whitespace-nowrap">{DROP_HERE}</span>
      )}
    </span>
  );
}
