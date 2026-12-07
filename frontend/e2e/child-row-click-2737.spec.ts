import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// Row click opens the inline preview (#2737), Open board seeds the child board from it (#2749), and the parent
// board's scroll and filters survive Open board and back (#2740). Fixtures follow child-board-preview-2736.spec.ts.
const PARENT_CARD = {
  ...CARD, title: 'Launch plan',
  children_rollup: { visible: true, total: 2, done: 1, doing: 1, todo: 0, blocked: 0, last_moved_at: new Date(Date.now() - 2 * 3_600_000).toISOString() },
}
const PARENT_BOARD = { ...BOARD_FULL, cards_can_have_children: true, cards: [PARENT_CARD] }
const [first, ...rest] = BOARD_FULL.columns
const done = rest[rest.length - 1] ?? first
const CHILD_BOARD = {
  ...BOARD_FULL, id: 7, uid: 'board000007', name: 'Delivery',
  columns: BOARD_FULL.columns.map((c) => (c.id === done.id ? { ...c, is_done: true } : { ...c, is_done: false })),
  cards: [
    {
      ...CARD, id: 10, uid: 'card000010c', title: 'Pen-test scoping call', column: first.id,
      parent: { hidden: false, id: CARD.id, title: 'Launch plan', board_id: BOARD_FULL.id, board_name: BOARD_FULL.name, column_id: first.id, column_name: first.name, swimlane_id: 1, swimlane_name: 'Lane', archived: false, board_parent_name_singular: '' },
    },
    { ...CARD, id: 11, uid: 'card000011c', title: 'Contract', column: done.id },
    { ...CARD, id: 20, uid: 'card000020c', title: 'Firewall review', column: first.id, blocked_at: new Date(Date.now() - 3 * 86_400_000).toISOString(), is_blocked: true },
  ],
}
const childRow = (id: number, title: string, column_id: number) => ({
  id, title, board_id: 7, column_id, column_name: '', swimlane_id: 1, swimlane_name: 'Lane', archived: false,
  position: id, assignee: null, blocked: false, blocked_at: null, priority: 'low', due_date: null, labels: [],
})
const CHILDREN = {
  count: 2, visible: true, offset: 0, limit: 50,
  results: [childRow(10, 'Pen-test scoping call', first.id), childRow(11, 'Contract', done.id)],
  board: {
    id: 7, name: 'Delivery', role: 'member', enforce_wip_limits: false, enforce_wip_hard: false,
    columns: CHILD_BOARD.columns.map((c) => ({ id: c.id, name: c.name, color: c.color, wip_limit: c.wip_limit, is_done: c.is_done, card_count: 1 })),
  },
}
const MOVES = {
  count: 1, offset: 0, page_size: 50,
  results: [{
    id: 1, card_uid: 'card000011c', card_title: 'Contract', from_column: first.id, from_column_name: first.name, from_column_uid: '',
    to_column: done.id, to_column_name: done.name, to_column_uid: '', from_swimlane: null, from_swimlane_name: '', from_swimlane_uid: '',
    to_swimlane: null, to_swimlane_name: '', to_swimlane_uid: '', moved_by: { id: 2, username: 'jordan', display_name: 'Jordan', avatar_url: '' },
    moved_at: new Date(Date.now() - 3_600_000).toISOString(), notes: '',
  }],
}


async function setup(page: Page, opts: { delayChildFull?: boolean; holdAllChildFull?: boolean } = {}) {
  // Lowest priority (registered first): any read this spec does not stub fails fast, as with no backend, so a dev stack on :8000 can never answer 401 and sign the test out.
  await page.route('**/api/v1/**', (route) => route.abort())
  await routeAuth(page)
  await routeBoard(page, PARENT_BOARD as typeof BOARD_FULL)
  // Also stubs the child board's socket: an unstubbed one reaches a dev stack on :8000, which closes it and signs the test out.
  await routeBoard(page, CHILD_BOARD as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks|movements)\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  )
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/timeline\//, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, results: [] }) }),
  )
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/children\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CHILDREN) }),
  )
  const counts = { full: 0, release: null as null | (() => void) }
  page.on('request', (r) => { if (/\/api\/v1\/boards\/7\/full\/$/.test(r.url())) counts.full += 1 })
  // The child board's /full/: the first read (the preview's) answers at once; later ones (Open board's background
  // revalidation) wait until `release()` when `delayChildFull`, so the test can look at the first paint.
  let held = 0
  await page.route('**/api/v1/boards/7/full/', async (route) => {
    held += 1
    // #2949: hold every read, the preview's included, so Open board can be pressed before any data lands.
    if (opts.holdAllChildFull || (opts.delayChildFull && held > 1)) await new Promise<void>((res) => { counts.release = res })
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CHILD_BOARD) })
  })
  await page.route(/\/api\/v1\/boards\/7\/movements\/\?.*$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MOVES) }),
  )
  return counts
}

