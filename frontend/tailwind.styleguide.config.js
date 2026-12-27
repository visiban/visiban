/**
 * Tailwind config for the style guide page only (#1220). `tailwind.config.js` excludes
 * `src/styleguide/`, so nothing here reaches the app's CSS.
 */
import base from "./tailwind.config.js";

export default {
  ...base,
  content: ["./style-guide.html", "./src/**/*.{ts,tsx}"],
  // The unprefixed forms of the focus utilities, for the forced-focus examples (forceFocus.ts).
  safelist: ["outline-none", "ring-2", "ring-primary-emphasis", "ring-danger-emphasis", "ring-warning-emphasis"],
};
