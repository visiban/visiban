// The docs sidebar for the current tree (#2019). It replaces mkdocs.yml's nav:
// every page under docs/ either appears here exactly once or is on the
// `unpublished` list below (`npm run check:sidebar` fails otherwise, as mkdocs
// warned about a page missing from its nav).
//
// Order is task order (#2796): start here, get started, use the product,
// integrate with it, run it, how it works, and last how to contribute.
// Slugs are docs/ paths without `.md` (an index.md is its directory). A version cut (scripts/cut-version.mjs) records this sidebar in
// src/content/versions/<slug>.json, so an archived version keeps its own.
// Pages that stay in docs/ (and render on GitLab) but are left out of the site
// (#2797): internal process and maintainer pages. An entry is a docs/ path
// without `.md`; it covers that page and everything under the directory of the
// same name. The converter turns links to them into GitLab file links, and each
// needs a redirect in public/_redirects (`npm run test:versions` checks that).
// See docs/maintainers/docs-site.md for when a page belongs here.
export const unpublished = [
  'audits',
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
  'development/new-resource-checklist',
  'development/pre-push-guards',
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
    items: [
      { slug: 'index', label: 'Home' },
      { slug: 'getting-started/why-visiban', label: 'Why Visiban' },
    ],
  },
  {
    label: 'Get started',
    items: pages('getting-started', [
      ['', 'Overview'],
      ['quickstart', 'Quickstart'],
      ['local-install', 'Try It Locally'],
      ['installation', 'Install in Production'],
      ['kubernetes', 'Kubernetes (Helm)'],
      ['oauth', 'OAuth Setup'],
      ['first-boot', 'First Boot'],
      ['board-setup', 'Board Setup'],
      ['sample-boards', 'Sample Boards'],
      ['onboarding-tour', 'Onboarding Tour'],
    ]),
  },
  {
    label: 'Use Visiban',
    items: [
      { slug: 'features', label: 'Overview' },
      {
        label: 'Boards & cards',
        items: pages('features', [
          ['board', 'Board Layout'],
          ['swimlanes', 'Swimlanes'],
          ['cards', 'Cards & Drag'],
          ['child-cards', 'Child Cards'],
          ['sub-columns', 'Sub-columns & Tracks'],
          ['filtering', 'Filtering & Views'],
          ['board-settings', 'Board Settings & Sharing'],
          ['preview-as-a-member', 'Preview as a Member'],
          ['export-import', 'Export & Import'],
          ['breaking-work-down', 'Breaking Work Down: Which Tool?'],
          ['card-descriptions', 'Card Descriptions'],
          ['custom-fields', 'Custom Fields'],
          ['swimlane-fields', 'Swimlane Fields & Field Sets'],
          ['dimension-fields', 'Dimension Fields'],
          ['computed-values', 'Computed Values'],
          ['card-relations', 'Card Relations'],
          ['saved-filters', 'Saved Filters'],
          ['card-archiving', 'Card Archiving'],
          ['stable-uids', 'Stable UIDs'],
          ['trello-import', 'Import from Trello'],
          ['navigation', 'Navigation'],
          ['keyboard-shortcuts', 'Keyboard Shortcuts'],
          ['appearance', 'Appearance'],
          ['user-settings', 'Account Settings'],
        ]),
      },
      {
        label: 'Flow & rules',
        items: pages('features', [
          ['column-policies', 'Column Policies'],
          ['entry-requirements', 'Entry Requirements'],
          ['blocked-cards', 'Blocked Cards'],
          ['health-status', 'Health Status'],
          ['analytics', 'Analytics'],
          ['flow-metrics', 'Flow Metrics'],
          ['analytics-summary', 'Summary View'],
          ['card-history', 'Card History'],
        ]),
      },
      {
        label: 'Teams & access',
        items: [
          { slug: 'features/groups', label: 'Groups' },
          { slug: 'features/group-invites', label: 'Group Invite Links' },
          {
            label: 'Roles & Permissions',
            items: pages('features/rbac', [
              ['', 'Roles & Permissions'],
              ['roles', 'The Five Roles'],
              ['inheritance', 'Group Inheritance'],
              ['managing', 'Managing Roles'],
            ]),
          },
        ],
      },
      {
        label: 'Notifications & live updates',
        items: pages('features', [
          ['notifications', 'Notifications'],
          ['needs-reassignment', 'Needs Reassignment'],
          ['realtime', 'Real-time Updates'],
        ]),
      },
      { slug: 'features/concepts', label: 'Concepts at a Glance' },
    ],
  },
  {
    label: 'Integrate',
    items: [
      ...pages('features', [
        ['personal-access-tokens', 'Personal Access Tokens'],
        ['webhooks', 'Webhooks'],
        ['mcp-server', 'MCP Server'],
        ['mcp-demo-walkthrough', 'Ask Your Agent About the Demo'],
        ['card-links', 'Pull & Merge Request Links'],
        ['links-and-files', 'Links and Files'],
        ['issue-board-lens', 'Issue Board Lens'],
      ]),
      {
        label: 'API Reference',
        collapsed: true,
        items: pages('api', [
          ['', 'Overview'],
          ['authentication', 'Authentication'],
          ['boards', 'Boards'],
          ['board-crud', 'Boards: Create and Read'],
          ['board-settings', 'Boards: Settings and Delete'],
          ['board-health-events', 'Boards: Events and Health'],
          ['board-templates', 'Boards: Templates'],
          ['board-analytics', 'Boards: Analytics'],
          ['board-flow-metrics', 'Boards: Flow Metrics'],
          ['board-saved-filters', 'Boards: Saved Filters'],
          ['board-export', 'Boards: Export'],
          ['board-export-json', 'Boards: Export JSON and ZIP'],
          ['board-import', 'Boards: Import'],
          ['board-import-trello', 'Boards: Trello Import'],
          ['board-members', 'Boards: Members and Sharing'],
          ['board-columns', 'Boards: Columns'],
          ['board-swimlanes', 'Boards: Swimlanes'],
          ['board-custom-fields', 'Boards: Labels and Custom Fields'],
          ['board-dimension-matrix', 'Boards: Dimension Matrix'],
          ['board-computed-values', 'Boards: Computed Values'],
          ['board-parents', 'Boards: Parents and Children'],
          ['cards', 'Cards'],
          ['card-crud', 'Cards: Create, read, update'],
          ['card-moves', 'Cards: Move and block'],
          ['card-query', 'Cards: Across boards'],
          ['card-history', 'Cards: History and timeline'],
          ['card-content', 'Cards: Comments and files'],
          ['card-relations', 'Cards: Relations and children'],
          ['card-stages', 'Cards: Stages and overrides'],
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
    ],
  },
  {
    label: 'Run Visiban',
    items: [
      { slug: 'administration', label: 'Overview' },
      {
        label: 'Configure',
        items: [
          ...pages('administration', [
            ['configuration', 'Configuration'],
            ['email', 'Email'],
            ['authentication', 'Authentication'],
            ['limits', 'Limits'],
            ['application-limits', 'Application Limits'],
            ['sizing', 'Sizing'],
            ['analytics-process', 'Analytics Process'],
            ['card-history-retention', 'Card History Retention'],
            ['demo-data', 'Demo Data'],
            ['demo-mode', 'Public Demo Mode (Helm)'],
          ]),
          { slug: 'features/feature-toggles', label: 'Feature Toggles' },
        ],
      },
      {
        label: 'Operate',
        items: pages('administration', [
          ['site-admins', 'Site Admins'],
          ['admin-panel', 'Admin Panel'],
          ['django-admin', 'Django Admin'],
          ['maintenance-mode', 'Maintenance Mode'],
          ['scheduled-jobs', 'Scheduled Jobs'],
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
        label: 'Secure',
        items: pages('administration', [
          ['media-security', 'Media Storage Security'],
          ['image-verification', 'Verifying Release Images'],
          ['secret-rotation', 'Secret Rotation'],
          ['tls-inspecting-proxy', 'Behind a TLS-Inspecting Proxy'],
        ]),
      },
    ],
  },
  {
    label: 'How it works',
    collapsed: true,
    items: [
      ...pages('architecture', [
        ['', 'Overview'],
        ['deployment', 'Deployment'],
        ['scaling', 'Scaling'],
        ['overview', 'System Overview'],
        ['data-model', 'Data Model'],
        ['service-layer', 'Service Layer'],
        ['api-versioning', 'API Versioning'],
        ['field-enforcement', 'Field Enforcement'],
        ['open-core-boundary', 'Open-Core Boundary'],
        ['decisions', 'Technology Decisions'],
      ]),
      {
        label: 'Decision records',
        collapsed: true,
        items: pages('adr', [
          ['', 'About decision records'],
          ['0000-template', 'Template'],
          ['0001-guiding-principle', '0001 Guiding principle'],
          ['0002-django-drf', '0002 Django + Django REST Framework'],
          ['0003-channels-asgi', '0003 Django Channels + ASGI (daphne)'],
          ['0004-mcp-in-process', '0004 MCP server (in-process, not a REST client)'],
          ['0005-postgresql-17', '0005 PostgreSQL 17'],
          ['0006-react-typescript-vite', '0006 React 19 + TypeScript + Vite'],
          ['0007-dnd-kit', '0007 @dnd-kit'],
          ['0008-tiptap', '0008 Tiptap (ProseMirror)'],
          ['0009-django-allauth-headless', '0009 django-allauth headless'],
          ['0010-valkey', '0010 Valkey (replacing Redis)'],
          ['0011-docker-compose-helm', '0011 Docker Compose + Helm'],
          ['0012-ci-pipeline-design', '0012 CI pipeline design'],
          ['0013-api-pagination-shapes', '0013 API pagination shapes'],
          ['0014-flow-metric-definitions', '0014 Flow metric definitions'],
          ['0015-flow-metrics-charting', '0015 Charting approach for the flow-metrics dashboard'],
          ['0016-default-card-density', '0016 Default card density after the board redesign'],
          ['0017-csv-deleted-card-history', '0017 Deleted-card history in the CSV export'],
          ['0018-csv-custom-field-type-inference', '0018 Custom field types on CSV import'],
          ['0019-dimension-plans-templates-csv', '0019 Dimension plans in board templates and the CSV'],
          ['0020-parent-links-export-import', '0020 Parent/child links in JSON export and import'],
          ['0021-member-export-import', '0021 Board members and roles in JSON export and import'],
          ['0022-archived-card-annotations', '0022 Writes to an archived card\'s comments, attachments, checklist and relations'],
          ['0023-registry-retention', '0023 Registry retention and release image tags'],
          ['0024-public-demo-mode', '0024 Public demo mode'],
          ['0025-group-membership-board-frames', '0025 Board-channel frames for a group join or group role change'],
          ['0026-bounded-blocked-peer-fan-out', '0026 Bounded blocked-peer fan-out'],
          ['0027-websocket-access-recheck-cost', '0027 WebSocket access re-check cost'],
          ['0028-computed-values', '0028 Computed values'],
          ['0029-invite-links-limited-authority', '0029 Invite links carry limited authority'],
          ['0030-webhooks-proxy-checked-address', '0030 Webhooks tunnel through a proxy to the checked address'],
          ['0031-saved-filter-number-operators', '0031 Saved-filter number operators require an empty legacy equals'],
          ['0032-custom-field-is-required-deprecated', '0032 Custom field `is_required` is deprecated, not enforced'],
          ['0033-connect-account-via-api', '0033 Connect account starts through the API'],
          ['0034-full-event-cursor', '0034 An event cursor on `/full/` closes the load-to-connect gap'],
          ['0035-object-storage-media-backend', '0035 Object storage for attachments'],
          ['0036-container-base-images-ubi', '0036 Container base images and UBI'],
        ]),
      },
    ],
  },
  { slug: 'changelog', label: 'Changelog' },
  {
    label: 'Contributing',
    collapsed: true,
    items: [
      ...pages('development', [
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
    ],
  },
]
