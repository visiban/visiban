import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import HelpLink from "../Common/HelpLink";
import { flushSync } from "react-dom";
import type { BoardFull, Card, CardActivity } from "../../types";
import { userDisplayName } from "../../types";
import { getCard, getCardActivities, putDimensionPlan } from "../../api/cards";
import { todayInTimezone, formatDateStr, isPlausibleDateInput, onPageHide } from "../../utils/date";
import { focusEnclosingDialog } from "../../utils/focusEnclosingDialog";
import { instanceTimezone } from "../../utils/instanceTimezone";
import { isAssignableMember } from "../../utils/assignableMembers";
import { checkStateLabel } from "../../utils/stages";
import { checkOptions, trackToneClass } from "../../utils/dimensionChips";
import { isStaleCard } from "../../utils/cardVersion";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import {
  FOLD_AT, HISTORY_CAP, NEXT_ACTION_MAX, activityDate, attentionLine, buildDimensionBlocks, collapsedSummary, counterText,
  changedAgo, counterAnnounceBand, defaultOpenIds, lastPlanEdit, planEditFor, readiness, sectionSummary, shortDate, sortDimensionBlocks,
  valueChangeText, valueChanges, type DimensionBlock,
} from "../../utils/dimensionPanel";
import { TrackIcon } from "./TrackChips";
import { WarningIcon } from "../Common/StatusIcons";
import SelectDropdown from "../Common/SelectDropdown";

interface Props {
  board: BoardFull;
  card: Card;
  canEdit: boolean;
  userDateFormat?: string;
  userTimezone?: string;
  /** A plan saved: the server's re-rendered card, so the sheet's local copy carries the new plans. */
  onCardUpdated: (card: Card) => void;
  /** A retry re-read the card: only its plans are news. Without it the whole card goes to onCardUpdated. */
  onPlansRead?: (card: Card) => void;
  /** Saves a check's value (#3491) through the card's own save, so Custom fields shows it too. Rejects when refused. */
  onSaveValue: (fieldId: number, value: string) => Promise<void>;
  /** "See all in History". Omitted: the line shows without a link. */
  onOpenHistory?: () => void;
  /** Bumped when the card refreshes elsewhere, so the history lines refetch. */
  refreshSignal?: number;
}

const FIELD = "w-full rounded border border-line-strong bg-surface px-2 py-1 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 disabled:opacity-60 read-only:opacity-60";

/** A plan field another person changed while this sheet was open. */
type RemoteField = "owner" | "next" | "date";
/** How long "Updated by {person} just now" stays under a field that was not being edited. */
const REMOTE_NOTE_MS = 10_000;

type PlanWrite = { owner_id: number | null; next_action: string; target_date: string | null };

interface SaveError {
  kind: "text" | "owner" | "date";
  message: string;
  /** The server's value of this field when the failed save was sent: a different one now is someone else's change. */
  base: string | number | null;
  /** The owner the failed change picked. Text and date retry the field's current draft instead. */
  choice?: number | null;
  /** Order of the failed send, so an earlier save that lands afterwards updates this error instead of clearing it. */
  sentAt?: number;
  /** A failed combined text and date save: the server's date when it was sent, so Retry sends the date too. */
  dateToo?: string;
}

type Plan = NonNullable<Card["dimension_plans"]>[number] | null | undefined;

/** A sent part as the server stores it (it trims the text), so it can be compared with what comes back. */
const writePart = (p: PlanWrite, kind: SaveError["kind"]) =>
  kind === "owner" ? p.owner_id : kind === "text" ? p.next_action.trim() : p.target_date ?? "";
const planPart = (p: Plan, kind: SaveError["kind"]) =>
  kind === "owner" ? p?.owner?.id ?? null : kind === "text" ? p?.next_action ?? "" : p?.target_date ?? "";

const textFailure = (base: string): SaveError => ({ kind: "text", message: "Couldn't save. Your text is kept here.", base });
const dateFailure = (base: string): SaveError => ({ kind: "date", message: "Couldn't save. Your date is kept here.", base });
/**
 * What is left of an error once its text is done with. If the failed save also carried a date that is still
 * unsaved, the date keeps its own error and Retry instead of looking saved (#3472).
 */
const withoutText = (e: SaveError, dateDraft: string | null, savedDate: string): SaveError | null =>
  e.dateToo !== undefined && dateDraft !== null && dateDraft !== savedDate ? { ...dateFailure(e.dateToo), sentAt: e.sentAt } : null;

