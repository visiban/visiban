// Write an archived docs version atomically (#2019).
//
// A version is two things: src/content/docs/<slug>/ (its pages) and
// src/content/versions/<slug>.json (its sidebar). The #1271 spike found that a
// cut which dies halfway leaves a partial directory behind. Here every file is
// written into a sibling temporary directory first and renamed into place
// only when all of them are written, and the sidebar JSON is written last, so
// a failed cut leaves either nothing or the previous version. build-site.mjs
// refuses to build a listed version that lacks either half.
import { mkdirSync, writeFileSync, rmSync, renameSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SLUG_PATTERN } from './version-slugs.mjs'

export const site = join(dirname(fileURLToPath(import.meta.url)), '..')

export function writeVersion(slug, files, sidebar, { replace = false } = {}) {
  if (!SLUG_PATTERN.test(slug)) {
    throw new Error(`refusing version slug "${slug}": expected vMAJOR.MINOR or vMAJOR.MINOR.PATCH-(alpha|beta|rc).N, no leading zeros`)
  }
  const dest = join(site, 'src/content/docs', slug)
  const json = join(site, 'src/content/versions', `${slug}.json`)
  if (!replace && (existsSync(dest) || existsSync(json))) {
    throw new Error(`version ${slug} already exists (${existsSync(dest) ? dest : json}); pass --replace to rebuild it`)
  }
  const tmp = `${dest}.partial-${process.pid}`
  rmSync(tmp, { recursive: true, force: true })
  try {
    for (const [rel, content] of files) {
      const p = join(tmp, rel)
      mkdirSync(dirname(p), { recursive: true })
      writeFileSync(p, content)
    }
    rmSync(dest, { recursive: true, force: true })
    renameSync(tmp, dest)
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true })
    throw e
  }
  mkdirSync(dirname(json), { recursive: true })
  writeFileSync(json, JSON.stringify({ sidebar }, null, 2) + '\n')
  return dest
}
