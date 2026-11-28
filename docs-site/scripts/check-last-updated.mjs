#!/usr/bin/env node
// Every build shows "Last updated" with the right date (#2019): the root and
// each archived version from the snapshot file's last commit, /next/ from the
// docs/ source's last commit. Reads dist/, so run `npm run build` first.
// Usage (from docs-site/): node scripts/check-last-updated.mjs   (npm run check:last-updated)
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { lastCommitDates } from './source-tree.mjs'
import { site } from './write-version.mjs'
import { newestGA } from './version-slugs.mjs'
import { versions } from '../docs-versions.mjs'

/** The date a built page shows as "Last updated" (YYYY-MM-DD), or null when it shows none. */
export function shownDate(html) {
  return /Last updated:\s*<time datetime="(\d{4}-\d{2}-\d{2})/.exec(html)?.[1] ?? null
}

const PAGE = 'getting-started/installation'

function main() {
  const manifest = join(site, '.stage/built-versions.json')
  if (!existsSync(manifest)) throw new Error('no .stage/built-versions.json: run `npm run build` first')
  const built = new Set(JSON.parse(readFileSync(manifest, 'utf8')).versions)
  const active = versions.filter((v) => built.has(v.slug))
  const snap = lastCommitDates('docs-site/src/content/docs/')
  const next = lastCommitDates('docs/')
  const source = (dates, base) => dates.get(`${base}.md`) ?? dates.get(`${base}.mdx`)
  const want = [
    ['/next/', source(next, `docs/${PAGE}`)],
    ['/', source(snap, `docs-site/src/content/docs/${newestGA(active).slug}/${PAGE}`)],
    ...active.map(({ slug }) => [`/${slug}/`, source(snap, `docs-site/src/content/docs/${slug}/${PAGE}`)]),
  ]
  let bad = 0
  for (const [prefix, date] of want) {
    const file = join(site, 'dist', prefix, PAGE, 'index.html')
    const shown = shownDate(readFileSync(file, 'utf8'))
    if (!date) {
      // A source file with no commit yet (a cut in progress) has no date to show.
      console.log(`last updated: ${prefix}${PAGE}/ source is not committed yet; expecting no date`)
      if (shown) (bad++, console.log(`UNEXPECTED DATE ${shown}: ${prefix}${PAGE}/`))
    } else if (shown !== date) {
      bad++
      console.log(`WRONG LAST UPDATED: ${prefix}${PAGE}/ shows ${shown ?? 'none'}, its source was last committed ${date}`)
    }
  }
  console.log(`last updated: ${want.length} pages checked, ${bad} problems`)
  process.exit(bad ? 1 : 0)
}

if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) main()
