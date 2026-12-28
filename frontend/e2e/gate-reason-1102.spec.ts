import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #1102: the optional reason for moving a card back a sub-column, in the card's Move popover. It never blocks the move.
const SUBS = [{ id: 1, uid: 'sub000001', name: 'Doing', position: 0 }, { id: 2, uid: 'sub000002', name: 'Ready for the customer review', position: 1 }]

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 320, height: 640 }]) {
  test.describe(`${viewport.width}px`, () => {
    test.use({ viewport, ...(viewport.width < 640 ? { hasTouch: true, isMobile: true } : {}) })
    test('moving back a sub-column offers an optional reason and sends it', async ({ page }) => {
      const column = { ...BOARD_FULL.columns[0], sub_columns: SUBS }
      const card = { ...CARD, column: column.id, gates_passed: 1 }
      await routeAuth(page)
      await routeBoard(page, { ...BOARD_FULL, columns: [column, ...BOARD_FULL.columns.slice(1)], cards: [card] } as unknown as typeof BOARD_FULL)
      const sent: Record<string, unknown>[] = []
      await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/move/`, (route) => {
        sent.push(route.request().postDataJSON())
        return route.fulfill({ json: { card: { ...card, gates_passed: 0, version: (card.version ?? 0) + 1 } } })
      })
      await page.goto(`/boards/${BOARD_FULL.id}`)
      // The phone board opens on the first sub-column with a card, so the card is in view at every width.
      await page.locator(`[data-card-id="${CARD.id}"]`).first().click({ timeout: 10_000 })
      await page.getByRole('button', { name: /^Move card: in / }).first().click({ timeout: 10_000 })
      const form = page.locator('[data-move-popover]')
      await expect(form.getByLabel('Reason (optional)')).toHaveCount(0)
      const columnSelect = form.getByRole('combobox').nth(1)
      await expect(form.locator(':focus')).toHaveCount(1) // the popover has taken focus
      // A scroll outside the menu closes it, so the scroll into view is over before the click.
      await columnSelect.scrollIntoViewIfNeeded()
      await page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))))
      await columnSelect.click()
      await expect(columnSelect).toHaveAttribute('aria-expanded', 'true')
      await page.getByRole('option', { name: new RegExp(`${column.name}: Doing`) }).click()
      const reason = form.getByLabel('Reason (optional)')
      const [box, formBox] = [(await reason.boundingBox())!, (await form.boundingBox())!]
      expect(box.x).toBeGreaterThanOrEqual(formBox.x)
      expect(box.x + box.width).toBeLessThanOrEqual(Math.min(formBox.x + formBox.width, viewport.width))
      const move = form.getByRole('button', { name: 'Move', exact: true })
      await expect(move).toBeEnabled() // before anything is typed
      await expect(move).toBeInViewport({ ratio: 1 }) // the action row stays in view when the popover scrolls
      await reason.fill('Legal asked for changes')
      await move.click()
      await expect.poll(() => sent).toHaveLength(1)
      expect(sent[0]).toMatchObject({ gates_passed: 0, gate_reason: 'Legal asked for changes' })
    })
  })
}
