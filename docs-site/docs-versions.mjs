// The archived docs versions, newest first (#1271, #2019). One list, read by
// astro.config.mjs, scripts/build-site.mjs, scripts/check-version-anchors.mjs
// and the tests.
//
// slug    the URL segment, and the snapshot directory under src/content/docs/.
//         It reuses mike's alias path (/v1.2/, /v1.1/); mike's other paths
//         redirect via public/_redirects.
// label   what the version dropdown shows.
// tag     the release tag. mike published that release under /<tag>/.
//
// A version's snapshot is always docs/ at its tag (#2791), never a later
// commit: mike's last deploy into a release came from a newer main, so a
// snapshot pinned to it described the next release. A release cut with
// `npm run cut` converts the tree that the tag then records; a rebuild uses
// scripts/snapshot-from-tag.mjs <tag> <slug> --replace. npm run check:archive
// fails a snapshot with a page its tag lacks, or a later release's marker.
//
// Only GA minors are versions (#2019): a pre-release's docs are superseded by
// its GA, and its old URLs redirect there. v1.0 was first redirected (#2019) and
// then backfilled (#2758).
// The first GA entry is what the site root serves.
//
// Order is the dropdown order and is not sorted by anything; the slug guard
// (scripts/version-slugs.mjs) refuses it unless it is strictly newest-first.
// A release adds its entry with `npm run cut -- vX.Y vX.Y.0` (scripts/release.sh
// does it); see docs/maintainers/docs-site.md.
export const versions = [
  { slug: 'v1.2', label: 'v1.2', tag: 'v1.2.0' },
  { slug: 'v1.1', label: 'v1.1', tag: 'v1.1.0' },
  { slug: 'v1.0', label: 'v1.0', tag: 'v1.0.0' },
]
