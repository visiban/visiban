#!/usr/bin/env node
// Tests for scripts/version-slugs.mjs and public/_redirects, with negative controls (#1271, #2019).
// Usage (from docs-site/): node scripts/test-version-slugs.mjs   (npm run test:versions)
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SLUG_PATTERN, assertVersions, newestGA } from './version-slugs.mjs'
import { sidebarProblems } from './check-sidebar.mjs'
import { convertTree } from './mkdocs-convert.mjs'
import { workingTree } from './source-tree.mjs'
import { isUnpublished } from '../sidebar.mjs'
import { versions } from '../docs-versions.mjs'
import { releasedVersions, buildEnv, setFrontmatter } from './build-site.mjs'
import { shownDate } from './check-last-updated.mjs'
import { bannerProblems } from './check-banners.mjs'
import { checkedVersions } from './check-version-anchors.mjs'
import { publishDecision, newestTag } from './publish-decision.mjs'
import { NEXT_LABEL, builtVersions, currentEntry, hasSource, pageSources, pagePath, versionMenu, counterpart, elsewhere } from './version-menu.mjs'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { expected, unexpectedWarnings } from './build-warnings.mjs'
import { appVersion, lookupReleases, readLookup, unpublished } from './release-lookup.mjs'

let passed = 0
const t = (name, fn) => {
  fn()
  passed++
  console.log(`ok - ${name}`)
}
const v = (...slugs) => slugs.map((slug) => ({ slug }))

t('accepts GA minor lines and pre-releases', () => {
  for (const s of ['v1.2', 'v0.9', 'v10.0', 'v1.2.0-alpha.1', 'v1.2.0-beta.3', 'v1.2.0-rc.10', 'v2.0.1-rc.0']) {
    assert.ok(SLUG_PATTERN.test(s), s)
  }
})

t('refuses malformed slugs (negative controls)', () => {
  for (const s of [
    '1.2', // the exact #1270 shape: no v prefix
    'v01.2', // leading zero, major
    'v1.02', // leading zero, minor
    'v1.2.00-rc.1', // leading zero, patch
    'v1.2.0-rc.01', // leading zero, pre-release number
    'v1.2.0', // a GA patch is not a slug: GA docs are versioned per minor
    'v1.2x',
    'v1.2.0-preview.1',
    'v1.2.0-rc',
    'V1.2',
    ' v1.2',
    'v1.2/',
  ]) {
    assert.ok(!SLUG_PATTERN.test(s), s)
    assert.throws(() => assertVersions(v(s)), /must be vMAJOR/, s)
  }
})

t('accepts a newest-first list', () => {
  assertVersions(v('v1.3', 'v1.3.0-rc.1', 'v1.2', 'v1.2.0-beta.2', 'v1.2.0-beta.1', 'v1.2.0-alpha.1', 'v1.1', 'v1.0'))
})

t('refuses a duplicate (negative control)', () => {
  assert.throws(() => assertVersions(v('v1.2', 'v1.2')), /listed twice/)
})

t('refuses ascending or shuffled order (negative controls)', () => {
  assert.throws(() => assertVersions(v('v1.1', 'v1.2')), /newest first/)
  assert.throws(() => assertVersions(v('v1.2.0-alpha.1', 'v1.2')), /newest first/) // GA ranks above its pre-releases
  assert.throws(() => assertVersions(v('v1.2.0-alpha.2', 'v1.2.0-beta.1')), /newest first/)
  assert.throws(() => assertVersions(v('v1.10', 'v1.9', 'v1.11')), /newest first/)
})

t('compares numerically, not as strings (the #1270 sort bug)', () => {
  assertVersions(v('v1.10', 'v1.9')) // a string sort would put v1.9 first
  assert.throws(() => assertVersions(v('v1.9', 'v1.10')), /newest first/)
})

t('astro.config.mjs applies the guard to docs-versions.mjs, and that list passes', () => {
  const config = readFileSync(new URL('../astro.config.mjs', import.meta.url), 'utf8')
  assert.match(config, /from '\.\/scripts\/version-slugs\.mjs'/)
  assert.match(config, /from '\.\/docs-versions\.mjs'/)
  assert.match(config, /assertVersions\(versions\)/)
  assert.ok(versions.length > 0)
  assertVersions(versions)
  for (const { slug, tag } of versions) assert.match(tag, /^v\d+\.\d+\.\d+(-(alpha|beta|rc)\.\d+)?$/, `${slug} needs its git tag`)
})

