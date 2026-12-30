/** Shared color palettes used across board modals and card components. */

import { contrastRatio } from "../utils/colorContrast";

const READABLE_DARK = "#111827"; // 0.0094 relative luminance

/** Default palette for columns and swimlane editing (6 colors). */
export const COLUMN_COLORS = [
  "#6B7280", "#3B82F6", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6",
];

/** Extended palette for swimlane creation and labels (8 colors). */
export const PALETTE_COLORS = [
  "#6B7280", "#3B82F6", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6", "#EC4899", "#14B8A6",
];

/** Priority colors keyed by priority level.
 *  Matches the card border and pill spec in frontend/CLAUDE.md:
 *  low=blue-500, medium=orange-500, high=red-500, urgent=red-700 (dark-red). */
export const PRIORITY_COLORS: Record<string, string> = {
  low:    "#3B82F6",
  medium: "#F97316",
  high:   "#EF4444",
  urgent: "#B91C1C",
};

/** The High chip's fill inside a dimmed aging card body (#3582). Parent `opacity` cannot be undone by a
 *  child, and at 85% the dark label on PRIORITY_COLORS.high fell to 3.66:1; on this red-400 it is 4.8:1. */
export const PRIORITY_HIGH_DIMMED_FILL = "#F87171";

/** Color for a priority with no entry in PRIORITY_COLORS: the palette Gray (#1892).
 *  One definition, so the card face, card peek and share page cannot drift apart. */
export const PRIORITY_FALLBACK_COLOR = COLUMN_COLORS[0];

/** The priority's color, or PRIORITY_FALLBACK_COLOR for an unknown priority. */
export function colorForPriority(priority: string): string {
  return PRIORITY_COLORS[priority] ?? PRIORITY_FALLBACK_COLOR;
}

/** Human-readable names for the swatch colors in COLUMN_COLORS / PALETTE_COLORS.
 *  Swatch pickers use these as the accessible name ("Select color Blue"); a raw hex
 *  tells a screen-reader user nothing. Keys are uppercase hex. */
export const COLOR_NAMES: Record<string, string> = {
  "#6B7280": "Gray",
  "#3B82F6": "Blue",
  "#10B981": "Green",
  "#F59E0B": "Amber",
  "#EF4444": "Red",
  "#8B5CF6": "Purple",
  "#EC4899": "Pink",
  "#14B8A6": "Teal",
};

/** Name for a swatch hex; falls back to "Custom color" for a value outside the palette. */
export function colorName(hex: string): string {
  return COLOR_NAMES[hex.toUpperCase()] ?? "Custom color";
}

/** Text color with the higher WCAG contrast on a solid `#RRGGBB` background (white or near-black).
 *  Priority chips and other data-driven fills use it so the label clears 4.5:1 on every swatch (#2466). */
export function readableTextOn(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#FFFFFF";
  const bg = "#" + m[1];
  return contrastRatio(bg, READABLE_DARK) >= contrastRatio(bg, "#FFFFFF") ? READABLE_DARK : "#FFFFFF";
}
