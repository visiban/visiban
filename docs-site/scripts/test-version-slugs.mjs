#!/usr/bin/env node
// Tests for scripts/version-slugs.mjs and public/_redirects, with negative controls (#1271, #2019).
// Usage (from docs-site/): node scripts/test-version-slugs.mjs   (npm run test:versions)
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SLUG_PATTERN, assertVersions, newestGA } from './version-slugs.mjs'
import { versions } from '../docs-versions.mjs'
import { releasedVersions, buildEnv } from './build-site.mjs'
import { checkedVersions } from './check-version-anchors.mjs'
import { publishDecision, newestTag } from './publish-decision.mjs'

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

t('public/_redirects never redirects /next/ (negative control: the spike rule)', () => {
  assert.ok(!rules(redirects).some(([from]) => from.startsWith('/next')))
  assert.ok(rules('/next/*   /:splat   302\n').some(([from]) => from.startsWith('/next')))
})

t('every mike version directory redirects to its minor, or to the root for 1.0', () => {
  const mike = ['v1.2.0', 'v1.2.0-rc.1', 'v1.2.0-beta.3', 'v1.2.0-beta.2', 'v1.2.0-beta.1', 'v1.2.0-alpha.4', 'v1.2.0-alpha.3', 'v1.2.0-alpha.2', 'v1.2.0-alpha.1',
    'v1.1.0', 'v1.1.0-rc.3', 'v1.1.0-rc.2', 'v1.1.0-rc.1',
    'v1.0.0', 'v1.0.0-rc.11', 'v1.0.0-rc.10', 'v1.0.0-rc.9', 'v1.0.0-rc.8', 'v1.0.0-rc.6', 'v1.0.0-rc.5', 'v1.0.0-rc.4', 'v1.0.0-rc.3']
  assert.equal(mike.length, 22)
  const slugs = new Set(versions.map((x) => x.slug))
  for (const dir of mike) {
    const rule = rules(redirects).find(([from]) => from === `/${dir}/*`)
    assert.ok(rule, `no rule for /${dir}/`)
    const minor = /^v\d+\.\d+/.exec(dir)[0]
    assert.equal(rule[1], slugs.has(minor) ? `/${minor}/:splat` : '/:splat', dir)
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
  assert.equal(publishDecision({ listed: list, built: list, releasedOnly: true }).publish, true)
  const d = publishDecision({ listed: list, built, releasedOnly: true })
  assert.equal(d.publish, false)
  assert.match(d.reason, /leaves out v1\.3/)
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

t('astro build gets no *_TOKEN variable', () => {
  const env = buildEnv({ PATH: '/bin', GITLAB_API_TOKEN: 'x', CI_JOB_TOKEN: 'y', GH_TOKEN: 'z', DOCS_TARGET: 'old' }, { DOCS_TARGET: 'ga' })
  assert.deepEqual(env, { PATH: '/bin', DOCS_TARGET: 'ga' })
  assert.ok(!Object.keys(buildEnv(process.env)).some((k) => /TOKEN$/i.test(k)))
})

console.log(`${passed} tests passed`)
