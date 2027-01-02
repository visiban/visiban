import type { LaneBandField, LaneTierFields } from "../../utils/laneBand";
import AdminOnlyFieldGlyph from "../Common/AdminOnlyFieldGlyph";
import CustomFieldValueDisplay from "../Card/CustomFieldValueDisplay";
import { isValidForType, thresholdCrossing } from "../../utils/customFieldValue";

interface Props {
  id: string;
  /** Kept for callers; the toggle's label (which names the lane) associates the grid via `aria-controls`. */
  laneName?: string;
  /** The lane color; tints the divider. Empty means a plain `border-line`. */
  laneColor?: string;
  /** Every eligible field in order, empty values included (`laneGridFields`). */
  fields: LaneBandField[];
  userDateFormat?: string;
  /** The viewer's timezone, for "today" in date thresholds (#2217). */
  userTimezone?: string;
  /** False drops the top divider (the Hidden on band group sits under its own heading). */
  divider?: boolean;
}

/**
 * The aligned definition grid a lane band opens under its Details toggle (#2354; "Show N more" on
 * the phone band), shared by the grid band and the phone band. Labels sit in a fixed
 * `w-36` column and are always shown (even when the board hides row chip field
 * names), and an unset value is "—", so the same field sits in the same slot on
 * every lane. One column at phone width follows from the 18rem track minimum.
 */
export default function LaneFieldGrid({ id, laneColor, fields, userDateFormat, userTimezone, divider = true }: Props) {
  return (
    <dl
      id={id}
      data-testid="swimlane-field-grid"
      // Double-click selects a value to copy; it must not bubble to the band, which opens Edit swimlane.
      onDoubleClick={(e) => e.stopPropagation()}
      className={`basis-full w-full grid grid-cols-[repeat(auto-fill,minmax(min(18rem,100%),1fr))] gap-x-6 gap-y-1 ${divider ? `mt-1 pt-2 border-t ${laneColor ? "" : "border-line"}` : ""}`}
      style={divider && laneColor ? { borderColor: `color-mix(in srgb, ${laneColor} 30%, rgb(var(--border-default)))` } : undefined}
    >
      {fields.map(({ def, value }) => (
        <div key={def.id} className="flex items-baseline gap-2 min-w-0 py-0.5">
          <dt className="w-36 shrink-0 text-sm text-fg-secondary break-words" title={def.name}>
            {def.is_admin_only && <AdminOnlyFieldGlyph />}
            {def.name}
          </dt>
          {/* Every value wraps in full (#2883): a clamp cut chips off silently and left the rest of a long text
              value to a `title` alone. */}
          <dd className={`min-w-0 flex-1 text-sm font-medium text-fg break-words`}>
            <CustomFieldValueDisplay definition={def} value={value} variant="grid-value" userDateFormat={userDateFormat} userTimezone={userTimezone} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

interface TierDetailsProps {
  id: string;
  laneColor?: string;
  tiers: LaneTierFields;
  userDateFormat?: string;
  /** The viewer's timezone, for "today" in date thresholds (#2217). */
  userTimezone?: string;
  /** Admins only (#2435): opens Board settings on Swimlane fields. Omitted, the link is not rendered. */
  onManage?: () => void;
  /** The lane has its own field order (`laneHasOwnFieldOrder`, #1456): the footer says so, for every role. */
  ownOrder?: boolean;
  /** Phone band: lifts the link to the 44px touch target. */
  touch?: boolean;
}

/**
 * The open lane details on a board with tiers (#2439), shared by the grid band and the phone
 * band: the Details grid, then a muted "Hidden on band" group (labeled with
 * `aria-labelledby`, no second expander: Edit swimlane is admin-only, so this is how a
 * non-admin reads a Hidden field), then the counts footer.
 */
export function LaneTierDetails({ id, laneColor, tiers, userDateFormat, userTimezone, onManage, ownOrder = false, touch = false }: TierDetailsProps) {
  const headingId = `${id}-hidden-heading`;
  const { details, hidden } = tiers;
  // #2662: a zero count is left out ("4 in details", "2 hidden on band", nothing when both are 0).
  const countText = [details.length > 0 && `${details.length} in details`, hidden.length > 0 && `${hidden.length} hidden on band`, ownOrder && "Own field order"].filter(Boolean).join(" · ");
  // Legend for the marks (#2217): the grid has no focusable reveal, so the words need a visible line.
  const anyMarked = [...details, ...hidden].some(({ def, value }) => value !== "" && value !== undefined && isValidForType(def, value) && thresholdCrossing(def, value, new Date(), userTimezone ?? "").level !== "none");
  return (
    <div id={id} className="basis-full w-full" data-testid="swimlane-lane-details" onDoubleClick={(e) => e.stopPropagation()}>
      {details.length > 0 && <LaneFieldGrid id={`${id}-details`} laneColor={laneColor} fields={details} userDateFormat={userDateFormat} userTimezone={userTimezone} />}
      {hidden.length > 0 && (
        <section aria-labelledby={headingId} className={`mt-2 ${details.length > 0 ? "" : "pt-2 border-t border-line"}`} data-testid="swimlane-hidden-group">
          <h4 id={headingId} className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1">Hidden on band</h4>
          <LaneFieldGrid id={`${id}-hidden`} fields={hidden} userDateFormat={userDateFormat} userTimezone={userTimezone} divider={false} />
        </section>
      )}
      {anyMarked && <p className="mt-1 text-xs text-fg-muted" data-testid="swimlane-threshold-legend">Marked values are past a warn or alert threshold.</p>}
      <p className="flex flex-wrap items-center gap-x-1 mt-1 text-xs text-fg-muted" data-testid="swimlane-lane-details-footer">
        {countText && <span>{countText}</span>}
        {onManage && (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onManage(); }}
            className={`inline-flex items-center ${touch ? "min-h-11" : "min-h-6 [@media(pointer:coarse)]:min-h-11"} font-semibold text-info-on-tint underline rounded focus:outline-none focus:ring-2 focus:ring-primary-emphasis`}
          >
            Manage swimlane fields
          </button>
        )}
      </p>
    </div>
  );
}
