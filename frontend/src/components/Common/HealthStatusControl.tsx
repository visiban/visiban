import { useCallback, useEffect, useRef, useState, useId } from "react";
import { useInstanceFlags } from "../../contexts/InstanceFlagsContext";
import { HEALTH_STATUS_LABELS, type HealthStatus } from "../../constants/healthStatus";
import {
  getHealthDisplay, healthCaption, healthComputedWhen, healthCountsLine, healthOriginSuffix,
  healthReviewCue, healthStatusAnnouncement, healthTitle,
  type HealthAttribution, type HealthAutoInfo, type HealthEntityKind, type HealthFields,
} from "../../utils/healthStatus";
import { formatDateTimeUser, type UserDatePrefs } from "../../utils/date";
import type { HealthHistory } from "../../types";
import HealthStatusPill, { HealthReviewCueBadge } from "./HealthStatusPill";
import HealthStatusPopover from "./HealthStatusPopover";
import Tooltip from "./Tooltip";
import { useSharedMinuteClock } from "../../hooks/useSharedMinuteClock";

interface Props extends HealthFields, Partial<HealthAttribution> {
  entityKind: HealthEntityKind;
  entityName: string;
  /** Name of the group above the entity; null at the root (personal board, top-level group). */
  parentName: string | null;
  /** Board admin / group admin. The server is the authority; this only picks the control. */
  canEdit: boolean;
  collapseLabel?: boolean;
  /** Group header: a visible "Inherited from {Group}" caption beside the pill. */
  showCaption?: boolean;
  /** Non-admins see the hollow "No status" pill instead of nothing. Only the board header sets it (#2450). */
  showUnsetToReaders?: boolean;
  /**
   * Persist `next` (null = inherit / clear) and merge the server's response
   * into the parent's state. Reject to keep the popover open with a message.
   */
  onSave: (next: HealthStatus | null, note?: string | null) => Promise<{ effective_health_status: HealthStatus | null }>;
  /**
   * "detailed" (the default, #2242) or "basic" (no note, Confirm or History).
   * Lanes are detailed since #2248 (they keep a history); "basic" stays for
   * a caller that passes no `onConfirm`.
   */
  mode?: "detailed" | "basic";
  /** Reconfirm the unchanged status with an optional note (POST .../health-status/). */
  onConfirm?: (status: HealthStatus, note: string | null) => Promise<unknown>;
  /** Load the history; given, non-admins get a read-only popover with it. */
  fetchHistory?: () => Promise<HealthHistory>;
  datePrefs?: UserDatePrefs | null;
  className?: string;
  /** #3122: the board header's health menu opens attached to its trigger (8px gap, notch). */
  attachedMenu?: boolean;
  /** #3126: below the `phoneScope` width (640px; 600px for "board") the popover opens as the shared phone bottom sheet (the board header's pill). */
  phoneSheet?: boolean;
  /** #3253: which phone width opens the sheet: `"app"` (default, below 640px) or `"board"` (below 600px, a board page's header). */
  phoneScope?: "app" | "board";
  /**
   * Swimlane label panel (#2243). `"icon"`: the admin's trigger for an unset
   * value is an icon button revealed on hover/focus (visible at rest on coarse
   * pointers), not a "No status" pill; the caller renders this variant only
   * while the value is unset. `"pill"` (default) is the header pill.
   */
  trigger?: "pill" | "icon";
  /** Pill spacing; `"lane"` for the swimlane label panel. */
  scope?: "header" | "lane";
  /** Shape-only pill at every width (collapsed lane). */
  shapeOnly?: boolean;
  /**
   * Focus the trigger once on mount, then call `onAutoFocused`. A lane's set
   * and unset triggers are different elements in different places, so after a
   * save that swaps them the parent asks the new one to take focus.
   */
  autoFocus?: boolean;
  /** `data-focus-key` on the trigger, for a layout that draws it anew (`useFocusAcrossLayoutSwap`); the board header sets its own. */
  focusKey?: string;
  onAutoFocused?: () => void;
  /**
   * Announce through the caller's live region instead of this control's own.
   * A lane save can unmount this control (set -> unset swaps triggers), and an
   * unmounted live region announces nothing.
   */
  onAnnounce?: (message: string) => void;
  /**
   * Told when the popover opens or closes. A lane's caller keeps the open
   * trigger mounted until it closes, so a remote update that would swap the
   * trigger (set <-> unset) never destroys an open editor and its draft.
   */
  onOpenChange?: (open: boolean) => void;
  /** #2244: when the status shown is due for review; past it the "Not reviewed" cue shows. Lanes too since #2248 (pins only). */
  health_review_due_at?: string | null;
  /**
   * #2245: the auto health facts while the board's auto health is on (for a
   * lane, its board's); null or omitted = manual only, exactly as before.
   */
  auto?: HealthAutoInfo | null;
  /** #2245: Recompute now, offered in the popover to board admins on the board header. */
  onRecompute?: () => Promise<void>;
}

