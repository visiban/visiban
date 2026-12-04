import { test, expect, type Page } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// #2861 — WCAG 2.4.3: on a phone, Tab walks the board toolbar in the order it is drawn, in the unhealthy
// connection state (the only one where the status is drawn on a phone). A board with child cards has the
// extra Show row above the view tabs.
test.use({ viewport: { width: 390, height: 844 } })

/** Tabs through the toolbar and returns each stop's name and box centre. */
async function toolbarStops(page: Page) {
  const toolbar = page.getByRole('navigation', { name: 'Board toolbar' })
  // Start from the first focusable control in DOM order.
  await toolbar.locator('button:visible, a[href]:visible').first().focus()
  const stops: { name: string; x: number; y: number }[] = []
  for (let i = 0; i < 20; i++) {
    const stop = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement
      if (!el.closest('nav[aria-label="Board toolbar"]')) return null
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
    })
    if (!stop) break
    stops.push(stop)
    await page.keyboard.press('Tab')
  }
  return stops
}

for (const children of [false, true]) {
  test(`Tab order matches the drawn order on a phone while offline${children ? ', with the Show row' : ''}`, async ({ page }) => {
    const board = { ...BOARD_FULL, cards_can_have_children: children }
    await routeAuth(page)
    await routeBoard(page, board as typeof BOARD_FULL)
    await page.routeWebSocket(`**/ws/boards/${board.id}/`, (ws) => { ws.close({ code: 1006 }) })
    await page.goto(`/boards/${board.id}`)
    const status = page.locator('[data-tour-step="live-indicator"]')
    await expect(status).toBeVisible({ timeout: 10_000 })
    await expect(status).toContainText(/Offline|Connecting|failed/i)

    const stops = await toolbarStops(page)
    expect(stops.length).toBeGreaterThan(3)
    if (children) expect(stops[0].name).toContain('Cards')
    // Reading order: a later stop is on a lower row, or further right on the same row.
    for (let i = 1; i < stops.length; i++) {
      const [a, b] = [stops[i - 1], stops[i]]
      const sameRow = Math.abs(a.y - b.y) < 20
      expect(sameRow ? b.x > a.x : b.y > a.y, `"${b.name}" follows "${a.name}" in Tab order but not on screen`).toBe(true)
    }
    // Tier 1 (#2763): the connection status leads the board-wide controls, so it comes before Activity, and
    // the ⋮ menu is the last thing drawn and the last Tab stop.
    const statusAt = stops.findIndex((s) => /Offline|Connect|connection/i.test(s.name))
    const activity = stops.findIndex((s) => s.name === 'Activity and history')
    expect(statusAt).toBeGreaterThan(-1)
    expect(statusAt).toBeLessThan(activity)
    expect(stops.at(-1)!.name).toBe('More board actions')
  })
}