// #2019 decision (2026-11-25): `/` serves the newest GA release, `/latest/*`
// is a permanent redirect to `/*`, and `/next/` is a real build of main, so it
// must not be redirected. These rules no longer move at a release.
const rules = (text) =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split(/\s+/))
const redirects = readFileSync(new URL('../public/_redirects', import.meta.url), 'utf8')

t('public/_redirects sends /latest/* to /:splat, permanently', () => {
  assert.deepEqual(rules(redirects).find(([from]) => from === '/latest/*'), ['/latest/*', '/:splat', '301'])
})

// /next/ is a real build: only a page it does not have redirects out of it,
// either unpublished (#2797, to GitLab) or merged into another page (#2798).
const nextPages = new Set(
  workingTree()
    .files.filter((p) => p.endsWith('.md') && !isUnpublished(p))
    .map((p) => `/next/${p.slice('docs/'.length, -'.md'.length).replace(/(^|\/)index$/, '')}/`.replace(/\/+$/, '/')),
)
const strayNext = (text) =>
  rules(text).filter(([from, to]) => {
    if (!from.startsWith('/next')) return false
    // A splat or placeholder matches pages that exist, even with a trailing slash.
    if (/[*:]/.test(from)) return true
    if (isUnpublished(from.slice('/next/'.length)) && to.startsWith('https://gitlab.com/')) return false
    return !(from.endsWith('/') && !nextPages.has(from) && nextPages.has(to))
  })

t('public/_redirects redirects /next/ only for pages it lacks (negative control: the spike rule)', () => {
  assert.deepEqual(strayNext(redirects), [])
  assert.equal(strayNext('/next/*   /:splat   302\n').length, 1)
  assert.equal(strayNext('/next/:section/ /next/features/ 302\n').length, 1) // a placeholder, despite the trailing slash
  assert.equal(strayNext('/next/features/board/ https://gitlab.com/x 302\n').length, 1)
  assert.equal(strayNext('/next/features/board/ /next/features/groups/ 302\n').length, 1) // the page exists
  assert.equal(strayNext('/next/features/gone/ /next/features/also-gone/ 302\n').length, 1) // dead target
})

t('every unpublished page redirects to its GitLab file from /next/, / and /v1.2/ (#2797)', () => {
  const hidden = workingTree().files.filter((p) => p.endsWith('.md') && isUnpublished(p))
  assert.ok(hidden.length > 0)
  const byFrom = new Map()
  for (const [from, to] of rules(redirects)) {
    assert.ok(!byFrom.has(from), `${from} has two rules; only the first applies`)
    byFrom.set(from, to)
  }
  for (const file of hidden) {
    const slug = file.slice('docs/'.length, -'.md'.length).replace(/\/index$/, '')
    for (const prefix of ['/next/', '/', '/v1.2/']) {
      const to = byFrom.get(`${prefix}${slug}/`) ?? ''
      assert.ok(to.startsWith('https://gitlab.com/visiban/visiban/-/blob/') && to.endsWith(`/${file}`), `${prefix}${slug}/ -> ${to || 'no rule'}`)
    }
  }
  // No older rule may land on a page the site no longer builds.
  for (const [from, to] of rules(redirects)) {
    const m = /^\/(?:next|v1\.2)\/(.+)\/$/.exec(to)
    if (m) assert.ok(!isUnpublished(m[1]), `${from} -> ${to} is unpublished`)
  }
  // GitLab Pages reads only the first 64 KiB and 1000 rules.
  assert.ok(Buffer.byteLength(redirects) < 64 * 1024)
  assert.ok(rules(redirects).length < 1000)
})

