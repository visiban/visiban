import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MoveBlockedError } from "../../hooks/useBoard";
import { useToast } from "../../contexts/useToast";
import type { ToastInput } from "../../utils/toastQueue";
import { failureReason } from "../../utils/moveFailure";
import { canOverride, overrideHint, overrideLabel, type OverrideEligibility } from "../../utils/forceOverride";
import ModalWrapper from "../shared/ModalWrapper";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import OverrideReasonForm from "./OverrideReasonForm";
import { entryNextStep, entryRequirementCount, isHardLimit, limitNextStep, toastBody, type LimitRefusal, toastTitle, type UnmetFields } from "./moveBlockedMessages";
import { LimitMark } from "../Common/StatusIcons";

interface Props {
  error: MoveBlockedError;
  /** Who may force this refusal (utils/forceOverride). */
  eligibility: OverrideEligibility;
  /** The refused card, focused after the reason dialog's move succeeds. */
  cardId?: number | null;
  /** `reason` is set on the assignee basis, which the server requires it for. A
   *  resolved `{ ok: false }` keeps the dialog open. */
  onForce: (reason?: string) => void | Promise<unknown>;
  onDismiss: () => void;
  /** The board's field definitions, so an entry bound reads in its field's format (#2718). */
  fields?: UnmetFields;
  /** "Fill in and move" (#2571): opens EntryResolveDialog. Omitted for a viewer, who gets no action. */
  onFillIn?: () => void;
  /** "Fill in and move" saved the values, but another limit still refused the move (#2571). */
  valuesSaved?: boolean;
  /** EntryResolveDialog is open (#2571): a refusal arriving now is its retry's, shown in the dialog, so the
   *  phone summary sheet must not open over it. */
  held?: boolean;
}

/** Coalescing key: a later move replaces a stale refusal in place. */
export const MOVE_TOAST_KEY = "move";

/**
 * The move refusal as a `blocked` toast (frontend/CLAUDE.md § Move-blocked
 * toast for the content, § Toasts for placement and timing). Persists until
 * dismissed or replaced, announced assertively.
 */
function moveBlockedToast(error: MoveBlockedError, eligibility: OverrideEligibility, onForce: () => void | Promise<unknown>, fields?: UnmetFields, onFillIn?: () => void, valuesSaved = false): ToastInput {
  const entryHard = error.code === "entry_requirements_unmet" && error.mode === "hard";
  const hardBlocked = isHardLimit(error.code) || error.code === "permission_denied" || entryHard;
  // maintenance_mode has no override for anyone — a site admin never sees this
  // toast at all, since their own writes succeed — but it keeps the warning icon
  // (matching MaintenanceBanner's amber tone, not permission_denied's blocked icon):
  // per frontend/CLAUDE.md, the blocked icon marks the hard WIP blocks (column and, since
  // #1150, swimlane) and a Hard entry-requirements column (#1923), so the
  // no-override condition and the severity glyph are tracked separately.
  const noOverride = hardBlocked || error.code === "maintenance_mode" || error.code === "move_failed";
  const versionConflict = error.code === "version_conflict";
  const isLimit = "wip_limit" in error || "weight_limit" in error;
  // Other limits the same move tripped (#1150): the server names only the
  // strictest, so the second line names the rest from board state.
  const also = "also" in error ? error.also ?? [] : [];
  const alsoLine = also.length > 0 ? `Also: ${also.join(" ")}` : null;
  // An entry refusal says who can clear it (#3626). A limit refusal gets a next step naming
  // the column or swimlane it is on; permission_denied has no actionable hint beyond the body text.
  const hint = error.code === "entry_requirements_unmet"
    ? entryNextStep(error.mode, eligibility)
    : !versionConflict && isLimit
      ? limitNextStep(error as LimitRefusal, eligibility)
      : null;
  const overridable = !versionConflict && !noOverride;
  const actionLabel = overridable && canOverride(eligibility) ? overrideLabel(eligibility) : null;
  const overrideNote = overridable ? overrideHint(eligibility) : null;
  const title = toastTitle(error);
  const body = toastBody(error, fields);
  // The one toast that may carry two actions (#2571): "Fill in and move" leads,
  // for every role that can edit the card, Hard included.
  const fillLabel = error.code === "entry_requirements_unmet" && onFillIn ? "Fill in and move" : null;
  const savedLine = valuesSaved ? "Your values were saved." : null;
  return {
    key: MOVE_TOAST_KEY,
    variant: "blocked",
    hardGlyph: hardBlocked,
    title,
    message: body,
    details: (alsoLine || hint || overrideNote || savedLine) ? (
      <>
        {savedLine && <p className="mt-1 text-xs text-fg-tertiary">{savedLine}</p>}
        {alsoLine && <p className="mt-1 text-xs text-fg-tertiary">{alsoLine}</p>}
        {hint && <p className="mt-1.5 text-xs text-fg-tertiary">{hint}</p>}
        {overrideNote && <p className="mt-1.5 text-xs text-fg-tertiary">{overrideNote}</p>}
      </>
    ) : undefined,
    leadAction: fillLabel && onFillIn ? { label: fillLabel, onAction: onFillIn } : undefined,
    action: actionLabel
      ? { label: actionLabel, pendingLabel: "Moving anyway…", onAction: onForce }
      : undefined,
    // Everything the old role="alert" toast read out, as one sentence group.
    // An entry refusal's body is a "Needs: ..." list, which a screen reader would read as one long run: announce
    // the count and leave the list to the visible body (ux-design: the announcement carries no list).
    announceText: [
      error.code === "entry_requirements_unmet" ? `${title}. ${entryRequirementCount(error.unmet.length)} unmet.` : `${title}. ${body}`,
      savedLine,
      alsoLine,
      hint,
      overrideNote,
      fillLabel ? `${fillLabel} available.` : null,
      actionLabel ? `${actionLabel} available.` : null,
    ].filter(Boolean).join(" "),
    testId: "move-blocked-toast",
  };
}

