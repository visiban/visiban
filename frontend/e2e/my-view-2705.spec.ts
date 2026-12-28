import { test, expect, type Browser, type Locator, type Page, type WebSocketRoute } from './fixtures/test'
import { openToolbarAction, routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #2705 — My view, a personal swimlane order: the "Who sees this order" switch, saving as it changes, reset with
// Undo, both failures, reordering by drag, keys and touch, the comparison and the order-changed notice. `server` stands in for the caller's one record, so a reload and a second browser
// context read back what the page really saved.
const PRIORITY = {
  id: 7, uid: 'slf0000007x', name: 'Priority', field_type: 'dropdown', choices: ['Critical', 'High', 'Low'], position: 0,
  show_on_row: true, is_admin_only: false, is_required: false, help_text: '', number_prefix: '', number_suffix: '',
  number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
}
const lane = (id: number, name: string, priority: string | null) => ({
  ...SWIMLANE, id, uid: `swim00000${id}x`, name, position: id,
  custom_field_values: priority ? [{ field_definition: PRIORITY.id, value: priority }] : [],
})
// Board order 1, 2, 3; by Priority 3, 1, 2.
const LANES = [lane(1, 'Acme', 'Low'), lane(2, 'Globex', null), lane(3, 'Initech', 'Critical')]
const BOARD = { ...BOARD_FULL, swimlanes: LANES, swimlane_custom_field_definitions: [PRIORITY] }

interface View { is_active: boolean; kind: 'sort' | 'manual'; sort: Record<string, unknown> | null; lane_ids: number[] }
interface Server { view: View | null; puts: View[]; deletes: number; fail: { get?: boolean; put?: boolean; delete?: boolean }; reorders: number[][]; change: { changed_by: string | null } | null; seen: unknown[] }
const newServer = (view: View | null = null): Server => ({ view, puts: [], deletes: 0, fail: {}, reorders: [], change: null, seen: [] })
const MINE: View = { is_active: true, kind: 'manual', sort: null, lane_ids: [2, 3, 1] }

interface Opts { query?: string; role?: 'admin' | 'viewer'; lanes?: typeof LANES; onSocket?: (ws: WebSocketRoute) => void }
async function openBoard(page: Page, server: Server, { query = '', role = 'admin', lanes = LANES, onSocket }: Opts = {}) {
  await routeAuth(page)
  await routeBoard(page, { ...BOARD, swimlanes: lanes, current_user_role: role } as unknown as typeof BOARD_FULL)
  // After routeBoard: the last route registered for a URL wins.
  if (onSocket) await page.routeWebSocket(`**/ws/boards/${BOARD.id}/`, (ws) => { onSocket(ws); ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(`**/api/v1/boards/${BOARD.id}/lane-view/seen/`, async (route) => {
    const body = route.request().postDataJSON() as { lanes?: number[]; board_order?: boolean }
    server.seen.push(body)
    if (server.view && body.lanes) server.view = { ...server.view, lane_ids: [...server.view.lane_ids, ...body.lanes] }
    if (body.board_order) server.change = null
    await route.fulfill({ status: 204 })
  })
  await page.route(`**/api/v1/boards/${BOARD.id}/lane-view/`, async (route) => {
    const method = route.request().method()
    const state = () => ({ json: { view: server.view, board_order_change: server.view?.is_active ? server.change : null } })
    if (method === 'GET') return route.fulfill(server.fail.get ? { status: 500, json: {} } : state())
    if (method === 'DELETE') {
      if (server.fail.delete) return route.fulfill({ status: 500, json: {} })
      server.deletes += 1
      server.view = null
      return route.fulfill({ status: 204 })
    }
    if (server.fail.put) return route.fulfill({ status: 500, json: {} })
    const body = route.request().postDataJSON() as View
    server.puts.push(body)
    server.view = { ...body, sort: body.sort && { ...body.sort, label: 'Priority', then_by_label: null } }
    return route.fulfill(state())
  })
  await page.route(`**/api/v1/boards/${BOARD.id}/swimlanes/reorder/`, async (route) => {
    const { order } = route.request().postDataJSON() as { order: number[] }
    server.reorders.push(order)
    await route.fulfill({ json: order.map((id, position) => ({ ...lanes.find((l) => l.id === id)!, position })) })
  })
  await page.goto(`/boards/${BOARD.id}${query}`)
}

const laneOrder = (page: Page) =>
  page.locator('[data-swimlane-id]:not([data-board-cell])').evaluateAll((els) => [...new Set(els.map((e) => e.getAttribute('data-swimlane-id')))])
const phoneLanes = (page: Page) => page.getByTestId('phone-lane').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))
const trigger = (page: Page) => page.getByTestId('lanes-menu-trigger')
const line = (page: Page, key: string) => page.locator(`[data-status-line="${key}"]`)
/** Nothing about My view may be kept in the browser, whatever happened. */
const stored = (page: Page) => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))
const expectNothingStored = async (page: Page) => { expect(await stored(page)).not.toMatch(/lane[-_]?view|my[-_]?view|lane_ids|myview/i) }