t('check:sidebar takes each page listed once or unpublished, never neither or both (#2797)', () => {
  const list = ['maintainers']
  const excluded = (p) => p === 'maintainers' || p.startsWith('maintainers/')
  const run = (pages, slugs) => sidebarProblems(pages, slugs, list, excluded)
  assert.deepEqual(run(['index', 'maintainers', 'maintainers/x'], ['index']), [])
  assert.deepEqual(run(['index', 'new', 'maintainers'], ['index']), ['NOT IN SIDEBAR: docs/new.md'])
  assert.deepEqual(run(['index', 'maintainers'], ['index', 'maintainers']), ['BOTH IN SIDEBAR AND UNPUBLISHED: maintainers'])
  assert.deepEqual(run(['index', 'maintainers'], ['index', 'index']), ['LISTED 2 TIMES: index'])
  assert.deepEqual(run(['index'], ['index']), ['UNPUBLISHED ENTRY MATCHES NO PAGE: maintainers'])
})

t('an unpublished page is not built, and a link to it becomes a GitLab link (#2797)', () => {
  const docs = {
    'docs/index.md': '# Home\n\n[runners](maintainers/ci-runners.md#setup) [build](development/testing.md)\n',
    'docs/maintainers/ci-runners.md': '# Runners\n',
    'docs/development/testing.md': '# Testing\n',
  }
  const out = convertTree({ files: Object.keys(docs), read: (p) => docs[p], prefix: '/next/', exclude: isUnpublished })
  assert.deepEqual([...out.keys()].sort(), ['development/testing.md', 'index.md'])
  assert.match(out.get('index.md'), /\(https:\/\/gitlab\.com\/visiban\/visiban\/-\/blob\/main\/docs\/maintainers\/ci-runners\.md#setup\)/)
  assert.match(out.get('index.md'), /\(\/next\/development\/testing\/\)/)
  // A name that only starts like an entry stays published (negative control).
  assert.ok(!isUnpublished('docs/development/sonarcloud-notes.md'))
  assert.ok(isUnpublished('docs/development/board-redesign/board-peek.png'))
})

t('every mike version directory redirects to its minor', () => {
  const mike = ['v1.2.0', 'v1.2.0-rc.1', 'v1.2.0-beta.3', 'v1.2.0-beta.2', 'v1.2.0-beta.1', 'v1.2.0-alpha.4', 'v1.2.0-alpha.3', 'v1.2.0-alpha.2', 'v1.2.0-alpha.1',
    'v1.1.0', 'v1.1.0-rc.3', 'v1.1.0-rc.2', 'v1.1.0-rc.1',
    'v1.0.0', 'v1.0.0-rc.11', 'v1.0.0-rc.10', 'v1.0.0-rc.9', 'v1.0.0-rc.8', 'v1.0.0-rc.6', 'v1.0.0-rc.5', 'v1.0.0-rc.4', 'v1.0.0-rc.3']
  assert.equal(mike.length, 22)
  const slugs = new Set(versions.map((x) => x.slug))
  for (const dir of mike) {
    const rule = rules(redirects).find(([from]) => from === `/${dir}/*`)
    assert.ok(rule, `no rule for /${dir}/`)
    const minor = /^v\d+\.\d+/.exec(dir)[0]
    assert.equal(rule[1], `/${minor}/:splat`, dir)
    assert.ok(slugs.has(minor), `${minor} is not an archived version`)
  }
})

t('newestGA picks the first GA minor, and refuses a list without one (negative control)', () => {
  assert.equal(newestGA(v('v1.3.0-rc.1', 'v1.2', 'v1.1')).slug, 'v1.2')
  assert.throws(() => newestGA(v('v1.3.0-rc.1')), /no GA minor/)
})

const withReleasedOnly = (value, fn) => {
  const prev = process.env.DOCS_RELEASED_ONLY
  try {
    if (value === undefined) delete process.env.DOCS_RELEASED_ONLY
    else process.env.DOCS_RELEASED_ONLY = value
    fn()
  } finally {
    if (prev === undefined) delete process.env.DOCS_RELEASED_ONLY
    else process.env.DOCS_RELEASED_ONLY = prev
  }
}
const list = [{ slug: 'v1.3', tag: 'v1.3.0' }, { slug: 'v1.2', tag: 'v1.2.0' }, { slug: 'v1.1', tag: 'v1.1.0' }]

t('on main, an unpublished release is left out and a failed lookup refuses (#1997, #2398)', () => {
  withReleasedOnly(undefined, () => assert.equal(releasedVersions(list, () => 3).length, 3)) // MR and tag builds: everything
  withReleasedOnly('1', () => {
    assert.deepEqual(releasedVersions(list, (tag) => (tag === 'v1.3.0' ? 3 : 0)).map((x) => x.slug), ['v1.2', 'v1.1']) // no tag yet
    assert.deepEqual(releasedVersions(list, (tag) => (tag === 'v1.3.0' ? 5 : 0)).map((x) => x.slug), ['v1.2', 'v1.1']) // guard not success
    assert.throws(() => releasedVersions(list, () => 4), /refusing to guess/) // negative control: never fail open
  })
})

t('on main, an older version whose tag pipeline has no guard job stays in the build', () => {
  // v1.1.0's tag pipeline predates release-main-pipeline-guard: its lookup is 5 forever.
  const rc = { 'v1.3.0': 0, 'v1.2.0': 0, 'v1.1.0': 5 }
  const asked = []
  withReleasedOnly('1', () => {
    const got = releasedVersions(list, (tag) => (asked.push(tag), rc[tag]))
    assert.deepEqual(got.map((x) => x.slug), ['v1.3', 'v1.2', 'v1.1'])
  })
  assert.deepEqual(asked, ['v1.3.0']) // only the newest listed version is looked up
})

t('the anchor check covers only the versions built, and only those mike published (partial build)', () => {
  const listed = [{ slug: 'v1.3' }, { slug: 'v1.2' }, { slug: 'v1.1' }]
  const mike = (slug) => slug !== 'v1.3'
  // main before the v1.3.0 tag: v1.3 is listed but left out of the build
  assert.deepEqual(checkedVersions(listed, ['v1.2', 'v1.1'], mike).map((x) => x.slug), ['v1.2', 'v1.1'])
  // the release MR: v1.3 is built, but mike never published it
  assert.deepEqual(checkedVersions(listed, ['v1.3', 'v1.2', 'v1.1'], mike).map((x) => x.slug), ['v1.2', 'v1.1'])
  // negative control: no manifest means no build, never "nothing to check"
  assert.throws(() => checkedVersions(listed, null, mike), /npm run build/)
})

t('main publishes only a build with the newest listed version (#2019)', () => {
  const built = list.slice(1)
  const current = { version: 'v1.3.0', rc: 0 }
  assert.equal(publishDecision({ listed: list, built: list, releasedOnly: true, current }).publish, true)
  const d = publishDecision({ listed: list, built, releasedOnly: true, current: { version: 'v1.3.0', rc: 3 } })
  assert.equal(d.publish, false)
  assert.match(d.reason, /leaves out v1\.3/)
})

// The decision main reaches for a tree whose .env.example names `version`,
// given what the release lookup answers for each tag.
const onMain = (version, rcs) => {
  const asked = []
  const lookup = lookupReleases({ listed: list, version, run: (tag) => (asked.push(tag), rcs[tag] ?? 3) })
  let built
  withReleasedOnly('1', () => (built = releasedVersions(list, () => lookup.newest.rc)))
  return { ...publishDecision({ listed: list, built, releasedOnly: true, current: lookup.current }), built: built.map((x) => x.slug), asked }
}
const out = { 'v1.3.0': 0, 'v1.2.0': 0, 'v1.1.0': 0 }

t('a docs push to main publishes when .env.example names a published release', () => {
  const d = onMain('v1.3.0', out)
  assert.equal(d.publish, true)
  assert.deepEqual(d.built, ['v1.3', 'v1.2', 'v1.1'])
  assert.deepEqual(d.asked, ['v1.3.0']) // one lookup answers both questions
  // between releases on a patch or a pre-release line, once its tag guard passed
  assert.equal(onMain('v1.3.1', { ...out, 'v1.3.1': 0 }).publish, true)
  assert.equal(onMain('v1.4.0-rc.1', { ...out, 'v1.4.0-rc.1': 0 }).publish, true)
})

t('a 1.3.1 release merge does not publish from main before its tag and guard (#1997, #2398)', () => {
  // The merge re-pins the v1.3 snapshot to v1.3.1. v1.3.0 is long published, so
  // the build is complete; only the .env.example lookup can hold it back.
  for (const [rc, why] of [[3, /v1\.3\.1, whose release is not published yet \(its tag does not exist yet\)/], [5, /v1\.3\.1, .*its tag guard has not succeeded/]]) {
    const d = onMain('v1.3.1', { ...out, 'v1.3.1': rc })
    assert.deepEqual(d.built, ['v1.3', 'v1.2', 'v1.1'])
    assert.deepEqual(d.asked, ['v1.3.0', 'v1.3.1'])
    assert.equal(d.publish, false)
    assert.match(d.reason, why)
  }
})

t('a 1.4.0-rc.1 release merge does not publish /next/ from main before its tag and guard', () => {
  for (const rc of [3, 5]) {
    const d = onMain('v1.4.0-rc.1', { ...out, 'v1.4.0-rc.1': rc })
    assert.deepEqual(d.built, ['v1.3', 'v1.2', 'v1.1'])
    assert.equal(d.publish, false)
    assert.match(d.reason, /v1\.4\.0-rc\.1, whose release is not published yet/)
  }
})

t('main never publishes without the .env.example lookup, or on a failed one (negative controls)', () => {
  assert.equal(publishDecision({ listed: list, built: list, releasedOnly: true }).publish, false)
  assert.equal(publishDecision({ listed: list, built: list, releasedOnly: true, current: { version: 'v1.3.1' } }).publish, false)
  assert.equal(publishDecision({ listed: list, built: list, releasedOnly: true, current: { version: 'v1.3.1', rc: 4 } }).publish, false)
  assert.throws(() => onMain('v1.3.1', { ...out, 'v1.3.1': 4 }), /could not tell whether v1\.3\.1 is published.*refusing to guess/)
  assert.throws(() => onMain('v1.3.1', { ...out, 'v1.3.1': 1 }), /refusing to guess/)
  assert.throws(() => unpublished('v1.3.1', null), /refusing to guess/) // the script was killed
  // off main (an MR, a local build) nothing is looked up and nothing is held back
  assert.equal(publishDecision({ listed: list, built: list }).publish, true)
})

t('the build reads only a lookup written for this tree (negative controls)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docs-lookup-test-'))
  try {
    const file = join(dir, 'release-lookup.json')
    const env = join(dir, '.env.example')
    writeFileSync(env, '# comment\nOTHER=1\nAPP_VERSION=1.3.1\n')
    assert.equal(appVersion(env), 'v1.3.1') // v-prefixed, as resolve-docs-version.sh prints it
    writeFileSync(env, 'OTHER=1\n')
    assert.throws(() => appVersion(env), /no APP_VERSION= line/)
    assert.throws(() => readLookup({ listed: list, version: 'v1.3.1', file }), /release-lookup\.json is missing/)
    const lookup = lookupReleases({ listed: list, version: 'v1.3.1', run: (tag) => (tag === 'v1.3.1' ? 5 : 0) })
    writeFileSync(file, JSON.stringify(lookup))
    assert.deepEqual(readLookup({ listed: list, version: 'v1.3.1', file }), lookup)
    assert.throws(() => readLookup({ listed: list, version: 'v1.3.2', file }), /not written for this tree/) // APP_VERSION moved on
    assert.throws(() => readLookup({ listed: [{ slug: 'v1.4', tag: 'v1.4.0' }, ...list], version: 'v1.3.1', file }), /not written for this tree/)
    writeFileSync(file, JSON.stringify({ releasedOnly: false })) // written off main
    assert.throws(() => readLookup({ listed: list, version: 'v1.3.1', file }), /not written for this tree/)
    writeFileSync(file, JSON.stringify({ ...lookup, current: { version: 'v1.3.1', rc: 4 } }))
    assert.throws(() => readLookup({ listed: list, version: 'v1.3.1', file }), /refusing to guess/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

t('the release lookup step imports nothing from node_modules', () => {
  // docs-build runs it before `npm ci`.
  const src = readFileSync(new URL('./release-lookup.mjs', import.meta.url), 'utf8')
  const specifiers = [...src.matchAll(/(?:from|import\()\s*'([^']+)'/g)].map((m) => m[1])
  assert.ok(specifiers.length >= 5)
  for (const s of specifiers) assert.ok(s.startsWith('node:') || s === '../docs-versions.mjs', s)
  const ci = readFileSync(new URL('../../.gitlab-ci.yml', import.meta.url), 'utf8')
  const job = ci.slice(ci.indexOf('\ndocs-build:\n'))
  const at = (line) => {
    const i = job.indexOf(`\n    - ${line}`)
    assert.ok(i >= 0, `docs-build has no step "${line}"`)
    return i
  }
  assert.ok(at('node scripts/release-lookup.mjs') < at('unset GITLAB_API_TOKEN'))
  assert.ok(at('unset GITLAB_API_TOKEN') < at('npm ci'))
  assert.ok(at('npm ci') < at('npm run build'))
})

t('a tag publishes only if it is the newest release tag (#2019)', () => {
  const tags = ['v1.1.0', 'v1.2.0', 'v1.2.1', 'v1.3.0-rc.1', 'v1.3.0', 'not-a-release', 'v1.10.0-alpha.1']
  assert.equal(newestTag(tags), 'v1.10.0-alpha.1') // numeric, not string order
  assert.equal(newestTag(['v1.3.0-rc.1', 'v1.3.0', 'v1.3.0-rc.2']), 'v1.3.0') // GA above its pre-releases
  const at = (tag, all) => publishDecision({ listed: list, built: list, tag, tags: all }).publish
  assert.equal(at('v1.3.0', ['v1.2.0', 'v1.3.0']), true)
  assert.equal(at('v1.2.0', ['v1.2.0', 'v1.3.0']), false) // a re-run of an older tag
  assert.equal(at('v1.2.1', ['v1.2.0', 'v1.2.1', 'v1.3.0']), false) // a patch on an older line
  assert.equal(at('v1.3.0', []), false) // negative control: no tags visible refuses
})

t('an archived page gets its snapshot file\'s last commit as "Last updated"', () => {
  const page = '---\ntitle: "Install"\nlastUpdated: false\n---\n\nlastUpdated: false in the body stays.\n'
  const dated = setFrontmatter(page, 'lastUpdated', '2026-11-20')
  assert.equal(dated, '---\ntitle: "Install"\nlastUpdated: 2026-11-20\n---\n\nlastUpdated: false in the body stays.\n')
  assert.equal(setFrontmatter('---\ntitle: "x"\n---\nbody\n', 'lastUpdated', '2026-11-20'), '---\ntitle: "x"\nlastUpdated: 2026-11-20\n---\nbody\n')
  assert.equal(setFrontmatter('no front matter\n', 'lastUpdated', '2026-11-20'), 'no front matter\n')
  assert.equal(setFrontmatter(page, 'lastUpdated', 'false'), page) // an uncommitted snapshot file shows no date
  // What `npm run check:last-updated` reads back from the built page.
  assert.equal(shownDate('<p>Last updated: <time datetime="2026-11-20T00:00:00.000Z">Nov 20, 2026</time></p>'), '2026-11-20')
  assert.equal(shownDate('<p>Edit page</p>'), null) // negative control: a page with no date
})

t('astro build gets no *_TOKEN variable', () => {
  const env = buildEnv({ PATH: '/bin', GITLAB_API_TOKEN: 'x', CI_JOB_TOKEN: 'y', GH_TOKEN: 'z', DOCS_TARGET: 'old' }, { DOCS_TARGET: 'ga' })
  assert.deepEqual(env, { PATH: '/bin', DOCS_TARGET: 'ga' })
  assert.ok(!Object.keys(buildEnv(process.env)).some((k) => /TOKEN$/i.test(k)))
})

const menuVersions = [
  { slug: 'v1.2', label: 'v1.2' },
  { slug: 'v1.1', label: 'v1.1' },
  { slug: 'v1.0', label: 'v1.0' },
]
const menuLatest = { slug: 'v1.2', label: 'v1.2' }
const hrefs = (menu) => menu.map(({ href }) => href)
const picked = (menu) => menu.filter(({ selected }) => selected).map(({ id }) => id)

t('version menu: /next/ is first, then the latest release, then each version', () => {
  const menu = versionMenu('/administration/sso/', 'ga', menuVersions, menuLatest)
  assert.deepEqual(
    menu.map(({ label }) => label),
    [NEXT_LABEL, 'v1.2 (latest)', 'v1.2', 'v1.1', 'v1.0'],
  )
  assert.deepEqual(hrefs(menu), ['/next/administration/sso/', '/administration/sso/', '/v1.2/administration/sso/', '/v1.1/administration/sso/', '/v1.0/administration/sso/'])
  assert.deepEqual(picked(menu), ['latest'])
})

t('version menu: every entry keeps the page path, from any version', () => {
  const want = ['/next/a/b/', '/a/b/', '/v1.2/a/b/', '/v1.1/a/b/', '/v1.0/a/b/']
  assert.deepEqual(hrefs(versionMenu('/next/a/b/', 'next', menuVersions, menuLatest)), want)
  assert.deepEqual(hrefs(versionMenu('/v1.1/a/b/', 'ga', menuVersions, menuLatest)), want)
  assert.deepEqual(hrefs(versionMenu('/', 'ga', menuVersions, menuLatest)), ['/next/', '/', '/v1.2/', '/v1.1/', '/v1.0/'])
})

t('version menu: exactly one entry is selected, the page\'s own', () => {
  assert.deepEqual(picked(versionMenu('/next/a/', 'next', menuVersions, menuLatest)), ['next'])
  assert.deepEqual(picked(versionMenu('/v1.1/a/', 'ga', menuVersions, menuLatest)), ['v1.1'])
  assert.deepEqual(picked(versionMenu('/v1.2/a/', 'ga', menuVersions, menuLatest)), ['v1.2'])
  assert.equal(currentEntry('/a/', 'ga', menuVersions), 'latest')
})

t('version menu: a path that only looks like a version is a root page (negative control)', () => {
  // v1.3 is not a built version, and "nextgen" is not "next".
  assert.equal(pagePath('/v1.3/a/', menuVersions), 'v1.3/a/')
  assert.equal(pagePath('/nextgen/a/', menuVersions), 'nextgen/a/')
  assert.equal(currentEntry('/v1.3/a/', 'ga', menuVersions), 'latest')
})

t('version menu: a version without the page links its home page', () => {
  // The page was added after v1.1 shipped: only v1.1 falls back.
  const has = (source) => source !== 'v1.1'
  assert.deepEqual(hrefs(versionMenu('/next/new/', 'next', menuVersions, menuLatest, has)), ['/next/new/', '/new/', '/v1.2/new/', '/v1.1/', '/v1.0/new/'])
})

t('version menu: a split or renamed page links where it lived, else its section (#3424)', () => {
  const has = (p) => ['features/board/', 'features/', 'features/rbac/roles/'].includes(p)
  assert.equal(counterpart('features/cards/', has), 'features/board/')
  assert.equal(counterpart('features/permissions/', has), 'features/rbac/roles/')
  assert.equal(counterpart('features/brand-new/', has), 'features/')
  assert.equal(counterpart('adr/0001-x/', has), '') // no section index: home
  assert.equal(counterpart('features/board/', has), 'features/board/')
})

t('version menu: every `elsewhere` entry and target names a real page (#3424)', () => {
  const site = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
  const has = pageSources(site, existsSync)
  const sources = ['next', ...versions.map(({ slug }) => slug)]
  for (const [from, targets] of Object.entries(elsewhere)) {
    // A key is a page in /next/, or one only an old release still has.
    assert.ok(sources.some((source) => has(source, from)) || redirects.includes(`/${from} `), from)
    // A target is a page some release has. A key /next/ no longer has was moved,
    // so its target may be a page only /next/ has.
    const reachable = has('next', from) ? versions.map(({ slug }) => slug) : sources
    for (const target of targets) assert.ok(reachable.some((source) => has(source, target)), `${from} -> ${target}`)
  }
})

t('version menu: a moved page maps both ways between a release and /next/ (#3417)', () => {
  const site = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
  const has = pageSources(site, existsSync)
  const inNext = (p) => has('next', p)
  const inRelease = (p) => has(versions[0].slug, p)
  assert.equal(counterpart('features/stable-uids/', inNext), 'api/stable-uids/')
  assert.equal(counterpart('api/stable-uids/', inRelease), 'features/stable-uids/') // until a release has the new path
})

t('version menu: a page split from a larger one opens that page in every release that has it (#3424)', () => {
  const site = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
  const has = pageSources(site, existsSync)
  const split = readdirSync(`${site}/../docs/api`)
    .map((f) => /^((auth|board|card|group|admin|mcp)-[a-z-]+)\.md$/.exec(f))
    .filter(Boolean)
  assert.ok(split.length > 30, `${split.length} split API pages`)
  let checked = 0
  for (const { slug } of versions) {
    for (const [, name, prefix] of split) {
      const page = `api/${name}/`
      const parent = `api/${{ auth: 'authentication', mcp: 'mcp', admin: 'admin', board: 'boards', card: 'cards', group: 'groups' }[prefix]}/`
      if (has(slug, page)) continue
      if (!has(slug, parent)) {
        // Older releases predate some sections; the newest must have them all.
        assert.notEqual(slug, versions[0].slug, `${slug} has neither ${page} nor ${parent}`)
        continue
      }
      checked++
      assert.equal(counterpart(page, (p) => has(slug, p)), parent, `${slug} ${page}`)
    }
  }
  assert.ok(checked > 0, 'no release had a split page to fall back from')
})

t('version menu: the entries use counterpart() for a page a release lacks (#3424)', () => {
  const only = (source, page) => page === 'features/board/'
  const menu = versionMenu('/next/features/cards/', 'next', versions, newestGA(versions), only)
  assert.equal(menu.find(({ id }) => id === 'v1.2').href, '/v1.2/features/board/')
})

t('a build warning fails unless it is expected (#3428)', () => {
  assert.deepEqual(unexpectedWarnings(`12:00:00 [WARN] [content] ${expected[0]}\n12:00:00 [build] ok\n`), [])
  assert.equal(unexpectedWarnings('12:00:00 \x1b[33m[WARN]\x1b[39m [astro-expressive-code] language "pycon" could not be found').length, 1)
})

t('version menu: page sources map a path to .md, .mdx or index files', () => {
  const files = new Set(['d/index.md', 'd/a/b.md', 'd/c.mdx', 'd/e/index.mdx'])
  const exists = (f) => files.has(f)
  for (const page of ['', 'a/b/', 'c/', 'e/']) assert.ok(hasSource('d', page, exists), page)
  for (const page of ['a/', 'x/', '404/']) assert.ok(!hasSource('d', page, exists), page) // negative controls
  const seen = []
  pageSources('/s', (f) => (seen.push(f), false))('next', 'a/')
  pageSources('/s', (f) => (seen.push(f), false))('v1.1', 'a/')
  assert.ok(seen.includes('/s/../docs/a.md') && seen.includes('/s/src/content/docs/v1.1/a.md'))
})

t('version menu: /next/ has no unpublished page, whatever docs/ holds (#2797)', () => {
  const has = pageSources('/s', () => true)
  assert.ok(!has('next', 'maintainers/ci-runners/'))
  assert.ok(has('next', 'development/testing/'))
  assert.ok(has('v1.1', 'maintainers/ci-runners/')) // v1.0 and v1.1 stay as published
})

t('version menu: the build reads DOCS_VERSIONS like astro.config.mjs', () => {
  assert.deepEqual(builtVersions(menuVersions, {}), menuVersions)
  assert.deepEqual(builtVersions(menuVersions, { DOCS_VERSIONS: 'v1.1' }), [menuVersions[1]])
})

t('banners: one ignored "unreleased" banner on /next/, none on releases', () => {
  const ours = '<div class="vb-next-banner astro-x" data-pagefind-ignore>dev</div>'
  const fm = '<div class="sl-banner astro-y">old</div>'
  assert.deepEqual(bannerProblems(`<main>${ours}</main>`, true), [])
  assert.deepEqual(bannerProblems('<main></main>', false), [])
  // Negative controls: each way it went wrong, or could.
  assert.deepEqual(bannerProblems(`${ours}${fm}`, true), ['a second, front-matter banner'])
  assert.deepEqual(bannerProblems('<main></main>', true), ['0 "unreleased" banners, want 1'])
  assert.deepEqual(bannerProblems(ours, false), ['an "unreleased" banner on a release page'])
  assert.deepEqual(bannerProblems('<div class="vb-next-banner">dev</div>', true), ['the "unreleased" banner is in the search index'])
  assert.deepEqual(bannerProblems(fm, false), []) // a release page's own front-matter banner is fine
})

console.log(`${passed} tests passed`)
