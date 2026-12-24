#!/usr/bin/env node
// Build docs.visiban.com (#2019): two Starlight builds, one site.
//
//   /        the newest GA release (owner decision, 2026-11-25): the archived
//            snapshot src/content/docs/<newest GA>/ staged as the root, with
//            every archived version in the version dropdown
//   /next/   unreleased docs: docs/ in the working tree, converted
//
// Usage (from docs-site/):
//   node scripts/build-site.mjs            stage and build both, assemble dist/
//   node scripts/build-site.mjs --stage next   stage only (npm run dev uses this)
//
// Why stage: Starlight reads its content from <srcDir>/content/docs/, and the
// two builds need different trees there. Each target gets .stage/<target>/src/
// as its srcDir; nothing under src/content/docs/ is the current tree.
import { execFileSync, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { convertTree, reprefix, REPO_URL } from './mkdocs-convert.mjs'
import { workingTree, lastCommitDates, repo } from './source-tree.mjs'
import { site } from './write-version.mjs'
import { assertVersions, newestGA } from './version-slugs.mjs'
import { versions } from '../docs-versions.mjs'
import { isUnpublished } from '../sidebar.mjs'
import { publishDecision } from './publish-decision.mjs'
import { appVersion, readLookup, unpublished } from './release-lookup.mjs'
import { unexpectedWarnings } from './build-warnings.mjs'
import { addLegacyAnchors } from './legacy-anchors.mjs'
import { describe, headFor, pageUrl, pruneSitemap } from './seo.mjs'

export const builtManifest = join(site, '.stage/built-versions.json')

const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]))
const write = (p, c) => {
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, c)
}
// Add front matter keys a page does not already set.
export function withFrontmatter(text, extra) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text)
  if (!m) return text
  const add = Object.entries(extra)
    .filter(([k]) => !new RegExp(`^${k}:`, 'm').test(m[1]))
    .map(([k, v]) => `${k}: ${v}`)
  return add.length ? `---\n${m[1]}\n${add.join('\n')}\n---\n` + text.slice(m[0].length) : text
}
// Set one front matter key, replacing the page's own value if it has one.
export function setFrontmatter(text, key, value) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text)
  if (!m) return text
  const line = `${key}: ${value}`
  const has = new RegExp(`^${key}:.*$`, 'm')
  const fm = has.test(m[1]) ? m[1].replace(has, line) : `${m[1]}\n${line}`
  return `---\n${fm}\n---\n` + text.slice(m[0].length)
}
const isPage = (p) => /\.mdx?$/.test(p)
// The description and head tags search engines read (scripts/seo.mjs, #3423).
function withSeo(text, head = []) {
  const description = describe(text)
  const extra = {}
  if (description) extra.description = JSON.stringify(description)
  if (head.length) extra.head = JSON.stringify(head)
  return withFrontmatter(text, extra)
}

function stageNext() {
  const out = join(site, '.stage/next/src')
  rmSync(join(site, '.stage/next'), { recursive: true, force: true })
  cpSync(join(site, 'src/content.config.ts'), join(out, 'content.config.ts'))
  const src = workingTree()
  const files = convertTree({ ...src, prefix: '/next/', ref: 'main', edit: true, exclude: isUnpublished })
  // The "unreleased" banner is src/overrides/NextBanner.astro, not front
  // matter: a front-matter banner here would render as a second banner.
  for (const [rel, content] of files) write(join(out, 'content/docs', rel), isPage(rel) ? withSeo(addLegacyAnchors(rel, content)) : content)
  return files.size
}

