import { test, expect, type Browser, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, SWIMLANE } from './fixtures/board'

// #2705 — My view, a personal swimlane order: the "Who sees this order" switch, saving as it changes, reset with
// Undo, and both failures. `server` stands in for the caller's one record, so a reload and a second browser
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
interface Server { view: View | null; puts: View[]; deletes: number; fail: { get?: boolean; put?: boolean; delete?: boolean }; reorders: number }
const newServer = (view: View | null = null): Server => ({ view, puts: [], deletes: 0, fail: {}, reorders: 0 })
const MINE: View = { is_active: true, kind: 'manual', sort: null, lane_ids: [2, 3, 1] }

async function openBoard(page: Page, server: Server, query = '') {
  await routeAuth(page)
  await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  await page.route(`**/api/v1/boards/${BOARD.id}/lane-view/`, async (route) => {
    const method = route.request().method()
    const state = () => ({ json: { view: server.view, board_order_change: null } })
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
    server.reorders += 1
    await route.fulfill({ status: 500, json: {} })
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

  expect(server.reorders).toBe(0)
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
  await expect(failed.getByRole('alert')).toHaveText("Your view didn't load. Showing the board order.")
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

test('a change that is not saved stays on screen with a warning, is stored nowhere, and Try again saves it', async ({ page }) => {
  const server = newServer()
  server.fail.put = true
  await openBoard(page, server, '?lsort=f%3A7')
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
  })
}
