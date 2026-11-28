#!/usr/bin/env node
// Cut a docs version at release time (#2019). scripts/release.sh runs this for
// every GA minor (vX.Y.0), before the release commit and tag.
//
// Usage (from docs-site/): node scripts/cut-version.mjs <slug> <tag> [--replace]
//   node scripts/cut-version.mjs v1.3 v1.3.0
//
// 1. Converts the working tree's docs/ into src/content/docs/<slug>/, with
//    links under /<slug>/ (atomically, see scripts/write-version.mjs).
// 2. Records docs-site/sidebar.mjs as src/content/versions/<slug>.json.
// 3. Adds { slug, label, tag } at the top of docs-versions.mjs, and checks the
//    list with the slug and order guard.
//
// We cut with our own converter rather than letting starlight-versions copy
// the current tree on first build: its copy re-parses every page as MDX and
// dies halfway on the first page that is valid Markdown but not MDX (#1271
// trap 2), and it would copy the wrong tree (the GA build's root is the
// previous release). A failed run leaves the previous state; rerun it.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { convertTree } from './mkdocs-convert.mjs'
import { workingTree } from './source-tree.mjs'
import { writeVersion, site } from './write-version.mjs'
import { assertVersions } from './version-slugs.mjs'
import { sidebar } from '../sidebar.mjs'

const args = process.argv.slice(2)
const replace = args.includes('--replace')
const [slug, tag] = args.filter((a) => !a.startsWith('--'))
if (!slug || !/^v\d+\.\d+\.\d+(-(alpha|beta|rc)\.\d+)?$/.test(tag ?? '')) {
  console.error('usage: cut-version.mjs <slug> <tag> [--replace]   e.g. cut-version.mjs v1.3 v1.3.0')
  process.exit(2)
}
const { versions } = await import('../docs-versions.mjs')
const listed = versions.some((v) => v.slug === slug)
if (!listed) assertVersions([{ slug }, ...versions])

const src = workingTree()
const files = convertTree({ files: src.files, read: src.read, prefix: `/${slug}/`, ref: tag })
writeVersion(slug, files, sidebar, { replace })

if (!listed) {
  const path = join(site, 'docs-versions.mjs')
  const text = readFileSync(path, 'utf8')
  const entry = `  { slug: '${slug}', label: '${slug}', tag: '${tag}' },\n`
  const next = text.replace(/^export const versions = \[\n/m, (m) => m + entry)
  if (next === text) throw new Error('docs-versions.mjs: could not find `export const versions = [`')
  writeFileSync(path, next)
}
console.log(`cut ${slug} from docs/ at ${tag}: ${files.size} files${listed ? ' (replaced)' : ', added to docs-versions.mjs'}`)
