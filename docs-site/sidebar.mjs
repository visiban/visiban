// The docs sidebar for the current tree (#2019). It replaces mkdocs.yml's nav:
// every page under docs/ either appears here exactly once or is on the
// `unpublished` list below (`npm run check:sidebar` fails otherwise, as mkdocs
// warned about a page missing from its nav).
//
// Order is task order, in the shape of Blueprint's docs site: start here,
// install, use the product, run it, integrate with it, how it is built, and
// last how to contribute. Slugs are docs/ paths without `.md` (an index.md is its
// directory). A version cut (scripts/cut-version.mjs) records this sidebar in
// src/content/versions/<slug>.json, so an archived version keeps its own.
// Pages that stay in docs/ (and render on GitLab) but are left out of the site
// (#2797): internal process and maintainer pages. An entry is a docs/ path
// without `.md`; it covers that page and everything under the directory of the
// same name. The converter turns links to them into GitLab file links, and each
// needs a redirect in public/_redirects (`npm run test:versions` checks that).
// See docs/maintainers/docs-site.md for when a page belongs here.
export const unpublished = [
  'maintainers',
  'administration/container-image-retention',
  'development/analytics-redesign',
  'development/api-compat-gate',
  'development/board-redesign',
  'development/ci-gates',
  'development/cost-ledger',
  'development/dependency-lock',
  'development/docs-style-smart-brevity',
  'development/help-link-anchors',
  'development/kaizen-fastpath-proposal',
  'development/kaizen-yield-watch',
  'development/mutation-testing',
  'development/rbac-and-broadcast-gates',
  'development/serializer-ts-parity',
  'development/sonarcloud',
  'development/suppressions',
  'development/wave-budget-stop',
]

