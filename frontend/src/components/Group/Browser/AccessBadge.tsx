/** Shield outline, 12px, currentColor. */
function ShieldGlyph() {
  return (
    <svg viewBox="0 0 12 12" className="w-3 h-3 shrink-0" aria-hidden="true" focusable="false">
      <path d="M6 1 10 2.6v3.1c0 2.4-1.7 4.3-4 5.3-2.3-1-4-2.9-4-5.3V2.6z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * The tag family (#3029, `status-and-feedback.md` § Badges): solid for a role
 * held directly on this group, dashed for one inherited from a parent. Tags
 * take the artboard's `rounded` shape, unlike status pills. The direct chip's
 * text is `text-fg`, not `text-info-on-tint`: the chip's own tint stacks on the
 * selected row's tint, and the info token fell to 3.92:1 light / 4.35:1 dark there (#3249).
 */
export default function AccessBadge({ variant, label, title }: { variant: "direct" | "inherited"; label: string; title?: string }) {
  const tone = variant === "direct"
    ? "bg-primary-emphasis/20 text-fg border border-transparent"
    : "border border-dashed border-line-boundary text-fg-secondary";
  return (
    <span title={title} data-access={variant} className={`inline-flex items-center gap-1 h-5 px-1.5 rounded text-xs font-semibold whitespace-nowrap ${tone}`}>
      <ShieldGlyph />
      {label}
      {title && <span className="sr-only">, {title}</span>}
    </span>
  );
}
