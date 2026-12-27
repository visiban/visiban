import type { Page } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'

// #749: a separator's "+" opens a name field at that spot, and the "+" shows without hover beside a column
// over its WIP limit. #761: Shift+A over a card's summary narrows the Activity drawer to that card.
// jsdom has no layout, so where the field lands and what the "+" covers are proven here.

async function open(page: Page, board = BOARD_FULL) {
  await routeAuth(page)
  await routeBoard(page, board)
  await page.goto(`/boards/${board.id}`)
  await expect(page.getByTestId('board-header-row')).toBeVisible({ timeout: 10_000 })
}

const headerSeparators = (page: Page) => page.getByTestId('board-header-row').getByTestId('column-separator')

test('a click on a separator adds a column there, by mouse and keyboard', async ({ page }) => {
  await open(page)
  const posts: unknown[] = []
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/columns/`, (route) => {
    posts.push(route.request().postDataJSON())
    return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ ...COLUMN_TODO, id: 99, uid: 'col000000099', name: 'Review', position: 2 }) })
  })
  let order: number[] = []
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/columns/reorder/`, (route) => {
    order = route.request().postDataJSON().order
    return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
  })
  const separator = headerSeparators(page).nth(1)
  const field = page.getByRole('textbox', { name: 'New column name' })

  await separator.click()
  await expect(field).toBeFocused()
  // At that spot: centered under the separator that was clicked.
  const sepBox = (await separator.boundingBox())!
  const panel = (await page.getByTestId('inline-add-field').boundingBox())!
  expect(Math.abs(panel.x + panel.width / 2 - (sepBox.x + sepBox.width / 2))).toBeLessThan(2)
  expect(panel.y).toBeGreaterThanOrEqual(sepBox.y + sepBox.height)

  // Escape cancels and lands on the "+"; Enter there opens the field again.
  await page.keyboard.press('Escape')
  await expect(field).toHaveCount(0)
  await expect(separator).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(field).toBeFocused()

  await page.keyboard.type('Review')
  await page.keyboard.press('Enter')
  await expect(field).toHaveCount(0)
  expect(posts).toHaveLength(1)
  await expect.poll(() => order).toEqual([COLUMN_TODO.id, 99, COLUMN_DONE.id])
  await expect(page.getByRole('dialog', { name: 'Add Column' })).toHaveCount(0)
})

test('More options carries the typed name and position into the dialog', async ({ page }) => {
  await open(page)
  await headerSeparators(page).nth(0).click()
  await page.getByRole('textbox', { name: 'New column name' }).fill('Triage')
  await page.getByRole('button', { name: 'More options…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Add Column' })
  await expect(dialog.getByRole('textbox', { name: 'Name *' })).toHaveValue('Triage')
  await expect(dialog.getByRole('combobox', { name: 'Position' })).toHaveValue('start')
})

test('a row separator takes a swimlane name in place', async ({ page }) => {
  await open(page)
  const headerBox = (await page.getByTestId('board-header-row').boundingBox())!
  // The first row separator sits just under the header row.
  await page.mouse.click(headerBox.x + 120, headerBox.y + headerBox.height + 8)
  await expect(page.getByRole('textbox', { name: 'New swimlane name' })).toBeFocused()
})

test('the "+" shows beside an over-limit column without covering its header stats', async ({ page }) => {
  const card = { ...CARD, column: COLUMN_TODO.id }
  await open(page, {
    ...BOARD_FULL,
    columns: [{ ...COLUMN_TODO, wip_limit: 1 }, COLUMN_DONE],
    cards: [card, { ...card, id: 902, uid: 'card00000902', title: 'Second' }],
  })
  const plus = (i: number) => headerSeparators(page).nth(i).getByText('+', { exact: true })
  await expect(plus(0)).toBeVisible()
  await expect(plus(1)).toBeVisible()
  await expect(plus(2)).toHaveCount(0)
  const stats = (await page.getByTestId('board-header-row').getByText('2/1').boundingBox())!
  for (const i of [0, 1]) {
    const box = (await plus(i).boundingBox())!
    const overlaps = box.x < stats.x + stats.width && stats.x < box.x + box.width && box.y < stats.y + stats.height && stats.y < box.y + box.height
    expect(overlaps).toBe(false)
  }
})

test('Shift+A over a card summary opens its activity, with a removable card filter', async ({ page }) => {
  await open(page)
  await page.getByText(CARD.title).first().hover()
  await expect(page.getByRole('dialog', { name: /^Card summary/ })).toBeVisible({ timeout: 3_000 })
  await page.keyboard.press('Shift+A')
  const drawer = page.getByTestId('activity-drawer')
  await expect(drawer.getByTestId('activity-card-filter')).toContainText(CARD.title)
  await drawer.getByRole('button', { name: `Remove card filter: ${CARD.title}` }).click()
  await expect(drawer.getByTestId('activity-card-filter')).toHaveCount(0)
})

// The phone board has no separators (it keeps its own Add column button), so the narrowest case is a tablet.
test('the inline field stays on screen at 768px', async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 700 })
  await open(page)
  await headerSeparators(page).nth(0).click()
  const panel = (await page.getByTestId('inline-add-field').boundingBox())!
  expect(panel.x).toBeGreaterThanOrEqual(0)
  expect(panel.x + panel.width).toBeLessThanOrEqual(768)
})
