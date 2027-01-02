import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MAP_PADDING, placeRelations, relationKeyTarget, relationNeighbors, relationPath, type RelationEdge, type RelationLayout, type RelationPlacement } from "../../utils/relationGraph";
import { BlockedFilledIcon, LoopIcon } from "../Common/StatusIcons";
import Tooltip from "../Common/Tooltip";
import { NO_MATCH, relationCardStatus, relationDescription, type RelationsBodyProps } from "./relationsText";

/** Used where nothing is laid out (jsdom), so the map still has a shape. */
const FALLBACK_WIDTH = 1200;
const CHIP = "rounded-full border border-line-boundary bg-surface";
const HEAD = { length: 8, width: 8 };
const BIG_HEAD = { length: 10, width: 10 };

interface NodeProps {
  id: number;
  title: string;
  column: string;
  status: "Blocked" | "Waiting" | null;
  loop: boolean;
  noMatch: boolean;
  description: string;
  x: number;
  y: number;
  emphasized: boolean;
  tabStop: boolean;
  onOpenCard: (cardId: number) => void;
}

const MapNode = memo(function MapNode({ id, title, column, status, loop, noMatch, description, x, y, emphasized, tabStop, onOpenCard }: NodeProps) {
  const descriptionId = useId();
  const titleRef = useRef<HTMLSpanElement>(null);
  const columnRef = useRef<HTMLSpanElement>(null);
  const [clipped, setClipped] = useState<"title" | "column" | null>(null);
  useLayoutEffect(() => {
    const [t, c] = [titleRef.current, columnRef.current];
    setClipped(c && c.scrollWidth > c.clientWidth ? "column" : t && t.scrollHeight > t.clientHeight ? "title" : null);
  }, [title, column, status]);
  return (
    <Tooltip content={clipped === "column" ? `${title} · ${column}` : title} wrap describe={false} disabled={!clipped}>
      <button
        type="button"
        data-relation-card={id}
        aria-describedby={descriptionId}
        tabIndex={tabStop ? 0 : -1}
        onClick={() => onOpenCard(id)}
        style={{ left: x, top: y }}
        className={`absolute flex flex-col w-[208px] h-20 px-2.5 py-2 text-left rounded border ${noMatch ? "bg-sunken" : "bg-surface"} focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${emphasized ? "border-fg-secondary ring-1 ring-fg-secondary" : "border-line-boundary"}`}
      >
        <span ref={titleRef} className="line-clamp-2 break-words text-sm leading-5 font-medium text-fg">{title}</span>{" "}
        <span className="mt-auto flex items-center gap-2 text-xs leading-4">
          <span ref={columnRef} className="min-w-0 flex-1 truncate text-fg-secondary">{column}</span>{" "}
          {status && (
            <span className={`shrink-0 inline-flex items-center gap-1 font-semibold ${status === "Blocked" ? "text-danger" : "text-fg-secondary"}`}>
              {status === "Blocked" && <BlockedFilledIcon size={12} />}{status}
            </span>
          )}
        </span>{" "}
        {(noMatch || loop) && (
          // One row, so the two chips never overlap. Both fit whole; only a wider font clips the first.
          <span className="absolute -top-2.5 left-1 right-2 flex gap-0.5 text-xs leading-4 text-fg-secondary">
            {noMatch && <span className={`min-w-0 truncate px-1 ${CHIP}`}>{NO_MATCH}</span>}{" "}
            {loop && <span className={`ml-auto shrink-0 inline-flex items-center gap-1 px-1.5 ${CHIP}`}><LoopIcon size={12} />Loop</span>}
          </span>
        )}
        <span id={descriptionId} hidden>{description}</span>
      </button>
    </Tooltip>
  );
});

interface EdgeProps {
  edge: RelationEdge;
  layout: RelationLayout;
  placement: RelationPlacement;
  /** One of its cards is hovered or focused. */
  on: boolean;
}

const EdgeLine = memo(function EdgeLine({ edge, layout, placement, on }: EdgeProps) {
  const { d, arrow } = relationPath(edge, layout, placement, on || edge.loop ? BIG_HEAD : HEAD);
  return (
    <g data-relation-edge={edge.id} data-relation-type={edge.type}>
      <path
        d={d}
        fill="none"
        className={on ? "stroke-fg" : "stroke-line-boundary"}
        strokeWidth={(edge.loop ? 3 : 1.5) + (on ? 1 : 0)}
        strokeDasharray={edge.type === "blocks" ? undefined : "6 4"}
      />
      {arrow && <path d={arrow} data-relation-arrow="" className={on ? "fill-fg" : "fill-line-boundary"} />}
    </g>
  );
});

