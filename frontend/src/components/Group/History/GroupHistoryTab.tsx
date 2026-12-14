import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { getGroupHistory, undoGroupMove } from "../../../api/groups";
import { secondsLeft, useCountdownSeconds } from "../../../hooks/useCountdownSeconds";
import type { GroupHistoryEntry, GroupHistoryGroupRef } from "../../../types";
import { formatRelativeTime } from "../../../utils/date";
import { Button, FilterPill, SectionLabel } from "../../Page";

type Filter = "all" | "moves" | "access";

const ROLE_RANK: Record<string, number> = { viewer: 0, member: 1, collaborator: 2, admin: 3 };
const roleLabel = (role: string | null) => (role ? role.charAt(0).toUpperCase() + role.slice(1) : "no");

function groupName(ref: GroupHistoryGroupRef | null): string {
  if (ref === null) return "Top level";
  return ref.visible && ref.name ? ref.name : "a group you can't see";
}

/** "Just now" / "2 days ago", from the shared relative-time formatter. */
function when(iso: string): string {
  const text = formatRelativeTime(iso);
  const m = /^(\d+)([mhd]) ago$/.exec(text);
  if (text === "just now") return "Just now";
  if (!m) return text;
  const unit = { m: "minute", h: "hour", d: "day" }[m[2] as "m" | "h" | "d"];
  return `${m[1]} ${unit}${m[1] === "1" ? "" : "s"} ago`;
}

function countsLine(e: GroupHistoryEntry): string | null {
  const parts: string[] = [];
  if (e.access_lost !== null || e.access_gained !== null || e.access_changed !== null) {
    parts.push(`Access: ${e.access_lost ?? 0} lost, ${e.access_gained ?? 0} gained, ${e.access_changed ?? 0} changed role`);
  }
  if (e.cards_affected !== null && (e.undoes === null || e.cards_affected > 0)) {
    if (e.undoes !== null) parts.push(`Cards: ${e.cards_affected} restored`);
    else parts.push(e.card_assignment === "unassign"
      ? `Cards: ${e.cards_affected} unassigned`
      : `Cards: ${e.cards_affected} flagged for reassignment`);
  }
  if (parts.length === 0 && e.boards_moved !== null && e.boards_moved > 0) {
    parts.push(`Boards: ${e.boards_moved} moved`);
  }
  return parts.length ? parts.join(" · ") : null;
}

function actorName(e: GroupHistoryEntry): ReactNode {
  const name = e.actor ? (e.actor.display_name || e.actor.username) : "The system";
  return <span className="font-semibold">{name}</span>;
}

function summary(e: GroupHistoryEntry, groupId: number): ReactNode {
  if (e.event === "group.role_changed") {
    const subject = e.subject_user ? (e.subject_user.display_name || e.subject_user.username) : "a former member";
    return <>{actorName(e)} gave <span className="font-semibold">{subject}</span> a direct {roleLabel(e.to_role)} role</>;
  }
  if (e.group.id === groupId) {
    const subgroups = (e.groups_moved ?? 1) - 1;
    const what = subgroups > 0 ? `this group and its ${subgroups} subgroup${subgroups === 1 ? "" : "s"}` : "this group";
    return <>{actorName(e)} {e.undoes !== null ? "undid a move of" : "moved"} {what}</>;
  }
  const other = <span className="font-semibold">{groupName(e.group)}</span>;
  const into = e.to_parent?.id === groupId;
  return <>{actorName(e)} moved {other} {into ? "into" : "out of"} this group</>;
}

function detail(e: GroupHistoryEntry): ReactNode {
  if (e.event === "group.role_changed") {
    const up = (ROLE_RANK[e.to_role ?? ""] ?? 0) > (ROLE_RANK[e.from_role ?? ""] ?? 0);
    return `${up ? "Raised" : "Lowered"} from ${roleLabel(e.from_role)}`;
  }
  return <>{groupName(e.from_parent)} → <span className="font-semibold text-fg">{groupName(e.to_parent)}</span></>;
}

