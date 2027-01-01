import type { ReactNode } from "react";
import Avatar from "../Common/Avatar";
import { usePeople } from "../../contexts/PeopleContext";
import { personFor } from "../../utils/people";
import type { BoardUser } from "../../types";
import type { FieldDefinitionShape } from "../../types";
import { chipValueText, explicitChoiceColor, formatCustomFieldValue, isValidForType, parseMultiSelect, laneThreshold } from "../../utils/customFieldValue";
import AdminOnlyFieldGlyph from "../Common/AdminOnlyFieldGlyph";
import CustomFieldLink from "./CustomFieldLink";
import MultiSelectChips from "./MultiSelectChips";
import { ChoiceBadge, ChoiceDot } from "./ChoiceValue";
import BandFieldReveal from "./BandFieldReveal";
import ThresholdMark from "./ThresholdMark";

interface Props {
  definition: FieldDefinitionShape;
  /** `undefined` = no value row for this field on this card or swimlane. */
  value: string | undefined;
  /**
   * `chip` — legacy bordered pill (#371 Direction A); test-only, no production
   * call site (the card face renders its own inline chip in CardItem). `detail` — plain
   * text inside the card-detail read-only section. `row-chip` — the swimlane
   * chip (#1140, replaced in the band by `band`). Peek-popover text does *not* go through this
   * component — it's a single joined line of plain strings, formatted
   * directly via `formatCustomFieldValue` in `CardPeekPopover`, not JSX.
   * `grid-value` (#2354) — the value only, for the lane field grid's `<dd>`
   * (the label lives in the `<dt>`). An unset or empty value renders "—" with
   * an sr-only "Not set", so every lane's grid has identical geometry.
   */
  variant: "chip" | "detail" | "row-chip" | "band" | "grid-value";
  /**
   * #1140 — draws the admin-only padlock on `row-chip`. Ignored by the other
   * variants. Only an admin is ever sent an admin-only value, so this marks
   * "your team cannot see this", not "you cannot see this".
   */
  adminOnly?: boolean;
  /**
   * #1418 — `row-chip` only: drop the visible `{name}:` label and show the
   * value alone (the board's `show_row_chip_field_names` admin setting is
   * off). The name is kept in the `title` tooltip and in an sr-only span so
   * assistive tech still announces "{name}: {value}". Checkbox fields ignore
   * it — a bare "Yes"/"No" says nothing without its name. Ignored by the
   * other variants; card-face chips always show the name.
   */
  hideName?: boolean;
  userDateFormat?: string;
  /** `band` and `grid-value` only (#2217): the viewer's timezone, for "today" in date thresholds; blank = UTC. */
  userTimezone?: string;
  className?: string;
  /** `band` only (#2663): keep multi-select chips on one line. */
  singleLine?: boolean;
  /**
   * `band` only (#2668): show the label and value in full, wrapping, with no character clip and no
   * `truncate`. The swimlane band passes it while the lane Details are open and the phone band always;
   * the closed one-line band keeps its clipped single line.
   */
  full?: boolean;
}

/**
 * Read-only renderer for one custom field value, shared by the card-detail
 * read-only section, the swimlane row chip, and (test-only) the legacy chip — the defensive-rendering
 * contract (#371 ux-design spec §5) lives here once rather than being
 * reimplemented per call site:
 *
 *  (a) a dropdown value no longer in the field's current `choices` still
 *      renders as plain text, no crash, no special treatment.
 *  (b) a value that doesn't parse for the field's current type (e.g. after a
 *      retype — see #1121, the backend gap this guard exists to survive)
 *      renders as plain `text-fg-secondary` text, never NaN/Invalid
 *      Date/a raw "true"/"false" leaking through as a broken boolean.
 *  (c) `value === undefined` (no row at all) renders nothing — the caller
 *      decides what "nothing" means for its context (omit vs. a ghost
 *      placeholder chip); this component never invents a placeholder.
 */