const cardIdAt = (target: EventTarget): number | null => {
  const node = target instanceof Element ? target.closest<HTMLElement>("[data-relation-card]") : null;
  return node ? Number(node.dataset.relationCard) : null;
};

/**
 * Relations view's map (#1387): fixed-size card buttons over a decorative line layer. One Tab stop; the arrow keys move
 * between cards. The lines carry nothing the buttons' descriptions do not also say.
 */
export default function RelationsMap({ layout, cardsById, columnName, onOpenCard, matchIds, lastFocused }: RelationsBodyProps & { lastFocused: number | null }) {
  const hintId = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const [viewWidth, setViewWidth] = useState(FALLBACK_WIDTH);
  // On mount and on a window resize only: opening the Activity drawer must not reshuffle the map.
  useLayoutEffect(() => {
    const measure = () => setViewWidth(scrollRef.current?.clientWidth || FALLBACK_WIDTH);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const placement = useMemo(() => placeRelations(layout, viewWidth - 2 * MAP_PADDING), [layout, viewWidth]);

  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const known = (id: number | null) => (id !== null && layout.byId.has(id) ? id : null);
  const active = known(hovered) ?? known(focused);
  const tabStop = known(lastFocused) ?? layout.nodes[0]?.id;
  const near = useMemo(() => new Set(active === null ? [] : relationNeighbors(layout, active)), [layout, active]);

  // A card that leaves the map under the pointer sends no pointerout.
  useEffect(() => {
    if (hovered !== null && !layout.byId.has(hovered)) setHovered(null);
  }, [layout, hovered]);

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const id = cardIdAt(e.target);
    if (id === null || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const to = relationKeyTarget(layout, id, e.key);
    if (to !== null) scrollRef.current?.querySelector<HTMLElement>(`[data-relation-card="${to}"]`)?.focus();
  }, [layout]);

  const descriptions = useMemo(() => new Map(layout.nodes.map((n) => [n.id, relationDescription(layout, cardsById, n.id, matchIds)])), [layout, cardsById, matchIds]);
  // Relates to under Blocks, and the active card's lines over both.
  const lines = useMemo(() => {
    const layer = (e: { type: string; from: number; to: number }) => (e.from === active || e.to === active ? 2 : 0) + (e.type === "blocks" ? 1 : 0);
    return [...layout.edges].sort((a, b) => layer(a) - layer(b));
  }, [layout, active]);

  return (
    <div ref={scrollRef} data-testid="relations-scroll" className="relative flex-1 min-h-0 overflow-auto overscroll-x-contain bg-canvas scroll-p-8">
      <p id={hintId} className="sr-only">Use the arrow keys to move between cards. Press Enter to open one.</p>
      <div
        role="group"
        aria-label="Relations map"
        aria-describedby={hintId}
        className="relative"
        style={{ width: placement.width, height: placement.height }}
        onKeyDown={onKeyDown}
        onFocus={(e) => setFocused(cardIdAt(e.target))}
        onBlur={() => setFocused(null)}
        onPointerOver={(e) => { if (e.pointerType === "mouse") setHovered(cardIdAt(e.target)); }}
        onPointerLeave={() => setHovered(null)}
      >
        <svg aria-hidden="true" className="absolute inset-0 pointer-events-none" width={placement.width} height={placement.height}>
          {lines.map((edge) => (
            <EdgeLine key={edge.id} edge={edge} layout={layout} placement={placement} on={edge.from === active || edge.to === active} />
          ))}
        </svg>
        {layout.nodes.map((node) => {
          const card = cardsById.get(node.id);
          if (!card) return null;
          const { x, y } = placement.at.get(node.id)!;
          return (
            <MapNode
              key={node.id}
              id={node.id}
              title={card.title}
              column={columnName(card.column)}
              status={relationCardStatus(card)}
              loop={node.loop}
              noMatch={matchIds !== null && !matchIds.has(node.id)}
              description={descriptions.get(node.id) ?? ""}
              x={x}
              y={y}
              emphasized={near.has(node.id) || node.id === known(hovered)}
              tabStop={node.id === tabStop}
              onOpenCard={onOpenCard}
            />
          );
        })}
      </div>
    </div>
  );
}
