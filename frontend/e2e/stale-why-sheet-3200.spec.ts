import { test, expect } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #3200: "Why is this stale?" from the card menu opens a dialog for that card (a bottom sheet at
// 390px), with the admin text and a Change link for the fixture's admin; it no longer just opens the card.
const STALE = {
  ...CARD,
  id: 3,
  uid: 'card000003c',
  title: 'Aging task',
  position: 2,
  is_stale: true,
  column_entered_at: new Date(Date.now() - 10 * 86_400_000).toISOString(),
  last_moved_at: new Date(Date.now() - 10 * 86_400_000).toISOString(),
}

test.describe('Why is this stale? sheet at 390', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('opens a bottom sheet with the card\'s exact age and the shared wording', async ({ page }) => {
    await routeAuth(page)
    const board = { ...BOARD_FULL, cards: [STALE] }
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(board) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 1, results: [STALE] }) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
    await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
      ws.send(JSON.stringify({ event: 'connected', data: {} }))
    })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const face = page.locator(`[data-card-id="${STALE.id}"]`)
    await expect(face).toBeVisible({ timeout: 10_000 })
    await face.focus()
    await page.keyboard.press('Shift+F10')
    await page.getByRole('menuitem', { name: 'Why is this stale?' }).click()
    const dialog = page.getByRole('dialog', { name: 'Why is this stale?' })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('stale-why-dialog')).toContainText(/^10(\.\d)? days in .+, stale after 7 days \((set on this column|board default)\)/)
    await expect(dialog.getByRole('button', { name: 'Change' })).toBeVisible()
    // Docked to the bottom edge, full width: a sheet, not a centered panel.
    const box = await dialog.boundingBox()
    expect(box!.width).toBeGreaterThan(380)
    expect(box!.y + box!.height).toBeGreaterThan(830)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  })
})