/**
 * A move refused while the card detail sheet's Move popover, or the card
 * preview's Move form (#2571), is open came from that surface, which reports
 * it inline in its own `role="alert"` first (it stays open on failure). Its toast is then the visible mirror only: one live
 * announcement per action. Named explicitly: any other open `aria-modal`
 * surface has no inline alert for a move, so the toast must announce.
 */
function reportedByMovePopover(): boolean {
  return document.querySelector("[data-move-popover]") !== null;
}

/** An assignee override, and any override past entry requirements (owner Q2, #1923), needs a reason first. */
function needsReason(kind: OverrideEligibility["kind"], error: MoveBlockedError): boolean {
  return kind === "assignee" || error.code === "entry_requirements_unmet";
}

const notMoved = (err: unknown) => `Card could not be moved: ${failureReason(err)}.`;

/** Takes focus for the moved card only if it would otherwise be lost to `body`. True once the card is in the DOM. */
function focusMovedCard(cardId: number): boolean {
  const el = document.querySelector<HTMLElement>(`[data-card-id="${cardId}"]`);
  if (!el) return false;
  if (document.activeElement === document.body || !document.activeElement) el.focus();
  return true;
}

/**
 * Bridges the board's `moveError` into the shared toast region. Renders only
 * the assignee's reason dialog (a toast cannot hold a form); mount it while
 * there is an error, and it raises, replaces and finally removes the `move`
 * toast.
 */
