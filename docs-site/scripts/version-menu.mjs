// The version dropdown's entries, for both builds (#2019).
//
// Why this exists: starlight-versions' own dropdown lists only the versions
// inside its build. /next/ is a separate Astro build (see astro.config.mjs), so
// the plugin cannot list it, and the /next/ build has no dropdown at all. This
// module computes one menu for both builds, so a reader can move between the
// development docs and every release, landing on the same page path in each.
//
// Pure functions of (pathname, target, versions): src/components/VersionSelect.astro
// renders them, and scripts/test-version-slugs.mjs tests them.

import { isUnpublished } from '../sidebar.mjs'

export const NEXT_LABEL = 'next (development)'

/**
 * The page path below its version prefix, so the same page can be linked in
 * another version. `/next/a/b/` -> `a/b/`, `/v1.1/a/` -> `a/`, `/a/` -> `a/`.
 * A path in a version that is not in `versions` is treated as a root page.
 */
export function pagePath(pathname, versions) {
  const path = pathname.replace(/^\/+/, '')
  const [first, ...rest] = path.split('/')
  if (first === 'next' || versions.some(({ slug }) => slug === first)) return rest.join('/')
  return path
}

/** Which menu entry the page is in: 'next', a version slug, or 'latest'. */
export function currentEntry(pathname, target, versions) {
  if (target === 'next') return 'next'
  const first = pathname.replace(/^\/+/, '').split('/')[0]
  return versions.some(({ slug }) => slug === first) ? first : 'latest'
}

// Where a page lives in a version that does not have it under its own path
// (#3424): pages split out of a larger one since that release, and the renames
// public/_redirects records. Tried in order; only a page the target has is used.
const splitFrom = (parent, pages) => Object.fromEntries(pages.map((p) => [`${p}/`, [`${parent}/`]]))

export const elsewhere = {
  ...splitFrom('development/security-invariants', ['accounts', 'revocation', 'roles', 'reads', 'writes'].map((s) => `development/security-invariants-${s}`)),
  ...splitFrom('api/authentication', ['api/auth-tokens', 'api/auth-login', 'api/auth-registration', 'api/auth-profile', 'api/auth-connected-accounts']),
  ...splitFrom('api/boards', [
    'api/board-crud', 'api/board-settings', 'api/board-health-events', 'api/board-templates', 'api/board-analytics',
    'api/board-flow-metrics', 'api/board-saved-filters', 'api/board-lane-view', 'api/board-export', 'api/board-export-json', 'api/board-import',
    'api/board-import-trello', 'api/board-members', 'api/board-columns', 'api/board-swimlanes', 'api/board-custom-fields',
    'api/board-dimension-matrix', 'api/board-computed-values', 'api/board-parents',
  ]),
  ...splitFrom('api/cards', ['api/card-crud', 'api/card-moves', 'api/card-query', 'api/card-history', 'api/card-content', 'api/card-relations', 'api/card-stages']),
  ...splitFrom('api/groups', ['api/group-crud', 'api/group-move-history', 'api/group-export-import', 'api/group-members', 'api/group-boards', 'api/group-invites']),
  ...splitFrom('api/admin', ['api/admin-settings', 'api/admin-action-log', 'api/admin-users', 'api/admin-invites']),
  ...splitFrom('api/mcp', ['api/mcp-card-tools', 'api/mcp-flow-tools', 'api/mcp-errors', 'api/mcp-resources']),
  ...splitFrom('features/board', ['features/board-presets', 'features/filter-reference', 'features/filter-sharing', 'features/grid-overlays', 'features/lane-filters', 'features/swimlane-limits', 'features/swimlane-order', 'features/swimlane-sorting']),
  ...splitFrom('features/board', ['features/board-toolbar', 'features/board-columns', 'features/board-column-limits', 'features/board-states', 'features/board-activity', 'features/board-card-sections']),
  ...splitFrom('features/analytics', ['features/analytics-views', 'features/analytics-bottlenecks', 'features/analytics-flow-charts', 'features/analytics-heatmap', 'features/analytics-needs-attention']),
  ...splitFrom('features/keyboard-shortcuts', ['features/keyboard-shortcuts-browser-conflicts']),
  // No release has features/cards/ (v1.2 kept cards on the board page), so these go to the board page too.
  ...splitFrom('features/board', ['features/cards-display', 'features/cards-detail', 'features/cards-detail-fields', 'features/cards-comments', 'features/cards-moving', 'features/cards-actions']),
  ...splitFrom('features/issue-board-lens', ['features/issue-board-lens-views', 'features/issue-board-lens-operators', 'features/issue-board-lens-monitoring']),
  ...splitFrom('architecture/decisions', ['adr', 
    'adr/0001-guiding-principle', 'adr/0002-django-drf', 'adr/0003-channels-asgi', 'adr/0004-mcp-in-process',
    'adr/0005-postgresql-17', 'adr/0006-react-typescript-vite', 'adr/0007-dnd-kit', 'adr/0008-tiptap', 'adr/0009-django-allauth-headless',
    'adr/0010-valkey', 'adr/0011-docker-compose-helm', 'adr/0012-ci-pipeline-design', 'adr/0013-api-pagination-shapes',
  ]),
  'administration/helm-operations/': ['getting-started/kubernetes/'],
  'administration/backup-and-restore/': ['administration/upgrade/'],
  'development/run-from-source/': ['getting-started/installation/'],
  'development/local-configuration/': ['administration/configuration/'],
  'development/ci-pipeline/': ['architecture/overview/'],
  'development/schema-validation-ci/': ['api/openapi/'],
  'development/openapi-annotations/': ['api/openapi/'],
  'features/cards/': ['features/board/'],
  'features/swimlanes/': ['features/board/'],
  'features/filtering/': ['features/board/'],
  'features/export-import/': ['features/board/'],
  'features/board-settings/': ['features/board/'],
  'features/group-invites/': ['features/groups/'],
  'features/analytics-summary/': ['features/analytics/'],
  'features/flow-metrics/': ['features/analytics/'],
  'features/swimlane-fields/': ['features/custom-fields/'],
  'features/permissions/': ['features/rbac/roles/'],
  'getting-started/quickstart/': ['getting-started/installation/'],
  'getting-started/local-install/': ['getting-started/installation/'],
  'administration/upgrade/1.0/': ['administration/upgrade/'],
  'administration/upgrade/1.1/': ['administration/upgrade/'],
  'administration/upgrade/1.2/': ['administration/upgrade/'],
  'administration/upgrade/1.3/': ['administration/upgrade/'],
  'administration/email/': ['administration/configuration/'],
  'administration/limits/': ['administration/configuration/'],
  'administration/application-limits/': ['administration/configuration/'],
  'administration/demo-mode/': ['administration/configuration/'],
  'administration/configuration-env-vars/': ['administration/configuration/'],
  'administration/configuration-network/': ['administration/configuration/'],
  'administration/configuration-features/': ['administration/configuration/'],
  'administration/limits-import/': ['administration/configuration/'],
  'administration/limits-attachments/': ['administration/configuration/'],
  'administration/limits-analytics/': ['administration/configuration/'],
  'administration/limits-webhooks/': ['administration/configuration/'],
  'architecture/open-core-boundary-extension-points/': ['architecture/open-core-boundary/'],
  'api/stable-uids/': ['features/stable-uids/'],
  'features/stable-uids/': ['api/stable-uids/'], // and back: releases still have the old path
  'architecture/data-model-stages-audit/': ['architecture/data-model/'],
  'architecture/data-model-custom-fields/': ['architecture/data-model/'],
  'administration/sizing/': ['getting-started/installation/'],
  'administration/compose-operations/': ['getting-started/installation/'],
  'administration/issue-board-lens-usage/': ['features/issue-board-lens/'],
}

