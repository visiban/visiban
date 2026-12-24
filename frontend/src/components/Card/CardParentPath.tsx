import type { CardParentVisible } from "../../types";

/**
 * A visible parent as "Title · Board › Column" (#3498), shared by the card face,
 * the read-only summary and the editable summary. The symbols are decoration:
 * a screen reader hears "board", "column" and "archived" as words. Nothing
 * truncates, because the column (the part that changes) comes last and would be
 * the first thing cut. A missing name drops its segment, never an empty separator.
 */
export default function CardParentPath({ parent }: { parent: CardParentVisible }) {
  return (
    <>
      {parent.title}
      {parent.board_name && (
        <>
          <span className="sr-only">, board </span>
          <span aria-hidden="true">{" ·\u00A0"}</span>
          {parent.board_name}
        </>
      )}
      {parent.column_name && (
        <>
          <span className="sr-only">, column </span>
          <span aria-hidden="true">{parent.board_name ? " ›\u00A0" : " ·\u00A0"}</span>
          <span data-testid="parent-path-column" className="font-medium">{parent.column_name}</span>
        </>
      )}
      {parent.archived && (
        <>
          <span className="sr-only">, archived</span>
          <span aria-hidden="true">{" ·\u00A0Archived"}</span>
        </>
      )}
    </>
  );
}
