import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #2698 — sorting lanes is a per-viewer view: apply a sort from the Lanes
// control, see the lanes reorder with no write request, reload into the same
// sort from the URL, and clear it.
const PRIORITY = {
  id: 7, uid: 'slf0000007x', name: 'Priority', field_type: 'dropdown', choices: ['Critical', 'High', 'Low'], position: 0,
  show_on_row: true, is_admin_only: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
  number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}
const lane = (id: number, name: string, priority: string | null) => ({
  ...SWIMLANE, id, uid: `swim00000${id}x`, name, position: id,
  custom_field_values: priority ? [{ field_definition: PRIORITY.id, value: priority }] : [],
})
const BOARD = {
  ...BOARD_FULL,
  swimlanes: [lane(1, 'Acme', 'Low'), lane(2, 'Globex', null), lane(3, 'Initech', 'Critical')],
  swimlane_custom_field_definitions: [PRIORITY],
  // As a real server sends (#3474): the socket's first frames are held until the first-open replay ends, and must
  // not mark the viewer's own next sort as someone else's change.
  event_cursor: 1,
}

const laneOrder = (page: Page) =>
  page.locator('[data-swimlane-id]:not([data-board-cell])').evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-swimlane-id')))])

test.describe('lane sort', () => {
  test('applies and resets a sort without writing, and survives a reload', async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
    const writes: string[] = []
    page.on('request', (req) => {
      if (req.method() !== 'GET' && req.url().includes('/swimlanes')) writes.push(`${req.method()} ${req.url()}`)
    })

    await page.goto(`/boards/${BOARD.id}`)
    // #3124: the order lives in the Lanes menu; its trigger reads "Lanes" until a personal sort is on.
    const control = page.getByTestId('lanes-menu-trigger')
    await expect(control).toHaveText('Lanes')
    await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])

    await control.click()
    await page.getByRole('button', { name: /^Sort lanes by: Board order, everyone on this board sees this order/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Lane order' })
    // click, not check(): the URL update re-renders the radio a tick later.
    await dialog.getByRole('radio', { name: 'Priority' }).click()
    await expect(dialog.getByRole('radio', { name: 'Priority' })).toBeChecked()
    await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
    await expect(control).toHaveText('Lanes (only you): Sorted by Priority ↓')
    await expect(page.getByRole('button', { name: /^Sort lanes by: Sorted by Priority.*only you see this sort$/ })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Your view' })).toContainText('sorted by Priority, Critical to Low')
    await expect(page).toHaveURL(/lsort=f%3A7/)

    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()

    await page.reload()
    await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])

    await page.getByRole('button', { name: 'Clear sort' }).click()
    await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
    await expect(page).not.toHaveURL(/lsort/)
    expect(writes).toEqual([])
  })
})

// #3474 — a socket frame that changes nothing on screen must not hold the viewer's own next sort as a teammate's change.
test('a frame that changes nothing does not hold your own sort (#3474)', async ({ page }) => {
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  let send: (frame: object) => void = () => {}
  await page.routeWebSocket(`**/ws/boards/${BOARD.id}/`, (ws) => { send = (frame) => ws.send(JSON.stringify(frame)) })
  await page.goto(`/boards/${BOARD.id}`)
  await page.getByTestId('lanes-menu-trigger').click()
  await page.getByRole('button', { name: /^Sort lanes by: Board order/ }).click()
  const priority = page.getByRole('dialog', { name: 'Lane order' }).getByRole('radio', { name: 'Priority' })
  await expect(priority).toBeVisible()
  send({ event: 'card.parent_changed', data: { card_ids: [] } })
  // The page has handled the frame once it answers this: messages are delivered in order.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)))
  await priority.click()
  await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
  await expect(page.getByText(/Lanes will re-sort when you pause/)).toHaveCount(0)
})

// #3123 — the "Your view" line (#2711) is a line under the toolbar row, never inside it: the row is nowrap below the
// last give-way step, so a status squeezed into it took width from the controls and pushed steps that never returned.
test('the lane-order status sits under the toolbar row, not in it (#3123)', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD.id}?lsort=f%3A7`)
  const nav = page.getByRole('navigation', { name: 'Board toolbar' })
  const controls = page.getByTestId('board-controls')
  const reset = nav.getByRole('button', { name: 'Clear sort' })
  await expect(reset).toBeVisible()
  await expect(controls.locator('[data-lane-order-status]')).toHaveCount(0)
  await expect(nav.getByTestId('lane-order-status-host').locator('[data-lane-order-status]')).toHaveCount(1)
  const row = (await controls.boundingBox())!
  expect((await reset.boundingBox())!.y).toBeGreaterThanOrEqual(row.y + row.height - 1)
  // The row has its full width back: nothing overflows it.
  await expect.poll(() => controls.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})