test('row click opens the preview in place, pins the line, Esc returns focus; only Open board navigates (#2737)', async ({ page }) => {
  await setup(page)
  await page.goto(`/boards/${PARENT_BOARD.id}?card=${CARD.id}&tab=children`)
  const tab = page.getByTestId('card-children-tab')
  await expect(tab.getByTestId('children-click-note')).toContainText('New: clicking a child shows its board here.', { timeout: 15_000 })
  const row = tab.getByRole('button', { name: /^Pen-test scoping call/ })
  await row.click({ timeout: 10_000 })
  await expect(page).toHaveURL(new RegExp(`/boards/${PARENT_BOARD.id}\\?`))
  const well = tab.getByRole('region', { name: 'Preview of Delivery' })
  await expect(well.getByTestId('preview-pinned')).toContainText(`You clicked Pen-test scoping call · ${first.name}`)
  await expect(row).toHaveClass(/ring-2/)
  await page.keyboard.press('Escape')
  await expect(well).toHaveCount(0)
  await expect(row).toBeFocused()
  // Enter on the row opens it again, still without navigating.
  await page.keyboard.press('Enter')
  await expect(well).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`/boards/${PARENT_BOARD.id}\\?`))
  // Got it is remembered across a reload.
  await tab.getByRole('button', { name: 'Got it' }).click()
  await page.goto(`/boards/${PARENT_BOARD.id}?card=${CARD.id}&tab=children`)
  await expect(page.getByTestId('card-children-tab')).toBeVisible()
  await expect(page.getByTestId('children-click-note')).toHaveCount(0)
})

test('E expands the previews from inside the tab and does not touch the board; board keys stay out of the tab (#2738)', async ({ page }) => {
  await setup(page)
  await page.goto(`/boards/${PARENT_BOARD.id}?card=${CARD.id}&tab=children`)
  const tab = page.getByTestId('card-children-tab')
  const row = tab.getByRole('button', { name: /^Pen-test scoping call/ })
  await row.focus()
  await page.keyboard.press('e')
  await expect(tab.getByRole('region', { name: 'Preview of Delivery' })).toBeVisible()
  await page.keyboard.press('e')
  await expect(tab.getByRole('region', { name: 'Preview of Delivery' })).toHaveCount(0)
  // The board's History shortcut must not fire from the tab.
  await page.keyboard.press('h')
  await expect(page).not.toHaveURL(/view=history/)
  await expect(tab).toBeVisible()
  await tab.getByRole('button', { name: /Expand all previews/ }).click()
  await expect(tab.getByRole('region', { name: 'Preview of Delivery' })).toBeVisible()
})

test('Open board paints from the preview read, revalidates in the background, and a reload fetches normally (#2749)', async ({ page }) => {
  const counts = await setup(page, { delayChildFull: true })
  await page.goto(`/boards/${PARENT_BOARD.id}?card=${CARD.id}&tab=children`)
  const tab = page.getByTestId('card-children-tab')
  await tab.getByRole('button', { name: /^Pen-test scoping call/ }).click({ timeout: 10_000 })
  await expect(tab.getByTestId('preview-pinned')).toBeVisible()
  // Open board seeds the child board only with data the well already holds (#2904). The pinned line renders from the
  // children list alone and `counts.full` counts the request, not its answer, so neither proves the read landed: an
  // O pressed first stashes no seed, the child board waits on the held read, and the parent's sheet stays up. The
  // column list renders only once the well has the board, which is the data the seed hands over.
  await expect(tab.getByRole('list', { name: 'Columns on Delivery' })).toBeVisible()
  expect(counts.full, 'expand reads the child board once').toBe(1)
  await page.keyboard.press('o')
  await expect(page).toHaveURL(/\/boards\/7\?/)
  // The background read is still held: whatever is on screen came from the preview.
  // The parent's card sheet (and its preview well, which also shows 'Firewall review') is gone, and the
  // skeleton never showed: what is painted is the child board itself, from the seed.
  await expect(page.getByTestId('card-children-tab')).toHaveCount(0, { timeout: 10_000 })
  await expect(page.getByTestId('board-skeleton')).toHaveCount(0)
  await expect(page.locator('[data-board-scroll]').getByText('Firewall review').first()).toBeVisible({ timeout: 10_000 })
  // At least the revalidation. The child's socket can open while it is still in flight, and its first-open
  // resync (#1968) then reads once more; which of the two wins depends on how fast the machine is.
  await expect.poll(() => counts.full).toBeGreaterThanOrEqual(2)
  counts.release?.()
  // A reload has no seed: it fetches the board itself and shows it once that read answers.
  const beforeReload = counts.full
  await page.reload()
  await expect.poll(() => counts.full).toBeGreaterThan(beforeReload)
})

