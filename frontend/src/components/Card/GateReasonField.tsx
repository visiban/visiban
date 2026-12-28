import { useId } from "react";
import { OVERRIDE_REASON_MAX_LENGTH } from "../../utils/forceOverride";

interface Props {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
}

/**
 * The optional reason for moving a card back a sub-column (#1102), in the two Move forms. Shown only while the chosen
 * place reopens a step; Move never waits for it. Same box, note and counter as `OverrideReasonForm`, whose reason is required.
 */
export default function GateReasonField({ value, onChange, disabled }: Props) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5" data-testid="gate-reason">
      <label htmlFor={id} className="text-sm font-medium text-fg-secondary">Reason (optional)</label>
      <textarea
        id={id}
        rows={2}
        maxLength={OVERRIDE_REASON_MAX_LENGTH}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        aria-describedby={`${id}-help`}
        className="w-full bg-surface-hover border border-line-strong rounded px-2 py-1 text-sm text-fg focus:outline-none focus:ring-2 focus:ring-primary-emphasis disabled:opacity-40"
      />
      <div id={`${id}-help`} className="flex justify-between gap-2 text-xs text-fg-tertiary">
        <span>Visible to everyone on this board.</span>
        <span>{value.length}/{OVERRIDE_REASON_MAX_LENGTH}</span>
      </div>
    </div>
  );
}
