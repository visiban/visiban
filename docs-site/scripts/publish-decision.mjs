// Should this pipeline's build replace docs.visiban.com? (#2019)
//
// A GitLab Pages deploy replaces the whole site, `/` included. Two pipelines
// can deploy a build that is older than what is live, and roll `/` back:
//
//   main  a pipeline whose build left the newest listed version out, because
//         its release was not published yet (releasedVersions in
//         build-site.mjs), finishing after that release's tag pipeline
//         published it.
//   tag   a re-run of an older tag's pipeline, or a patch tag on an older
//         line, after a newer release was published.
//
// And one pipeline can deploy a build that is ahead of what is released: main
// at a release merge. The merge sets .env.example's APP_VERSION and, for a
// patch or pre-release, re-pins install pages that an already listed version
// (or /next/) serves, before the release's tag exists and before its tag
// guard has passed (#1997, #2398).
//
// So main publishes only a build that contains the newest listed version AND
// whose .env.example names a published release (`current`, looked up by
// scripts/release-lookup.mjs), and a tag publishes only if it is the newest v*
// tag (GA or pre-release). Every other pipeline (an MR, a local build)
// publishes nothing, so the decision is moot there. build-site.mjs writes the
// decision to publish-decision.txt and the `pages` job reads it.

const TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?$/
const preRank = { alpha: 0, beta: 1, rc: 2 }

/** Sort key for a release tag, or null when it is not one: a GA ranks above its pre-releases. */
export function tagKey(tag) {
  const m = TAG.exec(tag)
  if (!m) return null
  const [, major, minor, patch, kind, n] = m
  return [Number(major), Number(minor), Number(patch), kind ? preRank[kind] : 3, kind ? Number(n) : 0]
}

const compare = (a, b) => {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

/** The newest release tag in `tags`, ignoring anything that is not vX.Y.Z[-(alpha|beta|rc).N]. */
export function newestTag(tags) {
  let best = null
  for (const t of tags) {
    const k = tagKey(t)
    if (k && (!best || compare(k, best.k) > 0)) best = { t, k }
  }
  return best?.t ?? null
}

/**
 * @param listed  docs-versions.mjs, newest first
 * @param built   the versions this build contains
 * @param tag     CI_COMMIT_TAG, or '' off a tag
 * @param tags    every tag in the repository (needed only on a tag)
 * @param releasedOnly  DOCS_RELEASED_ONLY=1, set on main
 * @param current  on main: { version, rc }, the release .env.example names and
 *                 its `resolve-docs-version.sh --require-tag` exit status
 *                 (0 published, 3 no tag yet, 5 tag guard not success)
 * @returns {{ publish: boolean, reason: string }}
 */
export function publishDecision({ listed, built, tag = '', tags = [], releasedOnly = false, current = null }) {
  if (tag) {
    const newest = newestTag(tags)
    if (!newest) return { publish: false, reason: `no release tags visible, so ${tag} cannot be shown to be the newest; refusing to publish` }
    if (newest !== tag) return { publish: false, reason: `${tag} is not the newest release tag (${newest} is); publishing it would roll the site back` }
    return { publish: true, reason: `${tag} is the newest release tag` }
  }
  if (releasedOnly && listed.length && built[0]?.slug !== listed[0].slug) {
    return {
      publish: false,
      reason: `this build leaves out ${listed[0].slug}, whose release is not published yet; its tag pipeline publishes the site`,
    }
  }
  if (releasedOnly) {
    // Without the lookup there is no telling whether this tree's release is
    // out, and main never publishes on "cannot see".
    if (!current?.version || !Number.isInteger(current.rc)) {
      return { publish: false, reason: 'no release lookup for the version .env.example names; refusing to publish' }
    }
    if (current.rc !== 0) {
      const why = current.rc === 3 ? 'its tag does not exist yet' : current.rc === 5 ? 'its tag guard has not succeeded' : `its lookup failed (exit ${current.rc})`
      return {
        publish: false,
        reason: `.env.example names ${current.version}, whose release is not published yet (${why}); its tag pipeline publishes the site`,
      }
    }
  }
  return { publish: true, reason: 'the build contains every listed version' }
}
