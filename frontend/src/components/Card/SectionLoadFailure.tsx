/**
 * The failed read of one card-detail section (#2905, spec #2893 § States): "Failed to load <what>. Please try
 * again." with Retry, in place of the section's empty state. Fixed copy: never the error's own text.
 *
 * `attempt` is the number of failures in a row. The failure stays on screen while a retry runs, so a second
 * failure would leave the alert's text unchanged and unannounced; the new key remounts it and it is spoken again.
 *
 * A successful retry unmounts the button: the host moves focus to something that stays before it reads again.
 */
export default function SectionLoadFailure({ what, attempt = 1, onRetry }: { what: string; attempt?: number; onRetry: () => void }) {
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs">
      <span key={attempt} role="alert" className="text-danger">Failed to load {what}. Please try again.</span>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center rounded border border-line-strong px-2 py-0.5 text-xs font-medium text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
      >
        Retry
      </button>
    </p>
  );
}