// #1997/#2398: on main (DOCS_RELEASED_ONLY=1), the newest listed version is
// built only once its release is published: its tag exists and the tag
// pipeline's release-main-pipeline-guard succeeded. The release merge commits
// the new version's snapshot before the tag exists, and must not switch / to
// it. `run(tag)` is the exit status of scripts/resolve-docs-version.sh
// --require-tag for that tag (0 published, 3 no tag yet, 5 guard not success,
// anything else: lookup failed, which fails the build rather than guessing).
// scripts/release-lookup.mjs asked before this script ran, and says why only
// the newest entry is asked about; main() passes its recorded answer.
export function releasedVersions(list, run) {
  if (process.env.DOCS_RELEASED_ONLY !== '1' || list.length === 0) return list
  const [{ slug, tag }, ...older] = list
  const why = unpublished(tag, run(tag))
  if (!why) return list
  console.log(`INFO: ${slug} left out of this build: release ${tag} is not published yet (${why}); its tag pipeline publishes it (#1997)`)
  return older
}

// What astro build sees: this process's environment without any *_TOKEN
// variable. The build needs none: the one lookup that reads GITLAB_API_TOKEN
// is scripts/release-lookup.mjs, which runs before this script.
export function buildEnv(env, extra = {}) {
  const out = {}
  for (const [k, v] of Object.entries(env)) if (!/TOKEN$/i.test(k)) out[k] = v
  return { ...out, ...extra }
}

function stageGA(active) {
  assertVersions(active)
  const ga = newestGA(active)
  const out = join(site, '.stage/ga/src')
  rmSync(join(site, '.stage/ga'), { recursive: true, force: true })
  cpSync(join(site, 'src/content.config.ts'), join(out, 'content.config.ts'))
  const docs = join(site, 'src/content/docs')
  const listed = new Set(versions.map((v) => v.slug))
  const built = new Set(active.map((v) => v.slug))
  for (const name of readdirSync(docs)) {
    if (!listed.has(name)) throw new Error(`src/content/docs/${name} is not a version in docs-versions.mjs; the current tree is docs/, not this directory`)
  }
  // A failed or skipped cut must fail here, loudly: starlight-versions would
  // otherwise "cut" a listed version with no snapshot by copying the staged
  // root, which is the PREVIOUS release.
  for (const { slug } of active) {
    for (const p of [join(docs, slug), join(site, 'src/content/versions', `${slug}.json`)]) {
      if (!existsSync(p)) throw new Error(`docs version ${slug} is listed in docs-versions.mjs but ${relative(site, p)} is missing: run \`npm run cut -- ${slug} <tag>\` (docs/maintainers/docs-site.md)`)
    }
  }
  for (const { slug } of active) cpSync(join(site, 'src/content/versions', `${slug}.json`), join(out, 'content/versions', `${slug}.json`))
  // "Last updated" on an archived page (and on the root, which is one) is the
  // last commit of its snapshot file: the cut, or a later re-pin or fix. The
  // snapshot itself records `lastUpdated: false` (the cut has no date to give),
  // so the date is set here, at stage time. A snapshot file that is not
  // committed yet (a cut in progress) shows no date.
  const dates = lastCommitDates('docs-site/src/content/docs/')
  let n = 0
  for (const file of walk(docs)) {
    const rel = relative(docs, file)
    if (!built.has(rel.split('/')[0])) continue
    const edit = JSON.stringify(`${REPO_URL}/-/edit/main/docs-site/src/content/docs/${rel}`)
    const raw = readFileSync(file)
    const date = dates.get(`docs-site/src/content/docs/${rel}`) ?? 'false'
    const page = isPage(rel) ? setFrontmatter(withFrontmatter(raw.toString('utf8'), { editUrl: edit }), 'lastUpdated', date) : raw
    const version = rel.split('/')[0]
    const head = isPage(rel) ? headFor({ version, newest: ga.slug, url: pageUrl(rel) }) : []
    write(join(out, 'content/docs', rel), isPage(rel) ? withSeo(page, head) : page)
    n++
    // The newest GA snapshot is also the root.
    if (rel.startsWith(`${ga.slug}/`)) {
      const rootRel = rel.slice(ga.slug.length + 1)
      write(join(out, 'content/docs', rootRel), isPage(rel) ? withSeo(reprefix(page, `/${ga.slug}/`, '/')) : raw)
      n++
    }
  }
  return n
}

