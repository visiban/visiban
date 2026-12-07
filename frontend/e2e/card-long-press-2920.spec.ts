import { test, expect, devices, type Page, type CDPSession } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, SWIMLANE } from './fixtures/board'

// Touch long-press opens the read-only summary (#2920). Real Chromium touch input through CDP (like
// touch-drag.spec.ts), because each 500 ms hold also starts dnd-kit's 250 ms touch drag: the card dims, the
// overlay appears, and the release ends the drag on the same spot. None of that exists in jsdom.
// Emulation only; the real-device pass is tracked in #2104.
const { defaultBrowserType: _ignored, ...galaxyTab } = devices['Galaxy Tab S4']
test.use({ ...galaxyTab })

const touch = (cdp: CDPSession, type: 'touchStart' | 'touchEnd', p?: { x: number; y: number }) =>
  cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] })

async function setup(page: Page) {
  const moves: unknown[] = []
  // Any card's move: a long-press must send none, whichever card it lands on.
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/*/move/`, async (route) => {
    moves.push(JSON.parse(route.request().postData() ?? '{}'))
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ card: { ...CARD, column: COLUMN_DONE.id, swimlane: SWIMLANE.id, position: 0 } }),
    })
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const card = page.locator(`[data-card-id="${CARD.id}"]`)
  await expect(card).toBeVisible({ timeout: 10_000 })
  const box = await card.boundingBox()
  if (!box) throw new Error('no card box')
  // The face center: clear of the select checkbox and the More actions button.
  return { moves, card, cdp: await page.context().newCDPSession(page), at: { x: box.x + box.width / 2, y: box.y + box.height / 2 } }
}

test.describe('touch long-press opens the read-only summary (#2920)', () => {
  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
  })

  test('a 600 ms hold opens the summary: no detail sheet, no move, card not left dimmed', async ({ page }) => {
    const { moves, card, cdp, at } = await setup(page)
    await touch(cdp, 'touchStart', at)
    await page.waitForTimeout(600)
    await touch(cdp, 'touchEnd')
    const summary = page.getByRole('dialog', { name: /^Card summary:/ })
    await expect(summary).toBeVisible()
    await expect(summary.getByTestId('card-peek-edit')).toBeVisible()
    // The card detail sheet is the other dialog; the summary is the only one.
    await expect(page.getByRole('dialog')).toHaveCount(1)
    // The aborted drag settled: the card is at full opacity again.
    await expect.poll(() => card.evaluate((el) => getComputedStyle(el).opacity)).toBe('1')
    await page.waitForTimeout(500)
    expect(moves).toHaveLength(0)
  })

  test('a hold on a card that is not last in its cell sends no move (it is not reordered to the end)', async ({ page }) => {
    // A drop into the card's own cell commits at the end of the cell, so with a card after this one the held drag a
    // long-press starts used to reorder it (round-2 completeness finding). BOARD_FULL has one card per cell.
    const SECOND = { ...CARD, id: CARD.id + 900, uid: 'card00901zz', title: 'Second task', position: CARD.position + 1 }
    await routeBoard(page, { ...BOARD_FULL, cards: [CARD, SECOND] })
    const { moves, cdp, at } = await setup(page)
    await expect(page.locator(`[data-card-id="${SECOND.id}"]`)).toBeVisible()
    await touch(cdp, 'touchStart', at)
    await page.waitForTimeout(600)
    await touch(cdp, 'touchEnd')
    await expect(page.getByRole('dialog', { name: /^Card summary: First task/ })).toBeVisible()
    await page.waitForTimeout(500)
    expect(moves).toHaveLength(0)
  })

  test('a short tap still opens the detail sheet', async ({ page }) => {
    const { moves, cdp, at } = await setup(page)
    await touch(cdp, 'touchStart', at)
    await page.waitForTimeout(60)
    await touch(cdp, 'touchEnd')
    await expect(page.getByRole('dialog', { name: /./ })).toBeVisible()
    await expect(page.getByRole('dialog', { name: /^Card summary:/ })).toHaveCount(0)
    expect(moves).toHaveLength(0)
  })

  test('Edit in the long-press summary is a 44px target', async ({ page }) => {
    const { cdp, at } = await setup(page)
    await touch(cdp, 'touchStart', at)
    await page.waitForTimeout(600)
    await touch(cdp, 'touchEnd')
    // Poll: the summary scales in, so the first box is mid-animation.
    const edit = page.getByTestId('card-peek-edit')
    await expect.poll(async () => (await edit.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(43.5)
    await expect.poll(async () => (await edit.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(43.5)
  })
})
