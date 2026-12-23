import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, USER } from './fixtures/board'

// #3384. The app shell hides overflow, so page-level scrollWidth checks cannot
// fail here: these measure the panel, table and drawer boxes themselves.

const ROWS = [1, 2].map((id) => ({
  id, card_uid: 'card-uid-1', card_title: 'Northwind Traders renewal: security questionnaire and data processing addendum', movement_type: 'move',
  from_column: 1, from_column_name: 'Waiting on the customer to sign', from_column_uid: 'c1', to_column: 2, to_column_name: 'Ready for implementation review', to_column_uid: 'c2',
  from_swimlane: 1, from_swimlane_name: 'Northwind Traders renewal', from_swimlane_uid: 's1', to_swimlane: 1, to_swimlane_name: 'Northwind Traders renewal', to_swimlane_uid: 's1',
  moved_by: USER, moved_at: '2026-01-02T15:30:00Z', notes: `Signed by legal on ${CARD.title}`,
}))

for (const width of [390, 320, 768]) {
  test(`history detail and activity drawer at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 })
    await routeAuth(page)
    await routeBoard(page)
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/movements/**`, (route) => route.fulfill({ json: { count: 2, offset: 0, page_size: 50, results: ROWS } }))
    await page.goto(`/boards/${BOARD_FULL.id}?view=history`)
    const row = page.getByTestId('history-row').first()
    await row.click()

    if (width < 640) {
      const sheet = page.getByRole('dialog', { name: 'Movement detail' })
      const box = (await sheet.boundingBox())!
      expect(box.x).toBe(0)
      expect(box.width).toBe(width)
      await sheet.getByRole('button', { name: 'Close panel' }).click()
      await expect(row).toBeFocused()
    } else {
      const panel = (await page.getByRole('complementary', { name: 'Movement detail' }).boundingBox())!
      expect(panel.x + panel.width).toBeLessThanOrEqual(width)
      // The table's scroller ends where the panel begins and keeps a usable width; a table
      // wider than that (long names) scrolls sideways inside it.
      const scroller = page.getByRole('table', { name: 'Movement history' }).locator('..')
      const list = (await scroller.boundingBox())!
      expect(list.x + list.width).toBeLessThanOrEqual(panel.x + 1)
      expect(list.width).toBeGreaterThan(400)
      expect(await scroller.evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto')
      await page.getByRole('button', { name: 'Close panel' }).click()
    }

    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CARD.title).first()).toBeVisible()
    await page.keyboard.press('Control+\\')
    const drawer = page.getByRole('dialog', { name: 'Activity' })
    await expect(drawer).toBeVisible()
    const box = (await drawer.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    // Whatever shows beside the drawer is the scrim, not a live board control.
    if (box.x > 8) {
      expect(await page.evaluate(() => document.elementFromPoint(4, 300)?.getAttribute('data-testid'))).toBe('activity-scrim')
    }
    for (let i = 0; i < 12; i++) await page.keyboard.press('Tab')
    expect(await drawer.evaluate((el) => el.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
  })
}
