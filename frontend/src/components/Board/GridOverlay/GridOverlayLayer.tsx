import type { GridOverlayCellState } from "../../../gridOverlays/slot";

interface Props {
  /** The active overlay's label, e.g. `"Card count"` — read by screen readers. */
  overlayLabel: string;
  cell: GridOverlayCellState;
  /**
   * When the cell's own `aria-label` already carries the overlay reading (empty
   * addable cells, where `role="button"` + `aria-label` on the root discards every
   * descendant's text), the badge must not announce it a second time.
   */
  valueAnnouncedByCell?: boolean;
  /** The cell renders Compact cards (#3333): the tab is shortened so it clears the owner avatar. */
  compact?: boolean;
  /** Compact row density; only read when `compact`. */
  density?: string;
}

// Literal class strings so Tailwind sees them. Distances are from the cell's outer top edge:
// Standard owner top is 12 px, Dense 10 px; Comfortable (and Expanded) already clear (#3333).
function tabPosition(compact: boolean | undefined, density: string | undefined): string {
  if (compact && density === "standard") return "-top-px leading-[11px]";
  if (compact && density === "dense") return "-top-px leading-[10px]";
  return "top-0 leading-[13px]";
}

/**
 * One cell's overlay shading (#1147).
 *
 * Rendered as the FIRST child of `BoardCell` and absolutely positioned, which buys two
 * things at once: the grid never reflows when an overlay turns on (the layer is out of
 * flow), and cards, the count badge and the "+ Add card" affordances — all later in DOM
 * order, and `relative` where they were not already positioned — keep painting *above*
 * the tint, so shading a cell never costs legibility of what is in it.
 *
 * Severity arrives pre-encoded from `scale.ts`, which is what keeps #969 satisfied for
 * every overlay at once: tint (color), the bottom bar's height (geometry), and the
 * numeral itself always ship together.
 */
export default function GridOverlayLayer({ overlayLabel, cell, valueAnnouncedByCell = false, compact, density }: Props) {
  const { encoding, label } = cell;
  const reading = `${overlayLabel}: ${label}, ${encoding.levelLabel}`;
  return (
    <>
      {/* Absent below an absolute scale's first step: that reading is the numeral alone. */}
      {encoding.level > 0 && (
        <span aria-hidden="true" className="absolute inset-0 z-0 pointer-events-none">
          <span className={`absolute inset-0 ${encoding.tintClass}`} />
          {/* Non-color channel: a div, so its height is exact on every platform. */}
          <span className={`absolute bottom-0 left-0 right-0 ${encoding.barHeightClass} ${encoding.barToneClass}`} />
        </span>
      )}
      {/* Third channel: the value, in the cell's top-right slot. The built-in
          `cards.length` badge stands down while an overlay owns that slot — one scalar
          per corner. No `title`: the badge is pointer-events-none (so a title would
          never fire) and making it hoverable would create a dead zone over the first
          card's corner where a drag cannot start.

          `z-[5]` is exact, not decorative. `CardItem`'s root is `relative z-0`, so a
          z-auto badge earlier in DOM order paints *underneath* the first card and the
          value would be invisible on every populated cell. 5 clears the cards while
          staying below the sticky lane band (`z-[21]`/`z-[22]`) and the sticky header
          row (`z-[25]`), which a badge must never cover when the grid is scrolled
          horizontally. A hovered card (`hover:z-20`) still lifts above it, which is
          what keeps the card's own selection checkbox usable in the same corner.

          An opaque tab hanging from the cell's top edge (#459). Opaque, for the same
          reason as the cell's blocked-drop label: the card's border would otherwise run
          through the digits of a value as wide as `12.0d`. Exactly 13px tall from the top
          edge because that is the room above a card's contents: the cell's 6px well
          (5px padding, 1px border), the card's 1px border, then the selection checkbox's 7px inset. The first title
          line starts at 14px (13px in the compact grid, whose body is `pt-[7px]` for this). No other corner of
          a cell is free: a full compact grid has no empty row at the bottom.

          That height clears the checkbox's box but not its 2px focus ring. So the tab
          fades while a keyboard user is on a control inside one of the cell's cards. It
          is `opacity-0`, not hidden: the reading stays in the accessibility tree. */}
      {/* Compact Standard / Dense (#3333): shortened to 11 / 10 px from the outer edge so the
          18 px owner avatar (top 12 / 10 px) is never covered; digits are ~9 px and still fit. */}
      <span
        role={valueAnnouncedByCell ? undefined : "img"}
        aria-label={valueAnnouncedByCell ? undefined : reading}
        aria-hidden={valueAnnouncedByCell ? true : undefined}
        className={`absolute ${tabPosition(compact, density)} right-1 z-[5] rounded-b bg-canvas px-1 text-xs font-medium tabular-nums text-fg-secondary select-none pointer-events-none group-has-[[data-card-id]_:focus-visible]/cell:opacity-0`}
      >
        {cell.display}
      </span>
    </>
  );
}
