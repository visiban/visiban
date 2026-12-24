import type { CardTrackState } from "../../utils/stages";
import { checkStateLabel } from "../../utils/stages";
import { WarningIcon } from "../Common/StatusIcons";
import { attentionText, trackToneClass } from "../../utils/dimensionChips";

/**
 * Track chips (#1920, spec § Sub-columns and tracks): one chip per track on
 * the card's stage. State is carried by icon AND fill, never color alone
 * (WCAG 1.4.1): done = check on `bg-success/20`, open = hollow circle with a
 * border, not applicable = dash on a neutral fill. Every chip's accessible
 * name spells the state out ("Technical: done"); `spelledOut` also prints it
 * (phone width). The chips are not controls (#2542): an sr-only line before the list says where
 * a track's value is set (once per card, not once per chip, to keep a board of
 * cards terse for screen readers), and each chip's tooltip repeats it.
 */
export default function TrackChips({ tracks, spelledOut = false }: { tracks: CardTrackState[]; spelledOut?: boolean }) {
  if (tracks.length === 0) return null;
  return (
    <>
    <span className="sr-only">Checks in this column, set in the card's Custom fields.</span>
    <ul data-testid="card-track-chips" className="mt-1 flex flex-wrap gap-1">
      {tracks.map((t) => {
        // A lane-derived state says so in words, not only in a tooltip (#2278 N1).
        const words = `${t.name}: ${checkStateLabel(t)}${t.fromLane ? " for this swimlane" : ""}`;
        const tone = trackToneClass(t.state, t.notSet);
        return (
          <li
            key={t.id}
            data-track-state={t.state}
            title={`${words}. Set in the card's Custom fields.`}
            className={`inline-flex items-center gap-1 rounded border px-1.5 py-px text-xs font-semibold leading-4 ${tone}`}
          >
            <TrackIcon state={t.state} notSet={t.notSet} />
            <span className="sr-only">{words}</span>
            <span aria-hidden="true">{spelledOut ? words : t.name}</span>
          </li>
        );
      })}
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
 * Pinned dimension chips (#1922): the track-chip language (icon AND fill,
 * spelled-out state for screen readers and the tooltip), then the
 * "N need attention" count, which is words in amber with the shared warning
 * icon (#2617; the flag and danger red stay the overdue card's alone), so it never rests on color. Not
 * controls, like track chips (#2542).
 */
export function DimensionChips({ dimensions, attention, spelledOut = false }: { dimensions: CardTrackState[]; attention: string[]; spelledOut?: boolean }) {
  if (dimensions.length === 0 && attention.length === 0) return null;
  const count = attentionText(attention.length);
  return (
    <>
    {dimensions.length > 0 && <span className="sr-only">Pinned checks, set in the card's Custom fields.</span>}
    <ul data-testid="card-dimension-chips" className="mt-1 flex flex-wrap items-center gap-1">
      {dimensions.map((t) => {
        const words = `${t.name}: ${checkStateLabel(t)}`;
        const tone = trackToneClass(t.state, t.notSet);
        return (
          <li
            key={t.id}
            data-dimension-state={t.state}
            title={`${words}. Set in the card's Custom fields.`}
            className={`inline-flex min-w-0 ${spelledOut ? "" : "max-w-[10rem] "}items-center gap-1 overflow-hidden rounded border px-1.5 py-px text-xs font-semibold leading-4 ${tone}`}
          >
            <TrackIcon state={t.state} notSet={t.notSet} />
            <span className="sr-only">{words}</span>
            {/* Phone width spells the state out, so it is never cut. */}
            <span aria-hidden="true" className={spelledOut ? "min-w-0" : "min-w-0 truncate"}>{spelledOut ? words : t.name}</span>
          </li>
        );
      })}
      {count && (
        <li
          data-testid="card-dimension-attention"
          title={`Open checks past their target date: ${attention.join(", ")}`}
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
