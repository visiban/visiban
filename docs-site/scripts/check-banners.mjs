#!/usr/bin/env node
// Every /next/ page shows exactly one "unreleased" banner, kept out of search,
// and no release page shows it (#2019). Reads dist/, so run `npm run build` first.
// Usage (from docs-site/): node scripts/check-banners.mjs   (npm run check:banners)
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { site } from './write-version.mjs'

/** The banners a built page shows: ours, Starlight's front-matter one, and whether ours is out of search. */
export function banners(html) {
  const ours = html.match(/<div class="vb-next-banner[^"]*"[^>]*>/g) ?? []
  return {
    next: ours.length,
    starlight: (html.match(/class="sl-banner/g) ?? []).length,
    ignored: ours.every((tag) => tag.includes('data-pagefind-ignore')),
  }
}

/** Problems with one page's banners; `inNext` is whether the page is under /next/. */
export function bannerProblems(html, inNext) {
  const b = banners(html)
  const problems = []
  if (inNext && b.next !== 1) problems.push(`${b.next} "unreleased" banners, want 1`)
  if (!inNext && b.next !== 0) problems.push(`an "unreleased" banner on a release page`)
  if (inNext && b.starlight !== 0) problems.push(`a second, front-matter banner`)
  if (!b.ignored) problems.push(`the "unreleased" banner is in the search index`)
  return problems
}

function* pages(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) yield* pages(path)
    else if (entry.name.endsWith('.html')) yield path
  }
}

function main() {
  const dist = join(site, 'dist')
  let checked = 0
  let bad = 0
  for (const file of pages(dist)) {
    const rel = relative(dist, file)
    checked++
    for (const problem of bannerProblems(readFileSync(file, 'utf8'), rel.startsWith('next/'))) {
      bad++
      console.log(`BANNER ${rel}: ${problem}`)
    }
  }
  console.log(`banners: ${checked} pages checked, ${bad} problems`)
  if (bad) process.exit(1)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
