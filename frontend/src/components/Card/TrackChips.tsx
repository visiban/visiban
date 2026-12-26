import type { CardTrackState } from "../../utils/stages";
import { checkStateLabel } from "../../utils/stages";
import { WarningIcon } from "../Common/StatusIcons";
import { attentionText, trackToneClass } from "../../utils/dimensionChips";

/** Set by the card face when the viewer can edit the card (#3491). Absent: the chips are plain text. */
export interface CheckChipEditing {
  onEdit?: (fieldId: number, trigger: HTMLButtonElement) => void;
  /** The check whose value list is open. */
  openId?: number | null;
  /** Checks whose picked value is being saved: drawn as picked, and inert until the reply. */
  pendingIds?: ReadonlySet<number>;
  /** Draws the editable look with no control: the drag overlay, which must keep the card's size. */
  editableLook?: boolean;
}

/**
 * One check's chip (#1920, #1922, #3491): a button when the viewer can edit the card, plain text otherwise.
 * A chip its swimlane marks not applicable is always plain text. The button has no `aria-label`: the card is
 * named from its content, and a label would replace the chip's words in that name.
 */
function CheckChip({ check, spelledOut, truncate = false, kind, onEdit, openId, pendingIds, editableLook = false }: {
  check: CardTrackState; spelledOut: boolean; truncate?: boolean; kind: "track" | "dimension";
} & CheckChipEditing) {
  // A swimlane-derived state says so in words, not only in a tooltip (#2278 N1).
  const words = `${check.name}: ${checkStateLabel(check)}${check.fromLane && kind === "track" ? " for this swimlane" : ""}`;
  const editable = !check.fromLane && (!!onEdit || editableLook);
  const pending = pendingIds?.has(check.id) ?? false;
  const title = check.fromLane
    ? `${check.name}: not applicable for this swimlane. The swimlane sets this, so it can't be changed here.`
    : pending ? `${words}. Saving…` : editable ? `${words}. Select to change.` : `${words}.`;
  // A pinned chip off the phone cuts its name; every other chip stops at its card and wraps it (#2883).
  const cut = truncate && !spelledOut;
  const box = `${truncate ? "min-w-0 overflow-hidden " : ""}${cut ? "max-w-[10rem]" : "max-w-full"} inline-flex items-center gap-1 rounded border px-1.5 py-px text-xs font-semibold leading-4 ${trackToneClass(check.state, check.notSet)}${editable ? " [@media(pointer:coarse)]:min-h-11" : ""}`;
  const content = (
    <>
      <TrackIcon state={check.state} notSet={check.notSet} />
      <span className="sr-only">{words}</span>
      {/* Phone width spells the state out, so it is never cut. The dotted line is the always-visible edit cue of
          #371; `-mb-px` keeps the chip's height. */}
      <span aria-hidden="true" className={`min-w-0 ${cut ? "truncate" : "break-words"} ${editable ? "-mb-px border-b border-dotted border-current" : ""}`}>{spelledOut ? words : check.name}</span>
    </>
  );
  const data = { [kind === "track" ? "data-track-state" : "data-dimension-state"]: check.state };
  if (!editable || !onEdit) return <li {...data} title={title} className={box}>{content}</li>;
  const activate = (trigger: HTMLButtonElement) => { if (!pending) onEdit(check.id, trigger); };
  return (
    <li {...data} className="inline-flex min-w-0 max-w-full">
      <button
        type="button"
        title={title}
        aria-haspopup="listbox"
        aria-expanded={openId === check.id}
        aria-busy={pending || undefined}
        aria-disabled={pending || undefined}
        // Pointer, mouse and touch starts are left alone, so a drag that begins on a chip still moves the card.
        onClick={(e) => { e.stopPropagation(); activate(e.currentTarget); }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          // Never the card's own Enter/Space, and never a repeat from the key that just picked a value.
          e.preventDefault();
          e.stopPropagation();
          if (!e.repeat) activate(e.currentTarget);
        }}
        className={`${box} cursor-pointer focus:outline-none focus:ring-2 focus:ring-primary-emphasis${pending ? " opacity-70" : ""}`}
      >
        {content}
      </button>
    </li>
  );
}

