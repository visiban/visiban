import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useEscapeStack } from "../../hooks/useEscapeStack";
import type { BoardUser, CardChecklistItem } from "../../types";
import Avatar from "../Common/Avatar";
import { avatarVisibleText } from "../Common/avatarText";
import SelectedCheck from "../Common/SelectedCheck";
import { userDisplayName } from "../../types";
import { isPlausibleDateInput, onPageHide } from "../../utils/date";
import { buttonClasses } from "../Page/buttonClasses";

/** The two always-visible trailing controls on a checklist row (#445, design § 5).
 *
 * Always visible rather than hover-revealed so an occasional user finds them
 * (the #371 logic). A user who cannot edit the item sees only the values that
 * are set, as plain text. The assignee button opens a member picker limited to the
 * board's assignable members (the server enforces the same set); the due
 * button opens today's native date input until #243 ships the styled picker.
 */
interface Props {
  item: CardChecklistItem;
  /** Assignable members only (`isAssignableMember`). */
  members: BoardUser[];
  /** False for viewers and for items the user may not modify (creator-only gate). */
  canEdit: boolean;
  /** `YYYY-MM-DD` in the viewer's timezone. */
  today: string;
  /** A promise of `false` says the save was refused. */
  onSave: (patch: { assignee_id?: number | null; due_date?: string | null }) => void | Promise<boolean>;
}

const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS_SHORT = MONTHS_LONG.map((m) => m.slice(0, 3));

function dayParts(iso: string): [number, number] {
  const [, m, d] = iso.split("-").map(Number);
  return [m - 1, d];
}

export function formatChecklistDue(iso: string, long = false): string {
  const [m, d] = dayParts(iso);
  return `${(long ? MONTHS_LONG : MONTHS_SHORT)[m]} ${d}`;
}

// Fixed 24px minimum target in both axes (frontend/CLAUDE.md "Checklist item
// trailing controls"). Tone is passed separately so an element never carries
// two competing text-* utilities.
const CONTROL_BASE =
  "shrink-0 inline-flex items-center justify-center gap-1 rounded px-1 h-6 min-w-6 max-sm:h-11 max-sm:min-w-11 text-xs transition " +
  "focus:outline-none focus:ring-2 focus:ring-primary-emphasis";
const NEUTRAL_TONE = "text-fg-tertiary group-hover:text-fg-secondary hover:text-fg hover:bg-surface-hover";
const DANGER_TONE = "text-danger hover:bg-surface-hover";

/** Values sent and not over yet, oldest first (#3523). A pick is compared with the newest, or else with the saved value. */
function useSending<T>() {
  const list = useRef<{ value: T }[]>([]);
  return {
    newest: (saved: T) => (list.current.length ? list.current[list.current.length - 1].value : saved),
    /** Returns what takes this send off the list once it is saved or refused. */
    add: (value: T) => {
      const mine = { value };
      list.current.push(mine);
      return () => { list.current.splice(list.current.indexOf(mine), 1); };
    },
  };
}

