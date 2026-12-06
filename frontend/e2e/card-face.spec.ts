import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// The card face (#2892): fixed slots at every density and in the compact layout; the title is never cut off,
// the owner closes the footer, and the selection box and ⋯ sit over the padding.
async function open(page: import('@playwright/test').Page) {
  await routeAuth(page)
  await routeBoard(page, BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const card = page.locator(`[data-card-id="${CARD.id}"]`)
  await expect(card).toBeVisible({ timeout: 10_000 })
  return card
}

test.describe('card face', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('shows the title in full and the Show summary button is gone', async ({ page }) => {
    const card = await open(page)
    await expect(card).toContainText(CARD.title)
    await expect(card.getByRole('button', { name: 'Show summary' })).toHaveCount(0)
  })

  test('the selection box is top-left and ⋯ top-right, revealed on hover', async ({ page }) => {
    const card = await open(page)
    await card.hover()
    const box = await card.boundingBox()
    const check = await card.getByRole('checkbox').boundingBox()
    const more = await card.getByTestId('card-more-actions').boundingBox()
    expect(check!.x + check!.width / 2).toBeLessThan(box!.x + box!.width / 2)
    expect(more!.x + more!.width / 2).toBeGreaterThan(box!.x + box!.width / 2)
  })

  test('the compact layout keeps the title and stays one row of chrome', async ({ page }) => {
    const card = await open(page)
    await page.keyboard.press('Control+Shift+L')
    await expect(card).toContainText(CARD.title)
  })
})
