#!/usr/bin/env node
// What search engines see in the BUILT site (#3423): robots.txt, a sitemap with
// no /vX.Y/ pages, canonical and noindex on the archived copies, and a
// description per page rather than the site-wide default.
//
// Usage (from docs-site/, after `npm run build`): node scripts/check-seo.mjs
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { versions } from '../docs-versions.mjs'
import { newestGA } from './version-slugs.mjs'
import { builtVersions } from './version-menu.mjs'
import { SITE } from './seo.mjs'

const site = join(dirname(fileURLToPath(import.meta.url)), '..')
const dist = join(site, 'dist')
const manifest = join(site, '.stage/built-versions.json')
const only = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).versions.join(',') : undefined
const built = builtVersions(versions, { DOCS_VERSIONS: only })
const newest = newestGA(built).slug
const problems = []
const walk = (d) =>
  readdirSync(d).flatMap((n) => {
    const p = join(d, n)
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('index.html') ? [p] : []
  })

const robots = join(dist, 'robots.txt')
if (!existsSync(robots) || !readFileSync(robots, 'utf8').includes(`Sitemap: ${SITE}/sitemap-index.xml`)) problems.push('robots.txt is missing or does not name the sitemap')
const maps = readdirSync(dist).filter((n) => /^sitemap-\d+\.xml$/.test(n))
if (!maps.length) problems.push('no sitemap')
for (const n of maps) if (/docs\.visiban\.com\/v\d+\.\d+\//.test(readFileSync(join(dist, n), 'utf8'))) problems.push(`${n} lists an archived version`)

const fallback = 'Open-source Kanban board with a swimlane for every customer'
const seen = new Map()
let pages = 0
for (const file of walk(dist)) {
  const rel = relative(dist, file)
  const html = readFileSync(file, 'utf8')
  const first = rel.split('/')[0]
  const description = /<meta name="description" content="([^"]*)"/.exec(html)?.[1]
  pages++
  if (!description || description.startsWith(fallback)) problems.push(`${rel}: no description of its own`)
  // Unique within the root and within /next/, which becomes the root at the
  // next release. The /vX.Y/ trees repeat pages between themselves.
  else if (!built.some((v) => v.slug === first)) {
    const key = `${first === 'next' ? 'next' : 'root'}\n${description}`
    seen.set(key, [...(seen.get(key) ?? []), rel])
  }
  const canonical = /<link rel="canonical" href="([^"]*)"/.exec(html)?.[1]
  if (first === newest && canonical !== `${SITE}/${rel.slice(newest.length + 1).replace(/index\.html$/, '')}`) problems.push(`${rel}: canonical is ${canonical}, not the root page`)
  const noindex = /<meta name="robots" content="noindex/.test(html)
  const old = built.some((v) => v.slug === first) && first !== newest
  if (noindex !== old) problems.push(`${rel}: ${old ? 'an old release without noindex' : 'unexpected noindex'}`)
}
for (const [key, where] of seen) if (where.length > 1) problems.push(`same description on ${where.join(', ')}: ${key.split('\n')[1].slice(0, 60)}`)

for (const p of problems) console.log(p)
console.log(`pages ${pages}; problems ${problems.length}`)
process.exit(problems.length ? 1 : 0)
