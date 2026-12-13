import { useEffect, useId, useRef, useState } from "react";
import { BlockedFilledIcon } from "../Common/StatusIcons";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useToast } from "../../contexts/useToast";
import { blockCard, getCardBlocks, setBlockCategory, unblockCard } from "../../api/cards";
import type { BlockCategory, Card, CardBlock } from "../../types";
import SingleSelectDropdown from "../Common/SingleSelectDropdown";
import { blockCategoryName } from "../../utils/cardTimelineLabels";
import { blockedElapsedMs, formatBlockedDuration } from "../../utils/blockedState";
import { formatDateTimeUser, type UserDatePrefs } from "../../utils/date";

/** Matches `CardBlock.reason` / `resolution` max_length on the server. */
export const BLOCK_TEXT_MAX = 500;

const REASON_HELPER = "Say what the card is waiting on, so blocked time can be grouped by reason.";
const REASON_REQUIRED = "Enter a reason to block this card.";
const RESOLUTION_HELPER = "Optional. How the block was resolved.";

const ERROR_COPY: Record<string, string> = {
  card_already_blocked: "This card is already blocked. Close the form to see the current block.",
  card_not_blocked: "This card is no longer blocked.",
};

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

export type BlockFormMode = "block" | "unblock" | null;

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
  /** The server's card after a block or unblock. */
  onCardUpdated: (card: Card) => void;
  userPrefs?: UserDatePrefs | null;
  refreshSignal?: number;
}

/**
 * Manual blocked state in the card detail panel (#1149).
 *
 * Three parts, each rendered only when it applies:
 *
 * - **Block form** (`formMode === "block"`): an inline section in the sheet,
 *   not a modal, with a required reason. Escape closes it before the sheet
 *   (priority 42, frontend/CLAUDE.md § Escape priority inside the card detail
 *   panel); focus starts in Reason and returns to the header's Block… on
 *   Cancel (CardDetail's `useConfirmFocusReturn`).
 * - **Banner** while manually blocked: elapsed time, reason, who and when,
 *   and total blocked time across every block of the card; Unblock opens an
 *   optional Resolution field.
 * - **History line** when the card is not blocked now but was before.
 *
 * Relation blocks (#449) are shown by the Relations section, not here: they
 * are cleared by the blocking card, not by Unblock.
 */
export default function CardBlockSection({
  boardId, card, canBlock, formMode, onFormModeChange, unblockTriggerRef, onCardUpdated,
  userPrefs = null, refreshSignal = 0,
}: Props) {
  const [text, setText] = useState("");
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [blocks, setBlocks] = useState<CardBlock[] | null>(null);
  const [category, setCategory] = useState<BlockCategory | null>(null);
  const [categoryBusy, setCategoryBusy] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);
  const inFlight = useRef(false);
  const focusBannerNext = useRef(false);
  const fieldId = useId();
  const { notify } = useToast();
  const helperId = `${fieldId}-helper`;

  const blocked = card.blocked_at != null;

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
    setSubmitAttempted(false);
    setError(null);
    if (formMode !== null) textareaRef.current?.focus();
  }, [formMode]);

  // After a successful block the header's Block… trigger is gone, so focus
  // lands on the banner that replaced it rather than dropping to <body>.
  useEffect(() => {
    if (focusBannerNext.current && blocked) {
      focusBannerNext.current = false;
      bannerRef.current?.focus();
    }
  }, [blocked]);

  // Priority 42 (reserved for this form): above the panel's close (30) and
  // the value menus (39/41), below modal tiers. Returns false when no form is
  // open so Escape falls through to the panel.
  useEscapeStack(() => {
    if (formMode === null) return false;
    if (inFlight.current) return;
    onFormModeChange(null);
  }, 42);

  const trimmed = text.trim();
  const reasonMissing = formMode === "block" && trimmed.length === 0;
  const showRequired = submitAttempted && reasonMissing;
  const slotText = error ?? (showRequired ? REASON_REQUIRED : formMode === "block" ? REASON_HELPER : RESOLUTION_HELPER);
  const slotIsError = error !== null || showRequired;

  const submit = async () => {
    if (inFlight.current) return;
    setSubmitAttempted(true);
    if (reasonMissing) {
      textareaRef.current?.focus();
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    const wasBlockedAt = card.blocked_at;
    try {
      if (formMode === "block") {
        const updated = await blockCard(boardId, card.id, trimmed, category);
        focusBannerNext.current = true;
        onCardUpdated(updated);
        setAnnouncement(`Blocked "${card.title}"`);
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
      setError(errorCopy(err, formMode === "block" ? "Could not block this card. Try again." : "Could not unblock this card. Try again."));
      textareaRef.current?.focus();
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

  const form = formMode !== null && (
    <section
      aria-labelledby={`${fieldId}-heading`}
      className="flex flex-col gap-2"
      data-testid={formMode === "block" ? "card-block-form" : "card-unblock-form"}
    >
      <h3 id={`${fieldId}-heading`} className="text-xs font-semibold uppercase tracking-wide text-fg-muted">
        {formMode === "block" ? "Block card" : "Unblock card"}
      </h3>
      <label htmlFor={fieldId} className="text-xs font-medium text-fg-secondary">
        {formMode === "block" ? "Reason" : "Resolution"}
        {formMode === "block" && <span aria-hidden="true" className="text-danger"> *</span>}
      </label>
      <textarea
        ref={textareaRef}
        id={fieldId}
        value={text}
        onChange={(e) => { setText(e.target.value); if (error) setError(null); }}
        maxLength={BLOCK_TEXT_MAX}
        rows={3}
        required={formMode === "block"}
        aria-required={formMode === "block"}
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
      <div className="flex items-center justify-end gap-3">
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
          {formMode === "block"
            ? (busy ? "Blocking…" : "Block card")
            : (busy ? "Unblocking…" : "Unblock card")}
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
          aria-label="Blocked"
          data-testid="card-blocked-banner"
          className="bg-danger/10 border border-danger/60 text-danger-on-tint rounded px-3 py-2 flex flex-col gap-1 outline-none focus:ring-2 focus:ring-danger-emphasis"
        >
          <div className="flex items-start gap-2">
            <BlockedFilledIcon className="mt-0.5" />
            <div className="flex-1 min-w-0">
              <p className="text-sm font-semibold">
                Blocked for {formatBlockedDuration(blockedElapsedMs(card.blocked_at as string, now), 2)}
              </p>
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
              <button
                ref={unblockTriggerRef}
                type="button"
                onClick={() => onFormModeChange("unblock")}
                className="max-sm:min-h-11 px-3 py-1.5 text-sm rounded text-fg-secondary hover:text-fg hover:bg-surface-hover transition shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
              >
                Unblock
              </button>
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
