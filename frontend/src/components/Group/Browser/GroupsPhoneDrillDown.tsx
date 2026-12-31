import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import type { Group, User } from "../../../types";
import { Button, FilterPill } from "../../Page";
import HealthStatusShape from "../../Common/HealthStatusShape";
import { LockIcon } from "../../Common/StatusIcons";
import AccessBadge from "./AccessBadge";
import GroupDetailPanel from "./GroupDetailPanel";
import { GroupsNoResults } from "./GroupsBrowserStatus";
import { StarGlyph } from "./GroupTree";
import {
  GROUP_CHIPS, adminBadgeFor, chipCounts, groupPath, matchRange, matchesChip, navigationOnlyTip, resolveUrlPosition,
} from "../../../utils/groupsBrowser";

const SHAPE_COLOR = { on_track: "text-success", at_risk: "text-warning", off_track: "text-danger" } as const;
const TOUCH = "w-11 h-11 shrink-0 inline-flex items-center justify-center rounded focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis";

function plural(n: number, one: string): string {
  return `${n} ${one}${n === 1 ? "" : "s"}`;
}

/** Loading rows: the real list's 56 px rows in the same bordered card. */
function PhoneSkeleton() {
  return (
    <div role="status" aria-busy="true" className="bg-surface border border-line rounded-lg overflow-hidden">
      <span className="sr-only">Loading groups</span>
      {[40, 52, 32, 44, 36, 48].map((w, i) => (
        <div key={i} aria-hidden="true" className="flex items-center min-h-14 pl-4 pr-3 border-b border-line-subtle last:border-b-0">
          <div className="flex-1 min-w-0 flex flex-col gap-1.5">
            <span className="h-3.5 rounded bg-surface-active motion-safe:animate-pulse" style={{ width: `${w * 2}%`, maxWidth: "100%" }} />
            <span className="h-3 w-2/3 rounded bg-surface-active motion-safe:animate-pulse" />
          </div>
        </div>
      ))}
    </div>
  );
}

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg viewBox="0 0 12 12" className={`w-4 h-4 ${dir === "left" ? "rotate-180" : ""}`} aria-hidden="true" focusable="false">
      <path d="M4.5 2.5 8 6l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Phone Groups browser (below 640 px): one level of the tree at a time, a
 * full-screen detail, and a bottom create bar. Where you are lives in the URL
 * (`?in=<group>` is the level, `?group=<group>` the open detail) so the
 * hardware Back button and a shared link both work. The wide-screen tree,
 * with its columns and keyboard model, is not rendered here.
 */