test('Open board before the preview has data closes the parent card sheet over the loading child board (#2949)', async ({ page }) => {
  const counts = await setup(page, { holdAllChildFull: true })
  await page.goto(`/boards/${PARENT_BOARD.id}?card=${CARD.id}&tab=children`)
  const tab = page.getByTestId('card-children-tab')
  await tab.getByRole('button', { name: /^Pen-test scoping call/ }).click({ timeout: 10_000 })
  await expect(tab.getByTestId('preview-pinned')).toBeVisible()
  // The preview's read is held: there is no data to seed the child board with.
  await page.keyboard.press('o')
  await expect(page).toHaveURL(/\/boards\/7\?/)
  // The parent's sheet closes at once; only the child board's loading skeleton shows.
  await expect(page.getByTestId('board-skeleton')).toBeVisible()
  await expect(page.getByTestId('card-children-tab')).toHaveCount(0)
  counts.release?.()
})

test('the parent board keeps its scroll and filters across Open board and back, and the return params are stripped (#2740)', async ({ page }) => {
  const counts = await setup(page)
  await page.goto(`/boards/${PARENT_BOARD.id}`)
  await page.addStyleTag({ content: '[data-board-scroll] > * { min-height: 3000px !important; min-width: 3000px !important; }' })
  const scroller = page.locator('[data-board-scroll]')
  // Set the filter the way a person does, so it is saved (a filter that arrived on the URL alone is not).
  const filtersBtn = page.getByRole('button', { name: /^Filters/ })
  await filtersBtn.click()
  await page.getByRole('dialog', { name: 'Filters' }).getByRole('button', { name: /^Search/ }).click()
  await page.getByLabel('Search cards', { exact: true }).fill('Launch')
  await page.keyboard.press('Escape')
  await expect(filtersBtn).toHaveText(/Filters\s*1/)
  await scroller.evaluate((el) => { el.scrollTop = 200; el.scrollLeft = 90 })
  await page.getByText('Launch plan').first().click()
  await page.getByRole('tab', { name: /Children/ }).click()
  const tab = page.getByTestId('card-children-tab')
  await tab.getByRole('button', { name: /^Pen-test scoping call/ }).click({ timeout: 10_000 })
  await expect(tab.getByTestId('preview-pinned')).toBeVisible()
  // Opening the sheet may itself scroll the board (the highlighted card is brought into view): compare against what Open board saw.
  const before = await scroller.evaluate((el) => ({ top: el.scrollTop, left: el.scrollLeft }))
  expect(before.left).toBeGreaterThan(0)
  // O is bound on the well, and the row click focuses it from an effect: wait for that focus, or on a loaded
  // runner the key lands on the row and nothing navigates.
  await expect(page.getByTestId('child-board-preview')).toBeFocused()
  await page.keyboard.press('o')
  // The board reads `card` and `from_parent` once and strips them (BoardView), and since the seeded first paint
  // (#2749) that can happen before a URL poll sees them. Assert what they produce instead: the child board, the
  // card's sheet, and the "‹ parent" link that only `from_parent` renders.
  await expect(page).toHaveURL(/\/boards\/7(\?|$)/)
  await expect(page.getByText('Firewall review').first()).toBeVisible()
  await expect(page.getByTestId('back-to-parent')).toBeVisible()
  // Open board revalidates in the background (#2749); let that read land before using the sheet, so the header
  // is stable when clicked (no `force`). A slow machine adds the socket's first-open resync (#1968), a third read.
  await expect.poll(() => counts.full).toBeGreaterThanOrEqual(2)
  await page.getByTestId('back-to-parent').click()
  await expect(page).toHaveURL(new RegExp(`/boards/${PARENT_BOARD.id}`))
  await expect(page).not.toHaveURL(/restore_scroll|from_scroll|from_parent|focus_child/)
  await expect(filtersBtn).toHaveText(/Filters\s*1/)
  await expect.poll(() => scroller.evaluate((el) => ({ top: el.scrollTop, left: el.scrollLeft }))).toEqual(before)
})
