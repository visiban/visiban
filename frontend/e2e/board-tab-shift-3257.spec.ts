import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// #3257: the active view tab is bold, which used to change its width and move its neighbors by 3-5px.
// Every tab reserves its bold width, so the strip's x positions are the same whichever view is active.

async function tabXs(page: Page) {
  const strip = page.getByTestId('view-tab-strip')
  return strip.getByRole('button').evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect()
    return { name: (el.textContent ?? '').trim(), x: Math.round(r.x * 10) / 10, w: Math.round(r.width * 10) / 10 }
  }))
}

for (const [width, height] of [[1440, 800], [390, 844]] as const) {
  test(`board view tabs do not move when the active view changes at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await routeAuth(page)
    await routeBoard(page, BOARD_FULL)
    // Only the strip is under test: the Summary and Analytics bodies may show their error states.
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/summary/**`, (route) => route.abort('connectionrefused'))
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/metrics/**`, (route) => route.abort('connectionrefused'))
    await page.goto(`/boards/${BOARD_FULL.id}`)
    const strip = page.getByTestId('view-tab-strip')
    await expect(strip).toBeVisible({ timeout: 10_000 })
    // The strip settles once the board's own content has rendered (the phone toolbar can still be mounting before).
    await expect(page.getByTestId(width < 640 ? 'phone-board' : 'board-controls')).toBeVisible()
    let before = await tabXs(page)
    await expect.poll(async () => { const now = await tabXs(page); const same = JSON.stringify(now) === JSON.stringify(before); before = now; return same }).toBe(true)
    expect(before.length).toBeGreaterThanOrEqual(3)
    for (const name of ['Summary', 'Analytics', 'Board']) {
      await strip.getByRole('button', { name, exact: true }).click()
      await expect(strip.getByRole('button', { name, exact: true })).toHaveAttribute('aria-current', 'page')
      expect(await tabXs(page)).toEqual(before)
    }
  })
}
