import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import PhoneSheetHeader, { PHONE_SHEET_PANEL, PHONE_SHEET_SCRIM } from "../shared/PhoneSheetHeader";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { createPortal } from "react-dom";
import MenuNotch from "./MenuNotch";
import { MENU_ATTACH_GAP, notchLeft } from "../../utils/menuNotch";
import { useAnchoredPlacement, POPOVER_VIEWPORT_MARGIN, clampLeftToVisible, visibleMaxHeight } from "../../hooks/useAnchoredPlacement";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useSharedMinuteClock } from "../../hooks/useSharedMinuteClock";
import {
  HEALTH_STATUS_DESCRIPTIONS, HEALTH_STATUS_LABELS, HEALTH_STATUS_TEXT, HEALTH_STATUS_VALUES,
  NO_STATUS_LABEL, type HealthDisplayValue, type HealthStatus,
} from "../../constants/healthStatus";
import {
  getHealthDisplay, healthComputedLabel, healthSetLine, healthSetWhen, healthSetterName, healthStatusErrorMessage,
  type HealthAttribution, type HealthAutoInfo, type HealthEntityKind, type HealthFields,
} from "../../utils/healthStatus";
import { formatDateTimeUser, formatRelativeTime, type UserDatePrefs } from "../../utils/date";
import type { HealthHistory, HealthStatusChange } from "../../types";
import HelpLink from "./HelpLink";
import HealthStatusShape from "./HealthStatusShape";
import HealthComputedBlock from "./HealthComputedBlock";
import { AutoGlyph } from "./HealthStatusPill";
import { isImeComposing } from "../../utils/imeComposition";
import { focusSurvivor } from "../../utils/focusSurvivor";

/** The draft: a stored value, or "inherit" for null (inherit at a nested level, clear at the root). */
type Draft = HealthStatus | "inherit";

export interface HealthStatusPopoverProps extends HealthFields, Partial<HealthAttribution> {
  /** Id of the dialog, so the trigger's `aria-controls` can name it. */
  id?: string;
  /**
   * `"swimlane"` (#2243): no Inherit choice (parentName is always null, so the
   * reset is "No status") and a line saying the lane is separate from the
   * board. Since #2248 a lane has a note, Confirm and History in "detailed" mode.
   */
  entityKind: HealthEntityKind;
  entityName: string;
  /** Name of the group above the entity; null at the root (a personal board or a top-level group). */
  parentName: string | null;
  anchorRect: DOMRect;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  /** #3122: the board header's health menu, attached to its trigger: 8px below it with a notch. */
  attached?: boolean;
  /** #3126: below the `phoneScope` width (640px; 600px for "board") open as the shared phone bottom sheet (the board header's health pill). */
  phoneSheet?: boolean;
  /** #3253: which phone width opens the sheet: `"app"` (default, below 640px) or `"board"` (below 600px). */
  phoneScope?: "app" | "board";
  /** Close with no write. `refocus` returns focus to the trigger (Cancel, Escape). */
  onDismiss: (refocus: boolean) => void;
  /** Persist; resolve on success (the parent merges the response), reject on failure. */
  onSave: (next: HealthStatus | null, note?: string | null) => Promise<void>;
  /**
   * "detailed" (default, #2242): set line, note field, Confirm status and
   * History. "basic": exactly the #1133 editor (no note, Confirm or History),
   * for the lane editor. Forced for `entityKind="swimlane"`.
   */
  mode?: "detailed" | "basic";
  /** Reconfirm the unchanged status (the explicit action); detailed mode only. */
  onConfirm?: (status: HealthStatus, note: string | null) => Promise<void>;
  /** Load the last 20 changes; detailed mode shows History only when given. */
  fetchHistory?: () => Promise<HealthHistory>;
  /** Non-admins: header, set line, note and History only, with a Close button. */
  readOnly?: boolean;
  /** The viewer's date and time format, for exact times in `<time title>`. */
  datePrefs?: UserDatePrefs | null;
  /** #2245: the auto health facts while auto health is on; null = manual only. */
  auto?: HealthAutoInfo | null;
  /** #2245: Recompute now (board admins, board header). */
  onRecompute?: () => Promise<void>;
  /**
   * #2310: the "Not reviewed in N days" cue (built by `healthReviewCue`), shown
   * as text so the full sentence is reachable on touch, where the cue's
   * tooltip and its collapsed "18d" form are not. Omit when there is no cue.
   */
  reviewCue?: { text: string } | null;
}

