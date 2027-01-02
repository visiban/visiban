import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// The column header's unmet entry-requirement marker is a button that shows which cards are unmet (#3652).
const AMOUNT = {
  id: 501, uid: 'fld0000501a', name: 'Amount', field_type: 'number', position: 0, field_set: null,
  choices: [], is_required: false,
}
const COMMIT = {
  ...COLUMN_TODO, id: 3, uid: 'col0000003c', name: 'Commit', position: 1, color: '#3B82F6',
  entry_enforcement: 'warn',
  entry_requirements: [
    { uid: 'req000000001', field_uid: AMOUNT.uid, field_set_uid: null, operator: 'gt', operand: '50000', position: 0 },
  ],
}
const OTHER = { ...CARD, id: 11, uid: 'card00011ot', title: 'Other card', column: COLUMN_TODO.id, position: 0 }
const UNMET = { ...CARD, id: 12, uid: 'card00012un', title: 'Unmet deal', column: COMMIT.id, position: 0 }
const MET = {
  ...CARD, id: 13, uid: 'card00013mt', title: 'Met deal', column: COMMIT.id, position: 1,
  custom_field_values: [{ id: 1, field_definition: AMOUNT.id, value: '90000' }],
}
const BOARD = {
  ...BOARD_FULL,
  columns: [COLUMN_TODO, COMMIT],
  swimlanes: [SWIMLANE],
  cards: [OTHER, UNMET, MET],
  custom_field_definitions: [AMOUNT],
  custom_field_sets: [],
}
const NAME = "1 card in Commit doesn't meet entry requirements. Show it"

test.describe('column unmet entry filter (#3652)', () => {
  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  })

  test('the header marker shows only the unmet card, and Escape restores the board', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(MET.title, { exact: true }).first()).toBeVisible({ timeout: 10_000 })
    await page.getByRole('button', { name: NAME }).click()
    await expect(page.getByTestId('column-entry-chip')).toContainText('Unmet entry in Commit')
    const cards = page.locator('[data-board-cell] [data-card-id]')
    await expect(cards).toHaveCount(1)
    await expect(cards.first()).toContainText(UNMET.title)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('column-entry-chip')).toHaveCount(0)
    await expect(cards).toHaveCount(3)
  })

  test.describe('touch', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 1024, height: 768 } })
    test('the marker has a 44px target that nothing covers or clips', async ({ page }) => {
      await page.goto(`/boards/${BOARD_FULL.id}`)
      const marker = page.getByRole('button', { name: NAME })
      await expect(marker).toBeVisible({ timeout: 10_000 })
      await marker.scrollIntoViewIfNeeded()
      // The button box is the target (#3659), around the 16px mark.
      const box = (await marker.boundingBox())!
      expect(box.width).toBeCloseTo(44, 0)
      expect(box.height).toBeCloseTo(44, 0)
      expect((await marker.locator('> span').boundingBox())!.width).toBeCloseTo(16, 0)
      // Measured by what a touch lands on, too: 44px wide and tall.
      const size = await marker.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const cx = r.x + r.width / 2
        const cy = r.y + r.height / 2
        const hit = (x: number, y: number) => el.contains(document.elementFromPoint(x, y))
        const run = (dx: number, dy: number) => {
          let n = 0
          while (n < 80 && hit(cx + dx * (n + 1), cy + dy * (n + 1))) n++
          return n
        }
        return { width: run(-1, 0) + run(1, 0) + 1, height: run(0, -1) + run(0, 1) + 1 }
      })
      expect(size.width).toBeGreaterThanOrEqual(44)
      expect(size.height).toBeGreaterThanOrEqual(44)
      // "+" keeps its own 44px box, its left edge included.
      const plus = page.getByRole('button', { name: 'Add card to Commit', exact: true })
      const plusBox = (await plus.boundingBox())!
      expect(plusBox.width).toBeGreaterThanOrEqual(44)
      expect(await plus.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.x + 1, r.y + r.height / 2))
      })).toBe(true)
    })
  })

  test.describe('phone', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } })
    test('"1 unmet" opens the same filter', async ({ page }) => {
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await page.getByRole('tab', { name: /Commit/ }).click()
      const button = page.getByRole('button', { name: NAME })
      await expect(button).toHaveText('1 unmet')
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await button.click()
      await expect(page.getByText(UNMET.title).first()).toBeVisible()
      await expect(page.getByText(MET.title, { exact: true })).toHaveCount(0)
    })
  })
})
