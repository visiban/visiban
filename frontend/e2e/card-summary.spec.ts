import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

const CARD_TWO = { ...CARD, id: 2, uid: 'card000002b', title: 'Second task', position: 1 }

// The card summary (#2273): Shift+click (or Summary) on a board card opens a read-only
// side sheet; a plain click opens the detail panel (#2358).
async function setup(page: import('@playwright/test').Page, board = BOARD_FULL) {
  await routeAuth(page)
  await routeBoard(page, board)
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/movements\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(comments|attachments|checklist|relations|activity|blocks)\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/timeline\//, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, results: [] }) }),
  )
}

test.describe('card summary', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('opens on Shift+click without resizing the grid, marks the card, and Escape returns focus', async ({ page }) => {
    await setup(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const card = page.locator(`[data-card-id="${CARD.id}"]`)
    await expect(card).toBeVisible({ timeout: 10_000 })
    const scroll = page.locator('[data-board-scroll]')
    const before = await scroll.boundingBox()
    await card.click({ modifiers: ['Shift'] })
    const sheet = page.getByTestId('card-summary')
    await expect(sheet).toBeVisible()
    await expect(page.getByRole('button', { name: 'Open card' })).toBeFocused()
    await expect(card).toHaveAttribute('aria-current', 'true')
    const after = await scroll.boundingBox()
    expect(after?.width).toBe(before?.width)
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(card).toBeFocused()
  })

  test('Open card hands off to the detail sheet', async ({ page }) => {
    await setup(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await page.locator(`[data-card-id="${CARD.id}"]`).click({ modifiers: ['Shift'] })
    await page.getByRole('button', { name: 'Open card' }).click()
    await expect(page.getByTestId('card-summary')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: /./ })).toBeVisible()
  })

  test('Shift+Enter on the focused card opens the peek; Enter opens the detail panel', async ({ page }) => {
    await setup(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const card = page.locator(`[data-card-id="${CARD.id}"]`)
    await expect(card).toBeVisible({ timeout: 10_000 })
    await card.focus()
    await page.keyboard.press('Shift+Enter')
    await expect(page.getByTestId('card-summary')).toBeVisible()
    await page.keyboard.press('Escape')
    await card.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('card-summary')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: /./ })).toBeVisible()
  })

  test('a plain click opens the detail panel; the card menu Summary item opens the editable summary', async ({ page }) => {
    await setup(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const card = page.locator(`[data-card-id="${CARD.id}"]`)
    await expect(card).toBeVisible({ timeout: 10_000 })
    await card.click()
    await expect(page.getByTestId('card-summary')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: /./ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(card.getByRole('button', { name: 'Show summary' })).toHaveCount(0)
    await card.click({ button: 'right' })
    await page.getByRole('menuitem', { name: /Summary/ }).click()
    await expect(page.getByTestId('card-summary')).toBeVisible()
  })

  test('a click on "+ Add card" closes the peek and does not also open the editor', async ({ page }) => {
    await setup(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const card = page.locator(`[data-card-id="${CARD.id}"]`)
    await card.click({ modifiers: ['Shift'] })
    await expect(page.getByTestId('card-summary')).toBeVisible()
    await page.locator('[data-board-cell]').getByRole('button', { name: /^Add card to / }).first().click()
    await expect(page.getByTestId('card-summary')).toHaveCount(0)
    await expect(page.getByPlaceholder(/title/i)).toHaveCount(0)
  })

  test('Open card then Escape closes the detail sheet and returns focus to the board card', async ({ page }) => {
    await setup(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const card = page.locator(`[data-card-id="${CARD.id}"]`)
    await card.click({ modifiers: ['Shift'] })
    await page.getByRole('button', { name: 'Open card' }).click()
    await expect(page.getByTestId('card-summary')).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: /./ })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: /./ })).toHaveCount(0)
    await expect(card).toBeFocused()
  })

  test.describe('at 640px', () => {
    test.use({ viewport: { width: 640, height: 800 } })

    test('is full-screen at exactly 640px', async ({ page }) => {
      await setup(page)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.locator(`[data-card-id="${CARD.id}"]`).click({ modifiers: ['Shift'] })
      const box = await page.getByTestId('card-summary').boundingBox()
      expect(Math.round(box?.width ?? 0)).toBe(640)
    })
  })

  test.describe('at 390px', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

    test('Summary in the More actions menu opens a full-screen peek with 44px targets; Escape closes it', async ({ page }) => {
      await setup(page)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      const card = page.locator(`[data-card-id="${CARD.id}"]`)
      await expect(card).toBeVisible({ timeout: 10_000 })
      await card.focus()
      await page.keyboard.press('Shift+F10')
      await page.getByRole('menuitem', { name: /Summary/ }).click()
      const sheet = page.getByTestId('card-summary')
      await expect(sheet).toBeVisible()
      const box = await sheet.boundingBox()
      expect(Math.round(box?.width ?? 0)).toBe(390)
      const close = await page.getByRole('button', { name: 'Close summary' }).boundingBox()
      expect(close?.height).toBeGreaterThanOrEqual(44)
      const open = await page.getByRole('button', { name: 'Open card' }).boundingBox()
      expect(open?.height).toBeGreaterThanOrEqual(44)
      await page.keyboard.press('Escape')
      await expect(sheet).toHaveCount(0)
    })
  })

  test.describe('touch at 390px', () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

    test('the More actions menu has a 44px Summary item that opens the editable summary (#2892)', async ({ page }) => {
      await setup(page)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      const card = page.locator(`[data-card-id="${CARD.id}"]`)
      await expect(card).toBeVisible({ timeout: 10_000 })
      await card.focus()
      const more = page.getByTestId('card-more-actions')
      await expect(more).toBeVisible()
      const m = await more.boundingBox()
      expect(m?.height).toBeGreaterThanOrEqual(44)
      expect(m?.width).toBeGreaterThanOrEqual(44)
      await more.tap()
      const item = page.getByRole('menuitem', { name: /Summary/ })
      expect((await item.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      await item.tap()
      const sheet = page.getByTestId('card-summary')
      await expect(sheet).toBeVisible()
      await expect(page.getByRole('button', { name: 'Move to…' })).toBeVisible()
      await page.getByRole('button', { name: 'Close summary' }).tap()
      await expect(sheet).toHaveCount(0)
    })
  })
})

