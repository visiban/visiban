import { useRef } from "react";
import { usePublishedHeight } from "../../hooks/usePublishedHeight";
import type { AdminUser, User } from "../../types";
import { appliesTo, type BulkAction } from "./useBulkUserActions";

/**
 * The selection bar of the admin Users page (#3185). Modeled on the board's BulkActionToolbar:
 * floating at the bottom on wider screens, a full-width bar docked to the bottom on phones. It
 * publishes its height as --bulk-toolbar-h, the variable the toast region floats above and the
 * Users list pads its bottom by, so the last row and the pager stay reachable.
 */
// `tail` is dropped below 360px so the four buttons fit two to a row on the narrowest phones.
const ACTIONS: { id: BulkAction; label: string; tail?: string; none: string; danger: boolean }[] = [
  { id: "deactivate", label: "Deactivate", none: "None of the selected accounts are active", danger: true },
  { id: "reactivate", label: "Reactivate", none: "None of the selected accounts are deactivated", danger: false },
  { id: "make_admin", label: "Make admin", none: "All of the selected accounts are already admins", danger: false },
  { id: "demote_admin", label: "Demote", tail: " admin", none: "None of the selected accounts are admins", danger: true },
];

const TOUCH = "h-9 max-sm:h-11 [@media(pointer:coarse)]:min-h-11";

interface Props {
  selected: AdminUser[];
  actor: Pick<User, "id" | "is_superuser">;
  message: string | null;
  onAction: (action: BulkAction) => void;
  onRefused: (reason: string) => void;
  onClear: () => void;
}

export default function UsersBulkBar({ selected, actor, message, onAction, onRefused, onClear }: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  usePublishedHeight(rootRef, "--bulk-toolbar-h");
  const count = selected.length;

  return (
    <div
      ref={rootRef}
      role="region"
      aria-label="Bulk actions"
      className="fixed z-40 bg-surface text-fg border-line shadow-2xl sm:bottom-4 sm:left-1/2 sm:-translate-x-1/2 sm:w-max sm:max-w-[calc(100%-2rem-env(safe-area-inset-left)-env(safe-area-inset-right))] sm:rounded-lg sm:border sm:px-4 sm:py-2.5 max-sm:inset-x-0 max-sm:bottom-0 max-sm:border-t max-sm:px-3 max-sm:pt-2 max-sm:pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      <div className="flex flex-wrap items-center gap-2 max-sm:grid max-sm:grid-cols-2">
        <span className="text-sm font-medium tabular-nums max-sm:col-span-1 max-sm:self-center">{count} selected</span>
        <span aria-hidden="true" className="hidden sm:block w-px h-5 bg-surface-active" />
        {ACTIONS.map((a) => {
          const n = selected.filter((u) => appliesTo(a.id, u, actor)).length;
          const enabled = n > 0;
          const reasonId = `bulk-none-${a.id}`;
          return (
            <span key={a.id} className="contents">
              <button
                type="button"
                aria-disabled={!enabled || undefined}
                aria-describedby={enabled ? undefined : reasonId}
                title={enabled ? undefined : a.none}
                onClick={() => (enabled ? onAction(a.id) : onRefused(a.none))}
                className={`${TOUCH} inline-flex items-center justify-center px-3 rounded text-sm font-medium border transition focus:outline-none focus:ring-2 ${
                  a.danger
                    ? "bg-surface border-danger/40 text-danger hover:bg-danger/20 hover:text-danger-on-tint aria-disabled:hover:bg-surface aria-disabled:hover:text-danger focus:ring-danger-emphasis"
                    : "bg-surface border-line-strong text-fg hover:bg-surface-hover aria-disabled:hover:bg-surface focus:ring-primary-emphasis"
                } aria-disabled:opacity-40 aria-disabled:cursor-not-allowed`}
              >
                {a.label}
                {a.tail && <span className="max-[359px]:hidden">{a.tail}</span>}
                {enabled && n < count && <span className="ml-1 tabular-nums">({n})</span>}
              </button>
              {!enabled && <span id={reasonId} className="sr-only">{a.none}</span>}
            </span>
          );
        })}
        <button
          type="button"
          aria-label="Clear selection"
          onClick={onClear}
          className="inline-flex items-center justify-center h-9 w-9 max-sm:h-11 max-sm:w-11 max-sm:col-start-2 max-sm:row-start-1 max-sm:justify-self-end [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 rounded text-fg-secondary hover:text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
        >
          <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      {/* Persistent slot (cards.md § Bulk operations): a refusal reason or the last run's summary. */}
      <p role="status" aria-live="polite" aria-atomic="true" title={message ?? undefined} className="text-xs text-fg-secondary empty:hidden mt-1 max-w-md line-clamp-2">{message ?? ""}</p>
    </div>
  );
}
