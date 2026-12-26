import { useEffect, useId, useRef, useState } from "react";
import { BlockedFilledIcon } from "../Common/StatusIcons";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useToast } from "../../contexts/useToast";
import { useMountedRef } from "../../hooks/useMountedRef";
import { lateSaveFailureToast } from "../../utils/fieldSaveFailure";
import { blockCard, getCardBlocks, setBlockCategory, setBlockUntil, unblockCard } from "../../api/cards";
import type { BlockCategory, Card, CardBlock } from "../../types";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";
import { blockCategoryName } from "../../utils/cardTimelineLabels";
import { blockedElapsedMs, formatBlockedDuration } from "../../utils/blockedState";
import { formatDateStr, formatDateTimeUser, type UserDatePrefs } from "../../utils/date";
import { isWaiting, waitEnded, waitingDay, waitingDaysLeft, waitingRange, waitingToday } from "../../utils/cardWaiting";
import WaitingUntilField from "./WaitingUntilField";

/** Matches `CardBlock.reason` / `resolution` max_length on the server. */
export const BLOCK_TEXT_MAX = 500;

const REASON_HELPER = "Say what the card is waiting on, so blocked time can be grouped by reason.";
const REASON_REQUIRED = "Enter a reason to block this card.";
const RESOLUTION_HELPER = "Optional. How the block was resolved.";
const DATE_REASON_HELPER = "Say why the date changes. It is kept in the card's activity.";
const DATE_REQUIRED = "Enter a date to save.";
const DATE_REASON_REQUIRED = "Enter a reason for changing the date.";

const ERROR_COPY: Record<string, string> = {
  card_already_blocked: "This card is already blocked. Close the form to see the current block.",
  card_not_blocked: "This card is no longer blocked.",
};

/** Whether the server refused the "Waiting until" date itself (#1842), so the message belongs to that field. */
const isDateRefusal = (err: unknown): boolean =>
  Array.isArray((err as { response?: { data?: { until?: unknown } } })?.response?.data?.until);

/** The server's message for a failed block/unblock, or a generic fallback. */
function errorCopy(err: unknown, fallback: string): string {
  const data = (err as { response?: { data?: Record<string, unknown> } })?.response?.data;
  if (!data) return fallback;
  if (typeof data.code === "string" && ERROR_COPY[data.code]) return ERROR_COPY[data.code];
  for (const key of ["reason", "resolution"] as const) {
    const msgs = data[key];
    if (Array.isArray(msgs) && typeof msgs[0] === "string") return msgs[0];
  }
  return typeof data.detail === "string" ? data.detail : fallback;
}

/** #3020: the category choices; "uncategorized" stands for null, which the menu cannot hold as a value. */
type CategoryChoice = BlockCategory | "uncategorized";
const toCategory = (choice: CategoryChoice | null): BlockCategory | null => (choice === "uncategorized" ? null : choice);
const CATEGORY_OPTIONS: { value: CategoryChoice; label: string; description?: string }[] = [
  { value: "uncategorized", label: "Uncategorized" },
  { value: "internal", label: "Internal", description: "Waiting on your team or another team in your organization." },
  { value: "external", label: "External", description: "Waiting on someone outside, such as a customer. Analytics can leave it out." },
];

const BANNER_ACTION = "max-sm:min-h-11 px-3 py-1.5 text-sm rounded text-fg-secondary hover:text-fg hover:bg-surface-active transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis";

export type BlockFormMode = "block" | "unblock" | "change-date" | null;

/** What each inline form says. Block and Change date require their text; a resolution is optional. */
const FORM_COPY = {
  block: { testId: "card-block-form", heading: "Block card", label: "Reason", helper: REASON_HELPER, required: REASON_REQUIRED, submit: "Block card", busy: "Blocking…", failed: "Could not block this card. Try again." },
  unblock: { testId: "card-unblock-form", heading: "Unblock card", label: "Resolution", helper: RESOLUTION_HELPER, required: null, submit: "Unblock card", busy: "Unblocking…", failed: "Could not unblock this card. Try again." },
  "change-date": { testId: "card-change-date-form", heading: "Change waiting date", label: "Reason", helper: DATE_REASON_HELPER, required: DATE_REASON_REQUIRED, submit: "Save date", busy: "Saving…", failed: "Could not save the waiting date. Try again." },
} as const;