/**
 * The page to open for `page` in one version: itself, else where it lived
 * there, else its closest section index, else '' (the version's home page).
 */
export function counterpart(page, has) {
  if (has(page)) return page
  const moved = (elsewhere[page] ?? []).find((p) => has(p))
  if (moved) return moved
  const parts = page.split('/').filter(Boolean)
  while (parts.pop() && parts.length) {
    const section = `${parts.join('/')}/`
    if (has(section)) return section
  }
  return ''
}

/**
 * The dropdown entries, top to bottom: the development docs, the newest GA
 * release at the root, then every archived version in docs-versions.mjs order.
 * `latest` is the newest GA entry ({slug, label}), as newestGA() returns it.
 *
 * Each entry links the same page in that version, or its counterpart() when it
 * has no such page (a page added or split since the release, or the 404 page).
 * `has(source, page)` answers that, where source is 'next' or a version slug;
 * omitted, every page is assumed to exist.
 */
export function versionMenu(pathname, target, versions, latest, has = () => true) {
  const page = pagePath(pathname, versions)
  const selected = currentEntry(pathname, target, versions)
  const link = (prefix, source) => `${prefix}${counterpart(page, (p) => has(source, p))}`
  return [
    { id: 'next', label: NEXT_LABEL, href: link('/next/', 'next') },
    { id: 'latest', label: `${latest.label} (latest)`, href: link('/', latest.slug) },
    ...versions.map(({ slug, label }) => ({ id: slug, label: label ?? slug, href: link(`/${slug}/`, slug) })),
  ].map((entry) => ({ ...entry, selected: entry.id === selected }))
}

/**
 * Whether a content directory has a source file for a page path: `a/b/` is
 * `a/b.md`, `a/b.mdx`, `a/b/index.md` or `a/b/index.mdx`; `` is `index.md(x)`.
 * `exists` is injected so the tests need no files.
 */
export function hasSource(dir, page, exists) {
  const stem = page.replace(/\/+$/, '')
  const candidates = stem ? [`${stem}.md`, `${stem}.mdx`, `${stem}/index.md`, `${stem}/index.mdx`] : ['index.md', 'index.mdx']
  return candidates.some((file) => exists(`${dir}/${file}`))
}

/**
 * has() for versionMenu, from the source trees the builds convert: /next/ from
 * the repo's docs/, each version from its snapshot. `site` is docs-site/.
 * An unpublished page is in docs/ but not in the /next/ build (#2797).
 */
export function pageSources(site, exists) {
  return (source, page) =>
    !(source === 'next' && isUnpublished(page)) && hasSource(source === 'next' ? `${site}/../docs` : `${site}/src/content/docs/${source}`, page, exists)
}

/**
 * The versions this build includes: scripts/build-site.mjs passes DOCS_VERSIONS
 * on main to leave out a release whose tag is not published yet (#1997). Both
 * astro.config.mjs and the dropdown read it here, so they agree.
 */
export function builtVersions(versions, env = process.env) {
  const only = env.DOCS_VERSIONS?.split(',')
  return only ? versions.filter(({ slug }) => only.includes(slug)) : versions
}
