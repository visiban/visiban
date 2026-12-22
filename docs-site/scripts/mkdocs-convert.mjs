// docs/ (mkdocs-flavored Markdown) -> Starlight content (#2019).
//
// Why this exists: docs/ stays the authoring source after the move off
// mkdocs-material + mike. 300+ files across the repo (code comments, agents,
// CI rules, tests, runbooks) name docs/<page>.md paths, and the Smart Brevity
// rewrites (#2020-#2026) are written in place there, so moving the tree would
// break every one of those references for no reader-visible gain. Instead the
// build converts docs/ into Starlight content on the way in, and the same
// conversion cuts and backfills the archived versions. One converter, three
// callers:
//
//   scripts/build-site.mjs       the working tree's docs/ -> the /next/ build
//   scripts/cut-version.mjs      the working tree's docs/ -> an archived version (release time)
//   scripts/snapshot-from-tag.mjs a git ref's docs/      -> an archived version (backfill)
//
// Conversions (mkdocs-material -> Starlight):
//   - existing front matter (mkdocs keys only)  -> dropped
//   - first `# H1`                              -> front matter `title:`
//   - `!!! type "Title"` + 4-space body         -> `:::type[Title]` ... `:::` (recursive,
//                                                  also when indented inside a list item)
//   - `=== "Label"` + 4-space body              -> <Tabs><TabItem> (file becomes .mdx)
//   - `{% include-markdown "x" %}`              -> the included file's content
//   - `[x](page.md#a)` relative links           -> absolute Starlight URLs under `prefix`
//   - `#anchor` written as a mkdocs slug        -> the slug Astro generates, plus an
//                                                  `<a id>` shim keeping the mkdocs id
//   - `![x](img.png)` relative images           -> `./img.png`, with the image copied along
//   - links to other files in the repo          -> GitLab blob URLs at the same ref
//   - prose that remark-mdx rejects             -> escaped, so every page parses the way
//                                                  starlight-versions' cut parses it
//                                                  (`npm run check:mdx`)
// `:::` asides written directly in docs/ pass through unchanged.

import { posix } from 'node:path'
import { headings } from './anchors.mjs'

export const REPO_URL = 'https://gitlab.com/visiban/visiban'

const asideType = { note: 'note', info: 'note', abstract: 'note', example: 'note', question: 'note', tip: 'tip', success: 'tip', warning: 'caution', caution: 'caution', danger: 'danger', bug: 'danger', failure: 'danger' }
const IMAGE = /\.(png|jpe?g|gif|svg|webp)$/i
// HTML elements a page may legitimately write inline; anything else in angle
// brackets is a placeholder such as `<sample title>`, which mkdocs renders as
// nothing at all and MDX rejects as an unclosed element.
const HTML = new Set('a abbr b br code del details div em figcaption figure h2 h3 h4 hr i img ins kbd li mark ol p picture pre s samp small source span strong sub summary sup table tbody td th thead tr u ul video'.split(' '))

const fenceOf = (line) => /^\s*(`{3,}|~{3,})/.exec(line)?.[1]

function takeBody(lines, i, indent) {
  const pad = indent + '    '
  const body = []
  let j = i + 1
  while (j < lines.length && (lines[j].startsWith(pad) || lines[j].trim() === '')) {
    body.push(lines[j])
    j++
  }
  while (body.length && body.at(-1).trim() === '') {
    body.pop()
    j--
  }
  return { body: body.map((l) => (l.startsWith(pad) ? l.slice(pad.length) : '')), next: j }
}

function convertBlocks(lines, state) {
  const out = []
  let fence = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const f = fenceOf(line)
    if (f) {
      if (!fence) fence = f
      else if (line.trim().startsWith(fence)) fence = null
      out.push(line)
      continue
    }
    if (fence) {
      out.push(line)
      continue
    }
    const adm = /^(\s*)(?:!!!|\?\?\?\+?)\s+(\w+)(?:\s+"(.*)")?\s*$/.exec(line)
    if (adm) {
      const [, indent, kind, title] = adm
      const { body, next } = takeBody(lines, i, indent)
      const inner = convertBlocks(body, state)
      const depth = Math.max(3, ...inner.map((l) => (/^\s*(:{3,})/.exec(l)?.[1].length ?? 0) + 1))
      const colons = ':'.repeat(depth)
      const type = asideType[kind.toLowerCase()] ?? 'note'
      out.push(`${indent}${colons}${type}${title ? `[${title}]` : ''}`, ...inner.map((l) => (l ? indent + l : l)), `${indent}${colons}`)
      i = next - 1
      continue
    }
    if (/^===\s+"(.*)"\s*$/.test(line)) {
      state.tabs = true
      out.push('<Tabs>')
      let j = i
      while (j < lines.length) {
        const t = /^===\s+"(.*)"\s*$/.exec(lines[j])
        if (!t) break
        const { body, next } = takeBody(lines, j, '')
        out.push(`<TabItem label="${t[1].replace(/"/g, '&quot;')}">`, '', ...convertBlocks(body, state), '', '</TabItem>')
        j = next
        while (j < lines.length && lines[j].trim() === '' && /^===\s/.test(lines[j + 1] ?? '')) j++
      }
      out.push('</Tabs>')
      i = j - 1
      continue
    }
    out.push(line)
  }
  return out
}