export const HEALTH_NOTE_MAX = 280;
const NOTE_WARN = 260;

type HistoryState =
  | { status: "idle" | "loading" | "error" }
  | { status: "done"; data: HealthHistory };

function TimeAgo({ iso, prefs }: { iso: string; prefs?: UserDatePrefs | null }) {
  return <time dateTime={iso} title={formatDateTimeUser(iso, prefs)}>{formatRelativeTime(iso)}</time>;
}

function HistoryStatus({ value, parentName }: { value: HealthStatus | null; parentName: string | null }) {
  const shape: HealthDisplayValue = value ?? "none";
  const label = value ? HEALTH_STATUS_LABELS[value] : parentName !== null ? "Inherited" : "No status";
  return (
    <span className="inline-flex items-center gap-1">
      <span className={HEALTH_STATUS_TEXT[shape]}><HealthStatusShape value={shape} /></span>
      <span className="text-fg">{label}</span>
    </span>
  );
}

function HistoryRow({ row, parentName, prefs }: {
  row: HealthStatusChange; parentName: string | null; prefs?: UserDatePrefs | null;
}) {
  const reconfirm = row.from_status === row.to_status;
  // #2245: branch on kind, not on a null changed_by: a computed row has no
  // user by design, a manual one only when the account was removed.
  const computed = row.kind === "computed";
  return (
    <li className="py-2 border-b border-line last:border-0">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {reconfirm ? (
          <>
            <HistoryStatus value={row.to_status} parentName={parentName} />
            <span className="text-fg-tertiary">· confirmed</span>
          </>
        ) : (
          <>
            <HistoryStatus value={row.from_status} parentName={parentName} />
            <span aria-hidden="true" className="text-fg-tertiary">→</span>
            <span className="sr-only">to</span>
            <HistoryStatus value={row.to_status} parentName={parentName} />
          </>
        )}
      </div>
      <p className="text-xs text-fg-tertiary mt-0.5 flex items-center gap-1">
        {computed && <AutoGlyph />}
        {computed
          ? "Automatic"
          : row.changed_by
            ? <span className="min-w-0 break-words">{healthSetterName(row.changed_by)}</span>
            : <span title="Removed account">System</span>}
        <span className="shrink-0">{" · "}<TimeAgo iso={row.changed_at} prefs={prefs} /></span>
      </p>
      {computed
        ? row.reason && <p className="text-xs text-fg-secondary break-words mt-0.5">{row.reason}</p>
        : row.note && <p className="text-xs text-fg-secondary break-words mt-0.5">{row.note}</p>}
    </li>
  );
}

const PANEL_WIDTH = 320;
const CARD = "flex items-start gap-2 rounded-lg border px-3 py-2 max-sm:min-h-11 cursor-pointer transition-colors duration-150 focus-within:ring-2 focus-within:ring-primary-emphasis";
const CARD_SELECTED = "border-primary-emphasis bg-primary-emphasis/10";
const CARD_IDLE = "border-line-strong hover:bg-surface-hover/40";

const SET_HERE: Record<HealthEntityKind, string> = {
  board: "Set on this board.", group: "Set on this group.", swimlane: "Set on this lane.",
};

function stateLine(fields: HealthFields, entityKind: HealthEntityKind, parentName: string | null): string {
  if (fields.health_status !== null) return SET_HERE[entityKind];
  if (fields.health_status_origin === "computed") return "Calculated automatically.";
  if (entityKind === "swimlane") return "No status set.";
  const display = getHealthDisplay(fields);
  if (display.inheritedFrom) return `Inherited from ${display.inheritedFrom}.`;
  return parentName !== null ? "No status set here or in a group above." : "No status set.";
}

