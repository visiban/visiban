import { test, expect } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// A click on a collapsed column's rotated name expands it (#2839). The name carries a
// `transform`, which paints it above the `absolute inset-0` Expand button, so without
// `pointer-events-none` the span took the click and nothing happened.
test('clicking the collapsed column name expands the column', async ({ page }) => {
  await routeAuth(page)
  await routeBoard(page, BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const collapse = page.getByRole('button', { name: 'Collapse column To Do' })
  await expect(collapse).toBeAttached({ timeout: 10_000 })
  await collapse.click()
  const expand = page.getByRole('button', { name: /^Expand To Do/ })
  await expect(expand).toBeVisible()

  const name = page.locator('span[title="To Do"]').first()
  const box = (await name.boundingBox())!
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  const hit = await page.evaluate(
    ([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.getAttribute('aria-label') ?? 'none',
    [cx, cy],
  )
  expect(hit).toMatch(/^Expand To Do/)

  await page.mouse.click(cx, cy)
  await expect(page.getByRole('button', { name: 'Collapse column To Do' })).toBeAttached()
})
