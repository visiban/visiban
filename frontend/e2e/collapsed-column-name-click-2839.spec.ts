import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL } from './fixtures/board'

// A click on anything drawn over a collapsed column's header expands it (#2839). Spans painted above
// the `absolute inset-0` Expand button take the click unless they are `pointer-events-none`. #2926
// dropped the rotated name from the collapsed header (it lives in the Expand button's title), so the
// spans left to guard are the card count and its state glyphs.
test('clicking the collapsed column count expands the column', async ({ page }) => {
  await routeAuth(page)
  await routeBoard(page, BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const collapse = page.getByRole('button', { name: 'Collapse column To Do' })
  await expect(collapse).toBeAttached({ timeout: 10_000 })
  await collapse.click()
  const expand = page.getByRole('button', { name: /^Expand To Do/ })
  await expect(expand).toBeVisible()

  const count = page.locator('[data-testid="collapsed-column-count"]').first()
  const box = (await count.boundingBox())!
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
