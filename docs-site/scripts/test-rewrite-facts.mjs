#!/usr/bin/env node
// Negative controls for scripts/rewrite-facts.mjs (#1271).
//
// A "0 problems" from the fact check means something only if the check fails
// when a fact is dropped. Each control below takes a real rewrite that passes
// (the prototype's root page against a frozen copy of the docs/index.md it
// rewrote, so later edits to the live page don't move it), drops or alters one fact
// of the kind earlier review rounds caught by hand, and requires the check to
// report it in the right category. No build needed.
//
// Usage (from docs-site/): node scripts/test-rewrite-facts.mjs   (npm run test:facts)

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { comparePage, anchorsOf } from './rewrite-facts.mjs'
import { shimIds } from './anchors.mjs'

const old = readFileSync(new URL('./fixtures/rewrite-facts-original-index.md', import.meta.url), 'utf8')
const neu = readFileSync(new URL('./fixtures/rewrite-facts-rewritten-index.md', import.meta.url), 'utf8')
// scripts/release.sh rewrites the release banner in docs/index.md, so it
// is left out of both sides: a release must not read as a lost fact. The titles
// are the three release.sh writes, in mkdocs and Starlight form.
const TITLE = '(?:Latest release|Release candidate|Pre-release)'
const BANNER = new RegExp(
  `^(?:!!! (?:warning|note) "${TITLE}"\\n(?: {4}.*\\n)+|:::(?:note|caution)\\[${TITLE}\\]\\n(?:(?!:::).*\\n)*:::\\n)`,
  'm',
)
const run = (o, n, docsPath = 'index.md') => {
  const [a, b] = [o, n].map((text) => text.replace(BANNER, ''))
  return comparePage({ old: a, neu: b, docsPath, ids: new Set([...anchorsOf(b), ...shimIds(b)]) })
}
const count = (lost) => Object.values(lost).reduce((a, v) => a + v.length, 0)
const without = (text, re) => {
  const out = text.replace(re, '')
  assert.notEqual(out, text, `control did not apply: ${re}`)
  return out
}

let passed = 0
const t = (name, fn) => {
  fn()
  passed++
  console.log(`ok - ${name}`)
}

t('a "**" glob inside inline code does not hide later bold terms', () => {
  const page = '# T\n\nRuns on `clients/**` changes.\n\n- **Row fields** only gain fields.\n'
  assert.equal(count(run(page, page)), 0, JSON.stringify(run(page, page)))
  assert.ok(run(page, page.replace('**Row fields**', 'Row fields')).terms.length > 0)
})

t('baseline: the prototype root page loses nothing', () => assert.equal(count(run(old, neu)), 0, JSON.stringify(run(old, neu))))

t('a release banner bumped in the original only is not a loss', () => {
  for (const [kind, title, version, link] of [
    ['note', 'Latest release', '1.3.0', 'https://gitlab.com/visiban/visiban/-/releases/v1.3.0'],
    ['warning', 'Release candidate', '1.3.0-rc.1', 'https://gitlab.com/visiban/visiban/-/issues'],
    ['warning', 'Pre-release', '1.3.0-beta.1', 'https://gitlab.com/visiban/visiban/-/issues'],
  ]) {
    const banner = `!!! ${kind} "${title}"\n    **${version}** is out. [Read](${link}).\n`
    const bumped = old.replace(BANNER, banner)
    assert.ok(bumped.includes(banner), `control did not apply: ${title}`)
    assert.equal(count(run(bumped, neu)), 0, JSON.stringify(run(bumped, neu)))
  }
})

for (const [name, re, kind] of [
  ['the Invite links bullet', /^- \*\*Invite links\.\*\*.*\n/m, 'terms'],
  ['the Custom fields 1.2+ bullet', /^- \*\*Custom fields .*\n/m, 'terms'],
  ['the Groups bullet', /^- \*\*Groups\.\*\*.*\n/m, 'terms'],
  ['the MCP server 1.2+ bullet', /^- \*\*MCP server .*\n/m, 'terms'],
  ['the Saved filters bullet', /^- \*\*Saved filters\.\*\*.*\n/m, 'terms'],
]) {
  t(`deleting ${name} is reported (${kind})`, () => {
    const lost = run(old, without(neu, re))
    assert.ok(lost[kind].length > 0, JSON.stringify(lost))
  })
}

t('"Five roles" -> "Several roles" is reported (counts)', () => {
  const lost = run(old, neu.replace('Five roles', 'Several roles'))
  assert.ok(lost.counts.includes('five roles'), JSON.stringify(lost.counts))
})

const badge = (v) => `<span class="vb-version" title="Added in ${v}">${v}+</span>`

t('the original 1.2+ badges are satisfied by 1.2+ badges in the rewrite (versions)', () => {
  assert.ok(old.includes(badge('1.2')))
  assert.ok(neu.includes(badge('1.2')))
  assert.deepEqual(run(old, neu).versions, [])
})

// A synthetic original: docs/index.md carries badges now, so this form is no
// longer exercised by the real page.
t('a "*(1.2)*" bullet note may become a badge, but not vanish (versions)', () => {
  const o = '# P\n\n- **Fields** *(1.2)*. Typed.\n'
  assert.deepEqual(run(o, `# P\n\n- **Fields ${badge('1.2')}.** Typed.\n`, 'x/p.md').versions, [])
  assert.equal(run(o, '# P\n\n- **Fields.** Typed.\n', 'x/p.md').versions.length, 1)
})

