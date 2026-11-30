#!/usr/bin/env node
// Does an archived docs version describe only its own release? (#2793)
//
// The v1.2 snapshot once shipped the 1.3 docs under a v1.2 label (#2791), and
// nothing noticed. An archived version vX.Y fails when
//   1. a page carries a version marker newer than X.Y (the forms are listed at
//      MARKERS below); or
//   2. it has a page that did not exist under docs/ at its release tag.
//
// docs/ is held to (1) as well, for the release being written (the minor after
// the newest listed one): the cut would otherwise be the first to refuse it.
//
// scripts/cut-version.mjs runs (1) on the pages it is about to write; the tag
// does not exist yet at a cut, and every page comes from docs/, so (2) is for
// the build. A missing tag is accepted only for the newest listed version (the
// release in progress); any other version without its tag fails, so a clone
// without tags cannot pass the check by skipping it.
//
// Usage (from docs-site/): node scripts/check-archive.mjs   (npm run check:archive)
// Exit 1 on any violation.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const site = join(dirname(fileURLToPath(import.meta.url)), '..')

// Each captures MAJOR and MINOR. These are the written forms of a version
// marker, not every mention of a version: "before 1.3", "in 1.3" or a "(1.3)"
// in running text pass. A "N.M+" counts only where a version badge is written,
// so that requirements such as "Kubernetes 1.25+" are not read as Visiban
// releases.
const MARKERS = [
  // "new in 1.3", "since version 1.3"
  /\b(?:(?:new|added|changed|introduced)\s+in|since)\s+(?:\*\*)?(?:(?:Visiban|version|release)\s+)?v?(\d+)\.(\d+)/gi,
  /\bfrom\s+Visiban\s+v?(\d+)\.(\d+)/gi,
  // "(1.3+", ">1.3+<", "**1.3+**", "Visiban 1.3+"
  /(?:\(|>|\*\*|\bVisiban\s+)v?(\d+)\.(\d+)(?:\.\d+)?\+/g,
  // "*1.3+*", "| 1.3+ |", "Optional, 1.3+", "in 1.3+". One-digit minors only:
  // a table cell "| 1.25+ |" is a requirement.
  /(?:^|[|,;*_]|\b(?:in|from)\s)\s*v?(\d+)\.(\d)(?:\.\d+)?\+/gi,
  // "(*1.3*)", "(*1.3, #2446*)", "*(1.3, v1 limit)*"
  /(?:\(\*{1,2}|\*{1,2}\()v?(\d+)\.(\d+)(?=[*),])/g,
  // "## Field sets (1.3)", "## Gated stages (1.3, #1102)"
  /^#{1,6}\s.*\(v?(\d+)\.(\d+)[),]/g,
]

/** `[{ page, line, text }]` for every marker newer than the slug's release. */
export function newerMarkers(slug, pages) {
  const [, major, minor] = /^v(\d+)\.(\d+)/.exec(slug).map(Number)
  // Of another major only N.0 is ours: "since 3.12" or "v2.21+" is another product.
  const newer = (a, b) => (a === major && b > minor) || (a === major + 1 && b === 0)
  const found = []
  for (const [page, content] of pages) {
    if (!/\.mdx?$/.test(page)) continue
    String(content)
      .split('\n')
      .forEach((text, i) => {
        if (MARKERS.some((re) => [...text.matchAll(re)].some((m) => newer(Number(m[1]), Number(m[2]))))) {
          found.push({ page, line: i + 1, text: text.trim().slice(0, 160) })
        }
      })
  }
  return found
}

/** Snapshot pages with no source page among `tagFiles` (paths under docs/). */
export function pagesNotAtTag(pages, tagFiles) {
  const key = (p) => p.replace(/\.mdx?$/, '').toLowerCase()
  const atTag = new Set(tagFiles.filter((p) => /\.mdx?$/.test(p)).map((p) => key(p.replace(/^docs\//, ''))))
  return pages.map(([page]) => page).filter((page) => /\.mdx?$/.test(page) && !atTag.has(key(page)))
}

export function readSnapshot(dir) {
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]))
  return walk(dir)
    .filter((p) => /\.mdx?$/.test(p))
    .map((p) => [relative(dir, p), readFileSync(p, 'utf8')])
}

/**
 * Error lines for the listed versions (newest first). `read(slug)` gives a
 * snapshot's pages; `filesAt(tag)` the docs/ paths at a tag, or null when the
 * tag does not exist.
 */
export function archiveErrors(versions, read, filesAt) {
  const errors = []
  versions.forEach(({ slug, tag }, i) => {
    const pages = read(slug)
    for (const m of newerMarkers(slug, pages)) errors.push(`${slug}/${m.page}:${m.line}: marks a release newer than ${slug}: ${m.text}`)
    const tagFiles = filesAt(tag)
    if (tagFiles) {
      for (const page of pagesNotAtTag(pages, tagFiles)) errors.push(`${slug}/${page}: no such page under docs/ at ${tag}`)
    } else if (i > 0) {
      errors.push(`${slug}: tag ${tag} not found, so its pages cannot be checked (git fetch --tags origin)`)
    }
  })
  return errors
}

/** The slug `docs/` will be cut as: the minor after the newest listed version. */
export function nextSlug(versions) {
  const [, major, minor] = /^v(\d+)\.(\d+)/.exec(versions[0].slug)
  return `v${major}.${Number(minor) + 1}`
}

function gitFilesAt(tag) {
  const git = (...args) => execFileSync('git', ['-C', site, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] })
  try {
    git('rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`)
  } catch (e) {
    if (e.status === 1) return null // no such tag; any other failure (no git, no repo) is not an answer
    throw e
  }
  return git('ls-tree', '-r', '--name-only', '--full-tree', tag, 'docs/').split('\n').filter(Boolean)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { versions } = await import('../docs-versions.mjs')
  const errors = archiveErrors(versions, (slug) => readSnapshot(join(site, 'src/content/docs', slug)), gitFilesAt)
  const next = nextSlug(versions)
  for (const m of newerMarkers(next, readSnapshot(join(site, '../docs')))) errors.push(`docs/${m.page}:${m.line}: marks a release newer than ${next}, so cutting ${next} would fail: ${m.text}`)
  for (const e of errors) console.error(`ARCHIVE ${e}`)
  console.log(`archive: ${versions.length} versions, ${errors.length} problems`)
  process.exitCode = errors.length ? 1 : 0
}
