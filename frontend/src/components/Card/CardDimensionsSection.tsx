import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import HelpLink from "../Common/HelpLink";
import { flushSync } from "react-dom";
import type { BoardFull, Card, CardActivity } from "../../types";
import { userDisplayName } from "../../types";
import { getCard, getCardActivities, patchDimensionPlan } from "../../api/cards";
import { todayInTimezone, formatDateStr, isPlausibleDateInput, onPageHide } from "../../utils/date";
import { focusEnclosingDialog } from "../../utils/focusEnclosingDialog";
import { instanceTimezone } from "../../utils/instanceTimezone";
import { isAssignableMember } from "../../utils/assignableMembers";
import { checkStateLabel } from "../../utils/stages";
import { checkOptions, trackToneClass } from "../../utils/dimensionChips";
import { isStaleCard } from "../../utils/cardVersion";
import { lateSaveFailureToast } from "../../utils/fieldSaveFailure";
import { useMountedRef } from "../../hooks/useMountedRef";
import { useToast } from "../../contexts/useToast";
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

/** The parts of a plan one save changes. The server keeps the others (#3479), so saves of different parts never undo each other. */
type PlanWrite = { owner_id?: number | null; next_action?: string; target_date?: string | null };
type Part = "owner" | "text" | "date";
const PARTS: readonly Part[] = ["owner", "text", "date"];
const PART_NAMES: Readonly<Record<Part, string>> = { owner: "owner", text: "next action", date: "target date" };

/** A failed save of one part. Each part keeps its own, so a second failure never hides the first (#3483). */
interface SaveError {
  /** The server's value of this part when the failed save was sent: a different one now is someone else's change. */
  base: string | number | null;
  /** Order of the failed send, so an earlier save that lands afterwards updates this error instead of clearing it. */
  sentAt: number;
  /** The owner the failed change picked, their name and the message. Text and date retry the field's current draft instead. */
  choice?: number | null;
  name?: string;
  message?: string;
}
type SaveErrors = Partial<Record<Part, SaveError>>;

type Plan = NonNullable<Card["dimension_plans"]>[number] | null | undefined;

const partsOf = (w: PlanWrite): Part[] =>
  PARTS.filter((part) => (part === "owner" ? w.owner_id : part === "text" ? w.next_action : w.target_date) !== undefined);
/** A sent part as the server stores it (it trims the text), so it can be compared with what comes back. */
const writePart = (w: PlanWrite, part: Part) =>
  part === "owner" ? w.owner_id ?? null : part === "text" ? (w.next_action ?? "").trim() : w.target_date ?? "";
const planPart = (p: Plan, part: Part) =>
  part === "owner" ? p?.owner?.id ?? null : part === "text" ? p?.next_action ?? "" : p?.target_date ?? "";

