// The archived docs versions, newest first (#1271, #2019). One list, read by
// astro.config.mjs, scripts/build-site.mjs, scripts/check-version-anchors.mjs
// and the tests.
//
// slug    the URL segment, and the snapshot directory under src/content/docs/.
//         It reuses mike's alias path (/v1.2/, /v1.1/); mike's other paths
//         redirect via public/_redirects.
// label   what the version dropdown shows.
// tag     the release tag. mike published that release under /<tag>/.
// source  the commit the snapshot was converted from, when it is not the tag:
//         for releases published by mike, the source commit mike LAST deployed
//         into /<tag>/ (gh-pages: "Deployed <sha> to <tag>"), so the snapshot
//         is what readers saw and every anchor mike published still resolves.
//
// Only GA minors are versions (#2019): a pre-release's docs are superseded by
// its GA, and its old URLs redirect there. v1.0 was first redirected (#2019) and
// then backfilled (#2758), from the commit mike last deployed into /v1.0.0/.
// The first GA entry is what the site root serves.
//
// Order is the dropdown order and is not sorted by anything; the slug guard
// (scripts/version-slugs.mjs) refuses it unless it is strictly newest-first.
// A release adds its entry with `npm run cut -- vX.Y vX.Y.0` (scripts/release.sh
// does it); see docs/maintainers/docs-site.md.
export const versions = [
  { slug: 'v1.2', label: 'v1.2', tag: 'v1.2.0', source: '6a3ba968b' },
  { slug: 'v1.1', label: 'v1.1', tag: 'v1.1.0', source: '5956ff2f' },
  { slug: 'v1.0', label: 'v1.0', tag: 'v1.0.0', source: '882909db' },
]
