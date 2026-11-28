#!/usr/bin/env node
// The release lookups a docs build on main depends on (#1997, #2398, #2019),
// done once, as the job's first step.
//
// Usage (from docs-site/): node scripts/release-lookup.mjs
//
// On main (DOCS_RELEASED_ONLY=1) the build needs two answers, both from
// scripts/resolve-docs-version.sh --require-tag (exit 0 published, 3 no tag
// yet, 5 guard not success, anything else: the lookup failed, which fails the
// job rather than guessing):
//
//   newest   Is the newest listed docs version's release published? If not,
//            build-site.mjs leaves that version out of the build.
//   current  Is the release .env.example names (APP_VERSION) published? If
//            not, this build is not published (publish-decision.mjs). A patch
//            or pre-release merge sets APP_VERSION and re-pins the install
//            pages before its tag exists, and only this lookup sees that: the
//            newest listed version (vX.Y.0) was published long before.
//
// The answers are written to .stage/release-lookup.json, and build-site.mjs
// reads that file instead of asking again. docs-build runs this step before it
// installs dependencies, so the lookup runs in a minimal environment and
// GITLAB_API_TOKEN, which only the lookup reads, is unset for the rest of the
// job. This file therefore imports nothing from node_modules, and must stay
// that way.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const site = join(dirname(fileURLToPath(import.meta.url)), '..')
const repo = join(site, '..')
export const lookupFile = join(site, '.stage/release-lookup.json')
export const envExample = join(repo, '.env.example')

/** The release an env file names: its first APP_VERSION= line, v-prefixed (as resolve-docs-version.sh reads it). */
export function appVersion(file = envExample) {
  const m = existsSync(file) ? /^APP_VERSION=(.*)$/m.exec(readFileSync(file, 'utf8')) : null
  const v = m?.[1].split('=')[0].trim()
  if (!v) throw new Error(`${file} has no APP_VERSION= line, so the release this tree belongs to is unknown; refusing to guess`)
  return v.startsWith('v') ? v : `v${v}`
}

/** Exit status of `resolve-docs-version.sh --require-tag` for the release an env file names. */
function requireTag(envFile) {
  const r = spawnSync('bash', [join(repo, 'scripts/resolve-docs-version.sh'), '--require-tag', '--env-file', envFile], {
    env: { ...process.env, DOCS_VERSION: '', CI_COMMIT_TAG: '' },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  return r.status
}

function resolveRelease(tag) {
  const dir = mkdtempSync(join(tmpdir(), 'docs-release-'))
  const env = join(dir, 'release.env')
  writeFileSync(env, `APP_VERSION=${tag}\n`)
  try {
    return requireTag(env)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Why a release is not published, or null when it is. Throws on any status but 0, 3 and 5. */
export function unpublished(tag, rc) {
  if (rc === 0) return null
  if (rc === 3) return 'no tag'
  if (rc === 5) return 'guard not success'
  throw new Error(`could not tell whether ${tag} is published (resolve-docs-version.sh exit ${rc}); refusing to guess`)
}

/**
 * Both lookups, for a newest-first version list and the release .env.example
 * names. `run(tag)` returns the --require-tag exit status. Only the newest
 * listed entry is looked up: every older entry was the newest once and has
 * been published since, and a tag pipeline that predates the guard (v1.1.0's
 * has no release-main-pipeline-guard job) would answer 5 forever.
 */
export function lookupReleases({ listed, version, run = resolveRelease }) {
  const seen = new Map()
  const ask = (tag) => {
    if (!seen.has(tag)) {
      const rc = run(tag)
      unpublished(tag, rc)
      seen.set(tag, rc)
    }
    return seen.get(tag)
  }
  const newest = listed.length ? { tag: listed[0].tag, rc: ask(listed[0].tag) } : null
  return { releasedOnly: true, newest, current: { version, rc: ask(version) } }
}

/**
 * The lookup this build must use. Throws when the file is missing, or was
 * written for another version list or another APP_VERSION: a stale answer is
 * never reused.
 */
export function readLookup({ listed, version, file = lookupFile }) {
  if (!existsSync(file)) {
    throw new Error('DOCS_RELEASED_ONLY=1 but .stage/release-lookup.json is missing: run `node scripts/release-lookup.mjs` first (docs-build does, before installing dependencies)')
  }
  const got = JSON.parse(readFileSync(file, 'utf8'))
  const want = listed.length ? listed[0].tag : null
  if (got.releasedOnly !== true || (got.newest?.tag ?? null) !== want || got.current?.version !== version) {
    throw new Error(`.stage/release-lookup.json was not written for this tree (newest listed ${want}, APP_VERSION ${version}): rerun \`node scripts/release-lookup.mjs\``)
  }
  for (const [tag, rc] of [[got.newest?.tag, got.newest?.rc], [got.current.version, got.current.rc]]) if (tag) unpublished(tag, rc)
  return got
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { versions } = await import('../docs-versions.mjs')
  // A failed lookup must not leave an earlier run's answer behind.
  rmSync(lookupFile, { force: true })
  const result = process.env.DOCS_RELEASED_ONLY === '1' ? lookupReleases({ listed: versions, version: appVersion() }) : { releasedOnly: false }
  mkdirSync(dirname(lookupFile), { recursive: true })
  writeFileSync(lookupFile, JSON.stringify(result, null, 2) + '\n')
  if (result.releasedOnly) {
    const say = (tag, rc) => `${tag} ${unpublished(tag, rc) ? `not published (${unpublished(tag, rc)})` : 'published'}`
    console.log(`release lookup: newest listed ${result.newest ? say(result.newest.tag, result.newest.rc) : 'none'}; .env.example ${say(result.current.version, result.current.rc)}`)
  } else {
    console.log('release lookup: not needed off main (DOCS_RELEASED_ONLY is not 1)')
  }
}
