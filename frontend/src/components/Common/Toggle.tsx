import { useId, type Ref } from "react";

interface ToggleProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  // Opt-in alternative to `disabled` (#1159). Native `disabled` removes the
  // element from the tab order, so a reason shown alongside it (via
  // `aria-describedby`) is reachable only in screen-reader browse mode, never
  // by keyboard focus. `ariaDisabled` keeps the switch focusable and renders
  // `aria-disabled` instead of the native attribute; click and keyboard
  // (Space/Enter) activation are both ignored, and the same disabled visual
  // styling is kept. Use this whenever a disabled reason is shown next to the
  // switch; keep plain `disabled` everywhere else.
  ariaDisabled?: boolean;
  id?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  // A disabled control must still be able to say *why* it is disabled. Without
  // this passthrough the explanation is visible text with nothing tying it to
  // the switch, so a screen reader announces "dimmed" and no reason (#356).
  "aria-describedby"?: string;
  // Lets an inline destructive confirm return focus to the switch when it is
  // dismissed (see useConfirmFocusReturn, #1367).
  buttonRef?: Ref<HTMLButtonElement>;
  "data-testid"?: string;
  /** "lg" draws a 52x32 track for a settings list whose rows are the page's subject (#2891). */
  size?: "sm" | "lg";
}

export function Toggle({ checked, onChange, disabled, ariaDisabled, id, "aria-label": ariaLabel, "aria-labelledby": ariaLabelledBy, "aria-describedby": ariaDescribedBy, buttonRef, "data-testid": testId, size = "sm" }: ToggleProps) {
  const lg = size === "lg";
  const inertToActivation = disabled || ariaDisabled;
  return (
    <button
      ref={buttonRef}
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      aria-describedby={ariaDescribedBy}
      data-testid={testId}
      disabled={disabled}
      aria-disabled={ariaDisabled ? true : undefined}
      onClick={() => {
        // Guards both mouse click and keyboard activation: a native <button>
        // fires a click event for Space/Enter, so blocking here is enough —
        // no separate onKeyDown handler is needed (#1159).
        if (inertToActivation) return;
        onChange(!checked);
      }}
      // Desktop: the button is the 36x20 track. At max-sm the button grows to a 44x44 transparent hit
      // area (#2378, frontend/CLAUDE.md § Phone touch targets) and the inner span draws the same
      // 36x20 track, so the switch looks identical and only its tap target changes.
      className={`group/toggle relative inline-flex ${lg ? "h-8 w-[52px] max-sm:h-11" : "h-5 w-9 max-sm:h-11 max-sm:w-11"} shrink-0 items-center justify-center rounded-full focus:outline-none disabled:cursor-not-allowed disabled:opacity-40 ${
        ariaDisabled ? "cursor-not-allowed opacity-40" : ""
      }`}
    >
      <span
        className={`relative inline-flex ${lg ? "h-8 w-[52px]" : "h-5 w-9"} shrink-0 items-center rounded-full transition-colors group-focus/toggle:ring-2 group-focus/toggle:ring-primary-emphasis group-focus/toggle:ring-offset-1 ${
          checked ? "bg-primary" : "bg-switch-track-off"
        }`}
      >
        <span
          className={`inline-block ${lg ? "h-6 w-6" : "h-3.5 w-3.5"} rounded-full bg-switch-thumb shadow transition-transform ${
            checked ? (lg ? "translate-x-[24px]" : "translate-x-[18px]") : (lg ? "translate-x-[4px]" : "translate-x-[3px]")
          }`}
        />
      </span>
    </button>
  );
}

interface ToggleFieldProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
  /**
   * Forwarded to the inner Toggle's `ariaDisabled` (#1179): keeps the switch
   * focusable while inert, so a reason tied to it via `aria-describedby`
   * stays reachable by keyboard. The row's own click handler honors it too —
   * without that, clicking the LABEL TEXT next to an ostensibly inert switch
   * would still flip it. Optional and off by default, so existing consumers
   * are unaffected.
   */
  ariaDisabled?: boolean;
  "aria-describedby"?: string;
  /**
   * #1146 — an id for the description span, so another control (or the switch
   * itself, via `aria-describedby`) can reference it. Optional; omitted, the span
   * has no id, as before.
   */
  descriptionId?: string;
  labelSize?: "sm" | "xs";
}

export function ToggleField({ checked, onChange, label, description, disabled, ariaDisabled, "aria-describedby": ariaDescribedBy, descriptionId, labelSize = "sm" }: ToggleFieldProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const inert = disabled || ariaDisabled;

  return (
    <div className="flex items-center justify-between">
      {/* A real <label htmlFor> forwards clicks on the text to the switch (a native
          button is labelable), so the whole text area stays clickable while the
          switch itself is the only keyboard target — no click handler on a div (#1376).
          Its click goes through Toggle's own inert guard. */}
      <label
        htmlFor={id}
        className={`min-w-0 flex-1 pr-4 ${inert ? "cursor-not-allowed" : "cursor-pointer"}`}
      >
        <span id={labelId} className={`${labelSize === "xs" ? "text-xs" : "text-sm"} text-fg-secondary`}>{label}</span>
        {description && (
          <span id={descriptionId} className={`block ${labelSize === "xs" ? "text-xs" : "text-sm"} text-fg-muted mt-0.5`}>{description}</span>
        )}
      </label>
      <Toggle
        id={id}
        checked={checked}
        onChange={onChange}
        disabled={disabled}
        ariaDisabled={ariaDisabled}
        aria-labelledby={labelId}
        aria-describedby={ariaDescribedBy}
      />
    </div>
  );
}
