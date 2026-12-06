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
  // Pick a card in the same column as a sub-column label (Discovery), so the card can overlap it.
  const sub = (await header.getByTestId('column-sub-count').first().boundingBox())!
  const subX = sub.x + sub.width / 2
  await page.evaluate((x) => {
    const hit = Array.from(document.querySelectorAll<HTMLElement>('[data-card-id]')).find((el) => {
      const r = el.getBoundingClientRect()
      return r.left <= x && x <= r.right
    })
    hit?.setAttribute('data-e2e-2933', '1')
  }, subX)
  const card = page.locator('[data-e2e-2933="1"]')
  await expect(card).toHaveCount(1)
  // Scroll so the card's top reaches the header's top edge: it then spans the whole header height.
  await card.evaluate((el, top) => {
    const scroller = el.closest('[data-board-scroll]') as HTMLElement
    scroller.scrollTop += el.getBoundingClientRect().top - top
  }, hb.y)
  const cb = (await card.boundingBox())!
  // Guard against a vacuous pass: the card's top must actually lie under the header band.
  expect(cb.y, 'card is not scrolled under the header').toBeLessThan(hb.y + hb.height)
  expect(cb.y + cb.height, 'card does not span the header').toBeGreaterThan(hb.y + hb.height)
  // Hover the part of the card that lies under the header band (not covered by it). The sticky lane
  // band (#2926) pins directly below the header and would swallow the pointer, so clear it too.
  const bands = await page.getByTestId('swimlane-band').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().bottom))
  const clearY = Math.max(hb.y + hb.height, ...bands.filter((b) => b < 700)) + 4
  expect(cb.y + cb.height, 'card does not extend below the sticky lane band').toBeGreaterThan(clearY)
  await page.mouse.move(cb.x + cb.width / 2, clearY - 2)
  await page.mouse.move(cb.x + cb.width / 2, clearY)

  // `transition-all` animates z-index, so wait for the hover state to settle before hit-testing.
  await expect.poll(() => card.evaluate((el) => getComputedStyle(el).zIndex)).toBe('20')

  // Every label (column counts, sub-column cells such as Discovery's "Tech", buttons) must hit-test the header.
  // One synchronous pass, so nothing can change between labels. The hovered card's peek popover
  // (`[data-card-peek]`, fixed z-50, portaled, appears after a hover delay) is meant to sit above the
  // header, so a label under it is neither a pass nor a failure; a card on top of a label is the bug.
  const labels = header.locator('[data-testid="column-sub-count"], [data-testid="column-count"], button')
  const count = await labels.count()
  expect(count).toBeGreaterThan(0)
  const result = await labels.evaluateAll((els) => {
    let header = 0
    let sub = 0
    const covered: string[] = []
    els.forEach((el, i) => {
      const r = el.getBoundingClientRect()
      if (r.width < 4 || r.height < 4) return
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      if (top?.closest('[data-testid="board-header-row"]')) {
        header++
        if (el.getAttribute('data-testid') === 'column-sub-count') sub++
      } else if (!top?.closest('[data-card-peek]')) {
        covered.push(`label ${i} is covered by ${top?.closest('[data-card-id]') ? 'a card' : (top?.tagName ?? 'nothing')}`)
      }
    })
    return { header, sub, covered }
  })
  expect(result.covered).toEqual([])
  expect(result.header).toBeGreaterThan(0)
  expect(result.sub, 'no sub-column label was hit-tested').toBeGreaterThan(0)
})
