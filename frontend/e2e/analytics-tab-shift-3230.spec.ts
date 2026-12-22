import { test, expect } from './fixtures/test'
import { openAnalytics, comparison } from './fixtures/analytics'
import { BOARD_FULL } from './fixtures/board'

// #3230: the active Analytics sub-tab is bold, which used to widen it and move the next tab by about 3px.
// Each tab reserves its bold width, so the strip's x positions are the same whichever view is active.
for (const [width, height] of [[1440, 800], [390, 844]] as const) {
  test(`analytics sub-tabs do not move when the view changes at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await openAnalytics(page)
    await page.route(`**/api/v1/boards/${BOARD_FULL.id}/metrics/swimlanes/**`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(comparison) }))
    const nav = page.getByRole('navigation', { name: 'Analytics views' })
    const xs = () => nav.getByRole('link').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().x * 10) / 10))
    const before = await xs()
    expect(before).toHaveLength(2)
    for (const [name, marker] of [['Swimlanes', 'swimlanes-finding'], ['Overview', 'flow-wip-age']] as const) {
      await nav.getByRole('link', { name }).click()
      await expect(page.getByTestId(marker)).toBeVisible()
      await expect(nav.getByRole('link', { name })).toHaveAttribute('aria-current', 'page')
      expect(await xs()).toEqual(before)
    }
  })
}
