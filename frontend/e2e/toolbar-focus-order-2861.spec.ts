import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// #2861 — WCAG 2.4.3: on a phone, Tab walks the board toolbar in the order it is drawn, in the unhealthy
// connection state. #3126: Live, Activity and Board actions moved to the two-line header. #3125: a board with
// child cards has no extra row (Show as is in View).
test.use({ viewport: { width: 390, height: 844 } })

/** Tabs through the toolbar (or another landmark) and returns each stop's name and box centre. */
async function toolbarStops(page: Page, root = 'nav[aria-label="Board toolbar"]') {
  const toolbar = page.locator(root)
  // Start from the first focusable control in DOM order.
  await toolbar.locator('button:visible, a[href]:visible').first().focus()
  const stops: { name: string; x: number; y: number }[] = []
  for (let i = 0; i < 20; i++) {
    const stop = await page.evaluate((rootSel) => {
      const el = document.activeElement as HTMLElement
      if (!el.closest(rootSel)) return null
      const r = el.getBoundingClientRect()
      // The view tabs scroll in their own box, and a tab can sit past its edge. Map each tab's place in the
      // scrolled content into the box, so tabs keep their order and all stay left of what follows the box.
      const strip = el.closest('[data-testid="view-tab-strip"]')
      let x = r.x + r.width / 2
      if (strip) {
        const box = strip.getBoundingClientRect()
        x = box.x + ((x - box.x + strip.scrollLeft) / strip.scrollWidth) * box.width
      }
      return { name: (el.getAttribute('aria-label') || el.textContent || '').trim(), x, y: r.y + r.height / 2 }
    }, root)
    if (!stop) break
    stops.push(stop)
    await page.keyboard.press('Tab')
  }
  return stops
}

for (const children of [false, true]) {
  test(`Tab order matches the drawn order on a phone while offline${children ? ', on a board with child cards' : ''}`, async ({ page }) => {
    const board = { ...BOARD_FULL, cards_can_have_children: children }
    await routeAuth(page)
    await routeBoard(page, board as typeof BOARD_FULL)
    await page.routeWebSocket(`**/ws/boards/${board.id}/`, (ws) => { ws.close({ code: 1006 }) })
    await page.goto(`/boards/${board.id}`)
    const status = page.locator('[data-tour-step="live-indicator"]')
    await expect(status).toBeVisible({ timeout: 10_000 })
    await expect(status).toContainText(/Offline|Connecting|failed/i)

    const inOrder = (stops: { name: string; x: number; y: number }[]) => {
      // Reading order: a later stop is on a lower row, or further right on the same row.
      for (let i = 1; i < stops.length; i++) {
        const [a, b] = [stops[i - 1], stops[i]]
        const sameRow = Math.abs(a.y - b.y) < 20
        expect(sameRow ? b.x > a.x : b.y > a.y, `"${b.name}" follows "${a.name}" in Tab order but not on screen`).toBe(true)
      }
    }
    const stops = await toolbarStops(page)
    expect(stops.length).toBeGreaterThan(3)
    // #3125: Show as lives in View, so the toolbar starts with the tabs whatever the board.
    expect(stops[0].name).toContain('Board')
    inOrder(stops)
    // #3126 moved Live, Activity and Board actions out of the toolbar into the two-line header (asserted below).
    await expect(page.getByRole('navigation', { name: 'Board toolbar' }).getByRole('button', { name: 'Board actions' })).toHaveCount(0)
  })
}