/** 16px half-filled circle: "a status could go here", in currentColor. */
function UnsetHealthIcon() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
      <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" />
    </svg>
  );
}

/**
 * Health status in a header (#1133): the board page's Row 1 and the group
 * page's meta line, and a swimlane's label panel (#2243). An admin gets a
 * pill (or, for an unset lane, an icon) that opens `HealthStatusPopover`;
 * everyone else gets a pill that opens it read-only with the history (#2242;
 * a plain pill in basic mode, for a lane, or without `fetchHistory`), or
 * nothing at all when no status applies (never a greyed-out control). In the
 * hosted demo the admin trigger stays focusable but `aria-disabled` and never
 * opens.
 */
export default function HealthStatusControl({
  entityKind, entityName, parentName, canEdit, collapseLabel, showCaption, showUnsetToReaders, onSave, className = "",
  mode: requestedMode = "detailed", onConfirm, fetchHistory, datePrefs,
  trigger = "pill", scope, shapeOnly, attachedMenu = false, phoneSheet = false, phoneScope = "app", focusKey, autoFocus, onAutoFocused, onAnnounce, onOpenChange,
  health_status, effective_health_status, health_status_source,
  health_status_changed_at = null, health_status_changed_by = null, health_status_note = null,
  health_review_due_at = null, health_status_origin, auto = null, onRecompute,
}: Props) {
  useSharedMinuteClock(); // "Set 3h ago" in the caption and the tooltip keeps ticking (#3375)
  const demoMode = useInstanceFlags().demo_mode;
  const fields: HealthFields = { health_status, effective_health_status, health_status_source, health_status_origin };
  const isLane = entityKind === "swimlane";
  const mode = requestedMode;
  const detailed = mode === "detailed";
  const attribution: HealthAttribution | null = detailed
    ? { health_status_changed_at, health_status_changed_by, health_status_note }
    : null;
  const display = getHealthDisplay(fields);
  // #2245: on an auto board the pill carries its origin (glyph + sr text) and
  // a description of the computed time and counts, never color alone.
  const glyphOrigin = auto && (display.origin === "manual" || display.origin === "computed") ? display.origin : null;
  const srSuffix = healthOriginSuffix(display, auto);
  const autoDescription = auto
    ? [healthComputedWhen(auto.computedAt), healthCountsLine(auto.counts)].filter(Boolean).join(". ")
    : undefined;
  const pillAuto = { origin: glyphOrigin, srSuffix, description: autoDescription };
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const isOpen = anchorRect !== null;
  // Changes only, never on mount: a sibling trigger mounting closed must not
  // report "closed" over the one whose popover is open.
  const wasOpen = useRef(isOpen);
  useEffect(() => {
    if (wasOpen.current === isOpen) return;
    wasOpen.current = isOpen;
    onOpenChange?.(isOpen);
  }, [isOpen, onOpenChange]);
  const srPrefix = isLane ? `Health status for lane ${entityName}: ` : undefined;

  useEffect(() => {
    if (!autoFocus) return;
    triggerRef.current?.focus();
    onAutoFocused?.();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- mount-only: a later re-render must not steal focus again
  }, []);

  const announce = useCallback((message: string) => {
    if (onAnnounce) onAnnounce(message);
    else setAnnouncement(message);
  }, [onAnnounce]);

  const close = useCallback((refocus: boolean) => {
    setAnchorRect(null);
    // A resize or an outside scroll can close it too (#3630): the focus call must not move the page.
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  // The popover stays open until its save is over, so a second status cannot be sent alongside the first and land
  // before it (#3524). The popover blocks its own ways out; this blocks the trigger, which would close it.
  const savingRef = useRef(false);
  const whileSaving = async <T,>(write: Promise<T>): Promise<T> => {
    savingRef.current = true;
    try { return await write; } finally { savingRef.current = false; }
  };

  const save = useCallback(async (next: HealthStatus | null, note?: string | null) => {
    // basic mode keeps the one-argument call (#1133 callers, lanes).
    const result = await whileSaving(note === undefined ? onSave(next) : onSave(next, note));
    setAnchorRect(null);
    triggerRef.current?.focus();
    announce(healthStatusAnnouncement(
      next, result.effective_health_status, parentName, isLane ? { name: entityName } : undefined,
    ));
  }, [onSave, parentName, isLane, entityName, announce]);

  const confirm = useCallback(async (status: HealthStatus, note: string | null) => {
    if (!onConfirm) return;
    await whileSaving(onConfirm(status, note));
    setAnchorRect(null);
    triggerRef.current?.focus();
    announce(`Health status confirmed: ${HEALTH_STATUS_LABELS[status]}.`);
  }, [onConfirm, announce]);

  // Group page caption (#2242): "Set 3d ago by Priya" / "Inherited from Eng · 3d ago".
  const captionText = showCaption
    ? (detailed ? healthCaption(display, attribution, health_status_source) : (display.inheritedFrom ? `Inherited from ${display.inheritedFrom}` : ""))
    : "";
  // Exact time on hover (#2242), then the note for a status set here.
  const captionTime = display.inheritedFrom ? health_status_source?.changed_at ?? null : health_status_changed_at;
  const captionExact = captionText && captionTime ? ` (${formatDateTimeUser(captionTime, datePrefs)})` : "";
  const captionTitle = captionText && !display.inheritedFrom && health_status_note
    ? `${captionText}${captionExact}. Note: ${health_status_note}`
    : `${captionText}${captionExact}`;
  const caption = captionText ? (
    <span className="text-xs text-fg-tertiary truncate max-w-[14rem] max-sm:max-w-full" title={captionTitle}>
      {captionText}
    </span>
  ) : null;
  // "Not reviewed in N days" (#2244), for every viewer who sees the status.
  // A lane's pin has one too (#2248); a computed value never does. A lane
  // always gets the compact "Nd" form: its label panel, a collapsed lane and
  // the phone lane header are too narrow for the sentence (ux-review, #2248).
  const reviewCue = display.value === "none" ? null : healthReviewCue({
    ...fields, health_review_due_at, health_status_changed_at,
  });
  const reviewBadge = reviewCue ? <HealthReviewCueBadge cue={reviewCue} compact={isLane ? true : collapseLabel ? "below-md" : false} actionable={canEdit && !demoMode} /> : null;
  // Always mounted, so a change of its text is announced (frontend/CLAUDE.md § Inline status messages).
  const liveRegion = <span role="status" aria-live="polite" className="sr-only">{announcement}</span>;

  const open = anchorRect !== null;
  // #3593: the board header draws its pill anew across 600px, so focus has to be able to follow it.
  const popoverId = useId();
  const triggerProps = { controls: open ? popoverId : undefined, focusKey: focusKey ?? (entityKind === "board" ? "health" : undefined) };
  const openFromTrigger = () => {
    if (savingRef.current) return;
    if (open) { close(false); return; }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (rect) setAnchorRect(rect);
  };
  const popover = (readOnly: boolean) => open && (
    <HealthStatusPopover
      id={popoverId}
      entityKind={entityKind}
      entityName={entityName}
      parentName={parentName}
      anchorRect={anchorRect}
      triggerRef={triggerRef}
      attached={attachedMenu}
      phoneSheet={phoneSheet}
      phoneScope={phoneScope}
      onDismiss={close}
      onSave={save}
      mode={mode}
      onConfirm={detailed && onConfirm ? confirm : undefined}
      fetchHistory={detailed ? fetchHistory : undefined}
      readOnly={readOnly}
      datePrefs={datePrefs}
      reviewCue={reviewCue}
      {...fields}
      health_status_changed_at={health_status_changed_at}
      health_status_changed_by={health_status_changed_by}
      health_status_note={health_status_note}
      auto={auto}
      onRecompute={readOnly ? undefined : onRecompute}
    />
  );

  if (!canEdit) {
    // #2245: an auto entity that has been computed shows its pill even with
    // no value ("No open cards"), so a non-admin can read why.
    // The board header opts in (#2450): the reference shows the "No status" pill to every viewer there.
    if (display.value === "none" && !(auto && auto.computedAt) && !showUnsetToReaders) return liveRegion;
    // An unset value with no auto facts has nothing to read, so a reader's "No status" pill (#2450) stays a static
    // display rather than a trigger for a near-empty popover.
    const nothingToRead = display.value === "none" && !(auto && auto.computedAt);
    if (!nothingToRead && ((detailed && fetchHistory) || auto)) {
      // Non-admins get a trigger that opens a read-only popover with the
      // history (#2242), never a greyed-out control.
      return (
        <>
          <HealthStatusPill
            ref={triggerRef}
            value={display.value}
            inheritedFrom={display.inheritedFrom}
            collapseLabel={collapseLabel}
            scope={scope}
            shapeOnly={shapeOnly}
            srPrefix={srPrefix}
            expanded={open}
            {...triggerProps}
            title={healthTitle(display, "readonly", attribution, health_status_source, entityKind, auto)}
            {...pillAuto}
            className={className}
            onClick={openFromTrigger}
          />
          {reviewBadge}
          {caption}
          {liveRegion}
          {popover(true)}
        </>
      );
    }
    return (
      <>
        <HealthStatusPill
          value={display.value}
          inheritedFrom={display.inheritedFrom}
          collapseLabel={collapseLabel}
          scope={scope}
          shapeOnly={shapeOnly}
          srPrefix={srPrefix}
          title={healthTitle(display, "static", attribution, health_status_source, entityKind, auto)}
          {...pillAuto}
          className={className}
        />
        {reviewBadge}
        {caption}
        {liveRegion}
      </>
    );
  }

  const toggle = () => {
    if (demoMode) return;
    openFromTrigger();
  };
  return (
    <>
      {trigger === "icon" ? (
        // The shared Tooltip, not a native title: a title never shows on keyboard focus or touch (#3068).
        <Tooltip content={demoMode ? healthTitle(display, "demo") : "Set health status"} disabled={open}>
          <button
            ref={triggerRef}
            type="button"
            onClick={toggle}
            aria-label={isLane ? `Set health status for lane ${entityName}` : `Set health status for ${entityName}`}
            aria-haspopup={demoMode ? undefined : "dialog"}
            aria-expanded={demoMode ? undefined : open}
            aria-controls={triggerProps.controls}
            data-focus-key={triggerProps.focusKey}
            aria-disabled={demoMode ? true : undefined}
            // 24px hit target (WCAG 2.5.8) around the 16px glyph.
            className={`inline-flex items-center justify-center min-w-6 min-h-6 text-fg-tertiary hover:text-fg rounded shrink-0 focus:outline-none focus:ring-2 focus:ring-primary-emphasis opacity-0 group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100 transition ${open ? "opacity-100" : ""} ${demoMode ? "cursor-not-allowed" : ""} ${className}`}
          >
            <UnsetHealthIcon />
          </button>
        </Tooltip>
      ) : (
        <HealthStatusPill
          ref={triggerRef}
          value={display.value}
          inheritedFrom={display.inheritedFrom}
          collapseLabel={collapseLabel}
          scope={scope}
          shapeOnly={shapeOnly}
          srPrefix={srPrefix}
          expanded={open}
          {...triggerProps}
          ariaDisabled={demoMode}
          title={healthTitle(display, demoMode ? "demo" : "interactive", attribution, health_status_source, entityKind, auto)}
          {...pillAuto}
          className={className}
          onClick={toggle}
        />
      )}
      {reviewBadge}
      {caption}
      {liveRegion}
      {popover(false)}
    </>
  );
}