export default function CustomFieldValueDisplay({ definition, value, variant, adminOnly, hideName, userDateFormat = "MM/DD/YYYY", userTimezone = "", className, singleLine, full }: Props) {
  const people = usePeople();
  if (variant === "grid-value") return <GridValue definition={definition} value={value} userDateFormat={userDateFormat} userTimezone={userTimezone} className={className} />;
  if (value === undefined) return null;

  const valid = isValidForType(definition, value);
  const displayText = valid ? formatCustomFieldValue(definition, value, userDateFormat, people) : value;
  // #1390: a URL value renders through the one shared link component, which
  // itself falls back to plain text for anything that is not an http(s) URL.
  const isUrl = definition.field_type === "url" && value !== "";
  // #1391: a parseable multi-select renders its entries as chips; an
  // unparseable one falls through to the raw text like any invalid value.
  const multiEntries = valid && definition.field_type === "multi_select" ? parseMultiSelect(value) : null;
  // An empty set renders nothing at all, never an empty bordered chip.
  if (multiEntries !== null && multiEntries.length === 0) return null;

  // #1391: a dropdown value whose choice has an explicit color renders as a
  // tinted badge (label always shown); otherwise the automatic hash dot, as
  // before. Orphans and unknown keys resolve to null here — see explicitChoiceColor.
  const isDropdown = valid && definition.field_type === "dropdown" && value !== "";
  const colorKey = isDropdown ? explicitChoiceColor(definition, value) : null;

  if (variant === "detail") {
    if (definition.field_type === "person" && valid && value !== "") return <PersonDetail name={displayText} user={personFor(people, value)} className={className} />;
    if (isUrl) return <CustomFieldLink value={value} variant="full" className={className} />;
    if (colorKey) {
      return (
        <span className={`inline-flex min-w-0 max-w-full ${className ?? ""}`}>
          <ChoiceBadge colorKey={colorKey} className="max-w-full" title={displayText}>{displayText}</ChoiceBadge>
        </span>
      );
    }
    if (multiEntries) {
      return (
        <span className={`inline-flex min-w-0 max-w-full ${className ?? ""}`}>
          <MultiSelectChips entries={multiEntries} definition={definition} wrap />
        </span>
      );
    }
    return <span className={`text-sm text-fg-secondary ${className ?? ""}`}>{displayText || "—"}</span>;
  }

  // chip
  const dot = isDropdown && !colorKey ? <ChoiceDot choice={value} /> : null;

  if (variant === "row-chip" || variant === "band") {
    // `band` (#2271): the swimlane header band's "Label value" pair, plain text
    // with no border or pill, label in tertiary text and value in the body color.
    const band = variant === "band";
    const wrapFull = band && !!full;
    // #2883: the pair wraps too, so a long name takes its own line instead of squeezing a short value.
    const clip = wrapFull ? "break-words min-w-0" : "truncate min-w-0";
    const bandText = (max: number) => (wrapFull ? displayText : chipValueText(definition, displayText, max));
    // Same neutral bordered chip as the card face — not a fourth pill
    // treatment. Two deviations the surface forces: the swimlane header band
    // (#2271) has room, so a value gets max-w-full and 20 characters rather than 16.
    // overflow-hidden is a backstop, not the truncation mechanism: every child
    // keeps min-w-0 + truncate, and py-0.5 must stay >= the 2px focus ring.
    const spanClass = `inline-flex items-center gap-1 min-w-0 max-w-full ${wrapFull ? "flex-wrap " : ""}${band ? "text-sm" : "text-xs px-1.5 py-0.5 rounded border border-line overflow-hidden"} ${className ?? ""}`;
    // #2217: a crossed threshold, on the band only. The words go in the title, the reveal's tooltip and an sr-only suffix.
    const { level, phrase } = band ? laneThreshold(definition, value, valid, userTimezone) : { level: "none" as const, phrase: "" };
    const marked = level !== "none";
    const fullTitle = `${definition.name}: ${displayText}${phrase ? ` (${phrase})` : ""}${adminOnly ? " · Only board admins can see this" : ""}`;
    // #2943: on the one-line band the reveal's tooltip carries the full value, so the pieces inside
    // the pair carry no native `title` of their own (a second tooltip on top of it, #2939).
    const hiddenName = !!hideName && definition.field_type !== "checkbox";
    // #2954: the phone band (`full`: wraps, never clips) has nothing to reveal but a hidden field name, which
    // only a title named, and a title does not reach touch. #2217: a mark is the same case, its words are nowhere on screen.
    const revealPath = band && (marked || (!!singleLine && !wrapFull) || (wrapFull && hiddenName));
    // Where the pair wraps, a mark stays on the line of the words it belongs to.
    const together = (parts: ReactNode) => wrapFull ? <span className="inline-flex min-w-0 max-w-full items-center gap-1">{parts}</span> : parts;
    const pair = (
      <>
        {together(<>
        {adminOnly && <AdminOnlyFieldGlyph />}
        {dot}
        {hideName && definition.field_type !== "checkbox" ? (
          // Not aria-label: ARIA 1.2 prohibits naming a generic <span>.
          <span className="sr-only">{definition.name}: </span>
        ) : (
          <span className={`text-fg-tertiary ${clip} ${multiEntries ? "shrink-[3]" : ""}`}>{definition.name}{band ? "" : ":"}</span>
        )}
        </>)}
        {isUrl ? (
          // stopPropagation: the swimlane band is a double-click-to-edit
          // surface for admins, and the link must not select or edit the row.
          <CustomFieldLink value={value} variant="host" maxHostChars={wrapFull ? undefined : 20} stopPropagation />
        ) : multiEntries ? (
          // Up to three, wrapping: the row header is a narrow vertical column.
          <MultiSelectChips entries={multiEntries} definition={definition} max={wrapFull ? undefined : 3} wrap={!singleLine} fullText={wrapFull} omitTitles={revealPath} />
        ) : colorKey ? (
          <ChoiceBadge colorKey={colorKey} wrap={wrapFull}>{bandText(20)}</ChoiceBadge>
        ) : together(
          <>
            <ThresholdMark level={level} direction={definition.threshold_direction ?? ""} />
            <span className={`${band ? `text-fg ${marked ? "font-semibold" : "font-medium"}` : "text-fg-secondary"} ${clip}`} data-threshold-level={marked ? level : undefined}>
              {bandText(20)}
            </span>
            {phrase && <span className="sr-only">, {phrase}</span>}
          </>
        )}
      </>
    );
    // #2943: the one-line lane band (singleLine, not full) reveals a clipped value, or a hidden field
    // name, on hover, focus and tap; `title` alone reaches neither keyboard nor touch.
    if (revealPath) {
      const staticClip = !wrapFull && ((!isUrl && !multiEntries && bandText(20) !== displayText) || (!!multiEntries && multiEntries.length > 3));
      return (
        <BandFieldReveal content={fullTitle} staticClip={staticClip} always={hiddenName || marked} className={spanClass}>
          {pair}
        </BandFieldReveal>
      );
    }
    return (
      <span className={spanClass} title={fullTitle}>
        {pair}
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded border border-line overflow-hidden ${multiEntries ? "max-w-[14rem] min-w-[4rem]" : "min-w-[3.5rem] max-w-[10rem]"} ${className ?? ""}`}
      title={`${definition.name}: ${displayText}`}
    >
      {dot}
      <span className={`text-fg-tertiary truncate min-w-0 ${multiEntries ? "shrink-[3]" : ""}`}>{definition.name}:</span>
      {isUrl ? (
        <CustomFieldLink value={value} variant="host" maxHostChars={16} stopPropagation />
      ) : multiEntries ? (
        <MultiSelectChips entries={multiEntries} definition={definition} max={2} />
      ) : colorKey ? (
        <ChoiceBadge colorKey={colorKey}>{chipValueText(definition, displayText, 16)}</ChoiceBadge>
      ) : (
        <span className="text-fg-secondary truncate min-w-0">
          {chipValueText(definition, displayText, 16)}
        </span>
      )}
    </span>
  );
}

/** The card sheet's read-only person (#1392): the one surface besides the picker that draws an avatar. */
function PersonDetail({ name, user, className }: { name: string; user: BoardUser | null; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 min-w-0 max-w-full text-sm text-fg-secondary ${className ?? ""}`}>
      <span aria-hidden="true" className="shrink-0"><Avatar user={user} size="xs" /></span>
      <span className="min-w-0 break-words">{name}</span>
    </span>
  );
}