interface Props {
  boardId: number;
  /** The newest copy of the card: its blocked_at / blocked_reason drive the banner. */
  card: Card;
  /** Member+ with the edit (ownership) rule; viewers and collaborators only read. */
  canBlock: boolean;
  /** Owned by CardDetail, whose header hosts the Block… trigger. */
  formMode: BlockFormMode;
  onFormModeChange: (mode: BlockFormMode) => void;
  /** `useConfirmFocusReturn` ref for the banner's Unblock trigger. */
  unblockTriggerRef: (el: HTMLElement | null) => void;
  /** The same for the banner's Change date trigger (#1842). */
  changeDateTriggerRef?: (el: HTMLElement | null) => void;
  /** The server's card after a block, a date change or an unblock. */
  onCardUpdated: (card: Card) => void;
  userPrefs?: UserDatePrefs | null;
  refreshSignal?: number;
}

/**
 * Manual blocked state in the card detail panel (#1149).
 *
 * Four parts, each rendered only when it applies:
 *
 * - **Block form** (`formMode === "block"`): an inline section in the sheet,
 *   not a modal, with a required reason. Escape closes it before the sheet
 *   (priority 42, frontend/CLAUDE.md § Escape priority inside the card detail
 *   panel); focus starts in Reason and returns to the header's Block… on
 *   Cancel (CardDetail's `useConfirmFocusReturn`).
 * - **Waiting until** (#1842): an optional date in the block form, changed later
 *   in a second inline form (`"change-date"`). Until the date the banner is
 *   neutral; once it has come the danger banner is back and offers a new date.
 * - **Banner** while manually blocked: elapsed time, reason, who and when,
 *   and total blocked time across every block of the card; Unblock opens an
 *   optional Resolution field.
 * - **History line** when the card is not blocked now but was before.
 *
 * Relation blocks (#449) are shown by the Relations section, not here: they
 * are cleared by the blocking card, not by Unblock.
 */
