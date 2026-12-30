import { useId, useMemo, useState, type KeyboardEvent } from "react";
import type { Group } from "../../types";
import { buildBrowserTree, visibleRows } from "../../utils/groupsBrowser";

/**
 * Parent group picker (#3030): a search box, a "Top level" option and a tree.
 * `disabledReason` is per option, so another surface (a move dialog) can give
 * its own reasons: a group with a reason is not selectable, and says why in
 * words next to its name (never dimmed alone). `value` null means Top level.
 * Escape is not handled here: the dialog's own Escape closes it.
 */
export default function GroupParentPicker({ groups, value, onChange, disabledReason, topLevelReason = null, label = "Parent group", currentValue = null }: {
  groups: Group[];
  value: number | null;
  onChange: (id: number | null) => void;
  disabledReason: (group: Group) => string | null;
  /** Why "Top level" is not selectable, or null: the same block as a row's. */
  topLevelReason?: string | null;
  label?: string;
  /** A group whose row reads "Current …" when it is the selection's starting point. */
  currentValue?: number | null;
}) {
  const uid = useId();
  const [query, setQuery] = useState("");
  const tree = useMemo(() => buildBrowserTree(groups), [groups]);
  const reasons = useMemo(() => new Map(groups.map((g) => [g.id, disabledReason(g)])), [groups, disabledReason]);
  // Ancestors of any selectable group start open, so every option is visible.
  const initiallyOpen = useMemo(() => {
    const byId = new Map(groups.map((g) => [g.id, g]));
    const open = new Set<number>();
    for (const g of groups) {
      if (reasons.get(g.id) !== null && g.id !== value) continue;
      let cur = g.parent !== null ? byId.get(g.parent) : undefined;
      while (cur && !open.has(cur.id)) {
        open.add(cur.id);
        cur = cur.parent !== null ? byId.get(cur.parent) : undefined;
      }
    }
    return open;
    // Only the first render decides: later toggles are the user's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [open, setOpen] = useState<ReadonlySet<number>>(initiallyOpen);
  const [focusId, setFocusId] = useState<number | null>(value);

  const collapsed = useMemo(() => new Set(groups.filter((g) => !open.has(g.id)).map((g) => g.id)), [groups, open]);
  const rows = useMemo(() => visibleRows(tree, { query, chip: "all", collapsed }), [tree, query, collapsed]);
  const filtering = query.trim() !== "";
  const tabId = focusId !== null && rows.some((r) => r.node.group.id === focusId) ? focusId : rows[0]?.node.group.id ?? null;

  const toggle = (id: number, expand: boolean) => setOpen((prev) => {
    const next = new Set(prev);
    if (expand) next.add(id); else next.delete(id);
    return next;
  });

  const pick = (g: Group) => { if (reasons.get(g.id) === null) onChange(g.id); };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>, index: number) => {
    const row = rows[index];
    const id = row.node.group.id;
    const go = (i: number) => {
      const target = rows[i];
      if (!target) return;
      setFocusId(target.node.group.id);
      e.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-picker-row="${target.node.group.id}"]`)?.focus();
    };
    let handled = true;
    switch (e.key) {
      case "ArrowDown": go(index + 1); break;
      case "ArrowUp": go(index - 1); break;
      case "Home": go(0); break;
      case "End": go(rows.length - 1); break;
      case "ArrowRight":
        if (row.hasChildren && !row.expanded) toggle(id, true);
        else if (row.expanded) go(index + 1);
        break;
      case "ArrowLeft":
        if (row.expanded && !filtering) toggle(id, false);
        else for (let i = index - 1; i >= 0; i--) if (rows[i].node.depth < row.node.depth) { go(i); break; }
        break;
      case "Enter":
      case " ":
        pick(row.node.group);
        break;
      default: handled = false;
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  };

  const topBlocked = topLevelReason !== null;
  const topSelected = value === null && !topBlocked;
  return (
    <div className="border border-line rounded-lg bg-sunken overflow-hidden">
      <div className="p-2">
        <div className="relative">
          <svg viewBox="0 0 16 16" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-tertiary" aria-hidden="true" focusable="false">
            <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="m10.5 10.5 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={`Search ${label.toLowerCase()}s`}
            placeholder="Search groups"
            className="w-full h-9 max-sm:h-11 [@media(pointer:coarse)]:h-11 pl-9 pr-3 bg-surface border border-line rounded-md text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          />
        </div>
      </div>
      <button
        type="button"
        aria-pressed={topSelected}
        aria-disabled={topBlocked || undefined}
        aria-describedby={topBlocked ? `${uid}-top` : undefined}
        onClick={topBlocked ? undefined : () => onChange(null)}
        className={`w-full flex items-center gap-2 px-4 py-1 min-h-9 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-sm text-left border-y border-line focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis ${topBlocked ? "cursor-not-allowed text-fg-muted" : topSelected ? "bg-primary-emphasis/20 text-fg font-semibold" : "text-fg hover:bg-surface-hover"}`}
      >
        <span aria-hidden="true" className={`w-3.5 h-3.5 rounded-full border-2 shrink-0 ${topSelected ? "border-primary-emphasis bg-primary-emphasis" : "border-fg-secondary"}`} />
        <span className="shrink-0">Top level</span>
        {topBlocked
          ? <span id={`${uid}-top`} className="min-w-0 break-words text-xs font-normal text-fg-tertiary">{topLevelReason}</span>
          : <span className={`text-xs font-normal ${topSelected ? "text-fg-secondary" : "text-fg-tertiary"}`}>no parent</span>}
      </button>
      <div role="tree" aria-label={label} className="max-h-[220px] min-h-[96px] relative overflow-y-auto py-1">
        {rows.length === 0 && <p className="px-4 py-3 text-sm text-fg-secondary">No groups match &ldquo;{query.trim()}&rdquo;</p>}
        {rows.map((row, index) => {
          const g = row.node.group;
          const reason = reasons.get(g.id) ?? null;
          const disabled = reason !== null;
          const selected = g.id === value;
          const descId = `${uid}-${g.id}`;
          return (
            <div
              key={g.id}
              role="treeitem"
              data-picker-row={g.id}
              aria-level={row.node.depth + 1}
              aria-selected={selected}
              aria-disabled={disabled || undefined}
              aria-expanded={row.hasChildren ? row.expanded : undefined}
              aria-describedby={disabled ? descId : undefined}
              tabIndex={g.id === tabId ? 0 : -1}
              onFocus={() => setFocusId(g.id)}
              onClick={disabled ? undefined : () => onChange(g.id)}
              onKeyDown={(e) => onKeyDown(e, index)}
              className={`flex items-center gap-1 min-h-9 max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 px-3 text-sm focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis ${
                disabled ? "cursor-not-allowed" : "cursor-pointer hover:bg-surface-hover"} ${selected ? "bg-primary-emphasis/20" : ""} ${row.context ? "opacity-75" : ""}`}
            >
              {Array.from({ length: row.node.depth }, (_, i) => (
                <span key={i} aria-hidden="true" className="self-stretch w-5 shrink-0 flex justify-center">
                  <span className="w-px bg-line" />
                </span>
              ))}
              {row.hasChildren ? (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-hidden="true"
                  onClick={(e) => { e.stopPropagation(); if (!filtering) toggle(g.id, !row.expanded); }}
                  className="w-5 h-5 max-sm:w-11 max-sm:h-11 max-sm:-mx-3 [@media(pointer:coarse)]:w-11 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:-mx-3 shrink-0 inline-flex items-center justify-center rounded text-fg-tertiary hover:text-fg"
                >
                  <svg viewBox="0 0 12 12" className={`w-3 h-3 transition-transform duration-150 motion-reduce:transition-none ${row.expanded ? "rotate-90" : ""}`} aria-hidden="true" focusable="false">
                    <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              ) : (
                <span aria-hidden="true" className="w-5 shrink-0" />
              )}
              {/* #2883: the reason wraps under the name instead of squeezing it. */}
              <div className="flex-1 min-w-0 flex flex-wrap items-center gap-x-1">
                <span className={`min-w-[8ch] flex-1 break-words ${disabled ? "text-fg-muted" : selected ? "text-fg font-semibold" : "text-fg"}`}>
                  {row.match ? (
                    <>
                      {g.name.slice(0, row.match[0])}
                      <mark className="bg-info/30 font-bold rounded-sm text-inherit">{g.name.slice(...row.match)}</mark>
                      {g.name.slice(row.match[1])}
                    </>
                  ) : g.name}
                </span>
                {disabled && <span id={descId} className={`min-w-0 break-words text-xs ${selected ? "text-fg-secondary" : "text-fg-tertiary"}`}>{reason}</span>}
              </div>
              {selected && !disabled && (
                <>
                  {currentValue === g.id && <span className="text-xs text-fg-secondary shrink-0">Current</span>}
                  <svg viewBox="0 0 16 16" className="w-4 h-4 text-primary-emphasis shrink-0" aria-hidden="true" focusable="false">
                    <path d="m3.5 8.5 3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span className="sr-only">Selected</span>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