async function openPopover(page: Page) {
  await trigger(page).click()
  await page.getByRole('button', { name: /^Sort lanes by: / }).click()
  return page.getByRole('dialog', { name: 'Lane order' })
}

const SHOTS = process.env.SHOT_DIR_2705
async function shoot(page: Page, name: string) {
  if (!SHOTS) return
  for (const scheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), scheme)
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))))
    await page.screenshot({ path: `${SHOTS}/2705-${name}-${scheme}.png` })
  }
}

async function secondDevice(browser: Browser, server: Server) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await openBoard(page, server)
  return { page, close: () => context.close() }
}

test('a sort made just for me is saved as it changes, and is there after a reload and on a second device', async ({ page, browser }) => {
  const server = newServer()
  await openBoard(page, server)
  await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
  const popover = await openPopover(page)
  await expect(popover.getByRole('button', { name: 'Board order', exact: true })).toHaveAttribute('aria-pressed', 'true')
  // The order opens under its button, not squeezed beside it, so both segments show their whole text on one line.
  const segments = await popover.locator('[data-lane-order-scope] button').evaluateAll((els) => els.map((e) => ({ w: Math.round(e.getBoundingClientRect().width), h: Math.round(e.getBoundingClientRect().height), clipped: e.scrollWidth > e.clientWidth })))
  expect(segments).toMatchObject([{ h: 36, clipped: false }, { h: 36, clipped: false }])
  expect(Math.abs(segments[0].w - segments[1].w)).toBeLessThanOrEqual(2)
  await shoot(page, 'board-order-popover')

  await popover.getByRole('button', { name: 'Just for me' }).click()
  await popover.getByRole('radio', { name: 'Priority' }).click()
  await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
  await expect(popover.getByText('Only you see this order. It follows you to every device. Teammates still see the board order.')).toBeVisible()
  await expect(popover.getByText('Saved to My view automatically.')).toBeVisible()
  await expect(popover.getByRole('button', { name: 'Save as board order…' })).toHaveCount(0)
  await expect(trigger(page)).toHaveText('Lanes: My view · Priority ↓')
  await expect(trigger(page)).toHaveAccessibleName('Lanes: My view, sorted by Priority, Critical to Low. Lanes with no value last. Change lane order')
  await shoot(page, 'my-view-popover')
  await expect.poll(() => server.view).toMatchObject({ is_active: true, kind: 'sort', lane_ids: [1, 2, 3], sort: { key: 'f:7' } })
  expect(new URL(page.url()).search).toBe('')

  await page.reload()
  await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
  await expect(line(page, 'myview')).toContainText('Only you see this order.')
  // My view is not one of the reasons on the "Your view" line.
  await expect(page.getByTestId('your-view')).toHaveCount(0)
  await shoot(page, 'my-view-on')

  const other = await secondDevice(browser, server)
  await expect.poll(() => laneOrder(other.page)).toEqual(['3', '1', '2'])
  await expect(trigger(other.page)).toHaveText('Lanes: My view · Priority ↓')
  await other.close()

  expect(server.reorders).toEqual([])
  await expectNothingStored(page)
})

test('the lanes are in My order from the first paint, even when it answers after the board', async ({ page }) => {
  const server = newServer(MINE)
  let release!: () => void
  const held = new Promise<void>((r) => { release = r })
  await page.addInitScript(() => {
    const w = window as unknown as { seen2705: string[] }
    w.seen2705 = []
    new MutationObserver(() => {
      const ids = [...new Set(Array.from(document.querySelectorAll('[data-swimlane-id]:not([data-board-cell])')).map((e) => e.getAttribute('data-swimlane-id')))].join()
      if (ids && w.seen2705.at(-1) !== ids) w.seen2705.push(ids)
    }).observe(document, { childList: true, subtree: true })
  })
  await page.route(`**/api/v1/boards/${BOARD.id}/lane-view/`, (route) => route.fallback())
  await openBoard(page, server)
  await page.unroute(`**/api/v1/boards/${BOARD.id}/lane-view/`)
  await page.route(`**/api/v1/boards/${BOARD.id}/lane-view/`, async (route) => {
    await held
    await route.fulfill({ json: { view: server.view, board_order_change: null } })
  })
  const full = page.waitForResponse(`**/api/v1/boards/${BOARD.id}/full/`)
  await page.reload()
  await full
  await expect(page.getByText('Loading board')).toBeAttached()
  release()
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  expect(await page.evaluate(() => (window as unknown as { seen2705: string[] }).seen2705)).toEqual(['2,3,1'])
})

