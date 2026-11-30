#!/usr/bin/env node
// Cut a docs version at release time (#2019). scripts/release.sh runs this for
// every GA minor (vX.Y.0), before the release commit and tag.
//
// Usage (from docs-site/): node scripts/cut-version.mjs <slug> <tag> [--replace]
//   node scripts/cut-version.mjs v1.3 v1.3.0
//
// A version is always its release tag's docs/ (#2791). The cut runs before the
// tag exists, so it converts the working tree, which the release commit then
// tags. Once the tag exists the working tree has moved on, so the cut refuses:
// rebuild from the tag with scripts/snapshot-from-tag.mjs instead. It also
// refuses pages that mark a release newer than <slug> (scripts/check-archive.mjs).
//
// 1. Converts the working tree's docs/, minus sidebar.mjs's `unpublished`
//    pages, into src/content/docs/<slug>/, with links under /<slug>/ (atomically, see scripts/write-version.mjs).
// 2. Records docs-site/sidebar.mjs as src/content/versions/<slug>.json.
// 3. Adds { slug, label, tag } at the top of docs-versions.mjs, and checks the
//    list with the slug and order guard.
//
// We cut with our own converter rather than letting starlight-versions copy
// the current tree on first build: its copy re-parses every page as MDX and
// dies halfway on the first page that is valid Markdown but not MDX (#1271
// trap 2), and it would copy the wrong tree (the GA build's root is the
// previous release). A failed run leaves the previous state; rerun it.
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { convertTree } from './mkdocs-convert.mjs'
import { workingTree } from './source-tree.mjs'
import { writeVersion, site } from './write-version.mjs'
import { assertVersions } from './version-slugs.mjs'
import { newerMarkers } from './check-archive.mjs'
import { sidebar, isUnpublished } from '../sidebar.mjs'

const args = process.argv.slice(2)
const replace = args.includes('--replace')
const [slug, tag] = args.filter((a) => !a.startsWith('--'))
if (!slug || !/^v\d+\.\d+\.\d+(-(alpha|beta|rc)\.\d+)?$/.test(tag ?? '')) {
  console.error('usage: cut-version.mjs <slug> <tag> [--replace]   e.g. cut-version.mjs v1.3 v1.3.0')
  process.exit(2)
}
// Status 0 means the tag is there. At a release it never is, so anything else
// (including a tree that is not a git checkout) lets the cut proceed.
if (spawnSync('git', ['-C', site, 'rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { stdio: 'ignore' }).status === 0) {
  console.error(`tag ${tag} already exists: a version is its tag's docs/, so run node scripts/snapshot-from-tag.mjs ${tag} ${slug} --replace`)
  process.exit(1)
}
const { versions } = await import('../docs-versions.mjs')
const listed = versions.some((v) => v.slug === slug)
if (!listed) assertVersions([{ slug }, ...versions])

const src = workingTree()
const files = convertTree({ files: src.files, read: src.read, prefix: `/${slug}/`, ref: tag, exclude: isUnpublished })
const newer = newerMarkers(slug, [...files])
if (newer.length) {
  for (const m of newer) console.error(`docs/${m.page}:${m.line}: ${m.text}`)
  console.error(`refusing to cut ${slug}: ${newer.length} line(s) above mark a later release`)
  process.exit(1)
}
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
