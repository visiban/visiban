// What search engines are told about each page (#3423), set when a build is
// staged so archived snapshots need no edits:
//
//   - every page gets its own description, from its first paragraph
//   - /<newest GA>/x/ is the same page as /x/, so its canonical URL is /x/
//   - older releases are noindex, and only the root's pages are in the sitemap
export const SITE = 'https://docs.visiban.com'
const MAX = 160

const plain = (s) =>
  s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
    .replace(/<span class="vb-version"[^>]*>[^<]*<\/span>/g, '')
    .replace(/<\/?[a-z][^<>]*>/gi, '')
    .replace(/\\([<>{}])/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/`|\*\*|__|(?<![\w*])\*(?=\S)|(?<=\S)\*(?![\w*])/g, '')
    .replace(/\s+/g, ' ')
    .trim()

// Where a page came from, the same words on every page it was split into.
const PROVENANCE = /^Migrated from the former single log\b/

const clip = (s) => {
  if (s.length <= MAX) return s
  const cut = s.slice(0, MAX - 1)
  return `${cut.slice(0, cut.lastIndexOf(' ')).replace(/[\s,;:.—-]+$/, '')}…`
}

/**
 * A page's description: its first paragraph of prose (two, when the first is a
 * short lead-in), or its first list items or table rows when it has none.
 */
export function describe(text) {
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, '')
  const paragraphs = []
  const other = []
  let fence = false
  let aside = ''
  let current = []
  const flush = () => {
    const p = plain(current.join(' '))
    if (p && !PROVENANCE.test(p)) paragraphs.push(p)
    current = []
  }
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence
      flush()
    } else if (fence) continue
    // A callout (the release banner, a warning) does not describe the page.
    else if (aside) {
      if (line.trim() === aside) aside = ''
    } else if (/^\s*:{3,}\w/.test(line)) {
      aside = /:{3,}/.exec(line)[0]
      flush()
    }
    else if (!line.trim()) flush()
    else if (/^(#|:::|>|<|\||\s|[-*+] |\d+\. |import |\[\/\/\]:|---)/.test(line)) {
      flush()
      const item = plain(line.replace(/^\s*([-*+]|\d+\.)\s+/, '').replace(/^\|(.*)\|\s*$/, '$1').replace(/\|/g, ' '))
      if (/^\s*([-*+] |\d+\. |\|)/.test(line) && !/^[\s|:-]*$/.test(line) && item) other.push(item)
    } else current.push(line)
    if (paragraphs.join(' ').length >= 70) break
  }
  flush()
  const chosen = paragraphs.length ? paragraphs.join(' ') : other.slice(0, 4).join('; ')
  return clip(chosen)
}

/** The head entries for one staged page, or [] when the defaults are right. */
export function headFor({ version, newest, url }) {
  if (!version) return []
  if (version !== newest) return [{ tag: 'meta', attrs: { name: 'robots', content: 'noindex, follow' } }]
  const href = `${SITE}${url.replace(`/${version}/`, '/')}`
  return [
    { tag: 'link', attrs: { rel: 'canonical', href } },
    { tag: 'meta', attrs: { property: 'og:url', content: href } },
  ]
}

/** `a/b.md` -> `/a/b/`, `a/index.mdx` -> `/a/`, `index.md` -> `/`. */
export const pageUrl = (rel) => {
  const p = rel.replace(/\.mdx?$/, '').replace(/(^|\/)index$/, '')
  return p ? `/${p}/` : '/'
}

/** The sitemap without the /vX.Y/ copies and old releases. */
export function pruneSitemap(xml) {
  return xml.replace(/<url><loc>https:\/\/docs\.visiban\.com\/v\d+\.\d+\/[^<]*<\/loc>(?:(?!<\/url>)[\s\S])*<\/url>/g, '')
}