// Apply fn to prose only: outside fenced code and outside inline code spans.
function mapProse(lines, fn) {
  let fence = null
  return lines.map((line) => {
    const f = fenceOf(line)
    if (f) {
      if (!fence) fence = f
      else if (line.trim().startsWith(fence)) fence = null
      return line
    }
    if (fence) return line
    return line
      .split(/(`+[^`]*`+)/)
      .map((part, k) => (k % 2 ? part : fn(part)))
      .join('')
  })
}

// HTML comments: a whole-line one becomes a link-reference definition (renders
// nothing in Markdown and in MDX), a multi-line one is dropped, an inline one
// is removed. remark-mdx rejects every `<!--`.
function stripComments(lines) {
  const out = []
  let fence = null
  let inComment = false
  for (const line of lines) {
    const f = fenceOf(line)
    if (!inComment && f) {
      if (!fence) fence = f
      else if (line.trim().startsWith(fence)) fence = null
      out.push(line)
      continue
    }
    if (fence) {
      out.push(line)
      continue
    }
    if (inComment) {
      if (line.includes('-->')) inComment = false
      continue
    }
    const whole = /^\s*<!--\s*(.*?)\s*-->\s*$/.exec(line)
    if (whole) {
      out.push(`[//]: # "${whole[1].replace(/"/g, "'")}"`)
      continue
    }
    let s = line.replace(/<!--.*?-->/g, '')
    if (s.includes('<!--')) {
      s = s.slice(0, s.indexOf('<!--'))
      inComment = true
    }
    out.push(s)
  }
  return out
}

const shimLine = /^\s*<a id="[^"]*"><\/a>\s*$/

// An included file's relative links are written from its own directory
// (CHANGELOG.md says `docs/x.md`), so restate them from the including page's,
// or `docs/x.md` resolves to docs/docs/x.md (#3427). Code is left alone.
export function rebaseLinks(text, from, to) {
  const rebase = (t) => {
    if (/^[a-z][a-z0-9+.-]*:|^\/|^#/i.test(t)) return t
    const [path, ...anchor] = t.split('#')
    const rel = posix.relative(posix.dirname(to), posix.join(posix.dirname(from), path))
    return [rel, ...anchor].join('#')
  }
  return mapProse(text.split('\n'), (s) =>
    s.replace(/\]\(([^)\s]+)\)/g, (_, t) => `](${rebase(t)})`).replace(/^(\s*\[[^\]]+\]:\s+)(\S+)/, (_, lead, t) => lead + rebase(t)),
  ).join('\n')
}

/**
 * Convert one docs tree.
 *
 * files   repo-relative paths under docs/ (pages and assets)
 * read    (path) => string | Buffer, the file's content at the source
 * prefix  URL prefix of the converted pages: '/', '/next/', '/v1.2/'
 * ref     git ref the blob links point at ('main', a tag, a sha)
 * edit    true: each page gets an editUrl pointing at its docs/ source
 * lastUpdated  optional (path) => ISO date for the page's front matter
 * exclude      optional (path) => true for a page or asset to leave out
 *              (sidebar.mjs `unpublished`); links to it become GitLab links
 *
 * Returns Map<content-relative path, string | Buffer>.
 */
