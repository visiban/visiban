import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { BoardFull, Card, CardActivity } from "../../types";
import { userDisplayName } from "../../types";
import { getCardActivities, putDimensionPlan } from "../../api/cards";
import { todayInTimezone, formatDateStr } from "../../utils/date";
import { instanceTimezone } from "../../utils/instanceTimezone";
import { isAssignableMember } from "../../utils/assignableMembers";
import { trackStateLabel } from "../../utils/stages";
import { trackToneClass } from "../../utils/dimensionChips";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import {
  FOLD_AT, HISTORY_CAP, NEXT_ACTION_MAX, activityDate, attentionLine, buildDimensionBlocks, collapsedSummary, counterText,
  changedAgo, counterAnnounceBand, defaultOpenIds, lastPlanEdit, planEditFor, readiness, sectionSummary, shortDate, sortDimensionBlocks,
  valueChangeText, valueChanges, type DimensionBlock,
} from "../../utils/dimensionPanel";
import { TrackIcon } from "./TrackChips";

interface Props {
  board: BoardFull;
  card: Card;
  canEdit: boolean;
  userDateFormat?: string;
  userTimezone?: string;
  /** A plan saved: the server's re-rendered card, so the sheet's local copy carries the new plans. */
  onCardUpdated: (card: Card) => void;
  /** "Change value" link: jumps to the field's control in Custom fields. */
  onChangeValue: (fieldId: number) => void;
  /** "See all in History". Omitted: the line shows without a link. */
  onOpenHistory?: () => void;
  /** Bumped when the card refreshes elsewhere, so the history lines refetch. */
  refreshSignal?: number;
}

const FIELD = "w-full rounded border border-line-strong bg-surface px-2 py-1 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 disabled:opacity-60";

function WarningIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="currentColor">
      <path d="M8 1.5l7 12.5H1L8 1.5zm-.75 4.75v3.5h1.5v-3.5h-1.5zm0 4.75v1.5h1.5V11h-1.5z" />
    </svg>
  );
}

/** A plan field another person changed while this sheet was open. */
type RemoteField = "owner" | "next" | "date";
/** How long "Updated by {person} just now" stays under a field that was not being edited. */
const REMOTE_NOTE_MS = 10_000;

interface SaveError {
  kind: "text" | "owner" | "date";
  message: string;
  retry: () => void;
}

/** The text-input tier inside the card sheet (CustomFieldValueInput's 44); see useEscapeStack. */
const NEXT_ACTION_ESCAPE_PRIORITY = 44;

/** The concurrent-edit notice under a field whose draft someone else's save has overtaken. */
function ConflictNotice({ testId, who, when, theirs, onKeepMine, onTakeTheirs }: {
  testId: string;
  who: string;
  when: string;
  theirs: string;
  onKeepMine: () => void;
  onTakeTheirs: () => void;
}) {
  return (
    <div data-testid={testId} className="flex flex-col gap-1 rounded border border-info/40 bg-info/10 p-2 text-xs">
      <p className="text-info-on-tint">
        <span className="font-medium">{`${who} changed this ${when}.`}</span>
        {" Your draft is kept."}
      </p>
      <p className="break-words text-fg-secondary">{`Theirs: ${theirs}`}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onKeepMine} className="rounded border border-line-strong bg-surface px-2 py-1 font-medium text-fg hover:bg-surface-hover max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Keep mine</button>
        <button type="button" onClick={onTakeTheirs} className="rounded px-2 py-1 text-fg-secondary hover:bg-surface-hover hover:text-fg max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Use theirs</button>
      </div>
    </div>
  );
}

