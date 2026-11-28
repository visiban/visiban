#!/usr/bin/env node
// Every docs/ page is in docs-site/sidebar.mjs exactly once, and every
// sidebar slug is a page (#2019). mkdocs warned about a page missing from its
// nav; Starlight only fails on a slug that does not exist, and silently
// leaves an unlisted page out of the navigation.
// Usage (from docs-site/): node scripts/check-sidebar.mjs   (npm run check:sidebar)
import { workingTree } from './source-tree.mjs'
import { sidebar } from '../sidebar.mjs'

const slugs = []
const visit = (items) => items.forEach((i) => (i.items ? visit(i.items) : i.slug !== undefined && slugs.push(i.slug)))
visit(sidebar)
const pages = workingTree()
  .files.filter((p) => p.endsWith('.md'))
  .map((p) => p.replace(/^docs\//, '').replace(/\.md$/, '').replace(/\/index$/, ''))
const seen = new Map()
for (const s of slugs) seen.set(s, (seen.get(s) ?? 0) + 1)
let bad = 0
for (const p of pages) if (!seen.has(p)) (bad++, console.log(`NOT IN SIDEBAR: docs/${p}.md`))
for (const [s, n] of seen) {
  if (n > 1) (bad++, console.log(`LISTED ${n} TIMES: ${s}`))
  if (!pages.includes(s)) (bad++, console.log(`NO SUCH PAGE: ${s}`))
}
console.log(`sidebar: ${slugs.length} entries, ${pages.length} pages, ${bad} problems`)
process.exit(bad ? 1 : 0)
