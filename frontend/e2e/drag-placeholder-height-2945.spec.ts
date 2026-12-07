import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// #2945: the drop placeholder is the picked-up card's height, measured in the page at pickup
// (dnd-kit has not filled active.rect.current.initial when onDragStart runs, so it fell back to 40px).
const OTHER = { ...COLUMN_TODO, id: 3, uid: 'col0000003o', name: 'Other', position: 1 }
const MOVER = {
  ...CARD, id: 11, uid: 'card00011mv', column: COLUMN_TODO.id, position: 0,
  title: 'A deliberately long card title that wraps onto several lines so this card is much taller than the forty pixel fallback height',
}
const RESIDENT = { ...CARD, id: 12, uid: 'card00012rs', title: 'Resident', column: OTHER.id, position: 0 }
const BOARD = { ...BOARD_FULL, columns: [COLUMN_TODO, OTHER], swimlanes: [SWIMLANE], cards: [MOVER, RESIDENT] }

test('the drop placeholder takes the picked-up card height, not the 40px fallback (#2945)', async ({ page }) => {
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const mover = page.locator('[data-card-id="11"]')
  await expect(mover).toBeVisible({ timeout: 10_000 })
  const target = page.locator('[data-board-cell]').filter({ hasText: RESIDENT.title }).first()
  const from = (await mover.boundingBox())!
  const to = (await target.boundingBox())!
  expect(from.height).toBeGreaterThan(60)
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 10, { steps: 3 })
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 })
  const placeholder = page.getByTestId('cell-drop-placeholder')
  await expect(placeholder).toBeVisible()
  const h = (await placeholder.boundingBox())!.height
  expect(Math.abs(h - from.height)).toBeLessThanOrEqual(2)
  await page.keyboard.press('Escape')
  await page.mouse.up()
})
