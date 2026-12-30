/** @type {import('tailwindcss').Config} */
export default {
  // src/styleguide is the contributor style guide (#1220): its classes must not reach the app CSS.
  content: ["./index.html", "./src/**/*.{ts,tsx}", "!./src/styleguide/**"],
  darkMode: "class",
  theme: {
    extend: {
      // #1216: system fonts on purpose (frontend/CLAUDE.md § Typography). These
      // are Tailwind 3.4's default stacks, pinned so an upgrade cannot change
      // the typeface unnoticed. Body text takes its stack from src/index.css.
      fontFamily: {
        sans: ["ui-sans-serif", "system-ui", "sans-serif", '"Apple Color Emoji"', '"Segoe UI Emoji"', '"Segoe UI Symbol"', '"Noto Color Emoji"'],
        mono: ["ui-monospace", "SFMono-Regular", "Menlo", "Monaco", "Consolas", '"Liberation Mono"', '"Courier New"', "monospace"],
      },
      colors: {
        // Semantic design tokens (#183). The RGB-channel `<alpha-value>` pattern
        // is required so `/50`, `/10`, `/20` opacity modifiers keep working.
        // Dark values are set in index.css on :root AND [data-theme="dark"];
        // light values under [data-theme="light"].

        // Surfaces
        canvas: "rgb(var(--canvas) / <alpha-value>)",
        surface: "rgb(var(--surface) / <alpha-value>)",
        raised: "rgb(var(--surface-raised) / <alpha-value>)",
        sunken: "rgb(var(--surface-sunken) / <alpha-value>)",
        page: "rgb(var(--surface-page) / <alpha-value>)",
        "surface-hover": "rgb(var(--surface-hover) / <alpha-value>)",
        "surface-active": "rgb(var(--surface-active) / <alpha-value>)",

        // Borders — `line-*` prefix avoids the `border-border-*` double prefix
        line: "rgb(var(--border-default) / <alpha-value>)",
        "line-subtle": "rgb(var(--border-subtle) / <alpha-value>)",
        "line-strong": "rgb(var(--border-strong) / <alpha-value>)",
        "line-boundary": "rgb(var(--border-boundary) / <alpha-value>)",
        "line-emphasis": "rgb(var(--border-emphasis) / <alpha-value>)",

        // Foreground — `fg*` keys avoid the `text-text-*` double prefix
        fg: "rgb(var(--fg) / <alpha-value>)",
        "fg-secondary": "rgb(var(--fg-secondary) / <alpha-value>)",
        "fg-tertiary": "rgb(var(--fg-tertiary) / <alpha-value>)",
        "fg-muted": "rgb(var(--fg-muted) / <alpha-value>)",
        "fg-faint": "rgb(var(--fg-faint) / <alpha-value>)",

        // Semantic — text/border/subtle-fill shades
        danger: "rgb(var(--danger) / <alpha-value>)",
        warning: "rgb(var(--warning) / <alpha-value>)",
        success: "rgb(var(--success) / <alpha-value>)",
        info: "rgb(var(--info) / <alpha-value>)",

        // On-tint text (#1550) — pair with `bg-<hue>/20`..`/30` pills and strips
        "danger-on-tint": "rgb(var(--danger-on-tint) / <alpha-value>)",
        "warning-on-tint": "rgb(var(--warning-on-tint) / <alpha-value>)",
        "success-on-tint": "rgb(var(--success-on-tint) / <alpha-value>)",
        "info-on-tint": "rgb(var(--info-on-tint) / <alpha-value>)",
        "muted-on-tint": "rgb(var(--muted-on-tint) / <alpha-value>)",
        // Urgent priority (#1594) — dark-red fill/border and its on-tint text, distinct from danger
        urgent: "rgb(var(--urgent) / <alpha-value>)",
        "urgent-on-tint": "rgb(var(--urgent-on-tint) / <alpha-value>)",
        // Stale 3x aging stage (#1841) — card overlay fill + inset ring only
        "stale-severe": "rgb(var(--stale-severe) / <alpha-value>)",
        "stale-tint": "rgb(var(--stale-tint) / <alpha-value>)",

        // Interactive — primary (Visiban brand blue)
        primary: "rgb(var(--primary) / <alpha-value>)",
        "primary-hover": "rgb(var(--primary-hover) / <alpha-value>)",
        "primary-emphasis": "rgb(var(--primary-emphasis) / <alpha-value>)",
        "primary-soft": "rgb(var(--primary-soft) / <alpha-value>)",
        // Search-match / selected card ring: darker than primary-soft in light (#3576).
        "card-ring": "rgb(var(--card-ring) / <alpha-value>)",
        "chart-cat-1": "rgb(var(--chart-cat-1) / <alpha-value>)",
        "chart-cat-2": "rgb(var(--chart-cat-2) / <alpha-value>)",
        "chart-cat-3": "rgb(var(--chart-cat-3) / <alpha-value>)",
        "chart-cat-4": "rgb(var(--chart-cat-4) / <alpha-value>)",
        "chart-cat-5": "rgb(var(--chart-cat-5) / <alpha-value>)",

        // Switch parts (#3535).
        "switch-thumb": "rgb(var(--switch-thumb) / <alpha-value>)",
        "switch-track-off": "rgb(var(--switch-track-off) / <alpha-value>)",

        // Primary CTA fill — darker than `--primary` in light mode (issue #855) so
        // white-on-fill comfortably clears WCAG AAA. Matches `--primary` in dark mode.
        "button-primary": "rgb(var(--button-primary) / <alpha-value>)",
        "button-primary-hover": "rgb(var(--button-primary-hover) / <alpha-value>)",

        // Interactive — destructive / warning / positive
        "danger-bg": "rgb(var(--danger-bg) / <alpha-value>)",
        "danger-bg-hover": "rgb(var(--danger-bg-hover) / <alpha-value>)",
        "danger-emphasis": "rgb(var(--danger-emphasis) / <alpha-value>)",
        "warning-bg": "rgb(var(--warning-bg) / <alpha-value>)",
        "warning-bg-hover": "rgb(var(--warning-bg-hover) / <alpha-value>)",
        "warning-emphasis": "rgb(var(--warning-emphasis) / <alpha-value>)",
        "success-bg": "rgb(var(--success-bg) / <alpha-value>)",
        "success-emphasis": "rgb(var(--success-emphasis) / <alpha-value>)",

        // On-color — text that sits on top of solid *-bg fills
        "on-primary": "rgb(var(--on-primary) / <alpha-value>)",
        "on-danger": "rgb(var(--on-danger) / <alpha-value>)",
        "on-warning": "rgb(var(--on-warning) / <alpha-value>)",

        // Accent — violet for non-standard semantic markers (reactivated events)
        "accent-violet": "rgb(var(--accent-violet) / <alpha-value>)",

        // Identity palette — mid-tone brand colors used for user avatar chips,
        // activity-type timeline dots, and role badges. These read identically
        // on both light and dark surfaces when paired with white/on-primary text.
        // Same value in both themes by design — they mark identity, not state.
        "palette-teal": "rgb(15 118 110 / <alpha-value>)", /* teal-700: white text 5.47:1 (teal-600 was 3.74) */
        "palette-violet": "rgb(124 58 237 / <alpha-value>)",
        "palette-rose": "rgb(225 29 72 / <alpha-value>)",
        "palette-emerald": "rgb(4 120 87 / <alpha-value>)", /* emerald-700: white text 5.48:1 (emerald-600 was 3.77) */
        "palette-cyan": "rgb(14 116 144 / <alpha-value>)", /* cyan-700: white text 5.36:1 (cyan-600 was 3.68) */
        "palette-purple": "rgb(147 51 234 / <alpha-value>)",
        "palette-purple-deep": "rgb(88 28 135 / <alpha-value>)",     /* purple-900 — site admin badge bg */
        "palette-purple-soft": "rgb(216 180 254 / <alpha-value>)",   /* purple-300 — site admin badge text */
        "palette-purple-pale": "rgb(243 232 255 / <alpha-value>)",   /* purple-100 — role badge text */
        "palette-teal-pale": "rgb(204 251 241 / <alpha-value>)",     /* teal-100 — role badge text */

        // Activity timeline dots — event-type markers
        "activity-date": "rgb(var(--activity-date) / <alpha-value>)",     /* sky-400 */
        "activity-assign": "rgb(var(--activity-assign) / <alpha-value>)",   /* teal-500 */
        "activity-reactivated": "rgb(139 92 246 / <alpha-value>)",  /* violet-500 */

        // Modal backdrop / scrim
        backdrop: "rgb(var(--backdrop) / <alpha-value>)",
      },
      keyframes: {
        "fade-in": {
          "0%": { opacity: "0", transform: "scale(0.97)" },
          "100%": { opacity: "1", transform: "scale(1)" },
        },
        // #2696 — the Filters count badge scaling in once when the bar hides.
        "badge-pop": {
          "0%": { opacity: "0", transform: "scale(0.5)" },
          "100%": { opacity: "1", transform: "scale(1)" },
        },
        // #2853 — a downstream row that arrived while the drawer is open.
        "row-slide-in": {
          "0%": { opacity: "0", transform: "translateX(-8px)" },
          "100%": { opacity: "1", transform: "translateX(0)" },
        },
      },
      animation: {
        "row-slide-in": "row-slide-in 150ms ease-out 1 both",
        "fade-in": "fade-in 120ms ease-out forwards",
        "badge-pop": "badge-pop 200ms ease-out 1 both",
      },
    },
  },
  plugins: [
    require("@tailwindcss/typography"),
    // #3561: a phone in landscape. The same string as PHONE_LANDSCAPE_QUERY in src/hooks/usePhoneLandscape.ts (a test
    // compares them). It sorts before the `[@media(pointer:coarse)]:` arbitrary variants, so it cannot override one.
    function ({ addVariant }) {
      addVariant("phone-land", "@media (min-width: 640px) and (max-width: 1023px) and (max-height: 480px) and (pointer: coarse)")
    },
  ],
}
