import CommitmentGlyph from "../CommitmentGlyph";

/**
 * The line under the cycle time and age definitions that says where the clock
 * starts (#2931). Shown on every board, so anyone reading the number knows what
 * it measures: the commitment column when one is set, else the default rule.
 * A stale choice reaches here as null (the board resolves it), so it reads as
 * unset, the same as the server. The API `definition` strings are unchanged.
 */
export default function MeasuredFrom({ columnName }: { columnName: string | null | undefined }) {
  if (!columnName) {
    return (
      <p className="text-xs text-fg-tertiary" data-testid="measured-from">
        Measured from a card&apos;s first move out of the column it was created in.
      </p>
    );
  }
  return (
    <p className="text-xs text-fg-tertiary flex items-center gap-1" data-testid="measured-from">
      <CommitmentGlyph size={12} className="shrink-0" />
      <span className="min-w-0">Measured from {columnName}, the commitment point.</span>
    </p>
  );
}
