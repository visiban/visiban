#!/usr/bin/env node
// scripts/seo.mjs (#3423). Usage (from docs-site/): node scripts/test-seo.mjs
import assert from 'node:assert/strict'
import { describe, headFor, pageUrl, pruneSitemap } from './seo.mjs'

let passed = 0
const t = (name, fn) => {
  fn()
  passed++
  console.log(`ok - ${name}`)
}

t('the description is the first prose, not a callout, heading or code', () => {
  const page = '---\ntitle: "X"\n---\n\n:::caution[Pre-release]\nBeta build.\n:::\n\n## Head\n\n```sh\nls\n```\n\n**Cards** move between [columns](/a/) and `swimlanes`, and every move is kept on record.\n'
  assert.equal(describe(page), 'Cards move between columns and swimlanes, and every move is kept on record.')
})
t('a shared provenance line is not the description', () => {
  const page = '---\ntitle: "X"\n---\n\nMigrated from the former single log, [Technology Decisions](../a.md), by #1354; the text is unchanged except for the links.\n\n**Decision:** Django is a battle-tested framework.\n'
  assert.equal(describe(page), 'Decision: Django is a battle-tested framework.')
})
t('a long paragraph is clipped at a word', () => {
  const d = describe(`---\ntitle: "X"\n---\n\n${'word '.repeat(80)}\n`)
  assert.ok(d.length <= 160 && d.endsWith('word…'), d)
})
t('a page with no paragraph falls back to its list', () => assert.equal(describe('---\ntitle: "X"\n---\n\n- One\n- Two\n'), 'One; Two'))
t('the newest release is canonical at the root; older ones are noindex', () => {
  assert.equal(headFor({ version: 'v1.2', newest: 'v1.2', url: '/v1.2/a/' })[0].attrs.href, 'https://docs.visiban.com/a/')
  assert.equal(headFor({ version: 'v1.1', newest: 'v1.2', url: '/v1.1/a/' })[0].attrs.name, 'robots')
})
t('page URLs', () => assert.deepEqual(['index.md', 'a/index.mdx', 'a/b.md'].map(pageUrl), ['/', '/a/', '/a/b/']))
t('the sitemap keeps only root pages', () => {
  const url = (p) => `<url><loc>https://docs.visiban.com${p}</loc></url>`
  assert.equal(pruneSitemap(`<urlset>${url('/a/')}${url('/v1.2/a/')}${url('/v1.0/')}</urlset>`), `<urlset>${url('/a/')}</urlset>`)
})

console.log(`${passed} passed`)
