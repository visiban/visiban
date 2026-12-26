#!/usr/bin/env node
// Tests for scripts/check-external-links.mjs (#3428). No network: fetch is faked.
import assert from 'node:assert/strict'
import { checkPages, externalLinks, verdict } from './check-external-links.mjs'

async function t(name, fn) {
  await fn()
  console.log(`ok - ${name}`)
}

await t('finds inline, angle-bracket, href and reference links, without fragments', () => {
  const page = '[a](https://a.dev/x#y) <https://b.dev> <a href="https://c.dev">c</a>\n[r]: https://d.dev/(v2)\n[w](https://e.dev/A_(b))'
  assert.deepEqual(externalLinks(page).sort(), ['https://a.dev/x', 'https://b.dev', 'https://c.dev', 'https://d.dev/(v2)', 'https://e.dev/A_(b)'])
})

await t('ignores code, comments, and example or local hosts (negative control)', () => {
  const page = '```bash\n[x](https://a.dev)\n```\n`<https://b.dev>` <!-- <https://c.dev> --> <http://localhost:8000> <https://x.example.com> <http://keycloak:8080> <https://gitlab.com/visiban/visiban/-/issues/12>'
  assert.deepEqual(externalLinks(page), [])
})

await t('only a gone page or an unknown host is broken', () => {
  for (const r of [404, 410, 'ENOTFOUND']) assert.equal(verdict(r), 'broken')
  for (const r of [401, 403, 429, 500, 503, 'TimeoutError', 'ECONNRESET']) assert.equal(verdict(r), 'unverified')
  assert.equal(verdict(200), 'ok')
})

await t('reports each broken URL with the pages that link it', async () => {
  const status = { 'https://ok.dev': 200, 'https://gone.dev': 404, 'https://busy.dev': 429 }
  const fetcher = async (url) => {
    if (url === 'https://nohost.dev') throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })
    return { status: status[url] }
  }
  const report = await checkPages({ 'a.md': '<https://ok.dev> <https://gone.dev> <https://busy.dev>', 'b.md': '<https://gone.dev> <https://nohost.dev>' }, fetcher)
  assert.equal(report.total, 4)
  assert.deepEqual(report.broken.sort(), ['404 https://gone.dev (a.md, b.md)', 'ENOTFOUND https://nohost.dev (b.md)'])
  assert.deepEqual(report.unverified, ['429 https://busy.dev (a.md)'])
})
