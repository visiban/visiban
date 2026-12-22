import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #2711 — one "Your view" line under the toolbar names the sort and filters, clears them in one step and
// keeps its place, its Tab stop and focus at phone and desktop widths.
const LABELS = [{ id: 301, uid: 'lbl301xxxxxx', name: 'Release blocker', color: '#2563eb' }]
const BOARD = {
  ...BOARD_FULL,
  labels: LABELS,
  swimlanes: [
    { ...SWIMLANE, id: 1, uid: 'swim000001xx', name: 'Zeta', position: 0 },
    { ...SWIMLANE, id: 2, uid: 'swim000002xx', name: 'Acme', position: 1 },
  ],
} as unknown as typeof BOARD_FULL

async function open(page: Page, width: number, query: string) {
  await page.setViewportSize({ width, height: 844 })
  await routeAuth(page)
  await routeBoard(page, BOARD)
  await page.goto(`/boards/${BOARD.id}${query}`)
  await expect(page.getByTestId('your-view')).toBeVisible({ timeout: 15_000 })
}
const viewParams = (page: Page) => [...new URL(page.url()).searchParams.keys()].filter((k) => /^(lsort|f_|show)/.test(k)).sort()

for (const width of [320, 390, 768, 1280]) {
  test(`sits under the toolbar without widening the page at ${width}px`, async ({ page }) => {
    await open(page, width, '?lsort=name&f_labels=301&show=overdue')
    const line = page.getByTestId('your-view')
    await expect(line).toContainText('Opened from a link:sorted by Name, A to Z · 1 filter · Overdue')
    const row = (await page.getByTestId('board-controls').boundingBox())!
    const box = (await line.boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(row.y + row.height - 1)
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    // The board's own columns scroll sideways; this line never does.
    expect(await page.getByTestId('lane-order-status-host').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const clear = page.getByRole('button', { name: 'Clear sort and filters' })
    const button = (await clear.boundingBox())!
    expect(button.x + button.width).toBeLessThanOrEqual(width)
    const text = (await page.getByTestId('your-view-reasons').boundingBox())!
    if (width < 600) {
      await expect(clear).toHaveText(/Clear$/)
      expect(button.height).toBeGreaterThanOrEqual(43.5)
      expect(button.width).toBeGreaterThanOrEqual(43.5)
      expect(text.height).toBeLessThanOrEqual(34) // two text-xs lines
    } else {
      expect(text.height).toBeLessThanOrEqual(20)
    }
    expect(text.x + text.width).toBeLessThanOrEqual(button.x + 1)
  })
}

for (const width of [390, 1280]) {
  test(`Clear drops everything at once, focus goes to Filters and Undo brings it back at ${width}px`, async ({ page }) => {
    await open(page, width, '?lsort=name&f_labels=301&show=overdue')
    await page.getByRole('button', { name: 'Clear sort and filters' }).focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('your-view')).toHaveCount(0)
    expect(viewParams(page)).toEqual([])
    await expect(page.locator('[data-filters-trigger]').first()).toBeFocused()
    await page.getByRole('button', { name: 'Undo' }).click()
    await expect(page.getByRole('group', { name: 'Your view' })).toContainText('sorted by Name, A to Z · 1 filter · Overdue')
    expect(viewParams(page)).toEqual(['f_labels', 'lsort', 'show'])
  })

  test(`with only a sort, Tab reaches Clear after the toolbar row and focus returns to Lanes at ${width}px`, async ({ page }) => {
    await open(page, width, '?lsort=name')
    const clear = page.getByRole('button', { name: 'Clear sort' })
    const last = page.getByTestId('board-controls').locator('button:visible:not([tabindex="-1"]):not([disabled])').last()
    await last.focus()
    await page.keyboard.press('Tab')
    await expect(clear).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('lanes-menu-trigger')).toBeFocused()
    expect(viewParams(page)).toEqual([])
  })
}

test('the link wording drops at the first change and does not come back on a reload', async ({ page }) => {
  await open(page, 1280, '?lsort=name')
  await expect(page.getByRole('group', { name: 'Opened from a link' })).toBeVisible()
  await expect(page.getByTestId('linked-view-announcement')).toHaveText(/^Opened from a link\. Your view differs/)
  await page.getByRole('button', { name: /^Overdue/ }).click()
  await expect(page.getByRole('group', { name: 'Your view' })).toContainText('Overdue')
  await page.reload()
  await expect(page.getByRole('group', { name: 'Your view' })).toContainText('sorted by Name, A to Z · Overdue')
})
