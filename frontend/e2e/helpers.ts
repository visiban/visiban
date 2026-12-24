/**
 * Shared helpers for Playwright E2E tests.
 *
 * routeAuth()  — mocks the authenticated-user endpoints so tests can skip
 *               the login flow and navigate directly to protected pages.
 * routeBoard() — mocks all board-detail endpoints for a given board fixture, including
 *               the empty card-extensions read (#2533).
 *
 * Route order: the reads no spec cares about (board sub-reads, card sheet sub-reads, the boards list,
 * templates, samples) are answered empty by the `test` fixture, as *context* routes
 * (fixtures/emptyReads.ts, #2882). Every page.route() wins over a context route, so a spec that wants
 * rows for one of those reads registers its own page.route(), before or after these helpers. Among the
 * page routes these helpers register, the most recently registered match wins: a spec overriding one
 * of THEM (the /full/ read, the cards list, extensions) registers its route after the helper call.
 *
 * END_OF_LINE  — the key that moves an editor's caret to the end of its line
 *               on the host platform (see its comment before using bare 'End').
 *
 * All route patterns use ** so they match regardless of the origin
 * (http://localhost:8000 in dev, any host in CI).
 */

import { expect, type Locator, type Page } from '@playwright/test'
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
  // Upstream/downstream pairs for the drawer and switcher (#2643). The shell fetches this on every mount;
  // unmocked, a local dev stack on :8000 answers 401 and the app signs the test out (#2530, #2533).
  // A spec that wants pairs registers its own route after routeAuth() (the latest registration wins).
  await page.route('**/api/v1/boards/flows/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ links: [] }) }),
  )
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, results: [] }) }),
  )
  // Home's My cards (#3138) loads on every Home visit; unmocked, a 401 from a local stack signs the
  // test out (#2530). Empty by default; a spec that wants rows registers its own route after this.
  await page.route('**/api/v1/cards/mine/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, results: [] }) }),
  )
  // Home's My checks (#3497), for the same reason.
  await page.route('**/api/v1/cards/dimension-plans/mine/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, results: [] }) }),
  )
  // The Activity drawer reads saved board-order changes from the change feed (#2699). Unmocked, the read
  // leaves the page and the drawer shows its history error. A spec that wants rows registers its own after.
  await page.route(/\/api\/v1\/boards\/\d+\/events\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ results: [], next_cursor: null, next: null }) }),
  )
}

/**
 * GET of one of the board's own cards: the card from `board.cards`, so the sheet opens the card it was
 * clicked on (#2882). A *context* route, like the empty-read defaults in fixtures/emptyReads.ts: any
 * `page.route()` a spec registers for the card wins over it, before or after routeBoard(). A card that
 * is not in `board.cards`, and every write, falls back (to the 404 default, then the guard).
 */
async function routeBoardCards(page: Page, board: { id: number; cards: Array<{ id: number }> }): Promise<void> {
  await page.context().route(new RegExp(`/api/v1/boards/${board.id}/cards/(\\d+)/(\\?.*)?$`), (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const id = Number(new URL(route.request().url()).pathname.match(/cards\/(\d+)\/$/)?.[1])
    const card = board.cards.find((c) => c.id === id)
    return card
      ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(card) })
      : route.fallback()
  })
}

export async function routeBoard(page: Page, board = BOARD_FULL): Promise<void> {
  await routeBoardCards(page, board)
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
  // Board settings → Rules & limits reads the last staleness change (#2913); same trap as below.
  await page.route(/\/api\/v1\/boards\/\d+\/setting-changes\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, previous: null, results: [] }) }),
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

/**
 * Open Board settings or Export board at any width. Both live in Board actions ⋮ (#3122): in the board header on a
 * desktop, at the end of the toolbar on a phone (#2907). There is one trigger on the page either way.
 */
export async function openToolbarAction(page: Page, action: 'Settings' | 'Export'): Promise<void> {
  await page.getByRole('button', { name: 'Board actions', exact: true }).click()
  await page.getByRole('menuitem', { name: action === 'Settings' ? /^Board settings/ : /^Export board/ }).click()
}

/** Open a `SelectDropdown phoneSheet` and prove its sheet is pinned to the viewport's bottom edge at full width with
 *  44px rows (#3463): a host with a transform, filter or contain at rest would re-anchor or clip it. Stays open. */
export async function openPhoneSheet(page: Page, trigger: Locator): Promise<void> {
  await trigger.click()
  const sheet = page.locator('[data-sheet="true"]')
  await expect(sheet).toBeVisible()
  const viewport = page.viewportSize()!
  const box = (await sheet.boundingBox())!
  expect(box.x).toBe(0)
  expect(box.width).toBe(viewport.width)
  expect(Math.round(box.y + box.height)).toBe(viewport.height)
  for (const option of await sheet.getByRole('option').all()) {
    expect((await option.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  }
}
