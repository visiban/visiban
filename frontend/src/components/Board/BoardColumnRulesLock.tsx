import { useId, useRef, useState } from "react";
import { useIsPhoneViewport } from "../../hooks/useIsPhoneViewport";

/**
 * Board settings › Rules & limits, beside the stale threshold (#3174): "Always show column rules on this
 * board" (`Board.always_show_column_rules`). On, members can't hide the rules with their own View › Show
 * column rules switch here (`resolveColumnRules`: the lock decides first). Saves as soon as it changes; a
 * failed save puts the box back and says so. Read-only for anyone but a board admin.
 */
export default function BoardColumnRulesLock({ checked, isAdmin, onChange }: {
  checked: boolean;
  isAdmin: boolean;
  onChange: (next: boolean) => Promise<void>;
}) {
  const id = useId();
  // The switch is View › Show column rules on a desktop and Board actions › Show column rules below 600px (#3233, #3253), and only on the Board tab in Cards view (#3534), so both paths say Cards view and the phone path also says the Board tab.
  const switchPath = useIsPhoneViewport("board") ? "Board actions" : "View";
  const [pending, setPending] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const value = pending ?? checked;
  // #3174: a ref, not just `pending`, so a second click in the same tick is ignored too.
  const saving = useRef(false);
  const change = async (next: boolean) => {
    // While a save is in flight the box is aria-disabled, not disabled (which would drop focus): ignore changes.
    if (saving.current) return;
    saving.current = true;
    setPending(next);
    setError(null);
    try {
      await onChange(next);
    } catch {
      setError("Couldn't save. Try again.");
    } finally {
      saving.current = false;
      setPending(null);
    }
  };
  return (
    <section aria-labelledby={`${id}-heading`} data-testid="board-column-rules-lock">
      <h3 id={`${id}-heading`} className="text-xs font-semibold text-fg-tertiary uppercase tracking-wide mb-2">Column rules</h3>
      {isAdmin ? (
        <label className="flex items-start gap-2 text-sm text-fg cursor-pointer max-sm:min-h-11">
          <input
            type="checkbox"
            checked={value}
            aria-disabled={pending !== null ? true : undefined}
            aria-describedby={`${id}-hint`}
            onChange={(e) => void change(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded accent-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
          />
          Always show column rules on this board
        </label>
      ) : (
        // Anyone but a board admin reads the setting; a disabled checkbox would look like a control they lack.
        <p className="text-sm text-fg" aria-describedby={`${id}-hint`} data-testid="board-column-rules-lock-value">
          Always show column rules on this board: {checked ? "On" : "Off"}
        </p>
      )}
      <p id={`${id}-hint`} className="mt-1 text-xs text-fg-secondary">
        {/* #3174: "can't hide" is true only while the lock is on; off, each person's own switch decides. */}
        {value ? "Members can't hide them here. " : `Off, each person chooses with ${switchPath} › Show column rules${switchPath === "View" ? " (in Cards view)" : " (on the Board tab, in Cards view)"}. `}
        What decides this: this board&apos;s lock if set, otherwise each person&apos;s own switch.
      </p>
      <p role="alert" className={error ? "mt-1 text-xs text-danger" : "sr-only"}>{error}</p>
    </section>
  );
}
