import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #3131 — in Compact layout the cell is a two-track grid; the sub-column well must take both tracks, and
// each sub-column (one column wide) keeps two cards across like any other Compact cell.
test('compact sub-column well spans the cell and keeps cards two across', async ({ page }) => {
  const column = { ...BOARD_FULL.columns[0], sub_columns: [{ id: 1, uid: 'sub000001', name: 'Doing', position: 0 }, { id: 2, uid: 'sub000002', name: 'Ready', position: 1 }] }
  const cards = [CARD, { ...CARD, id: 31, uid: 'card000031c', title: 'Second card', position: 1 }]
  await page.addInitScript(() => localStorage.setItem('user:prefs:card-layout', 'compact'))
  await routeAuth(page)
  await routeBoard(page, { ...BOARD_FULL, columns: [column, ...BOARD_FULL.columns.slice(1)], cards } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)

  const well = page.getByTestId('cell-sub-columns').first()
  await expect(well.locator('[data-card-id]')).toHaveCount(2, { timeout: 10_000 })
  const wellBox = (await well.boundingBox())!
  const rowBox = (await well.locator('..').boundingBox())!
  expect(wellBox.width).toBeCloseTo(rowBox.width, 0)
  const [first, second] = await Promise.all([0, 1].map((i) => well.locator('[data-card-id]').nth(i).boundingBox()))
  expect(second!.y).toBeCloseTo(first!.y, 0)
  expect(second!.x).toBeGreaterThan(first!.x)
})