function DimensionBlockView({
  block, board, card, canEdit, userDateFormat, activities, activitiesState, initiallyOpen, onCardUpdated, onChangeValue, onOpenHistory, laneName,
}: {
  block: DimensionBlock;
  board: BoardFull;
  card: Card;
  canEdit: boolean;
  userDateFormat: string;
  activities: CardActivity[];
  activitiesState: "loading" | "ready" | "error";
  initiallyOpen: boolean;
  onCardUpdated: (card: Card) => void;
  onChangeValue: (fieldId: number) => void;
  onOpenHistory?: () => void;
  laneName?: string;
}) {
  const { def, plan, state } = block;
  const uid = useId();
  const [open, setOpen] = useState(initiallyOpen);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [nextDraft, setNextDraft] = useState<string | null>(null);
  const [dateDraft, setDateDraft] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<SaveError | null>(null);
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ownerBusy = useRef(false);
  const ownerQueued = useRef<{ id: number | null } | null>(null);
  // The server's Next action / Target date when the current draft began. When the plan changes under a draft,
  // the concurrent-edit notice asks Keep mine / Use theirs; the draft is never overwritten.
  const [nextBase, setNextBase] = useState<string | null>(null);
  const [dateBase, setDateBase] = useState<string | null>(null);
  const [remoteNotes, setRemoteNotes] = useState<ReadonlySet<RemoteField>>(new Set());
  const remoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Plan versions this sheet saved itself, so its own saves never read as someone else's change.
  const ownStamps = useRef(new Set<string>());
  useEffect(() => () => {
    if (statusTimer.current) clearTimeout(statusTimer.current);
    if (remoteTimer.current) clearTimeout(remoteTimer.current);
  }, []);

  const ownerId = plan?.owner?.id ?? null;
  const nextAction = nextDraft ?? plan?.next_action ?? "";
  const targetDate = dateDraft ?? plan?.target_date ?? "";
  const nextActionRef = useRef<HTMLTextAreaElement>(null);
  const serverNext = plan?.next_action ?? "";
  const conflict = nextDraft !== null && nextBase !== null && serverNext !== nextBase && nextDraft !== serverNext;
  const dateRef = useRef<HTMLInputElement>(null);
  const serverDate = plan?.target_date ?? "";
  const dateConflict = dateDraft !== null && dateBase !== null && serverDate !== dateBase && dateDraft !== serverDate;
  const drafts = useRef({ next: nextDraft, date: dateDraft });
  drafts.current = { next: nextDraft, date: dateDraft };

  // Someone else's plan change: fields not being edited update in place (they read from the plan) and say
  // who changed them for 10 seconds. Focus never moves. A field with a draft keeps it.
  const prevPlan = useRef(plan);
  useEffect(() => {
    const before = prevPlan.current;
    prevPlan.current = plan;
    if (!plan || plan.updated_at === before?.updated_at || ownStamps.current.has(plan.updated_at)) return;
    const changed = new Set<RemoteField>();
    if ((before?.owner?.id ?? null) !== (plan.owner?.id ?? null)) changed.add("owner");
    if ((before?.next_action ?? "") !== plan.next_action && drafts.current.next === null) changed.add("next");
    if ((before?.target_date ?? null) !== plan.target_date && drafts.current.date === null) changed.add("date");
    if (changed.size === 0) return;
    setRemoteNotes(changed);
    if (remoteTimer.current) clearTimeout(remoteTimer.current);
    remoteTimer.current = setTimeout(() => setRemoteNotes(new Set()), REMOTE_NOTE_MS);
  }, [plan]);
  // Escape in a field with an unsaved draft must not close the sheet: consumed, and the draft is kept.
  useEscapeStack(() => {
    if (!nextActionRef.current || document.activeElement !== nextActionRef.current) return false;
    if (nextDraft === null || nextDraft === (plan?.next_action ?? "")) return false;
  }, NEXT_ACTION_ESCAPE_PRIORITY);

  const members = useMemo(() => {
    const users = board.members.filter(isAssignableMember).map((m) => m.user);
    if (plan?.owner && !users.some((u) => u.id === plan.owner!.id)) users.unshift(plan.owner as (typeof users)[number]);
    return users;
  }, [board.members, plan?.owner]);

  const flash = (text: string) => {
    setStatus(text);
    if (statusTimer.current) clearTimeout(statusTimer.current);
    statusTimer.current = setTimeout(() => setStatus(""), 3000);
  };

  const send = async (next: { owner_id: number | null; next_action: string; target_date: string | null }, onOk: () => void, fail: SaveError) => {
    try {
      const updated = await putDimensionPlan(board.id, card.id, def.id, next);
      const stamp = updated.dimension_plans?.find((p) => p.field_id === def.id)?.updated_at;
      if (stamp) ownStamps.current.add(stamp);
      setError(null);
      onOk();
      onCardUpdated(updated);
    } catch {
      setError(fail);
    }
  };

  const saveText = (text: string) => {
    if (text === (plan?.next_action ?? "")) { setNextDraft(null); setNextBase(null); return; }
    const attempt = () => void send(
      { owner_id: ownerId, next_action: text, target_date: plan?.target_date ?? null },
      () => { setNextDraft(null); setNextBase(null); flash("Saved"); },
      { kind: "text", message: "Couldn't save. Your text is kept here.", retry: attempt },
    );
    attempt();
  };

  const saveDate = (value: string) => {
    if (value === (plan?.target_date ?? "")) { setDateDraft(null); setDateBase(null); return; }
    const attempt = () => void send(
      { owner_id: ownerId, next_action: plan?.next_action ?? "", target_date: value || null },
      () => { setDateDraft(null); setDateBase(null); flash("Target date saved"); },
      { kind: "date", message: "Couldn't save. Your date is kept here.", retry: attempt },
    );
    attempt();
  };

  // One owner save at a time: a second change while a PUT is in flight waits for it and then saves the latest
  // choice, so two PUTs never race and land out of order.
  const saveOwner = (id: number | null) => {
    if (ownerBusy.current) { ownerQueued.current = { id }; return; }
    if (id === ownerId) return;
    const wanted = id === null ? "Unassigned" : userDisplayName(members.find((u) => u.id === id)!);
    const was = plan?.owner ? userDisplayName(plan.owner) : "Unassigned";
    const attempt = () => {
      ownerBusy.current = true;
      void send(
        { owner_id: id, next_action: plan?.next_action ?? "", target_date: plan?.target_date ?? null },
        () => flash("Owner saved"),
        { kind: "owner", message: `Couldn't change owner to ${wanted}, so it is back to ${was}.`, retry: attempt },
      ).finally(() => {
        ownerBusy.current = false;
        const queued = ownerQueued.current;
        ownerQueued.current = null;
        // Next tick: the success render has to land first, so the queued save reads the updated plan.
        if (queued) setTimeout(() => saveOwnerRef.current(queued.id), 0);
      });
    };
    attempt();
  };
  const saveOwnerRef = useRef(saveOwner);
  saveOwnerRef.current = saveOwner;

  // A failed save retries by itself when the connection comes back.
  useEffect(() => {
    if (!error) return;
    const onOnline = () => error.retry();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [error]);

  const keepMine = () => {
    setNextBase(serverNext);
    saveText(nextDraft ?? "");
    nextActionRef.current?.focus();
  };
  const takeTheirs = () => {
    setNextDraft(null);
    setNextBase(null);
    nextActionRef.current?.focus();
  };

  const keepMyDate = () => {
    setDateBase(serverDate);
    saveDate(dateDraft ?? "");
    dateRef.current?.focus();
  };
  const takeTheirDate = () => {
    setDateDraft(null);
    setDateBase(null);
    dateRef.current?.focus();
  };

  const values = valueChanges(activities, def.name);
  const lastChange = values[0] ?? null;
  const stateRow = card.dimension_states?.find((s) => s.field_id === def.id);
  const planEdit = lastPlanEdit(activities, def.name);
  const changer = planEditFor(activities, def.name, plan?.updated_at)?.actor;
  const changerName = changer ? userDisplayName(changer) : null;
  const remoteNote = (field: RemoteField) =>
    remoteNotes.has(field) ? (
      <p data-testid={`dimension-remote-${field}-${def.id}`} className="text-xs font-normal text-fg-secondary">
        {changerName ? `Updated by ${changerName} just now` : "Updated just now"}
      </p>
    ) : null;
  const bodyId = `${uid}-body`;
  const countId = `${uid}-count`;
  const counter = counterText(nextAction.length);
  const stateText = block.fromLane && laneName ? `Not applicable in ${laneName}` : trackStateLabel(state).replace(/^./, (c) => c.toUpperCase());
  const valueName = block.fromLane ? undefined : block.value;

  return (
    <div
      data-testid={`dimension-block-${def.id}`}
      data-needs-attention={block.needsAttention ? "true" : undefined}
      className={`rounded border border-line border-l-4 px-3 py-2 ${block.needsAttention ? "border-l-warning-emphasis" : "border-l-transparent"}`}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h4 className="min-w-0 text-sm font-semibold text-fg">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={() => setOpen((o) => !o)}
            className="flex min-h-6 items-center gap-1 rounded text-left max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className={`h-3.5 w-3.5 shrink-0 text-fg-faint transition-transform ${open ? "" : "-rotate-90"}`}>
              <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
            </svg>
            <span className="break-words">{def.name}</span>
          </button>
        </h4>
        <span data-testid={`dimension-chip-${def.id}`} className={`inline-flex items-center gap-1 rounded border px-1.5 py-px text-xs font-semibold leading-4 ${trackToneClass(state)}`}>
          <TrackIcon state={state} />
          {stateText}
        </span>
        <span className="min-w-0 break-words text-sm text-fg-secondary">
          {valueName ? valueName : "No value yet"}
        </span>
        {canEdit && (
          <button
            type="button"
            onClick={() => onChangeValue(def.id)}
            aria-label={`${block.value ? "Change value" : "Set value"} of ${def.name} in Custom fields`}
            className="rounded text-sm text-info underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            {block.value ? "Change value" : "Set value"}
          </button>
        )}
      </div>

      {block.needsAttention && (
        <p className="mt-1 flex items-start gap-1 text-xs text-warning-on-tint">
          <WarningIcon />
          <span>{attentionLine(plan)}</span>
        </p>
      )}

      {!open && <p className="mt-1 break-words text-xs text-fg-secondary">{collapsedSummary(block, userDateFormat)}</p>}

      {open && (
        <div id={bodyId} className="mt-2 flex flex-col gap-3">
          {block.fromLane && (
            <p className="text-xs text-fg-secondary">
              {`The ${laneName ?? "swimlane"} swimlane marks this track not applicable. This card's own value, ${block.value ? block.value : "Open"}, is kept and shows again if the card moves to another lane or the rule is removed.`}
            </p>
          )}

          {canEdit ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                <label className="flex flex-col gap-1 text-xs font-medium text-fg-secondary">
                  Owner
                  <select
                    className={FIELD}
                    value={ownerId === null ? "" : String(ownerId)}
                    onChange={(e) => saveOwner(e.target.value === "" ? null : Number(e.target.value))}
                  >
                    <option value="">Unassigned</option>
                    {members.map((u) => <option key={u.id} value={u.id}>{userDisplayName(u)}</option>)}
                  </select>
                </label>
                {remoteNote("owner")}
                </div>
                <div className="flex flex-col gap-1">
                <label className="flex flex-col gap-1 text-xs font-medium text-fg-secondary">
                  Target date (optional)
                  <input
                    ref={dateRef}
                    type="date"
                    className={FIELD}
                    value={targetDate}
                    onChange={(e) => {
                      if (dateDraft === null) setDateBase(serverDate);
                      setDateDraft(e.target.value);
                    }}
                    onBlur={(e) => { if (!dateConflict) saveDate(e.target.value); }}
                  />
                </label>
                {remoteNote("date")}
                {dateConflict && (
                  <ConflictNotice
                    testId={`dimension-conflict-date-${def.id}`}
                    who={changerName ?? "Someone"}
                    when={changedAgo(plan?.updated_at ?? "")}
                    theirs={serverDate ? shortDate(serverDate) : "No target date"}
                    onKeepMine={keepMyDate}
                    onTakeTheirs={takeTheirDate}
                  />
                )}
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={`${uid}-next`} className="text-xs font-medium text-fg-secondary">Next action</label>
                <textarea
                  ref={nextActionRef}
                  id={`${uid}-next`}
                  rows={2}
                  maxLength={NEXT_ACTION_MAX}
                  className={FIELD}
                  value={nextAction}
                  aria-describedby={counter ? countId : undefined}
                  onChange={(e) => {
                    if (nextDraft === null) setNextBase(serverNext);
                    setNextDraft(e.target.value);
                  }}
                  // While the notice is up, leaving the field does not save: the choice is Keep mine or Use theirs.
                  onBlur={(e) => { if (!conflict) saveText(e.target.value); }}
                />
                {remoteNote("next")}
                {conflict && (
                  <ConflictNotice
                    testId={`dimension-conflict-${def.id}`}
                    who={changerName ?? "Someone"}
                    when={changedAgo(plan?.updated_at ?? "")}
                    theirs={`"${serverNext || "No next action"}"`}
                    onKeepMine={keepMine}
                    onTakeTheirs={takeTheirs}
                  />
                )}
                {counter && (
                  <p id={countId} data-testid={`dimension-counter-${def.id}`} className={`text-xs ${counter.atLimit ? "text-warning-on-tint" : "text-fg-secondary"}`}>
                    {counter.text}
                  </p>
                )}
                <span className="sr-only" role="status" aria-live="polite">
                  {counterText(counterAnnounceBand(nextAction.length))?.text ?? ""}
                </span>
              </div>
              <p className="min-h-4 text-xs text-fg-secondary" role="status" aria-live="polite">{status}</p>
              {error && (
                <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-danger-on-tint">
                  <span>{error.message}</span>
                  <button type="button" onClick={error.retry} className="rounded underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Retry</button>
                </p>
              )}
            </>
          ) : (
            <dl className="grid grid-cols-1 gap-1 text-sm text-fg-secondary sm:grid-cols-2">
              <div><dt className="text-xs font-medium">Owner</dt><dd>{plan?.owner ? userDisplayName(plan.owner) : "Unassigned"}{remoteNote("owner")}</dd></div>
              <div>
                <dt className="text-xs font-medium">Target date</dt>
                <dd>{plan?.target_date ? `${shortDate(plan.target_date)}${block.needsAttention ? ", passed" : ""}` : "No target date"}{remoteNote("date")}</dd>
              </div>
              <div className="sm:col-span-2"><dt className="text-xs font-medium">Next action</dt><dd className="break-words">{plan?.next_action || "No next action"}{remoteNote("next")}</dd></div>
            </dl>
          )}

          {planEdit && (
            <p className="text-xs text-fg-secondary">
              Plan updated by {planEdit.actor ? userDisplayName(planEdit.actor) : "Someone"}, {activityDate(planEdit.created_at, userDateFormat)}
            </p>
          )}
          <p className="text-xs text-fg-secondary">
            {lastChange
              ? `Last value change ${valueChangeText(lastChange)}, ${activityDate(lastChange.created_at, userDateFormat)}`
              : stateRow?.changed_at
                ? `Last value change ${formatDateStr(stateRow.changed_at.slice(0, 10), userDateFormat)}`
                : activitiesState === "loading" ? "Last value change: loading" : "Last value change: none yet"}
          </p>

          {values.length > 0 && (
            <div>
              <button
                type="button"
                aria-expanded={historyOpen}
                aria-controls={`${uid}-history`}
                onClick={() => setHistoryOpen((o) => !o)}
                className="rounded text-xs font-medium text-info underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                Value history ({values.length})
              </button>
              {historyOpen && (
                <div id={`${uid}-history`} className="mt-1">
                  <ul className="flex flex-col gap-1 text-xs text-fg-secondary">
                    {values.slice(0, HISTORY_CAP).map((a) => (
                      <li key={a.id} className="flex justify-between gap-2">
                        <span className="min-w-0 break-words">{valueChangeText(a)}</span>
                        <span className="shrink-0">{activityDate(a.created_at, userDateFormat)}</span>
                      </li>
                    ))}
                  </ul>
                  {values.length > HISTORY_CAP && (
                    <p className="mt-1 text-xs text-fg-secondary">
                      {`Showing the ${HISTORY_CAP} most recent of ${values.length} value changes. `}
                      {onOpenHistory ? (
                        <button type="button" onClick={onOpenHistory} className="rounded text-info underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">See all in History</button>
                      ) : "See all in History"}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The card sheet's Dimensions section (#2617): one block per dimension with its
 * state, value, and the plan (owner, next action, target date) saved on blur.
 * Omitted when the board has no dimension fields.
 */
export default function CardDimensionsSection({ board, card, canEdit, userDateFormat = "MM/DD/YYYY", onCardUpdated, onChangeValue, onOpenHistory, refreshSignal }: Props) {
  const [activities, setActivities] = useState<CardActivity[]>([]);
  const [activitiesState, setActivitiesState] = useState<"loading" | "ready" | "error">("loading");
  const [showFolded, setShowFolded] = useState(false);
  // "Loading dimensions" is announced once, on the first read; a re-read after a save stays quiet.
  const [loadedOnce, setLoadedOnce] = useState(false);

  const load = useCallback(() => {
    setActivitiesState("loading");
    getCardActivities(board.id, card.id).then(
      (rows) => { setActivities(rows); setActivitiesState("ready"); setLoadedOnce(true); },
      () => setActivitiesState("error"),
    );
  }, [board.id, card.id]);
  // A saved plan adds an activity row, so the card's plan version re-reads the history too.
  const planStamp = (card.dimension_plans ?? []).map((p) => p.updated_at).join("|");
  useEffect(() => { load(); }, [load, refreshSignal, planStamp]);
  // A failed read retries by itself when the connection comes back, like a failed plan save.
  useEffect(() => {
    if (activitiesState !== "error") return;
    window.addEventListener("online", load);
    return () => window.removeEventListener("online", load);
  }, [activitiesState, load]);

  const swimlane = board.swimlanes.find((s) => s.id === card.swimlane);
  const today = todayInTimezone(instanceTimezone());
  const sorted = useMemo(
    () => sortDimensionBlocks(buildDimensionBlocks(card, board.custom_field_definitions, swimlane, today)),
    [card, board.custom_field_definitions, swimlane, today],
  );
  const openIds = useMemo(() => defaultOpenIds(sorted), []); // eslint-disable-line react-hooks/exhaustive-deps -- the open state is a first-render default; later edits never re-collapse a block

  if (sorted.length === 0) return null;
  const r = readiness(sorted);
  const folded = sorted.length >= FOLD_AT ? sorted.filter((b) => b.state !== "open") : [];
  const shown = showFolded ? sorted : sorted.filter((b) => !folded.includes(b));
  const foldLabel = `Show ${folded.filter((b) => b.state === "done").length} done and ${folded.filter((b) => b.state === "not_applicable").length} not applicable`;

  return (
    <section data-fact-section="dimensions" aria-labelledby="card-dimensions-heading" className="flex flex-col gap-2" data-testid="card-dimensions">
      <div>
        <h3 id="card-dimensions-heading" tabIndex={-1} className="text-xs font-semibold uppercase tracking-wide text-fg-muted focus:outline-none">Dimensions</h3>
        <p data-testid="card-dimensions-summary" className="text-sm text-fg-secondary">{sectionSummary(r)}</p>
        <p className="text-xs text-fg-muted">Plans save when you leave a field. Last value change and Value history list value changes only.</p>
        {/* Its own line, so the History link's 44px phone target does not open a gap inside the sentence above. */}
        <p className="text-xs text-fg-muted">
          {"Plan edits are in "}
          {onOpenHistory ? (
            <button type="button" onClick={onOpenHistory} className="rounded text-info underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">History</button>
          ) : "History"}
          .
        </p>
      </div>
      {activitiesState === "loading" && !loadedOnce && <p className="sr-only" role="status">Loading dimensions</p>}
      {activitiesState === "error" && (
        <p role="alert" className="flex items-center gap-2 text-xs text-danger-on-tint">
          <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="currentColor" data-testid="dimension-history-error-icon">
            <path d="M8 1a7 7 0 100 14A7 7 0 008 1zm-.75 3.5h1.5v5h-1.5v-5zm0 6.25h1.5v1.5h-1.5v-1.5z" />
          </svg>
          <span>Dimension history didn't load.</span>
          <button type="button" onClick={load} className="rounded underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Retry</button>
        </p>
      )}
      <div className="flex flex-col gap-2">
        {shown.map((b) => (
          <DimensionBlockView
            key={b.def.id}
            block={b}
            board={board}
            card={card}
            canEdit={canEdit}
            userDateFormat={userDateFormat}
            activities={activities}
            activitiesState={activitiesState}
            initiallyOpen={openIds.has(b.def.id)}
            onCardUpdated={onCardUpdated}
            onChangeValue={onChangeValue}
            onOpenHistory={onOpenHistory}
            laneName={swimlane?.name}
          />
        ))}
      </div>
      {folded.length > 0 && !showFolded && (
        <button type="button" onClick={() => setShowFolded(true)} className="self-start rounded text-sm text-info underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">{foldLabel}</button>
      )}
    </section>
  );
}