function build(target, active) {
  const only = active.map((v) => v.slug).join(',')
  const r = spawnSync(join(site, 'node_modules/.bin/astro'), ['build'], { cwd: site, encoding: 'utf8', maxBuffer: 256e6, env: buildEnv(process.env, { DOCS_TARGET: target, DOCS_VERSIONS: only }) })
  process.stdout.write(r.stdout ?? '')
  process.stderr.write(r.stderr ?? '')
  if (r.error || r.status !== 0) throw new Error(`astro build (${target}) failed: ${r.error?.message ?? `exit ${r.status ?? r.signal}`}`)
  const warnings = unexpectedWarnings(`${r.stdout}\n${r.stderr}`)
  if (warnings.length) throw new Error(`astro build (${target}) warned; fix these, or list them in scripts/build-warnings.mjs:\n${warnings.join('\n')}`)
}

// Run only when invoked directly, so the tests can import releasedVersions.
if (import.meta.url !== pathToFileURL(process.argv[1]).href) process.exitCode = process.exitCode ?? 0
else main()

function main() {
const args = process.argv.slice(2)
const stageOnly = args.indexOf('--stage')
const t = stageOnly >= 0 ? (args[stageOnly + 1] ?? 'next') : null
// Staging next is docs/ converted as it is: no release state is involved.
if (t !== null && t !== 'ga') {
  console.log(`staged ${t}: ${stageNext()} files`)
  return
}
// On main, what is released was looked up before this script ran
// (scripts/release-lookup.mjs); nothing here asks again.
const releasedOnly = process.env.DOCS_RELEASED_ONLY === '1'
const lookup = releasedOnly ? readLookup({ listed: versions, version: appVersion() }) : null
const active = releasedVersions(versions, () => lookup.newest.rc)
if (t === 'ga') {
  console.log(`staged ga: ${stageGA(active)} files`)
} else {
  // A failed build must not leave the previous build's manifest or decision behind.
  for (const f of [builtManifest, join(site, 'publish-decision.txt')]) rmSync(f, { force: true })
  console.log(`staged ga: ${stageGA(active)} files`)
  build('ga', active)
  console.log(`staged next: ${stageNext()} files`)
  build('next', active)
  const dist = join(site, 'dist')
  rmSync(dist, { recursive: true, force: true })
  cpSync(join(site, 'dist-ga'), dist, { recursive: true })
  cpSync(join(site, 'dist-next'), join(dist, 'next'), { recursive: true })
  // public/ is copied into both builds; the site-wide files belong at the root only.
  for (const f of ['_redirects', 'googled53d7e4b717185a1.html', 'robots.txt']) rmSync(join(dist, 'next', f), { force: true })
  for (const f of readdirSync(dist).filter((n) => /^sitemap-\d+\.xml$/.test(n))) writeFileSync(join(dist, f), pruneSitemap(readFileSync(join(dist, f), 'utf8')))
  console.log(`assembled dist/: ${walk(dist).length} files`)
  // What was built, for check-version-anchors.mjs, and whether `pages` may
  // publish it (scripts/publish-decision.mjs).
  write(builtManifest, JSON.stringify({ versions: active.map((v) => v.slug) }, null, 2) + '\n')
  const tag = process.env.CI_COMMIT_TAG ?? ''
  const tags = tag ? execFileSync('git', ['-C', repo, 'tag', '--list', 'v*'], { encoding: 'utf8' }).split('\n').filter(Boolean) : []
  const d = publishDecision({ listed: versions, built: active, tag, tags, releasedOnly, current: lookup?.current })
  writeFileSync(join(site, 'publish-decision.txt'), `${d.publish ? 'publish' : 'skip'}: ${d.reason}\n`)
  console.log(`publish decision: ${d.publish ? 'publish' : 'skip'}: ${d.reason}`)
}
}
