import { useEffect, useId, useRef, useState } from "react";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import { useLateFailure } from "../../hooks/useLateFailure";
import { onPageHide } from "../../utils/date";
import { buttonClasses } from "../Page/buttonClasses";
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
  /** A save that failed after the panel unmounted, so its own error line cannot say so (#3508). */
  onLateFailure?: (err: unknown) => void;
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
export function NextActionPanel({ action, typed, canEdit, canCheck, loading, onSave: saveValue, onLateFailure, onCheckItem, failed = false, onRetry, withChildren = true }: Props) {
  const onSave = useLateFailure(saveValue, onLateFailure);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(typed);
  const [error, setError] = useState<string | null>(null);
  const [seen, setSeen] = useState(typed);
  const [conflict, setConflict] = useState(false);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const inputRef = useRef<HTMLInputElement>(null);
  // The last value this panel sent, whether that save is still on its way, and whether it saved.
  const lastSent = useRef<{ value: string; pending: boolean; saved: Promise<boolean> } | null>(null);
  // Values sent and not yet seen back or refused: an earlier one can land after a later one was sent.
  const sentValues = useRef(new Set<string>());
  // Typed in since the editor opened: a draft equal to the saved value is then a choice, not an untouched field.
  const [touched, setTouched] = useState(false);
  // #3361: a value saved elsewhere mid-edit replaces an untouched draft; a typed one is kept and flagged.
  if (typed !== seen) {
    setSeen(typed);
    if (editing) {
      // Our own save coming back is not a change elsewhere, and leaves the old value typed back since (#3484).
      const own = sentValues.current.has(typed);
      if (draft === seen && !(own && touched)) setDraft(typed);
      setConflict(draft !== seen && !own);
    }
  }
  // A sent value is accounted for once it has come back, so a teammate's later equal value is theirs.
  // After the render above, which has to see it while it lands (#3484).
  useEffect(() => {
    sentValues.current.delete(typed);
  }, [typed]);
  const changedElsewhere = conflict && draft.trim() !== typed;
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

  const commit = async (e?: React.FocusEvent) => {
    // Moving to "Use theirs" (or back into the field) must not save the typed value first.
    const next = e?.relatedTarget as HTMLElement | null | undefined;
    if (next && (next === inputRef.current || next.dataset.nextActionTheirs !== undefined)) return;
    const value = draft.trim();
    const pending = pendingSave();
    // Untouched is unchanged, even while another value is on its way (Escape, then Edit again).
    if (value === typed && (!pending || !touched)) {
      close();
      return;
    }
    // Typed on while the save was on its way: stay open, so the rest is saved by its own blur or on leaving.
    if (await (pending?.value === value ? pending.saved : send(value)) && draftRef.current.trim() === value) close();
  };

  // The draft is compared with the value on its way, else the saved one: typing the saved value back while
  // another is on its way is a change, or that other one would win (#3484).
  const pendingSave = () => (lastSent.current?.pending ? lastSent.current : null);

  const send = (value: string) => {
    const mine = { value, pending: true, saved: Promise.resolve(false) };
    lastSent.current = mine;
    sentValues.current.add(value);
    mine.saved = (async () => {
      try {
        setError(null);
        await onSave(value);
        return true;
      } catch {
        // Refused: it can never come back as our own.
        sentValues.current.delete(value);
        // Keep the editor open with what they typed. A newer save replaced this one: its own result counts.
        if (lastSent.current === mine) setError("Couldn't save the next action. Please try again.");
        return false;
      } finally {
        mine.pending = false;
      }
    })();
    return mine.saved;
  };

  // #3472: leaving without a blur (the card closing; the page hidden or unloaded, where unmount effects do not
  // run) saves the typed value, as a dimension's Next action does. Never a draft held against a change elsewhere,
  // and not one a blur has already sent.
  const flushRef = useRef<() => void>(() => {});
  flushRef.current = () => {
    const value = draft.trim();
    if (!canEdit || !editing || changedElsewhere || value === (touched ? pendingSave()?.value ?? typed : typed)) return;
    void send(value);
  };
  useEffect(() => {
    const stop = onPageHide(() => flushRef.current());
    return () => { stop(); flushRef.current(); };
  }, []);

  const source = nextActionSourceLine(action);
  const value = action.kind === "none" ? null : action.text;

  return (
    <section aria-labelledby="next-action-label" className="rounded-md border border-line bg-surface px-3 py-2.5" data-testid="next-action-panel">
      <h3 id="next-action-label" className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{NEXT_ACTION_LABEL}</h3>
      {editing ? (
        <>
          <input
            ref={inputRef}
            autoFocus
            aria-label={NEXT_ACTION_LABEL}
            aria-describedby={error ? errorId : undefined}
            maxLength={NEXT_ACTION_MAX}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setTouched(true);
              setError(null);
            }}
            onBlur={(e) => void commit(e)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void commit();
              }
            }}
            placeholder="What happens next?"
            className="mt-1 w-full rounded border border-line bg-surface px-3 py-1.5 text-sm text-fg-secondary placeholder-fg-muted focus:outline-none focus:ring-2 focus:ring-primary-emphasis focus:border-transparent max-sm:min-h-11"
          />
          <p id={errorId} role="alert" className={error ? "mt-1 text-xs text-danger" : "sr-only"}>{error}</p>
          <p role="status" className={changedElsewhere ? "mt-1 break-words text-xs text-warning-on-tint" : "sr-only"}>
            {changedElsewhere ? `${typed ? `Changed elsewhere to "${typed}".` : "Cleared elsewhere."} Saving replaces it.` : ""}
          </p>
          {changedElsewhere && (
            <button
              type="button"
              data-next-action-theirs=""
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { setDraft(typed); setConflict(false); inputRef.current?.focus(); }}
              onBlur={(e) => void commit(e)}
              className={buttonClasses("quiet")}
            >
              Use theirs
            </button>
          )}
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
              onClick={() => {
                // A save that finished before this edit says nothing about a change made during it.
                lastSent.current = pendingSave();
                sentValues.current = new Set(lastSent.current ? [lastSent.current.value] : []);
                setConflict(false);
                setTouched(false);
                setEditing(true);
              }}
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