export default function ChecklistItemControls({ item, members, canEdit, today, onSave }: Props) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [dateOpen, setDateOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const assigneeButtonRef = useRef<HTMLButtonElement>(null);
  // Escape unmounts the date input, and some browsers fire blur on unmount;
  // the flag keeps that blur from saving the value the user just abandoned.
  const dateCancelledRef = useRef(false);
  const [dateDraft, setDateDraft] = useState<string | null>(null);
  const [dateBase, setDateBase] = useState("");
  const dateInputRef = useRef<HTMLInputElement>(null);
  const theirsRef = useRef<HTMLButtonElement>(null);
  const dateButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) setPickerOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [pickerOpen]);

  const assignee = item.assignee;
  const assigneeName = assignee ? userDisplayName(assignee) : null;
  // Someone who can't be assigned any more (left the board, a viewer, or a
  // deactivated account) keeps the assignment (same rule as a card's assignee);
  // the row says so instead of silently showing them as assignable.
  const notAssignable = assignee != null && !members.some((m) => m.id === assignee.id);
  const assignedText = assigneeName
    ? `Assigned to ${assigneeName}${notAssignable ? " (can no longer be assigned)" : ""}`
    : null;
  // Lead with the avatar initials the button paints (WCAG 2.5.3, #2467); a photo paints none.
  const assigneeInitials = avatarVisibleText(assignee);
  const assigneeLabel = assignedText ? `${assigneeInitials ? `${assigneeInitials}, ` : ""}${assignedText}. Change assignee for ${item.text}` : `Assign ${item.text}`;

  const overdue = item.due_date != null && !item.is_checked && item.due_date < today;
  const dueText = item.due_date ? `Due ${formatChecklistDue(item.due_date, true)}${overdue ? ", overdue" : ""}` : null;
  const dueLabel = dueText ? `${dueText}. Change due date for ${item.text}` : `Set due date for ${item.text}`;
  const dueTone = overdue ? DANGER_TONE : NEUTRAL_TONE;

  const closePicker = () => {
    setPickerOpen(false);
    assigneeButtonRef.current?.focus();
  };
  // Escape goes through the stack, never an onKeyDown: the document-level stack
  // fires after React's handler, so without an entry the card panel closes too.
  // 34.5 / 34.6 sit above the panel close (30) and clear every integer card tier
  // (frontend/CLAUDE.md, Escape priority inside the card detail panel).
  useEscapeStack(() => {
    if (!pickerOpen) return false;
    closePicker();
  }, 34.5);
  useEscapeStack(() => {
    if (!dateOpen) return false;
    dateCancelledRef.current = true;
    // flushSync: the date button must be back before focus can return to it.
    flushSync(() => {
      setDateOpen(false);
      setDateDraft(null);
    });
    dateButtonRef.current?.focus();
  }, 34.6);
  // #3523: so that putting the saved person back while another pick is on its way is sent.
  const sendingAssignee = useSending<number | null>();
  const choose = (id: number | null) => {
    closePicker();
    if (id === sendingAssignee.newest(assignee?.id ?? null)) return;
    const over = sendingAssignee.add(id);
    // A refused pick can end before an older one, which is then the one still on its way.
    void Promise.resolve(onSave({ assignee_id: id })).finally(over);
  };

  // #3466: the date being edited, and the saved date when the edit began. A value changed elsewhere under
  // an edit is announced; leaving the field still saves, the unmount and page-hide flush does not.
  const saved = item.due_date ?? "";
  const savedRef = useRef(saved);
  savedRef.current = saved;
  // Dates sent and not yet seen back, oldest first: the reply to one is not a change elsewhere.
  const sentDatesRef = useRef<string[]>([]);
  const changedElsewhere =
    dateOpen && dateDraft !== null && saved !== dateBase && dateDraft !== saved && !sentDatesRef.current.includes(saved);
  // Our own save has landed: an edit begun before it now starts from it.
  useLayoutEffect(() => {
    const at = sentDatesRef.current.indexOf(saved);
    if (at < 0) return;
    sentDatesRef.current.splice(0, at + 1);
    setDateBase(saved);
  }, [saved]);
  // #3523: the dates still on their way, as for the assignee above.
  const sendingDate = useSending<string>();
  const newestDate = () => sendingDate.newest(saved);
  const saveDate = (value: string) => {
    sentDatesRef.current.push(value);
    const over = sendingDate.add(value);
    void Promise.resolve(onSave({ due_date: value || null })).then((ok) => {
      over();
      // Refused, or already the saved date (put back, and `saved` never moved): it will not be seen coming back,
      // so someone else setting the same date is still announced.
      const at = sentDatesRef.current.indexOf(value);
      if ((ok === false || value === savedRef.current) && at >= 0) sentDatesRef.current.splice(at, 1);
    });
  };
  const closeDate = () => {
    setDateOpen(false);
    setDateDraft(null);
  };
  /** Leaving the field: saves what was picked, never per keystroke. */
  const commitDate = () => {
    const cancelled = dateCancelledRef.current;
    dateCancelledRef.current = false;
    // A half-entered date reads as "" with badInput set: not a request to clear the date.
    const partial = dateInputRef.current?.validity?.badInput;
    closeDate();
    if (!cancelled && !partial && dateDraft !== null && dateDraft !== newestDate()) saveDate(dateDraft);
  };
  // Leaving without a blur (the card closing; the page hidden or unloaded, where unmount effects do not
  // run) saves the picked date, as the card's due date does (#3363). Only a whole date.
  const dateFlushRef = useRef<() => void>(() => {});
  dateFlushRef.current = () => {
    if (!dateOpen || !canEdit || dateCancelledRef.current || changedElsewhere) return;
    if (dateDraft === null || dateDraft === newestDate() || !isPlausibleDateInput(dateDraft)) return;
    // visibilitychange and pagehide can both fire before the next render renews this function.
    dateFlushRef.current = () => {};
    // Removing a focused input can blur it: that blur must not send the same date again.
    dateCancelledRef.current = true;
    closeDate();
    saveDate(dateDraft);
  };
  useEffect(() => {
    const stop = onPageHide(() => dateFlushRef.current());
    return () => { stop(); dateFlushRef.current(); };
  }, []);

  const dueContent = item.due_date ? (
    <span>{overdue && <span aria-hidden="true">⚑ </span>}{formatChecklistDue(item.due_date)}</span>
  ) : null;

  // Read-only users (viewers, or members on an item they did not create) never
  // see a dimmed control they cannot use: an empty value renders nothing, a set
  // value renders as plain text (frontend/CLAUDE.md, #445 ux-review).
  if (!canEdit) {
    return (
      <>
        {assignee && assignedText && (
          <span className="shrink-0 inline-flex items-center justify-center h-6 min-w-6" title={assignedText}>
            <Avatar user={assignee} size="xs" className={notAssignable ? "opacity-60" : ""} />
            <span className="sr-only">{assignedText}</span>
          </span>
        )}
        {dueContent && dueText && (
          <span className={`shrink-0 inline-flex items-center h-6 px-1 text-xs ${overdue ? "text-danger" : "text-fg-tertiary group-hover:text-fg-secondary"}`} title={dueText}>
            <span aria-hidden="true">{dueContent}</span>
            <span className="sr-only">{dueText}</span>
          </span>
        )}
      </>
    );
  }

  // A former member stays selected by name, like the card's assignee picker
  // (#1714), so "Unassigned" is never marked pressed for an assigned item.
  const options = [
    { id: null as number | null, name: "Unassigned" },
    ...members.map((m) => ({ id: m.id as number | null, name: userDisplayName(m) })),
    ...(assignee && notAssignable
      ? [{ id: assignee.id as number | null, name: `${userDisplayName(assignee)} (can no longer be assigned)` }]
      : []),
  ];
  const selectedIndex = options.findIndex((o) => o.id === (assignee?.id ?? null));

  return (
    <>
      <div className="relative" ref={pickerRef}>
        <button
          ref={assigneeButtonRef}
          type="button"
          className={`${CONTROL_BASE} ${NEUTRAL_TONE}`}
          aria-label={assigneeLabel}
          title={assigneeLabel}
          aria-haspopup="true"
          aria-expanded={pickerOpen}
          onClick={() => setPickerOpen((o) => !o)}
        >
          {assignee ? (
            <Avatar user={assignee} size="xs" className={notAssignable ? "opacity-60" : ""} />
          ) : (
            <svg aria-hidden="true" className="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5}>
              <circle cx="10" cy="7" r="3" />
              <path d="M4 17c0-3.3 2.7-5 6-5s6 1.7 6 5" strokeLinecap="round" />
            </svg>
          )}
        </button>
        {pickerOpen && (
          // A plain list of toggle buttons (aria-pressed), not a listbox: a
          // listbox option may not contain a button (#445 ux-review).
          <ul
            ref={listRef}
            aria-label={`Assignee for ${item.text}`}
            className="absolute right-0 z-20 mt-1 w-48 max-h-60 overflow-auto bg-surface border border-line rounded-md shadow-lg py-1"
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const buttons = Array.from(listRef.current?.querySelectorAll("button") ?? []);
              const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
              const next = e.key === "ArrowDown" ? Math.min(buttons.length - 1, at + 1) : Math.max(0, at - 1);
              buttons[next]?.focus();
            }}
          >
            {options.map((opt, i) => {
              const selected = i === selectedIndex;
              return (
                <li key={opt.id ?? "none"}>
                  <button
                    type="button"
                    aria-pressed={selected}
                    autoFocus={selected}
                    className="w-full max-sm:min-h-11 flex items-center gap-2 text-left px-3 py-1.5 text-sm text-fg-secondary hover:bg-surface-hover focus:outline-none focus:ring-2 focus:ring-inset focus:ring-primary-emphasis"
                    onClick={() => choose(opt.id)}
                  >
                    <SelectedCheck selected={selected} testId="checklist-assignee-check" slotClassName="w-3 shrink-0 inline-flex" />
                    <span className="min-w-0 break-words">{opt.name}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {dateOpen ? (
        <>
          <input
            ref={dateInputRef}
            type="date"
            autoFocus
            aria-label={dueLabel}
            // The date on its way, or picking the saved one back would be no change to the input.
            value={dateDraft ?? newestDate()}
            className="shrink-0 text-xs bg-surface border border-line rounded px-1 h-6 max-sm:h-11 text-fg-secondary focus:outline-none focus:ring-2 focus:ring-primary-emphasis"
            onChange={(e) => {
              if (dateDraft === null) setDateBase(saved);
              setDateDraft(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.currentTarget.blur();
              }
            }}
            // With their date in the notice, moving to Use theirs is not leaving the field.
            onBlur={(e) => { if (!(changedElsewhere && e.relatedTarget && e.relatedTarget === theirsRef.current)) commitDate(); }}
          />
          {/* Its own line under the row (the row wraps while this shows). */}
          <div
            data-date-notice={changedElsewhere ? "" : undefined}
            className={changedElsewhere ? "order-last basis-full flex flex-wrap items-center justify-end gap-2" : "sr-only"}
          >
            <p role="status" className="break-words text-xs text-warning-on-tint">
              {changedElsewhere ? `${item.due_date ? `Changed elsewhere to "${formatChecklistDue(item.due_date, true)}".` : "Cleared elsewhere."} Saving replaces it.` : ""}
            </p>
            {changedElsewhere && (
              <button
                ref={theirsRef}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => { setDateDraft(null); dateInputRef.current?.focus(); }}
                onBlur={(e) => { if (e.relatedTarget !== dateInputRef.current) commitDate(); }}
                className={buttonClasses("quiet")}
              >
                Use theirs
              </button>
            )}
          </div>
        </>
      ) : (
        <button
          ref={dateButtonRef}
          type="button"
          className={`${CONTROL_BASE} ${dueTone}`}
          aria-label={dueLabel}
          title={dueLabel}
          onClick={() => {
            dateCancelledRef.current = false;
            setDateDraft(null);
            setDateOpen(true);
          }}
        >
          {dueContent ?? (
            <svg aria-hidden="true" className="w-4 h-4" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5}>
              <rect x="3.5" y="4.5" width="13" height="12" rx="1.5" />
              <path d="M3.5 8.5h13M7 3v3M13 3v3" strokeLinecap="round" />
            </svg>
          )}
        </button>
      )}
    </>
  );
}
