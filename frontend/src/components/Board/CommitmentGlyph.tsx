interface Props {
  /** Pixel size of the square icon. */
  size?: number;
  className?: string;
}

/**
 * The commitment point's start-gate mark (#2931): a short vertical stroke with
 * a filled triangle pointing right, into the column. It shares no shape with
 * the stale clock or the due-date flag. Decorative: the control or sentence
 * that carries it names the meaning. It has no color of its own (`currentColor`),
 * so each surface picks the token that suits its ground.
 */
export default function CommitmentGlyph({ size = 14, className }: Props) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={className}
      data-testid="commitment-glyph"
    >
      <path d="M2.5 2v10" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M5.5 3.2 11.5 7l-6 3.8z" fill="currentColor" stroke="currentColor" strokeWidth="1" strokeLinejoin="round" />
    </svg>
  );
}
