import type { ReactNode } from "react";

/**
 * The status marks of the UI chrome as inline SVG (#2932): blocked, warning, check, lock, info. One component per
 * meaning, never a `⛔` / `⚠` / `✓` / `🔒` / `ℹ` text glyph: the character's weight, baseline, size and even its
 * color (emoji presentation) change with the OS and font, which the one-platform visual baselines
 * cannot see. Hand-drawn stroke paths on `currentColor` in a 16 unit box, drawn at 16px or 12px.
 *
 * Decorative by default (`aria-hidden`): the status is always also in the adjacent text or the
 * control's accessible name (frontend/ui-conventions § Decorative glyphs). Pass `label` only for a
 * glyph that stands alone and carries the meaning; it becomes `role="img"` with that name.
 */
export type StatusIconSize = 12 | 16;

interface IconProps {
  size?: StatusIconSize;
  className?: string;
  label?: string;
}

function Svg({ size = 16, className = "", label, name, children }: IconProps & { name: string; children: ReactNode }) {
  const a11y = label ? { role: "img" as const, "aria-label": label } : { "aria-hidden": true as const };
  return (
    <svg
      viewBox="0 0 16 16"
      className={`${size === 12 ? "w-3 h-3" : "w-4 h-4"} inline-block align-[-0.125em] shrink-0 ${className}`.trim()}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      data-status-icon={name}
      {...a11y}
    >
      {children}
    </svg>
  );
}

/** A hard block: a circle barred through (the "no entry" shape, replacing `⛔`). Distinct from the toast's octagon-with-an-x. */
export function BlockedIcon(props: IconProps) {
  return (
    <Svg {...props} name="blocked">
      <circle cx="8" cy="8" r="6.25" />
      <path d="M4.5 8h7" />
    </Svg>
  );
}

/** The card-blocked signal: a FILLED circle with a bar (cards.md). Distinct from the outlined `BlockedIcon`, which marks limit and entry refusals. */
export function BlockedFilledIcon(props: IconProps) {
  return (
    <Svg {...props} name="blocked-filled">
      {/* The bar is a true hole (evenodd), not a surface-colored stroke, so it reads on tinted and sunken backgrounds too. */}
      <path fillRule="evenodd" fill="currentColor" stroke="none" d="M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1ZM5.25 7.25h5.5a.75.75 0 0 1 0 1.5h-5.5a.75.75 0 0 1 0-1.5Z" />
    </Svg>
  );
}

/** Cards that block each other in a circle (#1387, Relations view). Neutral, never danger or warning, and always beside the word "Loop". */
export function LoopIcon(props: IconProps) {
  return (
    <Svg {...props} name="loop">
      <path d="M13 8a5 5 0 1 1-1.5-3.55" />
      <path d="M13 2.25v3h-3" />
    </Svg>
  );
}

/** A warning: a triangle with an exclamation mark (replacing `⚠`). */
export function WarningIcon(props: IconProps) {
  return (
    <Svg {...props} name="warning">
      <path d="M8 1.75 14.5 13.25H1.5z" />
      <path d="M8 6.25v3.25M8 11.4v.1" />
    </Svg>
  );
}

/** A check mark (replacing `✓`). */
export function CheckIcon(props: IconProps) {
  return (
    <Svg {...props} name="check">
      <path d="m3 8.5 3.25 3.25L13 4.75" />
    </Svg>
  );
}

/** A closed padlock (replacing `🔒`): the "needs a gate / not yours to open" mark. */
export function LockIcon(props: IconProps) {
  return (
    <Svg {...props} name="lock">
      <rect x="3" y="7" width="10" height="7" rx="1" />
      <path d="M5 7V5a3 3 0 0 1 6 0v2" />
    </Svg>
  );
}

/** An information mark: a circle with an "i" (replacing `ℹ`). */
export function InfoIcon(props: IconProps) {
  return (
    <Svg {...props} name="info">
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 7.25V11M8 4.9v.1" />
    </Svg>
  );
}

/** A clock: a circle with hands (#3304, the heatmap's per-column stale limit). */
export function ClockIcon(props: IconProps) {
  return (
    <Svg {...props} name="clock">
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 4.5V8l2.5 1.5" />
    </Svg>
  );
}

/** The mark for a limit refusal: hard is the barred circle, anything else the warning triangle. */
export function LimitMark({ hard, ...rest }: IconProps & { hard: boolean }) {
  return hard ? <BlockedIcon {...rest} /> : <WarningIcon {...rest} />;
}

/** The entry-requirement enforcement marker: warn is the triangle, block the padlock, hard the barred circle; off draws nothing. */
export function EntryModeGlyph({ mode, ...rest }: IconProps & { mode: string }) {
  if (mode === "warn") return <WarningIcon {...rest} />;
  if (mode === "hard") return <BlockedIcon {...rest} />;
  if (mode === "block") return <LockIcon {...rest} />;
  return null;
}
