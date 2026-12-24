#!/usr/bin/env node
// Tests for scripts/mkdocs-convert.mjs (#2019): each mkdocs construct docs/
// uses, converted, and the output parsed the way a version cut parses it.
// Usage (from docs-site/): node scripts/test-mkdocs-convert.mjs   (npm run test:convert)
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { convertTree, navToSidebar, reprefix } from './mkdocs-convert.mjs'

const site = join(dirname(fileURLToPath(import.meta.url)), '..')
const req = createRequire(join(site, 'node_modules/starlight-versions/package.json'))
const mod = async (name) => import(req.resolve(name))
const { remark } = await mod('remark')
const mdx = remark().use((await mod('remark-directive')).default).use((await mod('remark-mdx')).default).use((await mod('remark-frontmatter')).default)

let passed = 0
const t = (name, fn) => {
  fn()
  passed++
  console.log(`ok - ${name}`)
}
const run = (pages, opts = {}) => {
  const files = Object.keys(pages)
  return convertTree({ files, read: (p) => pages[p] ?? `# ${p}\n`, prefix: '/next/', ...opts })
}

t('H1 becomes the title; mkdocs front matter is dropped; editUrl points at docs/', () => {
  const out = run({ 'docs/a.md': '---\nhide:\n  - navigation\n---\n\n# Alpha `x`\n\nBody\n' }, { edit: true })
  const a = out.get('a.md')
  assert.match(a, /^---\ntitle: "Alpha x"\neditUrl: "https:\/\/gitlab.com\/visiban\/visiban\/-\/edit\/main\/docs\/a.md"\n/)
  assert.doesNotMatch(a, /hide:|^# Alpha/m)
})

t('admonitions become asides, nested and inside list items', () => {
  const src = '# T\n\n!!! warning "Careful"\n    Outer\n\n    !!! tip\n        Inner\n\n1. Step\n\n    !!! note "In a list"\n        Listed\n'
  const a = run({ 'docs/a.md': src }).get('a.md')
  assert.match(a, /^::::caution\[Careful\]\nOuter\n\n:::tip\nInner\n:::\n::::$/m)
  assert.match(a, /^ {4}:::note\[In a list\]\n {4}Listed\n {4}:::$/m)
  assert.doesNotMatch(a, /!!!/)
})

t('tabs become <Tabs> in an .mdx page, with prose braces escaped', () => {
  const out = run({ 'docs/a.md': '# T\n\nUse {x}.\n\n=== "One"\n    First\n\n=== "Two"\n    Second\n' })
  assert.ok(!out.has('a.md'))
  const a = out.get('a.mdx')
  assert.match(a, /import \{ Tabs, TabItem \} from '@astrojs\/starlight\/components';/)
  assert.match(a, /<Tabs>\n<TabItem label="One">\n\nFirst\n\n<\/TabItem>\n<TabItem label="Two">/)
  assert.match(a, /Use \\\{x\\\}\./)
})

t('relative links become absolute under the prefix, with anchors remapped', () => {
  const out = run({
    'docs/a.md': '# A\n\nSee [b](sub/b.md#kubernetes-helm), [idx](sub/index.md), [self](#dup_1), [log](../CHANGELOG.md), [ext](https://x.y/z.md).\n\n## Dup\n\n## Dup\n',
    'docs/sub/b.md': '# B\n\n## Kubernetes / Helm\n',
    'docs/sub/index.md': '# S\n',
  })
  const a = out.get('a.md')
  assert.match(a, /\[b\]\(\/next\/sub\/b\/#kubernetes--helm\)/)
  assert.match(a, /\[idx\]\(\/next\/sub\/\)/)
  assert.match(a, /\[self\]\(#dup-1\)/)
  assert.match(a, /\[log\]\(https:\/\/gitlab.com\/visiban\/visiban\/-\/blob\/main\/CHANGELOG.md\)/)
  assert.match(a, /\[ext\]\(https:\/\/x.y\/z.md\)/)
  // and the published mkdocs ids stay as shims
  assert.match(out.get('sub/b.md'), /<a id="kubernetes-helm"><\/a>\n\n## Kubernetes \/ Helm/)
  assert.match(a, /<a id="dup_1"><\/a>\n\n## Dup$/m)
})

t('images are copied and linked relative to the page', () => {
  const png = Buffer.from([0x89, 0x50])
  const pages = { 'docs/d/x.md': '# X\n\n![shot](x/shot.png)\n', 'docs/d/x/shot.png': png }
  const out = convertTree({ files: Object.keys(pages), read: (p) => pages[p], prefix: '/' })
  assert.match(out.get('d/x.md'), /!\[shot\]\(\.\/x\/shot\.png\)/)
  assert.equal(out.get('d/x/shot.png'), png)
})

t('include-markdown is inlined; its H1 is dropped', () => {
  const out = convertTree({
    files: ['docs/changelog.md'],
    read: (p) => (p === 'CHANGELOG.md' ? '# Changelog\n\n## [1.2.0]\n\n- thing\n' : '# Changelog\n\n{%\n  include-markdown "../CHANGELOG.md"\n%}\n'),
    prefix: '/',
  })
  const c = out.get('changelog.md')
  assert.match(c, /## \[1\.2\.0\]\n\n- thing/)
  assert.doesNotMatch(c, /include-markdown/)
})

t("an included file's relative links resolve from its own directory (#3427)", () => {
  const pages = {
    'docs/changelog.md': '# Changelog\n\n[//]: # "include-markdown ../CHANGELOG.md"\n',
    'CHANGELOG.md': '# Changelog\n\n- [a](docs/getting-started/x.md#b) and `[c](docs/y.md)` and [d](https://e.example/) and [r][x]\n\n[x]: docs/getting-started/x.md\n',
    'docs/getting-started/x.md': '# X\n\n## B\n',
  }
  const c = convertTree({ files: Object.keys(pages), read: (p) => pages[p], prefix: '/next/' }).get('changelog.md')
  assert.match(c, /\[a\]\(\/next\/getting-started\/x\/#b\)/)
  assert.match(c, /^\[x\]: \/next\/getting-started\/x\/$/m)
  assert.doesNotMatch(c, /docs\/docs/)
  assert.match(c, /`\[c\]\(docs\/y\.md\)`/)
})

t('MDX-hostile prose is made parse-clean (the #1271 cut trap)', () => {
  const src = [
    '# T',
    '',
    '<!-- BEGIN sample-table (generated) -->',
    'Imported: <sample title>, and \\<kept\\>, from <S> sessions, <https://x.y>, <a@b.c>.',
    'Inline <!-- gone --> comment, braces {like this}, a <span class="vb-version" title="Added in 1.2">1.2+</span> badge.',
    '<!--',
    'multi',
    '-->',
    '```',
    '<raw> {code} <!-- kept -->',
    '```',
  ].join('\n')
  const a = run({ 'docs/a.md': src }).get('a.md')
  assert.doesNotThrow(() => mdx.parse(a))
  assert.match(a, /\[\/\/\]: # "BEGIN sample-table \(generated\)"/)
  assert.match(a, /\\<sample title\\>/)
  assert.match(a, /and \\<kept\\>,/) // already escaped: not escaped twice
  assert.match(a, /from \\<S\\> sessions/) // tag names are case-sensitive
  assert.match(a, /\[https:\/\/x.y\]\(https:\/\/x.y\), \[a@b.c\]\(mailto:a@b.c\)/)
  assert.match(a, /<span class="vb-version"/)
  assert.doesNotMatch(a, /gone|multi/)
  assert.match(a, /^<raw> \{code\} <!-- kept -->$/m) // code is untouched
})

t('negative control: unconverted mkdocs constructs do fail the MDX parse', () => {
  assert.throws(() => mdx.parse('Imported: <sample title>.\n'))
  assert.throws(() => mdx.parse('<!-- BEGIN sample-table -->\n'))
})

t('mkdocs nav becomes a sidebar, groups and index pages included', () => {
  const nav = 'site_name: x\nnav:\n  - Home: index.md\n  - Getting Started:\n    - getting-started/index.md\n    - Install: getting-started/installation.md\n    - Roles:\n      - features/rbac/index.md\n  - Changelog: changelog.md\ntheme:\n  name: material\n'
  assert.deepEqual(navToSidebar(nav), [
    { label: 'Home', link: '/' },
    {
      label: 'Getting Started',
      items: [
        { slug: 'getting-started', label: 'Overview' },
        { slug: 'getting-started/installation', label: 'Install' },
        { label: 'Roles', items: [{ slug: 'features/rbac', label: 'Overview' }] },
      ],
    },
    { slug: 'changelog', label: 'Changelog' },
  ])
})

t('reprefix moves a snapshot from /v1.2/ to the root, and nothing else', () => {
  assert.equal(reprefix('[a](/v1.2/x/) [b](/v1.20/y/) <a href="/v1.2/z/">', '/v1.2/', '/'), '[a](/x/) [b](/v1.20/y/) <a href="/z/">')
})

console.log(`${passed} tests passed`)
