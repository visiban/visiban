import { useEffect, useRef } from "react";
import type { ColumnPolicy } from "../../types";
import { useDropdownEscape } from "../../hooks/useDropdownEscape";
import { useAnchoredPlacement, POPOVER_VIEWPORT_MARGIN, visibleMaxHeight, clampLeftToVisible } from "../../hooks/useAnchoredPlacement";
import { useOverflowFade } from "../../hooks/useOverflowFade";
import { POLICY_MODE_LABEL } from "../../utils/columnPolicy";
import { CLASS_LIMITS_SHOWN_ONLY, classLimitReading, type ClassLimitRow } from "../../utils/classLimits";
import { WarningIcon } from "../Common/StatusIcons";

interface Props {
  columnName: string;
  /** Null on a column that has only class limits (#1103). */
  policy: ColumnPolicy | null;
  /** The column's class of service limits (#1103), from `classLimitRows`; empty for none. */
  classRows?: readonly ClassLimitRow[];
  /** Whether the board enforces WIP limits; off, the class limits say they are only shown. */
  classLimitsEnforced?: boolean;
  anchorRect: DOMRect;
  /** Admin only — omit for everyone else (no greyed-out control). */
  onEdit?: () => void;
  /** Admin only: opens Column settings on its limits. Shown with the class limits. */
  onEditLimits?: () => void;
  onDismiss: () => void;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
}

const PANEL_WIDTH = 340;

function CriteriaSection({ heading, items }: { heading: string; items: string[] }) {
  return (
    <section className="px-3 py-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary mb-1">{heading}</h3>
      {items.length === 0 ? (
        <p className="text-xs text-fg-tertiary italic">No criteria yet.</p>
      ) : (
        <ul className="flex flex-col gap-1">
          {items.map((text, i) => (
            <li key={i} className="flex items-start gap-2 text-sm text-fg-secondary">
              <span aria-hidden="true" className="mt-1.5 w-1 h-1 rounded-full bg-fg-tertiary shrink-0" />
              <span className="min-w-0 break-words">{text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** One line per limited class (#1103), its state in words as well as tone. */
function ClassLimitsSection({ rows, enforced }: { rows: readonly ClassLimitRow[]; enforced: boolean }) {
  return (
    <section className="px-3 py-2" data-testid="policy-class-limits">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-tertiary mb-1">Class limits</h3>
      <ul className="flex flex-col gap-1">
        {rows.map((r) => (
          <li key={r.name} className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 break-words text-fg-secondary">{r.name}</span>{" "}
            <span className={`shrink-0 inline-flex items-center gap-1 tabular-nums ${r.state === "over" ? "text-warning-on-tint font-medium" : "text-fg"}`}>
              {r.state === "over" && <WarningIcon size={12} />}
              {classLimitReading(r)}
            </span>
          </li>
        ))}
      </ul>
      {!enforced && <p className="mt-1.5 text-xs text-fg-muted">{CLASS_LIMITS_SHOWN_ONLY}</p>}
    </section>
  );
}

/**
 * A column's written policy (#1101), opened from the header's Policy button.
 *
 * Read-only for everyone; an admin gets "Edit policy" in the footer, which
 * opens ColumnSettingsDialog on its Entering section (#3115). Placement, dismissal and the scroll
 * region follow the anchored-popover pattern (frontend/CLAUDE.md § Modals and
 * dialogs, #1455). Escape closes it before anything else on the board.
 */
export default function ColumnPolicyPopover({ columnName, policy, classRows = [], classLimitsEnforced = true, anchorRect, onEdit, onEditLimits, onDismiss, triggerRef }: Props) {
  const panelRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const top = useAnchoredPlacement(panelRef, {
    anchor: { top: anchorRect.top, bottom: anchorRect.bottom },
    deps: [policy?.entry.length, policy?.done.length, classRows.length],
    onResize: onDismiss,
    onOutsideScroll: onDismiss,
    opener: () => triggerRef.current,
  });

  useDropdownEscape(true, onDismiss, triggerRef);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onDismiss();
    };
    // Non-modal and untrapped: it also closes when keyboard focus leaves the
    // panel and its trigger (Tab past "Edit policy", Shift+Tab off the panel),
    // so it never floats over the board without focus in it.
    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onDismiss();
    };
    document.addEventListener("mousedown", handler);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("mousedown", handler);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [onDismiss, triggerRef]);

  // Focus after placement, never on the hidden measuring pass (#1455).
  const focusedRef = useRef(false);
  const placed = top !== null;
  useEffect(() => {
    if (!placed || focusedRef.current) return;
    focusedRef.current = true;
    const body = bodyRef.current;
    if (body && body.scrollHeight > body.clientHeight) body.focus();
    else panelRef.current?.focus();
  }, [placed]);

  const { moreBelow, onScroll } = useOverflowFade(bodyRef, [policy?.entry.length, policy?.done.length, classRows.length]);
  const left = clampLeftToVisible(anchorRect.left, PANEL_WIDTH);
  const edits = [
    ...(policy && onEdit ? [{ label: "Edit policy", open: onEdit }] : []),
    ...(classRows.length > 0 && onEditLimits ? [{ label: "Edit class limits", open: onEditLimits }] : []),
  ];

  return (
    <div
      ref={panelRef}
      role="dialog"
      tabIndex={-1}
      aria-label={`Column policy for ${columnName}`}
      className="fixed z-50 bg-surface border border-line-strong rounded-lg shadow-xl py-1 focus:outline-none max-sm:[&_button]:min-h-11"
      style={{
        top: top ?? 0,
        left,
        width: `min(${PANEL_WIDTH}px, calc(100vw - ${2 * POPOVER_VIEWPORT_MARGIN}px))`,
        visibility: top === null ? "hidden" : undefined,
      }}
    >
      <div className="flex items-center gap-2 px-3 py-1.5">
        <p className="text-sm font-medium text-fg truncate min-w-0" title={columnName}>{columnName} policy</p>
        {policy && (
          <span className="ml-auto shrink-0 text-xs font-medium px-2 py-0.5 rounded-full bg-surface-hover text-fg-secondary">
            {POLICY_MODE_LABEL[policy.mode]}
          </span>
        )}
      </div>
      <div className="relative">
        <div
          ref={bodyRef}
          onScroll={onScroll}
          tabIndex={0}
          role="region"
          aria-label="Policy criteria"
          className="relative overflow-y-auto focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
          style={{ maxHeight: visibleMaxHeight(2 * POPOVER_VIEWPORT_MARGIN, "6rem") }}
        >
          {policy && (
            <>
              <CriteriaSection heading="Entry criteria" items={policy.entry} />
              <div className="border-t border-line/60" />
              <CriteriaSection heading="Definition of done" items={policy.done} />
            </>
          )}
          {policy && classRows.length > 0 && <div className="border-t border-line/60" />}
          {classRows.length > 0 && <ClassLimitsSection rows={classRows} enforced={classLimitsEnforced} />}
        </div>
        {moreBelow && (
          <div aria-hidden="true" className="absolute bottom-0 left-0 right-0 h-8 bg-gradient-to-t from-surface to-transparent pointer-events-none" />
        )}
      </div>
      {edits.length > 0 && (
        <>
          <div className="border-t border-line my-1" />
          {edits.map(({ label, open }) => (
            <button
              key={label}
              type="button"
              onClick={() => { onDismiss(); open(); }}
              className="w-full text-left px-3 py-1.5 text-sm text-fg-secondary hover:bg-surface-hover rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            >
              {label}
            </button>
          ))}
        </>
      )}
    </div>
  );
}
