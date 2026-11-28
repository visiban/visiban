#!/usr/bin/env node
// Backfill an archived docs version from a git ref (#1271, #2019).
//
// Why this exists: releases that shipped under mike have no Starlight
// snapshot, so they are rebuilt from source. Per the #2019 decision, the ref
// is the source commit mike LAST deployed into that version (read from the
// gh-pages commit message "Deployed <sha> to vX.Y.Z"), not the release tag:
// what mike published is what bookmarks point into, and it can be newer than
// the tag (v1.1.0's published pages carry headings the v1.1.0 tag lacks).
//
// Usage (from docs-site/):
//   node scripts/snapshot-from-tag.mjs <git-ref> <version-slug> [--replace]
//   node scripts/snapshot-from-tag.mjs 5956ff2f v1.1 --replace
//
// Writes src/content/docs/<slug>/ (the whole docs/ tree at the ref, converted
// by scripts/mkdocs-convert.mjs) and src/content/versions/<slug>.json (the
// sidebar, from the ref's mkdocs.yml nav, or docs-site/sidebar.mjs when the
// ref has none). Does not edit docs-versions.mjs.
import { convertTree, navToSidebar } from './mkdocs-convert.mjs'
import { atRef } from './source-tree.mjs'
import { writeVersion } from './write-version.mjs'
import { sidebar as currentSidebar } from '../sidebar.mjs'

const args = process.argv.slice(2)
const replace = args.includes('--replace')
const [ref, slug] = args.filter((a) => !a.startsWith('--'))
if (!ref || !slug) {
  console.error('usage: snapshot-from-tag.mjs <git-ref> <version-slug> [--replace]')
  process.exit(2)
}
const src = atRef(ref)
const files = convertTree({ ...src, prefix: `/${slug}/`, ref })
const sidebar = src.has('mkdocs.yml') ? navToSidebar(src.read('mkdocs.yml')) : currentSidebar
const dest = writeVersion(slug, files, sidebar, { replace })
console.log(`snapshot ${ref} -> ${dest} (${files.size} files)`)
