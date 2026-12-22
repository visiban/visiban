import { useEffect, useId, useRef, useState } from "react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { NEXT_ACTION_LABEL, NEXT_ACTION_RULE, NEXT_ACTION_RULE_NO_CHILDREN, nextActionSourceLine, type NextAction } from "./nextAction";

export const NEXT_ACTION_MAX = 200;

/** Same tier as the other card-body field editors: Escape cancels the edit, never the sheet. */
const NEXT_ACTION_ESCAPE_PRIORITY = 41;

interface Props {
  action: NextAction;
  /** The typed value on the card ("" = none), what the field edits. */
  typed: string;
  canEdit: boolean;
  /** Whether this viewer may tick the source checklist item; its rule differs from editing the typed value (#3089). Defaults to `canEdit`. */
  canCheck?: (itemId: number) => boolean;
  /** Children or checklist still loading: no fallback is shown until they settle. */
  loading?: boolean;
  onSave: (value: string) => Promise<void>;
  /**
   * The children read the chain falls back to failed (#2905 States). With nothing found before it, the
   * panel shows the failure and Retry, never "Not set": an empty state would claim there is no next action.
   */
  failed?: boolean;
  /** The card can have children (its board allows them, or it already has some): the rule names the child-card step. Defaults to true, the full rule (#3287). */
  withChildren?: boolean;
  onRetry?: () => void;
  /** Ticks the checklist item the value came from. The card omits it for viewers and the panel also checks `canEdit`. */
  onCheckItem?: (itemId: number) => void;
}

/**
 * The first-screen "Next action" panel (#2893). The value is plain text, never a
 * link (the public demo allows this write, so it must not become a link surface).
 * Viewers see the value or "Not set" and no controls (hidden, not disabled).
 */
export function NextActionPanel({ action, typed, canEdit, canCheck, loading, onSave, onCheckItem, failed = false, onRetry, withChildren = true }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(typed);
  const [error, setError] = useState<string | null>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const errorId = useId();

  useEffect(() => {
    if (!editing) setDraft(typed);
  }, [typed, editing]);
  useEffect(() => {
    // Back to the trigger after an edit closes, never to <body>.
    if (!editing && returnFocus.current) {
      returnFocus.current = false;
      editButtonRef.current?.focus();
    }
  }, [editing]);

  const close = () => {
    returnFocus.current = true;
    setEditing(false);
  };

  useEscapeStack(() => {
    if (!editing) return false;
    setDraft(typed);
    setError(null);
    close();
    return true;
  }, NEXT_ACTION_ESCAPE_PRIORITY);

  const commit = async () => {
    const value = draft.trim();
    if (value === typed) {
      close();
      return;
    }
    try {
      setError(null);
      await onSave(value);
      close();
    } catch {
      // Keep the editor open with what they typed.
      setError("Couldn't save the next action. Please try again.");
    }
  };

  const source = nextActionSourceLine(action);
  const value = action.kind === "none" ? null : action.text;

  return (
    <section aria-labelledby="next-action-label" className="rounded-md border border-line bg-surface px-3 py-2.5" data-testid="next-action-panel">
      <h3 id="next-action-label" className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{NEXT_ACTION_LABEL}</h3>
      {editing ? (
        <>
          <input
            autoFocus
            aria-label={NEXT_ACTION_LABEL}
            aria-describedby={error ? errorId : undefined}
            maxLength={NEXT_ACTION_MAX}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
            onBlur={() => void commit()}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void commit();
              }
            }}
            placeholder="What happens next?"
            className="mt-1 w-full rounded border border-line bg-surface px-3 py-1.5 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent max-sm:min-h-11"
          />
          {error && <p id={errorId} role="alert" className="mt-1 text-xs text-danger">{error}</p>}
        </>
      ) : (
        <div className="mt-1 flex items-start gap-2">
          {action.kind === "checklist" && onCheckItem && (canCheck ? canCheck(action.item.id) : canEdit) && (
            <label className="-m-1 flex h-6 w-6 shrink-0 items-center justify-center max-sm:min-h-11 max-sm:min-w-11">
              {/* Controlled and always unchecked: a tick re-resolves the panel from
                  the checklist state, so a refused toggle never leaves it ticked. */}
              <input
                type="checkbox"
                checked={false}
                aria-label={`Mark done: ${action.text}`}
                className="h-4 w-4 accent-primary focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
                onChange={() => onCheckItem(action.item.id)}
              />
            </label>
          )}
          <p className="min-w-0 flex-1 break-words text-sm text-fg">
            {loading && action.kind !== "typed" ? (
              <span className="text-fg-muted">Loading…</span>
            ) : value ? (
              value
            ) : failed ? (
              <span className="flex flex-wrap items-center gap-2">
                <span role="alert" className="text-danger">Failed to load the next action. Please try again.</span>
                {onRetry && (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="inline-flex items-center rounded border border-line-strong px-2 py-0.5 text-xs font-medium text-fg hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-primary-emphasis max-sm:min-h-11 [@media(pointer:coarse)]:min-h-11"
                  >
                    Retry
                  </button>
                )}
              </span>
            ) : (
              <span className="text-fg-muted">Not set</span>
            )}
          </p>
          {canEdit && (
            <button
              ref={editButtonRef}
              type="button"
              aria-label={typed ? "Edit next action" : "Add next action"}
              onClick={() => setEditing(true)}
              className="shrink-0 rounded px-1.5 py-0.5 text-xs text-fg-secondary hover:bg-surface-hover hover:text-fg focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis max-sm:min-h-11 max-sm:min-w-11"
            >
              {typed ? "Edit" : "Add"}
            </button>
          )}
        </div>
      )}
      {source && !editing && <p className="mt-1 text-xs text-fg-muted">{source}</p>}
      <p className="mt-1.5 text-xs leading-snug text-fg-muted">{withChildren ? NEXT_ACTION_RULE : NEXT_ACTION_RULE_NO_CHILDREN}</p>
    </section>
  );
}
