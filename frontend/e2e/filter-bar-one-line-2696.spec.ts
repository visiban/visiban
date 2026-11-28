import { test, expect } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// #2696 — at 1280px the filter bar's chip row stays on one line however many filters are active; the
// chips that do not fit collapse into "+N more", which opens the Filters panel on the Active section.
const LABELS = Array.from({ length: 9 }, (_, i) => ({ id: 100 + i, name: `Release blocker ${i + 1}`, color: '#2563eb' }))
const BOARD = { ...BOARD_FULL, labels: LABELS }

test.describe('filter bar one line (#2696)', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, BOARD)
  })

  test('9 active filters stay on one line with +N more, which opens the panel on Active', async ({ page }) => {
    await page.goto(`/boards/${BOARD.id}?f_labels=${LABELS.map((l) => l.id).join(',')}`)
    // No card carries these labels, so the board is filtered empty: wait on the Filters button, not a card.
    await expect(page.getByRole('button', { name: /^Filters/ })).toBeVisible({ timeout: 10_000 })
    const row = page.getByTestId('filter-chip-row')
    // Show the bar unless it already is (a filtered URL may open it), so the key never hides it.
    if ((await row.count()) === 0) await page.keyboard.press('f')
    await expect(row).toBeVisible()
    const fits = await row.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)
    expect(fits).toBe(true)

    const more = row.locator('[data-chip-more]')
    await expect(more).toBeVisible()
    const hiddenBefore = Number((await more.textContent())!.match(/\+(\d+) more/)![1])
    expect(hiddenBefore).toBeGreaterThan(0)
    const shownBefore = await row.locator('[data-chip-item]').count()

    await more.click()
    const panel = page.getByRole('dialog', { name: 'Filters' })
    await expect(panel).toBeVisible()
    // The hidden chips are reachable: Active lists the label row with every chosen value.
    await expect(panel.getByRole('button', { name: /^Label/ })).toContainText(/Release blocker|9/)
    expect(shownBefore + hiddenBefore).toBeGreaterThanOrEqual(9)
  })
})