export default function CardBlockSection({
  boardId, card, canBlock, formMode, onFormModeChange, unblockTriggerRef, changeDateTriggerRef, onCardUpdated,
  userPrefs = null, refreshSignal = 0,
}: Props) {
  const [text, setText] = useState("");
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [blocks, setBlocks] = useState<CardBlock[] | null>(null);
  const [category, setCategory] = useState<BlockCategory | null>(null);
  const [until, setUntil] = useState<string | null>(null);
  const [dateError, setDateError] = useState<string | null>(null);
  const [categoryBusy, setCategoryBusy] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const dateInputRef = useRef<HTMLInputElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);
  const focusBannerNext = useRef(false);
  const fieldId = useId();
  const { notify } = useToast();
  const mounted = useMountedRef();
  const helperId = `${fieldId}-helper`;

  const blocked = card.blocked_at != null;
  const today = waitingToday();
  const waiting = isWaiting(card, today);
  const ended = waitEnded(card, today);
  const range = waitingRange(today);
  const userDateFormat = userPrefs?.date_format || "MM/DD/YYYY";
  // The date Change date starts from: read when the form opens, so a live update does not overwrite an edit.
  const openingUntil = useRef<string | null>(null);
  openingUntil.current = waiting ? card.blocked_until ?? null : null;

  // Block history, for the totals. Refetched when the block state changes
  // (ours or another session's) and when the panel's refresh signal fires.
  // The card and block state `blocks` was last loaded for: a failed reload of the same one keeps the rows (#3020).
  const loadedFor = useRef("");
  useEffect(() => {
    let cancelled = false;
    const key = `${card.id}|${card.blocked_at}`;
    getCardBlocks(boardId, card.id)
      .then((rows) => { if (!cancelled) { loadedFor.current = key; setBlocks(rows); } })
      .catch(() => { if (!cancelled && loadedFor.current !== key) setBlocks(null); });
    return () => { cancelled = true; };
    // card.version: a category change (#3020) bumps it without touching blocked_at.
  }, [boardId, card.id, card.blocked_at, card.version, refreshSignal]);

  // Each open starts from an empty field and no error.
  useEffect(() => {
    setText("");
    setCategory(null);
    setUntil(formMode === "change-date" ? openingUntil.current : null);
    setSubmitAttempted(false);
    setError(null);
    setDateError(null);
    if (formMode !== null) textareaRef.current?.focus();
  }, [formMode]);

  // After a successful block the header's Block… trigger is gone, so focus
  // lands on the banner that replaced it rather than dropping to <body>. A
  // saved date (#1842) lands there too, once its form has closed.
  useEffect(() => {
    if (focusBannerNext.current && blocked && formMode === null) {
      focusBannerNext.current = false;
      bannerRef.current?.focus();
    }
  }, [blocked, formMode]);

  // Priority 42 (reserved for this form): above the panel's close (30) and
  // the value menus (39/41), below modal tiers. Returns false when no form is
  // open so Escape falls through to the panel.
  useEscapeStack(() => {
    if (formMode === null) return false;
    if (inFlight.current) return;
    onFormModeChange(null);
  }, 42);

  const trimmed = text.trim();
  const copy = formMode === null ? null : FORM_COPY[formMode];
  const requiredText = copy?.required ?? null;
  const reasonMissing = requiredText !== null && trimmed.length === 0;
  const showRequired = submitAttempted && reasonMissing;
  const slotText = error ?? (showRequired ? requiredText : copy?.helper);
  const slotIsError = error !== null || showRequired;

  const submit = async () => {
    if (inFlight.current) return;
    setSubmitAttempted(true);
    if (reasonMissing) {
      textareaRef.current?.focus();
      return;
    }
    // A typed date can ignore the input's min and max. ISO dates compare in date order.
    const rangeError = `Pick a date from tomorrow to ${formatDateStr(range.max, userDateFormat)}.`;
    if (formMode !== "unblock" && until !== null && (until < range.min || until > range.max)) {
      setDateError(rangeError);
      dateInputRef.current?.focus();
      return;
    }
    // Add date / Set new date with nothing chosen would save nothing and announce a clear that never happened.
    if (formMode === "change-date" && until === null && !waiting) {
      setDateError(DATE_REQUIRED);
      dateInputRef.current?.focus();
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    setDateError(null);
    const wasBlockedAt = card.blocked_at;
    try {
      if (formMode === "block") {
        const updated = await blockCard(boardId, card.id, trimmed, category, until);
        focusBannerNext.current = true;
        onCardUpdated(updated);
        setAnnouncement(`Blocked "${card.title}"`);
      } else if (formMode === "change-date") {
        const updated = await setBlockUntil(boardId, card.id, until, trimmed);
        focusBannerNext.current = true;
        onCardUpdated(updated);
        setAnnouncement(until === null ? `Waiting date cleared for "${card.title}"` : `Waiting until ${waitingDay(until, today)} for "${card.title}"`);
      } else {
        const updated = await unblockCard(boardId, card.id, trimmed);
        const after = wasBlockedAt ? formatBlockedDuration(blockedElapsedMs(wasBlockedAt), 2) : null;
        onCardUpdated(updated);
        const outcome = after ? `Unblocked "${card.title}" after ${after}` : `Unblocked "${card.title}"`;
        setAnnouncement(outcome);
        // The banner that said "blocked" is gone, so the outcome also gets a
        // visible `success` toast (#2060). The sheet is aria-modal and this
        // section's live region above already announced it, so the toast is
        // the visible mirror only (frontend/CLAUDE.md § Toasts, modal rule).
        notify({ key: `unblock:${card.id}`, variant: "success", title: outcome, announce: false, testId: "unblock-toast" });
      }
      onFormModeChange(null);
    } catch (err) {
      // The card closed before the answer, and this form with it (#3508).
      if (!mounted.current) {
        const what = { block: "Block", "change-date": "Waiting date", unblock: "Unblocking" }[formMode ?? "block"];
        notify(lateSaveFailureToast(card, what, err));
        return;
      }
      focusBannerNext.current = false;
      if (isDateRefusal(err)) {
        setDateError(rangeError);
        dateInputRef.current?.focus();
      } else {
        setError(errorCopy(err, copy?.failed ?? ""));
        textareaRef.current?.focus();
      }
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const openBlock = blocks?.find((b) => b.unblocked_at === null) ?? null;

  // #3020: change the open block's category; the server records the change.
  const changeCategory = async (next: BlockCategory | null) => {
    if (categoryBusy || !openBlock || (openBlock.category ?? null) === next) return;
    setCategoryBusy(true);
    try {
      const updated = await setBlockCategory(boardId, card.id, next);
      // Shown at once: the reload the new card version triggers may be slow or fail.
      setBlocks((rows) => rows?.map((b) => (b.unblocked_at === null ? { ...b, category: next } : b)) ?? null);
      onCardUpdated(updated);
      setAnnouncement(`Block category: ${blockCategoryName(next)}`);
    } catch (err) {
      notify({ key: `block-category:${card.id}`, variant: "danger", title: errorCopy(err, "Could not change the block category. Try again.") });
    } finally {
      setCategoryBusy(false);
    }
  };
  const now = Date.now();
  const totalMs = (blocks ?? []).reduce(
    (sum, b) => sum + (b.unblocked_at === null ? blockedElapsedMs(b.blocked_at, now) : b.duration_seconds * 1000),
    0,
  );
  const blockCount = blocks?.length ?? 0;
  const totalLine = blockCount > 0
    ? `Total blocked time: ${formatBlockedDuration(totalMs, 2)} across ${blockCount} ${blockCount === 1 ? "block" : "blocks"}`
    : null;
  const blockerName = openBlock
    ? openBlock.blocked_by?.display_name || openBlock.imported_from_username || "a deleted user"
    : null;

  const dateField = (
    <WaitingUntilField
      value={until}
      onChange={(next) => { setUntil(next); setDateError(null); }}
      min={range.min}
      max={range.max}
      userDateFormat={userDateFormat}
      error={dateError}
      inputRef={dateInputRef}
    />
  );

  const form = formMode !== null && copy !== null && (
    <section
      aria-labelledby={`${fieldId}-heading`}
      className="flex flex-col gap-2"
      data-testid={copy.testId}
    >
      <h3 id={`${fieldId}-heading`} className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
        {copy.heading}
      </h3>
      {formMode === "change-date" && dateField}
      <label htmlFor={fieldId} className="text-xs font-medium text-fg-secondary">
        {copy.label}
        {requiredText !== null && <span aria-hidden="true" className="text-danger"> *</span>}
      </label>
      <textarea
        ref={textareaRef}
        id={fieldId}
        value={text}
        onChange={(e) => { setText(e.target.value); if (error) setError(null); }}
        maxLength={BLOCK_TEXT_MAX}
        rows={3}
        required={requiredText !== null}
        aria-required={requiredText !== null}
        aria-invalid={slotIsError}
        aria-describedby={helperId}
        className="max-sm:min-h-11 w-full bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent"
      />
      {/* Reserved helper/error slot (§ Inline status messages). A live
          region: on a failed submit focus may already be in the field, so
          moving it there would not announce the new error. */}
      <p id={helperId} role="status" aria-live="polite" aria-atomic="true" className="text-xs min-h-4">
        <span className={slotIsError ? "text-danger" : "text-fg-muted"}>{slotText}</span>
      </p>
      {formMode === "block" && dateField}
      {formMode === "block" && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-fg-secondary">Category</span>
          <SingleSelectDropdown
            label="Uncategorized"
            ariaLabel="Category"
            options={CATEGORY_OPTIONS}
            selected={category ?? "uncategorized"}
            active={category !== null}
            onChange={(next) => { if (next !== null) setCategory(toCategory(next)); }}
            escapePriority={43}
            className="[@media(pointer:coarse)]:min-h-11"
            portalMenu
          />
        </div>
      )}
      {/* #1842: on a phone the two buttons stack full width, the submit first. */}
      <div className="flex items-center justify-end gap-3 max-sm:flex-col-reverse max-sm:items-stretch max-sm:gap-2">
        <button
          type="button"
          onClick={() => onFormModeChange(null)}
          disabled={busy}
          className="max-sm:min-h-11 px-3 py-1.5 text-sm rounded text-fg-secondary hover:text-fg hover:bg-surface-hover transition disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={() => { void submit(); }}
          aria-disabled={busy}
          className="max-sm:min-h-11 px-3 py-1.5 text-sm rounded font-medium bg-button-primary hover:bg-button-primary-hover text-on-primary transition aria-disabled:opacity-40 aria-disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          {busy ? copy.busy : copy.submit}
        </button>
      </div>
    </section>
  );

  return (
    <>
      {/* Always mounted so the outcome lands in an existing live region. */}
      <p role="status" aria-live="polite" aria-atomic="true" className="sr-only" data-testid="card-block-status">
        {announcement}
      </p>
      {blocked && (
        <div
          ref={bannerRef}
          role="note"
          tabIndex={-1}
          aria-label={waiting ? "Blocked, waiting" : "Blocked"}
          data-waiting={waiting || undefined}
          data-testid="card-blocked-banner"
          className={`rounded px-3 py-2 flex flex-col gap-1 border outline-none focus:ring-2 ${waiting ? "bg-surface-hover border-line-strong text-fg focus:ring-primary-emphasis" : "bg-danger/10 border-danger/60 text-danger-on-tint focus:ring-danger-emphasis"}`}
        >
          <div className="flex items-start gap-2 max-sm:flex-wrap">
            <BlockedFilledIcon className="mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold">
                Blocked for {formatBlockedDuration(blockedElapsedMs(card.blocked_at as string, now), 2)}
              </p>
              {card.blocked_until && (waiting || ended) && (
                <p className="text-sm break-words" data-testid="card-blocked-until">
                  {waiting
                    ? `Waiting until ${waitingDay(card.blocked_until, today)} · ${waitingDaysLeft(card.blocked_until, today)}`
                    : `Wait ended ${waitingDay(card.blocked_until, today)}`}
                </p>
              )}
              <p className="text-sm break-words whitespace-pre-wrap">{card.blocked_reason}</p>
              <p className="text-xs">
                {blockerName ? `By ${blockerName} · ` : ""}
                {formatDateTimeUser(card.blocked_at as string, userPrefs)}
              </p>
              {totalLine && <p className="text-xs" data-testid="card-blocked-total">{totalLine}</p>}
              {openBlock && (
                canBlock ? (
                  <div className="flex flex-wrap items-center gap-2 mt-1">
                    <span className="text-xs">Category</span>
                    <SingleSelectDropdown
                      label="Uncategorized"
                      ariaLabel="Block category"
                      options={CATEGORY_OPTIONS}
                      selected={openBlock.category ?? "uncategorized"}
                      active={openBlock.category != null}
                      onChange={(next) => { if (next !== null) void changeCategory(toCategory(next)); }}
                      escapePriority={43}
                      className="[@media(pointer:coarse)]:min-h-11"
                      portalMenu
                    />
                  </div>
                ) : (
                  <p className="text-xs" data-testid="card-blocked-category">Category: {blockCategoryName(openBlock.category)}</p>
                )
              )}
            </div>
            {canBlock && formMode !== "unblock" && (
              <div className="flex items-center gap-1 shrink-0 max-sm:w-full max-sm:flex-col max-sm:items-stretch">
                {/* A block without a date gets the same form as "Add date" (#1842). */}
                {formMode !== "change-date" && (
                  <button ref={changeDateTriggerRef} type="button" onClick={() => onFormModeChange("change-date")} className={BANNER_ACTION}>
                    {waiting ? "Change date" : ended ? "Set new date" : "Add date"}
                  </button>
                )}
                <button ref={unblockTriggerRef} type="button" onClick={() => onFormModeChange("unblock")} className={BANNER_ACTION}>
                  Unblock
                </button>
              </div>
            )}
          </div>
        </div>
      )}
      {form}
      {!blocked && formMode === null && totalLine && (
        <p className="text-xs text-fg-tertiary -mt-3" data-testid="card-blocked-total">
          Previously blocked. {totalLine}.
        </p>
      )}
    </>
  );
}