// #3126 — the two-line phone board header is built in DOM order (no CSS `order`, no `display: contents`), so Tab
// walks it as drawn: menu, board name, Search, Board actions ⋮, then star, health, Live, Notifications, Activity.
for (const width of [390, 320]) {
  for (const offline of [false, true]) {
    test(`the phone board header's Tab order is its drawn order at ${width}px${offline ? ', offline' : ''}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await routeAuth(page)
      await routeBoard(page, BOARD_FULL)
      if (offline) await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => { ws.close({ code: 1006 }) })
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await expect(page.locator('[data-tour-step="live-indicator"]')).toBeVisible({ timeout: 10_000 })
      const stops = await toolbarStops(page, 'header[role="banner"]')
      const names = stops.map((s) => s.name)
      // Reading order: a later stop is on a lower line, or further right on the same line.
      for (let i = 1; i < stops.length; i++) {
        const [a, b] = [stops[i - 1], stops[i]]
        const sameRow = Math.abs(a.y - b.y) < 20
        expect(sameRow ? b.x > a.x : b.y > a.y, `"${b.name}" follows "${a.name}" in Tab order but not on screen (${names.join(' | ')})`).toBe(true)
      }
      expect(names[0]).toBe('Open navigation')
      const at = (re: RegExp) => names.findIndex((n) => re.test(n))
      expect(at(/^Board actions/)).toBeGreaterThan(at(/^Search/))
      expect(at(/^Notifications/)).toBeGreaterThan(at(/^Board actions/))
      expect(names[names.length - 1]).toBe('Activity')
      // Two lines: ⋮ ends line 1, Activity ends line 2.
      expect(stops[stops.length - 1].y).toBeGreaterThan(stops[at(/^Board actions/)].y + 20)
    })
  }
}

// #2907 — at 320px the view tab strip must keep room for the current tab in every connection state. Offline, an
// admin who can export used to see the strip 0px wide: the status word, Activity, Export, Settings and ⋮ filled the
// row. On a phone the status is icon-only and Export and Board settings live in the ⋮ menu.
test.describe('view tab strip width at 320px (#2907)', () => {
  test.use({ viewport: { width: 320, height: 700 } })

  for (const offline of [true, false]) {
    for (const view of ['board', 'summary', 'analytics', 'history']) {
      test(`the current tab is fully inside the strip on ${view}, ${offline ? 'offline' : 'healthy'}`, async ({ page }) => {
        const board = { ...BOARD_FULL, current_user_role: 'admin' }
        await routeAuth(page)
        await routeBoard(page, board as typeof BOARD_FULL)
        // Summary and Analytics draw no tier-1 controls on a phone (#2763), so they never show the status.
        await page.route('**/api/v1/boards/*/summary/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }))
        // The Analytics view reads metrics/overview on open; the API guard (#2533) fails a spec on an unanswered
        // read. Aborting it is answering it: the strip measurement below does not need the charts.
        await page.route('**/api/v1/boards/*/metrics/overview/**', (r) => r.abort('connectionrefused'))
        if (offline) await page.routeWebSocket(`**/ws/boards/${board.id}/`, (ws) => { ws.close({ code: 1006 }) })
        await page.goto(`/boards/${board.id}?view=${view}`)
        const toolbar = page.getByRole('navigation', { name: 'Board toolbar' })
        await expect(toolbar).toBeVisible()
        if (offline && (view === 'board' || view === 'history')) await expect(page.locator('[data-tour-step="live-indicator"]')).toBeVisible({ timeout: 10_000 })
        const strip = page.getByTestId('view-tab-strip')
        const m = await page.evaluate(() => {
          const s = document.querySelector('[data-testid="view-tab-strip"]') as HTMLElement
          const cur = s.querySelector('[aria-current="page"]') as HTMLElement
          const a = s.getBoundingClientRect()
          const c = cur.getBoundingClientRect()
          return { strip: [a.left, a.right, a.width], cur: [c.left, c.right, c.width] }
        })
        console.log(`#2907 ${view} ${offline ? 'offline' : 'healthy'}`, JSON.stringify(m))
        expect(m.strip[2], 'strip keeps a usable width').toBeGreaterThanOrEqual(80)
        expect(m.cur[0]).toBeGreaterThanOrEqual(m.strip[0] - 0.5)
        expect(m.cur[1]).toBeLessThanOrEqual(m.strip[1] + 0.5)
        await expect(strip).toBeVisible()
      })
    }
  }

  test('offline on a phone, the status is icon-only and Export and Board settings are in the ⋮ menu', async ({ page }) => {
    const board = { ...BOARD_FULL, current_user_role: 'admin' }
    await routeAuth(page)
    await routeBoard(page, board as typeof BOARD_FULL)
    await page.routeWebSocket(`**/ws/boards/${board.id}/`, (ws) => { ws.close({ code: 1006 }) })
    await page.goto(`/boards/${board.id}`)
    const toolbar = page.getByRole('navigation', { name: 'Board toolbar' })
    const status = page.locator('[data-tour-step="live-indicator"]')
    await expect(status).toBeVisible({ timeout: 10_000 })
    await expect(status).toHaveAccessibleName(/^Offline/)
    expect((await status.boundingBox())!.width).toBeLessThanOrEqual(48)
    await expect(toolbar.getByRole('button', { name: 'Export' })).toHaveCount(0)
    await expect(toolbar.getByRole('button', { name: 'Settings' })).toHaveCount(0)
    // #3126: Board actions is in the phone header, not the toolbar.
    await page.getByRole('banner').getByRole('button', { name: 'Board actions' }).click()
    await expect(page.getByRole('menuitem', { name: /Export board/ })).toBeVisible()
    await page.getByRole('menuitem', { name: /Board settings/ }).click()
    await expect(page.getByRole('dialog', { name: 'Board settings' })).toBeVisible()
  })
})
