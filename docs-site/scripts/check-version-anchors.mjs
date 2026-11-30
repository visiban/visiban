#!/usr/bin/env node
// Does every anchor mike published still resolve in the archived versions? (#1271)
//
// For each archived version in docs-versions.mjs, takes the pages its snapshot
// covers (every docs/ page at the version's tag, see docs-versions.mjs)
// and every H2-H6 anchor mike published for them, and requires an element
// with that id in the BUILT page under dist/<slug>/. A bookmark such as
// docs.visiban.com/v1.2/getting-started/installation/#prerequisites_1 must keep
// landing on its section after the cutover.
//
// Ground truth: the ids are read from the HTML mike actually published for
// that tag. When the gh-pages branch is fetched (git fetch origin gh-pages),
// from origin/gh-pages:<tag>/...; otherwise (CI fetches only tags) from
// scripts/fixtures/published-anchors-<slug>.json, generated from that same
// HTML with --write-fixtures. A page with no published HTML falls back to the
// ids modeled from its Markdown by scripts/anchors.mjs, which
// test-anchor-model.mjs checks against a real mkdocs build. The output says
// which source it used. gh-pages is deleted after one release cycle (#2731);
// the fixtures are the record from then on.
//
// Only the versions this build contains are checked (build-site.mjs writes
// them to .stage/built-versions.json): on main, the newest listed version is
// left out until its release is published, and its tag may not exist yet.
// Of those, only versions mike published (they have a fixture) are checked: a
// version cut after the cutover has no mike anchors to keep.
//
// mike's published HTML for a version is not always its tag: the published
// /v1.1.0/ pages carry headings the v1.1.0 tag's Markdown does not have. A
// snapshot built from the tag cannot contain those sections, so those ids are
// reported separately ("not in the tag") and do not fail the check; every id
// whose heading IS in the tag's source must resolve.
//
// Regenerate the fixtures (only while gh-pages still exists):
//   git fetch origin gh-pages && node scripts/check-version-anchors.mjs --write-fixtures
// Usage (from docs-site/, after `npm run build`): node scripts/check-version-anchors.mjs
// Exit 1 on any miss.

import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { headings } from './anchors.mjs'
import { versions } from '../docs-versions.mjs'
import { isUnpublished, KEEPS_UNPUBLISHED } from '../sidebar.mjs'

