#!/usr/bin/env node
// Backfill an archived docs version from a git ref (#1271, #2019).
//
// Why this exists: releases that shipped under mike have no Starlight
// snapshot, so they are rebuilt from source. The ref is the release tag
// (#2791). Ids that mike's later deploys added are not in the tag;
// check-version-anchors.mjs reports those without failing.
//
// Usage (from docs-site/):
//   node scripts/snapshot-from-tag.mjs <tag> <version-slug> [--replace]
//   node scripts/snapshot-from-tag.mjs v1.1.0 v1.1 --replace
//
// Writes src/content/docs/<slug>/ (the whole docs/ tree at the ref, converted
// by scripts/mkdocs-convert.mjs) and src/content/versions/<slug>.json (the
// sidebar, from the ref's mkdocs.yml nav, or docs-site/sidebar.mjs when the
// ref has none). Does not edit docs-versions.mjs.
import { convertTree, navToSidebar } from './mkdocs-convert.mjs'
import { atRef } from './source-tree.mjs'
import { writeVersion } from './write-version.mjs'
import { sidebar as currentSidebar, isUnpublished, KEEPS_UNPUBLISHED } from '../sidebar.mjs'

const args = process.argv.slice(2)
const replace = args.includes('--replace')
const [ref, slug] = args.filter((a) => !a.startsWith('--'))
if (!ref || !slug) {
  console.error('usage: snapshot-from-tag.mjs <git-ref> <version-slug> [--replace]')
  process.exit(2)
}
const src = atRef(ref)
// v1.0 and v1.1 stay as published; later snapshots leave the unpublished pages
// out, of the pages and of the sidebar (#2797).
const exclude = KEEPS_UNPUBLISHED.includes(slug) ? () => false : isUnpublished
const files = convertTree({ ...src, prefix: `/${slug}/`, ref, exclude })
const prune = (items) =>
  items.flatMap((i) => {
    if (i.items) {
      const kept = prune(i.items)
      return kept.length ? [{ ...i, items: kept }] : []
    }
    return i.slug && exclude(i.slug) ? [] : [i]
  })
const sidebar = prune(src.has('mkdocs.yml') ? navToSidebar(src.read('mkdocs.yml')) : currentSidebar)
const dest = writeVersion(slug, files, sidebar, { replace })
console.log(`snapshot ${ref} -> ${dest} (${files.size} files)`)
