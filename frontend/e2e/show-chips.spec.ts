import { test, expect } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #2272: the Show chips quick-view. The board is mocked with one overdue card
// and one calm card; the chip narrows the grid and travels in the page address.
const OVERDUE = { ...CARD, id: 11, uid: 'card00011ov', title: 'Overdue task', due_date: '2020-01-01', position: 0 }
const CALM = { ...CARD, id: 12, uid: 'card00012ca', title: 'Calm task', due_date: null, position: 1 }

test.describe('Show chips', () => {
  // Wide enough that the #3123 give-way order never shortens the count, so the full count text is what shows.
  test.use({ viewport: { width: 1600, height: 900 } })
  test('Overdue chip keeps only overdue cards and writes ?show=overdue; Clear turns it off (#2926)', async ({ page }) => {
    await routeAuth(page)
    const cards = [OVERDUE, CALM]
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_FULL, cards }) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
    await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
      ws.send(JSON.stringify({ event: 'connected', data: {} }))
    })
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(page.getByText(CALM.title).first()).toBeVisible({ timeout: 10_000 })

    const overdueChip = page.getByRole('button', { name: /^Overdue, 1 card$/ })
    await overdueChip.click()
    await expect(page).toHaveURL(/[?&]show=overdue\b/)
    await expect(page.getByText(OVERDUE.title).first()).toBeVisible()
    await expect(page.getByText(CALM.title)).toHaveCount(0)

    await expect(page.getByTestId('board-count')).toHaveText('Showing 1 of 2')
    await page.getByRole('button', { name: /^Clear quick filters/ }).click()
    await expect(page).not.toHaveURL(/show=/)
    await expect(overdueChip).toBeFocused()
    await expect(page.getByTestId('board-count')).toHaveText('2 cards · 1 lane')
    await expect(page.getByText(CALM.title).first()).toBeVisible()
  })

  test('Overdue and Stale together keep both and write ?show=overdue,stale; a single-value link still reads (#2934)', async ({ page }) => {
    await routeAuth(page)
    const STALE = { ...CARD, id: 13, uid: 'card00013st', title: 'Stale task', due_date: null, is_stale: true, position: 2 }
    const cards = [OVERDUE, CALM, STALE]
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_FULL, cards }) }),
    )
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    )
    await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
      ws.send(JSON.stringify({ event: 'connected', data: {} }))
    })
    await page.goto(`/boards/${BOARD_FULL.id}?show=stale`)
    await expect(page.getByText(STALE.title).first()).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText(OVERDUE.title)).toHaveCount(0)
    const overdueChip = page.getByRole('button', { name: /^Overdue, 1 card$/ })
    const staleChip = page.getByRole('button', { name: /^Stale, 1 card$/ })
    await expect(staleChip).toHaveAttribute('aria-pressed', 'true')

    await overdueChip.click()
    await expect(page).toHaveURL(/[?&]show=overdue(,|%2C)stale\b/)
    await expect(overdueChip).toHaveAttribute('aria-pressed', 'true')
    await expect(staleChip).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText(OVERDUE.title).first()).toBeVisible()
    await expect(page.getByText(STALE.title).first()).toBeVisible()
    await expect(page.getByText(CALM.title)).toHaveCount(0)
    await expect(page.getByTestId('board-count')).toHaveText('Showing 2 of 3')
    await expect(page.getByTestId('show-chip-status')).toHaveText('Showing 2 of 3 cards, overdue or stale')

    await staleChip.click()
    await expect(page).toHaveURL(/[?&]show=overdue(&|$)/)
    await expect(page.getByText(STALE.title)).toHaveCount(0)
    await expect(page.getByTestId('board-count')).toHaveText('Showing 1 of 3')
  })
})
