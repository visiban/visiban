import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'

// #3663: an admin restores an archived card into a full column. The route answers as the server does: 409 until
// `?force=true`.
const BOARD = {
  ...BOARD_FULL,
  current_user_role: 'admin',
  enforce_wip_limits: true,
  enforce_wip_hard: false,
  columns: [{ ...COLUMN_TODO, wip_limit: 1 }, COLUMN_DONE],
  cards: [{ ...CARD, id: 800, uid: 'restore00800', title: 'Active card', column: COLUMN_TODO.id }],
} as unknown as typeof BOARD_FULL
const ARCHIVED = { ...CARD, id: 801, uid: 'restore00801', title: 'Archived card', column: COLUMN_TODO.id, position: 1, archived_at: '2026-01-02T00:00:00Z' }

async function openArchived(page: Page) {
  await routeAuth(page)
  await routeBoard(page, BOARD)
  const forced: boolean[] = []
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/archived\//, (route) =>
    route.fulfill({ json: { count: 1, offset: 0, page_size: 50, results: [ARCHIVED] } }))
  await page.route(/\/cards\/801\/unarchive\//, (route) => {
    const force = new URL(route.request().url()).searchParams.get('force') === 'true'
    forced.push(force)
    return force
      ? route.fulfill({ json: { ...ARCHIVED, archived_at: null, version: (ARCHIVED.version ?? 0) + 1 } })
      : route.fulfill({ status: 409, json: { code: 'wip_limit_exceeded', detail: 'WIP limit exceeded.', column_name: COLUMN_TODO.name, current_count: 1, wip_limit: 1 } })
  })
  await page.goto(`/boards/${BOARD.id}`)
  await expect(page.getByText('Active card').first()).toBeVisible({ timeout: 10_000 })
  await page.keyboard.press('y')
  await expect(page.getByTestId('archived-list').getByText('Archived card', { exact: true })).toBeVisible()
  return forced
}

for (const [name, viewport] of [['desktop', { width: 1440, height: 900 }], ['phone', { width: 320, height: 640 }]] as const) {
  test(`an admin restores a card into a full column (${name})`, async ({ page }) => {
    await page.setViewportSize(viewport)
    const forced = await openArchived(page)
    const list = page.getByTestId('archived-list')
    await list.getByRole('button', { name: 'Unarchive' }).click()
    await expect(list.getByRole('status')).toContainText(`"${COLUMN_TODO.name}" is at its limit of 1 card`)
    const anyway = list.getByRole('button', { name: 'Unarchive anyway (admin override)' })
    await expect(anyway).toBeVisible()
    const box = (await anyway.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width)
    await page.screenshot({ path: `test-results/restore-3663-${name}.png` })
    await anyway.click()
    await expect(list.getByText('Archived card', { exact: true })).toHaveCount(0)
    expect(forced).toEqual([false, true])
    if (name === 'desktop') await expect(page.locator(`[data-board-cell][data-column-id="${COLUMN_TODO.id}"] [data-card-id="801"]`)).toBeVisible()
  })
}
