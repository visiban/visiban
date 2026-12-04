import { test, expect, type Page } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// Children-mode lane band (#2862): Focus and Copy link by keyboard, the ⋮ for a viewer, and the empty-lanes row.
const NAMES = ['Granite Peak Energy', 'Harborview Bank', 'Orion State Transit Authority', 'Evergreen Health System', 'Acme Corp']
const BOARD = {
  ...BOARD_FULL,
  cards_can_have_children: true,
  current_user_role: 'viewer' as const,
  swimlanes: NAMES.map((name, i) => ({ ...BOARD_FULL.swimlanes[0], id: i + 1, uid: `swimlane${i}x`, name, position: i })),
}
const lanes = NAMES.map((name, i) => ({
  id: i + 1, name, position: i, parents: i === 0 ? 1 : 0, child_boards: i === 0 ? 1 : 0, total: i === 0 ? 1 : 0,
  in_progress: i === 0 ? 1 : 0, done: 0, doing: i === 0 ? 1 : 0, todo: 0, blocked: 0, hidden: 0, folded: 0, planned: 0,
  planned_only: 0, last_moved_at: null,
}))
const view = {
  board_total: { in_progress: 1, total: 1, blocked: 0, hidden: 0, planned: 0 }, lanes, rows: [], child_boards: [], next_cursor: null,
}

async function open(page: Page, width: number) {
  await page.setViewportSize({ width, height: 800 })
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  await page.route(/\/api\/v1\/boards\/\d+\/children-view\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(view) }),
  )
  await page.goto(`/boards/${BOARD.id}?show=children`)
  await expect(page.getByTestId('children-empty-lanes')).toBeVisible({ timeout: 10_000 })
}

test('desktop: Focus and Copy link appear on keyboard focus, and a viewer gets the read-only ⋮', async ({ page }) => {
  await open(page, 1440)
  const mode = page.getByTestId('children-mode')
  const focus = mode.getByRole('button', { name: `Focus on ${NAMES[0]}` })
  const copy = mode.getByRole('button', { name: `Copy link to ${NAMES[0]}` })
  await page.mouse.move(0, 0)
  await expect(focus).toHaveCSS('opacity', '0')
  await mode.getByRole('button', { name: `Collapse ${NAMES[0]}` }).focus()
  await page.keyboard.press('Tab')
  await expect(focus).toBeFocused()
  await expect(focus).toHaveCSS('opacity', '1')
  await expect(copy).toHaveCSS('opacity', '1')
  await page.keyboard.press('Tab')
  await expect(copy).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(mode.getByRole('button', { name: `Actions for swimlane "${NAMES[0]}"` })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitem')).toHaveText(['Focus lane', 'Copy link'])
  // As the artboard draws it: the band's buttons stay while its menu is open.
  await page.mouse.move(0, 0)
  await expect(focus).toHaveCSS('opacity', '1')
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.screenshot({ path: 'test-results/2862-lanes-1440.png' })
})

test('the empty lanes share one row that Show expands', async ({ page }) => {
  await open(page, 1440)
  const row = page.getByTestId('children-empty-lanes')
  await expect(row).toContainText('4 empty lanes')
  await expect(row).toContainText('Harborview Bank, Orion State Transit Authority, Evergreen Health System, +1')
  await expect(page.getByRole('region', { name: `${NAMES[1]} lane` })).toHaveCount(0)
  await row.getByRole('button', { name: /empty lanes.*Show$/ }).click()
  await expect(page.getByRole('region', { name: `${NAMES[1]} lane` })).toBeVisible()
  await row.getByRole('button', { name: /empty lanes.*Hide$/ }).click()
  await expect(page.getByRole('region', { name: `${NAMES[1]} lane` })).toHaveCount(0)
})

test('390px: actions are drawn at rest, 44px, with no sideways scroll', async ({ page }) => {
  await open(page, 390)
  const mode = page.getByTestId('children-mode')
  for (const name of [`Focus on ${NAMES[0]}`, `Copy link to ${NAMES[0]}`, `Actions for swimlane "${NAMES[0]}"`]) {
    const el = mode.getByRole('button', { name })
    await expect(el).toHaveCSS('opacity', '1')
    expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  }
  const show = mode.getByRole('button', { name: /empty lanes.*Show$/ })
  expect((await show.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
  // The page shell hides overflow, so measure the view's own scroll box.
  expect(await mode.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await page.screenshot({ path: 'test-results/2862-lanes-390.png' })
})