export default function MoveBlockedToast({ error, eligibility, cardId, onForce, onDismiss, fields, onFillIn, valuesSaved = false, held = false }: Props) {
  const { notify, dismiss } = useToast();
  // Read when a refusal arrives, never a reason to re-raise it: board updates
  // hand down a fresh array, and re-notifying would re-announce the toast.
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const forceRef = useRef(onForce);
  forceRef.current = onForce;
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const fillRef = useRef(onFillIn);
  fillRef.current = onFillIn;
  const canFill = onFillIn !== undefined;
  // The refusal the reason dialog was opened for, so a newer refusal closes it.
  const [reasonFor, setReasonFor] = useState<MoveBlockedError | null>(null);
  const [busy, setBusy] = useState(false);
  // The card a forced move with a reason just moved. Focus goes back to it in a layout effect (focus rule 3,
  // #2608), in the commit that closes the dialog, while this toast stays mounted. A success usually clears the
  // error, so the host unmounts this component in the same batch and that state update is dropped (#2631): the
  // ref is set before it, outside render, so the unmount cleanup still knows which card to focus.
  const [restoreFor, setRestoreFor] = useState<number | null>(null);
  const restoreRef = useRef<number | null>(null);
  // Whether the unmount cleanup has already run: a host can drop this component while the force is in flight.
  const mountedRef = useRef(true);
  const [failure, setFailure] = useState("");
  // Phone (#2571, PhoneMove artboard): an entry refusal is never a toast. It opens a summary bottom sheet,
  // the first step of the same flow, which hands off to EntryResolveDialog or the reason dialog. The sheet
  // follows each new refusal, except one that arrives while the dialog is open (`held`): that is the
  // dialog's own retry, reported in place. Closing the dialog later does not bring the sheet back. Nor does
  // it open for a refusal an inline surface already reported (the card sheet's Move popover, the peek's
  // Move form): it would cover that report, and its replay would skip the surface's own success handling.
  // #3253: mounted only on a board page (BoardPage, ChildrenModeView), so the board scope (below 600px): at 600-639px
  // the board is the desktop grid, and a blocked drag there gets the desktop flow and centered placement.
  const isPhone = useIsPhoneViewport("board");
  const phoneEntry = isPhone && error.code === "entry_requirements_unmet";
  const heldRef = useRef(held);
  heldRef.current = held;
  const [sheetFor, setSheetFor] = useState<MoveBlockedError | null>(null);
  useEffect(() => {
    if (phoneEntry && !heldRef.current && !reportedByMovePopover()) setSheetFor(error);
  }, [error, phoneEntry]);
  const openReason = (e: MoveBlockedError) => { setFailure(""); setReasonFor(e); };
  // Canceling the reason from the phone sheet goes back to the sheet, its previous step.
  const closeReason = () => { setFailure(""); setReasonFor(null); if (phoneEntry && reasonFor === error) setSheetFor(error); };
  const submitReason = async (reason: string) => {
    // Read now: both can change, and this component can unmount, while it runs.
    const movedId = cardId;
    setBusy(true);
    setFailure("");
    try {
      const outcome = (await forceRef.current(reason)) as { ok: boolean; error?: unknown } | undefined;
      if (outcome?.ok === false) {
        setFailure(notMoved(outcome.error));
        return;
      }
      setReasonFor(null);
      if (movedId != null) {
        restoreRef.current = movedId;
        setRestoreFor(movedId);
        // Already unmounted, so no cleanup is left to run: make the attempt here.
        if (!mountedRef.current) queueMicrotask(() => focusMovedCard(movedId));
      }
    } catch (err) {
      setFailure(notMoved(err));
    } finally {
      setBusy(false);
    }
  };
  // Eligibility is a fresh object on every host render; key the toast on its content.
  const kind = eligibility.kind;
  const assigneeName = eligibility.kind === "other_member" ? eligibility.assigneeName : "";

  useEffect(() => {
    if (phoneEntry) { dismiss(MOVE_TOAST_KEY); return; }
    const e = (kind === "other_member" ? { kind, assigneeName } : { kind }) as OverrideEligibility;
    notify({
      ...moveBlockedToast(
        error, e, () => (needsReason(kind, error) ? openReason(error) : forceRef.current()), fieldsRef.current,
        // The toast leaves as the dialog opens (#2571): the region sits above
        // every modal (z-55), so a toast left up covers the phone bottom
        // sheet's Save and move. A plain dismiss, not onDismiss: the refused
        // move must stay pending for the dialog's retry. Focus then returns
        // to the card on close (the dialog's restoreFocusTo).
        canFill ? () => { dismiss(MOVE_TOAST_KEY); fillRef.current?.(); } : undefined, valuesSaved,
      ),
      announce: !reportedByMovePopover(),
      onDismiss: () => dismissRef.current(),
    });
  }, [error, kind, assigneeName, notify, dismiss, canFill, valuesSaved, phoneEntry]);

  useEffect(() => () => dismiss(MOVE_TOAST_KEY), [dismiss]);

  // The moved card can mount after the dialog closes (the board re-renders from the move's response), so when it is
  // not in the DOM yet, watch for it instead of polling per frame (focus rule 3). Disconnected on cleanup.
  useLayoutEffect(() => {
    if (restoreFor === null) return;
    const done = () => { restoreRef.current = null; setRestoreFor(null); };
    if (focusMovedCard(restoreFor)) { done(); return; }
    const observer = new MutationObserver(() => {
      if (focusMovedCard(restoreFor)) { observer.disconnect(); done(); }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [restoreFor]);
  // On unmount the closing dialog still holds focus, so wait a microtask for it to leave the DOM (focus falls to
  // body) before taking it for the moved card. Not requestAnimationFrame (focus rule 3).
  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const id = restoreRef.current;
      if (id !== null) queueMicrotask(() => focusMovedCard(id));
    };
  }, []);

  const column = "column_name" in error ? error.column_name : null;
  // The sheet shows the toast's own content, so the two never drift.
  const sheet = phoneEntry
    ? moveBlockedToast(error, eligibility, () => openReason(error), fields, onFillIn, valuesSaved)
    : null;
  const closeSheet = () => { setSheetFor(null); onDismiss(); };
  const cardNode = () => (cardId == null ? null : document.querySelector<HTMLElement>(`[data-card-id="${cardId}"]`));
  return (
    <>
    {sheet && (
      <ModalWrapper
        open={sheetFor === error && reasonFor === null}
        onClose={closeSheet}
        title={<><span aria-hidden="true" className={`mr-2 ${sheet.hardGlyph ? "text-danger" : "text-warning"}`}><LimitMark hard={!!sheet.hardGlyph} /></span>{sheet.title}</>}
        maxWidth="max-w-md"
        placement="bottom"
        restoreFocusTo={cardNode}
      >
        <div data-testid="move-blocked-sheet" className="flex flex-col gap-3">
          <div>
            <p className="text-sm text-fg-secondary">{sheet.message}</p>
            {sheet.details}
          </div>
          <div className="flex flex-col gap-2">
            {sheet.leadAction && (
              <button
                type="button"
                onClick={() => { setSheetFor(null); void sheet.leadAction?.onAction(); }}
                className="min-h-12 text-base font-medium bg-button-primary hover:bg-button-primary-hover text-on-primary px-3 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >{sheet.leadAction.label}</button>
            )}
            {sheet.action && (
              <button
                type="button"
                onClick={() => { setSheetFor(null); void sheet.action?.onAction(); }}
                className="min-h-12 text-base font-medium bg-surface border border-line-strong text-fg hover:bg-surface-hover px-3 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >{sheet.action.label}</button>
            )}
            <button
              type="button"
              onClick={closeSheet}
              className="min-h-11 text-base text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >Cancel</button>
          </div>
        </div>
      </ModalWrapper>
    )}
    <ModalWrapper
      open={reasonFor === error && needsReason(kind, error)}
      onClose={closeReason}
      dismissable={!busy}
      title={column ? `Move to ${column} anyway?` : "Move anyway?"}
      maxWidth="max-w-md"
      // Every step of the phone flow is a bottom sheet (PhoneMove artboard), the reason step included.
      placement={isPhone ? "bottom" : "center"}
    >
      {/* The override step lists every limit the one reason covers (#2571). */}
      <ul className="mb-3 list-disc pl-5 text-sm text-fg-secondary" data-testid="override-tripped-limits">
        <li>{toastBody(error, fields)}</li>
        {("also" in error ? error.also ?? [] : []).map((line) => <li key={line}>{line}</li>)}
      </ul>
      <p role="alert" className={failure ? "text-xs text-danger mb-2" : "sr-only"}>{failure}</p>
      <OverrideReasonForm busy={busy} onCancel={closeReason} onSubmit={(reason) => void submitReason(reason)} />
    </ModalWrapper>
    </>
  );
}