/** The attribution under the state line (#2242): own set line, or the source's time. */
function setLine(fields: HealthFields, attribution: Partial<HealthAttribution>): string {
  if (fields.health_status !== null) {
    return healthSetLine(attribution.health_status_changed_at ?? null, attribution.health_status_changed_by ?? null);
  }
  const display = getHealthDisplay(fields);
  const source = fields.health_status_source;
  const when = healthSetWhen(source?.changed_at ?? null);
  if (!display.inheritedFrom || !when) return "";
  // #2250: the setter is sent only to a reader with full access to the
  // source group, so a non-null one is always safe to show.
  return source?.changed_by
    ? `${display.inheritedFrom} set this ${when} (${healthSetterName(source.changed_by)}).`
    : `${display.inheritedFrom} set this ${when}.`;
}

function RadioCard({ name, value, checked, onSelect, shape, label, description, inputRef }: {
  name: string;
  value: Draft;
  checked: boolean;
  onSelect: (v: Draft) => void;
  shape: HealthDisplayValue;
  label: string;
  description: string;
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  return (
    <label className={`${CARD} ${checked ? CARD_SELECTED : CARD_IDLE}`}>
      <input
        ref={inputRef}
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={() => onSelect(value)}
        className="sr-only"
      />
      <span className={`mt-0.5 ${HEALTH_STATUS_TEXT[shape]}`}>
        <HealthStatusShape value={shape} />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-fg">{label}</span>
        {/* fg-tertiary, not the radio rule's fg-muted: before #2030 fg-muted was sub-AA on surface (#1862). */}
        <span className="block text-xs text-fg-tertiary mt-0.5">{description}</span>
      </span>
    </label>
  );
}

/**
 * The health status editor (#1133): a non-modal, anchored dialog modeled on
 * `ColumnPolicyPopover`. Arrow keys move the draft only; Enter or Save writes.
 * Not optimistic: the server's response carries the new effective value and
 * its source, which only the server can resolve. A failed save keeps the
 * popover open with the draft and a message. Remote updates while open change
 * the state line but never the draft.
 */
export default function HealthStatusPopover({
  id, entityKind, entityName, parentName, anchorRect, triggerRef, onDismiss, onSave, attached = false, phoneSheet = false, phoneScope = "app",
  mode: requestedMode = "detailed", onConfirm, fetchHistory, readOnly = false, datePrefs, reviewCue = null,
  health_status, effective_health_status, health_status_source,
  health_status_changed_at, health_status_changed_by, health_status_note, health_status_origin,
  auto = null, onRecompute,
}: HealthStatusPopoverProps) {
  useSharedMinuteClock(); // the set line and the history times keep ticking (#3375)
  const fields: HealthFields = { health_status, effective_health_status, health_status_source, health_status_origin };
  const mode = requestedMode;
  const detailed = mode === "detailed";
  const showHistory = detailed && fetchHistory !== undefined;
  // readOnly is only ever passed for a viewer who cannot edit (detailed
  // history, or an auto entity's read-only block, #2245).
  const editable = !readOnly;
  // A note belongs to a change, so the field always starts empty.
  const [note, setNote] = useState("");
  const [pending, setPending] = useState<"save" | "confirm" | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<HistoryState>({ status: "idle" });
  const confirmRef = useRef<HTMLButtonElement>(null);
  const isPhone = useIsPhoneViewport(phoneScope);
  const sheet = phoneSheet && isPhone;
  const uid = useId();
  const noteId = `health-note-${uid}`;
  const noteHelpId = `health-note-help-${uid}`;
  const historyId = `health-history-${uid}`;
  const confirmReasonId = `health-confirm-reason-${uid}`;
  const saveReasonId = `health-save-reason-${uid}`;
  // #3053: the cue and its hint are separate sentences in the accessible
  // description, not one run-on string.
  const reviewCueId = `health-review-cue-${uid}`;
  const cueHintId = `health-review-hint-${uid}`;
  const [sourceNoteOpen, setSourceNoteOpen] = useState(false);
  // #3053: the "Show more" toggle follows measured overflow, not a character
  // count (long unbroken tokens clamp short notes; wide panels fit long ones).
  const [sourceNoteOverflows, setSourceNoteOverflows] = useState(false);
  // State, not a ref object: the clamped <p> can mount later with unchanged text
  // (a remote update clears the own status while the popover is open), and the
  // measuring effect must run when the element appears.
  const [sourceNoteEl, setSourceNoteEl] = useState<HTMLParagraphElement | null>(null);
  const sourceNoteText = health_status_source?.note ?? null;
  useLayoutEffect(() => {
    const el = sourceNoteEl;
    if (!el) return;
    // Expanded: nothing is clipped, so keep the last verdict (the user must be able to collapse).
    if (sourceNoteOpen) return;
    const measure = () => setSourceNoteOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sourceNoteEl, sourceNoteText, sourceNoteOpen]);
  // The time the set line describes, for the exact time on hover (#2242).
  const attributionTime = health_status !== null
    ? (health_status_changed_at ?? null)
    : (health_status_source?.changed_at ?? null);
  const attributionLine = detailed
    ? setLine(fields, { health_status_changed_at, health_status_changed_by })
    : "";
  const panelRef = useRef<HTMLDivElement>(null);
  const checkedRef = useRef<HTMLInputElement>(null);
  const initial: Draft = health_status ?? "inherit";
  const [draft, setDraft] = useState<Draft>(initial);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const radioName = `health-${entityKind}-${useId()}`;

  // Outside mousedown and focus leaving close without moving focus: the user
  // has already moved on. Resize and outside scroll can close the panel while
  // focus is still inside it, so those return focus to the trigger rather than
  // dropping it to <body>.
  const dismissQuietly = () => { if (!savingRef.current) onDismiss(false); };
  const dismissForLayout = () => {
    if (savingRef.current) return;
    onDismiss(!!panelRef.current?.contains(document.activeElement));
  };
  const top = useAnchoredPlacement(panelRef, {
    // The hook's gap is 4px; attached, the panel sits 8px off its trigger.
    anchor: attached
      ? { top: anchorRect.top - (MENU_ATTACH_GAP - 4), bottom: anchorRect.bottom + (MENU_ATTACH_GAP - 4) }
      : { top: anchorRect.top, bottom: anchorRect.bottom },
    deps: [error, historyOpen, history, auto !== null, health_status, sourceNoteOpen, sourceNoteOverflows],
    onResize: dismissForLayout,
    onOutsideScroll: dismissForLayout,
  });

  // Default dropdown tier (25). Escape is swallowed while a save is in flight
  // so the request's outcome is never shown on a closed popover.
  // The phone sheet is modal (§ Phone toolbar sheets): Tab stays inside; closing returns focus to the pill.
  useFocusTrap(panelRef, sheet, () => triggerRef.current);
  useEscapeStack(() => {
    if (savingRef.current) return;
    onDismiss(true);
  }, 25);

  useEffect(() => {
    const outside = (target: Node) =>
      !panelRef.current?.contains(target) && !triggerRef.current?.contains(target);
    const onMouseDown = (e: MouseEvent) => { if (outside(e.target as Node)) dismissQuietly(); };
    // Non-modal, no focus trap: leaving the panel with Tab closes it.
    const onFocusIn = (e: FocusEvent) => { if (outside(e.target as Node)) dismissQuietly(); };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("focusin", onFocusIn);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- dismissQuietly reads refs only; re-binding per render is pointless
  }, [triggerRef, onDismiss]);

  // Focus the checked radio once placed, never on the hidden measuring pass (#1455).
  const placed = top !== null;
  const focusedRef = useRef(false);
  useEffect(() => {
    if (!placed || focusedRef.current) return;
    focusedRef.current = true;
    if (editable) checkedRef.current?.focus();
    else panelRef.current?.focus();
  }, [placed, editable]);

  const loadHistory = () => {
    if (!fetchHistory) return;
    setHistory({ status: "loading" });
    fetchHistory().then(
      (data) => setHistory({ status: "done", data }),
      () => setHistory({ status: "error" }),
    );
  };
  // Read-only viewers open the popover for the history, so it loads at once.
  const autoLoadedRef = useRef(false);
  useEffect(() => {
    if (!showHistory || editable || autoLoadedRef.current) return;
    autoLoadedRef.current = true;
    setHistoryOpen(true);
    loadHistory();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one load on mount; loadHistory reads current props
  }, []);
  const toggleHistory = () => {
    const next = !historyOpen;
    setHistoryOpen(next);
    // First expand fetches; an expanded list is never refetched by a remote update.
    if (next && history.status === "idle") loadHistory();
  };

  const unchanged = draft === initial;
  const saving = pending !== null;
  // Confirm keeps the current status: only when it is unchanged and set here.
  const canConfirm = detailed && onConfirm !== undefined && unchanged && health_status !== null;
  const confirmReason = !unchanged
    ? "Save to change the status. Confirm keeps the current one."
    : "Nothing set here to confirm.";
  const noteValue = note.trim() || null;

  const run = async (kind: "save" | "confirm", write: () => Promise<void>) => {
    savingRef.current = true;
    setPending(kind);
    setError(null);
    try {
      await write();
    } catch (err) {
      setError(healthStatusErrorMessage(err));
      savingRef.current = false;
      setPending(null);
      return;
    }
    savingRef.current = false;
    // The parent closes the popover and returns focus on success.
  };

  const submit = async () => {
    if (savingRef.current) return;
    if (unchanged) {
      // Save never records a no-change; a reconfirm is the explicit action.
      onDismiss(true);
      return;
    }
    await run("save", () => detailed
      ? onSave(draft === "inherit" ? null : draft, noteValue)
      : onSave(draft === "inherit" ? null : draft));
  };

  const confirm = async () => {
    if (savingRef.current || !canConfirm || health_status === null || !onConfirm) return;
    await run("confirm", () => onConfirm(health_status, noteValue));
  };

  // A lane never inherits (#2243), whatever parentName the caller passes.
  const showCueHint = reviewCue != null && editable && onConfirm !== undefined;
  const inherits = parentName !== null && entityKind !== "swimlane";
  // #2245: with auto health on, clearing the pin returns to the computed value.
  const useCalculated = auto !== null && (auto.computed !== null || !inherits);
  const resetLabel = useCalculated
    ? (auto.computed ? `Use calculated status (${healthComputedLabel(auto)})` : "Use calculated status")
    : inherits ? `Inherit from ${parentName}` : NO_STATUS_LABEL;
  const resetDescription = useCalculated
    ? "Clear the status set by hand and show what the rule calculates."
    : inherits
      ? `Follow ${parentName}, or the nearest group above it that has a status.`
      : "Clear the status. Nothing is shown as set.";
  const clearPin = () => {
    if (savingRef.current) return;
    void run("save", () => detailed ? onSave(null, null) : onSave(null));
  };
  const left = clampLeftToVisible(anchorRect.left, PANEL_WIDTH);

  const notch = attached && top !== null && top >= anchorRect.bottom
    ? <MenuNotch top={top} left={notchLeft(anchorRect.left, anchorRect.width, left, Math.min(PANEL_WIDTH, window.innerWidth - 2 * POPOVER_VIEWPORT_MARGIN))} />
    : null;
  return createPortal(
    <>
    {sheet
      // #3126: the board header's health pill opens the shared phone sheet; a press on the scrim is an outside press.
      ? <div aria-hidden="true" data-testid="health-sheet-scrim" className={PHONE_SHEET_SCRIM} />
      : notch}
    <div
      ref={panelRef}
      id={id}
      role="dialog"
      tabIndex={-1}
      aria-modal={sheet || undefined}
      data-variant={sheet ? "sheet" : "popover"}
      aria-labelledby={sheet ? `${noteId}-title` : undefined}
      aria-label={sheet ? undefined : entityKind === "swimlane" ? `Health status for lane ${entityName}` : `Health status for ${entityName}`}
      aria-describedby={reviewCue ? (showCueHint ? `${reviewCueId} ${cueHintId}` : reviewCueId) : undefined}
      // Phone (#2351): one descendant rule lifts every button and the note field to 44px, so a control added later is covered.
      className={sheet
        ? `${PHONE_SHEET_PANEL} focus:outline-none [&_button]:min-h-11 [&_button]:min-w-11 [&_textarea]:min-h-11`
        : "fixed z-50 bg-surface border border-line-strong rounded-lg shadow-xl focus:outline-none overflow-y-auto max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11 max-sm:[&_textarea]:min-h-11"}
      style={sheet ? undefined : {
        top: top ?? 0,
        left,
        width: `min(${PANEL_WIDTH}px, calc(100vw - ${2 * POPOVER_VIEWPORT_MARGIN}px))`,
        visibility: top === null ? "hidden" : undefined,
        maxHeight: visibleMaxHeight(),
      }}
    >
      {sheet && <PhoneSheetHeader titleId={`${noteId}-title`} title="Health status" onClose={() => { if (!savingRef.current) onDismiss(true); }} />}
      <form
        onSubmit={(e) => { e.preventDefault(); void submit(); }}
        onKeyDown={(e) => {
          // Enter on a radio submits (browsers do not submit a form from a radio).
          if (e.key === "Enter" && !isImeComposing(e) && (e.target as HTMLElement).tagName === "INPUT"
            && (e.target as HTMLInputElement).type === "radio") {
            e.preventDefault();
            void submit();
          }
        }}
      >
        <div className="px-3 pt-3 pb-2">
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium text-fg">Health status</p>
            <HelpLink topic="health.status" />
          </div>
          <p className="text-xs text-fg-tertiary mt-0.5 break-words" title={stateLine(fields, entityKind, parentName)}>
            {stateLine(fields, entityKind, parentName)}
          </p>
          {attributionLine && (
            <p
              className="text-xs text-fg-tertiary break-words mt-0.5"
              data-testid="health-set-line"
              title={attributionTime ? formatDateTimeUser(attributionTime, datePrefs) : undefined}
            >
              {attributionLine}
            </p>
          )}
          {reviewCue && (
            <p className="text-xs font-medium text-warning mt-1" data-testid="health-review-cue-text">
              <span id={reviewCueId}>{reviewCue.text}.</span>
              {showCueHint && (
                <span id={cueHintId} className="font-normal text-fg-tertiary"> Confirm or change the status to clear this.</span>
              )}
            </p>
          )}
          {detailed && health_status !== null && health_status_note && (
            <p className="text-xs text-fg-secondary break-words mt-1" title={health_status_note}>
              {health_status_note}
            </p>
          )}
          {/* #2250: the source group's note, sent only to readers with full access to that group. */}
          {detailed && health_status === null && health_status_source?.note && getHealthDisplay(fields).inheritedFrom && (
            <div className="mt-1">
              {/* #3053: clamped to three lines; "Show more" reaches the rest on touch, where `title` does not. */}
              <p
                className={`text-xs text-fg-secondary break-words ${sourceNoteOpen ? "" : "line-clamp-3"}`}
                ref={setSourceNoteEl}
                title={health_status_source.note}
                data-testid="health-source-note"
              >
                {health_status_source.note}
              </p>
              {(sourceNoteOverflows || sourceNoteOpen) && (
                <button
                  type="button"
                  aria-expanded={sourceNoteOpen}
                  onClick={() => setSourceNoteOpen((o) => !o)}
                  className="text-xs text-primary-emphasis hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded"
                >
                  {sourceNoteOpen ? "Show less" : "Show more"}
                </button>
              )}
            </div>
          )}
          {auto && (
            <HealthComputedBlock
              auto={auto}
              pinned={health_status}
              canEdit={editable}
              onClearPin={editable && health_status !== null ? clearPin : undefined}
              onRecompute={editable ? onRecompute : undefined}
              datePrefs={datePrefs}
            />
          )}
        </div>
        {editable && (<>
        <fieldset className="px-3 flex flex-col gap-1.5">
          <legend className="sr-only">Health status</legend>
          {HEALTH_STATUS_VALUES.map((v) => (
            <RadioCard
              key={v}
              name={radioName}
              value={v}
              checked={draft === v}
              onSelect={setDraft}
              shape={v}
              label={HEALTH_STATUS_LABELS[v]}
              description={HEALTH_STATUS_DESCRIPTIONS[v]}
              inputRef={draft === v ? checkedRef : undefined}
            />
          ))}
          <div className="border-t border-line my-1" />
          <RadioCard
            name={radioName}
            value="inherit"
            checked={draft === "inherit"}
            onSelect={setDraft}
            shape="none"
            label={resetLabel}
            description={resetDescription}
            inputRef={draft === "inherit" ? checkedRef : undefined}
          />
        </fieldset>
        {entityKind === "group" && (
          <p className="px-3 mt-2 text-xs text-fg-tertiary">
            Boards and subgroups that don't set their own status follow this one.
          </p>
        )}
        {entityKind === "swimlane" && (
          <p className="px-3 mt-2 text-xs text-fg-tertiary">
            This lane&apos;s status is separate from the board&apos;s status.
          </p>
        )}
        {detailed && (
          <div className="px-3 mt-2">
            <label htmlFor={noteId} className="block text-xs font-medium text-fg-secondary mb-1">Note (optional)</label>
            <textarea
              id={noteId}
              rows={2}
              maxLength={HEALTH_NOTE_MAX}
              value={note}
              aria-describedby={noteHelpId}
              placeholder="Why? e.g. vendor slipped API delivery"
              // One line: newlines (typed or pasted) become spaces.
              onChange={(e) => setNote(e.target.value.replace(/[\r\n]+/g, " "))}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || isImeComposing(e)) return;
                e.preventDefault();
                // Shift+Enter does nothing: the note is one line.
                if (e.shiftKey) return;
                if (!unchanged) void submit();
                else confirmRef.current?.focus();
              }}
              className="w-full bg-surface border border-line rounded px-3 py-1.5 text-sm text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent placeholder-fg-muted resize-none transition"
            />
            <div id={noteHelpId} className="flex justify-between gap-2 text-xs text-fg-tertiary">
              <span>{entityKind === "swimlane" ? "Shown here and in the history." : "Shown in the tooltip and history."}<span className="sr-only"> 280 characters maximum.</span></span>
              <span
                aria-hidden="true"
                className={note.length >= HEALTH_NOTE_MAX ? "text-danger" : note.length >= NOTE_WARN ? "text-warning" : undefined}
              >
                {note.length}/{HEALTH_NOTE_MAX}
              </span>
            </div>
          </div>
        )}
        </>)}
        <p role="status" aria-live="polite" className="px-3 mt-1 text-xs min-h-4">
          {error && <span className="text-danger">{error}</span>}
        </p>
        <div className="flex flex-wrap justify-end gap-2 px-3 py-3">
          <button
            type="button"
            onClick={() => { if (!savingRef.current) onDismiss(true); }}
            className="text-sm text-fg-secondary hover:text-fg hover:bg-surface-hover px-3 py-1.5 rounded transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          >
            {editable ? "Cancel" : "Close"}
          </button>
          {editable && detailed && onConfirm !== undefined && (
            <button
              ref={confirmRef}
              type="button"
              onClick={() => { void confirm(); }}
              aria-disabled={!canConfirm || saving ? true : undefined}
              aria-describedby={canConfirm ? undefined : confirmReasonId}
              title={canConfirm ? undefined : confirmReason}
              className={`inline-flex items-center gap-2 text-sm border border-line-strong text-fg px-3 py-1.5 rounded font-medium transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
                !canConfirm || saving ? "opacity-40 cursor-not-allowed" : "hover:bg-surface-hover"
              }`}
            >
              {pending === "confirm" && (
                <span aria-hidden="true" className="w-3 h-3 border-2 border-fg border-t-transparent rounded-full animate-spin motion-reduce:animate-none" />
              )}
              {pending === "confirm" ? "Confirming…" : "Confirm status"}
            </button>
          )}
          {editable && (
          <button
            type="submit"
            aria-describedby={detailed && unchanged ? saveReasonId : undefined}
            aria-disabled={unchanged || saving ? true : undefined}
            className={`inline-flex items-center gap-2 text-sm bg-button-primary text-on-primary px-3 py-1.5 rounded font-medium transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
              unchanged || saving ? "opacity-40 cursor-not-allowed" : "hover:bg-button-primary-hover"
            }`}
          >
            {pending === "save" && (
              <span aria-hidden="true" className="w-3 h-3 border-2 border-on-primary border-t-transparent rounded-full animate-spin motion-reduce:animate-none" />
            )}
            {pending === "save" ? "Saving…" : "Save"}
          </button>
          )}
          {/* Disabled reasons, outside the buttons so they stay out of the names. */}
          {editable && detailed && onConfirm !== undefined && !canConfirm && (
            <span id={confirmReasonId} className="sr-only">{confirmReason}</span>
          )}
          {editable && detailed && unchanged && (
            <span id={saveReasonId} className="sr-only">Choose a different status to save.</span>
          )}
        </div>
        {showHistory && (
          <div className="border-t border-line">
            <button
              type="button"
              aria-expanded={historyOpen}
              aria-controls={historyId}
              onClick={toggleHistory}
              className="w-full flex items-center justify-between px-3 py-2 min-h-9 text-xs font-medium text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
            >
              History
              <svg aria-hidden="true" viewBox="0 0 20 20" className={`w-4 h-4 transition-transform motion-reduce:transition-none ${historyOpen ? "rotate-180" : ""}`} fill="currentColor">
                <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.06l3.71-3.83a.75.75 0 111.08 1.04l-4.25 4.39a.75.75 0 01-1.08 0L5.21 8.27a.75.75 0 01.02-1.06z" clipRule="evenodd" />
              </svg>
            </button>
            {historyOpen && (
              <div
                id={historyId}
                role="region"
                aria-label="Status history"
                tabIndex={0}
                className="max-h-56 relative overflow-y-auto px-3 pb-2 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
              >
                {(history.status === "loading" || history.status === "idle") && (
                  <p role="status" className="text-xs text-fg-tertiary py-2">Loading history…</p>
                )}
                {history.status === "error" && (
                  <p className="text-xs py-2">
                    <span className="text-danger">Could not load history.</span>{" "}
                    <button type="button" onClick={(e) => { focusSurvivor(e.currentTarget.closest<HTMLElement>('[role="region"]')); loadHistory(); }} className="text-primary-emphasis hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded">
                      Try again
                    </button>
                  </p>
                )}
                {history.status === "done" && history.data.results.length === 0 && (
                  <p className="text-xs text-fg-tertiary py-2">
                    No changes recorded yet. Changes made from now on are listed here.
                  </p>
                )}
                {history.status === "done" && history.data.results.length > 0 && (
                  <ol>
                    {history.data.results.map((row, i) => (
                      <HistoryRow key={`${row.changed_at}-${i}`} row={row} parentName={parentName} prefs={datePrefs} />
                    ))}
                  </ol>
                )}
                {history.status === "done" && history.data.has_more && (
                  <p className="text-xs text-fg-tertiary pt-2">Showing the 20 most recent changes.</p>
                )}
              </div>
            )}
          </div>
        )}
      </form>
    </div>
    </>,
    document.body,
  );
}
