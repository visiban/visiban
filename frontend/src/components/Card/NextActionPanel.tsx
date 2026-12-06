import { useEffect, useState } from "react";
import { NEXT_ACTION_LABEL, NEXT_ACTION_RULE, nextActionSourceLine, type NextAction } from "./nextAction";

export const NEXT_ACTION_MAX = 200;

interface Props {
  action: NextAction;
  /** The typed value on the card ("" = none), what the field edits. */
  typed: string;
  canEdit: boolean;
  /** Children or checklist still loading: no fallback is shown until they settle. */
  loading?: boolean;
  onSave: (value: string) => Promise<void>;
  /** Ticks the checklist item the value came from. Absent for viewers. */
  onCheckItem?: (itemId: number) => void;
}

/**
 * The first-screen "Next action" panel (#2893). The value is plain text, never a
 * link (the public demo allows this write, so it must not become a link surface).
 */
export function NextActionPanel({ action, typed, canEdit, loading, onSave, onCheckItem }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(typed);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!editing) setDraft(typed);
  }, [typed, editing]);

  const commit = async () => {
    const value = draft.trim();
    setEditing(false);
    if (value === typed) return;
    try {
      setError(null);
      await onSave(value);
    } catch {
      setError("Couldn't save the next action. Please try again.");
      setDraft(typed);
    }
  };

  const source = nextActionSourceLine(action);
  const value = action.kind === "none" ? null : action.text;

  return (
    <section aria-labelledby="next-action-label" className="rounded-md border border-border bg-surface-raised px-3 py-2.5" data-testid="next-action-panel">
      <h2 id="next-action-label" className="text-xs font-semibold text-fg-muted">{NEXT_ACTION_LABEL}</h2>
      {editing ? (
        <input
          autoFocus
          aria-label={NEXT_ACTION_LABEL}
          maxLength={NEXT_ACTION_MAX}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void commit();
            } else if (e.key === "Escape") {
              e.stopPropagation();
              setDraft(typed);
              setEditing(false);
            }
          }}
          placeholder="What happens next?"
          className="mt-1 w-full rounded border border-border bg-surface px-2 py-1 text-sm text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        />
      ) : (
        <div className="mt-1 flex items-start gap-2">
          {action.kind === "checklist" && onCheckItem && canEdit && (
            <input
              type="checkbox"
              aria-label={`Mark done: ${action.text}`}
              className="mt-1 h-4 w-4 shrink-0"
              onChange={() => onCheckItem(action.item.id)}
            />
          )}
          <p className="min-w-0 flex-1 break-words text-sm text-fg">
            {loading && action.kind === "none" ? (
              <span className="text-fg-muted">Loading…</span>
            ) : value ? (
              value
            ) : (
              <span className="text-fg-muted">Not set</span>
            )}
          </p>
          {canEdit && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="shrink-0 rounded px-1.5 py-0.5 text-xs text-accent hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {typed ? "Edit" : "Type one"}
            </button>
          )}
        </div>
      )}
      {source && !editing && <p className="mt-1 text-xs text-fg-muted">{source}</p>}
      {error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}
      <p className="mt-1.5 text-[11px] leading-snug text-fg-muted">{NEXT_ACTION_RULE}</p>
    </section>
  );
}
