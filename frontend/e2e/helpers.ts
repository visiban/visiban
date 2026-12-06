/**
 * Shared helpers for Playwright E2E tests.
 *
 * routeAuth()  — mocks the authenticated-user endpoints so tests can skip
 *               the login flow and navigate directly to protected pages.
 * routeBoard() — mocks all board-detail endpoints for a given board fixture, including
 *               the empty card-extensions read (#2533).
 * END_OF_LINE  — the key that moves an editor's caret to the end of its line
 *               on the host platform (see its comment before using bare 'End').
 *
 * All route patterns use ** so they match regardless of the origin
 * (http://localhost:8000 in dev, any host in CI).
 */

import type { Page, Route } from '@playwright/test'
import { USER, BOARD_FULL, BOARD_LIST_ITEM, SITE_CONFIG, AUTH_PROVIDERS } from './fixtures/board'

export async function routeAuth(page: Page): Promise<void> {
  await page.route('**/api/v1/auth/user/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(USER) }),
  )
  await page.route('**/api/v1/auth/me/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(USER) }),
  )
  await page.route('**/api/v1/auth/site-config/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SITE_CONFIG) }),
  )
  await page.route('**/api/v1/auth/providers/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(AUTH_PROVIDERS) }),
  )
  await page.route('**/api/v1/version/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ version: '1.1.0' }) }),
  )
  // Notifications and boards list needed for the sidebar / dashboard
  await page.route('**/api/v1/notifications/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, results: [] }) }),
  )
  // Boards list — the sidebar calls both GET /boards/ and GET /boards/?starred=true.
  // Match both with an explicit starred handler and a fallback for the bare list.
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 1, results: [BOARD_LIST_ITEM] }) }),
  )
  // The create-board dialog's reads (#2882): empty, so it shows its own empty state.
  await page.route('**/api/v1/boards/templates/', emptyJson([]))
  await page.route('**/api/v1/boards/samples/', emptyJson([]))
  // Upstream/downstream pairs for the drawer and switcher (#2643). The shell fetches this on every mount;
  // unmocked, a local dev stack on :8000 answers 401 and the app signs the test out (#2530, #2533).
  // A spec that wants pairs registers its own route after routeAuth() (the latest registration wins).
  await page.route('**/api/v1/boards/flows/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ links: [] }) }),
  )
  await page.route(/\/api\/v1\/groups\/(\?starred=true)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, results: [] }) }),
  )
  // The Activity drawer reads saved board-order changes from the change feed (#2699). Unmocked, the read
  // leaves the page and the drawer shows its history error. A spec that wants rows registers its own after.
  await page.route(/\/api\/v1\/boards\/\d+\/events\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [], next_cursor: null, next: null }) }),
  )
}

const emptyJson = (body: unknown) => (route: Route) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

const EMPTY_PAGE = { count: 0, next: null, previous: null, results: [] }

/**
 * Empty answers for the board and card reads a spec reaches without caring about them (#2882). They
 * replaced the REFUSED_READS allowlist in fixtures/test.ts: unmocked, each read left the page (refused
 * in CI, a 401 sign-out against a local dev stack on :8000), and the allowlist hid a spec that forgot
 * one. Playwright runs the most recently registered matching route first, so a spec that wants rows
 * registers its own route after routeBoard() and wins. Called from routeBoard(), first, so every
 * route below it also wins over these. A spec that mocks the board itself instead of calling
 * routeBoard() calls this first, before its own routes.
 */
