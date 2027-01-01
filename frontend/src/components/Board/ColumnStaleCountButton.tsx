import { staleCountLabel, type ColumnStaleCount } from "../../utils/columnStaleCount";

/**
 * The column header's stale count (#3174), for every role: "1 stale card" / "3 stale cards" in amber, or
 * "3 stale cards, 1 shown" while filters hide some. The caller renders it only while the column holds a
 * stale card and never on a done column (`staleCountsByColumn` leaves those out). Selecting it shows that
 * column's stale cards at once (a quick filter with its own chip, cleared by Escape or the chip's x).
 * `phone`: the phone header's 44px target with the whole label. Elsewhere a header narrower than 300px
 * shows the count alone ("3 stale"); the accessible name is always whole.
 */
export default function ColumnStaleCountButton({ columnName, count, onShow, phone = false }: {
  columnName: string;
  count: ColumnStaleCount;
  onShow?: () => void;
  phone?: boolean;
}) {
  const label = staleCountLabel(count);
  return (
    <button
      type="button"
      data-testid="column-stale-count-button"
      aria-label={`${label} in ${columnName}. Show them`}
      title={`${label}. Show them`}
      disabled={!onShow}
      onClick={(e) => { e.stopPropagation(); onShow?.(); }}
      onDoubleClick={(e) => e.stopPropagation()}
      className={`shrink-0 inline-flex items-center rounded text-xs font-medium tabular-nums text-warning-on-tint hover:underline focus:outline-none focus:ring-2 focus:ring-primary-emphasis ${
        phone ? "min-h-11 px-2" : "h-5 px-1 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:shrink [@media(pointer:coarse)]:justify-center"
      }`}
    >
      {phone ? label : (
        <>
          <span aria-hidden="true" className="[@container(min-width:300px)]:hidden [@media(pointer:coarse)]:min-w-0 [@media(pointer:coarse)]:truncate">{`${count.total} stale`}</span>
          <span aria-hidden="true" className="hidden [@container(min-width:300px)]:inline [@media(pointer:coarse)]:min-w-0 [@media(pointer:coarse)]:truncate">{label}</span>
        </>
      )}
    </button>
  );
}
