import { test, expect, seedMovedHereSpent, type Page, type WebSocketRoute } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #2700 — keep lanes sorted as the board changes, without moving them under the
// viewer. A teammate's change reaches this viewer over the board socket: either a
// second browser session saving a new board order (its request is forwarded as
// the server's `swimlane.reordered` broadcast), or a lane field edit. The page
// clock is installed so the 2 second hold and the 6 second tags run on demand.
const PRIORITY = {
  id: 7, uid: 'slf0000007x', name: 'Priority', field_type: 'dropdown', choices: ['Critical', 'High', 'Low'], position: 0,
  show_on_row: true, is_admin_only: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
  number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}
const lane = (id: number, name: string, priority: string | null) => ({
  ...SWIMLANE, id, uid: `swim00000${id}x`, name, position: id,
  custom_field_values: priority ? [{ field_definition: PRIORITY.id, value: priority }] : [],
})
const LANES = [lane(1, 'Acme', 'Low'), lane(2, 'Globex', null), lane(3, 'Initech', 'Critical')]
const BOARD = { ...BOARD_FULL, swimlanes: LANES, swimlane_custom_field_definitions: [PRIORITY] }
const byIds = (ids: number[]) => ids.map((id, position) => ({ ...LANES.find((l) => l.id === id)!, position }))

const laneOrder = (page: Page) =>
  page.locator('[data-swimlane-id]:not([data-board-cell])').evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-swimlane-id')))])
const band = (page: Page, name: string) => page.getByTestId('swimlane-band').filter({ hasText: name })
/** The visible message line; its twin in the always-mounted live region is checked separately. */
const line = (page: Page, text: string) => page.locator('span', { hasText: text })
const said = (page: Page, text: string) => page.locator('[data-live-lane-announcer]', { hasText: text })

const SHOTS = process.env.SHOT_DIR_2700

async function shoot(page: Page, name: string) {
  if (!SHOTS) return
  for (const scheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), scheme)
    // The 200 ms glide and the theme's color transitions run on the real clock; shoot them finished.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
    await page.screenshot({ path: `${SHOTS}/2700-${name}-${scheme}.png`, clip: { x: 0, y: 0, width: 1280, height: 520 } })
  }
}

