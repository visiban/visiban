#!/usr/bin/env node
// Negative controls for scripts/check-links.mjs (#3427).
// Usage (from docs-site/): node scripts/test-check-links.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkLinks, parseRedirects } from './check-links.mjs'

const dist = mkdtempSync(join(tmpdir(), 'links-'))
const page = (path, body) => {
  mkdirSync(join(dist, path), { recursive: true })
  writeFileSync(join(dist, path, 'index.html'), `<main>${body}</main>`)
}
const rules = parseRedirects('# c\n/latest/* /:splat 301\n/old/ /a/ 302\n')
const repoHas = (ref, path) => (ref === 'main' ? path === 'docs/a.md' : null)
const broken = (body) => {
  page('p', body)
  return checkLinks(dist, { rules, repoHas }).broken.length
}

let passed = 0
const t = (name, fn) => {
  fn()
  passed++
  console.log(`ok - ${name}`)
}

try {
  page('a', '<h2 id="h">H</h2>')
  t('good links pass', () =>
    assert.equal(
      broken(
        '<a href="/a/#h">1</a><a href="../a/">2</a><a href="https://docs.visiban.com/latest/a/#h">3</a>' +
          '<a href=&#x2F;old&#x2F;>4</a><a href="https://gitlab.com/visiban/visiban/-/blob/main/docs/a.md#x">5</a>' +
          '<a href="https://gitlab.com/visiban/visiban/-/blob/abc123/docs/gone.md">6</a><a href="https://e.example/x">7</a>',
      ),
      0,
    ),
  )
  for (const [name, body] of [
    ['a missing page', '<a href="/nope/">x</a>'],
    ['a missing anchor', '<a href="/a/#nope">x</a>'],
    ['a broken relative link', '<a href="nope/">x</a>'],
    ['an entity-encoded, unquoted link', '<a href=&#x2F;nope&#x2F;>x</a>'],
    ['a link written in a page that only a redirect serves', '<a href="/old/">x</a>'],
    ['a dead docs.visiban.com link', '<a href="https://docs.visiban.com/nope/">x</a>'],
  ]) {
    t(`${name} is reported`, () => assert.equal(broken(body), 1))
  }
  t('a dead main link fails under /next/ and only warns on a release page', () => {
    const body = '<a href="https://gitlab.com/visiban/visiban/-/blob/main/docs/docs/a.md">x</a>'
    page('p', '')
    for (const [path, failed, warned] of [
      ['next/q', 1, 0],
      ['v1.2/q', 0, 1],
      ['q', 0, 1],
    ]) {
      page(path, body)
      const r = checkLinks(dist, { rules, repoHas })
      assert.deepEqual([r.broken.length, r.warnings.length], [failed, warned], path)
      page(path, '')
    }
  })
} finally {
  rmSync(dist, { recursive: true })
}

console.log(`${passed} passed`)
