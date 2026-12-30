import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_DENSE, BOARD_FULL, CARD, CARD_BUSY } from './fixtures/board'

// The bulk toolbar is `fixed` and centered with left-1/2, so without an
// explicit width its shrink-to-fit box is capped near half the viewport (#2071,
// same defect class as the toast fix in #1439). Its menus open upward from
// mid-row triggers once the bar wraps, so they must stay inside the viewport too.
// #2134: on a coarse pointer every button and menu item is at least 44px, and
// below 640px the close button sits in the bar's top-right corner.
for (const coarse of [false, true]) {
for (const width of [320, 375, 1024]) {
test.describe(`${width}px, ${coarse ? 'coarse' : 'fine'} pointer`, () => {
  if (coarse) test.use({ hasTouch: true, isMobile: true })
  test(`bulk toolbar fits inside a ${width}px viewport with a gutter, unsqueezed`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 })
    await routeAuth(page)
    await routeBoard(page, BOARD_DENSE as unknown as typeof BOARD_FULL)
    await page.goto(`/boards/${BOARD_DENSE.id}`)
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(coarse)
    for (const id of [CARD.id, CARD_BUSY.id]) {
      const face = page.locator(`[data-card-id="${id}"]`)
      await expect(face).toBeVisible({ timeout: 10_000 })
      const checkbox = face.getByRole('checkbox')
      // Only the first card can be clicked for real at 375: once it is selected the fixed bulk
      // toolbar sits over the bottom of a 640px-tall viewport, and the second card (pushed down
      // by the wrapped toolbar rows) is under it. This spec measures the bar, not the hover.
      if (!coarse && width >= 375 && id === CARD.id) {
        await face.hover()
        await checkbox.click()
      } else {
        // Verified at 320 only: the sticky swimlane label is 220px wide, so the
        // card column starts at x=244 and a real hover or click scrolls the
        // card under the label, which then intercepts the pointer. At 375 the
        // real click works. Toggle the checkbox directly here.
        await checkbox.dispatchEvent('click')
      }
    }
    const bar = page.getByText('2 selected').locator('xpath=..')
    await expect(bar).toBeVisible()
    const box = (await bar.boundingBox())!
    console.log(`bulk toolbar @${width} ${coarse ? 'coarse' : 'fine'}: x=${box.x} w=${box.width} h=${box.height}`)
    if (width < 640) {
      // Not squeezed: it takes the full width between the gutters (w-max
      // capped by max-w). Without w-max it shrink-fits into half the viewport.
      expect(box.width).toBeGreaterThanOrEqual(width - 33)
    } else {
      // Wide screens keep one row; before the fix the bar was 512px wide with
      // its labels broken onto two lines (66px tall) at 1024.
      expect(box.height).toBeLessThanOrEqual(coarse ? 68 : 52)
    }
    expect(box.x).toBeGreaterThanOrEqual(15)
    expect(box.x + box.width).toBeLessThanOrEqual(width - 15)
    // Every control stays inside the bar's box (nothing overflows its edge).
    for (const btn of await bar.getByRole('button').all()) {
      const b = (await btn.boundingBox())!
      expect(b.x).toBeGreaterThanOrEqual(box.x - 1)
      expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1)
    }
    const close = (await bar.getByRole('button', { name: 'Deselect all (Esc)' }).boundingBox())!
    const others = []
    for (const name of ['Move to...', 'Assign to...', 'Priority...', 'Archive', 'Delete']) {
      others.push((await bar.getByRole('button', { name }).boundingBox())!)
    }
    if (width < 640) {
      // Top-right corner, level with the first row, covering no other control.
      expect(box.x + box.width - (close.x + close.width)).toBeLessThanOrEqual(6)
      expect(close.y - box.y).toBeLessThanOrEqual(12)
      for (const b of others) {
        const overlaps = b.x < close.x + close.width && b.x + b.width > close.x
          && b.y < close.y + close.height && b.y + b.height > close.y
        expect(overlaps).toBe(false)
      }
    } else {
      // One row: the close button stays last, after Delete.
      expect(close.x).toBeGreaterThan(others[4].x + others[4].width)
    }
    if (coarse) {
      expect(close.width).toBeGreaterThanOrEqual(44)
      for (const b of [close, ...others]) expect(b.height).toBeGreaterThanOrEqual(44)
    }
    await page.screenshot({ path: test.info().outputPath('bulk-toolbar.png') })
    // Each upward menu opens fully inside the viewport, gutter included, even
    // though its trigger sits mid-row after the bar wraps.
    for (const name of ['Move to...', 'Assign to...', 'Priority...']) {
      await bar.getByRole('button', { name }).click()
      const menu = (await bar.getByRole('menu').boundingBox())!
      console.log(`${name} menu @${width}: x=${menu.x} right=${menu.x + menu.width}`)
      expect(menu.x, `${name} menu left`).toBeGreaterThanOrEqual(15)
      expect(menu.x + menu.width, `${name} menu right`).toBeLessThanOrEqual(width - 15)
      expect(menu.y, `${name} menu top`).toBeGreaterThanOrEqual(0)
      if (coarse) {
        for (const item of await bar.getByRole('menuitem').all()) {
          expect((await item.boundingBox())!.height, `${name} item`).toBeGreaterThanOrEqual(44)
        }
      }
      await page.keyboard.press('Escape')
      await expect(bar.getByRole('menu')).toHaveCount(0)
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})
}
}