/** Whether a path (`docs/` prefix, extension and `index` optional) is unpublished. */
export function isUnpublished(path) {
  const p = path.replace(/^docs\//, '').replace(/\.mdx?$/, '').replace(/(^|\/)index$/, '').replace(/\/+$/, '')
  return unpublished.some((u) => p === u || p.startsWith(`${u}/`))
}

// Releases whose snapshot keeps the unpublished pages: they stay as published.
export const KEEPS_UNPUBLISHED = ['v1.0', 'v1.1']

const pages = (dir, entries) => entries.map(([page, label]) => ({ slug: page ? `${dir}/${page}` : dir, label }))

export const sidebar = [
  {
    label: 'Start here',
    items: [{ slug: 'index', label: 'Home' }, { slug: 'features/concepts', label: 'Concepts at a Glance' }],
  },
  {
    label: 'Getting Started',
    items: [
      ...pages('getting-started', [
        ['', 'Overview'],
        ['local-install', 'Try It Locally'],
        ['installation', 'Install in Production'],
        ['first-boot', 'First Boot'],
        ['board-setup', 'Board Setup'],
        ['sample-boards', 'Sample Boards'],
      ]),
      {
        label: 'Branch to what you need',
        items: [
          ...pages('getting-started', [
            ['kubernetes', 'Kubernetes (Helm)'],
            ['oauth', 'OAuth Setup'],
            ['onboarding-tour', 'Onboarding Tour'],
          ]),
        ],
      },
    ],
  },
  {
    label: 'Features',
    items: [
      ...pages('features', [
        ['', 'Overview'],
        ['board', 'Board & Cards'],
        ['breaking-work-down', 'Breaking Work Down: Which Tool?'],
        ['trello-import', 'Import from Trello'],
        ['card-archiving', 'Card Archiving'],
        ['card-descriptions', 'Card Descriptions'],
        ['saved-filters', 'Saved Filters'],
        ['custom-fields', 'Custom Fields'],
        ['card-relations', 'Card Relations'],
        ['blocked-cards', 'Blocked Cards'],
        ['column-policies', 'Column Policies'],
        ['entry-requirements', 'Entry Requirements'],
        ['card-links', 'Pull & Merge Request Links'],
        ['analytics', 'Analytics'],
        ['notifications', 'Notifications'],
        ['realtime', 'Real-time Updates'],
        ['card-history', 'Card History'],
        ['stable-uids', 'Stable UIDs'],
        ['groups', 'Groups'],
        ['health-status', 'Health Status'],
        ['navigation', 'Navigation'],
        ['keyboard-shortcuts', 'Keyboard Shortcuts'],
        ['appearance', 'Appearance'],
        ['personal-access-tokens', 'Personal Access Tokens'],
        ['mcp-server', 'MCP Server'],
        ['mcp-demo-walkthrough', 'Ask Your Agent About the Demo'],
        ['feature-toggles', 'Feature Toggles'],
        ['issue-board-lens', 'Issue Board Lens'],
        ['webhooks', 'Webhooks'],
      ]),
      {
        label: 'Roles & Permissions',
        items: pages('features/rbac', [
          ['', 'Roles & Permissions'],
          ['roles', 'Overview'],
          ['inheritance', 'Group Inheritance'],
          ['managing', 'Managing Roles'],
        ]),
      },
    ],
  },
  {
    label: 'Administration',
    items: pages('administration', [
      ['', 'Overview'],
      ['configuration', 'Configuration'],
      ['email', 'Email'],
      ['limits', 'Limits'],
      ['sizing', 'Sizing'],
      ['site-admins', 'Site Admins'],
      ['admin-panel', 'Admin Panel'],
      ['maintenance-mode', 'Maintenance Mode'],
      ['scheduled-jobs', 'Scheduled Jobs'],
      ['authentication', 'Authentication'],
      ['demo-data', 'Demo Data'],
      ['demo-mode', 'Public Demo Mode (Helm)'],
      ['card-history-retention', 'Card History Retention'],
      ['django-admin', 'Django Admin'],
      ['media-security', 'Media Storage Security'],
      ['image-verification', 'Verifying Release Images'],
      ['secret-rotation', 'Secret Rotation'],
      ['backup-and-restore', 'Back Up and Restore'],
      ['compose-operations', 'Operate a Compose Install'],
      ['helm-operations', 'Operate a Helm Install'],
      ['upgrade', 'Upgrading'],
      ['upgrade/1.3', 'Upgrade to 1.3'],
      ['upgrade/1.2', 'Upgrade to 1.2'],
      ['upgrade/1.1', 'Upgrade to 1.1'],
      ['upgrade/1.0', 'Upgrade to 1.0'],
      ['zero-downtime-upgrade', 'Zero-Downtime Upgrade Playbook'],
    ]),
  },
  {
    label: 'API Reference',
    collapsed: true,
    items: pages('api', [
      ['', 'Overview'],
      ['authentication', 'Authentication'],
      ['boards', 'Boards'],
      ['cards', 'Cards'],
      ['groups', 'Groups'],
      ['notifications', 'Notifications'],
      ['admin', 'Admin'],
      ['git-lens', 'Issue Board Lens'],
      ['mcp', 'MCP Server'],
      ['websockets', 'WebSockets'],
      ['events', 'Change Feed'],
      ['webhooks', 'Webhooks'],
      ['health', 'Health Checks'],
      ['version', 'Version'],
      ['openapi', 'OpenAPI Spec'],
    ]),
  },
  {
    label: 'Architecture',
    collapsed: true,
    items: pages('architecture', [
      ['', 'Overview'],
      ['deployment', 'Deployment'],
      ['scaling', 'Scaling'],
      ['overview', 'System Overview'],
      ['data-model', 'Data Model'],
      ['service-layer', 'Service Layer'],
      ['open-core-boundary', 'Open-Core Boundary'],
      ['api-versioning', 'API Versioning'],
      ['field-enforcement', 'Field Enforcement'],
      ['decisions', 'Technology Decisions'],
    ]),
  },
  {
    label: 'About',
    items: [
      { slug: 'getting-started/why-visiban', label: 'Why Visiban' },
      { slug: 'changelog', label: 'Changelog' },
    ],
  },
  {
    label: 'Contributing',
    collapsed: true,
    items: pages('development', [
      ['run-from-source', 'Run from Source'],
      ['local-configuration', 'Local Configuration'],
      ['testing', 'Testing'],
      ['ci-pipeline', 'CI/CD Pipeline'],
      ['schema-validation-ci', 'Schema Validation and Fuzzing in CI'],
      ['a11y-axe', 'Accessibility Scans (axe-core)'],
      ['database-migrations', 'Database Migrations'],
      ['security-invariants', 'Security Invariants'],
      ['authorization-entry-points', 'Authorization Entry Points'],
      ['websocket-event-contract', 'WebSocket Event Contract'],
      ['card-detail-extensions', 'Card-Detail Extensions'],
      ['upgrade-drills', 'Upgrade Drills & PostgreSQL Matrix'],
      ['nightly-load-test', 'Nightly Load Test'],
      ['load-test-version-benchmarks', 'Load Test Version Benchmarks'],
    ]),
  },
]