const site = join(dirname(fileURLToPath(import.meta.url)), '..')
const repo = join(site, '..')
const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const tryGit = (...a) => {
  try {
    return git(...a)
  } catch {
    return null
  }
}
const fixture = (slug) => join(site, 'scripts/fixtures', `published-anchors-${slug}.json`)
const articleIds = (html) => {
  const article = html && /<article\b[\s\S]*?<\/article>/.exec(html)?.[0]
  return article ? [...article.matchAll(/<h([2-6])\b[^>]*\bid="([^"]+)"/g)].map((m) => m[2]) : null
}
const relOf = (src) => src.replace(/^docs\//, '').replace(/\.md$/, '').replace(/(^|\/)index$/, '')
const sourcesAt = (ref) => git('ls-tree', '-r', '--name-only', ref, 'docs/').split('\n').filter((p) => p.endsWith('.md'))

/**
 * The listed versions to check: those in the build (`built`, from
 * .stage/built-versions.json) that mike published (`hasFixture`). Throws when
 * the build wrote no manifest, rather than checking nothing.
 */
export function checkedVersions(listed, built, hasFixture) {
  if (!Array.isArray(built)) throw new Error('no .stage/built-versions.json: run `npm run build` first')
  const inBuild = new Set(built)
  return listed.filter(({ slug }) => inBuild.has(slug) && hasFixture(slug))
}

function writeFixtures(ghPages) {
  if (!ghPages) throw new Error('--write-fixtures needs the gh-pages branch: git fetch origin gh-pages')
  for (const { slug, tag } of versions) {
    if (!tryGit('rev-parse', '--verify', '--quiet', `${ghPages}:${tag}`)) continue
    const pages = {}
    for (const src of sourcesAt(tag)) {
      const rel = relOf(src)
      const ids = articleIds(tryGit('show', `${ghPages}:${tag}/${rel ? rel + '/' : ''}index.html`))
      if (ids) pages[rel] = ids
    }
    writeFileSync(fixture(slug), JSON.stringify({ tag, from: ghPages, pages }, null, 1) + '\n')
    console.log(`wrote ${fixture(slug)}: ${Object.keys(pages).length} pages`)
  }
}

function main() {
// DOCS_ANCHORS_FROM_FIXTURES=1 ignores a fetched gh-pages, to run the check the way CI does.
const ghPages = process.env.DOCS_ANCHORS_FROM_FIXTURES !== '1' && tryGit('rev-parse', '--verify', '--quiet', 'origin/gh-pages') ? 'origin/gh-pages' : null
if (process.argv.includes('--write-fixtures')) return writeFixtures(ghPages)
const manifest = join(site, '.stage/built-versions.json')
const built = existsSync(manifest) ? JSON.parse(readFileSync(manifest, 'utf8')).versions : null
const toCheck = checkedVersions(versions, built, (slug) => existsSync(fixture(slug)))
for (const { slug } of versions) {
  if (!toCheck.some((v) => v.slug === slug)) {
    console.log(`SKIP ${slug}: ${built.includes(slug) ? 'not published by mike (no fixture), so no mike anchors to keep' : 'not in this build'}`)
  }
}

let missing = 0
for (const { slug, tag } of toCheck) {
  // The snapshot's source: the whole docs/ tree at the release tag.
  const ref = tag
  // An unpublished page (#2797) is not in the snapshot; it redirects to GitLab.
  const sources = sourcesAt(ref).filter((p) => KEEPS_UNPUBLISHED.includes(slug) || !isUnpublished(p))
  const recorded = JSON.parse(readFileSync(fixture(slug), 'utf8')).pages
  let total = 0, ok = 0, fromMike = 0, notInTag = 0
  for (const src of sources) {
    const text = git('show', `${ref}:${src}`)
    const rel = relOf(src)
    const page = join(site, 'dist', slug, rel, 'index.html')
    if (!existsSync(page)) {
      console.log(`MISSING PAGE ${slug}: /${slug}/${rel}`)
      missing++
      continue
    }
    const ids = new Set([...readFileSync(page, 'utf8').matchAll(/ id="([^"]+)"/g)].map((m) => m[1]))
    // What mike published for this page: gh-pages if fetched, else the fixture; else the model.
    const published = ghPages
      ? articleIds(tryGit('show', `${ghPages}:${tag}/${rel ? rel + '/' : ''}index.html`))
      : (recorded[rel] ?? null)
    const modeled = headings(text.split('\n'), { h1: /^#\s+(.*)$/m.exec(text)?.[1] }).map((h) => h.mkdocs)
    const expected = published ?? modeled
    if (published) fromMike++
    const inSource = new Set(modeled)
    for (const id of expected) {
      total++
      if (ids.has(id)) ok++
      else if (!inSource.has(id)) {
        notInTag++
        console.log(`NOT IN TAG ${slug}: /${slug}/${rel ? rel + '/' : ''}#${id} (published by mike, no such heading at ${ref})`)
      } else {
        missing++
        console.log(`MISSING ${slug}: /${slug}/${rel ? rel + '/' : ''}#${id}`)
      }
    }
  }
  console.log(
    `${slug} (from ${ref}): ${ok}/${total} mike-published anchors resolve; ${notInTag} not in the tag's source; ` +
      `${total - ok - notInTag} broken (${fromMike}/${sources.length} pages read from ${ghPages ? 'gh-pages HTML' : 'the published-anchors fixture'}, the rest modeled)`,
  )
}
process.exitCode = missing ? 1 : 0
}

// Run only when invoked directly, so the tests can import checkedVersions.
if (import.meta.url === pathToFileURL(process.argv[1]).href) main()
