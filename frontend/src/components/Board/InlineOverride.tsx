import { useEffect, useRef, useState } from "react";
import { canOverride, inlineOverrideCopy, type InlineOverrideAction, type OverrideEligibility } from "../../utils/forceOverride";
import OverrideReasonForm from "./OverrideReasonForm";

interface Props {
  action: InlineOverrideAction;
  /** From `overrideEligibility`. Nothing is rendered for a viewer who has no override. */
  eligibility: OverrideEligibility;
  /** The refusal itself needs a reason (entry requirements). The assignee basis always does. */
  needsReason?: boolean;
  busy: boolean;
  onForce: (reason?: string) => void;
  /** Id of the message that says what was refused. */
  describedBy: string;
  /** The Escape level of the reason box, above the surface it sits in. */
  escapePriority: number;
  /** The host hides its own competing buttons while the reason box is open: they would drop the typed text. */
  onReasonOpenChange?: (open: boolean) => void;
}

/**
 * "Unarchive anyway" and "Raise to 5 anyway" (#3663): the override of a refusal that is shown in place and is not a
 * move. Same rights, link and reason box as "Move anyway". The host unmounts it when the refusal is gone.
 */
export default function InlineOverride({ action, eligibility, needsReason = false, busy, onForce, describedBy, escapePriority, onReasonOpenChange }: Props) {
  const [reasonOpen, setReasonOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const refocusTrigger = useRef(false);
  useEffect(() => {
    if (reasonOpen || !refocusTrigger.current) return;
    refocusTrigger.current = false;
    triggerRef.current?.focus();
  }, [reasonOpen]);
  const onOpenChangeRef = useRef(onReasonOpenChange);
  onOpenChangeRef.current = onReasonOpenChange;
  // The right can go while the box is open (a role change, a reassignment): then nothing is drawn.
  const allowed = canOverride(eligibility);
  useEffect(() => {
    if (!reasonOpen || !allowed) return;
    onOpenChangeRef.current?.(true);
    return () => onOpenChangeRef.current?.(false);
  }, [reasonOpen, allowed]);
  if (!canOverride(eligibility)) return null;
  const copy = inlineOverrideCopy(action);
  const reasonFirst = needsReason || eligibility.kind === "assignee";
  return (
    <div data-inline-override="" className="w-full">
      {reasonFirst && reasonOpen ? (
        <OverrideReasonForm
          busy={busy}
          submitLabel={copy.label}
          busyLabel={copy.pending}
          escapePriority={escapePriority}
          onSubmit={onForce}
          onCancel={() => { refocusTrigger.current = true; setReasonOpen(false); }}
        />
      ) : (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => { if (busy) return; if (reasonFirst) setReasonOpen(true); else onForce(); }}
          aria-disabled={busy}
          aria-describedby={describedBy}
          className="max-w-full break-words max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11 text-left text-xs text-warning hover:text-warning underline transition focus:outline-none focus:ring-2 focus:ring-primary-emphasis rounded aria-disabled:opacity-40 aria-disabled:cursor-not-allowed"
        >{busy ? copy.pending : `${copy.label} (${eligibility.kind} override)`}</button>
      )}
    </div>
  );
}