/**
 * Track chips (#1920, spec § Sub-columns and tracks): one chip per check shown in the card's column.
 * State is carried by icon AND fill, never color alone (WCAG 1.4.1): done = check on `bg-success/20`,
 * open = hollow circle with a border, not applicable = dash on a neutral fill. Every chip's accessible
 * text spells the state out ("Technical: done"); `spelledOut` also prints it (phone width). An sr-only
 * line names the group once per card, not once per chip, to keep a board of cards terse for screen readers. It starts
 * with a noun because the card's title comes right before it in the card's name ("First task To finish in" runs on).
 */
export default function TrackChips({ tracks, spelledOut = false, ...editing }: { tracks: CardTrackState[]; spelledOut?: boolean } & CheckChipEditing) {
  if (tracks.length === 0) return null;
  return (
    <>
    <span className="sr-only">Items to finish in this column.</span>
    <ul data-testid="card-track-chips" className="mt-1 flex flex-wrap gap-1">
      {tracks.map((t) => <CheckChip key={t.id} check={t} spelledOut={spelledOut} kind="track" {...editing} />)}
    </ul>
    </>
  );
}

export function TrackIcon({ state, notSet = false }: { state: CardTrackState["state"]; notSet?: boolean }) {
  if (state === "done") {
    return (
      <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75">
        <path d="M2.5 6.5l2.25 2.25L9.5 3.75" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (state === "open") {
    return (
      <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5">
        {/* Not set is Matrix's shape, a dashed circle with a center dot, so it reads without color (#2974). */}
        <circle cx="6" cy="6" r="3.75" strokeDasharray={notSet ? "2 1.5" : undefined} />
        {notSet && <circle cx="6" cy="6" r="1" fill="currentColor" stroke="none" />}
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 12 12" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.75">
      <path d="M3 6h6" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Pinned check chips (#1922): the same chip as {@link TrackChips}, then the
 * "N need attention" count, which is words in amber with the shared warning
 * icon (#2617; the flag and danger red stay the overdue card's alone), so it never rests on color.
 */
export function DimensionChips({ dimensions, attention, spelledOut = false, ...editing }: { dimensions: CardTrackState[]; attention: string[]; spelledOut?: boolean } & CheckChipEditing) {
  if (dimensions.length === 0 && attention.length === 0) return null;
  const count = attentionText(attention.length);
  return (
    <>
    {dimensions.length > 0 && <span className="sr-only">Pinned items to finish.</span>}
    <ul data-testid="card-dimension-chips" className="mt-1 flex flex-wrap items-center gap-1">
      {dimensions.map((t) => <CheckChip key={t.id} check={t} spelledOut={spelledOut} truncate kind="dimension" {...editing} />)}
      {count && (
        <li
          data-testid="card-dimension-attention"
          title={`Open past the target date: ${attention.join(", ")}`}
          className="inline-flex items-center text-xs font-semibold leading-4 text-warning-on-tint"
        >
          {/* Words and the shared warning icon (#2617), amber, not the overdue red or flag (red stays for an overdue card). */}
          <span aria-hidden="true" className="inline-flex items-center gap-0.5"><WarningIcon size={12} />{count}</span>
          <span className="sr-only">{`${count}: ${attention.join(", ")}`}</span>
        </li>
      )}
    </ul>
    </>
  );
}

/**
 * Segmented gate progress (#1102) for a gated stage rendered at normal width
 * ("Show sub-columns" off): one segment per sub-column, filled through the
 * card's own. Its text alternative names the sub-column.
 */
export function GateProgress({ index, names }: { index: number; names: string[] }) {
  if (names.length < 2) return null;
  const label = `Sub-column ${index + 1} of ${names.length}: ${names[index] ?? ""}`;
  return (
    <div data-testid="card-gate-progress" role="img" aria-label={label} title={label} className="mt-1 flex gap-0.5">
      {names.map((n, i) => (
        <span key={n + i} className={`h-1 flex-1 rounded-full ${i <= index ? "bg-primary" : "bg-sunken border border-line-boundary"}`} />
      ))}
    </div>
  );
}