test('resetting takes one click, deletes the view, and Undo saves it again', async ({ page }) => {
  const server = newServer(MINE)
  await openBoard(page, server)
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  await expect(trigger(page)).toHaveText('Lanes: My view · My order')
  await page.getByRole('button', { name: 'Reset to board order' }).click()
  await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
  await expect(trigger(page)).toBeFocused()
  await expect(line(page, 'myview')).toHaveCount(0)
  const toast = page.getByTestId('toast-region')
  await expect(toast.getByText("You're back on the board order. Your view was cleared.")).toBeVisible()
  await shoot(page, 'reset')
  expect(server).toMatchObject({ view: null, deletes: 1 })

  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  await expect(toast.getByText("You're back on the board order.")).toHaveCount(0)
  await expect.poll(() => server.view).toEqual(MINE)
  await expectNothingStored(page)
})

test('a reset that fails keeps My view and says so', async ({ page }) => {
  const server = newServer(MINE)
  server.fail.delete = true
  await openBoard(page, server)
  await page.getByRole('button', { name: 'Reset to board order' }).click()
  await expect(page.getByTestId('toast-region').getByText('Failed to reset your view. Please try again.')).toBeVisible()
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
})

test('a view that does not load says so, shows the board order, and Try again brings it', async ({ page }) => {
  const server = newServer(MINE)
  server.fail.get = true
  await openBoard(page, server)
  await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
  const failed = line(page, 'myview-load')
  await expect(failed.getByRole('alert')).toHaveText("Couldn't check for a saved view. Showing the board order.")
  const popover = await openPopover(page)
  await expect(popover.getByRole('button', { name: 'Just for me' })).toHaveAttribute('aria-disabled', 'true')
  await shoot(page, 'not-loaded')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await expectNothingStored(page)

  server.fail.get = false
  await failed.getByRole('button', { name: 'Try again' }).click()
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  await expect(failed).toHaveCount(0)
  await expect(trigger(page)).toBeFocused()
  expect(server.puts).toEqual([])
})

test('a slow answer with no view leaves no message on the board', async ({ page }) => {
  await openBoard(page, newServer())
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  // Registered after openBoard, so it answers instead of the stand-in server.
  await page.route(`**/api/v1/boards/${BOARD.id}/lane-view/`, async (route) => {
    await held
    await route.fulfill({ json: { view: null, board_order_change: null } })
  })
  await page.reload()
  const failed = line(page, 'myview-load')
  await expect(failed.getByRole('alert')).toBeVisible()
  release()
  await expect(failed).toHaveCount(0)
  const popover = await openPopover(page)
  await expect(popover.getByRole('button', { name: 'Just for me' })).not.toHaveAttribute('aria-disabled')
})

test('a view that arrives too late is offered, and moves no lane until Apply is pressed', async ({ page }) => {
  const server = newServer(MINE)
  await openBoard(page, server)
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route(`**/api/v1/boards/${BOARD.id}/lane-view/`, async (route) => {
    await held
    await route.fallback()
  })
  await page.reload()
  const slow = line(page, 'myview-load')
  await expect(slow.getByRole('alert')).toHaveText("Couldn't check for a saved view. Showing the board order.")
  release()
  await expect(slow.getByRole('alert')).toHaveText('Your saved view is ready. Showing the board order until you apply it.')
  expect(await laneOrder(page)).toEqual(['1', '2', '3'])
  await shoot(page, 'ready-late')
  await slow.getByRole('button', { name: 'Apply my view' }).click()
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  await expect(slow).toHaveCount(0)
  await expect(trigger(page)).toBeFocused()
  expect(server.puts).toEqual([])
})

test('a change that is not saved stays on screen with a warning, is stored nowhere, and Try again saves it', async ({ page }) => {
  const server = newServer()
  server.fail.put = true
  await openBoard(page, server, { query: '?lsort=f%3A7' })
  await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
  const popover = await openPopover(page)
  await popover.getByRole('button', { name: 'Just for me' }).click()
  const failed = line(page, 'myview-save')
  await expect(failed.getByRole('alert')).toHaveText("Your view wasn't saved. It will be lost when you leave this board.")
  await expect(popover.getByText('Saved to My view automatically.')).toHaveCount(0)
  await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
  await shoot(page, 'not-saved')
  await expectNothingStored(page)

  server.fail.put = false
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await failed.getByRole('button', { name: 'Try again' }).click()
  await expect(failed).toHaveCount(0)
  expect(server.view).toMatchObject({ is_active: true, kind: 'sort', sort: { key: 'f:7' } })
})