/** The "—" + sr-only "Not set" treatment, shared with the band slots (#2356). */
export function NotSetValue({ className }: { className?: string }) {
  return (
    <span className={className}>
      <span aria-hidden="true">—</span>
      <span className="sr-only">Not set</span>
    </span>
  );
}

function GridValue({ definition, value, userDateFormat, userTimezone, className }: { definition: FieldDefinitionShape; value: string | undefined; userDateFormat: string; userTimezone: string; className?: string }) {
  const people = usePeople();
  if (value === undefined || value === "") return <NotSetValue className={className} />;
  const valid = isValidForType(definition, value);
  const displayText = valid ? formatCustomFieldValue(definition, value, userDateFormat, people) : value;
  if (definition.field_type === "url") return <span className="min-w-0" title={value}><CustomFieldLink value={value} variant="full" className={className} stopPropagation /></span>;
  const multiEntries = valid && definition.field_type === "multi_select" ? parseMultiSelect(value) : null;
  if (multiEntries !== null) {
    if (multiEntries.length === 0) return <NotSetValue className={className} />;
    return <span className={`inline-flex min-w-0 max-w-full ${className ?? ""}`}><MultiSelectChips entries={multiEntries} definition={definition} wrap /></span>;
  }
  const colorKey = valid && definition.field_type === "dropdown" ? explicitChoiceColor(definition, value) : null;
  if (colorKey) {
    return <span className={`inline-flex min-w-0 max-w-full ${className ?? ""}`}><ChoiceBadge colorKey={colorKey} className="max-w-full" title={displayText}>{displayText}</ChoiceBadge></span>;
  }
  const dot = valid && definition.field_type === "dropdown" ? <ChoiceDot choice={value} /> : null;
  const { level, phrase } = laneThreshold(definition, value, valid, userTimezone);
  return (
    <span className={`inline-flex items-baseline gap-1 min-w-0 max-w-full ${className ?? ""}`} title={phrase ? `${displayText} (${phrase})` : displayText}>
      {dot}
      {/* The mark is an SVG with no baseline of its own, so it centers on the row instead of sitting on the text's baseline. */}
      {level !== "none" && <span className="self-center inline-flex shrink-0"><ThresholdMark level={level} direction={definition.threshold_direction ?? ""} /></span>}
      <span className={`min-w-0 break-words ${level !== "none" ? "font-semibold" : ""}`} data-threshold-level={level !== "none" ? level : undefined}>{displayText}</span>
      {phrase && <span className="sr-only">, {phrase}</span>}
    </span>
  );
}