/**
 * The row's "Undo · Ns". `left` comes from the tab's single clock read, the same one that decides
 * the row is live, so the label and the row's liveness can never disagree. (A countdown of its
 * own here once kept "Undo · 1s" on screen after the tab had closed the window.)
 */
function UndoButton({ left, onUndo, busy }: { left: number; onUndo: () => void; busy: boolean }) {
  return (
    <Button variant="secondary" onClick={onUndo} aria-disabled={busy || undefined}>
      {`Undo · ${left}s`}
    </Button>
  );
}

/**
 * A group's History tab (#3032): the closed event set (moves and role
 * changes), newest first, for group admins. Rows are immutable. The newest
 * move the viewer made carries "Undo · Ns" for the server's undo window;
 * after it, "Move back…" (a new move with its own confirmation) when the
 * page provides one.
 */
export default function GroupHistoryTab({ groupId, onMoveBack, headingRef, reloadSignal = 0 }: {
  groupId: number;
  /** Bumped by the page on a frame that can add a row here (#3081); a change refetches the first page. */
  reloadSignal?: number;
  /** Opens the move dialog with the old parent preselected. Without it, no Move back… action is shown. */
  onMoveBack?: (entry: GroupHistoryEntry) => void;
  headingRef?: React.Ref<HTMLHeadingElement>;
}) {
  const [rows, setRows] = useState<GroupHistoryEntry[] | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const localHeading = useRef<HTMLHeadingElement | null>(null);

  const load = useCallback(() => {
    getGroupHistory(groupId)
      .then((page) => { setRows(page.results); setHasMore(page.has_more); })
      .catch(() => { setRows([]); setStatus("Couldn't load the history. Reload to try again."); });
  }, [groupId]);
  // reloadSignal is a dependency only so a page frame refetches (#3081).
  useEffect(() => { load(); }, [load, reloadSignal]);

  const loadMore = () => {
    if (!rows) return;
    getGroupHistory(groupId, rows.length)
      .then((page) => { setRows([...rows, ...page.results]); setHasMore(page.has_more); })
      .catch(() => setStatus("Couldn't load older entries."));
  };

  const undo = async (entry: GroupHistoryEntry) => {
    if (busy) return;
    setBusy(true);
    try {
      await undoGroupMove(groupId, entry.id);
      setStatus("Move undone.");
      load();
    } catch (err) {
      const d = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail;
      setStatus(typeof d === "string" && d ? d : "Couldn't undo the move.");
      load();
    } finally {
      setBusy(false);
      localHeading.current?.focus();
    }
  };

  const setHeading = (el: HTMLHeadingElement | null) => {
    localHeading.current = el;
    if (typeof headingRef === "function") headingRef(el);
    else if (headingRef) (headingRef as React.MutableRefObject<HTMLHeadingElement | null>).current = el;
  };

  const all = rows ?? [];
  const moves = all.filter((e) => e.event === "group.moved");
  const access = all.filter((e) => e.event === "group.role_changed");
  const shown = filter === "moves" ? moves : filter === "access" ? access : all;
  const newestMoveId = all.find((e) => e.event === "group.moved" && e.group.id === groupId)?.id;
  // The window closes on the clock, not on the next fetch: the countdown re-renders the tab each
  // second, and at 0 the row loses its highlight and Undo gives way to Move back… with no reload.
  // One clock read per render drives everything below: which row is live, its highlight, and the
  // seconds on its Undo button. The hook only schedules the re-renders: once a second while a window
  // is open, and once more when it closes, even if that is already past when its effect runs.
  const nowMs = Date.now();
  const leftFor = (e: GroupHistoryEntry) => secondsLeft(e.undo_deadline, nowMs);
  const nearestDeadline = all.find((e) => leftFor(e) > 0)?.undo_deadline ?? null;
  useCountdownSeconds(nearestDeadline);
  const isLive = (e: GroupHistoryEntry) => leftFor(e) > 0;
  const undoLive = all.some((e) => isLive(e));
  const wasLive = useRef(false);
  useEffect(() => {
    // The Undo button unmounts when the window closes; a focus it held goes to the heading, never <body>.
    if (wasLive.current && !undoLive && document.activeElement === document.body) localHeading.current?.focus();
    wasLive.current = undoLive;
  }, [undoLive]);

  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 sm:px-6">
      <h2 ref={setHeading} tabIndex={-1} className="sr-only">History</h2>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <section aria-label="History entries" className="min-w-0 rounded-lg border border-line bg-surface">
          <div className="flex flex-wrap gap-3 border-b border-line-subtle px-4 py-3">
            <FilterPill label="All" count={all.length} selected={filter === "all"} onClick={() => setFilter("all")} />
            <FilterPill label="Moves" count={moves.length} selected={filter === "moves"} onClick={() => setFilter("moves")} />
            <FilterPill label="Access changes" count={access.length} selected={filter === "access"} onClick={() => setFilter("access")} />
          </div>
          <div role="status" className="sr-only">{undoLive ? "Undo available" : ""}</div>
          {rows === null ? (
            <p className="px-4 py-3.5 text-sm text-fg-secondary">Loading history…</p>
          ) : shown.length === 0 ? (
            <p className="px-4 py-3.5 text-sm text-fg-secondary">No entries yet.</p>
          ) : (
            <ul>
              {shown.map((e) => {
                const live = isLive(e);
                // A from-parent the viewer can't see (or that was deleted) is no place to move back to.
                const backVisible = e.from_parent === null || (e.from_parent.visible && e.from_parent.id !== null);
                const canMoveBack = onMoveBack && e.id === newestMoveId && e.undone_at === null && !live && backVisible;
                return (
                  <li
                    key={e.id}
                    data-testid={`group-history-entry-${e.id}`}
                    className={`flex gap-4 border-b border-line-subtle px-4 py-3.5 max-sm:flex-col max-sm:gap-1 ${live ? "bg-primary-emphasis/20" : ""}`}
                  >
                    <time dateTime={e.created_at} className="w-[92px] shrink-0 pt-0.5 text-xs text-fg-tertiary">{when(e.created_at)}</time>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm text-fg">{summary(e, groupId)}</p>
                      <p className="mt-1 text-xs text-fg-secondary">{detail(e)}</p>
                      {e.event === "group.moved" && countsLine(e) && (
                        <p className="mt-1 text-xs text-fg-tertiary">{countsLine(e)}</p>
                      )}
                    </div>
                    {live && <div className="shrink-0"><UndoButton left={leftFor(e)} onUndo={() => undo(e)} busy={busy} /></div>}
                    {canMoveBack && (
                      <div className="shrink-0"><Button variant="secondary" className="[@media(pointer:coarse)]:min-h-11" onClick={() => onMoveBack(e)}>Move back…</Button></div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {hasMore && (
            <div className="px-4 py-3"><Button variant="quiet" onClick={loadMore}>Show older entries</Button></div>
          )}
          <p className="px-4 py-3 text-xs text-fg-tertiary">Entries can't be edited or deleted. Undoing a move adds its own entry.</p>
          <p role="status" className="px-4 pb-3 text-xs text-fg-secondary empty:hidden">{status}</p>
        </section>
        <aside className="min-w-0 rounded-lg border border-line bg-surface p-4">
          <SectionLabel as="h3">What an entry records</SectionLabel>
          {/* Sunken well with hairline row dividers, as the artboard's list: the page's own
              "sunken" ground, not ListWell's canvas (near-black in dark mode). */}
          <ul className="flex flex-col overflow-hidden rounded-lg border border-line bg-sunken">
            {["Who and when", "Old and new parent, and the groups moved", "Counts of access lost, gained and changed", "The card-assignment choice that was made"].map((t) => (
              <li key={t} className="min-h-8 border-t border-line-subtle px-2.5 py-1.5 text-sm text-fg first:border-t-0">{t}</li>
            ))}
          </ul>
          {onMoveBack && (
            <div className="mt-6">
              <SectionLabel as="h3">After the 10 seconds</SectionLabel>
              <p className="text-xs leading-relaxed text-fg-secondary">
                Undo becomes <span className="font-semibold text-fg">Move back…</span>, a new move with its own confirmation. If people were added to the new parent in the meantime, the confirmation shows them.
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
