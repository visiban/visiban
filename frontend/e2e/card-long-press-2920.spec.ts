import { test, expect, devices, type Page, type CDPSession } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// Touch long-press opens the read-only summary (#2920). Real Chromium touch input through CDP (like
// touch-drag.spec.ts), because each 500 ms hold also starts dnd-kit's 250 ms touch drag: the card dims, the
// overlay appears, and the release ends the drag on the same spot. None of that exists in jsdom.
// Emulation only; the real-device pass is tracked in #2104.
const { defaultBrowserType: _ignored, ...galaxyTab } = devices['Galaxy Tab S4']
test.use({ ...galaxyTab })

const touch = (cdp: CDPSession, type: 'touchStart' | 'touchEnd', p?: { x: number; y: number }) =>
  cdp.send('Input.dispatchTouchEvent', { type, touchPoints: p ? [p] : [] })

async function setup(page: Page, cardId: number = CARD.id) {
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
  const card = page.locator(`[data-card-id="${cardId}"]`)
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

  test('a hold whose drop target resolves to another cell sends no move (the slop ignores the target)', async ({ page }) => {
    // Card drops pick their cell by closestCenter from the card's center, so a release that never moved can resolve to a
    // cell whose center is nearer than its own: the top card of a tall lane's cell sits closer to the lane above's
    // cell than to its own cell's center. Two lanes, the lower one tall (Done holds 10 cards). Before the fix this
    // long-press opened the summary AND moved the card into the lane above (fix-diff re-check BLOCKER).
    const LANE2 = { ...SWIMLANE, id: 2, uid: 'swim000002h', name: 'Second lane', position: 1 }
    const top = { ...CARD, id: 50, uid: 'card00050zz', title: 'Top of tall lane', swimlane: LANE2.id, position: 0 }
    const below = { ...CARD, id: 51, uid: 'card00051zz', title: 'Below it', swimlane: LANE2.id, position: 1 }
    const done = Array.from({ length: 10 }, (_, i) => ({
      ...CARD, id: 60 + i, uid: `card000${60 + i}zz`, title: `Done ${i}`, column: COLUMN_DONE.id, swimlane: LANE2.id, position: i,
    }))
    await routeBoard(page, { ...BOARD_FULL, swimlanes: [SWIMLANE, LANE2], cards: [CARD, top, below, ...done] })
    const { moves, cdp, at } = await setup(page, top.id)
    expect(top.column).toBe(COLUMN_TODO.id)
    await touch(cdp, 'touchStart', at)
    await page.waitForTimeout(600)
    await touch(cdp, 'touchEnd')
    await expect(page.getByRole('dialog', { name: /^Card summary: Top of tall lane/ })).toBeVisible()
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

  // #3328: a Compact card under 165 px on touch hides the ⋯, so tap and hold are the routes to its actions. The card
  // root is now a size container; the fixed summary must still open fully on screen.
  test.describe('a 148 px Compact card on touch (#3328)', () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('user:prefs:card-layout', 'compact'))
    })
    const narrow = async (page: Page) => {
      const s = await setup(page)
      await s.card.evaluate((el) => { el.style.width = '148px'; el.style.minWidth = '148px'; el.style.maxWidth = '148px' })
      const box = await s.card.boundingBox()
      return { ...s, at: { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 } }
    }
    test('a tap opens the detail', async ({ page }) => {
      const { cdp, at, card } = await narrow(page)
      await expect(card.getByTestId('card-more-actions')).toBeHidden()
      await touch(cdp, 'touchStart', at)
      await page.waitForTimeout(60)
      await touch(cdp, 'touchEnd')
      await expect(page.getByRole('dialog', { name: /./ })).toBeVisible()
      await expect(page.getByRole('dialog', { name: /^Card summary:/ })).toHaveCount(0)
    })
    test('a 600 ms hold opens the summary fully on screen', async ({ page }) => {
      const { cdp, at } = await narrow(page)
      await touch(cdp, 'touchStart', at)
      await page.waitForTimeout(600)
      await touch(cdp, 'touchEnd')
      const summary = page.getByRole('dialog', { name: /^Card summary:/ })
      await expect(summary).toBeVisible()
      const box = (await summary.boundingBox())!
      const vp = page.viewportSize()!
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(vp.width)
      expect(box.y + box.height).toBeLessThanOrEqual(vp.height)
    })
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

// Below 600 px (the board phone scope, #3253) the phone layout passes `peekSuppressed` to every card (PhoneBoard) and BoardView gives the grid no drag
// sensors, so a long press is not a summary gesture: the release opens the card, the same as a tap, without waiting for
// a click (#2104). The phone path to the read-only summary is Summary in the card's actions menu.
const { defaultBrowserType: _ignoredPhone, ...pixel5 } = devices['Pixel 5']
test.describe('touch long-press on a phone (#2920)', () => {
  test.use({ ...pixel5 })
  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
  })

  test('a 600 ms hold opens the card detail sheet like a tap: no summary, no move', async ({ page }) => {
    const { moves, cdp, at } = await setup(page)
    await touch(cdp, 'touchStart', at)
    await page.waitForTimeout(600)
    await touch(cdp, 'touchEnd')
    await expect(page.getByTestId('card-detail-dialog')).toBeVisible()
    await expect(page.getByRole('dialog', { name: /^Card summary:/ })).toHaveCount(0)
    expect(moves).toHaveLength(0)
  })
})

test.describe('touch hold then lift on a phone with no usable click (#2104)', () => {
  test.use({ ...pixel5 })
  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page)
  })

  // Real iOS Safari and Android Chrome likely send no click after a long hold (not reproduced on a device).
  test('a 600 ms hold opens the card detail sheet when every click is swallowed', async ({ page }) => {
    const { moves, cdp, at } = await setup(page)
    await page.evaluate(() => window.addEventListener('click', (e) => e.stopImmediatePropagation(), true))
    await touch(cdp, 'touchStart', at)
    await page.waitForTimeout(600)
    await touch(cdp, 'touchEnd')
    await expect(page.getByTestId('card-detail-dialog')).toBeVisible()
    expect(moves).toHaveLength(0)
  })

  // The sheet is under the finger once it opens: a late click from the same touch must not press anything in it.
  test('the release sends no late click or mouse press into the opened sheet', async ({ page }) => {
    const { cdp, at } = await setup(page)
    await page.evaluate(() => {
      const seen: string[] = []
      ;(window as unknown as { seen2104: string[] }).seen2104 = seen
      for (const type of ['mousedown', 'click']) window.addEventListener(type, () => seen.push(type), true)
    })
    await touch(cdp, 'touchStart', at)
    await page.waitForTimeout(600)
    await touch(cdp, 'touchEnd')
    await expect(page.getByTestId('card-detail-dialog')).toBeVisible()
    await page.waitForTimeout(500)
    expect(await page.evaluate(() => (window as unknown as { seen2104: string[] }).seen2104)).toEqual([])
    await expect(page.getByTestId('card-detail-dialog')).toBeVisible()
  })
})