// #2173: when every selected card is one the user may not edit, the toolbar
// says why instead of failing after the click. The button stays focusable
// (aria-disabled, not disabled) and activating it writes the cause into the
// status slot.
test('a refused edit names its cause in the toolbar and keeps focus on the button (#2173)', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 640 })
  await routeAuth(page)
  const others = { ...BOARD_DENSE.cards[0].created_by, id: 987654, username: 'someone-else', display_name: 'Someone Else' }
  const board = {
    ...BOARD_DENSE,
    current_user_role: 'member' as const,
    cards: BOARD_DENSE.cards.map((c) => ({ ...c, created_by: others })),
  }
  await routeBoard(page, board as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_DENSE.id}`)
  for (const id of [CARD.id, CARD_BUSY.id]) {
    const face = page.locator(`[data-card-id="${id}"]`)
    await expect(face).toBeVisible({ timeout: 10_000 })
    await face.hover()
    await face.getByRole('checkbox').click()
  }
  const bar = page.getByText('2 selected').locator('xpath=..')
  const assign = bar.getByRole('button', { name: 'Assign to...' })
  await expect(assign).toHaveAttribute('aria-disabled', 'true')
  await assign.focus()
  await page.keyboard.press('Enter')
  await expect(assign).toBeFocused()
  await expect(bar.getByRole('menu')).toHaveCount(0)
  await expect(bar.getByRole('status')).toContainText('2 of 2 cards could not be assigned — you can only assign cards you created.')
})

// #3262: the refusal ends with the next step, so the toolbar must show all of it, not clamp it away.
for (const width of [320, 1024]) {
  test(`a bulk move refused by a limit shows its whole message at ${width}px (#3262)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 640 })
    await routeAuth(page)
    await routeBoard(page, BOARD_DENSE as unknown as typeof BOARD_FULL)
    const column = 'Waiting on security questionnaire and procurement review'
    await page.route('**/api/v1/boards/*/cards/*/move/', (route) => route.fulfill({
      status: 409, contentType: 'application/json',
      body: JSON.stringify({ code: 'wip_limit_exceeded', column_name: column, current_count: 3, wip_limit: 3 }),
    }))
    await page.goto(`/boards/${BOARD_DENSE.id}`)
    for (const id of [CARD.id, CARD_BUSY.id]) {
      const face = page.locator(`[data-card-id="${id}"]`)
      await expect(face).toBeVisible({ timeout: 10_000 })
      // As above: at 320 the sticky lane label covers the card, so toggle the checkbox directly.
      await face.getByRole('checkbox').dispatchEvent('click')
    }
    const bar = page.getByText('2 selected').locator('xpath=..')
    await bar.getByRole('button', { name: 'Move to...' }).click()
    await bar.getByRole('menuitem').first().click()
    const message = bar.getByRole('status').locator('span')
    await expect(message).toContainText('raise the limit')
    expect(await message.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    const box = (await bar.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
  })
}
