/**
 * #3126 — the top of a phone sheet (Lanes, View, Lane order, the switcher, health, Board actions ⋮): a grab handle, the trigger's label as the title,
 * and a 44px Close. The sheets share it, and PHONE_SHEET_PANEL, so they cannot drift apart in size or copy.
 * The Filters sheet keeps its own draggable handle (#2697), which grows the sheet to full height.
 */
export const PHONE_SHEET_PANEL =
  "fixed inset-x-0 bottom-0 z-50 max-h-[85dvh] overflow-y-auto rounded-t-xl bg-surface border-t border-line-strong shadow-xl px-4 pb-[max(1rem,env(safe-area-inset-bottom))] [&_kbd]:hidden";

/** The scrim under a phone sheet; a press on it closes the sheet. */
export const PHONE_SHEET_SCRIM = "fixed inset-0 z-40 bg-backdrop/60";

/**
 * Sticky (#3124 ux-review), so Close stays in reach while a long sheet scrolls. `titleId` names the dialog through
 * `aria-labelledby` (never an `aria-label` beside the visible title).
 */
export default function PhoneSheetHeader({ title, onClose, titleId }: { title: string; onClose: () => void; titleId?: string }) {
  return (
    <div className="sticky top-0 z-10 bg-surface pt-2 pb-1" data-testid="phone-sheet-header">
      <div aria-hidden="true" data-testid="phone-sheet-handle" className="mx-auto mb-1 h-1 w-10 rounded-full bg-line-strong" />
      <div className="flex items-center justify-between gap-2">
        <h2 id={titleId} className="min-w-0 text-base font-semibold text-fg">{title}</h2>
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="min-h-11 min-w-11 -mr-3 rounded text-fg-secondary hover:text-fg hover:bg-surface-hover flex items-center justify-center focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          <svg aria-hidden="true" className="w-3.5 h-3.5" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round"><path d="M3 3l8 8M11 3l-8 8" /></svg>
        </button>
      </div>
    </div>
  );
}
