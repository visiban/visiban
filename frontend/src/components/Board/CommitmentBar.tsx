/**
 * The commitment point's edge bar (#2931): a 2px solid `--primary` bar with 1px
 * rounded ends, drawn inside the separator LEFT of the commitment column.
 *
 * It is placed in the separator's right 8px (`right-0 w-2`) and centered there,
 * so it sits 4px out from the column's edge in every separator track: the 8px
 * gap between columns and the 16px outer gutter left of the first column alike,
 * with no special case for the first column (`separatorTrackLine(0)` is that
 * gutter). It never adds a grid child: rows auto-place separator + cell pairs.
 *
 * `z-[1]` keeps it above the separator's base lines; the admin hover "+" is
 * `z-[2]` so it is never covered (board-grid.md, "Commitment point"). It is
 * decorative (`aria-hidden`) and never takes the pointer, so the separator
 * that holds it keeps owning resize and insert.
 */
export default function CommitmentBar() {
  return (
    <span
      aria-hidden="true"
      data-testid="commitment-bar"
      className="pointer-events-none absolute inset-y-0 right-0 w-2 flex justify-center z-[1]"
    >
      <span className="w-0.5 h-full rounded-[1px] bg-primary" />
    </span>
  );
}
