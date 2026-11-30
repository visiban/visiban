#!/usr/bin/env node
// Every docs/ page is in docs-site/sidebar.mjs exactly once or on its
// `unpublished` list (#2797), never both, and every sidebar slug is a page (#2019). mkdocs warned about a page missing from its
// nav; Starlight only fails on a slug that does not exist, and silently
// leaves an unlisted page out of the navigation.
// Usage (from docs-site/): node scripts/check-sidebar.mjs   (npm run check:sidebar)
import { pathToFileURL } from 'node:url'
import { workingTree } from './source-tree.mjs'
import { sidebar, unpublished, isUnpublished } from '../sidebar.mjs'

/** Problem lines: every page is in the sidebar exactly once or unpublished, never both. */
export function sidebarProblems(pages, slugs, list = unpublished, excluded = isUnpublished) {
  const seen = new Map()
  for (const s of slugs) seen.set(s, (seen.get(s) ?? 0) + 1)
  const problems = []
  for (const p of pages) if (!seen.has(p) && !excluded(p)) problems.push(`NOT IN SIDEBAR: docs/${p}.md`)
  for (const [s, n] of seen) {
    if (n > 1) problems.push(`LISTED ${n} TIMES: ${s}`)
    if (!pages.includes(s)) problems.push(`NO SUCH PAGE: ${s}`)
    if (excluded(s)) problems.push(`BOTH IN SIDEBAR AND UNPUBLISHED: ${s}`)
  }
  // `index` pages are listed as their directory, so match entries the same way.
  for (const u of list) if (!pages.some((p) => p === u || p.startsWith(`${u}/`))) problems.push(`UNPUBLISHED ENTRY MATCHES NO PAGE: ${u}`)
  return problems
}

function main() {
  const slugs = []
  const visit = (items) => items.forEach((i) => (i.items ? visit(i.items) : i.slug !== undefined && slugs.push(i.slug)))
  visit(sidebar)
  const pages = workingTree()
    .files.filter((p) => p.endsWith('.md'))
    .map((p) => p.replace(/^docs\//, '').replace(/\.md$/, '').replace(/\/index$/, ''))
  const problems = sidebarProblems(pages, slugs)
  for (const line of problems) console.log(line)
  const hidden = pages.filter((p) => isUnpublished(p)).length
  console.log(`sidebar: ${slugs.length} entries, ${pages.length} pages (${hidden} unpublished), ${problems.length} problems`)
  process.exit(problems.length ? 1 : 0)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