/** Opens the board as the viewer, with the socket held by the test so it can push the server's broadcasts. */
async function openViewer(page: Page, query = ''): Promise<() => WebSocketRoute> {
  let socket: WebSocketRoute | null = null
  await page.clock.install()
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  // After routeBoard: the last route registered for a URL wins.
  await page.routeWebSocket(`**/ws/boards/${BOARD.id}/`, (ws) => {
    socket = ws
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
  await page.goto(`/boards/${BOARD.id}${query}`)
  // A first connect that loses the race with a cold dev server retries after 3 s of page time.
  await expect.poll(async () => {
    if (!socket) await page.clock.runFor(1_000)
    return socket !== null
  }, { timeout: 15_000 }).toBe(true)
  return () => socket!
}

test.describe('live lane order', () => {
  test('a teammate edit is held while the viewer is busy, then lanes re-sort and say what moved', async ({ page }) => {
    const socket = await openViewer(page, '?lsort=f%3A7')
    await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])

    // The viewer just moved the pointer, so the change is held: values now, positions later.
    await page.mouse.move(400, 300)
    socket().send(JSON.stringify({ event: 'swimlane.updated', data: lane(2, 'Globex', 'Critical') }))
    await expect(line(page, 'Globex changed. Lanes will re-sort when you pause.')).toBeVisible()
    await expect(said(page, 'Globex changed. Lanes will re-sort when you pause.')).toHaveCount(1)
    await expect(band(page, 'Globex').getByText('Changed', { exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Re-sort now' })).toBeVisible()
    expect(await laneOrder(page)).toEqual(['3', '1', '2'])
    await shoot(page, 'held')

    // A pause of 2 seconds applies it: Globex ties Initech on Critical and the board order breaks the tie.
    await page.clock.runFor(2_100)
    await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
    await expect(line(page, 'Lanes re-sorted: Globex moved up 2.')).toBeVisible()
    await expect(said(page, 'Lanes re-sorted: Globex moved up 2.')).toHaveCount(1)
    await expect(band(page, 'Globex').getByText('Moved up 2')).toBeVisible()
    // The moved lane, and only it, carries the outline.
    await expect(page.locator('[data-lane-outlined]')).toHaveCount(1)
    await expect(band(page, 'Globex')).toHaveAttribute('data-lane-outlined', 'true')
    await page.mouse.move(1200, 700)
    await shoot(page, 'resorted')

    // Tags, outline and message clear on their own after 6 seconds.
    await page.clock.runFor(6_500)
    await expect(line(page, 'Lanes re-sorted: Globex moved up 2.')).toHaveCount(0)
    await expect(band(page, 'Globex').getByText('Moved up 2')).toBeHidden()
    await expect(page.locator('[data-lane-outlined]')).toHaveCount(0)
  })

  test('a second session saves a new board order; the viewer on the board order sees it glide in with its author', async ({ page, browser }) => {
    const socket = await openViewer(page)
    await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])

    // Second session: an admin with a Priority sort saves it as the board order.
    const other = await browser.newContext()
    await seedMovedHereSpent(other)
    const page2 = await other.newPage()
    await routeAuth(page2)
    await routeBoard(page2, BOARD as unknown as typeof BOARD_FULL)
    await page2.route(`**/api/v1/boards/${BOARD.id}/swimlanes/reorder/`, async (route) => {
      const body = route.request().postDataJSON() as { order: number[]; expected_order: number[] }
      const lanes = byIds(body.order)
      // The server's broadcast for that save, as the viewer's socket receives it.
      socket().send(JSON.stringify({
        event: 'swimlane.reordered',
        data: {
          swimlanes: lanes,
          board_order: { reason: 'sort', sort_field: 'Priority', card_filters: [], lanes_moved: 2, previous_order: body.expected_order, actor_name: 'Dana Okafor' },
        },
      }))
      await route.fulfill({ json: lanes })
    })
    await page2.goto(`/boards/${BOARD.id}?lsort=f%3A7`)
    await page2.getByRole('button', { name: /^Lanes \(only you\): Sorted by Priority/ }).click()
    await page2.getByRole('button', { name: /^Sort lanes by: / }).click()
    await page2.getByRole('button', { name: 'Save as board order…' }).click()
    await page2.getByRole('dialog', { name: 'Save this as the board order?' }).getByRole('button', { name: 'Save board order' }).click()
    await expect(page2.getByTestId('toast-region').getByText('Board order saved for 1 member.')).toBeVisible()
    await other.close()

    // The viewer has been idle, so the new order applies once the hold check runs.
    await page.clock.runFor(2_100)
    await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
    await expect(line(page, 'Dana Okafor changed the board order: 1 lane moved.')).toBeVisible()
    await expect(said(page, 'Dana Okafor changed the board order: 1 lane moved.')).toHaveCount(1)
    await expect(band(page, 'Initech').getByText('Moved up 2')).toBeVisible()
    await shoot(page, 'board-order')
  })

  test('with a sort on, a teammate board order keeps the sort and offers Reset to board order', async ({ page }) => {
    const socket = await openViewer(page, '?lsort=f%3A7')
    await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
    socket().send(JSON.stringify({
      event: 'swimlane.reordered',
      data: { swimlanes: byIds([2, 1, 3]), board_order: { reason: 'sort', sort_field: 'Priority', card_filters: [], lanes_moved: 2, previous_order: [1, 2, 3], actor_name: 'Dana Okafor' } },
    }))
    await expect(line(page, 'Dana Okafor changed the board order. Your sort is still on.')).toBeVisible()
    await page.clock.runFor(2_100)
    expect(await laneOrder(page)).toEqual(['3', '1', '2'])
    await shoot(page, 'sort-kept')
    // The notice's own button (the Lanes control has an icon button with the same name).
    await page.locator('button:not([aria-label])', { hasText: /^Reset to board order$/ }).click()
    await expect.poll(() => laneOrder(page)).toEqual(['2', '1', '3'])
    await expect(page.getByTestId('lanes-menu-trigger')).toHaveText('Lanes')
  })
})