/** What failed, in one line: one Retry sends every part it names. */
const errorText = (errors: SaveErrors, shown: readonly Part[]) => {
  const kept = shown.includes("text") ? (shown.includes("date") ? "text and date are" : "text is") : shown.includes("date") ? "date is" : null;
  return [shown.includes("owner") ? errors.owner?.message : null, kept && `Couldn't save. Your ${kept} kept here.`].filter(Boolean).join(" ");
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
  const [errors, setErrors] = useState<SaveErrors>({});
  // #3089: the server refused this person (403). Permanent, so no Retry and no reconnect retry; drafts stay on screen.
  const [forbidden, setForbidden] = useState(false);
  const mounted = useMountedRef();
  const { notify } = useToast();
  const statusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const ownerBusy = useRef(false);
  const ownerQueued = useRef<{ id: number | null } | null>(null);
  /** How many owner saves were sent. */
  const ownerSends = useRef(0);
  // The server's Next action / Target date when the current draft began. When the plan changes under a draft,
  // the concurrent-edit notice asks Keep mine / Use theirs; the draft is never overwritten.
  const [nextBase, setNextBase] = useState<string | null>(null);
  const [dateBase, setDateBase] = useState<string | null>(null);
  const [remoteNotes, setRemoteNotes] = useState<ReadonlySet<RemoteField>>(new Set());
  const remoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Plan versions this sheet saved itself, so its own saves never read as someone else's change.
  const ownStamps = useRef(new Set<string>());
  // Saves on their way, oldest first. The socket echo of a save can land before its response, with a stamp not
  // known yet.
  const inFlight = useRef(new Set<PlanWrite>());
  useEffect(() => () => {
    if (statusTimer.current) clearTimeout(statusTimer.current);
    if (remoteTimer.current) clearTimeout(remoteTimer.current);
  }, []);

  const ownerId = plan?.owner?.id ?? null;
  const nextAction = nextDraft ?? plan?.next_action ?? "";
  const targetDate = dateDraft ?? plan?.target_date ?? "";
  const nextActionRef = useRef<HTMLTextAreaElement>(null);
  const sending = (part: Part, value: string | number | null) =>
    [...inFlight.current].some((w) => partsOf(w).includes(part) && writePart(w, part) === value);
  /** The value a save of this part still on its way will leave, or undefined when there is none. */
  const onItsWay = (part: Part) => {
    const last = [...inFlight.current].filter((w) => partsOf(w).includes(part)).pop();
    return last && writePart(last, part);
  };
  const serverNext = plan?.next_action ?? "";
  // A pending save of this same part explains a server value equal to what it sent.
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
    // A part this sheet is sending at that very value is its own echo, not someone else's change.
    const theirs = (part: Part) => planPart(before, part) !== planPart(plan, part) && !sending(part, planPart(plan, part));
    const changed = new Set<RemoteField>();
    if (theirs("owner")) changed.add("owner");
    if (theirs("text") && drafts.current.next === null) changed.add("next");
    if (theirs("date") && drafts.current.date === null) changed.add("date");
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

  // The last value this sheet saved per part, with when it was sent and when it landed: an overlapping earlier
  // save of our own moves the part on the server, and that must not read as someone else's change and hide a
  // later failure.
  const saveClock = useRef(0);
  const lastSaved = useRef<Partial<Record<Part, { value: string | number | null; sentAt: number; at: number }>>>({});
  const dropErrors = (...parts: Part[]) => setErrors((was) => {
    if (!parts.some((part) => was[part])) return was;
    const next = { ...was };
    for (const part of parts) delete next[part];
    return next;
  });

  /** Sends one save. `from` is the plan its failure is measured against. Resolves to whether it was saved. */
  const send = async (write: PlanWrite, onOk: (saved: Plan) => void, from: Plan = plan): Promise<boolean> => {
    if (forbidden) return false;
    const parts = partsOf(write);
    inFlight.current.add(write);
    if (parts.includes("owner")) ownerSends.current += 1;
    const sentAt = ++saveClock.current;
    try {
      const updated = await patchDimensionPlan(board.id, card.id, def.id, write);
      const saved = updated.dimension_plans?.find((p) => p.field_id === def.id);
      const stamp = saved?.updated_at;
      if (stamp) ownStamps.current.add(stamp);
      const at = ++saveClock.current;
      for (const part of parts) lastSaved.current[part] = { value: writePart(write, part), sentAt, at };
      const held = { owner: null, text: drafts.current.next?.trim() ?? null, date: drafts.current.date };
      // Only these parts' errors: a failed owner change must not vanish because the date saved. Nor does an
      // earlier save clear the failure of a later one, or of a newer draft; it only moves what that failure
      // compares against.
      setErrors((was) => {
        const next = { ...was };
        for (const part of parts) {
          const e = next[part];
          const value = writePart(write, part);
          if (!e) continue;
          if (e.sentAt > sentAt || (held[part] !== null && held[part] !== value)) next[part] = { ...e, base: value };
          else delete next[part];
        }
        return next;
      });
      onOk(saved);
      onCardUpdated(updated);
      return true;
    } catch (err) {
      // A newer save of this part landed meanwhile, or one of this very value: nothing failed for the person.
      const landed = (part: Part) => {
        const own = lastSaved.current[part];
        return own !== undefined && own.at > sentAt ? own : null;
      };
      const settled = (part: Part) => {
        const own = landed(part);
        return own !== null && (own.sentAt > sentAt || own.value === writePart(write, part));
      };
      // The card closed before the answer, and the line that would say it went too (#3508). A newer save of the part
      // that is still on its way has the last word on it.
      if (!mounted.current) {
        const newest = (part: Part) => [...inFlight.current].filter((w) => partsOf(w).includes(part)).pop() === write;
        const lost = parts.filter((part) => newest(part) && !settled(part)).map((part) => PART_NAMES[part]);
        if (lost.length > 0) notify(lateSaveFailureToast(card, `${def.name} ${lost.join(" and ")}`, err));
        return false;
      }
      // A 403 with a `code` is another fence (the shared demo), not this card's ownership rule.
      const res = (err as { response?: { status?: number; data?: { code?: string } } } | null)?.response;
      if (res?.status === 403 && !res.data?.code) {
        setForbidden(true);
        setErrors({});
        return false;
      }
      const failed: SaveErrors = {};
      for (const part of parts) {
        if (settled(part)) continue;
        const own = landed(part);
        const base = own ? own.value : planPart(from, part);
        failed[part] = part !== "owner" ? { base, sentAt } : {
          base, sentAt, choice: write.owner_id, name: ownerName(write.owner_id ?? null),
          message: `Couldn't change owner to ${ownerName(write.owner_id ?? null)}, so it is back to ${ownerName(base as number | null)}.`,
        };
      }
      setErrors((was) => {
        const next = { ...was };
        for (const part of partsOf(write)) if (failed[part] && (was[part]?.sentAt ?? 0) < sentAt) next[part] = failed[part];
        return next;
      });
      return false;
    } finally {
      inFlight.current.delete(write);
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
  /** The typed text, the picked date, or both in one request. `null` leaves that part out. */
  const sendDrafts = (text: string | null, date: string | null, from?: Plan) => send(
    { ...(text !== null && { next_action: text }), ...(date !== null && { target_date: date || null }) },
    (saved) => { if (date !== null) dateSaved(date); if (text !== null) textSaved(text, saved); },
    from,
  );

  // Leaving a field compares its draft with what the server will hold: the value on its way, else the server's.
  // Compared with the server's alone, typing the saved value back while another is on its way sent nothing, and
  // that other one won (#3484).
  const saveText = (text: string) => {
    const pending = onItsWay("text");
    if (text.trim() !== (pending ?? serverNext)) { void sendDrafts(text, null); return; }
    // A value on its way settles its own draft, or keeps it if the save fails.
    if (pending === undefined) { setNextDraft(null); setNextBase(null); dropErrors("text"); }
  };
  const saveDate = (value: string) => {
    const pending = onItsWay("date");
    if (value !== (pending ?? serverDate)) { void sendDrafts(null, value); return; }
    if (pending === undefined) { setDateDraft(null); setDateBase(null); dropErrors("date"); }
  };

  const ownerName = (id: number | null) => {
    if (id === null) return "Unassigned";
    const found = members.find((u) => u.id === id);
    // Someone who left the board since they were picked is still named by the failure that remembers them.
    return found ? userDisplayName(found) : (errors.owner?.choice === id && errors.owner.name) || "that person";
  };
  /** `saved`: the owner the finished save left, which the props may not show yet (or ever, once the card closed), or undefined if it failed. */
  const releaseOwner = (saved?: number | null) => {
    ownerBusy.current = false;
    // Next tick: the success render has to land first, so the queued save reads the updated plan. The choice stays
    // queued until then: an unloading page may run no more timers, and flushOwner still has to find it.
    if (ownerQueued.current) setTimeout(() => {
      const queued = ownerQueued.current;
      ownerQueued.current = null;
      if (queued) saveOwnerRef.current(queued.id, saved);
    }, 0);
  };

  // One owner save at a time: a second change while a save is in flight waits for it and then saves the latest
  // choice, so two saves never race and land out of order. A choice still on its way is what the server will hold:
  // one sent on page hide (below) can outlast the save it waited for.
  // `current`: the owner the server holds, or undefined when a failed save leaves that open (its reply may be all that
  // was lost).
  const saveOwner = (id: number | null, current: number | null | undefined) => {
    if (ownerBusy.current) { ownerQueued.current = { id }; return; }
    ownerQueued.current = null;
    const pending = onItsWay("owner");
    if (id === (pending === undefined ? current : pending)) { if (pending === undefined) dropErrors("owner"); return; }
    ownerBusy.current = true;
    void send({ owner_id: id }, () => flash("Owner saved")).then((ok) => releaseOwner(ok ? id : undefined));
  };
  const saveOwnerRef = useRef(saveOwner);
  saveOwnerRef.current = saveOwner;
  /** Sends a choice that is waiting its turn now: a page being left may not come back to send it (#3509). */
  const flushOwner = () => {
    const queued = ownerQueued.current;
    ownerQueued.current = null;
    // Not compared with the saved owner: a save that failed as the page unloads may still have reached the server.
    if (queued && queued.id !== onItsWay("owner")) void send({ owner_id: queued.id }, () => flash("Owner saved"));
  };

  // A retry never replays what was captured when the save failed: a reconnect can fire before the live update
  // arrives, so the card is read again first, and a newer value in a failed part is left for Keep mine / Use theirs.
  const cardRef = useRef(card);
  cardRef.current = card;
  const retrying = useRef(false);
  const [retryBusy, setRetryBusy] = useState(false);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const fieldOf = (part: Part) => (part === "owner" ? ownerRef : part === "text" ? nextActionRef : dateRef).current;
  const retry = async () => {
    if (retrying.current) return;
    const mine = (part: Part) => (part === "owner" ? errors.owner?.choice ?? null : part === "text" ? drafts.current.next : drafts.current.date);
    // No draft left to send: the failure is moot.
    const moot = (["text", "date"] as const).filter((part) => errors[part] && mine(part) === null);
    if (moot.length > 0) dropErrors(...moot);
    const failed = PARTS.filter((part) => errors[part] && !(part === "owner" ? ownerBusy.current : mine(part) === null));
    if (failed.length === 0) return;
    const withOwner = failed.includes("owner");
    const ownerSaves = ownerSends.current;
    retrying.current = true;
    setRetryBusy(true);
    if (withOwner) ownerBusy.current = true;
    let savedOwner: number | null | undefined;
    try {
      let fresh = await getCard(board.id, card.id);
      // Another save can land while the read is in flight: an older read would raise a false notice. Read once
      // more, and if it is still behind, leave the error and its Retry.
      if (isStaleCard(fresh, cardRef.current)) fresh = await getCard(board.id, card.id);
      if (isStaleCard(fresh, cardRef.current)) return;
      const theirs = fresh.dimension_plans?.find((p) => p.field_id === def.id);
      const onRetryButton = document.activeElement === retryButtonRef.current;
      (onPlansRead ?? onCardUpdated)(fresh);
      const overtaken = failed.filter((part) => {
        const now = planPart(theirs, part);
        return now !== errors[part]?.base && now !== mine(part);
      });
      // A newer owner choice sent on page hide during the read replaces the failed one.
      const due = failed.filter((part) => !overtaken.includes(part) && (part === "owner" ? ownerSends.current === ownerSaves : mine(part) !== null));
      // The notice takes the Retry line's place: focus moves to its field rather than to <body>.
      if (due.length === 0 && overtaken.length > 0 && onRetryButton) fieldOf(overtaken[0])?.focus();
      const saves: Promise<unknown>[] = [];
      if (due.includes("owner")) {
        const id = errors.owner?.choice ?? null;
        // On its own: a refused owner must not refuse the text and date with it (#3505).
        saves.push(send({ owner_id: id }, () => flash("Owner saved"), theirs).then((ok) => { if (ok) savedOwner = id; }));
      }
      const text = due.includes("text") ? drafts.current.next : null;
      // A reconnect can fire while a year is being typed: that date waits for its own blur.
      const typing = document.activeElement === dateRef.current && !isPlausibleDateInput(drafts.current.date ?? "");
      const date = due.includes("date") && !typing ? drafts.current.date : null;
      if (text !== null || date !== null) saves.push(sendDrafts(text, date, theirs));
      await Promise.all(saves);
    } catch {
      // The card could not be read: the error and its Retry stay as they are.
    } finally {
      retrying.current = false;
      setRetryBusy(false);
      if (withOwner) releaseOwner(savedOwner);
    }
  };
  const retryRef = useRef(retry);
  retryRef.current = retry;

  const failing = PARTS.some((part) => errors[part]);
  // A failed save retries by itself when the connection comes back.
  useLayoutEffect(() => {
    if (!failing) return;
    const onOnline = () => void retryRef.current();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [failing]);

  // Someone saved the very value that failed: nothing is left to save. Dropping it (and the matching draft)
  // keeps a later change of theirs from reviving the Retry line, or a reconnect or blur from writing over it.
  useEffect(() => {
    const mine = { owner: errors.owner?.choice, text: drafts.current.next?.trim(), date: drafts.current.date };
    // Not while another value of that part is on its way: once it lands, the failed one is no longer saved.
    const saved = PARTS.filter((part) => onItsWay(part) === undefined && errors[part] && planPart(plan, part) === mine[part]);
    if (saved.length === 0) return;
    dropErrors(...saved);
    if (saved.includes("text")) { setNextDraft(null); setNextBase(null); }
    if (saved.includes("date")) { setDateDraft(null); setDateBase(null); }
  }, [plan, errors]);

  const ownerConflict = errors.owner !== undefined && ownerId !== errors.owner.base && ownerId !== errors.owner.choice;
  // Once a part moved on the server, its Retry is stale: a Keep mine / Use theirs notice replaces it.
  const shownErrors = PARTS.filter((part) => errors[part] && planPart(plan, part) === errors[part]?.base);
  const ownerRef = useRef<HTMLButtonElement>(null);
  // The Retry line unmounts when a retry succeeds or a live update replaces it. If Retry had focus, focus moves
  // to the failed part's field rather than falling to <body>. Read during render, while the DOM still holds the
  // line (and its data-part: the error may already be gone): a focus/blur flag would depend on whether the browser
  // fires blur on removal, which differs between browsers.
  const retryNode = retryButtonRef.current;
  const lostPart = shownErrors.length === 0 && retryNode !== null && document.activeElement === retryNode
    ? retryNode.dataset.part as Part | undefined : undefined;
  useLayoutEffect(() => {
    if (!lostPart) return;
    const field = (lostPart === "owner" ? ownerRef : lostPart === "text" ? nextActionRef : dateRef).current;
    // A refused save (403) leaves the Owner picker disabled, which cannot take focus.
    if (field && !field.disabled) field.focus();
    else document.getElementById("card-dimensions-heading")?.focus();
  }, [lostPart]);
  const keepMyOwner = () => {
    const choice = errors.owner?.choice ?? null;
    dropErrors("owner");
    saveOwner(choice, ownerId);
    ownerRef.current?.focus();
  };
  const takeTheirOwner = () => {
    dropErrors("owner");
    ownerRef.current?.focus();
  };

  const keepMine = () => {
    dropErrors("text");
    setNextBase(serverNext);
    // Sent even if this value is on its way: theirs may have landed after it.
    void sendDrafts(nextDraft ?? "", null);
    nextActionRef.current?.focus();
  };
  const takeTheirs = () => {
    dropErrors("text");
    setNextDraft(null);
    setNextBase(null);
    nextActionRef.current?.focus();
  };

  const keepMyDate = () => {
    dropErrors("date");
    setDateBase(serverDate);
    void sendDrafts(null, dateDraft ?? "");
    dateRef.current?.focus();
  };
  const takeTheirDate = () => {
    dropErrors("date");
    setDateDraft(null);
    setDateBase(null);
    dateRef.current?.focus();
  };

  // #3466, #3472: leaving without a blur (the sheet closing; the page hidden or unloaded, where unmount
  // effects do not run) saves the typed Next action and the picked date, as the card's due date does (#3363).
  // Only a whole date, never a draft held against a change elsewhere, and not one a blur has already sent.
  // An owner or value waiting for an earlier save goes out too (#3509).
  const flushRef = useRef<() => void>(() => {});
  flushRef.current = () => {
    if (!canEdit || forbidden) return;
    flushOwner();
    flushValue();
    const text = !conflict && nextDraft !== null && nextDraft.trim() !== (onItsWay("text") ?? serverNext) ? nextDraft : null;
    const date = !dateConflict && dateDraft !== null && isPlausibleDateInput(dateDraft)
      && dateDraft !== (onItsWay("date") ?? serverDate) ? dateDraft : null;
    if (text === null && date === null) return;
    // visibilitychange and pagehide can both fire before the next render renews this function.
    flushRef.current = () => {};
    void sendDrafts(text, date);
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
    flushSync(() => { setDateDraft(null); setDateBase(null); dropErrors("date"); });
    focusEnclosingDialog(input);
  }, NEXT_ACTION_ESCAPE_PRIORITY);

  // #3491: the check's own value. One save at a time; a pick made meanwhile waits, and only the latest is sent.
  const [pickedValue, setPickedValue] = useState<string | null>(null);
  const [valueStatus, setValueStatus] = useState("");
  const [valueError, setValueError] = useState<{ choice: string; base: string } | null>(null);
  // Picks on their way, oldest first: more than one only when the page was left with a pick waiting (#3509).
  const valuesSent = useRef<{ value: string }[]>([]);
  const newestPick = useRef<{ value: string } | null>(null);
  const valueQueued = useRef<string | null>(null);
  /** The latest pick, when its save failed, and the value the server holds without it. */
  const valueFailed = useRef<string | null>(null);
  const valueBase = useRef(block.value);
  const liveValue = useRef(block.value);
  liveValue.current = block.value;
  const valueRef = useRef<HTMLButtonElement>(null);
  const valueRetryRef = useRef<HTMLButtonElement>(null);
  const valueStatusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (valueStatusTimer.current) clearTimeout(valueStatusTimer.current); }, []);
  /** `force`: send it even while another pick is on its way, and even if it is the saved value as far as is known. */
  const saveValue = async (value: string, force = false) => {
    if (forbidden) return;
    const sent = valuesSent.current;
    if (sent.length > 0 && !force) { valueQueued.current = value; setPickedValue(value); return; }
    setValueError(null);
    valueFailed.current = null;
    if (sent.length === 0) valueBase.current = liveValue.current;
    valueQueued.current = null;
    if (value === (sent.at(-1)?.value ?? (force ? undefined : liveValue.current))) { if (sent.length === 0) setPickedValue(null); return; }
    const mine = { value };
    sent.push(mine);
    newestPick.current = mine;
    setValueStatus("");
    setPickedValue(value);
    let landed = false;
    try {
      await onSaveValue(def.id, value);
      // Not left to the next render: with the sheet closed there is none, and a queued pick compares with this.
      liveValue.current = value;
      valueBase.current = value;
      landed = true;
      if (newestPick.current === mine) {
        setValueStatus("Value saved");
        if (valueStatusTimer.current) clearTimeout(valueStatusTimer.current);
        valueStatusTimer.current = setTimeout(() => setValueStatus(""), 3000);
      }
    } catch (err) {
      // A 403 with a `code` is another fence (the shared demo), not this card's ownership rule.
      const res = (err as { response?: { status?: number; data?: { code?: string } } } | null)?.response;
      if (res?.status === 403 && !res.data?.code) { valueQueued.current = null; setForbidden(true); setErrors({}); }
      else if (newestPick.current === mine) valueFailed.current = value;
    } finally {
      sent.splice(sent.indexOf(mine), 1);
      // The last one out settles it: a failure is measured against what the others left.
      if (sent.length === 0) {
        if (valueQueued.current === null) {
          setPickedValue(null);
          if (valueFailed.current !== null && valueFailed.current !== valueBase.current) setValueError({ choice: valueFailed.current, base: valueBase.current });
        } else {
          // Next tick: this save's render has to land first, so the queued one compares with the value it left. It
          // stays queued until then, as an owner does, and is sent whatever it is after a save that failed: that one
          // may have reached the server.
          setTimeout(() => { if (valueQueued.current !== null) void saveValueRef.current(valueQueued.current, !landed); }, 0);
        }
      }
    }
  };
  /** Sends a pick that is waiting its turn now, as flushOwner does. */
  const flushValue = () => {
    if (valueQueued.current !== null) void saveValue(valueQueued.current, true);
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
            className="flex max-w-full min-h-6 items-center gap-1 rounded text-left max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className={`h-3.5 w-3.5 shrink-0 text-fg-faint transition-transform ${open ? "" : "-rotate-90"}`}>
              <path fillRule="evenodd" d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z" clipRule="evenodd" />
            </svg>
            <span className="min-w-0 break-words">{def.name}</span>
          </button>
        </h4>
        <span data-testid={`dimension-chip-${def.id}`} className={`inline-flex max-w-full items-center gap-1 [overflow-wrap:anywhere] rounded border px-1.5 py-px text-xs font-semibold leading-4 ${trackToneClass(state, block.notSet)}`}>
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
      <p role="alert" className={forbidden ? "mt-1 text-xs text-danger-on-tint" : "sr-only"}>{forbidden ? <>Only the card's creator or an admin can edit this. Your change was not saved.</> : null}</p>
      <p role="alert" className={valueErrorShown ? "mt-1 flex flex-wrap items-center gap-2 text-xs text-danger-on-tint" : "sr-only"}>
        {valueErrorShown ? (
          <>
            <span className="min-w-0 break-words">{`Couldn't change the value to ${valueError.choice || "Not set"}, so it is back to ${valueError.base || "Not set"}.`}</span>
            <button ref={valueRetryRef} type="button" onClick={() => void saveValue(valueError.choice)} className="rounded underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Retry</button>
          </>
        ) : null}
      </p>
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
                    onChange={(v) => saveOwner(v === "" ? null : Number(v), ownerId)}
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
                    kept={`Your choice, ${ownerName(errors.owner?.choice ?? null)}, was not saved.`}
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
                      if (!dateConflict && dateDraft !== null) saveDate(e.target.value);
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
                  onBlur={(e) => { if (!conflict && nextDraft !== null) saveText(e.target.value); }}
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
              <p role="alert" className={(shownErrors.length > 0) ? "flex flex-wrap items-center gap-2 text-xs text-danger-on-tint" : "sr-only"}>
                {(shownErrors.length > 0) ? (
                  <>
                    <span>{errorText(errors, shownErrors)}</span>
                    <button ref={retryButtonRef} data-part={shownErrors[0]} type="button" aria-disabled={retryBusy || undefined} onClick={() => void retry()} className="rounded underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis aria-disabled:opacity-40">{retryBusy ? "Retrying…" : "Retry"}</button>
                  </>
                ) : null}
              </p>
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
      <p role="alert" className={(activitiesState === "error") ? "flex items-center gap-2 text-xs text-danger-on-tint" : "sr-only"}>
        {(activitiesState === "error") ? (
          <>
            <span data-testid="dimension-history-error-icon" className="inline-flex"><WarningIcon size={12} /></span>
            <span>The "To finish" section didn't load.</span>
            <button ref={historyRetryRef} type="button" onClick={load} className="rounded underline max-sm:min-h-11 focus:outline-none focus:ring-2 focus:ring-primary-emphasis">Retry</button>
          </>
        ) : null}
      </p>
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
