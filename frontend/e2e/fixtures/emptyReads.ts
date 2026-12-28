/**
 * Empty answers for the reads a spec reaches without caring about them (#2882), installed by the
 * `test` fixture in fixtures/test.ts before the spec body runs.
 *
 * They replaced the REFUSED_READS allowlist: unmocked, each of these reads left the page (refused in
 * CI, a 401 sign-out against a local dev stack on :8000), and the allowlist let any spec skip them.
 *
 * They are *context* routes, registered after the API guard. Playwright tries every `page.route()`
 * before any context route, so a spec's or helper's own page route for one of these URLs always wins,
 * whether it was registered before or after `routeAuth()` / `routeBoard()`. A spec that wants rows
 * registers a `page.route()`; it never has to think about order. `route.fallback()` from a page route
 * lands here, and from here on to the guard.
 *
 * Only GETs are answered. A write falls through to the guard and fails the spec unless it is mocked.
 */
import type { BrowserContext, Route } from '@playwright/test'

const EMPTY_PAGE = { count: 0, next: null, previous: null, results: [] }

const getOnly = (body: unknown, status = 200) => (route: Route) =>
  route.request().method() === 'GET'
    ? route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
    : route.fallback()

/** `/api/v1/<path>` with an optional query string. `path` is a regex source with no anchors. */
const api = (path: string) => new RegExp(`/api/v1/${path}(\\?.*)?$`)

export const EMPTY_READS: ReadonlyArray<readonly [RegExp, unknown, number?]> = [
  // The shell and the create-board dialog.
  [api('boards/'), { count: 0, results: [] }],
  [api('boards/flows/'), { links: [] }],
  // Home's live counts (#3186): none, so a row's signal slot is empty rather than "couldn't load".
  [api('boards/attention-counts/'), { computed_at: '2026-12-16T10:42:00Z', results: [] }],
  [api('boards/templates/'), []],
  [api('boards/samples/'), []],
  // A board's sub-reads.
  [api('boards/\\d+/parent-boards/'), { results: [] }],
  [api('boards/\\d+/relations/'), { results: [], total: 0, truncated: false }],
  [api('boards/\\d+/invite-links/'), []],
  [api('boards/\\d+/columns/'), []],
  [api('boards/\\d+/movements/'), { results: [], count: 0, offset: 0, page_size: 50 }],
  [api('boards/\\d+/export-history/'), EMPTY_PAGE],
  // The Export modal's files estimate (#2897): no files, so the "include files" option stays hidden.
  // Only the estimate query: the export itself is a window.open download, never an XHR.
  [/\/api\/v1\/boards\/\d+\/export\/\?(.*&)?estimate=true(&.*)?$/, { file_count: 0, file_bytes: 0, max_bytes: 268435456, links_left_out: 0, can_export_group: null }],
  // The in-board needs-reassignment cue (#3203): BoardView reads it for board admins. None flagged.
  [api('boards/\\d+/needs-reassignment/'), { board: 0, count: 0, cards: [] }],
  // My view (#2705), read beside the board on every board page: none saved.
  [api('boards/\\d+/lane-view/'), { view: null, board_order_change: null }],
  // Board settings → Display, for admins: how many members use one.
  [api('boards/\\d+/lane-order-summary/'), { last_changed_by: null, last_changed_at: null, member_count: 1, own_order_count: 0 }],
  // Swimlane values (#1851): BoardView always reads the definitions. With none, it never reads
  // `computed-values/results/`, so that read has no default: a spec that defines values mocks both.
  [api('boards/\\d+/computed-values/'), []],
  [api('boards/\\d+/metrics/parents/'), { term: null, term_plural: null, parents: [] }],
  [
    api('boards/\\d+/children-view/'),
    {
      board_total: { in_progress: 0, total: 0, blocked: 0, hidden: 0, planned: 0 },
      lanes: [],
      rows: [],
      child_boards: [],
      next_cursor: null,
    },
  ],
  [api('boards/\\d+/children-setting-blockers/'), { child_cards: 0, parent_cards: 0, default_of: [] }],
  [api('boards/\\d+/delete-impact/'), { child_cards: 0, parent_boards: [], hidden_parent_boards: false, parent_cards: 0 }],
  [
    api('boards/\\d+/webhooks/status/'),
    {
      enabled: false,
      dispatcher_last_run_at: null,
      dispatcher_stale: false,
      subscribable_event_types: [],
      disable_after_failures: 10,
      test_timeout_seconds: 10,
    },
  ],
  // The card sheet's sub-reads. Lists are bare arrays, except the timeline and the children read.
  [api('boards/\\d+/cards/\\d+/(relations|blocks|comments|checklist|attachments|movements)/'), []],
  [api('boards/\\d+/cards/\\d+/stage-history/'), { segments: [], blocked_spans: [] }],
  [api('boards/\\d+/cards/\\d+/timeline/'), EMPTY_PAGE],
  [api('boards/\\d+/cards/\\d+/children/'), { count: 0, visible: true, offset: 0, limit: 20, results: [] }],
  // A card this spec never described. routeBoard() answers the board's own cards from `board.cards`
  // (also a context route, registered later, so it is tried first and falls back here).
  [api('boards/\\d+/cards/\\d+/'), { detail: 'Not found.' }, 404],
]

export async function routeEmptyReads(context: BrowserContext): Promise<void> {
  for (const [url, body, status] of EMPTY_READS) await context.route(url, getOnly(body, status))
}
