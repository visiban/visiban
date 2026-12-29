import { Fragment, useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import type { Group } from "../../../types";
import HealthStatusShape from "../../Common/HealthStatusShape";
import { LockIcon } from "../../Common/StatusIcons";
import { NO_STATUS_LABEL, healthLabel } from "../../../constants/healthStatus";
import Tooltip from "../../Common/Tooltip";
import { adminBadgeFor, navigationOnlyTip, rollupBelow, type VisibleRow } from "../../../utils/groupsBrowser";
import { MAX_GROUP_LEVEL } from "../../../utils/groupParents";
import AccessBadge from "./AccessBadge";
import { singleKeyShortcutBlocked, useSingleKeyShortcuts } from "../../../utils/singleKeyShortcuts";

const SHAPE_COLOR = { on_track: "text-success", at_risk: "text-warning", off_track: "text-danger" } as const;

/** Column cells: fixed widths from GROUP_TREE_COLUMNS (72/72/88/84/32), never shrink. */
const COL = {
  // Phones narrow Health so a deep name still has room at 320 px.
  health: "w-[72px] max-sm:w-10 shrink-0 flex justify-center",
  boards: "w-[72px] shrink-0 text-right tabular-nums pr-2",
  members: "w-[88px] shrink-0 text-right tabular-nums pr-3",
  role: "w-[84px] shrink-0 flex justify-center",
  star: "w-[32px] shrink-0 flex justify-center",
} as const;


function Highlight({ name, match }: { name: string; match: [number, number] | null }) {
  if (!match) return <>{name}</>;
  const [a, b] = match;
  return (
    <>
      {name.slice(0, a)}
      <mark className="bg-info/30 font-bold rounded-sm text-inherit">{name.slice(a, b)}</mark>
      {name.slice(b)}
    </>
  );
}

/** Outline or filled star, decorative; also Home's Starred groups rows (#3029). */
export function StarGlyph({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 16 16" className="w-4 h-4" aria-hidden="true" focusable="false">
      <path d="M8 1.5 9.9 5.6l4.4.5-3.3 3 .9 4.4L8 11.3l-3.9 2.2.9-4.4-3.3-3 4.4-.5z" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

/** Column header row: decorative (the tree carries the semantics), so aria-hidden. */
export function GroupTreeHeader() {
  const th = "text-xs font-medium uppercase tracking-wider text-fg-tertiary";
  return (
    <div aria-hidden="true" className={`flex items-center h-8 px-3 border-b border-line ${th}`}>
      <span className="flex-1 min-w-0">Group</span>
      <span className={COL.health}>Health</span>
      <span className={`${COL.boards} max-md:hidden lg:max-xl:hidden`}>Boards</span>
      <span className={`${COL.members} max-md:hidden lg:max-xl:hidden`}>Members</span>
      <span className={`${COL.role} max-sm:hidden`}>Role</span>
      <span className={COL.star} />
    </div>
  );
}

/**
 * The Groups tree (#3029): ARIA tree, one tab stop (roving tabindex), and
 * selection follows focus. Arrows move; Right expands or enters the first
 * child; Left collapses or goes to the parent; Home/End; Enter opens.
 * `rowActions` is the slot later issues fill (add affordance, grip).
 */
export default function GroupTree({
  rows, selectedId, onSelect, onToggle, onOpen, onStar, label, rowLead, rowActions, rowAfter, createdIds, filtering = false,
}: {
  rows: VisibleRow[];
  selectedId: number | null;
  onSelect: (id: number) => void;
  onToggle: (id: number, collapse: boolean) => void;
  onOpen: (id: number) => void;
  onStar: (group: Group) => void;
  label: string;
  /** Rendered first in the row, before the indent (Organize mode's grip, #3031). */
  rowLead?: (row: VisibleRow) => ReactNode;
  rowActions?: (row: VisibleRow) => ReactNode;
  /** An inline row rendered right after a row (the add-subgroup input, #3030); outside the treeitem so it keeps its own keys. */
  rowAfter?: (row: VisibleRow) => ReactNode;
  /** Groups created in place this session: tinted and tagged "Created" (#3030). */
  createdIds?: ReadonlySet<number>;
  /** While search or filters are active the tree is fixed open: Left goes to the parent, the chevron is decoration. */
  filtering?: boolean;
}) {
  const singleKeys = useSingleKeyShortcuts();
  const treeRef = useRef<HTMLDivElement>(null);
  const focusNext = useRef(false);
  const tabId = selectedId !== null && rows.some((r) => r.node.group.id === selectedId) ? selectedId : rows[0]?.node.group.id ?? null;

  useEffect(() => {
    if (!focusNext.current || selectedId === null) return;
    focusNext.current = false;
    treeRef.current?.querySelector<HTMLElement>(`[data-group-row="${selectedId}"]`)?.focus();
  }, [selectedId, rows]);

  const move = (id: number) => {
    focusNext.current = true;
    onSelect(id);
    if (id === selectedId) treeRef.current?.querySelector<HTMLElement>(`[data-group-row="${id}"]`)?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>, index: number) => {
    const row = rows[index];
    const id = row.node.group.id;
    let handled = true;
    switch (e.key) {
      case "ArrowDown":
        if (index < rows.length - 1) move(rows[index + 1].node.group.id);
        break;
      case "ArrowUp":
        if (index > 0) move(rows[index - 1].node.group.id);
        break;
      case "Home":
        if (rows.length) move(rows[0].node.group.id);
        break;
      case "End":
        if (rows.length) move(rows[rows.length - 1].node.group.id);
        break;
      case "ArrowRight":
        if (row.hasChildren && !row.expanded) onToggle(id, false);
        else if (row.expanded && rows[index + 1]) move(rows[index + 1].node.group.id);
        break;
      case "ArrowLeft":
        if (row.expanded && !filtering) onToggle(id, true);
        else {
          for (let i = index - 1; i >= 0; i--) {
            if (rows[i].node.depth < row.node.depth) {
              move(rows[i].node.group.id);
              break;
            }
          }
        }
        break;
      case "Enter":
        onOpen(id);
        break;
      case "s":
        // The row star is a pointer shortcut (tabIndex -1); `s` is its
        // keyboard path, alongside the detail panel's star button.
        if (e.metaKey || e.ctrlKey || e.altKey || singleKeyShortcutBlocked(e) || row.node.group.navigation_only) handled = false;
        else onStar(row.node.group);
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return (
    <div ref={treeRef} role="tree" aria-label={label} className="flex flex-col py-1">
      {rows.map((row, index) => {
        const { group, depth } = row.node;
        const selected = group.id === selectedId;
        const navOnly = group.navigation_only;
        const effective = navOnly ? null : group.effective_health_status;
        const inherited = !!group.health_status_source;
        const badge = adminBadgeFor(group);
        const rollup = row.hasChildren && !row.expanded && !row.context ? rollupBelow(row.node) : null;
        const created = createdIds?.has(group.id) ?? false;
        const rowEl = (
          <div
            key={group.id}
            role="treeitem"
            data-group-row={group.id}
            aria-level={depth + 1}
            aria-expanded={row.hasChildren ? row.expanded : undefined}
            aria-selected={selected}
            aria-keyshortcuts={navOnly || !singleKeys ? undefined : "s"}
            tabIndex={group.id === tabId ? 0 : -1}
            onClick={() => onSelect(group.id)}
            onDoubleClick={() => onOpen(group.id)}
            onKeyDown={(e) => onKeyDown(e, index)}
            className={`group/row relative flex items-center min-h-[34px] [@media(pointer:coarse)]:min-h-11 px-3 text-sm cursor-default focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis ${
              selected ? "bg-primary-emphasis/20" : created ? "bg-success/10" : "hover:bg-surface-hover"
            } ${row.context ? "opacity-75" : ""}`}
          >
            <div className="flex-1 min-w-0 flex items-center gap-1 py-1.5">
              {rowLead?.(row)}
              {Array.from({ length: depth }, (_, i) => (
                <span key={i} aria-hidden="true" className="self-stretch w-5 shrink-0 flex justify-center -my-1.5">
                  <span className="w-px bg-line" />
                </span>
              ))}
              {row.hasChildren && filtering ? (
                <span aria-hidden="true" className="w-5 h-5 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 shrink-0 inline-flex items-center justify-center text-fg-tertiary">
                  <svg viewBox="0 0 12 12" className="w-3 h-3 rotate-90" aria-hidden="true" focusable="false">
                    <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              ) : row.hasChildren ? (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-hidden="true"
                  onClick={(e) => { e.stopPropagation(); onToggle(group.id, row.expanded); }}
                  className="w-5 h-5 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 shrink-0 inline-flex items-center justify-center rounded text-fg-tertiary hover:text-fg focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
                >
                  <svg viewBox="0 0 12 12" className={`w-3 h-3 transition-transform duration-150 motion-reduce:transition-none ${row.expanded ? "rotate-90" : ""}`} aria-hidden="true" focusable="false">
                    <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              ) : (
                <span aria-hidden="true" className="w-5 shrink-0" />
              )}
              {/* #2883: the labels wrap under the name, so a deep row beside the detail panel never squeezes it away. */}
              <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-1">
                <span className={`min-w-[8ch] break-words ${navOnly ? "text-fg-muted" : selected ? "text-fg font-semibold" : "text-fg"}`}>
                  <Highlight name={group.name} match={row.match} />
                </span>
                {rollup && (
                  <span className="ml-2 inline-flex items-center gap-1 text-xs text-danger-on-tint whitespace-nowrap">
                    <HealthStatusShape value={rollup.off ? "off_track" : "at_risk"} className={`w-2.5 h-2.5 shrink-0 ${rollup.off ? "text-danger" : "text-warning"}`} />
                    {rollup.label}
                  </span>
                )}
                {depth >= MAX_GROUP_LEVEL - 2 && !navOnly && (
                  <span className="ml-2 text-xs text-fg-secondary whitespace-nowrap">{`Level ${depth + 1} of ${MAX_GROUP_LEVEL}`}</span>
                )}
                {created && <span className="ml-2 text-xs font-semibold text-success-on-tint whitespace-nowrap">Created</span>}
                {rowActions?.(row)}
              </div>
            </div>
            {navOnly ? (
              <span className="shrink-0 inline-flex items-center gap-1 text-xs text-fg-muted pr-3">
                <LockIcon className="w-3.5 h-3.5" />
                {/* Phones keep the lock only, so the name keeps its width; the sr-only tip still names it. */}
                <span className="max-sm:hidden">Navigation only</span>
                <span className="sr-only">{navigationOnlyTip(group)}</span>
              </span>
            ) : (
              <>
                <span className={COL.health}>
                  {effective ? (
                    <>
                      <HealthStatusShape value={effective} inherited={inherited} className={`w-3 h-3 shrink-0 ${SHAPE_COLOR[effective]}`} />
                      <span className="sr-only">{healthLabel(effective)}{inherited ? ", inherited" : ""}</span>
                    </>
                  ) : (
                    <span className="sr-only">{NO_STATUS_LABEL}</span>
                  )}
                </span>
                <span className={`${COL.boards} text-fg-secondary max-md:hidden lg:max-xl:hidden`}>{group.board_count}<span className="sr-only"> boards</span></span>
                <span className={`${COL.members} text-fg-secondary max-md:hidden lg:max-xl:hidden`}>{group.member_count}<span className="sr-only"> members</span></span>
                <span className={`${COL.role} max-sm:hidden`}>{badge && <AccessBadge variant={badge.variant} label="Admin" title={badge.title} />}</span>
                <span className={COL.star}>
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-pressed={group.is_starred}
                    aria-label={`Star ${group.name}`}
                    onClick={(e) => { e.stopPropagation(); onStar(group); }}
                    className={`w-8 h-8 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 inline-flex items-center justify-center rounded focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis ${group.is_starred ? "text-warning" : "text-fg-tertiary hover:text-fg"}`}
                  >
                    <StarGlyph filled={group.is_starred} />
                  </button>
                </span>
              </>
            )}
          </div>
        );
        // Tooltip opens on hover and on focus. It replaces the row's aria-describedby when it
        // clones the row, so the tip text also sits sr-only inside the row (it names the lock).
        const after = rowAfter?.(row);
        const shown = navOnly ? <Tooltip content={navigationOnlyTip(group)} position="top">{rowEl}</Tooltip> : rowEl;
        return <Fragment key={group.id}>{shown}{after}</Fragment>;
      })}
    </div>
  );
}
