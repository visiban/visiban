#!/usr/bin/env node
// Tests for scripts/check-archive.mjs (#2793), with negative controls. No git
// and no build: docs-site-test runs on an image without git.
//
// Usage (from docs-site/): node scripts/test-check-archive.mjs   (npm run test:archive)
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveErrors, newerMarkers, nextSlug, pagesNotAtTag, readSnapshot } from './check-archive.mjs'

let passed = 0
const t = (name, fn) => {
  fn()
  passed++
  console.log(`ok - ${name}`)
}
const V12 = [{ slug: 'v1.2', tag: 'v1.2.0' }]
const atTag = () => ['docs/index.md', 'docs/features/board.md', 'docs/logo.png']

t('a planted 1.3+ badge in a v1.2 fixture fails the check; the same fixture without it passes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docs-archive-test-'))
  try {
    mkdirSync(join(dir, 'features'))
    writeFileSync(join(dir, 'index.md'), '# Home\n\nSince 1.2 boards have lanes.\n')
    const page = join(dir, 'features/board.md')
    writeFileSync(page, '# Board\n\nPlain.\n')
    assert.deepEqual(archiveErrors(V12, () => readSnapshot(dir), atTag), [])
    writeFileSync(page, '# Board\n\n<span class="vb-version" title="Added in 1.3">1.3+</span>\n')
    const errors = archiveErrors(V12, () => readSnapshot(dir), atTag)
    assert.equal(errors.length, 1, errors.join('\n'))
    assert.match(errors[0], /^v1\.2\/features\/board\.md:3: marks a release newer than v1\.2/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

t('every marker form is caught, and only when it is newer', () => {
  const hits = (text) => newerMarkers('v1.2', [['a.md', text]]).length
  for (const s of ['new in 1.3', 'New in **1.3**', 'Since 1.3', 'since v1.3.0', 'Changed in 1.3', 'Added in Visiban 1.3', 'introduced in 1.10', '(1.3+, #2370)', '**1.3+**', 'Visiban 2.0+', '>1.3+<',
    'Optional, 1.3+. Narrows', '*1.3+*', '_1.3+_', 'Available in 1.3+', 'In 1.3+, you can', '| 1.3+ |', '1.3+ only', 'since version 1.3', 'New in version 1.3',
    'available from Visiban 1.3', '| a card (*1.3*) |', '(*1.3*, see below)', '**off** (*1.3, #2446*).', '*(1.3, v1 limit)*', '(read-only; 1.3+)', '## Sub-columns and tracks (1.3)', '## Gated stages (1.3, #1102)']) {
    assert.equal(hits(s), 1, s)
  }
  // negative controls: this release, older ones, plans, and other products' versions
  for (const s of ['new in 1.2', 'Since 1.1', '(1.2+)', 'arrives in 1.3', 'Kubernetes 1.25+', '(Python 3.12+)', '(v2.21+ required)', 'since 3.12', 'v1.3.0 of the API',
    '| Kubernetes cluster | 1.25+ |', '| cert-manager | 1.12+ |', '(CronJob `.spec.timeZone`, Kubernetes 1.27+)', 'PostgreSQL 14+', '| PostgreSQL | 14+ |',
    'image: visiban/backend:v1.3.0', 'APP_VERSION=1.3.0', 'listen on 10.1.3.4', 'a ratio of 1.3-1.5x', 'override from 1.16.1 to 1.16.2', '## Field sets (1.2)']) {
    assert.equal(hits(s), 0, s)
  }
  assert.equal(newerMarkers('v1.2', [['a.png', 'new in 1.3']]).length, 0) // not a page
})

t('a page that did not exist at the tag fails', () => {
  const pages = [['index.md', ''], ['features/board.mdx', ''], ['features/health-status.md', '']]
  assert.deepEqual(pagesNotAtTag(pages, atTag()), ['features/health-status.md'])
  assert.match(archiveErrors(V12, () => pages, atTag)[0], /no such page under docs\/ at v1\.2\.0/)
})

t('a missing tag is accepted only for the newest listed version', () => {
  const none = () => null
  const clean = () => [['index.md', 'x']]
  assert.deepEqual(archiveErrors(V12, clean, none), []) // the release in progress
  const errors = archiveErrors([{ slug: 'v1.3', tag: 'v1.3.0' }, ...V12], clean, none)
  assert.equal(errors.length, 1)
  assert.match(errors[0], /^v1\.2: tag v1\.2\.0 not found/)
  // and its markers are still checked without the tag
  assert.equal(archiveErrors(V12, () => [['index.md', 'new in 1.3']], none).length, 1)
})

t('docs/ is held to the minor after the newest listed version', () => {
  assert.equal(nextSlug(V12), 'v1.3')
  assert.equal(nextSlug([{ slug: 'v1.9' }]), 'v1.10')
})

console.log(`${passed} tests passed`)