export function convertTree({ files, read, prefix, ref = 'main', edit = false, lastUpdated, exclude = () => false }) {
  const pages = files.filter((p) => p.startsWith('docs/') && p.endsWith('.md') && !exclude(p))
  const inScope = new Set(pages)
  const assets = files.filter((p) => p.startsWith('docs/') && IMAGE.test(p) && !exclude(p))
  const raw = new Map(pages.map((p) => [p, String(read(p)).replace(/\r\n/g, '\n')]))
  const blob = (p) => `${REPO_URL}/-/blob/${ref}/${p}`

  // Inline includes first, so their headings take part in the anchor maps.
  for (const [p, text] of raw) {
    raw.set(
      p,
      // `[//]: # "include-markdown <path>"` is the MDX-safe form docs/changelog.md
      // uses; `{% include-markdown "<path>" %}` is the mkdocs form older refs use.
      text.replace(/\{%\s*include-markdown\s+"([^"]+)"\s*%\}|^\[\/\/\]: # "include-markdown ([^"]+)"$/gm, (_, a, b) => {
        const inc = a ?? b
        const target = posix.normalize(posix.join(posix.dirname(p), inc))
        return rebaseLinks(String(read(target)).replace(/\r\n/g, '\n').replace(/^#\s+.*\n/, ''), target, p)
      }),
    )
  }
  // Front matter in docs/ only ever carries mkdocs theme keys (hide: navigation).
  for (const [p, text] of raw) raw.set(p, text.replace(/^---\n[\s\S]*?\n---\n/, ''))

  const titleOf = (text) => /^#\s+(.*)$/m.exec(text)?.[1]
  const anchorMaps = new Map()
  for (const [p, text] of raw) {
    const lines = convertBlocks(text.split('\n'), { tabs: false })
    anchorMaps.set(p, new Map(headings(lines, { h1: titleOf(text) }).map((h) => [h.mkdocs, h.astro])))
  }

  const pageUrl = (src) => {
    const rel = src.replace(/^docs\//, '').replace(/\.md$/, '').replace(/(^|\/)index$/, '')
    return `${prefix}${rel ? rel + '/' : ''}`
  }

  // An image under docs/ is copied next to the page and linked relative to it,
  // so Astro optimizes it. (Multi-line image alt text puts `![` on an earlier
  // line, so the target's extension decides, not the `!`.)
  function rewriteLink(target, fromSrc) {
    if (/^[a-z][a-z0-9+.-]*:|^\/\/|^\//i.test(target)) return target
    const [pathPart, anchor] = target.split('#')
    if (!pathPart) {
      const mapped = anchor && anchorMaps.get(fromSrc)?.get(anchor)
      return '#' + (mapped ?? anchor)
    }
    const resolved = posix.normalize(posix.join(posix.dirname(fromSrc), pathPart))
    if (inScope.has(resolved)) {
      const mapped = anchor && anchorMaps.get(resolved)?.get(anchor)
      return pageUrl(resolved) + (anchor ? '#' + (mapped ?? anchor) : '')
    }
    if (resolved.startsWith('docs/') && IMAGE.test(resolved)) {
      return pathPart.startsWith('.') ? pathPart : `./${pathPart}`
    }
    if (resolved.startsWith('..')) return target
    // Anything else in the repo (CHANGELOG.md, scripts, artboards): its source on GitLab.
    return blob(resolved.replace(/\/$/, '')) + (anchor ? '#' + anchor : '')
  }

  const out = new Map()
  for (const [src, text] of raw) {
    let lines = text.split('\n')
    const h1 = lines.findIndex((l) => /^#\s+/.test(l))
    const title = h1 >= 0 ? lines[h1].replace(/^#\s+/, '').trim() : posix.basename(src, '.md').replace(/^./, (c) => c.toUpperCase())
    if (h1 >= 0) lines.splice(h1, 1)

    const state = { tabs: false }
    lines = convertBlocks(lines, state)
    // Keep every anchor mkdocs published: where Starlight's id differs, an
    // <a id> shim right above the heading keeps the old id for bookmarks and
    // outside links. In-repo links are remapped to the Starlight id instead.
    for (const h of headings(lines, { h1: title }).reverse()) {
      if (h.mkdocs !== h.astro) lines.splice(h.line, 0, `<a id="${h.mkdocs}"></a>`, '')
    }
    lines = mapProse(lines, (s) =>
      s
        .replace(/\]\(([^)\s]+)\)/g, (_, t) => `](${rewriteLink(t, src)})`)
        .replace(/^(\s*\[[^\]]+\]:\s+)(\S+)/, (_, lead, t) => lead + rewriteLink(t, src)),
    )
    lines = stripComments(lines)

    // CommonMark autolinks are not MDX: write them as ordinary links.
    lines = mapProse(lines, (s) =>
      s
        .replace(/<((?:https?|mailto):[^\s<>]+)>/g, '[$1]($1)')
        .replace(/<([^\s@<>]+@[^\s@<>]+\.[a-z]+)>/gi, '[$1](mailto:$1)'),
    )
    const generated = /^\s*<\/?(Tabs|TabItem)\b/
    if (!state.tabs) {
      lines = mapProse(lines, (s) =>
        shimLine.test(s)
          ? s
          : s
              .replace(/(?<!\\)<([a-z][\w-]*)([^<>]*)>/gi, (m, tag, rest) =>
                HTML.has(tag) || /^[a-z]+:/i.test(tag + rest) || /@/.test(rest) ? m : `\\<${tag}${rest}\\>`,
              )
              .replace(/(?<!\\)([{}])/g, '\\$1'),
      )
    } else {
      lines = mapProse(lines, (s) =>
        generated.test(s) || shimLine.test(s) ? s : s.replace(/(?<!\\)([{}])/g, '\\$1').replace(/<(?![a-z]+:)/gi, '&lt;'),
      )
    }

    const fm = ['---', `title: ${JSON.stringify(title.replace(/`/g, ''))}`]
    if (edit) fm.push(`editUrl: ${JSON.stringify(`${REPO_URL}/-/edit/${ref}/${src}`)}`)
    const date = lastUpdated?.(src)
    fm.push(`lastUpdated: ${date ? date : 'false'}`, '---', '')
    const imports = state.tabs ? ["import { Tabs, TabItem } from '@astrojs/starlight/components';", ''] : []
    const body = lines.join('\n').replace(/^\n+/, '')
    const rel = src.replace(/^docs\//, '').replace(/\.md$/, state.tabs ? '.mdx' : '.md')
    out.set(rel, [...fm, ...imports, body].join('\n'))
  }
  for (const a of assets) out.set(a.replace(/^docs\//, ''), read(a, { binary: true }))
  return out
}

/** Rewrite a converted version's absolute links from one prefix to another. */
export function reprefix(text, from, to) {
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.replace(new RegExp(`\\]\\(${esc}`, 'g'), `](${to}`).replace(new RegExp(`(href=")${esc}`, 'g'), `$1${to}`)
}

/**
 * The mkdocs.yml `nav:` block as a Starlight sidebar (for backfilling
 * versions that predate docs-site/sidebar.mjs). Handles `- page.md`,
 * `- Label: page.md` and `- Label:` groups at any depth.
 */
export function navToSidebar(mkdocsYml) {
  const lines = mkdocsYml.split('\n')
  const start = lines.findIndex((l) => /^nav:\s*$/.test(l))
  const root = { items: [] }
  const stack = [{ indent: -1, node: root }]
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]
    if (/^\S/.test(l)) break
    const m = /^(\s*)- (?:"?(.+?)"?: ?)?(\S+\.md)?\s*$/.exec(l)
    if (!m) continue
    const indent = m[1].length
    while (stack.at(-1).indent >= indent) stack.pop()
    const parent = stack.at(-1).node
    const [, , label, page] = m
    if (page) {
      const slug = page.replace(/\.md$/, '').replace(/(^|\/)index$/, '') || 'index'
      parent.items.push(slug === 'index' ? { label: label ?? 'Home', link: '/' } : label ? { slug, label } : { slug, label: 'Overview' })
    } else {
      const group = { label, items: [] }
      parent.items.push(group)
      stack.push({ indent, node: group })
    }
  }
  return root.items
}
