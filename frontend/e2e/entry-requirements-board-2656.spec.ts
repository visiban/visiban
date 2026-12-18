import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// Entry requirements on the board (#2656): a card that fails its column's requirement says so on its
// face, the Entry requirements filter narrows the board to it, and a drag toward a Block column
// shows the verdict before the drop.
const AMOUNT = {
  id: 501, uid: 'fld0000501a', name: 'Amount', field_type: 'number', position: 0, field_set: null,
  choices: [], is_required: false,
}
const REVIEW = {
  ...COLUMN_TODO, id: 3, uid: 'col0000003r', name: 'Review', position: 1, color: '#3B82F6',
  entry_enforcement: 'block',
  entry_requirements: [
    { uid: 'req000000001', field_uid: AMOUNT.uid, field_set_uid: null, operator: 'gt', operand: '50000', position: 0 },
  ],
}
const MOVER = { ...CARD, id: 11, uid: 'card00011mv', title: 'Mover card', column: COLUMN_TODO.id, position: 0 }
const UNMET = { ...CARD, id: 12, uid: 'card00012un', title: 'Unmet deal', column: REVIEW.id, position: 0 }
const MET = {
  ...CARD, id: 13, uid: 'card00013mt', title: 'Met deal', column: REVIEW.id, position: 1,
  custom_field_values: [{ id: 1, field_definition: AMOUNT.id, value: '90000' }],
}
const BOARD = {
  ...BOARD_FULL,
  columns: [COLUMN_TODO, REVIEW],
  swimlanes: [SWIMLANE],
  cards: [MOVER, UNMET, MET],
  custom_field_definitions: [AMOUNT],
  custom_field_sets: [],
}

test.describe('entry requirements on the board (#2656)', () => {
  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  })

  test('the Unmet filter keeps only the card that fails its column', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(UNMET.title).first()).toBeVisible({ timeout: 10_000 })

    // Only the card that fails carries the face line.
    await expect(page.getByTestId('card-entry-unmet')).toHaveCount(1)
    await expect(page.getByTestId('card-entry-unmet')).toHaveText('1 requirement unmet')

    // The Entry requirements filter keeps only that card.
    const trigger = page.getByRole('button', { name: /^Filters/ })
    await trigger.focus()
    await page.keyboard.press('Enter')
    const panel = page.getByRole('dialog', { name: 'Filters' })
    await expect(panel).toBeVisible()
    // Entry requirements sits behind Advanced (#3199).
    await panel.getByRole('button', { name: /^Advanced/ }).click()
    await panel.getByRole('button', { name: /Entry requirements/ }).click()
    await panel.getByRole('radio', { name: /Unmet entry requirements/ }).check()
    // Escape closes the open inline editor first (#2694); a second one closes the panel.
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    const cardEls = page.locator('[data-tour-step="card"]')
    await expect(cardEls).toHaveCount(1)
    await expect(cardEls.first()).toContainText(UNMET.title)
  })

  test('a drag toward the Block column shows the verdict before the drop', async ({ page }) => {
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(UNMET.title).first()).toBeVisible({ timeout: 10_000 })

    // Drag the mover over the Block column.
    const mover = page.locator('[data-tour-step="card"]').filter({ hasText: MOVER.title }).first()
    const target = page.locator('[data-board-cell]').filter({ hasText: UNMET.title }).first()
    const from = (await mover.boundingBox())!
    const to = (await target.boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 10, { steps: 3 })
    // #2930: from pickup, before any hover, the Block column's cell is already marked.
    const ahead = page.locator('[data-testid="cell-drop-blocked"][data-forecast="ahead"]')
    await expect(ahead.first()).toHaveText(/^\s*Will refuse unless overridden: needs Amount/)
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 })

    // #3174: the hovered cell's pill uses the verdict wording and names the one unmet field; its tooltip
    // names the column (other refusing cells keep their short ambient chip).
    const hovered = page.locator('[data-testid="cell-drop-blocked"]:not([data-forecast])')
    await expect(hovered).toHaveText(/^\s*Will refuse unless overridden: needs Amount/)
    await expect(hovered).toHaveAttribute('title', 'Will refuse unless overridden: needs Amount · Review')
    await expect(page.getByRole('status').filter({ hasText: /Over column 'Review'/ })).toContainText('entry requirement')
    // Cancel the drag with Escape before releasing, so no move request is sent.
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2, { steps: 10 })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    // #2930: Escape clears every mark.
    await expect(page.getByTestId('cell-drop-blocked')).toHaveCount(0)
  })
})
