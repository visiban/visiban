#!/usr/bin/env node
// Do the external links written in docs/ still answer (#3428)?
//
// check:links covers the built site and this repo's own GitLab links, and never
// touches the network. Other sites fail for reasons no branch here can fix, so
// this check runs only in scheduled pipelines, with allow_failure, and never
// blocks a merge request.
//
// Broken (exit 1): 404 or 410, or a host name that does not resolve. Any other
// failure (401, 403, 429, 5xx, timeout, reset) is reported as unverified and
// does not fail: bot blocking and rate limits look the same as an outage.
//
// Usage (from docs-site/): node scripts/check-external-links.mjs [docs-dir]
// Node built-ins only, so the CI job needs no install.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Example and local addresses, our own site (check:links), and hosts inside a
// reader's own install.
const SKIP_HOST = /(^|\.)(localhost|example\.(com|org|net)|example|test|invalid|local|internal|docs\.visiban\.com|yourdomain\.com|your-domain\.com)$|^(127\.|10\.|192\.168\.|0\.0\.0\.0|\[)|^[^.]+$/i

// This project's issues and merge requests: numbers that do not rot, and so many
// of them that GitLab rate-limits the run and hides the rest in 429s.
const SKIP_URL = /^https:\/\/gitlab\.com\/visiban\/visiban\/-\/(issues|merge_requests)\/\d+$/

/** External URLs a Markdown page links to. Code blocks and code spans are not links. */
export function externalLinks(markdown) {
  const prose = markdown
    .replace(/^([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\2[`~]*[ \t]*$/gm, '')
    .replace(/(`+)[\s\S]*?\1/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
  const found = new Set()
  const patterns = [/\]\(\s*<?(https?:\/\/(?:[^()\s<>]|\([^()\s]*\))+)/g, /<(https?:\/\/[^>\s]+)>/g, /href="(https?:\/\/[^"]+)"/g, /^\[[^\]]+\]:\s+<?(https?:\/\/[^\s>]+)/gm]
  for (const re of patterns) {
    for (const [, url] of prose.matchAll(re)) {
      const target = url.split('#')[0]
      if (URL.canParse(target) && !SKIP_HOST.test(new URL(target).hostname) && !SKIP_URL.test(target)) found.add(target)
    }
  }
  return [...found]
}

/** 'ok', 'broken' or 'unverified' for an HTTP status or a fetch error code. */
export function verdict(result) {
  if (result === 404 || result === 410 || result === 'ENOTFOUND') return 'broken'
  return typeof result === 'number' && result < 400 ? 'ok' : 'unverified'
}

async function probe(url, fetcher) {
  try {
    const res = await fetcher(url, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'Mozilla/5.0 (compatible; docs-link-check)', accept: 'text/html,*/*;q=0.8' } })
    await res.body?.cancel()
    return res.status
  } catch (error) {
    return error.cause?.code ?? error.name
  }
}

/** Probe every link of `pages` ({path: markdown}), a few at a time. */
export async function checkPages(pages, fetcher = fetch) {
  const where = new Map()
  for (const [path, text] of Object.entries(pages)) {
    for (const url of externalLinks(text)) where.set(url, [...(where.get(url) ?? []), path])
  }
  const queue = [...where.keys()].sort()
  const report = { total: queue.length, broken: [], unverified: [] }
  const worker = async () => {
    for (let url = queue.shift(); url; url = queue.shift()) {
      const result = await probe(url, fetcher)
      const state = verdict(result)
      if (state !== 'ok') report[state].push(`${result} ${url} (${where.get(url).join(', ')})`)
    }
  }
  await Promise.all(Array.from({ length: 8 }, worker))
  return report
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2] ?? fileURLToPath(new URL('../../docs', import.meta.url))
  const pages = Object.fromEntries(
    readdirSync(root, { recursive: true })
      .filter((f) => f.endsWith('.md'))
      .map((f) => [f, readFileSync(join(root, f), 'utf8')]),
  )
  const { total, broken, unverified } = await checkPages(pages)
  for (const line of unverified.sort()) console.log(`UNVERIFIED ${line}`)
  for (const line of broken.sort()) console.log(`BROKEN ${line}`)
  console.log(`external links: ${total} checked, ${broken.length} broken, ${unverified.length} unverified`)
  // No links at all means the scan is broken, not that the docs are clean.
  if (broken.length || total === 0) process.exitCode = 1
}
