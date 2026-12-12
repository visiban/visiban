import type { HealthDisplayValue } from "../../constants/healthStatus";

/**
 * The shape that goes with each health state (#1133), so color is never the
 * only signal (WCAG 1.4.1): filled circle, triangle, diamond, hollow circle.
 * Inline SVG on `currentColor`, never a font glyph, so it tracks the theme and
 * keeps a fixed box. Decorative: the word beside it carries the meaning.
 *
 * `inherited` (#3029, owner decision 2026-12-12): a hollow outline of the
 * same shape means the status comes from a parent group; solid means it is
 * set here. In the Groups tree "No status" draws no shape at all, so the
 * hollow circle is never ambiguous there.
 */
export default function HealthStatusShape({ value, className = "w-3 h-3 shrink-0", inherited = false }: {
  value: HealthDisplayValue;
  className?: string;
  inherited?: boolean;
}) {
  const paint = inherited
    ? { fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinejoin: "round" as const }
    : { fill: "currentColor" };
  return (
    <svg
      viewBox="0 0 12 12"
      className={className}
      aria-hidden="true"
      focusable="false"
      data-health-shape={value}
      data-health-inherited={inherited ? "true" : undefined}
    >
      {value === "on_track" && <circle cx="6" cy="6" r={inherited ? 4.25 : 5} {...paint} />}
      {value === "at_risk" && <path d={inherited ? "M6 2.2 10.2 9.8H1.8z" : "M6 1.2 11 10.5H1z"} {...paint} />}
      {value === "off_track" && <path d={inherited ? "M6 1.6 10.4 6 6 10.4 1.6 6z" : "M6 .8 11.2 6 6 11.2.8 6z"} {...paint} />}
      {value === "none" && (
        <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
      )}
    </svg>
  );
}