/** An error once `landed` is saved as the date: a combined failure owes only its text, unless a newer date is held. */
const afterDate = (e: SaveError, dateDraft: string | null, landed: string): SaveError => {
  if (e.dateToo === undefined) return e;
  return dateDraft !== null && dateDraft !== landed ? { ...e, dateToo: landed } : { ...textFailure(e.base as string), sentAt: e.sentAt };
};

/** The text-input tier inside the card sheet (CustomFieldValueInput's 44); see useEscapeStack. */
const NEXT_ACTION_ESCAPE_PRIORITY = 44;

/** The concurrent-edit notice under a field whose draft someone else's save has overtaken. */
function ConflictNotice({ testId, who, when, theirs, kept = "Your draft is kept.", onKeepMine, onTakeTheirs }: {
  testId: string;
  who: string;
  when: string;
  theirs: string;
  /** What happened to the person's own edit. A picker reverts, so it has no draft to keep. */
  kept?: string;
  onKeepMine: () => void;
  onTakeTheirs: () => void;
}) {
  return (
    <div data-testid={testId} className="flex flex-col gap-1 rounded border border-info/40 bg-info/10 p-2 text-xs">
      <p role="status" className="text-info-on-tint">
        <span className="font-medium">{`${who} changed this ${when}.`}</span>
        {` ${kept}`}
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
  block, board, card, canEdit, userDateFormat, activities, activitiesState, initiallyOpen, onCardUpdated, onPlansRead, onSaveValue, onOpenHistory, laneName,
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
  onPlansRead?: (card: Card) => void;
  onSaveValue: (fieldId: number, value: string) => Promise<void>;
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
  // #3089: the server refused this person (403). Permanent, so no Retry and no reconnect retry; drafts stay on screen.
  const [forbidden, setForbidden] = useState(false);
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
  // Plans being sent right now, with the parts each save is for: what it changes, plus any part it carries
  // from an earlier save still in flight. The socket echo of a save can land before its response, with a
  // stamp not known yet.
  const inFlight = useRef(new Set<{ plan: PlanWrite; kinds: ReadonlySet<SaveError["kind"]> }>());
  useEffect(() => () => {
    if (statusTimer.current) clearTimeout(statusTimer.current);
    if (remoteTimer.current) clearTimeout(remoteTimer.current);
  }, []);

  const ownerId = plan?.owner?.id ?? null;
  const nextAction = nextDraft ?? plan?.next_action ?? "";
  const targetDate = dateDraft ?? plan?.target_date ?? "";
  const nextActionRef = useRef<HTMLTextAreaElement>(null);
  const sending = (kind: SaveError["kind"], value: string) =>
    [...inFlight.current].some((s) => s.kinds.has(kind) && writePart(s.plan, kind) === value);
  const serverNext = plan?.next_action ?? "";
  // A pending save of this same part explains a server value equal to what it sent. Only a save that changes or
  // carries the part counts (its `kinds`): any other sends it at the server's value, so it always "matches" the
  // text, and counting it would hide the notice and let a blur write over theirs.
  const conflict = nextDraft !== null && nextBase !== null && serverNext !== nextBase && nextDraft !== serverNext
    && !sending("text", serverNext);
  const dateRef = useRef<HTMLInputElement>(null);
  const serverDate = plan?.target_date ?? "";
  const dateConflict = dateDraft !== null && dateBase !== null && serverDate !== dateBase && dateDraft !== serverDate
    && !sending("date", serverDate);
  const drafts = useRef({ next: nextDraft, date: dateDraft });
  drafts.current = { next: nextDraft, date: dateDraft };

  // Someone else's plan change: fields not being edited update in place (they read from the plan) and say
  // who changed them for 10 seconds. Focus never moves. A field with a draft keeps it.
  const prevPlan = useRef(plan);
  useEffect(() => {
    const before = prevPlan.current;
    prevPlan.current = plan;
    if (!plan || plan.updated_at === before?.updated_at || ownStamps.current.has(plan.updated_at)) return;
    const echo = [...inFlight.current].some(({ plan: s }) => s.owner_id === (plan.owner?.id ?? null)
      && s.next_action === plan.next_action && s.target_date === plan.target_date);
    if (echo) return;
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

  // The last value this sheet saved per field, with when it landed: an overlapping earlier save of our own
  // moves the field on the server, and that must not read as someone else's change and hide a later failure.
  const saveClock = useRef(0);
  const lastSaved = useRef<Partial<Record<SaveError["kind"], { value: string | number | null; at: number }>>>({});

  // The PUT replaces all three parts. Each part this save does not change comes from the latest save of it
  // still in flight, else from `from` (the server's value), so one save never erases another (#3472).
  const planWrite = (mine: Partial<PlanWrite>, from: PlanWrite) => {
    const next = { ...from };
    const kinds = new Set<SaveError["kind"]>();
    for (const s of inFlight.current) {
      if (s.kinds.has("owner")) { next.owner_id = s.plan.owner_id; kinds.add("owner"); }
      if (s.kinds.has("text")) { next.next_action = s.plan.next_action; kinds.add("text"); }
      if (s.kinds.has("date")) { next.target_date = s.plan.target_date; kinds.add("date"); }
    }
    if (mine.owner_id !== undefined) kinds.add("owner");
    if (mine.next_action !== undefined) kinds.add("text");
    if (mine.target_date !== undefined) kinds.add("date");
    return { plan: { ...next, ...mine }, kinds };
  };
  const serverPlan = (): PlanWrite => ({ owner_id: ownerId, next_action: serverNext, target_date: plan?.target_date ?? null });

  const send = async (mine: Partial<PlanWrite>, onOk: (saved: Plan) => void, fail: SaveError, from: PlanWrite = serverPlan()) => {
    if (forbidden) return;
    const entry = planWrite(mine, from);
    inFlight.current.add(entry);
    const sentAt = ++saveClock.current;
    try {
      const updated = await putDimensionPlan(board.id, card.id, def.id, entry.plan);
      const saved = updated.dimension_plans?.find((p) => p.field_id === def.id);
      const stamp = saved?.updated_at;
      if (stamp) ownStamps.current.add(stamp);
      const at = ++saveClock.current;
      for (const kind of entry.kinds) lastSaved.current[kind] = { value: writePart(entry.plan, kind), at };
      // Only this field's error: a failed owner change must not vanish because the date saved. Nor does an
      // earlier save clear the failure of a later one; it only moves what that failure compares against.
      setError((was) => {
        const e = was && entry.kinds.has("date") ? afterDate(was, drafts.current.date, entry.plan.target_date ?? "") : was;
        if (!e || !entry.kinds.has(e.kind)) return e;
        if ((e.sentAt ?? 0) > sentAt) return { ...e, base: writePart(entry.plan, e.kind) };
        return entry.kinds.has("date") ? null : withoutText(e, drafts.current.date, saved?.target_date ?? "");
      });
      // A part this save only carried is saved too: its draft must not linger and read as a conflict later.
      if (entry.kinds.has("text") && mine.next_action === undefined) settleText(entry.plan.next_action, saved);
      if (entry.kinds.has("date") && mine.target_date === undefined) settleDate(entry.plan.target_date ?? "");
      onOk(saved);
      onCardUpdated(updated);
    } catch (err) {
      // A 403 with a `code` is another fence (the shared demo), not this card's ownership rule.
      const res = (err as { response?: { status?: number; data?: { code?: string } } } | null)?.response;
      if (res?.status === 403 && !res.data?.code) {
        setForbidden(true);
        setError(null);
        return;
      }
      const own = lastSaved.current[fail.kind];
      // A save sent meanwhile carried this very value and landed: it is saved, so nothing failed for the person.
      if (own && own.at > sentAt && own.value === writePart(entry.plan, fail.kind)) return;
      const next = { ...fail, sentAt, base: own && own.at > sentAt ? own.value : fail.base };
      // The text failing again on its own keeps the date the earlier combined save still owes.
      setError((e) => (e && fail.kind === "text" && fail.dateToo === undefined && withoutText(e, drafts.current.date, serverDate)
        ? { ...next, message: e.message, dateToo: e.dateToo } : next));
    } finally {
      inFlight.current.delete(entry);
    }
  };

  const settleText = (sent: string, saved: Plan) => {
    // A retry can run while the person is typing on: only a draft that was sent is dropped. The rest is rebased
    // on the text as stored (the server trims it), or our own save would read as someone else's change.
    if (drafts.current.next === null || drafts.current.next === sent) { setNextDraft(null); setNextBase(null); }
    else setNextBase(saved?.next_action ?? sent);
  };
  const settleDate = (sent: string) => {
    if (drafts.current.date === null || drafts.current.date === sent) { setDateDraft(null); setDateBase(null); }
    else setDateBase(sent);
  };
  const textSaved = (sent: string, saved: Plan) => { settleText(sent, saved); flash("Saved"); };
  const dateSaved = (sent: string) => { settleDate(sent); flash("Target date saved"); };

  const saveText = (text: string) => {
    if (text === serverNext) { setNextDraft(null); setNextBase(null); return; }
    void send({ next_action: text }, (saved) => textSaved(text, saved), textFailure(serverNext));
  };

  const saveDate = (value: string) => {
    if (value === serverDate) { setDateDraft(null); setDateBase(null); return; }
    void send({ target_date: value || null }, () => dateSaved(value), dateFailure(serverDate));
  };

  // Both at once, in one PUT: two in a row would each send the other's old value.
  const saveTextAndDate = (text: string, value: string) => {
    void send(
      { next_action: text, target_date: value || null },
      (saved) => { dateSaved(value); textSaved(text, saved); },
      { ...textFailure(serverNext), message: "Couldn't save. Your text and date are kept here.", dateToo: serverDate },
    );
  };

  const ownerName = (id: number | null) => {
    const found = members.find((u) => u.id === id);
    return found ? userDisplayName(found) : "Unassigned";
  };
  const ownerFailure = (choice: number | null, base: number | null): SaveError => ({
    kind: "owner", message: `Couldn't change owner to ${ownerName(choice)}, so it is back to ${ownerName(base)}.`, base, choice,
  });
  const releaseOwner = () => {
    ownerBusy.current = false;
    const queued = ownerQueued.current;
    ownerQueued.current = null;
    // Next tick: the success render has to land first, so the queued save reads the updated plan.
    if (queued) setTimeout(() => saveOwnerRef.current(queued.id), 0);
  };

  // One owner save at a time: a second change while a PUT is in flight waits for it and then saves the latest
  // choice, so two PUTs never race and land out of order.
  const saveOwner = (id: number | null) => {
    if (ownerBusy.current) { ownerQueued.current = { id }; return; }
    if (id === ownerId) return;
    ownerBusy.current = true;
    void send({ owner_id: id }, () => flash("Owner saved"), ownerFailure(id, ownerId)).finally(releaseOwner);
  };
  const saveOwnerRef = useRef(saveOwner);
  saveOwnerRef.current = saveOwner;

  // A retry never replays what was captured when the save failed. The PUT replaces the whole plan, and a
  // reconnect can fire before the live update arrives, so the card is read again first: the other two parts
  // come from that read, and a newer value in this field is left for Keep mine / Use theirs.
  const cardRef = useRef(card);
  cardRef.current = card;
  const retrying = useRef(false);
  const [retryBusy, setRetryBusy] = useState(false);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const retry = async () => {
    if (!error || retrying.current) return;
    const { kind, base, choice = null } = error;
    if (kind === "owner" && ownerBusy.current) return;
    const mine = () => (kind === "owner" ? choice : kind === "text" ? drafts.current.next : drafts.current.date);
    if (kind !== "owner" && mine() === null) { setError(withoutText(error, drafts.current.date, serverDate)); return; }
    retrying.current = true;
    setRetryBusy(true);
    if (kind === "owner") ownerBusy.current = true;
    try {
      let fresh = await getCard(board.id, card.id);
      // Another save can land while the read is in flight: an older read would send that part back. Read once
      // more, and if it is still behind, leave the error and its Retry.
      if (isStaleCard(fresh, cardRef.current)) fresh = await getCard(board.id, card.id);
      if (isStaleCard(fresh, cardRef.current)) return;
      const theirs = fresh.dimension_plans?.find((p) => p.field_id === def.id);
      const onRetryButton = document.activeElement === retryButtonRef.current;
      (onPlansRead ?? onCardUpdated)(fresh);
      const value = mine();
      if (kind !== "owner" && value === null) { setError(withoutText(error, drafts.current.date, theirs?.target_date ?? "")); return; }
      const now = planPart(theirs, kind);
      if (now !== base && now !== value) {
        // The notice takes the Retry line's place: focus moves to its field rather than to <body>.
        if (onRetryButton) (kind === "owner" ? ownerRef : kind === "text" ? nextActionRef : dateRef).current?.focus();
        return;
      }
      const latest = {
        owner_id: theirs?.owner?.id ?? null,
        next_action: theirs?.next_action ?? "",
        target_date: theirs?.target_date ?? null,
      };
      if (kind === "owner") {
        await send({ owner_id: choice }, () => flash("Owner saved"), ownerFailure(choice, now as number | null), latest);
      } else if (kind === "text") {
        const text = value as string;
        // A failed combined save retries its date too, unless the date has since changed on the server.
        const date = error.dateToo !== undefined && planPart(theirs, "date") === error.dateToo ? drafts.current.date : null;
        if (date === null || !isPlausibleDateInput(date)) {
          await send({ next_action: text }, (saved) => textSaved(text, saved), textFailure(now as string), latest);
        } else {
          await send(
            { next_action: text, target_date: date || null },
            (saved) => { dateSaved(date); textSaved(text, saved); },
            { ...error, base: now },
            latest,
          );
        }
      } else {
        const date = value as string;
        await send({ target_date: date || null }, () => dateSaved(date), dateFailure(now as string), latest);
      }
    } catch {
      // The card could not be read: the error and its Retry stay as they are.
    } finally {
      retrying.current = false;
      setRetryBusy(false);
      if (kind === "owner") releaseOwner();
    }
  };
  const retryRef = useRef(retry);
  retryRef.current = retry;

  // A failed save retries by itself when the connection comes back.
  useLayoutEffect(() => {
    if (!error) return;
    const onOnline = () => void retryRef.current();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [error]);

  // Someone saved the very value that failed: nothing is left to save. Dropping it (and the matching draft)
  // keeps a later change of theirs from reviving the Retry line, or a reconnect or blur from writing over it.
  useEffect(() => {
    if (!error) return;
    const mine = error.kind === "owner" ? error.choice : error.kind === "text" ? drafts.current.next : drafts.current.date;
    if (planPart(plan, error.kind) !== mine) return;
    // A failed combined save whose date is still unsaved keeps a Retry for it.
    setError(withoutText(error, drafts.current.date, plan?.target_date ?? ""));
    if (error.kind === "text") { setNextDraft(null); setNextBase(null); }
    if (error.kind === "date") { setDateDraft(null); setDateBase(null); }
  }, [plan, error]);

  const ownerConflict = error?.kind === "owner" && ownerId !== error.base && ownerId !== error.choice;
  // Once the field moved on the server, the Retry line is stale: a Keep mine / Use theirs notice replaces it.
  const errorSuperseded = error !== null && planPart(plan, error.kind) !== error.base;
  const dropError = (kind: SaveError["kind"]) => setError((e) => (e?.kind === kind ? withoutText(e, drafts.current.date, serverDate) : e));
  const ownerRef = useRef<HTMLButtonElement>(null);
  // The Retry line unmounts when a retry succeeds or a live update replaces it. If Retry had focus, focus moves
  // to the failed part's field rather than falling to <body>. Read during render, while the DOM still holds the
  // line (and its data-kind: `error` may already be null): a focus/blur flag would depend on whether the browser
  // fires blur on removal, which differs between browsers.
  const retryNode = retryButtonRef.current;
  const lostKind = (!error || errorSuperseded) && retryNode !== null && document.activeElement === retryNode
    ? retryNode.dataset.kind : undefined;
  useLayoutEffect(() => {
    if (!lostKind) return;
    const field = (lostKind === "owner" ? ownerRef : lostKind === "text" ? nextActionRef : dateRef).current;
    // A refused save (403) leaves the Owner picker disabled, which cannot take focus.
    if (field && !field.disabled) field.focus();
    else document.getElementById("card-dimensions-heading")?.focus();
  }, [lostKind]);
  const keepMyOwner = () => {
    const choice = error?.choice ?? null;
    dropError("owner");
    saveOwner(choice);
    ownerRef.current?.focus();
  };
  const takeTheirOwner = () => {
    dropError("owner");
    ownerRef.current?.focus();
  };

  const keepMine = () => {
    dropError("text");
    setNextBase(serverNext);
    saveText(nextDraft ?? "");
    nextActionRef.current?.focus();
  };
  const takeTheirs = () => {
    dropError("text");
    setNextDraft(null);
    setNextBase(null);
    nextActionRef.current?.focus();
  };

  const keepMyDate = () => {
    dropError("date");
    setDateBase(serverDate);
    saveDate(dateDraft ?? "");
    dateRef.current?.focus();
  };
  const takeTheirDate = () => {
    dropError("date");
    setDateDraft(null);
    setDateBase(null);
    dateRef.current?.focus();
  };

  // #3466, #3472: leaving without a blur (the sheet closing; the page hidden or unloaded, where unmount
  // effects do not run) saves the typed Next action and the picked date, as the card's due date does (#3363).
  // Only a whole date, never a draft held against a change elsewhere, and not one a blur has already sent.
  const flushRef = useRef<() => void>(() => {});
  flushRef.current = () => {
    if (!canEdit || forbidden) return;
    const text = !conflict && nextDraft !== null && nextDraft !== serverNext && !sending("text", nextDraft.trim())
      ? nextDraft : null;
    const date = !dateConflict && dateDraft !== null && dateDraft !== serverDate && isPlausibleDateInput(dateDraft)
      && !sending("date", dateDraft) ? dateDraft : null;
    if (text === null && date === null) return;
    // visibilitychange and pagehide can both fire before the next render renews this function.
    flushRef.current = () => {};
    if (text === null) saveDate(date as string);
    else if (date === null) saveText(text);
    else saveTextAndDate(text, date);
  };
  useEffect(() => {
    const stop = onPageHide(() => flushRef.current());
    return () => { stop(); flushRef.current(); };
  }, []);
  // Escape in the focused date input puts the saved date back and keeps the sheet open, as on the due date.
  useEscapeStack(() => {
    const input = dateRef.current;
    if (!input || document.activeElement !== input) return false;
    // flushSync: the blur that follows must see the saved date, or it saves the draft.
    flushSync(() => { setDateDraft(null); setDateBase(null); dropError("date"); });
    focusEnclosingDialog(input);
  }, NEXT_ACTION_ESCAPE_PRIORITY);

  // #3491: the check's own value. One save at a time; a pick made meanwhile waits, and only the latest is sent.
  const [pickedValue, setPickedValue] = useState<string | null>(null);
  const [valueStatus, setValueStatus] = useState("");
  const [valueError, setValueError] = useState<{ choice: string; base: string } | null>(null);
  const valueBusy = useRef(false);
  const valueQueued = useRef<string | null>(null);
  const liveValue = useRef(block.value);
  liveValue.current = block.value;
  const valueRef = useRef<HTMLButtonElement>(null);
  const valueRetryRef = useRef<HTMLButtonElement>(null);
  const valueStatusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (valueStatusTimer.current) clearTimeout(valueStatusTimer.current); }, []);
  const saveValue = async (value: string) => {
    if (forbidden) return;
    if (valueBusy.current) { valueQueued.current = value; setPickedValue(value); return; }
    setValueError(null);
    const base = liveValue.current;
    if (value === base) { setPickedValue(null); return; }
    valueBusy.current = true;
    setValueStatus("");
    setPickedValue(value);
    try {
      await onSaveValue(def.id, value);
      // Not left to the next render: with the sheet closed there is none, and a queued pick compares with this.
      liveValue.current = value;
      setValueStatus("Value saved");
      if (valueStatusTimer.current) clearTimeout(valueStatusTimer.current);
      valueStatusTimer.current = setTimeout(() => setValueStatus(""), 3000);
    } catch (err) {
      // A 403 with a `code` is another fence (the shared demo), not this card's ownership rule.
      const res = (err as { response?: { status?: number; data?: { code?: string } } } | null)?.response;
      if (res?.status === 403 && !res.data?.code) { valueQueued.current = null; setForbidden(true); setError(null); }
      else if (valueQueued.current === null) setValueError({ choice: value, base });
    } finally {
      valueBusy.current = false;
      const queued = valueQueued.current;
      valueQueued.current = null;
      if (queued === null) setPickedValue(null);
      // Next tick: this save's render has to land first, so the queued one compares with the value it left.
      else setTimeout(() => void saveValueRef.current(queued), 0);
    }
  };
  const saveValueRef = useRef(saveValue);
  saveValueRef.current = saveValue;
  // Someone changed the value after the failure: the Retry line is about a value that is no longer there.
  const valueErrorShown = valueError !== null && canEdit && !block.fromLane && !forbidden && block.value === valueError.base;
  useEffect(() => { if (valueError && block.value !== valueError.base) setValueError(null); }, [valueError, block.value]);
  useLayoutEffect(() => {
    if (!valueErrorShown || !valueError) return;
    const onOnline = () => void saveValueRef.current(valueError.choice);
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [valueErrorShown, valueError]);
  // As with the plan's Retry below: read during render, while the DOM still holds the line.
  const valueRetryNode = valueRetryRef.current;
  const lostValueRetry = !valueErrorShown && valueRetryNode !== null && document.activeElement === valueRetryNode;
  useLayoutEffect(() => {
    if (!lostValueRetry) return;
    if (valueRef.current && !valueRef.current.disabled) valueRef.current.focus();
    else document.getElementById("card-dimensions-heading")?.focus();
  }, [lostValueRetry]);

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
  const stateText = block.fromLane && laneName ? `Not applicable in ${laneName}` : checkStateLabel({ state, notSet: block.notSet }).replace(/^./, (c) => c.toUpperCase());
  // Read-only: the value only when it says more than the state chip beside it.
  const valueText = !canEdit && !block.fromLane && block.value.trim().toLowerCase() !== stateText.toLowerCase() ? block.value : "";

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
        <span data-testid={`dimension-chip-${def.id}`} className={`inline-flex items-center gap-1 rounded border px-1.5 py-px text-xs font-semibold leading-4 ${trackToneClass(state, block.notSet)}`}>
          <TrackIcon state={state} notSet={block.notSet} />
          {stateText}
        </span>
        {canEdit && !block.fromLane && (
          <SelectDropdown
            buttonRef={valueRef}
            phoneSheet
            size="xs"
            className="min-w-0 max-w-full"
            ariaLabel={`Value of ${def.name}`}
            sheetLabel={`Value of ${def.name}`}
            value={pickedValue ?? block.value}
            disabled={forbidden}
            onChange={(v) => void saveValue(v)}
            options={checkOptions(def, block.value).map(({ value, label, description }) => ({ value, label, description }))}
          />
        )}
        {valueText && <span className="min-w-0 break-words text-sm text-fg-secondary">{valueText}</span>}
      </div>

      <p role="status" className={valueStatus ? "mt-1 text-xs text-fg-secondary" : "sr-only"}>{valueStatus}</p>
      {forbidden && <p role="alert" className="mt-1 text-xs text-danger-on-tint">Only the card's creator or an admin can edit this. Your change was not saved.</p>}
      {valueErrorShown && (
        <p role="alert" className="mt-1 flex flex-wrap items-center gap-2 text-xs text-danger-on-tint">
          <span className="min-w-0 break-words">{`Couldn't change the value to ${valueError.choice || "Not set"}, so it is back to ${valueError.base || "Not set"}.`}</span>
          <button ref={valueRetryRef} type="button" onClick={() => void saveValue(valueError.choice)} className="rounded underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Retry</button>
        </p>
      )}
      {block.fromLane && (
        <p className="mt-1 text-xs text-fg-secondary">
          {`The ${laneName ?? "swimlane"} swimlane marks this not applicable, so its value can't be changed here. This card's own value, ${block.value ? block.value : "Not set"}, is kept and shows again if the card moves to another swimlane or the rule is removed.`}
        </p>
      )}

      {block.needsAttention && (
        <p className="mt-1 flex items-start gap-1 text-xs text-warning-on-tint">
          <WarningIcon size={12} className="mt-px" />
          <span>{attentionLine(plan)}</span>
        </p>
      )}

      {!open && <p className="mt-1 break-words text-xs text-fg-secondary">{collapsedSummary(block, userDateFormat)}</p>}

      {open && (
        <div id={bodyId} className="mt-2 flex flex-col gap-3">
          {canEdit ? (
            <>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1">
                <div className="flex flex-col gap-1 text-xs font-medium text-fg-secondary">
                  Owner
                  <SelectDropdown
                    buttonRef={ownerRef}
                    phoneSheet
                    className="w-full [&>button]:w-full"
                    ariaLabel="Owner"
                    value={ownerId === null ? "" : String(ownerId)}
                    disabled={forbidden}
                    onChange={(v) => saveOwner(v === "" ? null : Number(v))}
                    options={[{ value: "", label: "Unassigned" }, ...members.map((u) => ({ value: String(u.id), label: userDisplayName(u) }))]}
                  />
                </div>
                {!ownerConflict && remoteNote("owner")}
                {ownerConflict && !forbidden && (
                  <ConflictNotice
                    testId={`dimension-conflict-owner-${def.id}`}
                    who={changerName ?? "Someone"}
                    when={changedAgo(plan?.updated_at ?? "")}
                    theirs={plan?.owner ? userDisplayName(plan.owner) : "Unassigned"}
                    kept={`Your choice, ${ownerName(error?.choice ?? null)}, was not saved.`}
                    onKeepMine={keepMyOwner}
                    onTakeTheirs={takeTheirOwner}
                  />
                )}
                </div>
                <div className="flex flex-col gap-1">
                <label className="flex flex-col gap-1 text-xs font-medium text-fg-secondary">
                  Target date (optional)
                  <input
                    ref={dateRef}
                    type="date"
                    className={FIELD}
                    value={targetDate}
                    readOnly={forbidden}
                    onChange={(e) => {
                      if (dateDraft === null) setDateBase(serverDate);
                      setDateDraft(e.target.value);
                    }}
                    onBlur={(e) => {
                      // A half-entered date reads as "" with badInput set: not a request to clear the date.
                      if (e.target.validity?.badInput) { setDateDraft(null); setDateBase(null); return; }
                      if (!dateConflict) saveDate(e.target.value);
                    }}
                  />
                </label>
                {remoteNote("date")}
                {dateConflict && !forbidden && (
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
                  readOnly={forbidden}
                  aria-describedby={counter ? countId : undefined}
                  onChange={(e) => {
                    if (nextDraft === null) setNextBase(serverNext);
                    setNextDraft(e.target.value);
                  }}
                  // While the notice is up, leaving the field does not save: the choice is Keep mine or Use theirs.
                  onBlur={(e) => { if (!conflict) saveText(e.target.value); }}
                />
                {remoteNote("next")}
                {conflict && !forbidden && (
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
              {error && !errorSuperseded && (
                <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-danger-on-tint">
                  <span>{error.message}</span>
                  <button ref={retryButtonRef} data-kind={error.kind} type="button" aria-disabled={retryBusy || undefined} onClick={() => void retry()} className="rounded underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-40">{retryBusy ? "Retrying…" : "Retry"}</button>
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
 * The card sheet's "To finish" section (#2617): one block per check with its state, its
 * value (picked in the block's header, #3491), and the plan (owner, next action,
 * target date) saved on blur. Omitted when the board has no checks.
 */
export default function CardDimensionsSection({ board, card, canEdit, userDateFormat = "MM/DD/YYYY", onCardUpdated, onPlansRead, onSaveValue, onOpenHistory, refreshSignal }: Props) {
  const [activities, setActivities] = useState<CardActivity[]>([]);
  const [activitiesState, setActivitiesState] = useState<"loading" | "ready" | "error">("loading");
  const [showFolded, setShowFolded] = useState(false);
  // The loading line is announced once, on the first read; a re-read after a save stays quiet.
  const [loadedOnce, setLoadedOnce] = useState(false);

  const historyRetryRef = useRef<HTMLButtonElement>(null);
  const load = useCallback(() => {
    // The error line unmounts while the read runs, whatever started it (Retry, reconnect, a live change), so a
    // focused Retry hands focus to the heading first rather than to <body>.
    if (historyRetryRef.current && document.activeElement === historyRetryRef.current) {
      document.getElementById("card-dimensions-heading")?.focus();
    }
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

  // #3491: the order and the folded set are fixed when the section mounts for a card, so a value picked here never
  // moves or hides the block the person is in. New checks go last, and a folded check that opens again shows.
  const layout = useRef<{ cardId: number; ids: number[]; folded: Set<number> } | null>(null);
  if (layout.current?.cardId !== card.id) {
    layout.current = {
      cardId: card.id, ids: sorted.map((b) => b.def.id),
      folded: new Set(sorted.length >= FOLD_AT ? sorted.filter((b) => b.state !== "open").map((b) => b.def.id) : []),
    };
  }
  const { ids, folded: foldedIds } = layout.current!;
  for (const b of sorted) {
    if (!ids.includes(b.def.id)) ids.push(b.def.id);
    if (b.state === "open") foldedIds.delete(b.def.id);
  }

  if (sorted.length === 0) return null;
  const r = readiness(sorted);
  // A swimlane's not-applicable items have no picker, so values are mentioned only when one can be picked.
  const saveNote = sorted.some((b) => !b.fromLane)
    ? " Values save when you pick one; owner, date and next action save when you leave the field."
    : " Owner, date and next action save when you leave the field.";
  const ordered = ids.flatMap((id) => sorted.find((b) => b.def.id === id) ?? []);
  const folded = ordered.filter((b) => foldedIds.has(b.def.id));
  const shown = showFolded ? ordered : ordered.filter((b) => !foldedIds.has(b.def.id));
  const foldLabel = `Show ${folded.filter((b) => b.state === "done").length} done and ${folded.filter((b) => b.state === "not_applicable").length} not applicable`;

  return (
    <section data-fact-section="dimensions" aria-labelledby="card-dimensions-heading" className="flex flex-col gap-2" data-testid="card-dimensions">
      <div>
        <div className="flex items-center gap-2 min-w-0"><h3 id="card-dimensions-heading" tabIndex={-1} className="text-xs font-semibold uppercase tracking-wide text-fg-muted focus:outline-none">To finish</h3><HelpLink topic="checks" /></div>
        <p data-testid="card-dimensions-summary" className="text-sm text-fg-secondary">{sectionSummary(r)}</p>
        <p className="text-xs text-fg-muted">Every card on this board has this same list.{canEdit && saveNote}</p>
        {/* Its own line, so the History link's 44px phone target does not open a gap inside the sentence above. */}
        <p className="text-xs text-fg-muted">
          {"Plan edits are in "}
          {onOpenHistory ? (
            <button type="button" onClick={onOpenHistory} className="rounded text-info underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">History</button>
          ) : "History"}
          .
        </p>
      </div>
      {activitiesState === "loading" && !loadedOnce && <p className="sr-only" role="status">Loading the "To finish" section</p>}
      {activitiesState === "error" && (
        <p role="alert" className="flex items-center gap-2 text-xs text-danger-on-tint">
          <span data-testid="dimension-history-error-icon" className="inline-flex"><WarningIcon size={12} /></span>
          <span>The "To finish" section didn't load.</span>
          <button ref={historyRetryRef} type="button" onClick={load} className="rounded underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Retry</button>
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
            onPlansRead={onPlansRead}
            onSaveValue={onSaveValue}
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
