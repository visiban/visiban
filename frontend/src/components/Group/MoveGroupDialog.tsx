import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { getMovePreview, getMovePreviewPeople, moveGroup } from "../../api/groups";
import type { BoardUser, Group, GroupMovePreview, GroupMoveResult } from "../../types";
import ModalWrapper from "../shared/ModalWrapper";
import { Button, ListWell } from "../Page";
import { WarningIcon } from "../Common/StatusIcons";
import { MAX_GROUP_LEVEL, moveTargetReason, pathWithSelf, subtreeHeight, topLevelReason, undoAuthorityMissing } from "../../utils/groupParents";
import GroupParentPicker from "./GroupParentPicker";

type Change = "lost" | "gained" | "role_changed" | "unchanged";
type CardChoice = "keep_flag" | "unassign";

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`;
}

function apiDetail(err: unknown): string {
  const data = (err as { response?: { data?: Record<string, unknown> } })?.response?.data;
  if (typeof data?.detail === "string" && data.detail) return data.detail;
  const parent = data?.parent;
  if (Array.isArray(parent) && typeof parent[0] === "string") return parent[0];
  return "Something went wrong. Try again.";
}

/** "See who" (#3031 ux-design gap): an inline list under the row, capped, plus "and N more". */
function SeeWho({ groupId, parent, change }: { groupId: number; parent: number | null; change: Change }) {
  const [people, setPeople] = useState<{ count: number; results: BoardUser[] } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    getMovePreviewPeople(groupId, parent, change).then((p) => { if (live) setPeople(p); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [groupId, parent, change]);
  if (failed) return <p role="alert" className="text-xs text-danger-on-tint px-2 py-1">Couldn&rsquo;t load the list.</p>;
  if (!people) return <p className="text-xs text-fg-tertiary px-2 py-1">Loading&hellip;</p>;
  const more = people.count - people.results.length;
  return (
    <ul className="px-2 py-1 text-xs text-fg-secondary flex flex-col gap-0.5 break-words">
      {people.results.map((u) => <li key={u.id}>{u.display_name || u.username}</li>)}
      {more > 0 && <li className="text-fg-tertiary">and {more} more</li>}
    </ul>
  );
}

const PILLS: Record<Change, string> = {
  lost: "bg-danger/20 text-danger-on-tint",
  gained: "bg-success/20 text-success-on-tint",
  role_changed: "bg-warning/20 text-warning-on-tint",
  unchanged: "bg-primary-emphasis/20 text-info-on-tint",
};

/**
 * Move to… (#3031, artboard 4): pick a parent, then confirm with the access impact.
 *
 * The picker disables invalid targets with a reason computed from the loaded
 * groups; the confirmation reads the server's advisory preview, and "Move
 * group" stays unavailable until it lands. The move itself re-checks
 * everything under its lock and never receives the preview's numbers back:
 * only the target and the card choice are sent.
 */
export default function MoveGroupDialog({ group, groups, onMoved, onClose, initialTarget, placement = "center" }: {
  group: Group;
  groups: Group[];
  /** `canUndo` is false when the viewer has no standing to move the group back (`undoAuthorityMissing`). */
  onMoved: (result: GroupMoveResult, parentName: string | null, canUndo: boolean) => void;
  onClose: () => void;
  /** Preselect a target and open on the confirmation ("Move back…"). Undefined: start at the picker. */
  initialTarget?: number | null;
  placement?: "center" | "bottom";
}) {
  const labelId = useId();
  const byId = useMemo(() => new Map(groups.map((g) => [g.id, g])), [groups]);
  const height = useMemo(() => subtreeHeight(group, groups), [group, groups]);
  const disabledReason = useCallback((g: Group) => moveTargetReason(g, group, byId, height), [group, byId, height]);
  const [target, setTarget] = useState<number | null>(initialTarget !== undefined ? initialTarget : null);
  const [step, setStep] = useState<"pick" | "confirm">(initialTarget !== undefined ? "confirm" : "pick");
  // The picker opens with nothing chosen (ux-review): `null` is the explicit
  // Top level choice, and detaching a group is never the default.
  const [picked, setPicked] = useState(initialTarget !== undefined);
  const [preview, setPreview] = useState<GroupMovePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [cards, setCards] = useState<CardChoice>("keep_flag");
  const [open, setOpen] = useState<Change | null>(null);
  const [saving, setSaving] = useState(false);
  const [moveError, setMoveError] = useState<string | null>(null);
  const topReason = useMemo(() => topLevelReason(group, byId), [group, byId]);
  // Moving back needs standing in the new place; said before the move, not when Undo is refused.
  const undoNeeds = useMemo(() => undoAuthorityMissing(group, target, byId), [group, target, byId]);
  const pickedReason = !picked ? null : target === null ? topReason : (byId.get(target) ? disabledReason(byId.get(target)!) : null);

  useEffect(() => {
    if (step !== "confirm") return;
    let live = true;
    setPreview(null);
    setPreviewError(null);
    getMovePreview(group.id, target)
      .then((p) => { if (live) setPreview(p); })
      .catch((err) => { if (live) setPreviewError(apiDetail(err)); });
    return () => { live = false; };
  }, [step, group.id, target, attempt]);

  // Artboard 4's title and reasons name the new parent; Top level when the group is detached (#3247).
  const targetName = target === null ? "the top level" : byId.get(target)?.name ?? "the new parent";
  const oldParentName = group.parent === null ? "the top level" : byId.get(group.parent)?.name ?? "its old parent";
  const nowPath = pathWithSelf(group, byId).map((g) => g.name);
  const afterPath = [...(preview?.new_path.map((g) => g.name) ?? (target !== null && byId.get(target) ? pathWithSelf(byId.get(target)!, byId).map((g) => g.name) : [])), group.name];
  // The count shown follows what you can see; the server decides the limit and its refusal is shown here. (#3324)
  const nearCap = !!preview && cards === "unassign" && preview.cards_assigned_to_losers > preview.unassign_max;
  const canMove = !!preview && !preview.guard_refusal && !saving;

  const submit = async () => {
    if (!canMove) return;
    setSaving(true);
    setMoveError(null);
    try {
      const result = await moveGroup(group.id, target, cards);
      onMoved(result, target === null ? null : byId.get(target)?.name ?? preview?.new_path.at(-1)?.name ?? null, undoNeeds === null);
    } catch (err) {
      setMoveError(apiDetail(err));
      setSaving(false);
    }
  };

  const accessRows: { key: Change; count: number; pill: string; words: string; reason?: string }[] = preview ? [
    { key: "lost", count: preview.access.lost, pill: `−${preview.access.lost}`, words: `${preview.access.lost === 1 ? "person loses" : "people lose"} access`, reason: preview.access.lost > 0 ? `they only had it through ${oldParentName}` : undefined },
    { key: "gained", count: preview.access.gained, pill: `+${preview.access.gained}`, words: `${preview.access.gained === 1 ? "person gains" : "people gain"} access`, reason: preview.access.gained > 0 ? `gain access through ${targetName}` : undefined },
    { key: "role_changed", count: preview.access.role_changed, pill: String(preview.access.role_changed), words: "change role" },
    { key: "unchanged", count: preview.access.unchanged, pill: "=", words: `${plural(preview.access.unchanged, "person", "people")} unchanged` },
  ] : [];

  return (
    <ModalWrapper
      open
      onClose={onClose}
      title={step === "pick" ? `Move ${group.name} to…` : `Move “${group.name}” to ${targetName}?`}
      labelId={labelId}
      maxWidth="max-w-[640px]"
      noPadding
      headerBorder
      placement={placement}
    >
      {step === "pick" ? (
        <div className="flex flex-col gap-3 p-4">
          {/* -1 matches no row and is not Top level: nothing is selected until the user picks. */}
          <GroupParentPicker groups={groups} value={picked ? target : -1} onChange={(v) => { setTarget(v); setPicked(true); }} disabledReason={disabledReason} topLevelReason={topReason} label="New parent" currentValue={group.parent} />
          {pickedReason && <p className="text-xs text-fg-secondary">{pickedReason}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="quiet" className="[@media(pointer:coarse)]:min-h-11" onClick={onClose}>Cancel</Button>
            <Button variant="primary" className="[@media(pointer:coarse)]:min-h-11" disabled={!picked || pickedReason !== null} onClick={() => setStep("confirm")}>Review move</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col">
          <div className="flex flex-col gap-4 p-4 max-h-[70dvh] relative overflow-y-auto">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="border border-line rounded-lg bg-sunken p-3">
                <p className="text-xs text-fg-tertiary">Now</p>
                <p className="text-sm text-fg break-words">{nowPath.join(" › ")}</p>
              </div>
              <div className="border border-primary-emphasis rounded-lg bg-sunken p-3">
                <p className="text-xs text-fg-tertiary">After</p>
                <p className="text-sm text-fg break-words" data-testid="move-after-path">{(afterPath.length > 1 ? afterPath : ["Top level", group.name]).join(" › ")}</p>
              </div>
            </div>
            {/* Outside the branches below, so it exists before the preview brings a refusal (#3453). */}
            <p id={`${labelId}-refusal`} role="alert" className={preview?.guard_refusal ? "text-sm text-danger-on-tint" : "sr-only"}>{preview?.guard_refusal ? preview.guard_refusal.detail : null}</p>
            {previewError ? (
              <div role="alert" className="flex items-center justify-between gap-2 text-sm text-danger-on-tint">
                <span>{previewError}</span>
                <Button variant="secondary" onClick={() => setAttempt((n) => n + 1)}>Retry</Button>
              </div>
            ) : !preview ? (
              <div aria-busy="true" aria-label="Loading the access impact" className="flex flex-col gap-2">
                {[0, 1, 2].map((i) => <div key={i} className="h-8 rounded-lg bg-surface-active animate-pulse motion-reduce:animate-none" />)}
              </div>
            ) : (
              <>
                <section aria-label="Moves with it" className="flex flex-col gap-1.5">
                  <h3 className="text-xs font-semibold text-fg-secondary">Moves with it</h3>
                  <p className="text-sm text-fg">
                    {preview.moves.groups > 1 ? `It moves with its ${plural(preview.moves.groups - 1, "subgroup", "subgroups")}.` : "It has no subgroups."}{" "}
                    {undoNeeds === null
                      ? "Nothing is deleted, and the move can be undone."
                      : `Nothing is deleted. You won’t be able to undo this move: only an admin of ${undoNeeds.name} can move it back.`}
                  </p>
                  <ListWell>
                    <p className="px-2 py-1 text-sm text-fg">
                      {plural(preview.moves.boards, "board", "boards")} · {plural(preview.moves.groups, "group", "groups")} incl. this one · {plural(preview.moves.direct_members, "direct member", "direct members")}
                    </p>
                  </ListWell>
                  <p className="text-xs text-fg-tertiary">Direct (custom) access travels with the group; only inherited access changes. Subgroups can&rsquo;t be restricted: to isolate a group, move it.</p>
                </section>
                <section aria-label="Inherited access will change" className="flex flex-col gap-1.5">
                  <h3 className="text-xs font-semibold text-fg-secondary">Inherited access will change</h3>
                  <ListWell>
                    {accessRows.map((row) => (
                      <div key={row.key} className="flex flex-col">
                        <div className="flex items-center gap-2 px-2 py-1 text-sm text-fg">
                          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${PILLS[row.key]}`}>{row.pill}</span>
                          <span className="flex-1 min-w-0">
                            {row.words}
                            {row.reason && <span className="text-fg-secondary"> · {row.reason}</span>}
                          </span>
                          {row.count > 0 && (
                            <button type="button" aria-label={`See who: ${row.words}`} aria-expanded={open === row.key} onClick={() => setOpen(open === row.key ? null : row.key)}
                              className="text-xs text-info underline underline-offset-2 rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis [@media(pointer:coarse)]:min-h-11">
                              See who
                            </button>
                          )}
                        </div>
                        {open === row.key && <SeeWho groupId={group.id} parent={target} change={row.key} />}
                      </div>
                    ))}
                  </ListWell>
                  {(preview.links_revoked.invite > 0 || preview.links_revoked.share > 0) && (
                    <p className="text-xs text-fg-secondary">
                      {plural(preview.links_revoked.invite, "invite link", "invite links")} and {plural(preview.links_revoked.share, "share link", "share links")} will be revoked.{undoNeeds === null && <> Undo doesn&rsquo;t restore them.</>}
                    </p>
                  )}
                </section>
                {preview.cards_assigned_to_losers > 0 && (
                  <section aria-label="Cards assigned to people who lose access" className="flex flex-col gap-1.5">
                    <h3 className="text-xs font-semibold text-fg-secondary">
                      Cards assigned to people who lose access · {preview.cards_assigned_to_losers}
                    </h3>
                    <div role="radiogroup" aria-label="Cards assigned to people who lose access" className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {([["keep_flag", "Keep assignments and flag them", "They stay assigned and show in Needs reassignment."], ["unassign", "Unassign these cards now", undoNeeds === null ? "Undo puts them back." : "They stay unassigned."]] as const).map(([value, title, hint]) => (
                        <label key={value} className={`flex flex-col gap-0.5 rounded-lg border p-3 cursor-pointer focus-within:ring-2 focus-within:ring-primary-emphasis ${cards === value ? "border-primary-emphasis bg-primary-emphasis/20" : "border-line bg-surface"}`}>
                          <input type="radio" className="sr-only" name={`${labelId}-cards`} value={value} checked={cards === value} onChange={() => setCards(value)} />
                          <span className="flex items-center gap-2 text-sm font-semibold text-fg">
                            {title}
                            {value === "keep_flag" && <span className="rounded-full px-2 py-0.5 text-xs font-normal bg-primary-emphasis/20 text-info-on-tint">Default</span>}
                          </span>
                          <span className="text-xs text-fg-secondary">{hint}</span>
                        </label>
                      ))}
                    </div>
                    {nearCap && (
                      <p className="text-xs text-fg-secondary">
                        One move can unassign at most {preview.unassign_max} cards. If this move is over that, it is refused and nothing changes; you can keep the assignments and flag them instead.
                      </p>
                    )}
                  </section>
                )}
                {preview.subgroups_at_max_depth > 0 && (
                  <div className="flex items-start gap-2 rounded-lg bg-warning/15 p-3 text-sm text-fg">
                    <WarningIcon className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>
                      {plural(preview.subgroups_at_max_depth, "subgroup", "subgroups")} will be on level {MAX_GROUP_LEVEL} and can&rsquo;t have subgroups of {preview.subgroups_at_max_depth === 1 ? "its" : "their"} own.
                    </span>
                  </div>
                )}
              </>
            )}
            <p role="alert" className={moveError ? "text-sm text-danger-on-tint" : "sr-only"}>{moveError}</p>
            {/* Why Move group is unavailable (#1692); a guard refusal is already the alert above, whose own id the button points at. */}
            {!canMove && !saving && !preview?.guard_refusal && !preview && (
              <p id={`${labelId}-why`} className="text-xs text-fg-secondary">
                Move group is available once the access impact has loaded.
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-3">
            <p className="flex items-center gap-1.5 text-xs text-fg-tertiary">
              <svg aria-hidden="true" viewBox="0 0 16 16" className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="8" cy="8" r="6.25" /><path d="M8 4.5V8l2.5 1.5" /></svg>
              Logged in the audit trail. {undoNeeds === null ? "You can undo for 10 seconds." : "You can’t undo this move."}
            </p>
            <div className="flex gap-2">
              <Button variant="quiet" className="[@media(pointer:coarse)]:min-h-11" onClick={onClose}>Cancel</Button>
              <Button variant="primary" className="[@media(pointer:coarse)]:min-h-11 aria-disabled:opacity-40 aria-disabled:cursor-not-allowed" aria-disabled={!canMove || undefined} aria-describedby={!canMove && !saving ? `${labelId}-${preview?.guard_refusal ? "refusal" : "why"}` : undefined} onClick={submit}>
                {saving ? "Moving…" : "Move group"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </ModalWrapper>
  );
}