export async function routeEmptyBoardReads(page: Page, board: { id: number; cards: Array<{ id: number }> }): Promise<void> {
  const base = `/api/v1/boards/${board.id}`
  const tail = (re: string) => new RegExp(`${base}/${re}(\\?.*)?$`)
  await page.route(tail('parent-boards/'), emptyJson({ results: [] }))
  await page.route(tail('invite-links/'), emptyJson([]))
  await page.route(tail('columns/'), emptyJson([]))
  await page.route(tail('movements/'), emptyJson({ results: [], count: 0, offset: 0, page_size: 50 }))
  await page.route(tail('export-history/'), emptyJson(EMPTY_PAGE))
  await page.route(tail('metrics/parents/'), emptyJson({ term: null, term_plural: null, parents: [] }))
  await page.route(
    tail('children-view/'),
    emptyJson({
      board_total: { in_progress: 0, total: 0, blocked: 0, hidden: 0, planned: 0 },
      lanes: [],
      rows: [],
      child_boards: [],
      next_cursor: null,
    }),
  )
  await page.route(tail('children-setting-blockers/'), emptyJson({ child_cards: 0, parent_cards: 0, default_of: [] }))
  await page.route(
    tail('delete-impact/'),
    emptyJson({ child_cards: 0, parent_boards: [], hidden_parent_boards: false, parent_cards: 0 }),
  )
  await page.route(
    tail('webhooks/status/'),
    emptyJson({
      enabled: false,
      dispatcher_last_run_at: null,
      dispatcher_stale: false,
      subscribable_event_types: [],
      disable_after_failures: 10,
      test_timeout_seconds: 10,
    }),
  )
  // The card sheet's sub-reads. Lists are bare arrays, except the timeline and the children read.
  const cardTail = (re: string) => new RegExp(`${base}/cards/\\d+/${re}(\\?.*)?$`)
  for (const list of ['relations', 'blocks', 'comments', 'checklist', 'attachments']) {
    await page.route(cardTail(`${list}/`), emptyJson([]))
  }
  await page.route(cardTail('timeline/'), emptyJson(EMPTY_PAGE))
  await page.route(cardTail('children/'), (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ count: 0, visible: true, offset: 0, limit: 20, results: [] }),
        })
      : route.fallback(),
  )
  // GET card: the board's own copy of it, so the sheet opens the card it was clicked on. A write
  // falls through to the guard (and fails the spec unless the spec mocked it).
  await page.route(new RegExp(`${base}/cards/(\\d+)/(\\?.*)?$`), (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const id = Number(new URL(route.request().url()).pathname.match(/cards\/(\d+)\/$/)?.[1])
    const card = board.cards.find((c) => c.id === id)
    return card
      ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(card) })
      : route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ detail: 'Not found.' }) })
  })
}

export async function routeBoard(page: Page, board = BOARD_FULL): Promise<void> {
  await routeEmptyBoardReads(page, board)
  await page.route(`**/api/v1/boards/${board.id}/full/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(board) }),
  )
  await page.route(`**/api/v1/boards/${board.id}/cards/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: board.cards.length, results: board.cards }) }),
  )
  // The saved-filters endpoint returns a bare array (not paginated).
  await page.route(`**/api/v1/boards/${board.id}/saved-filters/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  // Opening a card reads its extension sections (#2212). Unmocked, the read leaves the page: in CI
  // nothing listens (refused, harmless), but locally the dev stack on :8000 answers 401 and the app
  // signs the test out (#2530, #2533). Stubbed here once. Playwright runs the most recently registered
  // matching route first, so a spec that wants sections registers its own after routeBoard().
  // The card's Links and files list reads its links on open (#2890); same 401 trap. A spec that
  // wants links registers its own route after routeBoard().
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/references\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/extensions\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sections: [] }) }),
  )
  // WebSocket stub — sends a connected event immediately so the board does not
  // render in "disconnected" state during tests.
  await page.routeWebSocket(`**/ws/boards/${board.id}/`, (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
}

/**
 * The key that moves a text caret to the end of its line, on the platform the
 * browser runs on. Use it instead of a bare `'End'` in editor specs.
 *
 * Why it differs: on a macOS host, Playwright's Chromium driver attaches the
 * native Cocoa editing command to each key (`macEditingCommands` in
 * playwright-core), and macOS binds End to `scrollToEndOfDocument:` — a
 * smooth scroll of the nearest scroll container to its bottom that does not
 * move the caret. Linux (CI) has no such binding, so End moves the caret to
 * the end of the line there. A spec that presses End therefore scrolls the
 * card panel to its bottom only on a developer's Mac, and any text typed
 * during that animation is inserted while the caret is still visible, so
 * ProseMirror's scroll-into-view has nothing to correct (#1475).
 * Cmd+ArrowRight is macOS's `moveToRightEndOfLine:`.
 */
export const END_OF_LINE = process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End'
