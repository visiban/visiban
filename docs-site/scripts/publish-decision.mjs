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
// So main publishes only a build that contains the newest listed version, and
// a tag publishes only if it is the newest v* tag (GA or pre-release). Every
// other pipeline (an MR, a local build) publishes nothing, so the decision is
// moot there. build-site.mjs writes the decision to publish-decision.txt and
// the `pages` job reads it.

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
 * @returns {{ publish: boolean, reason: string }}
 */
export function publishDecision({ listed, built, tag = '', tags = [], releasedOnly = false }) {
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
  return { publish: true, reason: 'the build contains every listed version' }
}