export default function GroupsPhoneDrillDown({ user, groups, loading = false, canCreateTop, onStar, onCreate, mayMove, onMove, importAction }: {
  user: User;
  groups: Group[];
  /** First load: the same heading, search, chips (no counts) and 56 px skeleton rows, so nothing jumps when data lands. */
  loading?: boolean;
  /** Whether the viewer administers anything: gates the Admin chip and the subgroup bar's wording. */
  canCreateTop: boolean;
  onStar: (group: Group) => void;
  /** Open the create dialog, under `parent` when given. */
  onCreate: (parent?: Group) => void;
  /** Move to… sheet (#3031, artboard 6): shown when `mayMove` allows it. */
  mayMove?: (group: Group) => boolean;
  onMove?: (group: Group) => void;
  /** The page's Import button, shown in the top level's title row. */
  importAction?: ReactNode;
}) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [query, setQuery] = useState("");
  const [chip, setChip] = useState<(typeof GROUP_CHIPS)[number]["key"]>("all");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const leftRow = useRef<number | null>(null);
  const firstRender = useRef(true);

  const byId = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const counts = useMemo(() => chipCounts(groups), [groups]);
  const chips = GROUP_CHIPS.filter((c) => c.key !== "admin" || loading || counts.admin > 0);
  const showCount = !loading;

  const { level, detail } = resolveUrlPosition(params, byId);
  const levelId = level?.id ?? null;
  const children = useMemo(
    () => groups.filter((g) => (g.parent !== null && byId.has(g.parent) ? g.parent : null) === levelId).sort((a, b) => a.name.localeCompare(b.name)),
    [groups, byId, levelId],
  );
  const hasKids = useMemo(() => new Set(groups.map((g) => g.parent).filter((p): p is number => p !== null)), [groups]);
  const filtering = query.trim() !== "" || chip !== "all";
  const matches = useMemo(() => {
    if (!filtering) return [];
    const q = query.trim();
    return groups.filter((g) => matchesChip(g, chip) && (!q || matchRange(g.name, q))).sort((a, b) => a.name.localeCompare(b.name));
  }, [groups, filtering, query, chip]);
  const list = filtering ? matches : children;

  // Every move is one history entry, tagged so in-page Back can replay the hardware Back.
  const go = (next: { in?: number | null; group?: number | null }) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === undefined) p.delete(k);
      else p.set(k, String(v));
    }
    setParams(p, { state: { phoneNav: true } });
  };

  // Moving between levels: heading takes focus (a screen reader hears where it is);
  // coming back, the row you left does.
  const view = `${levelId ?? "root"}/${detail?.id ?? ""}`;
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    const back = leftRow.current;
    leftRow.current = null;
    const row = back !== null ? document.querySelector<HTMLElement>(`[data-phone-row="${back}"]`) : null;
    (row ?? headingRef.current)?.focus();
  }, [view]);

  const back = () => {
    // A move made in this view: Back is the history step, so it lands exactly where the hardware Back does.
    if (detail && (location.state as { phoneNav?: boolean } | null)?.phoneNav) { leftRow.current = detail.id; void navigate(-1); }
    else if (detail) { leftRow.current = detail.id; go({ group: null }); }
    else if (level) { leftRow.current = level.id; go({ in: level.parent !== null && byId.has(level.parent) ? level.parent : null }); }
  };

  if (detail) {
    return (
      <div className="flex flex-col gap-3 motion-safe:animate-fade-in">
        <div className="flex items-center gap-1 -mx-1">
          <button type="button" aria-label="Back" onClick={back} className={`${TOUCH} text-fg`}><Chevron dir="left" /></button>
          <h2 ref={headingRef} tabIndex={-1} className="flex-1 min-w-0 break-words text-base font-semibold text-fg focus:outline-none">{level?.name ?? "Groups"}</h2>
        </div>
        <GroupDetailPanel
          phone
          user={user}
          group={detail}
          path={groupPath(detail, byId)}
          subgroups={groups.filter((g) => g.parent === detail.id).sort((a, b) => a.name.localeCompare(b.name))}
          onStar={onStar}
          onStartSubgroup={(g) => onCreate(g)}
          onMove={onMove && mayMove?.(detail) ? onMove : undefined}
          // A subgroup (or a path chip) opens at its own level: ?in is its parent, so the heading and Back agree.
          onSelect={(id) => { const t = byId.get(id); go({ in: t && t.parent !== null && byId.has(t.parent) ? t.parent : null, group: id }); }}
        />
      </div>
    );
  }

  const path = level ? [...groupPath(level, byId), level] : [];
  const canAddHere = level ? level.can_place_boards && !level.navigation_only : true;
  return (
    // #3217: a bottom-padded frame (GroupsPage main, `pb-[max(1.25rem,inset)]`) sits below a sticky bar's containing block, so the bar would float one
    // frame padding above the screen bottom. The create bar owns the inset, so the root extends over the frame's padding when it shows one, and the bar's sticky offset is the same negative amount (a scroll container's padding insets the sticky view rectangle).
    <div className={`flex flex-col gap-3 flex-1 min-h-0${canAddHere ? " -mb-[max(1.25rem,env(safe-area-inset-bottom))]" : ""}`}>
      {/* A fixed floor: Import lands with the list, and the row must not grow under the search field (#3441). */}
      <div className="flex items-center gap-1 -mx-1 min-h-11">
        {level && <button type="button" aria-label="Back" onClick={back} className={`${TOUCH} text-fg`}><Chevron dir="left" /></button>}
        <h2 ref={headingRef} tabIndex={-1} className="flex-1 min-w-0 break-words text-lg font-semibold text-fg focus:outline-none px-1">{level ? level.name : "Groups"}</h2>
        {/* #3441: at the top level only; an import creates a new top-level group, never one inside this level. */}
        {!level && importAction && <span className="shrink-0 px-1">{importAction}</span>}
      </div>
      {level && (
        <nav aria-label="Group path" className="flex flex-wrap items-center text-xs text-fg-secondary">
          <button type="button" onClick={() => go({ in: null })} className="min-h-11 pr-1 hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">Groups</button>
          {path.map((p, i) => (
            <span key={p.id} className="inline-flex min-w-0 items-center">
              <span aria-hidden="true" className="px-1">›</span>
              {i === path.length - 1
                ? <span aria-current="page" className="min-w-0 font-semibold text-fg">{p.name}</span>
                : <button type="button" onClick={() => go({ in: p.id })} className="min-w-0 min-h-11 text-left hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">{p.name}</button>}
            </span>
          ))}
        </nav>
      )}
      <div className="relative">
        <svg viewBox="0 0 16 16" className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-fg-tertiary" aria-hidden="true" focusable="false">
          <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="m10.5 10.5 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search all groups"
          aria-label="Search all groups"
          className="w-full h-11 pl-9 pr-3 bg-surface border border-line rounded-md text-sm text-fg placeholder:text-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        />
      </div>
      <div className="flex gap-2 overflow-x-auto -mx-4 px-4 pb-1" role="group" aria-label="Filter groups">
        {chips.map((c) => (
          <span key={c.key} className="shrink-0 whitespace-nowrap"><FilterPill label={c.label} count={showCount ? counts[c.key] : undefined} selected={chip === c.key} onClick={() => setChip(c.key)} /></span>
        ))}
      </div>
      <p role="status" className="text-xs font-medium uppercase tracking-wider text-fg-tertiary">
        {loading ? "\u00a0" : filtering ? `${matches.length} ${matches.length === 1 ? "match" : "matches"}` : `${level ? plural(children.length, "subgroup") : plural(children.length, "group")} · tap a group to open it, the arrow shows its subgroups`}
      </p>
      <div className="flex-1 min-h-0">
        {loading ? (
          <PhoneSkeleton />
        ) : list.length === 0 && filtering ? (
          <GroupsNoResults
            query={query}
            canCreate={canCreateTop}
            onClear={() => { setQuery(""); setChip("all"); }}
            onCreate={() => onCreate()}
          />
        ) : list.length === 0 ? (
          <p className="py-6 text-sm text-fg-secondary">No subgroups in {level?.name}.</p>
        ) : (
          <ul aria-label={filtering ? "Matching groups" : level ? `Subgroups of ${level.name}` : "Groups"} className="bg-surface border border-line rounded-lg overflow-hidden">
            {list.map((g) => {
              const badge = adminBadgeFor(g);
              const eff = g.navigation_only ? null : g.effective_health_status;
              const parent = filtering && g.parent !== null ? byId.get(g.parent) : undefined;
              return (
                <li key={g.id} className="flex items-stretch min-h-14 border-b border-line-subtle last:border-b-0">
                  <button
                    type="button"
                    data-phone-row={g.id}
                    onClick={() => go({ group: g.id })}
                    className="flex-1 min-w-0 min-h-14 py-2 pl-4 pr-1 text-left flex flex-col justify-center gap-0.5 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
                  >
                    <span className={`break-words text-sm font-medium ${g.navigation_only ? "text-fg-muted" : "text-fg"}`}>{g.name}</span>
                    {g.navigation_only ? (
                      <span className="inline-flex items-center gap-1 text-xs text-fg-muted">
                        <LockIcon className="w-3.5 h-3.5" />Navigation only<span className="sr-only">. {navigationOnlyTip(g)}</span>
                      </span>
                    ) : (
                      <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-fg-secondary">
                        {eff && <HealthStatusShape value={eff} inherited={!!g.health_status_source} className={`w-3 h-3 shrink-0 ${SHAPE_COLOR[eff]}`} />}
                        <span>{plural(g.board_count, "board")} · {plural(g.member_count, "member")} · {plural(g.subgroup_count, "subgroup")}</span>
                        {badge && <AccessBadge variant={badge.variant} label="Admin" title={badge.title} />}
                        {parent && <span className="min-w-0 text-fg-tertiary">in {parent.name}</span>}
                      </span>
                    )}
                  </button>
                  {!g.navigation_only && (
                    <button type="button" aria-pressed={g.is_starred} aria-label={`Star ${g.name}`} onClick={() => onStar(g)} className={`${TOUCH} self-center ${g.is_starred ? "text-warning" : "text-fg-tertiary"}`}>
                      <StarGlyph filled={g.is_starred} />
                    </button>
                  )}
                  {!hasKids.has(g.id) && <span aria-hidden="true" className="w-11 shrink-0" />}
                  {hasKids.has(g.id) && (
                    <button
                      type="button"
                      aria-label={`Open subgroups of ${g.name}`}
                      onClick={() => { setQuery(""); setChip("all"); go({ in: g.id }); }}
                      className={`${TOUCH} self-center text-fg-secondary`}
                    >
                      <Chevron dir="right" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {/* Top level: every signed-in user may start a group (it is not an admin action). Inside a group only its admins see the subgroup bar. */}
      {canAddHere && (
        <div className="sticky bottom-[calc(-1*max(1.25rem,env(safe-area-inset-bottom)))] -mx-4 px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] bg-page border-t border-line">
          {/* #3209: the subgroup label wraps a long name, so the bar grows with it (`!h-auto` beats the size's fixed `h-9`/`max-sm:h-11`) and keeps its 44px floor. */}
          <Button variant="primary" fullWidth className="min-h-11 !h-auto py-2" onClick={() => onCreate(level ?? undefined)}>
            {level ? <span className="min-w-0 break-words">{`+ New subgroup in ${level.name}`}</span> : "+ New group"}
          </Button>
        </div>
      )}
    </div>
  );
}