test('a sort field deleted while away is named once, and Choose another field opens the picker', async ({ page }) => {
  const server = newServer({ is_active: true, kind: 'sort', lane_ids: [2, 3, 1], sort: { key: 'f:99', reverse: false, then_by: null, empty_first: false, pins: [], label: 'Region', then_by_label: null } })
  await openBoard(page, server)
  const notice = page.getByText('The field "Region" was deleted, so your sort was turned off. Lanes are in board order.')
  await expect(notice).toBeVisible()
  await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
  await expect.poll(() => server.view).toEqual({ is_active: false, kind: 'manual', sort: null, lane_ids: [2, 3, 1] })
  await page.getByRole('button', { name: 'Choose another field' }).click()
  await expect(page.getByRole('dialog', { name: 'Lane order' })).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Priority' })).toBeVisible()
  await page.reload()
  await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
  await expect(notice).toHaveCount(0)
})

test('under Board order nothing is saved: a sort is in the URL, as before', async ({ page }) => {
  const server = newServer()
  await openBoard(page, server)
  const popover = await openPopover(page)
  await popover.getByRole('radio', { name: 'Priority' }).click()
  await expect.poll(() => new URL(page.url()).search).toBe('?lsort=f%3A7')
  await expect(trigger(page)).toHaveText('Lanes (only you): Sorted by Priority ↓')
  await expect(page.getByTestId('your-view')).toContainText('sorted by Priority')
  expect(server.puts).toEqual([])
})

