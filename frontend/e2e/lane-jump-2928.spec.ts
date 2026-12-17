import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'

// #2928 — Go to lane: the picker and J / K put the chosen lane's band at its stuck position under the
// column headers, focus its collapse button and announce it. Geometry, so it runs in a real browser.

const NAMES = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot']
const LANES = NAMES.map((name, i) => ({ ...SWIMLANE, id: i + 1, uid: `lane0000${i + 1}j`, name, position: i, wip_limit: 50 }))
const CARDS = LANES.flatMap((lane, li) =>
  Array.from({ length: 6 }, (_, k) => ({
    ...CARD, id: 300 + li * 20 + k, uid: `j${li}${String(k).padStart(9, '0')}`, title: `${lane.name} card ${k + 1}`, swimlane: lane.id, position: k,
    // Delta has two overdue cards; every other card has no due date.
    due_date: lane.name === 'Delta' && k < 2 ? '2020-01-01' : null,
  })),
)

async function openBoard(page: Page, query = '', ready = 'Alpha card 1') {
  await routeAuth(page)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/full/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_FULL, swimlanes: LANES, cards: CARDS }) }),
  )
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/saved-filters/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
  )
  await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
  await page.goto(`/boards/${BOARD_FULL.id}${query}`)
  await expect(page.getByText(ready).first()).toBeVisible({ timeout: 10_000 })
}

const laneId = (name: string) => LANES.find((l) => l.name === name)!.id
const bandTop = async (page: Page, name: string) => (await page.locator(`[data-lane-row="${laneId(name)}"]`).getByTestId('swimlane-band').boundingBox())!.y
const headerBottom = async (page: Page) => {
  const b = (await page.getByTestId('board-header-row').boundingBox())!
  return b.y + b.height
}
const chevron = (page: Page, name: string) => page.locator(`[data-lane-jump-target="${laneId(name)}"]`)

test.describe('Go to lane (#2928)', () => {
  test('the picker lists lanes with counts, filters as you type, and jumps: band at the top, focus on it, announced', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 700 })
    await openBoard(page)
    await page.getByRole('button', { name: 'Lanes', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Lanes' })
    await expect(dialog.getByRole('option')).toHaveCount(6)
    await expect(dialog.getByRole('option', { name: /^Delta/ })).toContainText('2 overdue')
    await dialog.getByRole('combobox', { name: 'Find a lane' }).fill('del')
    await expect(dialog.getByRole('option')).toHaveCount(1)
    await page.keyboard.press('Enter')
    await expect(dialog).toHaveCount(0)
    await expect(chevron(page, 'Delta')).toBeFocused()
    expect(Math.abs((await bandTop(page, 'Delta')) - (await headerBottom(page)))).toBeLessThanOrEqual(3)
    await expect(page.getByTestId('bulk-lane-status')).toHaveText('Lane Delta, 4 of 6, 2 overdue')
  })

  test('J and K step lane by lane, stop at the ends, and are listed in the ? overlay', async ({ page }) => {
    await openBoard(page)
    await page.locator('[data-board-scroll]').focus()
    await page.keyboard.press('j')
    await expect(chevron(page, 'Bravo')).toBeFocused()
    await expect(page.getByTestId('bulk-lane-status')).toHaveText('Lane Bravo, 2 of 6')
    expect(Math.abs((await bandTop(page, 'Bravo')) - (await headerBottom(page)))).toBeLessThanOrEqual(3)
    await page.keyboard.press('j')
    await expect(chevron(page, 'Charlie')).toBeFocused()
    await page.keyboard.press('k')
    await expect(chevron(page, 'Bravo')).toBeFocused()
    await page.keyboard.press('k')
    await page.keyboard.press('k')
    await expect(chevron(page, 'Alpha')).toBeFocused()
    await expect(page.getByTestId('bulk-lane-status')).toHaveText('Already at the first lane, Alpha')

    await page.keyboard.press('?')
    const overlay = page.getByRole('dialog', { name: /keyboard shortcuts/i })
    await expect(overlay.getByRole('cell', { name: 'Go to the next lane', exact: true }).first()).toBeVisible()
    await expect(overlay.getByRole('cell', { name: 'Go to the previous lane', exact: true }).first()).toBeVisible()
  })

  test('a collapsed lane stays collapsed; with a quick filter on, an unmatched lane is listed and marked', async ({ page }) => {
    await openBoard(page, '?show=overdue', 'Delta card 1')
    await page.getByRole('button', { name: 'Lanes', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Lanes' })
    await expect(dialog.getByRole('option')).toHaveCount(6)
    await expect(dialog.getByRole('option', { name: /^Echo/ })).toContainText('No matching cards')
    await dialog.getByRole('option', { name: /^Echo/ }).click()
    await expect(chevron(page, 'Echo')).toBeFocused()
    await expect(page.getByTestId('bulk-lane-status')).toHaveText('Lane Echo, 5 of 6, no matching cards')

    await chevron(page, 'Echo').click()
    await expect(chevron(page, 'Echo')).toHaveAttribute('aria-expanded', 'false')
    await page.getByRole('button', { name: 'Lanes', exact: true }).click()
    await expect(dialog.getByRole('option', { name: /^Echo/ })).toContainText('Collapsed')
    await dialog.getByRole('option', { name: /^Echo/ }).click()
    await expect(chevron(page, 'Echo')).toHaveAttribute('aria-expanded', 'false')
    await expect(page.getByTestId('bulk-lane-status')).toHaveText('Lane Echo, 5 of 6, collapsed, no matching cards')
  })
})