test.describe('card face 44px buttons on a touch tablet (#2402)', () => {
  // 1024px is the grid, not PhoneBoard, so only CardItem's own coarse-pointer min-height keeps the buttons in the face.
  test.use({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true })

  const visibleBox = (loc: import('@playwright/test').Locator) => loc.evaluate((el) => {
    let r = el.getBoundingClientRect()
    for (let p = el.parentElement; p; p = p.parentElement) {
      const o = getComputedStyle(p)
      if (o.overflowX === 'visible' && o.overflowY === 'visible') continue
      const c = p.getBoundingClientRect()
      r = new DOMRect(Math.max(r.left, c.left), Math.max(r.top, c.top), Math.max(0, Math.min(r.right, c.right) - Math.max(r.left, c.left)), Math.max(0, Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top)))
    }
    return { w: r.width, h: r.height }
  })

  test('More actions is fully inside the face, and the current card has none', async ({ page }) => {
    await setup(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const card = page.locator(`[data-card-id="${CARD.id}"]`)
    await expect(card).toBeVisible({ timeout: 10_000 })
    const check = async () => {
      await card.focus()
      for (const id of ['card-more-actions']) {
        const v = await visibleBox(page.getByTestId(id))
        expect(v.h, id).toBeGreaterThanOrEqual(43.5)
        expect(v.w, id).toBeGreaterThanOrEqual(43.5)
      }
    }
    await check()
    // The `current` card (border-2, 42px padding box) never shows these buttons: BoardView drops onOpenCardMenu while a
    // peek or detail panel is open, so there is nothing to overhang (asserted so a change to that surfaces here).
    await card.click({ modifiers: ['Shift'] })
    await expect(card).toHaveAttribute('aria-current', 'true')
    await expect(page.getByTestId('card-more-actions')).toHaveCount(0)
  })
})

