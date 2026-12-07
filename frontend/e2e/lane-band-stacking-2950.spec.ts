import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { REDESIGN_BOARD } from './fixtures/redesign-board'

/**
 * #2950: a hovered card (hover:z-20) painted over the sticky lane band (was z-10) when the board
 * scrolled. The band must hit-test first wherever it overlaps a card.
 */
test.use({ viewport: { width: 1440, height: 700 } })

test('a hovered card scrolled under the sticky lane band does not cover it', async ({ page }) => {
  await routeAuth(page)
  await routeBoard(page, REDESIGN_BOARD as unknown as Parameters<typeof routeBoard>[1])
  await page.goto(`/boards/${REDESIGN_BOARD.id}`)
  await expect(page.locator('[data-card-id]').first()).toBeVisible({ timeout: 15_000 })

  const band = page.getByTestId('swimlane-band').first()
  const bb = (await band.boundingBox())!
  // Find a card in the first lane that can be scrolled so it spans the band's vertical extent.
  const info = await page.evaluate((bandTop) => {
    const scroller = document.querySelector<HTMLElement>('[data-board-scroll]')!
    const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-card-id]'))
    const card = cards.find((el) => el.getBoundingClientRect().height > 40)
    if (!card) return null
    card.setAttribute('data-e2e-2950', '1')
    scroller.scrollTop += card.getBoundingClientRect().top - bandTop
    return true
  }, bb.y)
  expect(info).toBe(true)
  const card = page.locator('[data-e2e-2950="1"]')
  const cb = (await card.boundingBox())!
  const bandNow = (await band.boundingBox())!
  expect(cb.y, 'card is not scrolled under the band').toBeLessThan(bandNow.y + bandNow.height)
  expect(cb.y + cb.height, 'card does not reach the band').toBeGreaterThan(bandNow.y)

  // Hover the card just below the band so it lifts to hover:z-20, then hit-test inside the overlap.
  const hoverY = Math.min(bandNow.y + bandNow.height + 2, cb.y + cb.height - 2)
  await page.mouse.move(cb.x + cb.width / 2, hoverY - 1)
  await page.mouse.move(cb.x + cb.width / 2, hoverY)
  // `transition-all` animates z-index, so wait for the hover state to settle.
  await expect.poll(() => card.evaluate((el) => getComputedStyle(el).zIndex)).toBe('20')

  const hit = await page.evaluate(
    ({ x, y }) => {
      const top = document.elementFromPoint(x, y)
      return { inBand: !!top?.closest('[data-testid="swimlane-band"]'), inCard: !!top?.closest('[data-card-id]') }
    },
    { x: Math.max(cb.x, bandNow.x) + 20, y: bandNow.y + bandNow.height / 2 },
  )
  expect(hit.inCard, 'a card covers the band').toBe(false)
  expect(hit.inBand).toBe(true)
})