const handle = (page: Page, name: string) => page.getByRole('button', { name: `Reorder ${name}` })
const said = (page: Page, text: string) => page.getByRole('status').filter({ hasText: text })
const center = async (l: Locator) => { const b = (await l.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
const SORTED: View = { is_active: true, kind: 'sort', lane_ids: [], sort: { key: 'f:7', reverse: false, then_by: null, empty_first: false, pins: [], label: 'Priority', then_by_label: null } }

test('a viewer drags a lane of a sorted view into an order of their own, and Undo brings the sort back', async ({ page }) => {
  const server = newServer(SORTED)
  await openBoard(page, server, { role: 'viewer' })
  await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
  const from = await center(handle(page, 'Globex'))
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, from.y - 40, { steps: 5 })
  await expect(page.getByTestId('lane-old-slot')).toContainText('Was 3rd')
  const to = await center(handle(page, 'Initech'))
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await expect(page.getByTestId('lane-drop-label')).toHaveText('Drop here: 1st of 3')
  await page.mouse.up()
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  await expect.poll(() => server.view).toMatchObject({ is_active: true, kind: 'manual', lane_ids: [2, 3, 1], sort: { key: 'f:7' } })
  await expect(trigger(page)).toHaveText('Lanes: My view · My order')
  const moved = 'Globex moved to 1st of 3 lanes in your view. The board order did not change.'
  await expect(said(page, moved)).not.toHaveCount(0)
  const toast = page.getByTestId('toast-region')
  await expect(toast.getByText(moved)).toBeVisible()
  await shoot(page, 'my-order-moved')
  await toast.getByRole('button', { name: 'Undo' }).click()
  await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
  await expect.poll(() => server.view?.kind).toBe('sort')
  expect(server.reorders).toEqual([])
  await expectNothingStored(page)
})

test('a viewer moves lanes with the keyboard, and gets no handle under the board order', async ({ page }) => {
  const server = newServer(SORTED)
  await openBoard(page, server, { role: 'viewer' })
  await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
  await handle(page, 'Initech').focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowDown')
  await expect.poll(() => laneOrder(page)).toEqual(['1', '3', '2'])
  await expect(handle(page, 'Initech')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
  expect(server.puts).toEqual([])
  await page.keyboard.press('Alt+Shift+ArrowDown')
  await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
  await expect(handle(page, 'Initech')).toBeFocused()
  await expect.poll(() => server.view?.lane_ids).toEqual([1, 2, 3])
  await page.reload()
  await expect(trigger(page)).toHaveText('Lanes: My view · My order')

  const popover = await openPopover(page)
  await popover.getByRole('button', { name: 'Board order', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Reorder (Acme|Globex|Initech)$/ })).toHaveCount(0)
  expect(server.reorders).toEqual([])
})

test("an admin's drag changes only their view while My view is on, and the board order once it is off", async ({ page }) => {
  const server = newServer(MINE)
  await openBoard(page, server)
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  await handle(page, 'Acme').focus()
  await page.keyboard.press('Alt+ArrowUp')
  await expect.poll(() => server.view?.lane_ids).toEqual([2, 1, 3])
  expect(server.reorders).toEqual([])
  const popover = await openPopover(page)
  await popover.getByRole('button', { name: 'Board order', exact: true }).click()
  await popover.getByRole('button', { name: 'Done' }).click()
  await page.keyboard.press('Escape')
  await expect.poll(() => laneOrder(page)).toEqual(['1', '2', '3'])
  await handle(page, 'Initech').focus()
  await page.keyboard.press('Alt+ArrowUp')
  await expect.poll(() => server.reorders).toEqual([[1, 3, 2]])
  await expect(page.getByTestId('toast-region').getByText('Lane order changed for 1 member.')).toBeVisible()
  // My view is off, and still what it was.
  expect(server.view).toMatchObject({ is_active: false, lane_ids: [2, 1, 3] })
})

test('a lane added while away joins the end of My order with a tag that lasts until the next visit', async ({ page }) => {
  const server = newServer(MINE)
  const lanes = [...LANES, lane(4, 'Umbrella', null)]
  await openBoard(page, server, { lanes })
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1', '4'])
  const tag = page.getByTestId('swimlane-band').filter({ hasText: 'Umbrella' }).getByText('New lane', { exact: true })
  await expect(tag).toBeVisible()
  await expect(page.getByText('New lane', { exact: true })).toHaveCount(1)
  await shoot(page, 'new-lane')
  await expect.poll(() => server.seen).toEqual([{ lanes: [4] }])
  await page.reload()
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1', '4'])
  await expect(page.getByText('New lane', { exact: true })).toHaveCount(0)
})

test("a teammate's new board order leaves My view alone, says so, and Compare shows both", async ({ page }) => {
  const server = newServer(MINE)
  let socket: WebSocketRoute | null = null
  await openBoard(page, server, { role: 'viewer', onSocket: (ws) => { socket = ws } })
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  await expect.poll(() => socket !== null, { timeout: 15_000 }).toBe(true)
  const swimlanes = [LANES[2], LANES[0], LANES[1]].map((l, position) => ({ ...l, position }))
  socket!.send(JSON.stringify({ event: 'swimlane.reordered', data: { swimlanes, board_order: { reason: 'manual', actor_id: 99, actor_name: 'Dana Okafor' } } }))
  const notice = line(page, 'myview-order')
  await expect(notice).toContainText('Dana Okafor changed the board order. Your view is unchanged.')
  expect(await laneOrder(page)).toEqual(['2', '3', '1'])
  await shoot(page, 'order-changed')
  await notice.getByRole('button', { name: 'See the new board order' }).click()
  const dialog = page.getByRole('dialog', { name: 'Your view and the board order' })
  await expect(dialog.getByRole('row')).toHaveText([/#.*My view.*Board order.*For you/, /1.*Globex.*Initech.*2 higher/, /2.*Initech.*Acme.*1 lower/, /3.*Acme.*Globex.*1 lower/])
  await expect(notice).toHaveCount(0)
  await expect.poll(() => server.seen).toEqual([{ board_order: true }])
  await shoot(page, 'compare')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger(page)).toBeFocused()

  await line(page, 'myview').getByRole('button', { name: 'Compare with board order' }).click()
  await dialog.getByRole('button', { name: 'Reset to board order' }).click()
  await expect.poll(() => laneOrder(page)).toEqual(['3', '1', '2'])
  await expect(page.getByText("You're back on the board order. Your view was cleared.").first()).toBeVisible()
  await expect(trigger(page)).toBeFocused()
  expect(server.view).toBeNull()
})

test("a lane inserted by the viewer is not reported to them as someone's new board order", async ({ page }) => {
  const server = newServer(MINE)
  let socket: WebSocketRoute | null = null
  const lanes = [...LANES]
  await openBoard(page, server, { lanes, onSocket: (ws) => { socket = ws } })
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  await expect.poll(() => socket !== null, { timeout: 15_000 }).toBe(true)
  const added = lane(9, 'Hooli', null)
  // The reorder answers with every lane, this one included.
  lanes.push(added)
  await page.route(`**/api/v1/boards/${BOARD.id}/swimlanes/`, (route) => route.request().method() === 'POST' ? route.fulfill({ status: 201, json: added }) : route.fallback())
  await page.getByRole('button', { name: 'Actions for swimlane "Initech"' }).click()
  await page.getByRole('menuitem', { name: 'Add swimlane above…' }).click()
  const dialog = page.getByRole('dialog', { name: /swimlane/i })
  await dialog.getByPlaceholder('Swimlane name').fill('Hooli')
  await dialog.getByRole('button', { name: /^(Add|Create)/ }).click()
  await expect.poll(() => server.reorders).toEqual([[1, 2, 9, 3]])
  const send = (ids: number[]) => socket!.send(JSON.stringify({ event: 'swimlane.reordered', data: { swimlanes: ids.map((id, position) => ({ ...[...LANES, added].find((l) => l.id === id)!, position })) } }))
  send([1, 2, 9, 3])
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1', '9'])
  // The next unnamed reorder is someone else's, and proves the first frame had arrived.
  await expect(line(page, 'myview-order')).toHaveCount(0)
  send([3, 1, 2, 9])
  await expect(line(page, 'myview-order')).toContainText('The board order was changed.')
})

test("a lane inserted by a teammate is not reported as a new board order, but moving one is", async ({ page }) => {
  const server = newServer(MINE)
  let socket: WebSocketRoute | null = null
  await openBoard(page, server, { role: 'viewer', onSocket: (ws) => { socket = ws } })
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  await expect.poll(() => socket !== null, { timeout: 15_000 }).toBe(true)
  const added = lane(9, 'Hooli', null)
  const reorder = (ids: number[]) => socket!.send(JSON.stringify({ event: 'swimlane.reordered', data: { swimlanes: ids.map((id, position) => ({ ...[...LANES, added].find((l) => l.id === id)!, position })) } }))
  socket!.send(JSON.stringify({ event: 'swimlane.created', data: added }))
  reorder([1, 9, 2, 3])
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1', '9'])
  // The comparison shows the lane in its place, which proves the reorder arrived.
  await line(page, 'myview').getByRole('button', { name: 'Compare with board order' }).click()
  await expect(page.getByRole('dialog', { name: 'Your view and the board order' }).getByRole('row').nth(2)).toHaveText(/2.*Initech.*Hooli/)
  await page.keyboard.press('Escape')
  await expect(line(page, 'myview-order')).toHaveCount(0)
  reorder([3, 1, 9, 2])
  await expect(line(page, 'myview-order')).toContainText('The board order was changed.')
})

test("a link that sorts by a field the viewer can't use falls back to their view, and says so", async ({ page }) => {
  const server = newServer(MINE)
  await openBoard(page, server, { query: '?lsort=f%3A99', role: 'viewer' })
  await expect.poll(() => laneOrder(page)).toEqual(['2', '3', '1'])
  await expect(line(page, 'notice')).toContainText("You can't use the field this link sorts by, so lanes are in your view's order.")
  expect(server.puts).toEqual([])
})

test('Board settings tells an admin who changed the board order and how many members use their own', async ({ page }) => {
  await page.route(`**/api/v1/boards/${BOARD.id}/lane-order-summary/`, (route) => route.fulfill({ json: { last_changed_by: 'Dana Okafor', last_changed_at: '2026-11-24T12:00:00Z', member_count: 14, own_order_count: 3 } }))
  await openBoard(page, newServer())
  await openToolbarAction(page, 'Settings')
  const settings = page.getByRole('dialog', { name: /settings/i })
  await settings.getByRole('tab', { name: 'Display' }).click()
  const section = page.locator('[data-lane-order-summary]')
  await section.scrollIntoViewIfNeeded()
  await expect(section).toContainText('Last changed by Dana Okafor, Nov 24, 2026')
  await expect(section).toContainText('3 of 14 members use their own lane order')
  await expect(section.getByRole('button')).toHaveCount(0)
  await shoot(page, 'settings')
})

// #3588 — below 600px a second status line collapses the older one, whose Try again must not stay focusable.
for (const failing of ['load', 'save'] as const) {
  test.describe(`a collapsed "${failing}" line on a 390px phone`, () => {
    test.use({ viewport: { width: 390, height: 740 }, hasTouch: true })

    test('has no focusable button until "N more" opens it, and focus moves there', async ({ page }) => {
      const server = newServer()
      server.fail[failing === 'load' ? 'get' : 'put'] = true
      let socket: WebSocketRoute | null = null
      await openBoard(page, server, { query: '?lsort=f%3A7', onSocket: (ws) => { socket = ws } })
      await expect(page.getByTestId('phone-lane')).toHaveCount(3, { timeout: 15_000 })
      await expect.poll(() => socket !== null, { timeout: 15_000 }).toBe(true)
      if (failing === 'save') {
        // Held until My view's own line is up, so the warning is the newer of the two.
        let answer!: () => void
        const held = new Promise<void>((resolve) => { answer = resolve })
        await page.route(`**/api/v1/boards/${BOARD.id}/lane-view/`, async (route) => {
          if (route.request().method() === 'PUT') await held
          await route.fallback()
        })
        await trigger(page).tap()
        await page.getByRole('button', { name: /^Sort lanes by: / }).tap()
        const sheet = page.getByRole('dialog', { name: 'Lane order' })
        await sheet.getByRole('button', { name: 'Just for me' }).tap()
        await sheet.getByRole('button', { name: 'Done' }).tap()
        await page.getByRole('dialog', { name: 'Lanes' }).getByRole('button', { name: 'Close' }).tap()
        await expect(line(page, 'myview')).toBeVisible()
        answer()
      }
      const failed = line(page, `myview-${failing}`)
      // A CSS locator: a role one would skip the button once it is hidden.
      const retry = failed.locator('button')
      await expect(retry).toBeVisible()
      await retry.focus()
      await expect(retry).toBeFocused()

      // A newer line: the sorted field is deleted.
      socket!.send(JSON.stringify({ event: 'swimlane_custom_field.deleted', data: { swimlane_custom_field_uid: PRIORITY.uid } }))
      await expect(line(page, 'notice')).toBeVisible()
      const more = page.getByRole('button', { name: /more status message/ })
      await expect(more).toBeFocused()
      await expect(retry).toBeHidden()
      expect(await retry.evaluate((el: HTMLElement) => { el.focus(); return document.activeElement === el })).toBe(false)
      // The text stays in the accessibility tree, once.
      await expect(failed.getByRole('alert')).toHaveCount(1)
      await more.focus()
      for (const key of ['Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab']) {
        await page.keyboard.press(key)
        await expect(retry).not.toBeFocused()
      }

      await more.tap()
      await expect(retry).toBeVisible()
      await retry.focus()
      await expect(retry).toBeFocused()
    })
  })
}

for (const width of [390, 320]) {
  test.describe(`on a ${width}px phone`, () => {
    test.use({ viewport: { width, height: 740 }, hasTouch: true })

    test('the switch, the status line and Reset fit and work by touch', async ({ page }) => {
      const server = newServer()
      await openBoard(page, server)
      await expect(page.getByTestId('phone-lane')).toHaveCount(3, { timeout: 15_000 })
      await trigger(page).tap()
      await page.getByRole('button', { name: /^Sort lanes by: / }).tap()
      const sheet = page.getByRole('dialog', { name: 'Lane order' })
      const segments = [sheet.getByRole('button', { name: 'Just for me' }), sheet.getByRole('button', { name: 'Board order', exact: true })]
      const boxes = await Promise.all(segments.map(async (s) => (await s.boundingBox())!))
      for (const b of boxes) expect(b.height).toBeGreaterThanOrEqual(44)
      expect(Math.abs(boxes[0].width - boxes[1].width)).toBeLessThanOrEqual(2)
      await segments[0].tap()
      await sheet.locator('[data-sort-field-select]').selectOption({ label: 'Priority' })
      await expect.poll(() => server.view?.sort?.key).toBe('f:7')
      await expect(sheet.getByText('Saved to My view automatically.')).toBeVisible()
      await shoot(page, `phone-${width}-sheet`)
      expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      await sheet.getByRole('button', { name: 'Done' }).tap()
      await page.getByRole('dialog', { name: 'Lanes' }).getByRole('button', { name: 'Close' }).tap()

      await expect.poll(() => phoneLanes(page)).toEqual([expect.stringContaining('Initech'), expect.stringContaining('Acme'), expect.stringContaining('Globex')])
      const status = line(page, 'myview')
      await expect(status).toContainText('Only you see this order.')
      const reset = status.getByRole('button', { name: 'Reset to board order' })
      await expect(reset).toHaveText('Reset to board orderReset')
      await shoot(page, `phone-${width}-board`)
      for (const el of [trigger(page), status, reset]) {
        const box = (await el.boundingBox())!
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
      }
      expect((await reset.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await reset.tap()
      await expect.poll(() => phoneLanes(page)).toEqual([expect.stringContaining('Acme'), expect.stringContaining('Globex'), expect.stringContaining('Initech')])
      expect(server.view).toBeNull()
    })

    test('a viewer reorders without dragging, and the comparison fits', async ({ page }) => {
      const server = newServer(SORTED)
      await openBoard(page, server, { role: 'viewer', lanes: [LANES[0], { ...LANES[1], name: 'Globex International Manufacturing and Logistics' }, LANES[2]] })
      await expect(page.getByTestId('phone-lane')).toHaveCount(3, { timeout: 15_000 })
      await trigger(page).tap()
      await page.getByRole('button', { name: /^Sort lanes by: / }).tap()
      const sheet = page.getByRole('dialog', { name: 'Lane order' })
      await sheet.getByRole('button', { name: 'Reorder lanes' }).tap()
      const up = sheet.getByRole('button', { name: 'Move Globex International Manufacturing and Logistics up' })
      const box = (await up.boundingBox())!
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
      await up.tap()
      await expect.poll(() => server.view).toMatchObject({ kind: 'manual', lane_ids: [3, 2, 1] })
      await expect(sheet.getByText(/This is the board order/)).toHaveCount(0)
      expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      await shoot(page, `phone-${width}-reorder`)
      await sheet.getByRole('button', { name: 'Undo' }).tap()
      await expect.poll(() => server.view?.kind).toBe('sort')
      await up.tap()
      await expect.poll(() => server.view?.kind).toBe('manual')
      await sheet.getByRole('button', { name: 'Done' }).tap()
      await page.getByRole('dialog', { name: 'Lanes' }).getByRole('button', { name: 'Close' }).tap()

      await page.getByRole('button', { name: 'Lane actions for Initech' }).tap()
      await page.getByRole('button', { name: 'Move swimlane Initech later' }).tap()
      await expect.poll(() => server.view?.lane_ids).toEqual([2, 3, 1])

      const compare = line(page, 'myview').getByRole('button', { name: 'Compare with board order' })
      expect((await compare.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await compare.tap()
      const dialog = page.getByRole('dialog', { name: 'Your view and the board order' })
      await expect(dialog.getByRole('row')).toHaveCount(4)
      const cells = await dialog.locator('th, td').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent))
      expect(cells).toEqual([])
      const d = (await dialog.boundingBox())!
      expect(d.x).toBeGreaterThanOrEqual(0)
      expect(d.x + d.width).toBeLessThanOrEqual(width)
      await shoot(page, `phone-${width}-compare`)
      expect(server.reorders).toEqual([])
    })
  })
}

// #3590 — the toolbar's phone and desktop layouts are different trees; focus in a status line must survive the switch.
test.describe('focus in a status line when the window crosses 600px', () => {
  const WIDE = { width: 1000, height: 740 }
  const NARROW = { width: 390, height: 740 }
  const phoneLayout = (page: Page) => expect(page.getByTestId('phone-lane')).toHaveCount(3, { timeout: 15_000 })
  const desktopLayout = (page: Page) => expect(page.getByTestId('phone-lane')).toHaveCount(0, { timeout: 15_000 })

  for (const start of ['wide', 'narrow'] as const) {
    test(`stays on Try again, starting ${start}`, async ({ page }) => {
      await page.setViewportSize(start === 'wide' ? WIDE : NARROW)
      const server = newServer(MINE)
      server.fail.get = true
      await openBoard(page, server)
      const retry = line(page, 'myview-load').getByRole('button', { name: 'Try again' })
      await retry.focus()
      await retry.evaluate((el) => { (window as unknown as { pressed: Element }).pressed = el })
      for (const to of start === 'wide' ? [NARROW, WIDE] : [WIDE, NARROW]) {
        await page.setViewportSize(to)
        await (to === NARROW ? phoneLayout(page) : desktopLayout(page))
        await expect(retry).toBeFocused()
        await expect(retry).toBeInViewport()
        // The same element, so its alert was not drawn, and announced, again.
        expect(await page.evaluate(() => document.activeElement === (window as unknown as { pressed: Element }).pressed)).toBe(true)
      }
    })
  }

  test('goes to "N more" when narrowing hides the button, and to Lanes when widening hides "N more"', async ({ page }) => {
    await page.setViewportSize(WIDE)
    const server = newServer(MINE)
    server.fail.get = true
    await openBoard(page, server, { query: '?lsort=f%3A999' })
    const lines = page.locator('[data-status-line]')
    await expect(lines).toHaveCount(2)
    const older = page.locator('[data-status-line][class*="sr-only"]').getByRole('button').first()
    await older.focus()
    await page.setViewportSize(NARROW)
    await phoneLayout(page)
    const more = page.getByRole('button', { name: '1 more status message' })
    await expect(more).toBeFocused()
    await page.setViewportSize(WIDE)
    await desktopLayout(page)
    await expect(more).toBeHidden()
    await expect(trigger(page)).toBeFocused()
  })
})
