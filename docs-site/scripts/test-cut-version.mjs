#!/usr/bin/env node
// Tests for the docs version cut (#2019): scripts/cut-version.mjs and
// scripts/write-version.mjs, with negative controls. The cut runs only at
// release time (scripts/release.sh), so nothing else exercises it.
//
// Usage (from docs-site/): node scripts/test-cut-version.mjs   (npm run test:cut)
//
// Each test works on a throwaway site: the real scripts and the real
// docs-versions.mjs copied into a temporary <root>/docs-site/, beside a small
// <root>/docs/. The scripts find the site from their own location, so the cut
// under test reads and writes only the copy.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { assertVersions, newestGA } from './version-slugs.mjs'
import { versions as realVersions } from '../docs-versions.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const SCRIPTS = ['cut-version.mjs', 'write-version.mjs', 'mkdocs-convert.mjs', 'anchors.mjs', 'source-tree.mjs', 'version-slugs.mjs', 'check-archive.mjs']
const SIDEBAR = [{ slug: 'index' }, { slug: 'getting-started/installation' }]

function tempSite() {
  const root = mkdtempSync(join(tmpdir(), 'docs-cut-test-'))
  const site = join(root, 'docs-site')
  mkdirSync(join(site, 'scripts'), { recursive: true })
  for (const f of SCRIPTS) cpSync(join(here, f), join(site, 'scripts', f))
  cpSync(join(here, '../docs-versions.mjs'), join(site, 'docs-versions.mjs'))
  // The converter's heading ids come from a package (scripts/anchors.mjs), so
  // the copy shares the real node_modules. remove() unlinks it, nothing more.
  symlinkSync(join(here, '../node_modules'), join(site, 'node_modules'), 'dir')
  writeFileSync(join(site, 'sidebar.mjs'), `export const sidebar = ${JSON.stringify(SIDEBAR)}\nexport const isUnpublished = (p) => /(^|\\/)maintainers\\//.test(p)\n`)
  mkdirSync(join(root, 'docs/getting-started'), { recursive: true })
  writeFileSync(join(root, 'docs/index.md'), '# Home\n\nStart with the [install guide](getting-started/installation.md).\n')
  writeFileSync(join(root, 'docs/getting-started/installation.md'), '# Installation\n\nFirst draft.\n')
  const docs = join(site, 'src/content/docs')
  let imports = 0
  return {
    root,
    site,
    docs,
    json: (slug) => join(site, 'src/content/versions', `${slug}.json`),
    list: () => readFileSync(join(site, 'docs-versions.mjs'), 'utf8'),
    // docs-versions.mjs as a fresh import: what astro.config.mjs and the build will read.
    versions: async () => (await import(`${pathToFileURL(join(site, 'docs-versions.mjs')).href}?read=${++imports}`)).versions,
    cut: (...args) => spawnSync(process.execPath, [join(site, 'scripts/cut-version.mjs'), ...args], { cwd: site, encoding: 'utf8' }),
    // A cut for which `git rev-parse` finds the tag: a stand-in git, so this
    // runs on the CI image, which has none.
    cutWithTag: (...args) => {
      const bin = join(root, 'bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      return spawnSync(process.execPath, [join(site, 'scripts/cut-version.mjs'), ...args], { cwd: site, encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
    },
    partials: () => (existsSync(docs) ? readdirSync(docs).filter((n) => n.includes('.partial-')) : []),
    writeVersion: async () => (await import(pathToFileURL(join(site, 'scripts/write-version.mjs')).href)).writeVersion,
    remove: () => rmSync(root, { recursive: true, force: true }),
  }
}

let passed = 0
const t = async (name, fn) => {
  const s = tempSite()
  try {
    await fn(s)
  } finally {
    s.remove()
  }
  passed++
  console.log(`ok - ${name}`)
}

// The next GA minor after the newest one the real list has: a cut the real
// docs-versions.mjs must accept.
const [, major, minor] = /^v(\d+)\.(\d+)/.exec(newestGA(realVersions).slug)
const NEXT = `v${major}.${Number(minor) + 1}`
const NEXT_TAG = `${NEXT}.0`
const OLDER = 'v0.1'

await t('a cut writes the snapshot, its sidebar, and a docs-versions.mjs entry the guard accepts', async (s) => {
  const r = s.cut(NEXT, NEXT_TAG)
  assert.equal(r.status, 0, r.stderr)
  const home = readFileSync(join(s.docs, NEXT, 'index.md'), 'utf8')
  assert.match(home, new RegExp(`\\]\\(/${NEXT.replace('.', '\\.')}/getting-started/installation/`)) // links live under the version
  assert.match(readFileSync(join(s.docs, NEXT, 'getting-started/installation.md'), 'utf8'), /First draft\./)
  assert.deepEqual(JSON.parse(readFileSync(s.json(NEXT), 'utf8')), { sidebar: SIDEBAR })
  const versions = await s.versions()
  assert.deepEqual(versions[0], { slug: NEXT, label: NEXT, tag: NEXT_TAG })
  assert.deepEqual(versions.slice(1), realVersions) // inserted at the top, nothing else touched
  assertVersions(versions)
  assert.equal(newestGA(versions).slug, NEXT)
  assert.deepEqual(s.partials(), [])
})

await t('a rerun refuses an existing slug without --replace, and --replace rebuilds it without a second entry', async (s) => {
  assert.equal(s.cut(NEXT, NEXT_TAG).status, 0)
  const listBefore = s.list()
  writeFileSync(join(s.root, 'docs/getting-started/installation.md'), '# Installation\n\nSecond draft.\n')
  const again = s.cut(NEXT, NEXT_TAG)
  assert.notEqual(again.status, 0)
  assert.match(again.stderr, /already exists .*pass --replace/)
  assert.match(readFileSync(join(s.docs, NEXT, 'getting-started/installation.md'), 'utf8'), /First draft\./) // untouched
  assert.equal(s.list(), listBefore)
  assert.deepEqual(s.partials(), [])
  // negative control: the same rerun does write once it is allowed to
  const replaced = s.cut(NEXT, NEXT_TAG, '--replace')
  assert.equal(replaced.status, 0, replaced.stderr)
  assert.match(readFileSync(join(s.docs, NEXT, 'getting-started/installation.md'), 'utf8'), /Second draft\./)
  assert.equal(s.list(), listBefore) // already listed: no duplicate entry
  assertVersions(await s.versions())
})

await t('a cut the version guard would refuse writes nothing (negative controls)', async (s) => {
  const listBefore = s.list()
  const refused = (args, stderr) => {
    const r = s.cut(...args)
    assert.notEqual(r.status, 0, args.join(' '))
    assert.match(r.stderr, stderr, args.join(' '))
    assert.ok(!existsSync(join(s.docs, args[0])), `${args[0]} was written`)
    assert.ok(!existsSync(s.json(args[0])), `${args[0]}.json was written`)
    assert.equal(s.list(), listBefore)
    assert.deepEqual(s.partials(), [])
  }
  refused([OLDER, `${OLDER}.0`], /must be newest first/) // older than what is listed: would sit above newer versions
  refused([NEXT_TAG, NEXT_TAG], /must be vMAJOR\.MINOR/) // a GA patch is not a slug
  refused([NEXT.slice(1), NEXT_TAG], /must be vMAJOR\.MINOR/) // the #1270 shape: no v prefix
  refused([NEXT, NEXT_TAG.slice(1)], /usage: cut-version\.mjs/) // tag without its v
  refused([NEXT], /usage: cut-version\.mjs/)
  // the guard itself, on the list a refused insertion would have produced
  assert.throws(() => assertVersions([{ slug: OLDER }, ...realVersions]), /newest first/)
})

await t('a write that fails midway leaves no partial directory and no sidebar', async (s) => {
  const writeVersion = await s.writeVersion()
  let seenMidway = null
  function* failing() {
    yield ['index.md', 'home']
    yield ['getting-started/installation.md', 'install']
    // Midway: the pages so far exist, but only in the temporary sibling.
    seenMidway = { partials: s.partials(), dest: existsSync(join(s.docs, NEXT)) }
    throw new Error('disk full')
  }
  assert.throws(() => writeVersion(NEXT, failing(), SIDEBAR), /disk full/)
  assert.equal(seenMidway.partials.length, 1) // negative control: there was a partial directory to leave behind
  assert.equal(seenMidway.dest, false) // and the version itself did not exist while it was incomplete
  assert.deepEqual(s.partials(), [])
  assert.ok(!existsSync(join(s.docs, NEXT)))
  assert.ok(!existsSync(s.json(NEXT)))
  // negative control: the same files, without the failure, do land
  writeVersion(NEXT, [['index.md', 'home'], ['getting-started/installation.md', 'install']], SIDEBAR)
  assert.deepEqual(readdirSync(join(s.docs, NEXT)).sort(), ['getting-started', 'index.md'])
  assert.ok(existsSync(s.json(NEXT)))
})

await t('a --replace that fails midway leaves the previous version whole', async (s) => {
  const writeVersion = await s.writeVersion()
  writeVersion(NEXT, [['index.md', 'first cut'], ['only-in-first.md', 'x']], SIDEBAR)
  function* failing() {
    yield ['index.md', 'second cut']
    throw new Error('disk full')
  }
  assert.throws(() => writeVersion(NEXT, failing(), [{ slug: 'changed' }], { replace: true }), /disk full/)
  assert.equal(readFileSync(join(s.docs, NEXT, 'index.md'), 'utf8'), 'first cut')
  assert.ok(existsSync(join(s.docs, NEXT, 'only-in-first.md')))
  assert.deepEqual(JSON.parse(readFileSync(s.json(NEXT), 'utf8')), { sidebar: SIDEBAR })
  assert.deepEqual(s.partials(), [])
  // and without --replace it is refused before anything is written
  assert.throws(() => writeVersion(NEXT, [['index.md', 'third']], SIDEBAR), /already exists/)
  assert.equal(readFileSync(join(s.docs, NEXT, 'index.md'), 'utf8'), 'first cut')
  assert.throws(() => writeVersion('1.9', [['index.md', 'x']], SIDEBAR), /refusing version slug/)
})

await t('a cut refuses a tag that already exists, and pages that mark a later release', async (s) => {
  const listBefore = s.list()
  const nothingWritten = (r, stderr) => {
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, stderr)
    assert.ok(!existsSync(join(s.docs, NEXT)))
    assert.ok(!existsSync(s.json(NEXT)))
    assert.equal(s.list(), listBefore)
  }
  nothingWritten(s.cutWithTag(NEXT, NEXT_TAG), /already exists: .*snapshot-from-tag\.mjs/)
  writeFileSync(join(s.root, 'docs/index.md'), `# Home\n\nNew in ${major}.${Number(minor) + 2}.\n`)
  nothingWritten(s.cut(NEXT, NEXT_TAG), /docs\/index\.md:\d+: New in[\s\S]*refusing to cut/)
})

console.log(`${passed} tests passed`)
