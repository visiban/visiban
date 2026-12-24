// Fail a build on a warning nobody has looked at (#3428): `astro build` exits 0
// on a code block it cannot highlight or a content entry it cannot load.
// Each line here is a warning that is expected on every build.
export const expected = [
  // Starlight probes for UI translations; the site is English only.
  'The collection "i18n" does not exist or is empty',
  // src/overrides/ThemeSelect.astro replaces starlight-versions' dropdown.
  '[starlight-versions-plugin] A `<ThemeSelect>` component override is already defined',
  '[starlight-versions-plugin] To use `starlight-versions`, either remove this override',
  // There is no custom 404 page; Starlight renders its own.
  'Entry docs → 404 was not found',
]

/** The warning lines of a build log that are not on the expected list. */
export function unexpectedWarnings(log) {
  return log
    // Strip terminal colors.
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .filter((line) => line.includes('[WARN]') && !expected.some((e) => line.includes(e)))
}
