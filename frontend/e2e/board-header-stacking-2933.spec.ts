import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { REDESIGN_BOARD } from './fixtures/redesign-board'

/**
 * #2933: a hovered card (hover:z-20) tied the sticky header row (was z-20) and won by DOM
 * order, painting over column and sub-column labels. The header row must hit-test first.
 */
test.use({ viewport: { width: 1440, height: 700 } })

test('a hovered card scrolled under the header does not cover its labels', async ({ page }) => {
  await routeAuth(page)
  await routeBoard(page, REDESIGN_BOARD as unknown as Parameters<typeof routeBoard>[1])
  await page.goto(`/boards/${REDESIGN_BOARD.id}`)
  await expect(page.locator('[data-card-id]').first()).toBeVisible({ timeout: 15_000 })

  const header = page.getByTestId('board-header-row')
  const hb = (await header.boundingBox())!
  // Scroll so the first card of the first lane sits under the header row.
  const card = page.locator('[data-card-id]').first()
  await card.evaluate((el, bottom) => {
    const scroller = el.closest('[data-board-scroll]') as HTMLElement
    const r = el.getBoundingClientRect()
    scroller.scrollTop += r.top - bottom + 40
  }, hb.y + hb.height)
  const cb = (await card.boundingBox())!
  // Hover the part of the card that lies under the header band (not covered by it).
  await page.mouse.move(cb.x + cb.width / 2, Math.min(cb.y + cb.height - 4, hb.y + hb.height + 4))
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height - 4)

  // `transition-all` animates z-index, so wait for the hover state to settle before hit-testing.
  await expect.poll(() => card.evaluate((el) => getComputedStyle(el).zIndex)).toBe('20')
  // The point of the header directly over the hovered card must also hit the header.
  const over = await page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('[data-testid="board-header-row"]'), [cb.x + cb.width / 2, hb.y + hb.height - 6])
  expect(over, 'header over the hovered card is covered').toBe(true)

  const labels = header.locator('h3, button, [role="columnheader"]')
  const count = await labels.count()
  expect(count).toBeGreaterThan(0)
  let checked = 0
  for (let i = 0; i < count; i++) {
    const b = await labels.nth(i).boundingBox()
    if (!b || b.width < 4 || b.height < 4) continue
    const inside = await page.evaluate(([x, y]) => {
      const el = document.elementFromPoint(x, y)
      return !!el?.closest('[data-testid="board-header-row"]')
    }, [b.x + b.width / 2, b.y + b.height / 2])
    expect(inside, `label ${i} is covered`).toBe(true)
    checked++
  }
  expect(checked).toBeGreaterThan(0)
})