t('removing one 1.2+ badge is reported (versions)', () => {
  const lost = run(old, neu.replace(` ${badge('1.2')}.** Off by default.`, '.** Off by default.'))
  assert.ok(lost.versions.some((v) => v.startsWith('added in 1.2:')), JSON.stringify(lost.versions))
})

t('changing a badge from 1.2+ to 1.1+ is reported (versions)', () => {
  const lost = run(old, neu.replace(badge('1.2'), badge('1.1')))
  assert.ok(lost.versions.some((v) => v.startsWith('added in 1.2:')), JSON.stringify(lost.versions))
  assert.deepEqual(lost.badges, [])
})

t('a 1.0 badge is rejected (badges)', () => {
  const lost = run(old, neu.replace('**Swimlanes.**', `**Swimlanes ${badge('1.0')}.**`))
  assert.deepEqual(lost.badges, ['1.0+ (title "Added in 1.0")'])
})

t('a malformed or mistitled badge is rejected (badges)', () => {
  const lost = run(old, neu.replace(badge('1.2'), '<span class="vb-version" title="Added in 1.2">v1.2</span>').replace('title="Added in 1.2">1.2+', 'title="Added in 1.1">1.2+'))
  assert.equal(lost.badges.length, 2, JSON.stringify(lost.badges))
})

t('a version-only callout ("Added in 1.2") may become a badge; other notes may not (callouts, versions)', () => {
  const o = '# P\n\n### From the app\n\n!!! note "Added in 1.2"\n    The gallery.\n\n!!! note "Changed in 1.2"\n    Dates move.\n'
  const asBadge = `# P\n\n### From the app\n\n${badge('1.2')}\n\nThe gallery.\n\n:::note[Changed in 1.2]\nDates move.\n:::\n`
  assert.equal(count(run(o, asBadge, 'x/p.md')), 0, JSON.stringify(run(o, asBadge, 'x/p.md')))
  const changedAsBadge = `# P\n\n### From the app\n\n${badge('1.2')}\n\nThe gallery.\n\n${badge('1.2')}\n\nDates move.\n`
  const lost = run(o, changedAsBadge, 'x/p.md')
  assert.deepEqual(lost.callouts, ['note 1->0'])
  assert.deepEqual(lost.versions, ['changed in 1.2'])
})

t('a badge after the closing bold, "**Term.** badge", is rejected (badges)', () => {
  const lost = run(old, neu.replace(`**Trello import ${badge('1.2')}.**`, `**Trello import.** ${badge('1.2')}`))
  assert.ok(lost.badges.some((b) => b.startsWith('badge inside prose')), JSON.stringify(lost.badges))
})

t('a badge inside a sentence is rejected (badges)', () => {
  const lost = run(old, neu.replace('scopes are new in 1.2.', `scopes are new in 1.2 ${badge('1.2')}.`))
  assert.ok(lost.badges.some((b) => b.startsWith('badge inside prose')), JSON.stringify(lost.badges))
})

t('a prose note can not be replaced by a badge (versions)', () => {
  const swapped = neu
    .replace('scopes are new in 1.2.', 'with scopes.')
    .replace('- **Personal access tokens.**', `- **Personal access tokens ${badge('1.2')}.**`)
  const lost = run(old, swapped)
  assert.ok(lost.versions.includes('new in 1.2'), JSON.stringify(lost.versions))
  assert.deepEqual(lost.badges, [])
})

// Links are compared as a set, so the row dropped here must be the page's only
// link to its target (Analytics is also linked from the intro).
t('dropping a Quick links row is reported (internal)', () => {
  const lost = run(old, without(neu, /^\| \[Notifications\].*\n/m))
  assert.ok(lost.internal.includes('features/notifications'), JSON.stringify(lost.internal))
})

t('flattening a warning into prose is reported (callouts)', () => {
  const o = '# P\n\n!!! warning "Back up first"\n    This deletes the database.\n'
  const lost = run(o, '# P\n\n**Back up first:** this deletes the database.\n', 'x/p.md')
  assert.deepEqual(lost.callouts, ['caution 1->0'])
})

t('a shim with the wrong id does not hide a broken underscore anchor (anchors)', () => {
  const o = '# P\n\n## DJANGO_SECRET_KEY\n\nSet it.\n'
  const n = '# P\n\n<a id="djangosecretkey"></a>\n\n## The secret key\n\nSet it.\n'
  assert.deepEqual(run(o, n, 'x/p.md').anchors, ['django_secret_key'])
  const fixed = n.replace('djangosecretkey', 'django_secret_key')
  assert.deepEqual(run(o, fixed, 'x/p.md').anchors, [])
})

t('a renamed duplicate heading must keep its _1 anchor (anchors)', () => {
  const o = '# P\n\n## Troubleshooting\n\n## Troubleshooting\n'
  const n = '# P\n\n## Troubleshooting\n\n## When production misbehaves\n'
  assert.deepEqual(run(o, n, 'x/p.md').anchors, ['troubleshooting_1'])
})

console.log(`${passed} tests passed`)
