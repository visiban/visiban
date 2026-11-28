// Read docs/ from the working tree or from a git ref (#2019), for the converter.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { site } from './write-version.mjs'

export const repo = join(site, '..')
const git = (args, opts = {}) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 1 << 28, ...opts })

export function workingTree() {
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]))
  const files = walk(join(repo, 'docs')).map((p) => relative(repo, p))
  const read = (p, { binary } = {}) => readFileSync(join(repo, p), binary ? undefined : 'utf8')
  // Each page's last commit, for Starlight's "Last updated" line. A shallow CI
  // clone reports the clone boundary, so docs-build fetches full history.
  const dates = new Map()
  const out = git(['log', '--format=%x00%cI', '--name-only', '--', 'docs/'], { encoding: 'utf8' })
  for (const chunk of out.split('\u0000').slice(1)) {
    const [date, ...names] = chunk.trim().split('\n')
    for (const n of names) if (n && !dates.has(n)) dates.set(n, date.slice(0, 10))
  }
  return { files, read, lastUpdated: (p) => dates.get(p) }
}

export function atRef(ref) {
  const files = git(['ls-tree', '-r', '--name-only', ref, 'docs/'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  const read = (p, { binary } = {}) => git(['show', `${ref}:${p}`], binary ? {} : { encoding: 'utf8' })
  const has = (p) => {
    try {
      git(['cat-file', '-e', `${ref}:${p}`], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  }
  return { files, read, has }
}
