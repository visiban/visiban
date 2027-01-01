/**
 * The column header's quick filters (#3174 stale, #3652 unmet entry requirements): one at a time, on one
 * column. The copy lives here so the chip, "Your view" and the header buttons say the same thing.
 */
export type ColumnFilterKind = "stale" | "entry";

export interface ColumnQuickFilter {
  columnId: number;
  kind: ColumnFilterKind;
}

export const columnFilterLabel = (kind: ColumnFilterKind, columnName: string): string =>
  `${kind === "stale" ? "Stale" : "Unmet entry"} in ${columnName}`;

export const columnFilterClearLabel = (kind: ColumnFilterKind, columnName: string): string =>
  `Clear filter: ${kind === "stale" ? "stale cards" : "unmet entry"} in ${columnName}`;

/** The accessible name of the button that shows a column's unmet cards (#3652). */
export const entryUnmetShowLabel = (columnName: string, n: number): string =>
  n === 1
    ? `1 card in ${columnName} doesn't meet entry requirements. Show it`
    : `${n} cards in ${columnName} don't meet entry requirements. Show them`;