test.describe('card summary — placement and Dock to edge (#2507)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })

  test('anchors beside the card, docks on toggle, persists across a reload and keeps the mode on a swap', async ({ page }) => {
    await setup(page, { ...BOARD_FULL, cards: [CARD, CARD_TWO] })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const first = page.locator(`[data-card-id="${CARD.id}"]`)
    const second = page.locator(`[data-card-id="${CARD_TWO.id}"]`)
    await expect(first).toBeVisible({ timeout: 10_000 })
    await first.click({ modifiers: ['Shift'] })
    const sheet = page.getByTestId('card-summary')
    await expect(sheet).toHaveAttribute('data-sheet-mode', 'anchored')
    await expect(sheet).toHaveAttribute('data-sheet-side', 'right')
    await page.getByTestId('card-sheet-dock-toggle').click()
    await expect(sheet).toHaveAttribute('data-sheet-mode', 'docked')
    await page.reload()
    await expect(first).toBeVisible({ timeout: 10_000 })
    await first.click({ modifiers: ['Shift'] })
    await expect(sheet).toHaveAttribute('data-sheet-mode', 'docked')
    await second.click({ modifiers: ['Shift'] })
    await expect(sheet).toHaveAttribute('data-sheet-mode', 'docked')
  })
})

test.describe('card summary — editable mode (#2892)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('has no history or time sections and offers Move to… and Open card; Escape returns focus to the card', async ({ page }) => {
    await setup(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const card = page.locator(`[data-card-id="${CARD.id}"]`)
    await expect(card).toBeVisible({ timeout: 10_000 })
    await card.focus()
    await page.keyboard.press('Shift+Enter')
    const sheet = page.getByTestId('card-summary')
    await expect(sheet).toBeVisible()
    await expect(sheet).toHaveAttribute('role', 'dialog')
    await expect(sheet).toHaveAttribute('aria-modal', 'false')
    await expect(sheet.getByText('Time in each column')).toHaveCount(0)
    await expect(sheet.getByRole('button', { name: 'Open card' })).toBeVisible()
    await sheet.getByRole('button', { name: 'Move to…' }).click()
    await expect(page.getByTestId('card-summary-move-form')).toBeVisible()
    // #3463: the anchored list is portaled out of the peek; picking from it must not close the peek.
    await sheet.getByRole('combobox', { name: /, Column$/ }).click()
    await page.getByRole('option', { name: 'Done', exact: true }).click()
    await expect(sheet.getByRole('combobox', { name: 'Done, Column' })).toBeFocused()
    // Escape closes the Move form first, then the summary.
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('card-summary-move-form')).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(card).toBeFocused()
  })
})

test.describe('card summary — read-only mode (#2892)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('opens after the pointer rests as a non-modal dialog with the hint and only an Edit control, and ends on a key', async ({ page }) => {
    await setup(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const card = page.locator(`[data-card-id="${CARD.id}"]`)
    await expect(card).toBeVisible({ timeout: 10_000 })
    await card.hover()
    const tip = page.getByRole('dialog', { name: /^Card summary/ })
    await expect(tip).toBeVisible({ timeout: 3_000 })
    await expect(tip).toHaveAttribute('aria-modal', 'false')
    await expect(tip).toContainText('Shift+Enter to edit · Enter to open')
    // #2920: one control, Edit; focus stays on the board (the summary never takes it on hover).
    await expect(tip.getByRole('button')).toHaveCount(1)
    await expect(tip.getByRole('button', { name: 'Edit' })).toBeVisible()
    await page.keyboard.press('ArrowDown')
    await expect(tip).toHaveCount(0)
  })

  test('Edit switches the read-only summary to the editable one (#2920)', async ({ page }) => {
    await setup(page)
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const card = page.locator(`[data-card-id="${CARD.id}"]`)
    await expect(card).toBeVisible({ timeout: 10_000 })
    await card.hover()
    const tip = page.getByRole('dialog', { name: /^Card summary/ })
    await expect(tip).toBeVisible({ timeout: 3_000 })
    await tip.getByRole('button', { name: 'Edit' }).click()
    await expect(tip).toHaveCount(0)
    const sheet = page.getByTestId('card-summary')
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole('button', { name: 'Move to…' })).toBeVisible()
  })
})
