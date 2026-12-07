import { AUTH_PROVIDERS, BOARD_FULL, SITE_CONFIG } from './fixtures/board'
import { test, expect } from './fixtures/test'
import { EMPTY_READS } from './fixtures/emptyReads'
import { routeAuth, routeBoard } from './helpers'

// #2533: the guard itself. `test.fail()` passes only when the test fails, so this goes red if an
// unmocked API request stops failing a spec.
test('a request that no mock answers fails the spec', async ({ page }) => {
  test.fail()
  // The login page's own reads are mocked, so the POST below is the only request that can escape.
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 401 }))
  await page.route('**/api/v1/auth/site-config/', (route) => route.fulfill({ json: SITE_CONFIG }))
  await page.route('**/api/v1/auth/providers/', (route) => route.fulfill({ json: AUTH_PROVIDERS }))
  await page.route('**/api/v1/version/', (route) => route.fulfill({ json: { version: '1.1.0' } }))
  await page.goto('/login')
  // Holds before the escape, so the POST below stays the only thing that fails this spec.
  await expect(page).toHaveURL(/\/login/)
  await page.evaluate(() => fetch('/api/v1/not-mocked-2533/', { method: 'POST' }).catch(() => {}))
})

// #2882: the guard has no read allowlist any more. A GET that no mock answers fails a spec like a write
// does. The probe is boards/1/movements/, a read the old REFUSED_READS allowlist let through silently;
// the default that answers it is unrouted here, so nothing answers it. Against the old fixture the
// allowlist swallows the read, the spec passes, and `test.fail()` turns that into a failure.
test('an unmocked read fails the spec too', async ({ page, context }) => {
  test.fail()
  const movements = EMPTY_READS.find(([url]) => url.test('/api/v1/boards/1/movements/'))
  expect(movements, 'the movements default exists').toBeDefined()
  await context.unroute(movements![0])
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 401 }))
  await page.route('**/api/v1/auth/site-config/', (route) => route.fulfill({ json: SITE_CONFIG }))
  await page.route('**/api/v1/auth/providers/', (route) => route.fulfill({ json: AUTH_PROVIDERS }))
  await page.route('**/api/v1/version/', (route) => route.fulfill({ json: { version: '1.1.0' } }))
  await page.goto('/login')
  await page.evaluate(() => fetch('/api/v1/boards/1/movements/').catch(() => {}))
})

// #2882: the empty-read defaults (fixtures/emptyReads.ts) are context routes, so they answer a read
// no spec mocked, and a spec's own page.route() for that read wins whether it was registered before
// or after routeBoard(). A default registered as a page route by a helper shadowed every earlier spec
// route for its URL (child-board-verify-2448's delete-impact and children-setting-blockers).
test('a spec route registered before routeBoard() wins over the empty-read default', async ({ page }) => {
  await page.route('**/api/v1/boards/1/delete-impact/', (route) => route.fulfill({ json: { child_cards: 14 } }))
  await routeAuth(page)
  await routeBoard(page)
  await page.goto('/login')
  const read = (path: string) => page.evaluate((p) => fetch(p).then((r) => r.json()), path)
  expect(await read('/api/v1/boards/1/delete-impact/')).toMatchObject({ child_cards: 14 })
  // A read no spec route answers gets the default, not the guard.
  expect(await read('/api/v1/boards/1/children-view/?cursor=x')).toMatchObject({ rows: [], lanes: [] })
  // A card in board.cards is answered from the board; one that is not gets the 404 default.
  expect(await read(`/api/v1/boards/1/cards/${BOARD_FULL.cards[0].id}/`)).toMatchObject({ id: BOARD_FULL.cards[0].id })
  expect(await page.evaluate(() => fetch('/api/v1/boards/1/cards/999999/').then((r) => r.status))).toBe(404)
})

// #2882: the card GET that routeBoard() answers from board.cards is a context route too, so a spec's own
// page.route() for the card wins over it whether it was registered before or after routeBoard().
test('a spec card route wins over the board-derived card, registered before or after routeBoard()', async ({ page }) => {
  const board = { ...BOARD_FULL, cards: [BOARD_FULL.cards[0], { ...BOARD_FULL.cards[0], id: 424242 }] }
  const [first, second] = board.cards
  await page.route(`**/api/v1/boards/1/cards/${first.id}/`, (route) => route.fulfill({ json: { id: first.id, title: 'before' } }))
  await routeAuth(page)
  await routeBoard(page, board)
  await page.route(`**/api/v1/boards/1/cards/${second.id}/`, (route) => route.fulfill({ json: { id: second.id, title: 'after' } }))
  await page.goto('/login')
  const read = (id: number) => page.evaluate((i) => fetch(`/api/v1/boards/1/cards/${i}/`).then((r) => r.json()), id)
  expect(await read(first.id)).toMatchObject({ title: 'before' })
  expect(await read(second.id)).toMatchObject({ title: 'after' })
})
